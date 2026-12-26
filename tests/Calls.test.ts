import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { ConferenceController, inspectConferenceWorkspace } from "../src/conference";
import { Ringing } from "../src/desktopAlerts";
import { MediaUse } from "../src/devices";
import { MediaCallController, setGlobalIncomingPredicate } from "../src/mediaCall";
import {
  setNativeBridgeTransport,
  type NativeEvent,
  type NativeTransport,
} from "../src/nativeBridge";
import {
  parseMacOsLaunchServices,
  parsePhoneLink,
  parseWindowsAssociation,
} from "../src/phone";
import { capturePreviewDetails, ScreenQueue, type DisplaySource } from "../src/screen";
import type { Status } from "../src/protocol";
import type { Workspace } from "../src/workspace";

const TINY_JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgK";

function createNativeMock() {
  const listeners = new Set<(ev: NativeEvent) => void>();
  const calls: { cmd: string; params: Record<string, unknown> }[] = [];
  let customHandler:
    | ((cmd: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>)
    | undefined;

  const transport: NativeTransport = {
    async request<T>(
      cmd: string,
      params: Record<string, unknown> = {},
      abortSignal?: AbortSignal,
    ) {
      calls.push({ cmd, params });
      if (customHandler) {
        return (await customHandler(cmd, params, abortSignal)) as T;
      }

      if (cmd === "rtc-create-offer" || cmd === "rtc-ice-restart") {
        return {
          sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\nm=audio 9 RTP/AVP 111\r\n",
          type: "offer",
        } as T;
      }

      if (cmd === "rtc-accept-offer") {
        return {
          sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\nm=audio 9 RTP/AVP 111\r\n",
          type: "answer",
        } as T;
      }

      if (cmd === "screen-frame") {
        return { dataUrl: TINY_JPEG, sourceName: "IDE Window" } as T;
      }

      return { ok: true } as T;
    },

    onEvent(listener) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },

    close() {
      listeners.clear();
    },
  };

  return {
    transport,
    calls,
    setHandler(
      fn: (
        cmd: string,
        params: Record<string, unknown>,
        signal?: AbortSignal,
      ) => Promise<unknown>,
    ) {
      customHandler = fn;
    },

    emit(ev: NativeEvent) {
      for (const listener of listeners) {
        listener(ev);
      }
    },
  };
}

function fakeWorkspace(
  key: string,
  base: string,
  grants: string[] = ["allow-internal-voice-calls", "allow-external-voice-calls"],
) {
  const status = signal<Status>("connected");
  const mediaUse = new MediaUse();
  const sentSignals: Record<string, unknown>[] = [];
  const sentConfNotifies: {
    targetUid: string;
    action: string;
    params: Record<string, string>;
  }[] = [];
  const restCalls: string[] = [];

  const mock = {
    key,
    me: { id: "u-" + key, name: "User " + key, profile: { username: "user_" + key } },
    status,
    cachedOffline: () => false,
    mediaUse,
    policy: () => ({ VoIP_TeamCollab_Ice_Servers: '["stun:stun.l.google.com:19302"]' }),
    allowed: (perm: string) => grants.includes(perm),
    displayName: () => base,
    sendMediaSignal(payload: Record<string, unknown>) {
      sentSignals.push(payload);
    },

    notifyVideoConference(
      targetUid: string,
      action: string,
      params: { callId: string; uid: string; rid: string },
    ) {
      sentConfNotifies.push({ targetUid, action, params });
    },

    client: {
      base,
      async videoConferenceProviders() {
        restCalls.push("providers");
        return [{ key: "livekit", label: "LiveKit" }];
      },

      async videoConferenceCapabilities() {
        restCalls.push("capabilities");

        return { providerName: "livekit", capabilities: { mic: true, cam: true, title: true } };
      },

      async videoConferenceJoinable() {
        restCalls.push("joinable");
        return [];
      },

      async startVideoConference(rid: string, title?: string) {
        restCalls.push("start:" + rid + ":" + (title ?? ""));

        return { type: "videoconference", callId: "call-1", rid, providerName: "livekit" };
      },

      async joinVideoConference(callId: string) {
        restCalls.push("join:" + callId);

        return { url: "", providerName: "livekit" };
      },

      async videoConferenceCallConfig(callId: string) {
        restCalls.push("callConfig:" + callId);

        return {
          providerName: "livekit",
          livekit: { serverUrl: "wss://lk.example.test", token: "jwt-token", roomName: callId },
        };
      },

      async heartbeatVideoConference(callId: string) {
        restCalls.push("heartbeat:" + callId);
      },

      async leaveVideoConference(callId: string) {
        restCalls.push("leave:" + callId);
      },

      async cancelVideoConference(callId: string) {
        restCalls.push("cancel:" + callId);
      },

      async declineVideoConference(callId: string) {
        restCalls.push("decline:" + callId);
      },

      async ringVideoConference(callId: string, userId: string) {
        restCalls.push("ring:" + callId + ":" + userId);
      },
    },
  };

  return {
    w: mock as unknown as Workspace,
    status,
    mediaUse,
    sentSignals,
    sentConfNotifies,
    restCalls,
  };
}

test("L481: native screen capture returns source name without GJS and honors cancellation", async () => {
  const native = createNativeMock();
  setNativeBridgeTransport(native.transport);

  try {
    const src: DisplaySource = { kind: "window", id: "0x42", name: "Editor Window" };
    const frame = await capturePreviewDetails(src, new AbortController().signal);
    expect(frame !== "cancelled" && frame.dataUrl).toBe(TINY_JPEG);
    expect(frame !== "cancelled" && frame.sourceName).toBe("IDE Window");

    native.setHandler(async () => ({ cancelled: true }));
    const cancelled = await capturePreviewDetails(undefined, new AbortController().signal);
    expect(cancelled).toBe("cancelled");
  } finally {
    setNativeBridgeTransport(null);
  }
});

test("WA-029, WR-017, SHARE-05 & E2E-23: conference lifecycle, reconnect, cross-workspace screen share isolation and source-gone cleanup", async () => {
  const native = createNativeMock();
  setNativeBridgeTransport(native.transport);
  const conf = new ConferenceController();
  const wsA = fakeWorkspace("ws-a", "https://alpha.chat");
  const wsB = fakeWorkspace("ws-b", "https://beta.chat");

  try {
    // 1. Discover workspace conference provider & capabilities.
    const meta = await inspectConferenceWorkspace(wsA.w);
    expect(meta.providers[0]?.key).toBe("livekit");
    expect(meta.capabilities.capabilities.title).toBe(true);

    // 2. Start & join native LiveKit conference on workspace A.
    const callId = await conf.startAndJoin(wsA.w, "room-1", {
      title: "Architecture Sync",
      mic: true,
      cam: true,
    });

    expect(callId).toBe("call-1");
    expect(conf.state()?.transport).toBe("livekit");
    expect(conf.state()?.phase).toBe("connected");
    expect(wsA.mediaUse.active()).toEqual(["microphone", "camera"]);

    // 3. Receive participant update & remote video frame.
    const sid = conf.state()!.sessionId;
    native.emit({
      event: "livekit-participants",
      sessionId: sid,
      participants: [{ sid: "p1", identity: "bob", name: "Bob" }],
    });

    native.emit({
      event: "rtc-remote-frame",
      sessionId: sid,
      kind: "video",
      dataUrl: TINY_JPEG,
    });

    expect(conf.state()?.participants.length).toBe(1);
    expect(conf.state()?.remoteVideoFrame).toBe(TINY_JPEG);

    // 4. Share a specific window (SHARE-05) and verify remote sees source name.
    const editorWindow: DisplaySource = { kind: "window", id: "0x100", name: "Design Spec" };
    expect(await conf.shareScreen(editorWindow, TINY_JPEG)).toBe(true);
    expect(conf.state()?.screenShare?.workspaceKey).toBe("ws-a");
    expect(conf.state()?.screenShare?.source.name).toBe("Design Spec");
    expect(wsA.mediaUse.active()).toEqual(["microphone", "camera", "screen"]);

    // 5. Simulate DDP disconnect & reconnect -> conference transitions cleanly and resumes heartbeat.
    wsA.status.set("reconnecting");
    await conf.onWorkspaceStatus(wsA.w, "reconnecting");
    expect(conf.state()?.phase).toBe("reconnecting");
    wsA.status.set("connected");
    await conf.onWorkspaceStatus(wsA.w, "connected");
    expect(conf.state()?.phase).toBe("connected");
    expect(wsA.restCalls.includes("heartbeat:call-1")).toBe(true);

    // 6. E2E-23: While sharing on wsA, wsB starts a screen selection and cancels it.
    //    wsA's screen share stays bound to wsA; wsB holds zero media resources after cancel.
    const queue = new ScreenQueue(5000);
    const ownerB = { window: "main", account: wsB.w.key, room: "room-b" };
    let wsBReleased = false;
    const reqB = queue.request(
      ownerB,
      () => true,
      async (abortSig) => {
        const release = wsB.mediaUse.begin(["screen"]);
        abortSig.addEventListener("abort", () => {
          release();
          wsBReleased = true;
        });

        return await new Promise<string>(() => {});
      },
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(wsB.mediaUse.active()).toEqual(["screen"]);
    queue.cancel(ownerB);
    expect(await reqB).toBe(null);
    expect(wsBReleased).toBe(true);
    expect(wsB.mediaUse.active()).toEqual([]);

    // 7. Shared window closes (`source-gone`) -> screen share stops and releases `screen` mediaUse.
    native.emit({
      event: "rtc-screen-ended",
      sessionId: conf.state()!.sessionId,
      reason: "source-gone",
    });
    expect(conf.state()?.screenShare).toBe(null);
    expect(conf.state()?.screenEndedReason).toBe("source-gone");
    expect(wsA.mediaUse.active()).toEqual(["microphone", "camera"]);

    // 8. Leave conference -> releases all remaining media resources and notifies server.
    await conf.leave(true);
    expect(conf.state()).toBe(null);
    expect(wsA.mediaUse.active()).toEqual([]);
    expect(wsA.restCalls.includes("leave:call-1")).toBe(true);
  } finally {
    conf.dispose();
    setNativeBridgeTransport(null);
  }
});

test("E2E-20: continuous attention persists across two incoming calls until the last call ends", async () => {
  const native = createNativeMock();
  setNativeBridgeTransport(native.transport);
  const conf = new ConferenceController();
  const wsA = fakeWorkspace("ws-1", "https://one.chat");
  const wsB = fakeWorkspace("ws-2", "https://two.chat");

  let attentionPulses = 0;
  let currentCalls: {
    w: Workspace;
    call: { callId: string; rid: string; uid: string; action: string };
  }[] = [];
  const ringing = new Ringing<Workspace>(
    () => {
      attentionPulses++;
    },

    (list) => {
      currentCalls = list;
    },
  );

  try {
    // Two simultaneous incoming calls arrive.
    ringing.update(
      wsA.w,
      { rid: "r1", callId: "c1", uid: "caller-1", action: "call" },
      wsA.w.me.id,
      true,
    );

    ringing.update(
      wsB.w,
      { rid: "r2", callId: "c2", uid: "caller-2", action: "call" },
      wsB.w.me.id,
      true,
    );

    expect(currentCalls.length).toBe(2);
    expect(attentionPulses).toBe(1);

    // Dismissing/declining first call keeps the second call ringing!
    ringing.clear(wsA.w, "r1", "c1");
    await conf.declineIncoming(wsA.w, { callId: "c1", rid: "r1", uid: "caller-1" });
    expect(currentCalls.length).toBe(1);
    expect(currentCalls[0].call.callId).toBe("c2");
    expect(wsA.restCalls.includes("decline:c1")).toBe(true);

    // Accepting the second call clears ringing and joins; hanging up releases all media.
    ringing.clear(wsB.w, "r2", "c2");
    await conf.acceptIncoming(wsB.w, { callId: "c2", rid: "r2", uid: "caller-2" });
    expect(currentCalls.length).toBe(0);
    expect(conf.state()?.callId).toBe("c2");
    expect(wsB.mediaUse.active()).toEqual(["microphone"]);

    await conf.leave(true);
    expect(conf.state()).toBe(null);
    expect(wsB.mediaUse.active()).toEqual([]);
  } finally {
    ringing.clear();
    conf.dispose();
    setNativeBridgeTransport(null);
  }
});

test("WA-030: internal voice & SIP calls, multi-device signedContractId, anti-interruption, DTMF, ICE restart and offline hangup", async () => {
  const native = createNativeMock();
  setNativeBridgeTransport(native.transport);
  const ws = fakeWorkspace("voice-ws", "https://voip.corp");
  const device1 = new MediaCallController(ws.w);
  const device2 = new MediaCallController(ws.w);
  let device2Attention = 0;
  device2.attachAttention(() => {
    device2Attention++;
  });

  try {
    // 1. Register on DDP connect.
    device1.onConnected();
    expect(
      ws.sentSignals.some((s) => s.type === "register" && s.contractId === device1.contractId),
    ).toBe(true);
    device1.handleSignal({ type: "registered" });
    expect(device1.registered()).toBe(true);

    // 2. Incoming call arrives on BOTH devices of the same account.
    const incomingSignal = {
      type: "new",
      callId: "inc-1",
      role: "callee",
      caller: { type: "user", id: "u-bob", displayName: "Bob", username: "bob" },
    };

    device1.handleSignal(incomingSignal);
    device2.handleSignal(incomingSignal);
    expect(device1.activeCall()?.state).toBe("ringing-in");
    expect(device2.activeCall()?.state).toBe("ringing-in");
    expect(device2Attention).toBe(1);

    // 3. Anti-interruption: while an incoming call is pending, a new outgoing user or SIP dial MUST fail without interrupting!
    const blockedUser = device1.dial({ type: "user", id: "u-charlie", displayName: "Charlie" });
    const blockedSip = device1.dial({
      type: "sip",
      id: "+15551234567",
      displayName: "+15551234567",
    });

    expect(blockedUser).toEqual({ ok: false, reason: "pending-incoming-call" });
    expect(blockedSip).toEqual({ ok: false, reason: "pending-incoming-call" });
    expect(device1.activeCall()?.callId).toBe("inc-1");
    expect(device1.activeCall()?.state).toBe("ringing-in");

    // 4. Device 1 accepts -> Device 2 receives signedContractId from Device 1 and stops ringing immediately!
    expect(await device1.accept()).toBe(true);
    device2.handleSignal({
      type: "notification",
      callId: "inc-1",
      signedContractId: device1.contractId,
      state: "accepted",
    });

    expect(device2.activeCall()).toBe(null);

    // 5. SDP offer/answer exchange & ICE connected -> active state.
    device1.handleSignal({ type: "request-offer", callId: "inc-1", negotiationId: "neg-1" });
    await new Promise((r) => setTimeout(r, 15));
    expect(
      ws.sentSignals.some((s) => s.type === "local-sdp" && s.negotiationId === "neg-1"),
    ).toBe(true);
    device1.handleSignal({
      type: "remote-sdp",
      callId: "inc-1",
      negotiationId: "neg-1",
      sdp: { type: "answer", sdp: "v=0\r\nm=audio 9 RTP/AVP 111\r\n" },
    });

    native.emit({
      event: "rtc-state",
      sessionId: device1.activeCall()!.sessionId,
      iceState: "connected",
      connected: true,
    });

    expect(device1.activeCall()?.state).toBe("active");
    expect(ws.mediaUse.active()).toEqual(["microphone"]);

    // 6. Mute, hold, audio device switch, DTMF.
    await device1.setMuted(true);
    expect(device1.activeCall()?.muted).toBe(true);
    expect(ws.mediaUse.active()).toEqual([]);
    await device1.setMuted(false);
    expect(ws.mediaUse.active()).toEqual(["microphone"]);

    await device1.switchAudioDevices({ microphone: "usb-mic", speaker: "usb-headset" });
    expect(
      native.calls.some(
        (c) =>
          c.cmd === "rtc-set-devices" &&
          c.params.micDevice === "usb-mic" &&
          c.params.speakerDevice === "usb-headset",
      ),
    ).toBe(true);

    expect(await device1.sendDtmf("9")).toBe(true);
    expect(await device1.sendDtmf("#")).toBe(true);
    expect(await device1.sendDtmf("Z")).toBe(false);
    expect(device1.activeCall()?.dtmfHistory).toBe("9#");
    expect(ws.sentSignals.some((s) => s.type === "dtmf" && s.dtmf === "9")).toBe(true);

    // 7. Network switch triggers ICE restart renegotiation.
    expect(await device1.reconnectMedia()).toBe(true);
    expect(native.calls.some((c) => c.cmd === "rtc-ice-restart")).toBe(true);
    expect(ws.sentSignals.some((s) => s.type === "negotiation-needed")).toBe(true);

    // 8. Offline hangup MUST unconditionally release local audio (`mediaUse`) and close native peer!
    ws.status.set("reconnecting");
    device1.onDisconnected();
    expect(device1.activeCall()?.state).toBe("reconnecting");
    const sessionId = device1.activeCall()!.sessionId;
    device1.hangup();
    expect(device1.activeCall()).toBe(null);
    expect(ws.mediaUse.active()).toEqual([]);
    expect(
      native.calls.some((c) => c.cmd === "rtc-close" && c.params.sessionId === sessionId),
    ).toBe(true);

    // 9. SIP outbound dial succeeds when no incoming call is pending.
    ws.status.set("connected");
    const sipDial = device1.dial({ type: "sip", id: "+15550199", displayName: "+15550199" });
    expect(sipDial.ok).toBe(true);
    expect(device1.activeCall()?.peer.type).toBe("sip");
    device1.hangup();
    expect(ws.mediaUse.active()).toEqual([]);
  } finally {
    device1.close();
    device2.close();
    setNativeBridgeTransport(null);
  }
});

test("TEL-01: cross-platform Windows and macOS tel/callto association parsing", () => {
  const winMatch = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\tel\\UserChoice
    ProgId    REG_SZ    RocketChatNSH.Phone
`;
  const winOther = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\tel\\UserChoice
    ProgId    REG_SZ    TeamsURL
`;
  expect(parseWindowsAssociation(winMatch, "tel")).toEqual({
    scheme: "tel",
    status: "pass",
    handler: "RocketChatNSH.Phone",
  });

  expect(parseWindowsAssociation(winOther, "tel")).toEqual({
    scheme: "tel",
    status: "fail",
    handler: "TeamsURL",
  });

  expect(parseWindowsAssociation("", "callto")).toEqual({
    scheme: "callto",
    status: "unknown",
    handler: "",
  });

  const macJson = JSON.stringify({
    LSHandlers: [
      { LSHandlerURLScheme: "tel", LSHandlerRoleAll: "io.github.ywenhao.rocketchatnsh" },
      { LSHandlerURLScheme: "callto", LSHandlerRoleAll: "com.apple.facetime" },
    ],
  });

  expect(parseMacOsLaunchServices(macJson, "tel")).toEqual({
    scheme: "tel",
    status: "pass",
    handler: "io.github.ywenhao.rocketchatnsh",
  });

  expect(parseMacOsLaunchServices(macJson, "callto")).toEqual({
    scheme: "callto",
    status: "fail",
    handler: "com.apple.facetime",
  });

  expect(parsePhoneLink("callto:+1 (555) 234-5678")?.number).toBe("+15552345678");

  // Windows REG_EXPAND_SZ and strict ProgId equality (reject prefix spoofing)
  const winExpand = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\callto\\UserChoice
    ProgId    REG_EXPAND_SZ    RocketChatNSH.Phone
`;
  const winSpoof = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\tel\\UserChoice
    ProgId    REG_SZ    RocketChatNSH.Phone.Fake
`;
  expect(parseWindowsAssociation(winExpand, "callto").status).toBe("pass");
  expect(parseWindowsAssociation(winSpoof, "tel").status).toBe("fail");

  // macOS XML plist with <data>, <date>, and "-" default handler entries
  const macXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>LSHandlers</key>
  <array>
    <dict>
      <key>LSHandlerURLScheme</key>
      <string>tel</string>
      <key>LSHandlerRoleAll</key>
      <string>io.github.ywenhao.rocketchatnsh</string>
      <key>LSHandlerPreferredVersions</key>
      <dict><key>LSHandlerRoleAll</key><string>-</string></dict>
      <key>LSHandlerModificationDate</key>
      <date>2026-12-26T00:00:00Z</date>
      <key>LSHandlerBlob</key>
      <data>AQID</data>
    </dict>
    <dict>
      <key>LSHandlerURLScheme</key>
      <string>callto</string>
      <key>LSHandlerRoleAll</key>
      <string>-</string>
    </dict>
  </array>
</dict>
</plist>`;
  expect(parseMacOsLaunchServices(macXml, "tel")).toEqual({
    scheme: "tel",
    status: "pass",
    handler: "io.github.ywenhao.rocketchatnsh",
  });

  expect(parseMacOsLaunchServices(macXml, "callto")).toEqual({
    scheme: "callto",
    status: "unknown",
    handler: "",
  });
});

test("Direct outgoing conference ring accepted joins without cancelling call on server", async () => {
  const native = createNativeMock();
  setNativeBridgeTransport(native.transport);
  const conf = new ConferenceController();
  const ws = fakeWorkspace("direct-ws", "https://direct.chat");
  ws.w.client.startVideoConference = async (rid: string) => {
    ws.restCalls.push("start-direct:" + rid);

    return {
      type: "direct",
      callId: "direct-1",
      rid,
      calleeId: "u-peer",
      providerName: "livekit",
    };
  };

  try {
    const callId = await conf.startAndJoin(ws.w, "dm-1", {
      peerUid: "u-peer",
      mic: true,
      cam: false,
      allowRinging: true,
    });

    expect(callId).toBe("direct-1");
    expect(conf.state()?.phase).toBe("ringing-out");

    conf.handleRingSignal(ws.w, {
      rid: "dm-1",
      callId: "direct-1",
      uid: "u-peer",
      action: "accepted",
    });

    await new Promise((r) => setTimeout(r, 25));

    expect(conf.state()?.phase).toBe("connected");
    expect(
      ws.sentConfNotifies.some((n) => n.targetUid === "u-peer" && n.action === "confirmed"),
    ).toBe(true);
    expect(ws.restCalls.includes("join:direct-1")).toBe(true);
    expect(ws.restCalls.includes("cancel:direct-1")).toBe(false);
    await conf.leave(true);
  } finally {
    conf.dispose();
    setNativeBridgeTransport(null);
  }
});

test("Global incoming call predicate blocks cross-workspace internal user dial", () => {
  const ws = fakeWorkspace("cross-ws", "https://cross.chat");
  const controller = new MediaCallController(ws.w);
  setGlobalIncomingPredicate(() => true);

  try {
    const blocked = controller.dial({ type: "user", id: "u-2", displayName: "User 2" });
    expect(blocked).toEqual({ ok: false, reason: "pending-incoming-call" });
    expect(controller.activeCall()).toBe(null);
  } finally {
    setGlobalIncomingPredicate(null);
    controller.close();
  }
});

test("ConferenceController releases camera on rtc-camera-ended and applies initial camera/mute on LiveKit join", async () => {
  const native = createNativeMock();
  setNativeBridgeTransport(native.transport);
  const ws = fakeWorkspace("lk-cam", "https://lk.chat");
  const conf = new ConferenceController();

  try {
    await conf.join(ws.w, "room-1", "call-lk-1", {
      cam: true,
      mic: false,
      title: "Standup",
    });

    const sid = conf.state()!.sessionId;
    expect(
      native.calls.some(
        (c) =>
          c.cmd === "rtc-set-mute" && c.params.sessionId === sid && c.params.muted === true,
      ),
    ).toBe(true);
    expect(
      native.calls.some(
        (c) =>
          c.cmd === "rtc-set-camera" && c.params.sessionId === sid && c.params.enabled === true,
      ),
    ).toBe(true);
    expect(ws.mediaUse.active()).toEqual(["camera"]);

    native.emit({ event: "rtc-camera-ended", sessionId: sid });
    expect(conf.state()?.cameraEnabled).toBe(false);
    expect(conf.state()?.localCameraFrame).toBe("");
    expect(ws.mediaUse.active()).toEqual([]);

    await conf.leave(false);
  } finally {
    conf.dispose();
    setNativeBridgeTransport(null);
  }
});
