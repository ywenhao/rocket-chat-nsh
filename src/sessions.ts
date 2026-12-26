import { Storage } from "nsh";
import { hasSecretService, vault } from "./nativeTools";
import { workspaceURL } from "./protocol";

export interface ReadingPosition {
  messageId: string;
  time: number;
  offset: number;
}

export interface SavedNotification {
  id: string;
  rid: string;
  messageId: string;
  tmid?: string;
  /** Only a delivered notification that offered Reply may dispatch that action. */
  canReply?: boolean;
}

export interface SidebarGroup {
  id: string;
  name: string;
  roomIds: string[];
}

export function parseSidebarGroups(input: unknown): SidebarGroup[] {
  if (!Array.isArray(input)) {
    return [];
  }

  const groups: SidebarGroup[] = [];
  const used = new Set<string>();

  for (const entry of input) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      !/^[a-zA-Z0-9-]+$/.test(entry.id) ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      !Array.isArray(entry.roomIds) ||
      groups.some((g) => g.id === entry.id)
    ) {
      continue;
    }

    const roomIds: string[] = [];

    for (const id of entry.roomIds) {
      if (typeof id !== "string" || !id || used.has(id)) {
        continue;
      }

      used.add(id);
      roomIds.push(id);
    }

    groups.push({ id: entry.id, name: entry.name.trim().slice(0, 64), roomIds });
  }

  return groups;
}

export interface SavedSession {
  groups?: SidebarGroup[];
  notifications?: SavedNotification[];
  base: string;
  uid: string;
  token: string;
  username: string;
  name: string;
  roomId?: string;
  mailUnsubscribed?: string;
  readingPositions?: Record<string, ReadingPosition>;
  threadPositions?: Record<string, ReadingPosition>;
}

export interface SessionStore {
  active?: string;
  locked?: boolean;
  migrate?: boolean;
  removing?: string[];
  sessions: SavedSession[];
}

const storageKey = "sessions";

function parseReadingPositions(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }

  const positions: [string, ReadingPosition][] = [];

  for (const [rid, entry] of Object.entries(raw)) {
    if (!rid || !entry || typeof entry !== "object") {
      continue;
    }

    const { messageId, time, offset } = entry as Partial<ReadingPosition>;

    if (
      typeof messageId !== "string" ||
      !messageId ||
      typeof time !== "number" ||
      !Number.isFinite(time) ||
      typeof offset !== "number" ||
      !Number.isFinite(offset)
    ) {
      continue;
    }

    positions.push([rid, { messageId, time, offset }]);
  }

  return positions.length ? Object.fromEntries(positions) : undefined;
}

function parseNotifications(value: unknown): SavedNotification[] | undefined {
  if (!Array.isArray(value)) {
    return;
  }

  const saved: SavedNotification[] = [];

  for (const item of value.slice(-50)) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const { id, rid, messageId, tmid, canReply } = item as Partial<SavedNotification>;

    if (
      typeof id !== "string" ||
      !id.startsWith("rc-") ||
      typeof rid !== "string" ||
      !rid ||
      typeof messageId !== "string"
    ) {
      continue;
    }

    saved.push({
      id,
      rid,
      messageId,
      tmid: typeof tmid === "string" && tmid ? tmid : undefined,
      canReply: canReply === true && !!messageId,
    });
  }

  return saved.length ? saved : undefined;
}

export function parseSessions(raw: string | null, includeKeyring = false): SessionStore {
  if (!raw) {
    return { sessions: [] };
  }

  try {
    const parsed = JSON.parse(raw) as {
      active?: unknown;
      sessions?: unknown;
      removing?: unknown;
    };

    if (!parsed || !Array.isArray(parsed.sessions)) {
      return { sessions: [] };
    }

    const seen = new Set<string>();
    const sessions: SavedSession[] = [];

    for (const item of parsed.sessions) {
      if (!item || typeof item !== "object") {
        continue;
      }

      const entry = item as Record<string, unknown>;
      const token = entry.keyring === true ? (includeKeyring ? "" : undefined) : entry.token;

      if (
        typeof entry.base !== "string" ||
        typeof entry.uid !== "string" ||
        typeof token !== "string" ||
        !entry.uid.trim() ||
        (entry.keyring !== true && !token.trim())
      ) {
        continue;
      }

      let base: string;
      try {
        base = workspaceURL(entry.base);
      } catch {
        continue;
      }

      const key = base + "|" + entry.uid;
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      sessions.push({
        base,
        uid: entry.uid,
        token,
        username: typeof entry.username === "string" ? entry.username : "",
        name: typeof entry.name === "string" ? entry.name : "",
        mailUnsubscribed:
          typeof entry.mailUnsubscribed === "string" &&
          /^\d{10,15}$/.test(entry.mailUnsubscribed)
            ? entry.mailUnsubscribed
            : undefined,
        roomId: typeof entry.roomId === "string" && entry.roomId ? entry.roomId : undefined,
        groups: Array.isArray(entry.groups) ? parseSidebarGroups(entry.groups) : undefined,
        readingPositions: parseReadingPositions(entry.readingPositions),
        threadPositions: parseReadingPositions(entry.threadPositions),
        notifications: parseNotifications(entry.notifications),
      });
    }

    const active =
      typeof parsed.active === "string" && seen.has(parsed.active) ? parsed.active : undefined;
    const removing = Array.isArray(parsed.removing)
      ? parsed.removing.filter(
          (k): k is string => typeof k === "string" && !seen.has(k) && k.includes("|"),
        )
      : undefined;
    return { active, sessions, ...(removing?.length ? { removing } : {}) };
  } catch {
    return { sessions: [] };
  }
}

const protectedTokens = new Map<string, string>();
const locked = new Map<string, SavedSession>();
const removing = new Set<string>();
const forgotten = new Set<string>();
let persistQueue = Promise.resolve();
let saveVersion = 0;

export class KeyringError extends Error {}

function accountId(s: SavedSession) {
  return s.base + "|" + s.uid;
}

function metadata(s: SavedSession) {
  return { ...s, token: undefined, keyring: true };
}

export function forgetSession(key: string) {
  forgotten.add(key);
}

// Never send placeholder tokens to a workspace. Locked references survive
// saves from other accounts until the user can unlock the keyring and retry.
export function loadSessions(): Promise<SessionStore> {
  const run = persistQueue.then(async (): Promise<SessionStore> => {
    const stored = parseSessions(await Storage.getItem(storageKey), true);
    const present = new Set(stored.sessions.map(accountId));

    for (const key of locked.keys()) {
      if (!present.has(key)) {
        locked.delete(key);
      }
    }

    const sessions: SavedSession[] = [];
    for (const key of stored.removing ?? []) {
      removing.add(key);
    }

    let migrate = removing.size > 0;

    for (const s of stored.sessions) {
      const key = accountId(s);

      if (s.token) {
        migrate ||= hasSecretService();
        sessions.push(s);
        continue;
      }

      try {
        const token = protectedTokens.get(key) ?? (await vault.read("session", key));
        if (!token.trim()) {
          throw new KeyringError();
        }

        protectedTokens.set(key, token);
        locked.delete(key);
        sessions.push({ ...s, token });
      } catch {
        locked.set(key, s);
      }
    }

    return { active: stored.active, sessions, locked: locked.size > 0, migrate };
  });

  persistQueue = run.then(
    () => {},
    () => {},
  );

  return run;
}

export function forgetSavedAccounts() {
  const run = persistQueue.then(async () => {
    const stored = parseSessions(await Storage.getItem(storageKey), true);
    for (const key of stored.removing ?? []) {
      await vault.remove("session", key);
    }

    for (const s of stored.sessions) {
      const key = accountId(s);
      if (!s.token) {
        await vault.remove("session", key);
      }
    }

    for (const name of await Storage.keys()) {
      if (name.startsWith(exchangePrefix)) {
        await vault.remove("exchange", name.slice(exchangePrefix.length));
      }
    }

    protectedTokens.clear();
    locked.clear();
    removing.clear();
    forgotten.clear();
    lastCommittedSessions = null;
  });

  persistQueue = run.catch(() => {});
  return run;
}

const exchangePrefix = "outlook:v1:";
let lastCommittedSessions: string | null = null;

export function exchangeBinding(key: string) {
  return exchangePrefix + key;
}

export async function persistSessions(sessions: readonly SavedSession[], active?: string) {
  const snapshot = sessions.map((s) => ({ ...s }));
  const version = ++saveVersion;
  const run = persistQueue.then(async () => {
    if (version !== saveVersion) {
      return;
    }

    try {
      const next = new Set(snapshot.map(accountId));

      for (const key of forgotten) {
        forgotten.delete(key);
        if (next.has(key)) {
          continue;
        }

        if (locked.delete(key) || protectedTokens.delete(key)) {
          removing.add(key);
        }
      }

      const records: (SavedSession | ReturnType<typeof metadata>)[] = [];
      let previous: SavedSession[] | undefined;
      let failed = false;

      for (const s of snapshot) {
        const key = accountId(s);

        if (
          !hasSecretService() &&
          !protectedTokens.has(key) &&
          !locked.has(key) &&
          !removing.has(key)
        ) {
          records.push(s);
          continue;
        }

        if (protectedTokens.get(key) !== s.token) {
          try {
            await vault.write("session", key, s.token);
            protectedTokens.set(key, s.token);
            removing.delete(key);
            locked.delete(key);
          } catch {
            // Keep the last usable record on a failed migration or rotation.
            // A new session stays in memory only until the next successful write.
            previous ??= parseSessions(await Storage.getItem(storageKey), true).sessions;
            const old = previous.find((entry) => accountId(entry) === key);
            if (old) {
              records.push(old.token ? old : metadata(old));
            }

            failed = true;
            continue;
          }
        }

        records.push(metadata(s));
      }

      for (const [key, s] of locked) {
        if (!next.has(key)) {
          records.push(metadata(s));
        }
      }

      for (const key of protectedTokens.keys()) {
        if (next.has(key)) {
          continue;
        }

        protectedTokens.delete(key);
        removing.add(key);
      }

      // Commit logout before clearing the keyring. A locked service can then
      // retry removal on restart without resurrecting the signed-out account.
      async function commit() {
        if (!records.length && !removing.size) {
          lastCommittedSessions = null;
          return Storage.removeItem(storageKey);
        }

        const payload = JSON.stringify({
          active,
          sessions: records,
          removing: removing.size ? [...removing] : undefined,
        });

        if (payload === lastCommittedSessions) {
          return;
        }

        await Storage.setItem(storageKey, payload);
        lastCommittedSessions = payload;
      }

      await commit();

      if (removing.size) {
        for (const key of removing) {
          try {
            await vault.remove("session", key);
            removing.delete(key);
          } catch {
            failed = true;
          }
        }

        await commit();
      }

      if (failed) {
        throw new KeyringError();
      }
    } catch (error) {
      if (version === saveVersion) {
        throw error;
      }
    }
  });

  persistQueue = run.catch(() => {});
  return run;
}
