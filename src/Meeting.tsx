import { cleanup, effect, Image, signal, Text, View, Scroll, windowSize } from "nsh";
import { Dialog } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import process from "process";
import { t } from "nsh/i18n";
import { palette as c } from "./theme";
import { useMountDismiss } from "./overlay";
import { Action } from "./ui";
import { body, note, row, card } from "./ManagementControls";
import { DeviceSettings } from "./Capture";
import { SourceList, capturePreview, pickerKind, screenQueue, type DisplaySource } from "./screen";
import type { Workspace } from "./workspace";

type Meeting = { w: Workspace; id: string; rid?: string };
export const meeting = signal<Meeting | null>(null);
export function openMeeting(w: Workspace, id: string, rid?: string) {
  if (!/^[\w-]{1,160}$/.test(id) || w.status() === "expired") return;
  if (meeting()?.w === w && meeting()?.id === id) return;
  meeting.set({ w, id, rid });
}
export function ScreenCheck(p: { w: Workspace; rid: string; meeting?: string }) {
  const win = currentWindow(),
    w = p.w;
  const owner = { window: win.id, account: w.key, room: p.rid, meeting: p.meeting };
  const native = pickerKind(process.env) === "portal";
  const items = signal<DisplaySource[]>([]),
    tab = signal<DisplaySource["kind"]>("screen");
  const preview = signal(""),
    selection = signal<DisplaySource | null>(null),
    busy = signal(false),
    failed = signal(false),
    stale = signal(false);
  const list = new SourceList();
  let alive = true,
    seq = 0;
  const open = signal(false),
    loaded = signal(false);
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
    failed.set(false);
    stale.set(false);
    busy.set(false);
  }
  const off = win.on("close", clear);
  cleanup(win.on("closePress", clear));
  effect(() => {
    if (win.state()?.visible === false || win.state()?.minimized) clear();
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
      if (!valid() || token !== seq || !open()) return;
      if (kind === tab()) {
        items.set(found);
        loaded.set(true);
        if (!selection()) failed.set(false);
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
        stale.set(true);
      }
    } catch {
      if (token === seq && alive && kind === tab()) {
        items.set([]);
        failed.set(true);
        preview.set("");
      }
    }
  }
  if (!native) {
    const timer = setInterval(() => {
      if (open() && !busy() && valid()) void refresh(tab());
    }, 4200);
    cleanup(() => clearInterval(timer));
  }
  function browse(kind: DisplaySource["kind"]) {
    if (busy()) return;
    seq++;
    open.set(true);
    loaded.set(false);
    tab.set(kind);
    items.set([]);
    failed.set(false);
    stale.set(false);
    selection.set(null);
    preview.set("");
    void refresh(kind);
  }
  async function check(source?: DisplaySource) {
    if (busy() || !valid()) return;
    const request = ++seq;
    failed.set(false);
    stale.set(false);
    busy.set(true);
    preview.set("");
    selection.set(source ?? null);
    const image = await screenQueue.request(owner, valid, async (signal) => {
      if (source) {
        const current = (await list.list(source.kind, true)).find(
          (v) =>
            v.id === source.id &&
            v.name === source.name &&
            JSON.stringify(v.bounds) === JSON.stringify(source.bounds),
        );
        if (!current || !valid() || signal.aborted) throw Error("Unavailable");
      }
      const release = w.mediaUse.begin(["screen"], owner.meeting);
      const done = () => release();
      signal.addEventListener("abort", done);
      try {
        return await capturePreview(source, signal);
      } finally {
        signal.removeEventListener("abort", done);
        release();
      }
    });
    if (request !== seq || !valid()) return;
    busy.set(false);
    if (image === "cancelled") {
      clear();
      return;
    }
    failed.set(!image);
    preview.set(image ?? "");
  }
  return (
    <View style={card()}>
      <Text style={body()}>{t("share.title")}</Text>
      <Text style={note()}>{t("share.permission")}</Text>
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
          <Action id="select-source" disabled={busy()} label={t("share.choose")} action={() => check()} />
        </If>
        <If when={busy() || preview() || open()}>
          <Action id="stop-selection" label={t(busy() ? "message.cancel" : "share.clear")} action={clear} />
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
      <If when={preview()}>
        <Image
          src={preview()}
          testID="local-screen-preview"
          style={{ width: "100%", height: 204, objectFit: "contain", borderRadius: 8 }}
        />
      </If>
    </View>
  );
}
export function MeetingPanel(p: { item: Meeting }) {
  const { w, rid, id } = p.item;
  const win = currentWindow();
  const close = () => {
    if (meeting() === p.item) meeting.set(null);
  };
  const info = signal<Awaited<ReturnType<typeof w.client.conference>> | null>(null);
  const failed = signal(false);
  let work: AbortController | undefined;
  useMountDismiss(close, 37);
  cleanup(() => work?.abort());
  cleanup(win.on("closePress", close));
  effect(() => {
    if (
      w.status() === "expired" ||
      win.state()?.visible === false ||
      (!!info() && !w.rooms().some((r) => r.id === info()?.rid))
    )
      close();
  });
  function load() {
    work?.abort();
    info.set(null);
    failed.set(false);
    const token = (work = new AbortController());
    void w.client
      .conference(id, token.signal)
      .then((data) => {
        if (token.signal.aborted) return;
        if ((rid && rid !== data.rid) || !w.rooms().some((r) => r.id === data.rid)) failed.set(true);
        else info.set(data);
      })
      .catch(() => {
        if (!token.signal.aborted) failed.set(true);
      });
  }
  load();
  return (
    <Dialog
      animation="none"
      testID="meeting-preflight"
      accessibilityLabel={t("desk.ready")}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
      style={{
        width: Math.min(550, windowSize().width - 30),
        maxHeight: windowSize().height - 50,
        backgroundColor: c().paper,
        margin: "auto",
        borderRadius: 12,
      }}
      backdropStyle={{ backgroundColor: "#0b122080" }}
    >
      <Scroll contentStyle={{ gap: 10, padding: 18 }}>
        <View style={row}>
          <Text style={{ ...body(), fontSize: 17, fontWeight: 600, flex: 1 }}>{t("desk.ready")}</Text>
          <Action id="meeting-close" label={t("message.cancel")} action={close} />
        </View>
        <Text style={note()}>{w.client.base + " · @" + w.me.profile.username}</Text>
        <If when={failed()}>
          <Text style={body()}>{t("share.invalid")}</Text>
          <Action id="recheck-meeting" label={t("share.retry")} action={load} />
        </If>
        <If when={!failed() && !info()}>
          <Text style={note()}>{t("room.loading")}</Text>
        </If>
        <If when={info()}>
          {(data) => (
            <View style={{ gap: 10 }}>
              <Text style={body()}>
                {[data().title || w.rooms().find((r) => r.id === data().rid)?.name, data().providerName, id]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <If when={data().status < 2} else={<Text style={note()}>{t("share.ended")}</Text>}>
                <Text style={note()}>{t("share.note")}</Text>
                <DeviceSettings w={w} meeting={id} />
                <If when={process.platform === "linux"}>
                  <ScreenCheck w={w} rid={data().rid} meeting={id} />
                </If>
              </If>
            </View>
          )}
        </If>
      </Scroll>
    </Dialog>
  );
}
