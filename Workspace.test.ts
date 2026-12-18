import { expect, test } from "nsh/test";
import { Client, RequestError, type Message, type Room } from "./src/protocol";
import { messageDocument } from "./src/richText";
import { Workspace } from "./src/workspace";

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
  expect(w.peerPresenceByUsername("bob")).toEqual({ status: "online", statusText: "Available" });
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

test("failed context and date jumps leave the initial history load intact", async () => {
  const w = workspace();
  w.client.history = async () => ({ messages: [root], previous: "older", checkpoint: root.updated });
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
  const item = { id: "queued", rid: room.id, text: "retry", status: "failed" as const, createdAt: 500 };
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
    if (uploads.length === 2) throw new RequestError(0, "error.network");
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
  w.client.history = async () => ({ messages: [secret], previous: "", checkpoint: secret.updated });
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
