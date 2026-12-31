import type { RingEvent } from "./desktopAlerts";
import { MediaCallController } from "./mediaCall";
import { SupportPolicy } from "./lifecycle";
import { AppActions } from "./appActions";
import { MediaUse } from "./devices";
import { AccountCalendar } from "./calendar";
import { batch, computed, signal, type Signal } from "nsh";
import type { RichNodeJSON } from "nsh/base";
import { RoomActivity } from "./activity";
import {
  buildWorkspaceCache,
  clearWorkspaceCache,
  saveWorkspaceCache,
  type WorkspaceCache,
} from "./cache";
import { saveWorkspaceDrafts, type DraftBundle, type DraftCursor } from "./drafts";
import { maxDownloadBytes } from "./export";
import { WorkspaceE2E, wrapRoomKeyForPublicKey, type SealedFile } from "./e2e";
import { exportAccess } from "./export";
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
import { flushQueuedMessages, type QueuedMessage } from "./queue";
import { messageSource } from "./richText";
import type { ReadingPosition, SavedSession, SidebarGroup } from "./sessions";
import type { Notice } from "./language";
import {
  type Client,
  roomBadge,
  mergeMessages,
  RequestError,
  type JoinState,
  type AccountPolicy,
  type CustomEmojiItem,
  type CustomStatusItem,
  type Identity,
  type IncomingNotification,
  type LiveConnection,
  type Message,
  type MessageDeletion,
  type Presence,
  type Room,
  type SlashCommandItem,
  type Status,
  type UserProfileInfo,
} from "./protocol";
import type { Workspace } from "./workspace";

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

export function sameReceipt(a: Room, b: Room) {
  return (
    a.unread === b.unread &&
    !!a.alert === !!b.alert &&
    (a.userMentions ?? 0) === (b.userMentions ?? 0) &&
    (a.groupMentions ?? 0) === (b.groupMentions ?? 0) &&
    a.lastMessageTime === b.lastMessageTime &&
    a.lastSeen === b.lastSeen
  );
}

export function mapIfChanged<T>(list: T[], fn: (item: T) => T): T[] {
  let changed = false;
  let out: T[] | undefined;

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const next = fn(item);

    if (next !== item) {
      if (!changed) {
        changed = true;
        out = list.slice(0, i);
      }

      out!.push(next);
    } else if (changed) {
      out!.push(item);
    }
  }

  return changed ? out! : list;
}

// A subscription snapshot may have left the server before our read receipt
// arrived. Keep confirmed local changes only for the unchanged message range.
export function reconcileReceipts(then: Room, live: Room, incoming: Room) {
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

const EMPTY_WORKSPACE_ROLES: string[] = [];
const IGNORED_WORKSPACE_ROLES = new Set(["user", "livechat-agent", "livechat-manager"]);

export function formatWorkspaceRole(role: string): string {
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

export class WorkspaceBase {
  readonly rooms = signal<Room[]>([]);
  readonly joinRequests = signal(new Map<string, JoinState>());
  protected joining = new Set<string>();
  readonly selected = signal("");
  readonly mailUnsubscribed = signal("");
  readonly groups = signal<SidebarGroup[]>([]);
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
  protected iconPath = "";
  readonly minimumDesktopVersion = signal<string | undefined>(undefined);
  readonly e2e: WorkspaceE2E;
  readonly roomKeyReady = signal(false);
  readonly commands = signal<SlashCommandItem[]>([]);
  readonly customEmojis = signal<CustomEmojiItem[]>([]);
  readonly customStatuses = signal<CustomStatusItem[]>([]);
  readonly outbox = signal<QueuedMessage[]>([]);
  readonly extraFiles = signal<StagedAttachment[]>([]);
  protected commandsLoaded = false;
  protected emojisLoaded = false;
  protected readonly reactionNamesFetched = new Map<string, string>();
  protected reactionNamesPending = new Set<string>();
  protected readonly knownNames = new Map<string, string>();
  protected readonly userProfiles = new Map<
    string,
    { request: Promise<UserProfileInfo>; value?: UserProfileInfo; expiresAt: number }
  >();
  protected serverMetaLoaded = false;
  protected serverMetaRequest = 0;
  protected draftTimer?: number;
  private draftChanges = 0;
  private readonly draftSaveError: Notice = { key: "error.saveLocal" };
  protected readonly identity;
  protected profileRequest = 0;
  protected statusVersion = 0;
  protected nextPresence?: { value: Presence; resolve: (saved: boolean) => void };
  protected statusRetry?: { timer: number; finish: () => void };
  protected statusExpiryTimer?: number;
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
  protected uploadControllers = new Map<string, AbortController>();
  readonly siteName = signal("");
  readonly autoTranslateEnabled = signal(false);
  readonly historicalJump = signal(false);
  readonly threadTyping = signal<string[]>([]);
  readonly threadListHasMore = signal(false);
  protected threadTypingTimers = new Map<string, number>();
  protected threadTypingStop?: number;
  protected lastThreadTypingAt = 0;
  protected lastThreadTypingId = "";
  readonly activeThread = signal<Message | null>(null);
  readonly threadItems = signal<Message[]>([]);
  readonly threadLoading = signal(false);
  readonly threadHasMore = signal(false);
  readonly threadSending = signal(false);
  readonly threadProgress = signal<{ tmid: string; percent: number } | null>(null);
  readonly threadList = signal<Message[]>([]);
  readonly threadParticipants = signal<Record<string, { username: string; name: string }>>({});
  protected readonly readingThreads = new Set<string>();
  readonly threadListLoading = signal(false);
  readonly roomById = computed(() => {
    const map = new Map<string, Room>();
    const list = this.rooms();

    for (let i = 0; i < list.length; i++) {
      map.set(list[i].id, list[i]);
    }

    return map;
  });

  readonly currentRoom = computed(() => this.roomById().get(this.selected()));
  readonly roomAccessContext = computed(() => this.currentRoom(), {
    equals: (a, b) => {
      if (a === b) {
        return true;
      }

      if (!a || !b) {
        return false;
      }

      if (
        a.id !== b.id ||
        a.section !== b.section ||
        a.encrypted !== b.encrypted ||
        a.readonly !== b.readonly ||
        a.archived !== b.archived ||
        a.private !== b.private ||
        a.federated !== b.federated ||
        a.livechat !== b.livechat ||
        a.teamMain !== b.teamMain ||
        a.teamId !== b.teamId ||
        a.prid !== b.prid ||
        a.e2eKeyId !== b.e2eKeyId ||
        a.username !== b.username ||
        a.favorite !== b.favorite ||
        a.muted !== b.muted ||
        a.autoTranslate !== b.autoTranslate ||
        a.autoTranslateLanguage !== b.autoTranslateLanguage
      ) {
        return false;
      }

      const ar = a.roles;
      const br = b.roles;
      if (ar === br) {
        return true;
      }

      if (!ar || !br || ar.length !== br.length) {
        return false;
      }

      for (let i = 0; i < ar.length; i++) {
        if (ar[i] !== br[i]) {
          return false;
        }
      }

      return true;
    },
  });

  readonly myWorkspaceRoles: () => string[];
  readonly unreadBadge = computed(() => {
    const list = this.rooms();
    let total = 0;
    let hasDot = false;

    for (let i = 0; i < list.length; i++) {
      const b = roomBadge(list[i]);
      if (typeof b === "number") {
        total += b;
      } else if (b === "dot") {
        hasDot = true;
      }
    }

    return total > 0 ? total : hasDot ? ("dot" as const) : 0;
  });

  readonly unreadMark = computed(() => {
    const room = this.room();
    return room && !room.encrypted && room.unread > 0
      ? { count: room.unread, since: room.lastSeen ?? 0 }
      : null;
  });

  readonly cachedOffline = signal(false);
  readonly permissions = signal<WorkspacePermissions>();
  readonly peerPresence = signal<Record<string, { status: Presence; statusText?: string }>>({});
  protected readonly peerPresenceFetched = new Map<string, number>();
  protected readonly peerIdToUsername = new Map<string, string>();
  readonly draftRoomIds = signal<Set<string>>(new Set());
  protected readonly namesVersion = signal(0);

  readonly roomRoles = signal<Record<string, string[]>>({});
  protected readonly roomRolesCache = new Map<string, Record<string, string[]>>();
  protected readonly roomRolesLoaded = new Set<string>();
  protected readonly roomRolesVersion = new Map<string, number>();
  protected permissionRequest = 0;
  protected cache: WorkspaceCache | null = null;
  protected archiveChanges = new Map<string, Message>();
  protected cacheTimer?: number;
  readonly mediaUse = new MediaUse();
  readonly mediaCall: MediaCallController;
  readonly apps = new AppActions(this as unknown as Workspace);
  readonly supportPolicy: SupportPolicy;
  readonly activity = new RoomActivity((rid, actions) => {
    this.connection?.publishActivity(rid, this.activityName(), actions);
  });

  protected drafts = new Map<string, RichNodeJSON>();
  protected cursors = new Map<string, DraftCursor>();
  protected quotes = new Map<string, Message[]>();
  protected threadDrafts = new Map<string, { rid: string; text: string }>();
  protected pendingThreads = new Set<string>();
  protected flushingOutbox = false;
  protected threadRequest = 0;
  protected threadOffset = 0;
  protected threadListRequest = 0;
  protected readonly avatarSignals = new Map<string, Signal<string>>();
  protected readonly avatarLoaded = new Map<string, string>();
  protected avatarBytes = 0;
  protected readonly avatarRequests = new Map<string, Promise<string>>();
  protected avatarActiveFetches = 0;
  protected readonly avatarFetchQueue: (() => void)[] = [];
  protected readonly draftHasTextCache = new WeakMap<RichNodeJSON, boolean>();
  protected readonly stagedFiles = new Map<
    string,
    { file: File | null; fileName: string; fileCaption: string; extraFiles: StagedAttachment[] }
  >();
  protected readonly e2eKeyRequested = new Map<string, number>();
  protected syncedRoomId = "";
  protected refreshPermInFlight?: Promise<boolean>;
  protected connection?: LiveConnection;
  protected hooks?: WorkspaceHooks;
  protected generation = 0;
  protected loadAbort?: AbortController;
  protected roomsAbort?: AbortController;
  protected selectingRoom = "";
  protected jumpRequest = 0;
  protected roomRequest = 0;
  protected refreshTimer?: number;
  protected reading = new Map<string, Promise<void>>();
  protected readingPositions = new Map<string, ReadingPosition>();
  protected threadPositions = new Map<string, ReadingPosition>();
  protected readingTimer?: number;
  // Keep an explicit unread flag while the user stays in that room.
  protected manuallyUnreadRoomId = "";
  protected disposed = false;
  protected pending = new Set<string>();
  protected lastHistory = 0;
  protected removed = new Map<string, "hidden" | "notice">();
  protected removedFiles = new Set<string>();
  protected verifyingSession = false;
  protected accessTimer?: number;
  protected accessVersion = 0;
  protected deferredHistory = false;
  protected reconnectingRoom = "";
  protected pendingReconnectSync = false;
  protected pendingOutboxFlush = false;
  protected pendingOfflineOnline = false;
  protected reconnectPrep?: Promise<void>;
  readonly accessChanging = signal(false);
  readonly lastDeletion = signal<MessageDeletion | null>(null);
  protected stopDraftWatch?: () => void;

  protected self(): Workspace {
    return this as unknown as Workspace;
  }

  protected reconcileDrafts(_next: DraftBundle) {}

  protected readonly readPeerDrafts = (next: DraftBundle) => this.reconcileDrafts(next);
  protected persistedDrafts: DraftBundle = { rooms: {}, threads: {} };
  readonly collisions = signal(
    new Map<string, { rid: string; doc?: RichNodeJSON; text?: string }>(),
  );

  protected loadingEmojis = false;
  protected loadingCommands = false;
  protected loadingE2EState?: Promise<boolean>;
  protected e2eKeyRequest = 0;
  protected statusListRequest = 0;
  // A clear must outlive pending saves, window shutdown and subscription refreshes.
  // Resume caching only when a fresh request for room history succeeds.
  protected cachePaused = false;
  protected cacheVersion = 0;
  protected localCursor?: Pick<Message, "time" | "id">;
  protected taskUpdates = new Set<string>();

  constructor(
    protected readonly host: string,
    me: Identity,
    readonly client: Client,
  ) {
    this.supportPolicy = new SupportPolicy(client.base);
    this.calendar = new AccountCalendar(client, client.base + "|" + me.id);
    this.e2e = new WorkspaceE2E(client.base);
    this.mediaCall = new MediaCallController(this as unknown as Workspace);
    this.identity = signal(me);
    this.myWorkspaceRoles = computed(() => {
      const roles = this.identity().roles;
      if (!roles?.length) {
        return EMPTY_WORKSPACE_ROLES;
      }

      const result: string[] = [];

      for (let i = 0; i < roles.length; i++) {
        const role = roles[i];
        if (!IGNORED_WORKSPACE_ROLES.has(role.toLowerCase())) {
          result.push(formatWorkspaceRole(role));
        }
      }

      return result.length ? result : EMPTY_WORKSPACE_ROLES;
    });
    this.presence.set(me.presence);
    this.statusText.set(me.statusText);
  }

  room() {
    return this.currentRoom();
  }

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

  draftCursor(rid: string) {
    return this.editing() ? undefined : this.cursors.get(rid);
  }

  uploadLimit() {
    const limit = this.policy().FileUpload_MaxFileSize;
    return limit !== undefined && limit >= 0
      ? Math.min(limit, maxAttachmentBytes)
      : maxAttachmentBytes;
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

  protected encryptedRoomIds() {
    return new Set(
      this.rooms()
        .filter((r) => r.encrypted)
        .map((r) => r.id),
    );
  }

  async loadCommands() {
    if (this.loadingCommands || this.commandsLoaded || this.disposed || this.cachedOffline()) {
      return;
    }

    try {
      this.loadingCommands = true;
      const list = await this.client.commandsList();

      if (!this.disposed) {
        this.commandsLoaded = true;
        if (list.length) {
          this.commands.set(list);
        }
      }
    } catch {
      // Allow retrying on subsequent opens after transient failure.
    } finally {
      this.loadingCommands = false;
    }
  }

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

    const req = ++this.statusListRequest;
    const list = await this.client.customStatuses().catch(() => []);
    if (!this.disposed && req === this.statusListRequest) {
      this.customStatuses.set(list);
    }
  }

  async syncE2EState(): Promise<boolean> {
    if (this.disposed) {
      return false;
    }

    if (this.e2e.isReady()) {
      return true;
    }

    if (this.loadingE2EState) {
      return this.loadingE2EState;
    }

    const run = this.client
      .fetchE2EKeys()
      .then(
        (keys) => {
          if (this.disposed) {
            return false;
          }

          this.e2e.markHasServerKeys(!!keys);
          return true;
        },
        () => false,
      )
      .finally(() => {
        if (this.loadingE2EState === run) {
          this.loadingE2EState = undefined;
        }
      });

    this.loadingE2EState = run;
    return run;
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

    for (let i = 0; i < users.length; i += 16) {
      if (!allowed()) {
        return;
      }

      const wrapped = await Promise.all(
        users.slice(i, i + 16).map(async (u) => {
          try {
            const key = await wrapRoomKeyForPublicKey(
              u.publicKey,
              exported.keyId,
              exported.jwkString,
            );

            return { _id: u.id, key };
          } catch {
            return null;
          }
        }),
      );

      for (const entry of wrapped) {
        if (entry) {
          list.push(entry);
        }
      }
    }

    if (list.length && allowed() && this.e2e.hasRoomKey(rid, exported.keyId)) {
      await this.client.provideUsersSuggestedGroupKeys({ [rid]: list }).catch(() => {});
    }
  }

  protected async decryptBatch(rid: string, messages: Message[]): Promise<Message[]> {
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

  protected activityName() {
    return (this.policy().useRealName ? this.me.profile.name : "") || this.me.profile.username;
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

  isLivechatAgent() {
    return this.allowed(
      "view-l-room",
      undefined,
      !!this.me.roles?.some((role) =>
        ["livechat-agent", "livechat-manager", "livechat-monitor", "admin"].includes(role),
      ),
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

    batch(() => {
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
    });
  }

  protected roomE2EReady(room = this.room()) {
    return Boolean(
      room?.encrypted && this.roomKeyReady() && this.e2e.hasRoomKey(room.id, room.e2eKeyId),
    );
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

  protected uploadError(file: File, room = this.room()): Notice | null {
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
      batch(() => {
        this.fileName.set(file.name);
        this.fileCaption.set(description);
        this.file.set(file);
      });

      return;
    }

    this.extraFiles.update((list) => [
      ...list,
      { id: crypto.randomUUID(), file, name: file.name, description },
    ]);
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

  canPost() {
    if (this.disposed || this.status() === "expired" || this.accessChanging()) {
      return false;
    }

    const room = this.roomAccessContext();
    return canPostInRoom(this.me, room, this.permissions(), this.roomE2EReady(room));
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

    return canEditMessage(
      this.me,
      this.roomAccessContext(),
      message,
      this.policy(),
      this.permissions(),
    );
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

    const room = this.roomAccessContext();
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

    const room = this.roomAccessContext();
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

    const room = this.roomAccessContext();
    return canStarMessage(room, message, this.policy(), this.roomE2EReady(room));
  }

  canViewReadReceipts(message: Message) {
    const room = this.roomAccessContext();
    const policy = this.policy();
    return (
      !this.disposed &&
      this.status() !== "expired" &&
      !this.cachedOffline() &&
      !this.accessChanging() &&
      !!room &&
      room.id === message.rid &&
      !message.placeholder &&
      policy.Message_Read_Receipt_Enabled === true &&
      policy.Message_Read_Receipt_Store_Users === true &&
      (!room.federated || policy.Federation_Service_EDU_Process_Receipt === true)
    );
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

  protected applyPolicy(next: AccountPolicy) {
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

  discardCachedHistory() {
    clearTimeout(this.cacheTimer);
    this.cache = null;
    this.reactionNamesFetched.clear();
    if (this.knownNames.size) {
      this.knownNames.clear();
      this.namesVersion.update((v) => v + 1);
    }

    this.archiveChanges.clear();
    this.cachePaused = true;
    this.cacheVersion++;
  }

  protected snapshotCache() {
    const room = this.room();
    this.cache = buildWorkspaceCache(
      this.rooms(),
      this.cache,
      room && !this.historicalJump()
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

  protected async refreshPermissions() {
    if (this.refreshPermInFlight) {
      return this.refreshPermInFlight;
    }

    const request = ++this.permissionRequest;
    const job = this.client
      .workspacePermissions()
      .catch(() => undefined)
      .then((next) => {
        if (this.disposed || !next || request !== this.permissionRequest) {
          return false;
        }

        this.permissions.set(next);
        if (this.status() === "connected" && !this.mediaCall.registered()) {
          this.mediaCall.onConnected();
        }

        return true;
      })
      .finally(() => {
        if (this.refreshPermInFlight === job) {
          this.refreshPermInFlight = undefined;
        }
      });

    this.refreshPermInFlight = job;
    return job;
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

  protected async loadAvatar(me: Identity, request: number) {
    const image = await this.client.avatar(me).catch(() => "");
    if (!this.disposed && request === this.profileRequest) {
      this.avatar.set(image);
    }
  }

  protected avatarSignalFor(key: string) {
    let sig = this.avatarSignals.get(key);
    if (!sig) {
      sig = signal(this.avatarLoaded.get(key) ?? "");
      this.avatarSignals.set(key, sig);
    }

    return sig;
  }

  protected storeAvatar(key: string, image: string) {
    const existing = this.avatarLoaded.get(key);
    if (existing !== undefined) {
      this.avatarBytes -= existing.length;
      this.avatarLoaded.delete(key);
    }

    this.avatarLoaded.set(key, image);
    this.avatarBytes += image.length;

    const MAX_AVATAR_ENTRIES = 200;
    const MAX_AVATAR_CHARS = 8 * 1024 * 1024;

    while (
      this.avatarLoaded.size > MAX_AVATAR_ENTRIES ||
      (this.avatarBytes > MAX_AVATAR_CHARS && this.avatarLoaded.size > 1)
    ) {
      const oldest = this.avatarLoaded.keys().next().value;
      if (oldest === undefined) {
        break;
      }

      const oldVal = this.avatarLoaded.get(oldest);
      if (oldVal !== undefined) {
        this.avatarBytes -= oldVal.length;
      }

      this.avatarLoaded.delete(oldest);
      const oldSig = this.avatarSignals.get(oldest);
      if (oldSig) {
        oldSig.set("");
        this.avatarSignals.delete(oldest);
      }
    }

    const sig = this.avatarSignals.get(key);
    if (sig) {
      sig.set(image);
    }
  }

  protected runQueuedAvatarFetch(load: () => Promise<string>): Promise<string> {
    if (this.avatarActiveFetches < 6) {
      this.avatarActiveFetches++;
      return load().finally(() => {
        this.avatarActiveFetches--;
        const next = this.avatarFetchQueue.shift();
        if (next) {
          next();
        }
      });
    }

    return new Promise<string>((resolve) => {
      this.avatarFetchQueue.push(() => {
        if (this.disposed || this.status() === "expired") {
          resolve("");
          return;
        }

        this.avatarActiveFetches++;
        void load()
          .catch(() => "")
          .then(resolve)
          .finally(() => {
            this.avatarActiveFetches--;
            const next = this.avatarFetchQueue.shift();
            if (next) {
              next();
            }
          });
      });
    });
  }

  // A notification can arrive before the sidebar has finished loading the same avatar.
  // Keep the in-flight request shared and ignore results invalidated by a profile update.
  protected cachedAvatar(key: string, load: () => Promise<string>) {
    const sig = this.avatarSignalFor(key);
    const value = sig();

    if (this.avatarLoaded.has(key)) {
      return value;
    }

    if (!this.avatarRequests.has(key)) {
      const request = this.runQueuedAvatarFetch(load)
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

    return value;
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

  protected roomAvatarSource(
    room: Pick<Room, "id" | "section" | "username" | "avatarETag" | "prid">,
  ) {
    if (this.disposed || this.status() === "expired") {
      return;
    }

    if (room.section === "direct" && room.username) {
      return { key: "user:" + room.username, image: this.avatarOf(room.username) };
    }

    const parent = !room.avatarETag && room.prid ? this.roomById().get(room.prid) : undefined;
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

    for (const key of Array.from(this.avatarRequests.keys())) {
      if (key.startsWith(prefix)) {
        this.avatarRequests.delete(key);
      }
    }

    for (const key of Array.from(this.avatarLoaded.keys())) {
      if (key.startsWith(prefix)) {
        const prev = this.avatarLoaded.get(key);
        if (prev !== undefined) {
          this.avatarBytes -= prev.length;
        }

        this.avatarLoaded.delete(key);
      }
    }

    batch(() => {
      for (const [key, sig] of Array.from(this.avatarSignals.entries())) {
        if (key.startsWith(prefix)) {
          sig.set("");
          this.avatarSignals.delete(key);
        }
      }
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

  readingPosition(rid: string) {
    return this.readingPositions.get(rid);
  }

  protected schedulePositionSave() {
    clearTimeout(this.readingTimer);

    this.readingTimer = setTimeout(() => {
      this.readingTimer = undefined;
      if (!this.disposed && this.status() !== "expired") {
        this.hooks?.onSessionChange?.();
      }
    }, 350);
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

  canSetStatus(status: Presence) {
    return (
      !this.disposed &&
      this.status() !== "expired" &&
      (status !== "offline" || this.policy().AllowInvisibleStatusOption !== false)
    );
  }

  get name() {
    return this.host;
  }

  displayName() {
    return this.siteName().trim() || this.name;
  }

  get key() {
    return this.client.base + "|" + this.me.id;
  }

  get draftRevision() {
    return this.draftChanges;
  }

  flushOutboxStorage() {
    if (this.disposed || this.status() === "expired") {
      return Promise.resolve();
    }

    return flushQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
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
    if (this.error() === this.draftSaveError) {
      this.error.set(null);
    }
  }

  clearOfflineCache() {
    this.discardCachedHistory();
    return clearWorkspaceCache(this.key);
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

  protected scheduleCacheSave() {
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
    }, 350);
  }

  unread() {
    return this.unreadBadge();
  }

  hasDraft(rid: string) {
    return rid !== this.selected() && this.draftRoomIds().has(rid);
  }

  protected syncDraftRoomIds() {
    const next = new Set<string>();

    for (const [rid, doc] of this.drafts) {
      let hasText = this.draftHasTextCache.get(doc);
      if (hasText === undefined) {
        hasText = !!messageSource(doc).trim();
        this.draftHasTextCache.set(doc, hasText);
      }

      if (hasText) {
        next.add(rid);
      }
    }

    const prev = this.draftRoomIds();

    if (prev.size === next.size) {
      let same = true;
      for (const id of next) {
        if (!prev.has(id)) {
          same = false;
          break;
        }
      }

      if (same) {
        return;
      }
    }

    this.draftRoomIds.set(next);
  }

  protected scheduleDraftSave() {
    if (this.disposed || this.status() === "expired") {
      return;
    }

    this.draftChanges++;
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => {
      void this.flushDrafts().catch(() => {
        if (!this.disposed && this.status() !== "expired" && !this.error()) {
          this.error.set(this.draftSaveError);
        }
      });
    }, 350);
  }

  rememberCursor(rid: string, cursor: DraftCursor) {
    if (this.disposed || this.editing() || this.selected() !== rid || this.sending()) {
      return;
    }

    if (!this.draft()) {
      this.cursors.delete(rid);
      return;
    }

    const previous = this.cursors.get(rid);
    if (previous?.anchor === cursor.anchor && previous.head === cursor.head) {
      return;
    }

    this.cursors.set(rid, cursor);
    this.scheduleDraftSave();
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
      const idKey = change.id ? "id:" + change.id : "";
      const existing =
        (username ? prev[username] : undefined) ?? (idKey ? prev[idKey] : undefined);
      const nextStatus = change.status ?? existing?.status ?? "offline";
      const nextText = change.text !== undefined ? change.text : existing?.statusText;

      if (
        existing &&
        existing.status === nextStatus &&
        existing.statusText === nextText &&
        (!username || prev[username] === existing) &&
        (!idKey || prev[idKey] === existing)
      ) {
        return prev;
      }

      const entry = { status: nextStatus, statusText: nextText };
      const next = { ...prev };

      if (username) {
        next[username] = entry;
      }

      if (idKey) {
        next[idKey] = entry;
      }

      // Cap unbounded server-wide user-status growth while keeping active DM peers intact.
      const keys = Object.keys(next);
      if (keys.length > 1200) {
        const pinned = new Set<string>();
        for (const r of this.rooms()) {
          if (r.section === "direct") {
            if (r.username) {
              pinned.add(r.username);
            }

            if (r.peerId) {
              pinned.add("id:" + r.peerId);
            }
          }
        }

        let excess = keys.length - 1000;
        for (let i = 0; i < keys.length && excess > 0; i++) {
          const k = keys[i];
          if (k !== username && k !== idKey && !pinned.has(k)) {
            delete next[k];
            if (k.startsWith("id:")) {
              this.peerIdToUsername.delete(k.slice(3));
            }

            excess--;
          }
        }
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

  protected watchPeerPresence(rooms: Room[]) {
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

  protected async loadPeerPresence(rooms: Room[], force = false) {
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

      this.peerPresence.update((now) => {
        let next: Record<string, { status: Presence; statusText?: string }> | null = null;

        for (const id of missing) {
          // A newer lookup or live event takes priority, including for omitted offline peers.
          const username = this.peerIdToUsername.get(id);
          const idKey = "id:" + id;

          if (
            this.peerPresenceFetched.get(id) !== request ||
            before[idKey] !== now[idKey] ||
            (username && before[username] !== now[username])
          ) {
            continue;
          }

          const user = byId.get(id);
          if (!user && !force) {
            continue;
          }

          const targetUsername = user?.username ?? username;
          if (targetUsername) {
            this.peerIdToUsername.set(id, targetUsername);
          }

          const status: Presence = user?.status ?? "offline";
          const statusText = user?.statusText ?? "";
          const base = next ?? now;
          const existing = (targetUsername ? base[targetUsername] : undefined) ?? base[idKey];

          if (
            existing &&
            existing.status === status &&
            existing.statusText === statusText &&
            (!targetUsername || base[targetUsername] === existing) &&
            base[idKey] === existing
          ) {
            continue;
          }

          next ??= { ...now };
          const entry = { status, statusText };
          next[idKey] = entry;

          if (targetUsername) {
            next[targetUsername] = entry;
          }
        }

        return next ?? now;
      });
    } catch {
      for (const id of missing) {
        if (this.peerPresenceFetched.get(id) === request) {
          this.peerPresenceFetched.delete(id);
        }
      }
    }
  }

  protected patchRoom(id: string, patch: Partial<Room>) {
    this.rooms.update((rooms) =>
      mapIfChanged(rooms, (room) => {
        if (room.id !== id) {
          return room;
        }

        let changed = false;

        for (const key of Object.keys(patch) as (keyof Room)[]) {
          if (room[key] !== patch[key]) {
            changed = true;
            break;
          }
        }

        return changed ? { ...room, ...patch } : room;
      }),
    );
  }

  protected acceptsMessage(m: Message) {
    if (m.rid !== this.selected()) {
      return false;
    }

    // A full notice can follow an ID-only bulk event, but must never undo a hidden deletion.
    const removal = this.removed.get(m.id);
    return !removal || (removal === "notice" && m.systemType === "rm");
  }

  protected receiveThreadReply(reply: Message) {
    if (!reply.tmid || reply.rid !== this.selected() || this.removed.has(reply.id)) {
      return;
    }

    if (this.activeThread()?.id === reply.tmid) {
      this.threadItems.set(mergeMessages(this.threadItems(), [reply], reply.rid));
    }
  }

  get messageSearch():
    | Pick<LiveConnection, "messageSearchProvider" | "searchMessages">
    | undefined {
    return !this.disposed && !this.cachedOffline() && this.status() === "connected"
      ? this.connection
      : undefined;
  }
}
