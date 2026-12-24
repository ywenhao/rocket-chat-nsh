import config from "../nsh.json";
import { desktopAlerts, notificationIcon, Ringing, type RingEvent } from "./desktopAlerts";
import { requestWindowAttention } from "./desktop";
import { managed, readPreference, savePreference } from "./preferences";
import { cleanup, computed, effect, Notifications, signal, type Accessor } from "nsh";
import { t } from "nsh/i18n";
import { combineBadges, hasRoomUnread, type IncomingNotification, type Presence } from "./protocol";
import type { SavedNotification } from "./sessions";
import type { Workspace } from "./workspace";

export interface NotificationTarget extends SavedNotification {
  workspaceKey: string;
}

interface NotificationFilter {
  enabled: boolean;
  presence: Presence;
  inForeground: boolean;
  activeWorkspaceKey: string;
  activeRoomId: string;
  adding: boolean;
  settingsOpen: boolean;
  workspaceKey: string;
  rid: string;
}

export function shouldNotify(input: NotificationFilter) {
  if (!input.enabled) return false;
  if (input.presence === "busy") return false;
  if (
    input.inForeground &&
    !input.adding &&
    !input.settingsOpen &&
    input.activeWorkspaceKey === input.workspaceKey &&
    input.activeRoomId === input.rid
  ) {
    return false;
  }
  return true;
}

export function formatNotification(
  incoming: IncomingNotification,
  workspaceName: string,
  showPreview: boolean,
) {
  const title = incoming.title || incoming.senderName || workspaceName;
  const body = !showPreview
    ? t("notifications.hiddenBody")
    : incoming.encrypted
      ? t("message.encrypted")
      : incoming.body || t("tray.alert");
  return { title, body };
}

function allowsDesktop(workspace: Workspace, rid: string) {
  const room = workspace.rooms().find((item) => item.id === rid);
  if (!room || room.muted) return false;
  const mode =
    room.desktopNotifications && room.desktopNotifications !== "default"
      ? room.desktopNotifications
      : workspace.me.preferences?.desktopNotifications;
  return mode !== "nothing";
}

// The OS can deliver a click before the workspace sessions have finished loading.
export function notificationRoutes(options: {
  spaces: () => Workspace[];
  openTarget: (target: NotificationTarget) => void;
  saveTargets: () => void;
  close: (id: string) => void;
}) {
  const recent = new Map<string, NotificationTarget>();
  const targets = new Map<string, NotificationTarget>();
  const pendingPresses = new Set<string>();
  let ready = false;

  function remember(target: NotificationTarget) {
    const key = JSON.stringify([target.workspaceKey, target.rid, target.messageId || target.id]);
    if (recent.has(key) || targets.has(target.id)) return false;
    recent.set(key, target);
    targets.set(target.id, target);
    if (recent.size > 200) {
      const oldest = recent.entries().next().value;
      if (oldest) {
        recent.delete(oldest[0]);
        dismiss(oldest[1].id);
      }
    }
    return true;
  }

  function dismiss(id: string) {
    if (!targets.delete(id)) return;
    options.close(id);
  }

  function take(id: string) {
    const target = targets.get(id);
    if (!target) return;
    targets.delete(id);
    options.saveTargets();
    return target;
  }

  function openNotification(id: string) {
    if (!ready) {
      if (id.startsWith("rc-") && pendingPresses.size < 100) pendingPresses.add(id);
      return;
    }
    const target = targets.get(id);
    if (!target) return;
    dismiss(id);
    options.saveTargets();
    const w = options.spaces().find((space) => space.key === target.workspaceKey);
    if (!w || w.status() === "expired" || !w.rooms().some((room) => room.id === target.rid)) return;
    options.openTarget(target);
  }

  function forget(id: string) {
    if (targets.delete(id)) for (const [key, value] of recent) if (value.id === id) recent.delete(key);
  }

  function clearWorkspace(workspaceKey: string) {
    for (const [id, target] of targets) if (target.workspaceKey === workspaceKey) dismiss(id);
    for (const [key, value] of recent) {
      if (value.workspaceKey === workspaceKey) recent.delete(key);
    }
  }

  function clearRoom(
    workspaceKey: string,
    rid: string,
    ids?: ReadonlySet<string>,
    keepThreads?: readonly string[],
  ) {
    let changed = false;
    for (const [id, target] of targets) {
      if (target.workspaceKey !== workspaceKey || target.rid !== rid) continue;
      if (target.tmid && keepThreads?.includes(target.tmid)) continue;
      if (ids && !ids.has(target.messageId) && !(target.tmid && ids.has(target.tmid))) continue;
      dismiss(id);
      changed = true;
    }
    if (changed) options.saveTargets();
  }

  function savedTargets(workspaceKey: string) {
    const saved: SavedNotification[] = [];
    for (const { workspaceKey: key, id, rid, tmid, messageId } of targets.values()) {
      if (key === workspaceKey) saved.push({ id, rid, tmid, messageId });
    }
    return saved.length ? saved.slice(-50) : undefined;
  }

  function restore(workspace: Workspace, saved: SavedNotification[]) {
    for (const target of saved) {
      const room = workspace.rooms().find((r) => r.id === target.rid);
      if (
        room &&
        (pendingPresses.has(target.id) ||
          workspace.cachedOffline() ||
          (!room.muted &&
            allowsDesktop(workspace, room.id) &&
            (target.tmid ? room.unreadThreads?.includes(target.tmid) : hasRoomUnread(room))))
      ) {
        if (!remember({ ...target, workspaceKey: workspace.key }) && !targets.has(target.id))
          options.close(target.id);
      } else options.close(target.id);
    }
  }

  function discard(saved: SavedNotification[]) {
    for (const { id } of saved) options.close(id);
  }
  function finishRestore() {
    ready = true;
    for (const id of pendingPresses) openNotification(id);
    pendingPresses.clear();
  }

  return {
    remember,
    forget,
    take,
    has: (id: string) => targets.has(id),
    openNotification,
    clearWorkspace,
    clearRoom,
    savedTargets,
    restore,
    discard,
    finishRestore,
    closeAll() {
      for (const id of targets.keys()) dismiss(id);
    },
  };
}

export function setupNotifications(options: {
  spaces: Accessor<Workspace[]>;
  active: Accessor<Workspace | null>;
  adding: Accessor<boolean>;
  settingsOpen: Accessor<boolean>;
  inForeground: () => boolean;
  openTarget: (target: NotificationTarget) => void;
  saveTargets: () => void;
}) {
  const reply = signal<{ w: Workspace; target: NotificationTarget } | null>(null);
  const calls = signal<{ w: Workspace; call: RingEvent }[]>([]);
  const ringing = new Ringing<Workspace>(requestWindowAttention, (list) => calls.set(list));
  const desktop = desktopAlerts((id, event) => {
    if (event === "default") {
      routing.openNotification(id);
      return;
    }
    const target = routing.take(id);
    if (event !== "reply" || !target || !alive || !enabled() || reply()) return;
    const w = options.spaces().find((item) => item.key === target.workspaceKey);
    if (!w || !w.canQuickReply(target.rid)) return;
    options.openTarget(target);
    reply.set({ w, target });
  });
  const enabled = signal(true);
  const preview = signal(true);
  const routing = notificationRoutes({
    ...options,
    close: (id) => {
      if (!desktop.close(id)) void Notifications.close(id).catch(() => {});
    },
  });
  const {
    remember,
    openNotification,
    clearWorkspace,
    clearRoom,
    savedTargets,
    restore,
    discard,
    finishRestore,
  } = routing;
  let enabledPicked = false;
  let previewPicked = false;
  let alive = true;
  let stopPress: (() => void) | undefined;
  function stop() {
    if (!alive) return;
    alive = false;
    stopPress?.();
    desktop.stop();
    ringing.clear();
    reply.set(null);
    void Notifications.setBadge(0).catch(() => {});
  }
  cleanup(stop);
  void readPreference("notifications")
    .then((saved) => {
      if (alive && !enabledPicked && (saved === "on" || saved === "off")) enabled.set(saved === "on");
    })
    .catch(() => {});
  void readPreference("notificationsPreview")
    .then((saved) => {
      if (alive && !previewPicked && (saved === "on" || saved === "off")) preview.set(saved === "on");
    })
    .catch(() => {});

  async function ensurePermission() {
    try {
      const status = await Notifications.permission();
      if (status === "granted") return true;
      if (status === "default") return (await Notifications.requestPermission()) === "granted";
      return false;
    } catch {
      return false;
    }
  }

  async function sendTestNotification() {
    if (!(await ensurePermission()) || !alive) return false;
    try {
      return await Notifications.show({
        id: "desktop-notification-test",
        title: t("notifications.test"),
        body: t("notifications.testBody"),
      });
    } catch {
      return false;
    }
  }

  async function notify(workspace: Workspace, incoming: IncomingNotification) {
    if (!incoming.rid || incoming.senderId === workspace.me.id) return false;
    const room = () => workspace.rooms().find((r) => r.id === incoming.rid);
    const canShow = () => {
      const current = room();
      return (
        alive &&
        options.spaces().includes(workspace) &&
        workspace.status() !== "expired" &&
        !!current &&
        !current.muted &&
        allowsDesktop(workspace, current.id) &&
        shouldNotify({
          enabled: enabled(),
          presence: workspace.presence(),
          inForeground: options.inForeground(),
          activeWorkspaceKey: options.active()?.key ?? "",
          activeRoomId: options.active()?.selected() ?? "",
          adding: options.adding(),
          settingsOpen: options.settingsOpen(),
          workspaceKey: workspace.key,
          rid: incoming.rid,
        })
      );
    };
    if (!room() && alive && options.spaces().includes(workspace)) await workspace.refreshRooms();
    if (!canShow()) return false;
    // The OS only sees an opaque identifier. Store the routing data with this login.
    const id = "rc-" + crypto.randomUUID();
    if (
      !remember({
        id,
        workspaceKey: workspace.key,
        rid: incoming.rid,
        messageId: incoming.id,
        tmid: incoming.tmid,
      })
    )
      return false;
    let shown = false;
    try {
      if (!(await ensurePermission()) || !routing.has(id) || !canShow()) return false;
      const safeIncoming = room()?.encrypted ? { ...incoming, encrypted: true } : incoming;
      const { title, body } = formatNotification(safeIncoming, workspace.name, preview());
      if (desktop.available()) {
        const current = room();
        const avatar = current && preview() && !current.encrypted ? workspace.roomAvatarOf(current) : "";
        shown = await desktop.show({
          id,
          title: title.slice(0, 180),
          body: body.slice(0, 1024),
          app: config.id,
          open: t("desk.open"),
          reply: preview() && incoming.id && workspace.canQuickReply(incoming.rid) ? t("desk.reply") : "",
          icon: notificationIcon(avatar),
        });
      }
      if (!shown && routing.has(id) && canShow()) shown = await Notifications.show({ id, title, body });
      if (!shown) return false;
      if (!routing.has(id) || !canShow()) {
        if (!desktop.close(id)) void Notifications.close(id).catch(() => {});
        routing.forget(id);
        return false;
      }
      options.saveTargets();
      return true;
    } catch {
      return false;
    } finally {
      if (!shown) routing.forget(id);
    }
  }

  effect(() => {
    const item = reply();
    if (
      item &&
      (!enabled() ||
        options.active() !== item.w ||
        item.w.selected() !== item.target.rid ||
        !item.w.canQuickReply(item.target.rid))
    )
      reply.set(null);
    for (const { w, call } of calls())
      if (
        !enabled() ||
        !options.spaces().includes(w) ||
        w.status() === "expired" ||
        w.status() === "reconnecting" ||
        w.presence() === "busy" ||
        !allowsDesktop(w, call.rid)
      )
        ringing.clear(w, call.rid);
  });
  const totalUnread = computed(() => {
    const badge = combineBadges(options.spaces().map((w) => w.unread()));
    return typeof badge === "number" ? badge : badge === "dot" ? 1 : 0;
  });
  effect(() => {
    if (alive) void Notifications.setBadge(totalUnread()).catch(() => {});
  });

  try {
    stopPress = Notifications.on("press", ({ id }) => {
      if (alive) openNotification(id);
    });
  } catch {
    // Unavailable in environments without notification support.
  }

  return {
    stop,
    reply,
    calls,
    ringing,
    onRing(w: Workspace, event: RingEvent) {
      if (!alive || !options.spaces().includes(w)) return;
      ringing.update(w, event, w.me.id, enabled() && w.presence() !== "busy" && allowsDesktop(w, event.rid));
    },
    enabled: () => enabled(),
    preview: () => preview(),
    setEnabled(next: boolean) {
      if (managed("notifications")) return;
      enabledPicked = true;
      enabled.set(next);
      savePreference("notifications", next ? "on" : "off");
      if (next) void ensurePermission();
      else {
        routing.closeAll();
        options.saveTargets();
      }
    },
    setPreview(next: boolean) {
      if (managed("notificationsPreview")) return;
      previewPicked = true;
      preview.set(next);
      savePreference("notificationsPreview", next ? "on" : "off");
    },
    notify,
    savedTargets,
    restore,
    finishRestore,
    sendTestNotification,
    clearWorkspace,
    discard,
    clearRoom,
    ensurePermission,
  };
}
