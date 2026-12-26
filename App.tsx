import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  ErrorBoundary,
  keymap,
  locale,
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
import { Application, focusedWindow, isAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import { AccountMenu, type AccountPage } from "./src/AccountMenu";
import { flushAccountData } from "./src/accountStorage";
import { clearWorkspaceCache } from "./src/cache";
import { clearWorkspaceNetworkConfig, restoreEnterpriseNetwork } from "./src/certificates";
import { conference } from "./src/conference";
import { extractDeepLinkFromArgs, parseDeepLink, type DeepLinkTarget } from "./src/deeplink";
import {
  initDesktopPreferences,
  parsePlacement,
  workspaceNavigation,
  requestWindowAttention,
  setupApplicationMenu,
  setupWindowPlacement,
} from "./src/desktop";
import {
  closeDocument,
  DocumentWindow,
  DeepLinkConfirmDialog,
  DiagnosticsDialog,
  DownloadsDialog,
} from "./src/DesktopDialogs";
import {
  calendarMinutes,
  flushPreferences,
  prepareLocalStore,
  hasUnsavedPreferences,
  retryPreferences,
} from "./src/preferences";
import {
  flushDownloadHistory,
  hydrateDownloads,
  stopDownloads,
  forgetDownloads,
} from "./src/downloads";
import { clearWorkspaceDrafts } from "./src/drafts";
import { AdminConsoleDialog, DirectoryDialog } from "./src/EnterprisePanels";
import { setupIdle } from "./src/idle";
import { animateLayout } from "./src/motion";
import { PhoneDialog } from "./src/PhonePanel";
import { openWeb, externalPrompt, ExternalPrompt, forgetLinks } from "./src/ExternalLinks";
import { receiveLogin } from "./src/sso";
import { indexDesktopLinks, resetPhoneHandler, setupPhone } from "./src/phone";
import { Settings } from "./src/Settings";
import { noticeText, useLanguage, type Notice } from "./src/language";
import { logEvent, sanitizeLogText, setupLogHistory, flushLogHistory } from "./src/logger";
import { Chat } from "./src/Chat";
import {
  groupSidebarRooms,
  HomeView,
  Sidebar,
  SignIn,
  TabStrip,
  Toolbar,
  WorkspaceRail,
} from "./src/Navigation";
import { clearCaptures, restoreDevices, stopCaptures } from "./src/devices";
import { clearDatabase } from "./src/offline";
import { clearPartials, flushTransfers } from "./src/transfers";
import { cleanPreviews, flushPreviews } from "./src/pdfPreview";
import { cleanPlaybackFiles, stopMedia } from "./src/MediaAttachment";
import { setGlobalIncomingPredicate } from "./src/mediaCall";
import { meeting, openMeeting, MeetingPanel } from "./src/Meeting";
import { stopNativeBridge } from "./src/nativeBridge";
import { screenQueue } from "./src/screen";
import { QuickReply } from "./src/QuickReply";
import { VoiceCallBar } from "./src/VoiceCallPanel";
import { setupNotifications } from "./src/notifications";
import { dismissTopOverlay, hasOpenDialog, useDismiss } from "./src/overlay";
import { reason, RequestError, type Message, type SpotlightResult } from "./src/protocol";
import { clearQueuedMessages } from "./src/queue";
import { UserCardDialog, type RoomTool } from "./src/RoomPanels";
import { RoomDialog, type RoomDialogTab } from "./src/Rooms";
import { removeCalendarBinding } from "./src/calendar";
import {
  forgetSavedAccounts,
  forgetSession,
  KeyringError,
  loadSessions,
  persistSessions,
  type SavedSession,
  type SessionStore,
} from "./src/sessions";
import { palette as c, useAppearance } from "./src/theme";
import { setupTray } from "./src/tray";
import { Action, dismissTip, Icon, Tool } from "./src/ui";
import { Workspace, type WorkspaceHooks } from "./src/workspace";

function App() {
  const selectLanguage = useLanguage();
  const theme = useAppearance();
  const started = Date.now();
  setupLogHistory();
  const preferencesReady = Promise.all([
    initDesktopPreferences(),
    selectLanguage.ready,
    theme.ready,
    restoreEnterpriseNetwork(),
  ]);
  setupWindowPlacement();
  hydrateDownloads();
  void cleanPlaybackFiles();
  void cleanPreviews();
  void clearCaptures();
  void restoreDevices();
  const spaces = signal<Workspace[]>([]);
  const current = signal<Workspace | null>(null);
  effect(() => {
    const minutes = calendarMinutes();
    for (const w of spaces()) {
      w.calendar.setPeriod(minutes);
    }
  });
  const restoring = signal(true);
  const restoreError = signal(false);
  const pendingAccounts = signal(false);
  const lockedAccounts = signal(false);
  effect(() => {
    const p = externalPrompt();
    if (p && (current() !== p.w || p.w.status() === "expired")) {
      externalPrompt.set(null);
    }
  });
  const adding = signal(false);
  const loginInitial = signal("");
  const signingIn = () => adding() || (!restoring() && !current() && !pendingAccounts());
  const account = signal(false);
  useDismiss(account, () => account.set(false), 18);
  const showHome = signal(false);
  const creatingRoom = signal(false);
  const invitation = signal("");
  let waitingInvitation: DeepLinkTarget | null = null;
  const roomDialogTab = signal<RoomDialogTab>("dm");
  function openCreateRoom(tab: RoomDialogTab = "dm", token = "") {
    invitation.set(token);
    roomDialogTab.set(tab);
    creatingRoom.set(true);
  }

  function openDiscussionPanel() {
    const active = current();
    if (!active) {
      return;
    }
    showHome.set(false);
    if (!active.room() && active.rooms().length) {
      const plain = active.rooms().find((r) => !r.encrypted);
      if (plain) {
        active.select(plain.id);
      }
    }
    if (!active.room() || active.room()?.encrypted) {
      return;
    }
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
  const searchHit = signal<Pick<Message, "rid" | "id" | "tmid"> | null>(null);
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
      dirProfile() ||
      pendingDeepLink() ||
      !!meeting() ||
      !!notifications.reply()
    );
  function cancelLogin() {
    batch(() => {
      loginInitial.set("");
      roomTool.set(current()?.activeThread() ? "threads" : null);
      adding.set(false);
    });
  }

  function dismiss() {
    if (dismissTopOverlay()) {
      return true;
    }
    if (pendingDeepLink()) {
      pendingDeepLink.set(null);
    } else if (showDiagnostics()) {
      showDiagnostics.set(false);
    } else if (showDownloads()) {
      showDownloads.set(false);
    } else if (dirProfile()) {
      dirProfile.set(null);
    } else if (showAdmin()) {
      showAdmin.set(false);
    } else if (showDirectory()) {
      showDirectory.set(false);
    } else if (page()) {
      page.set(null);
    } else if (creatingRoom()) {
      creatingRoom.set(false);
    } else if (account()) {
      account.set(false);
    } else if (roomTool()) {
      roomTool.set(null);
    } else if (showHome()) {
      showHome.set(false);
    } else if (adding() && current()) {
      cancelLogin();
    } else {
      return false;
    }
    return true;
  }

  function navigate(next: AccountPage) {
    batch(() => {
      account.set(false);
      page.set(next);
      if (next === "custom") {
        current()?.statusError.set(null);
      }
    });
  }
  const clock = signal(Date.now());
  const refreshWarnings = setInterval(() => clock.set(Date.now()), 60000);
  cleanup(() => clearInterval(refreshWarnings));
  const supportWarning = computed(() => {
    const w = current();
    return !signingIn() && w
      ? w.supportPolicy.warning(clock(), locale(), w.displayName(), w.me.roles ?? [])
      : undefined;
  });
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
    if (compact !== narrow()) {
      showSidebar.set(null);
    }
    compact = narrow();
  });
  const compactExport = () =>
    roomTool() !== null && roomTool() !== "more" && windowSize().width < 925;
  const visible = () => !compactExport() && (showSidebar() ?? !narrow());
  function revealSidebar() {
    if (compactExport()) {
      roomTool.set(null);
    }
    showSidebar.set(true);
  }
  let search: InputRef | undefined;
  const searchIndex = signal(0);
  const spotlight = signal<SpotlightResult>({ users: [], rooms: [] });
  let spotlightTimer: number | undefined;
  let spotlightRequest = 0;
  const rooms = computed(() => {
    const active = current();
    if (!active) {
      return [];
    }
    const q = query().trim().toLowerCase().replace(/^[@#]/, "");
    if (!q) {
      return active.rooms();
    }
    return active
      .rooms()
      .filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          (r.username?.toLowerCase().includes(q) ?? false) ||
          (r.slug?.toLowerCase().includes(q) ?? false),
      );
  });
  const orderedRooms = computed(() =>
    groupSidebarRooms(rooms(), current()?.groups(), !!query().trim()).flatMap((g) => g.rooms),
  );
  const searchTargets = computed(() => {
    const out: { key: string; kind: "room" | "user" | "sroom"; value: string }[] =
      orderedRooms().map((r) => ({
        key: "room:" + r.id,
        kind: "room",
        value: r.id,
      }));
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
    if (!list.length) {
      return "";
    }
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
    if (!active || q.length < 2 || active.cachedOffline()) {
      return;
    }
    spotlightTimer = setTimeout(() => {
      void active.client
        .spotlight(q)
        .then((res) => {
          if (!mounted || req !== spotlightRequest || current() !== active) {
            return;
          }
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
          if (mounted && req === spotlightRequest) {
            spotlight.set({ users: [], rooms: [] });
          }
        });
    }, 220);
  });
  cleanup(() => clearTimeout(spotlightTimer));
  function openSpotlightUser(username: string) {
    const active = current();
    if (!active) {
      return;
    }
    query.set("");
    spotlight.set({ users: [], rooms: [] });
    void active.createDirect([username]).then(
      (id) => {
        if (id && mounted && current() === active) {
          choose(id);
        }
      },
      (e: unknown) => {
        if (mounted && current() === active) {
          active.error.set(reason(e));
        }
      },
    );
  }

  function openSpotlightRoom(roomId: string) {
    const active = current();
    if (!active) {
      return;
    }
    query.set("");
    spotlight.set({ users: [], rooms: [] });
    void active.joinChannel(roomId).then(
      (id) => {
        if (id && mounted && current() === active) {
          choose(id);
        }
      },
      (e: unknown) => {
        if (mounted && current() === active) {
          active.error.set(reason(e));
        }
      },
    );
  }

  function submitSearch() {
    const list = searchTargets();
    const idx = Math.max(0, Math.min(searchIndex(), list.length - 1));
    const target = list[idx];
    if (!target) {
      return;
    }
    if (target.kind === "room") {
      choose(target.value);
    } else if (target.kind === "user") {
      openSpotlightUser(target.value);
    } else {
      openSpotlightRoom(target.value);
    }
  }

  function handleSearchKeyDown(e: { key: string }) {
    const total = searchTargets().length;
    if (e.key === "ArrowDown" && total > 0) {
      searchIndex.update((i) => (i + 1) % total);
    } else if (e.key === "ArrowUp" && total > 0) {
      searchIndex.update((i) => (i - 1 + total) % total);
    }
  }

  let retained: SavedSession[] = [];
  let launchLink: DeepLinkTarget | null = null;
  let scheduledReturnKey: string | undefined;
  let lastRawDeepLink = "";
  let lastRawDeepLinkAt = 0;
  function dispatchDeepLink(target: DeepLinkTarget, confirmed = false) {
    const now = Date.now();
    if (
      !confirmed &&
      target.rawUrl &&
      target.rawUrl === lastRawDeepLink &&
      now - lastRawDeepLinkAt < 500
    ) {
      return;
    }
    lastRawDeepLink = target.rawUrl;
    lastRawDeepLinkAt = now;
    handleDeepLink(target, confirmed);
  }
  const expiredAccount = signal<{
    base: string;
    uid: string;
    username: string;
    roomId?: string;
  } | null>(null);
  let mounted = true;
  function saveState() {
    if (restoring()) {
      return;
    }
    const active: SavedSession[] = [];
    const seen = new Set<string>();
    for (const w of spaces()) {
      const record = w.sessionRecord();
      if (!record) {
        continue;
      }
      const key = record.base + "|" + record.uid;
      seen.add(key);
      record.notifications = notifications.savedTargets(w.key);
      active.push(record);
    }
    for (const item of retained) {
      const key = item.base + "|" + item.uid;
      if (!seen.has(key)) {
        active.push(item);
      }
    }
    const persistedActiveKey =
      scheduledReturnKey && active.some((s) => s.base + "|" + s.uid === scheduledReturnKey)
        ? scheduledReturnKey
        : current()?.key;
    return persistSessions(active, persistedActiveKey).then(
      () => {
        if (mounted && warning()?.key === "error.saveCredential") {
          warning.set(null);
        }
      },
      (error: unknown) => {
        if (mounted) {
          warning.set({
            key: error instanceof KeyringError ? "error.saveCredential" : "error.saveLocal",
          });
        }
      },
    );
  }

  async function saveBeforeRestart() {
    await Promise.all([saveState(), ...spaces().map((workspace) => workspace.flushDrafts())]);
    const [, , saved] = await Promise.all([
      flushLogHistory(),
      flushAccountData(),
      flushPreferences(),
    ]);
    if (!saved) {
      throw new Error(t("error.saveLocal"));
    }
  }
  const idle = setupIdle(spaces);
  const hooks: WorkspaceHooks = {
    onRing: (workspace, event) => {
      conference.handleRingSignal(workspace, event);
      notifications.onRing(workspace, event);
    },
    onNotification: (workspace, item) => {
      void notifications.notify(workspace, item).then((shown) => {
        if (shown) {
          requestWindowAttention();
        }
      });
    },
    onSessionChange: () => saveState(),
    onExpired: (workspace) => {
      if (!mounted || !spaces().includes(workspace)) {
        return;
      }
      const active = current() === workspace && !adding();
      expiredAccount.set({
        base: workspace.client.base,
        uid: workspace.me.id,
        username: workspace.me.profile.username,
        roomId: workspace.selected(),
      });
      removeWorkspace(workspace);
      warning.set({ key: "error.sessionExpired" });
      if (active) {
        openLogin(workspace.client.base);
      }
    },
    onDismissNotifications: (workspace, rid, ids, keepThreads) => {
      if (spaces().includes(workspace)) {
        notifications.clearRoom(workspace.key, rid, ids, keepThreads);
      }
    },
    onManualStatusChange: (workspace) => idle.noteManualStatus(workspace.key),
  };

  function activate(workspace: Workspace | null, persist = true) {
    if (persist) {
      scheduledReturnKey = undefined;
    }
    batch(() => {
      showHome.set(false);
      roomTool.set(workspace?.activeThread() ? "threads" : null);
      creatingRoom.set(false);
      showDirectory.set(false);
      dirProfile.set(null);
      showAdmin.set(false);
      if (current() !== workspace) {
        current()?.apps.cancel();
        screenQueue.cancel();
      }
      searchHit.set(null);
      current.set(workspace);
      adding.set(false);
      account.set(false);
      page.set(null);
      query.set("");
      showSidebar.set(null);
    });
    workspace?.activateHistory();
    if (persist && workspace) {
      void saveState();
    }
  }

  function add(workspace: Workspace) {
    workspace.attachHooks(hooks);
    workspace.mediaCall.attachAttention(requestWindowAttention);
    const previous = expiredAccount();
    if (previous?.base === workspace.client.base && previous.uid === workspace.me.id) {
      if (previous.roomId) {
        workspace.select(previous.roomId, false);
      }
      expiredAccount.set(null);
      warning.set(null);
    }
    retained = retained.filter((item) => item.base + "|" + item.uid !== workspace.key);
    pendingAccounts.set(retained.length > 0 || lockedAccounts());
    const old = spaces().find((w) => w.key === workspace.key);
    if (old) {
      notifications.clearWorkspace(old.key);
      old.close();
      if (old.client.credentials()?.token !== workspace.client.credentials()?.token) {
        void old.client.logout().catch(() => {});
      }
    }
    spaces.update((list) => [...list.filter((w) => w !== old), workspace]);
    activate(workspace);
    const invite = waitingInvitation;
    waitingInvitation = null;
    if (
      invite?.action === "conference" &&
      invite.base === workspace.client.base &&
      invite.callId
    ) {
      openMeeting(workspace, invite.callId, invite.rid);
    }
    if (invite?.base === workspace.client.base && invite.invitation) {
      openCreateRoom("browse", invite.invitation);
    }
    void notifications.ensurePermission();
  }
  const accountCleanups = new Set<Promise<unknown>>();
  function trackCleanup(
    request: Promise<unknown>,
    failure: Notice = { key: "error.saveCredential" },
  ) {
    accountCleanups.add(request);
    void request
      .then(
        (ok) => {
          if (mounted && ok === false) {
            warning.set(failure);
          }
        },
        () => {
          if (mounted) {
            warning.set(failure);
          }
        },
      )
      .finally(() => accountCleanups.delete(request));
  }

  function clearAccountFiles(key: string) {
    forgetDownloads(key);
    trackCleanup(clearPartials(key), { key: "error.saveLocal" });
    trackCleanup(forgetLinks(key), { key: "error.saveLocal" });
  }

  function removeWorkspace(w: Workspace) {
    if (!spaces().includes(w)) {
      return;
    }
    if (conference.workspace() === w) {
      void conference.leave(false);
    }
    clearWorkspaceNetworkConfig(w.client.base, w.key);
    trackCleanup(w.calendar.clear());
    w.close();
    clearAccountFiles(w.key);
    notifications.clearWorkspace(w.key);
    if (w.status() !== "expired") {
      void clearWorkspaceCache(w.key);
      clearWorkspaceDrafts(w.key);
      clearQueuedMessages(w.key);
    }
    retained = retained.filter((item) => item.base + "|" + item.uid !== w.key);
    forgetSession(w.key);
    const remaining = spaces().filter((other) => other !== w);
    spaces.set(remaining);
    if (current() === w) {
      activate(remaining[0] ?? null, false);
    }
    void saveState();
    if (w.status() !== "expired") {
      void w.client.logout().catch(() => warning.set({ key: "error.logout" }));
    }
  }

  function logout() {
    const w = current();
    if (w) {
      removeWorkspace(w);
    }
  }

  function moveWorkspace(w: Workspace, delta: number) {
    const list = spaces().slice();
    const idx = list.indexOf(w);
    const next = idx + delta;
    if (idx < 0 || next < 0 || next >= list.length || !delta) {
      return;
    }
    animateLayout();
    list.splice(idx, 1);
    list.splice(next, 0, w);
    spaces.set(list);
    void saveState();
  }

  function handleDeepLink(target: DeepLinkTarget, confirmed = false) {
    if (target.kind === "auth") {
      if (signingIn()) {
        tray.show();
        receiveLogin(target.rawUrl);
      }
      return;
    }
    if (restoring()) {
      launchLink = target;
      return;
    }
    logEvent("info", "deeplink", `Received deep link for ${target.base}`);
    tray.show();
    const candidates = spaces().filter((w) => w.client.base === target.base);
    const active = current();
    if (active && candidates.includes(active)) {
      candidates.sort((a, b) => Number(b === active) - Number(a === active));
    }
    if (target.kind === "invite" && target.invitation && candidates.length) {
      activate(candidates[0]);
      openCreateRoom("browse", target.invitation);
      return;
    }
    if (target.action === "conference" && target.callId && candidates.length) {
      const w = candidates[0];
      const previousKey = scheduledReturnKey ?? current()?.key ?? preferredAccount;
      const returnKey = previousKey && previousKey !== w.key ? previousKey : undefined;
      if (returnKey) {
        scheduledReturnKey = returnKey;
      }
      // Scheduled conference links must not overwrite the saved primary workspace (`E2E-22`).
      batch(() => {
        activate(w, false);
        openMeeting(w, target.callId!, target.rid, {
          fromScheduledLink: true,
          returnWorkspaceKey: returnKey,
        });
      });
      return;
    }
    const slug = target.roomPath?.split("/").pop()?.toLowerCase();
    for (const workspace of candidates) {
      const room = workspace
        .rooms()
        .find(
          (r) =>
            r.id === target.rid ||
            (slug && (r.slug?.toLowerCase() === slug || r.name.toLowerCase() === slug)),
        );
      if (room) {
        batch(() => {
          activate(workspace);
          choose(room.id);
          if (target.msgId) {
            searchHit.set({ rid: room.id, id: target.msgId });
          }
        });
        return;
      }
    }
    if (candidates.length) {
      activate(candidates[0]);
      return;
    }
    if (!confirmed) {
      pendingDeepLink.set(target);
      return;
    }
    openLogin(target.base);
    if (target.kind === "invite" || target.action === "conference") {
      waitingInvitation = target;
    }
  }

  function choose(id?: string) {
    const active = current();
    if (!id || !active) {
      return;
    }
    showHome.set(false);
    roomTool.set(null);
    searchHit.set(null);
    active.select(id);
    query.set("");
    if (narrow()) {
      showSidebar.set(false);
    }
  }

  function openSearchHit(message: Message) {
    const room = current()
      ?.rooms()
      .find((r) => r.id === message.rid);
    if (!room || room.encrypted) {
      return;
    }
    batch(() => {
      choose(room.id);
      searchHit.set(message);
    });
  }

  function go(by: number) {
    const active = current();
    const list = rooms();
    if (!active || !list.length) {
      return;
    }
    const index = list.findIndex((r) => r.id === active.selected());
    choose(list[(index + by + list.length) % list.length]?.id);
  }

  function openLogin(initial = "") {
    waitingInvitation = null;
    batch(() => {
      showHome.set(false);
      roomTool.set(null);
      creatingRoom.set(false);
      showDirectory.set(false);
      dirProfile.set(null);
      showAdmin.set(false);
      searchHit.set(null);
      account.set(false);
      page.set(null);
      loginInitial.set(initial);
      adding.set(true);
    });
  }
  const tray = setupTray(spaces, current, dismiss);
  if (isAvailable) {
    void indexDesktopLinks().catch(() => {});
  }
  const phone = setupPhone(
    spaces,
    restoring,
    activate,
    () => {
      page.set(null);
      account.set(false);
      tray.show();
    },
    pendingAccounts,
  );
  if (isAvailable) {
    const launchArgs = Application.launch().args;
    if (!launchArgs.some(phone.handle)) {
      const bootLink = extractDeepLinkFromArgs(launchArgs);
      if (bootLink) {
        dispatchDeepLink(bootLink);
      }
    }
  }
  const notifications = setupNotifications({
    spaces,
    active: current,
    adding: signingIn,
    settingsOpen: () => !!page(),
    inForeground: () => !!tray.inForeground(),
    saveTargets: () => void saveState(),
    openTarget: (target) => {
      const workspace = spaces().find((w) => w.key === target.workspaceKey);
      if (!workspace) {
        return;
      }
      tray.show();
      batch(() => {
        activate(workspace);
        choose(target.rid);
        if (target.messageId || target.tmid) {
          searchHit.set({
            rid: target.rid,
            id: target.messageId || target.tmid!,
            tmid: target.messageId ? target.tmid : undefined,
          });
        }
      });
    },
  });
  setGlobalIncomingPredicate(
    () =>
      spaces().some((w) => w.mediaCall.hasPendingIncoming()) ||
      notifications.calls().length > 0,
  );
  cleanup(() => setGlobalIncomingPredicate(null));
  const activeConference = computed(() => {
    const s = conference.state();
    if (!s || s.phase === "error" || s.phase === "ended") {
      return null;
    }
    return s;
  });
  effect(() => {
    const m = meeting();
    if (m && (current() !== m.w || signingIn())) {
      meeting.set(null);
    }
  });
  effect(() => {
    const conf = activeConference();
    const m = meeting();
    if (!conf && !m && scheduledReturnKey && !restoring()) {
      const returnKey = scheduledReturnKey;
      scheduledReturnKey = undefined;
      const origin = spaces().find((w) => w.key === returnKey);
      if (origin && current() !== origin) {
        activate(origin, false);
      }
    }
  });
  const retryingAccounts = signal(false);
  let retryTimer: number | undefined;
  let failures = 0;
  let preferredAccount: string | undefined;
  function resumeWorkspaces() {
    if (!mounted || retryingAccounts()) {
      return;
    }
    clearTimeout(retryTimer);
    const retry = retained.length > 0 && !lockedAccounts();
    retryingAccounts.set(true);
    if (!current()) {
      restoring.set(true);
    }
    restoreError.set(false);
    const attempt = Date.now();
    const timeout = setTimeout(() => {
      if (mounted && restoring()) {
        logEvent("warn", "app", "Workspace restoration is taking over 15 seconds");
      }
    }, 15000);
    void preferencesReady
      .then<SessionStore>(() =>
        retry
          ? { sessions: [...retained], active: current()?.key ?? preferredAccount }
          : loadSessions(),
      )
      .then(async (store) => {
        preferredAccount = store.active;
        logEvent(
          "info",
          "app",
          "Read " +
            store.sessions.length +
            " saved sessions in " +
            (Date.now() - attempt) +
            " ms",
        );
        const connected = new Set(spaces().map((w) => w.key));
        store.sessions = store.sessions.filter(
          (saved) => !connected.has(saved.base + "|" + saved.uid),
        );
        if (!mounted) {
          return;
        }
        lockedAccounts.set(!!store.locked);
        if (!store.sessions.length) {
          pendingAccounts.set(!!store.locked);
          if (store.migrate) {
            restoring.set(false);
            notifications.finishRestore();
            void saveState();
          }
          return;
        }
        retained = [...store.sessions];
        const restored: Workspace[] = [];
        const keep: SavedSession[] = [];
        let expired = false;
        const results = await Promise.allSettled(
          store.sessions.map((item) => Workspace.resume(item, hooks, true)),
        );
        if (!mounted) {
          for (const res of results) {
            if (res.status === "fulfilled") {
              res.value.close();
            }
          }
          return;
        }
        results.forEach((res, index) => {
          const saved = store.sessions[index];
          if (retry && !retained.includes(saved)) {
            if (res.status === "fulfilled") {
              res.value.close();
            }
            return;
          }
          if (res.status === "fulfilled" && res.value.status() !== "expired") {
            restored.push(res.value);
          } else if (
            res.status === "fulfilled" ||
            (res.reason instanceof RequestError && res.reason.status === 401)
          ) {
            expired = true;
            const key = saved.base + "|" + saved.uid;
            trackCleanup(removeCalendarBinding(key));
            clearAccountFiles(key);
            notifications.discard(saved.notifications ?? []);
            expiredAccount.set({
              base: saved.base,
              uid: saved.uid,
              username: saved.username,
              roomId: saved.roomId,
            });
          } else {
            keep.push(saved);
          }
        });
        retained = keep;
        pendingAccounts.set(keep.length > 0 || !!store.locked);
        if (keep.length) {
          failures++;
          logEvent(
            "warn",
            "network",
            "Temporary workspace failures: " + keep.length + " (attempt " + failures + ")",
          );
          if (failures <= 2) {
            retryTimer = setTimeout(
              () => {
                if (
                  mounted &&
                  retained.length &&
                  pendingAccounts() &&
                  !adding() &&
                  network().kind !== "none"
                ) {
                  resumeWorkspaces();
                }
              },
              failures === 1 ? 3000 : 10000,
            );
          } else {
            logEvent(
              "warn",
              "app",
              "Automatic account restoration paused until explicit retry or a network change",
            );
          }
        } else {
          failures = 0;
        }
        const existing = new Set(spaces().map((w) => w.key));
        const added: Workspace[] = [];
        for (const w of restored) {
          if (existing.has(w.key)) {
            w.close();
          } else {
            w.mediaCall.attachAttention(requestWindowAttention);
            const saved = store.sessions.find(
              (s) => s.uid === w.me.id && s.base === w.client.base,
            );
            if (saved?.mailUnsubscribed) {
              w.mailUnsubscribed.set(saved.mailUnsubscribed);
            }
            notifications.restore(w, saved?.notifications ?? []);
            added.push(w);
          }
        }
        batch(() => {
          if (added.length) {
            const wasEmpty = !current() && !adding();
            spaces.update((list) => [...list, ...added]);
            if (wasEmpty) {
              const target = added.find((w) => w.key === store.active) ?? added[0];
              activate(target, false);
            }
          }
          if (expired) {
            warning.set({ key: "error.sessionExpired" });
            if (!current() && !adding()) {
              loginInitial.set(expiredAccount()?.base ?? "");
            }
          }
          restoring.set(false);
          notifications.finishRestore();
        });
        if (expired || connected.size || store.migrate) {
          void saveState();
        }
      })
      .catch(() => {
        if (!mounted) {
          return;
        }
        if (current()) {
          warning.set({ key: "error.restoreFailed" });
        } else {
          restoreError.set(true);
        }
        logEvent("error", "app", "Could not read saved sessions");
      })
      .finally(() => {
        clearTimeout(timeout);
        retryingAccounts.set(false);
        if (!mounted || restoreError()) {
          return;
        }
        logEvent(
          "info",
          "app",
          "Restored " + spaces().length + " workspaces in " + (Date.now() - attempt) + " ms",
        );
        if (restoring()) {
          restoring.set(false);
          notifications.finishRestore();
        }
        if (launchLink) {
          handleDeepLink(launchLink);
          launchLink = null;
        }
      });
  }

  effect(() => {
    const active = current();
    if (!active) {
      return;
    }
    if (!tray.inForeground() || signingIn() || page()) {
      active.activity.stopTyping();
    }
  });
  const secondaryWindowFocused = () => {
    const win = focusedWindow();
    return !!win && !win.main;
  };
  cleanup(
    keymap.bind(
      "mod+k",
      () => {
        if (signingIn() || modalOpen() || secondaryWindowFocused()) {
          return;
        }
        account.set(false);
        revealSidebar();
        search?.focus();
      },
      { when: "always", overFocused: true },
    ),
  );
  for (const direction of [-1, 1]) {
    cleanup(
      keymap.bind(
        direction > 0 ? "ctrl+tab" : "ctrl+shift+tab",
        () => {
          const list = spaces();
          const active = current();
          if (
            !active ||
            list.length < 2 ||
            signingIn() ||
            modalOpen() ||
            secondaryWindowFocused()
          ) {
            return;
          }
          activate(list[(list.indexOf(active) + direction + list.length) % list.length]);
        },
        { when: "always", overFocused: true },
      ),
    );
  }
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
      if (current() && !signingIn()) {
        navigate("preferences");
      }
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
      if (current() && !signingIn()) {
        showDirectory.set(true);
      }
    },
    canOpenDirectory: () => !!current() && !signingIn(),
    quit: requestQuit,
  });
  const stopUrlScheme = UrlScheme.on("open", ({ url }) => {
    if (!mounted || phone.handle(url)) {
      return;
    }
    const target = parseDeepLink(url);
    if (target) {
      dispatchDeepLink(target);
    }
  });
  const stopSecondInstance = isAvailable
    ? Application.on("secondInstance", ({ args }) => {
        if (!mounted) {
          return;
        }
        tray.show();
        if (args.some(phone.handle)) {
          return;
        }
        const target = extractDeepLinkFromArgs(args);
        if (target) {
          dispatchDeepLink(target);
        }
      })
    : () => {};
  let shuttingDown: Promise<void> | undefined;
  function requestQuit() {
    if (shuttingDown) {
      return;
    }
    void shutdown().then(() => Application.quit());
  }

  function shutdown() {
    if (shuttingDown) {
      return shuttingDown;
    }
    mounted = false;
    clearTimeout(retryTimer);
    while (reconnectTimers.length) {
      clearTimeout(reconnectTimers.pop());
    }
    closeDocument();
    const media = stopMedia();
    const phoneStop = phone.stop();
    notifications.stop();
    conference.dispose();
    meeting.set(null);
    screenQueue.cancel();
    idle.stop();
    tray.stop();
    const downloads = stopDownloads();
    const save = saveBeforeRestart();
    const caches = spaces().flatMap((w) => [w.flushSnapshot(), w.calendar.close()]);
    for (const workspace of spaces()) {
      workspace.close();
    }
    stopNativeBridge();
    shuttingDown = Promise.allSettled([
      save,
      downloads,
      media,
      phoneStop,
      flushPreviews(),
      flushTransfers(),
      stopCaptures(),
      ...accountCleanups,
      ...caches,
    ]).then(() => {});
    return shuttingDown;
  }
  const stopQuitRequest = isAvailable ? Application.on("quitRequest", requestQuit) : () => {};
  const stopQuit = isAvailable ? Application.on("quit", shutdown) : () => {};

  logEvent("info", "app", "Desktop listeners ready after " + (Date.now() - started) + " ms");
  resumeWorkspaces();

  // Stagger-reconnect all workspaces & flush pending outbox when network returns or system wakes
  let wasOffline = false;
  let lastWake = wakeCount();
  const reconnectTimers: number[] = [];
  const staggerReconnect = (reasonTag: string) => {
    while (reconnectTimers.length) {
      clearTimeout(reconnectTimers.pop());
    }
    const list = spaces();
    list.forEach((w, idx) => {
      const timer = setTimeout(() => {
        if (!mounted) {
          return;
        }
        logEvent("info", "network", `Staggered reconnect (${reasonTag})`, w.client.base);
        w.reconnect();
      }, idx * 250);
      reconnectTimers.push(timer);
    });
  };
  effect(() => {
    const state = network();
    const offline = state.kind === "none";
    if (wasOffline && !offline) {
      staggerReconnect("network-online");
      if (retained.length && !adding()) {
        failures = 0;
        resumeWorkspaces();
      }
    }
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
    clearTimeout(retryTimer);
    while (reconnectTimers.length) {
      clearTimeout(reconnectTimers.pop());
    }
    stopUrlScheme();
    stopSecondInstance();
    stopQuitRequest();
    stopQuit();
    mounted = false;
    for (const w of spaces()) {
      w.close();
    }
  });

  const dismissAlert = () => {
    const active = current();
    if (warning()) {
      warning.set(null);
    } else if (active?.statusError()) {
      active.statusError.set(null);
    } else {
      active?.error.set(null);
    }
  };

  return (
    <View
      testID="root"
      onWheel={dismissTip}
      onMouseMove={idle.touch}
      onMouseUp={idle.touch}
      style={{
        width: windowSize().width,
        height: windowSize().height,
        backgroundColor: c().paper,
      }}
    >
      <DocumentWindow workspaces={spaces()} />
      <TabStrip
        spaces={spaces()}
        current={current()}
        activate={(w) => activate(w)}
        adding={signingIn()}
        add={() => {
          if (adding()) {
            cancelLogin();
          } else {
            openLogin();
          }
        }}
        downloads={() => showDownloads.set(true)}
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
          <Text style={{ fontSize: 14, color: c().muted }}>
            {t(restoreError() ? "error.restoreFailed" : "login.signingIn")}
          </Text>
          <If when={restoreError()}>
            <Action
              id="retry-initialization"
              label={t("login.retryRestore")}
              action={resumeWorkspaces}
            />
          </If>
        </View>
      </If>
      <If when={supportWarning()}>
        {(info) => (
          <View
            testID="support-warning"
            style={{
              flexDirection: "row",
              alignItems: "center",
              padding: 8,
              gap: 7,
              backgroundColor: c().tint,
            }}
          >
            <Text style={{ fontSize: 13, color: c().ink, flex: 1, numberOfLines: 3 }}>
              {info().text ||
                (info().expired
                  ? t("supportCycle.expired")
                  : t("supportCycle.days", { days: info().days }))}
            </Text>
            <Action
              label={t("supportCycle.details")}
              action={() =>
                void openWeb(
                  info().link || "https://docs.rocket.chat/docs/version-durability",
                ).catch(() => {})
              }
            />
            <Action
              id="snooze-support"
              label={t("supportCycle.dismiss")}
              action={() => current()?.supportPolicy.dismiss()}
            />
          </View>
        )}
      </If>
      <If when={hasUnsavedPreferences() && !page()}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: c().tint,
            paddingHorizontal: 12,
          }}
        >
          <Text
            accessibilityLiveRegion="polite"
            style={{ fontSize: 13, color: c().ink, flex: 1 }}
          >
            {t("error.saveLocal")}
          </Text>
          <Action
            id="app-retry-preferences"
            label={t("prefs.retrySave")}
            action={retryPreferences}
          />
        </View>
      </If>
      <If when={pendingAccounts() && !restoring() && !retryingAccounts()}>
        <View
          style={{
            flexDirection: "row",
            paddingHorizontal: 12,
            alignItems: "center",
            backgroundColor: c().tint,
          }}
        >
          <Text style={{ fontSize: 13, color: c().ink, flex: 1 }}>
            {t(lockedAccounts() ? "error.lockedAccounts" : "login.restoreFailed")}
          </Text>
          <Action
            id="retry-accounts"
            label={t("login.retryRestore")}
            action={() => {
              failures = 0;
              resumeWorkspaces();
            }}
          />
          <Action
            id="restore-logs"
            label={t("menu.diagnostics")}
            action={() => {
              diagnosticsTab.set("logs");
              showDiagnostics.set(true);
            }}
          />
          <If
            when={!current()}
            else={
              <Tool
                icon="close"
                label={t("nav.closeAlert")}
                action={() => pendingAccounts.set(false)}
              />
            }
          >
            <Action
              id="restore-login"
              label={t("nav.add")}
              action={() => {
                pendingAccounts.set(false);
                openLogin();
              }}
            />
          </If>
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
            <Text
              style={{ flex: 1, color: c().accent, fontSize: 13 }}
              accessibilityLiveRegion="polite"
            >
              {noticeText(warning())}
            </Text>
            <Tool icon="close" label={t("nav.closeAlert")} action={() => warning.set(null)} />
          </View>
        </If>
        <SignIn
          theme={theme}
          selectLanguage={selectLanguage}
          initial={loginInitial()}
          initialUsername={
            expiredAccount()?.base === loginInitial() ? expiredAccount()?.username : undefined
          }
          cancel={current() ? cancelLogin : undefined}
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
                if (visible()) {
                  showSidebar.set(false);
                } else {
                  revealSidebar();
                }
              }}
              query={query()}
              change={(value) => {
                query.set(value);
                if (value) {
                  revealSidebar();
                }
              }}
              open={submitSearch}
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
                invitation={invitation()}
                close={() => {
                  creatingRoom.set(false);
                  invitation.set("");
                }}
                openRoom={choose}
              />
            </If>
            <If when={page()}>
              <Settings
                w={active()}
                page={page()!}
                login={() => openLogin(active().client.base)}
                discardHistories={() => {
                  for (const w of spaces()) {
                    w.discardCachedHistory();
                  }
                }}
                navigate={navigate}
                close={() => page.set(null)}
                theme={theme}
                selectLanguage={selectLanguage}
                phone={phone}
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
              {(u) => (
                <UserCardDialog
                  w={active()}
                  username={u()}
                  close={() => dirProfile.set(null)}
                />
              )}
            </If>
            <If when={showAdmin()}>
              <AdminConsoleDialog w={active()} close={() => showAdmin.set(false)} />
            </If>
            <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
              <If when={workspaceNavigation() === "rail" && !narrow()}>
                <WorkspaceRail
                  spaces={spaces()}
                  current={active()}
                  activate={activate}
                  add={() => openLogin()}
                />
              </If>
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
                <If
                  when={
                    active().setupPending() &&
                    active().isAdmin() &&
                    active().sitePermission("edit-privileged-setting")
                  }
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      backgroundColor: c().tint,
                      paddingHorizontal: 12,
                      gap: 6,
                    }}
                  >
                    <Text style={{ flex: 1, fontSize: 13, color: c().ink }}>
                      {t("deploy.resume")}
                    </Text>
                    <Action
                      id="continue-deployment"
                      label={t("deploy.title")}
                      action={() => showAdmin.set(true)}
                    />
                  </View>
                </If>
                <If
                  when={
                    activeConference() && meeting()?.id !== activeConference()?.callId
                      ? activeConference()
                      : null
                  }
                >
                  {(activeConf) => (
                    <View
                      testID="active-conference-bar"
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        backgroundColor: c().tint,
                        borderBottomWidth: 1,
                        borderBottomColor: c().border,
                      }}
                    >
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13,
                          fontWeight: 600,
                          color: c().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {(conference.workspace()?.displayName() ?? "") +
                          " · " +
                          (activeConf().title || activeConf().callId) +
                          (activeConf().screenShare
                            ? " · " +
                              t("share.sharingSource", {
                                name: activeConf().screenShare!.source.name,
                              })
                            : "")}
                      </Text>
                      <Action
                        id="conference-return"
                        primary
                        label={t("call.return")}
                        action={() => {
                          const confW = conference.workspace();
                          if (confW) {
                            batch(() => {
                              activate(confW, false);
                              openMeeting(confW, activeConf().callId, activeConf().rid, {
                                fromScheduledLink: !!scheduledReturnKey,
                                returnWorkspaceKey: scheduledReturnKey,
                              });
                            });
                          }
                        }}
                      />
                      <If when={activeConf().screenShare}>
                        <Action
                          id="conference-bar-stop-share"
                          label={t("share.stop")}
                          action={() => void conference.stopScreenShare()}
                        />
                      </If>
                      <Action
                        id="conference-bar-leave"
                        label={t("call.leave")}
                        action={() => {
                          const returnKey = scheduledReturnKey;
                          scheduledReturnKey = undefined;
                          void conference.leave(true).then(() => {
                            if (mounted && returnKey) {
                              const origin = spaces().find((w) => w.key === returnKey);
                              if (origin) {
                                activate(origin, false);
                              }
                            }
                          });
                        }}
                      />
                    </View>
                  )}
                </If>
                <Each
                  of={spaces().filter((w) => !!w.mediaCall.activeCall())}
                  key={(w) => w.key}
                >
                  {(w) => <VoiceCallBar w={w()} session={w().mediaCall.activeCall()!} />}
                </Each>
                <If when={notifications.calls().length}>
                  <View style={{ padding: 8, backgroundColor: c().tint, gap: 4 }}>
                    <Text style={{ fontWeight: 600, fontSize: 13, color: c().ink }}>
                      {t("desk.calls", { count: notifications.calls().length })}
                    </Text>
                    <Each
                      of={notifications.calls()}
                      key={(item) =>
                        JSON.stringify([item.w.key, item.call.callId, item.call.rid])
                      }
                    >
                      {(item) => (
                        <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                          <Text
                            style={{ fontSize: 13, color: c().ink, flex: 1, numberOfLines: 1 }}
                          >
                            {item().w.displayName() +
                              " · @" +
                              item().w.me.profile.username +
                              " · " +
                              item()
                                .w.rooms()
                                .find((r) => r.id === item().call.rid)?.name}
                          </Text>
                          <Action
                            id={"accept-" + item().call.callId}
                            primary
                            label={t("voice.accept")}
                            action={() => {
                              const { w, call } = item();
                              activate(w);
                              notifications.ringing.clear(w, call.rid, call.callId);
                              openMeeting(w, call.callId, call.rid);
                              void conference.acceptIncoming(w, call).catch(() => {});
                            }}
                          />
                          <Action
                            id={"review-" + item().call.callId}
                            label={t("desk.review")}
                            action={() => {
                              const { w, call } = item();
                              activate(w);
                              openMeeting(w, call.callId, call.rid);
                              notifications.ringing.clear(w, call.rid, call.callId);
                            }}
                          />
                          <Action
                            id={"dismiss-" + item().call.callId}
                            label={t("desk.dismiss")}
                            action={() => {
                              const { w, call } = item();
                              notifications.ringing.clear(w, call.rid, call.callId);
                              void conference.declineIncoming(w, call);
                            }}
                          />
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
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
                    <If
                      when={warning()?.key === "error.sessionExpired" ? expiredAccount() : null}
                    >
                      {(expired) => (
                        <Action
                          id="alert-sign-in"
                          label={t("login.signIn")}
                          action={() => openLogin(expired().base)}
                        />
                      )}
                    </If>
                    <If
                      when={
                        !warning() &&
                        (active().error()?.key === "error.network" ||
                          active().error()?.key === "error.http")
                      }
                    >
                      <Action
                        id="alert-retry"
                        label={t("login.retryRestore")}
                        action={() => active().reconnect()}
                      />
                    </If>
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
                  <View
                    style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14 }}
                  >
                    <Text style={{ color: c().muted }}>{t("nav.empty")}</Text>
                    <Action
                      id="empty-directory"
                      primary
                      label={t("directory.title")}
                      action={() => showDirectory.set(true)}
                    />
                    <Action
                      id="empty-dm"
                      label={t("createNew.direct")}
                      action={() => openCreateRoom("dm")}
                    />
                    <Action
                      id="empty-channel"
                      label={t("createNew.channel")}
                      action={() => openCreateRoom("create")}
                    />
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
                      current={() => (adding() ? null : current())}
                      room={room()}
                      tool={roomTool}
                      hide={tray.escape}
                      blocked={modalOpen()}
                      canAutoRead={!!tray.inForeground() && !page() && roomTool() !== "search"}
                      openSearchHit={openSearchHit}
                      searchHit={searchHit()}
                      consumeSearchHit={() => searchHit.set(null)}
                    />
                  )}
                </Each>
              </View>
            </View>
          </View>
        )}
      </If>
      <Each of={meeting() ? [meeting()!] : []} key={(m) => JSON.stringify([m.w.key, m.id])}>
        {(item) => (
          <MeetingPanel
            item={item()}
            onClosed={(closed) => {
              if (closed.fromScheduledLink && !conference.state()) {
                const returnKey = closed.returnWorkspaceKey ?? scheduledReturnKey;
                scheduledReturnKey = undefined;
                if (returnKey) {
                  const origin = spaces().find((w) => w.key === returnKey);
                  if (origin) {
                    activate(origin, false);
                  }
                }
              }
            }}
          />
        )}
      </Each>
      <If when={notifications.reply()}>
        {(item) => <QuickReply current={item()} close={() => notifications.reply.set(null)} />}
      </If>
      <If when={externalPrompt()}>{(target) => <ExternalPrompt target={target()} />}</If>
      <If when={phone.target()}>
        <PhoneDialog
          phone={phone}
          hasPendingIncoming={() =>
            spaces().some((w) => w.mediaCall.hasPendingIncoming()) ||
            notifications.calls().length > 0
          }
        />
      </If>
      <If when={showDownloads()}>
        <DownloadsDialog
          account={current()?.status() === "expired" ? "" : (current()?.key ?? "")}
          close={() => showDownloads.set(false)}
        />
      </If>
      <If when={showDiagnostics()}>
        <DiagnosticsDialog
          workspaces={spaces()}
          initialTab={diagnosticsTab()}
          beforeRestart={async () => {
            await saveBeforeRestart();
            await flushDownloadHistory();
          }}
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
            <Text style={{ fontSize: 16, fontWeight: 700, color: c().ink }}>
              {t("extra.crashTitle")}
            </Text>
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

function Bootstrap() {
  const ready = signal(false);
  const error = signal(false);
  const prepare = () => {
    error.set(false);
    void prepareLocalStore(parsePlacement, async () => {
      await clearPartials();
      await clearDatabase();
      await forgetSavedAccounts();
      await resetPhoneHandler();
    })
      .then(() => ready.set(true))
      .catch(() => error.set(true));
  };
  prepare();
  return (
    <If
      when={ready()}
      else={
        <View
          style={{
            flex: 1,
            backgroundColor: c().paper,
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
        >
          <If when={error()}>
            <Text style={{ color: c().ink }}>{t("error.restoreFailed")}</Text>
            <Action id="startup-retry" label={t("login.retryRestore")} action={prepare} />
          </If>
        </View>
      }
    >
      <RootApp />
    </If>
  );
}
mount(Bootstrap);
