import { Storage } from "nsh";
import type { RichNodeJSON } from "nsh/base";

const prefix = "drafts:v1:";
const maxRoomsPerWorkspace = 40;
const maxPayloadBytes = 120 * 1024;

interface StoredThreadDraft {
  rid: string;
  text: string;
}

interface DraftBundle {
  rooms: Record<string, RichNodeJSON>;
  threads: Record<string, StoredThreadDraft>;
}

function keyFor(workspaceKey: string): string {
  return prefix + encodeURIComponent(workspaceKey);
}

export async function loadWorkspaceDrafts(workspaceKey: string): Promise<DraftBundle> {
  try {
    const raw = await Storage.getItem(keyFor(workspaceKey));
    if (!raw) return { rooms: {}, threads: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return { rooms: {}, threads: {} };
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
    return { rooms, threads };
  } catch {
    return { rooms: {}, threads: {} };
  }
}

export function saveWorkspaceDrafts(
  workspaceKey: string,
  roomsMap: ReadonlyMap<string, RichNodeJSON>,
  threadsMap: ReadonlyMap<string, { rid: string; text: string }>,
  encryptedRooms: ReadonlySet<string>,
) {
  const roomEntries: [string, RichNodeJSON][] = [];
  for (const [rid, doc] of roomsMap) {
    if (encryptedRooms.has(rid)) continue;
    roomEntries.push([rid, doc]);
  }
  const threadEntries: [string, StoredThreadDraft][] = [];
  for (const [tmid, entry] of threadsMap) {
    if (!entry.text.trim()) continue;
    if (entry.rid && encryptedRooms.has(entry.rid)) continue;
    threadEntries.push([tmid, { rid: entry.rid, text: entry.text.slice(0, 8000) }]);
  }
  const trimmedRooms = roomEntries.slice(-maxRoomsPerWorkspace);
  const trimmedThreads = threadEntries.slice(-maxRoomsPerWorkspace);
  if (!trimmedRooms.length && !trimmedThreads.length) {
    void Storage.removeItem(keyFor(workspaceKey)).catch(() => {});
    return;
  }
  while (trimmedRooms.length || trimmedThreads.length) {
    const serialized = JSON.stringify({
      rooms: Object.fromEntries(trimmedRooms),
      threads: Object.fromEntries(trimmedThreads),
    });
    if (serialized.length <= maxPayloadBytes) {
      void Storage.setItem(keyFor(workspaceKey), serialized).catch(() => {});
      return;
    }
    if (trimmedThreads.length) trimmedThreads.shift();
    else trimmedRooms.shift();
  }
  void Storage.removeItem(keyFor(workspaceKey)).catch(() => {});
}

export function clearWorkspaceDrafts(workspaceKey: string) {
  void Storage.removeItem(keyFor(workspaceKey)).catch(() => {});
}
