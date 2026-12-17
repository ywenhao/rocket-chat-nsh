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
import { clearWorkspaceCache } from "./src/cache";
import { setupIdle } from "./src/idle";
import { Settings } from "./src/Settings";
import { noticeText, useLanguage, type Notice } from "./src/language";
import { Chat } from "./src/Chat";
import { Sidebar, SignIn, TabStrip, Toolbar } from "./src/Navigation";
import { setupNotifications } from "./src/notifications";
import { RequestError } from "./src/protocol";
import type { RoomTool } from "./src/RoomPanels";
import { RoomDialog } from "./src/Rooms";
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
  const spaces = signal<Workspace[]>([]);
  const current = signal<Workspace | null>(null);
  const adding = signal(false);
  const signingIn = () => adding() || !current();
  const account = signal(false);
  const creatingRoom = signal(false);
  const roomTool = signal<RoomTool>(null);
  const page = signal<AccountPage | null>(null);
  function dismiss() {
    if (page()) page.set(null);
    else if (creatingRoom()) creatingRoom.set(false);
    else if (account()) account.set(false);
    else if (roomTool()) roomTool.set(null);
    else if (adding() && current()) adding.set(false);
    else return false;
    return true;
  }
  function navigate(next: AccountPage) {
    batch(() => {
      account.set(false);
      page.set(next);
      if (next === "custom") current()?.statusError.set(null);
    });
  }
  const warning = signal<Notice | null>(null);
  const alertText = computed(() => {
    const active = current();
    const statusErr = page() === "custom" ? null : (active?.statusError() ?? null);
    return noticeText(warning() ?? statusErr ?? active?.error() ?? null);
  });
  const query = signal("");
  const narrow = () => windowSize().width < 765;
  const showSidebar = signal<boolean | null>(null);
  let compact = narrow();
  effect(() => {
    if (compact !== narrow()) showSidebar.set(null);
    compact = narrow();
  });
  const compactExport = () => roomTool() !== null && roomTool() !== "more" && windowSize().width < 925;
  const visible = () => !compactExport() && (showSidebar() ?? !narrow());
  function revealSidebar() {
    if (compactExport()) roomTool.set(null);
    showSidebar.set(true);
  }
  let search: InputRef | undefined;
  const rooms = computed(() => {
    const active = current();
    if (!active) return [];
    const q = query().trim().toLowerCase().replace(/^[@#]/, "");
    return active.rooms().filter((r) => r.name.toLowerCase().includes(q));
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
    void persistSessions(active, current()?.key);
  }
  const idle = setupIdle(spaces);
  const hooks: WorkspaceHooks = {
    onNotification: (workspace, item) => void notifications.notify(workspace, item),
    onSessionChange: () => saveState(),
    onManualStatusChange: (workspace) => idle.noteManualStatus(workspace.key),
  };

  function activate(workspace: Workspace | null, persist = true) {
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
    if (persist && workspace) saveState();
  }
  function add(workspace: Workspace) {
    workspace.attachHooks(hooks);
    retained = retained.filter((item) => item.base + "|" + item.uid !== workspace.key);
    const old = spaces().find((w) => w.key === workspace.key);
    if (old) {
      old.close();
      void old.client.logout().catch(() => {});
    }
    spaces.update((list) => [...list.filter((w) => w !== old), workspace]);
    activate(workspace);
    void notifications.ensurePermission();
  }
  function logout() {
    const w = current();
    if (!w) return;
    w.close();
    notifications.clearWorkspace(w.key);
    void clearWorkspaceCache(w.key);
    retained = retained.filter((item) => item.base + "|" + item.uid !== w.key);
    const remaining = spaces().filter((other) => other !== w);
    spaces.set(remaining);
    activate(remaining[0] ?? null, false);
    saveState();
    void w.client.logout().catch(() => warning.set({ key: "error.logout" }));
  }
  function choose(id?: string) {
    const active = current();
    if (!id || !active) return;
    roomTool.set(null);
    active.select(id);
    notifications.clearRoom(active.key, id);
    query.set("");
    if (narrow()) showSidebar.set(false);
  }
  function go(by: number) {
    const active = current();
    const list = rooms();
    if (!active || !list.length) return;
    const index = list.findIndex((r) => r.id === active.selected());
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
    adding: signingIn,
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
      const existing = new Set(spaces().map((w) => w.key));
      const added: Workspace[] = [];
      for (const w of restored) {
        if (existing.has(w.key)) w.close();
        else added.push(w);
      }
      if (added.length) {
        const wasEmpty = !current() && !adding();
        spaces.update((list) => [...added, ...list]);
        if (wasEmpty) {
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
    const active = current();
    if (!active) return;
    if (tray.inForeground() && !signingIn() && !page()) {
      notifications.clearRoom(active.key, active.selected());
      void active.markRead();
    } else active.activity.stopTyping();
  });
  cleanup(
    keymap.bind("mod+k", () => {
      if (signingIn() || page()) return;
      revealSidebar();
      search?.focus();
    }),
  );
  cleanup(() => {
    mounted = false;
    for (const w of spaces()) w.close();
  });

  const dismissAlert = () => {
    const active = current();
    if (warning()) warning.set(null);
    else if (active?.statusError()) active.statusError.set(null);
    else active?.error.set(null);
  };

  return (
    <View
      testID="root"
      onMouseMove={idle.touch}
      onMouseUp={idle.touch}
      style={{ width: windowSize().width, height: windowSize().height, backgroundColor: c().paper }}
    >
      <TabStrip
        spaces={spaces()}
        current={current()}
        activate={(w) => activate(w)}
        adding={signingIn()}
        add={() => (adding() ? adding.set(false) : openLogin())}
      />
      <If when={signingIn()}>
        <If when={warning()}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: c().tint,
              paddingHorizontal: 12,
            }}
          >
            <Text style={{ flex: 1, color: c().accent, fontSize: 13 }} accessibilityLiveRegion="polite">
              {noticeText(warning())}
            </Text>
            <Tool icon="close" label={t("nav.closeAlert")} action={() => warning.set(null)} />
          </View>
        </If>
        <SignIn
          theme={theme}
          selectLanguage={selectLanguage}
          initial=""
          cancel={current() ? () => adding.set(false) : undefined}
          connected={add}
        />
      </If>
      <If when={signingIn() ? null : current()}>
        {(active) => (
          <View style={{ flex: 1, minHeight: 0 }}>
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
              refresh={() => void active().refresh()}
              createRoom={() => creatingRoom.set(true)}
            >
              <AccountMenu
                w={active()}
                open={account()}
                toggle={(value) => account.set(value)}
                navigate={navigate}
                logout={logout}
              />
            </Toolbar>
            <If when={creatingRoom()}>
              <RoomDialog w={active()} close={() => creatingRoom.set(false)} openRoom={choose} />
            </If>
            <If when={page()}>
              <Settings
                w={active()}
                page={page()!}
                navigate={navigate}
                close={dismiss}
                theme={theme}
                selectLanguage={selectLanguage}
                tray={tray}
                notifications={notifications}
                idle={idle}
              />
            </If>
            <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
              <If when={visible()}>
                <Sidebar
                  workspace={active()}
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
                    <Text
                      style={{ flex: 1, color: c().accent, fontSize: 13 }}
                      accessibilityLiveRegion="polite"
                    >
                      {alertText()}
                    </Text>
                    <Tool icon="close" label={t("nav.closeAlert")} action={dismissAlert} />
                  </View>
                </If>
                <If when={!active().room()}>
                  <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14 }}>
                    <Text style={{ color: c().muted }}>{t("nav.empty")}</Text>
                    <Action label={t("nav.refresh")} action={() => void active().refresh()} />
                  </View>
                </If>
                <Each of={active().room() ? [active().room()!] : []} key={(r) => active().key + "/" + r.id}>
                  {(room) => (
                    <Chat w={active()} room={room()} tool={roomTool} hide={tray.escape} blocked={!!page()} />
                  )}
                </Each>
              </View>
            </View>
          </View>
        )}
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
