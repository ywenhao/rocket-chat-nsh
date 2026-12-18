import { Storage } from "nsh";
import { workspaceURL } from "./protocol";

export interface ReadingPosition {
  messageId: string;
  time: number;
  offset: number;
}

export interface SavedSession {
  base: string;
  uid: string;
  token: string;
  username: string;
  name: string;
  roomId?: string;
  readingPositions?: Record<string, ReadingPosition>;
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
        roomId: typeof entry.roomId === "string" && entry.roomId ? entry.roomId : undefined,
        readingPositions: parseReadingPositions(entry.readingPositions),
      });
    }
    const active = typeof parsed.active === "string" && seen.has(parsed.active) ? parsed.active : undefined;
    return { active, sessions };
  } catch {
    return { sessions: [] };
  }
}

export async function loadSessions(): Promise<SessionStore> {
  try {
    return parseSessions(await Storage.getItem(storageKey));
  } catch {
    return { sessions: [] };
  }
}

let persistQueue: Promise<void> = Promise.resolve();

export async function persistSessions(sessions: readonly SavedSession[], active?: string) {
  const snapshot = sessions.map((s) => ({ ...s }));
  const run = persistQueue.then(async () => {
    try {
      if (!snapshot.length) {
        await Storage.removeItem(storageKey);
        return;
      }
      await Storage.setItem(storageKey, JSON.stringify({ active, sessions: snapshot }));
    } catch {
      // Storage quota or unavailable storage must never break active chat sessions.
    }
  });
  persistQueue = run.catch(() => {});
  return run;
}
