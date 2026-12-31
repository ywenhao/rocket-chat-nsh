import { scheduleStatus, weekdays } from "../src/management";
import { schedulesEqual } from "../src/managementTypes";
import { WorkspaceE2E, generateRoomSessionKey, wrapRoomKeyForPublicKey } from "../src/e2e";
import { expect, test } from "nsh/test";
import {
  Client,
  decodeDeletion,
  decodeMessage,
  mergeMessages,
  RequestError,
  catchupNotification,
  roomIndex,
  type Message,
  type Room,
} from "../src/protocol";
import { messageDocument } from "../src/richText";
import {
  buildWorkspaceCache,
  parseWorkspaceCache,
  serializeWorkspaceCache,
} from "../src/cache";
import { Workspace } from "../src/workspace";
import { observeDrafts, saveWorkspaceDrafts, type DraftBundle } from "../src/drafts";
import { decodeRing, Ringing } from "../src/desktopAlerts";
import {
  beginDownload,
  cancelDownload,
  clearDownloadHistory,
  downloadItems,
  forgetDownloads,
  finishDownload,
} from "../src/downloads";
import { notificationRoutes } from "../src/notifications";
import { parsePreferences, quickReplyPolicy } from "../src/preferences";
import { parseSessions } from "../src/sessions";

const room: Room = {
  id: "general",
  name: "General",
  section: "channels",
  topic: "",
  announcement: "",
  private: false,
  encrypted: false,
  readonly: false,
  favorite: false,
  unread: 0,
};

const root: Message = {
  id: "root",
  rid: room.id,
  text: "Original",
  uid: "me",
  author: "Alice",
  time: 100,
  updated: 100,
};

function workspace(initial = room) {
  const client = Client.fromSession("https://chat.example.org", "me", "fixture-only");
  const w = new Workspace(
    "chat.example.org",
    {
      id: "me",
      name: "Alice",
      profile: { name: "Alice", username: "alice", nickname: "", email: "", bio: "" },
      presence: "online",
      statusText: "",
    },

    client,
  );

  w.rooms.set([initial]);
  w.selected.set(initial.id);
  return w;
}

test("bounds names from reactions, evicts old signatures and drops late results on cache clear", async () => {
  const w = workspace();
  const message = (id: string): Message => ({
    ...root,
    id,
    reactions: { ":smile:": { usernames: ["other"] } },
  });

  let reads = 0;
  w.client.getMessage = async (id) => {
    reads++;

    return {
      ...root,
      id,
      reactions: { ":smile:": { usernames: ["member-" + id], names: ["Member " + id] } },
    };
  };

  for (let i = 0; i < 2100; i++) {
    await w.loadReactionNames(message(String(i)));
  }

  expect(w.displayNameOf("member-0")).toBe(undefined);
  expect(w.displayNameOf("member-2099")).toBe("Member 2099");
  await w.loadReactionNames(message("2099"));
  expect(reads).toBe(2100);
  await w.loadReactionNames(message("0"));
  expect(reads).toBe(2101);
  const pending = w.loadReactionNames(message("late"));
  w.discardCachedHistory();
  await pending;
  expect(w.displayNameOf("member-late")).toBe(undefined);
  expect(w.displayNameOf("member-0")).toBe(undefined);
  await w.loadReactionNames(message("0"));
  expect(w.displayNameOf("member-0")).toBe("Member 0");
  w.close();
  expect(w.displayNameOf("member-0")).toBe(undefined);
});

test("live presence wins over a late snapshot and an omitted offline peer", async () => {
  const dm: Room = { ...room, section: "direct", peerId: "peer", username: "bob" };
  const w = workspace(dm);
  w.client.rooms = async () => [dm];
  w.client.usersPresence = async () => {
    w.recordPeerPresence({ id: "peer", status: "busy", text: "In a meeting" });
    return [{ id: "peer", username: "bob", status: "away", statusText: "" }];
  };

  await w.refreshRooms(true);
  expect(w.peerStatusOf(dm)).toEqual({ status: "busy", statusText: "In a meeting" });
  w.client.usersPresence = async () => {
    w.recordPeerPresence({ id: "peer", status: "online", text: "Available" });
    return [];
  };

  await w.refreshRooms(true);

  expect(w.peerPresenceByUsername("bob")).toEqual({
    status: "online",
    statusText: "Available",
  });

  w.close();
});

test("manual presence coalesces intermediate choices and skips them on sign-out", async () => {
  const w = workspace();
  const sent: string[] = [];
  let finish!: () => void;
  w.client.setStatus = async (change) => {
    if ("status" in change) {
      sent.push(change.status);
    }

    if (sent.length === 1) {
      await new Promise<void>((done) => {
        finish = done;
      });
    }
  };

  const first = w.changeStatus({ status: "away" });
  const second = w.changeStatus({ status: "offline" });
  const last = w.changeStatus({ status: "busy" });
  finish();
  expect(await Promise.all([first, second, last])).toEqual([true, false, true]);
  expect(sent).toEqual(["away", "busy"]);
  expect(w.presence()).toBe("busy");
  w.close();
});

test("a read acknowledgement cannot clear newer unread mentions", async () => {
  const before = { ...room, unread: 1, lastMessageTime: 100 };
  const w = workspace(before);
  w.client.read = async () => ({});
  const read = w.markRoomRead(before);
  const after = { ...before, unread: 2, userMentions: 1, lastMessageTime: 200 };
  w.rooms.set([after]);
  await read;
  expect(w.room()?.unread).toBe(2);
  expect(w.room()?.userMentions).toBe(1);
  await w.markRoomRead(after);
  expect(w.unread()).toBe(0);
  w.close();
});

test("subscription refresh reconciles timeline and thread reminders independently", async () => {
  const [mixed] = roomIndex(
    [{ _id: room.id, t: "c", name: room.name }],
    [
      {
        rid: room.id,
        unread: 4,
        userMentions: 2,
        groupMentions: 1,
        tunread: ["one", "two"],
        tunreadUser: ["two"],
      },
    ],
  );

  const w = workspace(mixed);
  const dismissed: string[] = [];
  const routes = notificationRoutes({
    spaces: () => [w],
    openTarget() {},
    saveTargets() {},
    close: (id) => dismissed.push(id),
  });

  w.attachHooks({
    onDismissNotifications: (ws, rid, ids, keep) => routes.clearRoom(ws.key, rid, ids, keep),
  });

  for (const id of ["main", "one", "two"]) {
    routes.remember({
      workspaceKey: w.key,
      rid: room.id,
      id,
      messageId: "msg-" + id,
      tmid: id === "main" ? undefined : id,
    });
  }

  expect(w.unread()).toBe(4);
  w.client.read = async () => ({});
  await w.markRoomRead(mixed);
  expect(dismissed).toEqual(["main"]);
  expect(w.unread()).toBe("dot");
  w.client.rooms = async () => [{ ...room, unreadThreads: ["two"], mentionedThreads: ["two"] }];
  await w.refreshRooms();
  expect(dismissed).toEqual(["main", "one"]);
  w.client.readThread = async () => {};
  await w.markThreadRead("two");
  expect(w.room()?.mentionedThreads).toEqual([]);
  expect(dismissed).toEqual(["main", "one", "two"]);
  expect(w.unread()).toBe(0);
  w.rooms.set([
    { ...room, muted: true, unread: 3 },
    { ...room, id: "b", groupMentions: 2 },
    { ...room, id: "c", alert: true },
  ]);

  expect(w.unread()).toBe(2);
  w.close();
});

test("failed context and date jumps leave the initial history load intact", async () => {
  const w = workspace();
  w.client.history = async () => ({
    messages: [root],
    previous: "older",
    checkpoint: root.updated,
  });

  w.client.getMessage = async () => null;
  w.client.historyAtDate = async () => [];
  await Promise.all([w.load(), w.loadMessageContext("missing"), w.jumpToDate("2025-12-01")]);
  expect(w.loading()).toBe(false);
  expect(w.previous()).toBe("older");
  expect(w.items()).toEqual([root]);
  w.close();
});

test("a double submit during command discovery runs the command once", async () => {
  const w = workspace();
  let runs = 0;
  w.draft.set(messageDocument("/topic hello"));
  w.client.commandsList = async () => [{ command: "topic" }];
  w.client.runCommand = async () => ++runs;
  await Promise.all([w.send(), w.send()]);
  expect(runs).toBe(1);
  expect(w.sending()).toBe(false);
  expect(w.draft()).toBe(null);
  w.close();
});

test("queued replies retain their quote without quoting the next message", async () => {
  const w = workspace();
  w.quote(root);
  w.draft.set(messageDocument("reply"));
  w.client.send = async () => {
    throw new RequestError(0, "error.network");
  };

  await w.send();
  expect(w.outbox()[0].text).toContain("msg=root");
  expect(w.quoting()).toBe(null);
  expect(w.draft()).toBe(null);
  w.close();
});

test("a queued retry respects room membership and current posting rights", async () => {
  const w = workspace();
  const item = {
    id: "queued",
    rid: room.id,
    text: "retry",
    status: "failed" as const,
    createdAt: 500,
  };

  w.outbox.set([item]);
  let sends = 0;
  w.client.send = async () => {
    sends++;

    return { ...root, id: item.id, text: item.text };
  };

  w.rooms.set([]);
  await w.retryQueued(item);
  w.rooms.set([{ ...room, readonly: true }]);
  await w.retryQueued(item);
  expect(sends).toBe(0);
  w.rooms.set([room]);
  w.client.getMessage = async () => ({ ...root, id: item.id, uid: "someone-else" });
  await w.flushOutboxOnReconnect();
  expect(w.outbox()).toHaveLength(1);
  expect(w.items()).toEqual([]);
  expect(sends).toBe(0);
  w.client.getMessage = async () => null;
  await w.flushOutboxOnReconnect();
  expect(sends).toBe(1);
  expect(w.outbox()).toEqual([]);
  w.close();
});

test("hiding the selected room cannot recreate a purged draft or quote", async () => {
  const w = workspace();
  w.client.hideRoom = async () => ({});
  w.draft.set(messageDocument("discard"));
  w.quote(root);
  expect(await w.hideRoom(room)).toBe(true);
  expect(w.hasDraft(room.id)).toBe(false);
  w.rooms.set([room]);
  w.cachedOffline.set(true);
  w.select(room.id);
  expect(w.quoting()).toBe(null);
  expect(w.draft()).toBe(null);
  w.close();
});

test("bulk deletion respects the interval, exclusions and attachment-only updates", () => {
  const w = workspace();
  const file = { ...root, id: "file", attachment: "old.txt", username: "alice", time: 12 };
  const pinned = { ...file, id: "pinned", pinned: true, editedBy: "earlier-editor" };
  const discussion = { ...file, id: "discussion", drid: "topic" };
  const other = { ...file, id: "other", username: "bob" };
  w.items.set([root, file, pinned, discussion, other]);
  expect(decodeDeletion(room.id, { ts: {} })).toBe(undefined);
  expect(decodeDeletion(room.id, { ts: { $gt: "bad" } })).toBe(undefined);
  const range = {
    ts: { $gte: { $date: 12 }, $lt: 100 },
    users: ["alice"],
    ignoreDiscussion: true,
    excludePinned: true,
  };

  w.applyDeletion(decodeDeletion(room.id, { ...range, filesOnly: true })!);
  expect(w.items()[1].attachment).toBe(undefined);
  expect(w.items()[1].text).toBe(root.text);
  expect(w.items()[2].attachment).toBe("old.txt");
  w.quote(file);
  w.applyDeletion(decodeDeletion(room.id, range)!);
  expect(w.items().map((message) => message.id)).toEqual([
    "root",
    "pinned",
    "discussion",
    "other",
  ]);

  expect(w.quoting()).toBe(null);
  w.applyDeletion(
    decodeDeletion(room.id, { ids: ["pinned"], ts: { $lt: 0 }, showDeletedStatus: true })!,
  );

  expect(w.items()[1]).toMatchObject({ systemType: "rm", text: "", username: "alice" });
  expect(w.items()[1].removedBy).toBe(undefined);
  expect(w.items()[1].editedBy).toBe(undefined);
  expect(w.items()[1].attachment).toBe(undefined);
  w.close();
});

test("bulk removal notices can gain an actor later without restoring hidden messages", async () => {
  const w = workspace();
  w.items.set([root, { ...root, id: "hidden" }]);
  w.applyDeletion(decodeDeletion(room.id, { ids: [root.id], showDeletedStatus: true })!);
  w.applyDeletion(decodeDeletion(room.id, { ids: ["hidden"] })!);
  const messages = [root.id, "hidden"].map((_id) =>
    decodeMessage({
      _id,
      rid: room.id,
      t: "rm",
      ts: root.time,
      u: { _id: root.uid, username: "alice" },
      editedBy: { _id: "mod", username: "moderator" },
    }),
  );

  w.client.history = async () => ({ messages, previous: "", checkpoint: 100 });
  await w.load();
  expect(w.items()).toHaveLength(1);
  expect(w.items()[0].removedBy?.username).toBe("moderator");
  w.recordName("mod", "Kate", "kate");
  expect(w.items()[0].removedBy).toMatchObject({ author: "Kate", username: "kate" });
  w.close();
});

test("removal notices survive cache restore and cannot be replaced by a late reaction or stale history", async () => {
  const w = workspace({ ...room, roles: ["moderator"] });
  w.permissions.set({ mail: [], pdf: [], delete: ["moderator"] });
  w.policy.set({ Message_ShowDeletedStatus: true });
  const item = { ...root, uid: "peer", author: "Bob", username: "bob", attachment: "old.txt" };
  w.items.set([item]);
  let rejectReaction!: () => void;
  w.client.react = () =>
    new Promise((_, reject) => {
      rejectReaction = () => reject(new Error("gone"));
    });
  const pending = w.react(item, ":ok:");
  w.client.remove = async () => ({ success: true });
  await w.remove(item);
  rejectReaction();
  await pending;

  expect(w.items()[0]).toMatchObject({
    systemType: "rm",
    text: "",
    uid: "peer",
    username: "bob",
    removedBy: { uid: "me", username: "alice", author: "Alice" },
  });

  const cache = buildWorkspaceCache([room], null, {
    id: room.id,
    encrypted: false,
    messages: w.items(),
  });

  const serialized = serializeWorkspaceCache(cache);
  expect(serialized).not.toContain("old.txt");
  expect(serialized).not.toContain("Original");
  const restored = parseWorkspaceCache(serialized)!.messages[room.id];
  expect(restored[0].removedBy).toEqual(w.items()[0].removedBy);
  expect(mergeMessages(restored, [item], room.id)[0].systemType).toBe("rm");
  w.policy.set({ Message_ShowDeletedStatus: false });
  const hidden = { ...root, id: "hidden" };
  w.items.set([hidden]);
  await w.remove(hidden);
  expect(w.items()).toHaveLength(0);
  w.close();
});

test("a removal received after a failed delete identifies the server actor and strips private content", async () => {
  const w = workspace();
  w.items.set([root]);
  w.client.remove = async () => {
    throw new RequestError(403, "error.forbidden");
  };

  w.client.getMessage = async () =>
    decodeMessage({
      rid: room.id,
      _id: root.id,
      ts: 100,
      t: "rm",
      msg: "stale",
      u: { _id: root.uid, username: "alice" },
      editedBy: { _id: "mod", username: "moderator", name: "Moderator" },
      file: { name: "stale.txt" },
    });
  await w.remove(root);

  expect(w.items()[0]).toMatchObject({
    systemType: "rm",
    text: "",
    removedBy: { uid: "mod", username: "moderator", author: "Moderator" },
  });

  expect(JSON.stringify(w.items())).not.toContain("stale");
  w.close();
});

test("read receipt details require user storage, room access and federated receipt support", () => {
  const w = workspace();
  const enabled = {
    Message_Read_Receipt_Enabled: true,
    Message_Read_Receipt_Store_Users: true,
  };

  w.policy.set({ ...enabled, Message_Read_Receipt_Enabled: false });
  expect(w.canViewReadReceipts(root)).toBe(false);
  w.policy.set({ ...enabled, Message_Read_Receipt_Store_Users: false });
  expect(w.canViewReadReceipts(root)).toBe(false);
  w.policy.set(enabled);
  expect(w.canViewReadReceipts(root)).toBe(true);
  expect(w.canViewReadReceipts({ ...root, rid: "other" })).toBe(false);
  expect(w.canViewReadReceipts({ ...root, placeholder: "message.encrypted" })).toBe(false);

  w.rooms.set([{ ...room, federated: true }]);
  expect(w.canViewReadReceipts(root)).toBe(false);
  w.policy.set({ ...enabled, Federation_Service_EDU_Process_Receipt: true });
  expect(w.canViewReadReceipts(root)).toBe(true);
  w.accessChanging.set(true);
  expect(w.canViewReadReceipts(root)).toBe(false);
  w.accessChanging.set(false);
  w.rooms.set([]);
  expect(w.canViewReadReceipts(root)).toBe(false);
  w.close();
});

test("editing rights are checked again at submission", async () => {
  const w = workspace();
  let edits = 0;
  w.client.edit = async () => {
    edits++;
    return root;
  };

  w.edit(root);
  w.draft.set(messageDocument("updated"));
  w.policy.set({ Message_AllowEditing: false });
  await w.send();
  expect(edits).toBe(0);
  expect(w.outgoing()).toBe("updated");
  w.close();
});

test("an encrypted draft cannot leak to storage after the room disappears", async () => {
  const secret = { ...room, id: "secret", encrypted: true };
  const w = workspace(secret);
  w.rooms.set([secret, room]);
  w.draft.set(messageDocument("private draft"));
  w.setThreadDraft("private-root", "private reply");
  w.cachedOffline.set(true);
  w.select(room.id);
  w.cachedOffline.set(false);
  w.client.rooms = async () => [room];
  await w.refreshRooms();
  expect(w.hasDraft(secret.id)).toBe(false);
  expect(w.threadDraft("private-root")).toBe("");
  w.close();
});

test("command discovery cannot send plaintext after encryption is enabled", async () => {
  const w = workspace();
  let sends = 0;
  w.draft.set(messageDocument("/topic hello"));
  w.client.commandsList = async () => [{ command: "topic" }];
  w.client.runCommand = async () => ++sends;
  const pending = w.send();
  w.rooms.set([{ ...room, encrypted: true }]);
  await pending;
  expect(sends).toBe(0);
  expect(w.outbox()).toEqual([]);
  expect(w.outgoing()).toBe("/topic hello");
  w.close();
});

test("retrying a partially uploaded batch sends the composer text only once", async () => {
  const w = workspace();
  const uploads: string[][] = [];
  w.client.upload = async (rid, file, caption) => {
    uploads.push([file.name, caption]);
    if (uploads.length === 2) {
      throw new RequestError(0, "error.network");
    }

    return { ...root, id: file.name, rid, text: caption };
  };

  w.stageFile(new File(["A"], "a.txt"));
  w.stageFile(new File(["B"], "b.txt"));
  w.stageFile(new File(["C"], "c.txt"));
  w.draft.set(messageDocument("only once"));
  await w.send();
  expect(w.extraFiles()).toHaveLength(2);
  await w.send();
  expect(uploads).toEqual([
    ["a.txt", "only once"],
    ["b.txt", ""],
    ["b.txt", ""],
    ["c.txt", ""],
  ]);

  expect(w.extraFiles()).toHaveLength(0);
  w.close();
});

test("uploading a thread file clears its caption and leaves the new thread alone", async () => {
  const w = workspace();
  w.activeThread.set(root);
  w.items.set([root]);
  w.setThreadDraft(root.id, " caption ");
  w.client.upload = async () => ({ ...root, id: "file", tmid: root.id });
  const pending = w.uploadThreadFile(root, new File(["A"], "a.txt"), "caption");
  const next = { ...root, id: "different" };
  w.activeThread.set(next);
  w.threadItems.set([1, 2, 3].map((i) => ({ ...root, id: "reply" + i, tmid: next.id })));
  w.setThreadDraft(next.id, "new draft");
  await pending;
  expect(w.threadDraft(root.id)).toBe("");
  expect(w.threadDraft(next.id)).toBe("new draft");
  expect(w.items()[0].tcount).toBe(1);
  expect(w.threadItems()).toHaveLength(3);
  w.close();
});

test("a read thread clears only that thread after server confirmation", async () => {
  const w = workspace({ ...room, unreadThreads: ["root", "other"] });
  const reads: string[] = [];
  w.client.readThread = async (id) => {
    reads.push(id);
  };

  await Promise.all([w.markThreadRead("root"), w.markThreadRead("root")]);
  expect(reads).toEqual(["root"]);
  expect(w.room()?.unreadThreads).toEqual(["other"]);
  w.client.readThread = async () => {
    w.rooms.set([{ ...room, unreadThreads: ["another", "other"] }]);
  };

  await w.markThreadRead("other");
  expect(w.room()?.unreadThreads).toEqual(["another", "other"]);
  w.close();
});

test("a thread opened before a live reply arrives keeps that reply when history resolves", async () => {
  const w = workspace();
  w.client.threadMessages = async () => ({ messages: [], nextOffset: 0, hasMore: false });
  const pending = w.openThread(root);
  const reply = { ...root, id: "live", tmid: root.id };
  w.threadItems.set([reply]);
  await pending;
  expect(w.threadItems()).toEqual([reply]);
  w.close();
});

test("locking an encrypted room clears decrypted quotes, threads and pending history", async () => {
  const w = workspace({ ...room, encrypted: true });
  const secret = { ...root, decrypted: true, text: "private" };
  w.e2e.hasRoomKey = () => w.roomKeyReady();
  w.roomKeyReady.set(true);
  w.client.history = async () => ({
    messages: [secret],
    previous: "",
    checkpoint: secret.updated,
  });

  w.items.set([secret]);
  w.quote(secret);
  w.activeThread.set(secret);
  w.threadItems.set([{ ...secret, id: "reply", tmid: root.id }]);
  w.threadList.set([secret]);
  const pending = w.load();
  w.lockE2E();
  await pending;
  expect(w.items()).toEqual([]);
  expect(w.loading()).toBe(false);
  expect(w.quoting()).toBe(null);
  expect(w.activeThread()).toBe(null);
  expect(w.threadList()).toEqual([]);
  expect(w.threadItems()).toEqual([]);
  w.close();
});

test("reconciliation applies the latest eligible unread notice and ignores stale, muted and deleted changes", () => {
  const w = workspace();
  const a = { ...root, time: 150, uid: "other", id: "a" };
  const b = { ...a, id: "b", time: 160, mentions: [{ username: "alice", name: "Alice" }] };
  const settings = { ...room, unread: 4, lastSeen: 124, desktopNotifications: "mentions" };
  const changes = [
    a,
    b,
    { ...b, id: "e", time: 170, edited: true },
    { ...b, id: "deleted", time: 180 },
  ];

  expect(catchupNotification(settings, w.me, changes, 100, new Set(["deleted"]))?.id).toBe("b");

  expect(catchupNotification({ ...settings, muted: true }, w.me, [b], 100, new Set())).toBe(
    undefined,
  );

  expect(catchupNotification({ ...settings, lastSeen: 160 }, w.me, [b], 100, new Set())).toBe(
    undefined,
  );

  expect(
    catchupNotification(
      { ...settings, encrypted: true, unreadThreads: ["thread"] },
      w.me,
      [{ ...a, tmid: "thread" }],
      100,
      new Set(),
    ),
  ).toMatchObject({ id: "a", encrypted: true, body: "", tmid: "thread" });
  w.close();
});

test("member name changes update the timeline, peer, threads and profile cache by user ID", async () => {
  const w = workspace({ ...room, peerId: "peer", section: "direct", username: "bob" });
  const item = { ...root, uid: "peer", username: "bob", author: "Old" };
  w.items.set([item, root]);
  w.threadItems.set([item]);
  let fetches = 0;
  w.client.userInfo = async () => ({
    id: "peer",
    username: "bob",
    name: ++fetches === 1 ? "Old" : "New",
    status: "online",
    roles: [],
    statusText: "",
    bio: "",
    nickname: "",
    email: "",
  });

  await w.getUserProfile("bob");
  w.recordName("peer", "New", "bob");
  expect(w.room()?.name).toBe("New");
  expect(w.items().map((m) => m.author)).toEqual(["New", "Alice"]);
  expect(w.threadItems()[0].author).toBe("New");
  expect((await w.getUserProfile("bob")).name).toBe("New");
  w.close();
});

test("ownership cannot be relinquished until a new owner has been verified", async () => {
  const w = workspace({ ...room, roles: ["owner"] });
  const operations: string[] = [];
  w.client.roomRoles = async () => [{ uid: "me", roles: ["owner"] }];
  w.client.setMemberRole = async (_room, userId, _role, add) => {
    operations.push(userId + "-" + add);
  };

  let failed = false;
  try {
    await w.client.transferOwnership(w.room()!, "bob");
  } catch (e) {
    failed = e instanceof RequestError && e.key === "error.transferIncomplete";
  }

  expect(failed).toBe(true);
  expect(operations).toEqual(["bob-true"]);
  w.close();
});

test("removed membership purges pending messages and history even when a history response is late", async () => {
  const w = workspace();
  w.items.set([root]);
  w.outbox.set([{ id: "hold", text: "pending", rid: room.id, status: "failed", createdAt: 3 }]);
  w.draft.set(messageDocument("secret"));
  w.setGroups([{ id: "work", name: "Work", roomIds: [room.id] }]);
  w.client.history = async () => ({ messages: [root], checkpoint: 1, previous: "" });
  const loading = w.load();
  w.removeMembership(room.id);
  await loading;
  expect(w.selected()).toBe("");
  expect(w.draft()).toBe(null);
  expect(w.groups()[0].roomIds).toEqual([]);
  expect(w.outbox()).toEqual([]);
  expect(w.items()).toEqual([]);
  w.close();
});

test("batch forwarding rechecks access and never exposes protected sources or recalled messages", async () => {
  const w = workspace();
  const dest = { ...room, id: "dest", name: "Public" };
  const second = { ...root, id: "second", time: 101 };
  const messages = [root, second];
  w.items.set(messages);
  w.rooms.set([room, dest]);
  w.client.me = async () => w.me;
  w.client.workspacePermissions = async () => ({ mail: [], pdf: [] });
  let sent = 0;
  w.client.send = async () => {
    sent++;
    return root;
  };

  const send = () => w.forwardMessages(messages, [dest.id], new Map(), () => true);

  for (const source of [
    { ...room, private: true },
    { ...room, encrypted: true },
    { ...room, livechat: true },
    { ...room, prid: "parent" },
  ]) {
    w.client.rooms = async () => [source, dest];
    expect(await send()).toEqual([]);
  }

  for (const target of [
    { ...dest, readonly: true },
    { ...dest, encrypted: true },
    { ...dest, livechat: true },
  ]) {
    w.client.rooms = async () => [room, target];
    expect(await send()).toEqual([]);
  }

  w.client.rooms = async () => [room];
  expect(await send()).toEqual([]);
  w.client.rooms = async () => [room, dest];
  const pending = send();
  w.applyDeletion(decodeDeletion(room.id, { ids: [second.id] })!);
  expect(await pending).toEqual([]);
  expect(sent).toBe(0);
  w.close();
});

test("an incomplete role refresh keeps stale grants blocked and a current refresh restores the controls", async () => {
  const w = workspace({ ...room, roles: ["owner"] });
  w.permissions.set({
    mail: [],
    pdf: [],
    grants: new Map([["manage-user-status", ["owner"]]]),
  });

  w.client.me = async () => w.me;
  w.client.rooms = async () => [{ ...room, roles: ["moderator"] }];
  let attempts = 0;
  w.client.workspacePermissions = async () => {
    attempts++;
    if (attempts === 1) {
      throw new RequestError(0, "error.network");
    }

    return { mail: [], pdf: [], grants: new Map([["manage-user-status", ["moderator"]]]) };
  };

  expect(w.allowed("manage-user-status", w.room())).toBe(true);
  w.invalidateAccess();
  expect(w.canEditRoom()).toBe(false);
  expect(w.allowed("manage-user-status", w.room())).toBe(false);
  await new Promise((done) => setTimeout(done, 400));
  expect(attempts).toBe(1);
  expect(w.accessChanging()).toBe(true);
  await new Promise((done) => setTimeout(done, 500));
  expect(w.allowed("manage-user-status", w.room())).toBe(true);
  expect(w.accessChanging()).toBe(false);
  w.close();
});

test("thread deletion chooses the next anchor and unfollow preserves a concurrent parent update", async () => {
  const w = workspace();
  const parent = { ...root, tcount: 3, replies: ["me", "another"] };
  const replies = [1, 2, 3].map((i) => ({
    ...root,
    id: "r" + i,
    time: 100 + i,
    tmid: parent.id,
  }));

  w.items.set([parent]);
  w.activeThread.set(parent);
  w.threadItems.set(replies);
  w.rememberThreadPosition(parent.id, { messageId: "r2", time: 102, offset: 3 });
  w.applyDeletion(decodeDeletion(room.id, { ids: ["r2"] })!);
  expect(w.threadPosition(parent.id)?.messageId).toBe("r3");
  expect(w.activeThread()?.tcount).toBe(2);
  w.client.unfollowMessage = async () => ({ success: true });
  const change = w.toggleFollowThread(w.activeThread()!);
  w.activeThread.set({
    ...parent,
    tcount: 50,
    text: "latest",
    replies: ["me", "another", "third"],
  });

  await change;
  expect(w.activeThread()?.tcount).toBe(50);
  expect(w.activeThread()?.text).toBe("latest");
  expect(w.activeThread()?.replies).toEqual(["another", "third"]);
  w.close();
});

test("cold notification clicks wait for the right login, suppress duplicates and drop inaccessible rooms", () => {
  const w = workspace({ ...room, unread: 3 });
  const viewed: string[] = [];
  const closed: string[] = [];
  let sessions: Workspace[] = [];
  let writes = 0;
  const router = notificationRoutes({
    spaces: () => sessions,
    close: (id) => closed.push(id),
    openTarget: (t) => viewed.push(t.workspaceKey + "/" + t.messageId),
    saveTargets: () => writes++,
  });

  const first = { rid: room.id, id: "rc-first", messageId: "reply", tmid: "parent" };
  router.openNotification(first.id);
  router.openNotification(first.id);
  router.restore(w, [first, { ...first, id: "rc-no", rid: "gone" }]);
  expect(viewed).toHaveLength(0);
  sessions = [w];
  router.finishRestore();
  expect(viewed).toEqual([w.key + "/reply"]);
  expect(router.savedTargets(w.key)).toBe(undefined);
  expect(router.remember({ ...first, id: "rc-second", workspaceKey: w.key })).toBe(false);
  router.openNotification(first.id);
  expect(viewed).toHaveLength(1);
  const another = { ...first, id: "rc-other", messageId: "next", workspaceKey: w.key };
  expect(router.remember(another)).toBe(true);
  router.clearRoom(w.key, room.id, new Set(["parent"]));
  router.openNotification(another.id);
  expect(viewed).toHaveLength(1);
  expect(closed).toEqual(["rc-no", "rc-first", "rc-other"]);
  expect(writes).toBe(2);
  w.rooms.set([{ ...room, muted: true, unread: 5 }]);
  router.restore(w, [{ ...first, id: "rc-muted" }]);
  expect(closed.at(-1)).toBe("rc-muted");
  w.close();
});

test("task edits deduplicate clicks and refuse to overwrite a remote change", async () => {
  const w = workspace();
  const original = { ...root, time: Date.now(), text: "- [ ] one\n- [ ] two" };
  w.items.set([original]);
  let current = original;
  const edits: string[] = [];
  w.client.getMessage = async () => current;
  w.client.edit = async (rid, id, text) => {
    edits.push(text);

    return { ...current, rid, id, text };
  };

  await Promise.all([w.toggleTask(original, 1, true), w.toggleTask(original, 1, true)]);
  expect(edits).toEqual(["- [ ] one\n- [x] two"]);
  expect(w.items()[0].text).toBe(edits[0]);
  current = { ...original, text: "- [ ] remote edition" };
  await w.toggleTask(w.items()[0], 0, true);
  expect(w.error()?.key).toBe("error.taskChanged");
  expect(w.items()[0].text).toBe(current.text);
  expect(edits.length).toBe(1);
  w.close();
});

test("an old subscription response cannot reintroduce acknowledged timeline or thread alerts", async () => {
  const initial = {
    ...room,
    unread: 2,
    alert: true,
    userMentions: 1,
    unreadThreads: ["one"],
    mentionedThreads: ["one"],
    lastMessageTime: 500,
  };

  const w = workspace(initial);
  w.client.read = async () => ({});
  w.client.readThread = async () => {};
  let deliver!: (rooms: Room[]) => void;
  w.client.rooms = () =>
    new Promise((resolve) => {
      deliver = resolve;
    });
  const pending = w.refreshRooms();
  await w.markRoomRead(initial);
  await w.markThreadRead("one");
  deliver([{ ...initial, topic: "a remote edit", unreadThreads: ["one", "two"] }]);
  await pending;
  expect(w.room()?.topic).toBe("a remote edit");
  expect(w.room()?.unread).toBe(0);
  expect(w.room()?.unreadThreads).toEqual(["two"]);
  expect(w.room()?.mentionedThreads).toEqual([]);
  expect(w.unread()).toBe("dot");
  w.rooms.set([initial]);
  const newer = w.refreshRooms();
  await w.markRoomRead(initial);
  deliver([{ ...initial, lastMessageTime: 600 }]);
  await newer;
  expect(w.unread()).toBe(2);
  w.close();
});

test("desktop actions keep both draft variants until the editor decides, independently for a thread", async () => {
  const w = workspace();
  w.draft.set(messageDocument("你好é👩‍💻"));
  w.activeThread.set(root);
  w.setThreadDraft(root.id, "mine");
  const remote = {
    rooms: { [room.id]: messageDocument("from the other window") },
    threads: { [root.id]: { rid: room.id, text: "other" } },
  };

  w.reconcileDrafts(remote);
  w.reconcileDrafts(remote);
  expect(w.collisions().size).toBe(2);
  expect(w.draft()).toEqual(messageDocument("你好é👩‍💻"));
  expect(w.threadDraft(root.id)).toBe("mine");
  expect(await w.sendThreadReply(root, "mine", false)).toBe(false);
  w.resolveDraft("thread:" + root.id, false);
  expect(w.threadDraft(root.id)).toBe("mine");
  expect(w.collisions().size).toBe(1);
  w.resolveDraft("room:" + room.id, true);
  expect(w.draft()).toEqual(remote.rooms[room.id]);
  expect(w.collisions().size).toBe(0);
  w.reconcileDrafts({ rooms: {}, threads: {} });
  expect(w.collisions().has("room:" + room.id)).toBe(true);
  w.resolveDraft("room:" + room.id, true);
  expect(w.draft()).toBe(null);
  w.close();
});

test("reading a room clears its notifications once without a platform dismissal callback", () => {
  const w = workspace();
  const opened: string[] = [];
  const closed: string[] = [];
  const targets = notificationRoutes({
    spaces: () => [w],
    openTarget: (t) => opened.push(t.id),
    saveTargets: () => {},
    close: (id) => closed.push(id),
  });

  targets.finishRestore();
  const a = {
    id: "rc-first",
    rid: room.id,
    messageId: root.id,
    tmid: "t",
    workspaceKey: w.key,
  };

  const b = { ...a, id: "rc-other", rid: "other" };
  targets.remember(a);
  targets.remember(b);
  targets.clearRoom(w.key, a.rid);
  targets.clearRoom(w.key, a.rid);
  expect(closed).toEqual([a.id]);
  targets.openNotification(a.id);
  expect(opened).toEqual([]);
  expect(targets.has(b.id)).toBe(true);
  targets.clearWorkspace(w.key);
  expect(closed).toEqual([a.id, b.id]);
  expect(targets.savedTargets(w.key)).toBe(undefined);
  w.close();
});

test("unread notification targets are bounded even when every toast is dismissed by the OS", () => {
  const closed: string[] = [];
  const router = notificationRoutes({
    spaces: () => [],
    openTarget: () => {},
    saveTargets: () => {},
    close: (id) => closed.push(id),
  });
  for (let i = 0; i < 202; i++) {
    router.remember({ workspaceKey: "a", rid: room.id, id: "rc-" + i, messageId: "msg-" + i });
  }

  expect(closed).toEqual(["rc-0", "rc-1"]);
  expect(router.has("rc-0")).toBe(false);
  expect(router.savedTargets("a")).toHaveLength(50);
  expect(router.savedTargets("a")?.[0].id).toBe("rc-152");
  router.closeAll();
  expect(closed).toHaveLength(202);
  expect(router.savedTargets("a")).toBe(undefined);
});

test("desktop actions recheck reply ownership, message thread and grants before sending", async () => {
  const w = workspace();
  w.status.set("connected");
  const target = { rid: room.id, messageId: root.id, workspaceKey: w.key, tmid: "thread" };
  const sent: string[] = [];
  w.draft.set(messageDocument("unrelated"));
  let allowed = true;
  let tmid = "elsewhere";
  w.refreshRooms = async () => true;
  w.refreshAccess = async () => allowed;
  w.client.getMessage = async () => ({ ...root, tmid });
  w.client.send = async (rid, id, text, opts) => {
    sent.push([rid, id, text, opts?.tmid].join("/"));

    return { ...root, id, text };
  };

  const attempt = (dest = target, valid = true) =>
    w
      .quickReply(dest, "local-id", "  reply  ", () => valid)
      .then(
        () => true,
        () => false,
      );
  expect(await attempt({ ...target, workspaceKey: "another-workspace" })).toBe(false);
  expect(await attempt()).toBe(false);
  tmid = target.tmid;
  allowed = false;
  expect(await attempt()).toBe(false);
  allowed = true;
  expect(await attempt(target, false)).toBe(false);
  expect(sent).toEqual([]);
  expect(await attempt()).toBe(true);
  expect(sent).toEqual(["general/local-id/reply/thread"]);
  expect(w.draft()).toEqual(messageDocument("unrelated"));
  w.rooms.set([{ ...room, encrypted: true }]);
  expect(await attempt()).toBe(false);
  w.close();
});

test("desktop actions ignore duplicate votes across windows and discard a late app callback", async () => {
  const w = workspace();
  const second = workspace();
  const calls: { triggerId: string; type: string }[] = [];
  const button = { type: "button", actionId: "up", text: "Vote", value: "1" };
  const block = { type: "actions", blockId: "poll", elements: [button] };
  const source = { rid: room.id, mid: root.id, appId: "poll" };
  w.client.interact = second.client.interact = async (_, data) => {
    calls.push(data as (typeof calls)[number]);

    return {};
  };

  await Promise.all([
    w.apps.block(source, block, button),
    second.apps.block(source, block, button),
  ]);

  expect(calls.length).toBe(1);
  expect(calls[0].type).toBe("blockAction");
  expect(w.apps.busy()).toBe(false);
  const event = {
    type: "modal.open",
    triggerId: calls[0].triggerId,
    appId: "poll",
    view: { appId: "poll", id: "view", blocks: [] },
  };

  w.apps.accept({ ...event, appId: "wrong" });
  expect(w.apps.surface()).toBe(null);
  w.apps.accept(event);
  expect(w.apps.surface()?.view.id).toBe("view");
  w.apps.accept({ ...event, view: { ...event.view, id: "duplicate" } });
  expect(w.apps.surface()?.view.id).toBe("view");
  w.apps.cancel();
  w.apps.accept(event);
  expect(w.apps.surface()).toBe(null);
  w.close();
  second.close();
});

test("desktop actions submit server validation errors and recover on a second attempt", async () => {
  const w = workspace();
  const action = {
    appId: "forms",
    context: "roomAction" as const,
    actionId: "review",
    labelI18n: "Review",
  };

  w.apps.actions.set([action]);
  const view = { appId: "forms", id: "red", blocks: [] };
  let n = 0;
  w.client.interact = async (appId, data) => {
    const common = { appId, triggerId: (data as { triggerId: string }).triggerId };
    n++;
    if (n === 1) {
      return { ...common, type: "modal.open", view };
    }

    if (n === 2) {
      return {
        ...common,
        type: "errors",
        viewId: view.id,
        errors: [{ field: "Please try again" }],
      };
    }

    return { ...common, type: "modal.close", viewId: view.id };
  };

  await w.apps.start(action, room.id);
  expect(w.apps.surface()?.view).toEqual(view);
  await w.apps.submit(view, {});
  expect(w.apps.error()).toBe("Please try again");
  await w.apps.submit(view, {});
  expect(w.apps.surface()).toBe(null);
  expect(n).toBe(3);
  w.close();
});

test("desktop actions share a draft between native windows without echoing or crossing accounts", async () => {
  const key = "https://chat.example.org/tenant|alice";
  const received: DraftBundle[] = [];
  let echoes = 0;
  const own = () => {
    echoes++;
  };

  const stop = [
    observeDrafts(key, own),
    observeDrafts(key, (data) => received.push(data)),
    observeDrafts(key + "2", own),
  ];

  try {
    const doc = messageDocument("你好é👩‍💻");
    await saveWorkspaceDrafts(
      key,
      new Map([
        ["one", doc],
        ["private", doc],
      ]),

      new Map(),
      new Set(["private"]),
      new Map(),
      new Map(),
      own,
    );

    expect(echoes).toBe(0);
    expect(received.length).toBe(1);
    expect(received[0].rooms).toEqual({ one: doc });
  } finally {
    for (const dispose of stop) {
      dispose();
    }
  }
});

test("default schedule uses the selected zone and excludes the exact closing minute", () => {
  const s = {
    id: "a",
    name: "",
    departments: "",
    active: true,
    timezone: "Asia/Shanghai",
    days: weekdays.map((day) => ({
      day,
      open: day === "Monday",
      start: "08:00",
      finish: "17:00",
    })),
  };

  const at = (time: string) => scheduleStatus(s, new Date(time));
  expect(at("2025-01-05T23:59:59Z")).toBe(false);
  expect(at("2025-01-06T00:00:00Z")).toBe(true);
  expect(at("2025-01-06T08:59:59Z")).toBe(true);
  expect(at("2025-01-06T09:00:00Z")).toBe(false);
  expect(at("2025-01-07T01:00:00Z")).toBe(false);
  const newYork = { ...s, timezone: "America/New_York" };
  // The same UTC time falls before opening in January and at opening in July.
  expect(scheduleStatus(newYork, new Date("2025-01-06T12:00:00Z"))).toBe(false);
  expect(scheduleStatus(newYork, new Date("2025-07-07T12:00:00Z"))).toBe(true);

  expect(
    scheduleStatus({ ...s, timezone: "Africa/Abidjan" }, new Date("2025-01-06T08:00:00Z")),
  ).toBe(true);
  expect(scheduleStatus({ ...s, timezone: "wrong/place" })).toBe(null);
});

test("encrypted uploads survive rotation, verify the original file and drop access on lock", async () => {
  const w = workspace({ ...room, encrypted: true });
  const rid = room.id;
  const base = w.client.base;
  const alice = await w.e2e.initializeNewKeys("me", "phrase");
  const initial = (await w.e2e.createRoomKey(rid))!;
  w.roomKeyReady.set(true);
  expect(w.uploadsEnabled()).toBe(false);
  w.policy.set({ E2E_Enable_Encrypt_Files: true });
  expect(w.uploadsEnabled()).toBe(true);
  const file = new File(["%PDF-1.7 file content"], "private.pdf", { type: "application/pdf" });
  const upload = (await w.e2e.prepareFile(rid, file, file.name, "confidential"))!;
  expect(upload.file.type).toBe("");
  expect(upload.file.name).toMatch(/^[a-f0-9]{64}$/);
  const bytes = new Uint8Array(await upload.file.arrayBuffer());
  expect(new TextDecoder().decode(bytes)).not.toContain("PDF");
  const sent = (await upload.confirm(
    "asset",
    "/file-upload/asset/" + upload.file.name,
    "test caption",
    "thread",
  ))!;
  const wire = JSON.stringify([upload.content, sent]);
  expect(wire).not.toContain("private.pdf");
  expect(wire).not.toContain("test caption");
  expect(wire).not.toContain("confidential");
  expect(sent.tmid).toBe("thread");
  expect(sent.msg).toBe("");
  const clear = (await w.e2e.openMessage(rid, sent.content, base))!;
  expect(clear.text).toBe("test caption");
  const asset = clear.sealed![0];
  expect(asset.title).toBe("private.pdf");
  expect(asset.description).toBe("confidential");
  expect(JSON.stringify(clear)).not.toContain("encryption");
  expect(w.canOpenSealed(rid, asset)).toBe(true);
  let downloads = 0;
  w.client.downloadFile = async () => {
    downloads++;
    return bytes;
  };

  const signal = new AbortController().signal;
  const code = await w.downloadSealed(rid, asset, signal, file.size - 1).then(
    () => "",
    (e) => (e as RequestError).key,
  );

  expect(code).toBe("error.previewLimit");
  expect(downloads).toBe(0);

  expect(new TextDecoder().decode(await w.downloadSealed(rid, asset, signal, file.size))).toBe(
    "%PDF-1.7 file content",
  );

  bytes[2] ^= 1;

  expect(
    await w.downloadSealed(rid, asset, signal).then(
      () => "",
      (e) => (e as RequestError).key,
    ),
  ).toBe("error.fileIntegrity");
  bytes[2] ^= 1;
  const bob = new WorkspaceE2E(base);
  const keys = await bob.initializeNewKeys("bob", "test phrase");
  expect(await bob.openMessage(rid, sent.content, base)).toBe(null);
  let wrapped = "";
  w.client.getUsersOfRoomWithoutKey = async () => [{ id: "bob", publicKey: keys.publicKey }];
  w.client.provideUsersSuggestedGroupKeys = async (list) => {
    wrapped = list[rid][0].key;

    return {};
  };

  await w.shareRoomKeyWithMissingMembers(rid);
  expect(await bob.importRoomKey(rid, wrapped)).toBe(true);
  const received = (await bob.openMessage(rid, sent.content, base))!.sealed![0];
  expect(await bob.openFile(rid, asset, bytes)).toBe(null);
  expect((await bob.openFile(rid, received, bytes))?.length).toBe(file.size);
  const rotated = await generateRoomSessionKey();
  const next = await wrapRoomKeyForPublicKey(alice.publicKey, rotated.keyId, rotated.jwkString);

  expect(
    await w.e2e.importRoomKey(rid, next, [{ E2EKey: initial.myWrappedKey }], rotated.keyId),
  ).toBe(true);
  expect(w.e2e.hasRoomKey(rid, initial.keyId)).toBe(false);
  expect(await upload.confirm("second", "/file-upload/second/x", "")).toBe(null);
  expect((await w.e2e.openMessage(rid, sent.content, base))?.text).toBe("test caption");
  w.stageFile(file);
  w.draft.set(messageDocument("private draft"));
  expect(w.canOpenSealed(rid, asset)).toBe(false);
  const refreshed = (await w.e2e.openMessage(rid, sent.content, base))!.sealed![0];
  expect(w.canOpenSealed(rid, refreshed)).toBe(true);
  const pending = w.downloadSealed(rid, refreshed, signal).catch(() => null);
  w.lockE2E();
  expect(await pending).toBe(null);
  expect(w.file()).toBe(null);
  expect(w.outgoing()).toBe("");
  expect(w.canOpenSealed(rid, asset)).toBe(false);
  await w.e2e.unlockWithKeys("me", alice.publicKey, alice.privateKey, "phrase");
  await w.e2e.importRoomKey(rid, next, [{ E2EKey: initial.myWrappedKey }]);

  expect((await w.e2e.openMessage(rid, sent.content, base))?.sealed?.[0].title).toBe(
    "private.pdf",
  );

  expect(w.e2e.canOpenFile(rid, asset)).toBe(false);
  w.close();
  bob.lock();
});

test("concurrent calls, downloads and notifications isolate identical IDs by path, port and account", () => {
  const spaces = [
    "https://chat.example/a",
    "https://chat.example/b",
    "https://chat.example:8443/a",
    "https://chat.example/a",
  ].map((base, i) => {
    const w = workspace({ ...room, unread: 2 });
    const id = i === 3 ? "second" : "me";
    const current = new Workspace(
      "chat.example",
      { ...w.me, id },
      Client.fromSession(base, id, "test-only"),
    );

    w.close();
    current.rooms.set([{ ...room, unread: 2 }]);
    current.selected.set(room.id);
    return current;
  });

  const opened: string[] = [];
  const cancelled: string[] = [];
  const router = notificationRoutes({
    spaces: () => spaces,
    openTarget: (t) => opened.push(t.workspaceKey),
    saveTargets: () => {},
    close: () => {},
  });

  router.finishRestore();
  let calls: string[] = [];
  const ring = new Ringing<Workspace>(
    () => {},
    (entries) => {
      calls = entries.map((e) => e.w.key);
    },
  );

  const event = decodeRing({
    action: "ring",
    params: { callId: "same", rid: room.id, uid: "peer" },
  })!;
  const ids = spaces.map((w, i) => {
    ring.update(w, event, w.me.id, true);
    expect(
      router.remember({ id: "rc-" + i, workspaceKey: w.key, rid: room.id, messageId: "same" }),
    ).toBe(true);
    return beginDownload({
      name: "same.pdf",
      workspace: w.client.base,
      account: w.key,
      cancel: () => cancelled.push(w.key),
    });
  });

  const keys = spaces.map((w) => w.key);
  expect(calls).toEqual(keys);

  try {
    router.clearWorkspace(keys[0]);
    forgetDownloads(keys[0]);
    ring.clear(spaces[0]);
    expect(cancelled).toEqual([keys[0]]);
    expect(downloadItems(keys[0])).toHaveLength(0);
    expect(calls).toEqual(keys.slice(1));
    for (let i = 0; i < spaces.length; i++) {
      router.openNotification("rc-" + i);
    }

    expect(opened).toEqual(keys.slice(1));
    for (const i of [1, 2, 3]) {
      expect(downloadItems(keys[i]).map((d) => d.id)).toEqual([ids[i]]);
    }

    cancelDownload(ids[2]);
    expect(cancelled).toEqual([keys[0], keys[2]]);
    finishDownload(ids[1], "/tmp/site1");
    finishDownload(ids[3], "/tmp/site3");
    clearDownloadHistory(keys[1]);
    expect(downloadItems(keys[3])[0].path).toBe("/tmp/site3");
    ring.update(
      spaces[3],
      { ...event, uid: spaces[3].me.id, action: "accepted" },
      spaces[3].me.id,
      true,
    );

    expect(calls).toEqual(keys.slice(1, 3));
  } finally {
    ring.clear();

    for (const w of spaces) {
      forgetDownloads(w.key);
      w.close();
    }
  }
});

test("a member invited before publishing a key requests the room key and accepts an official GCM envelope", async () => {
  const kid = crypto.randomUUID();
  const target = { ...room, encrypted: true, e2eKeyId: kid };
  const w = workspace(target);
  const calls: string[] = [];
  let publicKey = "";
  w.client.setE2EKeys = async (published) => {
    publicKey = published;
    calls.push("publish");

    return {};
  };

  w.client.requestSubscriptionKeys = async () => {
    calls.push("request");

    return {};
  };

  w.client.acceptSuggestedGroupKey = async (rid) => {
    calls.push("accept " + rid);

    return {};
  };

  w.client.getUsersOfRoomWithoutKey = async () => [];

  try {
    await w.initializeE2E("test passphrase");
    expect(calls).toEqual(["publish", "request"]);
    expect(w.roomKeyReady()).toBe(false);
    expect(w.canPost()).toBe(false);

    // Build a peer payload independently of the app's key and message generators.
    const peer = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
      "encrypt",
      "decrypt",
    ]);

    const jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", peer));
    const suggestedE2EKey = await wrapRoomKeyForPublicKey(publicKey, kid, jwk);
    const pending = { ...target, suggestedE2EKey };
    w.rooms.set([pending]);
    expect(await w.ensureRoomE2EKey(pending)).toBe(true);
    expect(calls).toEqual(["publish", "request", "accept " + room.id]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      peer,
      new TextEncoder().encode(JSON.stringify({ msg: "Encrypted by the peer" })),
    );

    const message = await w.e2e.decryptForRoom(room.id, {
      algorithm: "rc.v2.aes-sha2",
      kid,
      iv: Buffer.from(iv).toString("base64"),
      ciphertext: Buffer.from(cipher).toString("base64"),
    });

    expect(message).toBe("Encrypted by the peer");
  } finally {
    w.close();
  }
});

test("revoked pending key suggestions cannot unlock a room or share unconfirmed keys", async () => {
  const w = workspace({ ...room, encrypted: true });
  const pair = await w.e2e.initializeNewKeys("me", "phrase");
  const next = await generateRoomSessionKey();
  const suggested = await wrapRoomKeyForPublicKey(pair.publicKey, next.keyId, next.jwkString);
  const target = { ...room, encrypted: true, e2eKeyId: next.keyId, suggestedE2EKey: suggested };
  w.rooms.set([target]);
  let accepting!: () => void;
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => (accepting = resolve));
  const receipt = new Promise<void>((resolve) => (finish = resolve));
  w.client.acceptSuggestedGroupKey = async () => {
    accepting();
    await receipt;

    return {};
  };

  const result = w.ensureRoomE2EKey(target);
  await waiting;
  expect(w.roomKeyReady()).toBe(false);
  expect(w.e2e.hasRoomKey(room.id)).toBe(false);
  w.lockE2E();
  finish();
  expect(await result).toBe(false);
  expect(w.e2e.hasRoomKey(room.id)).toBe(false);
  w.close();
});

test("notification avatars share sidebar requests and discard replaced, encrypted and closed workspaces", async () => {
  const direct: Room = { ...room, section: "direct", username: "bob" };
  const w = workspace(direct);
  const complete: ((image: string) => void)[] = [];
  w.client.avatarFor = async () => new Promise<string>((resolve) => complete.push(resolve));
  expect(await w.notificationAvatar({ ...direct, encrypted: true })).toBe("");
  expect(complete).toHaveLength(0);
  expect(w.roomAvatarOf(direct)).toBe("");
  const first = w.notificationAvatar(direct);
  expect(complete).toHaveLength(1);
  w.invalidateAvatar("bob");
  const replacement = w.notificationAvatar(direct);
  expect(complete).toHaveLength(2);
  complete[1]("new");
  complete[0]("old");
  expect(await first).toBe("");
  expect(await replacement).toBe("new");
  expect(w.roomAvatarOf(direct)).toBe("new");
  const group = { ...room, avatarETag: "v1" };
  w.client.avatarForRoom = async () => new Promise<string>((resolve) => complete.push(resolve));
  expect(await w.notificationAvatar(group, 10)).toBe("");
  const next = w.notificationAvatar(group);
  expect(complete).toHaveLength(3);
  complete[2]("late");
  expect(await next).toBe("late");
  w.invalidateRoomAvatar(group.id);
  const stale = w.notificationAvatar(group);
  w.close();
  complete[3]("removed");
  expect(await stale).toBe("");
  expect(w.roomAvatarOf(group)).toBe("");
});

test("quick reply is an administrator-only override with packaged policy precedence", () => {
  const policy = (value: unknown) => ({ isNotificationQuickReplyEnabled: value });
  expect(quickReplyPolicy({}, null)).toBe(true);
  expect(quickReplyPolicy([], "invalid")).toBe(true);
  expect(quickReplyPolicy({}, { unrelated: false })).toBe(true);

  for (const value of [true, "true", "TRUE", "TrUe"]) {
    expect(quickReplyPolicy({}, policy(value))).toBe(true);
  }

  for (const value of [false, "FALSE", null, "yes", "1", 1, ["true"], {}]) {
    expect(quickReplyPolicy({}, policy(value))).toBe(false);
  }

  expect(quickReplyPolicy(policy(false), policy(true))).toBe(false);
  expect(quickReplyPolicy(policy(true), policy(false))).toBe(true);
  expect(parsePreferences(policy(true))).toEqual({});
});

test("saved notification actions stay bound to the original account and the offered button", () => {
  const first = workspace({ ...room, unread: 1 });
  const other = new Workspace(
    first.name,
    { ...first.me, id: "other" },
    Client.fromSession(first.client.base, "other", "fixture-only"),
  );

  other.rooms.set(first.rooms());
  const spaces = [first, other];
  const events: string[] = [];
  const makeRouter = () =>
    notificationRoutes({
      spaces: () => spaces,
      saveTargets: () => {},
      close: () => {},
      openTarget: (t) => events.push("open/" + t.workspaceKey),
      openReply: (w) => events.push("reply/" + w.key),
    });
  const before = makeRouter();
  const sessions = spaces.map((w, index) => {
    w.status.set("connected");
    before.remember({
      id: "rc-" + index,
      workspaceKey: w.key,
      rid: room.id,
      messageId: "same",
      canReply: index === 1,
    });

    return {
      base: w.client.base,
      uid: w.me.id,
      token: "fixture-only",
      notifications: before.savedTargets(w.key),
    };
  });

  const saved = parseSessions(JSON.stringify({ sessions })).sessions;
  const restored = makeRouter();
  restored.openNotification("rc-0", "reply");

  for (const [index, w] of spaces.entries()) {
    restored.restore(w, saved[index].notifications!);
  }

  restored.finishRestore();
  expect(events).toEqual([]);
  restored.openNotification("rc-0");
  restored.openNotification("rc-1", "reply");
  restored.openNotification("rc-1", "reply");
  expect(events).toEqual(["open/" + first.key, "reply/" + other.key]);

  for (const canReply of [undefined, "true", 1]) {
    const legacy = parseSessions(
      JSON.stringify({
        sessions: [
          {
            ...sessions[0],
            notifications: [{ id: "rc-old", rid: room.id, messageId: "old", canReply }],
          },
        ],
      }),
    );

    expect(legacy.sessions[0].notifications?.[0].canReply).toBe(false);
  }

  const withoutMessage = parseSessions(
    JSON.stringify({
      sessions: [
        {
          ...sessions[0],
          notifications: [{ id: "rc-empty", rid: room.id, messageId: "", canReply: true }],
        },
      ],
    }),
  );

  expect(withoutMessage.sessions[0].notifications?.[0].canReply).toBe(false);

  for (const w of spaces) {
    w.close();
  }
});

test("a cold reply preserves the first action, rechecks the room and never falls through to a normal click", () => {
  const w = workspace({ ...room, unread: 2 });
  const events: string[] = [];
  const closed: string[] = [];
  let saves = 0;
  const router = notificationRoutes({
    spaces: () => [w],
    saveTargets: () => {
      saves++;
    },

    close: (id) => closed.push(id),
    openTarget: (t) => events.push("open/" + t.id),
    openReply: (space, t) => events.push([space.key, t.rid, t.tmid, t.messageId].join("/")),
  });

  const target = { id: "rc-a", rid: room.id, tmid: "root", messageId: "child", canReply: true };
  router.openNotification(target.id, "reply");
  router.openNotification(target.id);
  router.openNotification("rc-read-no-reply", "reply");
  router.restore(w, [
    target,
    {
      id: "rc-read-no-reply",
      rid: room.id,
      tmid: "already-read",
      messageId: "old",
      canReply: false,
    },
  ]);

  expect(closed).toContain("rc-read-no-reply");
  expect(router.has("rc-read-no-reply")).toBe(false);
  expect(events).toEqual([]);
  router.finishRestore();
  router.openNotification(target.id);
  router.resumeReply();
  expect(router.has(target.id)).toBe(true);
  expect(events).toEqual([]);
  w.status.set("connected");
  router.resumeReply();
  router.openNotification(target.id, "reply");
  expect(events).toEqual([[w.key, room.id, "root", "child"].join("/")]);
  w.status.set("connecting");
  router.remember({ ...target, workspaceKey: w.key, id: "rc-b", messageId: "other" });
  router.openNotification("rc-b", "reply");
  const savesBeforeReplace = saves;
  router.remember({ ...target, workspaceKey: w.key, id: "rc-b2", messageId: "other2" });
  router.openNotification("rc-b2", "reply");
  expect(saves).toBeGreaterThan(savesBeforeReplace);
  expect(router.has("rc-b")).toBe(false);
  expect(router.has("rc-b2")).toBe(true);
  w.rooms.set([{ ...room, encrypted: true }]);
  w.status.set("connected");
  router.resumeReply();
  expect(router.has("rc-b2")).toBe(false);
  expect(events).toHaveLength(1);
  w.rooms.set([room]);
  w.status.set("connecting");
  router.remember({ ...target, workspaceKey: w.key, id: "rc-c", messageId: "read" });
  router.openNotification("rc-c", "reply");
  router.clearRoom(w.key, room.id);
  w.status.set("connected");
  router.resumeReply();
  expect(router.has("rc-c")).toBe(false);
  expect(events).toHaveLength(1);
  w.status.set("connecting");
  router.remember({ ...target, workspaceKey: w.key, id: "rc-offline", messageId: "off" });
  router.openNotification("rc-offline", "reply");
  w.cachedOffline.set(true);
  router.resumeReply();
  expect(router.has("rc-offline")).toBe(false);
  expect(events).toHaveLength(1);
  w.close();
});

test("bug audit regressions: mid-edit room switch, concurrent thread reads, E2EE sync/reset, and avatar/name signals", async () => {
  const roomB: Room = { ...room, id: "random", name: "Random" };
  const encRoom: Room = {
    ...room,
    id: "vault",
    name: "Vault",
    encrypted: true,
    e2eKeyId: "k1",
    e2eKey: "wrapped-k1",
    suggestedE2EKey: "suggested-k1",
    oldRoomKeys: [{ e2eKeyId: "k0", E2EKey: "old-k0" }],
  };

  const w = workspace({ ...room, unreadThreads: ["t1", "t2"] });
  w.rooms.set([{ ...room, unreadThreads: ["t1", "t2"] }, roomB, encRoom]);
  w.items.set([{ ...root, id: "m1", text: "Existing message", uid: "me" }]);

  // 1. Mid-edit room switch preserves Room A's unsent draft and quote without clobbering.
  w.draft.set(messageDocument("Unsent draft"));
  w.quote({ ...root, id: "q1", text: "Quoted text" });
  w.edit({ ...root, id: "m1", text: "Existing message", uid: "me" });
  expect(w.editing()?.id).toBe("m1");
  w.select(roomB.id);
  w.select(room.id);
  expect(w.outgoing()).toBe("Unsent draft");
  expect(w.quoting()?.id).toBe("q1");

  // 2. Two local concurrent markThreadRead calls against the same snapshot both clear cleanly.
  const resolvers: (() => void)[] = [];
  w.client.readThread = () => new Promise<void>((resolve) => resolvers.push(resolve));
  const p1 = w.markThreadRead("t1");
  const p2 = w.markThreadRead("t2");
  for (const r of resolvers) {
    r();
  }

  await Promise.all([p1, p2]);
  expect(w.room()?.unreadThreads).toEqual([]);

  // 3. Transient syncE2EState failure stays locked (never flips to uninitialized), and resetE2E strips stale room keys.
  w.client.fetchE2EKeys = async () => {
    throw new RequestError(0, "error.network");
  };

  expect(await w.syncE2EState()).toBe(false);
  expect(w.e2e.state()).toBe("locked");

  w.client.resetOwnE2EKey = async () => {};
  w.client.rooms = async () => w.rooms();
  await w.resetE2E();
  const afterReset = w.roomById().get("vault");
  expect(afterReset?.e2eKey).toBe(undefined);
  expect(afterReset?.suggestedE2EKey).toBe(undefined);
  expect(afterReset?.oldRoomKeys).toBe(undefined);

  // 4. Invalidating a previously-empty avatar refreshes the same reactive signal in place.
  let avatarReply = "";
  w.client.avatarFor = async () => avatarReply;
  expect(w.avatarOf("bob")).toBe("");
  await new Promise((r) => setTimeout(r, 10));
  expect(w.avatarOf("bob")).toBe("");
  avatarReply = "data:image/png;base64,AA==";
  w.invalidateAvatar("bob");
  await new Promise((r) => setTimeout(r, 10));
  expect(w.avatarOf("bob")).toBe("data:image/png;base64,AA==");

  // 5. recordName resetting display name back to username clears knownNames and updates displayNameOf.
  w.recordName("u-bob", "Bob Ross", "bob");
  expect(w.displayNameOf("bob")).toBe("Bob Ross");
  w.recordName("u-bob", "bob", "bob");
  expect(w.displayNameOf("bob")).toBe(undefined);

  // 6. Per-room staged attachments are preserved across room switches without leaking across rooms.
  w.select(room.id);
  const f1 = new File(["hello"], "report.txt", { type: "text/plain" });
  w.stageFile(f1);
  expect(w.file()?.name).toBe("report.txt");
  w.select(roomB.id);
  expect(w.file()).toBe(null);
  w.select(room.id);
  expect(w.file()?.name).toBe("report.txt");

  // 7. Disjoint historical jump replaces timeline window cleanly instead of concatenating a gapped island.
  w.items.set([
    { ...root, id: "latest-1", time: 5000, updated: 5000, text: "Latest 1" },
    { ...root, id: "latest-2", time: 6000, updated: 6000, text: "Latest 2" },
  ]);
  w.client.getMessage = async () => ({
    ...root,
    id: "old-mid",
    time: 1000,
    updated: 1000,
    text: "Old target",
  });
  w.client.historyAround = async () => [
    { ...root, id: "old-1", time: 900, updated: 900, text: "Old 1" },
    { ...root, id: "old-mid", time: 1000, updated: 1000, text: "Old target" },
    { ...root, id: "old-2", time: 1100, updated: 1100, text: "Old 2" },
  ];
  expect(await w.loadMessageContext("old-mid")).toBe(true);
  expect(w.historicalJump()).toBe(true);
  expect(w.items().map((m) => m.id)).toEqual(["old-1", "old-mid", "old-2"]);
  expect(w.previous()).toBe("900");

  // 8. schedulesEqual ignores unused times on closed days and scheduleStatus accepts 24:00 finish.
  const schedA = {
    id: "bh-1",
    name: "Default",
    active: true,
    timezone: "UTC",
    departments: "",
    days: weekdays.map((day) => ({
      day,
      open: day === "Monday",
      start: "00:00",
      finish: "24:00",
    })),
  };
  const schedB = {
    ...schedA,
    days: schedA.days.map((d) => (d.open ? d : { ...d, start: "09:00", finish: "17:00" })),
  };
  expect(schedulesEqual(schedA, schedB)).toBe(true);
  expect(scheduleStatus(schedA, new Date("2025-01-06T23:59:00Z"))).toBe(true);

  w.close();
});
