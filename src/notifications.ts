import { cleanup, computed, effect, Notifications, signal, Storage, type Accessor } from "nsh";
import { t } from "nsh/i18n";
import { combineBadges, type IncomingNotification, type Presence } from "./protocol";
import type { Workspace } from "./workspace";

export interface NotificationTarget {
  workspaceKey: string;
  rid: string;
  tmid?: string;
}

export interface NotificationFilter {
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

export function setupNotifications(options: {
  spaces: Accessor<Workspace[]>;
  active: Accessor<Workspace>;
  adding: Accessor<boolean>;
  settingsOpen: Accessor<boolean>;
  inForeground: () => boolean;
  openTarget: (target: NotificationTarget) => void;
}) {
  const enabled = signal(true);
  const preview = signal(true);
  const recentIds: string[] = [];
  const recentSet = new Set<string>();
  const targets = new Map<string, NotificationTarget>();
  const workspaceNotifications = new Map<string, Set<string>>();

  let enabledPicked = false;
  let previewPicked = false;
  void Storage.getItem("notifications")
    .then((saved) => {
      if (!enabledPicked && (saved === "on" || saved === "off")) enabled.set(saved === "on");
    })
    .catch(() => {});
  void Storage.getItem("notificationsPreview")
    .then((saved) => {
      if (!previewPicked && (saved === "on" || saved === "off")) preview.set(saved === "on");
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

  function remember(id: string, target: NotificationTarget) {
    if (recentSet.has(id)) return false;
    recentSet.add(id);
    recentIds.push(id);
    targets.set(id, target);
    let set = workspaceNotifications.get(target.workspaceKey);
    if (!set) {
      set = new Set();
      workspaceNotifications.set(target.workspaceKey, set);
    }
    set.add(id);
    while (recentIds.length > 200) {
      const oldest = recentIds.shift();
      if (oldest) {
        recentSet.delete(oldest);
        const oldTarget = targets.get(oldest);
        targets.delete(oldest);
        if (oldTarget) workspaceNotifications.get(oldTarget.workspaceKey)?.delete(oldest);
      }
    }
    return true;
  }

  async function notify(workspace: Workspace, incoming: IncomingNotification) {
    if (!incoming.rid || incoming.senderId === workspace.me.id) return false;
    if (
      !shouldNotify({
        enabled: enabled(),
        presence: workspace.presence(),
        inForeground: options.inForeground(),
        activeWorkspaceKey: options.active().key,
        activeRoomId: options.active().selected(),
        adding: options.adding(),
        settingsOpen: options.settingsOpen(),
        workspaceKey: workspace.key,
        rid: incoming.rid,
      })
    ) {
      return false;
    }
    const id = workspace.key + "|" + incoming.rid + "|" + (incoming.id || String(Date.now()));
    if (!remember(id, { workspaceKey: workspace.key, rid: incoming.rid, tmid: incoming.tmid })) {
      return false;
    }
    if (!(await ensurePermission())) return false;
    // Re-check that the workspace was not signed out while awaiting permission.
    if (!options.spaces().some((w) => w.key === workspace.key)) return false;
    const { title, body } = formatNotification(incoming, workspace.name, preview());
    try {
      return await Notifications.show({ id, title, body });
    } catch {
      return false;
    }
  }

  function clearWorkspace(workspaceKey: string) {
    const ids = workspaceNotifications.get(workspaceKey);
    if (!ids) return;
    workspaceNotifications.delete(workspaceKey);
    for (const id of ids) {
      targets.delete(id);
      void Notifications.close(id).catch(() => {});
    }
    if (!options.spaces().some((w) => w.client && w.key !== workspaceKey)) {
      void Notifications.closeAll().catch(() => {});
    }
  }

  function clearRoom(workspaceKey: string, rid: string) {
    const ids = workspaceNotifications.get(workspaceKey);
    if (!ids) return;
    for (const id of ids) {
      if (targets.get(id)?.rid === rid) {
        ids.delete(id);
        targets.delete(id);
        void Notifications.close(id).catch(() => {});
      }
    }
  }

  const totalUnread = computed(() => {
    const badge = combineBadges(options.spaces().map((w) => w.unread()));
    return typeof badge === "number" ? badge : badge === "dot" ? 1 : 0;
  });
  effect(() => {
    void Notifications.setBadge(totalUnread()).catch(() => {});
  });

  try {
    cleanup(
      Notifications.on("press", ({ id }) => {
        const target = targets.get(id);
        if (!target) return;
        if (!options.spaces().some((w) => w.key === target.workspaceKey)) return;
        options.openTarget(target);
      }),
    );
  } catch {
    // Unavailable in environments without notification support.
  }

  return {
    enabled: () => enabled(),
    preview: () => preview(),
    setEnabled(next: boolean) {
      enabledPicked = true;
      enabled.set(next);
      void Storage.setItem("notifications", next ? "on" : "off").catch(() => {});
      if (next) void ensurePermission();
    },
    setPreview(next: boolean) {
      previewPicked = true;
      preview.set(next);
      void Storage.setItem("notificationsPreview", next ? "on" : "off").catch(() => {});
    },
    notify,
    clearWorkspace,
    clearRoom,
    ensurePermission,
  };
}
