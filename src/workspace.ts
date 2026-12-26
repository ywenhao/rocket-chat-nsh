import { conference } from "./conference";
import { batch } from "nsh";
import { releaseLoginLink, reserveLoginLink, type LoginLink } from "./accountLinks";
import { clearWorkspaceCache, loadWorkspaceCache, type WorkspaceCache } from "./cache";
import {
  clearWorkspaceDrafts,
  loadWorkspaceDrafts,
  saveWorkspaceDrafts,
  observeDrafts,
} from "./drafts";
import { logEvent } from "./logger";
import { clearQueuedMessages, loadQueuedMessages, saveQueuedMessages } from "./queue";
import type { SavedSession, SidebarGroup } from "./sessions";
import {
  Client,
  reason,
  RequestError,
  WorkspaceDestination,
  workspaceURL,
  type AccountPolicy,
  type Identity,
  type Message,
  type Presence,
  type Room,
} from "./protocol";
import { clearImageCache } from "./ImageAttachment";
import { WorkspaceActions } from "./workspaceActions";
import { AccountSetupRequired, mapIfChanged, type WorkspaceHooks } from "./workspaceBase";

export class Workspace extends WorkspaceActions {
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
    this.avatarLoaded.delete(key);
    const sig = this.avatarSignals.get(key);
    if (sig) {
      sig.set("");
      if (this.status() !== "expired") {
        this.cachedAvatar(key, () => this.client.avatarFor(username));
      }
    }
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
          workspace.syncedRoomId = "";
          workspace.activity.leave();
          workspace.mediaCall.onDisconnected();
        }

        workspace.status.set(status);
        void conference.onWorkspaceStatus(workspace, status);
      },

      activity: (args) => workspace.activity.receive(args, workspace.activityName()),
      threadActivity: (tmid, args) => workspace.receiveThreadActivity(tmid, args),
      authenticated: () => {
        // REST login can precede the socket becoming online. Resync after reconnects too.
        const profile = workspace.refreshProfile().catch(() => {});
        const wasOffline = workspace.cachedOffline();
        if (workspace.accessChanging()) {
          workspace.invalidateAccess();
        }

        if (wasOffline) {
          workspace.cachedOffline.set(false);
          workspace.historyReady.set(false);
          workspace.previous.set("");
          workspace.localCursor = undefined;
          workspace.pendingOfflineOnline = true;
        }

        workspace.mediaCall.onConnected();

        if (connectedBefore || wasOffline || workspace.outbox().length) {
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
        const activeId = workspace.selected();
        if (
          !workspace.reconnectingRoom &&
          workspace.syncedRoomId !== activeId &&
          !(workspace.loading() && workspace.selectingRoom === activeId)
        ) {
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
      if (
        error instanceof WorkspaceDestination ||
        (error instanceof RequestError && (error.status === 0 || error.status >= 500))
      ) {
        await releaseLoginLink(address, link.token);
      }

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

    let nameMapChanged = false;

    for (const value of [previous, account]) {
      if (value) {
        this.userProfiles.delete(value);
        if (this.knownNames.delete(value)) {
          nameMapChanged = true;
        }
      }
    }

    if (account) {
      this.peerIdToUsername.set(uid, account);
      if (name && name !== account) {
        this.rememberName(account, name);
      } else if (nameMapChanged) {
        this.namesVersion.update((v) => v + 1);
      }
    } else if (nameMapChanged) {
      this.namesVersion.update((v) => v + 1);
    }

    const update = (m: Message): Message => {
      let next = m;

      if (m.uid === uid) {
        const nextAuthor = name || account || m.author;
        const nextUser = account || m.username;
        if (nextAuthor !== m.author || nextUser !== m.username) {
          next = { ...m, author: nextAuthor, username: nextUser };
        }
      }

      const actor = next.removedBy;
      if (actor?.uid !== uid) {
        return next;
      }

      const nextActorAuthor = name || account || actor.author;
      const nextActorUser = account || actor.username;
      if (nextActorAuthor === actor.author && nextActorUser === actor.username) {
        return next;
      }

      return {
        ...next,
        removedBy: {
          uid,
          author: nextActorAuthor,
          username: nextActorUser,
        },
      };
    };

    let mutated = false;

    batch(() => {
      const prevItems = this.items();
      const nextItems = mapIfChanged(prevItems, update);
      if (nextItems !== prevItems) {
        mutated = true;
        this.items.set(nextItems);
      }

      const prevThreadItems = this.threadItems();
      const nextThreadItems = mapIfChanged(prevThreadItems, update);
      if (nextThreadItems !== prevThreadItems) {
        mutated = true;
        this.threadItems.set(nextThreadItems);
      }

      const prevThreadList = this.threadList();
      const nextThreadList = mapIfChanged(prevThreadList, update);
      if (nextThreadList !== prevThreadList) {
        mutated = true;
        this.threadList.set(nextThreadList);
      }

      const thread = this.activeThread();
      if (thread?.uid === uid) {
        const nextThread = update(thread);
        if (nextThread !== thread) {
          mutated = true;
          this.activeThread.set(nextThread);
        }
      }

      const prevRooms = this.rooms();
      const nextRooms = mapIfChanged(prevRooms, (r) => {
        if (r.peerId !== uid) {
          return r;
        }

        const nextName = name || account || r.name;
        const nextUser = account || r.username;
        return nextName !== r.name || nextUser !== r.username
          ? { ...r, name: nextName, username: nextUser }
          : r;
      });

      if (nextRooms !== prevRooms) {
        mutated = true;
        this.rooms.set(nextRooms);
      }
    });

    if (this.cache) {
      for (const id of this.cache.roomOrder) {
        const list = this.cache.messages[id];
        if (list) {
          const next = mapIfChanged(list, update);
          if (next !== list) {
            mutated = true;
            this.cache.messages[id] = next;
          }
        }
      }
    }

    if (mutated) {
      this.scheduleCacheSave();
    }
  }

  reconnect() {
    if (this.disposed || this.status() === "expired") {
      return;
    }

    logEvent("info", "ddp", "Manual workspace reconnect requested", this.client.base);
    this.syncedRoomId = "";
    this.connection?.reconnect();
    void this.refresh();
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
    this.loadAbort?.abort();
    this.loadAbort = undefined;
    this.roomsAbort?.abort();
    this.roomsAbort = undefined;
    clearTimeout(this.refreshTimer);
    clearTimeout(this.accessTimer);
    clearTimeout(this.cacheTimer);
    clearTimeout(this.draftTimer);
    clearTimeout(this.readingTimer);
    this.clearThreadTyping();
    this.lockE2E();
    this.avatarRequests.clear();
    this.avatarFetchQueue.length = 0;
    this.avatarLoaded.clear();
    this.avatarSignals.clear();
    clearImageCache(this.client);
    this.activity.close();
    this.connection?.stop();
    void this.calendar.close();
    this.client.dispose();
  }
}

export {
  AccountSetupRequired,
  type WorkspaceHooks,
  type StagedAttachment,
} from "./workspaceBase";
