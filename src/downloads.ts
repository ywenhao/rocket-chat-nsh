import { signal, Storage } from "nsh";
import { saveAttachment } from "./export";
import { logEvent } from "./logger";
import { reason } from "./protocol";

export type DownloadStatus =
  | "downloading"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface DownloadItem {
  id: string;
  name: string;
  workspace: string;
  account?: string;
  size?: number;
  received?: number;
  mime?: string;
  status: DownloadStatus;
  path?: string;
  error?: string;
  time: number;
}

const storageKey = "downloadsHistory:v1";
const maxHistory = 100;

const items = signal<DownloadItem[]>([]);
const retryHandlers = new Map<string, () => void>();
const cancelHandlers = new Map<string, () => void>();
let hydrated = false;
let hydrating = false;
const forgotten = new Set<string>();
let clearedAll = false;
const clearedAccounts = new Set<string>();
let writes = Promise.resolve();
let lastPersistedPayload: string | null = null;

export function hydrateDownloads() {
  if (hydrated) {
    return;
  }

  hydrated = true;
  hydrating = true;
  void Storage.getItem(storageKey)
    .then((raw) => {
      if (!raw) {
        return;
      }

      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return;
      }

      const loaded: DownloadItem[] = [];

      for (const entry of parsed) {
        if (!entry || typeof entry !== "object") {
          continue;
        }

        const e = entry as Record<string, unknown>;

        if (
          typeof e.id !== "string" ||
          typeof e.name !== "string" ||
          typeof e.workspace !== "string"
        ) {
          continue;
        }

        const account = typeof e.account === "string" ? e.account : undefined;
        if (account && forgotten.has(account)) {
          continue;
        }

        if (clearedAll || (account && clearedAccounts.has(account))) {
          continue;
        }

        const status: DownloadStatus =
          e.status === "completed" ||
          e.status === "failed" ||
          e.status === "cancelled" ||
          e.status === "interrupted"
            ? e.status
            : "interrupted";
        loaded.push({
          id: e.id,
          name: e.name,
          workspace: e.workspace,
          account,
          size: typeof e.size === "number" ? e.size : undefined,
          received:
            typeof e.received === "number" &&
            Number.isSafeInteger(e.received) &&
            e.received >= 0
              ? e.received
              : undefined,
          mime: typeof e.mime === "string" ? e.mime : undefined,
          status,
          path: typeof e.path === "string" ? e.path : undefined,
          error: typeof e.error === "string" ? e.error : undefined,
          time: typeof e.time === "number" ? e.time : Date.now(),
        });
      }

      const current = items();
      const filteredAny = forgotten.size > 0 || clearedAll || clearedAccounts.size > 0;

      if (loaded.length) {
        const existingIds = new Set(current.map((item) => item.id));
        const merged = [
          ...current,
          ...loaded.filter((item) => !existingIds.has(item.id)),
        ].slice(0, maxHistory);
        items.set(merged);
        if (current.length || filteredAny) {
          void persist(merged);
        }
      } else if (filteredAny) {
        void persist(current);
      }
    })
    .catch(() => {})
    .finally(() => {
      hydrating = false;
      forgotten.clear();
      clearedAll = false;
      clearedAccounts.clear();
    });
}

function persist(list: DownloadItem[]) {
  const payload = JSON.stringify(list.slice(0, maxHistory));
  if (payload === lastPersistedPayload) {
    return writes;
  }

  lastPersistedPayload = payload;
  // A concurrent flush must observe the original result. A later save can
  // still proceed when its predecessor failed.
  const save = () => Storage.setItem(storageKey, payload);
  const write = writes.then(save, save);
  writes = write;
  void write.catch(() => {
    if (writes === write) {
      lastPersistedPayload = null;
    }
  });
  return write;
}

export function downloadItems(account?: string): DownloadItem[] {
  if (account === undefined) {
    return items();
  }

  return account ? items().filter((item) => item.account === account) : [];
}

export function beginDownload(input: {
  name: string;
  workspace: string;
  account?: string;
  size?: number;
  mime?: string;
  cancel?: () => void;
  retry?: () => void;
}): string {
  const id = crypto.randomUUID();

  if (input.cancel) {
    cancelHandlers.set(id, input.cancel);
  }

  if (input.retry) {
    retryHandlers.set(id, input.retry);
  }

  const next: DownloadItem = {
    id,
    name: input.name,
    workspace: input.workspace,
    account: input.account,
    size: input.size,
    mime: input.mime,
    status: "downloading",
    time: Date.now(),
  };

  const all = [next, ...items()];
  const updated = all.slice(0, maxHistory);

  if (all.length > maxHistory) {
    for (const evicted of all.slice(maxHistory)) {
      retryHandlers.delete(evicted.id);
      cancelHandlers.delete(evicted.id);
    }
  }

  items.set(updated);
  void persist(updated);
  logEvent("info", "files", "Started download", input.workspace);
  return id;
}

export function trackDownload(id: string) {
  let last = 0;
  let lastReceived = -1;
  let lastTotal: number | undefined;

  return (received: number, total?: number) => {
    const now = Date.now();
    if (now - last < 100 && received !== total) {
      return;
    }

    if (received === lastReceived && total === lastTotal) {
      return;
    }

    last = now;
    lastReceived = received;
    lastTotal = total;
    items.update((list) => {
      const idx = list.findIndex((entry) => entry.id === id && entry.status === "downloading");
      if (idx < 0) {
        return list;
      }

      const entry = list[idx];
      const nextSize = total ?? entry.size;
      if (entry.received === received && entry.size === nextSize) {
        return list;
      }

      const next = list.slice();
      next[idx] = { ...entry, received, size: nextSize };
      return next;
    });
  };
}

export function transferProgress(list: readonly DownloadItem[]) {
  let known = 0;
  let received = 0;
  let unknown = 0;
  let active = 0;

  for (const item of list) {
    if (item.status !== "downloading") {
      continue;
    }

    active++;

    if (!item.size || !Number.isFinite(item.size) || item.size <= 0) {
      unknown++;
      continue;
    }

    known += item.size;
    received += Math.min(item.size, Math.max(0, item.received ?? 0));
  }

  return { active, unknown, percent: known ? Math.floor((received / known) * 100) : null };
}

export function finishDownload(id: string, path: string, size?: number) {
  if (items().some((item) => item.id === id && item.status === "interrupted")) {
    return;
  }

  cancelHandlers.delete(id);
  retryHandlers.delete(id);
  const updated = items().map((item) =>
    item.id === id
      ? {
          ...item,
          status: "completed" as const,
          path,
          size: size ?? item.size,
          error: undefined,
          time: Date.now(),
        }
      : item,
  );

  items.set(updated);
  void persist(updated);
  const done = updated.find((item) => item.id === id);

  if (done) {
    logEvent("info", "files", "Saved download", done.workspace);
  }
}

export function failDownload(id: string, error: string, cancelled = false) {
  cancelHandlers.delete(id);

  if (items().some((item) => item.id === id && item.status === "interrupted")) {
    return;
  }

  const status: DownloadStatus = cancelled ? "cancelled" : "failed";
  const updated = items().map((item) =>
    item.id === id
      ? { ...item, status, error: cancelled ? undefined : error, time: Date.now() }
      : item,
  );

  items.set(updated);
  void persist(updated);
  const entry = updated.find((item) => item.id === id);

  if (entry) {
    logEvent(
      cancelled ? "info" : "warn",
      "files",
      `Download ${status}${error.startsWith("error.") ? ` (${error})` : ""}`,
      entry.workspace,
    );
  }
}

export async function downloadToFile(
  input: Parameters<typeof beginDownload>[0],
  signal: AbortSignal,
  load: (
    progress: ReturnType<typeof trackDownload>,
    path: string,
  ) => Promise<Uint8Array | number>,
) {
  let id: string | undefined;

  try {
    const saved = await saveAttachment(
      input.name,
      (path) => {
        id = beginDownload(input);
        return load(trackDownload(id), path);
      },

      signal,
    );

    if (saved && id) {
      finishDownload(id, saved.path, saved.size);
    }

    return saved?.path ?? null;
  } catch (error) {
    if (id) {
      failDownload(id, reason(error).key, signal.aborted);
    }

    throw error;
  }
}

export function cancelDownload(id: string) {
  cancelHandlers.get(id)?.();
}

export function canRetryDownload(id: string): boolean {
  return retryHandlers.has(id);
}

export function retryDownload(id: string) {
  retryHandlers.get(id)?.();
}

export function flushDownloadHistory() {
  return persist(items());
}

export function stopDownloads() {
  for (const cancel of cancelHandlers.values()) {
    cancel();
  }

  cancelHandlers.clear();
  retryHandlers.clear();
  const current = items();
  let changed = false;
  const snapshot = current.map((item) => {
    if (item.status !== "downloading") {
      return item;
    }

    changed = true;
    return { ...item, status: "interrupted" as const };
  });

  if (changed) {
    items.set(snapshot);
  }

  return flushDownloadHistory().catch(() => {});
}

export function forgetDownloads(account: string) {
  if (!account) {
    return;
  }

  if (!hydrated || hydrating) {
    forgotten.add(account);
  }

  for (const item of downloadItems(account)) {
    retryHandlers.delete(item.id);
    cancelDownload(item.id);
    cancelHandlers.delete(item.id);
  }

  const current = items();
  const kept = current.filter((item) => item.account !== account);
  if (kept.length === current.length) {
    return;
  }

  items.set(kept);
  void persist(kept);
}

export function clearDownloadHistory(account?: string) {
  if (!hydrated || hydrating) {
    if (account === undefined) {
      clearedAll = true;
    } else if (account) {
      clearedAccounts.add(account);
    }
  }

  const current = items();
  const active = current.filter(
    (item) =>
      item.status === "downloading" || (account !== undefined && item.account !== account),
  );

  if (active.length === current.length) {
    return;
  }

  const activeIds = new Set(active.map((item) => item.id));

  for (const id of retryHandlers.keys()) {
    if (!activeIds.has(id)) {
      retryHandlers.delete(id);
    }
  }

  items.set(active);
  void persist(active);
}

export function filterDownloads(
  list: readonly DownloadItem[],
  filter: { query?: string; status?: DownloadStatus | "all" },
): DownloadItem[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  return list.filter((item) => {
    if (filter.status && filter.status !== "all" && item.status !== filter.status) {
      return false;
    }

    if (!q) {
      return true;
    }

    return item.name.toLowerCase().includes(q) || item.workspace.toLowerCase().includes(q);
  });
}
