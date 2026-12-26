import { batch, signal } from "nsh";
import { buildSiteTlsPayload } from "./certificates";
import { selected as selectedDevices, type Devices } from "./devices";
import { noticeText } from "./language";
import {
  isNativeHelperAvailable,
  nativeRequest,
  onNativeEvent,
  type NativeEvent,
} from "./nativeBridge";
import {
  reason,
  type VideoConferenceCallConfig,
  type VideoConferenceCapabilities,
  type VideoConferenceItem,
} from "./protocol";
import type { DisplaySource } from "./screen";
import type { Workspace } from "./workspace";

export type ConferencePhase =
  | "idle"
  | "ringing-out"
  | "joining"
  | "connected"
  | "reconnecting"
  | "ended"
  | "error";

export interface ConferenceParticipant {
  sid: string;
  identity: string;
  name: string;
}

export interface ActiveScreenShare {
  workspaceKey: string;
  callId: string;
  source: DisplaySource;
  preview: string;
}

export interface ConferenceState {
  sessionId: string;
  workspaceKey: string;
  callId: string;
  rid: string;
  title: string;
  providerName: string;
  transport: "livekit" | "webrtc" | "external";
  externalUrl?: string;
  phase: ConferencePhase;
  iceState: string;
  muted: boolean;
  cameraEnabled: boolean;
  screenShare: ActiveScreenShare | null;
  screenEndedReason: string;
  localCameraFrame: string;
  remoteVideoFrame: string;
  remoteScreenFrame: string;
  remoteScreenSourceName: string;
  participants: ConferenceParticipant[];
  error: string;
}

const RING_INTERVAL_MS = 3000;
const RING_MAX_ATTEMPTS = 10;
const HEARTBEAT_INTERVAL_MS = 15000;

function parseIceServers(raw?: string) {
  if (!raw?.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const result: { urls: string[]; username?: string; credential?: string }[] = [];

    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        result.push({ urls: [item.trim()] });
      } else if (item && typeof item === "object") {
        const obj = item as {
          urls?: unknown;
          url?: unknown;
          username?: unknown;
          credential?: unknown;
        };

        const urls = Array.isArray(obj.urls)
          ? obj.urls.filter((u): u is string => typeof u === "string" && !!u.trim())
          : typeof obj.urls === "string" && obj.urls.trim()
            ? [obj.urls.trim()]
            : typeof obj.url === "string" && obj.url.trim()
              ? [obj.url.trim()]
              : [];
        if (urls.length) {
          result.push({
            urls,
            username: typeof obj.username === "string" ? obj.username : undefined,
            credential: typeof obj.credential === "string" ? obj.credential : undefined,
          });
        }
      }
    }

    return result;
  } catch {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((url) => ({ urls: [url] }));
  }
}

export class ConferenceController {
  readonly state = signal<ConferenceState | null>(null);
  readonly localCameraFrame = signal("");
  readonly remoteVideoFrame = signal("");
  readonly remoteScreenFrame = signal("");
  readonly localScreenPreview = signal("");

  private activeWorkspace: Workspace | null = null;
  private activeConfig: VideoConferenceCallConfig | null = null;
  private heartbeatTimer?: number;
  private ringTimer?: number;
  private livekitRetryTimer?: number;
  private livekitRetryCount = 0;
  private livekitReconnecting = false;
  private ringAttempts = 0;
  private ringingPeerUid = "";
  private micRelease?: () => void;
  private camRelease?: () => void;
  private screenRelease?: () => void;
  private offNative?: () => void;
  private generation = 0;

  constructor() {
    this.offNative = onNativeEvent((ev) => this.handleNativeEvent(ev));
  }

  dispose() {
    void this.leave(false);
    this.offNative?.();
    this.offNative = undefined;
  }

  workspace() {
    return this.activeWorkspace;
  }

  private clearMediaReleases() {
    this.micRelease?.();
    this.micRelease = undefined;
    this.camRelease?.();
    this.camRelease = undefined;
    this.screenRelease?.();
    this.screenRelease = undefined;
  }

  private clearTimers() {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }

    if (this.livekitRetryTimer !== undefined) {
      clearTimeout(this.livekitRetryTimer);
      this.livekitRetryTimer = undefined;
    }

    this.livekitRetryCount = 0;
    this.livekitReconnecting = false;

    if (this.ringTimer !== undefined) {
      clearInterval(this.ringTimer);
      this.ringTimer = undefined;
    }

    this.ringAttempts = 0;
    this.ringingPeerUid = "";
  }

  private resetFrameSignals() {
    batch(() => {
      this.localCameraFrame.set("");
      this.remoteVideoFrame.set("");
      this.remoteScreenFrame.set("");
      this.localScreenPreview.set("");
    });
  }

  private withFrameGetters(next: ConferenceState): ConferenceState {
    const share = next.screenShare
      ? Object.defineProperty({ ...next.screenShare }, "preview", {
          enumerable: true,
          configurable: true,
          get: () => this.localScreenPreview(),
        })
      : null;
    const obj: ConferenceState = { ...next, screenShare: share };
    Object.defineProperties(obj, {
      localCameraFrame: {
        enumerable: true,
        configurable: true,
        get: () => this.localCameraFrame(),
      },
      remoteVideoFrame: {
        enumerable: true,
        configurable: true,
        get: () => this.remoteVideoFrame(),
      },
      remoteScreenFrame: {
        enumerable: true,
        configurable: true,
        get: () => this.remoteScreenFrame(),
      },
    });
    return obj;
  }

  private setState(next: ConferenceState | null) {
    this.state.set(next ? this.withFrameGetters(next) : null);
  }

  private patch(updater: (current: ConferenceState) => ConferenceState) {
    const cur = this.state();
    if (!cur) {
      return;
    }

    this.setState(updater(cur));
  }

  async startAndJoin(
    w: Workspace,
    rid: string,
    options: {
      title?: string;
      mic?: boolean;
      cam?: boolean;
      peerUid?: string;
      allowRinging?: boolean;
    } = {},
  ) {
    if (w.status() === "expired") {
      throw new Error("Workspace expired");
    }

    await this.leave(true);
    const token = ++this.generation;
    const created = await w.client.startVideoConference(
      rid,
      options.title,
      options.allowRinging ?? true,
    );

    if (token !== this.generation || w.status() === "expired") {
      return created.callId;
    }

    const peerUid = options.peerUid || created.calleeId;

    if (created.type === "direct" && peerUid) {
      this.beginOutgoingRing(w, created.callId, rid, peerUid, options.title ?? "", options);
      return created.callId;
    }

    await this.join(w, created.callId, rid, {
      title: options.title,
      mic: options.mic ?? true,
      cam: options.cam ?? false,
      providerName: created.providerName,
    });

    return created.callId;
  }

  private beginOutgoingRing(
    w: Workspace,
    callId: string,
    rid: string,
    peerUid: string,
    title: string,
    options: { mic?: boolean; cam?: boolean },
  ) {
    const token = ++this.generation;
    const sessionId = "conf-" + crypto.randomUUID();
    this.activeWorkspace = w;
    this.ringingPeerUid = peerUid;
    this.ringAttempts = 0;
    this.resetFrameSignals();
    this.setState({
      sessionId,
      workspaceKey: w.key,
      callId,
      rid,
      title,
      providerName: "",
      transport: "webrtc",
      phase: "ringing-out",
      iceState: "new",
      muted: !(options.mic ?? true),
      cameraEnabled: !!options.cam,
      screenShare: null,
      screenEndedReason: "",
      localCameraFrame: "",
      remoteVideoFrame: "",
      remoteScreenFrame: "",
      remoteScreenSourceName: "",
      participants: [],
      error: "",
    });

    const pulse = () => {
      const cur = this.state();

      if (
        token !== this.generation ||
        !cur ||
        cur.callId !== callId ||
        cur.phase !== "ringing-out" ||
        w.status() === "expired"
      ) {
        this.clearTimers();
        return;
      }

      if (this.ringAttempts >= RING_MAX_ATTEMPTS) {
        void this.cancelOutgoing();
        return;
      }

      this.ringAttempts++;
      w.notifyVideoConference(peerUid, "call", { callId, uid: w.me.id, rid });
      void w.client.ringVideoConference(callId, peerUid).catch(() => {});
    };

    pulse();
    this.ringTimer = setInterval(pulse, RING_INTERVAL_MS);
  }

  handleRingSignal(
    w: Workspace,
    event: { rid: string; callId: string; uid: string; action: string },
  ) {
    const cur = this.state();
    if (!cur || this.activeWorkspace !== w || cur.callId !== event.callId) {
      return;
    }

    if (cur.phase === "ringing-out") {
      if (event.action === "accepted" && event.uid === this.ringingPeerUid) {
        this.clearTimers();
        w.notifyVideoConference(event.uid, "confirmed", {
          callId: cur.callId,
          uid: w.me.id,
          rid: cur.rid,
        });

        void this.join(w, cur.callId, cur.rid, {
          title: cur.title,
          mic: !cur.muted,
          cam: cur.cameraEnabled,
        }).catch(() => {});
      } else if (
        event.action === "rejected" ||
        event.action === "canceled" ||
        event.action === "end"
      ) {
        void this.leave(false);
      }
    } else if (event.action === "end" && cur.phase !== "ended") {
      void this.leave(false);
    }
  }

  async cancelOutgoing() {
    const cur = this.state();
    const w = this.activeWorkspace;
    if (!cur || !w) {
      return;
    }

    ++this.generation;
    const peerUid = this.ringingPeerUid;
    this.clearTimers();

    if (peerUid) {
      w.notifyVideoConference(peerUid, "canceled", {
        callId: cur.callId,
        uid: w.me.id,
        rid: cur.rid,
      });
    }

    await w.client.cancelVideoConference(cur.callId).catch(() => {});
    this.clearMediaReleases();
    this.activeWorkspace = null;
    this.activeConfig = null;
    this.resetFrameSignals();
    this.state.set(null);
  }

  async acceptIncoming(
    w: Workspace,
    call: { callId: string; rid: string; uid: string },
    options: { mic?: boolean; cam?: boolean } = {},
  ) {
    w.notifyVideoConference(call.uid, "accepted", {
      callId: call.callId,
      uid: w.me.id,
      rid: call.rid,
    });

    await this.join(w, call.callId, call.rid, {
      mic: options.mic ?? true,
      cam: options.cam ?? false,
    });
  }

  async declineIncoming(w: Workspace, call: { callId: string; rid: string; uid: string }) {
    w.notifyVideoConference(call.uid, "rejected", {
      callId: call.callId,
      uid: w.me.id,
      rid: call.rid,
    });

    await w.client.declineVideoConference(call.callId).catch(() => {});
  }

  async join(
    w: Workspace,
    callId: string,
    rid: string,
    options: { title?: string; mic?: boolean; cam?: boolean; providerName?: string } = {},
  ) {
    if (w.status() === "expired") {
      throw new Error("Workspace expired");
    }
    // Transitioning the SAME direct call out of outgoing ring must NOT cancel it on the server.
    const existing = this.state();
    const sameOutgoing =
      existing &&
      existing.workspaceKey === w.key &&
      existing.callId === callId &&
      existing.phase === "ringing-out";
    await this.leave(!sameOutgoing);

    const token = ++this.generation;
    const sessionId = "conf-" + crypto.randomUUID();
    const wantMic = options.mic ?? true;
    const wantCam = options.cam ?? false;
    this.activeWorkspace = w;
    this.resetFrameSignals();

    this.setState({
      sessionId,
      workspaceKey: w.key,
      callId,
      rid,
      title: options.title ?? "",
      providerName: options.providerName ?? "",
      transport: "webrtc",
      phase: "joining",
      iceState: "new",
      muted: !wantMic,
      cameraEnabled: wantCam,
      screenShare: null,
      screenEndedReason: "",
      localCameraFrame: "",
      remoteVideoFrame: "",
      remoteScreenFrame: "",
      remoteScreenSourceName: "",
      participants: [],
      error: "",
    });

    const isStale = () =>
      token !== this.generation || this.activeWorkspace !== w || w.status() === "expired";

    try {
      const joined = await w.client.joinVideoConference(callId, {
        mic: wantMic,
        cam: wantCam,
      });

      if (isStale()) {
        return;
      }

      const config = await w.client
        .videoConferenceCallConfig(callId)
        .catch<VideoConferenceCallConfig>(() => ({
          providerName: joined.providerName || options.providerName || "",
        }));
      if (isStale()) {
        return;
      }

      this.activeConfig = config;

      const devices = selectedDevices();
      const providerName =
        config.providerName || joined.providerName || options.providerName || "";

      if (wantMic) {
        this.micRelease = w.mediaUse.begin(["microphone"], callId);
      }

      if (wantCam) {
        this.camRelease = w.mediaUse.begin(["camera"], callId);
      }

      if (config.livekit?.serverUrl && config.livekit?.token && isNativeHelperAvailable()) {
        this.patch((s) => ({
          ...s,
          providerName,
          transport: "livekit",
          externalUrl: joined.url,
        }));

        await nativeRequest(
          "livekit-join",
          {
            sessionId,
            serverUrl: config.livekit.serverUrl,
            token: config.livekit.token,
            roomName: config.livekit.roomName ?? callId,
            audio: wantMic,
            video: wantCam,
            micDevice: devices.microphone,
            speakerDevice: devices.speaker,
            cameraDevice: devices.camera,
            tls: buildSiteTlsPayload(config.livekit.serverUrl, w.key),
          },

          undefined,
          20000,
        );

        if (isStale()) {
          void nativeRequest("rtc-close", { sessionId }).catch(() => {});
          return;
        }

        if (!wantMic) {
          await nativeRequest("rtc-set-mute", { sessionId, muted: true }).catch(() => {});
        }

        if (!isStale() && wantCam) {
          await nativeRequest("rtc-set-camera", {
            sessionId,
            enabled: true,
            device: devices.camera,
          }).catch(() => {});
        }
      } else if (isNativeHelperAvailable()) {
        this.patch((s) => ({
          ...s,
          providerName,
          transport: joined.url ? "external" : "webrtc",
          externalUrl: joined.url,
        }));

        await nativeRequest(
          "rtc-create",
          {
            sessionId,
            audio: wantMic,
            video: wantCam,
            screen: false,
            iceServers: parseIceServers(w.policy().VoIP_TeamCollab_Ice_Servers),
            micDevice: devices.microphone,
            speakerDevice: devices.speaker,
            cameraDevice: devices.camera,
          },

          undefined,
          12000,
        );

        if (isStale()) {
          void nativeRequest("rtc-close", { sessionId }).catch(() => {});
          return;
        }

        if (!wantMic) {
          await nativeRequest("rtc-set-mute", { sessionId, muted: true }).catch(() => {});
        }

        if (!isStale() && wantCam) {
          await nativeRequest("rtc-set-camera", {
            sessionId,
            enabled: true,
            device: devices.camera,
          }).catch(() => {});
        }
      } else {
        this.patch((s) => ({
          ...s,
          providerName,
          transport: "external",
          externalUrl: joined.url,
        }));
      }

      if (isStale()) {
        void nativeRequest("rtc-close", { sessionId }).catch(() => {});
        return;
      }

      this.patch((s) => ({ ...s, phase: "connected" }));
      this.startHeartbeat(w, callId);
    } catch (e) {
      if (token !== this.generation) {
        return;
      }

      this.clearTimers();
      this.clearMediaReleases();
      this.activeWorkspace = null;
      this.activeConfig = null;
      this.resetFrameSignals();
      this.state.set(null);
      if (isNativeHelperAvailable()) {
        void nativeRequest("rtc-close", { sessionId }).catch(() => {});
      }

      const notice = reason(e);
      throw new Error(noticeText(notice) || notice.key);
    }
  }

  private startHeartbeat(w: Workspace, callId: string) {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
    }

    this.heartbeatTimer = setInterval(() => {
      const cur = this.state();
      if (!cur || cur.callId !== callId || this.activeWorkspace !== w) {
        return;
      }

      if (w.status() === "expired") {
        void this.leave(false);
        return;
      }

      if (w.status() !== "connected") {
        return;
      }

      void w.client.heartbeatVideoConference(callId).catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Called when workspace connection state changes so conferences handle disconnect & reconnect cleanly.
   */
  async onWorkspaceStatus(w: Workspace, status: string) {
    const cur = this.state();
    if (!cur || this.activeWorkspace !== w) {
      return;
    }

    if (status === "expired") {
      await this.leave(false);
      return;
    }

    if (status === "reconnecting" && cur.phase === "connected") {
      this.patch((s) => ({ ...s, phase: "reconnecting" }));
      return;
    }

    if (status === "connected" && cur.phase === "reconnecting") {
      if (cur.transport === "livekit") {
        await this.reconnectLiveKit(w);
        return;
      }

      const token = this.generation;
      const sid = cur.sessionId;
      const isCurrent = () =>
        token === this.generation &&
        this.activeWorkspace === w &&
        this.state()?.sessionId === sid;
      try {
        await w.client.heartbeatVideoConference(cur.callId).catch(() => {});
        if (!isCurrent()) {
          return;
        }

        if (isCurrent()) {
          this.patch((s) => ({ ...s, phase: "connected", error: "" }));
        }
      } catch {
        if (isCurrent()) {
          this.patch((s) => ({ ...s, phase: "reconnecting" }));
        }
      }
    }
  }

  private scheduleLiveKitReconnect() {
    const cur = this.state();
    const w = this.activeWorkspace;
    if (!cur || !w || cur.transport !== "livekit" || this.livekitReconnecting) {
      return;
    }

    if (this.livekitRetryTimer !== undefined) {
      return;
    }

    if (this.livekitRetryCount >= 3) {
      void this.leave(false);
      return;
    }

    const delay = 2000 * Math.pow(2, this.livekitRetryCount);
    this.livekitRetryCount++;
    const token = this.generation;
    this.livekitRetryTimer = setTimeout(() => {
      this.livekitRetryTimer = undefined;
      if (token !== this.generation || this.activeWorkspace !== w) {
        return;
      }

      void this.reconnectLiveKit(w);
    }, delay);
  }

  private async reconnectLiveKit(w: Workspace) {
    if (this.livekitReconnecting) {
      return;
    }

    const cur = this.state();
    if (!cur || this.activeWorkspace !== w || cur.transport !== "livekit") {
      return;
    }

    if (!isNativeHelperAvailable()) {
      return;
    }

    if (this.livekitRetryTimer !== undefined) {
      clearTimeout(this.livekitRetryTimer);
      this.livekitRetryTimer = undefined;
    }

    this.livekitReconnecting = true;
    const token = this.generation;
    const oldSid = cur.sessionId;
    const nextSid = "conf-" + crypto.randomUUID();
    const isActive = () => token === this.generation && this.activeWorkspace === w;

    try {
      await w.client.heartbeatVideoConference(cur.callId).catch(() => {});
      if (!isActive()) {
        return;
      }

      const freshConfig = await w.client
        .videoConferenceCallConfig(cur.callId)
        .catch(() => null);
      if (!isActive()) {
        return;
      }

      const lk =
        freshConfig?.livekit?.serverUrl && freshConfig?.livekit?.token
          ? freshConfig.livekit
          : this.activeConfig?.livekit;
      if (!lk) {
        throw new Error("LiveKit config unavailable");
      }

      if (freshConfig?.livekit) {
        this.activeConfig = freshConfig;
      }

      const latest = this.state();
      if (!latest) {
        return;
      }

      const devices = selectedDevices();
      this.patch((s) => ({ ...s, sessionId: nextSid, phase: "reconnecting" }));
      await nativeRequest("rtc-close", { sessionId: oldSid }).catch(() => {});
      if (!isActive()) {
        return;
      }

      await nativeRequest(
        "livekit-join",
        {
          sessionId: nextSid,
          serverUrl: lk.serverUrl,
          token: lk.token,
          roomName: lk.roomName ?? latest.callId,
          audio: !latest.muted,
          video: latest.cameraEnabled,
          micDevice: devices.microphone,
          speakerDevice: devices.speaker,
          cameraDevice: devices.camera,
          tls: buildSiteTlsPayload(lk.serverUrl, w.key),
        },

        undefined,
        20000,
      );

      if (!isActive()) {
        void nativeRequest("rtc-close", { sessionId: nextSid }).catch(() => {});
        return;
      }

      const after = this.state();
      if (after?.muted) {
        await nativeRequest("rtc-set-mute", { sessionId: nextSid, muted: true }).catch(
          () => {},
        );
      }

      if (isActive() && after?.cameraEnabled) {
        await nativeRequest("rtc-set-camera", {
          sessionId: nextSid,
          enabled: true,
          device: devices.camera,
        }).catch(() => {});
      }

      if (isActive() && after?.screenShare) {
        await nativeRequest("rtc-set-screen", {
          sessionId: nextSid,
          source: after.screenShare.source,
          fps: 2,
        }).catch(() => {});
      }

      if (isActive()) {
        this.livekitRetryCount = 0;
        this.patch((s) => ({ ...s, phase: "connected", error: "" }));
      }
    } catch {
      if (isActive()) {
        this.patch((s) => ({ ...s, phase: "reconnecting" }));
        this.livekitReconnecting = false;
        this.scheduleLiveKitReconnect();
        return;
      }
    } finally {
      this.livekitReconnecting = false;
    }
  }

  async setMuted(muted: boolean) {
    const cur = this.state();
    const w = this.activeWorkspace;
    if (!cur || !w) {
      return;
    }

    if (muted) {
      this.micRelease?.();
      this.micRelease = undefined;
    } else if (!this.micRelease) {
      this.micRelease = w.mediaUse.begin(["microphone"], cur.callId);
    }

    this.patch((s) => ({ ...s, muted }));
    if (isNativeHelperAvailable()) {
      await nativeRequest("rtc-set-mute", { sessionId: cur.sessionId, muted }).catch(() => {});
    }
  }

  async setCamera(enabled: boolean) {
    const cur = this.state();
    const w = this.activeWorkspace;
    if (!cur || !w) {
      return;
    }

    if (enabled) {
      if (!this.camRelease) {
        this.camRelease = w.mediaUse.begin(["camera"], cur.callId);
      }
    } else {
      this.camRelease?.();
      this.camRelease = undefined;
    }

    if (!enabled) {
      this.localCameraFrame.set("");
    }

    this.patch((s) => ({
      ...s,
      cameraEnabled: enabled,
    }));

    if (isNativeHelperAvailable()) {
      await nativeRequest("rtc-set-camera", {
        sessionId: cur.sessionId,
        enabled,
        device: selectedDevices().camera,
      }).catch(() => {});
    }
  }

  async applyDevices(devices: Partial<Devices>) {
    const cur = this.state();
    if (!cur || !isNativeHelperAvailable()) {
      return;
    }

    await nativeRequest("rtc-set-devices", {
      sessionId: cur.sessionId,
      micDevice: devices.microphone,
      speakerDevice: devices.speaker,
      cameraDevice: devices.camera,
    }).catch(() => {});
  }

  /**
   * Starts or switches screen sharing on the active conference (`SHARE-05` & `E2E-23`).
   * Strictly bound to the conference's originating workspaceKey & callId.
   */
  async shareScreen(source: DisplaySource, initialPreview = "") {
    const cur = this.state();
    const w = this.activeWorkspace;
    if (!cur || !w || (cur.phase !== "connected" && cur.phase !== "reconnecting")) {
      return false;
    }

    if (w.key !== cur.workspaceKey) {
      return false;
    }

    const token = this.generation;
    const sid = cur.sessionId;
    if (!this.screenRelease) {
      this.screenRelease = w.mediaUse.begin(["screen"], cur.callId);
    }

    this.localScreenPreview.set(initialPreview);
    this.patch((s) => ({
      ...s,
      screenEndedReason: "",
      screenShare: {
        workspaceKey: w.key,
        callId: cur.callId,
        source,
        preview: initialPreview,
      },
    }));

    if (isNativeHelperAvailable()) {
      try {
        await nativeRequest("rtc-set-screen", {
          sessionId: sid,
          source,
          fps: 2,
        });
      } catch {
        if (token === this.generation && this.state()?.sessionId === sid) {
          this.clearScreenShare("failed");
        }

        return false;
      }
    }

    return true;
  }

  async stopScreenShare() {
    const cur = this.state();
    if (!cur) {
      return;
    }

    this.clearScreenShare("");

    if (isNativeHelperAvailable()) {
      await nativeRequest("rtc-set-screen", {
        sessionId: cur.sessionId,
        source: null,
      }).catch(() => {});
    }
  }

  private clearScreenShare(reasonText: string) {
    this.screenRelease?.();
    this.screenRelease = undefined;
    this.localScreenPreview.set("");
    this.patch((s) => ({
      ...s,
      screenShare: null,
      screenEndedReason: reasonText,
    }));
  }

  async leave(notifyServer = true) {
    ++this.generation;
    const cur = this.state();
    const w = this.activeWorkspace;
    const peerUid = this.ringingPeerUid;
    this.clearTimers();
    this.clearMediaReleases();
    this.activeWorkspace = null;
    this.activeConfig = null;
    this.resetFrameSignals();
    this.state.set(null);

    if (!cur) {
      return;
    }

    if (isNativeHelperAvailable()) {
      await nativeRequest("rtc-close", { sessionId: cur.sessionId }).catch(() => {});
    }

    if (notifyServer && w && w.status() !== "expired") {
      if (cur.phase === "ringing-out") {
        if (peerUid) {
          w.notifyVideoConference(peerUid, "canceled", {
            callId: cur.callId,
            uid: w.me.id,
            rid: cur.rid,
          });
        }

        await w.client.cancelVideoConference(cur.callId).catch(() => {});
      } else {
        await w.client.leaveVideoConference(cur.callId).catch(() => {});
      }
    }
  }

  private handleNativeEvent(ev: NativeEvent) {
    if (ev.event === "native-exit") {
      if (this.state()) {
        void this.leave(false);
      }

      return;
    }

    const cur = this.state();
    if (!cur || ev.sessionId !== cur.sessionId) {
      return;
    }

    if (ev.event === "rtc-state") {
      const ice = typeof ev.iceState === "string" ? ev.iceState : cur.iceState;
      this.patch((s) => ({
        ...s,
        iceState: ice,
        phase:
          ice === "disconnected" && s.phase === "connected"
            ? "reconnecting"
            : (ice === "connected" || ice === "completed") && s.phase === "reconnecting"
              ? "connected"
              : s.phase,
      }));
    } else if (ev.event === "livekit-state") {
      const st = typeof ev.state === "string" ? ev.state : "";
      const participants = Array.isArray(ev.participants)
        ? (ev.participants as ConferenceParticipant[])
        : cur.participants;
      if (st === "ended") {
        void this.leave(false);
        return;
      }

      if (st === "connected") {
        this.livekitRetryCount = 0;
      }

      batch(() => {
        this.patch((s) => ({
          ...s,
          participants,
          phase:
            st === "connected" ? "connected" : st === "disconnected" ? "reconnecting" : s.phase,
        }));
      });

      if (st === "disconnected") {
        this.scheduleLiveKitReconnect();
      }
    } else if (ev.event === "livekit-participants" && Array.isArray(ev.participants)) {
      this.patch((s) => ({
        ...s,
        participants: ev.participants as ConferenceParticipant[],
      }));
    } else if (ev.event === "rtc-local-frame" && typeof ev.dataUrl === "string") {
      if (ev.kind === "screen") {
        if (cur.screenShare) {
          this.localScreenPreview.set(ev.dataUrl);
        }
      } else if (ev.kind === "video") {
        this.localCameraFrame.set(ev.dataUrl);
      }
    } else if (ev.event === "rtc-remote-frame" && typeof ev.dataUrl === "string") {
      if (ev.kind === "screen") {
        this.remoteScreenFrame.set(ev.dataUrl);
        const nextSource = typeof ev.sourceName === "string" ? ev.sourceName : "";
        if (nextSource && nextSource !== cur.remoteScreenSourceName) {
          this.patch((s) => ({
            ...s,
            remoteScreenSourceName: nextSource,
          }));
        }
      } else if (ev.kind === "video") {
        this.remoteVideoFrame.set(ev.dataUrl);
      }
    } else if (ev.event === "rtc-screen-ended") {
      this.clearScreenShare(typeof ev.reason === "string" ? ev.reason : "source-gone");
    } else if (ev.event === "rtc-camera-ended") {
      this.camRelease?.();
      this.camRelease = undefined;
      this.localCameraFrame.set("");
      this.patch((s) => ({ ...s, cameraEnabled: false }));
    } else if (ev.event === "rtc-closed") {
      if (cur.transport === "livekit") {
        this.patch((s) => ({ ...s, phase: "reconnecting" }));
        this.scheduleLiveKitReconnect();
      } else {
        void this.leave(false);
      }
    }
  }
}

export const conference = new ConferenceController();

export async function inspectConferenceWorkspace(w: Workspace) {
  const [providers, capabilities, joinable] = await Promise.all([
    w.client.videoConferenceProviders().catch(() => []),
    w.client
      .videoConferenceCapabilities()
      .catch<{ providerName: string; capabilities: VideoConferenceCapabilities }>(() => ({
        providerName: "",
        capabilities: {},
      })),
    w.client.videoConferenceJoinable().catch<VideoConferenceItem[]>(() => []),
  ]);

  return { providers, capabilities, joinable };
}
