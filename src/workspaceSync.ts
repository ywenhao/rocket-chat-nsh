import { batch } from "nsh";
import { offlineHistory, dropLocalMessages } from "./cache";
import { canPostInRoom } from "./permissions";
import { saveQueuedMessages, type QueuedMessage } from "./queue";
import { toggleReactionMap } from "./reactions";
import { messageDocument, taskUpdate } from "./richText";
import type { ReadingPosition } from "./sessions";
import {
  catchupNotification,
  mergeMessages,
  removedMessage,
  reason,
  RequestError,
  type Message,
  type MessageAction,
} from "./protocol";
import { WorkspaceMeta } from "./workspaceMeta";

export class WorkspaceSync extends WorkspaceMeta {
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

    if (!older) {
      this.loadAbort?.abort();
    }

    const controller = new AbortController();
    this.loadAbort = controller;

    batch(() => {
      this.loading.set(true);
      this.error.set(null);
    });

    try {
      // The last completed fetch is the checkpoint. An already received live
      // event must not advance it past edits or deletions missed offline.
      const since = this.lastHistory;
      const version = this.cacheVersion;
      const [result, changes] = await Promise.all([
        this.client.history(room.id, cursor, true, controller.signal),
        !older && since
          ? this.client.changes(room.id, since, isCurrent, controller.signal)
          : Promise.resolve(null),
      ]);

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
            this.hooks?.onDismissNotifications?.(this.self(), room.id, new Set(edited));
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
                this.hooks?.onNotification?.(this.self(), notification);
              }
            }
          }

          this.lastHistory = Math.max(since, result.checkpoint);
          this.historyReady.set(true);
          this.syncedRoomId = room.id;
        }

        if (this.selectingRoom === room.id) {
          this.selectingRoom = "";
        }

        this.loading.set(false);
        this.scheduleCacheSave();
      });
    } catch (e) {
      if (generation === this.generation) {
        if (this.reconnectingRoom === room.id) {
          this.reconnectingRoom = "";
        }

        if (this.selectingRoom === room.id) {
          this.selectingRoom = "";
        }

        this.error.set(reason(e));
      }
    } finally {
      if (generation === this.generation) {
        if (this.loadAbort === controller) {
          this.loadAbort = undefined;
        }

        if (this.loading()) {
          this.loading.set(false);
        }
      }
    }
  }

  protected async resumeE2E() {
    if (this.disposed || !this.e2e.isReady()) {
      return;
    }

    // An invite may have arrived before we published our public key.
    const missingKeyRooms = this.rooms().filter(
      (r) => r.encrypted && r.e2eKeyId && !r.e2eKey && !r.suggestedE2EKey,
    );

    if (missingKeyRooms.length) {
      const now = Date.now();
      for (const r of missingKeyRooms) {
        this.e2eKeyRequested.set(r.id + ":" + r.e2eKeyId, now);
      }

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

  protected applyJumpWindow(rid: string, list: Message[]) {
    const cleaned = mergeMessages([], list, rid);
    if (!cleaned.length) {
      return;
    }

    const current = this.items();
    const disjoint = current.length > 0 && cleaned[cleaned.length - 1].time < current[0].time;

    if (disjoint) {
      batch(() => {
        this.items.set(cleaned);
        this.previous.set(cleaned[0].time > 0 ? String(cleaned[0].time) : "");
        this.historicalJump.set(true);
      });
    } else {
      this.receive(cleaned);
      this.historicalJump.set(true);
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

      this.applyJumpWindow(room.id, finalList);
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

        this.applyJumpWindow(room.id, nearby);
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

      this.applyJumpWindow(room.id, finalList);
      return finalList[finalList.length - 1].id;
    } catch {
      return null;
    }
  }

  async returnToLatest() {
    ++this.jumpRequest;
    const room = this.room();
    const cached = room && !room.encrypted ? (this.cache?.messages[room.id] ?? []) : [];
    batch(() => {
      this.historicalJump.set(false);
      this.historyReady.set(false);
      this.previous.set("");
      this.items.set(cached);
    });
    this.syncedRoomId = "";
    await this.load(false);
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

  protected updateMessage(rid: string, id: string, update: (current: Message) => Message) {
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

  protected currentRoot(root: Message) {
    return (
      (this.activeThread()?.id === root.id ? this.activeThread() : undefined) ??
      this.items().find((m) => m.id === root.id) ??
      this.threadList().find((m) => m.id === root.id) ??
      root
    );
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

  protected async refreshAfterRejection(message: Message) {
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

  protected static formatRole(role: string): string {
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

    return this.myWorkspaceRoles();
  }

  protected bumpRoomRoles(rid: string) {
    this.roomRolesLoaded.delete(rid);
    this.roomRolesVersion.set(rid, (this.roomRolesVersion.get(rid) ?? 0) + 1);
  }

  protected purgeRoomLocalState(rid: string) {
    this.e2e.forgetRoom(rid);

    if (rid === this.selected()) {
      this.editing.set(null);
      this.quoting.set(null);
      this.draft.set(null);
      this.file.set(null);
      this.fileName.set("");
      this.fileCaption.set("");
      this.extraFiles.set([]);
    }

    this.stagedFiles.delete(rid);

    if (this.cache?.messages[rid]) {
      const nextMessages = { ...this.cache.messages };
      delete nextMessages[rid];
      const nextCheckpoints = this.cache.checkpoints
        ? { ...this.cache.checkpoints }
        : undefined;
      if (nextCheckpoints) {
        delete nextCheckpoints[rid];
      }

      this.cache = {
        ...this.cache,
        roomOrder: this.cache.roomOrder.filter((id) => id !== rid),
        messages: nextMessages,
        checkpoints: nextCheckpoints,
      };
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

    this.hooks?.onDismissNotifications?.(this.self(), rid);
    this.quotes.delete(rid);

    for (const [tmid, entry] of this.threadDrafts) {
      if (entry.rid === rid) {
        this.threadDrafts.delete(tmid);
      }
    }

    this.syncDraftRoomIds();
    this.scheduleDraftSave();
  }

  // Room roles, old messages and reactions can introduce new names indefinitely.
  protected rememberName(username: string, name: string) {
    if (this.disposed || !username || !name || name === username) {
      return;
    }

    const prev = this.knownNames.get(username);
    this.knownNames.delete(username);
    this.knownNames.set(username, name);
    if (this.knownNames.size > 2048) {
      this.knownNames.delete(this.knownNames.keys().next().value!);
    }

    if (prev !== name) {
      this.namesVersion.update((v) => v + 1);
    }
  }

  protected async loadRoomRoles(rid: string) {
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

        const formatted = [...new Set(entry.roles.map((r) => WorkspaceSync.formatRole(r)))];
        if (formatted.length) {
          map[entry.uid] = formatted;
        }
      }

      this.roomRolesCache.delete(rid);
      this.roomRolesCache.set(rid, map);

      while (this.roomRolesCache.size > 64) {
        const oldest = this.roomRolesCache.keys().next().value;
        if (oldest === undefined) {
          break;
        }

        this.roomRolesCache.delete(oldest);
        this.roomRolesLoaded.delete(oldest);
      }

      if (this.selected() === rid) {
        this.roomRoles.set(map);
      }
    } catch {
      // Optional endpoint on restricted or older servers; omit badges silently.
    }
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
    const previousRoom = this.room();

    if (previousRoom && !this.cachePaused) {
      this.snapshotCache();
      this.scheduleCacheSave();
    }

    if (!this.editing()) {
      const draft = this.draft();
      if (draft && previousRoom) {
        this.drafts.set(old, draft);
      } else {
        this.drafts.delete(old);
      }

      const quote = this.quoting();
      if (!quote || !previousRoom) {
        this.quotes.delete(old);
      }
    } else if (!previousRoom) {
      this.drafts.delete(old);
      this.quotes.delete(old);
    }

    if (old && previousRoom) {
      const f = this.file();
      const extras = this.extraFiles();
      if (f || extras.length) {
        this.stagedFiles.set(old, {
          file: f,
          fileName: this.fileName(),
          fileCaption: this.fileCaption(),
          extraFiles: extras,
        });
      } else {
        this.stagedFiles.delete(old);
      }
    }

    this.loadAbort?.abort();
    this.loadAbort = undefined;
    this.generation++;
    this.e2eKeyRequest++;
    this.jumpRequest++;
    this.threadRequest++;
    this.threadListRequest++;
    this.removed.clear();
    this.removedFiles.clear();
    this.reconnectingRoom = "";
    this.syncedRoomId = "";
    this.selectingRoom = id;
    const targetRoom = this.roomById().get(id);
    const cachedItems =
      targetRoom && !targetRoom.encrypted ? (this.cache?.messages[id] ?? []) : [];
    let namesChanged = false;
    for (const m of cachedItems) {
      if (m.systemType === "rm") {
        this.removed.set(m.id, "notice");
      }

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

    this.lastHistory = this.cache?.checkpoints?.[id] ?? 0;

    if (!this.lastHistory && cachedItems.length) {
      // Old caches have no checkpoint. Reconcile from their earliest retained message.
      const oldest = cachedItems.find((m) => m.time > 0);
      this.lastHistory = oldest?.time ?? 0;
    }

    batch(() => {
      if (namesChanged) {
        this.namesVersion.update((v) => v + 1);
      }

      this.activity.leave();
      this.cancelEdit();
      this.syncDraftRoomIds();
      this.threadParticipants.set({});
      const nextStaged = this.stagedFiles.get(id);
      this.file.set(nextStaged?.file ?? null);
      this.fileName.set(nextStaged?.fileName ?? "");
      this.fileCaption.set(nextStaged?.fileCaption ?? "");
      this.extraFiles.set(nextStaged?.extraFiles ?? []);
      this.roomKeyReady.set(false);
      this.historicalJump.set(false);
      this.clearThreadTyping();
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

    if (this.readingTimer !== undefined) {
      clearTimeout(this.readingTimer);
      this.readingTimer = undefined;
    }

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
        const keyReq = ++this.e2eKeyRequest;
        void this.ensureRoomE2EKey(room).then((ok) => {
          if (this.disposed || this.selected() !== id || keyReq !== this.e2eKeyRequest) {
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
}
