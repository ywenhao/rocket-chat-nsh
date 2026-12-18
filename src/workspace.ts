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
import { clearWorkspaceDrafts, loadWorkspaceDrafts, saveWorkspaceDrafts } from "./drafts";
import { WorkspaceE2E, wrapRoomKeyForPublicKey } from "./e2e";
import { exportAccess } from "./export";
import { logEvent } from "./logger";
import {
  canDeleteMessage,
  canEditMessage,
  canPinMessage,
  canPostInRoom,
  canPruneMessages,
  canStarMessage,
  type WorkspacePermissions,
} from "./permissions";
import { clearQueuedMessages, loadQueuedMessages, saveQueuedMessages, type QueuedMessage } from "./queue";
import { reactionGlyph, toggleReactionMap } from "./reactions";
import { messageDocument, messageSource } from "./richText";
import type { ReadingPosition, SavedSession } from "./sessions";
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
  type CustomEmojiItem,
  type CustomStatusItem,
  type Identity,
  type IncomingNotification,
  type LiveConnection,
  type Message,
  type Presence,
  type Room,
  type SlashCommandItem,
  type Status,
  type UserProfileInfo,
} from "./protocol";

export interface WorkspaceHooks {
  onNotification?: (workspace: Workspace, notification: IncomingNotification) => void;
  onSessionChange?: () => void;
  onManualStatusChange?: (workspace: Workspace) => void;
}

export interface StagedAttachment {
  id: string;
  file: File;
  description: string;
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
  readonly serverVersion = signal("");
  readonly minimumDesktopVersion = signal<string | undefined>(undefined);
  readonly e2e: WorkspaceE2E;
  readonly roomKeyReady = signal(false);
  readonly commands = signal<SlashCommandItem[]>([]);
  readonly customEmojis = signal<CustomEmojiItem[]>([]);
  readonly customStatuses = signal<CustomStatusItem[]>([]);
  readonly outbox = signal<QueuedMessage[]>([]);
  readonly extraFiles = signal<StagedAttachment[]>([]);
  private commandsLoaded = false;
  private emojisLoaded = false;
  private reactionNamesFetched = new Map<string, string>();
  private reactionNamesPending = new Set<string>();
  private readonly knownNames = new Map<string, string>();
  private readonly userProfiles = new Map<string, { request: Promise<UserProfileInfo>; expiresAt: number }>();
  private serverMetaLoaded = false;
  private draftTimer?: number;
  private readonly identity;
  private profileRequest = 0;
  private statusVersion = 0;
  readonly loading = signal(false);
  readonly historyReady = signal(false);
  readonly error = signal<Notice | null>(null);
  readonly previous = signal("");
  readonly draft = signal<RichNodeJSON | null>(null);
  readonly outgoing = computed(() => messageSource(this.draft()));
  readonly composerVersion = signal(0);
  readonly editing = signal<Message | null>(null);
  readonly quoting = signal<Message | null>(null);
  readonly sending = signal(false);
  readonly file = signal<File | null>(null);
  readonly fileCaption = signal("");
  readonly siteName = signal("");
  readonly autoTranslateEnabled = signal(false);
  readonly historicalJump = signal(false);
  readonly threadTyping = signal<string[]>([]);
  readonly threadListHasMore = signal(false);
  private threadTypingTimers = new Map<string, number>();
  private threadTypingStop?: number;
  private lastThreadTypingAt = 0;
  private lastThreadTypingId = "";
  readonly activeThread = signal<Message | null>(null);
  readonly threadItems = signal<Message[]>([]);
  readonly threadLoading = signal(false);
  readonly threadHasMore = signal(false);
  readonly threadSending = signal(false);
  readonly threadList = signal<Message[]>([]);
  readonly threadListLoading = signal(false);
  readonly unreadMark = computed(() => {
    const room = this.room();
    return room && !room.encrypted && room.unread > 0
      ? { count: room.unread, since: room.lastSeen ?? 0 }
      : null;
  });
  readonly cachedOffline = signal(false);
  readonly permissions = signal<WorkspacePermissions>();
  readonly peerPresence = signal<Record<string, { status: Presence; statusText?: string }>>({});
  private readonly peerPresenceFetched = new Map<string, number>();
  private readonly peerIdToUsername = new Map<string, string>();
  readonly draftRoomIds = signal<Set<string>>(new Set());
  readonly roomRoles = signal<Record<string, string[]>>({});
  private readonly roomRolesCache = new Map<string, Record<string, string[]>>();
  private readonly roomRolesLoaded = new Set<string>();
  private permissionRequest = 0;
  private cache: WorkspaceCache | null = null;
  private cacheTimer?: number;
  readonly activity = new RoomActivity((rid, actions) => {
    this.connection?.publishActivity(rid, this.activityName(), actions);
  });

  private drafts = new Map<string, RichNodeJSON>();
  private quotes = new Map<string, Message>();
  private threadDrafts = new Map<string, { rid: string; text: string }>();
  private pendingThreads = new Set<string>();
  private flushingOutbox = false;
  private threadRequest = 0;
  private threadOffset = 0;
  private threadListRequest = 0;
  private readonly avatars = signal<Record<string, string>>({});
  private readonly avatarFetched = new Set<string>();
  private readonly avatarOrder: string[] = [];
  private connection?: LiveConnection;
  private hooks?: WorkspaceHooks;
  private generation = 0;
  private jumpRequest = 0;
  private roomRequest = 0;
  private refreshTimer?: number;
  private reading = new Map<string, Promise<void>>();
  private readingPositions = new Map<string, ReadingPosition>();
  private readingTimer?: number;
  // Keep an explicit unread flag while the user stays in that room.
  private manuallyUnreadRoomId = "";
  private disposed = false;
  private pending = new Set<string>();
  private lastHistory = 0;
  private removed = new Set<string>();

  constructor(
    private readonly host: string,
    me: Identity,
    readonly client: Client,
  ) {
    this.e2e = new WorkspaceE2E(host);
    this.identity = signal(me);
    this.presence.set(me.presence);
    this.statusText.set(me.statusText);
  }

  isAdmin() {
    return !!this.me.roles?.includes("admin");
  }

  isLivechatAgent() {
    return !!this.me.roles?.some((r) => r === "livechat-agent" || r === "livechat-manager" || r === "admin");
  }

  canEditRoom(room = this.room()) {
    if (!room || this.disposed || this.status() === "expired" || room.section === "direct") return false;
    return !!(
      this.me.roles?.includes("admin") ||
      room.roles?.includes("owner") ||
      room.roles?.includes("moderator")
    );
  }

  stageFile(file: File, description = "") {
    if (this.room()?.encrypted) return;
    if (!this.file()) {
      this.file.set(file);
      return;
    }
    this.extraFiles.update((list) => [...list, { id: crypto.randomUUID(), file, description }]);
  }

  removeStagedFile(id: string) {
    this.extraFiles.update((list) => list.filter((item) => item.id !== id));
  }

  updateStagedDescription(id: string, description: string) {
    this.extraFiles.update((list) => list.map((item) => (item.id === id ? { ...item, description } : item)));
  }

  private encryptedRoomIds() {
    return new Set(
      this.rooms()
        .filter((r) => r.encrypted)
        .map((r) => r.id),
    );
  }

  private scheduleDraftSave() {
    if (this.disposed || this.status() === "expired") return;
    this.syncDraftRoomIds();
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => void this.flushDrafts(), 350);
  }

  async flushDrafts() {
    clearTimeout(this.draftTimer);
    if (this.disposed || this.status() === "expired") return;
    const snapshot = new Map(this.drafts);
    const currentRid = this.selected();
    const currentDraft = this.draft();
    if (currentRid && !this.editing()) {
      if (currentDraft) snapshot.set(currentRid, currentDraft);
      else snapshot.delete(currentRid);
    }
    await saveWorkspaceDrafts(this.key, snapshot, this.threadDrafts, this.encryptedRoomIds());
  }

  async loadServerMeta() {
    if (this.serverMetaLoaded || this.disposed || this.cachedOffline()) return;
    const [info, pub] = await Promise.all([
      this.client.serverInfo().catch(() => null),
      this.client.publicSettings().catch(() => null),
    ]);
    if (this.disposed) return;
    if (info || pub) this.serverMetaLoaded = true;
    if (info) {
      this.serverVersion.set(info.version);
      this.minimumDesktopVersion.set(info.minimumDesktop);
    }
    if (pub) {
      if (pub.siteName) this.siteName.set(pub.siteName);
      this.autoTranslateEnabled.set(pub.autoTranslateEnabled);
    }
  }

  async loadCommands() {
    if (this.commandsLoaded || this.disposed || this.cachedOffline()) return;
    try {
      const list = await this.client.commandsList();
      if (!this.disposed) {
        this.commandsLoaded = true;
        if (list.length) this.commands.set(list);
      }
    } catch {
      // Allow retrying on subsequent opens after transient failure.
    }
  }

  async loadCustomEmojis() {
    if (this.emojisLoaded || this.disposed || this.cachedOffline()) return;
    try {
      const list = await this.client.customEmojis();
      if (!this.disposed) {
        this.emojisLoaded = true;
        if (list.length) this.customEmojis.set(list);
      }
    } catch {
      // Allow retrying on subsequent opens after transient failure.
    }
  }

  async loadCustomStatuses() {
    if (this.disposed || this.cachedOffline()) return;
    const list = await this.client.customStatuses().catch(() => []);
    if (!this.disposed) this.customStatuses.set(list);
  }

  async syncE2EState() {
    if (this.disposed || this.e2e.isReady()) return;
    const keys = await this.client.fetchE2EKeys().catch(() => null);
    if (!this.disposed) this.e2e.markHasServerKeys(!!keys);
  }

  async unlockE2E(passphrase: string) {
    const keys = await this.client.fetchE2EKeys();
    if (this.disposed || this.status() === "expired") return;
    if (!keys) throw new RequestError(0, "error.e2eNoKeys");
    await this.e2e.unlockWithKeys(this.me.id, keys.publicKey, keys.privateKey, passphrase);
    if (!this.e2e.isReady()) return;
    const room = this.room();
    if (room?.encrypted) {
      await this.ensureRoomE2EKey(room);
      if (this.selected() === room.id && this.e2e.hasRoomKey(room.id)) {
        this.connection?.select(room.id);
        await this.load();
      }
    }
  }

  async initializeE2E(passphrase: string) {
    const prepared = await this.e2e.prepareNewKeys(this.me.id, passphrase);
    await this.client.setE2EKeys(prepared.publicKey, prepared.privateKey);
    if (this.disposed) return;
    prepared.commit();
    const room = this.room();
    if (room?.encrypted) {
      await this.ensureRoomE2EKey(room);
      if (!this.disposed && this.selected() === room.id && this.e2e.hasRoomKey(room.id)) {
        this.connection?.select(room.id);
        await this.load();
      }
    }
  }

  async resetE2E() {
    await this.client.resetOwnE2EKey();
    this.lockE2E();
    this.e2e.markHasServerKeys(false);
  }

  lockE2E() {
    this.e2e.lock();
    this.roomKeyReady.set(false);
    for (const room of this.rooms()) {
      if (room.encrypted) this.quotes.delete(room.id);
    }
    const room = this.room();
    if (room?.encrypted) {
      ++this.generation;
      ++this.jumpRequest;
      ++this.threadListRequest;
      this.loading.set(false);
      this.historyReady.set(false);
      this.threadListLoading.set(false);
      this.historicalJump.set(false);
      this.cancelQuote();
      this.closeThread();
      this.threadList.set([]);
      this.items.set([]);
      this.connection?.select("");
    }
  }

  async ensureRoomE2EKey(room: Room): Promise<boolean> {
    const setReady = (val: boolean) => {
      if (!this.disposed && this.selected() === room.id) this.roomKeyReady.set(val);
    };
    if (!room.encrypted) {
      setReady(false);
      return false;
    }
    if (!this.e2e.isReady()) {
      setReady(false);
      return false;
    }
    if (this.e2e.hasRoomKey(room.id, room.e2eKeyId)) {
      setReady(true);
      return true;
    }
    let keyStr = room.e2eKey;
    if (!keyStr && room.suggestedE2EKey) {
      await this.client.acceptSuggestedGroupKey(room.id).catch(() => {});
      if (this.disposed) return false;
      keyStr = room.suggestedE2EKey;
    }
    if (keyStr) {
      const ok = await this.e2e.importRoomKey(room.id, keyStr, room.oldRoomKeys);
      setReady(ok);
      if (ok) void this.shareRoomKeyWithMissingMembers(room.id);
      return ok;
    }
    if (!room.e2eKeyId) {
      const created = await this.e2e.prepareRoomKey(room.id);
      if (!created || this.disposed) return false;
      try {
        await this.client.setRoomKeyID(room.id, created.keyId);
        await this.client.updateGroupKey(room.id, this.me.id, created.myWrappedKey);
        if (this.disposed || !this.e2e.isReady()) return false;
        created.commit();
        if (!this.e2e.hasRoomKey(room.id, created.keyId)) return false;
        this.patchRoom(room.id, { e2eKeyId: created.keyId, e2eKey: created.myWrappedKey });
        setReady(true);
        void this.shareRoomKeyWithMissingMembers(room.id);
        return true;
      } catch {
        setReady(false);
        return false;
      }
    }
    setReady(false);
    return false;
  }

  private async shareRoomKeyWithMissingMembers(rid: string) {
    const exported = this.e2e.roomKeyExport(rid);
    if (!exported || this.disposed) return;
    const users = await this.client.getUsersOfRoomWithoutKey(rid).catch(() => []);
    if (!users.length || this.disposed) return;
    const list: { _id: string; key: string }[] = [];
    for (const u of users) {
      try {
        const key = await wrapRoomKeyForPublicKey(u.publicKey, exported.keyId, exported.jwkString);
        list.push({ _id: u.id, key });
      } catch {
        // skip invalid user key
      }
    }
    if (list.length && !this.disposed && this.e2e.hasRoomKey(rid, exported.keyId)) {
      await this.client.provideUsersSuggestedGroupKeys({ [rid]: list }).catch(() => {});
    }
  }

  private async decryptBatch(rid: string, messages: Message[]): Promise<Message[]> {
    if (!this.e2e.hasRoomKey(rid)) return messages;
    return Promise.all(
      messages.map(async (m) => {
        if (!m.encryptedRaw) return m;
        const plain = await this.e2e.decryptForRoom(rid, m.encryptedRaw);
        if (plain === null) return m;
        return { ...m, text: plain, placeholder: undefined, decrypted: true };
      }),
    );
  }

  get me() {
    return this.identity();
  }

  private activityName() {
    return (this.policy().useRealName ? this.me.profile.name : "") || this.me.profile.username;
  }

  private roomE2EReady(room = this.room()) {
    return Boolean(room?.encrypted && this.roomKeyReady() && this.e2e.hasRoomKey(room.id));
  }

  exportAccess() {
    const room = this.room();
    if (!room || this.disposed || this.status() === "expired") return { allowed: false, pdf: false };
    return exportAccess(this.me, room, this.permissions());
  }

  canPost() {
    if (this.disposed || this.status() === "expired") return false;
    const room = this.room();
    return canPostInRoom(this.me, room, this.permissions(), this.roomE2EReady(room));
  }

  canEdit(message: Message) {
    if (this.disposed || this.status() === "expired" || message.rid !== this.selected()) return false;
    return canEditMessage(this.me, this.room(), message, this.policy(), this.permissions());
  }

  canDelete(message: Message) {
    if (this.disposed || this.status() === "expired" || message.rid !== this.selected()) return false;
    const room = this.room();
    return canDeleteMessage(
      this.me,
      room,
      message,
      this.policy(),
      this.permissions(),
      Date.now(),
      this.roomE2EReady(room),
    );
  }

  canPin(message: Message) {
    if (this.disposed || this.status() === "expired" || message.rid !== this.selected()) return false;
    const room = this.room();
    return canPinMessage(this.me, room, message, this.policy(), this.permissions(), this.roomE2EReady(room));
  }

  canStar(message: Message) {
    if (this.disposed || this.status() === "expired") return false;
    const room = this.room();
    return canStarMessage(room, message, this.policy(), this.roomE2EReady(room));
  }

  canPrune(room = this.room()) {
    if (this.disposed || this.status() === "expired") return false;
    return canPruneMessages(this.me, room, this.permissions());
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

  displayName() {
    return this.siteName().trim() || this.name;
  }

  private applyPolicy(next: AccountPolicy) {
    this.policy.set(next);
    if (next.Site_Name) this.siteName.set(next.Site_Name);
  }

  private scheduleCacheSave() {
    if (this.disposed || this.status() === "expired") return;
    clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => {
      if (this.disposed || this.status() === "expired") return;
      void saveWorkspaceCache(this.key, this.snapshotCache());
    }, 300);
  }

  private snapshotCache() {
    const room = this.room();
    this.cache = buildWorkspaceCache(
      this.rooms(),
      this.cache,
      room
        ? { id: room.id, encrypted: room.encrypted, messages: this.items(), checkpoint: this.lastHistory }
        : undefined,
      this.siteName(),
    );
    return this.cache;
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
    this.scheduleDraftSave();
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

  roomAvatarOf(room: Pick<Room, "id" | "section" | "username" | "avatarETag" | "prid">) {
    if (this.disposed || this.status() === "expired") return "";
    if (room.section === "direct" && room.username) return this.avatarOf(room.username);
    const parent = !room.avatarETag && room.prid ? this.rooms().find((r) => r.id === room.prid) : undefined;
    const rid = room.avatarETag ? room.id : parent?.avatarETag ? parent.id : "";
    const etag = room.avatarETag || parent?.avatarETag || "";
    if (!rid || !etag) return "";
    const key = "room:" + rid + ":" + etag;
    const cached = this.avatars()[key];
    if (cached !== undefined) return cached;
    if (!this.avatarFetched.has(key)) {
      this.avatarFetched.add(key);
      void this.client
        .avatarForRoom(rid, etag)
        .catch(() => "")
        .then((image) => {
          if (this.disposed || !this.avatarFetched.has(key)) return;
          this.storeAvatar(key, image);
        });
    }
    return "";
  }

  invalidateRoomAvatar(rid: string) {
    if (!rid || this.disposed) return;
    const prefix = "room:" + rid + ":";
    const keys = [...this.avatarFetched].filter((k) => k.startsWith(prefix));
    for (const key of keys) {
      this.avatarFetched.delete(key);
      const index = this.avatarOrder.indexOf(key);
      if (index >= 0) this.avatarOrder.splice(index, 1);
    }
    this.avatars.update((map) => {
      let changed = false;
      const next = { ...map };
      for (const key of Object.keys(next)) {
        if (key.startsWith(prefix)) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : map;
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
      readingPositions: this.readingPositions.size ? Object.fromEntries(this.readingPositions) : undefined,
    };
  }

  readingPosition(rid: string) {
    return this.readingPositions.get(rid);
  }

  rememberReadingPosition(rid: string, position: ReadingPosition | null) {
    if (this.disposed || this.status() === "expired" || this.selected() !== rid) return;
    const previous = this.readingPositions.get(rid);
    if (position) {
      if (previous?.messageId === position.messageId && previous.offset === position.offset) return;
      this.readingPositions.set(rid, position);
    } else if (!this.readingPositions.delete(rid)) return;
    if (this.readingTimer !== undefined) return;
    this.readingTimer = setTimeout(() => {
      this.readingTimer = undefined;
      if (!this.disposed && this.status() !== "expired") this.hooks?.onSessionChange?.();
    }, 160);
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
    readingPositions?: SavedSession["readingPositions"],
  ) {
    const workspace = new Workspace(new URL(client.base).host, me, client);
    workspace.hooks = hooks;
    if (readingPositions) workspace.readingPositions = new Map(Object.entries(readingPositions));
    const cached = offlineCache ?? (await loadWorkspaceCache(workspace.key).catch(() => null));
    workspace.cache = cached;
    if (cached?.siteName) workspace.siteName.set(cached.siteName);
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
    workspace.applyPolicy(policy);
    if (!offlineCache) void workspace.refreshPermissions();
    if (!offlineCache && me.avatarETag) void workspace.loadAvatar(me, workspace.profileRequest);
    workspace.rooms.set(rooms);
    if (!offlineCache) void workspace.loadPeerPresence(rooms);
    const [restoredDrafts, restoredQueue] = await Promise.all([
      loadWorkspaceDrafts(workspace.key).catch(() => ({ rooms: {}, threads: {} })),
      loadQueuedMessages(workspace.key).catch(() => []),
    ]);
    const encrypted = workspace.encryptedRoomIds();
    const drafts = Object.entries(restoredDrafts.rooms);
    const replies = Object.entries(restoredDrafts.threads);
    for (const [rid, doc] of drafts) {
      if (!encrypted.has(rid)) workspace.drafts.set(rid, doc);
    }
    workspace.syncDraftRoomIds();
    for (const [tmid, entry] of replies) {
      if (!encrypted.has(entry.rid)) workspace.threadDrafts.set(tmid, entry);
    }
    if (workspace.drafts.size !== drafts.length || workspace.threadDrafts.size !== replies.length) {
      void saveWorkspaceDrafts(workspace.key, workspace.drafts, workspace.threadDrafts, encrypted);
    }
    workspace.outbox.set(restoredQueue.filter((item) => !encrypted.has(item.rid)));
    if (workspace.outbox().length !== restoredQueue.length) {
      saveQueuedMessages(workspace.key, workspace.outbox(), encrypted);
    }
    if (!offlineCache) workspace.scheduleCacheSave();
    let connectedBefore = false;
    workspace.connection = client.subscribe({
      status: (status) => {
        if (status === "reconnecting" || status === "expired") workspace.activity.leave();
        workspace.status.set(status);
        if (status === "expired") {
          workspace.userProfiles.clear();
          clearTimeout(workspace.cacheTimer);
          clearTimeout(workspace.draftTimer);
          void clearWorkspaceCache(workspace.key);
          clearWorkspaceDrafts(workspace.key);
          clearQueuedMessages(workspace.key);
          workspace.lockE2E();
          workspace.hooks?.onSessionChange?.();
        }
      },
      activity: (args) => workspace.activity.receive(args, workspace.activityName()),
      threadActivity: (tmid, args) => workspace.receiveThreadActivity(tmid, args),
      authenticated: () => {
        // REST login can precede the socket becoming online. Resync after reconnects too.
        const profile = workspace.refreshProfile().catch(() => {});
        const wasOffline = workspace.cachedOffline();
        if (connectedBefore || wasOffline || workspace.outbox().length) {
          workspace.cachedOffline.set(false);
          const permissions = workspace.refreshPermissions();
          void workspace.client
            .policy()
            .then((next) => {
              if (!workspace.disposed) workspace.applyPolicy(next);
            })
            .catch(() => {});
          const refreshed = workspace.refreshRooms(true);
          if (connectedBefore || wasOffline) void workspace.load();
          void Promise.all([refreshed, profile, permissions]).then(([ok]) => {
            if (ok) void workspace.flushOutboxOnReconnect();
          });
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
        if (workspace.removed.has(m.id)) return;
        const room = workspace.room();
        if (room?.encrypted) {
          if (!workspace.e2e.hasRoomKey(room.id)) return;
          void workspace.decryptBatch(room.id, [m]).then((list) => {
            if (!workspace.disposed && workspace.selected() === room.id) workspace.receive(list);
          });
          return;
        }
        workspace.receive([m]);
      },
      deletedMessage: (id) => {
        if (!workspace.disposed && id) workspace.receiveDeletions([id]);
      },
      threadMessage: (m) => {
        if (workspace.removed.has(m.id)) return;
        const room = workspace.room();
        if (room?.encrypted) {
          if (!workspace.e2e.hasRoomKey(room.id)) return;
          void workspace.decryptBatch(room.id, [m]).then((list) => {
            if (!workspace.disposed && workspace.selected() === room.id && list[0]) {
              workspace.receiveThreadReply(list[0]);
            }
          });
          return;
        }
        workspace.receiveThreadReply(m);
      },
      notification: (item) => {
        if (!workspace.disposed) workspace.hooks?.onNotification?.(workspace, item);
      },
      avatarUpdated: (username) => workspace.invalidateAvatar(username),
      roomAvatarUpdated: (rid) => {
        workspace.invalidateRoomAvatar(rid);
        clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = setTimeout(() => void workspace.refreshRooms(), 300);
      },
      peerPresence: (change) => workspace.recordPeerPresence(change),
      ready: () => void workspace.load(),
      refreshRooms: () => {
        clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = setTimeout(() => void workspace.refreshRooms(), 500);
      },
    });
    workspace.watchPeerPresence(rooms);
    const preferred = initialRoomId && rooms.some((r) => r.id === initialRoomId) ? initialRoomId : "";
    workspace.select(preferred || rooms[0]?.id || "", false);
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
      return await Workspace.connect(client, me, saved.roomId, hooks, undefined, saved.readingPositions);
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) {
        const wsKey = base + "|" + saved.uid;
        void clearWorkspaceCache(wsKey);
        clearWorkspaceDrafts(wsKey);
        clearQueuedMessages(wsKey);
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
        return await Workspace.connect(
          client,
          offlineMe,
          saved.roomId,
          hooks,
          cached,
          saved.readingPositions,
        );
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

  hasDraft(rid: string) {
    return rid !== this.selected() && this.draftRoomIds().has(rid);
  }

  private syncDraftRoomIds() {
    const next = new Set<string>();
    for (const [rid, doc] of this.drafts) {
      if (messageSource(doc).trim()) next.add(rid);
    }
    this.draftRoomIds.set(next);
  }

  recordPeerPresence(change: { id?: string; username?: string; status?: Presence; text?: string }) {
    if (this.disposed) return;
    if (!change.id && !change.username) return;
    if (change.id && change.username) this.peerIdToUsername.set(change.id, change.username);
    const username = change.username ?? (change.id ? this.peerIdToUsername.get(change.id) : undefined);
    this.peerPresence.update((prev) => {
      const existing =
        (username ? prev[username] : undefined) ?? (change.id ? prev["id:" + change.id] : undefined);
      const entry = {
        status: change.status ?? existing?.status ?? "offline",
        statusText: change.text !== undefined ? change.text : existing?.statusText,
      };
      const next = { ...prev };
      if (username) next[username] = entry;
      if (change.id) next["id:" + change.id] = entry;
      return next;
    });
  }

  peerStatusOf(room: Pick<Room, "username" | "peerId">): { status: Presence; statusText?: string } {
    if (
      (room.username && room.username === this.me.profile.username) ||
      (room.peerId && room.peerId === this.me.id)
    ) {
      return { status: this.presence(), statusText: this.statusText() };
    }
    const map = this.peerPresence();
    if (room.username && map[room.username]) return map[room.username];
    if (room.peerId && map["id:" + room.peerId]) return map["id:" + room.peerId];
    return { status: "offline" };
  }

  peerPresenceByUsername(username: string): { status: Presence; statusText?: string } | undefined {
    if (!username) return undefined;
    if (username === this.me.profile.username) {
      return { status: this.presence(), statusText: this.statusText() };
    }
    return this.peerPresence()[username];
  }

  private watchPeerPresence(rooms: Room[]) {
    const peerIds: string[] = [];
    for (const r of rooms) {
      if (r.section !== "direct" || !r.peerId || r.peerId === this.me.id) continue;
      if (r.username) this.peerIdToUsername.set(r.peerId, r.username);
      peerIds.push(r.peerId);
    }
    if (peerIds.length) this.connection?.watchPresence(peerIds);
  }

  private async loadPeerPresence(rooms: Room[], force = false) {
    if (this.disposed || this.cachedOffline()) return;
    this.watchPeerPresence(rooms);
    const dmRooms = rooms.filter((r) => r.section === "direct" && r.peerId && r.peerId !== this.me.id);
    const missing = [
      ...new Set(dmRooms.map((r) => r.peerId!).filter((id) => force || !this.peerPresenceFetched.has(id))),
    ];
    if (!missing.length) return;
    const request = this.roomRequest;
    const before = this.peerPresence();
    for (const id of missing) this.peerPresenceFetched.set(id, request);
    try {
      const users = await this.client.usersPresence(missing);
      if (this.disposed) return;
      const byId = new Map(users.map((user) => [user.id, user]));
      for (const id of missing) {
        // A newer lookup or live event takes priority, including for omitted offline peers.
        const username = this.peerIdToUsername.get(id);
        const now = this.peerPresence();
        if (
          this.peerPresenceFetched.get(id) !== request ||
          before["id:" + id] !== now["id:" + id] ||
          (username && before[username] !== now[username])
        )
          continue;
        const user = byId.get(id);
        if (user || force)
          this.recordPeerPresence({
            id,
            username: user?.username ?? username,
            status: user?.status ?? "offline",
            text: user?.statusText ?? "",
          });
      }
    } catch {
      for (const id of missing) {
        if (this.peerPresenceFetched.get(id) === request) this.peerPresenceFetched.delete(id);
      }
    }
  }

  markRead() {
    const room = this.room();
    if (
      !room ||
      this.disposed ||
      this.cachedOffline() ||
      this.status() === "expired" ||
      (room.encrypted && !this.e2e.hasRoomKey(room.id)) ||
      this.loading() ||
      this.error() ||
      (!room.unread && !room.alert) ||
      this.manuallyUnreadRoomId === room.id
    )
      return;
    return this.markRoomRead(room);
  }

  private patchRoom(id: string, patch: Partial<Room>) {
    this.rooms.update((rooms) => rooms.map((room) => (room.id === id ? { ...room, ...patch } : room)));
  }

  private receive(messages: Message[]) {
    const room = this.room();
    if (!room || this.disposed || this.status() === "expired" || (room.encrypted && !this.roomE2EReady(room)))
      return;
    const id = this.selected();
    const accepted = messages.filter((m) => m.rid === id && !this.removed.has(m.id));
    if (!accepted.length) return;
    const merged = mergeMessages(this.items(), accepted, id);
    this.items.set(merged);
    const currentThread = this.activeThread();
    if (currentThread && accepted.some((m) => m.id === currentThread.id)) {
      const updatedRoot = merged.find((m) => m.id === currentThread.id);
      if (updatedRoot) this.activeThread.set(updatedRoot);
    }
    this.scheduleCacheSave();
  }

  private receiveThreadReply(reply: Message) {
    if (!reply.tmid || reply.rid !== this.selected() || this.removed.has(reply.id)) return;
    if (this.activeThread()?.id === reply.tmid) {
      this.threadItems.set(mergeMessages(this.threadItems(), [reply], reply.rid));
    }
  }

  private receiveDeletions(ids: string[]) {
    for (const id of ids) this.removed.add(id);
    if (this.removed.has(this.editing()?.id ?? "")) this.cancelEdit();
    if (this.removed.has(this.activeThread()?.id ?? "")) this.closeThread();
    this.items.update((list) => list.filter((m) => !this.removed.has(m.id)));
    this.threadItems.update((list) => list.filter((m) => !this.removed.has(m.id)));
    this.threadList.update((list) => list.filter((m) => !this.removed.has(m.id)));
    this.scheduleCacheSave();
  }

  select(id: string, notifySession = true) {
    if (this.disposed || this.status() === "expired" || (id && !this.rooms().some((r) => r.id === id)))
      return;
    const old = this.selected();
    if (old === id) return;
    this.manuallyUnreadRoomId = "";
    this.activity.leave();
    this.cancelEdit();
    const previousRoom = this.room();
    if (previousRoom) {
      this.snapshotCache();
      this.scheduleCacheSave();
    }
    const draft = this.draft();
    if (draft && previousRoom) this.drafts.set(old, draft);
    else this.drafts.delete(old);
    this.syncDraftRoomIds();
    const quote = this.quoting();
    if (quote && previousRoom) this.quotes.set(old, quote);
    else this.quotes.delete(old);
    this.generation++;
    this.jumpRequest++;
    this.threadRequest++;
    this.threadListRequest++;
    this.removed.clear();
    this.file.set(null);
    this.fileCaption.set("");
    this.extraFiles.set([]);
    this.roomKeyReady.set(false);
    this.historicalJump.set(false);
    this.clearThreadTyping();
    const targetRoom = this.rooms().find((r) => r.id === id);
    const cachedItems = targetRoom && !targetRoom.encrypted ? (this.cache?.messages[id] ?? []) : [];
    this.lastHistory = this.cache?.checkpoints?.[id] ?? 0;
    if (!this.lastHistory && cachedItems.length) {
      // Old caches have no checkpoint. Reconcile from their earliest retained message.
      const oldest = cachedItems.find((m) => m.time > 0);
      this.lastHistory = oldest?.time ?? 0;
    }
    batch(() => {
      this.error.set(null);
      this.selected.set(id);
      this.loading.set(false);
      this.historyReady.set(false);
      this.sending.set(this.pending.has(id));
      this.previous.set("");
      this.items.set(cachedItems);
      this.draft.set(this.drafts.get(id) ?? null);
      this.quoting.set(this.quotes.get(id) ?? null);
      this.activeThread.set(null);
      this.threadItems.set([]);
      this.threadLoading.set(false);
      this.threadSending.set(false);
      this.threadList.set([]);
      this.threadListLoading.set(false);
      this.roomRoles.set(this.roomRolesCache.get(id) ?? {});
    });
    const room = this.room();
    if (!room) {
      this.connection?.select("");
      return;
    }
    if (room.section !== "direct" && !this.cachedOffline()) {
      void this.loadRoomRoles(room.id);
    }
    if (notifySession) this.hooks?.onSessionChange?.();
    if (room.encrypted) {
      if (this.e2e.isReady()) {
        void this.ensureRoomE2EKey(room).then((ok) => {
          if (this.disposed || this.selected() !== id) return;
          if (ok) {
            this.connection?.select(id);
            if (!this.cachedOffline()) void this.load();
          } else {
            this.connection?.select("");
          }
        });
      } else {
        this.connection?.select("");
        void this.syncE2EState();
      }
      return;
    }
    this.connection?.select(id);
    if (!this.cachedOffline()) void this.load();
  }

  async refreshRooms(forcePresence = false) {
    if (this.disposed || this.status() === "expired") return false;
    const request = ++this.roomRequest;
    try {
      const rooms = await this.client.rooms();
      if (request !== this.roomRequest || this.disposed || this.status() === "expired") return false;
      const previous = this.room();
      const manuallyUnread = rooms.find((room) => room.id === this.manuallyUnreadRoomId);
      if (!manuallyUnread?.unread && !manuallyUnread?.alert) this.manuallyUnreadRoomId = "";
      const previousEncrypted = this.encryptedRoomIds();
      this.rooms.set(rooms);
      const roomIds = new Set(rooms.map((room) => room.id));
      for (const rid of this.readingPositions.keys()) {
        if (!roomIds.has(rid)) this.readingPositions.delete(rid);
      }
      const encrypted = this.encryptedRoomIds();
      // A vanished encrypted room must never become eligible for the plaintext draft store.
      for (const rid of previousEncrypted) {
        if (!encrypted.has(rid)) this.purgeRoomLocalState(rid);
      }
      for (const rid of encrypted) {
        if (!previousEncrypted.has(rid)) this.purgeRoomLocalState(rid);
      }
      if (this.outbox().some((item) => encrypted.has(item.rid))) {
        this.outbox.update((items) => items.filter((item) => !encrypted.has(item.rid)));
        saveQueuedMessages(this.key, this.outbox(), encrypted);
      }
      void this.loadPeerPresence(rooms, forcePresence);
      const current = this.room();
      if (!current) {
        this.select(rooms[0]?.id || "");
      } else if (previous?.encrypted !== current.encrypted) {
        this.select("");
        this.select(current.id);
      } else if (
        current.encrypted &&
        this.e2e.isReady() &&
        (previous?.e2eKey !== current.e2eKey ||
          previous?.suggestedE2EKey !== current.suggestedE2EKey ||
          previous?.e2eKeyId !== current.e2eKeyId)
      ) {
        void this.ensureRoomE2EKey(current).then((ok) => {
          if (this.disposed || this.selected() !== current.id || !ok) return;
          this.connection?.select(current.id);
          if (!this.cachedOffline()) void this.load();
        });
      }
      this.scheduleCacheSave();
      return true;
    } catch (e) {
      if (request === this.roomRequest && !this.disposed) this.error.set(reason(e));
      return false;
    }
  }

  async load(older = false) {
    const room = this.room();
    if (!room || this.disposed || this.status() === "expired" || this.cachedOffline()) return;
    if (room.encrypted && !this.e2e.hasRoomKey(room.id)) return;
    const cursor = older ? this.previous() : "";
    if (older && (!cursor || this.loading())) return;
    const generation = ++this.generation;
    const isCurrent = () => generation === this.generation && this.status() !== "expired";
    this.loading.set(true);
    this.error.set(null);
    try {
      // The last completed fetch is the checkpoint. An already received live
      // event must not advance it past edits or deletions missed offline.
      const since = this.lastHistory;
      const result = await this.client.history(room.id, cursor);
      if (!isCurrent()) return;
      const changes = !older && since ? await this.client.changes(room.id, since, isCurrent) : null;
      if (!isCurrent()) return;
      const rawIncoming = result.messages.concat(changes?.updated || []);
      const incoming = room.encrypted ? await this.decryptBatch(room.id, rawIncoming) : rawIncoming;
      const root = this.activeThread()?.id;
      const rawReplies = root ? (changes?.replies.filter((m) => m.tmid === root) ?? []) : [];
      const replies =
        room.encrypted && rawReplies.length ? await this.decryptBatch(room.id, rawReplies) : rawReplies;
      if (!isCurrent()) return;
      batch(() => {
        if (changes?.deleted.length) this.receiveDeletions(changes.deleted);
        this.receive(incoming);
        if (root && this.activeThread()?.id === root && replies.length) {
          this.threadItems.update((items) =>
            mergeMessages(
              items,
              replies.filter((m) => !this.removed.has(m.id)),
              room.id,
            ),
          );
        }
        if (older || !this.historyReady()) this.previous.set(result.previous);
        if (!older) {
          this.lastHistory = Math.max(since, result.checkpoint);
          this.historyReady.set(true);
        }
        this.scheduleCacheSave();
      });
    } catch (e) {
      if (generation === this.generation) this.error.set(reason(e));
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  async loadMessageContext(msgId: string): Promise<boolean> {
    const room = this.room();
    if (
      !room ||
      this.disposed ||
      this.status() === "expired" ||
      !msgId ||
      (room.encrypted && !this.roomE2EReady(room))
    )
      return false;
    const request = ++this.jumpRequest;
    if (this.items().some((m) => m.id === msgId)) return true;
    try {
      const target = await this.client.getMessage(msgId);
      if (
        !target ||
        target.rid !== room.id ||
        this.disposed ||
        request !== this.jumpRequest ||
        this.selected() !== room.id
      ) {
        return false;
      }
      const context = await this.client.historyAround(room.id, target.id).catch(() => [target]);
      const combined = context.some((m) => m.id === target.id) ? context : [...context, target];
      const finalList = room.encrypted ? await this.decryptBatch(room.id, combined) : combined;
      if (
        this.disposed ||
        this.status() === "expired" ||
        request !== this.jumpRequest ||
        this.selected() !== room.id
      )
        return false;
      this.receive(finalList);
      this.historicalJump.set(true);
      return this.items().some((m) => m.id === msgId);
    } catch {
      return false;
    }
  }

  async findReadingAnchor(position: ReadingPosition) {
    const room = this.room();
    if (!room) return;
    const target = this.loadMessageContext(position.messageId);
    const request = this.jumpRequest;
    if (await target) return position.messageId;
    const isCurrent = () =>
      !this.disposed &&
      this.status() !== "expired" &&
      this.selected() === room.id &&
      request === this.jumpRequest;
    if (!isCurrent()) return;
    const first = this.items()[0];
    // A deleted anchor may be older than the current page. Find the messages just before it.
    if (position.time > 0 && (!first || first.time > position.time)) {
      const around = await this.client
        .history(room.id, String(Math.floor(position.time) + 1))
        .catch(() => null);
      if (!isCurrent()) return;
      if (around?.messages.length) {
        const nearby = room.encrypted ? await this.decryptBatch(room.id, around.messages) : around.messages;
        if (!isCurrent()) return;
        this.receive(nearby);
        this.historicalJump.set(true);
        return nearby.reduce((a, b) => (b.time > a.time ? b : a)).id;
      }
    }
    const messages = this.items();
    return messages.find((m) => m.time >= position.time)?.id ?? messages.at(-1)?.id;
  }

  async jumpToDate(dateStr: string): Promise<string | null> {
    const room = this.room();
    if (room?.encrypted && !this.roomE2EReady(room)) return null;
    if (!room || this.disposed || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return null;
    const ms = Date.parse(dateStr.trim() + "T00:00:00.000Z");
    if (!Number.isFinite(ms)) return null;
    const request = ++this.jumpRequest;
    try {
      const context = await this.client.historyAtDate(room, ms);
      if (this.disposed || request !== this.jumpRequest || this.selected() !== room.id) return null;
      const finalList = room.encrypted ? await this.decryptBatch(room.id, context) : context;
      if (!finalList.length || this.disposed || request !== this.jumpRequest || this.selected() !== room.id) {
        return null;
      }
      this.receive(finalList);
      this.historicalJump.set(true);
      return finalList[finalList.length - 1].id;
    } catch {
      return null;
    }
  }

  async returnToLatest() {
    ++this.jumpRequest;
    this.historicalJump.set(false);
    await this.load(false);
  }

  private purgeRoomLocalState(rid: string) {
    if (rid === this.selected()) {
      this.editing.set(null);
      this.quoting.set(null);
      this.draft.set(null);
    }
    this.drafts.delete(rid);
    this.readingPositions.delete(rid);
    this.quotes.delete(rid);
    for (const [tmid, entry] of this.threadDrafts) {
      if (entry.rid === rid) this.threadDrafts.delete(tmid);
    }
    this.scheduleDraftSave();
  }

  async deleteRoom(room: Room) {
    if (this.disposed) return false;
    await this.client.deleteRoom(room);
    if (this.disposed) return false;
    this.purgeRoomLocalState(room.id);
    const remaining = this.rooms().filter((r) => r.id !== room.id);
    this.rooms.set(remaining);
    if (this.selected() === room.id) this.select(remaining[0]?.id || "");
    this.scheduleCacheSave();
    return true;
  }

  async translateMessage(message: Message, targetLang?: string) {
    if (this.disposed || this.room()?.encrypted) return null;
    const updated = await this.client.translateMessage(message.id, targetLang);
    if (!this.disposed && updated && updated.rid === this.selected()) {
      this.receive([updated]);
    }
    return updated;
  }

  private clearThreadTyping() {
    for (const timer of this.threadTypingTimers.values()) clearTimeout(timer);
    this.threadTypingTimers.clear();
    clearTimeout(this.threadTypingStop);
    this.threadTyping.set([]);
  }

  private receiveThreadActivity(tmid: string, args: unknown) {
    if (this.disposed || this.activeThread()?.id !== tmid || !Array.isArray(args)) return;
    const name = typeof args[0] === "string" ? args[0].trim() : "";
    const actions = Array.isArray(args[1]) ? args[1] : [];
    if (!name || name === this.activityName()) return;
    const isTyping = actions.includes("user-typing");
    clearTimeout(this.threadTypingTimers.get(name));
    if (isTyping) {
      this.threadTypingTimers.set(
        name,
        setTimeout(() => {
          this.threadTypingTimers.delete(name);
          this.threadTyping.set([...this.threadTypingTimers.keys()]);
        }, 15_000),
      );
    } else {
      this.threadTypingTimers.delete(name);
    }
    this.threadTyping.set([...this.threadTypingTimers.keys()]);
  }

  publishThreadTyping(tmid: string, typing: boolean) {
    const rid = this.selected();
    if (!rid || !tmid || this.disposed || this.room()?.encrypted) return;
    clearTimeout(this.threadTypingStop);
    const now = Date.now();
    if (typing) {
      if (this.lastThreadTypingId !== tmid || now - this.lastThreadTypingAt >= 2000) {
        this.lastThreadTypingId = tmid;
        this.lastThreadTypingAt = now;
        this.connection?.publishActivity(rid, this.activityName(), ["user-typing"], tmid);
      }
      this.threadTypingStop = setTimeout(() => {
        this.lastThreadTypingAt = 0;
        this.connection?.publishActivity(rid, this.activityName(), [], tmid);
      }, 4500);
    } else {
      this.lastThreadTypingAt = 0;
      this.lastThreadTypingId = "";
      this.connection?.publishActivity(rid, this.activityName(), [], tmid);
    }
  }

  async flushOutboxOnReconnect() {
    if (this.flushingOutbox || this.cachedOffline()) return;
    const pending = this.outbox().filter((q) => q.status === "failed");
    if (!pending.length || this.disposed || this.status() === "expired") return;
    this.flushingOutbox = true;
    try {
      for (const item of pending) {
        if (this.disposed || this.status() === "expired") return;
        const live = this.outbox().find((q) => q.id === item.id);
        if (!live || live.status === "sending") continue;
        const room = this.rooms().find((r) => r.id === item.rid);
        if (!room) continue;
        if (room.encrypted) {
          this.cancelQueued(item.id);
          continue;
        }
        const existing = await this.client.getMessage(item.id).catch(() => null);
        if (this.disposed || this.status() === "expired") return;
        if (!this.outbox().includes(live)) continue;
        if (existing) {
          if (existing.id !== item.id || existing.rid !== item.rid || existing.uid !== this.me.id) {
            if (item.rid === this.selected()) this.error.set({ key: "error.mismatch" });
            continue;
          }
          this.cancelQueued(item.id);
          if (item.rid === this.selected()) {
            if (existing.tmid) this.receiveThreadReply(existing);
            if (!existing.tmid || item.tshow) this.receive([existing]);
          }
          continue;
        }
        await this.retryQueued(item);
      }
    } finally {
      this.flushingOutbox = false;
    }
  }

  async hideRoom(room: Room) {
    if (this.disposed) return false;
    try {
      await this.client.hideRoom(room);
      if (this.disposed) return false;
      this.purgeRoomLocalState(room.id);
      const remaining = this.rooms().filter((r) => r.id !== room.id);
      this.rooms.set(remaining);
      if (this.selected() === room.id) this.select(remaining[0]?.id || "");
      this.scheduleCacheSave();
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e, room.name));
      return false;
    }
  }

  async saveRoomSettings(
    room: Room,
    settings: {
      roomName?: string;
      roomTopic?: string;
      roomAnnouncement?: string;
      roomDescription?: string;
      readOnly?: boolean;
      encrypted?: boolean;
    },
  ) {
    await this.client.saveRoomSettings(room.id, settings);
    if (!this.disposed) {
      const encryptionChanged = settings.encrypted !== undefined && settings.encrypted !== room.encrypted;
      this.patchRoom(room.id, {
        ...(settings.roomName !== undefined ? { name: settings.roomName } : {}),
        ...(settings.roomTopic !== undefined ? { topic: settings.roomTopic } : {}),
        ...(settings.roomAnnouncement !== undefined ? { announcement: settings.roomAnnouncement } : {}),
        ...(settings.roomDescription !== undefined ? { description: settings.roomDescription } : {}),
        ...(settings.readOnly !== undefined ? { readonly: settings.readOnly } : {}),
        ...(settings.encrypted !== undefined ? { encrypted: settings.encrypted } : {}),
      });
      if (encryptionChanged && room.id === this.selected()) {
        this.closeThread();
        this.select("");
        this.select(room.id);
      }
      void this.refreshRooms();
    }
  }

  async saveRoomNotification(
    room: Room,
    settings: {
      muted: boolean;
      desktopNotifications: string;
      mobilePushNotifications: string;
      emailNotifications: string;
    },
  ) {
    await this.client.saveRoomNotification(room.id, {
      disableNotifications: settings.muted ? "1" : "0",
      desktopNotifications: settings.desktopNotifications,
      mobilePushNotifications: settings.mobilePushNotifications,
      emailNotifications: settings.emailNotifications,
    });
    if (!this.disposed) {
      this.patchRoom(room.id, {
        muted: settings.muted,
        desktopNotifications: settings.desktopNotifications,
        mobilePushNotifications: settings.mobilePushNotifications,
        emailNotifications: settings.emailNotifications,
      });
    }
  }

  async createDiscussion(prid: string, name: string, pmid?: string, reply?: string) {
    const id = await this.client.createDiscussion(prid, name, pmid, reply);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (id && !this.disposed && this.rooms().some((r) => r.id === id)) this.select(id);
    return id;
  }

  async createTeam(name: string, isPrivate: boolean, members: string[] = []) {
    const roomId = await this.client.createTeam(name, isPrivate, members);
    if (this.disposed) return "";
    await this.refreshRooms();
    if (roomId && !this.disposed && this.rooms().some((r) => r.id === roomId)) this.select(roomId);
    return roomId;
  }

  async replyInDirect(message: Message) {
    const sourceRoom = this.room();
    if (!sourceRoom || !message.username || this.disposed) return "";
    const link = quoteLink(this.client.base, sourceRoom, message.id);
    const dmId = await this.openDirectWith(message.username);
    if (!dmId || this.disposed) return "";
    const prefill = `[ ](${link}) `;
    this.replaceDraft(messageDocument(prefill));
    return dmId;
  }

  reconnect() {
    if (this.disposed) return;
    logEvent("info", "ddp", "Manual workspace reconnect requested", this.name);
    this.connection?.reconnect();
    void this.refresh();
  }

  async retryQueued(item: QueuedMessage) {
    if (this.disposed || this.cachedOffline() || this.status() === "expired") return;
    const live = this.outbox().find((q) => q.id === item.id);
    if (!live || live.status === "sending") return;
    // Never send plaintext outbox entries into an encrypted room.
    const room = this.rooms().find((r) => r.id === item.rid);
    if (room?.encrypted) {
      this.cancelQueued(item.id);
      return;
    }
    if (!canPostInRoom(this.me, room, this.permissions())) return;
    this.outbox.update((list) =>
      list.map((q) => (q.id === item.id ? { ...q, status: "sending", error: undefined } : q)),
    );
    try {
      const sent = await this.client.send(
        item.rid,
        item.id,
        item.text,
        item.tmid ? { tmid: item.tmid, tshow: item.tshow } : undefined,
      );
      if (this.disposed || this.status() === "expired") return;
      this.cancelQueued(item.id);
      if (item.rid === this.selected()) {
        if (sent.tmid) this.receiveThreadReply(sent);
        if (!sent.tmid || item.tshow) this.receive([sent]);
      }
    } catch (e) {
      if (this.disposed || this.status() === "expired") return;
      const err = reason(e);
      this.outbox.update((list) =>
        list.map((q) => (q.id === item.id ? { ...q, status: "failed", error: err.key } : q)),
      );
      saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
    }
  }

  cancelQueued(id: string) {
    if (this.disposed || this.status() === "expired") return;
    this.outbox.update((list) => list.filter((q) => q.id !== id));
    saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
  }

  editQueued(item: QueuedMessage) {
    this.cancelQueued(item.id);
    if (item.rid === this.selected()) {
      this.replaceDraft(messageDocument(item.text));
    }
  }

  async refresh() {
    this.error.set(null);
    void this.refreshPermissions();
    void this.refreshProfile().catch((e: unknown) => {
      if (!this.disposed) this.error.set(reason(e));
    });
    await this.refreshRooms(true);
    await this.load();
  }

  async favorite(roomId?: string) {
    const room = roomId ? this.rooms().find((r) => r.id === roomId) : this.room();
    if (!room || this.disposed) return;
    try {
      await this.client.favorite(room.id, !room.favorite);
      if (!this.disposed) this.patchRoom(room.id, { favorite: !room.favorite });
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
    }
  }

  markRoomRead(room: Room) {
    if (this.disposed || this.cachedOffline() || this.status() === "expired") return;
    const pending = this.reading.get(room.id);
    if (pending) return pending;
    const before = this.rooms().find((r) => r.id === room.id);
    if (!before) return;
    const request = this.client
      .read(room.id)
      .then(() => {
        if (this.disposed || this.status() === "expired") return;
        const current = this.rooms().find((r) => r.id === room.id);
        if (
          !current ||
          current.unread !== before.unread ||
          current.alert !== before.alert ||
          current.userMentions !== before.userMentions ||
          current.groupMentions !== before.groupMentions ||
          current.lastMessageTime !== before.lastMessageTime ||
          current.lastSeen !== before.lastSeen
        )
          return;
        if (this.manuallyUnreadRoomId === room.id) this.manuallyUnreadRoomId = "";
        this.patchRoom(room.id, { unread: 0, alert: false, userMentions: 0, groupMentions: 0 });
        this.scheduleCacheSave();
      })
      .catch((e: unknown) => {
        if (!this.disposed) this.error.set(reason(e, room.name));
      })
      .finally(() => {
        this.reading.delete(room.id);
      });
    this.reading.set(room.id, request);
    return request;
  }

  async markRoomUnread(room: Room) {
    if (this.disposed || this.cachedOffline()) return;
    try {
      await this.reading.get(room.id);
      if (this.disposed) return;
      await this.client.markRoomUnread(room.id);
      if (this.disposed) return;
      if (this.selected() === room.id) this.manuallyUnreadRoomId = room.id;
      this.patchRoom(room.id, { alert: true });
      this.scheduleCacheSave();
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
    }
  }

  async toggleRoomMute(room: Room) {
    if (this.disposed || this.cachedOffline()) return;
    const nextMuted = !room.muted;
    try {
      await this.client.saveRoomNotification(room.id, {
        disableNotifications: nextMuted ? "1" : "0",
        desktopNotifications: room.desktopNotifications || "default",
        mobilePushNotifications: room.mobilePushNotifications || "default",
        emailNotifications: room.emailNotifications || "default",
      });
      if (!this.disposed) this.patchRoom(room.id, { muted: nextMuted });
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
    }
  }

  async archiveRoom(room: Room, archive: boolean) {
    if (this.disposed) return false;
    try {
      await this.client.archiveRoom(room, archive);
      if (this.disposed) return false;
      if (archive) {
        this.purgeRoomLocalState(room.id);
        const remaining = this.rooms().filter((r) => r.id !== room.id);
        this.rooms.set(remaining);
        if (this.selected() === room.id) this.select(remaining[0]?.id || "");
      }
      void this.refreshRooms();
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e, room.name));
      return false;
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
      this.purgeRoomLocalState(room.id);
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
    if (!this.canEdit(message) || this.sending() || this.file() || this.extraFiles().length) return;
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
    if (
      this.sending() ||
      message.rid !== this.selected() ||
      message.placeholder ||
      (message.systemType && message.systemType !== "e2e")
    )
      return;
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
    return this.threadDrafts.get(tmid)?.text ?? "";
  }

  setThreadDraft(tmid: string, text: string) {
    if (text) this.threadDrafts.set(tmid, { rid: this.selected(), text });
    else this.threadDrafts.delete(tmid);
    this.scheduleDraftSave();
  }

  async loadThreadsList(more = false) {
    const room = this.room();
    if (!room || this.disposed || room.encrypted) return;
    const request = ++this.threadListRequest;
    const rid = room.id;
    const offset = more ? this.threadList().length : 0;
    this.threadListLoading.set(true);
    try {
      const list = await this.client.threadsList(rid, 30, offset);
      if (!this.disposed && request === this.threadListRequest && this.selected() === rid) {
        this.threadList.set(more ? [...this.threadList(), ...list] : list);
        this.threadListHasMore.set(list.length >= 30);
      }
    } catch (e) {
      if (!this.disposed && request === this.threadListRequest && this.selected() === rid) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadListRequest) this.threadListLoading.set(false);
    }
  }

  async openThread(root: Message, aroundId?: string) {
    const room = this.room();
    if (!room || this.disposed || (room.encrypted && !this.roomE2EReady(room)) || root.rid !== room.id)
      return;
    const request = ++this.threadRequest;
    this.threadOffset = 0;
    batch(() => {
      this.activeThread.set(root);
      this.threadItems.set([]);
      this.threadHasMore.set(false);
      this.threadLoading.set(true);
      this.threadSending.set(this.pendingThreads.has(root.id));
    });
    try {
      const page = await this.client.threadMessages(root.id, 0, 50, aroundId);
      const messages = room.encrypted ? await this.decryptBatch(room.id, page.messages) : page.messages;
      if (!this.disposed && request === this.threadRequest && this.activeThread()?.id === root.id) {
        this.threadOffset = page.nextOffset;
        this.threadItems.set(
          mergeMessages(
            this.threadItems(),
            messages.filter((m) => !this.removed.has(m.id)),
            room.id,
          ),
        );
        this.threadHasMore.set(page.hasMore);
      }
    } catch (e) {
      if (!this.disposed && request === this.threadRequest && this.activeThread()?.id === root.id) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadRequest) this.threadLoading.set(false);
    }
  }

  async loadMoreThreadMessages() {
    const room = this.room();
    const root = this.activeThread();
    if (!room || !root || this.disposed || this.threadLoading() || !this.threadHasMore()) return;
    const request = ++this.threadRequest;
    this.threadLoading.set(true);
    try {
      const page = await this.client.threadMessages(root.id, this.threadOffset, 50);
      const messages = room.encrypted ? await this.decryptBatch(room.id, page.messages) : page.messages;
      if (!this.disposed && request === this.threadRequest && this.activeThread()?.id === root.id) {
        this.threadOffset = page.nextOffset;
        this.threadItems.set(
          mergeMessages(
            this.threadItems(),
            messages.filter((m) => !this.removed.has(m.id)),
            room.id,
          ),
        );
        this.threadHasMore.set(page.hasMore);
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
    this.clearThreadTyping();
    batch(() => {
      this.activeThread.set(null);
      this.threadItems.set([]);
      this.threadHasMore.set(false);
      this.threadLoading.set(false);
      this.threadSending.set(false);
    });
  }

  async sendThreadReply(root: Message, raw: string, alsoSend: boolean) {
    const room = this.room();
    const text = raw.trim();
    if (
      this.disposed ||
      !room ||
      root.rid !== room.id ||
      (room.encrypted && !this.roomE2EReady(room)) ||
      !text ||
      this.pendingThreads.has(root.id) ||
      !this.canPost()
    ) {
      return false;
    }
    const rid = room.id;
    const tmid = root.id;
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    this.pendingThreads.add(tmid);
    this.threadSending.set(true);
    this.error.set(null);
    try {
      let message: Message;
      if (room.encrypted) {
        const encrypted = await this.e2e.encryptForRoom(rid, text);
        if (!encrypted) return false;
        const sent = await this.client.sendEncrypted(rid, id, encrypted, { tmid, tshow: alsoSend });
        message = { ...sent, text, placeholder: undefined, decrypted: true };
      } else {
        message = await this.client.send(rid, id, text, { tmid, tshow: alsoSend });
      }
      if (this.disposed || this.status() === "expired") return false;
      if (this.threadDraft(tmid).trim() === text) this.setThreadDraft(tmid, "");
      if (this.selected() !== rid || (room.encrypted && !this.roomE2EReady())) return false;
      let nextCount = (root.tcount ?? 0) + 1;
      if (this.activeThread()?.id === tmid) {
        this.threadItems.set(mergeMessages(this.threadItems(), [message], rid));
        nextCount = Math.max(nextCount, this.threadItems().length);
      }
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
      this.pendingThreads.delete(tmid);
      if (!this.disposed && (this.activeThread()?.id === tmid || this.pendingThreads.size === 0)) {
        this.threadSending.set(
          this.activeThread() ? this.pendingThreads.has(this.activeThread()!.id) : false,
        );
      }
    }
  }

  async uploadThreadFile(root: Message, file: File, description = "") {
    const room = this.room();
    if (
      this.disposed ||
      !room ||
      root.rid !== room.id ||
      room.encrypted ||
      !this.canPost() ||
      this.pendingThreads.has(root.id)
    )
      return false;
    const rid = room.id;
    const tmid = root.id;
    this.pendingThreads.add(tmid);
    this.threadSending.set(true);
    this.error.set(null);
    try {
      const message = await this.client.upload(rid, file, description.trim(), tmid);
      if (this.disposed || this.status() === "expired") return false;
      if (description.trim() && this.threadDraft(tmid).trim() === description.trim())
        this.setThreadDraft(tmid, "");
      if (this.selected() !== rid || this.room()?.encrypted) return false;
      let nextCount = (root.tcount ?? 0) + 1;
      if (this.activeThread()?.id === tmid) {
        this.threadItems.set(mergeMessages(this.threadItems(), [message], rid));
        nextCount = Math.max(nextCount, this.threadItems().length);
      }
      const nextUsers = [...new Set([...(root.replies ?? []), this.me.id])];
      const updatedRoot: Message = {
        ...root,
        tcount: nextCount,
        tlm: message.time,
        replies: nextUsers,
        updated: Math.max(root.updated, message.time),
      };
      this.receive([updatedRoot]);
      if (this.activeThread()?.id === tmid) this.activeThread.set(updatedRoot);
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e, room.name));
      return false;
    } finally {
      this.pendingThreads.delete(tmid);
      if (!this.disposed) {
        this.threadSending.set(
          this.activeThread() ? this.pendingThreads.has(this.activeThread()!.id) : false,
        );
      }
    }
  }

  async editThreadMessage(message: Message, raw: string) {
    const text = raw.trim();
    if (!text || !this.canEdit(message)) return false;
    try {
      const updated = await this.client.edit(message.rid, message.id, text);
      if (this.disposed || this.selected() !== message.rid) return false;
      this.patchMessageLocal(updated);
      return true;
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
      return false;
    }
  }

  private patchMessageLocal(updated: Message) {
    if (updated.rid !== this.selected()) return;
    this.items.update((list) => list.map((m) => (m.id === updated.id ? updated : m)));
    this.threadItems.update((list) => list.map((m) => (m.id === updated.id ? updated : m)));
    if (this.activeThread()?.id === updated.id) this.activeThread.set(updated);
    this.scheduleCacheSave();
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
      const updated: Message = { ...root, replies };
      this.patchMessageLocal(updated);
      this.threadList.update((list) => list.map((item) => (item.id === root.id ? updated : item)));
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
    }
  }

  async remove(message: Message) {
    if (!this.canDelete(message)) return;
    try {
      await this.client.remove(message.rid, message.id);
      if (this.disposed || this.selected() !== message.rid) return;
      if (this.editing()?.id === message.id) this.cancelEdit();
      this.removed.add(message.id);
      this.items.update((list) => list.filter((m) => m.id !== message.id));
      this.threadItems.update((list) => list.filter((m) => m.id !== message.id));
      this.scheduleCacheSave();
    } catch (e) {
      if (!this.disposed) this.error.set(reason(e));
    }
  }

  async react(message: Message, emoji: string) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.room()?.encrypted ||
      message.placeholder ||
      (message.systemType && message.systemType !== "e2e")
    )
      return;
    const username = this.me.profile.username;
    if (!username) return;
    const { next, shouldReact } = toggleReactionMap(message.reactions, emoji, username, this.me.name);
    const optimistic: Message = { ...message, reactions: next };
    this.patchMessageLocal(optimistic);
    try {
      await this.client.react(message.id, emoji, shouldReact);
    } catch (e) {
      if (!this.disposed) {
        this.patchMessageLocal(message);
        this.error.set(reason(e));
      }
    }
  }

  private static formatRole(role: string): string {
    switch (role.toLowerCase()) {
      case "owner":
        return "Owner";
      case "leader":
        return "Leader";
      case "moderator":
        return "Moderator";
      case "admin":
        return "Admin";
      case "bot":
        return "Bot";
      case "app":
        return "App";
      default:
        return role.charAt(0).toUpperCase() + role.slice(1);
    }
  }

  roomRolesOf(uid: string): string[] {
    if (!uid) return [];
    return this.roomRoles()[uid] ?? [];
  }

  workspaceRolesOf(uid: string): string[] {
    if (!uid || uid !== this.me.id) return [];
    const ignored = new Set(["user", "livechat-agent", "livechat-manager"]);
    return (this.me.roles ?? [])
      .filter((r) => !ignored.has(r.toLowerCase()))
      .map((r) => Workspace.formatRole(r));
  }

  private async loadRoomRoles(rid: string) {
    if (!rid || this.disposed || this.status() === "expired" || this.roomRolesLoaded.has(rid)) return;
    this.roomRolesLoaded.add(rid);
    try {
      const entries = await this.client.roomRoles(rid);
      if (this.disposed) return;
      const map: Record<string, string[]> = {};
      for (const entry of entries) {
        if (entry.username && entry.name && entry.name !== entry.username) {
          this.knownNames.set(entry.username, entry.name);
        }
        const formatted = [...new Set(entry.roles.map((r) => Workspace.formatRole(r)))];
        if (formatted.length) map[entry.uid] = formatted;
      }
      this.roomRolesCache.set(rid, map);
      if (this.selected() === rid) this.roomRoles.set(map);
    } catch {
      // Optional endpoint on restricted or older servers; omit badges silently.
    }
  }

  displayNameOf(username: string): string | undefined {
    if (!username) return undefined;
    if (this.me.profile.username === username && this.me.name) return this.me.name;
    const cached = this.knownNames.get(username);
    if (cached) return cached;
    for (const m of this.items()) {
      if (m.username === username && m.author && m.author !== username) {
        this.knownNames.set(username, m.author);
        return m.author;
      }
    }
    for (const m of this.threadItems()) {
      if (m.username === username && m.author && m.author !== username) {
        this.knownNames.set(username, m.author);
        return m.author;
      }
    }
    return undefined;
  }

  async getUserProfile(username: string): Promise<UserProfileInfo> {
    if (this.disposed || this.status() === "expired") {
      throw new RequestError(0, "error.network");
    }
    const key = username.trim();
    const cached = this.userProfiles.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.request;
    this.userProfiles.delete(key);
    const presenceAtRequest = this.peerPresenceByUsername(username);
    const entry: { request: Promise<UserProfileInfo>; expiresAt: number } = {
      expiresAt: Infinity,
      request: this.client.userInfo(username).then(
        (profile) => {
          entry.expiresAt = Date.now() + 60_000;
          if (
            this.userProfiles.get(key) === entry &&
            this.peerPresenceByUsername(profile.username) === presenceAtRequest
          ) {
            this.recordPeerPresence({
              id: profile.id,
              username: profile.username,
              status: profile.status,
              text: profile.statusText,
            });
          }
          return profile;
        },
        (error: unknown) => {
          if (this.userProfiles.get(key) === entry) this.userProfiles.delete(key);
          throw error;
        },
      ),
    };
    this.userProfiles.set(key, entry);
    if (this.userProfiles.size > 64) {
      const oldest = this.userProfiles.keys().next().value;
      if (oldest !== undefined) this.userProfiles.delete(oldest);
    }
    return entry.request;
  }

  async loadReactionNames(message: Message) {
    if (this.disposed || this.cachedOffline() || this.status() === "expired" || !message.reactions) return;
    const entries = Object.entries(message.reactions);
    if (!entries.length) return;
    const self = this.me.profile.username;
    const needsCustom = entries.some(([emoji]) => reactionGlyph(emoji) === emoji);
    if (needsCustom && !this.emojisLoaded) void this.loadCustomEmojis();
    const needsNames = entries.some(([, data]) => {
      const others = data.usernames.filter((u) => u !== self);
      return others.length > 0 && (!data.names || data.names.length < data.usernames.length);
    });
    if (!needsNames) return;
    const sig = entries.map(([k, v]) => `${k}:${v.usernames.join(",")}`).join("|");
    if (this.reactionNamesFetched.get(message.id) === sig || this.reactionNamesPending.has(message.id)) {
      return;
    }
    this.reactionNamesPending.add(message.id);
    try {
      const full = await this.client.getMessage(message.id);
      if (this.disposed) return;
      this.reactionNamesFetched.set(message.id, sig);
      if (!full?.reactions) return;
      for (const [, data] of Object.entries(full.reactions)) {
        if (!data.names) continue;
        for (let i = 0; i < data.usernames.length; i++) {
          const u = data.usernames[i];
          const n = data.names[i];
          if (u && n && n !== u) this.knownNames.set(u, n);
        }
      }
      const current = this.items().find((m) => m.id === message.id);
      if (current && current.reactions) {
        this.patchMessageLocal({ ...current, reactions: full.reactions });
      }
    } catch {
      // Fall back silently to locally known display names / @usernames.
    } finally {
      this.reactionNamesPending.delete(message.id);
    }
  }

  async togglePin(message: Message) {
    if (!this.canPin(message)) return false;
    const nextPinned = !message.pinned;
    try {
      await this.client.pin(message.id, nextPinned);
      if (this.disposed) return false;
      this.patchMessageLocal({
        ...message,
        pinned: nextPinned,
        pinnedBy: nextPinned ? this.me.profile.username : undefined,
      });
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
      this.patchMessageLocal({
        ...message,
        starredIds: ids.length ? ids : undefined,
      });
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
    const list = this.items();
    const idx = list.findIndex((m) => m.id === message.id);
    const count = idx >= 0 ? list.length - idx : 1;
    try {
      await this.reading.get(message.rid);
      if (this.disposed) return false;
      await this.client.markUnread(message.id);
      if (this.disposed) return false;
      if (this.selected() === message.rid) this.manuallyUnreadRoomId = message.rid;
      this.patchRoom(message.rid, { unread: count, alert: true, lastSeen: Math.max(0, message.time - 1) });
      this.scheduleCacheSave();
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
    const extras = this.extraFiles();
    if (this.disposed || (!text && !file && !extras.length) || !room || this.sending() || !this.canPost())
      return;
    const rid = room.id;
    const editing = this.editing();
    if (editing && !this.canEdit(editing)) {
      this.error.set({ key: "error.forbidden", room: room.name });
      return;
    }
    const quoted = editing ? null : this.quoting();
    // Never upload unencrypted attachments in E2EE rooms.
    if (room.encrypted && (file || extras.length)) {
      this.file.set(null);
      this.fileCaption.set("");
      this.extraFiles.set([]);
      this.error.set({ key: "error.forbidden", room: room.name });
      return;
    }
    const command =
      !room.encrypted && !editing && !file && !extras.length && !quoted
        ? /^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i.exec(text)
        : null;
    const wireText = quoted ? `[ ](${quoteLink(this.client.base, room, quoted.id)}) ${text}` : text;
    const id = editing?.id || crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    this.activity.stopTyping();
    this.pending.add(rid);
    this.sending.set(true);
    this.error.set(null);
    let runningCommand = false;
    let clearDraft = false;
    try {
      // Keep the room busy during discovery as well as execution.
      if (command && !this.commandsLoaded) {
        await this.loadCommands();
        if (this.disposed || this.status() === "expired") return;
        const target = this.rooms().find((r) => r.id === rid);
        if (!canPostInRoom(this.me, target, this.permissions()))
          throw new RequestError(403, "error.forbidden");
      }
      let message: Message | undefined;
      const cmd = command?.[1].toLowerCase();
      if (cmd && this.commands().some((c) => c.command.toLowerCase() === cmd)) {
        runningCommand = true;
        await this.client.runCommand(cmd, rid, (command?.[2] ?? "").trim());
      } else if (file || extras.length) {
        this.activity.startUpload(rid);
        const queue: { file: File; caption: string; extraId?: string }[] = [];
        if (file) queue.push({ file, caption: this.fileCaption().trim() });
        for (const item of extras) {
          queue.push({
            file: item.file,
            caption: item.description.trim(),
            extraId: item.id,
          });
        }
        for (const entry of queue) {
          const target = this.rooms().find((r) => r.id === rid);
          if (!canPostInRoom(this.me, target, this.permissions()))
            throw new RequestError(403, "error.forbidden");
          const usesDraft = entry === queue[0] && !entry.caption;
          const uploaded = await this.client.upload(rid, entry.file, usesDraft ? wireText : entry.caption);
          if (this.disposed || this.status() === "expired") return;
          // The first successful upload already consumed its caption, even if a later file fails.
          if (usesDraft) clearDraft = true;
          if (rid === this.selected()) this.receive([uploaded]);
          if (entry.extraId) this.removeStagedFile(entry.extraId);
          else if (file && file === this.file()) {
            this.file.set(null);
            this.fileCaption.set("");
          }
        }
        return;
      } else if (room.encrypted) {
        const encrypted = await this.e2e.encryptForRoom(rid, wireText);
        if (!encrypted) throw new RequestError(0, "error.forbidden");
        const sent = await this.client.sendEncrypted(rid, id, encrypted);
        message = { ...sent, text: wireText, placeholder: undefined, decrypted: true };
      } else if (editing) message = await this.client.edit(rid, id, text);
      else message = await this.client.send(rid, id, wireText);
      if (this.disposed || this.status() === "expired") return;
      if (message && rid === this.selected()) this.receive([message]);
      clearDraft = true;
    } catch (e) {
      if (this.disposed || this.status() === "expired") return;
      if (
        rid === this.selected() &&
        this.items().some((m) => m.id === id && m.uid === this.me.id && m.text === wireText)
      ) {
        clearDraft = true;
      } else {
        const err = reason(e, room.name);
        this.error.set(err);
        if (
          !runningCommand &&
          !editing &&
          !file &&
          !extras.length &&
          !room.encrypted &&
          this.rooms().some((r) => r.id === rid && !r.encrypted) &&
          (err.key === "error.network" || err.key === "error.sendUnconfirmed")
        ) {
          const queued: QueuedMessage = {
            id,
            rid,
            text: wireText,
            status: "failed",
            error: err.key,
            createdAt: Date.now(),
          };
          this.outbox.update((list) => [...list.filter((q) => q.id !== id), queued]);
          saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
          clearDraft = true;
        }
      }
    } finally {
      if (clearDraft && !this.disposed && this.status() !== "expired") {
        if (rid === this.selected()) {
          if (editing) {
            if (this.editing()?.id === editing.id) this.cancelEdit();
          } else {
            if (quoted && this.quoting()?.id === quoted.id) this.cancelQuote();
            if (this.draft() === draft) this.replaceDraft(null);
          }
        }
        if (!editing && this.drafts.get(rid) === draft) this.drafts.delete(rid);
        if (quoted && this.quotes.get(rid)?.id === quoted.id) this.quotes.delete(rid);
        this.scheduleDraftSave();
      }
      if (file || extras.length) this.activity.finishUpload(rid);
      this.pending.delete(rid);
      if (this.selected() === rid) this.sending.set(false);
    }
  }

  close() {
    this.disposed = true;
    this.userProfiles.clear();
    ++this.generation;
    clearTimeout(this.refreshTimer);
    clearTimeout(this.cacheTimer);
    clearTimeout(this.draftTimer);
    clearTimeout(this.readingTimer);
    this.clearThreadTyping();
    this.e2e.lock();
    this.avatarFetched.clear();
    this.avatarOrder.length = 0;
    this.avatars.set({});
    this.activity.close();
    this.connection?.stop();
    this.client.dispose();
  }
}
