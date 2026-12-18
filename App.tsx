import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  ErrorBoundary,
  keymap,
  mount,
  network,
  signal,
  Text,
  UrlScheme,
  View,
  wakeCount,
  windowSize,
  type InputRef,
} from "nsh";
import { Application, isAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import { AccountMenu, type AccountPage } from "./src/AccountMenu";
import { clearWorkspaceCache } from "./src/cache";
import { extractDeepLinkFromArgs, parseDeepLink, type DeepLinkTarget } from "./src/deeplink";
import {
  initDesktopPreferences,
  requestWindowAttention,
  setupApplicationMenu,
  setupWindowPlacement,
} from "./src/desktop";
import { DeepLinkConfirmDialog, DiagnosticsDialog, DownloadsDialog } from "./src/DesktopDialogs";
import { hydrateDownloads } from "./src/downloads";
import { clearWorkspaceDrafts } from "./src/drafts";
import { AdminConsoleDialog, DirectoryDialog } from "./src/EnterprisePanels";
import { setupIdle } from "./src/idle";
import { animateLayout } from "./src/motion";
import { Settings } from "./src/Settings";
import { noticeText, useLanguage, type Notice } from "./src/language";
import { logEvent, sanitizeLogText } from "./src/logger";
import { Chat } from "./src/Chat";
import { groupSidebarRooms, HomeView, Sidebar, SignIn, TabStrip, Toolbar } from "./src/Navigation";
import { setupNotifications } from "./src/notifications";
import { dismissTopOverlay, hasOpenDialog } from "./src/overlay";
import { reason, RequestError, type Message, type SpotlightResult } from "./src/protocol";
import { clearQueuedMessages } from "./src/queue";
import { ServerSearchPanel, UserCardDialog, type RoomTool } from "./src/RoomPanels";
import { RoomDialog, type RoomDialogTab } from "./src/Rooms";
import { loadSessions, persistSessions, type SavedSession } from "./src/sessions";
import { palette as c, useAppearance } from "./src/theme";
import { setupTray } from "./src/tray";
import { Action, Icon, Tool } from "./src/ui";
import { Workspace, type WorkspaceHooks } from "./src/workspace";

function App() {
  const selectLanguage = useLanguage();
  const theme = useAppearance();
  initDesktopPreferences();
  setupWindowPlacement();
  hydrateDownloads();
  const spaces = signal<Workspace[]>([]);
  const current = signal<Workspace | null>(null);
  const restoring = signal(true);
  const adding = signal(false);
  const loginInitial = signal("");
  const signingIn = () => adding() || (!restoring() && !current());
  const account = signal(false);
  const showHome = signal(false);
  const creatingRoom = signal(false);
  const roomDialogTab = signal<RoomDialogTab>("dm");
  function openCreateRoom(tab: RoomDialogTab = "dm") {
    roomDialogTab.set(tab);
    creatingRoom.set(true);
  }
  function openDiscussionPanel() {
    const active = current();
    if (!active) return;
    showHome.set(false);
    if (!active.room() && active.rooms().length) active.select(active.rooms()[0].id);
    roomTool.set("discussions");
  }
  const showDownloads = signal(false);
  const showDiagnostics = signal(false);
  const diagnosticsTab = signal<"logs" | "server" | "about">("logs");
  const showDirectory = signal(false);
  const showAdmin = signal(false);
  const dirProfile = signal<string | null>(null);
  const pendingDeepLink = signal<DeepLinkTarget | null>(null);
  const roomTool = signal<RoomTool>(null);
  const workspaceSearch = signal<string | null>(null);
  const showWorkspaceSearch = signal(false);
  const searchHit = signal<Message | null>(null);
  const page = signal<AccountPage | null>(null);
  const modalOpen = () =>
    hasOpenDialog() ||
    !!(
      page() ||
      creatingRoom() ||
      showDirectory() ||
      showAdmin() ||
      showDownloads() ||
      showDiagnostics() ||
      showWorkspaceSearch() ||
      dirProfile() ||
      pendingDeepLink()
    );
  function dismiss() {
    if (dismissTopOverlay()) return true;
    if (pendingDeepLink()) pendingDeepLink.set(null);
    else if (showDiagnostics()) showDiagnostics.set(false);
    else if (showDownloads()) showDownloads.set(false);
    else if (dirProfile()) dirProfile.set(null);
    else if (showAdmin()) showAdmin.set(false);
    else if (showDirectory()) showDirectory.set(false);
    else if (showWorkspaceSearch()) showWorkspaceSearch.set(false);
    else if (page()) page.set(null);
    else if (creatingRoom()) creatingRoom.set(false);
    else if (account()) account.set(false);
    else if (roomTool()) roomTool.set(null);
    else if (showHome()) showHome.set(false);
    else if (adding() && current()) {
      loginInitial.set("");
      adding.set(false);
    } else return false;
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
  const compactExport = () =>
    (showWorkspaceSearch() || (roomTool() !== null && roomTool() !== "more")) && windowSize().width < 925;
  const visible = () => !compactExport() && (showSidebar() ?? !narrow());
  function revealSidebar() {
    if (compactExport()) roomTool.set(null);
    showWorkspaceSearch.set(false);
    showSidebar.set(true);
  }
  let search: InputRef | undefined;
  const searchIndex = signal(0);
  const spotlight = signal<SpotlightResult>({ users: [], rooms: [] });
  let spotlightTimer: number | undefined;
  let spotlightRequest = 0;
  const rooms = computed(() => {
    const active = current();
    if (!active) return [];
    const q = query().trim().toLowerCase().replace(/^[@#]/, "");
    if (!q) return active.rooms();
    return active
      .rooms()
      .filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          (r.username?.toLowerCase().includes(q) ?? false) ||
          (r.slug?.toLowerCase().includes(q) ?? false),
      );
  });
  const orderedRooms = computed(() => groupSidebarRooms(rooms()).flatMap((g) => g.rooms));
  const searchTargets = computed(() => {
    const out: { key: string; kind: "room" | "user" | "sroom"; value: string }[] = orderedRooms().map(
      (r) => ({
        key: "room:" + r.id,
        kind: "room",
        value: r.id,
      }),
    );
    if (query().trim()) {
      for (const u of spotlight().users) {
        out.push({ key: "user:" + u.username, kind: "user", value: u.username });
      }
      for (const r of spotlight().rooms) {
        out.push({ key: "sroom:" + r.id, kind: "sroom", value: r.id });
      }
    }
    return out;
  });
  const highlightedSearchKey = computed(() => {
    const list = searchTargets();
    if (!list.length) return "";
    const idx = Math.max(0, Math.min(searchIndex(), list.length - 1));
    return list[idx]?.key ?? "";
  });
  effect(() => {
    const q = query().trim();
    const active = current();
    searchIndex.set(0);
    clearTimeout(spotlightTimer);
    const req = ++spotlightRequest;
    spotlight.set({ users: [], rooms: [] });
    if (!active || q.length < 2 || active.cachedOffline()) return;
    spotlightTimer = setTimeout(() => {
      void active.client
        .spotlight(q)
        .then((res) => {
          if (!mounted || req !== spotlightRequest || current() !== active) return;
          const existingIds = new Set(active.rooms().map((r) => r.id));
          const existingPeers = new Set(
            active
              .rooms()
              .filter((r) => r.section === "direct" && r.username)
              .map((r) => r.username!.toLowerCase()),
          );
          spotlight.set({
            users: res.users.filter(
              (u) =>
                u.username.toLowerCase() !== active.me.profile.username.toLowerCase() &&
                !existingPeers.has(u.username.toLowerCase()),
            ),
            rooms: res.rooms.filter((r) => !existingIds.has(r.id)),
          });
        })
        .catch(() => {
          if (mounted && req === spotlightRequest) spotlight.set({ users: [], rooms: [] });
        });
    }, 220);
  });
  cleanup(() => clearTimeout(spotlightTimer));
  function openSpotlightUser(username: string) {
    const active = current();
    if (!active) return;
    query.set("");
    spotlight.set({ users: [], rooms: [] });
    void active.createDirect([username]).then(
      (id) => {
        if (id && mounted && current() === active) choose(id);
      },
      (e: unknown) => {
        if (mounted && current() === active) active.error.set(reason(e));
      },
    );
  }
  function openSpotlightRoom(roomId: string) {
    const active = current();
    if (!active) return;
    query.set("");
    spotlight.set({ users: [], rooms: [] });
    void active.joinChannel(roomId).then(
      (id) => {
        if (id && mounted && current() === active) choose(id);
      },
      (e: unknown) => {
        if (mounted && current() === active) active.error.set(reason(e));
      },
    );
  }
  function submitSearch() {
    const list = searchTargets();
    const idx = Math.max(0, Math.min(searchIndex(), list.length - 1));
    const target = list[idx];
    if (!target) return;
    if (target.kind === "room") choose(target.value);
    else if (target.kind === "user") openSpotlightUser(target.value);
    else openSpotlightRoom(target.value);
  }
  function handleSearchKeyDown(e: { key: string }) {
    const total = searchTargets().length;
    if (e.key === "ArrowDown" && total > 0) {
      searchIndex.update((i) => (i + 1) % total);
    } else if (e.key === "ArrowUp" && total > 0) {
      searchIndex.update((i) => (i - 1 + total) % total);
    } else if (e.key === "Escape" && query()) {
      query.set("");
      spotlight.set({ users: [], rooms: [] });
    }
  }

  let retained: SavedSession[] = [];
  let mounted = true;
  function saveState() {
    if (restoring()) return;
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
    return persistSessions(active, current()?.key);
  }
  async function saveBeforeRestart() {
    await Promise.all([saveState(), ...spaces().map((workspace) => workspace.flushDrafts())]);
  }
  const idle = setupIdle(spaces);
  const hooks: WorkspaceHooks = {
    onNotification: (workspace, item) => {
      requestWindowAttention();
      void notifications.notify(workspace, item);
    },
    onSessionChange: () => saveState(),
    onManualStatusChange: (workspace) => idle.noteManualStatus(workspace.key),
  };

  function activate(workspace: Workspace | null, persist = true) {
    batch(() => {
      showHome.set(false);
      roomTool.set(null);
      creatingRoom.set(false);
      showDirectory.set(false);
      dirProfile.set(null);
      showAdmin.set(false);
      if (current() !== workspace) workspaceSearch.set(null);
      showWorkspaceSearch.set(false);
      searchHit.set(null);
      current.set(workspace);
      adding.set(false);
      account.set(false);
      page.set(null);
      query.set("");
      showSidebar.set(null);
    });
    if (persist && workspace) void saveState();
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
  function removeWorkspace(w: Workspace) {
    w.close();
    notifications.clearWorkspace(w.key);
    void clearWorkspaceCache(w.key);
    clearWorkspaceDrafts(w.key);
    clearQueuedMessages(w.key);
    retained = retained.filter((item) => item.base + "|" + item.uid !== w.key);
    const remaining = spaces().filter((other) => other !== w);
    spaces.set(remaining);
    if (current() === w) activate(remaining[0] ?? null, false);
    void saveState();
    void w.client.logout().catch(() => warning.set({ key: "error.logout" }));
  }
  function logout() {
    const w = current();
    if (w) removeWorkspace(w);
  }
  function moveWorkspace(w: Workspace, delta: -1 | 1) {
    const list = spaces().slice();
    const idx = list.indexOf(w);
    const next = idx + delta;
    if (idx < 0 || next < 0 || next >= list.length) return;
    animateLayout();
    [list[idx], list[next]] = [list[next], list[idx]];
    spaces.set(list);
    void saveState();
  }
  function handleDeepLink(target: DeepLinkTarget, confirmed = false) {
    logEvent("info", "deeplink", `Received deep link for ${target.base}`);
    tray.show();
    const matched = spaces().find((w) => w.client.base === target.base);
    if (matched) {
      activate(matched);
      if (target.rid && matched.rooms().some((r) => r.id === target.rid)) {
        choose(target.rid);
      } else if (target.roomPath) {
        const slug = target.roomPath.split("/").pop()?.toLowerCase() ?? "";
        const byName = matched
          .rooms()
          .find((r) => r.slug?.toLowerCase() === slug || r.name.toLowerCase() === slug);
        if (byName) choose(byName.id);
      }
      return;
    }
    if (!confirmed) {
      pendingDeepLink.set(target);
      return;
    }
    openLogin(target.base);
  }
  function choose(id?: string) {
    const active = current();
    if (!id || !active) return;
    showHome.set(false);
    roomTool.set(null);
    showWorkspaceSearch.set(false);
    searchHit.set(null);
    active.select(id);
    notifications.clearRoom(active.key, id);
    query.set("");
    if (narrow()) showSidebar.set(false);
  }
  function toggleWorkspaceSearch() {
    if (showWorkspaceSearch()) {
      showWorkspaceSearch.set(false);
      return;
    }
    const text = query().trim();
    batch(() => {
      roomTool.set(null);
      if (workspaceSearch() === null || text) workspaceSearch.set(text);
      query.set("");
      showWorkspaceSearch.set(true);
    });
  }
  function openSearchHit(message: Message) {
    const room = current()
      ?.rooms()
      .find((r) => r.id === message.rid);
    if (!room || room.encrypted) return;
    batch(() => {
      choose(room.id);
      searchHit.set(message);
    });
  }
  function go(by: number) {
    const active = current();
    const list = rooms();
    if (!active || !list.length) return;
    const index = list.findIndex((r) => r.id === active.selected());
    choose(list[(index + by + list.length) % list.length]?.id);
  }
  function openLogin(initial = "") {
    batch(() => {
      showHome.set(false);
      roomTool.set(null);
      creatingRoom.set(false);
      showDirectory.set(false);
      dirProfile.set(null);
      showAdmin.set(false);
      showWorkspaceSearch.set(false);
      searchHit.set(null);
      account.set(false);
      page.set(null);
      loginInitial.set(initial);
      adding.set(true);
    });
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
  void loadSessions()
    .then(async (store) => {
      if (!mounted || !store.sessions.length) return;
      retained = [...store.sessions];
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
      const existing = new Set(spaces().map((w) => w.key));
      const added: Workspace[] = [];
      for (const w of restored) {
        if (existing.has(w.key)) w.close();
        else added.push(w);
      }
      batch(() => {
        if (added.length) {
          const wasEmpty = !current() && !adding();
          spaces.update((list) => [...added, ...list]);
          if (wasEmpty) {
            const target = added.find((w) => w.key === store.active) ?? added[0];
            activate(target, false);
          }
        }
        if (expired) {
          warning.set({ key: "error.sessionExpired" });
        }
        restoring.set(false);
      });
      if (expired) void saveState();
    })
    .finally(() => {
      if (mounted && restoring()) restoring.set(false);
    });
  effect(() => {
    const active = current();
    if (!active) return;
    if (tray.inForeground() && !signingIn() && !page()) {
      notifications.clearRoom(active.key, active.selected());
    } else active.activity.stopTyping();
  });
  cleanup(
    keymap.bind("mod+k", () => {
      if (signingIn() || modalOpen()) return;
      revealSidebar();
      search?.focus();
    }),
  );
  setupApplicationMenu({
    workspaces: () =>
      spaces().map((w) => ({
        key: w.key,
        name: w.displayName(),
        active: !signingIn() && current() === w,
        select: () => activate(w),
      })),
    addWorkspace: () => openLogin(),
    openPreferences: () => {
      if (current() && !signingIn()) navigate("preferences");
    },
    openDownloads: () => showDownloads.set(true),
    openDiagnostics: () => {
      diagnosticsTab.set("logs");
      showDiagnostics.set(true);
    },
    openAbout: () => {
      diagnosticsTab.set("about");
      showDiagnostics.set(true);
    },
    openDirectory: () => {
      if (current() && !signingIn()) showDirectory.set(true);
    },
    canOpenDirectory: () => !!current() && !signingIn(),
    quit: () => Application.quit(),
  });
  const stopUrlScheme = UrlScheme.on("open", ({ url }) => {
    const target = parseDeepLink(url);
    if (target) handleDeepLink(target);
  });
  const stopSecondInstance = isAvailable
    ? Application.on("secondInstance", ({ args }) => {
        tray.show();
        const target = extractDeepLinkFromArgs(args);
        if (target) handleDeepLink(target);
      })
    : () => {};
  const stopQuit = isAvailable ? Application.on("quit", () => saveState()) : () => {};

  // Stagger-reconnect all workspaces & flush pending outbox when network returns or system wakes
  let wasOffline = false;
  let lastWake = wakeCount();
  const reconnectTimers: number[] = [];
  const staggerReconnect = (reasonTag: string) => {
    while (reconnectTimers.length) clearTimeout(reconnectTimers.pop());
    const list = spaces();
    list.forEach((w, idx) => {
      const timer = setTimeout(() => {
        if (!mounted) return;
        logEvent("info", "network", `Staggered reconnect (${reasonTag})`, w.name);
        w.reconnect();
      }, idx * 250);
      reconnectTimers.push(timer);
    });
  };
  effect(() => {
    const state = network();
    const offline = state.kind === "none";
    if (wasOffline && !offline) staggerReconnect("network-online");
    wasOffline = offline;
  });
  effect(() => {
    const wakes = wakeCount();
    if (wakes > lastWake) {
      lastWake = wakes;
      idle.onWake();
      staggerReconnect("system-wake");
    }
  });

  cleanup(() => {
    while (reconnectTimers.length) clearTimeout(reconnectTimers.pop());
    stopUrlScheme();
    stopSecondInstance();
    stopQuit();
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
        add={() => {
          if (adding()) {
            loginInitial.set("");
            adding.set(false);
          } else {
            openLogin();
          }
        }}
        move={moveWorkspace}
        remove={removeWorkspace}
      />
      <If when={restoring() && !adding() && !current()}>
        <View
          testID="startup-loading"
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            backgroundColor: c().paper,
          }}
        >
          <Icon name="chat" size={42} color={c().accent} />
          <Text style={{ fontSize: 14, color: c().muted }}>{t("login.signingIn")}</Text>
        </View>
      </If>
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
          initial={loginInitial()}
          cancel={
            current()
              ? () => {
                  loginInitial.set("");
                  adding.set(false);
                }
              : undefined
          }
          connected={(w) => {
            loginInitial.set("");
            add(w);
          }}
        />
      </If>
      <If when={signingIn() ? null : current()}>
        {(active) => (
          <View style={{ flex: 1, minHeight: 0 }}>
            <Toolbar
              toggle={() => {
                animateLayout();
                if (visible()) showSidebar.set(false);
                else revealSidebar();
              }}
              query={query()}
              change={(value) => {
                query.set(value);
                if (value) revealSidebar();
              }}
              open={submitSearch}
              messageSearchOpen={showWorkspaceSearch()}
              openMessageSearch={toggleWorkspaceSearch}
              onSearchKeyDown={handleSearchKeyDown}
              onRef={(ref) => {
                search = ref;
              }}
              go={go}
              refresh={() => void active().refresh()}
              homeActive={showHome()}
              openHome={() => showHome.update((v) => !v)}
              createRoom={openCreateRoom}
              openDiscussion={openDiscussionPanel}
              openDirectory={() => showDirectory.set(true)}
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
              <RoomDialog
                w={active()}
                initialTab={roomDialogTab()}
                close={() => creatingRoom.set(false)}
                openRoom={choose}
              />
            </If>
            <If when={page()}>
              <Settings
                w={active()}
                page={page()!}
                navigate={navigate}
                close={() => page.set(null)}
                theme={theme}
                selectLanguage={selectLanguage}
                tray={tray}
                notifications={notifications}
                idle={idle}
                openDownloads={() => {
                  page.set(null);
                  showDownloads.set(true);
                }}
                openDiagnostics={() => {
                  page.set(null);
                  diagnosticsTab.set("logs");
                  showDiagnostics.set(true);
                }}
                openAdmin={() => {
                  page.set(null);
                  showAdmin.set(true);
                }}
              />
            </If>
            <If when={showDirectory()}>
              <DirectoryDialog
                w={active()}
                onProfile={(u) => dirProfile.set(u)}
                close={() => showDirectory.set(false)}
              />
            </If>
            <If when={dirProfile()}>
              {(u) => <UserCardDialog w={active()} username={u()} close={() => dirProfile.set(null)} />}
            </If>
            <If when={showAdmin()}>
              <AdminConsoleDialog w={active()} close={() => showAdmin.set(false)} />
            </If>
            <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
              <If when={visible()}>
                <Sidebar
                  workspace={active()}
                  rooms={rooms()}
                  query={query()}
                  spotlight={spotlight()}
                  highlightedKey={highlightedSearchKey()}
                  openSpotlightUser={openSpotlightUser}
                  openSpotlightRoom={openSpotlightRoom}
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
                    <Action
                      id="alert-copy-diag"
                      label={t("extra.copyDiag")}
                      action={() => {
                        const diag = sanitizeLogText(
                          `[${new Date().toISOString()}] workspace=${active().name} server=${active().serverVersion() || "unknown"} status=${active().status()} error=${alertText()}`,
                        );
                        void Clipboard.writeText(diag);
                      }}
                    />
                    <Tool icon="close" label={t("nav.closeAlert")} action={dismissAlert} />
                  </View>
                </If>
                <If when={showHome()}>
                  <HomeView
                    workspace={active()}
                    rooms={rooms()}
                    choose={choose}
                    close={() => showHome.set(false)}
                    openDirectory={() => showDirectory.set(true)}
                    createRoom={openCreateRoom}
                  />
                </If>
                <If when={!showHome() && !active().room()}>
                  <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14 }}>
                    <Text style={{ color: c().muted }}>{t("nav.empty")}</Text>
                    <Action label={t("nav.refresh")} action={() => void active().refresh()} />
                  </View>
                </If>
                <Each
                  of={!showHome() && active().room() ? [active().room()!] : []}
                  key={(r) => active().key + "/" + r.id}
                >
                  {(room) => (
                    <Chat
                      w={active()}
                      room={room()}
                      tool={roomTool}
                      hide={tray.escape}
                      blocked={modalOpen()}
                      canAutoRead={!!tray.inForeground() && !page() && !showWorkspaceSearch()}
                      searchHit={searchHit()}
                      consumeSearchHit={() => searchHit.set(null)}
                    />
                  )}
                </Each>
                <If when={workspaceSearch() !== null}>
                  <ServerSearchPanel
                    w={active()}
                    open={showWorkspaceSearch()}
                    initialQuery={workspaceSearch() ?? ""}
                    close={() => showWorkspaceSearch.set(false)}
                    onJump={openSearchHit}
                  />
                </If>
              </View>
            </View>
          </View>
        )}
      </If>
      <If when={showDownloads()}>
        <DownloadsDialog close={() => showDownloads.set(false)} />
      </If>
      <If when={showDiagnostics()}>
        <DiagnosticsDialog
          workspaces={spaces()}
          initialTab={diagnosticsTab()}
          beforeRestart={saveBeforeRestart}
          close={() => showDiagnostics.set(false)}
        />
      </If>
      <If when={pendingDeepLink()}>
        {(target) => (
          <DeepLinkConfirmDialog
            target={target()}
            confirm={() => {
              const tTarget = target();
              pendingDeepLink.set(null);
              handleDeepLink(tTarget, true);
            }}
            cancel={() => pendingDeepLink.set(null)}
          />
        )}
      </If>
    </View>
  );
}
function RootApp() {
  return (
    <ErrorBoundary
      fallback={(err, reset) => {
        const msg = sanitizeLogText(err instanceof Error ? err.message : String(err));
        logEvent("error", "app", `Unhandled render error: ${msg}`);
        return (
          <View
            testID="crash-fallback"
            style={{
              width: windowSize().width,
              height: windowSize().height,
              backgroundColor: c().paper,
              alignItems: "center",
              justifyContent: "center",
              padding: 24,
              gap: 12,
            }}
          >
            <Text style={{ fontSize: 16, fontWeight: 700, color: c().ink }}>{t("extra.crashTitle")}</Text>
            <Text style={{ fontSize: 12, color: c().muted }}>{msg}</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Action
                id="crash-copy"
                label={t("extra.copyDiag")}
                action={() => void Clipboard.writeText(msg)}
              />
              <Action id="crash-retry" primary label={t("extra.crashRetry")} action={reset} />
            </View>
          </View>
        );
      }}
    >
      <App />
    </ErrorBoundary>
  );
}
mount(RootApp);
