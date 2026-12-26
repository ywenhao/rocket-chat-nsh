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

  if (!safe.length) {
    void writeAccountData(keyFor(workspaceKey), null).catch(() => {});
    return;
  }

  void writeAccountData(keyFor(workspaceKey), JSON.stringify(safe)).catch(() => {});
}

export function clearQueuedMessages(workspaceKey: string) {
  void writeAccountData(keyFor(workspaceKey), null).catch(() => {});
}
