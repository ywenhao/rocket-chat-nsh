import {
  batch,
  cleanup,
  computed,
  effect,
  keymap,
  mount,
  signal,
  Text,
  View,
  windowSize,
  type InputRef,
} from "nsh";
import { t } from "nsh/i18n";
import { windowState } from "nsh/desktop";
import { AccountMenu, type AccountPage } from "./src/AccountMenu";
import { Settings } from "./src/Settings";
import { noticeText, useLanguage, type Notice } from "./src/language";
import { Chat } from "./src/Chat";
import { Sidebar, SignIn, TabStrip, Toolbar } from "./src/Navigation";
import { setupNotifications } from "./src/notifications";
import { RequestError } from "./src/protocol";
import { RoomDialog } from "./src/Rooms";
import { sampleWorkspace } from "./src/sample";
import { loadSessions, persistSessions, type SavedSession } from "./src/sessions";
import { palette as c, useAppearance } from "./src/theme";
import { setupTray } from "./src/tray";
import { Action, Tool } from "./src/ui";
import { Workspace, type WorkspaceHooks } from "./src/workspace";

// A frameless window delegates edge and corner drags to the window manager.
const resizeHandles = [
  { edge: "top", style: { top: 0, left: 9, right: 9, height: 4, cursor: "ns-resize" } },
  { edge: "bottom", style: { bottom: 0, left: 9, right: 9, height: 4, cursor: "ns-resize" } },
  { edge: "left", style: { left: 0, top: 9, bottom: 9, width: 4, cursor: "ew-resize" } },
  { edge: "right", style: { right: 0, top: 9, bottom: 9, width: 4, cursor: "ew-resize" } },
  { edge: "topLeft", style: { top: 0, left: 0, width: 9, height: 9, cursor: "nwse-resize" } },
  { edge: "topRight", style: { top: 0, right: 0, width: 9, height: 9, cursor: "nesw-resize" } },
  { edge: "bottomLeft", style: { bottom: 0, left: 0, width: 9, height: 9, cursor: "nesw-resize" } },
  { edge: "bottomRight", style: { bottom: 0, right: 0, width: 9, height: 9, cursor: "nwse-resize" } },
] as const;

function App() {
  const selectLanguage = useLanguage();
  const theme = useAppearance();
  const sample = sampleWorkspace();
  const spaces = signal<Workspace[]>([sample]);
  const current = signal(sample);
  const adding = signal(false);
  const account = signal(false);
  const creatingRoom = signal(false);
  const roomTool = signal<"more" | "export" | "threads" | null>(null);
  const page = signal<AccountPage | null>(null);
  function dismiss() {
    if (page()) page.set(null);
    else if (creatingRoom()) creatingRoom.set(false);
    else if (account()) account.set(false);
    else if (roomTool()) roomTool.set(null);
    else return false;
    return true;
  }
  function navigate(next: AccountPage) {
    batch(() => {
      account.set(false);
      page.set(next);
      if (next === "custom") current().statusError.set(null);
    });
  }
  const warning = signal<Notice | null>(null);
  const alertText = computed(() =>
    noticeText(warning() ?? (page() === "custom" ? null : current().statusError()) ?? current().error()),
  );
  const query = signal("");
  const narrow = () => windowSize().width < 765;
  const showSidebar = signal<boolean | null>(null);
  let compact = narrow();
  effect(() => {
    if (compact !== narrow()) showSidebar.set(null);
    compact = narrow();
  });
  const compactExport = () =>
    (roomTool() === "export" || roomTool() === "threads") && windowSize().width < 925;
  const visible = () => !compactExport() && (showSidebar() ?? !narrow());
  function revealSidebar() {
    if (compactExport()) roomTool.set(null);
    showSidebar.set(true);
  }
  let search: InputRef | undefined;
  const rooms = computed(() => {
    const q = query().trim().toLowerCase().replace(/^[@#]/, "");
    return current()
      .rooms()
      .filter((r) => r.name.toLowerCase().includes(q));
  });

  let retained: SavedSession[] = [];
  let mounted = true;
  function saveState() {
    const active: SavedSession[] = [];
    const seen = new Set<string>();
    for (const w of spaces()) {
      const record = w.sessionRecord();
      if (!record) continue;
      const key = record.base + "|" + record.uid;
      seen.add(key);
      active.push(record);
    }
    for (const item of retained) {
      const key = item.base + "|" + item.uid;
      if (!seen.has(key)) active.push(item);
    }
    void persistSessions(active, current().client ? current().key : undefined);
  }
  const hooks: WorkspaceHooks = {
    onNotification: (workspace, item) => void notifications.notify(workspace, item),
    onSessionChange: () => saveState(),
  };

  function activate(workspace: Workspace, persist = true) {
    batch(() => {
      roomTool.set(null);
      creatingRoom.set(false);
      current.set(workspace);
      adding.set(false);
      account.set(false);
      page.set(null);
      query.set("");
      showSidebar.set(null);
    });
    if (persist && workspace.client) saveState();
  }
  function add(workspace: Workspace) {
    workspace.attachHooks(hooks);
    retained = retained.filter((item) => item.base + "|" + item.uid !== workspace.key);
    const old = spaces().find((w) => w.key === workspace.key);
    if (old) {
      old.close();
      void old.client?.logout().catch(() => {});
    }
    spaces.update((list) => [...list.filter((w) => w.client && w !== old), workspace]);
    activate(workspace);
    void notifications.ensurePermission();
  }
  function logout() {
    const w = current();
    w.close();
    notifications.clearWorkspace(w.key);
    retained = retained.filter((item) => item.base + "|" + item.uid !== w.key);
    const remaining = spaces().filter((other) => other !== w);
    if (!remaining.length) remaining.push(sample);
    spaces.set(remaining);
    activate(remaining[0], false);
    saveState();
    void w.client?.logout().catch(() => warning.set({ key: "error.logout" }));
  }
  function choose(id?: string) {
    if (!id) return;
    roomTool.set(null);
    current().select(id);
    notifications.clearRoom(current().key, id);
    query.set("");
    if (narrow()) showSidebar.set(false);
  }
  function go(by: number) {
    const list = rooms();
    const index = list.findIndex((r) => r.id === current().selected());
    choose(list[(index + by + list.length) % list.length]?.id);
  }
  function openLogin() {
    roomTool.set(null);
    creatingRoom.set(false);
    account.set(false);
    page.set(null);
    adding.set(true);
  }
  const tray = setupTray(spaces, current, dismiss);
  const notifications = setupNotifications({
    spaces,
    active: current,
    adding,
    settingsOpen: () => !!page(),
    inForeground: () => !!tray.inForeground(),
    openTarget: (target) => {
      const workspace = spaces().find((w) => w.key === target.workspaceKey);
      if (!workspace) return;
      tray.show();
      activate(workspace);
      if (target.rid) choose(target.rid);
      if (target.tmid) {
        const root = workspace.items().find((m) => m.id === target.tmid);
        if (root) {
          roomTool.set("threads");
          void workspace.openThread(root);
        }
      }
    },
  });
  void loadSessions().then(async (store) => {
    if (!mounted || !store.sessions.length) return;
    const restored: Workspace[] = [];
    const keep: SavedSession[] = [];
    let expired = false;
    const results = await Promise.allSettled(store.sessions.map((item) => Workspace.resume(item, hooks)));
    if (!mounted) {
      for (const res of results) if (res.status === "fulfilled") res.value.close();
      return;
    }
    results.forEach((res, index) => {
      const saved = store.sessions[index];
      if (res.status === "fulfilled") restored.push(res.value);
      else if (res.reason instanceof RequestError && res.reason.status === 401) expired = true;
      else keep.push(saved);
    });
    retained = keep;
    if (restored.length) {
      const existing = new Set(
        spaces()
          .filter((w) => w.client)
          .map((w) => w.key),
      );
      const added: Workspace[] = [];
      for (const w of restored) {
        if (existing.has(w.key)) w.close();
        else added.push(w);
      }
      if (added.length) {
        const wasDemo = !current().client && !adding();
        spaces.update((list) => [...added, ...list.filter((w) => w.client)]);
        if (wasDemo) {
          const target = added.find((w) => w.key === store.active) ?? added[0];
          activate(target, false);
        }
      }
    }
    if (expired) {
      warning.set({ key: "error.sessionExpired" });
      saveState();
    }
  });
  effect(() => {
    if (tray.inForeground() && !adding() && !page()) {
      notifications.clearRoom(current().key, current().selected());
      void current().markRead();
    } else current().activity.stopTyping();
  });
  cleanup(
    keymap.bind("mod+k", () => {
      if (adding() || page()) return;
      revealSidebar();
      search?.focus();
    }),
  );
  cleanup(() => {
    mounted = false;
    for (const w of spaces()) w.close();
  });

  return (
    <View
      testID="root"
      style={{ width: windowSize().width, height: windowSize().height, backgroundColor: c().paper }}
    >
      <TabStrip
        spaces={spaces()}
        current={current()}
        activate={activate}
        adding={adding()}
        add={() => (adding() ? adding.set(false) : openLogin())}
      />
      <If when={adding()}>
        <SignIn
          theme={theme}
          selectLanguage={selectLanguage}
          initial=""
          cancel={() => adding.set(false)}
          connected={add}
        />
      </If>
      <If when={!adding()}>
        <Toolbar
          toggle={() => (visible() ? showSidebar.set(false) : revealSidebar())}
          query={query()}
          change={(value) => {
            query.set(value);
            if (value) revealSidebar();
          }}
          open={() => choose(rooms()[0]?.id)}
          onRef={(ref) => {
            search = ref;
          }}
          go={go}
          refresh={() => void current().refresh()}
          createRoom={current().client ? () => creatingRoom.set(true) : undefined}
        >
          <AccountMenu
            w={current()}
            open={account()}
            toggle={(value) => account.set(value)}
            navigate={navigate}
            logout={logout}
            connect={openLogin}
          />
        </Toolbar>
        <If when={creatingRoom() && current().client}>
          <RoomDialog w={current()} close={() => creatingRoom.set(false)} openRoom={choose} />
        </If>
        <If when={page()}>
          <Settings
            w={current()}
            page={page()!}
            navigate={navigate}
            close={dismiss}
            theme={theme}
            selectLanguage={selectLanguage}
            tray={tray}
            notifications={notifications}
          />
        </If>
        <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
          <If when={visible()}>
            <Sidebar
              workspace={current()}
              rooms={rooms()}
              query={query()}
              choose={choose}
              account={() => account.update((v) => !v)}
            />
          </If>
          <View style={{ flex: 1, minWidth: 0 }}>
            <If when={alertText()}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: c().tint,
                  paddingHorizontal: 12,
                }}
              >
                <Text style={{ flex: 1, color: c().accent, fontSize: 13 }} accessibilityLiveRegion="polite">
                  {alertText()}
                </Text>
                <Tool
                  icon="close"
                  label={t("nav.closeAlert")}
                  action={() => {
                    if (warning()) warning.set(null);
                    else if (current().statusError()) current().statusError.set(null);
                    else current().error.set(null);
                  }}
                />
              </View>
            </If>
            <If when={!current().room()}>
              <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14 }}>
                <Text style={{ color: c().muted }}>{t("nav.empty")}</Text>
                <Action label={t("nav.refresh")} action={() => void current().refresh()} />
              </View>
            </If>
            <Each of={current().room() ? [current().room()!] : []} key={(r) => current().key + "/" + r.id}>
              {(room) => (
                <Chat
                  w={current()}
                  room={room()}
                  tool={roomTool}
                  connect={openLogin}
                  hide={tray.escape}
                  blocked={!!page()}
                />
              )}
            </Each>
          </View>
        </View>
      </If>
      <If when={windowState()?.mode === "normal"}>
        <Each of={resizeHandles}>
          {(handle) => (
            <View
              testID={"resize-" + handle().edge}
              desktop={{ windowResize: handle().edge }}
              style={{ position: "absolute", ...handle().style }}
            />
          )}
        </Each>
      </If>
    </View>
  );
}
mount(App);
