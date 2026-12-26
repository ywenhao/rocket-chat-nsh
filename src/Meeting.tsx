import {
  cleanup,
  computed,
  effect,
  Image,
  openUrl,
  signal,
  Text,
  View,
  Scroll,
  windowSize,
} from "nsh";
import { Dialog } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import process from "process";
import { t } from "nsh/i18n";
import { conference } from "./conference";
import { DeviceSettings } from "./Capture";
import { selected as selectedDevices } from "./devices";
import { body, note, row, card } from "./ManagementControls";
import { useMountDismiss } from "./overlay";
import {
  SourceList,
  capturePreviewDetails,
  pickerKind,
  screenQueue,
  type DisplaySource,
} from "./screen";
import { palette as c } from "./theme";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

export type Meeting = {
  w: Workspace;
  id: string;
  rid?: string;
  fromScheduledLink?: boolean;
  returnWorkspaceKey?: string;
  autoJoin?: boolean;
  mic?: boolean;
  cam?: boolean;
};

export const meeting = signal<Meeting | null>(null);

export function openMeeting(
  w: Workspace,
  id: string,
  rid?: string,
  options?: {
    fromScheduledLink?: boolean;
    returnWorkspaceKey?: string;
    autoJoin?: boolean;
    mic?: boolean;
    cam?: boolean;
  },
) {
  if (!/^[\w-]{1,160}$/.test(id) || w.status() === "expired") {
    return;
  }

  const current = meeting();

  if (current?.w === w && current?.id === id) {
    return;
  }

  meeting.set({
    w,
    id,
    rid,
    fromScheduledLink: options?.fromScheduledLink,
    returnWorkspaceKey: options?.returnWorkspaceKey,
    autoJoin: options?.autoJoin,
    mic: options?.mic,
    cam: options?.cam,
  });
}

export function ScreenCheck(p: {
  w: Workspace;
  rid: string;
  meeting?: string;
  activeShare?: DisplaySource | null;
  onShare?: (source: DisplaySource, preview: string) => void;
  onStopShare?: () => void;
}) {
  const win = currentWindow();
  const w = p.w;
  const owner = { window: win.id, account: w.key, room: p.rid, meeting: p.meeting };
  const native = pickerKind(process.env) === "portal";
  const items = signal<DisplaySource[]>([]);
  const tab = signal<DisplaySource["kind"]>("screen");
  const preview = signal("");
  const previewSourceName = signal("");
  const selection = signal<DisplaySource | null>(null);
  const busy = signal(false);
  const failed = signal(false);
  const stale = signal(false);
  const list = new SourceList();
  let alive = true;
  let seq = 0;
  const open = signal(false);
  const loaded = signal(false);

  const valid = () =>
    alive &&
    win.state()?.visible !== false &&
    !win.state()?.minimized &&
    w.status() !== "expired" &&
    w.key === owner.account &&
    (!owner.room || w.rooms().some((r) => r.id === owner.room)) &&
    (!owner.meeting || (meeting()?.w === w && meeting()?.id === owner.meeting));

  function clear() {
    seq++;
    screenQueue.cancel(owner);
    open.set(false);
    loaded.set(false);
    items.set([]);
    selection.set(null);
    preview.set("");
    previewSourceName.set("");
    failed.set(false);
    stale.set(false);
    busy.set(false);
  }

  const off = win.on("close", clear);

  cleanup(win.on("closePress", clear));

  effect(() => {
    if (win.state()?.visible === false || win.state()?.minimized) {
      clear();
    }
  });

  cleanup(() => {
    alive = false;
    off();
    clear();
    list.dispose();
  });

  async function refresh(kind: DisplaySource["kind"]) {
    const token = seq;

    try {
      const found = await list.list(kind);
      if (!valid() || token !== seq || !open()) {
        return;
      }

      if (kind === tab()) {
        items.set(found);
        loaded.set(true);
        if (!selection()) {
          failed.set(false);
        }
      }

      const selected = selection();

      if (
        selected?.kind === kind &&
        !found.some(
          (i) =>
            i.id === selected.id &&
            i.name === selected.name &&
            JSON.stringify(i.bounds) === JSON.stringify(selected.bounds),
        )
      ) {
        selection.set(null);
        preview.set("");
        previewSourceName.set("");
        stale.set(true);
      }
    } catch {
      if (token === seq && alive && kind === tab()) {
        items.set([]);
        failed.set(true);
        preview.set("");
        previewSourceName.set("");
      }
    }
  }

  if (!native) {
    const timer = setInterval(() => {
      if (open() && !busy() && valid()) {
        void refresh(tab());
      }
    }, 4200);

    cleanup(() => clearInterval(timer));
  }

  function browse(kind: DisplaySource["kind"]) {
    if (busy()) {
      return;
    }

    seq++;
    open.set(true);
    loaded.set(false);
    tab.set(kind);
    items.set([]);
    failed.set(false);
    stale.set(false);
    selection.set(null);
    preview.set("");
    previewSourceName.set("");
    void refresh(kind);
  }

  async function check(source?: DisplaySource) {
    if (busy() || !valid()) {
      return;
    }

    const request = ++seq;
    failed.set(false);
    stale.set(false);
    busy.set(true);
    preview.set("");
    previewSourceName.set("");
    selection.set(source ?? null);

    let capturedName = source?.name ?? "";
    const image = await screenQueue.request(owner, valid, async (abortSignal) => {
      if (source) {
        const current = (await list.list(source.kind, true)).find(
          (v) =>
            v.id === source.id &&
            v.name === source.name &&
            JSON.stringify(v.bounds) === JSON.stringify(source.bounds),
        );

        if (!current || !valid() || abortSignal.aborted) {
          throw Error("Unavailable");
        }
      }

      const release = w.mediaUse.begin(["screen"], owner.meeting);
      const done = () => release();
      abortSignal.addEventListener("abort", done);

      try {
        const details = await capturePreviewDetails(source, abortSignal);
        if (details === "cancelled") {
          return "cancelled";
        }

        capturedName = details.sourceName || source?.name || "";
        return details.dataUrl;
      } finally {
        abortSignal.removeEventListener("abort", done);
        release();
      }
    });

    if (request !== seq || !valid()) {
      return;
    }

    busy.set(false);

    if (image === "cancelled") {
      clear();
      return;
    }

    failed.set(!image);
    preview.set(image ?? "");
    previewSourceName.set(image ? capturedName : "");
  }

  function commitShare() {
    const img = preview();
    if (!img || !p.onShare) {
      return;
    }

    const src: DisplaySource = selection() ?? {
      kind: "screen",
      id: "portal-stream",
      name: previewSourceName() || t("share.screen"),
    };

    p.onShare(src, img);
  }

  return (
    <View style={card()}>
      <Text style={body()}>{t("share.title")}</Text>
      <Text style={note()}>{t("share.permission")}</Text>

      <If when={p.activeShare}>
        {(active) => (
          <View
            testID="active-screen-share"
            style={{ ...row, justifyContent: "space-between" }}
          >
            <Text style={{ ...body(), fontWeight: 600 }}>
              {t("share.sharingSource", { name: active().name })}
            </Text>

            <If when={p.onStopShare}>
              <Action
                id="share-stop"
                primary
                label={t("share.stop")}
                action={() => p.onStopShare?.()}
              />
            </If>
          </View>
        )}
      </If>

      <View style={row}>
        <If
          when={native}
          else={
            <Each of={["screen", "window"] as const}>
              {(kind) => (
                <Action
                  id={"sources-" + kind()}
                  disabled={busy()}
                  label={t(`share.${kind()}`)}
                  primary={kind() === tab() && open()}
                  action={() => browse(kind())}
                />
              )}
            </Each>
          }
        >
          <Action
            id="select-source"
            disabled={busy()}
            label={t("share.choose")}
            action={() => check()}
          />
        </If>

        <If when={busy() || preview() || open()}>
          <Action
            id="stop-selection"
            label={t(busy() ? "message.cancel" : "share.clear")}
            action={clear}
          />
        </If>
      </View>

      <If when={busy()}>
        <Text style={note()}>{t("share.busy")}</Text>
      </If>

      <If when={open() && loaded() && !items().length && !failed() && !stale()}>
        <Text style={note()}>{t("share.noSources")}</Text>
      </If>

      <Each of={items()} key={(s) => s.id}>
        {(item) => (
          <Action
            id={"source-" + item().id}
            label={item().name}
            primary={selection()?.id === item().id}
            disabled={busy()}
            action={() => check(item())}
          />
        )}
      </Each>

      <If when={failed() || stale()}>
        <Text style={note()}>{t(stale() ? "share.stale" : "share.failed")}</Text>
      </If>

      <If when={previewSourceName()}>
        <Text testID="screen-source-name" style={{ ...body(), fontWeight: 600 }}>
          {previewSourceName()}
        </Text>
      </If>

      <If when={preview()}>
        <Image
          src={preview()}
          testID="local-screen-preview"
          style={{ width: "100%", height: 204, objectFit: "contain", borderRadius: 8 }}
        />

        <If when={p.onShare}>
          <Action
            id="share-start"
            primary
            label={t(p.activeShare ? "share.switchSource" : "share.start")}
            action={commitShare}
          />
        </If>
      </If>
    </View>
  );
}

export function MeetingPanel(p: { item: Meeting; onClosed?: (item: Meeting) => void }) {
  const { w, rid, id } = p.item;
  const win = currentWindow();
  const info = signal<Awaited<ReturnType<typeof w.client.conference>> | null>(null);
  const failed = signal(false);
  const preflightMic = signal(p.item.mic ?? true);
  const preflightCam = signal(p.item.cam ?? false);
  const joining = signal(false);
  const joinError = signal("");
  let work: AbortController | undefined;

  const activeSession = () => {
    const s = conference.state();
    if (!s || s.workspaceKey !== w.key || s.callId !== id) {
      return null;
    }

    if (s.phase === "error" || s.phase === "ended") {
      return null;
    }

    return s;
  };

  const activeSessionId = computed(() => activeSession()?.sessionId ?? "");

  function closePanel() {
    if (meeting() === p.item) {
      meeting.set(null);
      p.onClosed?.(p.item);
    }
  }

  async function leaveAndClose() {
    if (activeSession()) {
      await conference.leave(true);
    }

    closePanel();
  }

  async function joinNow() {
    if (joining()) {
      return;
    }

    const data = info();
    const targetRid = data?.rid || rid || "";
    if (!targetRid) {
      return;
    }

    joining.set(true);
    joinError.set("");

    try {
      await conference.join(w, id, targetRid, {
        title: data?.title,
        providerName: data?.providerName,
        mic: preflightMic(),
        cam: preflightCam(),
      });
    } catch {
      joinError.set(t("call.joinFailed"));
    } finally {
      joining.set(false);
    }
  }

  useMountDismiss(closePanel, 37);
  cleanup(() => work?.abort());
  cleanup(win.on("closePress", closePanel));

  effect(() => {
    if (
      w.status() === "expired" ||
      win.state()?.visible === false ||
      (!!info() && !w.rooms().some((r) => r.id === info()?.rid))
    ) {
      closePanel();
    }
  });

  // Sync device preference changes into active call without re-running on every video frame
  effect(() => {
    const devs = selectedDevices();
    if (activeSessionId()) {
      void conference.applyDevices(devs);
    }
  });

  function load() {
    work?.abort();
    info.set(null);
    failed.set(false);
    const token = (work = new AbortController());
    void w.client
      .conference(id, token.signal)
      .then((data) => {
        if (token.signal.aborted) {
          return;
        }

        if ((rid && rid !== data.rid) || !w.rooms().some((r) => r.id === data.rid)) {
          failed.set(true);
        } else {
          info.set(data);
          if (p.item.autoJoin && data.status < 2 && !activeSession()) {
            void joinNow();
          }
        }
      })
      .catch(() => {
        if (!token.signal.aborted) {
          failed.set(true);
        }
      });
  }

  load();

  return (
    <Dialog
      animation="none"
      testID="meeting-preflight"
      accessibilityLabel={t("desk.ready")}
      onOpenChange={({ open }) => {
        if (!open) {
          closePanel();
        }
      }}
      style={{
        width: Math.min(620, windowSize().width - 30),
        maxHeight: windowSize().height - 44,
        backgroundColor: c().paper,
        margin: "auto",
        borderRadius: 12,
      }}
      backdropStyle={{ backgroundColor: "#0b122080" }}
    >
      <Scroll contentStyle={{ gap: 10, padding: 18 }}>
        <View style={row}>
          <Text style={{ ...body(), fontSize: 17, fontWeight: 600, flex: 1 }}>
            {activeSession() ? t("call.inCall") : t("desk.ready")}
          </Text>

          <If when={activeSession()}>
            <Action id="meeting-minimize" label={t("call.minimize")} action={closePanel} />
            <Action
              id="meeting-leave"
              primary
              label={t("call.leave")}
              action={() => void leaveAndClose()}
            />
          </If>

          <If when={!activeSession()}>
            <Action id="meeting-close" label={t("message.cancel")} action={closePanel} />
          </If>
        </View>

        <Text style={note()}>{w.client.base + " · @" + w.me.profile.username}</Text>

        <If when={failed()}>
          <Text style={body()}>{t("share.invalid")}</Text>
          <Action id="recheck-meeting" label={t("share.retry")} action={load} />
        </If>

        <If when={!failed() && !info() && !activeSession()}>
          <Text style={note()}>{t("room.loading")}</Text>
        </If>

        <If when={activeSession()}>
          {(session) => (
            <View testID="meeting-active-stage" style={{ gap: 10 }}>
              <View style={card()}>
                <Text style={{ ...body(), fontWeight: 600 }}>
                  {[
                    session().title || info()?.title || id,
                    session().providerName,
                    session().phase,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>

                <If when={session().phase === "reconnecting"}>
                  <Text testID="meeting-reconnecting" style={{ ...note(), color: c().accent }}>
                    {t("call.reconnecting")}
                  </Text>
                </If>

                <If when={session().error}>
                  <Text style={{ ...note(), color: c().accent }}>{session().error}</Text>
                </If>

                <If when={session().participants.length > 0}>
                  <Text testID="meeting-participants" style={note()}>
                    {t("call.participants", {
                      names: session()
                        .participants.map((u) => u.name || u.identity)
                        .join(", "),
                    })}
                  </Text>
                </If>

                <View style={row}>
                  <Action
                    id="meeting-mute"
                    primary={session().muted}
                    label={t(session().muted ? "call.unmute" : "call.mute")}
                    action={() => void conference.setMuted(!session().muted)}
                  />

                  <Action
                    id="meeting-camera"
                    primary={session().cameraEnabled}
                    label={t(session().cameraEnabled ? "call.cameraOn" : "call.cameraOff")}
                    action={() => void conference.setCamera(!session().cameraEnabled)}
                  />

                  <If when={session().screenShare}>
                    <Action
                      id="meeting-stop-screen"
                      label={t("share.stop")}
                      action={() => void conference.stopScreenShare()}
                    />
                  </If>

                  <If when={session().externalUrl}>
                    <Action
                      id="meeting-external"
                      label={t("call.openProvider")}
                      action={() => void openUrl(session().externalUrl!).catch(() => {})}
                    />
                  </If>
                </View>
              </View>

              <If when={conference.remoteScreenFrame()}>
                <View style={card()}>
                  <Text style={note()}>
                    {t("call.remoteScreen", {
                      name: session().remoteScreenSourceName || t("share.screen"),
                    })}
                  </Text>

                  <Image
                    testID="remote-screen-frame"
                    src={conference.remoteScreenFrame()}
                    style={{
                      width: "100%",
                      height: 220,
                      objectFit: "contain",
                      borderRadius: 8,
                    }}
                  />
                </View>
              </If>

              <If when={conference.remoteVideoFrame()}>
                <View style={card()}>
                  <Text style={note()}>{t("call.remoteVideo")}</Text>
                  <Image
                    testID="remote-video-frame"
                    src={conference.remoteVideoFrame()}
                    style={{
                      width: "100%",
                      height: 180,
                      objectFit: "contain",
                      borderRadius: 8,
                    }}
                  />
                </View>
              </If>

              <If when={conference.localCameraFrame()}>
                <View style={card()}>
                  <Text style={note()}>{t("call.localVideo")}</Text>
                  <Image
                    testID="local-camera-frame"
                    src={conference.localCameraFrame()}
                    style={{
                      width: "100%",
                      height: 150,
                      objectFit: "contain",
                      borderRadius: 8,
                    }}
                  />
                </View>
              </If>

              <If when={session().screenEndedReason}>
                <Text testID="meeting-screen-ended" style={note()}>
                  {t("share.sourceEnded")}
                </Text>
              </If>

              <ScreenCheck
                w={w}
                rid={session().rid}
                meeting={id}
                activeShare={session().screenShare?.source ?? null}
                onShare={(source, img) => void conference.shareScreen(source, img)}
                onStopShare={() => void conference.stopScreenShare()}
              />

              <DeviceSettings w={w} meeting={id} />
            </View>
          )}
        </If>

        <If when={!activeSession() ? info() : null}>
          {(data) => (
            <View style={{ gap: 10 }}>
              <Text style={body()}>
                {[
                  data().title || w.rooms().find((r) => r.id === data().rid)?.name,
                  data().providerName,
                  id,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>

              <If
                when={data().status < 2}
                else={<Text style={note()}>{t("share.ended")}</Text>}
              >
                <Text style={note()}>{t("share.note")}</Text>

                <View style={card()}>
                  <View style={row}>
                    <Action
                      id="meeting-preflight-mic"
                      primary={preflightMic()}
                      label={t(preflightMic() ? "call.micOn" : "call.micOff")}
                      action={() => preflightMic.set(!preflightMic())}
                    />

                    <Action
                      id="meeting-preflight-cam"
                      primary={preflightCam()}
                      label={t(preflightCam() ? "call.cameraOn" : "call.cameraOff")}
                      action={() => preflightCam.set(!preflightCam())}
                    />

                    <Action
                      id="meeting-join"
                      primary
                      loading={joining()}
                      label={t("call.join")}
                      action={() => void joinNow()}
                    />
                  </View>

                  <If when={joinError()}>
                    <Text style={{ ...note(), color: c().accent }}>{joinError()}</Text>
                  </If>
                </View>

                <DeviceSettings w={w} meeting={id} />
                <ScreenCheck w={w} rid={data().rid} meeting={id} />
              </If>
            </View>
          )}
        </If>
      </Scroll>
    </Dialog>
  );
}
