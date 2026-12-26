import { batch, untracked } from "nsh";
import { logEvent } from "./logger";
import { canPostInRoom } from "./permissions";
import { saveQueuedMessages, type QueuedMessage } from "./queue";
import { reactionGlyph } from "./reactions";
import { messageDocument } from "./richText";
import {
  hasRoomUnread,
  quoteLink,
  reason,
  RequestError,
  type JoinState,
  type Message,
  type Room,
  type UserProfileInfo,
} from "./protocol";
import { WorkspaceSync } from "./workspaceSync";
import { reconcileReceipts } from "./workspaceBase";

export class WorkspaceActions extends WorkspaceSync {
  async refreshRooms(forcePresence = false) {
    if (this.disposed || this.status() === "expired") {
      return false;
    }

    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.roomsAbort?.abort();
    const controller = new AbortController();
    this.roomsAbort = controller;

    const request = ++this.roomRequest;
    let restrictions = new Map<string, JoinState>();
    const initial = this.rooms();

    try {
      const rooms = await this.client.rooms((states) => {
        restrictions = states;
      }, controller.signal);

      if (this.roomsAbort === controller) {
        this.roomsAbort = undefined;
      }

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
      const roomIds = new Map(rooms.map((room) => [room.id, room]));
      const prevWaiting = this.joinRequests();
      const waiting = new Map([...prevWaiting, ...restrictions]);
      for (const id of roomIds.keys()) {
        waiting.delete(id);
      }

      let waitingChanged = waiting.size !== prevWaiting.size;
      if (!waitingChanged) {
        for (const [k, v] of waiting) {
          if (prevWaiting.get(k) !== v) {
            waitingChanged = true;
            break;
          }
        }
      }

      batch(() => {
        this.rooms.set(rooms);
        if (waitingChanged) {
          this.joinRequests.set(waiting);
        }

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
            this.hooks?.onDismissNotifications?.(this.self(), old.id);
          } else if (hasRoomUnread(old) && !hasRoomUnread(next)) {
            this.hooks?.onDismissNotifications?.(
              this.self(),
              old.id,
              undefined,
              next.unreadThreads,
            );
          } else if (old.unreadThreads?.length) {
            const nextThreads = new Set(next.unreadThreads ?? []);
            const read = old.unreadThreads.filter((id) => !nextThreads.has(id));
            if (read.length) {
              this.hooks?.onDismissNotifications?.(this.self(), old.id, new Set(read));
            }
          }
        }
      });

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
        const keyReq = ++this.e2eKeyRequest;
        void this.ensureRoomE2EKey(current).then((ok) => {
          if (
            this.disposed ||
            this.selected() !== current.id ||
            keyReq !== this.e2eKeyRequest
          ) {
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
              const keyReq = ++this.e2eKeyRequest;
              void this.ensureRoomE2EKey(active).then((ok) => {
                if (
                  this.disposed ||
                  this.selected() !== active.id ||
                  keyReq !== this.e2eKeyRequest
                ) {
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
        if (!this.pendingReconnectSync) {
          this.reconnectingRoom = "";
        }

        const failure = reason(e);
        this.error.set(failure);
        logEvent("warn", "network", "Room refresh failed: " + failure.key, this.client.base);

        if (
          this.status() === "connected" &&
          (this.pendingReconnectSync || this.pendingOfflineOnline || this.pendingOutboxFlush)
        ) {
          clearTimeout(this.refreshTimer);
          this.refreshTimer = setTimeout(() => {
            this.refreshTimer = undefined;
            if (!this.disposed && this.status() === "connected") {
              void this.refreshRooms(true);
            }
          }, 2000);
        }
      }

      return false;
    }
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

  async refreshMembership(rid: string) {
    this.bumpRoomRoles(rid);
    await Promise.all([
      this.loadRoomRoles(rid),
      this.refreshRooms(),
      this.refreshPermissions(),
    ]);
  }

  displayNameOf(username: string): string | undefined {
    if (!username) {
      return undefined;
    }

    if (this.me.profile.username === username && this.me.name) {
      return this.me.name;
    }

    this.namesVersion();
    const cached = this.knownNames.get(username);
    if (cached) {
      return cached;
    }

    // Fallback scan without subscribing callers (reaction pills / mentions) to items().
    return untracked(() => {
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
    });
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
    const roomsById = new Map(rooms.map((room) => [room.id, room]));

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
      const loadedItems = this.items();
      const validItemIds = new Set<string>();

      for (let i = 0; i < loadedItems.length; i++) {
        const item = loadedItems[i];
        if (!item.placeholder && !item.systemType) {
          validItemIds.add(item.id);
        }
      }

      if (
        !live ||
        live.private ||
        live.section === "direct" ||
        live.livechat ||
        live.prid ||
        live.encrypted ||
        messages.some(
          (m) => m.rid !== sourceId || m.placeholder || m.systemType || !validItemIds.has(m.id),
        )
      ) {
        break;
      }

      const target = roomsById.get(rid);
      const liveTarget = this.roomById().get(rid);

      if (
        !target ||
        target.livechat ||
        target.encrypted ||
        (liveTarget && (liveTarget.livechat || liveTarget.encrypted)) ||
        !canPostInRoom(me, target, permissions) ||
        !canPostInRoom(this.me, liveTarget, this.permissions())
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
        (e.key === "error.network" || e.key === "error.forbidden")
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
          this.syncDraftRoomIds();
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
}
