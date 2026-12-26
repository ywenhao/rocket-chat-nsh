import type { OfflineQuery } from "./offline";
import { batch } from "nsh";
import type { RichNodeJSON } from "nsh/base";
import { offlineHistory, dropLocalMessages } from "./cache";
import { type DraftBundle } from "./drafts";
import { canPostInRoom } from "./permissions";
import { saveQueuedMessages, type QueuedMessage } from "./queue";
import { messageDocument } from "./richText";
import {
  hasRoomUnread,
  decodeDeletion,
  mergeMessages,
  removedMessage,
  reason,
  RequestError,
  type Message,
  type MessageDeletion,
  withoutAttachments,
  type Room,
  type Verification,
} from "./protocol";
import { mapIfChanged, WorkspaceBase } from "./workspaceBase";
import { sameReceipt } from "./workspaceBase";

function localDateYmd(ts: number) {
  const d = new Date(ts);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export class WorkspaceMeta extends WorkspaceBase {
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
            (!filter.date || localDateYmd(m.time) === filter.date) &&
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

  protected async loadLocal(rid: string, older = false) {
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

    batch(() => {
      this.loading.set(false);
      if (this.cachedOffline() && version === this.cacheVersion && !this.room()?.encrypted) {
        if (page) {
          this.localCursor = page.messages.at(-1);
          this.items.set(mergeMessages(this.items(), page.messages.slice().reverse(), rid));
          this.previous.set(page.hasMore && this.localCursor ? "offline" : "");
        }

        this.historyReady.set(true);
      }
    });
  }

  protected clearThreadTyping() {
    for (const timer of this.threadTypingTimers.values()) {
      clearTimeout(timer);
    }

    this.threadTypingTimers.clear();
    clearTimeout(this.threadTypingStop);
    this.lastThreadTypingAt = 0;
    this.lastThreadTypingId = "";
    if (this.threadTyping().length) {
      this.threadTyping.set([]);
    }
  }

  protected receiveThreadActivity(tmid: string, args: unknown) {
    if (this.disposed || this.activeThread()?.id !== tmid || !Array.isArray(args)) {
      return;
    }

    const name = typeof args[0] === "string" ? args[0].trim() : "";
    const actions = Array.isArray(args[1]) ? args[1] : [];
    if (!name || name === this.activityName()) {
      return;
    }

    const isTyping = actions.includes("user-typing");
    const had = this.threadTypingTimers.has(name);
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

    if (isTyping !== had) {
      this.threadTyping.set([...this.threadTypingTimers.keys()]);
    }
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
        this.hooks?.onDismissNotifications?.(this.self(), room.id);
      }

      this.scheduleCacheSave();
    }
  }

  cancelQueued(id: string) {
    if (this.disposed || this.status() === "expired") {
      return;
    }

    this.outbox.update((list) => list.filter((q) => q.id !== id));
    saveQueuedMessages(this.key, this.outbox(), this.encryptedRoomIds());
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
        this.hooks?.onDismissNotifications?.(
          this.self(),
          room.id,
          undefined,
          current.unreadThreads,
        );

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

  // A fresh editor also starts a fresh undo history after sending or editing.
  protected replaceDraft(doc: RichNodeJSON | null) {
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

  reconcileDrafts(next: DraftBundle) {
    if (this.disposed || this.status() === "expired") {
      return;
    }

    const previous = this.persistedDrafts;
    const pending = new Map(this.collisions());
    this.persistedDrafts = next;
    const byId = this.roomById();
    const activeRid = this.selected();
    const candidateRids = new Set<string>([
      ...Object.keys(previous.rooms),
      ...Object.keys(next.rooms),
      ...this.drafts.keys(),
    ]);
    if (activeRid) {
      candidateRids.add(activeRid);
    }

    for (const rid of candidateRids) {
      const room = byId.get(rid);
      if (!room || room.encrypted) {
        continue;
      }

      const active = activeRid === rid;
      const mine =
        active && !this.editing() ? (this.draft() ?? undefined) : this.drafts.get(rid);
      const doc = next.rooms[rid];
      const prior = previous.rooms[rid];
      const key = "room:" + rid;
      if (doc === mine) {
        pending.delete(key);
        continue;
      }

      const docJson = doc === undefined ? undefined : JSON.stringify(doc);
      const mineJson = mine === undefined ? undefined : JSON.stringify(mine);

      if (docJson === mineJson) {
        pending.delete(key);
      } else {
        const priorJson = prior === undefined ? undefined : JSON.stringify(prior);
        if (docJson !== priorJson) {
          if (active || mineJson !== priorJson) {
            pending.set(key, { rid, doc });
          } else if (doc) {
            this.drafts.set(rid, doc);
          } else {
            this.drafts.delete(rid);
          }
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
      const room = rid ? byId.get(rid) : undefined;
      if (!rid || !room || room.encrypted) {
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

  setThreadDraft(tmid: string, text: string) {
    if (text) {
      this.threadDrafts.set(tmid, { rid: this.selected(), text });
    } else {
      this.threadDrafts.delete(tmid);
    }

    this.scheduleDraftSave();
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

  protected async loadThreadParticipants(messages: Message[], request: number) {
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

  private readonly unreadThreadsOrigin = new WeakMap<readonly string[], readonly string[]>();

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

    const origin = this.unreadThreadsOrigin.get(room.unreadThreads) ?? room.unreadThreads;
    this.readingThreads.add(tmid);

    try {
      await this.client.readThread(tmid);
      if (this.disposed) {
        return;
      }

      const live = this.rooms().find((item) => item.id === room.id);
      const liveOrigin = live?.unreadThreads
        ? (this.unreadThreadsOrigin.get(live.unreadThreads) ?? live.unreadThreads)
        : undefined;

      if (live?.unreadThreads && liveOrigin === origin) {
        const nextUnread = live.unreadThreads.filter((id) => id !== tmid);
        this.unreadThreadsOrigin.set(nextUnread, origin);
        this.patchRoom(room.id, {
          unreadThreads: nextUnread,
          mentionedThreads: live.mentionedThreads?.filter((id) => id !== tmid),
        });

        this.hooks?.onDismissNotifications?.(this.self(), room.id, new Set([tmid]));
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

  lockE2E() {
    this.e2eKeyRequest++;
    this.e2e.lock();
    this.roomKeyReady.set(false);
    let draftRemoved = false;

    for (const room of this.rooms()) {
      if (room.encrypted) {
        this.quotes.delete(room.id);
        if (this.drafts.delete(room.id)) {
          draftRemoved = true;
        }

        this.cursors.delete(room.id);
        this.uploadControllers.get(room.id)?.abort();

        for (const [id, entry] of this.threadDrafts) {
          if (entry.rid === room.id) {
            this.threadDrafts.delete(id);
          }
        }
      }
    }

    if (draftRemoved) {
      this.syncDraftRoomIds();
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

  async resetE2E(verification?: Verification) {
    await this.client.resetOwnE2EKey(verification);
    if (this.disposed) {
      return;
    }

    this.rooms.update((list) =>
      mapIfChanged(list, (r) =>
        r.encrypted && (r.e2eKey || r.suggestedE2EKey || r.oldRoomKeys?.length)
          ? {
              ...r,
              e2eKey: undefined,
              suggestedE2EKey: undefined,
              oldRoomKeys: undefined,
            }
          : r,
      ),
    );
    this.lockE2E();
    this.e2e.markHasServerKeys(false);
    await this.self()
      .refreshRooms()
      .catch(() => {});
  }

  protected validUpload(room: Room, file: File) {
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

  protected patchMessageLocal(updated: Message) {
    if (updated.rid !== this.selected() || this.removed.has(updated.id)) {
      return;
    }

    batch(() => {
      this.items.update((list) =>
        mapIfChanged(list, (m) => (m.id === updated.id ? updated : m)),
      );
      this.threadItems.update((list) =>
        mapIfChanged(list, (m) => (m.id === updated.id ? updated : m)),
      );

      if (this.activeThread()?.id === updated.id) {
        this.activeThread.set(updated);
      }
    });

    this.scheduleCacheSave();
  }

  applyDeletion(deletion: MessageDeletion, notices?: ReadonlyMap<string, Message>) {
    if (this.disposed || deletion.rid !== this.selected()) {
      return;
    }

    const { matches, rid, filesOnly, showDeletedStatus } = deletion;
    const affected = new Set<string>();
    const untouched = new Set<string>();
    const update = (messages: Message[]) => {
      let changed = false;
      const next: Message[] = [];

      for (const m of messages) {
        if (!matches(m)) {
          untouched.add(m.id);
          next.push(m);
          continue;
        }

        changed = true;
        affected.add(m.id);

        if (filesOnly) {
          this.removedFiles.add(m.id);
          next.push(withoutAttachments(m));
        } else if (showDeletedStatus) {
          const notice = notices?.get(m.id);
          next.push(removedMessage(m, notice?.removedBy ?? m.removedBy));
        }
      }

      return changed ? next : messages;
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

    this.hooks?.onDismissNotifications?.(this.self(), rid, deletion.ids ?? affected);
    this.scheduleCacheSave();
  }

  protected receiveDeletions(ids: string[]) {
    const deletion = decodeDeletion(this.selected(), { ids });
    if (deletion) {
      this.applyDeletion(deletion);
    }
  }

  protected receiveRemovals(messages: Message[]) {
    const rid = this.selected();
    const notices = new Map(messages.filter((m) => m.rid === rid).map((m) => [m.id, m]));
    const deletion = decodeDeletion(rid, { ids: [...notices.keys()], showDeletedStatus: true });
    if (deletion) {
      this.applyDeletion(deletion, notices);
    }
  }

  protected receive(messages: Message[]) {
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

    const prevItems = this.items();
    const recalled = accepted.filter((m) => m.systemType === "rm" && !this.removed.has(m.id));
    const merged = mergeMessages(prevItems, accepted, id);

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

    batch(() => {
      let namesChanged = false;

      for (let i = 0; i < accepted.length; i++) {
        const m = accepted[i];

        if (m.username && m.author && m.author !== m.username) {
          if (this.knownNames.get(m.username) !== m.author) {
            this.knownNames.delete(m.username);
            this.knownNames.set(m.username, m.author);
            namesChanged = true;
          }
        }
      }

      while (this.knownNames.size > 2048) {
        this.knownNames.delete(this.knownNames.keys().next().value!);
      }

      if (namesChanged) {
        this.namesVersion.update((v) => v + 1);
      }

      if (merged !== prevItems) {
        this.items.set(merged);
      }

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
        if (updatedRoot && updatedRoot !== currentThread) {
          this.activeThread.set(updatedRoot);
        }
      }
    });

    if (merged !== prevItems || recalled.length) {
      this.scheduleCacheSave();
    }
  }

  async ensureRoomE2EKey(room: Room, forceRequest = false): Promise<boolean> {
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

    const suggested =
      !keyStr &&
      room.suggestedE2EKey &&
      (!room.e2eKeyId || room.suggestedE2EKey.startsWith(room.e2eKeyId))
        ? room.suggestedE2EKey
        : undefined;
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

    // Already-unlocked E2EE sessions invited to a room (or after key rotation) need to
    // trigger a peer key request so online members can distribute the room key.
    if (room.e2eKeyId) {
      const reqKey = room.id + ":" + room.e2eKeyId;
      const last = this.e2eKeyRequested.get(reqKey) ?? 0;
      const now = Date.now();
      if (forceRequest || now - last >= 15_000) {
        this.e2eKeyRequested.set(reqKey, now);
        if (this.e2eKeyRequested.size > 128) {
          this.e2eKeyRequested.delete(this.e2eKeyRequested.keys().next().value!);
        }

        void this.client.requestSubscriptionKeys().catch(() => {});
      }
    }

    setReady(false);
    return false;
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
}
