import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { activityText, decodeActivity, RoomActivity } from "./src/activity";
import { LiveConnection } from "./src/protocol";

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
