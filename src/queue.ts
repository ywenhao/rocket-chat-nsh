import { readAccountData, writeAccountData } from "./accountStorage";

export interface QueuedMessage {
  id: string;
  rid: string;
  text: string;
  tmid?: string;
  tshow?: boolean;
  status: "pending" | "sending" | "failed";
  error?: string;
  createdAt: number;
}

const prefix = "outbox:v1:";
const maxQueued = 50;
// A failed write leaves only a retry marker. Rebuild the payload from the
// live workspace so a retry cannot restore a removed or now encrypted room.
const unconfirmed = new Map<string, Promise<void> | null>();

function keyFor(workspaceKey: string): string {
  return prefix + encodeURIComponent(workspaceKey);
}

export async function loadQueuedMessages(workspaceKey: string): Promise<QueuedMessage[]> {
  try {
    const raw = await readAccountData(keyFor(workspaceKey));
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    const out: QueuedMessage[] = [];

    for (const item of parsed) {
      if (!item || typeof item !== "object") {
        continue;
      }

      const q = item as Record<string, unknown>;
      if (typeof q.id !== "string" || typeof q.rid !== "string" || typeof q.text !== "string") {
        continue;
      }

      out.push({
        id: q.id,
        rid: q.rid,
        text: q.text,
        tmid: typeof q.tmid === "string" ? q.tmid : undefined,
        tshow: typeof q.tshow === "boolean" ? q.tshow : undefined,
        status: "failed",
        error: typeof q.error === "string" ? q.error : undefined,
        createdAt: typeof q.createdAt === "number" ? q.createdAt : Date.now(),
      });
    }

    return out.slice(-maxQueued);
  } catch {
    return [];
  }
}

export function saveQueuedMessages(
  workspaceKey: string,
  list: readonly QueuedMessage[],
  encryptedRooms: ReadonlySet<string>,
) {
  const safe = list.filter((item) => !encryptedRooms.has(item.rid)).slice(-maxQueued);
  const write = writeAccountData(
    keyFor(workspaceKey),
    safe.length ? JSON.stringify(safe) : null,
  );
  unconfirmed.set(workspaceKey, write);
  void write.then(
    () => {
      if (unconfirmed.get(workspaceKey) === write) {
        unconfirmed.delete(workspaceKey);
      }
    },
    () => {
      if (unconfirmed.get(workspaceKey) === write) {
        unconfirmed.set(workspaceKey, null);
      }
    },
  );
}

export function flushQueuedMessages(
  workspaceKey: string,
  list: readonly QueuedMessage[],
  encryptedRooms: ReadonlySet<string>,
) {
  if (unconfirmed.get(workspaceKey) === null) {
    saveQueuedMessages(workspaceKey, list, encryptedRooms);
  }

  return unconfirmed.get(workspaceKey) ?? Promise.resolve();
}

export function clearQueuedMessages(workspaceKey: string) {
  unconfirmed.delete(workspaceKey);
  void writeAccountData(keyFor(workspaceKey), null).catch(() => {});
}
