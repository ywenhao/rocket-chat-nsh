import { signal } from "nsh";
import { chooseDevice, selected as selectedDevices, type Devices } from "./devices";
import {
  isNativeHelperAvailable,
  nativeRequest,
  onNativeEvent,
  type NativeEvent,
} from "./nativeBridge";
import type { Workspace } from "./workspace";

export type VoiceCallDirection = "inbound" | "outbound";

export type VoiceCallKind = "user" | "sip";

export type VoiceCallState =
  | "ringing-in"
  | "ringing-out"
  | "connecting"
  | "active"
  | "reconnecting"
  | "ended";

export interface VoiceCallPeer {
  type: VoiceCallKind;
  id: string;
  displayName: string;
  username?: string;
}

export interface VoiceCallSession {
  callId: string;
  sessionId: string;
  workspaceKey: string;
  direction: VoiceCallDirection;
  peer: VoiceCallPeer;
  state: VoiceCallState;
  muted: boolean;
  held: boolean;
  iceState: string;
  dtmfHistory: string;
  startedAt: number;
  connectedAt?: number;
  endReason?: string;
}

export type DialResult =
  | { ok: true; callId: string }
  | {
      ok: false;
      reason: "pending-incoming-call" | "busy" | "forbidden" | "expired" | "invalid";
    };

interface ServerMediaSignal {
  type?: string;
  callId?: string;
  contractId?: string;
  signedContractId?: string;
  negotiationId?: string;
  role?: string;
  state?: string;
  hangupReason?: string;
  reason?: string;
  caller?: { type?: string; id?: string; displayName?: string; username?: string };
  callee?: { type?: string; id?: string; displayName?: string; username?: string };
  sdp?: { type?: string; sdp?: string };
}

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

let globalIncomingPredicate: (() => boolean) | null = null;

export function setGlobalIncomingPredicate(fn: (() => boolean) | null) {
  globalIncomingPredicate = fn;
}

export function hasGlobalPendingIncoming() {
  return !!globalIncomingPredicate?.();
}

export class MediaCallController {
  readonly activeCall = signal<VoiceCallSession | null>(null);
  readonly registered = signal(false);

  readonly contractId = "nsh-" + crypto.randomUUID();
  private oldContractId?: string;
  private micRelease?: () => void;
  private peerReady: { sessionId: string; promise: Promise<boolean> } | null = null;
  private currentNegotiationId = "";
  private offNative?: () => void;
  private ringPulseTimer?: number;
  private onAttention?: () => void;
  private disposed = false;

  constructor(private readonly w: Workspace) {}

  private ensureNativeListener() {
    if (!this.disposed && !this.offNative) {
      this.offNative = onNativeEvent((ev) => this.handleNativeEvent(ev));
    }
  }

  private clearNativeListener() {
    this.offNative?.();
    this.offNative = undefined;
  }

  attachAttention(fn?: () => void) {
    this.onAttention = fn;
  }

  canCallInternal() {
    return (
      !this.disposed &&
      this.w.status() !== "expired" &&
      !this.w.cachedOffline() &&
      this.w.allowed("allow-internal-voice-calls")
    );
  }

  canDialSip() {
    return (
      !this.disposed &&
      this.w.status() !== "expired" &&
      !this.w.cachedOffline() &&
      this.w.allowed("allow-external-voice-calls")
    );
  }

  hasPendingIncoming() {
    return this.activeCall()?.state === "ringing-in";
  }

  onConnected() {
    if (this.disposed) {
      return;
    }

    if (!this.canCallInternal() && !this.canDialSip()) {
      return;
    }

    this.w.sendMediaSignal({
      type: "register",
      contractId: this.contractId,
      ...(this.oldContractId ? { oldContractId: this.oldContractId } : {}),
    });

    const cur = this.activeCall();
    if (cur && cur.state === "reconnecting") {
      void this.reconnectMedia();
    }
  }

  onDisconnected() {
    this.registered.set(false);
    const cur = this.activeCall();
    if (cur && (cur.state === "active" || cur.state === "connecting")) {
      this.activeCall.set({ ...cur, state: "reconnecting" });
    }
  }

  private startRingAttention() {
    this.stopRingAttention();
    this.onAttention?.();
    this.ringPulseTimer = setInterval(() => {
      if (this.activeCall()?.state === "ringing-in") {
        this.onAttention?.();
      } else {
        this.stopRingAttention();
      }
    }, 3000);
  }

  private stopRingAttention() {
    if (this.ringPulseTimer !== undefined) {
      clearInterval(this.ringPulseTimer);
      this.ringPulseTimer = undefined;
    }
  }

  private releaseLocalAudio() {
    this.micRelease?.();
    this.micRelease = undefined;
  }

  private ensureNativePeer(session: VoiceCallSession): Promise<boolean> {
    if (!isNativeHelperAvailable()) {
      return Promise.resolve(false);
    }

    if (this.peerReady?.sessionId === session.sessionId) {
      return this.peerReady.promise;
    }

    const devs = selectedDevices();
    const sid = session.sessionId;
    const promise = nativeRequest(
      "rtc-create",
      {
        sessionId: sid,
        audio: true,
        video: false,
        screen: false,
        iceServers: parseIceServers(this.w.policy().VoIP_TeamCollab_Ice_Servers),
        micDevice: devs.microphone,
        speakerDevice: devs.speaker,
        cameraDevice: "",
      },

      undefined,
      12000,
    ).then(
      () => {
        if (this.disposed || this.activeCall()?.sessionId !== sid) {
          void nativeRequest("rtc-close", { sessionId: sid }).catch(() => {});
          return false;
        }

        return true;
      },

      () => {
        if (this.peerReady?.sessionId === sid) {
          this.peerReady = null;
        }

        return false;
      },
    );

    this.peerReady = { sessionId: sid, promise };
    return promise;
  }

  /**
   * Starts an outgoing internal user call or SIP call.
   * Rejects cleanly without interrupting any pending incoming call (`WA-030`).
   */
  dial(peer: VoiceCallPeer, globalIncomingPending = false): DialResult {
    if (this.disposed || this.w.status() === "expired") {
      return { ok: false, reason: "expired" };
    }

    if (!peer.id.trim()) {
      return { ok: false, reason: "invalid" };
    }

    if (globalIncomingPending || hasGlobalPendingIncoming() || this.hasPendingIncoming()) {
      return { ok: false, reason: "pending-incoming-call" };
    }

    if (this.activeCall() && this.activeCall()!.state !== "ended") {
      return { ok: false, reason: "busy" };
    }

    if (peer.type === "user" && !this.canCallInternal()) {
      return { ok: false, reason: "forbidden" };
    }

    if (peer.type === "sip" && !this.canDialSip()) {
      return { ok: false, reason: "forbidden" };
    }

    const callId = "vc-" + crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    const session: VoiceCallSession = {
      callId,
      sessionId: "voice-" + crypto.randomUUID(),
      workspaceKey: this.w.key,
      direction: "outbound",
      peer: {
        ...peer,
        id: peer.id.trim(),
        displayName: peer.displayName || peer.username || peer.id.trim(),
      },

      state: "ringing-out",
      muted: false,
      held: false,
      iceState: "new",
      dtmfHistory: "",
      startedAt: Date.now(),
    };

    this.peerReady = null;
    this.ensureNativeListener();
    this.activeCall.set(session);
    this.micRelease = this.w.mediaUse.begin(["microphone"], callId);
    void this.ensureNativePeer(session);

    this.w.sendMediaSignal({
      type: "request-call",
      callId,
      contractId: this.contractId,
      callee: { type: peer.type, id: peer.id.trim() },
      supportedServices: ["webrtc"],
      supportedFeatures: ["hold", "dtmf"],
    });

    return { ok: true, callId };
  }

  async accept() {
    const cur = this.activeCall();
    if (!cur || cur.state !== "ringing-in") {
      return false;
    }

    this.stopRingAttention();
    const updated: VoiceCallSession = { ...cur, state: "connecting" };
    this.activeCall.set(updated);
    if (!this.micRelease) {
      this.micRelease = this.w.mediaUse.begin(["microphone"], cur.callId);
    }

    await this.ensureNativePeer(updated);
    if (this.activeCall()?.callId !== cur.callId) {
      return false;
    }

    this.w.sendMediaSignal({
      type: "answer",
      callId: cur.callId,
      contractId: this.contractId,
      answer: "accept",
    });

    return true;
  }

  reject() {
    const cur = this.activeCall();
    if (!cur || cur.state !== "ringing-in") {
      return;
    }

    this.stopRingAttention();
    this.w.sendMediaSignal({
      type: "answer",
      callId: cur.callId,
      contractId: this.contractId,
      answer: "reject",
    });

    this.teardownLocal("rejected");
  }

  /**
   * Hangs up immediately — releases local audio resources (`mediaUse` & `rc-native` peer)
   * unconditionally even when offline or disconnected (`WA-030`).
   */
  hangup(reasonText = "normal") {
    const cur = this.activeCall();
    if (!cur) {
      return;
    }

    this.stopRingAttention();

    if (this.w.status() === "connected") {
      this.w.sendMediaSignal({
        type: "hangup",
        callId: cur.callId,
        contractId: this.contractId,
        reason: reasonText,
      });
    }

    this.teardownLocal(reasonText);
  }

  async setMuted(muted: boolean) {
    const cur = this.activeCall();
    if (!cur || cur.state === "ended") {
      return;
    }

    this.activeCall.set({ ...cur, muted });
    if (muted) {
      this.releaseLocalAudio();
    } else if (!cur.held && !this.micRelease) {
      this.micRelease = this.w.mediaUse.begin(["microphone"], cur.callId);
    }

    if (isNativeHelperAvailable() && this.peerReady?.sessionId === cur.sessionId) {
      if (await this.peerReady.promise) {
        await nativeRequest("rtc-set-mute", {
          sessionId: cur.sessionId,
          muted,
          held: cur.held,
        }).catch(() => {});
      }
    }

    if (this.w.status() === "connected") {
      this.w.sendMediaSignal({
        type: "local-state",
        callId: cur.callId,
        contractId: this.contractId,
        muted,
        held: cur.held,
      });
    }
  }

  async setHeld(held: boolean) {
    const cur = this.activeCall();
    if (!cur || cur.state === "ended") {
      return;
    }

    this.activeCall.set({ ...cur, held });
    if (held) {
      this.releaseLocalAudio();
    } else if (!cur.muted && !this.micRelease) {
      this.micRelease = this.w.mediaUse.begin(["microphone"], cur.callId);
    }

    if (isNativeHelperAvailable() && this.peerReady?.sessionId === cur.sessionId) {
      if (await this.peerReady.promise) {
        await nativeRequest("rtc-set-mute", {
          sessionId: cur.sessionId,
          muted: cur.muted || held,
          held,
        }).catch(() => {});
      }
    }

    if (this.w.status() === "connected") {
      this.w.sendMediaSignal({
        type: "local-state",
        callId: cur.callId,
        contractId: this.contractId,
        muted: cur.muted,
        held,
      });
    }
  }

  async switchAudioDevices(devices: Partial<Pick<Devices, "microphone" | "speaker">>) {
    if (devices.microphone !== undefined) {
      await chooseDevice("microphone", devices.microphone).catch(() => {});
    }

    if (devices.speaker !== undefined) {
      await chooseDevice("speaker", devices.speaker).catch(() => {});
    }

    const cur = this.activeCall();
    if (!cur || !isNativeHelperAvailable() || this.peerReady?.sessionId !== cur.sessionId) {
      return;
    }

    if (!(await this.peerReady.promise)) {
      return;
    }

    await nativeRequest("rtc-set-devices", {
      sessionId: cur.sessionId,
      micDevice: devices.microphone ?? selectedDevices().microphone,
      speakerDevice: devices.speaker ?? selectedDevices().speaker,
    }).catch(() => {});
  }

  async sendDtmf(digit: string, durationMs = 140) {
    const clean = digit.trim().toUpperCase();
    if (!/^[0-9*#A-D]$/.test(clean)) {
      return false;
    }

    const cur = this.activeCall();
    if (!cur || (cur.state !== "active" && cur.state !== "connecting")) {
      return false;
    }

    this.activeCall.set({
      ...cur,
      dtmfHistory: (cur.dtmfHistory + clean).slice(-32),
    });

    if (isNativeHelperAvailable() && this.peerReady?.sessionId === cur.sessionId) {
      if (await this.peerReady.promise) {
        await nativeRequest("rtc-send-dtmf", {
          sessionId: cur.sessionId,
          digit: clean,
          durationMs,
        }).catch(() => {});
      }
    }

    if (this.w.status() === "connected") {
      this.w.sendMediaSignal({
        type: "dtmf",
        callId: cur.callId,
        contractId: this.contractId,
        dtmf: clean,
        duration: durationMs,
      });
    }

    return true;
  }

  /**
   * Triggers ICE restart and SDP renegotiation after a network interface switch (`WA-030`).
   */
  async reconnectMedia() {
    const cur = this.activeCall();

    if (
      !cur ||
      cur.state === "ended" ||
      cur.state === "ringing-in" ||
      cur.state === "ringing-out"
    ) {
      return false;
    }

    if (this.w.status() !== "connected") {
      return false;
    }

    this.activeCall.set({ ...cur, state: "reconnecting" });
    if (!isNativeHelperAvailable() || this.peerReady?.sessionId !== cur.sessionId) {
      return false;
    }

    if (!(await this.peerReady.promise)) {
      return false;
    }

    try {
      const restarted = await nativeRequest<{ sdp: string; type: string }>(
        "rtc-ice-restart",
        { sessionId: cur.sessionId },
        undefined,
        10000,
      );

      if (this.activeCall()?.callId !== cur.callId || this.w.status() !== "connected") {
        return false;
      }

      this.w.sendMediaSignal({
        type: "negotiation-needed",
        callId: cur.callId,
        contractId: this.contractId,
      });

      this.w.sendMediaSignal({
        type: "local-sdp",
        callId: cur.callId,
        contractId: this.contractId,
        negotiationId: this.currentNegotiationId || "ice-restart-" + Date.now(),
        sdp: { type: "offer", sdp: restarted.sdp },
      });

      return true;
    } catch {
      return false;
    }
  }

  handleSignal(raw: unknown) {
    if (this.disposed || !raw || typeof raw !== "object") {
      return;
    }

    const sig = raw as ServerMediaSignal;
    const type = sig.type;
    if (!type) {
      return;
    }

    if (type === "registered") {
      this.registered.set(true);
      this.oldContractId = this.contractId;
      return;
    }

    if (type === "new" && sig.callId) {
      const existing = this.activeCall();

      if (existing && existing.state !== "ended") {
        // Ignore duplicate `new` replay for the current call; reject distinct concurrent calls.
        if (existing.callId !== sig.callId && sig.role === "callee") {
          this.w.sendMediaSignal({
            type: "answer",
            callId: sig.callId,
            contractId: this.contractId,
            answer: "unavailable",
          });
        }

        return;
      }

      if (sig.role === "callee") {
        const peerType: VoiceCallKind = sig.caller?.type === "sip" ? "sip" : "user";
        const peerId = sig.caller?.id || "unknown";
        const session: VoiceCallSession = {
          callId: sig.callId,
          sessionId: "voice-" + crypto.randomUUID(),
          workspaceKey: this.w.key,
          direction: "inbound",
          peer: {
            type: peerType,
            id: peerId,
            displayName: sig.caller?.displayName || sig.caller?.username || peerId,
            username: sig.caller?.username,
          },

          state: "ringing-in",
          muted: false,
          held: false,
          iceState: "new",
          dtmfHistory: "",
          startedAt: Date.now(),
        };

        this.peerReady = null;
        this.ensureNativeListener();
        this.activeCall.set(session);
        this.startRingAttention();
        this.w.sendMediaSignal({
          type: "answer",
          callId: sig.callId,
          contractId: this.contractId,
          answer: "ack",
        });
      }

      return;
    }

    const cur = this.activeCall();
    if (!cur || (sig.callId && sig.callId !== cur.callId)) {
      return;
    }

    if (type === "rejected-call-request") {
      this.teardownLocal(sig.reason || "rejected");
      return;
    }

    if (type === "notification") {
      // Multi-device coordination (`WA-030`): if another device signed this call, stop ringing immediately!
      if (sig.signedContractId && sig.signedContractId !== this.contractId) {
        this.stopRingAttention();
        this.teardownLocal("answered-elsewhere");
        return;
      }

      if (sig.state === "hangup" || sig.hangupReason) {
        this.teardownLocal(sig.hangupReason || "remote-hangup");
        return;
      }

      if (sig.state === "active") {
        if (cur.state === "ringing-in") {
          // Unaccepted incoming call became active elsewhere -> stop ringing.
          this.stopRingAttention();
          this.teardownLocal("answered-elsewhere");
          return;
        }

        if (cur.state !== "active") {
          this.stopRingAttention();
          this.activeCall.set({
            ...cur,
            state: "active",
            connectedAt: cur.connectedAt ?? Date.now(),
          });
        }
      } else if (sig.state === "accepted" && cur.state === "ringing-out") {
        this.activeCall.set({ ...cur, state: "connecting" });
      }

      return;
    }

    if (type === "request-offer") {
      this.currentNegotiationId = sig.negotiationId || "";
      void this.createAndSendOffer(cur, this.currentNegotiationId);
      return;
    }

    if (type === "remote-sdp" && sig.sdp?.sdp && sig.sdp?.type) {
      this.currentNegotiationId = sig.negotiationId || this.currentNegotiationId;
      void this.applyRemoteSdp(cur, sig.sdp.type, sig.sdp.sdp, this.currentNegotiationId);
    }
  }

  private async createAndSendOffer(session: VoiceCallSession, negotiationId: string) {
    const ready = await this.ensureNativePeer(session);
    if (!ready || this.activeCall()?.callId !== session.callId) {
      return;
    }

    try {
      const offer = await nativeRequest<{ sdp: string; type: string }>(
        "rtc-create-offer",
        {
          sessionId: session.sessionId,
          audio: true,
          video: false,
          screen: false,
        },

        undefined,
        10000,
      );

      if (this.activeCall()?.callId !== session.callId) {
        return;
      }

      this.w.sendMediaSignal({
        type: "local-sdp",
        callId: session.callId,
        contractId: this.contractId,
        negotiationId,
        sdp: { type: "offer", sdp: offer.sdp },
      });
    } catch {
      if (this.activeCall()?.callId === session.callId) {
        this.hangup("sdp-failed");
      }
    }
  }

  private async applyRemoteSdp(
    session: VoiceCallSession,
    sdpType: string,
    sdp: string,
    negotiationId: string,
  ) {
    const ready = await this.ensureNativePeer(session);
    if (!ready || this.activeCall()?.callId !== session.callId) {
      return;
    }

    try {
      if (sdpType === "offer") {
        const answer = await nativeRequest<{ sdp: string; type: string }>(
          "rtc-accept-offer",
          { sessionId: session.sessionId, sdp },
          undefined,
          10000,
        );

        if (this.activeCall()?.callId !== session.callId) {
          return;
        }

        this.w.sendMediaSignal({
          type: "local-sdp",
          callId: session.callId,
          contractId: this.contractId,
          negotiationId,
          sdp: { type: "answer", sdp: answer.sdp },
        });
      } else if (sdpType === "answer") {
        await nativeRequest(
          "rtc-accept-answer",
          { sessionId: session.sessionId, sdp },
          undefined,
          10000,
        );
      }

      const latest = this.activeCall();

      if (latest?.callId === session.callId && latest.state === "reconnecting") {
        this.activeCall.set({
          ...latest,
          state: "active",
          connectedAt: latest.connectedAt ?? Date.now(),
        });
      }
    } catch {
      if (this.activeCall()?.callId === session.callId) {
        this.hangup("sdp-failed");
      }
    }
  }

  private handleNativeEvent(ev: NativeEvent) {
    if (ev.event === "native-exit") {
      if (this.activeCall()) {
        this.teardownLocal("native-exit");
      }

      return;
    }

    const cur = this.activeCall();
    if (!cur || ev.sessionId !== cur.sessionId) {
      return;
    }

    if (ev.event === "rtc-closed") {
      this.peerReady = null;
      this.teardownLocal("rtc-closed");
      return;
    }

    if (ev.event === "rtc-state") {
      const ice = typeof ev.iceState === "string" ? ev.iceState : cur.iceState;
      const connected = ev.connected === true;
      let nextState = cur.state;

      if (
        connected &&
        (cur.state === "connecting" ||
          cur.state === "reconnecting" ||
          cur.state === "ringing-out")
      ) {
        nextState = "active";
      } else if (ice === "disconnected" && cur.state === "active") {
        nextState = "reconnecting";
      }

      const nextConnectedAt =
        nextState === "active" ? (cur.connectedAt ?? Date.now()) : cur.connectedAt;

      if (
        ice === cur.iceState &&
        nextState === cur.state &&
        nextConnectedAt === cur.connectedAt
      ) {
        return;
      }

      this.activeCall.set({
        ...cur,
        iceState: ice,
        state: nextState,
        connectedAt: nextConnectedAt,
      });
    }
  }

  private teardownLocal(endReason: string) {
    const cur = this.activeCall();
    const hadPeer = !!this.peerReady;
    this.stopRingAttention();
    this.releaseLocalAudio();
    this.clearNativeListener();
    this.peerReady = null;
    this.activeCall.set(null);

    if (
      cur &&
      hadPeer &&
      endReason !== "native-exit" &&
      endReason !== "rtc-closed" &&
      isNativeHelperAvailable()
    ) {
      void nativeRequest("rtc-close", { sessionId: cur.sessionId }).catch(() => {});
    }
  }

  close() {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.teardownLocal("workspace-closed");
    this.clearNativeListener();
  }
}
