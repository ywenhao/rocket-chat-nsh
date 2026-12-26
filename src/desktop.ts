import { managed, readPreference, savePreference } from "./preferences";
import { platform } from "os";
import config from "../nsh.json";
import { batch, cleanup, effect, setFontScale, signal, Storage, type Size } from "nsh";
import {
  Application,
  currentWindow,
  isAvailable,
  Menu,
  windows,
  type MenuItem,
  type WindowPlacement,
  type WindowRef,
} from "nsh/desktop";
import { t } from "nsh/i18n";
import { logEvent } from "./logger";

type MessageDensity = "comfortable" | "compact";

export type SidebarViewMode = "extended" | "medium" | "condensed";

export type SidebarSortBy = "activity" | "alphabetical";
export const fontScales = [0.9, 1, 1.1, 1.25] as const;

type FontScaleOption = (typeof fontScales)[number];

export const navigationModes = ["tabs", "rail", "hidden"] as const;
const navigationKey = "workspaceNavigation";
let navigationTouched = false;
export const workspaceNavigation = signal<(typeof navigationModes)[number]>("tabs");

export function setWorkspaceNavigation(next: (typeof navigationModes)[number]) {
  if (managed(navigationKey)) {
    return;
  }

  navigationTouched = true;
  workspaceNavigation.set(next);
  savePreference(navigationKey, next);
}

const placementKey = "windowPlacement:v1";
const densityKey = "messageDensity";
const fontScaleKey = "fontScale";
const sidebarExtendedKey = "sidebarExtended";
const sidebarViewKey = "sidebarViewMode";
const sidebarHideAvatarsKey = "sidebarHideAvatars";
const sidebarSortKey = "sidebarSortBy";
const sidebarGroupUnreadKey = "sidebarGroupUnread";
const sidebarGroupFavoritesKey = "sidebarGroupFavorites";
const sidebarGroupTypesKey = "sidebarGroupTypes";

const density = signal<MessageDensity>("comfortable");
const fontScale = signal<FontScaleOption>(1);
const viewMode = signal<SidebarViewMode>("medium");
const hideAvatars = signal(false);
const sortBy = signal<SidebarSortBy>("activity");
const groupUnread = signal(false);
const groupFavorites = signal(true);
const groupTypes = signal(true);
let densityTouched = false;
let fontScaleTouched = false;
let sidebarTouched = false;
let hideAvatarsTouched = false;
let sortByTouched = false;
let groupUnreadTouched = false;
let groupFavoritesTouched = false;
let groupTypesTouched = false;

export function sidebarViewMode(): SidebarViewMode {
  return viewMode();
}

export function setSidebarViewMode(next: SidebarViewMode) {
  if (managed(sidebarViewKey)) {
    return;
  }

  sidebarTouched = true;
  viewMode.set(next);
  savePreference(sidebarViewKey, next);
  savePreference(sidebarExtendedKey, next === "extended" ? "1" : "0");
}

export function sidebarExtended(): boolean {
  return viewMode() === "extended";
}

export function setSidebarExtended(next: boolean) {
  setSidebarViewMode(next ? "extended" : "medium");
}

export function sidebarHideAvatars(): boolean {
  return hideAvatars();
}

export function setSidebarHideAvatars(next: boolean) {
  if (managed(sidebarHideAvatarsKey)) {
    return;
  }

  hideAvatarsTouched = true;
  hideAvatars.set(next);
  savePreference(sidebarHideAvatarsKey, next ? "1" : "0");
}

export function sidebarSortBy(): SidebarSortBy {
  return sortBy();
}

export function setSidebarSortBy(next: SidebarSortBy) {
  if (managed(sidebarSortKey)) {
    return;
  }

  sortByTouched = true;
  sortBy.set(next);
  savePreference(sidebarSortKey, next);
}

export function sidebarGroupUnread(): boolean {
  return groupUnread();
}

export function setSidebarGroupUnread(next: boolean) {
  if (managed(sidebarGroupUnreadKey)) {
    return;
  }

  groupUnreadTouched = true;
  groupUnread.set(next);
  savePreference(sidebarGroupUnreadKey, next ? "1" : "0");
}

export function sidebarGroupFavorites(): boolean {
  return groupFavorites();
}

export function setSidebarGroupFavorites(next: boolean) {
  if (managed(sidebarGroupFavoritesKey)) {
    return;
  }

  groupFavoritesTouched = true;
  groupFavorites.set(next);
  savePreference(sidebarGroupFavoritesKey, next ? "1" : "0");
}

export function sidebarGroupTypes(): boolean {
  return groupTypes();
}

export function setSidebarGroupTypes(next: boolean) {
  if (managed(sidebarGroupTypesKey)) {
    return;
  }

  groupTypesTouched = true;
  groupTypes.set(next);
  savePreference(sidebarGroupTypesKey, next ? "1" : "0");
}

export function messageDensity(): MessageDensity {
  return density();
}

export function setMessageDensity(next: MessageDensity) {
  if (managed(densityKey)) {
    return;
  }

  densityTouched = true;
  density.set(next);
  savePreference(densityKey, next);
}

export function currentFontScale(): FontScaleOption {
  return fontScale();
}

export function updateFontScale(next: FontScaleOption) {
  if (managed(fontScaleKey)) {
    return;
  }

  fontScaleTouched = true;
  fontScale.set(next);
  try {
    setFontScale(next === 1 ? "system" : next);
  } catch {
    // headless or unsupported platform
  }

  savePreference(fontScaleKey, String(next));
}

export function initDesktopPreferences() {
  const safeRead = (key: Parameters<typeof readPreference>[0]) =>
    readPreference(key).catch(() => null);

  return Promise.all([
    safeRead(navigationKey),
    safeRead(densityKey),
    safeRead(sidebarViewKey).then((saved) =>
      saved === "extended" || saved === "medium" || saved === "condensed"
        ? { saved, legacy: null as string | null }
        : safeRead(sidebarExtendedKey).then((legacy) => ({ saved, legacy })),
    ),
    safeRead(sidebarHideAvatarsKey),
    safeRead(sidebarSortKey),
    safeRead(sidebarGroupUnreadKey),
    safeRead(sidebarGroupFavoritesKey),
    safeRead(sidebarGroupTypesKey),
    safeRead(fontScaleKey),
  ]).then(
    ([
      navValue,
      densitySaved,
      sidebarSaved,
      hideAvatarsSaved,
      sortSaved,
      groupUnreadSaved,
      groupFavoritesSaved,
      groupTypesSaved,
      fontScaleSaved,
    ]) => {
      let applyScale: FontScaleOption | undefined;

      batch(() => {
        if (
          !navigationTouched &&
          (navValue === "tabs" || navValue === "hidden" || navValue === "rail")
        ) {
          workspaceNavigation.set(navValue);
        }

        if (!densityTouched && (densitySaved === "compact" || densitySaved === "comfortable")) {
          density.set(densitySaved);
        }

        if (!sidebarTouched) {
          if (
            sidebarSaved.saved === "extended" ||
            sidebarSaved.saved === "medium" ||
            sidebarSaved.saved === "condensed"
          ) {
            viewMode.set(sidebarSaved.saved);
          } else if (sidebarSaved.legacy === "1") {
            viewMode.set("extended");
          }
        }

        if (!hideAvatarsTouched && (hideAvatarsSaved === "1" || hideAvatarsSaved === "0")) {
          hideAvatars.set(hideAvatarsSaved === "1");
        }

        if (!sortByTouched && (sortSaved === "activity" || sortSaved === "alphabetical")) {
          sortBy.set(sortSaved);
        }

        if (!groupUnreadTouched && (groupUnreadSaved === "1" || groupUnreadSaved === "0")) {
          groupUnread.set(groupUnreadSaved === "1");
        }

        if (
          !groupFavoritesTouched &&
          (groupFavoritesSaved === "1" || groupFavoritesSaved === "0")
        ) {
          groupFavorites.set(groupFavoritesSaved === "1");
        }

        if (!groupTypesTouched && (groupTypesSaved === "1" || groupTypesSaved === "0")) {
          groupTypes.set(groupTypesSaved === "1");
        }

        if (!fontScaleTouched) {
          const value = Number(fontScaleSaved);
          const valid = fontScales.find((v) => v === value);

          if (valid) {
            fontScale.set(valid);
            if (valid !== 1) {
              applyScale = valid;
            }
          }
        }
      });

      if (applyScale !== undefined) {
        try {
          setFontScale(applyScale);
        } catch {
          // ignore
        }
      }
    },
  );
}

export function parsePlacement(raw: string | null): WindowPlacement | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }

    const p = parsed as Record<string, unknown>;
    const mode =
      p.mode === "fullScreen" || p.mode === "maximized"
        ? p.mode
        : p.maximized === true
          ? "maximized"
          : "normal";
    const bounds = (p.bounds ?? p) as Record<string, unknown>;
    if (!bounds || typeof bounds !== "object") {
      return null;
    }

    const origin = (bounds.origin ?? bounds) as Record<string, unknown>;
    const size = (bounds.size ?? bounds) as Record<string, unknown>;
    if (!origin || !size || typeof origin !== "object" || typeof size !== "object") {
      return null;
    }

    const { x, y } = origin;
    const { width, height } = size;

    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      Math.abs(x) > 65536 ||
      Math.abs(y) > 65536 ||
      width > 32768 ||
      height > 32768 ||
      width < 620 ||
      height < 475
    ) {
      return null;
    }

    return { mode, bounds: { origin: { x, y }, size: { width, height } } };
  } catch {
    return null;
  }
}

// GTK may exclude the thin client-side frame from its reported size but
// include it in a resize request. Measure it on the untouched initial window.
// A compositor-constrained or maximized window is not a frame measurement.
export function gtkRestorePlacement(saved: WindowPlacement, initial: Size): WindowPlacement {
  const defaults = config.window.defaultSize;
  const inset = defaults.width - initial.width;

  if (inset <= 0 || inset > 4 || inset !== defaults.height - initial.height) {
    return saved;
  }

  const { origin, size } = saved.bounds;

  return {
    mode: saved.mode,
    bounds: { origin, size: { width: size.width + inset, height: size.height + inset } },
  };
}

let placementRevision = 0;
let mainWindow: WindowRef | null = null;

function resolveMainWindow(): WindowRef | null {
  if (mainWindow) {
    return mainWindow;
  }

  try {
    return windows().find((w) => w.main) ?? null;
  } catch {
    return null;
  }
}

export function setupWindowPlacement() {
  if (!isAvailable) {
    return;
  }

  const win = currentWindow();
  mainWindow = win;
  let active = true;
  let loaded = false;
  let lastSaved = "";
  let savedRev = -1;
  const pending = signal<WindowPlacement | null>(null);

  effect(() => {
    const saved = pending();
    if (!saved) {
      return;
    }

    const state = win.state();
    if (!state) {
      return;
    }

    pending.set(null);

    try {
      win.setPlacement(
        platform() === "linux" && state.mode === "normal"
          ? gtkRestorePlacement(saved, state.bounds.size)
          : saved,
      );
    } catch {
      // The host can reject a placement after a display change.
    }
  });

  void Storage.getItem(placementKey)
    .then((raw) => raw ?? Storage.getItem("windowPlacement"))
    .then(
      (raw) => {
        loaded = true;
        if (active) {
          const parsed = parsePlacement(raw);
          if (parsed && raw) {
            lastSaved = raw;
            savedRev = placementRevision;
          }

          pending.set(parsed);
        }
      },

      () => {
        loaded = true;
      },
    );

  const persistPlacement = (placement: WindowPlacement) => {
    const serialized = JSON.stringify(placement);
    if (savedRev === placementRevision && serialized === lastSaved) {
      return undefined;
    }

    lastSaved = serialized;
    savedRev = placementRevision;
    return Storage.setItem(placementKey, serialized).catch(() => {});
  };

  let timer: number | undefined;
  const scheduleSave = () => {
    if (!loaded || pending()) {
      return;
    }

    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!loaded || pending()) {
        return;
      }

      const state = win.state();
      if (!state?.placement) {
        return;
      }

      void persistPlacement(state.placement);
    }, 300);
  };

  const stopBounds = win.on("boundsChange", scheduleSave);
  const stopMode = win.on("modeChange", scheduleSave);
  const stopQuit = Application.on("quit", () => {
    clearTimeout(timer);
    if (!loaded || pending()) {
      return;
    }

    const state = win.state();
    logEvent("info", "app", "Saving window placement on exit");
    return state?.placement ? persistPlacement(state.placement) : undefined;
  });

  cleanup(() => {
    active = false;
    if (mainWindow === win) {
      mainWindow = null;
    }

    clearTimeout(timer);
    stopBounds();
    stopMode();
    stopQuit();
  });
}

export function resetWindowPlacement() {
  placementRevision++;
  void Storage.removeItem(placementKey).catch(() => {});
  void Storage.removeItem("windowPlacement").catch(() => {});

  if (!isAvailable) {
    return;
  }

  try {
    const win = resolveMainWindow();
    if (!win) {
      return;
    }

    win.setMode("normal");
    win.setBounds({ size: config.window.defaultSize });
    win.center();
  } catch {
    // ignore
  }
}

export function requestWindowAttention() {
  if (!isAvailable) {
    return;
  }

  try {
    const win = resolveMainWindow();
    if (win && !win.state()?.focused) {
      win.requestAttention({ critical: false });
    }
  } catch {
    // ignore
  }
}

export function setupApplicationMenu(actions: {
  workspaces: () => { key: string; name: string; active: boolean; select: () => void }[];
  addWorkspace: () => void;
  openPreferences: () => void;
  openDownloads: () => void;
  openDiagnostics: () => void;
  openAbout: () => void;
  openDirectory: () => void;
  canOpenDirectory: () => boolean;
  quit: () => void;
}) {
  if (!isAvailable) {
    return;
  }

  let lastMenuKey = "";
  const selectByKey = new Map<string, () => void>();

  effect(() => {
    const ws = actions.workspaces();
    const canDir = actions.canOpenDirectory();
    const appLabel = t("menu.app");
    selectByKey.clear();

    let key = appLabel + "\0" + (canDir ? "1" : "0");
    for (const item of ws) {
      selectByKey.set(item.key, item.select);
      key += "\0" + item.key + "\x1f" + item.name + "\x1f" + (item.active ? "1" : "0");
    }

    if (key === lastMenuKey) {
      return;
    }

    lastMenuKey = key;
    const workspaceItems: (MenuItem | false)[] = ws.map((item, idx) => ({
      label: item.name,
      checked: item.active,
      shortcut: idx < 9 ? `mod+${idx + 1}` : undefined,
      onSelect: () => selectByKey.get(item.key)?.(),
    }));

    try {
      Menu.setApplicationMenu([
        {
          label: appLabel,
          submenu: [
            { label: t("menu.about"), onSelect: actions.openAbout },
            {
              label: t("account.preferences"),
              shortcut: "mod+,",
              onSelect: actions.openPreferences,
            },

            { type: "separator" },
            {
              label: t("menu.downloads"),
              shortcut: "mod+shift+d",
              onSelect: actions.openDownloads,
            },

            { label: t("menu.diagnostics"), onSelect: actions.openDiagnostics },
            { type: "separator" },
            { label: t("tray.quit"), shortcut: "mod+q", onSelect: actions.quit },
          ],
        },

        {
          label: t("menu.edit"),
          submenu: [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
          ],
        },

        {
          label: t("menu.workspaces"),
          submenu: [
            { label: t("nav.add"), shortcut: "mod+n", onSelect: actions.addWorkspace },
            canDir && {
              label: t("directory.title"),
              onSelect: actions.openDirectory,
            },

            ws.length > 0 && { type: "separator" },
            ...workspaceItems,
          ],
        },

        {
          label: t("menu.window"),
          submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }],
        },
      ]);
    } catch {
      // ignore if unsupported in headless test runner
    }
  });

  cleanup(() => {
    try {
      Menu.setApplicationMenu(null);
    } catch {
      // ignore
    }
  });
}
