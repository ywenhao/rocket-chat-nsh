import { batch, computed, signal } from "nsh";
import type { RichNodeJSON } from "nsh/base";
import { RoomActivity } from "./activity";
import { exportAccess, type ExportPermissions } from "./export";
import { messageDocument, messageSource } from "./richText";
import type { SavedSession } from "./sessions";
import { t } from "nsh/i18n";
import type { Notice } from "./language";
import {
  Client,
  combineBadges,
  decodeMessage,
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
  private readonly permissions = signal<ExportPermissions>();
  private permissionRequest = 0;
  readonly activity = new RoomActivity((rid, actions) => {
    this.connection?.publishActivity(rid, this.activityName(), actions);
  });

  private drafts = new Map<string, RichNodeJSON>();
  private quotes = new Map<string, Message>();
  private threadDrafts = new Map<string, string>();
  private localThreads = new Map<string, Message[]>();
  private threadRequest = 0;
  private threadListRequest = 0;
  private local = new Map<string, Message[]>();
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
    readonly client?: Client,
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
    if (!this.client) return { allowed: true, pdf: true };
    return exportAccess(this.me, room, this.permissions());
  }

  private async refreshPermissions() {
    if (!this.client) return;
    const request = ++this.permissionRequest;
    const next = await this.client.exportPermissions().catch(() => undefined);
    if (!this.disposed && request === this.permissionRequest) this.permissions.set(next);
  }

  // Local downloads never call rooms.export, so recheck membership and
  // permissions before creating a file from the loaded messages.
  async authorizeDownload(rid: string, pdf: boolean) {
    if (!this.client) return;
    const [me, rooms, permissions] = await Promise.all([
      this.client.me(),
      this.client.rooms(),
      this.client.exportPermissions(),
    ]);
    const room = rooms.find((item) => item.id === rid);
    const access = room && exportAccess(me, room, permissions);
    if (this.disposed || this.selected() !== rid || !access?.allowed || (pdf && !access.pdf)) {
      throw new RequestError(403, "error.forbidden");
    }
  }

  typing() {
    const room = this.room();
    if (this.disposed || !this.client || !room || room.readonly || room.encrypted || this.sending()) return;
    if (this.outgoing()) this.activity.typing(room.id);
    else this.activity.stopTyping();
  }

  private async loadAvatar(me: Identity, request: number) {
    if (!this.client) return;
    const image = await this.client.avatar(me).catch(() => "");
    if (!this.disposed && request === this.profileRequest) this.avatar.set(image);
  }

  avatarOf(username?: string) {
    if (!username || !this.client || this.disposed || this.status() === "expired") return "";
    if (username === this.me.profile.username) return this.avatar();
    const cached = this.avatars()[username];
    if (cached !== undefined) return cached;
    if (!this.avatarFetched.has(username)) {
      this.avatarFetched.add(username);
      const client = this.client;
      void client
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
    const creds = this.client?.credentials();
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
    if (!this.client || this.disposed) return;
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

  async changeStatus(change: { status: Presence } | { message: string }) {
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
    this.changingStatus.set(true);
    const version = ++this.statusVersion;
    try {
      if (this.client) await this.client.setStatus(change);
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

  private static async connect(client: Client, me: Identity, initialRoomId?: string, hooks?: WorkspaceHooks) {
    // Activity echoes use the server's name policy, and the first history
    // page must respect the workspace's media preferences from the start.
    const [rooms, policy] = await Promise.all([
      client.rooms(),
      client.policy().catch(() => ({})), // Older servers may omit public settings.
    ]);
    const workspace = new Workspace(new URL(client.base).host, me, client);
    workspace.hooks = hooks;
    workspace.policy.set(policy);
    void workspace.refreshPermissions();
    if (me.avatarETag) void workspace.loadAvatar(me, workspace.profileRequest);
    workspace.rooms.set(rooms);
    let connectedBefore = false;
    workspace.connection = client.subscribe({
      status: (status) => {
        if (status === "reconnecting" || status === "expired") workspace.activity.leave();
        workspace.status.set(status);
        if (status === "expired") workspace.hooks?.onSessionChange?.();
      },
      activity: (args) => workspace.activity.receive(args, workspace.activityName()),
      authenticated: () => {
        // REST login can precede the socket becoming online. Resync after reconnects too.
        void workspace.refreshProfile().catch(() => {});
        if (connectedBefore) void workspace.refreshPermissions();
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

  static async open(address: string, user: string, password: string, hooks?: WorkspaceHooks) {
    const base = workspaceURL(address);
    const client = new Client(base);
    try {
      const me = await client.login(user.trim(), password);
      return await Workspace.connect(client, me, undefined, hooks);
    } catch (error) {
      void client.logout().catch(() => {});
      throw error;
    }
  }

  static async resume(saved: SavedSession, hooks?: WorkspaceHooks) {
    const client = Client.fromSession(workspaceURL(saved.base), saved.uid, saved.token);
    const me = await client.me();
    return await Workspace.connect(client, me, saved.roomId, hooks);
  }

  static example(rooms: Room[], messages: Message[]) {
    const workspace = new Workspace("", {
      id: "local",
      profile: { name: "", username: "", nickname: "", email: "", bio: "" },
      presence: "online",
      statusText: "",
      get name() {
        return t("sample.me");
      },
    });
    workspace.rooms.set(rooms);
    workspace.status.set("demo");
    for (const room of rooms)
      workspace.local.set(
        room.id,
        messages.filter((m) => m.rid === room.id),
      );
    workspace.select(rooms[0].id);
    return workspace;
  }

  room() {
    return this.rooms().find((r) => r.id === this.selected());
  }
  get name() {
    return this.host || t("status.demo");
  }
  get key() {
    return (this.client?.base ?? "local") + "|" + this.me.id;
  }
  unread() {
    return combineBadges(this.rooms().map((r) => r.unread || (r.alert ? "dot" : 0)));
  }

  async markRead() {
    const room = this.room();
    if (
      !room ||
      !this.client ||
      this.disposed ||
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
    if (!this.client) this.local.set(id, this.items());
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
    batch(() => {
      this.error.set(null);
      this.selected.set(id);
      this.loading.set(false);
      this.sending.set(this.pending.has(id));
      this.previous.set("");
      this.items.set(this.local.get(id) || []);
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
    if (!this.client && (room.unread || room.alert)) this.patchRoom(id, { unread: 0, alert: false });
    this.hooks?.onSessionChange?.();
    void this.load();
  }

  async refreshRooms() {
    if (!this.client || this.disposed) return;
    const request = ++this.roomRequest;
    try {
      const rooms = await this.client.rooms();
      if (request !== this.roomRequest || this.disposed) return;
      const previous = this.room();
      this.rooms.set(rooms);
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
    if (!room || !this.client || room.encrypted || this.disposed) return;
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
      await this.client?.favorite(room.id, !room.favorite);
      this.patchRoom(room.id, { favorite: !room.favorite });
    } catch (e) {
      this.error.set(reason(e));
    }
  }

  async createDirect(usernames: string[]) {
    if (!this.client || this.disposed) return "";
    const id = await this.client.createDirect(usernames);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async createChannel(name: string, options: { private: boolean; readOnly?: boolean; members?: string[] }) {
    if (!this.client || this.disposed) return "";
    const id = await this.client.createChannel(name, options);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async joinChannel(roomId: string, joinCode?: string) {
    if (!this.client || this.disposed) return "";
    const id = await this.client.joinChannel(roomId, joinCode);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async leaveRoom(room: Room) {
    if (!this.client || this.disposed) return false;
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
    if (message.uid !== this.me.id || this.sending() || this.file() || message.rid !== this.selected())
      return;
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
    if (!this.client) {
      this.threadList.set(this.items().filter((m) => (m.tcount ?? 0) > 0));
      return;
    }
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
      this.threadItems.set(this.localThreads.get(root.id) ?? []);
      this.threadLoading.set(!!this.client);
    });
    if (!this.client) return;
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
    if (
      this.disposed ||
      !room ||
      !text ||
      this.threadSending() ||
      room.encrypted ||
      room.readonly ||
      this.status() === "expired"
    ) {
      return false;
    }
    const rid = room.id;
    const tmid = root.id;
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    this.threadSending.set(true);
    this.error.set(null);
    try {
      let message: Message;
      if (this.client) {
        message = await this.client.send(rid, id, text, { tmid, tshow: alsoSend });
      } else {
        const now = Date.now();
        message = decodeMessage({
          _id: id,
          rid,
          tmid,
          tshow: alsoSend || undefined,
          msg: text,
          ts: now,
          _updatedAt: now,
          u: { _id: this.me.id, name: this.me.name, username: this.me.profile.username },
        });
      }
      if (this.disposed || this.selected() !== rid) return false;
      this.threadDrafts.delete(tmid);
      if (this.activeThread()?.id === tmid) {
        const nextReplies = mergeMessages(this.threadItems(), [message], rid);
        this.threadItems.set(nextReplies);
        if (!this.client) this.localThreads.set(tmid, nextReplies);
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
      if (this.client) {
        if (following) await this.client.unfollowMessage(root.id);
        else await this.client.followMessage(root.id);
      }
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
    if (message.uid !== this.me.id || this.selected() !== message.rid) return;
    try {
      await this.client?.remove(message.rid, message.id);
      if (this.selected() !== message.rid) return;
      if (this.editing()?.id === message.id) this.cancelEdit();
      this.removed.add(message.id);
      this.items.update((list) => list.filter((m) => m.id !== message.id));
      if (!this.client) this.local.set(message.rid, this.items());
    } catch (e) {
      this.error.set(reason(e));
    }
  }

  async send() {
    const room = this.room();
    const draft = this.draft();
    const text = this.outgoing();
    const file = this.file();
    if (
      this.disposed ||
      (!text && !file) ||
      !room ||
      this.sending() ||
      room.encrypted ||
      room.readonly ||
      this.status() === "expired"
    )
      return;
    const rid = room.id;
    const editing = this.editing();
    const quoted = editing ? null : this.quoting();
    const wireText =
      quoted && this.client ? `[ ](${quoteLink(this.client.base, room, quoted.id)}) ${text}` : text;
    const id = editing?.id || crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    this.activity.stopTyping();
    this.pending.add(rid);
    this.sending.set(true);
    this.error.set(null);
    try {
      let message: Message;
      if (this.client) {
        if (file) {
          this.activity.startUpload(rid);
          message = await this.client.upload(rid, file, wireText);
        } else if (editing) message = await this.client.edit(rid, id, text);
        else message = await this.client.send(rid, id, wireText);
      } else {
        const now = Date.now();
        message = decodeMessage({
          _id: id,
          rid,
          msg: text,
          ts: editing?.time ?? now,
          _updatedAt: now,
          editedAt: editing ? now : undefined,
          u: { _id: this.me.id },
          attachments: quoted
            ? [
                {
                  author_name: quoted.author || this.me.name,
                  message_link: "?msg=" + quoted.id,
                  text: quoted.text,
                },
              ]
            : undefined,
        });
      }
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
    this.avatarFetched.clear();
    this.avatarOrder.length = 0;
    this.avatars.set({});
    this.activity.close();
    this.connection?.stop();
  }
}
