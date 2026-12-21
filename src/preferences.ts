import { signal, Storage } from "nsh";
import { Application } from "nsh/desktop";
import { logEvent } from "./logger";

// Only local display and desktop preferences pass through this queue. Account
// sessions, credentials, message content and enterprise policy never do.
const values = {
  sidebarViewMode: ["extended", "medium", "condensed"],
  sidebarExtended: ["1", "0"],
  sidebarHideAvatars: ["1", "0"],
  sidebarSortBy: ["activity", "alphabetical"],
  sidebarGroupUnread: ["1", "0"],
  sidebarGroupFavorites: ["1", "0"],
  sidebarGroupTypes: ["1", "0"],
  messageDensity: ["comfortable", "compact"],
  fontScale: ["0.9", "1", "1.1", "1.25"],
  workspaceNavigation: ["tabs", "rail", "hidden"],
  language: ["en", "zh-CN"],
  appearance: ["system", "light", "dark"],
  notifications: ["on", "off"],
  notificationsPreview: ["on", "off"],
  trayMode: ["dot", "number", "blink", "off"],
  "rocket-chat-nsh.idle.v1": ["0", "5", "10", "15", "30"],
  updateChannel: ["stable", "prerelease"],
} as const;
type Key = keyof typeof values;
const pending = new Map<Key, string>();
const failed = new Set<Key>();
export const preferenceError = signal(false);
let queued: Promise<void> | undefined;
export function savePreference(key: Key, value: string) {
  if (!(values[key] as readonly string[]).includes(value)) return;
  pending.set(key, value);
  if (queued) return;
  queued = Promise.resolve()
    .then(async () => {
      while (pending.size) {
        const writes = [...pending];
        pending.clear();
        for (const [name, next] of writes) {
          if (pending.has(name)) continue;
          try {
            await Storage.setItem(name, next);
            failed.delete(name);
          } catch {
            failed.add(name);
            logEvent("warn", "app", "Could not save preference " + name);
          }
        }
        preferenceError.set(failed.size > 0);
      }
    })
    .finally(() => {
      queued = undefined;
      if (pending.size) {
        const [name, next] = pending.entries().next().value!;
        savePreference(name, next);
      }
    });
}
export async function flushPreferences() {
  while (queued) await queued;
}

const resetKey = "resetOnNextStart:v1";
export async function requestLocalReset() {
  await Storage.setItem(resetKey, "confirmed");
  try {
    Application.restart();
  } catch (error) {
    await Storage.removeItem(resetKey);
    throw error;
  }
}
export async function prepareLocalStore() {
  // Complete an explicit user reset before any other code reads credentials.
  // clear() is scoped to NSH's app-private store, including the pending marker.
  if ((await Storage.getItem(resetKey)) === "confirmed") {
    await Storage.clear();
    return;
  }
  const versionKey = "preferencesSchema";
  const version = Number((await Storage.getItem(versionKey)) ?? "0");
  if (version >= 1) return;
  try {
    const [mode, extended] = await Promise.all([
      Storage.getItem("sidebarViewMode"),
      Storage.getItem("sidebarExtended"),
    ]);
    if (!mode && (extended === "0" || extended === "1"))
      await Storage.setItem("sidebarViewMode", extended === "1" ? "extended" : "medium");
    await Storage.setItem(versionKey, "1");
  } catch {
    // Legacy values remain intact and can be read directly or migrated again.
    preferenceError.set(true);
  }
}
