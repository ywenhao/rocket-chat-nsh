import { Storage } from "nsh";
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
}

export interface SidebarGroup {
  id: string;
  name: string;
  roomIds: string[];
}
export function parseSidebarGroups(input: unknown): SidebarGroup[] {
  if (!Array.isArray(input)) return [];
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
    )
      continue;
    const roomIds: string[] = [];
    for (const id of entry.roomIds) {
      if (typeof id !== "string" || !id || used.has(id)) continue;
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

interface SessionStore {
  active?: string;
  sessions: SavedSession[];
}

const storageKey = "sessions";

function parseReadingPositions(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const positions: [string, ReadingPosition][] = [];
  for (const [rid, entry] of Object.entries(raw)) {
    if (!rid || !entry || typeof entry !== "object") continue;
    const { messageId, time, offset } = entry as Partial<ReadingPosition>;
    if (
      typeof messageId !== "string" ||
      !messageId ||
      typeof time !== "number" ||
      !Number.isFinite(time) ||
      typeof offset !== "number" ||
      !Number.isFinite(offset)
    )
      continue;
    positions.push([rid, { messageId, time, offset }]);
  }
  return positions.length ? Object.fromEntries(positions) : undefined;
}

function parseNotifications(value: unknown): SavedNotification[] | undefined {
  if (!Array.isArray(value)) return;
  const saved: SavedNotification[] = [];
  for (const item of value.slice(-50)) {
    if (!item || typeof item !== "object") continue;
    const { id, rid, messageId, tmid } = item as Partial<SavedNotification>;
    if (
      typeof id !== "string" ||
      !id.startsWith("rc-") ||
      typeof rid !== "string" ||
      !rid ||
      typeof messageId !== "string"
    )
      continue;
    saved.push({ id, rid, messageId, tmid: typeof tmid === "string" && tmid ? tmid : undefined });
  }
  return saved.length ? saved : undefined;
}

export function parseSessions(raw: string | null): SessionStore {
  if (!raw) return { sessions: [] };
  try {
    const parsed = JSON.parse(raw) as { active?: unknown; sessions?: unknown };
    if (!parsed || !Array.isArray(parsed.sessions)) return { sessions: [] };
    const seen = new Set<string>();
    const sessions: SavedSession[] = [];
    for (const item of parsed.sessions) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      if (
        typeof entry.base !== "string" ||
        typeof entry.uid !== "string" ||
        typeof entry.token !== "string" ||
        !entry.uid.trim() ||
        !entry.token.trim()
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
      if (seen.has(key)) continue;
      seen.add(key);
      sessions.push({
        base,
        uid: entry.uid,
        token: entry.token,
        username: typeof entry.username === "string" ? entry.username : "",
        name: typeof entry.name === "string" ? entry.name : "",
        mailUnsubscribed:
          typeof entry.mailUnsubscribed === "string" && /^\d{10,15}$/.test(entry.mailUnsubscribed)
            ? entry.mailUnsubscribed
            : undefined,
        roomId: typeof entry.roomId === "string" && entry.roomId ? entry.roomId : undefined,
        groups: Array.isArray(entry.groups) ? parseSidebarGroups(entry.groups) : undefined,
        readingPositions: parseReadingPositions(entry.readingPositions),
        threadPositions: parseReadingPositions(entry.threadPositions),
        notifications: parseNotifications(entry.notifications),
      });
    }
    const active = typeof parsed.active === "string" && seen.has(parsed.active) ? parsed.active : undefined;
    return { active, sessions };
  } catch {
    return { sessions: [] };
  }
}

export async function loadSessions(): Promise<SessionStore> {
  await persistQueue;
  return parseSessions(await Storage.getItem(storageKey));
}

let persistQueue: Promise<void> = Promise.resolve();
let saveVersion = 0;

export async function persistSessions(sessions: readonly SavedSession[], active?: string) {
  const snapshot = sessions.map((s) => ({ ...s }));
  const version = ++saveVersion;
  const run = persistQueue.then(async () => {
    if (version !== saveVersion) return;
    try {
      if (!snapshot.length) {
        await Storage.removeItem(storageKey);
        return;
      }
      await Storage.setItem(storageKey, JSON.stringify({ active, sessions: snapshot }));
    } catch (error) {
      if (version === saveVersion) throw error;
    }
  });
  persistQueue = run.catch(() => {});
  return run;
}
