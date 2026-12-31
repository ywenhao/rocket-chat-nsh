import { Storage } from "nsh";
import { readAccountData, writeAccountData } from "./accountStorage";
import type { RichNodeJSON } from "nsh/base";
import type { Message } from "./protocol";

export interface DraftCursor {
  anchor: number;
  head: number;
}

export interface DraftContext {
  cursor?: DraftCursor;
  quotes?: string[];
}

const prefix = "drafts:v1:";
const maxRoomsPerWorkspace = 40;
const maxPayloadBytes = 120 * 1024;

interface StoredThreadDraft {
  rid: string;
  text: string;
}

export interface DraftBundle {
  context?: Record<string, DraftContext>;
  rooms: Record<string, RichNodeJSON>;
  threads: Record<string, StoredThreadDraft>;
}

function keyFor(workspaceKey: string): string {
  return prefix + encodeURIComponent(workspaceKey);
}

export async function loadWorkspaceDrafts(workspaceKey: string): Promise<DraftBundle> {
  const raw = await readAccountData(keyFor(workspaceKey)).catch(() => null);
  return parseDrafts(raw);
}

// Native NSH windows share one engine. Storage notifies other storage
// contexts only, so notify editors in this engine when queuing the write.
type DraftObserver = (next: DraftBundle) => void;
const editors = new Map<string, Set<DraftObserver>>();

export function observeDrafts(key: string, receive: DraftObserver) {
  const peers = editors.get(key) ?? new Set<DraftObserver>();
  editors.set(key, peers);
  peers.add(receive);
  const stop = Storage.on("change", (e) => {
    if (e.key === keyFor(key)) {
      const next = e.value ?? null;
      lastDraft.set(key, { value: next, write: Promise.resolve() });
      receive(parseDrafts(next));
    }
  });

  return () => {
    stop();
    peers.delete(receive);
    if (!peers.size && editors.get(key) === peers) {
      editors.delete(key);
    }
  };
}

const lastDraft = new Map<string, { value: string | null; write: Promise<void> }>();

function queueDraft(key: string, value: string | null, writer?: DraftObserver) {
  // An update can request the same snapshot while its autosave is still pending.
  // Both callers need the result of that write, including a possible failure.
  const previous = lastDraft.get(key);
  if (previous?.value === value) {
    return previous.write;
  }

  const write = writeAccountData(keyFor(key), value);
  lastDraft.set(key, { value, write });
  void write.catch(() => {
    if (lastDraft.get(key)?.write === write) {
      lastDraft.delete(key);
    }
  });

  for (const peer of editors.get(key) ?? []) {
    if (peer !== writer) {
      peer(parseDrafts(value));
    }
  }

  return write;
}

function parseDrafts(raw: string | null): DraftBundle {
  try {
    if (!raw) {
      return { rooms: {}, threads: {} };
    }

    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { rooms: {}, threads: {} };
    }

    const p = parsed as Record<string, unknown>;
    const rooms: Record<string, RichNodeJSON> = {};

    if (p.rooms && typeof p.rooms === "object") {
      for (const [rid, doc] of Object.entries(p.rooms as Record<string, unknown>)) {
        if (doc && typeof doc === "object" && (doc as { type?: unknown }).type === "doc") {
          rooms[rid] = doc as RichNodeJSON;
        }
      }
    }

    const threads: Record<string, StoredThreadDraft> = {};

    if (p.threads && typeof p.threads === "object") {
      for (const [tmid, entry] of Object.entries(p.threads as Record<string, unknown>)) {
        if (typeof entry === "string" && entry.trim()) {
          threads[tmid] = { rid: "", text: entry.slice(0, 8000) };
        } else if (entry && typeof entry === "object") {
          const obj = entry as { rid?: unknown; text?: unknown };

          if (typeof obj.text === "string" && obj.text.trim()) {
            threads[tmid] = {
              rid: typeof obj.rid === "string" ? obj.rid : "",
              text: obj.text.slice(0, 8000),
            };
          }
        }
      }
    }

    const context: Record<string, DraftContext> = {};

    if (p.context && typeof p.context === "object") {
      for (const [rid, value] of Object.entries(p.context).slice(-maxRoomsPerWorkspace)) {
        if (!rid || !value || typeof value !== "object") {
          continue;
        }

        const { quotes, cursor } = value as DraftContext;
        const entry: DraftContext = {};

        if (
          cursor &&
          rooms[rid] &&
          [cursor.anchor, cursor.head].every(
            (n) => Number.isSafeInteger(n) && n >= 0 && n <= maxPayloadBytes,
          )
        ) {
          entry.cursor = { anchor: cursor.anchor, head: cursor.head };
        }

        if (
          Array.isArray(quotes) &&
          quotes.length &&
          quotes.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256)
        ) {
          entry.quotes = [...new Set(quotes)];
        }

        if (entry.cursor || entry.quotes) {
          context[rid] = entry;
        }
      }
    }

    return { rooms, threads, context };
  } catch {
    return { rooms: {}, threads: {} };
  }
}

export function saveWorkspaceDrafts(
  workspaceKey: string,
  roomsMap: ReadonlyMap<string, RichNodeJSON>,
  threadsMap: ReadonlyMap<string, { rid: string; text: string }>,
  encryptedRooms: ReadonlySet<string>,
  cursors: ReadonlyMap<string, DraftCursor>,
  quotes: ReadonlyMap<string, Message[]>,
  writer?: DraftObserver,
) {
  const roomEntries: [string, RichNodeJSON][] = [];

  for (const [rid, doc] of roomsMap) {
    if (encryptedRooms.has(rid)) {
      continue;
    }

    roomEntries.push([rid, doc]);
  }

  const threadEntries: [string, StoredThreadDraft][] = [];

  for (const [tmid, entry] of threadsMap) {
    if (!entry.text.trim()) {
      continue;
    }

    if (!entry.rid || encryptedRooms.has(entry.rid)) {
      continue;
    }

    threadEntries.push([tmid, { rid: entry.rid, text: entry.text.slice(0, 8000) }]);
  }

  const trimmedRooms = roomEntries.slice(-maxRoomsPerWorkspace);
  const trimmedThreads = threadEntries.slice(-maxRoomsPerWorkspace);
  const trimmedContext: [string, DraftContext][] = [];

  for (const rid of new Set([...cursors.keys(), ...quotes.keys()])) {
    if (encryptedRooms.has(rid)) {
      continue;
    }

    const cursor = roomsMap.has(rid) ? cursors.get(rid) : undefined;
    const ids = quotes
      .get(rid)
      ?.filter((m) => m.rid === rid && !m.decrypted && !m.encryptedRaw && !m.systemType)
      .map((m) => m.id);
    if (cursor || ids?.length) {
      trimmedContext.push([rid, { cursor, quotes: ids }]);
    }

    if (trimmedContext.length > maxRoomsPerWorkspace) {
      trimmedContext.shift();
    }
  }

  while (trimmedRooms.length || trimmedThreads.length || trimmedContext.length) {
    const serialized = JSON.stringify({
      context: Object.fromEntries(trimmedContext),
      rooms: Object.fromEntries(trimmedRooms),
      threads: Object.fromEntries(trimmedThreads),
    });

    const byteLength =
      serialized.length * 3 <= maxPayloadBytes
        ? serialized.length
        : Buffer.byteLength(serialized, "utf8");

    if (byteLength <= maxPayloadBytes) {
      return queueDraft(workspaceKey, serialized, writer);
    }

    if (trimmedThreads.length) {
      trimmedThreads.shift();
    } else if (trimmedRooms.length) {
      const dropped = trimmedRooms.shift()!;
      const idx = trimmedContext.findIndex(([rid]) => rid === dropped[0]);
      if (idx >= 0) {
        trimmedContext.splice(idx, 1);
      }
    } else {
      trimmedContext.shift();
    }
  }

  return queueDraft(workspaceKey, null, writer);
}

export function clearWorkspaceDrafts(workspaceKey: string) {
  lastDraft.delete(workspaceKey);
  const removal = queueDraft(workspaceKey, null);
  void removal
    .catch(() => {})
    .finally(() => {
      if (lastDraft.get(workspaceKey)?.write === removal) {
        lastDraft.delete(workspaceKey);
      }
    });
}
