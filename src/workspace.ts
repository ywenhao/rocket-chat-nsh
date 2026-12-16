import { batch, computed, signal } from "nsh";
import type { RichNodeJSON } from "nsh/base";
import { RoomActivity } from "./activity";
import { exportAccess, type ExportPermissions } from "./export";
import { messageDocument, messageSource } from "./richText";
import { t } from "nsh/i18n";
import type { Notice } from "./language";
import {
  Client,
  combineBadges,
  decodeMessage,
  mergeMessages,
  reason,
  RequestError,
  workspaceURL,
  type AccountPolicy,
  type Identity,
  type LiveConnection,
  type Message,
  type Presence,
  type Room,
  type Status,
} from "./protocol";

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
  readonly sending = signal(false);
  readonly file = signal<File | null>(null);
  private readonly permissions = signal<ExportPermissions>();
  private permissionRequest = 0;
  readonly activity = new RoomActivity((rid, actions) => {
    this.connection?.publishActivity(rid, this.activityName(), actions);
  });

  private drafts = new Map<string, RichNodeJSON>();
  private local = new Map<string, Message[]>();
  private connection?: LiveConnection;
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

  static async open(address: string, user: string, password: string) {
    const base = workspaceURL(address);
    const client = new Client(base);
    try {
      const me = await client.login(user.trim(), password);
      // Activity echoes use the server's name policy, and the first history
      // page must respect the workspace's media preferences from the start.
      const [rooms, policy] = await Promise.all([
        client.rooms(),
        client.policy().catch(() => ({})), // Older servers may omit public settings.
      ]);
      const workspace = new Workspace(new URL(base).host, me, client);
      workspace.policy.set(policy);
      void workspace.refreshPermissions();
      if (me.avatarETag) void workspace.loadAvatar(me, workspace.profileRequest);
      workspace.rooms.set(rooms);
      let connectedBefore = false;
      workspace.connection = client.subscribe({
        status: (status) => {
          if (status === "reconnecting" || status === "expired") workspace.activity.leave();
          workspace.status.set(status);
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
        ready: () => void workspace.load(),
        refreshRooms: () => {
          clearTimeout(workspace.refreshTimer);
          workspace.refreshTimer = setTimeout(() => void workspace.refreshRooms(), 500);
        },
      });
      workspace.select(rooms[0]?.id ?? "");
      return workspace;
    } catch (error) {
      void client.logout().catch(() => {});
      throw error;
    }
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
    if (!this.client) this.local.set(id, this.items());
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
    this.generation++;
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
    });
    const room = this.room();
    this.connection?.select(room && !room.encrypted ? id : "");
    if (!room || room.encrypted) return;
    if (!this.client && (room.unread || room.alert)) this.patchRoom(id, { unread: 0, alert: false });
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
    this.editing.set(message);
    this.replaceDraft(messageDocument(message.text));
  }

  cancelEdit() {
    if (!this.editing()) return;
    this.editing.set(null);
    this.replaceDraft(this.drafts.get(this.selected()) ?? null);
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
          message = await this.client.upload(rid, file, text);
        } else if (editing) message = await this.client.edit(rid, id, text);
        else message = await this.client.send(rid, id, text);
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
        });
      }
      if (this.disposed) return;
      if (rid === this.selected()) {
        this.receive([message]);
        if (file && file === this.file()) this.file.set(null);
        if (editing) this.cancelEdit();
        else if (this.draft() === draft) this.replaceDraft(null);
      }
      if (!editing && this.drafts.get(rid) === draft) this.drafts.delete(rid);
    } catch (e) {
      if (
        rid === this.selected() &&
        this.items().some((m) => m.id === id && m.uid === this.me.id && m.text === text)
      ) {
        if (editing) this.cancelEdit();
        else if (this.draft() === draft) this.replaceDraft(null);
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
    this.activity.close();
    this.connection?.stop();
  }
}
