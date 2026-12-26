import { conference } from "./conference";
import type { RingEvent } from "./desktopAlerts";
import { MediaCallController } from "./mediaCall";
import type { OfflineQuery } from "./offline";
import { SupportPolicy } from "./lifecycle";
import { AppActions } from "./appActions";
import { MediaUse } from "./devices";
import { AccountCalendar } from "./calendar";
import { batch, computed, signal } from "nsh";
import type { RichNodeJSON } from "nsh/base";
import { reserveLoginLink, type LoginLink } from "./accountLinks";
import { RoomActivity } from "./activity";
import {
  buildWorkspaceCache,
  offlineHistory,
  dropLocalMessages,
  clearWorkspaceCache,
  loadWorkspaceCache,
  saveWorkspaceCache,
  type WorkspaceCache,
} from "./cache";
import {
  clearWorkspaceDrafts,
  loadWorkspaceDrafts,
  saveWorkspaceDrafts,
  observeDrafts,
  type DraftBundle,
  type DraftCursor,
} from "./drafts";
import { maxDownloadBytes } from "./export";
import { WorkspaceE2E, wrapRoomKeyForPublicKey, type SealedFile } from "./e2e";
import { exportAccess } from "./export";
import { logEvent } from "./logger";
import { notificationQuickReplyEnabled } from "./preferences";
import { allowedUploadType, maxAttachmentBytes } from "./images";
import {
  canDeleteMessage,
  canEditMessage,
  canPinMessage,
  canPostInRoom,
  canPruneMessages,
  canStarMessage,
  type WorkspacePermissions,
} from "./permissions";
import {
  clearQueuedMessages,
  loadQueuedMessages,
  saveQueuedMessages,
  type QueuedMessage,
} from "./queue";
import { reactionGlyph, toggleReactionMap } from "./reactions";
import { messageDocument, messageSource, taskUpdate } from "./richText";
import type { ReadingPosition, SavedSession, SidebarGroup } from "./sessions";
import type { Notice } from "./language";
import {
  Client,
  combineBadges,
  hasRoomUnread,
  roomBadge,
  catchupNotification,
  decodeDeletion,
  mergeMessages,
  removedMessage,
  quoteLink,
  reason,
  RequestError,
  workspaceURL,
  type JoinState,
  type AccountPolicy,
  type CustomEmojiItem,
  type CustomStatusItem,
  type Identity,
  type IncomingNotification,
  type LiveConnection,
  type Message,
  type MessageAction,
  type MessageDeletion,
  withoutAttachments,
  type Presence,
  type Room,
  type SlashCommandItem,
  type Status,
  type UserProfileInfo,
} from "./protocol";

export class AccountSetupRequired extends Error {
  constructor(
    readonly client: Client,
    readonly identity: Identity,
  ) {
    super("Account setup required");
  }
}

export interface WorkspaceHooks {
  onRing?: (workspace: Workspace, event: RingEvent) => void;
  onNotification?: (workspace: Workspace, notification: IncomingNotification) => void;
  onSessionChange?: () => void;
  onExpired?: (workspace: Workspace) => void;
  onDismissNotifications?: (
    workspace: Workspace,
    rid: string,
    ids?: ReadonlySet<string>,
    keepThreads?: readonly string[],
  ) => void;
  onManualStatusChange?: (workspace: Workspace) => void;
}

export interface StagedAttachment {
  id: string;
  file: File;
  name: string;
  description: string;
}

function sameReceipt(a: Room, b: Room) {
  return (
    a.unread === b.unread &&
    !!a.alert === !!b.alert &&
    (a.userMentions ?? 0) === (b.userMentions ?? 0) &&
    (a.groupMentions ?? 0) === (b.groupMentions ?? 0) &&
    a.lastMessageTime === b.lastMessageTime &&
    a.lastSeen === b.lastSeen
  );
}

// A subscription snapshot may have left the server before our read receipt
// arrived. Keep confirmed local changes only for the unchanged message range.
function reconcileReceipts(then: Room, live: Room, incoming: Room) {
  if (then === live || then.lastMessageTime !== incoming.lastMessageTime) {
    return incoming;
  }
  const next = { ...incoming };
  if (sameReceipt(then, incoming) && !sameReceipt(then, live)) {
    next.unread = live.unread;
    next.alert = live.alert;
    next.userMentions = live.userMentions;
    next.groupMentions = live.groupMentions;
    next.lastSeen = live.lastSeen;
  }
  if (then.unreadThreads?.length && then.unreadThreads !== live.unreadThreads) {
    const read = new Set(then.unreadThreads.filter((id) => !live.unreadThreads?.includes(id)));
    next.unreadThreads = incoming.unreadThreads?.filter((id) => !read.has(id));
    next.mentionedThreads = incoming.mentionedThreads?.filter((id) => !read.has(id));
  }
  return next;
}

export class Workspace {
  readonly rooms = signal<Room[]>([]);
  readonly joinRequests = signal(new Map<string, JoinState>());
  private joining = new Set<string>();
  readonly selected = signal("");
  readonly mailUnsubscribed = signal("");
  readonly groups = signal<SidebarGroup[]>([]);
  setGroups(groups: SidebarGroup[]) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    this.groups.set(groups);
    this.hooks?.onSessionChange?.();
  }

  moveGroup(id: string, target: string) {
    const groups = this.groups().slice();
    const index = groups.findIndex((g) => g.id === id);
    const to = groups.findIndex((g) => g.id === target);
    if (index < 0 || to < 0 || index === to) {
      return;
    }
    groups.splice(to, 0, ...groups.splice(index, 1));
    this.setGroups(groups);
  }

  assignGroup(rid: string, id?: string) {
    if (
      !this.rooms().some((room) => room.id === rid) ||
      (id && !this.groups().some((group) => group.id === id))
    ) {
      return;
    }
    this.setGroups(
      this.groups().map((group) => ({
        ...group,
        roomIds:
          group.id === id
            ? [...new Set([...group.roomIds, rid])]
            : group.roomIds.filter((key) => key !== rid),
      })),
    );
  }

  readonly items = signal<Message[]>([]);
  readonly status = signal<Status>("connecting");
  readonly disconnectCause = signal<"network" | "server" | undefined>();
  readonly policy = signal<AccountPolicy>({});
  readonly avatar = signal("");
  readonly presence = signal<Presence>("online");
  readonly statusText = signal("");
  readonly changingStatus = signal(false);
  readonly statusError = signal<Notice | null>(null);
  readonly calendar: AccountCalendar;
  readonly abacEnabled = signal(false);
  readonly setupPending = signal(false);
  readonly serverVersion = signal("");
  readonly brandIcon = signal("");
  private iconPath = "";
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
  private readonly reactionNamesFetched = new Map<string, string>();
  private reactionNamesPending = new Set<string>();
  private readonly knownNames = new Map<string, string>();
  private readonly userProfiles = new Map<
    string,
    { request: Promise<UserProfileInfo>; value?: UserProfileInfo; expiresAt: number }
  >();
  private serverMetaLoaded = false;
  private serverMetaRequest = 0;
  private draftTimer?: number;
  private readonly identity;
  private profileRequest = 0;
  private statusVersion = 0;
  private nextPresence?: { value: Presence; resolve: (saved: boolean) => void };
  private statusRetry?: { timer: number; finish: () => void };
  private statusExpiryTimer?: number;
  readonly loading = signal(false);
  readonly historyReady = signal(false);
  readonly error = signal<Notice | null>(null);
  readonly previous = signal("");
  readonly draft = signal<RichNodeJSON | null>(null);
  readonly outgoing = computed(() => messageSource(this.draft()));
  readonly composerVersion = signal(0);
  focusedComposerRoom = "";
  threadSelection?: { id: string; start: number; end: number };
  readonly editing = signal<Message | null>(null);
  readonly quoting = signal<Message | null>(null);
  readonly quoteCount = signal(0);
  readonly sending = signal(false);
  readonly file = signal<File | null>(null);
  readonly fileCaption = signal("");
  readonly fileName = signal("");
  readonly uploading = signal<{
    rid: string;
    index: number;
    total: number;
    name: string;
    percent?: number;
  } | null>(null);
  private uploadControllers = new Map<string, AbortController>();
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
  readonly threadProgress = signal<{ tmid: string; percent: number } | null>(null);
  readonly threadList = signal<Message[]>([]);
  readonly threadParticipants = signal<Record<string, { username: string; name: string }>>({});
  private readonly readingThreads = new Set<string>();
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
  private readonly roomRolesVersion = new Map<string, number>();
  private permissionRequest = 0;
  private cache: WorkspaceCache | null = null;
  private archiveChanges = new Map<string, Message>();
  private cacheTimer?: number;
  readonly mediaUse = new MediaUse();
  readonly mediaCall: MediaCallController;
  readonly apps = new AppActions(this);
  readonly supportPolicy: SupportPolicy;
  readonly activity = new RoomActivity((rid, actions) => {
    this.connection?.publishActivity(rid, this.activityName(), actions);
  });

  private drafts = new Map<string, RichNodeJSON>();
  private cursors = new Map<string, DraftCursor>();
  draftCursor(rid: string) {
    return this.editing() ? undefined : this.cursors.get(rid);
  }

  rememberCursor(rid: string, cursor: DraftCursor) {
    if (this.disposed || this.editing() || this.selected() !== rid || this.sending()) {
      return;
    }
    const previous = this.cursors.get(rid);
    if (previous?.anchor === cursor.anchor && previous.head === cursor.head) {
      return;
    }
    this.cursors.set(rid, cursor);
    this.scheduleDraftSave();
  }

  private quotes = new Map<string, Message[]>();
  private threadDrafts = new Map<string, { rid: string; text: string }>();
  private pendingThreads = new Set<string>();
  private flushingOutbox = false;
  private threadRequest = 0;
  private threadOffset = 0;
  private threadListRequest = 0;
  private readonly avatars = signal<Record<string, string>>({});
  private readonly avatarRequests = new Map<string, Promise<string>>();
  private readonly avatarOrder: string[] = [];
  private connection?: LiveConnection;
  private hooks?: WorkspaceHooks;
  private generation = 0;
  private jumpRequest = 0;
  private roomRequest = 0;
  private refreshTimer?: number;
  private reading = new Map<string, Promise<void>>();
  private readingPositions = new Map<string, ReadingPosition>();
  private threadPositions = new Map<string, ReadingPosition>();
  private readingTimer?: number;
  // Keep an explicit unread flag while the user stays in that room.
  private manuallyUnreadRoomId = "";
  private disposed = false;
  private pending = new Set<string>();
  private lastHistory = 0;
  private removed = new Map<string, "hidden" | "notice">();
  private removedFiles = new Set<string>();
  private verifyingSession = false;
  private accessTimer?: number;
  private accessVersion = 0;
  private deferredHistory = false;
  private reconnectingRoom = "";
  private pendingReconnectSync = false;
  private pendingOutboxFlush = false;
  private pendingOfflineOnline = false;
  private reconnectPrep?: Promise<void>;
  readonly accessChanging = signal(false);
  readonly lastDeletion = signal<MessageDeletion | null>(null);

  constructor(
    private readonly host: string,
    me: Identity,
    readonly client: Client,
  ) {
    this.supportPolicy = new SupportPolicy(client.base);
    this.calendar = new AccountCalendar(client, client.base + "|" + me.id);
    this.e2e = new WorkspaceE2E(client.base);
    this.mediaCall = new MediaCallController(this);
    this.identity = signal(me);
    this.presence.set(me.presence);
    this.statusText.set(me.statusText);
  }

  isAdmin() {
    return !!this.me.roles?.includes("admin");
  }

  allowed(permission: string, room?: Room, fallback = false) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.cachedOffline() ||
      this.accessChanging()
    ) {
      return false;
    }
    const grants = this.permissions()?.grants?.get(permission);
    if (!grants) {
      return fallback;
    }
    return grants.some((role) => this.me.roles?.includes(role) || room?.roles?.includes(role));
  }

  sitePermission(permission: string) {
    return this.allowed(
      permission,
      undefined,
      this.isAdmin() && !this.permissions()?.grants?.size,
    );
  }

  accessAdmin(scope: "rooms" | "definitions") {
    return (
      this.abacEnabled() &&
      this.sitePermission("abac-management") &&
      this.sitePermission(
        scope === "rooms" ? "manage-abac-admin-rooms" : "manage-abac-admin-room-attributes",
      )
    );
  }

  manageAccess(room: Room) {
    return (
      this.abacEnabled() &&
      room.private &&
      !room.prid &&
      !room.federated &&
      !room.abacAttributesRedacted &&
      room.section !== "direct" &&
      (this.accessAdmin("rooms") || this.allowed("edit-room-abac-attributes", room))
    );
  }

  canOpenConsole() {
    return (
      this.isLivechatAgent() ||
      this.accessAdmin("definitions") ||
      this.accessAdmin("rooms") ||
      [
        "view-statistics",
        "access-permissions",
        "send-mail",
        "manage-user-status",
        "view-logs",
        "view-livechat-business-hours",
        "view-livechat-manager",
        "manage-livechat-agents",
        "manage-livechat-departments",
        "manage-livechat-sla",
        "manage-livechat-priorities",
        "manage-livechat-monitors",
        "manage-livechat-tags",
        "add-livechat-department-agents",
        "manage-livechat-managers",
        "manage-oauth-apps",
        "manage-incoming-integrations",
        "manage-outgoing-integrations",
        "manage-own-incoming-integrations",
        "manage-own-outgoing-integrations",
        "manage-email-inbox",
        "manage-emoji",
        "manage-sounds",
        "view-canned-responses",
        "view-import-operations",
        "run-import",
        "manage-cloud",
        "view-user-administration",
        "view-room-administration",
        "view-privileged-setting",
        "view-moderation-console",
        "view-device-management",
        "can-audit",
        "can-audit-log",
      ].some((key) => this.sitePermission(key))
    );
  }

  async refreshAccess() {
    const [grants, profile] = await Promise.all([
      this.refreshPermissions(),
      this.refreshProfile(),
    ]);
    return !!grants && !!profile;
  }

  // A role event invalidates authorization immediately. Only a complete and
  // current snapshot may re-enable privileged actions.
  invalidateAccess(rid?: string, badgesOnly = false) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    if (rid) {
      this.bumpRoomRoles(rid);
      this.roomRolesCache.delete(rid);
      if (this.selected() === rid) {
        void this.loadRoomRoles(rid);
      }
    }
    if (badgesOnly) {
      return;
    }
    const version = ++this.accessVersion;
    this.apps.cancel();
    this.accessChanging.set(true);
    this.client.invalidateGrants();
    clearTimeout(this.accessTimer);
    const refresh = async (attempt: number) => {
      if (this.disposed || version !== this.accessVersion || this.status() === "expired") {
        return;
      }
      const [access, rooms] = await Promise.all([
        this.refreshAccess().catch(() => false),
        this.refreshRooms(),
      ]);
      if (this.disposed || version !== this.accessVersion || this.status() === "expired") {
        return;
      }
      if (access && rooms) {
        this.accessChanging.set(false);
      } else if (attempt < 3) {
        this.accessTimer = setTimeout(() => void refresh(attempt + 1), 500 * 2 ** attempt);
      } else {
        this.error.set({ key: "error.network" });
      }
    };
    this.accessTimer = setTimeout(() => void refresh(0), 250);
  }

  activateHistory() {
    if (!this.deferredHistory || this.disposed) {
      return;
    }
    this.deferredHistory = false;
    const room = this.room();
    if (!room || this.cachedOffline()) {
      return;
    }
    if (room.section !== "direct") {
      void this.loadRoomRoles(room.id);
    }
    if (!room.encrypted || this.roomKeyReady()) {
      this.connection?.select(room.id, room.encrypted ? room.e2eKeyId : undefined);
      void this.load();
    } else {
      void this.syncE2EState();
    }
  }

  isLivechatAgent() {
    return this.allowed(
      "view-l-room",
      undefined,
      !!this.me.roles?.some((role) =>
        ["livechat-agent", "livechat-manager", "livechat-monitor", "admin"].includes(role),
      ),
    );
  }

  canEditRoom(room = this.room()) {
    if (
      !room ||
      this.disposed ||
      this.accessChanging() ||
      this.status() === "expired" ||
      room.section === "direct"
    ) {
      return false;
    }
    return this.allowed(
      "edit-room",
      room,
      !!(
        this.me.roles?.includes("admin") ||
        room.roles?.includes("owner") ||
        room.roles?.includes("moderator")
      ),
    );
  }

  uploadLimit() {
    const limit = this.policy().FileUpload_MaxFileSize;
    return limit !== undefined && limit >= 0
      ? Math.min(limit, maxAttachmentBytes)
      : maxAttachmentBytes;
  }

  uploadsEnabled(room = this.room()) {
    const policy = this.policy();
    return (
      !!room &&
      (!room.encrypted ||
        (policy.E2E_Enable_Encrypt_Files === true && this.roomE2EReady(room))) &&
      this.uploadLimit() > 0 &&
      policy.FileUpload_Enabled !== false &&
      (room.section !== "direct" || policy.FileUpload_Enabled_Direct !== false)
    );
  }

  private uploadError(file: File, room = this.room()): Notice | null {
    if (!this.uploadsEnabled(room)) {
      return { key: "error.uploadDisabled" };
    }
    if (!file.size) {
      return { key: "error.emptyFile" };
    }
    if (room?.encrypted && file.size > maxDownloadBytes) {
      return { key: "error.sealedSize" };
    }
    if (file.size > this.uploadLimit()) {
      return { key: "error.tooLarge" };
    }
    const policy = this.policy();
    if (
      !allowedUploadType(
        file.type,
        policy.FileUpload_MediaTypeWhiteList,
        policy.FileUpload_MediaTypeBlackList,
      )
    ) {
      return { key: "error.fileType" };
    }
    return null;
  }

  stageFile(file: File, description = "") {
    const error = this.uploadError(file);
    if (error) {
      this.error.set(error);
      return;
    }
    if (!this.file() && !this.extraFiles().length) {
      this.fileName.set(file.name);
      this.fileCaption.set(description);
      this.file.set(file);
      return;
    }
    this.extraFiles.update((list) => [
      ...list,
      { id: crypto.randomUUID(), file, name: file.name, description },
    ]);
  }

  cancelUpload() {
    this.uploadControllers.get(this.selected())?.abort();
  }

  removeStagedFile(id: string) {
    this.extraFiles.update((list) => list.filter((item) => item.id !== id));
  }

  updateStagedFile(id: string, changes: { name?: string; description?: string }) {
    this.extraFiles.update((list) =>
      list.map((item) => (item.id === id ? { ...item, ...changes } : item)),
    );
  }

  private encryptedRoomIds() {
    return new Set(
      this.rooms()
        .filter((r) => r.encrypted)
        .map((r) => r.id),
    );
  }

  private stopDraftWatch?: () => void;
  private readonly readPeerDrafts = (next: DraftBundle) => this.reconcileDrafts(next);
  private persistedDrafts: DraftBundle = { rooms: {}, threads: {} };
  readonly collisions = signal(
    new Map<string, { rid: string; doc?: RichNodeJSON; text?: string }>(),
  );
  reconcileDrafts(next: DraftBundle) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    const previous = this.persistedDrafts;
    const pending = new Map(this.collisions());
    this.persistedDrafts = next;
    for (const room of this.rooms()) {
      const rid = room.id;
      if (room.encrypted) {
        continue;
      }
      const active = this.selected() === rid;
      const mine =
        active && !this.editing() ? (this.draft() ?? undefined) : this.drafts.get(rid);
      const doc = next.rooms[rid];
      const prior = previous.rooms[rid];
      const key = "room:" + rid;
      if (JSON.stringify(doc) === JSON.stringify(mine)) {
        pending.delete(key);
      } else if (JSON.stringify(doc) !== JSON.stringify(prior)) {
        if (active || JSON.stringify(mine) !== JSON.stringify(prior)) {
          pending.set(key, { rid, doc });
        } else if (doc) {
          this.drafts.set(rid, doc);
        } else {
          this.drafts.delete(rid);
        }
      }
    }
    for (const id of new Set([
      ...Object.keys(previous.threads),
      ...Object.keys(next.threads),
    ])) {
      const remote = next.threads[id];
      const old = previous.threads[id];
      const rid = remote?.rid || old?.rid;
      if (!rid || !this.rooms().some((r) => r.id === rid && !r.encrypted)) {
        continue;
      }
      const key = "thread:" + id;
      const mine = this.threadDraft(id);
      const text = remote?.text ?? "";
      if (text === mine) {
        pending.delete(key);
      } else if (text !== (old?.text ?? "")) {
        if (this.activeThread()?.id === id || mine !== (old?.text ?? "")) {
          pending.set(key, { rid, text });
        } else if (remote) {
          this.threadDrafts.set(id, remote);
        } else {
          this.threadDrafts.delete(id);
        }
      }
    }
    this.collisions.set(pending);
    this.syncDraftRoomIds();
  }

  resolveDraft(key: string, other: boolean) {
    const choice = this.collisions().get(key);
    if (
      !choice ||
      this.disposed ||
      choice.rid !== this.selected() ||
      this.room()?.encrypted ||
      this.editing()
    ) {
      return;
    }
    const next = new Map(this.collisions());
    next.delete(key);
    this.collisions.set(next);
    if (other) {
      if (key.startsWith("thread:")) {
        this.setThreadDraft(key.slice(7), choice.text ?? "");
      } else {
        this.cancelQuote();
        this.cursors.delete(choice.rid);
        this.replaceDraft(choice.doc ?? null);
      }
    }
    this.scheduleDraftSave();
  }

  private scheduleDraftSave() {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    this.syncDraftRoomIds();
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => void this.flushDrafts(), 350);
  }

  async flushDrafts() {
    clearTimeout(this.draftTimer);
    if (this.disposed || this.status() === "expired") {
      return;
    }
    const snapshot = new Map(this.drafts);
    const currentRid = this.selected();
    const currentDraft = this.draft();
    if (currentRid && !this.editing()) {
      if (currentDraft) {
        snapshot.set(currentRid, currentDraft);
      } else {
        snapshot.delete(currentRid);
      }
    }
    const threads = new Map(this.threadDrafts);
    const cursors = new Map(this.cursors);
    const quotes = new Map(this.quotes);
    // Unresolved slots keep the other window's value on disk. Edits to
    // independent rooms must still persist while the user decides.
    for (const [key, c] of this.collisions()) {
      if (key.startsWith("thread:")) {
        const id = key.slice(7);
        if (c.text) {
          threads.set(id, { rid: c.rid, text: c.text });
        } else {
          threads.delete(id);
        }
      } else {
        if (c.doc) {
          snapshot.set(c.rid, c.doc);
        } else {
          snapshot.delete(c.rid);
        }
        cursors.delete(c.rid);
        quotes.delete(c.rid);
      }
    }
    this.persistedDrafts = {
      rooms: Object.fromEntries(snapshot),
      threads: Object.fromEntries(threads),
    };
    await saveWorkspaceDrafts(
      this.key,
      snapshot,
      threads,
      this.encryptedRoomIds(),
      cursors,
      quotes,
      this.readPeerDrafts,
    );
  }

  async loadServerMeta(force = false) {
    if ((!force && this.serverMetaLoaded) || this.disposed || this.cachedOffline()) {
      return;
    }
    const request = ++this.serverMetaRequest;
    const [info, pub] = await Promise.all([
      this.client.serverInfo().catch(() => null),
      this.client.publicSettings().catch(() => null),
    ]);
    if (this.disposed || request !== this.serverMetaRequest) {
      return;
    }
    let uniqueId = pub?.uniqueId;
    if (!uniqueId && info && Number.parseInt(info.version, 10) < 7) {
      uniqueId = await this.client.legacySiteId().catch(() => undefined);
      if (this.disposed || request !== this.serverMetaRequest) {
        return;
      }
    }
    void this.supportPolicy.update(info ? { ...info, uniqueId } : undefined).catch(() => {});
    if (info && pub) {
      this.serverMetaLoaded = true;
    }
    if (info && (pub || this.me.outlook)) {
      void this.calendar.bind(info.version, this.me.outlook, pub?.outlook);
    }
    if (info) {
      this.serverVersion.set(info.version);
      this.minimumDesktopVersion.set(info.minimumDesktop);
    }
    if (pub) {
      this.apps.support.set(pub.supportTool ?? "");
      this.abacEnabled.set(pub.abac === true);
      this.setupPending.set(!!pub.setupWizard);
      if (pub.siteName) {
        this.siteName.set(pub.siteName);
      }
      this.autoTranslateEnabled.set(pub.autoTranslateEnabled);
    }
  }

  async loadCommands() {
    if (this.commandsLoaded || this.disposed || this.cachedOffline()) {
      return;
    }
    try {
      const list = await this.client.commandsList();
      if (!this.disposed) {
        this.commandsLoaded = true;
        if (list.length) {
          this.commands.set(list);
        }
      }
    } catch {
      // Allow retrying on subsequent opens after transient failure.
    }
  }

  private loadingEmojis = false;
  async loadCustomEmojis() {
    if (this.loadingEmojis || this.emojisLoaded || this.disposed || this.cachedOffline()) {
      return;
    }
    try {
      this.loadingEmojis = true;
      const list = await this.client.customEmojis();
      if (!this.disposed) {
        this.emojisLoaded = true;
        this.customEmojis.set(list);
      }
    } catch {
      // Allow retrying on subsequent opens after transient failure.
    } finally {
      this.loadingEmojis = false;
    }
  }

  async loadCustomStatuses() {
    if (this.disposed || this.cachedOffline()) {
      return;
    }
    const list = await this.client.customStatuses().catch(() => []);
    if (!this.disposed) {
      this.customStatuses.set(list);
    }
  }

  async syncE2EState() {
    if (this.disposed || this.e2e.isReady()) {
      return;
    }
    const keys = await this.client.fetchE2EKeys().catch(() => null);
    if (!this.disposed) {
      this.e2e.markHasServerKeys(!!keys);
    }
  }

  async unlockE2E(passphrase: string) {
    const keys = await this.client.fetchE2EKeys();
    if (this.disposed || this.status() === "expired") {
      return;
    }
    if (!keys) {
      throw new RequestError(0, "error.e2eNoKeys");
    }
    await this.e2e.unlockWithKeys(this.me.id, keys.publicKey, keys.privateKey, passphrase);
    await this.resumeE2E();
  }

  async initializeE2E(passphrase: string) {
    const prepared = await this.e2e.prepareNewKeys(this.me.id, passphrase);
    await this.client.setE2EKeys(prepared.publicKey, prepared.privateKey);
    if (this.disposed) {
      return;
    }
    prepared.commit();
    await this.resumeE2E();
  }

  private async resumeE2E() {
    if (this.disposed || !this.e2e.isReady()) {
      return;
    }

    // An invite may have arrived before we published our public key.
    if (
      this.rooms().some((r) => r.encrypted && r.e2eKeyId && !r.e2eKey && !r.suggestedE2EKey)
    ) {
      void this.client.requestSubscriptionKeys().catch(() => {});
    }
    const room = this.room();
    if (room?.encrypted) {
      await this.ensureRoomE2EKey(room);
      if (!this.disposed && this.selected() === room.id && this.roomE2EReady()) {
        this.connection?.select(room.id, this.room()?.e2eKeyId);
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
      if (room.encrypted) {
        this.quotes.delete(room.id);
        this.drafts.delete(room.id);
        this.cursors.delete(room.id);
        this.uploadControllers.get(room.id)?.abort();
        for (const [id, entry] of this.threadDrafts) {
          if (entry.rid === room.id) {
            this.threadDrafts.delete(id);
          }
        }
      }
    }
    const room = this.room();
    if (room?.encrypted) {
      this.draft.set(null);
      this.composerVersion.update((v) => v + 1);
      this.file.set(null);
      this.fileName.set("");
      this.fileCaption.set("");
      this.extraFiles.set([]);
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
    const valid = () =>
      !this.disposed &&
      this.rooms().some(
        (r) =>
          r.id === room.id &&
          r.encrypted === room.encrypted &&
          r.e2eKeyId === room.e2eKeyId &&
          r.e2eKey === room.e2eKey &&
          r.suggestedE2EKey === room.suggestedE2EKey,
      );
    const setReady = (val: boolean) => {
      if (valid() && this.selected() === room.id) {
        this.roomKeyReady.set(val);
      }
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
      if (room.oldRoomKeys?.length) {
        void this.e2e.importOldRoomKeys(room.id, room.oldRoomKeys).then((added) => {
          if (!added || this.disposed || this.selected() !== room.id || !this.roomE2EReady()) {
            return;
          }
          const pendingMain = this.items().filter((m) => m.encryptedRaw && !m.decrypted);
          if (pendingMain.length) {
            void this.decryptBatch(room.id, pendingMain).then((list) => {
              if (!this.disposed && this.selected() === room.id && this.roomE2EReady()) {
                this.receive(list);
              }
            });
          }
          const root = this.activeThread()?.id;
          const pendingThread = root
            ? this.threadItems().filter((m) => m.encryptedRaw && !m.decrypted)
            : [];
          if (root && pendingThread.length) {
            void this.decryptBatch(room.id, pendingThread).then((list) => {
              if (
                !this.disposed &&
                this.selected() === room.id &&
                this.activeThread()?.id === root &&
                this.roomE2EReady()
              ) {
                this.threadItems.update((items) => mergeMessages(items, list, room.id));
              }
            });
          }
        });
      }
      void this.shareRoomKeyWithMissingMembers(room.id);
      return true;
    }
    setReady(false);
    let keyStr = room.e2eKey;
    if (room.e2eKeyId && !keyStr?.startsWith(room.e2eKeyId)) {
      keyStr = undefined;
    }
    const suggested = !keyStr && room.suggestedE2EKey;
    if (suggested) {
      keyStr = suggested;
    }
    if (keyStr) {
      const ok = await this.e2e.importRoomKey(
        room.id,
        keyStr,
        room.oldRoomKeys,
        room.e2eKeyId,
        valid,
        suggested ? () => this.client.acceptSuggestedGroupKey(room.id) : undefined,
      );
      if (!ok || !valid() || !this.e2e.hasRoomKey(room.id, room.e2eKeyId)) {
        return false;
      }
      setReady(true);
      void this.shareRoomKeyWithMissingMembers(room.id);
      return true;
    }
    if (!room.e2eKeyId) {
      const created = await this.e2e.prepareRoomKey(room.id);
      if (!created || !valid() || !this.e2e.isReady()) {
        return false;
      }
      try {
        const current = () =>
          !this.disposed &&
          this.e2e.isReady() &&
          this.rooms().some(
            (r) =>
              r.id === room.id && r.encrypted && (!r.e2eKeyId || r.e2eKeyId === created.keyId),
          );
        await this.client.setRoomKeyID(room.id, created.keyId);
        if (!current()) {
          return false;
        }
        await this.client.updateGroupKey(room.id, this.me.id, created.myWrappedKey);
        if (!current()) {
          return false;
        }
        created.commit();
        if (!this.e2e.hasRoomKey(room.id, created.keyId)) {
          return false;
        }
        this.patchRoom(room.id, { e2eKeyId: created.keyId, e2eKey: created.myWrappedKey });
        if (this.selected() === room.id) {
          this.roomKeyReady.set(true);
        }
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

  async shareRoomKeyWithMissingMembers(rid: string) {
    const exported = this.e2e.roomKeyExport(rid);
    const allowed = () =>
      !this.disposed &&
      !this.accessChanging() &&
      this.status() !== "expired" &&
      this.rooms().some(
        (r) => r.id === rid && r.encrypted && (!r.e2eKeyId || r.e2eKeyId === exported?.keyId),
      );
    if (!exported || !allowed()) {
      return;
    }
    const users = await this.client.getUsersOfRoomWithoutKey(rid).catch(() => []);
    if (!users.length || this.disposed) {
      return;
    }
    const list: { _id: string; key: string }[] = [];
    for (const u of users) {
      try {
        const key = await wrapRoomKeyForPublicKey(
          u.publicKey,
          exported.keyId,
          exported.jwkString,
        );
        list.push({ _id: u.id, key });
      } catch {
        // skip invalid user key
      }
    }
    if (list.length && allowed() && this.e2e.hasRoomKey(rid, exported.keyId)) {
      await this.client.provideUsersSuggestedGroupKeys({ [rid]: list }).catch(() => {});
    }
  }

  private async decryptBatch(rid: string, messages: Message[]): Promise<Message[]> {
    if (!this.e2e.hasRoomKey(rid)) {
      return messages;
    }
    return Promise.all(
      messages.map(async (m) => {
        if (!m.encryptedRaw) {
          return m;
        }
        if (m.rid !== rid) {
          return m;
        }
        const plain = await this.e2e.openMessage(rid, m.encryptedRaw, this.client.base);
        if (plain === null || !this.e2e.hasRoomKey(rid) || (!plain.text && !plain.sealed)) {
          return m;
        }
        return { ...m, ...plain, placeholder: undefined, decrypted: true };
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
    return Boolean(
      room?.encrypted && this.roomKeyReady() && this.e2e.hasRoomKey(room.id, room.e2eKeyId),
    );
  }

  canOpenSealed(rid: string, file: SealedFile) {
    return (
      !this.disposed &&
      !this.accessChanging() &&
      this.status() !== "expired" &&
      this.selected() === rid &&
      this.roomE2EReady() &&
      this.e2e.canOpenFile(rid, file)
    );
  }

  async downloadSealed(
    rid: string,
    file: SealedFile,
    signal: AbortSignal,
    limit = maxDownloadBytes,
  ) {
    if (!this.canOpenSealed(rid, file)) {
      throw new RequestError(403, "error.forbidden");
    }
    if ((file.size ?? 0) > limit) {
      throw new RequestError(
        0,
        limit < maxDownloadBytes ? "error.previewLimit" : "error.downloadSize",
      );
    }
    const cipher = await this.client.downloadFile(file.url, signal, undefined, limit);
    signal.throwIfAborted();
    const plain = await this.e2e.openFile(rid, file, cipher);
    if (!plain) {
      throw new RequestError(0, "error.fileIntegrity");
    }
    if (signal.aborted || !this.canOpenSealed(rid, file)) {
      plain.fill(0);
      throw new RequestError(403, "error.forbidden");
    }
    return plain;
  }

  exportAccess() {
    const room = this.room();
    if (!room || this.disposed || this.accessChanging() || this.status() === "expired") {
      return { allowed: false, pdf: false };
    }
    return exportAccess(this.me, room, this.permissions());
  }

  canQuickReply(rid: string) {
    const room = this.rooms().find((r) => r.id === rid);
    return (
      notificationQuickReplyEnabled() &&
      !!room &&
      !this.disposed &&
      !this.accessChanging() &&
      !this.cachedOffline() &&
      this.status() === "connected" &&
      !room.encrypted &&
      !room.livechat &&
      !room.muted &&
      canPostInRoom(this.me, room, this.permissions())
    );
  }

  async quickReply(
    target: { rid: string; tmid?: string; messageId: string; workspaceKey: string },
    id: string,
    text: string,
    valid: () => boolean,
  ) {
    const { rid, tmid } = target;
    if (
      !text.trim() ||
      target.workspaceKey !== this.key ||
      !this.canQuickReply(rid) ||
      !valid()
    ) {
      throw new RequestError(403, "error.forbidden");
    }
    const [rooms, access, message] = await Promise.all([
      this.refreshRooms(),
      this.refreshAccess(),
      this.client.getMessage(target.messageId),
    ]);
    if (
      !rooms ||
      !access ||
      !message ||
      message.rid !== rid ||
      message.id !== target.messageId ||
      message.tmid !== tmid ||
      message.systemType === "rm" ||
      !valid() ||
      !this.canQuickReply(rid)
    ) {
      throw new RequestError(403, "error.forbidden");
    }
    const sent = await this.client.send(rid, id, text.trim(), tmid ? { tmid } : undefined);
    if (!this.disposed && this.selected() === rid) {
      if (tmid) {
        this.receiveThreadReply(sent);
      } else {
        this.receive([sent]);
      }
    }
  }

  canPost() {
    if (this.disposed || this.status() === "expired" || this.accessChanging()) {
      return false;
    }
    const room = this.room();
    return canPostInRoom(this.me, room, this.permissions(), this.roomE2EReady(room));
  }

  async shareLocation(rid: string, point: [number, number]) {
    const room = this.room();
    if (
      !room ||
      room.id !== rid ||
      room.encrypted ||
      room.federated ||
      !this.canPost() ||
      this.cachedOffline()
    ) {
      throw new RequestError(403, "error.forbidden");
    }
    const message = await this.client.sendLocation(rid, point);
    if (!this.disposed && this.selected() === rid && !this.room()?.encrypted) {
      this.receive([message]);
    }
  }

  canEdit(message: Message) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.accessChanging() ||
      message.rid !== this.selected()
    ) {
      return false;
    }
    return canEditMessage(this.me, this.room(), message, this.policy(), this.permissions());
  }

  canDelete(message: Message) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.accessChanging() ||
      message.rid !== this.selected()
    ) {
      return false;
    }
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
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.accessChanging() ||
      message.rid !== this.selected()
    ) {
      return false;
    }
    const room = this.room();
    return canPinMessage(
      this.me,
      room,
      message,
      this.policy(),
      this.permissions(),
      this.roomE2EReady(room),
    );
  }

  canStar(message: Message) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.accessChanging() ||
      message.rid !== this.selected()
    ) {
      return false;
    }
    const room = this.room();
    return canStarMessage(room, message, this.policy(), this.roomE2EReady(room));
  }

  canPrune(room = this.room()) {
    if (this.disposed || this.status() === "expired" || this.accessChanging()) {
      return false;
    }
    return canPruneMessages(this.me, room, this.permissions());
  }

  isStarred(message: Message) {
    return !!message.starredIds?.includes(this.me.id);
  }

  firstUnreadId(): string | null {
    const mark = this.unreadMark();
    if (!mark || mark.count <= 0) {
      return null;
    }
    const list = this.items();
    if (!list.length) {
      return null;
    }
    if (mark.since > 0) {
      const byTime = list.find((m) => m.time > mark.since && m.uid !== this.me.id);
      if (byTime) {
        return byTime.id;
      }
    }
    const index = Math.max(0, list.length - mark.count);
    return list[index]?.id ?? null;
  }

  displayName() {
    return this.siteName().trim() || this.name;
  }

  private applyPolicy(next: AccountPolicy) {
    this.policy.set(next);
    if (next.Site_Name) {
      this.siteName.set(next.Site_Name);
    }
    const path = next.brandIcon ?? "";
    if (this.iconPath !== path) {
      this.iconPath = path;
      this.brandIcon.set("");
      if (path) {
        void this.client
          .workspaceIcon(path)
          .then((icon) => {
            if (!this.disposed && this.iconPath === path) {
              this.brandIcon.set(icon);
            }
          })
          .catch(() => {
            if (this.iconPath === path) {
              this.iconPath = "";
            }
          });
      }
    }
  }

  // A clear must outlive pending saves, window shutdown and subscription refreshes.
  // Resume caching only when a fresh request for room history succeeds.
  private cachePaused = false;
  private cacheVersion = 0;
  discardCachedHistory() {
    clearTimeout(this.cacheTimer);
    this.cache = null;
    this.reactionNamesFetched.clear();
    this.knownNames.clear();
    this.archiveChanges.clear();
    this.cachePaused = true;
    this.cacheVersion++;
  }

  clearOfflineCache() {
    this.discardCachedHistory();
    return clearWorkspaceCache(this.key);
  }

  private scheduleCacheSave() {
    if (
      this.cachePaused ||
      this.disposed ||
      this.status() === "expired" ||
      this.cachedOffline()
    ) {
      return;
    }
    clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => {
      if (this.disposed || this.status() === "expired") {
        return;
      }
      void this.flushSnapshot();
    }, 300);
  }

  flushSnapshot() {
    clearTimeout(this.cacheTimer);
    if (
      this.cachePaused ||
      this.disposed ||
      this.status() === "expired" ||
      this.cachedOffline()
    ) {
      return;
    }
    const changes = [...this.archiveChanges.values()];
    this.archiveChanges.clear();
    return saveWorkspaceCache(this.key, this.snapshotCache(), changes);
  }

  private snapshotCache() {
    const room = this.room();
    this.cache = buildWorkspaceCache(
      this.rooms(),
      this.cache,
      room
        ? {
            id: room.id,
            encrypted: room.encrypted,
            messages: this.items(),
            checkpoint: this.lastHistory,
          }
        : undefined,
      this.siteName(),
    );
    return this.cache;
  }

  private async refreshPermissions() {
    const request = ++this.permissionRequest;
    const next = await this.client.workspacePermissions().catch(() => undefined);
    if (this.disposed || !next || request !== this.permissionRequest) {
      return false;
    }
    this.permissions.set(next);
    if (this.status() === "connected" && !this.mediaCall.registered()) {
      this.mediaCall.onConnected();
    }
    return true;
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
    if (this.disposed || !room || !this.canPost() || this.sending()) {
      return;
    }
    this.scheduleDraftSave();
    if (this.outgoing()) {
      this.activity.typing(room.id);
    } else {
      this.activity.stopTyping();
    }
  }

  private async loadAvatar(me: Identity, request: number) {
    const image = await this.client.avatar(me).catch(() => "");
    if (!this.disposed && request === this.profileRequest) {
      this.avatar.set(image);
    }
  }

  // A notification can arrive before the sidebar has finished loading the same avatar.
  // Keep the in-flight request shared and ignore results invalidated by a profile update.
  private cachedAvatar(key: string, load: () => Promise<string>) {
    const cached = this.avatars()[key];
    if (cached !== undefined) {
      return cached;
    }
    if (!this.avatarRequests.has(key)) {
      const request = load()
        .catch(() => "")
        .then((image) => {
          if (this.avatarRequests.get(key) !== request) {
            return "";
          }
          this.avatarRequests.delete(key);
          if (this.disposed || this.status() === "expired") {
            return "";
          }
          this.storeAvatar(key, image);
          return image;
        });
      this.avatarRequests.set(key, request);
    }
    return "";
  }

  avatarOf(username?: string) {
    if (!username || this.disposed || this.status() === "expired") {
      return "";
    }
    if (username === this.me.profile.username) {
      return this.avatar();
    }
    return this.cachedAvatar("user:" + username, () => this.client.avatarFor(username));
  }

  private storeAvatar(username: string, image: string) {
    const index = this.avatarOrder.indexOf(username);
    if (index >= 0) {
      this.avatarOrder.splice(index, 1);
    }
    this.avatarOrder.push(username);
    const evicted: string[] = [];
    while (this.avatarOrder.length > 200) {
      const oldest = this.avatarOrder.shift();
      if (oldest) {
        evicted.push(oldest);
      }
    }
    this.avatars.update((map) => {
      const next = { ...map, [username]: image };
      for (const key of evicted) {
        delete next[key];
      }
      return next;
    });
  }

  private roomAvatarSource(
    room: Pick<Room, "id" | "section" | "username" | "avatarETag" | "prid">,
  ) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    if (room.section === "direct" && room.username) {
      return { key: "user:" + room.username, image: this.avatarOf(room.username) };
    }
    const parent =
      !room.avatarETag && room.prid ? this.rooms().find((r) => r.id === room.prid) : undefined;
    const rid = room.avatarETag ? room.id : parent?.avatarETag ? parent.id : "";
    const etag = room.avatarETag || parent?.avatarETag || "";
    if (!rid || !etag) {
      return;
    }
    const key = "room:" + rid + ":" + etag;
    return { key, image: this.cachedAvatar(key, () => this.client.avatarForRoom(rid, etag)) };
  }

  roomAvatarOf(room: Pick<Room, "id" | "section" | "username" | "avatarETag" | "prid">) {
    return this.roomAvatarSource(room)?.image ?? "";
  }

  async notificationAvatar(room: Room, timeoutMs = 600) {
    if (room.encrypted) {
      return "";
    }
    const source = this.roomAvatarSource(room);
    if (!source || source.image) {
      return source?.image ?? "";
    }
    const pending = this.avatarRequests.get(source.key);
    if (!pending) {
      return "";
    }
    let timer: number | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve(""), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  invalidateRoomAvatar(rid: string) {
    if (!rid || this.disposed) {
      return;
    }
    const prefix = "room:" + rid + ":";
    const keys = [...this.avatarRequests.keys(), ...this.avatarOrder].filter((k) =>
      k.startsWith(prefix),
    );
    for (const key of keys) {
      this.avatarRequests.delete(key);
      const index = this.avatarOrder.indexOf(key);
      if (index >= 0) {
        this.avatarOrder.splice(index, 1);
      }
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
    if (!username || this.disposed) {
      return;
    }
    if (username === this.me.profile.username) {
      void this.refreshProfile(true).catch(() => {});
      return;
    }
    const key = "user:" + username;
    this.avatarRequests.delete(key);
    const index = this.avatarOrder.indexOf(key);
    if (index >= 0) {
      this.avatarOrder.splice(index, 1);
    }
    this.avatars.update((map) => {
      if (!(key in map)) {
        return map;
      }
      const next = { ...map };
      delete next[key];
      return next;
    });
  }

  sessionRecord(): SavedSession | null {
    const creds = this.client.credentials();
    if (!creds || this.disposed || this.status() === "expired") {
      return null;
    }
    return {
      base: creds.base,
      uid: creds.uid,
      token: creds.token,
      username: this.me.profile.username,
      name: this.me.name,
      roomId: this.selected() || undefined,
      mailUnsubscribed: this.mailUnsubscribed() || undefined,
      groups: this.groups().length ? this.groups() : undefined,
      readingPositions: this.readingPositions.size
        ? Object.fromEntries(this.readingPositions)
        : undefined,
      threadPositions: this.threadPositions.size
        ? Object.fromEntries(this.threadPositions)
        : undefined,
    };
  }

  threadPosition(tmid: string) {
    return this.threadPositions.get(this.selected() + "|" + tmid);
  }

  rememberThreadPosition(tmid: string, position: ReadingPosition | null) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.activeThread()?.id !== tmid ||
      this.room()?.encrypted
    ) {
      return;
    }
    const key = this.selected() + "|" + tmid;
    const previous = this.threadPositions.get(key);
    if (previous?.messageId === position?.messageId && previous?.offset === position?.offset) {
      return;
    }
    this.threadPositions.delete(key);
    if (position) {
      this.threadPositions.set(key, position);
    }
    if (this.threadPositions.size > 60) {
      this.threadPositions.delete(this.threadPositions.keys().next().value!);
    }
    this.schedulePositionSave();
  }

  readingPosition(rid: string) {
    return this.readingPositions.get(rid);
  }

  rememberReadingPosition(rid: string, position: ReadingPosition | null) {
    if (this.disposed || this.status() === "expired" || this.selected() !== rid) {
      return;
    }
    const previous = this.readingPositions.get(rid);
    if (position) {
      if (previous?.messageId === position.messageId && previous.offset === position.offset) {
        return;
      }
      this.readingPositions.set(rid, position);
    } else if (!this.readingPositions.delete(rid)) {
      return;
    }
    this.schedulePositionSave();
  }

  private schedulePositionSave() {
    if (this.readingTimer !== undefined) {
      return;
    }
    this.readingTimer = setTimeout(() => {
      this.readingTimer = undefined;
      if (!this.disposed && this.status() !== "expired") {
        this.hooks?.onSessionChange?.();
      }
    }, 160);
  }

  async unsubscribe(link: { _id: string; createdAt: string }, cancel: AbortSignal) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.mailUnsubscribed() === link.createdAt
    ) {
      return;
    }
    await this.client.unsubscribeMail(link, cancel);
    if (this.disposed || cancel.aborted) {
      return;
    }
    this.mailUnsubscribed.set(link.createdAt);
    this.hooks?.onSessionChange?.();
  }

  attachHooks(hooks: WorkspaceHooks) {
    this.hooks = hooks;
  }

  private expire() {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    this.status.set("expired");
    this.close();
    void clearWorkspaceCache(this.key);
    clearWorkspaceDrafts(this.key);
    clearQueuedMessages(this.key);
    this.hooks?.onExpired?.(this);
    this.hooks?.onSessionChange?.();
  }

  private async verifySession() {
    if (this.disposed || this.verifyingSession) {
      return;
    }
    this.verifyingSession = true;
    try {
      await this.refreshProfile();
    } catch {
      // A network error is not evidence of revocation.
    } finally {
      this.verifyingSession = false;
    }
  }

  async refreshProfile(avatarChanged = false) {
    if (this.disposed) {
      return;
    }
    const request = ++this.profileRequest;
    const version = this.statusVersion;
    const me = await this.client.me().catch((error: unknown) => {
      if (
        error instanceof RequestError &&
        error.status === 401 &&
        request === this.profileRequest
      ) {
        this.expire();
      }
      throw error;
    });
    if (this.disposed || request !== this.profileRequest) {
      return;
    }
    if (me.id !== this.me.id) {
      this.expire();
      throw new RequestError(401, "error.forbidden");
    }
    const reload =
      avatarChanged ||
      me.avatarETag !== this.me.avatarETag ||
      (!!me.avatarETag && (!this.avatar() || me.profile.username !== this.me.profile.username));
    batch(() => {
      const changed = JSON.stringify(this.me.outlook) !== JSON.stringify(me.outlook);
      this.identity.set(me);
      if (changed) {
        this.calendar.suspend();
        this.serverMetaLoaded = false;
        void this.loadServerMeta();
      }
      if (version === this.statusVersion && !this.changingStatus()) {
        this.presence.set(me.presence);
        this.statusText.set(me.statusText);
      }
      if (reload) {
        this.avatar.set("");
      }
    });
    if (reload && (me.avatarETag || avatarChanged)) {
      void this.loadAvatar(me, request);
    }
    return true;
  }

  canSetStatus(status: Presence) {
    return (
      !this.disposed &&
      this.status() !== "expired" &&
      (status !== "offline" || this.policy().AllowInvisibleStatusOption !== false)
    );
  }

  async changeStatus(
    change: { status: Presence } | { message: string; expiresAt?: string },
    automatic = false,
  ): Promise<boolean> {
    if (this.disposed || this.status() === "expired") {
      return false;
    }
    if (this.changingStatus()) {
      if (automatic || !("status" in change) || !this.canSetStatus(change.status)) {
        return false;
      }
      this.nextPresence?.resolve(false);
      return new Promise<boolean>((resolve) => {
        this.nextPresence = { value: change.status, resolve };
      });
    }
    this.statusError.set(null);
    if (
      "status" in change
        ? !this.canSetStatus(change.status)
        : this.policy().AllowUserStatusMessageChange === false
    ) {
      this.statusError.set({ key: "error.forbidden" });
      return false;
    }
    if (!automatic && "status" in change) {
      this.hooks?.onManualStatusChange?.(this);
    }
    this.changingStatus.set(true);
    const version = ++this.statusVersion;
    try {
      try {
        await this.client.setStatus(change);
      } catch (e) {
        if (
          this.disposed ||
          !(e instanceof RequestError) ||
          e.status !== 429 ||
          !e.retryAfterMs ||
          e.retryAfterMs > 120000
        ) {
          throw e;
        }
        const delay = e.retryAfterMs;
        await new Promise<void>((finish) => {
          this.statusRetry = { timer: setTimeout(finish, delay), finish };
        });
        this.statusRetry = undefined;
        if (this.disposed || (this.nextPresence && "status" in change)) {
          return false;
        }
        await this.client.setStatus(change);
      }
      if (this.disposed) {
        return false;
      }
      if ("message" in change) {
        clearTimeout(this.statusExpiryTimer);
        if (change.expiresAt) {
          this.statusExpiryTimer = setTimeout(
            () => void this.refreshProfile().catch(() => {}),
            Math.max(0, Date.parse(change.expiresAt) - Date.now()) + 500,
          );
        }
      }
      // A newer presence event from the server wins over a delayed HTTP acknowledgement.
      if (this.statusVersion !== version) {
        return true;
      }
      if ("status" in change) {
        this.presence.set(change.status);
      } else {
        this.statusText.set(change.message);
      }
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.statusError.set(reason(e));
      }
      return false;
    } finally {
      ++this.statusVersion;
      this.changingStatus.set(false);
      const next = this.nextPresence;
      this.nextPresence = undefined;
      if (next) {
        void this.changeStatus({ status: next.value }).then(next.resolve);
      }
    }
  }

  async recheckProfilePolicy() {
    const [, policy] = await Promise.all([this.refreshProfile(), this.client.policy()]);
    if (!this.disposed) {
      this.applyPolicy(policy);
    }
  }

  private static async connect(
    client: Client,
    me: Identity,
    initialRoomId?: string,
    hooks?: WorkspaceHooks,
    offlineCache?: WorkspaceCache,
    readingPositions?: SavedSession["readingPositions"],
    groups?: SidebarGroup[],
    deferHistory = false,
    threadPositions?: SavedSession["threadPositions"],
  ) {
    const workspace = new Workspace(new URL(client.base).host, me, client);
    workspace.hooks = hooks;
    workspace.deferredHistory = deferHistory;
    if (groups) {
      workspace.groups.set(groups);
    }
    if (readingPositions) {
      workspace.readingPositions = new Map(Object.entries(readingPositions));
    }
    const cached = offlineCache ?? (await loadWorkspaceCache(workspace.key).catch(() => null));
    workspace.cache = cached;
    if (cached?.siteName) {
      workspace.siteName.set(cached.siteName);
    }
    let rooms: Room[];
    let policy: AccountPolicy = {};
    if (offlineCache) {
      rooms = offlineCache.rooms;
      workspace.cachedOffline.set(true);
      void workspace.supportPolicy.update().catch(() => {});
    } else {
      const [fetchedRooms, fetchedPolicy] = await Promise.all([
        client.rooms((states) => workspace.joinRequests.set(states)),
        client.policy().catch(() => ({})), // Older servers may omit public settings.
      ]);
      rooms = fetchedRooms;
      policy = fetchedPolicy;
    }
    workspace.applyPolicy(policy);
    if (!offlineCache) {
      void workspace.refreshPermissions();
    }
    if (!offlineCache && me.avatarETag) {
      void workspace.loadAvatar(me, workspace.profileRequest);
    }
    workspace.rooms.set(rooms);
    if (threadPositions) {
      const valid = new Set(rooms.filter((r) => !r.encrypted).map((r) => r.id));
      for (const [key, pos] of Object.entries(threadPositions).slice(-60)) {
        const [rid, tmid] = key.split("|");
        if (tmid && valid.has(rid)) {
          workspace.threadPositions.set(key, pos);
        }
      }
    }
    if (!offlineCache) {
      void workspace.loadPeerPresence(rooms);
    }
    const [restoredDrafts, restoredQueue] = await Promise.all([
      loadWorkspaceDrafts(workspace.key),
      loadQueuedMessages(workspace.key).catch(() => []),
    ]);
    const encrypted = workspace.encryptedRoomIds();
    const joined = new Set(rooms.map((room) => room.id));
    const available = (rid: string) =>
      !encrypted.has(rid) && (!!offlineCache || joined.has(rid));
    workspace.persistedDrafts = restoredDrafts;
    workspace.stopDraftWatch = observeDrafts(workspace.key, workspace.readPeerDrafts);
    const drafts = Object.entries(restoredDrafts.rooms);
    const replies = Object.entries(restoredDrafts.threads);
    for (const [rid, doc] of drafts) {
      if (available(rid)) {
        workspace.drafts.set(rid, doc);
      }
    }
    workspace.syncDraftRoomIds();
    for (const [tmid, entry] of replies) {
      if (available(entry.rid)) {
        workspace.threadDrafts.set(tmid, entry);
      }
    }
    const context = Object.entries(restoredDrafts.context ?? {});
    for (const [rid, entry] of context) {
      if (!available(rid)) {
        continue;
      }
      if (entry.cursor && workspace.drafts.has(rid)) {
        workspace.cursors.set(rid, entry.cursor);
      }
      if (entry.quotes?.length) {
        const cacheById = new Map(cached?.messages[rid]?.map((m) => [m.id, m]));
        workspace.quotes.set(
          rid,
          entry.quotes.map(
            (id) =>
              cacheById.get(id) ?? {
                id,
                rid,
                author: "",
                uid: "",
                text: "",
                time: 0,
                updated: 0,
              },
          ),
        );
      }
    }
    if (
      workspace.drafts.size !== drafts.length ||
      workspace.threadDrafts.size !== replies.length ||
      context.some(([rid]) => !available(rid))
    ) {
      void saveWorkspaceDrafts(
        workspace.key,
        workspace.drafts,
        workspace.threadDrafts,
        encrypted,
        workspace.cursors,
        workspace.quotes,
        workspace.readPeerDrafts,
      );
    }
    workspace.outbox.set(restoredQueue.filter((item) => available(item.rid)));
    if (workspace.outbox().length !== restoredQueue.length) {
      saveQueuedMessages(workspace.key, workspace.outbox(), encrypted);
    }
    if (!offlineCache) {
      workspace.scheduleCacheSave();
    }
    client.onUnauthorized = () => void workspace.verifySession();
    let connectedBefore = false;
    workspace.connection = client.subscribe({
      status: (status, cause) => {
        if (workspace.disposed) {
          return;
        }
        if (status === "reconnecting" && cause && workspace.disconnectCause() !== cause) {
          logEvent(
            "warn",
            "ddp",
            cause === "server" ? "Connection rejected" : "Connection interrupted",
            workspace.client.base,
          );
        }
        if (status === "connected" && workspace.disconnectCause()) {
          logEvent("info", "ddp", "Connection restored", workspace.client.base);
        }
        if (cause || status !== "reconnecting") {
          workspace.disconnectCause.set(cause);
        }
        if (status === "expired") {
          workspace.mediaCall.close();
          void conference.onWorkspaceStatus(workspace, status);
          return workspace.expire();
        }
        if (status === "reconnecting") {
          workspace.activity.leave();
          workspace.mediaCall.onDisconnected();
        }
        workspace.status.set(status);
        void conference.onWorkspaceStatus(workspace, status);
      },
      activity: (args) => workspace.activity.receive(args, workspace.activityName()),
      threadActivity: (tmid, args) => workspace.receiveThreadActivity(tmid, args),
      authenticated: () => {
        workspace.mediaCall.onConnected();
        // REST login can precede the socket becoming online. Resync after reconnects too.
        const profile = workspace.refreshProfile().catch(() => {});
        const wasOffline = workspace.cachedOffline();
        if (workspace.accessChanging()) {
          workspace.invalidateAccess();
        }
        if (connectedBefore || wasOffline || workspace.outbox().length) {
          if (wasOffline) {
            workspace.cachedOffline.set(false);
            workspace.historyReady.set(false);
            workspace.previous.set("");
            workspace.localCursor = undefined;
            workspace.pendingOfflineOnline = true;
          }
          if (wasOffline || connectedBefore) {
            void workspace.apps.refresh();
            workspace.serverMetaLoaded = false;
            void profile.then(() => workspace.loadServerMeta());
          }
          const permissions = workspace.refreshPermissions();
          void workspace.client
            .policy()
            .then((next) => {
              if (!workspace.disposed) {
                workspace.applyPolicy(next);
              }
            })
            .catch(() => {});
          if (connectedBefore || wasOffline) {
            workspace.reconnectingRoom = workspace.selected();
            workspace.pendingReconnectSync = true;
          }
          workspace.pendingOutboxFlush = true;
          workspace.reconnectPrep = Promise.all([profile, permissions]).then(() => {});
          void workspace.refreshRooms(true);
        }
        connectedBefore = true;
      },
      presence: (status, text) => {
        if (workspace.disposed) {
          return;
        }
        ++workspace.statusVersion;
        batch(() => {
          if (status) {
            workspace.presence.set(status);
          }
          if (text !== undefined) {
            workspace.statusText.set(text);
          }
        });
      },
      roomKeyRequested: (rid) => {
        if (workspace.selected() === rid && workspace.roomE2EReady()) {
          void workspace.shareRoomKeyWithMissingMembers(rid);
        }
      },
      message: (m) => {
        if (workspace.disposed || !workspace.acceptsMessage(m)) {
          return;
        }
        if (m.systemType === "rm") {
          return workspace.receiveRemovals([m]);
        }
        if (m.edited) {
          workspace.hooks?.onDismissNotifications?.(workspace, m.rid, new Set([m.id]));
        }
        const room = workspace.room();
        if (room?.encrypted) {
          if (!workspace.roomE2EReady() || m.rid !== room.id) {
            return;
          }
          void workspace.decryptBatch(room.id, [m]).then((list) => {
            if (
              !workspace.disposed &&
              workspace.roomE2EReady() &&
              workspace.selected() === room.id
            ) {
              workspace.receive(list);
            }
          });
          return;
        }
        workspace.receive([m]);
      },
      deletedMessage: (id) => {
        if (!workspace.disposed && id) {
          workspace.receiveDeletions([id]);
        }
      },
      deletedBatch: (deletion) => workspace.applyDeletion(deletion),
      threadMessage: (m) => {
        if (workspace.disposed || !workspace.acceptsMessage(m)) {
          return;
        }
        if (m.systemType === "rm") {
          return workspace.receiveRemovals([m]);
        }
        if (m.edited) {
          workspace.hooks?.onDismissNotifications?.(workspace, m.rid, new Set([m.id]));
        }
        const room = workspace.room();
        if (room?.encrypted) {
          if (!workspace.roomE2EReady() || m.rid !== room.id) {
            return;
          }
          void workspace.decryptBatch(room.id, [m]).then((list) => {
            if (
              !workspace.disposed &&
              workspace.roomE2EReady() &&
              workspace.selected() === room.id &&
              list[0]
            ) {
              workspace.receiveThreadReply(list[0]);
            }
          });
          return;
        }
        workspace.receiveThreadReply(m);
      },
      interaction: (event) => workspace.apps.accept(event),
      appsChanged: () => void workspace.apps.refresh(),
      ring: (event) => {
        if (!workspace.disposed) {
          workspace.hooks?.onRing?.(workspace, event);
        }
      },
      mediaSignal: (signalPayload) => {
        if (!workspace.disposed) {
          workspace.mediaCall.handleSignal(signalPayload);
        }
      },
      notification: (item) => {
        if (!workspace.disposed) {
          workspace.hooks?.onNotification?.(workspace, item);
        }
      },
      avatarUpdated: (username) => workspace.invalidateAvatar(username),
      roomAvatarUpdated: (rid) => {
        workspace.invalidateRoomAvatar(rid);
        clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = setTimeout(() => void workspace.refreshRooms(), 300);
      },
      peerPresence: (change) => workspace.recordPeerPresence(change),
      membershipRemoved: (rid) => workspace.removeMembership(rid),
      nameChanged: (uid, name, username) => workspace.recordName(uid, name, username),
      statusOptionsChanged: () => void workspace.loadCustomStatuses(),
      accessChanged: (rid, badgesOnly) => workspace.invalidateAccess(rid, badgesOnly),
      ready: () => {
        if (!workspace.reconnectingRoom) {
          void workspace.load();
        }
      },
      refreshRooms: () => {
        clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = setTimeout(() => void workspace.refreshRooms(), 500);
      },
    });
    workspace.watchPeerPresence(rooms);
    const preferred =
      initialRoomId && rooms.some((r) => r.id === initialRoomId) ? initialRoomId : "";
    workspace.select(preferred || rooms[0]?.id || "", false);
    if (!offlineCache) {
      void workspace.loadServerMeta();
      void workspace.apps.refresh();
    }
    return workspace;
  }

  static async open(
    address: string,
    user: string,
    password: string,
    code?: string,
    hooks?: WorkspaceHooks,
    directory?: "ldap" | "crowd",
  ) {
    const base = workspaceURL(address);
    const client = new Client(base);
    try {
      const me = await client.login(user.trim(), password, code, address, directory);
      if (!me.profile.username || me.requirePasswordChange) {
        throw new AccountSetupRequired(client, me);
      }
      return await Workspace.connect(client, me, undefined, hooks);
    } catch (error) {
      if (!(error instanceof AccountSetupRequired)) {
        void client.logout().catch(() => {});
      }
      throw error;
    }
  }

  static async signInWithLink(base: string, link: LoginLink) {
    const address = workspaceURL(base);
    if (
      (link.expires !== undefined && link.expires <= Date.now()) ||
      !(await reserveLoginLink(address, link.token))
    ) {
      throw new RequestError(400, "error.invalidLoginLink");
    }
    const client = new Client(address);
    try {
      const me = await client.loginWithLink(link.token);
      if (!me.profile.username || me.requirePasswordChange) {
        throw new AccountSetupRequired(client, me);
      }
      return await Workspace.connect(client, me, link.rid);
    } catch (error) {
      if (!(error instanceof AccountSetupRequired)) {
        void client.logout().catch(() => {});
      }
      if (
        error instanceof RequestError &&
        (error.status === 400 || error.status === 401) &&
        !error.challenge
      ) {
        throw new RequestError(error.status, "error.invalidLoginLink");
      }
      throw error;
    }
  }

  static async finishSetup(client: Client) {
    const me = await client.me();
    if (!me.profile.username || me.requirePasswordChange) {
      throw new AccountSetupRequired(client, me);
    }
    return Workspace.connect(client, me);
  }

  static async resume(saved: SavedSession, hooks?: WorkspaceHooks, deferHistory = false) {
    const base = workspaceURL(saved.base);
    const client = Client.fromSession(base, saved.uid, saved.token);
    try {
      const me = await client.me();
      if (!me.profile.username || me.requirePasswordChange) {
        throw new RequestError(401, "error.authChanged");
      }
      return await Workspace.connect(
        client,
        me,
        saved.roomId,
        hooks,
        undefined,
        saved.readingPositions,
        saved.groups,
        deferHistory,
        saved.threadPositions,
      );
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
          saved.groups,
          deferHistory,
          saved.threadPositions,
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
    return combineBadges(this.rooms().map(roomBadge));
  }

  hasDraft(rid: string) {
    return rid !== this.selected() && this.draftRoomIds().has(rid);
  }

  private syncDraftRoomIds() {
    const next = new Set<string>();
    for (const [rid, doc] of this.drafts) {
      if (messageSource(doc).trim()) {
        next.add(rid);
      }
    }
    this.draftRoomIds.set(next);
  }

  recordName(uid: string, name: string, username?: string) {
    if (!uid || this.disposed) {
      return;
    }
    if (uid === this.me.id) {
      void this.refreshProfile().catch(() => {});
    }
    const previous =
      this.peerIdToUsername.get(uid) || this.items().find((m) => m.uid === uid)?.username;
    const account = username || previous;
    for (const value of [previous, account]) {
      if (value) {
        this.userProfiles.delete(value);
        this.knownNames.delete(value);
      }
    }
    if (account) {
      this.peerIdToUsername.set(uid, account);
      if (name) {
        this.rememberName(account, name);
      }
    }
    const update = (m: Message): Message => {
      const next =
        m.uid === uid
          ? { ...m, author: name || account || m.author, username: account || m.username }
          : m;
      const actor = m.removedBy;
      if (actor?.uid !== uid) {
        return next;
      }
      return {
        ...next,
        removedBy: {
          uid,
          author: name || account || actor.author,
          username: account || actor.username,
        },
      };
    };
    batch(() => {
      this.items.update((items) => items.map(update));
      this.threadItems.update((items) => items.map(update));
      this.threadList.update((items) => items.map(update));
      const thread = this.activeThread();
      if (thread?.uid === uid) {
        this.activeThread.set(update(thread));
      }
      this.rooms.update((list) =>
        list.map((r) =>
          r.peerId === uid
            ? { ...r, name: name || account || r.name, username: account || r.username }
            : r,
        ),
      );
    });
    if (this.cache) {
      for (const id of this.cache.roomOrder) {
        if (this.cache.messages[id]) {
          this.cache.messages[id] = this.cache.messages[id].map(update);
        }
      }
    }
    this.scheduleCacheSave();
  }

  recordPeerPresence(change: {
    id?: string;
    username?: string;
    status?: Presence;
    text?: string;
  }) {
    if (this.disposed) {
      return;
    }
    if (!change.id && !change.username) {
      return;
    }
    if (change.id && change.username) {
      this.peerIdToUsername.set(change.id, change.username);
    }
    const username =
      change.username ?? (change.id ? this.peerIdToUsername.get(change.id) : undefined);
    this.peerPresence.update((prev) => {
      const existing =
        (username ? prev[username] : undefined) ??
        (change.id ? prev["id:" + change.id] : undefined);
      const entry = {
        status: change.status ?? existing?.status ?? "offline",
        statusText: change.text !== undefined ? change.text : existing?.statusText,
      };
      const next = { ...prev };
      if (username) {
        next[username] = entry;
      }
      if (change.id) {
        next["id:" + change.id] = entry;
      }
      return next;
    });
  }

  peerStatusOf(room: Pick<Room, "username" | "peerId">): {
    status: Presence;
    statusText?: string;
  } {
    if (
      (room.username && room.username === this.me.profile.username) ||
      (room.peerId && room.peerId === this.me.id)
    ) {
      return { status: this.presence(), statusText: this.statusText() };
    }
    const map = this.peerPresence();
    if (room.username && map[room.username]) {
      return map[room.username];
    }
    if (room.peerId && map["id:" + room.peerId]) {
      return map["id:" + room.peerId];
    }
    return { status: "offline" };
  }

  peerPresenceByUsername(
    username: string,
  ): { status: Presence; statusText?: string } | undefined {
    if (!username) {
      return undefined;
    }
    if (username === this.me.profile.username) {
      return { status: this.presence(), statusText: this.statusText() };
    }
    return this.peerPresence()[username];
  }

  private watchPeerPresence(rooms: Room[]) {
    const peerIds: string[] = [];
    for (const r of rooms) {
      if (r.section !== "direct" || !r.peerId || r.peerId === this.me.id) {
        continue;
      }
      if (r.username) {
        this.peerIdToUsername.set(r.peerId, r.username);
      }
      peerIds.push(r.peerId);
    }
    if (peerIds.length) {
      this.connection?.watchPresence(peerIds);
    }
  }

  private async loadPeerPresence(rooms: Room[], force = false) {
    if (this.disposed || this.cachedOffline()) {
      return;
    }
    this.watchPeerPresence(rooms);
    const dmRooms = rooms.filter(
      (r) => r.section === "direct" && r.peerId && r.peerId !== this.me.id,
    );
    const missing = [
      ...new Set(
        dmRooms
          .map((r) => r.peerId!)
          .filter((id) => force || !this.peerPresenceFetched.has(id)),
      ),
    ];
    if (!missing.length) {
      return;
    }
    const request = this.roomRequest;
    const before = this.peerPresence();
    for (const id of missing) {
      this.peerPresenceFetched.set(id, request);
    }
    try {
      const users = await this.client.usersPresence(missing);
      if (this.disposed) {
        return;
      }
      const byId = new Map(users.map((user) => [user.id, user]));
      for (const id of missing) {
        // A newer lookup or live event takes priority, including for omitted offline peers.
        const username = this.peerIdToUsername.get(id);
        const now = this.peerPresence();
        if (
          this.peerPresenceFetched.get(id) !== request ||
          before["id:" + id] !== now["id:" + id] ||
          (username && before[username] !== now[username])
        ) {
          continue;
        }
        const user = byId.get(id);
        if (user || force) {
          this.recordPeerPresence({
            id,
            username: user?.username ?? username,
            status: user?.status ?? "offline",
            text: user?.statusText ?? "",
          });
        }
      }
    } catch {
      for (const id of missing) {
        if (this.peerPresenceFetched.get(id) === request) {
          this.peerPresenceFetched.delete(id);
        }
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
      (room.encrypted && !this.roomE2EReady(room)) ||
      this.loading() ||
      this.error() ||
      !hasRoomUnread(room) ||
      this.manuallyUnreadRoomId === room.id
    ) {
      return;
    }
    return this.markRoomRead(room);
  }

  private patchRoom(id: string, patch: Partial<Room>) {
    this.rooms.update((rooms) =>
      rooms.map((room) => (room.id === id ? { ...room, ...patch } : room)),
    );
  }

  private acceptsMessage(m: Message) {
    if (m.rid !== this.selected()) {
      return false;
    }

    // A full notice can follow an ID-only bulk event, but must never undo a hidden deletion.
    const removal = this.removed.get(m.id);
    return !removal || (removal === "notice" && m.systemType === "rm");
  }

  private receive(messages: Message[]) {
    const room = this.room();
    if (
      !room ||
      this.disposed ||
      this.status() === "expired" ||
      (room.encrypted && !this.roomE2EReady(room))
    ) {
      return;
    }
    const id = this.selected();
    const accepted = messages
      .filter((m) => this.acceptsMessage(m))
      .map((m) => (this.removedFiles.has(m.id) ? withoutAttachments(m) : m));
    if (!accepted.length) {
      return;
    }
    const recalled = accepted.filter((m) => m.systemType === "rm" && !this.removed.has(m.id));
    const merged = mergeMessages(this.items(), accepted, id);
    if (!room.encrypted && !this.cachePaused && !this.cachedOffline()) {
      for (const m of accepted) {
        if (m.systemType === "rm") {
          continue;
        }
        const key = JSON.stringify([id, m.id]);
        if (
          !this.archiveChanges.has(key) ||
          this.archiveChanges.get(key)!.updated <= m.updated
        ) {
          this.archiveChanges.set(key, m);
        }
      }
    }
    this.items.set(merged);
    const quoted = this.quotes.get(id);
    if (quoted?.length) {
      const byId = new Map(accepted.map((m) => [m.id, m]));
      if (quoted.some((m) => byId.has(m.id))) {
        const next = quoted.map((m) => byId.get(m.id) ?? m);
        this.quotes.set(id, next);
        if (this.quoting()) {
          this.quoting.set(next[0]);
        }
      }
    }
    if (recalled.length) {
      this.receiveRemovals(recalled);
    }
    const currentThread = this.activeThread();
    if (currentThread && accepted.some((m) => m.id === currentThread.id)) {
      const updatedRoot = merged.find((m) => m.id === currentThread.id);
      if (updatedRoot) {
        this.activeThread.set(updatedRoot);
      }
    }
    this.scheduleCacheSave();
  }

  private receiveThreadReply(reply: Message) {
    if (!reply.tmid || reply.rid !== this.selected() || this.removed.has(reply.id)) {
      return;
    }
    if (this.activeThread()?.id === reply.tmid) {
      this.threadItems.set(mergeMessages(this.threadItems(), [reply], reply.rid));
    }
  }

  private receiveDeletions(ids: string[]) {
    const deletion = decodeDeletion(this.selected(), { ids });
    if (deletion) {
      this.applyDeletion(deletion);
    }
  }

  private receiveRemovals(messages: Message[]) {
    const rid = this.selected();
    const notices = new Map(messages.filter((m) => m.rid === rid).map((m) => [m.id, m]));
    const deletion = decodeDeletion(rid, { ids: [...notices.keys()], showDeletedStatus: true });
    if (deletion) {
      this.applyDeletion(deletion, notices);
    }
  }

  applyDeletion(deletion: MessageDeletion, notices?: ReadonlyMap<string, Message>) {
    if (this.disposed || deletion.rid !== this.selected()) {
      return;
    }
    const { matches, rid, filesOnly, showDeletedStatus } = deletion;
    const affected = new Set<string>();
    const untouched = new Set<string>();
    const update = (messages: Message[]) => {
      const next: Message[] = [];
      for (const m of messages) {
        if (!matches(m)) {
          untouched.add(m.id);
          next.push(m);
          continue;
        }
        affected.add(m.id);
        if (filesOnly) {
          this.removedFiles.add(m.id);
          next.push(withoutAttachments(m));
        } else if (showDeletedStatus) {
          const notice = notices?.get(m.id);
          next.push(removedMessage(m, notice?.removedBy ?? m.removedBy));
        }
      }
      return next;
    };
    batch(() => {
      if (!filesOnly && this.editing() && matches(this.editing()!)) {
        this.cancelEdit();
      }
      if (this.quotes.get(rid)?.some(matches)) {
        this.cancelQuote();
      }
      const activeRoot = this.activeThread();
      const deletedReplies =
        !filesOnly && activeRoot
          ? this.threadItems().filter(
              (m) => m.tmid === activeRoot.id && m.systemType !== "rm" && matches(m),
            )
          : [];
      if (this.activeThread() && matches(this.activeThread()!)) {
        if (filesOnly) {
          this.activeThread.set(withoutAttachments(this.activeThread()!));
        } else {
          this.closeThread();
        }
      }
      this.items.update(update);
      this.threadItems.update(update);
      this.threadList.update(update);
      if (!filesOnly) {
        for (const [key, position] of this.threadPositions) {
          if (!key.startsWith(rid + "|")) {
            continue;
          }
          const id = key.slice(rid.length + 1);
          if (affected.has(id) || deletion.ids?.has(id)) {
            this.threadPositions.delete(key);
          } else if (
            affected.has(position.messageId) ||
            deletion.ids?.has(position.messageId)
          ) {
            const nearby = this.threadItems().filter(
              (m) => m.tmid === id && m.systemType !== "rm",
            );
            const chosen = nearby.find((m) => m.time >= position.time) ?? nearby.at(-1);
            if (chosen) {
              this.threadPositions.set(key, {
                messageId: chosen.id,
                offset: 0,
                time: chosen.time,
              });
            } else {
              this.threadPositions.delete(key);
            }
          } else {
            continue;
          }
          this.schedulePositionSave();
        }
        if (activeRoot && this.activeThread()?.id === activeRoot.id && deletedReplies.length) {
          const visible = this.threadItems().filter((m) => m.systemType !== "rm");
          const next = {
            ...activeRoot,
            tcount: Math.max(visible.length, (activeRoot.tcount ?? 0) - deletedReplies.length),
          };
          this.patchMessageLocal(next);
          this.threadList.update((list) =>
            list.map((item) => (item.id === next.id ? next : item)),
          );
          this.threadOffset = Math.max(0, this.threadOffset - deletedReplies.length);
        }
      }
      if (filesOnly) {
        for (const id of deletion.ids ?? []) {
          if (!untouched.has(id)) {
            this.removedFiles.add(id);
          }
        }
      } else {
        const status = showDeletedStatus ? "notice" : "hidden";
        for (const id of affected) {
          this.removed.set(id, status);
        }
        for (const id of deletion.ids ?? []) {
          if (!untouched.has(id)) {
            this.removed.set(id, status);
          }
        }
      }
      this.lastDeletion.set(deletion);
    });
    // Purge the room's older index on a ranged removal whose full extent is not in RAM.
    const ids = deletion.ids;
    for (const [key, m] of this.archiveChanges) {
      if (m.rid === rid && (!ids || ids.has(m.id))) {
        this.archiveChanges.delete(key);
      }
    }
    if (!this.room()?.encrypted && !this.cachePaused) {
      void dropLocalMessages(this.key, rid, ids);
    }
    this.hooks?.onDismissNotifications?.(this, rid, deletion.ids ?? affected);
    this.scheduleCacheSave();
  }

  select(id: string, notifySession = true) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      (id && !this.rooms().some((r) => r.id === id))
    ) {
      return;
    }
    const old = this.selected();
    if (old === id) {
      return;
    }
    this.apps.cancel();
    this.manuallyUnreadRoomId = "";
    this.threadSelection = undefined;
    this.activity.leave();
    this.cancelEdit();
    const previousRoom = this.room();
    if (previousRoom && !this.cachePaused) {
      this.snapshotCache();
      this.scheduleCacheSave();
    }
    const draft = this.draft();
    if (draft && previousRoom) {
      this.drafts.set(old, draft);
    } else {
      this.drafts.delete(old);
    }
    this.syncDraftRoomIds();
    const quote = this.quoting();
    if (!quote || !previousRoom) {
      this.quotes.delete(old);
    }
    this.generation++;
    this.jumpRequest++;
    this.threadRequest++;
    this.threadListRequest++;
    this.threadParticipants.set({});
    this.removed.clear();
    this.removedFiles.clear();
    this.reconnectingRoom = "";
    this.file.set(null);
    this.fileName.set("");
    this.fileCaption.set("");
    this.extraFiles.set([]);
    this.roomKeyReady.set(false);
    this.historicalJump.set(false);
    this.clearThreadTyping();
    const targetRoom = this.rooms().find((r) => r.id === id);
    const cachedItems =
      targetRoom && !targetRoom.encrypted ? (this.cache?.messages[id] ?? []) : [];
    for (const m of cachedItems) {
      if (m.systemType === "rm") {
        this.removed.set(m.id, "notice");
      }
    }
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
      this.quoting.set(this.quotes.get(id)?.[0] ?? null);
      this.quoteCount.set(this.quotes.get(id)?.length ?? 0);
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
    if (this.cachedOffline() && !room.encrypted) {
      void this.loadLocal(room.id);
      return;
    }
    if (this.deferredHistory) {
      return;
    }
    if (room.section !== "direct" && !this.cachedOffline()) {
      void this.loadRoomRoles(room.id);
    }
    if (notifySession) {
      this.hooks?.onSessionChange?.();
    }
    if (room.encrypted) {
      if (this.e2e.isReady()) {
        void this.ensureRoomE2EKey(room).then((ok) => {
          if (this.disposed || this.selected() !== id) {
            return;
          }
          if (ok) {
            this.connection?.select(id, this.room()?.e2eKeyId);
            if (!this.cachedOffline()) {
              void this.load();
            }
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
    if (!this.cachedOffline()) {
      void this.load();
    }
  }

  async refreshRooms(forcePresence = false) {
    if (this.disposed || this.status() === "expired") {
      return false;
    }
    const request = ++this.roomRequest;
    let restrictions = new Map<string, JoinState>();
    const initial = this.rooms();
    try {
      const rooms = await this.client.rooms((states) => {
        restrictions = states;
      });
      if (request !== this.roomRequest || this.disposed || this.status() === "expired") {
        return false;
      }
      const previous = this.room();
      const previousRooms = this.rooms();
      if (initial !== previousRooms) {
        const before = new Map(initial.map((r) => [r.id, r]));
        const live = new Map(previousRooms.map((r) => [r.id, r]));
        for (const [index, room] of rooms.entries()) {
          const start = before.get(room.id);
          const current = live.get(room.id);
          if (start && current) {
            rooms[index] = reconcileReceipts(start, current, room);
          }
        }
      }
      const manuallyUnread = rooms.find((room) => room.id === this.manuallyUnreadRoomId);
      if (!manuallyUnread?.unread && !manuallyUnread?.alert) {
        this.manuallyUnreadRoomId = "";
      }
      const previousEncrypted = this.encryptedRoomIds();
      this.rooms.set(rooms);
      const roomIds = new Map(rooms.map((room) => [room.id, room]));
      const waiting = new Map([...this.joinRequests(), ...restrictions]);
      for (const id of roomIds.keys()) {
        waiting.delete(id);
      }
      this.joinRequests.set(waiting);
      for (const old of previousRooms) {
        const next = roomIds.get(old.id);
        if (!next) {
          this.purgeRoomLocalState(old.id);
        } else if (
          old.encrypted &&
          next.encrypted &&
          ((old.e2eKeyId && old.e2eKeyId !== next.e2eKeyId) || (old.e2eKey && !next.e2eKey))
        ) {
          this.e2e.forgetRoom(old.id);
          this.uploadControllers.get(old.id)?.abort();
          if (old.id === this.selected()) {
            ++this.generation;
            ++this.jumpRequest;
            ++this.threadListRequest;
            this.roomKeyReady.set(false);
            this.historyReady.set(false);
            this.previous.set("");
            this.historicalJump.set(false);
            this.closeThread();
            this.threadList.set([]);
            this.threadListLoading.set(false);
            this.items.set([]);
            this.cancelQuote();
            this.loading.set(false);
            this.activity.leave();
            this.connection?.select("");
          }
        }
        if (!next || next.muted || next.desktopNotifications === "nothing") {
          this.hooks?.onDismissNotifications?.(this, old.id);
        } else if (hasRoomUnread(old) && !hasRoomUnread(next)) {
          this.hooks?.onDismissNotifications?.(this, old.id, undefined, next.unreadThreads);
        } else if (old.unreadThreads?.length) {
          const read = old.unreadThreads.filter((id) => !next.unreadThreads?.includes(id));
          if (read.length) {
            this.hooks?.onDismissNotifications?.(this, old.id, new Set(read));
          }
        }
      }
      for (const rid of this.readingPositions.keys()) {
        if (!roomIds.has(rid)) {
          this.readingPositions.delete(rid);
        }
      }
      const encrypted = this.encryptedRoomIds();
      // A vanished encrypted room must never become eligible for the plaintext draft store.
      for (const rid of previousEncrypted) {
        if (roomIds.has(rid) && !encrypted.has(rid)) {
          this.purgeRoomLocalState(rid);
        }
      }
      for (const rid of encrypted) {
        if (!previousEncrypted.has(rid)) {
          this.purgeRoomLocalState(rid);
        }
      }
      if (this.outbox().some((item) => encrypted.has(item.rid) || !roomIds.has(item.rid))) {
        this.outbox.update((items) =>
          items.filter((item) => !encrypted.has(item.rid) && roomIds.has(item.rid)),
        );
        saveQueuedMessages(this.key, this.outbox(), encrypted);
      }
      void this.loadPeerPresence(rooms, forcePresence);
      const current = this.room();
      let awaitingE2E = false;
      const oldKeysChanged =
        (current?.oldRoomKeys?.length ?? 0) !== (previous?.oldRoomKeys?.length ?? 0) ||
        (current?.oldRoomKeys ?? []).some(
          (k, i) => k?.E2EKey !== previous?.oldRoomKeys?.[i]?.E2EKey,
        );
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
          previous?.e2eKeyId !== current.e2eKeyId ||
          oldKeysChanged)
      ) {
        awaitingE2E = true;
        void this.ensureRoomE2EKey(current).then((ok) => {
          if (this.disposed || this.selected() !== current.id) {
            return;
          }
          if (!ok) {
            if (this.reconnectingRoom === current.id) {
              this.reconnectingRoom = "";
            }
            this.connection?.select("");
            return;
          }
          this.connection?.select(current.id, this.room()?.e2eKeyId);
          if (!this.cachedOffline()) {
            void this.load();
          }
        });
      }
      if (this.pendingOfflineOnline) {
        this.pendingOfflineOnline = false;
        const active = this.room();
        if (active && !this.deferredHistory) {
          if (active.section !== "direct" && !this.cachedOffline()) {
            void this.loadRoomRoles(active.id);
          }
          if (!active.encrypted) {
            this.connection?.select(active.id);
          } else if (!awaitingE2E) {
            if (this.e2e.isReady()) {
              awaitingE2E = true;
              void this.ensureRoomE2EKey(active).then((ok) => {
                if (this.disposed || this.selected() !== active.id) {
                  return;
                }
                if (ok) {
                  this.connection?.select(active.id, this.room()?.e2eKeyId);
                  if (!this.cachedOffline()) {
                    void this.load();
                  }
                } else {
                  if (this.reconnectingRoom === active.id) {
                    this.reconnectingRoom = "";
                  }
                  this.connection?.select("");
                }
              });
            } else {
              this.connection?.select("");
              void this.syncE2EState();
            }
          }
        }
      }
      if (this.pendingReconnectSync) {
        this.pendingReconnectSync = false;
        if (!awaitingE2E) {
          if (this.reconnectingRoom && this.reconnectingRoom === this.selected()) {
            void this.load();
          } else {
            this.reconnectingRoom = "";
          }
        }
      }
      if (this.pendingOutboxFlush) {
        this.pendingOutboxFlush = false;
        const prep = this.reconnectPrep ?? Promise.resolve();
        void prep.then(() => this.flushOutboxOnReconnect());
      }
      this.scheduleCacheSave();
      return true;
    } catch (e) {
      if (request === this.roomRequest && !this.disposed) {
        this.reconnectingRoom = "";
        const failure = reason(e);
        this.error.set(failure);
        logEvent("warn", "network", "Room refresh failed: " + failure.key, this.client.base);
      }
      return false;
    }
  }

  get messageSearch():
    | Pick<LiveConnection, "messageSearchProvider" | "searchMessages">
    | undefined {
    return !this.disposed && !this.cachedOffline() && this.status() === "connected"
      ? this.connection
      : undefined;
  }

  async searchOffline(rid: string, filter: OfflineQuery) {
    const version = this.cacheVersion;
    if (
      !this.cachedOffline() ||
      this.disposed ||
      !this.rooms().some((r) => r.id === rid && !r.encrypted)
    ) {
      return { messages: [], hasMore: false };
    }
    const page = await offlineHistory(this.key, rid, { ...filter, userId: this.me.id });
    if (this.cacheVersion !== version || this.disposed || !this.cachedOffline()) {
      return { messages: [], hasMore: false };
    }
    if (page) {
      return page;
    }
    const list = this.cache?.messages[rid] ?? [];
    return {
      messages: list
        .filter(
          (m) =>
            (!filter.query || m.text.toLowerCase().includes(filter.query.toLowerCase())) &&
            (!filter.author || m.username === filter.author.replace(/^@/, "")) &&
            (!filter.date || new Date(m.time).toISOString().slice(0, 10) === filter.date) &&
            (!filter.filename ||
              [
                m.attachment ?? "",
                ...(m.files ?? []).map((f) => f.title),
                ...(m.images ?? []).map((i) => i.title),
              ].some((name) => name.toLowerCase().includes(filter.filename!.toLowerCase()))) &&
            (!filter.kind ||
              (filter.kind === "pinned"
                ? m.pinned
                : filter.kind === "link"
                  ? /https?:/.test(m.text)
                  : m.starredIds?.includes(this.me.id))),
        )
        .reverse(),
      hasMore: false,
    };
  }

  private localCursor?: Pick<Message, "time" | "id">;
  private async loadLocal(rid: string, older = false) {
    if (!older) {
      this.localCursor = undefined;
    }
    const version = this.cacheVersion;
    const generation = ++this.generation;
    this.loading.set(true);
    const page = await offlineHistory(this.key, rid, older ? { before: this.localCursor } : {});
    if (this.disposed || generation !== this.generation || this.selected() !== rid) {
      return;
    }
    this.loading.set(false);
    if (!this.cachedOffline() || version !== this.cacheVersion || this.room()?.encrypted) {
      return;
    }
    if (page) {
      this.localCursor = page.messages.at(-1);
      this.items.set(mergeMessages(this.items(), page.messages.slice().reverse(), rid));
      this.previous.set(page.hasMore && this.localCursor ? "offline" : "");
    }
    this.historyReady.set(true);
  }

  async load(older = false) {
    const room = this.room();
    if (
      room &&
      !room.encrypted &&
      !this.disposed &&
      !this.deferredHistory &&
      this.status() !== "expired" &&
      this.cachedOffline() &&
      !this.loading()
    ) {
      return this.loadLocal(room.id, older);
    }
    if (
      !room ||
      this.disposed ||
      this.deferredHistory ||
      this.status() === "expired" ||
      this.cachedOffline()
    ) {
      return;
    }
    if (room.encrypted && !this.roomE2EReady(room)) {
      if (this.reconnectingRoom === room.id) {
        this.reconnectingRoom = "";
      }
      return;
    }
    const cursor = older ? this.previous() : "";
    if (older && (!cursor || this.loading())) {
      return;
    }
    const generation = ++this.generation;
    const isCurrent = () => generation === this.generation && this.status() !== "expired";
    this.loading.set(true);
    this.error.set(null);
    try {
      // The last completed fetch is the checkpoint. An already received live
      // event must not advance it past edits or deletions missed offline.
      const since = this.lastHistory;
      const version = this.cacheVersion;
      const result = await this.client.history(room.id, cursor);
      if (!isCurrent()) {
        return;
      }
      const changes =
        !older && since ? await this.client.changes(room.id, since, isCurrent) : null;
      if (!isCurrent()) {
        return;
      }
      const rawIncoming = result.messages.concat(changes?.updated || []);
      const incoming = room.encrypted
        ? await this.decryptBatch(room.id, rawIncoming)
        : rawIncoming;
      const root = this.activeThread()?.id;
      const rawReplies = root ? (changes?.replies.filter((m) => m.tmid === root) ?? []) : [];
      const replies =
        room.encrypted && rawReplies.length
          ? await this.decryptBatch(room.id, rawReplies)
          : rawReplies;
      if (!isCurrent()) {
        return;
      }
      if (!older && version === this.cacheVersion) {
        this.cachePaused = false;
      }
      batch(() => {
        if (changes?.deleted.length) {
          this.receiveDeletions(changes.deleted);
        }
        if (changes) {
          const edited = changes.updated
            .concat(changes.replies)
            .filter((m) => m.edited)
            .map((m) => m.id);
          if (edited.length) {
            this.hooks?.onDismissNotifications?.(this, room.id, new Set(edited));
          }
        }
        this.receive(incoming);
        const removedReplies = changes?.replies.filter(
          (m) => m.systemType === "rm" && !this.removed.has(m.id),
        );
        if (removedReplies?.length) {
          this.receiveRemovals(removedReplies);
        }
        if (root && this.activeThread()?.id === root && replies.length) {
          this.threadItems.update((items) =>
            mergeMessages(
              items,
              replies.filter((m) => this.acceptsMessage(m)),
              room.id,
            ),
          );
        }
        if (older || !this.historyReady()) {
          this.previous.set(result.previous);
        }
        if (!older) {
          if (this.reconnectingRoom === room.id) {
            this.reconnectingRoom = "";
            const latest = this.room();
            if (changes && latest) {
              const notification = catchupNotification(
                latest,
                this.me,
                changes.updated.concat(changes.replies),
                since,
                this.removed,
              );
              if (notification) {
                this.hooks?.onNotification?.(this, notification);
              }
            }
          }
          this.lastHistory = Math.max(since, result.checkpoint);
          this.historyReady.set(true);
        }
        this.scheduleCacheSave();
      });
    } catch (e) {
      if (generation === this.generation) {
        if (this.reconnectingRoom === room.id) {
          this.reconnectingRoom = "";
        }
        this.error.set(reason(e));
      }
    } finally {
      if (generation === this.generation) {
        this.loading.set(false);
      }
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
    ) {
      return false;
    }
    const request = ++this.jumpRequest;
    if (this.items().some((m) => m.id === msgId)) {
      return true;
    }
    if (this.cachedOffline()) {
      const version = this.cacheVersion;
      const page = await offlineHistory(this.key, room.id, { id: msgId });
      if (
        !page?.messages.length ||
        this.disposed ||
        this.status() === "expired" ||
        this.selected() !== room.id ||
        version !== this.cacheVersion ||
        request !== this.jumpRequest ||
        !this.cachedOffline() ||
        this.room()?.encrypted
      ) {
        return false;
      }
      this.items.set(mergeMessages(this.items(), page.messages, room.id));
      return true;
    }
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
      ) {
        return false;
      }
      this.receive(finalList);
      this.historicalJump.set(true);
      return this.items().some((m) => m.id === msgId);
    } catch {
      return false;
    }
  }

  async findReadingAnchor(position: ReadingPosition) {
    const room = this.room();
    if (!room || (room.encrypted && !this.roomE2EReady(room))) {
      return;
    }
    const target = this.loadMessageContext(position.messageId);
    const request = this.jumpRequest;
    if (await target) {
      return position.messageId;
    }
    const isCurrent = () =>
      !this.disposed &&
      this.status() !== "expired" &&
      this.selected() === room.id &&
      request === this.jumpRequest &&
      (!room.encrypted || this.roomE2EReady(this.room()));
    if (!isCurrent()) {
      return;
    }
    const first = this.items()[0];
    // A deleted anchor may be older than the current page. Find the messages just before it.
    if (!this.cachedOffline() && position.time > 0 && (!first || first.time > position.time)) {
      const around = await this.client
        .history(room.id, String(Math.floor(position.time) + 1))
        .catch(() => null);
      if (!isCurrent() || this.cachedOffline()) {
        return;
      }
      if (around?.messages.length) {
        const nearby = room.encrypted
          ? await this.decryptBatch(room.id, around.messages)
          : around.messages;
        if (!isCurrent()) {
          return;
        }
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
    if (room?.encrypted && !this.roomE2EReady(room)) {
      return null;
    }
    if (!room || this.disposed || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
      return null;
    }
    const ms = Date.parse(dateStr.trim() + "T00:00:00.000Z");
    if (!Number.isFinite(ms)) {
      return null;
    }
    const request = ++this.jumpRequest;
    try {
      const context = await this.client.historyAtDate(room, ms);
      if (this.disposed || request !== this.jumpRequest || this.selected() !== room.id) {
        return null;
      }
      const finalList = room.encrypted ? await this.decryptBatch(room.id, context) : context;
      if (
        !finalList.length ||
        this.disposed ||
        request !== this.jumpRequest ||
        this.selected() !== room.id
      ) {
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

  removeMembership(rid: string) {
    if (this.disposed || !this.rooms().some((room) => room.id === rid)) {
      return;
    }
    ++this.roomRequest;
    const remaining = this.rooms().filter((room) => room.id !== rid);
    this.rooms.set(remaining);
    this.purgeRoomLocalState(rid);
    if (this.selected() === rid) {
      this.select(remaining[0]?.id || "");
    }
    this.scheduleCacheSave();
    this.hooks?.onSessionChange?.();
  }

  private purgeRoomLocalState(rid: string) {
    this.e2e.forgetRoom(rid);
    if (rid === this.selected()) {
      this.editing.set(null);
      this.quoting.set(null);
      this.draft.set(null);
    }
    for (const [key, m] of this.archiveChanges) {
      if (m.rid === rid) {
        this.archiveChanges.delete(key);
      }
    }
    void dropLocalMessages(this.key, rid);
    this.collisions.update((items) => new Map([...items].filter(([, c]) => c.rid !== rid)));
    this.drafts.delete(rid);
    this.cursors.delete(rid);
    this.readingPositions.delete(rid);
    for (const key of this.threadPositions.keys()) {
      if (key.startsWith(rid + "|")) {
        this.threadPositions.delete(key);
      }
    }
    if (
      !this.rooms().some((room) => room.id === rid) &&
      this.groups().some((g) => g.roomIds.includes(rid))
    ) {
      this.setGroups(
        this.groups().map((g) => ({ ...g, roomIds: g.roomIds.filter((id) => id !== rid) })),
      );
    }
    this.roomRolesCache.delete(rid);
    this.bumpRoomRoles(rid);
    this.uploadControllers.get(rid)?.abort();
    if (this.outbox().some((message) => message.rid === rid)) {
      this.outbox.update((list) => list.filter((message) => message.rid !== rid));
      saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
    }
    this.hooks?.onDismissNotifications?.(this, rid);
    this.quotes.delete(rid);
    for (const [tmid, entry] of this.threadDrafts) {
      if (entry.rid === rid) {
        this.threadDrafts.delete(tmid);
      }
    }
    this.scheduleDraftSave();
  }

  async deleteRoom(room: Room) {
    if (this.disposed) {
      return false;
    }
    await this.client.deleteRoom(room);
    if (this.disposed) {
      return false;
    }
    this.removeMembership(room.id);
    return true;
  }

  async translateMessage(message: Message, targetLang?: string) {
    if (this.disposed || this.room()?.encrypted) {
      return null;
    }
    const updated = await this.client.translateMessage(message.id, targetLang);
    if (!this.disposed && updated && updated.rid === this.selected()) {
      this.receive([updated]);
    }
    return updated;
  }

  private clearThreadTyping() {
    for (const timer of this.threadTypingTimers.values()) {
      clearTimeout(timer);
    }
    this.threadTypingTimers.clear();
    clearTimeout(this.threadTypingStop);
    this.lastThreadTypingAt = 0;
    this.lastThreadTypingId = "";
    this.threadTyping.set([]);
  }

  private receiveThreadActivity(tmid: string, args: unknown) {
    if (this.disposed || this.activeThread()?.id !== tmid || !Array.isArray(args)) {
      return;
    }
    const name = typeof args[0] === "string" ? args[0].trim() : "";
    const actions = Array.isArray(args[1]) ? args[1] : [];
    if (!name || name === this.activityName()) {
      return;
    }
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
    if (!rid || !tmid || this.disposed || this.room()?.encrypted) {
      return;
    }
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
    if (this.flushingOutbox || this.cachedOffline()) {
      return;
    }
    const pending = this.outbox().filter((q) => q.status === "failed");
    if (!pending.length || this.disposed || this.status() === "expired") {
      return;
    }
    this.flushingOutbox = true;
    try {
      for (const item of pending) {
        if (this.disposed || this.status() === "expired") {
          return;
        }
        const live = this.outbox().find((q) => q.id === item.id);
        if (!live || live.status === "sending") {
          continue;
        }
        const room = this.rooms().find((r) => r.id === item.rid);
        if (!room) {
          continue;
        }
        if (room.encrypted) {
          this.cancelQueued(item.id);
          continue;
        }
        const existing = await this.client.getMessage(item.id).catch(() => null);
        if (this.disposed || this.status() === "expired") {
          return;
        }
        if (!this.outbox().includes(live)) {
          continue;
        }
        if (existing) {
          if (
            existing.id !== item.id ||
            existing.rid !== item.rid ||
            existing.uid !== this.me.id
          ) {
            if (item.rid === this.selected()) {
              this.error.set({ key: "error.mismatch" });
            }
            continue;
          }
          this.cancelQueued(item.id);
          if (item.rid === this.selected()) {
            if (existing.tmid) {
              this.receiveThreadReply(existing);
            }
            if (!existing.tmid || item.tshow) {
              this.receive([existing]);
            }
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
    if (this.disposed) {
      return false;
    }
    try {
      await this.client.hideRoom(room);
      if (this.disposed) {
        return false;
      }
      this.removeMembership(room.id);
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e, room.name));
      }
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
      const encryptionChanged =
        settings.encrypted !== undefined && settings.encrypted !== room.encrypted;
      this.patchRoom(room.id, {
        ...(settings.roomName !== undefined ? { name: settings.roomName } : {}),
        ...(settings.roomTopic !== undefined ? { topic: settings.roomTopic } : {}),
        ...(settings.roomAnnouncement !== undefined
          ? { announcement: settings.roomAnnouncement }
          : {}),
        ...(settings.roomDescription !== undefined
          ? { description: settings.roomDescription }
          : {}),
        ...(settings.readOnly !== undefined ? { readonly: settings.readOnly } : {}),
        ...(settings.encrypted !== undefined ? { encrypted: settings.encrypted } : {}),
      });
      if (encryptionChanged) {
        this.purgeRoomLocalState(room.id);
        if (room.id === this.selected()) {
          this.closeThread();
          this.select("");
          this.select(room.id);
        }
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
      if (settings.muted || settings.desktopNotifications === "nothing") {
        this.hooks?.onDismissNotifications?.(this, room.id);
      }
      this.scheduleCacheSave();
    }
  }

  async createDiscussion(prid: string, name: string, pmid?: string, reply?: string) {
    const id = await this.client.createDiscussion(prid, name, pmid, reply);
    if (this.disposed) {
      return "";
    }
    await this.refreshRooms();
    if (id && !this.disposed && this.rooms().some((r) => r.id === id)) {
      this.select(id);
    }
    return id;
  }

  async createTeam(name: string, isPrivate: boolean, members: string[] = []) {
    const roomId = await this.client.createTeam(name, isPrivate, members);
    if (this.disposed) {
      return "";
    }
    await this.refreshRooms();
    if (roomId && !this.disposed && this.rooms().some((r) => r.id === roomId)) {
      this.select(roomId);
    }
    return roomId;
  }

  async replyInDirect(message: Message) {
    const sourceRoom = this.room();
    if (!sourceRoom || !message.username || this.disposed) {
      return "";
    }
    const link = quoteLink(this.client.base, sourceRoom, message.id);
    const dmId = await this.openDirectWith(message.username);
    if (!dmId || this.disposed || this.selected() !== dmId) {
      return "";
    }
    if (this.editing()) {
      this.cancelEdit();
    }
    const prefill = `[ ](${link}) `;
    this.replaceDraft(messageDocument(prefill));
    this.cursors.delete(dmId);
    this.scheduleDraftSave();
    return dmId;
  }

  reconnect() {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    logEvent("info", "ddp", "Manual workspace reconnect requested", this.client.base);
    this.connection?.reconnect();
    void this.refresh();
  }

  async retryQueued(item: QueuedMessage) {
    if (this.disposed || this.cachedOffline() || this.status() === "expired") {
      return;
    }
    const live = this.outbox().find((q) => q.id === item.id);
    if (!live || live.status === "sending") {
      return;
    }

    // Never send plaintext outbox entries into an encrypted room.
    const room = this.rooms().find((r) => r.id === item.rid);
    if (room?.encrypted) {
      this.cancelQueued(item.id);
      return;
    }
    if (!canPostInRoom(this.me, room, this.permissions())) {
      return;
    }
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
      if (this.disposed || this.status() === "expired") {
        return;
      }
      this.cancelQueued(item.id);
      if (item.rid === this.selected()) {
        if (sent.tmid) {
          this.receiveThreadReply(sent);
        }
        if (!sent.tmid || item.tshow) {
          this.receive([sent]);
        }
      }
    } catch (e) {
      if (this.disposed || this.status() === "expired") {
        return;
      }
      const err = reason(e);
      this.outbox.update((list) =>
        list.map((q) => (q.id === item.id ? { ...q, status: "failed", error: err.key } : q)),
      );
      saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
    }
  }

  cancelQueued(id: string) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    this.outbox.update((list) => list.filter((q) => q.id !== id));
    saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
  }

  editQueued(item: QueuedMessage) {
    if (this.disposed || this.status() === "expired" || this.sending()) {
      return;
    }
    const live = this.outbox().find((q) => q.id === item.id);
    if (!live || live.status === "sending") {
      return;
    }
    this.cancelQueued(item.id);
    if (item.rid === this.selected()) {
      if (this.editing()) {
        this.cancelEdit();
      }
      this.replaceDraft(messageDocument(item.text));
      this.cursors.delete(item.rid);
      this.scheduleDraftSave();
    }
  }

  async refresh() {
    this.error.set(null);
    if (this.accessChanging()) {
      this.invalidateAccess();
    }
    void this.refreshPermissions();
    void this.refreshProfile().catch((e: unknown) => {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
    });
    await this.refreshRooms(true);
    await this.load();
  }

  async favorite(roomId?: string) {
    const room = roomId ? this.rooms().find((r) => r.id === roomId) : this.room();
    if (!room || this.disposed) {
      return;
    }
    try {
      await this.client.favorite(room.id, !room.favorite);
      if (!this.disposed) {
        this.patchRoom(room.id, { favorite: !room.favorite });
      }
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
    }
  }

  markRoomRead(room: Room) {
    if (this.disposed || this.cachedOffline() || this.status() === "expired") {
      return;
    }
    const pending = this.reading.get(room.id);
    if (pending) {
      return pending;
    }
    const before = this.rooms().find((r) => r.id === room.id);
    if (!before) {
      return;
    }
    const request = this.client
      .read(room.id)
      .then(() => {
        if (this.disposed || this.status() === "expired") {
          return;
        }
        const current = this.rooms().find((r) => r.id === room.id);
        if (!current || !sameReceipt(current, before)) {
          return;
        }
        if (this.manuallyUnreadRoomId === room.id) {
          this.manuallyUnreadRoomId = "";
        }
        this.patchRoom(room.id, { unread: 0, alert: false, userMentions: 0, groupMentions: 0 });
        this.hooks?.onDismissNotifications?.(this, room.id, undefined, current.unreadThreads);
        this.scheduleCacheSave();
      })
      .catch((e: unknown) => {
        if (!this.disposed) {
          this.error.set(reason(e, room.name));
        }
      })
      .finally(() => {
        this.reading.delete(room.id);
      });
    this.reading.set(room.id, request);
    return request;
  }

  async markRoomUnread(room: Room) {
    if (this.disposed || this.cachedOffline()) {
      return;
    }
    try {
      await this.reading.get(room.id);
      if (this.disposed) {
        return;
      }
      await this.client.markRoomUnread(room.id);
      if (this.disposed) {
        return;
      }
      if (this.selected() === room.id) {
        this.manuallyUnreadRoomId = room.id;
      }
      this.patchRoom(room.id, { alert: true });
      this.scheduleCacheSave();
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
    }
  }

  async toggleRoomMute(room: Room) {
    if (this.disposed || this.cachedOffline()) {
      return;
    }
    const nextMuted = !room.muted;
    try {
      await this.saveRoomNotification(room, {
        muted: nextMuted,
        desktopNotifications: room.desktopNotifications || "default",
        mobilePushNotifications: room.mobilePushNotifications || "default",
        emailNotifications: room.emailNotifications || "default",
      });
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
    }
  }

  async archiveRoom(room: Room, archive: boolean) {
    if (this.disposed) {
      return false;
    }
    try {
      await this.client.archiveRoom(room, archive);
      if (this.disposed) {
        return false;
      }
      if (archive) {
        this.removeMembership(room.id);
      }
      void this.refreshRooms();
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e, room.name));
      }
      return false;
    }
  }

  async createDirect(usernames: string[]) {
    if (this.disposed) {
      return "";
    }
    const id = await this.client.createDirect(usernames);
    if (this.disposed) {
      return "";
    }
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) {
      this.select(id);
    }
    return id;
  }

  async createChannel(
    name: string,
    options: { private: boolean; readOnly?: boolean; members?: string[] },
  ) {
    if (this.disposed) {
      return "";
    }
    const id = await this.client.createChannel(name, options);
    if (this.disposed) {
      return "";
    }
    await this.refreshRooms();
    if (!this.disposed && this.rooms().some((r) => r.id === id)) {
      this.select(id);
    }
    return id;
  }

  async joinChannel(roomId: string, joinCode?: string) {
    if (this.disposed || this.joining.has(roomId)) {
      return "";
    }
    this.joining.add(roomId);
    try {
      if (!this.rooms().some((r) => r.id === roomId)) {
        await this.client.joinChannel(roomId, joinCode);
      }
      if (this.disposed) {
        return "";
      }
      await this.refreshRooms();
      if (this.disposed) {
        return "";
      }
      if (!this.rooms().some((r) => r.id === roomId)) {
        if (this.joinRequests().get(roomId) === "rejected") {
          throw new RequestError(403, "error.joinDenied");
        }
        throw new RequestError(0, "error.pendingRoom");
      }
      this.select(roomId);
      return roomId;
    } catch (e) {
      if (
        !this.disposed &&
        e instanceof RequestError &&
        (e.key === "error.pendingRoom" || e.key === "error.joinDenied" || e.status === 403)
      ) {
        const denied = e.key !== "error.pendingRoom";
        this.joinRequests.set(
          new Map(this.joinRequests()).set(roomId, denied ? "rejected" : "pending"),
        );
        if (denied) {
          throw new RequestError(403, "error.joinDenied");
        }
      }
      throw e;
    } finally {
      this.joining.delete(roomId);
    }
  }

  async leaveRoom(room: Room) {
    if (this.disposed) {
      return false;
    }
    try {
      await this.client.leaveRoom(room);
      if (this.disposed) {
        return false;
      }
      this.removeMembership(room.id);
      void this.refreshRooms();
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e, room.name));
      }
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
    if (!this.canEdit(message) || this.sending() || this.file() || this.extraFiles().length) {
      return;
    }
    if (!this.editing()) {
      const original = this.draft();
      if (original) {
        this.drafts.set(message.rid, original);
      } else {
        this.drafts.delete(message.rid);
      }
    }
    this.quoting.set(null);
    this.editing.set(message);
    this.replaceDraft(messageDocument(message.text));
  }

  cancelEdit() {
    if (!this.editing()) {
      return;
    }
    this.editing.set(null);
    const quotes = this.quotes.get(this.selected());
    this.quoting.set(quotes?.[0] ?? null);
    this.quoteCount.set(quotes?.length ?? 0);
    this.replaceDraft(this.drafts.get(this.selected()) ?? null);
  }

  quote(message: Message) {
    if (
      this.sending() ||
      message.rid !== this.selected() ||
      message.placeholder ||
      (message.systemType && message.systemType !== "e2e")
    ) {
      return;
    }
    if (this.editing()) {
      this.cancelEdit();
    }
    this.quoteBatch([message]);
  }

  quoteBatch(messages: Message[]) {
    if (
      !messages.length ||
      this.sending() ||
      this.disposed ||
      messages.some(
        (m) =>
          m.rid !== this.selected() ||
          m.placeholder ||
          (m.systemType && m.systemType !== "e2e"),
      )
    ) {
      return;
    }
    if (this.editing()) {
      this.cancelEdit();
    }
    this.quotes.set(this.selected(), messages);
    this.quoting.set(messages[0]);
    this.quoteCount.set(messages.length);
    this.scheduleDraftSave();
  }

  cancelQuote() {
    if (!this.quoting() && !this.quotes.has(this.selected())) {
      return;
    }
    this.quoting.set(null);
    this.quoteCount.set(0);
    this.quotes.delete(this.selected());
    this.scheduleDraftSave();
  }

  threadDraft(tmid: string) {
    return this.threadDrafts.get(tmid)?.text ?? "";
  }

  setThreadDraft(tmid: string, text: string) {
    if (text) {
      this.threadDrafts.set(tmid, { rid: this.selected(), text });
    } else {
      this.threadDrafts.delete(tmid);
    }
    this.scheduleDraftSave();
  }

  private async loadThreadParticipants(messages: Message[], request: number) {
    const known = new Map(
      this.items()
        .concat(messages)
        .map((m) => [m.uid, m]),
    );
    const ids = new Set(messages.flatMap((message) => message.replies?.slice(0, 4) ?? []));
    const missing: string[] = [];
    const profiles = { ...this.threadParticipants() };
    for (const id of ids) {
      if (!id || profiles[id]) {
        continue;
      }
      const message = known.get(id);
      const username =
        id === this.me.id
          ? this.me.profile.username
          : (message?.username ?? this.peerIdToUsername.get(id));
      if (username) {
        profiles[id] = {
          username,
          name: id === this.me.id ? this.me.name : message?.author || username,
        };
      } else {
        missing.push(id);
      }
    }
    this.threadParticipants.set(profiles);
    for (
      let i = 0;
      i < missing.length && !this.disposed && request === this.threadListRequest;
      i += 3
    ) {
      await Promise.all(
        missing.slice(i, i + 3).map(async (id) => {
          const user = await this.client.userInfo(id, true).catch(() => null);
          if (user?.id === id && !this.disposed && request === this.threadListRequest) {
            this.threadParticipants.update((list) => ({
              ...list,
              [id]: { username: user.username, name: user.name },
            }));
          }
        }),
      );
    }
  }

  async markThreadRead(tmid: string) {
    const room = this.room();
    if (
      !room?.unreadThreads?.includes(tmid) ||
      this.disposed ||
      this.status() === "expired" ||
      this.cachedOffline() ||
      this.readingThreads.has(tmid)
    ) {
      return;
    }
    this.readingThreads.add(tmid);
    try {
      await this.client.readThread(tmid);
      if (this.disposed) {
        return;
      }
      const live = this.rooms().find((item) => item.id === room.id);
      if (live?.unreadThreads === room.unreadThreads) {
        this.patchRoom(room.id, {
          unreadThreads: room.unreadThreads.filter((id) => id !== tmid),
          mentionedThreads: room.mentionedThreads?.filter((id) => id !== tmid),
        });
        this.hooks?.onDismissNotifications?.(this, room.id, new Set([tmid]));
        this.scheduleCacheSave();
      }
    } catch (error) {
      if (!this.disposed && this.selected() === room.id) {
        this.error.set(reason(error, room.name));
      }
    } finally {
      this.readingThreads.delete(tmid);
    }
  }

  async loadThreadsList(more = false) {
    const room = this.room();
    if (!room || this.disposed || room.encrypted) {
      return;
    }
    const request = ++this.threadListRequest;
    const rid = room.id;
    const offset = more ? this.threadList().length : 0;
    this.threadListLoading.set(true);
    try {
      const list = await this.client.threadsList(rid, 30, offset);
      if (!this.disposed && request === this.threadListRequest && this.selected() === rid) {
        const visible = list.filter((m) => m.rid === rid && !this.removed.has(m.id));
        if (more) {
          const seen = new Set(this.threadList().map((m) => m.id));
          this.threadList.set([
            ...this.threadList(),
            ...visible.filter((m) => !seen.has(m.id)),
          ]);
        } else {
          this.threadList.set(visible);
        }
        void this.loadThreadParticipants(visible, request);
        this.threadListHasMore.set(list.length >= 30);
      }
    } catch (e) {
      if (!this.disposed && request === this.threadListRequest && this.selected() === rid) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadListRequest) {
        this.threadListLoading.set(false);
      }
    }
  }

  async openThread(root: Message, aroundId?: string) {
    const room = this.room();
    if (
      !room ||
      this.disposed ||
      (room.encrypted && !this.roomE2EReady(room)) ||
      root.rid !== room.id
    ) {
      return;
    }
    const request = ++this.threadRequest;
    this.threadOffset = 0;
    if (this.activeThread()?.id !== root.id) {
      this.clearThreadTyping();
    }
    if (this.threadSelection?.id !== root.id) {
      this.threadSelection = undefined;
    }
    batch(() => {
      this.activeThread.set(root);
      this.threadItems.set([]);
      this.threadHasMore.set(false);
      this.threadLoading.set(true);
      this.threadSending.set(this.pendingThreads.has(root.id));
    });
    try {
      const anchor = !aroundId && !room.encrypted ? this.threadPosition(root.id) : undefined;
      let page;
      try {
        page = await this.client.threadMessages(root.id, 0, 50, aroundId || anchor?.messageId);
      } catch (error) {
        if (
          !anchor ||
          !(error instanceof RequestError) ||
          ![400, 404].includes(error.status) ||
          this.disposed ||
          request !== this.threadRequest
        ) {
          throw error;
        }
        this.rememberThreadPosition(root.id, null);
        page = await this.client.threadMessages(root.id, 0, 50);
      }
      const messages = room.encrypted
        ? await this.decryptBatch(room.id, page.messages)
        : page.messages;
      if (
        !this.disposed &&
        request === this.threadRequest &&
        this.activeThread()?.id === root.id
      ) {
        this.threadOffset = page.nextOffset;
        this.threadItems.set(
          mergeMessages(
            this.threadItems(),
            messages.filter((m) => this.acceptsMessage(m)),
            room.id,
          ),
        );
        this.threadHasMore.set(page.hasMore);
      }
    } catch (e) {
      if (
        !this.disposed &&
        request === this.threadRequest &&
        this.activeThread()?.id === root.id
      ) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadRequest) {
        this.threadLoading.set(false);
      }
    }
  }

  async loadMoreThreadMessages() {
    const room = this.room();
    const root = this.activeThread();
    if (!room || !root || this.disposed || this.threadLoading() || !this.threadHasMore()) {
      return;
    }
    const request = ++this.threadRequest;
    this.threadLoading.set(true);
    try {
      const page = await this.client.threadMessages(root.id, this.threadOffset, 50);
      const messages = room.encrypted
        ? await this.decryptBatch(room.id, page.messages)
        : page.messages;
      if (
        !this.disposed &&
        request === this.threadRequest &&
        this.activeThread()?.id === root.id
      ) {
        this.threadOffset = page.nextOffset;
        this.threadItems.set(
          mergeMessages(
            this.threadItems(),
            messages.filter((m) => this.acceptsMessage(m)),
            room.id,
          ),
        );
        this.threadHasMore.set(page.hasMore);
      }
    } catch (e) {
      if (
        !this.disposed &&
        request === this.threadRequest &&
        this.activeThread()?.id === root.id
      ) {
        this.error.set(reason(e, room.name));
      }
    } finally {
      if (!this.disposed && request === this.threadRequest) {
        this.threadLoading.set(false);
      }
    }
  }

  closeThread() {
    this.threadRequest++;
    this.threadSelection = undefined;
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
      this.collisions().has("thread:" + root.id) ||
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
        if (!encrypted) {
          return false;
        }
        const sent = await this.client.sendEncrypted(rid, id, encrypted, {
          tmid,
          tshow: alsoSend,
        });
        message = { ...sent, text, placeholder: undefined, decrypted: true };
      } else {
        message = await this.client.send(rid, id, text, { tmid, tshow: alsoSend });
      }
      if (this.disposed || this.status() === "expired") {
        return false;
      }
      if (this.threadDraft(tmid).trim() === text) {
        this.setThreadDraft(tmid, "");
      }
      if (this.selected() !== rid || (room.encrypted && !this.roomE2EReady())) {
        return false;
      }
      if (this.removed.has(tmid)) {
        return true;
      }
      const latest = this.currentRoot(root);
      let nextCount = Math.max((root.tcount ?? 0) + 1, latest.tcount ?? 0);
      if (this.activeThread()?.id === tmid) {
        this.threadItems.set(mergeMessages(this.threadItems(), [message], rid));
        nextCount = Math.max(nextCount, this.threadItems().length);
      }
      const nextUsers = [...new Set([...(latest.replies ?? []), this.me.id])];
      const updatedRoot: Message = {
        ...latest,
        tcount: nextCount,
        tlm: Math.max(latest.tlm ?? 0, message.time),
        replies: nextUsers,
        updated: Math.max(latest.updated, message.time),
      };
      this.receive(alsoSend ? [updatedRoot, message] : [updatedRoot]);
      if (this.activeThread()?.id === tmid) {
        this.activeThread.set(updatedRoot);
      }
      this.threadList.update((list) => {
        const others = list.filter((item) => item.id !== tmid);
        return [updatedRoot, ...others];
      });
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e, room.name));
      }
      return false;
    } finally {
      this.pendingThreads.delete(tmid);
      if (
        !this.disposed &&
        (this.activeThread()?.id === tmid || this.pendingThreads.size === 0)
      ) {
        this.threadSending.set(
          this.activeThread() ? this.pendingThreads.has(this.activeThread()!.id) : false,
        );
      }
    }
  }

  private validUpload(room: Room, file: File) {
    const current = this.rooms().find((r) => r.id === room.id);
    return (
      !this.disposed &&
      this.status() !== "expired" &&
      !this.accessChanging() &&
      !!current &&
      current.encrypted === room.encrypted &&
      (!room.encrypted ||
        (current.e2eKeyId === room.e2eKeyId && this.selected() === room.id)) &&
      canPostInRoom(this.me, current, this.permissions(), this.roomE2EReady(current)) &&
      !this.uploadError(file, current)
    );
  }

  async uploadThreadFile(root: Message, file: File, description = "") {
    const room = this.room();
    if (
      this.disposed ||
      !room ||
      root.rid !== room.id ||
      this.collisions().has("thread:" + root.id) ||
      !this.canPost() ||
      this.pendingThreads.has(root.id)
    ) {
      return false;
    }
    const restriction = this.uploadError(file, room);
    if (restriction) {
      this.error.set(restriction);
      return false;
    }
    const rid = room.id;
    const tmid = root.id;
    this.pendingThreads.add(tmid);
    this.threadSending.set(true);
    this.error.set(null);
    try {
      const upload = await this.client.upload(rid, file, description.trim(), tmid, {
        encryption: room.encrypted ? this.e2e : undefined,
        valid: () => this.validUpload(room, file),
        progress: (percent) => {
          if (!this.disposed && this.activeThread()?.id === tmid) {
            this.threadProgress.set({ tmid, percent });
          }
        },
      });
      if (this.disposed || this.status() === "expired") {
        return false;
      }
      if (description.trim() && this.threadDraft(tmid).trim() === description.trim()) {
        this.setThreadDraft(tmid, "");
      }
      const message = room.encrypted ? (await this.decryptBatch(rid, [upload]))[0] : upload;
      if (
        this.selected() !== rid ||
        this.room()?.encrypted !== room.encrypted ||
        (room.encrypted && !this.roomE2EReady())
      ) {
        return false;
      }
      if (this.removed.has(tmid)) {
        return true;
      }
      const latest = this.currentRoot(root);
      let nextCount = Math.max((root.tcount ?? 0) + 1, latest.tcount ?? 0);
      if (this.activeThread()?.id === tmid) {
        this.threadItems.set(mergeMessages(this.threadItems(), [message], rid));
        nextCount = Math.max(nextCount, this.threadItems().length);
      }
      const nextUsers = [...new Set([...(latest.replies ?? []), this.me.id])];
      const updatedRoot: Message = {
        ...latest,
        tcount: nextCount,
        tlm: Math.max(latest.tlm ?? 0, message.time),
        replies: nextUsers,
        updated: Math.max(latest.updated, message.time),
      };
      this.receive([updatedRoot]);
      if (this.activeThread()?.id === tmid) {
        this.activeThread.set(updatedRoot);
      }
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e, room.name));
      }
      return false;
    } finally {
      this.pendingThreads.delete(tmid);
      if (this.threadProgress()?.tmid === tmid) {
        this.threadProgress.set(null);
      }
      if (!this.disposed) {
        this.threadSending.set(
          this.activeThread() ? this.pendingThreads.has(this.activeThread()!.id) : false,
        );
      }
    }
  }

  private taskUpdates = new Set<string>();
  async toggleTask(message: Message, index: number, checked: boolean) {
    if (this.taskUpdates.has(message.id) || !this.canEdit(message)) {
      return;
    }
    const text = taskUpdate(message.text, index, checked);
    if (text === undefined) {
      return;
    }
    this.taskUpdates.add(message.id);
    try {
      const current = await this.client.getMessage(message.id);
      if (this.disposed || !this.canEdit(message) || this.removed.has(message.id)) {
        return;
      }
      if (
        current?.rid !== message.rid ||
        current.id !== message.id ||
        current.text !== message.text ||
        !this.canEdit(current)
      ) {
        if (current && current.rid === message.rid && current.id === message.id) {
          this.patchMessageLocal(current);
        }
        this.error.set({ key: "error.taskChanged" });
        return;
      }
      const edited = await this.client.edit(message.rid, message.id, text);
      if (
        !this.disposed &&
        edited.rid === message.rid &&
        edited.id === message.id &&
        !this.removed.has(message.id)
      ) {
        this.patchMessageLocal(edited);
      }
    } catch (e) {
      if (!this.disposed && this.selected() === message.rid) {
        this.error.set(reason(e));
      }
    } finally {
      this.taskUpdates.delete(message.id);
    }
  }

  async runCard(
    source: Message,
    action: Exclude<MessageAction, { kind: "link" }>,
    requestId: string,
  ) {
    const allowed = () =>
      this.canPost() &&
      !this.room()?.encrypted &&
      this.selected() === source.rid &&
      !this.removed.has(source.id) &&
      !this.sending() &&
      !this.editing() &&
      this.items().some((m) => m.id === source.id && m.updated === source.updated);
    if (!allowed()) {
      return false;
    }
    try {
      if (action.kind === "quote") {
        const message =
          this.items().find((m) => m.id === action.id) ??
          (await this.client.getMessage(action.id));
        if (
          !allowed() ||
          !message ||
          message.rid !== source.rid ||
          message.id !== action.id ||
          this.removed.has(message.id)
        ) {
          return false;
        }
        this.quote(message);
      } else if (action.kind === "reply") {
        const existing = this.draft();
        const content = messageDocument(action.message);
        this.replaceDraft(
          !existing
            ? content
            : {
                type: "doc",
                content: [...(existing.content ?? []), ...(content.content ?? [])],
              },
        );
        this.cursors.delete(source.rid);
        this.scheduleDraftSave();
      } else {
        const result = await this.client.send(
          source.rid,
          requestId,
          action.message,
          source.tmid ? { tmid: source.tmid } : undefined,
        );
        if (!this.disposed && this.selected() === source.rid) {
          if (result.tmid) {
            this.receiveThreadReply(result);
          } else {
            this.receive([result]);
          }
        }
      }
      return true;
    } catch (e) {
      if (!this.disposed && this.selected() === source.rid) {
        this.error.set(reason(e));
      }
      return false;
    }
  }

  async editThreadMessage(message: Message, raw: string) {
    const text = raw.trim();
    if (!text || !this.canEdit(message)) {
      return false;
    }
    try {
      const updated = await this.client.edit(message.rid, message.id, text);
      if (this.disposed || this.selected() !== message.rid) {
        return false;
      }
      this.patchMessageLocal(updated);
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
      await this.refreshAfterRejection(message);
      return false;
    }
  }

  private patchMessageLocal(updated: Message) {
    if (updated.rid !== this.selected() || this.removed.has(updated.id)) {
      return;
    }
    this.items.update((list) => list.map((m) => (m.id === updated.id ? updated : m)));
    this.threadItems.update((list) => list.map((m) => (m.id === updated.id ? updated : m)));
    if (this.activeThread()?.id === updated.id) {
      this.activeThread.set(updated);
    }
    this.scheduleCacheSave();
  }

  private updateMessage(rid: string, id: string, update: (current: Message) => Message) {
    if (rid !== this.selected() || this.removed.has(id)) {
      return;
    }
    let changed = false;
    this.items.update((list) =>
      list.map((m) => {
        if (m.id !== id) {
          return m;
        }
        changed = true;
        return update(m);
      }),
    );
    this.threadItems.update((list) =>
      list.map((m) => {
        if (m.id !== id) {
          return m;
        }
        changed = true;
        return update(m);
      }),
    );
    const root = this.activeThread();
    if (root?.id === id) {
      changed = true;
      this.activeThread.set(update(root));
    }
    if (changed) {
      this.scheduleCacheSave();
    }
  }

  private currentRoot(root: Message) {
    return (
      (this.activeThread()?.id === root.id ? this.activeThread() : undefined) ??
      this.items().find((m) => m.id === root.id) ??
      this.threadList().find((m) => m.id === root.id) ??
      root
    );
  }

  async toggleFollowThread(root: Message) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    const following = (root.replies ?? []).includes(this.me.id);
    try {
      if (following) {
        await this.client.unfollowMessage(root.id);
      } else {
        await this.client.followMessage(root.id);
      }
      if (this.disposed || this.selected() !== root.rid || this.removed.has(root.id)) {
        return;
      }
      const current = this.currentRoot(root);
      const replies = following
        ? (current.replies ?? []).filter((id) => id !== this.me.id)
        : [...new Set([...(current.replies ?? []), this.me.id])];
      const updated: Message = { ...current, replies };
      if (following) {
        void this.markThreadRead(root.id);
      }
      this.patchMessageLocal(updated);
      this.threadList.update((list) =>
        list.map((item) => (item.id === root.id ? updated : item)),
      );
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
    }
  }

  private async refreshAfterRejection(message: Message) {
    if (this.disposed || this.selected() !== message.rid || this.room()?.encrypted) {
      return;
    }
    const latest = await this.client.getMessage(message.id).catch(() => null);
    if (
      this.disposed ||
      this.selected() !== message.rid ||
      this.room()?.encrypted ||
      latest?.rid !== message.rid ||
      latest.id !== message.id ||
      this.removed.has(message.id)
    ) {
      return;
    }
    if (latest.systemType === "rm") {
      this.receiveRemovals([latest]);
    } else if (message.tmid) {
      this.receiveThreadReply(latest);
    } else {
      this.receive([latest]);
    }
  }

  async remove(message: Message) {
    if (!this.canDelete(message)) {
      this.error.set({ key: "error.forbidden" });
      return;
    }
    try {
      await this.client.remove(message.rid, message.id);
      if (this.disposed || this.selected() !== message.rid) {
        return;
      }
      if (message.tcount || this.policy().Message_ShowDeletedStatus === true) {
        this.receiveRemovals([
          removedMessage(message, {
            uid: this.me.id,
            username: this.me.profile.username,
            author: this.me.name,
          }),
        ]);
      } else {
        this.receiveDeletions([message.id]);
      }
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
      await this.refreshAfterRejection(message);
    }
  }

  async react(message: Message, emoji: string) {
    if (
      this.disposed ||
      this.status() === "expired" ||
      this.accessChanging() ||
      message.rid !== this.selected() ||
      this.room()?.encrypted ||
      message.placeholder ||
      (message.systemType && message.systemType !== "e2e")
    ) {
      return;
    }
    const username = this.me.profile.username;
    if (!username) {
      return;
    }
    const { next, shouldReact } = toggleReactionMap(
      message.reactions,
      emoji,
      username,
      this.me.name,
    );
    this.updateMessage(message.rid, message.id, (cur) => ({ ...cur, reactions: next }));
    try {
      await this.client.react(message.id, emoji, shouldReact);
    } catch (e) {
      if (!this.disposed) {
        this.updateMessage(message.rid, message.id, (cur) => {
          const reactedNow = cur.reactions?.[emoji]?.usernames.includes(username) ?? false;
          if (reactedNow !== shouldReact) {
            return cur;
          }
          return {
            ...cur,
            reactions: toggleReactionMap(cur.reactions, emoji, username, this.me.name).next,
          };
        });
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
    if (!uid) {
      return [];
    }
    return this.roomRoles()[uid] ?? [];
  }

  workspaceRolesOf(uid: string): string[] {
    if (!uid || uid !== this.me.id) {
      return [];
    }
    const ignored = new Set(["user", "livechat-agent", "livechat-manager"]);
    return (this.me.roles ?? [])
      .filter((r) => !ignored.has(r.toLowerCase()))
      .map((r) => Workspace.formatRole(r));
  }

  private bumpRoomRoles(rid: string) {
    this.roomRolesLoaded.delete(rid);
    this.roomRolesVersion.set(rid, (this.roomRolesVersion.get(rid) ?? 0) + 1);
  }

  async refreshMembership(rid: string) {
    this.bumpRoomRoles(rid);
    await Promise.all([
      this.loadRoomRoles(rid),
      this.refreshRooms(),
      this.refreshPermissions(),
    ]);
  }

  private async loadRoomRoles(rid: string) {
    if (!rid || this.disposed || this.status() === "expired" || this.roomRolesLoaded.has(rid)) {
      return;
    }
    const version = (this.roomRolesVersion.get(rid) ?? 0) + 1;
    this.roomRolesVersion.set(rid, version);
    this.roomRolesLoaded.add(rid);
    try {
      const entries = await this.client.roomRoles(rid);
      if (
        this.disposed ||
        this.status() === "expired" ||
        this.roomRolesVersion.get(rid) !== version ||
        !this.rooms().some((r) => r.id === rid)
      ) {
        return;
      }
      const map: Record<string, string[]> = {};
      for (const entry of entries) {
        if (entry.username && entry.name && entry.name !== entry.username) {
          this.rememberName(entry.username, entry.name);
        }
        const formatted = [...new Set(entry.roles.map((r) => Workspace.formatRole(r)))];
        if (formatted.length) {
          map[entry.uid] = formatted;
        }
      }
      this.roomRolesCache.set(rid, map);
      if (this.selected() === rid) {
        this.roomRoles.set(map);
      }
    } catch {
      // Optional endpoint on restricted or older servers; omit badges silently.
    }
  }

  // Room roles, old messages and reactions can introduce new names indefinitely.
  private rememberName(username: string, name: string) {
    if (this.disposed) {
      return;
    }
    this.knownNames.delete(username);
    this.knownNames.set(username, name);
    if (this.knownNames.size > 2048) {
      this.knownNames.delete(this.knownNames.keys().next().value!);
    }
  }

  displayNameOf(username: string): string | undefined {
    if (!username) {
      return undefined;
    }
    if (this.me.profile.username === username && this.me.name) {
      return this.me.name;
    }
    const cached = this.knownNames.get(username);
    if (cached) {
      return cached;
    }
    for (const m of this.items()) {
      if (m.username === username && m.author && m.author !== username) {
        this.rememberName(username, m.author);
        return m.author;
      }
    }
    for (const m of this.threadItems()) {
      if (m.username === username && m.author && m.author !== username) {
        this.rememberName(username, m.author);
        return m.author;
      }
    }
    return undefined;
  }

  cachedUserProfile(username: string): UserProfileInfo | null {
    if (this.disposed || this.status() === "expired") {
      return null;
    }
    const cached = this.userProfiles.get(username.trim());
    if (cached && cached.value && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    return null;
  }

  async getUserProfile(username: string): Promise<UserProfileInfo> {
    if (this.disposed || this.status() === "expired") {
      throw new RequestError(0, "error.network");
    }
    const key = username.trim();
    const cached = this.userProfiles.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.request;
    }
    this.userProfiles.delete(key);
    const presenceAtRequest = this.peerPresenceByUsername(username);
    const entry: {
      request: Promise<UserProfileInfo>;
      value?: UserProfileInfo;
      expiresAt: number;
    } = {
      expiresAt: Infinity,
      request: this.client.userInfo(username).then(
        (profile) => {
          entry.value = profile;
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
          if (this.userProfiles.get(key) === entry) {
            this.userProfiles.delete(key);
          }
          throw error;
        },
      ),
    };
    this.userProfiles.set(key, entry);
    if (this.userProfiles.size > 64) {
      const oldest = this.userProfiles.keys().next().value;
      if (oldest !== undefined) {
        this.userProfiles.delete(oldest);
      }
    }
    return entry.request;
  }

  async loadReactionNames(message: Message) {
    if (
      this.disposed ||
      this.cachedOffline() ||
      this.status() === "expired" ||
      !message.reactions
    ) {
      return;
    }
    const entries = Object.entries(message.reactions);
    if (!entries.length) {
      return;
    }
    const self = this.me.profile.username;
    const needsCustom = entries.some(([emoji]) => reactionGlyph(emoji) === emoji);
    if (needsCustom && !this.emojisLoaded) {
      void this.loadCustomEmojis();
    }
    const needsNames = entries.some(([, data]) => {
      const others = data.usernames.filter((u) => u !== self);
      return others.length > 0 && (!data.names || data.names.length < data.usernames.length);
    });
    if (!needsNames) {
      return;
    }
    const sig = entries.map(([k, v]) => `${k}:${v.usernames.join(",")}`).join("|");
    if (
      this.reactionNamesFetched.get(message.id) === sig ||
      this.reactionNamesPending.has(message.id)
    ) {
      return;
    }
    this.reactionNamesPending.add(message.id);
    const version = this.cacheVersion;
    try {
      const full = await this.client.getMessage(message.id);
      if (this.disposed || version !== this.cacheVersion) {
        return;
      }
      this.reactionNamesFetched.delete(message.id);
      if (sig.length <= 4096) {
        this.reactionNamesFetched.set(message.id, sig);
      }
      if (this.reactionNamesFetched.size > 256) {
        this.reactionNamesFetched.delete(this.reactionNamesFetched.keys().next().value!);
      }
      if (!full?.reactions) {
        return;
      }
      for (const [, data] of Object.entries(full.reactions)) {
        if (!data.names) {
          continue;
        }
        for (let i = 0; i < data.usernames.length; i++) {
          const u = data.usernames[i];
          const n = data.names[i];
          if (u && n && n !== u) {
            this.rememberName(u, n);
          }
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
    if (!this.canPin(message)) {
      return false;
    }
    const nextPinned = !message.pinned;
    try {
      await this.client.pin(message.id, nextPinned);
      if (this.disposed) {
        return false;
      }
      this.updateMessage(message.rid, message.id, (cur) => ({
        ...cur,
        pinned: nextPinned,
        pinnedBy: nextPinned ? this.me.profile.username : undefined,
      }));
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
      return false;
    }
  }

  async toggleStar(message: Message) {
    if (!this.canStar(message)) {
      return false;
    }
    const starred = this.isStarred(message);
    try {
      await this.client.star(message.id, !starred);
      if (this.disposed) {
        return false;
      }
      this.updateMessage(message.rid, message.id, (cur) => {
        const ids = starred
          ? (cur.starredIds ?? []).filter((id) => id !== this.me.id)
          : [...new Set([...(cur.starredIds ?? []), this.me.id])];
        return {
          ...cur,
          starredIds: ids.length ? ids : undefined,
        };
      });
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
      return false;
    }
  }

  async forwardMessages(
    messages: Message[],
    targets: string[],
    ids: Map<string, string>,
    active: () => boolean,
  ) {
    const sent: string[] = [];
    if (!messages.length || !targets.length || this.disposed || this.cachedOffline()) {
      return sent;
    }
    const sourceId = messages[0].rid;
    const [rooms, permissions, me] = await Promise.all([
      this.client.rooms(),
      this.client.workspacePermissions(),
      this.client.me(),
    ]);
    const source = rooms.find((room) => room.id === sourceId);
    if (
      !source ||
      source.encrypted ||
      source.private ||
      source.section === "direct" ||
      source.livechat ||
      source.prid ||
      me.id !== this.me.id
    ) {
      return sent;
    }
    const links = messages
      .map((m) => "[ ](" + quoteLink(this.client.base, source, m.id) + ")")
      .join(" ");
    for (const rid of new Set(targets)) {
      if (
        !active() ||
        this.disposed ||
        this.accessChanging() ||
        this.status() === "expired" ||
        this.selected() !== sourceId
      ) {
        break;
      }
      const live = this.room();
      if (
        !live ||
        live.private ||
        live.section === "direct" ||
        live.livechat ||
        live.prid ||
        live.encrypted ||
        messages.some(
          (m) =>
            m.rid !== sourceId ||
            m.placeholder ||
            m.systemType ||
            !this.items().some(
              (item) => item.id === m.id && !item.placeholder && !item.systemType,
            ),
        )
      ) {
        break;
      }
      const target = rooms.find((room) => room.id === rid);
      if (
        !target ||
        target.livechat ||
        target.encrypted ||
        this.rooms().some((r) => r.id === rid && (r.livechat || r.encrypted)) ||
        !canPostInRoom(me, target, permissions) ||
        !canPostInRoom(
          this.me,
          this.rooms().find((r) => r.id === rid),
          this.permissions(),
        )
      ) {
        continue;
      }
      const id = ids.get(rid) ?? crypto.randomUUID().replace(/-/g, "").slice(0, 17);
      ids.set(rid, id);
      try {
        const created = await this.client.send(rid, id, links);
        if (!this.disposed && rid === this.selected()) {
          this.receive([created]);
        }
        sent.push(rid);
      } catch {
        /* The dialog keeps only failed targets selected for retry. */
      }
    }
    return sent;
  }

  async markMessageUnread(message: Message) {
    if (this.disposed || this.status() === "expired" || message.uid === this.me.id) {
      return false;
    }
    const list = this.items();
    const idx = list.findIndex((m) => m.id === message.id);
    const count = idx >= 0 ? list.length - idx : 1;
    try {
      await this.reading.get(message.rid);
      if (this.disposed) {
        return false;
      }
      await this.client.markUnread(message.id);
      if (this.disposed) {
        return false;
      }
      if (this.selected() === message.rid) {
        this.manuallyUnreadRoomId = message.rid;
      }
      this.patchRoom(message.rid, {
        unread: count,
        alert: true,
        lastSeen: Math.max(0, message.time - 1),
      });
      this.scheduleCacheSave();
      return true;
    } catch (e) {
      if (!this.disposed) {
        this.error.set(reason(e));
      }
      return false;
    }
  }

  async openDirectWith(username: string) {
    if (!username || this.disposed) {
      return "";
    }
    const existing = this.rooms().find(
      (r) => r.section === "direct" && r.username === username,
    );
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
    if (
      this.disposed ||
      (!text && !file && !extras.length) ||
      !room ||
      this.sending() ||
      !this.canPost() ||
      (!this.editing() && this.collisions().has("room:" + room.id))
    ) {
      return;
    }
    const rid = room.id;
    const editing = this.editing();
    if (editing && !this.canEdit(editing)) {
      this.error.set({ key: "error.forbidden", room: room.name });
      return;
    }
    const quoted = editing ? null : this.quoting();
    if ((file || extras.length) && !this.uploadsEnabled(room)) {
      this.error.set({ key: "error.uploadDisabled", room: room.name });
      return;
    }
    const command =
      !room.encrypted && !editing && !file && !extras.length && !quoted
        ? /^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i.exec(text)
        : null;
    const wireText = quoted
      ? (this.quotes.get(rid) ?? [quoted])
          .map((message) => "[ ](" + quoteLink(this.client.base, room, message.id) + ")")
          .join(" ") +
        " " +
        text
      : text;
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
        if (this.disposed || this.status() === "expired") {
          return;
        }
        const target = this.rooms().find((r) => r.id === rid);
        if (!canPostInRoom(this.me, target, this.permissions())) {
          throw new RequestError(403, "error.forbidden");
        }
      }
      let message: Message | undefined;
      const cmd = command?.[1].toLowerCase();
      if (cmd && this.commands().some((c) => c.command.toLowerCase() === cmd)) {
        runningCommand = true;
        await this.client.runCommand(cmd, rid, (command?.[2] ?? "").trim());
      } else if (file || extras.length) {
        this.activity.startUpload(rid);
        const controller = new AbortController();
        this.uploadControllers.set(rid, controller);
        const queue: { file: File; name: string; caption: string; extraId?: string }[] = [];
        if (file) {
          queue.push({ file, name: this.fileName(), caption: this.fileCaption().trim() });
        }
        for (const item of extras) {
          queue.push({
            file: item.file,
            name: item.name,
            caption: item.description.trim(),
            extraId: item.id,
          });
        }
        for (const [index, entry] of queue.entries()) {
          if (controller.signal.aborted) {
            return;
          }
          const target = this.rooms().find((r) => r.id === rid);
          if (
            !target ||
            target.encrypted !== room.encrypted ||
            !canPostInRoom(this.me, target, this.permissions(), this.roomE2EReady(target))
          ) {
            throw new RequestError(403, "error.forbidden");
          }
          const restriction = this.uploadError(entry.file, target);
          if (restriction) {
            this.error.set(restriction);
            return;
          }
          this.uploading.set({ rid, index: index + 1, total: queue.length, name: entry.name });
          const usesDraft = index === 0;
          const uploaded = await this.client.upload(
            rid,
            entry.file,
            usesDraft ? wireText : "",
            undefined,
            {
              name: entry.name,
              encryption: room.encrypted ? this.e2e : undefined,
              valid: () => this.validUpload(room, entry.file),
              description: entry.caption,
              signal: controller.signal,
              progress: (percent) => {
                if (!this.disposed && !controller.signal.aborted) {
                  this.uploading.update((current) =>
                    current?.rid === rid && current.index === index + 1
                      ? { ...current, percent }
                      : current,
                  );
                }
              },
            },
          );
          if (this.disposed || this.status() === "expired") {
            return;
          }
          // The first successful upload already consumed its caption, even if a later file fails.
          if (usesDraft && !("recoveredDraft" in uploaded && uploaded.recoveredDraft)) {
            clearDraft = true;
          }
          const posted = room.encrypted ? await this.decryptBatch(rid, [uploaded]) : [uploaded];
          if (
            rid === this.selected() &&
            !controller.signal.aborted &&
            this.room()?.encrypted === room.encrypted &&
            (!room.encrypted || this.roomE2EReady())
          ) {
            this.receive(posted);
          }
          if (entry.extraId) {
            this.removeStagedFile(entry.extraId);
          } else if (file && file === this.file()) {
            this.file.set(null);
            this.fileCaption.set("");
          }
        }
        return;
      } else if (room.encrypted) {
        const encrypted = await this.e2e.encryptForRoom(rid, wireText);
        if (!encrypted || this.selected() !== rid || !this.canPost() || !this.roomE2EReady()) {
          throw new RequestError(0, "error.forbidden");
        }
        const sent = await this.client.sendEncrypted(rid, id, encrypted);
        message = { ...sent, text: wireText, placeholder: undefined, decrypted: true };
      } else if (editing) {
        message = await this.client.edit(rid, id, text);
      } else {
        message = await this.client.send(rid, id, wireText);
      }
      if (this.disposed || this.status() === "expired") {
        return;
      }
      if (
        message &&
        rid === this.selected() &&
        this.room()?.encrypted === room.encrypted &&
        (!room.encrypted || this.roomE2EReady())
      ) {
        this.receive([message]);
      }
      clearDraft = true;
    } catch (e) {
      if (this.disposed || this.status() === "expired") {
        return;
      }
      if (
        this.uploadControllers.get(rid)?.signal.aborted &&
        e instanceof RequestError &&
        e.key === "error.network"
      ) {
        return;
      }
      if (editing) {
        await this.refreshAfterRejection(editing);
      }
      if (
        rid === this.selected() &&
        this.items().some((m) => m.id === id && m.uid === this.me.id && m.text === wireText)
      ) {
        clearDraft = true;
      } else {
        const err = reason(e, room.name);
        this.error.set(err);
        if (err.key === "error.roomReadOnly" || err.key === "error.forbidden") {
          void this.refreshRooms();
        }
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
            if (this.editing()?.id === editing.id) {
              this.cancelEdit();
            }
          } else {
            if (quoted && this.quoting()?.id === quoted.id) {
              this.cancelQuote();
            }
            if (this.draft() === draft) {
              this.replaceDraft(null);
            }
          }
        }
        if (!editing && this.drafts.get(rid) === draft) {
          this.drafts.delete(rid);
        }
        if (!editing && (!this.drafts.has(rid) || this.selected() === rid)) {
          this.cursors.delete(rid);
        }
        if (quoted && this.quotes.get(rid)?.[0]?.id === quoted.id) {
          this.quotes.delete(rid);
        }
        this.scheduleDraftSave();
      }
      if (file || extras.length) {
        this.uploadControllers.delete(rid);
        if (this.uploading()?.rid === rid) {
          this.uploading.set(null);
        }
        this.activity.finishUpload(rid);
      }
      this.pending.delete(rid);
      if (this.selected() === rid) {
        this.sending.set(false);
      }
    }
  }

  notifyVideoConference(
    targetUid: string,
    action: "call" | "accepted" | "confirmed" | "rejected" | "canceled" | "join" | "end",
    params: { callId: string; uid: string; rid: string },
  ) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    this.connection?.notifyVideoConference(targetUid, action, params);
  }

  sendMediaSignal(signalPayload: Record<string, unknown>) {
    if (this.disposed || this.status() === "expired") {
      return;
    }
    this.connection?.sendMediaSignal(signalPayload);
  }

  close() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.mediaCall.close();
    if (conference.workspace() === this) {
      void conference.leave(false);
    }
    this.supportPolicy.close();
    this.apps.close();
    this.stopDraftWatch?.();
    this.userProfiles.clear();
    this.knownNames.clear();
    this.reactionNamesFetched.clear();
    this.reactionNamesPending.clear();
    this.roomRolesCache.clear();
    this.roomRolesLoaded.clear();
    this.roomRolesVersion.clear();
    for (const item of this.uploadControllers.values()) {
      item.abort();
    }
    this.uploadControllers.clear();
    clearTimeout(this.statusExpiryTimer);
    if (this.statusRetry) {
      clearTimeout(this.statusRetry.timer);
      this.statusRetry.finish();
    }
    this.nextPresence?.resolve(false);
    this.nextPresence = undefined;
    ++this.generation;
    clearTimeout(this.refreshTimer);
    clearTimeout(this.accessTimer);
    clearTimeout(this.cacheTimer);
    clearTimeout(this.draftTimer);
    clearTimeout(this.readingTimer);
    this.clearThreadTyping();
    this.lockE2E();
    this.avatarRequests.clear();
    this.avatarOrder.length = 0;
    this.avatars.set({});
    this.activity.close();
    this.connection?.stop();
    void this.calendar.close();
    this.client.dispose();
  }
}
