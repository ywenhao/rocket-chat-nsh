import { batch, computed, signal } from "nsh";
import type { RichNodeJSON } from "nsh/base";
import { RoomActivity } from "./activity";
import {
  buildWorkspaceCache,
  clearWorkspaceCache,
  loadWorkspaceCache,
  saveWorkspaceCache,
  type WorkspaceCache,
} from "./cache";
import { exportAccess } from "./export";
import {
  canDeleteMessage,
  canEditMessage,
  canPinMessage,
  canPostInRoom,
  canStarMessage,
  type WorkspacePermissions,
} from "./permissions";
import { toggleReactionMap } from "./reactions";
import { messageDocument, messageSource } from "./richText";
import type { SavedSession } from "./sessions";
import type { Notice } from "./language";
import {
  Client,
  combineBadges,
  mergeMessages,
  quoteLink,
  reason,
  RequestError,
  workspaceURL,
  type AccountPolicy,
  type Identity,
  type IncomingNotification,
  type LiveConnection,
  type Message,
  type Presence,
  type Room,
  type Status,
} from "./protocol";

export interface WorkspaceHooks {
  onNotification?: (workspace: Workspace, notification: IncomingNotification) => void;
  onSessionChange?: () => void;
  onManualStatusChange?: (workspace: Workspace) => void;
}

export class Workspace {
  readonly rooms = signal<Room[]>([]);
  readonly selected = signal("");
  readonly items = signal<Message[]>([]);
  readonly status = signal<Status>("connecting");
  readonly policy = signal<AccountPolicy>({});
  readonly avatar = signal("");
  readonly presence = signal<Presence>("online");
  readonly statusText = signal("");
  readonly changingStatus = signal(false);
  readonly statusError = signal<Notice | null>(null);
  private readonly identity;
  private profileRequest = 0;
  private statusVersion = 0;
  readonly loading = signal(false);
  readonly error = signal<Notice | null>(null);
  readonly previous = signal("");
  readonly draft = signal<RichNodeJSON | null>(null);
  readonly outgoing = computed(() => messageSource(this.draft()));
  readonly composerVersion = signal(0);
  readonly editing = signal<Message | null>(null);
  readonly quoting = signal<Message | null>(null);
  readonly sending = signal(false);
  readonly file = signal<File | null>(null);
  readonly activeThread = signal<Message | null>(null);
  readonly threadItems = signal<Message[]>([]);
  readonly threadLoading = signal(false);
  readonly threadSending = signal(false);
  readonly threadList = signal<Message[]>([]);
  readonly threadListLoading = signal(false);
  readonly unreadMark = signal<{ count: number; since: number } | null>(null);
  readonly cachedOffline = signal(false);
  private readonly permissions = signal<WorkspacePermissions>();
  private permissionRequest = 0;
  private cache: WorkspaceCache | null = null;
  private cacheTimer?: number;
  readonly activity = new RoomActivity((rid, actions) => {
    this.connection?.publishActivity(rid, this.activityName(), actions);
  });

  private drafts = new Map<string, RichNodeJSON>();
  private quotes = new Map<string, Message>();
  private threadDrafts = new Map<string, string>();
  private threadRequest = 0;
  private threadListRequest = 0;
  private readonly avatars = signal<Record<string, string>>({});
  private readonly avatarFetched = new Set<string>();
  private readonly avatarOrder: string[] = [];
  private connection?: LiveConnection;
  private hooks?: WorkspaceHooks;
  private generation = 0;
  private roomRequest = 0;
  private refreshTimer?: number;
  private reading = new Set<string>();
  private disposed = false;
  private pending = new Set<string>();
  private lastHistory = 0;
  private removed = new Set<string>();

  constructor(
    private readonly host: string,
    me: Identity,
    readonly client: Client,
  ) {
    this.identity = signal(me);
    this.presence.set(me.presence);
    this.statusText.set(me.statusText);
  }

  get me() {
    return this.identity();
  }

  private activityName() {
    return this.policy().useRealName ? this.me.profile.name : this.me.profile.username;
  }

  exportAccess() {
    const room = this.room();
    if (!room || this.disposed || this.status() === "expired") return { allowed: false, pdf: false };
    return exportAccess(this.me, room, this.permissions());
  }

  canPost() {
    if (this.disposed || this.status() === "expired") return false;
    return canPostInRoom(this.me, this.room(), this.permissions());
  }

  canEdit(message: Message) {
    if (this.disposed || this.status() === "expired" || message.rid !== this.selected()) return false;
    return canEditMessage(this.me, this.room(), message, this.policy(), this.permissions());
  }

  canDelete(message: Message) {
    if (this.disposed || this.status() === "expired" || message.rid !== this.selected()) return false;
    return canDeleteMessage(this.me, this.room(), message, this.policy(), this.permissions());
  }

  canPin(message: Message) {
    if (this.disposed || this.status() === "expired" || message.rid !== this.selected()) return false;
    return canPinMessage(this.me, this.room(), message, this.policy(), this.permissions());
  }

  canStar(message: Message) {
    if (this.disposed || this.status() === "expired") return false;
    return canStarMessage(this.room(), message, this.policy());
  }

  isStarred(message: Message) {
    return !!message.starredIds?.includes(this.me.id);
  }

  firstUnreadId(): string | null {
    const mark = this.unreadMark();
    if (!mark || mark.count <= 0) return null;
    const list = this.items();
    if (!list.length) return null;
    if (mark.since > 0) {
      const byTime = list.find((m) => m.time > mark.since && m.uid !== this.me.id);
      if (byTime) return byTime.id;
    }
    const index = Math.max(0, list.length - mark.count);
    return list[index]?.id ?? null;
  }

  dismissUnread() {
    this.unreadMark.set(null);
  }

  private scheduleCacheSave() {
    if (this.disposed) return;
    clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => {
      if (this.disposed) return;
      const room = this.room();
      const next = buildWorkspaceCache(
        this.rooms(),
        this.cache,
        room ? { id: room.id, encrypted: room.encrypted, messages: this.items() } : undefined,
      );
      this.cache = next;
      void saveWorkspaceCache(this.key, next);
    }, 300);
  }

  private async refreshPermissions() {
    const request = ++this.permissionRequest;
    const next = await this.client.workspacePermissions().catch(() => undefined);
    if (!this.disposed && request === this.permissionRequest) this.permissions.set(next);
  }

  // Local downloads never call rooms.export, so recheck membership and
  // permissions before creating a file from the loaded messages.
  async authorizeDownload(rid: string, pdf: boolean) {
    const [me, rooms, permissions] = await Promise.all([
      this.client.me(),
      this.client.rooms(),
      this.client.workspacePermissions(),
    ]);
    const room = rooms.find((item) => item.id === rid);
    const access = room && exportAccess(me, room, permissions);
    if (this.disposed || this.selected() !== rid || !access?.allowed || (pdf && !access.pdf)) {
      throw new RequestError(403, "error.forbidden");
    }
  }

  typing() {
    const room = this.room();
    if (this.disposed || !room || !this.canPost() || this.sending()) return;
    if (this.outgoing()) this.activity.typing(room.id);
    else this.activity.stopTyping();
  }

  private async loadAvatar(me: Identity, request: number) {
    const image = await this.client.avatar(me).catch(() => "");
    if (!this.disposed && request === this.profileRequest) this.avatar.set(image);
  }

  avatarOf(username?: string) {
    if (!username || this.disposed || this.status() === "expired") return "";
    if (username === this.me.profile.username) return this.avatar();
    const cached = this.avatars()[username];
    if (cached !== undefined) return cached;
    if (!this.avatarFetched.has(username)) {
      this.avatarFetched.add(username);
      void this.client
        .avatarFor(username)
        .catch(() => "")
        .then((image) => {
          if (this.disposed || !this.avatarFetched.has(username)) return;
          this.storeAvatar(username, image);
        });
    }
    return "";
  }

  private storeAvatar(username: string, image: string) {
    const index = this.avatarOrder.indexOf(username);
    if (index >= 0) this.avatarOrder.splice(index, 1);
    this.avatarOrder.push(username);
    const evicted: string[] = [];
    while (this.avatarOrder.length > 200) {
      const oldest = this.avatarOrder.shift();
      if (oldest) {
        this.avatarFetched.delete(oldest);
        evicted.push(oldest);
      }
    }
    this.avatars.update((map) => {
      const next = { ...map, [username]: image };
      for (const key of evicted) delete next[key];
      return next;
    });
  }

  invalidateAvatar(username: string) {
    if (!username || this.disposed) return;
    if (username === this.me.profile.username) {
      void this.refreshProfile(true).catch(() => {});
      return;
    }
    this.avatarFetched.delete(username);
    const index = this.avatarOrder.indexOf(username);
    if (index >= 0) this.avatarOrder.splice(index, 1);
    this.avatars.update((map) => {
      if (!(username in map)) return map;
      const next = { ...map };
      delete next[username];
      return next;
    });
  }

  sessionRecord(): SavedSession | null {
    const creds = this.client.credentials();
    if (!creds || this.disposed || this.status() === "expired") return null;
    return {
      base: creds.base,
      uid: creds.uid,
      token: creds.token,
      username: this.me.profile.username,
      name: this.me.name,
      roomId: this.selected() || undefined,
    };
  }

  attachHooks(hooks: WorkspaceHooks) {
    this.hooks = hooks;
  }

  async refreshProfile(avatarChanged = false) {
    if (this.disposed) return;
    const request = ++this.profileRequest;
    const version = this.statusVersion;
    const me = await this.client.me();
    if (this.disposed || request !== this.profileRequest) return;
    const reload =
      avatarChanged ||
      me.avatarETag !== this.me.avatarETag ||
      (!!me.avatarETag && (!this.avatar() || me.profile.username !== this.me.profile.username));
    batch(() => {
      this.identity.set(me);
      if (version === this.statusVersion && !this.changingStatus()) {
        this.presence.set(me.presence);
        this.statusText.set(me.statusText);
      }
      if (reload) this.avatar.set("");
    });
    if (reload && (me.avatarETag || avatarChanged)) void this.loadAvatar(me, request);
  }

  canSetStatus(status: Presence) {
    return (
      !this.disposed &&
      !this.changingStatus() &&
      this.status() !== "expired" &&
      (status !== "offline" || this.policy().AllowInvisibleStatusOption !== false)
    );
  }

  async changeStatus(change: { status: Presence } | { message: string }, automatic = false) {
    if (this.disposed || this.changingStatus() || this.status() === "expired") return false;
    this.statusError.set(null);
    if (
      "status" in change
        ? !this.canSetStatus(change.status)
        : this.policy().AllowUserStatusMessageChange === false
    ) {
      this.statusError.set({ key: "error.forbidden" });
      return false;
    }
    if (!automatic && "status" in change) this.hooks?.onManualStatusChange?.(this);
    this.changingStatus.set(true);
    const version = ++this.statusVersion;
    try {
      await this.client.setStatus(change);
      if (this.disposed) return false;
      // A newer presence event from the server wins over a delayed HTTP acknowledgement.
      if (this.statusVersion !== version) return true;
      if ("status" in change) {
        this.presence.set(change.status);
        if (change.status === "online") this.statusText.set("");
      } else this.statusText.set(change.message);
      return true;
    } catch (e) {
      if (!this.disposed) this.statusError.set(reason(e));
      return false;
    } finally {
      ++this.statusVersion;
      this.changingStatus.set(false);
    }
  }

  private static async connect(
    client: Client,
    me: Identity,
    initialRoomId?: string,
    hooks?: WorkspaceHooks,
    offlineCache?: WorkspaceCache,
  ) {
    const workspace = new Workspace(new URL(client.base).host, me, client);
    workspace.hooks = hooks;
    const cached = offlineCache ?? (await loadWorkspaceCache(workspace.key).catch(() => null));
    workspace.cache = cached;
    let rooms: Room[];
    let policy: AccountPolicy = {};
    if (offlineCache) {
      rooms = offlineCache.rooms;
      workspace.cachedOffline.set(true);
    } else {
      const [fetchedRooms, fetchedPolicy] = await Promise.all([
        client.rooms(),
        client.policy().catch(() => ({})), // Older servers may omit public settings.
      ]);
      rooms = fetchedRooms;
      policy = fetchedPolicy;
    }
    workspace.policy.set(policy);
    if (!offlineCache) void workspace.refreshPermissions();
    if (!offlineCache && me.avatarETag) void workspace.loadAvatar(me, workspace.profileRequest);
    workspace.rooms.set(rooms);
    if (!offlineCache) workspace.scheduleCacheSave();
    let connectedBefore = false;
    workspace.connection = client.subscribe({
      status: (status) => {
        if (status === "reconnecting" || status === "expired") workspace.activity.leave();
        workspace.status.set(status);
        if (status === "connected" && workspace.cachedOffline()) {
          workspace.cachedOffline.set(false);
          void workspace.refresh();
        }
        if (status === "expired") {
          void clearWorkspaceCache(workspace.key);
          workspace.hooks?.onSessionChange?.();
        }
      },
      activity: (args) => workspace.activity.receive(args, workspace.activityName()),
      authenticated: () => {
        // REST login can precede the socket becoming online. Resync after reconnects too.
        void workspace.refreshProfile().catch(() => {});
        if (connectedBefore || workspace.cachedOffline()) {
          workspace.cachedOffline.set(false);
          void workspace.refreshPermissions();
          void workspace.client
            .policy()
            .then((next) => {
              if (!workspace.disposed) workspace.policy.set(next);
            })
            .catch(() => {});
          void workspace.refreshRooms();
        }
        connectedBefore = true;
      },
      presence: (status, text) => {
        if (workspace.disposed) return;
        ++workspace.statusVersion;
        batch(() => {
          if (status) workspace.presence.set(status);
          if (text !== undefined) workspace.statusText.set(text);
        });
      },
      message: (m) => {
        if (workspace.room()?.encrypted || workspace.removed.has(m.id)) return;
        workspace.receive([m]);
      },
      deletedMessage: (id) => {
        if (workspace.disposed || !id) return;
        workspace.removed.add(id);
        if (workspace.editing()?.id === id) workspace.cancelEdit();
        workspace.items.update((list) => list.filter((m) => m.id !== id));
        workspace.threadItems.update((list) => list.filter((m) => m.id !== id));
        workspace.scheduleCacheSave();
      },
      threadMessage: (m) => {
        if (workspace.room()?.encrypted || workspace.removed.has(m.id)) return;
        workspace.receiveThreadReply(m);
      },
      notification: (item) => {
        if (!workspace.disposed) workspace.hooks?.onNotification?.(workspace, item);
      },
      avatarUpdated: (username) => workspace.invalidateAvatar(username),
      ready: () => void workspace.load(),
      refreshRooms: () => {
        clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = setTimeout(() => void workspace.refreshRooms(), 500);
      },
    });
    const preferred = initialRoomId && rooms.some((r) => r.id === initialRoomId) ? initialRoomId : "";
    workspace.select(preferred || rooms[0]?.id || "");
    return workspace;
  }

  static async open(address: string, user: string, password: string, code?: string, hooks?: WorkspaceHooks) {
    const base = workspaceURL(address);
    const client = new Client(base);
    try {
      const me = await client.login(user.trim(), password, code);
      return await Workspace.connect(client, me, undefined, hooks);
    } catch (error) {
      void client.logout().catch(() => {});
      throw error;
    }
  }

  static async resume(saved: SavedSession, hooks?: WorkspaceHooks) {
    const base = workspaceURL(saved.base);
    const client = Client.fromSession(base, saved.uid, saved.token);
    try {
      const me = await client.me();
      return await Workspace.connect(client, me, saved.roomId, hooks);
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) {
        void clearWorkspaceCache(base + "|" + saved.uid);
        throw error;
      }
      // If the workspace is temporarily unreachable, open from local offline cache when available.
      const cached = await loadWorkspaceCache(base + "|" + saved.uid).catch(() => null);
      if (cached && cached.rooms.length > 0) {
        const offlineMe: Identity = {
          id: saved.uid,
          name: saved.name || saved.username || saved.uid,
          profile: {
            name: saved.name || saved.username || "",
            username: saved.username || "",
            nickname: "",
            email: "",
            bio: "",
          },
          presence: "offline",
          statusText: "",
        };
        return await Workspace.connect(client, offlineMe, saved.roomId, hooks, cached);
      }
      throw error;
    }
  }

  room() {
    return this.rooms().find((r) => r.id === this.selected());
  }
  get name() {
    return this.host;
  }
  get key() {
    return this.client.base + "|" + this.me.id;
  }
  unread() {
    return combineBadges(this.rooms().map((r) => r.unread || (r.alert ? "dot" : 0)));
  }

  async markRead() {
    const room = this.room();
    if (
      !room ||
      this.disposed ||
      this.cachedOffline() ||
      room.encrypted ||
      this.loading() ||
      this.error() ||
      (!room.unread && !room.alert) ||
      this.reading.has(room.id)
    )
      return;
    this.reading.add(room.id);
    try {
      await this.client.read(room.id);
      if (!this.disposed && this.room() === room) this.patchRoom(room.id, { unread: 0, alert: false });
    } catch (e) {
      if (!this.disposed && this.selected() === room.id) this.error.set(reason(e));
    } finally {
      this.reading.delete(room.id);
    }
  }

  private patchRoom(id: string, patch: Partial<Room>) {
    this.rooms.update((rooms) => rooms.map((room) => (room.id === id ? { ...room, ...patch } : room)));
  }

  private receive(messages: Message[]) {
    const id = this.selected();
    const accepted = messages.filter((m) => m.rid === id && !this.removed.has(m.id));
    if (!accepted.length) return;
    this.items.set(mergeMessages(this.items(), accepted, id));
    const currentThread = this.activeThread();
    if (currentThread) {
      const updatedRoot = accepted.find((m) => m.id === currentThread.id);
      if (updatedRoot) this.activeThread.set(updatedRoot);
    }
    this.scheduleCacheSave();
  }

  private receiveThreadReply(reply: Message) {
    if (!reply.tmid || reply.rid !== this.selected()) return;
    if (this.activeThread()?.id === reply.tmid) {
      this.threadItems.set(mergeMessages(this.threadItems(), [reply], reply.rid));
    }
  }

  select(id: string) {
    if (this.disposed || (id && !this.rooms().some((r) => r.id === id))) return;
    const old = this.selected();
    if (old === id) return;
    this.activity.leave();
    this.cancelEdit();
    const draft = this.draft();
    if (draft) this.drafts.set(old, draft);
    else this.drafts.delete(old);
    const quote = this.quoting();
    if (quote) this.quotes.set(old, quote);
    else this.quotes.delete(old);
    this.generation++;
    this.threadRequest++;
    this.threadListRequest++;
    this.removed.clear();
    this.lastHistory = 0;
    this.file.set(null);
    const targetRoom = this.rooms().find((r) => r.id === id);
    const cachedItems = targetRoom && !targetRoom.encrypted ? (this.cache?.messages[id] ?? []) : [];
    const unreadSnapshot =
      targetRoom && !targetRoom.encrypted && targetRoom.unread > 0
        ? { count: targetRoom.unread, since: targetRoom.lastSeen ?? 0 }
        : null;
    batch(() => {
      this.error.set(null);
      this.selected.set(id);
      this.loading.set(false);
      this.sending.set(this.pending.has(id));
      this.previous.set("");
      this.items.set(cachedItems);
      this.unreadMark.set(unreadSnapshot);
      this.draft.set(this.drafts.get(id) ?? null);
      this.quoting.set(this.quotes.get(id) ?? null);
      this.activeThread.set(null);
      this.threadItems.set([]);
      this.threadLoading.set(false);
      this.threadSending.set(false);
      this.threadList.set([]);
      this.threadListLoading.set(false);
    });
    const room = this.room();
    this.connection?.select(room && !room.encrypted ? id : "");
    if (!room || room.encrypted) return;
    this.hooks?.onSessionChange?.();
    if (!this.cachedOffline()) void this.load();
  }

  async refreshRooms() {
    if (this.disposed) return;
    const request = ++this.roomRequest;
    try {
      const rooms = await this.client.rooms();
      if (request !== this.roomRequest || this.disposed) return;
      const previous = this.room();
      this.rooms.set(rooms);
      this.scheduleCacheSave();
      const current = this.room();
      if (!current) this.select(rooms[0]?.id || "");
      else if (previous?.encrypted !== current.encrypted) {
        this.select("");
        this.select(current.id);
      }
    } catch (e) {
      if (request === this.roomRequest && !this.disposed) this.error.set(reason(e));
    }
  }

  async load(older = false) {
    const room = this.room();
    if (!room || room.encrypted || this.disposed) return;
    const cursor = older ? this.previous() : "";
    if (older && (!cursor || this.loading())) return;
    const generation = ++this.generation;
    this.loading.set(true);
    this.error.set(null);
    try {
      // The last completed fetch is the checkpoint. An already received live
      // event must not advance it past edits or deletions missed offline.
      const since = this.lastHistory;
      const result = await this.client.history(room.id, cursor);
      if (generation !== this.generation) return;
      const changes = !older && since ? await this.client.changes(room.id, since) : null;
      if (generation !== this.generation) return;
      if (changes?.deleted.length) {
        for (const id of changes.deleted) this.removed.add(id);
        this.items.update((items) => items.filter((m) => !this.removed.has(m.id)));
        if (this.removed.has(this.editing()?.id ?? "")) this.cancelEdit();
      }
      const incoming = result.messages.concat(changes?.updated || []);
      this.receive(incoming);
      if (!older) {
        for (const m of incoming) this.lastHistory = Math.max(this.lastHistory, m.updated);
      }
      if (older || !since) this.previous.set(result.previous);
    } catch (e) {
      if (generation === this.generation) this.error.set(reason(e));
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  async refresh() {
    this.error.set(null);
    void this.refreshPermissions();
    void this.refreshProfile().catch((e: unknown) => {
      if (!this.disposed) this.error.set(reason(e));
    });
    await this.refreshRooms();
    await this.load();
  }

  async favorite() {
    const room = this.room();
    if (!room) return;
    try {
      await this.client.favorite(room.id, !room.favorite);
      this.patchRoom(room.id, { favorite: !room.favorite });
    } catch (e) {
      this.error.set(reason(e));
    }
  }

  async createDirect(usernames: string[]) {
    if (this.disposed) return "";
    const id = await this.client.createDirect(usernames);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async createChannel(name: string, options: { private: boolean; readOnly?: boolean; members?: string[] }) {
    if (this.disposed) return "";
    const id = await this.client.createChannel(name, options);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async joinChannel(roomId: string, joinCode?: string) {
    if (this.disposed) return "";
    const id = await this.client.joinChannel(roomId, joinCode);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async leaveRoom(room: Room) {
    if (this.disposed) return false;
    try {
      await this.client.leaveRoom(room);
      if (this.disposed) return false;
      this.drafts.delete(room.id);
      const remaining = this.rooms().filter((r) => r.id !== room.id);
      this.rooms.set(remaining);
      if (this.selected() === room.id) this.select(remaining[0]?.id || "");
      void this.refreshRooms();
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e, room.name));
      return false;
    }
  }

  // A fresh editor also starts a fresh undo history after sending or editing.
  private replaceDraft(doc: RichNodeJSON | null) {
    batch(() => {
      this.draft.set(doc);
      this.composerVersion.update((v) => v + 1);
    });
  }

  edit(message: Message) {
    if (!this.canEdit(message) || this.sending() || this.file()) return;
    if (!this.editing()) {
      const original = this.draft();
      if (original) this.drafts.set(message.rid, original);
      else this.drafts.delete(message.rid);
    }
    this.quoting.set(null);
    this.editing.set(message);
    this.replaceDraft(messageDocument(message.text));
  }

  cancelEdit() {
    if (!this.editing()) return;
    this.editing.set(null);
    this.replaceDraft(this.drafts.get(this.selected()) ?? null);
  }

  quote(message: Message) {
    if (this.sending() || message.rid !== this.selected() || message.placeholder) return;
    if (this.editing()) this.cancelEdit();
    this.quoting.set(message);
    this.quotes.set(message.rid, message);
  }

  cancelQuote() {
    if (!this.quoting()) return;
    this.quoting.set(null);
    this.quotes.delete(this.selected());
  }

  threadDraft(tmid: string) {
    return this.threadDrafts.get(tmid) ?? "";
  }

  setThreadDraft(tmid: string, text: string) {
    if (text) this.threadDrafts.set(tmid, text);
    else this.threadDrafts.delete(tmid);
  }

  async loadThreadsList() {
    const room = this.room();
    if (!room || this.disposed || room.encrypted) return;
    const request = ++this.threadListRequest;
    const rid = room.id;
    this.threadListLoading.set(true);
    try {
      const list = await this.client.threadsList(rid);
      if (!this.disposed && request === this.threadListRequest && this.selected() === rid) {
        this.threadList.set(list);
      }
    } catch (e) {
      if (!this.disposed && request === this.threadListRequest && this.selected() === rid) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadListRequest) this.threadListLoading.set(false);
    }
  }

  async openThread(root: Message) {
    const room = this.room();
    if (!room || this.disposed || room.encrypted || root.rid !== room.id) return;
    const request = ++this.threadRequest;
    batch(() => {
      this.activeThread.set(root);
      this.threadItems.set([]);
      this.threadLoading.set(true);
    });
    try {
      const messages = await this.client.threadMessages(root.id);
      if (!this.disposed && request === this.threadRequest && this.activeThread()?.id === root.id) {
        this.threadItems.set(mergeMessages([], messages, room.id));
      }
    } catch (e) {
      if (!this.disposed && request === this.threadRequest && this.activeThread()?.id === root.id) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadRequest) this.threadLoading.set(false);
    }
  }

  closeThread() {
    this.threadRequest++;
    batch(() => {
      this.activeThread.set(null);
      this.threadItems.set([]);
      this.threadLoading.set(false);
    });
  }

  async sendThreadReply(root: Message, raw: string, alsoSend: boolean) {
    const room = this.room();
    const text = raw.trim();
    if (this.disposed || !room || !text || this.threadSending() || !this.canPost()) {
      return false;
    }
    const rid = room.id;
    const tmid = root.id;
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    this.threadSending.set(true);
    this.error.set(null);
    try {
      const message = await this.client.send(rid, id, text, { tmid, tshow: alsoSend });
      if (this.disposed || this.selected() !== rid) return false;
      this.threadDrafts.delete(tmid);
      if (this.activeThread()?.id === tmid) {
        this.threadItems.set(mergeMessages(this.threadItems(), [message], rid));
      }
      const nextCount = Math.max((root.tcount ?? 0) + 1, this.threadItems().length);
      const nextUsers = [...new Set([...(root.replies ?? []), this.me.id])];
      const updatedRoot: Message = {
        ...root,
        tcount: nextCount,
        tlm: message.time,
        replies: nextUsers,
        updated: Math.max(root.updated, message.time),
      };
      this.receive(alsoSend ? [updatedRoot, message] : [updatedRoot]);
      if (this.activeThread()?.id === tmid) this.activeThread.set(updatedRoot);
      this.threadList.update((list) => {
        const others = list.filter((item) => item.id !== tmid);
        return [updatedRoot, ...others];
      });
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e, room.name));
      return false;
    } finally {
      if (!this.disposed) this.threadSending.set(false);
    }
  }

  async toggleFollowThread(root: Message) {
    if (this.disposed || this.status() === "expired") return;
    const following = (root.replies ?? []).includes(this.me.id);
    try {
      if (following) await this.client.unfollowMessage(root.id);
      else await this.client.followMessage(root.id);
      if (this.disposed) return;
      const replies = following
        ? (root.replies ?? []).filter((id) => id !== this.me.id)
        : [...new Set([...(root.replies ?? []), this.me.id])];
      const updated: Message = { ...root, replies, updated: Math.max(root.updated, Date.now()) };
      this.receive([updated]);
      if (this.activeThread()?.id === root.id) this.activeThread.set(updated);
      this.threadList.update((list) => list.map((item) => (item.id === root.id ? updated : item)));
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
    }
  }

  async remove(message: Message) {
    if (!this.canDelete(message)) return;
    try {
      await this.client.remove(message.rid, message.id);
      if (this.selected() !== message.rid) return;
      if (this.editing()?.id === message.id) this.cancelEdit();
      this.removed.add(message.id);
      this.items.update((list) => list.filter((m) => m.id !== message.id));
      this.scheduleCacheSave();
    } catch (e) {
      this.error.set(reason(e));
    }
  }

  async react(message: Message, emoji: string) {
    if (this.disposed || this.status() === "expired" || this.room()?.encrypted || message.placeholder) return;
    const username = this.me.profile.username;
    if (!username) return;
    const { next, shouldReact } = toggleReactionMap(message.reactions, emoji, username);
    const optimistic: Message = {
      ...message,
      reactions: next,
      updated: Math.max(message.updated, Date.now()),
    };
    this.receive([optimistic]);
    try {
      await this.client.react(message.id, emoji, shouldReact);
    } catch (e) {
      if (!this.disposed) {
        this.receive([{ ...message, updated: Math.max(optimistic.updated + 1, Date.now()) }]);
        this.error.set(reason(e));
      }
    }
  }

  async togglePin(message: Message) {
    if (!this.canPin(message)) return false;
    const nextPinned = !message.pinned;
    try {
      await this.client.pin(message.id, nextPinned);
      if (this.disposed) return false;
      this.receive([
        {
          ...message,
          pinned: nextPinned,
          pinnedBy: nextPinned ? this.me.profile.username : undefined,
          updated: Math.max(message.updated, Date.now()),
        },
      ]);
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
      return false;
    }
  }

  async toggleStar(message: Message) {
    if (!this.canStar(message)) return false;
    const starred = this.isStarred(message);
    try {
      await this.client.star(message.id, !starred);
      if (this.disposed) return false;
      const ids = starred
        ? (message.starredIds ?? []).filter((id) => id !== this.me.id)
        : [...new Set([...(message.starredIds ?? []), this.me.id])];
      this.receive([
        {
          ...message,
          starredIds: ids.length ? ids : undefined,
          updated: Math.max(message.updated, Date.now()),
        },
      ]);
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
      return false;
    }
  }

  async forwardMessage(message: Message, targetRoomIds: string[]) {
    const sourceRoom = this.room();
    if (!sourceRoom || this.disposed || this.status() === "expired" || sourceRoom.encrypted) {
      return { sent: 0, failed: targetRoomIds.length };
    }
    const link = quoteLink(this.client.base, sourceRoom, message.id);
    const wireText = `[ ](${link})`;
    let sent = 0;
    let failed = 0;
    for (const rid of targetRoomIds) {
      const target = this.rooms().find((r) => r.id === rid);
      if (!target || target.encrypted || !canPostInRoom(this.me, target, this.permissions())) {
        failed++;
        continue;
      }
      const id = crypto.randomUUID().replace(/-/g, "").slice(0, 17);
      try {
        const created = await this.client.send(rid, id, wireText);
        if (!this.disposed && rid === this.selected()) this.receive([created]);
        sent++;
      } catch {
        failed++;
      }
    }
    return { sent, failed };
  }

  async markMessageUnread(message: Message) {
    if (this.disposed || this.status() === "expired" || message.uid === this.me.id) return false;
    try {
      await this.client.markUnread(message.id);
      if (this.disposed) return false;
      const list = this.items();
      const idx = list.findIndex((m) => m.id === message.id);
      const count = idx >= 0 ? list.length - idx : 1;
      this.unreadMark.set({ count, since: Math.max(0, message.time - 1) });
      this.patchRoom(message.rid, { unread: count, alert: true });
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
      return false;
    }
  }

  async openDirectWith(username: string) {
    if (!username || this.disposed) return "";
    const existing = this.rooms().find((r) => r.section === "direct" && r.username === username);
    if (existing) {
      this.select(existing.id);
      return existing.id;
    }
    return this.createDirect([username]);
  }

  async send() {
    const room = this.room();
    const draft = this.draft();
    const text = this.outgoing();
    const file = this.file();
    if (this.disposed || (!text && !file) || !room || this.sending() || !this.canPost()) return;
    const rid = room.id;
    const editing = this.editing();
    const quoted = editing ? null : this.quoting();
    const wireText = quoted ? `[ ](${quoteLink(this.client.base, room, quoted.id)}) ${text}` : text;
    const id = editing?.id || crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    this.activity.stopTyping();
    this.unreadMark.set(null);
    this.pending.add(rid);
    this.sending.set(true);
    this.error.set(null);
    try {
      let message: Message;
      if (file) {
        this.activity.startUpload(rid);
        message = await this.client.upload(rid, file, wireText);
      } else if (editing) message = await this.client.edit(rid, id, text);
      else message = await this.client.send(rid, id, wireText);
      if (this.disposed) return;
      if (rid === this.selected()) {
        this.receive([message]);
        if (file && file === this.file()) this.file.set(null);
        if (editing) this.cancelEdit();
        else {
          if (quoted && this.quoting()?.id === quoted.id) this.cancelQuote();
          if (this.draft() === draft) this.replaceDraft(null);
        }
      }
      if (!editing && this.drafts.get(rid) === draft) this.drafts.delete(rid);
      if (quoted && this.quotes.get(rid)?.id === quoted.id) this.quotes.delete(rid);
    } catch (e) {
      if (
        rid === this.selected() &&
        this.items().some((m) => m.id === id && m.uid === this.me.id && m.text === wireText)
      ) {
        if (editing) this.cancelEdit();
        else {
          if (quoted && this.quoting()?.id === quoted.id) this.cancelQuote();
          if (this.draft() === draft) this.replaceDraft(null);
        }
      } else {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (file) this.activity.finishUpload(rid);
      this.pending.delete(rid);
      if (this.selected() === rid) this.sending.set(false);
    }
  }

  close() {
    this.disposed = true;
    ++this.generation;
    clearTimeout(this.refreshTimer);
    clearTimeout(this.cacheTimer);
    this.avatarFetched.clear();
    this.avatarOrder.length = 0;
    this.avatars.set({});
    this.activity.close();
    this.connection?.stop();
  }
}
