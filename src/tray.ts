import { managed, readPreference, savePreference } from "./preferences";
import process, { type ChildProcess } from "process";
import { platform as hostPlatform } from "os";
import {
  cleanup,
  computed,
  effect,
  keymap,
  OffscreenCanvas,
  platform,
  signal,
  type Accessor,
} from "nsh";
import { Application, currentWindow, focusedWindow, Tray, type TrayOptions } from "nsh/desktop";
import { t } from "nsh/i18n";
import icon from "../assets/icon.png";
import { combineBadges, presences, type Badge, type Presence } from "./protocol";
import { drawPresence, setMainTipsSuppressed } from "./ui";
import type { Workspace } from "./workspace";

export const trayModes = ["dot", "number", "blink", "off"] as const;

type TrayMode = (typeof trayModes)[number];

type TrayFrame = Badge | "plain" | "transparent";

export function supportsTrayIndicator(os: string = platform.os) {
  return os === "linux" || os === "windows";
}

// NSH's Linux dbusmenu exposes labels and check marks but omits MenuItem.icon.
const statusMarks = { online: "🟢", away: "🟡", busy: "⛔", offline: "⚪" };

async function pngUrl(canvas: OffscreenCanvas, scale = 1) {
  const png = await canvas.convertToBlob({ type: "image/png", scale });
  return "data:image/png;base64," + Buffer.from(await png.arrayBuffer()).toString("base64");
}

async function statusIcon(status: Presence) {
  const canvas = new OffscreenCanvas(16, 16);
  const ctx = canvas.getContext("2d");
  ctx.translate(2, 2);
  drawPresence(ctx, status, 12);
  return [status, await pngUrl(canvas, 2)] as const;
}

export function trayFrame(
  mode: TrayMode,
  unread: Badge,
  blinkOn = true,
  os: string = platform.os,
): TrayFrame {
  if (!supportsTrayIndicator(os) || !unread || mode === "off") {
    return "plain";
  }

  if (mode === "blink") {
    return blinkOn ? "plain" : "transparent";
  }

  if (mode === "number" && unread !== "dot") {
    return Math.min(unread, 99);
  }

  return "dot";
}

export function unreadLabel(value: Badge) {
  return value === "dot"
    ? t("tray.alert")
    : value
      ? t("tray.unread", { count: value })
      : t("tray.clear");
}

// Native PNG preserves the badge color even on platforms that tint SVG tray icons.
async function drawTrayIcon(badge: Badge | "transparent") {
  const canvas = new OffscreenCanvas(64, 64);
  const ctx = canvas.getContext("2d");

  // A transparent frame keeps the tray item's hit target and menu alive.
  if (badge !== "transparent") {
    ctx.drawImage(icon, 0, 10, 54, 54);
    const dot = badge === "dot";
    const left = dot ? 40 : badge > 9 ? 16 : 27;
    const bottom = dot ? 24 : 36;
    const r = (bottom - 2) / 2;
    ctx.beginPath();
    ctx.arc(62 - r, r + 2, r, -Math.PI / 2, Math.PI / 2);
    ctx.arc(left + r, r + 2, r, Math.PI / 2, 1.5 * Math.PI);
    ctx.closePath();
    ctx.fillStyle = "#e0002b";
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4;
    ctx.stroke();

    if (!dot) {
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "bold 28px sans-serif";
      ctx.fillText(String(badge), (left + 62) / 2, 19, 39);
    }
  }

  return pngUrl(canvas);
}

export function isMainWindowShown(
  hidden: boolean,
  state: { visible?: boolean; minimized?: boolean } | null | undefined,
): boolean {
  return !hidden && state?.visible === true && !state.minimized;
}

export function traySummary(
  list: readonly Pick<Workspace, "cachedOffline" | "status" | "presence">[],
  total: Badge,
  display: boolean,
) {
  const lost = list.some(
    (w) =>
      w.status() === "reconnecting" || w.status() === "expired" || w.status() === "limited",
  );

  const offline = list.some((w) => w.cachedOffline() || w.presence() === "offline");
  return [
    "Rocket Chat NSH",
    lost ? t("desk.lost") : offline ? t("presence.offline") : "",
    display ? unreadLabel(total) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function watchTrayHost(restart: () => void) {
  if (
    process.platform !== "linux" ||
    !process.dataDir ||
    !process.env.DBUS_SESSION_BUS_ADDRESS
  ) {
    return () => {};
  }

  let watcher: ChildProcess | undefined;
  let disposed = false;

  const disposeOnce = (proc: ChildProcess) => {
    if (disposed) {
      return;
    }

    disposed = true;
    try {
      proc.dispose();
    } catch {
      /* Already disposed. */
    }
  };

  try {
    const proc = process.spawn(
      "/usr/bin/gdbus",
      ["monitor", "--session", "--dest", "org.kde.StatusNotifierWatcher"],
      { lines: true },
    );

    watcher = proc;
    let last = "";
    let initial = true;
    proc.on("stdout", (line) => {
      if (
        !line.includes("org.kde.StatusNotifierWatcher") ||
        line.startsWith("/") ||
        line.includes("Monitoring")
      ) {
        return;
      }

      const owner = line.match(/:\d+\.\d+/)?.[0];
      if (owner && owner !== last && !initial) {
        restart();
      }

      last = owner ?? "";
      initial = false;
    });

    proc.on("exit", () => {
      if (watcher === proc) {
        watcher = undefined;
      }

      disposeOnce(proc);
    });
  } catch {
    /* Host without an SNI watcher */
  }

  return () => {
    const proc = watcher;
    watcher = undefined;
    if (proc) {
      try {
        proc.kill();
      } catch {
        disposeOnce(proc);
      }
    }
  };
}

export function setupTray(
  spaces: Accessor<Workspace[]>,
  active: Accessor<Workspace | null>,
  dismiss: () => boolean,
) {
  const win = currentWindow();
  // A native hide can precede the platform's visibility/focus report.
  // Gate read receipts synchronously, even for the implicit main window.
  const hidden = signal(false);
  const stopped = signal(false);
  const statusIcons = signal<Partial<Record<Presence, string>>>({});

  if (hostPlatform() === "macos" || hostPlatform() === "windows") {
    void Promise.all(presences.map(statusIcon))
      .then((entries) => {
        if (!stopped()) {
          statusIcons.set(Object.fromEntries(entries));
        }
      })
      .catch(() => {}); // Keep the text fallback if the host cannot render bitmaps.
  }

  function statusItem(status: Presence, submenuParent = false) {
    const label = t(`presence.${status}`);
    const icon = statusIcons()[status];
    if (icon) {
      return { label, icon };
    }

    // Qt underestimates emoji width. Leave space for the submenu arrow.
    const pad = hostPlatform() === "linux" ? (submenuParent ? "\u2003\u2003" : "\u2002") : "";

    return { label: statusMarks[status] + "  " + label + pad };
  }

  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelPendingHide = () => {
    if (hideTimer !== undefined) {
      clearTimeout(hideTimer);
      hideTimer = undefined;
    }
  };

  const show = () => {
    cancelPendingHide();
    setMainTipsSuppressed(false);
    win.focus();
    hidden.set(false);
  };

  const showFromMenu = () => {
    if (isMainWindowShown(hidden(), win.state())) {
      return;
    }

    show();
  };

  const hide = () => {
    // Close any active tooltip or popover before hiding, and on Linux wait one
    // frame when one was open so GTK4 pops down the GtkPopover before unmapping
    // the parent window on Wayland (NSH 0.11.0 / upstream #8005).
    const hadPopup = setMainTipsSuppressed(true);
    hidden.set(true);
    cancelPendingHide();

    if (hostPlatform() === "linux" && hadPopup) {
      hideTimer = setTimeout(() => {
        hideTimer = undefined;
        if (!stopped() && hidden()) {
          win.hide();
        }
      }, 16);
      return;
    }

    win.hide();
  };

  cleanup(win.on("closePress", hide));

  cleanup(
    win.on("focusChange", ({ focused }) => {
      if (focused && hideTimer === undefined) {
        if (hidden() && win.state()?.visible) {
          hidden.set(false);
        }

        if (!hidden()) {
          setMainTipsSuppressed(false);
        }
      }
    }),
  );

  // GTK can miss key-up after hide. Accept the next press even if it
  // looks like a held key. Hiding a hidden window is idempotent.
  function escape() {
    const target = focusedWindow();

    if (target && !target.main) {
      target.close();
      return;
    }

    if (!dismiss()) {
      hide();
    }
  }

  cleanup(keymap.bind("escape", escape, { when: "always", repeat: true }));
  cleanup(Application.on("reopen", show));

  const hasTrayIndicator = supportsTrayIndicator();

  // Keep the icon plain until we know whether the user opted out of badges.
  const mode = signal<TrayMode | null>(hasTrayIndicator ? null : "off");

  if (hasTrayIndicator) {
    void readPreference("trayMode")
      .catch(() => null)
      .then((saved) => {
        if (!mode()) {
          mode.set(trayModes.find((choice) => choice === saved) ?? "dot");
        }
      });
  }

  const unread = computed(() => combineBadges(spaces().map((w) => w.unread())));
  const blinking = computed(() => hasTrayIndicator && mode() === "blink" && !!unread());
  const blinkOn = signal(true);

  effect(() => {
    if (stopped() || !blinking()) {
      return;
    }

    const timer = setInterval(() => blinkOn.update((v) => !v), 700);

    return () => {
      clearInterval(timer);
      blinkOn.set(true);
    };
  });

  // Bounded LRU cache of rasterized PNG frames (dot, transparent, and 1..99).
  const frames = new Map<Exclude<TrayFrame, "plain">, Promise<string>>();

  function cachedTrayFrame(frame: Exclude<TrayFrame, "plain">) {
    let image = frames.get(frame);

    if (image) {
      frames.delete(frame);
      frames.set(frame, image);
      return image;
    }

    image = drawTrayIcon(frame).catch((e) => {
      frames.delete(frame);
      throw e;
    });

    if (frames.size >= 48) {
      const oldest = frames.keys().next().value;
      if (oldest !== undefined) {
        frames.delete(oldest);
      }
    }

    frames.set(frame, image);
    return image;
  }

  // KDE Plasma's DBusMenuImporter treats `children-display`, `type` and
  // `toggle-type` as immutable per item ID and does not refresh submenu
  // children on root LayoutUpdated(rev, 0). Re-register the tray item on Linux
  // whenever the menu structure, presence, status permissions or language
  // changes (while keeping unread/blink icon updates flicker-free).
  let lastMenuKey: string | null = null;
  let lastAppliedIcon: typeof icon | string | null = null;
  let lastAppliedTooltip: string | null = null;
  const host = signal(0);
  const unwatch = watchTrayHost(() => {
    if (!stopped()) {
      Tray.set(null);
      lastMenuKey = null;
      lastAppliedIcon = null;
      lastAppliedTooltip = null;
      host.update((n) => n + 1);
    }
  });

  const menuState = computed(() => {
    const workspace = active();
    const icons = statusIcons();
    const iconsReady = presences.map((status) => (icons[status] ? "1" : "0")).join("");
    const menuKey = workspace
      ? [
          iconsReady,
          workspace.presence(),
          ...presences.map(
            (status) =>
              `${t(`presence.${status}`)}:${workspace.canSetStatus(status) ? "1" : "0"}`,
          ),

          t("tray.show"),
          t("tray.quit"),
        ].join("|")
      : ["none", t("tray.show"), t("tray.quit")].join("|");

    const menu: NonNullable<TrayOptions["menu"]> = [
      ...(workspace
        ? [
            {
              ...statusItem(workspace.presence(), true),
              submenu: presences.map((status) => ({
                ...statusItem(status),
                checked: workspace.presence() === status,
                disabled: !workspace.canSetStatus(status),
                onSelect: () => {
                  const target = active();
                  if (target && target.presence() !== status && target.canSetStatus(status)) {
                    void target.changeStatus({ status });
                  }
                },
              })),
            },

            { type: "separator" as const },
          ]
        : []),
      { label: t("tray.show"), onSelect: showFromMenu },
      { type: "separator" },
      { label: t("tray.quit"), role: "quit" },
    ];

    return { menuKey, menu };
  });

  const tooltipText = computed(() => {
    const display = hasTrayIndicator ? (mode() ?? "off") : "off";
    const total = hasTrayIndicator ? (display === "off" ? 0 : unread()) : unread();
    return traySummary(spaces(), total, hasTrayIndicator ? display !== "off" : true);
  });

  const currentFrame = computed(() => {
    const display = hasTrayIndicator ? (mode() ?? "off") : "off";
    const total = hasTrayIndicator ? (display === "off" ? 0 : unread()) : unread();
    return trayFrame(display, total, blinkOn());
  });

  effect(() => {
    if (stopped()) {
      return;
    }

    host();
    const frame = currentFrame();
    const { menuKey, menu } = menuState();
    const tooltip = tooltipText();
    const options: TrayOptions = {
      onClick: show,
      tooltip,
      menu,
    };

    const apply = (iconData: typeof icon | string) => {
      if (stopped()) {
        return;
      }

      if (
        lastMenuKey === menuKey &&
        lastAppliedIcon === iconData &&
        lastAppliedTooltip === tooltip
      ) {
        return;
      }

      if (hostPlatform() === "linux" && lastMenuKey !== null && lastMenuKey !== menuKey) {
        Tray.set(null);
      }

      Tray.set({ ...options, icon: iconData });
      lastMenuKey = menuKey;
      lastAppliedIcon = iconData;
      lastAppliedTooltip = tooltip;
    };

    if (frame === "plain") {
      apply(icon);
      return;
    }

    // A late rasterization must never overwrite a newer unread count.
    let current = true;
    void cachedTrayFrame(frame)
      .catch(() => icon)
      .then((result) => {
        if (current) {
          apply(result);
        }
      });
    return () => {
      current = false;
    };
  });

  function stop() {
    if (stopped()) {
      return;
    }

    stopped.set(true);
    cancelPendingHide();
    setMainTipsSuppressed(false);
    unwatch();
    lastMenuKey = null;
    lastAppliedIcon = null;
    lastAppliedTooltip = null;
    Tray.set(null);
  }

  cleanup(stop);

  return {
    stop,
    show,
    escape,
    mode: () => (hasTrayIndicator ? (mode() ?? "dot") : "off"),
    select(choice: TrayMode) {
      if (!hasTrayIndicator || managed("trayMode")) {
        return;
      }

      mode.set(choice);
      savePreference("trayMode", choice);
    },

    inForeground() {
      const state = win.state();
      return !hidden() && state?.visible && state.focused;
    },
  };
}
