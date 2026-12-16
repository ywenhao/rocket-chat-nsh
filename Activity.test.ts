import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { activityText, decodeActivity, RoomActivity } from "./src/activity";
import { messageFiles, safeFileName } from "./src/images";
import { formatNotification, shouldNotify } from "./src/notifications";
import {
  decodeMessage,
  decodeNotification,
  LiveConnection,
  messageQuotes,
  quoteLink,
  stripLeadingQuote,
  type IncomingNotification,
  type Message,
  type Room,
} from "./src/protocol";
import { parseSessions } from "./src/sessions";

test("subscribes after DDP login, isolates room events and sends only activity snapshots", () => {
  const frames: { msg: string; id: string; name?: string; method?: string; params?: unknown[] }[] = [];
  const received: unknown[] = [];
  const socket = {
    readyState: 1,
    onmessage: (_event: { data: string }) => {},
    send: (data: string) => frames.push(JSON.parse(data)),
    close: () => {},
  };
  const incoming = (frame: object) => socket.onmessage({ data: JSON.stringify(frame) });
  const activity = (rid: string) =>
    incoming({
      msg: "changed",
      collection: "stream-notify-room",
      fields: { eventName: rid + "/user-activity", args: ["Amy", ["user-typing"], {}] },
    });
  const original = WebSocket;
  let live: LiveConnection | undefined;
  try {
    Reflect.set(globalThis, "WebSocket", function () {
      return socket;
    });
    live = new LiveConnection("https://chat.example.org", "me", "fixture-only", {
      activity: (args) => received.push(args),
      status: () => {},
      presence: () => {},
      authenticated: () => {},
      message: () => {},
      ready: () => {},
      refreshRooms: () => {},
    });
    live.select("dm");
    live.publishActivity("dm", "Bob", ["user-typing"]);
    activity("dm");
    expect(frames).toHaveLength(0);
    incoming({ msg: "result", id: "login", result: { id: "me" } });
    const sub = frames.find((f) => f.name === "stream-notify-room")!;
    expect(sub.params).toEqual(["dm/user-activity", { useCollection: false, args: [] }]);
    live.select("group");
    expect(frames.some((f) => f.msg === "unsub" && f.id === sub.id)).toBe(true);
    activity("dm");
    activity("group");
    live.publishActivity("group", "Bob", ["user-uploading"]);
    live.publishActivity("group", "Bob", []);
    live.select("");
    activity("group");
    expect(received).toEqual([["Amy", ["user-typing"], {}]]);
    expect(frames.filter((f) => f.method === "stream-notify-room").map((f) => f.params)).toEqual([
      ["group/user-activity", "Bob", ["user-uploading"], {}],
      ["group/user-activity", "Bob", [], {}],
    ]);
  } finally {
    live?.stop();
    Reflect.set(globalThis, "WebSocket", original);
  }
});

test("ignores activity echoes, thread events and malformed frames", () => {
  for (const args of [
    ["Alice", ["user-typing"], {}],
    ["Bob", ["user-typing"], { tmid: "thread" }],
    [" ", ["user-uploading"]],
    ["Bob", true],
    ["Bob", [null]],
    null,
  ])
    expect(decodeActivity(args, "Alice")).toBe(undefined);
  expect(decodeActivity(["Bob", ["user-playing", "user-typing", "user-uploading"]], "Alice")).toEqual({
    name: "Bob",
    action: "uploading",
  });
});

test("groups each participant once, replaces snapshots and localizes a busy room", () => {
  const room = new RoomActivity(() => {});
  const receive = (name: string, ...actions: string[]) => room.receive([name, actions, {}], "me");
  try {
    setLocale("zh-CN");
    receive("小林", "user-typing");
    expect(activityText(room.participants())).toBe("小林 正在输入");
    receive("小林", "user-typing", "user-uploading");
    receive("周", "user-typing");
    receive("杨", "user-typing");
    receive("周", "user-typing");
    expect(activityText(room.participants())).toBe("小林 正在上传，周和杨 正在输入");
    receive("周");
    receive("杨");
    receive("小林");
    expect(activityText(room.participants())).toBe("");
    setLocale("en");
    for (const name of ["A", "B", "C", "D", "E"]) receive(name, "user-typing");
    expect(activityText(room.participants())).toBe("A, B, C, D and E are typing");
    receive("F", "user-typing");
    receive("G", "user-recording", "user-uploading");
    receive("H", "user-playing");
    expect(activityText(room.participants())).toBe(
      "G is recording, A, B, C, D and 2 others are typing, H is playing",
    );
    room.leave();
    expect(room.participants()).toEqual([]);
  } finally {
    room.close();
    setLocale(null);
  }
});

test("cancels short edits and finishes background uploads only in their original room", async () => {
  const frames: [string, string[]][] = [];
  const room = new RoomActivity((rid, actions) => frames.push([rid, actions]));
  try {
    room.typing("one");
    room.leave();
    room.startUpload("one");
    room.leave();
    room.typing("two");
    room.typing("two");
    await new Promise((resolve) => setTimeout(resolve, 550));
    room.finishUpload("one");
    room.stopTyping();
    room.startUpload("two");
    room.close();
    room.finishUpload("two");
    expect(frames).toEqual([
      ["one", ["user-uploading"]],
      ["two", ["user-typing"]],
      ["one", []],
      ["two", []],
      ["two", ["user-uploading"]],
      ["two", []],
    ]);
  } finally {
    room.close();
  }
});

test("routes DDP notifications, avatar invalidations and thread replies separately from the main timeline", () => {
  const frames: { msg: string; id: string; name?: string; params?: unknown[] }[] = [];
  const notifications: IncomingNotification[] = [];
  const avatars: string[] = [];
  const mainMessages: Message[] = [];
  const threadMessages: Message[] = [];
  const socket = {
    readyState: 1,
    onmessage: (_event: { data: string }) => {},
    send: (data: string) => frames.push(JSON.parse(data)),
    close: () => {},
  };
  const incoming = (frame: object) => socket.onmessage({ data: JSON.stringify(frame) });
  const original = WebSocket;
  let live: LiveConnection | undefined;
  try {
    Reflect.set(globalThis, "WebSocket", function () {
      return socket;
    });
    live = new LiveConnection("https://chat.example.org", "me", "fixture-only", {
      activity: () => {},
      status: () => {},
      presence: () => {},
      authenticated: () => {},
      message: (m) => mainMessages.push(m),
      threadMessage: (m) => threadMessages.push(m),
      notification: (item) => notifications.push(item),
      avatarUpdated: (username) => avatars.push(username),
      ready: () => {},
      refreshRooms: () => {},
    });
    live.select("room1");
    incoming({ msg: "result", id: "login", result: { id: "me" } });
    expect(
      frames.some(
        (f) => f.msg === "sub" && f.name === "stream-notify-user" && f.params?.[0] === "me/notification",
      ),
    ).toBe(true);
    expect(
      frames.some(
        (f) => f.msg === "sub" && f.name === "stream-notify-logged" && f.params?.[0] === "updateAvatar",
      ),
    ).toBe(true);
    incoming({
      msg: "changed",
      collection: "stream-notify-user",
      fields: {
        eventName: "me/notification",
        args: [
          {
            title: "#general",
            text: "Hello from Alice",
            payload: {
              _id: "n1",
              rid: "room2",
              tmid: "root1",
              sender: { _id: "u2", username: "alice", name: "Alice" },
            },
          },
        ],
      },
    });
    incoming({
      msg: "changed",
      collection: "stream-notify-user",
      fields: {
        eventName: "me/notification",
        args: [
          {
            title: "Secret",
            text: "CIPHERTEXT",
            payload: {
              _id: "n2",
              rid: "room2",
              sender: { _id: "u2", username: "alice" },
              message: { t: "e2e", msg: "CIPHERTEXT" },
            },
          },
        ],
      },
    });
    incoming({
      msg: "changed",
      collection: "stream-notify-logged",
      fields: { eventName: "updateAvatar", args: [{ username: "alice" }] },
    });
    // Normal message -> main timeline only
    incoming({
      msg: "changed",
      collection: "stream-room-messages",
      fields: { eventName: "room1", args: [{ _id: "m1", rid: "room1", msg: "Plain", ts: 100 }] },
    });
    // Thread-only reply -> thread stream only, never main timeline
    incoming({
      msg: "changed",
      collection: "stream-room-messages",
      fields: {
        eventName: "room1",
        args: [{ _id: "r1", rid: "room1", tmid: "m1", msg: "Thread only", ts: 200 }],
      },
    });
    // Thread reply with tshow -> both thread stream and main timeline
    incoming({
      msg: "changed",
      collection: "stream-room-messages",
      fields: {
        eventName: "room1",
        args: [{ _id: "r2", rid: "room1", tmid: "m1", tshow: true, msg: "Broadcast", ts: 300 }],
      },
    });
    expect(notifications).toEqual([
      {
        id: "n1",
        rid: "room2",
        tmid: "root1",
        title: "#general",
        body: "Hello from Alice",
        senderId: "u2",
        senderName: "Alice",
        encrypted: false,
      },
      {
        id: "n2",
        rid: "room2",
        tmid: undefined,
        title: "Secret",
        body: "",
        senderId: "u2",
        senderName: "alice",
        encrypted: true,
      },
    ]);
    expect(avatars).toEqual(["alice"]);
    expect(mainMessages.map((m) => m.id)).toEqual(["m1", "r2"]);
    expect(threadMessages.map((m) => m.id)).toEqual(["r1", "r2"]);
  } finally {
    live?.stop();
    Reflect.set(globalThis, "WebSocket", original);
  }
});

test("enforces notification suppression rules and hides encrypted or disabled previews", () => {
  const baseFilter = {
    enabled: true,
    presence: "online" as const,
    inForeground: true,
    activeWorkspaceKey: "ws1",
    activeRoomId: "r1",
    adding: false,
    settingsOpen: false,
    workspaceKey: "ws1",
    rid: "r1",
  };
  expect(shouldNotify(baseFilter)).toBe(false);
  expect(shouldNotify({ ...baseFilter, enabled: false, rid: "r2" })).toBe(false);
  expect(shouldNotify({ ...baseFilter, presence: "busy", rid: "r2" })).toBe(false);
  expect(shouldNotify({ ...baseFilter, rid: "r2" })).toBe(true);
  expect(shouldNotify({ ...baseFilter, inForeground: false })).toBe(true);
  expect(shouldNotify({ ...baseFilter, settingsOpen: true })).toBe(true);
  expect(shouldNotify({ ...baseFilter, workspaceKey: "ws2" })).toBe(true);
  expect(decodeNotification(null)).toBe(undefined);
  expect(decodeNotification({ payload: {} })).toBe(undefined);

  try {
    setLocale("zh-CN");
    const plain: IncomingNotification = {
      id: "1",
      rid: "r1",
      title: "#Lobby",
      body: "Visible body",
      senderId: "u2",
      senderName: "Alice",
      encrypted: false,
    };
    expect(formatNotification(plain, "chat.example.org", true)).toEqual({
      title: "#Lobby",
      body: "Visible body",
    });
    expect(formatNotification(plain, "chat.example.org", false)).toEqual({
      title: "#Lobby",
      body: "你收到了一条新消息",
    });
    const secret: IncomingNotification = { ...plain, body: "SECRET", encrypted: true };
    expect(formatNotification(secret, "chat.example.org", true).body).toBe("[加密消息]");
    expect(formatNotification(secret, "chat.example.org", false).body).toBe("你收到了一条新消息");
  } finally {
    setLocale(null);
  }
});

test("parses saved sessions, downloadable files and message quotes safely", () => {
  const parsed = parseSessions(
    JSON.stringify({
      version: 1,
      active: "https://chat.example.org/tenant|u1",
      sessions: [
        { base: "https://chat.example.org/tenant/", uid: "u1", token: "tok1", username: "a", roomId: "r1" },
        { base: "https://chat.example.org/tenant", uid: "u1", token: "dup" },
        { base: "http://evil.example.org", uid: "u2", token: "bad" },
        { base: "https://chat.example.org", uid: "", token: "missing" },
      ],
    }),
  );
  expect(parsed).toEqual({
    active: "https://chat.example.org/tenant|u1",
    sessions: [
      {
        base: "https://chat.example.org/tenant",
        uid: "u1",
        token: "tok1",
        username: "a",
        name: "",
        roomId: "r1",
      },
    ],
  });

  expect(safeFileName("../../etc/passwd")).toBe("passwd");
  expect(safeFileName("report\u0000:final?.pdf")).toBe("report_final_.pdf");
  expect(safeFileName("   ")).toBe("attachment");

  const files = messageFiles({ _id: "f1", name: "spec.pdf", type: "application/pdf", size: 2048 }, [
    { type: "file", title: "spec.pdf", title_link: "/file-upload/f1/spec.pdf", description: "Design" },
    { type: "file", title: "pic.png", image_url: "/file-upload/f2/pic.png", image_type: "image/png" },
  ]);
  expect(files).toEqual([
    {
      url: "/file-upload/f1/spec.pdf",
      title: "spec.pdf",
      description: "Design",
      type: "application/pdf",
      size: 2048,
    },
  ]);

  const room: Room = {
    id: "r1",
    name: "Lobby",
    slug: "general",
    section: "channels",
    private: false,
    roles: [],
    exportable: true,
    encrypted: false,
    readonly: false,
    topic: "",
    announcement: "",
    favorite: false,
    unread: 0,
    alert: false,
  };
  const link = quoteLink("https://chat.example.org/tenant", room, "m1");
  expect(link).toBe("https://chat.example.org/tenant/channel/general?msg=m1");
  const quoted = decodeMessage({
    _id: "m2",
    rid: "r1",
    msg: `[ ](${link}) Agreed!`,
    ts: 200,
    attachments: [{ author_name: "Bob", message_link: link, text: "Original note" }],
  });
  expect(messageQuotes(quoted)).toEqual([{ id: "m1", author: "Bob", text: "Original note" }]);
  expect(stripLeadingQuote(quoted.text)).toBe("Agreed!");
});
