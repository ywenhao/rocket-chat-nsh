import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { parsePlacement } from "../src/desktop";
import { parseLogHistory } from "../src/logger";
import { inviteLink } from "../src/protocol";
import { setLocale } from "nsh/i18n";
import { activityText, decodeActivity, RoomActivity } from "../src/activity";
import {
  buildWorkspaceCache,
  parseWorkspaceCache,
  serializeWorkspaceCache,
} from "../src/cache";
import { IdleTracker, parseAutoAwayMinutes, type IdleWorkspace } from "../src/idle";
import { allowedUploadType, messageFiles, safeFileName } from "../src/images";
import { formatNotification, shouldNotify } from "../src/notifications";
import {
  canDeleteMessage,
  canEditMessage,
  canPinMessage,
  canPostInRoom,
  canStarMessage,
  copyableMessageText,
  type WorkspacePermissions,
} from "../src/permissions";
import {
  catchupNotification,
  decodeLoggedUserStatus,
  decodeMessage,
  decodeNotification,
  decodeUserMentions,
  LiveConnection,
  messageQuotes,
  quoteLink,
  roomIndex,
  stripLeadingQuote,
  workspaceURL,
  type Identity,
  type IncomingNotification,
  type Message,
  type Presence,
  type Room,
} from "../src/protocol";
import {
  customEmojiUrl,
  decodeReactions,
  formatReactionTooltip,
  reactionGlyph,
  reactionList,
  releaseEmojiPickerCache,
  searchPickerEmojis,
  shortnameToUnicode,
  toggleReactionMap,
} from "../src/reactions";
import { parseSessions } from "../src/sessions";
import { extractDeepLinkFromArgs, parseDeepLink } from "../src/deeplink";
import {
  beginDownload,
  cancelDownload,
  canRetryDownload,
  clearDownloadHistory,
  downloadItems,
  failDownload,
  filterDownloads,
  finishDownload,
  flushDownloadHistory,
  retryDownload,
} from "../src/downloads";
import {
  decryptE2EContent,
  decryptPrivateKeyJwk,
  encryptE2EContent,
  encryptPrivateKeyJwk,
  generateRecoveryPassphrase,
  generateRoomSessionKey,
  generateUserKeyPair,
  unwrapRoomKey,
  WorkspaceE2E,
  wrapRoomKeyForPublicKey,
} from "../src/e2e";
import {
  clearLogs,
  filterLogs,
  formatLogsText,
  logEntries,
  logEvent,
  sanitizeLogText,
} from "../src/logger";
import {
  isAudioAttachment,
  isMarkdownFile,
  isPreviewableDocument,
  isVideoAttachment,
} from "../src/MediaAttachment";
import { validDevice } from "../src/devices";
import { selectable } from "../src/export";
import {
  displayMessage,
  documentHasTasks,
  trimDisplayCache,
  messageDocument,
  messageSource,
  taskUpdate,
} from "../src/richText";
import { pickerKind } from "../src/screen";
import { formatSystemMessage } from "../src/systemMessages";
import { compareSemver, evaluateServerCompatibility } from "../src/updater";

test("subscribes after DDP login, isolates room events and sends only activity snapshots", () => {
  const frames: {
    msg: string;
    id: string;
    name?: string;
    method?: string;
    params?: unknown[];
  }[] = [];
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
    expect(
      frames.filter((f) => f.method === "stream-notify-room").map((f) => f.params),
    ).toEqual([
      ["group/user-activity", "Bob", ["user-uploading"], {}],
      ["group/user-activity", "Bob", [], {}],
    ]);
  } finally {
    live?.stop();
    Reflect.set(globalThis, "WebSocket", original);
  }
});

test("releases pending DDP searches on abort and disconnect and ignores late responses", async () => {
  const sent: { id: string; method?: string }[] = [];
  const socket = {
    readyState: 1,
    onmessage: (_event: { data: string }) => {},
    send: (data: string) => sent.push(JSON.parse(data)),
    close: () => {},
  };

  const result = (id: string, value: unknown) =>
    socket.onmessage({ data: JSON.stringify({ msg: "result", id, result: value }) });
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
      message: () => {},
      ready: () => {},
      refreshRooms: () => {},
    });

    result("login", { id: "me" });
    const cancel = new AbortController();
    const pending = live.messageSearchProvider(cancel.signal);
    const old = sent.at(-1)!.id;
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ key: "error.network" });
    const active = new AbortController();
    const next = live.messageSearchProvider(active.signal);
    result(old, { settings: { GlobalSearchEnabled: true } });
    result(sent.at(-1)!.id, { settings: { GlobalSearchEnabled: "true", PageSize: -1 } });
    expect(await next).toEqual({ global: false, pageSize: 10 });
    const room = live.searchMessages("general", "word", 10, false, active.signal);
    live.stop();
    await expect(room).rejects.toMatchObject({ key: "error.network" });
    expect(Reflect.get(live, "searchRequests").size).toBe(0);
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
  ]) {
    expect(decodeActivity(args, "Alice")).toBe(undefined);
  }

  expect(
    decodeActivity(["Bob", ["user-playing", "user-typing", "user-uploading"]], "Alice"),
  ).toEqual({
    name: "Bob",
    action: "uploading",
  });
});

test("groups each participant once, replaces snapshots and localizes a busy room", () => {
  const room = new RoomActivity(() => {});
  const receive = (name: string, ...actions: string[]) =>
    room.receive([name, actions, {}], "me");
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
    for (const name of ["A", "B", "C", "D", "E"]) {
      receive(name, "user-typing");
    }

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
        (f) =>
          f.msg === "sub" &&
          f.name === "stream-notify-user" &&
          f.params?.[0] === "me/notification",
      ),
    ).toBe(true);
    expect(
      frames.some(
        (f) =>
          f.msg === "sub" &&
          f.name === "stream-notify-logged" &&
          f.params?.[0] === "updateAvatar",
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
      fields: {
        eventName: "room1",
        args: [{ _id: "m1", rid: "room1", msg: "Plain", ts: 100 }],
      },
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
    expect(formatNotification(secret, "chat.example.org", false).body).toBe(
      "你收到了一条新消息",
    );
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
        {
          base: "https://chat.example.org/tenant/",
          uid: "u1",
          token: "tok1",
          username: "a",
          roomId: "r1",
        },

        { base: "https://chat.example.org/tenant", uid: "u1", token: "dup" },
        { base: "ftp://evil.example.org", uid: "u2", token: "bad" },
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

  const files = messageFiles(
    { _id: "f1", name: "spec.pdf", type: "application/pdf", size: 2048 },
    [
      {
        type: "file",
        title: "spec.pdf",
        title_link: "/file-upload/f1/spec.pdf",
        description: "Design",
      },

      {
        type: "file",
        title: "pic.png",
        image_url: "/file-upload/f2/pic.png",
        image_type: "image/png",
      },
    ],
  );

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

  expect(
    stripLeadingQuote(
      "[ ](https://chat/channel/A?msg=1) [ ](https://chat/channel/A?msg=2) Agreed!",
    ),
  ).toBe("Agreed!");
});

test("decodes, toggles and renders emoji reactions cleanly", () => {
  expect(decodeReactions(null)).toBe(undefined);

  expect(decodeReactions({ ":thumbsup:": { usernames: ["alice", "alice", "", 42] } })).toEqual({
    ":thumbsup:": { usernames: ["alice"] },
  });

  expect(reactionGlyph(":thumbsup:")).toBe("👍");
  expect(reactionGlyph(":custom_emoji:")).toBe(":custom_emoji:");

  const added = toggleReactionMap(undefined, ":heart:", "alice");
  expect(added.shouldReact).toBe(true);
  expect(added.next).toEqual({ ":heart:": { usernames: ["alice"] } });

  const items = reactionList(added.next, "alice");
  expect(items).toEqual([
    { emoji: ":heart:", glyph: "❤️", usernames: ["alice"], count: 1, reacted: true },
  ]);

  const removed = toggleReactionMap(added.next, ":heart:", "alice");
  expect(removed.shouldReact).toBe(false);
  expect(removed.next).toBe(undefined);
});

test("enforces edit, delete, pin, star permissions, time limits and copy fallback", () => {
  const me: Identity = {
    id: "u1",
    name: "Alice",
    roles: ["user"],
    profile: { name: "Alice", username: "alice", nickname: "", email: "", bio: "" },
    presence: "online",
    statusText: "",
  };

  const room: Room = {
    id: "r1",
    name: "general",
    section: "channels",
    topic: "",
    announcement: "",
    private: false,
    encrypted: false,
    readonly: false,
    favorite: false,
    unread: 0,
    roles: [],
  };

  const perms: WorkspacePermissions = {
    mail: ["admin"],
    pdf: ["admin"],
    edit: ["admin", "moderator"],
    delete: ["admin", "moderator"],
    deleteOwn: ["user"],
    forceDelete: ["admin"],
    bypassTimeLimit: ["bot"],
    pin: ["owner", "moderator", "admin"],
    postReadonly: ["owner", "admin"],
  };

  const now = 1_000_000;
  const freshMine: Message = {
    id: "m1",
    rid: "r1",
    uid: "u1",
    author: "Alice",
    text: "hi",
    time: now - 60_000,
    updated: now,
  };

  const oldMine: Message = { ...freshMine, id: "m2", time: now - 10 * 60_000 };
  const otherMsg: Message = { ...freshMine, id: "m3", uid: "u2", author: "Bob" };

  // Within vs past 5 minute edit/delete limit
  const policy = {
    Message_AllowEditing: true,
    Message_AllowEditing_BlockEditInMinutes: 5,
    Message_AllowDeleting: true,
    Message_AllowDeleting_BlockDeleteInMinutes: 5,
    Message_AllowPinning: true,
    Message_AllowStarring: true,
  };

  expect(canEditMessage(me, room, freshMine, policy, perms, now)).toBe(true);
  const deadline = freshMine.time + 5 * 60_000;
  expect(canEditMessage(me, room, freshMine, policy, perms, deadline - 1)).toBe(true);
  expect(canEditMessage(me, room, freshMine, policy, perms, deadline)).toBe(false);
  expect(canEditMessage(me, room, freshMine, policy, perms, deadline + 1)).toBe(false);
  expect(canDeleteMessage(me, room, freshMine, policy, perms, deadline - 1)).toBe(true);
  expect(canDeleteMessage(me, room, freshMine, policy, perms, deadline)).toBe(true);
  expect(canDeleteMessage(me, room, freshMine, policy, perms, deadline + 30_000)).toBe(false);
  expect(canEditMessage(me, room, oldMine, policy, perms, now)).toBe(false);
  expect(canEditMessage(me, room, otherMsg, policy, perms, now)).toBe(false);
  expect(canDeleteMessage(me, room, freshMine, policy, perms, now)).toBe(true);
  expect(canDeleteMessage(me, room, oldMine, policy, perms, now)).toBe(false);
  expect(canPinMessage(me, room, freshMine, policy, perms)).toBe(false);
  expect(canStarMessage(room, freshMine, policy)).toBe(true);

  // Admin can edit/delete other messages, force-delete past time limit, pin, and post in readonly
  const admin: Identity = { ...me, roles: ["admin"] };
  const roRoom: Room = { ...room, readonly: true };
  expect(canPostInRoom(me, roRoom, perms)).toBe(false);
  expect(canPostInRoom(admin, roRoom, perms)).toBe(true);
  expect(canEditMessage(admin, roRoom, otherMsg, policy, perms, now)).toBe(true);

  expect(
    canEditMessage(admin, { ...room, federated: true }, otherMsg, policy, perms, now),
  ).toBe(false);

  expect(
    canDeleteMessage(admin, { ...room, federated: true }, otherMsg, policy, perms, now),
  ).toBe(false);

  expect(
    canDeleteMessage(admin, { ...room, livechat: true }, otherMsg, policy, perms, now),
  ).toBe(false);
  expect(canDeleteMessage(admin, roRoom, oldMine, policy, perms, now)).toBe(true);
  expect(canPinMessage(admin, room, otherMsg, policy, perms)).toBe(true);

  // Copy fallback: description -> title -> attachment filename; empty for encrypted/system
  expect(
    copyableMessageText(
      {
        ...freshMine,
        text: "",
        attachments: [{ description: "Caption text", title: "file.pdf" }],
      },

      "",
    ),
  ).toBe("Caption text");

  expect(
    copyableMessageText(
      { ...freshMine, text: "", attachments: [{ title: "diagram.png" }] },
      "",
    ),
  ).toBe("diagram.png");

  expect(
    copyableMessageText(
      { ...freshMine, text: "", placeholder: "message.encrypted" },
      "[加密消息]",
    ),
  ).toBe("");
});

test("builds, sanitizes and bounds offline workspace cache without storing encrypted rooms", () => {
  const plainRoom: Room = {
    id: "r1",
    name: "general",
    section: "channels",
    topic: "",
    announcement: "",
    private: false,
    encrypted: false,
    readonly: false,
    favorite: false,
    unread: 3,
    userMentions: 2,
    groupMentions: 1,
    hideUnreadStatus: true,
    hideMentionStatus: true,
    muted: true,
    lastMessageTime: 100,
  };

  const secretRoom: Room = { ...plainRoom, id: "r2", name: "vault", encrypted: true };
  const msgs: Message[] = [
    decodeMessage({
      _id: "m1",
      rid: "r1",
      u: { _id: "u1", name: "Alice" },
      msg: "cached hello @bob",
      ts: 100,
      mentions: [
        { _id: "u2", username: "bob", name: "Bob Li", type: "user" },
        { _id: "t1", username: "design", name: "Design team", type: "team" },
        { _id: "all", username: "all" },
        null,
      ],
    }),

    {
      id: "m2",
      rid: "r1",
      uid: "u1",
      author: "Alice",
      text: "",
      placeholder: "message.encrypted",
      time: 101,
      updated: 101,
    },
  ];

  const cache = buildWorkspaceCache([plainRoom, secretRoom], null, {
    id: "r1",
    encrypted: false,
    messages: msgs,
  });

  const encoded = serializeWorkspaceCache(cache);
  const restored = parseWorkspaceCache(encoded);
  expect(restored?.rooms.map((r) => r.id)).toEqual(["r1", "r2"]);
  expect(restored?.rooms[0]).toMatchObject(plainRoom);
  expect(restored?.messages.r1?.map((m) => m.id)).toEqual(["m1"]);
  expect(restored?.messages.r1?.[0].mentions).toEqual([
    { username: "bob", name: "Bob Li" },
    { username: "all" },
  ]);

  expect(restored?.messages.r2).toBe(undefined);
  expect(parseWorkspaceCache("{broken json")).toBe(null);
});

test("transitions online workspaces to away on idle while preserving manual busy/offline status", async () => {
  expect(parseAutoAwayMinutes("10")).toBe(10);
  expect(parseAutoAwayMinutes("999")).toBe(5);

  let now = 1_000_000;
  let onlineState: Presence = "online";
  let busyState: Presence = "busy";
  const calls: string[] = [];
  const ws1: IdleWorkspace = {
    key: "ws1",
    presence: () => onlineState,
    canSetStatus: () => true,
    changeStatus: async ({ status }) => {
      calls.push(`ws1:${status}`);
      onlineState = status;
      return true;
    },
  };

  const ws2: IdleWorkspace = {
    key: "ws2",
    presence: () => busyState,
    canSetStatus: () => true,
    changeStatus: async ({ status }) => {
      calls.push(`ws2:${status}`);
      busyState = status;
      return true;
    },
  };

  const tracker = new IdleTracker(
    () => [ws1, ws2],
    5,
    () => now,
  );

  now += 4 * 60_000;
  await tracker.check();
  expect(calls).toEqual([]);

  now += 2 * 60_000;
  await tracker.check();
  expect(calls).toEqual(["ws1:away"]);
  expect(onlineState).toBe("away");
  expect(busyState).toBe("busy");

  // Returning active restores ws1 back to online, leaves ws2 busy
  tracker.touch();
  await tracker.restoreAll();
  expect(onlineState).toBe("online");
  expect(busyState).toBe("busy");

  // Manual status change while auto-away stops auto-restore from overwriting it
  now += 6 * 60_000;
  await tracker.check();
  expect(onlineState).toBe("away");
  onlineState = "offline";
  tracker.noteManualStatus("ws1");
  tracker.touch();
  await tracker.restoreAll();
  expect(onlineState).toBe("offline");
});

test("routes DDP deletions and key requests only to the selected room and honors device-specific logout", () => {
  const deleted: string[] = [];
  const keyRequests: string[] = [];
  const statuses: string[] = [];
  const subscribed: string[] = [];
  const roleEvents: string[] = [];
  const socket = {
    readyState: 1,
    onmessage: (_event: { data: string }) => {},
    send: (data: string) => {
      const frame = JSON.parse(data);
      if (frame.msg === "sub") {
        subscribed.push(frame.params[0]);
      }
    },

    close: () => {},
  };

  const original = Reflect.get(globalThis, "WebSocket");
  Reflect.set(globalThis, "WebSocket", function FakeSocket() {
    return socket;
  });

  let live: LiveConnection | undefined;

  try {
    live = new LiveConnection("https://chat.example.org", "u1", "tok", {
      status: (status) => statuses.push(status),
      activity: () => {},
      presence: () => {},
      authenticated: () => {},
      message: () => {},
      roomKeyRequested: (rid) => keyRequests.push(rid),
      deletedMessage: (id) => deleted.push(id),
      deletedBatch: (event) => deleted.push(...(event.ids ?? [])),
      accessChanged: (scope, badgesOnly) =>
        roleEvents.push((scope ?? "global") + (badgesOnly ? ":badges" : "")),
      ready: () => {},
      refreshRooms: () => {},
    });

    socket.onmessage({ data: JSON.stringify({ msg: "connected", session: "current" }) });
    socket.onmessage({
      data: JSON.stringify({ msg: "result", id: "login", result: { id: "u1" } }),
    });

    live.select("r1", "current-key");
    expect(subscribed).toContain("u1/force_logout");
    expect(subscribed).toContain("r1/deleteMessageBulk");
    expect(subscribed).toContain("r1/e2e.keyRequest");
    socket.onmessage({
      data: JSON.stringify({
        msg: "changed",
        collection: "stream-notify-room",
        fields: { eventName: "r1/deleteMessage", args: [{ _id: "gone-1" }] },
      }),
    });

    const emit = (collection: string, eventName: string, arg: unknown) =>
      socket.onmessage({
        data: JSON.stringify({
          msg: "changed",
          collection,
          fields: { eventName, args: [arg] },
        }),
      });
    emit("stream-notify-room", "r1/e2e.keyRequest", "old-key");
    emit("stream-notify-room", "r2/e2e.keyRequest", "current-key");
    emit("stream-room-messages", "r1", { rid: "r2", _id: "foreign", t: "au" });
    expect(keyRequests).toEqual([]);
    emit("stream-notify-room", "r1/e2e.keyRequest", "current-key");
    emit("stream-room-messages", "r1", { rid: "r1", _id: "added", t: "au" });
    emit("stream-room-messages", "r1", { rid: "r1", _id: "joined", t: "uj" });
    emit("stream-notify-room", "r1/deleteMessageBulk", { rid: "r2", ids: ["wrong"] });
    emit("stream-notify-room", "r1/deleteMessageBulk", {
      rid: "r1",
      ids: ["gone-2", "gone-3", "gone-2"],
    });

    emit("stream-notify-logged", "roles-change", { scope: "r1", u: { _id: "peer" } });
    emit("stream-notify-logged", "roles-change", { scope: "r2", u: { _id: "peer" } });
    emit("stream-notify-logged", "roles-change", { scope: "r2", u: { _id: "u1" } });
    emit("stream-notify-logged", "permissions-changed", {});
    expect(roleEvents).toEqual(["r1:badges", "r2", "global"]);
    live.select("r2");
    emit("stream-notify-room", "r1/e2e.keyRequest", "current-key");
    emit("stream-room-messages", "r2", { rid: "r2", _id: "plain", t: "au" });
    expect(keyRequests).toEqual(["r1", "r1", "r1"]);
    expect(subscribed).not.toContain("r2/e2e.keyRequest");
    emit("stream-notify-room", "r1/deleteMessageBulk", { rid: "r1", ids: ["late"] });
    expect(deleted).toEqual(["gone-1", "gone-2", "gone-3"]);
    emit("stream-notify-user", "u1/force_logout", "another");
    emit("stream-notify-user", "u2/force_logout", "current");
    expect(statuses.at(-1)).toBe("connected");
    emit("stream-notify-user", "u1/force_logout", "current");
    expect(statuses.at(-1)).toBe("expired");
    live.reconnect();
    expect(statuses.at(-1)).toBe("expired");
  } finally {
    live?.stop();
    Reflect.set(globalThis, "WebSocket", original);
  }
});

test("performs Rocket.Chat 9.1 E2EE v2 and v1 key wrapping, message encryption and lock wipe", async () => {
  const passphrase = generateRecoveryPassphrase();
  const groups = passphrase.split("-");
  expect(groups).toHaveLength(6);
  expect(groups.every((g) => /^[A-HJ-NP-Z2-9]{5}$/.test(g))).toBe(true);

  // Rocket.Chat 9.1 writes v2 AES-GCM private keys.
  const pair = await generateUserKeyPair();
  const stored = await encryptPrivateKeyJwk("u1", pair.privateJwk, passphrase);
  expect(stored.salt).toMatch(/^v2:u1:[0-9a-f-]{36}$/);
  expect(stored.iterations).toBe(100_000);
  expect(Buffer.from(stored.iv, "base64")).toHaveLength(12);
  expect(stored.ciphertext.length).toBeGreaterThan(64);
  const unwrapped = await decryptPrivateKeyJwk("u1", JSON.stringify(stored), passphrase);
  expect(unwrapped.n).toBe(pair.privateJwk.n);

  // Wrong passphrase fails decryption
  let wrongFailed = false;
  try {
    await decryptPrivateKeyJwk("u1", JSON.stringify(stored), "wrong-passphrase");
  } catch {
    wrongFailed = true;
  }

  expect(wrongFailed).toBe(true);

  // Independent v2 envelope and PBKDF2 iteration bound.
  const enc = new TextEncoder();
  const v2Salt = "v2:u1:abcdef0123456789";
  const v2Base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, [
    "deriveBits",
  ]);

  const v2Bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(v2Salt), iterations: 100_000, hash: "SHA-256" },
    v2Base,
    256,
  );

  const v2Key = await crypto.subtle.importKey(
    "raw",
    v2Bits,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );

  const v2Iv = crypto.getRandomValues(new Uint8Array(12));
  const v2Cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: v2Iv },
    v2Key,
    enc.encode(JSON.stringify(pair.privateJwk)),
  );

  const storedV2 = JSON.stringify({
    ciphertext: Buffer.from(v2Cipher).toString("base64"),
    iv: Buffer.from(v2Iv).toString("base64"),
    salt: v2Salt,
    iterations: 100_000,
  });

  const unwrappedV2 = await decryptPrivateKeyJwk("u1", storedV2, passphrase);
  expect(unwrappedV2.n).toBe(pair.privateJwk.n);

  let dosRejected = false;

  try {
    await decryptPrivateKeyJwk(
      "u1",
      JSON.stringify({
        ciphertext: Buffer.from(v2Cipher).toString("base64"),
        iv: Buffer.from(v2Iv).toString("base64"),
        salt: v2Salt,
        iterations: 10_000_000,
      }),

      passphrase,
    );
  } catch {
    dosRejected = true;
  }

  expect(dosRejected).toBe(true);

  // Explicit $binary PBKDF2(uid, 1000) + AES-256-CBC interop check
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveBits"],
  );

  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode("u1"), iterations: 1000, hash: "SHA-256" },
    baseKey,
    256,
  );

  const v1Key = await crypto.subtle.importKey(
    "raw",
    bits,
    { name: "AES-CBC", length: 256 },
    false,
    ["encrypt"],
  );

  const v1Iv = crypto.getRandomValues(new Uint8Array(16));
  const v1Cipher = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: v1Iv },
    v1Key,
    enc.encode(JSON.stringify(pair.privateJwk)),
  );

  const v1Combined = new Uint8Array(16 + v1Cipher.byteLength);
  v1Combined.set(v1Iv, 0);
  v1Combined.set(new Uint8Array(v1Cipher), 16);
  const storedV1 = JSON.stringify({ $binary: Buffer.from(v1Combined).toString("base64") });
  const unwrappedV1 = await decryptPrivateKeyJwk("u1", storedV1, passphrase);
  expect(unwrappedV1.n).toBe(pair.privateJwk.n);

  // A current room uses a UUID prefix and an A256GCM key.
  const room = await generateRoomSessionKey();

  expect(room.keyId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );

  expect(JSON.parse(room.jwkString).alg).toBe("A256GCM");
  const wrapped = await wrapRoomKeyForPublicKey(
    JSON.stringify(pair.publicJwk),
    room.keyId,
    room.jwkString,
  );

  expect(wrapped.length).toBe(36 + 344);
  const restored = await unwrapRoomKey(pair.privateKey, wrapped);
  expect(restored.keyId).toBe(room.keyId);
  expect(restored.key.algorithm.name).toBe("AES-GCM");

  const encrypted = await encryptE2EContent(restored.key, restored.keyId, "Top secret 中文 🔐");
  expect(encrypted.algorithm).toBe("rc.v2.aes-sha2");
  expect(encrypted.kid).toBe(room.keyId);
  expect(Buffer.from(encrypted.iv!, "base64")).toHaveLength(12);
  expect(encrypted.ciphertext).not.toContain("Top secret");

  const keyMap = new Map([[restored.keyId, restored.key]]);
  expect(await decryptE2EContent(keyMap, encrypted)).toBe("Top secret 中文 🔐");
  expect(await decryptE2EContent(keyMap, { ...encrypted, kid: "" })).toBe(null);
  expect(await decryptE2EContent(keyMap, { ...encrypted, kid: "other" })).toBe(null);

  // The official client also reads A128CBC room history by its own key ID.
  const cbc = await crypto.subtle.generateKey({ name: "AES-CBC", length: 128 }, true, [
    "encrypt",
    "decrypt",
  ]);

  const cbcId = "0123456789ab";
  const cbcWrapped = await wrapRoomKeyForPublicKey(
    JSON.stringify(pair.publicJwk),
    cbcId,
    JSON.stringify(await crypto.subtle.exportKey("jwk", cbc)),
  );

  const previous = await unwrapRoomKey(pair.privateKey, cbcWrapped);
  keyMap.set(previous.keyId, previous.key);
  const cbcEnvelope = await encryptE2EContent(previous.key, previous.keyId, "Existing room");
  expect(Buffer.from(cbcEnvelope.iv!, "base64")).toHaveLength(16);
  expect(await decryptE2EContent(keyMap, cbcEnvelope)).toBe("Existing room");
  const msgIv = crypto.getRandomValues(new Uint8Array(16));
  const msgCipher = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: msgIv },
    cbc,
    enc.encode(JSON.stringify({ msg: "Legacy v1 secret" })),
  );

  const msgCombined = new Uint8Array(16 + msgCipher.byteLength);
  msgCombined.set(msgIv, 0);
  msgCombined.set(new Uint8Array(msgCipher), 16);
  const v1Payload = cbcId + Buffer.from(msgCombined).toString("base64");
  expect(await decryptE2EContent(keyMap, v1Payload)).toBe("Legacy v1 secret");

  // WorkspaceE2E lifecycle: unlock -> import room key -> encrypt/decrypt -> lock wipes memory
  const mgr = new WorkspaceE2E("chat.example.org");
  expect(mgr.isReady()).toBe(false);
  await mgr.unlockWithKeys(
    "u1",
    JSON.stringify(pair.publicJwk),
    JSON.stringify(stored),
    passphrase,
  );

  expect(mgr.isReady()).toBe(true);
  expect(await mgr.importRoomKey("secret-room", wrapped, [{ E2EKey: cbcWrapped }])).toBe(true);
  expect(await mgr.decryptForRoom("secret-room", v1Payload)).toBe("Legacy v1 secret");
  const damaged = Buffer.from(encrypted.ciphertext, "base64");
  damaged[damaged.length - 1] ^= 1;

  expect(
    await mgr.openMessage(
      "secret-room",
      { ...encrypted, ciphertext: damaged.toString("base64") },
      "https://chat.example.org",
    ),
  ).toBe(null);
  const cipher = await mgr.encryptForRoom("secret-room", "Hello E2EE");
  expect(cipher?.algorithm).toBe("rc.v2.aes-sha2");
  expect(await mgr.decryptForRoom("secret-room", cipher!)).toBe("Hello E2EE");
  mgr.lock();
  expect(mgr.isReady()).toBe(false);
  expect(mgr.hasRoomKey("secret-room")).toBe(false);
  expect(await mgr.decryptForRoom("secret-room", cipher!)).toBe(null);
});

test("parses rocketchat:// and go.rocket.chat deep links and rejects unsafe targets", () => {
  expect(
    parseDeepLink(
      "rocketchat://room?host=chat.example.org/tenant&rid=r1&path=channel/general&msg=m9",
    ),
  ).toEqual({
    kind: "room",
    action: "room",
    base: "https://chat.example.org/tenant",
    rid: "r1",
    roomPath: "channel/general",
    msgId: "m9",
    rawUrl: "rocketchat://room?host=chat.example.org/tenant&rid=r1&path=channel/general&msg=m9",
  });

  expect(parseDeepLink("https://go.rocket.chat/auth?host=https://chat.example.org")).toEqual({
    kind: "auth",
    action: "auth",
    base: "https://chat.example.org",
    rawUrl: "https://go.rocket.chat/auth?host=https://chat.example.org",
  });

  expect(parseDeepLink("rocketchat://room?host=http://chat.test.com&rid=r1")).toEqual({
    kind: "room",
    action: "room",
    base: "http://chat.test.com",
    rid: "r1",
    rawUrl: "rocketchat://room?host=http://chat.test.com&rid=r1",
  });

  expect(parseDeepLink("rocketchat://room?host=ftp://insecure.example.org&rid=r1")).toBe(null);

  expect(
    parseDeepLink("rocketchat://room?host=https://user:pass@chat.example.org&rid=r1"),
  ).toBe(null);
  expect(parseDeepLink("https://evil.example.org/room?host=chat.example.org")).toBe(null);
  expect(parseDeepLink("rocketchat://unknown?host=chat.example.org")).toBe(null);

  expect(
    extractDeepLinkFromArgs([
      "/usr/bin/app",
      "--flag",
      "rocketchat://room?host=http://localhost:3000&rid=r2",
    ]),
  ).toEqual({
    kind: "room",
    action: "room",
    base: "http://localhost:3000",
    rid: "r2",
    rawUrl: "rocketchat://room?host=http://localhost:3000&rid=r2",
  });

  // Strict deep link hardening: case-insensitive scheme, reject empty room, reject go.rocket.chat port/creds, preserve conference callId
  expect(parseDeepLink("ROCKETCHAT://conference?host=chat.example.org&callId=call-42")).toEqual(
    {
      kind: "room",
      action: "conference",
      base: "https://chat.example.org",
      callId: "call-42",
      rawUrl: "ROCKETCHAT://conference?host=chat.example.org&callId=call-42",
    },
  );

  expect(parseDeepLink("rocketchat://room?host=chat.example.org")).toBe(null);
  expect(parseDeepLink("https://go.rocket.chat:8443/auth?host=chat.example.org")).toBe(null);

  expect(parseDeepLink("https://user:pass@go.rocket.chat/auth?host=chat.example.org")).toBe(
    null,
  );
});

test("sanitizes secrets in diagnostic logs, deduplicates repeats and filters cleanly", () => {
  clearLogs();
  const dirty =
    'X-Auth-Token: tok_abc123 {"password":"p@ss","authToken":"secret"} https://alice:pw@chat.example.org/?rc_token=xyz';
  const clean = sanitizeLogText(dirty);
  expect(clean).not.toContain("tok_abc123");
  expect(clean).not.toContain("p@ss");
  expect(clean).not.toContain("secret");
  expect(clean).not.toContain("alice:pw");
  expect(clean).not.toContain("xyz");
  expect(clean).toContain("[REDACTED]");

  logEvent("warn", "network", "Reconnect failed", "chat.example.org");
  logEvent("warn", "network", "Reconnect failed", "chat.example.org");
  logEvent("error", "e2e", "Decrypt failed", "chat.example.org");
  expect(logEntries()).toHaveLength(2);
  expect(logEntries()[0].count).toBe(2);

  expect(filterLogs(logEntries(), { level: "error" })).toHaveLength(1);
  expect(filterLogs(logEntries(), { category: "network", query: "reconnect" })).toHaveLength(1);
  const formatted = formatLogsText(logEntries());
  logEvent("warn", "network", "Offline", "https://chat.example.org/a");
  logEvent("warn", "network", "Offline", "https://chat.example.org/ab");
  const scoped = filterLogs(logEntries(), {
    workspace: "https://chat.example.org/a",
    level: "warn",
  });

  expect(scoped).toHaveLength(1);
  expect(scoped[0].workspace).toBe("https://chat.example.org/a");
  expect(formatted).toContain("[WARN] [network] [chat.example.org] Reconnect failed (×2)");
  expect(formatted).toContain("[ERROR] [e2e] [chat.example.org] Decrypt failed");
  clearLogs();
});

test("compares semver versions strictly and evaluates Rocket.Chat server compatibility", () => {
  expect(compareSemver("0.3.0", "0.2.0")).toBeGreaterThan(0);
  expect(compareSemver("v1.0.0", "1.0.0-beta.1")).toBeGreaterThan(0);
  expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
  expect(compareSemver("0.2.0", "0.2.0")).toBe(0);

  expect(evaluateServerCompatibility("")).toEqual({ status: "unknown", serverVersion: "" });

  expect(evaluateServerCompatibility("9.1.0", "4.0.0", "4.20.0")).toEqual({
    status: "supported",
    serverVersion: "9.1.0",
    minimumDesktop: "4.0.0",
  });

  expect(evaluateServerCompatibility("9.1.0", "5.0.0", "4.20.0")).toEqual({
    status: "clientOutdated",
    serverVersion: "9.1.0",
    minimumDesktop: "5.0.0",
  });
});

test("flushing a pending download record observes a write failure and can retry", async () => {
  const original = Reflect.get(Storage, "setItem");
  let attempts = 0;
  let stored = "";
  let id: string | undefined;
  try {
    Reflect.set(Storage, "setItem", async (key: string, value: string) => {
      if (key !== "downloadsHistory:v1") {
        return original.call(Storage, key, value);
      }

      if (++attempts === 1) {
        throw new Error("simulated disk full");
      }
      stored = value;
    });
    id = beginDownload({ name: "pending.pdf", workspace: "chat.example.org" });
    const saved = await flushDownloadHistory().then(
      () => true,
      () => false,
    );
    expect(saved).toBe(false);
    await flushDownloadHistory();
    expect(attempts).toBe(2);
    expect(stored).toContain("pending.pdf");
  } finally {
    Reflect.set(Storage, "setItem", original);
    if (id) {
      failDownload(id, "Cancelled", true);
    }
    clearDownloadHistory();
    await flushDownloadHistory();
  }
});

test("tracks downloads lifecycle and detects audio, video and previewable document attachments", () => {
  clearDownloadHistory();
  let cancelled = false;
  let retried = false;
  const id1 = beginDownload({
    name: "report.pdf",
    workspace: "chat.example.org",
    size: 1024,
    mime: "application/pdf",
    cancel: () => {
      cancelled = true;
    },

    retry: () => {
      retried = true;
    },
  });

  expect(downloadItems()[0].status).toBe("downloading");
  cancelDownload(id1);
  expect(cancelled).toBe(true);
  failDownload(id1, "Cancelled", true);
  expect(downloadItems()[0].status).toBe("cancelled");
  expect(canRetryDownload(id1)).toBe(true);
  retryDownload(id1);
  expect(retried).toBe(true);

  const id2 = beginDownload({ name: "notes.md", workspace: "chat.example.org" });
  finishDownload(id2, "/tmp/notes.md", 512);

  expect(
    filterDownloads(downloadItems(), { status: "completed", query: "notes" }),
  ).toHaveLength(1);
  clearDownloadHistory();
  expect(downloadItems()).toHaveLength(0);

  expect(isAudioAttachment({ title: "voice.mp3", type: "audio/mpeg" })).toBe(true);
  expect(isAudioAttachment({ title: "clip.mp4", type: "video/mp4" })).toBe(false);
  expect(isVideoAttachment({ title: "clip.mp4", type: "video/mp4" })).toBe(true);
  expect(isPreviewableDocument({ title: "README.md", type: "text/markdown" })).toBe(true);
  expect(isPreviewableDocument({ title: "config.json", type: "application/json" })).toBe(true);
  expect(isPreviewableDocument({ title: "archive.zip", type: "application/zip" })).toBe(false);
  expect(isMarkdownFile("README.md")).toBe(true);
  expect(isMarkdownFile("plain.txt", "text/plain")).toBe(false);
});

test("formats Rocket.Chat system messages across types and preserves wrapped inline code marks", () => {
  setLocale("en");

  expect(formatSystemMessage({ systemType: "uj", author: "Alice", text: "" })).toContain(
    "Alice",
  );

  expect(formatSystemMessage({ systemType: "ru", author: "Alice", text: "bob" })).toContain(
    "bob",
  );

  expect(
    formatSystemMessage({ systemType: "room_e2e_enabled", author: "Alice", text: "" }),
  ).toContain("Alice");
  expect(formatSystemMessage({ systemType: "rm", author: "Alice", text: "" })).toBeTruthy();

  expect(formatSystemMessage({ systemType: "e2e", author: "Alice", text: "secret" })).toBe(
    null,
  );

  expect(formatSystemMessage({ systemType: "unknown_custom", author: "Alice", text: "" })).toBe(
    null,
  );

  setLocale("zh-CN");
  expect(formatSystemMessage({ systemType: "uj", author: "林", text: "" })).toContain("林");
  setLocale("en");

  // Inline code inside bold/strike preserves both marks when rendered to display blocks
  const doc = displayMessage("*`flag`* ~`old()`~");
  const para = doc.blocks[0];
  expect(para?.type).toBe("paragraph");

  if (para?.type === "paragraph") {
    const boldNode = para.content.find((n) => n.type === "strong");
    expect(boldNode).toEqual({
      type: "strong",
      content: [{ type: "code", code: "flag" }],
    });

    const strikeNode = para.content.find((n) => n.type === "strikethrough");
    expect(strikeNode).toEqual({
      type: "strikethrough",
      content: [{ type: "code", code: "old()" }],
    });
  }
});

test("hardens log redaction, filenames, semver, E2EE confidentiality, idle automatic flag and two-phase keys", async () => {
  // Log sanitization for Authorization, Cookie/Set-Cookie, escaped JSON values, E2EKey, wss:// creds
  const sensitive = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret",
    "Cookie: rc_uid=u1; rc_token=tok_secret",
    "Set-Cookie: sid=sess_999; HttpOnly",
    '{"private_key":"line1\\"secret\\"line2","E2EKey":"wrapped_key_abc","E2ESuggestedKey":"sugg_xyz"}',
    "wss://alice:s3cr3t@chat.example.org/websocket",
  ].join(" ");
  const sanitized = sanitizeLogText(sensitive);

  for (const leaked of [
    "eyJhbGciOiJIUzI1NiJ9",
    "tok_secret",
    "sess_999",
    "line1",
    "wrapped_key_abc",
    "sugg_xyz",
    "alice:s3cr3t",
  ]) {
    expect(sanitized).not.toContain(leaked);
  }

  // safeFileName BiDi override, Windows reserved name, trailing dots/spaces, long extension preservation
  expect(safeFileName("invoice\u202egnp.exe")).not.toContain("\u202e");
  expect(safeFileName("CON.txt")).toBe("_CON.txt");
  expect(safeFileName("nul")).toBe("_nul");
  expect(safeFileName("report.pdf. . ")).toBe("report.pdf");
  const longName = "a".repeat(150) + ".tar.gz";
  const safeLong = safeFileName(longName);
  expect(safeLong.length).toBeLessThanOrEqual(120);
  expect(safeLong.endsWith(".gz")).toBe(true);

  // SemVer 2.0: +build ignored, multi-hyphen prerelease, numeric < alpha prerelease
  expect(compareSemver("1.2.3+build.1", "1.2.3+build.99")).toBe(0);
  expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
  expect(compareSemver("1.0.0-alpha-1.2", "1.0.0-alpha-1.10")).toBeLessThan(0);

  // Cache & Export never leak decrypted E2EE messages or room e2eKey / suggestedE2EKey
  const encryptedRoom: Room = {
    id: "r-enc",
    name: "secret",
    section: "channels",
    topic: "",
    announcement: "",
    private: true,
    encrypted: true,
    readonly: false,
    favorite: false,
    unread: 0,
    exportable: true,
    e2eKeyId: "kid123456789",
    e2eKey: "kid123456789BASE64WRAPPED",
    suggestedE2EKey: "kid123456789SUGGESTED",
  };

  const plainRoom: Room = {
    id: "r-plain",
    name: "general",
    section: "channels",
    topic: "",
    announcement: "",
    private: false,
    encrypted: false,
    readonly: false,
    favorite: false,
    unread: 0,
    exportable: true,
  };

  const decryptedMsg: Message = {
    id: "m-dec",
    rid: "r-plain",
    uid: "u1",
    author: "Alice",
    text: "Decrypted secret text",
    time: 100,
    updated: 100,
    decrypted: true,
    systemType: "e2e",
  };

  const plainMsg: Message = {
    id: "m-ok",
    rid: "r-plain",
    uid: "u1",
    author: "Alice",
    text: "Public hello",
    time: 200,
    updated: 200,
  };

  const built = buildWorkspaceCache([encryptedRoom, plainRoom], null, {
    id: "r-plain",
    encrypted: false,
    messages: [decryptedMsg, plainMsg],
  });

  const json = serializeWorkspaceCache(built);
  expect(json).not.toContain("Decrypted secret text");
  expect(json).not.toContain("BASE64WRAPPED");
  expect(json).not.toContain("SUGGESTED");
  expect(built.messages["r-plain"]).toHaveLength(1);
  expect(built.messages["r-plain"][0].id).toBe("m-ok");
  expect(selectable(decryptedMsg, "r-plain")).toBe(false);
  expect(selectable(plainMsg, "r-plain")).toBe(true);

  // Permissions block system messages from edit/delete/pin/star and respect e2eReady
  const perms: WorkspacePermissions = {
    mail: ["admin"],
    pdf: ["admin"],
    edit: ["admin"],
    delete: ["admin"],
    deleteOwn: ["user"],
    forceDelete: ["admin"],
    bypassTimeLimit: ["admin"],
    pin: ["admin"],
    postReadonly: ["admin"],
  };

  const policy = {
    Message_AllowEditing: true,
    Message_AllowEditing_BlockEditInMinutes: 0,
    Message_AllowDeleting: true,
    Message_AllowDeleting_BlockDeleteInMinutes: 0,
    Message_AllowPinning: true,
    Message_AllowStarring: true,
  };

  const me: Identity = {
    id: "u1",
    name: "Alice",
    presence: "online",
    statusText: "",
    roles: ["admin"],
    profile: { name: "Alice", username: "alice", nickname: "", email: "", bio: "" },
  };

  const sysMsg: Message = {
    id: "s1",
    rid: "r-plain",
    uid: "u1",
    author: "Alice",
    text: "",
    time: 100,
    updated: 100,
    systemType: "uj",
  };

  expect(canEditMessage(me, plainRoom, sysMsg, policy, perms, 200)).toBe(false);
  expect(canDeleteMessage(me, plainRoom, sysMsg, policy, perms, 200)).toBe(false);
  expect(canPinMessage(me, plainRoom, sysMsg, policy, perms)).toBe(false);
  expect(canStarMessage(plainRoom, sysMsg, policy)).toBe(false);
  expect(canPostInRoom(me, encryptedRoom, perms, false)).toBe(false);
  expect(canPostInRoom(me, encryptedRoom, perms, true)).toBe(true);

  // IdleTracker passes automatic=true to changeStatus on both away transition and restore
  const calls: { status: Presence; automatic?: boolean }[] = [];
  let currentPresence: Presence = "online";
  const ws: IdleWorkspace = {
    key: "w1",
    presence: () => currentPresence,
    canSetStatus: () => true,
    changeStatus: async ({ status }, automatic) => {
      calls.push({ status, automatic });
      currentPresence = status;
      return true;
    },
  };

  let now = 1_000;
  const tracker = new IdleTracker(
    () => [ws],
    5,
    () => now,
  );

  tracker.touch();
  now += 6 * 60_000;
  await tracker.check();
  expect(calls).toEqual([{ status: "away", automatic: true }]);
  tracker.touch();
  await tracker.restoreAll();
  expect(calls).toEqual([
    { status: "away", automatic: true },
    { status: "online", automatic: true },
  ]);

  // WorkspaceE2E two-phase commit: prepareNewKeys / prepareRoomKey do not mutate state until commit()
  const mgr = new WorkspaceE2E("chat.example.org");
  const prepared = await mgr.prepareNewKeys("u1", "ALPHA-BRAVO-CHARL-DELTA-ECHO2-FOXTR");
  expect(mgr.isReady()).toBe(false);
  prepared.commit();
  expect(mgr.isReady()).toBe(true);
  const preparedRoom = await mgr.prepareRoomKey("room-2p");
  expect(preparedRoom).not.toBe(null);
  expect(mgr.hasRoomKey("room-2p")).toBe(false);
  preparedRoom!.commit();
  expect(mgr.hasRoomKey("room-2p", preparedRoom!.keyId)).toBe(true);
  expect(mgr.hasRoomKey("room-2p", "rotated-key-id")).toBe(false);
  const lateImport = mgr.importRoomKey("late", preparedRoom!.myWrappedKey);
  mgr.lock();
  preparedRoom!.commit();
  await lateImport;
  expect(mgr.hasRoomKey("room-2p")).toBe(false);
  expect(mgr.hasRoomKey("late")).toBe(false);
});

test("resolves full Rocket.Chat emoji shortcodes, reaction tooltips with real names and room avatar invalidation", () => {
  expect(reactionGlyph(":palms_up_together:")).toBe("🤲");
  expect(reactionGlyph(":+1:")).toBe("👍");
  expect(reactionGlyph(":thumbsup_tone1:")).toBe("👍🏻");
  expect(reactionGlyph(":digit_one:")).toBe("1️⃣");

  expect(shortnameToUnicode("Great :palms_up_together: :rocket: :unknown_x:")).toBe(
    "Great 🤲 🚀 :unknown_x:",
  );
  expect(shortnameToUnicode('12:30:45 https://host:8080 {"a": 1, "b": 2}')).toBe(
    '12:30:45 https://host:8080 {"a": 1, "b": 2}',
  );

  const doc = displayMessage(
    "Hi :palms_up_together: `:palms_up_together:` @all @here #general",
  );

  expect(JSON.stringify(doc)).toContain("🤲");
  expect(JSON.stringify(doc)).toContain(":palms_up_together:");
  expect(JSON.stringify(doc)).toContain('"name":"mention"');
  expect(JSON.stringify(doc)).toContain('"value":"all"');
  expect(JSON.stringify(doc)).toContain('"value":"here"');
  expect(JSON.stringify(doc)).toContain('"kind":"channel"');

  trimDisplayCache(0);
  expect(displayMessage("Hi :rocket:")).toEqual(displayMessage("Hi :rocket:"));

  expect(
    searchPickerEmojis("palms_up").some(
      ({ code, glyph }) => code === "palms_up_together" && glyph === "🤲",
    ),
  ).toBe(true);
  expect(searchPickerEmojis("flag").length).toBeGreaterThan(64);
  expect(searchPickerEmojis("熊猫").some(({ glyph }) => glyph === "🐼")).toBe(true);

  releaseEmojiPickerCache();
  expect(searchPickerEmojis("熊猫").some(({ glyph }) => glyph === "🐼")).toBe(true);

  expect(
    customEmojiUrl("https://chat.example.org", ":party_parrot:", [
      { name: "parrot", aliases: ["party_parrot"], extension: "gif" },
    ]),
  ).toBe("https://chat.example.org/emoji-custom/parrot.gif");

  const decoded = decodeReactions({
    ":palms_up_together:": {
      usernames: ["me", "tyb", "hsh", "zyb"],
      names: ["我", "唐元彬", "何诗海", "赵义博"],
    },
  });

  const [item] = reactionList(decoded, "me");
  const copy = {
    you: (emoji: string) => `你使用 ${emoji} 作出反应`,
    youAndUsers: (users: string, emoji: string) => `你和 ${users} 使用 ${emoji} 作出反应`,
    users: (users: string, emoji: string) => `${users} 使用 ${emoji} 作出反应`,
    youAndMore: (users: string, count: number, emoji: string) =>
      `你、${users} 及另外 ${count} 人使用 ${emoji} 作出反应`,
    usersAndMore: (users: string, count: number, emoji: string) =>
      `${users} 及另外 ${count} 人使用 ${emoji} 作出反应`,
  };

  expect(formatReactionTooltip(item, "me", () => undefined, copy)).toBe(
    "你和 唐元彬, 何诗海, 赵义博 使用 :palms_up_together: 作出反应",
  );

  const [solo] = reactionList(decodeReactions({ ":thumbsup:": { usernames: ["me"] } }), "me");

  expect(formatReactionTooltip(solo, "me", () => undefined, copy)).toBe(
    "你使用 :thumbsup: 作出反应",
  );

  const [othersOnly] = reactionList(
    decodeReactions({ ":fire:": { usernames: ["alice", "bob"] } }),
    "me",
  );

  expect(
    formatReactionTooltip(
      othersOnly,
      "me",
      (u) => (u === "alice" ? "Alice Lin" : undefined),
      copy,
    ),
  ).toBe("Alice Lin, @bob 使用 :fire: 作出反应");

  // LiveConnection routes updateAvatar { rid } to roomAvatarUpdated
  const roomAvatarIds: string[] = [];
  const socket = {
    readyState: 1,
    onmessage: (_event: { data: string }) => {},
    send: () => {},
    close: () => {},
  };

  const original = WebSocket;
  let live: LiveConnection | undefined;

  try {
    Reflect.set(globalThis, "WebSocket", function () {
      return socket;
    });

    live = new LiveConnection("https://chat.example.org", "u1", "tok", {
      status: () => {},
      activity: () => {},
      presence: () => {},
      authenticated: () => {},
      message: () => {},
      roomAvatarUpdated: (rid) => roomAvatarIds.push(rid),
      ready: () => {},
      refreshRooms: () => {},
    });

    socket.onmessage({ data: JSON.stringify({ msg: "connected" }) });
    socket.onmessage({
      data: JSON.stringify({ msg: "result", id: "login", result: { id: "u1" } }),
    });

    socket.onmessage({
      data: JSON.stringify({
        msg: "changed",
        collection: "stream-notify-logged",
        fields: { eventName: "updateAvatar", args: [{ rid: "team-web3", etag: "v2" }] },
      }),
    });

    expect(roomAvatarIds).toEqual(["team-web3"]);
  } finally {
    live?.stop();
    Reflect.set(globalThis, "WebSocket", original);
  }

  // Workspace cache preserves Site_Name for offline tab titles
  const cached = buildWorkspaceCache([], null, undefined, "智云视界");
  const restored = parseWorkspaceCache(serializeWorkspaceCache(cached));
  expect(restored?.siteName).toBe("智云视界");

  // Live peer presence decoding, DM peerId extraction, URL previews, rich attachments & edited metadata
  expect(decodeLoggedUserStatus(["u-alice", "alice", 1, "In a call"])).toEqual({
    id: "u-alice",
    username: "alice",
    status: "online",
    text: "In a call",
  });

  expect(decodeLoggedUserStatus(["u-bob", "bob", 3, null])).toEqual({
    id: "u-bob",
    username: "bob",
    status: "busy",
    text: "",
  });

  const dmRooms = roomIndex(
    [
      { _id: "dm-1", t: "d", uids: ["me-id", "u-alice"] },
      { _id: "me-idu-bob", t: "d" },
    ],

    [
      { rid: "dm-1", t: "d", name: "alice", fname: "Alice" },
      { rid: "me-idu-bob", t: "d", name: "bob", fname: "Bob" },
    ],

    "me-id",
  );

  expect(dmRooms[0]?.peerId).toBe("u-alice");
  expect(dmRooms[1]?.peerId).toBe("u-bob");

  // LiveConnection subscribes watched DM peers on stream-user-presence and routes peer updates.
  const presenceFrames: { msg: string; id?: string; name?: string; params?: unknown[] }[] = [];
  const peerChanges: { id?: string; username?: string; status?: string; text?: string }[] = [];
  const ownChanges: { status?: string; text?: string }[] = [];
  const presenceSocket = {
    readyState: 1,
    onmessage: (_event: { data: string }) => {},
    send: (data: string) => presenceFrames.push(JSON.parse(data)),
    close: () => {},
  };

  const origWS = WebSocket;
  let presenceLive: LiveConnection | undefined;

  try {
    Reflect.set(globalThis, "WebSocket", function () {
      return presenceSocket;
    });

    presenceLive = new LiveConnection("https://chat.example.org", "me-id", "tok", {
      status: () => {},
      activity: () => {},
      authenticated: () => {},
      presence: (status, text) => ownChanges.push({ status, text }),
      peerPresence: (change) => peerChanges.push(change),
      message: () => {},
      ready: () => {},
      refreshRooms: () => {},
    });

    presenceLive.watchPresence(["u-alice"]);
    presenceSocket.onmessage({ data: JSON.stringify({ msg: "connected" }) });
    presenceSocket.onmessage({
      data: JSON.stringify({ msg: "result", id: "login", result: { id: "me-id" } }),
    });

    presenceLive.watchPresence(["u-bob"]);
    const presenceSubs = presenceFrames.filter(
      (f) => f.msg === "sub" && f.name === "stream-user-presence",
    );

    expect(presenceSubs.some((f) => JSON.stringify(f.params).includes("u-alice"))).toBe(true);
    expect(presenceSubs.some((f) => JSON.stringify(f.params).includes("u-bob"))).toBe(true);
    presenceSocket.onmessage({
      data: JSON.stringify({
        msg: "changed",
        collection: "stream-user-presence",
        fields: { eventName: "u-alice", args: [["alice", 2, "Lunch"]] },
      }),
    });

    presenceSocket.onmessage({
      data: JSON.stringify({
        msg: "changed",
        collection: "stream-user-presence",
        fields: { eventName: "me-id", args: [["me", 3, "Deep work"]] },
      }),
    });

    expect(peerChanges).toContainEqual({
      id: "u-alice",
      username: "alice",
      status: "away",
      text: "Lunch",
    });

    expect(ownChanges).toContainEqual({ status: "busy", text: "Deep work" });
  } finally {
    presenceLive?.stop();
    Reflect.set(globalThis, "WebSocket", origWS);
  }

  const richMsg = decodeMessage({
    _id: "m-rich",
    rid: "r1",
    msg: "Check https://example.org",
    ts: 1000,
    editedAt: 2000,
    editedBy: { username: "alice" },
    u: { _id: "u1", username: "alice", name: "Alice" },
    urls: [
      {
        url: "https://example.org/docs",
        parsedUrl: { host: "example.org" },
        meta: { ogTitle: "Example Docs", ogDescription: "Reference guide" },
      },

      {
        url: "javascript:alert(1)",
        meta: { ogTitle: "Unsafe" },
      },

      {
        url: "https://ignored.example.org",
        ignoreParse: true,
        meta: { ogTitle: "Ignored" },
      },
    ],

    attachments: [
      {
        color: "#00aa88",
        author_name: "CI Bot",
        title: "Build #42 Passed",
        title_link: "https://ci.example.org/42",
        text: "All checks green",
        fields: [{ title: "Branch", value: "main", short: true }],
      },
    ],
  });

  expect(richMsg.edited).toBe(true);
  expect(richMsg.editedAt).toBe(2000);
  expect(richMsg.editedBy).toBe("alice");
  expect(richMsg.urls).toEqual([
    {
      url: "https://example.org/docs",
      host: "example.org",
      title: "Example Docs",
      description: "Reference guide",
      image: undefined,
    },
  ]);

  expect(richMsg.richAttachments).toEqual([
    {
      color: "#00aa88",
      authorName: "CI Bot",
      title: "Build #42 Passed",
      titleLink: "https://ci.example.org/42",
      text: "All checks green",
      fields: [{ title: "Branch", value: "main", short: true }],
    },
  ]);
});

test("workspaces validate official invites and migrate bounded window placements and private logs", () => {
  expect(
    inviteLink(
      "https://go.rocket.chat/invite?host=chat.example%3A8080&path=invite%2Fabc&secure=no",
    ),
  ).toEqual({ base: "http://chat.example:8080", token: "abc" });

  expect(inviteLink("https://chat.example/team/invite/code")).toEqual({
    base: "https://chat.example/team",
    token: "code",
  });

  expect(inviteLink("https://chat.example/tenant/invite/code?token=private")).toBe(null);

  expect(
    inviteLink("rocketchat://invite?host=chat.example&path=invite%2Fone&path=invite%2Ftwo"),
  ).toBe(null);

  expect(
    parsePlacement(JSON.stringify({ width: 800, height: 600, x: 5, y: 10, maximized: true })),
  ).toEqual({
    mode: "maximized",
    bounds: { origin: { x: 5, y: 10 }, size: { width: 800, height: 600 } },
  });

  expect(parsePlacement(JSON.stringify({ width: 800, height: 600, x: 1e12, y: 10 }))).toBe(
    null,
  );

  const line = {
    time: Date.now(),
    category: "network",
    level: "info",
    message: "https://storage.test/?sig=secretValue",
  };

  const logs = parseLogHistory(
    JSON.stringify([{ ...line, time: 1 }, line, { ...line, level: "invalid" }]),
  );

  expect(logs).toHaveLength(1);
  expect(logs[0].message).not.toContain("secretValue");
});

test("audit regressions: URLs, invites, mentions, E2EE key binding, log redaction, rich text, filenames and idle retry", async () => {
  expect(() => workspaceURL("https://chat.example.org/?")).toThrow();
  expect(() => workspaceURL("https://chat.example.org/#")).toThrow();

  expect(workspaceURL("https://chat.example.org/tenant/")).toBe(
    "https://chat.example.org/tenant",
  );

  expect(inviteLink("https://go.rocket.chat/invite/abc")).toBe(null);

  expect(
    inviteLink("rocketchat://invite?host=chat.example/teamA&path=../teamB/invite/tok"),
  ).toBe(null);

  expect(inviteLink("rocketchat://invite:999/extra?host=chat.example&path=invite/tok")).toBe(
    null,
  );

  expect(
    inviteLink("rocketchat://invite?host=chat.example/teamA&path=/teamA/invite/tok"),
  ).toEqual({
    base: "https://chat.example/teamA",
    token: "tok",
  });

  expect(inviteLink("rocketchat:///invite?host=chat.example&path=invite/tok")).toEqual({
    base: "https://chat.example",
    token: "tok",
  });

  expect(inviteLink("rocketchat://INVITE?host=chat.example&path=invite/tok")).toEqual({
    base: "https://chat.example",
    token: "tok",
  });

  expect(
    inviteLink("https://go.rocket.chat/invite/?host=chat.example&path=invite/tok"),
  ).toEqual({
    base: "https://chat.example",
    token: "tok",
  });

  const mentions = decodeUserMentions([
    { _id: "all", username: "all" },
    { _id: "here", username: "here" },
    { _id: "u1", username: "alice", name: "alice" },
  ]);

  expect(mentions).toEqual([{ username: "all" }, { username: "here" }, { username: "alice" }]);
  const catchup = catchupNotification(
    {
      id: "r1",
      name: "general",
      section: "channels",
      topic: "",
      announcement: "",
      private: false,
      encrypted: false,
      readonly: false,
      favorite: false,
      unread: 1,
      desktopNotifications: "mentions",
    },

    {
      id: "u1",
      name: "Alice",
      profile: { name: "Alice", username: "alice", nickname: "", email: "", bio: "" },
      presence: "online",
      statusText: "",
    },

    [
      {
        id: "m1",
        rid: "r1",
        uid: "u2",
        author: "Bob",
        text: "@here check",
        time: 500,
        updated: 500,
        mentions,
      },
    ],

    100,
    new Map(),
  );

  expect(catchup?.id).toBe("m1");

  const pair1 = await generateUserKeyPair();
  const pair2 = await generateUserKeyPair();
  const stored1 = await encryptPrivateKeyJwk("u1", pair1.privateJwk, "passphrase-one");
  const mgr = new WorkspaceE2E("https://chat.example.org");
  let mismatched = false;

  try {
    await mgr.unlockWithKeys(
      "u1",
      JSON.stringify(pair2.publicJwk),
      JSON.stringify(stored1),
      "passphrase-one",
    );
  } catch {
    mismatched = true;
  }

  expect(mismatched).toBe(true);
  expect(mgr.isReady()).toBe(false);

  let downgraded = false;

  try {
    await decryptPrivateKeyJwk(
      "u1",
      JSON.stringify({ ...stored1, iv: Buffer.alloc(16, 1).toString("base64") }),
      "passphrase-one",
    );
  } catch {
    downgraded = true;
  }

  expect(downgraded).toBe(true);

  await mgr.unlockWithKeys(
    "u1",
    JSON.stringify(pair1.publicJwk),
    JSON.stringify(stored1),
    "passphrase-one",
  );

  const rk1 = await generateRoomSessionKey();
  const rk2 = await generateRoomSessionKey();
  const wrapped1 = await wrapRoomKeyForPublicKey(
    JSON.stringify(pair1.publicJwk),
    rk1.keyId,
    rk1.jwkString,
  );

  const wrapped2 = await wrapRoomKeyForPublicKey(
    JSON.stringify(pair1.publicJwk),
    rk2.keyId,
    rk2.jwkString,
  );

  expect(
    await mgr.importRoomKey("r1", wrapped1, [null as unknown as { E2EKey?: string }]),
  ).toBe(true);
  const msgOld = await mgr.encryptForRoom("r1", "before rotation");
  expect(await mgr.importRoomKey("r1", wrapped2)).toBe(true);
  expect(await mgr.decryptForRoom("r1", msgOld!)).toBe("before rotation");

  const redacted = sanitizeLogText(
    'authorization="Bearer secret123" passphrase="my multi word pass" {"d":"privD","loginToken":"lt1","suggestedE2EKey":"sk1"} https://u:p@ss@host/_saml/tok?X-Amz-Security-Token=sts1',
  );

  for (const secret of [
    "secret123",
    "my multi word pass",
    "privD",
    "lt1",
    "sk1",
    "p@ss",
    "sts1",
    "tok",
  ]) {
    expect(redacted).not.toContain(secret);
  }

  const quoted = "[ ](https://chat.example.org/channel/general?msg=m1) hello";
  expect(messageSource(messageDocument(quoted))).toBe(quoted);

  expect(messageSource(messageDocument("[Email Alice](mailto:alice@example.org)"))).toBe(
    "[Email Alice](mailto:alice@example.org)",
  );

  const nestedTasks = "- [ ] Parent\n  - [ ] Child";
  expect(taskUpdate(nestedTasks, 1, true)).toBe("- [ ] Parent\n  - [x] Child");

  expect(safeFileName("Project v2.0 - Q4 Architecture Notes")).toBe(
    "Project v2.0 - Q4 Architecture Notes",
  );

  expect(safeFileName("CON.tar.gz")).toBe("_CON.tar.gz");
  expect(safeFileName("NUL .txt")).toBe("_NUL .txt");
  expect(safeFileName(" .env")).toBe("env");
  expect(allowedUploadType("application/pdf", "*/*")).toBe(true);

  expect(
    decodeReactions({ __proto__: { usernames: ["a"] }, ":ok:": { usernames: ["bob"] } }),
  ).toEqual({
    ":ok:": { usernames: ["bob"] },
  });

  expect(toggleReactionMap(undefined, "constructor", "bob")).toEqual({
    next: undefined,
    shouldReact: false,
  });

  expect(parseAutoAwayMinutes(null)).toBe(5);
  expect(parseAutoAwayMinutes("")).toBe(5);
  let state: Presence = "online";
  let allowOnline = false;
  let now = 1_000_000;
  const tracker = new IdleTracker(
    () => [
      {
        key: "w1",
        presence: () => state,
        canSetStatus: () => true,
        changeStatus: async ({ status }) => {
          if (status === "online" && !allowOnline) {
            return false;
          }

          state = status;
          return true;
        },
      },
    ],

    5,
    () => now,
  );

  now += 6 * 60_000;
  await tracker.check();
  expect(state).toBe("away");
  await tracker.restoreAll();
  expect(state).toBe("away");
  expect(tracker.isAutoAway("w1")).toBe(true);
  allowOnline = true;
  await tracker.restoreAll();
  expect(state).toBe("online");
  expect(tracker.isAutoAway("w1")).toBe(false);

  // Additional 3-round audit regressions:
  // 1. Log redaction scrubs PEM private key blocks, p12/proxy secrets, and truncated JSON values.
  const pemLeak = sanitizeLogText(
    "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQ==\n-----END PRIVATE KEY-----",
  );
  expect(pemLeak).not.toContain("MIIEvQIBADAN");
  expect(pemLeak).toContain("[REDACTED_PRIVATE_KEY]");
  const secretLeak = sanitizeLogText(
    'Proxy-Authorization: Basic c2VjcmV0 "p12Passphrase":"my-pass" "keyPem":"abc',
  );
  expect(secretLeak).not.toContain("c2VjcmV0");
  expect(secretLeak).not.toContain("my-pass");
  expect(secretLeak).not.toContain('"abc');

  // 2. Inline code mark is serialized innermost inside bold/italic marks.
  const nestedDoc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "fmt",
            marks: [{ type: "bold" }, { type: "code" }],
          },
        ],
      },
    ],
  };
  expect(messageSource(nestedDoc)).toBe("*`fmt`*");

  // 3. documentHasTasks accurately detects checklists without false positives.
  expect(documentHasTasks(displayMessage("- [ ] Buy milk"))).toBe(true);
  expect(documentHasTasks(displayMessage("Plain message without tasks"))).toBe(false);

  // 4. Invite deep link preserves rawUrl for launch deduplication.
  const inv = parseDeepLink("rocketchat://invite?host=chat.example.org&path=invite/abc123");
  expect(inv?.kind).toBe("invite");
  expect(inv?.rawUrl).toBe("rocketchat://invite?host=chat.example.org&path=invite/abc123");

  // 5. X11 picker detection treats unset XDG_SESSION_TYPE + DISPLAY (no Wayland) as X11.
  expect(pickerKind({ DISPLAY: ":0" }, "linux")).toBe("x11");
  expect(pickerKind({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe("portal");

  // 6. Audio device validation allows PipeWire/PulseAudio characters (@, +) while blocking monitors/flags.
  expect(validDevice("microphone", "alsa_input.usb@1+2~3")).toBe(true);
  expect(validDevice("microphone", "alsa_output.pci.monitor")).toBe(false);
  expect(validDevice("microphone", "--device=evil")).toBe(false);
});
