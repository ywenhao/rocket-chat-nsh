import {
  archive,
  clearDatabase,
  forgetArchived,
  localPage,
  recoverRooms,
  type OfflineQuery,
} from "./offline";
import { Storage } from "nsh";
import { decodeUserMentions, removedMessage, type Message, type Room } from "./protocol";

const CACHE_PREFIX = "rocket-chat-nsh.cache.v1.";
const INDEX_KEY = "rocket-chat-nsh.cache.v1.index";
const MAX_ROOMS_CACHED = 10;
const MAX_MESSAGES_PER_ROOM = 40;
const MAX_WORKSPACE_BYTES = 350_000;

export interface WorkspaceCache {
  version: 1;
  savedAt: number;
  siteName?: string;
  rooms: Room[];
  roomOrder: string[];
  messages: Record<string, Message[]>;
  checkpoints?: Record<string, number>;
}

function cacheKey(workspaceKey: string) {
  return CACHE_PREFIX + workspaceKey;
}

function sanitizeRoom(raw: unknown): Room | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const r = raw as Partial<Room>;

  if (typeof r.id !== "string" || !r.id || typeof r.name !== "string") {
    return null;
  }

  const section =
    r.section === "teams" || r.section === "channels" || r.section === "direct"
      ? r.section
      : "channels";
  return {
    id: r.id,
    name: r.name,
    slug: typeof r.slug === "string" ? r.slug : undefined,
    username: typeof r.username === "string" ? r.username : undefined,
    peerId: typeof r.peerId === "string" && r.peerId ? r.peerId : undefined,
    section,
    topic: typeof r.topic === "string" ? r.topic : "",
    announcement: typeof r.announcement === "string" ? r.announcement : "",
    private: !!r.private,
    encrypted: !!r.encrypted,
    readonly: !!r.readonly,
    favorite: !!r.favorite,
    unread:
      typeof r.unread === "number" && Number.isSafeInteger(r.unread) && r.unread > 0
        ? r.unread
        : 0,
    userMentions:
      typeof r.userMentions === "number" &&
      Number.isSafeInteger(r.userMentions) &&
      r.userMentions > 0
        ? r.userMentions
        : 0,
    groupMentions:
      typeof r.groupMentions === "number" &&
      Number.isSafeInteger(r.groupMentions) &&
      r.groupMentions > 0
        ? r.groupMentions
        : 0,
    hideUnreadStatus: !!r.hideUnreadStatus,
    hideMentionStatus: !!r.hideMentionStatus,
    muted: !!r.muted,
    federated: !!r.federated,
    livechat: !!r.livechat,
    mentionedThreads: Array.isArray(r.mentionedThreads)
      ? r.mentionedThreads.filter((id) => typeof id === "string" && id)
      : undefined,
    unreadThreads: Array.isArray(r.unreadThreads)
      ? r.unreadThreads.filter((id) => typeof id === "string")
      : undefined,
    alert: !!r.alert,
    lastSeen:
      typeof r.lastSeen === "number" && Number.isFinite(r.lastSeen) ? r.lastSeen : undefined,
    lastMessageTime:
      typeof r.lastMessageTime === "number" && Number.isFinite(r.lastMessageTime)
        ? r.lastMessageTime
        : undefined,
    roles: Array.isArray(r.roles)
      ? r.roles.filter((x): x is string => typeof x === "string")
      : [],
    exportable: !!r.exportable,
    avatarETag: typeof r.avatarETag === "string" && r.avatarETag ? r.avatarETag : undefined,
  };
}

function isEncryptedMessage(m: Partial<Message>): boolean {
  return (
    m.placeholder === "message.encrypted" ||
    !!m.decrypted ||
    !!m.sealed ||
    !!m.encryptedRaw ||
    m.systemType === "e2e"
  );
}

function sanitizeMessage(raw: unknown, rid: string): Message | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const m = raw as Partial<Message>;

  if (typeof m.id !== "string" || !m.id || m.rid !== rid) {
    return null;
  }

  if (isEncryptedMessage(m)) {
    return null;
  }

  const header = {
    id: m.id,
    rid,
    author: typeof m.author === "string" ? m.author : "",
    uid: typeof m.uid === "string" ? m.uid : "",
    username: typeof m.username === "string" ? m.username : undefined,
    time: typeof m.time === "number" && Number.isFinite(m.time) ? m.time : 0,
    updated: typeof m.updated === "number" && Number.isFinite(m.updated) ? m.updated : 0,
    tmid: typeof m.tmid === "string" ? m.tmid : undefined,
    tlm: typeof m.tlm === "number" ? m.tlm : undefined,
    tcount: typeof m.tcount === "number" ? m.tcount : undefined,
  };

  if (m.systemType === "rm") {
    return removedMessage(header, m.removedBy);
  }

  return {
    ...header,
    mentions: decodeUserMentions(m.mentions),
    text: typeof m.text === "string" ? m.text : "",
    placeholder: m.placeholder === "message.system" ? "message.system" : undefined,
    edited: !!m.edited,
    systemType: typeof m.systemType === "string" ? m.systemType : undefined,
    attachment: typeof m.attachment === "string" ? m.attachment : undefined,
    images: Array.isArray(m.images) ? m.images : undefined,
    files: Array.isArray(m.files) ? m.files : undefined,
    replies: Array.isArray(m.replies)
      ? m.replies.filter((x): x is string => typeof x === "string")
      : undefined,
    attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
    reactions: m.reactions && typeof m.reactions === "object" ? m.reactions : undefined,
    pinned: !!m.pinned,
    pinnedBy: typeof m.pinnedBy === "string" ? m.pinnedBy : undefined,
    starredIds: Array.isArray(m.starredIds)
      ? m.starredIds.filter((x): x is string => typeof x === "string")
      : undefined,
  };
}

export function parseWorkspaceCache(raw: string | null): WorkspaceCache | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceCache>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.rooms)) {
      return null;
    }

    const rooms: Room[] = [];
    const encrypted = new Set<string>();

    for (const item of parsed.rooms) {
      const clean = sanitizeRoom(item);
      if (!clean) {
        continue;
      }

      rooms.push(clean);
      if (clean.encrypted) {
        encrypted.add(clean.id);
      }
    }

    const messages: Record<string, Message[]> = {};

    if (parsed.messages && typeof parsed.messages === "object") {
      for (const [rid, list] of Object.entries(parsed.messages)) {
        if (encrypted.has(rid) || !Array.isArray(list)) {
          continue;
        }

        const cleanList = list
          .map((item) => sanitizeMessage(item, rid))
          .filter((item): item is Message => item !== null)
          .slice(-MAX_MESSAGES_PER_ROOM);
        if (cleanList.length) {
          messages[rid] = cleanList;
        }
      }
    }

    const roomOrder = Array.isArray(parsed.roomOrder)
      ? parsed.roomOrder.filter((id): id is string => typeof id === "string" && !!messages[id])
      : Object.keys(messages);
    const checkpoints = Object.fromEntries(
      rooms.flatMap(({ id, encrypted }) => {
        const value = parsed.checkpoints?.[id];
        return !encrypted &&
          typeof value === "number" &&
          Number.isSafeInteger(value) &&
          value > 0 &&
          value <= 8.64e15
          ? [[id, value]]
          : [];
      }),
    );

    return {
      version: 1,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
      siteName:
        typeof parsed.siteName === "string" && parsed.siteName.trim()
          ? parsed.siteName.trim()
          : undefined,
      rooms,
      roomOrder,
      messages,
      checkpoints,
    };
  } catch {
    return null;
  }
}

const sanitizedRoomCache = new WeakMap<Room, Room | null>();

function sanitizeRoomCached(room: Room): Room | null {
  if (sanitizedRoomCache.has(room)) {
    return sanitizedRoomCache.get(room) ?? null;
  }

  const clean = sanitizeRoom(room);
  sanitizedRoomCache.set(room, clean);
  return clean;
}

export function buildWorkspaceCache(
  rooms: Room[],
  existing: WorkspaceCache | null,
  activeRoom?: { id: string; encrypted: boolean; messages: Message[]; checkpoint?: number },
  siteName?: string,
): WorkspaceCache {
  const safeRooms = rooms
    .map((r) => sanitizeRoomCached(r))
    .filter((r): r is Room => r !== null);
  const encrypted = new Set(safeRooms.filter((r) => r.encrypted).map((r) => r.id));
  const validRoomIds = new Set(safeRooms.map((r) => r.id));
  const messages: Record<string, Message[]> = {};
  const order: string[] = [];

  if (existing) {
    for (const rid of existing.roomOrder) {
      if (!validRoomIds.has(rid) || encrypted.has(rid)) {
        continue;
      }

      const list = existing.messages[rid]?.filter(
        (m) => m.rid === rid && !isEncryptedMessage(m),
      );

      if (list?.length) {
        messages[rid] = list.slice(-MAX_MESSAGES_PER_ROOM);
        order.push(rid);
      }
    }
  }

  if (
    activeRoom &&
    validRoomIds.has(activeRoom.id) &&
    !activeRoom.encrypted &&
    !encrypted.has(activeRoom.id)
  ) {
    const clean = activeRoom.messages
      .filter((m) => m.rid === activeRoom.id && !isEncryptedMessage(m))
      .slice(-MAX_MESSAGES_PER_ROOM);
    const idx = order.indexOf(activeRoom.id);

    if (clean.length) {
      messages[activeRoom.id] = clean;
      if (idx >= 0) {
        order.splice(idx, 1);
      }

      order.push(activeRoom.id);
    } else {
      delete messages[activeRoom.id];
      if (idx >= 0) {
        order.splice(idx, 1);
      }
    }
  }

  while (order.length > MAX_ROOMS_CACHED) {
    const oldest = order.shift();
    if (oldest) {
      delete messages[oldest];
    }
  }

  const cleanSiteName = (siteName ?? existing?.siteName ?? "").trim();
  const checkpoints = Object.fromEntries(
    safeRooms.flatMap(({ id, encrypted }) => {
      const value = id === activeRoom?.id ? activeRoom.checkpoint : existing?.checkpoints?.[id];
      return !encrypted && value ? [[id, value]] : [];
    }),
  );

  return {
    version: 1,
    savedAt: Date.now(),
    ...(cleanSiteName ? { siteName: cleanSiteName } : {}),
    rooms: safeRooms,
    roomOrder: order,
    messages,
    checkpoints,
  };
}

export function serializeWorkspaceCache(cache: WorkspaceCache): string {
  const copy: WorkspaceCache = {
    ...cache,
    roomOrder: [...cache.roomOrder],
    messages: { ...cache.messages },
  };

  let encoded = JSON.stringify(copy);

  while (encoded.length > MAX_WORKSPACE_BYTES && copy.roomOrder.length > 0) {
    const oldest = copy.roomOrder.shift();
    if (oldest) {
      delete copy.messages[oldest];
    }

    encoded = JSON.stringify(copy);
  }

  return encoded;
}

async function readIndex(): Promise<string[]> {
  const raw = await Storage.getItem(INDEX_KEY).catch(() => null);

  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

let cacheQueue: Promise<void> = Promise.resolve();
let globalEpoch = 0;
const workspaceEpochs = new Map<string, number>();
let cachedIndex: Set<string> | null = null;
const lastEncodedCache = new Map<string, string>();
const pendingSaves = new Map<
  string,
  {
    epoch: number;
    globalEpoch: number;
    cache: WorkspaceCache;
    changes: Map<string, Message>;
  }
>();

function enqueueCacheOp(fn: () => Promise<void>): Promise<void> {
  const run = cacheQueue.then(fn, fn);
  cacheQueue = run.catch(() => {});
  return run;
}

export async function loadWorkspaceCache(workspaceKey: string): Promise<WorkspaceCache | null> {
  await cacheQueue;
  const raw = await Storage.getItem(cacheKey(workspaceKey)).catch(() => null);

  return (
    parseWorkspaceCache(raw) ??
    parseWorkspaceCache((await recoverRooms(workspaceKey).catch(() => null)) ?? null)
  );
}

export async function saveWorkspaceCache(
  workspaceKey: string,
  cache: WorkspaceCache,
  changes: Message[] = [],
): Promise<void> {
  const epoch = workspaceEpochs.get(workspaceKey) ?? 0;
  const gEpoch = globalEpoch;
  const existing = pendingSaves.get(workspaceKey);

  if (existing && existing.epoch === epoch && existing.globalEpoch === gEpoch) {
    existing.cache = cache;

    for (let i = 0; i < changes.length; i++) {
      const m = changes[i];
      const key = m.rid + "\0" + m.id;
      const prior = existing.changes.get(key);
      if (!prior || prior.updated <= m.updated) {
        existing.changes.set(key, m);
      }
    }

    return cacheQueue;
  }

  const mergedChanges = new Map<string, Message>();

  for (let i = 0; i < changes.length; i++) {
    const m = changes[i];
    const key = m.rid + "\0" + m.id;
    const prior = mergedChanges.get(key);
    if (!prior || prior.updated <= m.updated) {
      mergedChanges.set(key, m);
    }
  }

  const job = { epoch, globalEpoch: gEpoch, cache, changes: mergedChanges };
  pendingSaves.set(workspaceKey, job);

  return enqueueCacheOp(async () => {
    if (pendingSaves.get(workspaceKey) === job) {
      pendingSaves.delete(workspaceKey);
    }

    const isStale = () =>
      globalEpoch !== job.globalEpoch || (workspaceEpochs.get(workspaceKey) ?? 0) !== job.epoch;

    if (isStale()) {
      return;
    }

    const sanitizedChanges = [...job.changes.values()].flatMap(
      (m) => sanitizeMessage(m, m.rid) ?? [],
    );

    await archive(workspaceKey, job.cache, sanitizedChanges).catch(() =>
      clearDatabase(workspaceKey).catch(() => {}),
    );

    if (isStale()) {
      return;
    }

    const encoded = serializeWorkspaceCache(job.cache);

    try {
      if (lastEncodedCache.get(workspaceKey) !== encoded) {
        await Storage.setItem(cacheKey(workspaceKey), encoded);
        if (!isStale()) {
          lastEncodedCache.set(workspaceKey, encoded);
        }
      }

      if (isStale()) {
        return;
      }

      if (!cachedIndex) {
        cachedIndex = new Set(await readIndex());
      }

      if (!isStale() && !cachedIndex.has(workspaceKey)) {
        cachedIndex.add(workspaceKey);
        await Storage.setItem(INDEX_KEY, JSON.stringify([...cachedIndex])).catch(() => {
          cachedIndex = null;
        });
      }
    } catch {
      lastEncodedCache.delete(workspaceKey);
      // Quota or storage error: keep the app running without crashing.
    }
  });
}

export async function clearWorkspaceCache(workspaceKey: string): Promise<boolean> {
  workspaceEpochs.set(workspaceKey, (workspaceEpochs.get(workspaceKey) ?? 0) + 1);
  pendingSaves.delete(workspaceKey);
  lastEncodedCache.delete(workspaceKey);
  return enqueueCacheOp(async () => {
    lastEncodedCache.delete(workspaceKey);
    await clearDatabase(workspaceKey);
    await Storage.removeItem(cacheKey(workspaceKey));
    const index = await readIndex();
    const filtered = index.filter((k) => k !== workspaceKey);
    cachedIndex = new Set(filtered);

    if (filtered.length !== index.length) {
      await Storage.setItem(INDEX_KEY, JSON.stringify(filtered)).catch(() => {
        cachedIndex = null;
      });
    }
  }).then(
    () => true,
    () => false,
  );
}

export async function clearAllCaches(): Promise<boolean> {
  globalEpoch++;
  pendingSaves.clear();
  lastEncodedCache.clear();
  cachedIndex = null;

  return enqueueCacheOp(async () => {
    lastEncodedCache.clear();
    cachedIndex = null;
    await clearDatabase();
    const keys = (await Storage.keys()).filter((key) => key.startsWith(CACHE_PREFIX));

    for (const key of keys) {
      await Storage.removeItem(key);
    }

    await Storage.removeItem(INDEX_KEY).catch(() => {});
  }).then(
    () => true,
    () => false,
  );
}

export function dropLocalMessages(key: string, rid: string, ids?: Set<string>) {
  const pending = pendingSaves.get(key);
  if (pending) {
    for (const [entryKey, msg] of pending.changes) {
      if (msg.rid === rid && (!ids || ids.has(msg.id))) {
        pending.changes.delete(entryKey);
      }
    }

    const existingList = pending.cache.messages[rid];

    if (!ids) {
      if (existingList) {
        const nextMessages = { ...pending.cache.messages };
        delete nextMessages[rid];
        const nextCheckpoints = pending.cache.checkpoints
          ? { ...pending.cache.checkpoints }
          : undefined;
        if (nextCheckpoints) {
          delete nextCheckpoints[rid];
        }

        pending.cache = {
          ...pending.cache,
          roomOrder: pending.cache.roomOrder.filter((id) => id !== rid),
          messages: nextMessages,
          checkpoints: nextCheckpoints,
        };
      }
    } else if (existingList?.length) {
      const filtered = existingList.filter((msg) => !ids.has(msg.id));

      if (filtered.length !== existingList.length) {
        const nextMessages = { ...pending.cache.messages };

        if (filtered.length) {
          nextMessages[rid] = filtered;
        } else {
          delete nextMessages[rid];
        }

        pending.cache = {
          ...pending.cache,
          roomOrder: filtered.length
            ? pending.cache.roomOrder
            : pending.cache.roomOrder.filter((id) => id !== rid),
          messages: nextMessages,
        };
      }
    }
  }

  return enqueueCacheOp(async () => {
    await forgetArchived(key, rid, ids).catch(() => clearDatabase(key).catch(() => {}));
  });
}

export async function offlineHistory(key: string, rid: string, filter: OfflineQuery) {
  await cacheQueue;
  const rows = await localPage(key, rid, filter).catch(() => undefined);

  if (!rows) {
    return;
  }

  const items = rows
    .map((r) => sanitizeMessage(r, rid))
    .filter((m): m is Message => !!m && m.rid === rid && m.systemType !== "rm");
  return { messages: items.slice(0, 40), hasMore: rows.length > 40 };
}
