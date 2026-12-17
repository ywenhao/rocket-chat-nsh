import { writeFile } from "fs/promises";
import { cleanup, effect, setFontScale, signal, Storage } from "nsh";
import {
  Application,
  currentWindow,
  isAvailable,
  Menu,
  pickSavePath,
  type MenuItem,
  type WindowPlacement,
} from "nsh/desktop";
import { t } from "nsh/i18n";
import { logEvent } from "./logger";

type MessageDensity = "comfortable" | "compact";
export type SidebarViewMode = "extended" | "medium" | "condensed";
export type SidebarSortBy = "activity" | "alphabetical";
export const fontScales = [0.9, 1, 1.1, 1.25] as const;
type FontScaleOption = (typeof fontScales)[number];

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
  sidebarTouched = true;
  viewMode.set(next);
  void Storage.setItem(sidebarViewKey, next).catch(() => {});
  void Storage.setItem(sidebarExtendedKey, next === "extended" ? "1" : "0").catch(() => {});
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
  hideAvatarsTouched = true;
  hideAvatars.set(next);
  void Storage.setItem(sidebarHideAvatarsKey, next ? "1" : "0").catch(() => {});
}

export function sidebarSortBy(): SidebarSortBy {
  return sortBy();
}

export function setSidebarSortBy(next: SidebarSortBy) {
  sortByTouched = true;
  sortBy.set(next);
  void Storage.setItem(sidebarSortKey, next).catch(() => {});
}

export function sidebarGroupUnread(): boolean {
  return groupUnread();
}

export function setSidebarGroupUnread(next: boolean) {
  groupUnreadTouched = true;
  groupUnread.set(next);
  void Storage.setItem(sidebarGroupUnreadKey, next ? "1" : "0").catch(() => {});
}

export function sidebarGroupFavorites(): boolean {
  return groupFavorites();
}

export function setSidebarGroupFavorites(next: boolean) {
  groupFavoritesTouched = true;
  groupFavorites.set(next);
  void Storage.setItem(sidebarGroupFavoritesKey, next ? "1" : "0").catch(() => {});
}

export function sidebarGroupTypes(): boolean {
  return groupTypes();
}

export function setSidebarGroupTypes(next: boolean) {
  groupTypesTouched = true;
  groupTypes.set(next);
  void Storage.setItem(sidebarGroupTypesKey, next ? "1" : "0").catch(() => {});
}

export async function saveBytesWithPicker(suggestedName: string, bytes: Uint8Array): Promise<string | null> {
  if (!isAvailable) return null;
  const chosen = await pickSavePath({ fileName: suggestedName });
  if (!chosen) return null;
  await writeFile(chosen, bytes);
  return chosen;
}

export function messageDensity(): MessageDensity {
  return density();
}

export function setMessageDensity(next: MessageDensity) {
  densityTouched = true;
  density.set(next);
  void Storage.setItem(densityKey, next).catch(() => {});
}

export function currentFontScale(): FontScaleOption {
  return fontScale();
}

export function updateFontScale(next: FontScaleOption) {
  fontScaleTouched = true;
  fontScale.set(next);
  try {
    setFontScale(next === 1 ? "system" : next);
  } catch {
    // headless or unsupported platform
  }
  void Storage.setItem(fontScaleKey, String(next)).catch(() => {});
}

export function initDesktopPreferences() {
  void Storage.getItem(densityKey)
    .then((saved) => {
      if (!densityTouched && (saved === "compact" || saved === "comfortable")) density.set(saved);
    })
    .catch(() => {});
  void Storage.getItem(sidebarViewKey)
    .then((saved) => {
      if (sidebarTouched) return;
      if (saved === "extended" || saved === "medium" || saved === "condensed") {
        viewMode.set(saved);
        return;
      }
      return Storage.getItem(sidebarExtendedKey).then((legacy) => {
        if (!sidebarTouched && legacy === "1") viewMode.set("extended");
      });
    })
    .catch(() => {});
  void Storage.getItem(sidebarHideAvatarsKey)
    .then((saved) => {
      if (!hideAvatarsTouched && (saved === "1" || saved === "0")) hideAvatars.set(saved === "1");
    })
    .catch(() => {});
  void Storage.getItem(sidebarSortKey)
    .then((saved) => {
      if (!sortByTouched && (saved === "activity" || saved === "alphabetical")) sortBy.set(saved);
    })
    .catch(() => {});
  void Storage.getItem(sidebarGroupUnreadKey)
    .then((saved) => {
      if (!groupUnreadTouched && (saved === "1" || saved === "0")) groupUnread.set(saved === "1");
    })
    .catch(() => {});
  void Storage.getItem(sidebarGroupFavoritesKey)
    .then((saved) => {
      if (!groupFavoritesTouched && (saved === "1" || saved === "0")) groupFavorites.set(saved === "1");
    })
    .catch(() => {});
  void Storage.getItem(sidebarGroupTypesKey)
    .then((saved) => {
      if (!groupTypesTouched && (saved === "1" || saved === "0")) groupTypes.set(saved === "1");
    })
    .catch(() => {});
  void Storage.getItem(fontScaleKey)
    .then((saved) => {
      if (fontScaleTouched) return;
      const value = Number(saved);
      const valid = fontScales.find((v) => v === value);
      if (valid) {
        fontScale.set(valid);
        if (valid !== 1) {
          try {
            setFontScale(valid);
          } catch {
            // ignore
          }
        }
      }
    })
    .catch(() => {});
}

function parsePlacement(raw: string | null): WindowPlacement | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const p = parsed as Record<string, unknown>;
    const mode = p.mode === "normal" || p.mode === "maximized" || p.mode === "fullScreen" ? p.mode : null;
    const bounds = p.bounds as Record<string, unknown> | undefined;
    if (!mode || !bounds || typeof bounds !== "object") return null;
    const origin = bounds.origin as Record<string, unknown> | undefined;
    const size = bounds.size as Record<string, unknown> | undefined;
    if (!origin || !size || typeof origin !== "object" || typeof size !== "object") return null;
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

export function setupWindowPlacement() {
  if (!isAvailable) return;
  const win = currentWindow();
  let active = true;
  void Storage.getItem(placementKey)
    .then((raw) => {
      if (!active) return;
      const saved = parsePlacement(raw);
      if (saved) {
        try {
          win.setPlacement(saved);
        } catch {
          // ignore invalid placement on headless or changed displays
        }
      }
    })
    .catch(() => {});
  let timer: number | undefined;
  const scheduleSave = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const state = win.state();
      if (!state?.placement) return;
      void Storage.setItem(placementKey, JSON.stringify(state.placement)).catch(() => {});
    }, 300);
  };
  const stopBounds = win.on("boundsChange", scheduleSave);
  const stopMode = win.on("modeChange", scheduleSave);
  const stopQuit = Application.on("quit", () => {
    clearTimeout(timer);
    const state = win.state();
    if (state?.placement) {
      void Storage.setItem(placementKey, JSON.stringify(state.placement)).catch(() => {});
    }
    logEvent("info", "app", "Application quit cleanup finished");
  });
  cleanup(() => {
    active = false;
    clearTimeout(timer);
    stopBounds();
    stopMode();
    stopQuit();
  });
}

export function resetWindowPlacement() {
  void Storage.removeItem(placementKey).catch(() => {});
  if (!isAvailable) return;
  try {
    const win = currentWindow();
    win.setMode("normal");
    win.setBounds({ size: { width: 1170, height: 780 } });
    win.center();
  } catch {
    // ignore
  }
}

export function requestWindowAttention() {
  if (!isAvailable) return;
  try {
    const win = currentWindow();
    if (!win.state()?.focused) win.requestAttention({ critical: false });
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
  if (!isAvailable) return;
  effect(() => {
    const ws = actions.workspaces();
    const workspaceItems: (MenuItem | false)[] = ws.map((item, idx) => ({
      label: item.name,
      checked: item.active,
      shortcut: idx < 9 ? `mod+${idx + 1}` : undefined,
      onSelect: item.select,
    }));
    try {
      Menu.setApplicationMenu([
        {
          label: t("menu.app"),
          submenu: [
            { label: t("menu.about"), onSelect: actions.openAbout },
            { label: t("account.preferences"), shortcut: "mod+,", onSelect: actions.openPreferences },
            { type: "separator" },
            { label: t("menu.downloads"), shortcut: "mod+shift+d", onSelect: actions.openDownloads },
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
            actions.canOpenDirectory() && { label: t("directory.title"), onSelect: actions.openDirectory },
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
