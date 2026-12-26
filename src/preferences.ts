import process from "process";
import installedPolicy from "./overridden-settings.json";
import { preferenceFiles } from "./preferenceFiles";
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
  dockBadge: ["on", "off"],
  trayMode: ["dot", "number", "blink", "off"],
  "rocket-chat-nsh.idle.v1": ["0", "5", "10", "15", "30"],
  updateChannel: ["stable", "prerelease"],
  browser: ["system", "chrome", "chromium", "firefox"],
  authBrowser: ["system", "chrome", "chromium", "firefox"],
  calendarMinutes: Array.from({ length: 60 }, (_, i) => String(i + 1)),
  documentLimit: Array.from({ length: 8 }, (_, i) => String(i + 1)),
} as const;

export type PreferenceKey = keyof typeof values;

export type NumberSetting = "calendarMinutes" | "documentLimit";
export const calendarMinutes = signal(60);
export const documentLimit = signal(8);

export function boundedNumber(key: NumberSetting, value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") {
    return;
  }

  if (typeof value === "string" && !/^[+-]?\d+$/.test(value.trim())) {
    return;
  }

  const n = Number(value);
  return Number.isSafeInteger(n) ? Math.max(1, Math.min(values[key].length, n)) : undefined;
}

export function updateNumber(key: NumberSetting, input: string) {
  const n = boundedNumber(key, input);

  if (n === undefined || managed(key)) {
    return false;
  }

  (key === "calendarMinutes" ? calendarMinutes : documentLimit).set(n);
  savePreference(key, String(n));
  return true;
}

type Preferences = Partial<Record<PreferenceKey, string>>;
const keys = Object.keys(values) as PreferenceKey[];
const files = process.dataDir ? preferenceFiles(process.dataDir) : null;
const personal: Preferences = {};
const localPolicy: Preferences = {};
const packaged = parsePreferences(installedPolicy);
let policyActions: unknown;

// Rocket.Chat Desktop reads this only from administrator overrides. Never
// copy a policy value into the user's preferences or their recovery files.
export function quickReplyPolicy(bundled: unknown, local: unknown) {
  for (const source of [bundled, local]) {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      continue;
    }

    if (!Object.hasOwn(source, "isNotificationQuickReplyEnabled")) {
      continue;
    }

    const value = (source as { isNotificationQuickReplyEnabled?: unknown })
      .isNotificationQuickReplyEnabled;
    if (value !== undefined) {
      return value === true || (typeof value === "string" && value.toLowerCase() === "true");
    }
  }

  return true;
}

export function notificationQuickReplyEnabled() {
  return quickReplyPolicy(installedPolicy, policyActions);
}

export function provisionedServers() {
  return [installedPolicy, policyActions].map(
    (source) => (source as { servers?: unknown } | undefined)?.servers,
  );
}

export function hiddenAppActions(context: "roomAction" | "messageAction" | "messageBoxAction") {
  const field =
    context === "roomAction"
      ? "roomToolbox"
      : context === "messageAction"
        ? "messageToolbox"
        : "composerToolbox";
  const hidden: string[] = [];

  for (const source of [installedPolicy, policyActions]) {
    const items = (source as { hideActions?: Record<string, unknown> } | undefined)
      ?.hideActions?.[field];
    if (Array.isArray(items)) {
      hidden.push(...items.filter((s): s is string => typeof s === "string"));
    }
  }

  return hidden;
}

const changed = signal(0);
const pending = new Map<PreferenceKey, string>();
const failed = new Map<PreferenceKey, string>();
export const preferenceError = signal(false);
export const hasUnsavedPreferences = signal(false);
let queued: Promise<void> | undefined;
let readOnly = false;
let migrationError = false;

function valid(key: PreferenceKey, value: unknown): value is string {
  return typeof value === "string" && (values[key] as readonly string[]).includes(value);
}

export function parsePreferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const input = raw as Record<string, unknown>;
  const result: Preferences = {};

  for (const key of keys) {
    const value =
      key === "calendarMinutes" || key === "documentLimit"
        ? String(boundedNumber(key, input[key]))
        : input[key];
    if (valid(key, value)) {
      result[key] = value;
    }
  }

  if (!result.sidebarViewMode && result.sidebarExtended) {
    result.sidebarViewMode = result.sidebarExtended === "1" ? "extended" : "medium";
  }

  return result;
}

export function managed(key: PreferenceKey) {
  return packaged[key] !== undefined || localPolicy[key] !== undefined;
}

export function preferenceSource(key: PreferenceKey) {
  changed();
  return packaged[key] !== undefined
    ? "prefs.installed"
    : localPolicy[key] !== undefined
      ? "prefs.managed"
      : personal[key] !== undefined
        ? "prefs.personal"
        : "prefs.default";
}

export async function readPreference(key: PreferenceKey) {
  return packaged[key] ?? localPolicy[key] ?? personal[key] ?? null;
}

async function commit() {
  while (pending.size) {
    const writes = [...pending];
    pending.clear();

    try {
      if (readOnly) {
        throw new Error("Unknown preferences schema");
      }

      await files?.save({ ...personal });
    } catch {
      for (const [key, value] of writes) {
        failed.set(key, value);
      }

      hasUnsavedPreferences.set(true);
      preferenceError.set(true);
      logEvent("warn", "app", "Could not commit desktop preferences");
      continue;
    }

    await Promise.all(
      writes.map(async ([key, value]) => {
        if (pending.has(key)) {
          return;
        }

        try {
          await Storage.setItem(key, value);
          failed.delete(key);
        } catch {
          failed.set(key, value);
          logEvent("warn", "app", "Could not save preference " + key);
        }
      }),
    );

    hasUnsavedPreferences.set(failed.size > 0);
    preferenceError.set(migrationError || failed.size > 0);
  }
}

function schedule() {
  if (queued || !pending.size) {
    return;
  }

  queued = Promise.resolve()
    .then(commit)
    .finally(() => {
      queued = undefined;
      schedule();
    });
}

export function savePreference(key: PreferenceKey, value: string) {
  if (managed(key) || !valid(key, value)) {
    return;
  }

  if (personal[key] === value && !failed.has(key) && !pending.has(key)) {
    return;
  }

  personal[key] = value;
  changed.update((n) => n + 1);
  pending.set(key, value);
  schedule();
}

export function retryPreferences() {
  for (const [key, value] of failed) {
    if (!pending.has(key) && personal[key] === value) {
      pending.set(key, value);
    }
  }

  schedule();
}

export async function flushPreferences() {
  while (queued) {
    await queued;
  }

  return failed.size === 0;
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

type ParsePlacement = (raw: string | null) => unknown;

export async function migratePreferences(
  parsePlacement: ParsePlacement,
  store: Pick<typeof Storage, "getItem" | "setItem"> = Storage,
) {
  const versionKey = "preferencesSchema";
  const version = (await store.getItem(versionKey)) ?? "0";

  if (!["0", "1", "2"].includes(version)) {
    return false;
  }

  if (version === "0") {
    const [mode, extended] = await Promise.all([
      store.getItem("sidebarViewMode"),
      store.getItem("sidebarExtended"),
    ]);

    if (!mode && (extended === "0" || extended === "1")) {
      await store.setItem("sidebarViewMode", extended === "1" ? "extended" : "medium");
    }

    await store.setItem(versionKey, "1");
  }

  if (version !== "2") {
    if (!(await store.getItem("windowPlacement:v1"))) {
      const saved = parsePlacement(await store.getItem("windowPlacement"));
      if (saved) {
        await store.setItem("windowPlacement:v1", JSON.stringify(saved));
      }
    }

    await store.setItem(versionKey, "2");
  }

  return true;
}

export async function prepareLocalStore(
  parsePlacement: ParsePlacement,
  beforeReset: () => Promise<void>,
) {
  if ((await Storage.getItem(resetKey)) === "confirmed") {
    await beforeReset();
    await files?.clear();
    await Storage.clear();
  }

  try {
    readOnly = !(await migratePreferences(parsePlacement));
    migrationError = readOnly;
  } catch {
    migrationError = true;
  }

  const [entries, restored, loadedPolicy] = await Promise.all([
    Promise.all(
      keys.map(async (key) => {
        try {
          return [key, await Storage.getItem(key)] as const;
        } catch {
          migrationError = true;
          return [key, null] as const;
        }
      }),
    ),

    files ? files.restore() : Promise.resolve(null),
    files
      ? files.policy().then(
          (value) => ({ ok: true as const, value }),
          () => ({ ok: false as const, value: undefined }),
        )
      : Promise.resolve(null),
  ]);

  Object.assign(personal, parsePreferences(Object.fromEntries(entries)));

  if (files && restored) {
    const { data, damaged } = restored;
    Object.assign(personal, parsePreferences(data));
    if (damaged) {
      logEvent("warn", "app", "A desktop preferences snapshot was unavailable");
    }

    if (loadedPolicy?.ok) {
      policyActions = loadedPolicy.value;
      Object.assign(localPolicy, parsePreferences(policyActions));
    } else if (loadedPolicy) {
      logEvent("warn", "app", "Invalid desktop preferences policy");
    }

    preferenceError.set(migrationError || damaged);
  } else {
    preferenceError.set(migrationError);
  }

  const resolveSync = (key: PreferenceKey) =>
    packaged[key] ?? localPolicy[key] ?? personal[key] ?? null;

  calendarMinutes.set(Number(resolveSync("calendarMinutes") ?? 60));
  documentLimit.set(Number(resolveSync("documentLimit") ?? 8));
}
