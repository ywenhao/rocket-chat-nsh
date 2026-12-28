import process from "process";
import { expect, test } from "nsh/test";
import {
  nativeRequest,
  onNativeEvent,
  stopNativeBridge,
  type NativeCommand,
} from "../src/nativeBridge";

// Exercise the production pipe path. A NativeTransport mock bypasses the process
// lifecycle, including the idle timer, quota retries and late child events.
class Helper {
  readonly commands: string[] = [];
  private readonly exits: ((result: { code: number }) => void)[] = [];
  private stdout?: (line: string) => void;
  lastId = "";
  blocked = false;
  ended = false;
  killed = false;

  on(event: string, handler: ((line: string) => void) | ((result: { code: number }) => void)) {
    if (event === "stdout") {
      this.stdout = handler as (line: string) => void;
    } else if (event === "exit") {
      this.exits.push(handler as (result: { code: number }) => void);
    }
  }

  write(line: string) {
    if (this.blocked) {
      throw Object.assign(new Error("Full pipe"), { code: "ERR_NSH_QUOTA_EXCEEDED" });
    }

    const { cmd, id } = JSON.parse(line);
    this.commands.push(cmd);
    this.lastId = id;
  }

  emit(data: object) {
    this.stdout?.(JSON.stringify(data));
  }

  reply(ok = true, result: unknown = {}, id = this.lastId) {
    this.emit({ id, ok, result, error: "Request failed" });
  }

  async confirmIdle(idle: boolean) {
    expect(this.commands.at(-1)).toBe("idle-check");
    this.reply(true, { idle });
    await Promise.resolve();
  }

  end() {
    this.ended = true;
  }

  exit() {
    for (const handler of this.exits) {
      handler({ code: 0 });
    }
  }

  kill() {
    this.killed = true;
  }

  dispose() {}
}

function fixture() {
  const spawn = Reflect.get(process, "spawn");
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const clock = globalThis.performance;
  const children: Helper[] = [];
  const timers = new Map<number, { due: number; run: () => void }>();
  let id = 0;
  let now = 0;

  Reflect.set(process, "spawn", () => {
    const child = new Helper();
    children.push(child);
    return child;
  });
  Reflect.set(globalThis, "setTimeout", (run: () => void, ms: number) => {
    timers.set(++id, { due: now + ms, run });
    return id;
  });
  Reflect.set(globalThis, "clearTimeout", (key: number) => timers.delete(key));
  Reflect.set(globalThis, "performance", { now: () => now });

  const current = () => children[children.length - 1];
  return {
    children,
    current,
    request(cmd: NativeCommand, params = {}) {
      const response = nativeRequest(cmd, params);
      current().reply();
      return response;
    },
    advance(ms: number) {
      now += ms;
      for (const [key, timer] of timers) {
        if (timer.due <= now) {
          timers.delete(key);
          timer.run();
        }
      }
    },
    async restore() {
      const stopped = stopNativeBridge();
      current()?.exit();
      Reflect.set(process, "spawn", spawn);
      Reflect.set(globalThis, "setTimeout", set);
      Reflect.set(globalThis, "clearTimeout", clear);
      Reflect.set(globalThis, "performance", clock);
      await stopped;
    },
  };
}

test("native helper restarts on demand after a full minute idle, ignoring the old child", async () => {
  const f = fixture();
  const events: string[] = [];
  const off = onNativeEvent((e) => events.push(e.event));
  try {
    await f.request("ping");
    const first = f.current();
    f.advance(59_999);
    expect(first.ended).toBe(false);

    const download = nativeRequest("http-download", {}, undefined, 300_000);
    f.advance(90_000);
    expect(first.ended).toBe(false);
    first.reply();
    await download;
    f.advance(59_999);
    expect(first.ended).toBe(false);
    f.advance(1);
    expect(first.ended).toBe(false);
    await first.confirmIdle(true);
    expect(first.commands).toEqual(["ping", "http-download", "idle-check", "shutdown"]);
    expect(first.ended).toBe(true);

    await nativeRequest("rtc-close", { sessionId: "gone" });
    expect(f.children.length).toBe(1);
    await f.request("ws-open", { id: "new" });
    expect(f.children.length).toBe(2);
    first.emit({ event: "ws-close", id: "new" });
    first.exit();
    f.advance(90_000);
    await f.current().confirmIdle(false);
    expect(events).toEqual([]);
    expect(f.current().ended).toBe(false);
    f.current().emit({ event: "ws-close", id: "new" });
    f.advance(60_000);
    await f.current().confirmIdle(true);
    expect(f.current().ended).toBe(true);
  } finally {
    off();
    await f.restore();
  }
});

test("silent calls, screen sharing, LiveKit and enterprise sockets keep the same helper", async () => {
  const f = fixture();
  try {
    await f.request("rtc-create", { sessionId: "voice" });
    await f.request("rtc-set-mute", { sessionId: "voice", muted: true });
    const child = f.current();
    f.advance(120_000);
    await child.confirmIdle(false);
    expect(child.ended).toBe(false);

    await f.request("livekit-join", { sessionId: "room" });
    await f.request("rtc-set-screen", { sessionId: "room", source: { id: "window" } });
    await f.request("rtc-close", { sessionId: "voice" });
    f.advance(90_000);
    await child.confirmIdle(false);
    expect(child.ended).toBe(false);
    child.emit({ event: "rtc-screen-ended", sessionId: "room" });
    child.emit({ event: "rtc-closed", sessionId: "room" });
    f.advance(60_000);
    await child.confirmIdle(false);
    expect(child.ended).toBe(false);

    await f.request("ws-open", { id: "one" });
    await f.request("ws-open", { id: "two" });
    child.emit({ event: "livekit-state", sessionId: "room", state: "ended" });
    await f.request("ws-close", { id: "one" });
    f.advance(60_000);
    await child.confirmIdle(false);
    expect(child.ended).toBe(false);
    await f.request("ws-close", { id: "two" });
    f.advance(60_000);
    await child.confirmIdle(true);
    expect(child.ended).toBe(true);
    expect(f.children.length).toBe(1);
  } finally {
    await f.restore();
  }
});

test("failed, aborted and remotely closed sessions cannot keep an idle helper alive", async () => {
  const f = fixture();
  try {
    const early = nativeRequest("ws-open", { id: "early" });
    const child = f.current();
    child.emit({ event: "ws-close", id: "early" });
    child.reply();
    await early;

    const failed = nativeRequest("livekit-join", { sessionId: "fail" });
    child.reply(false);
    expect(await failed.catch((e: Error) => e.message)).toBe("Request failed");
    const timedOut = nativeRequest("rtc-create", { sessionId: "slow" }, undefined, 100);
    f.advance(100);
    expect(await timedOut.catch((e: Error) => e.message)).toBe(
      "Native helper request timed out",
    );
    await f.request("rtc-create", { sessionId: "peer" });
    child.emit({ event: "rtc-closed", sessionId: "peer" });

    const abort = new AbortController();
    const opening = nativeRequest("ws-open", { id: "abort" }, abort.signal);
    child.blocked = true;
    abort.abort();
    expect(await opening.catch((e: Error) => e.message)).toBe("Cancelled");
    f.advance(90_000);
    expect(child.ended).toBe(false);
    child.blocked = false;
    f.advance(8);
    expect(child.commands.at(-1)).toBe("cancel");
    f.advance(60_000);
    await child.confirmIdle(true);
    expect(child.ended).toBe(true);
    f.advance(750);
    expect(child.killed).toBe(true);
  } finally {
    await f.restore();
  }
});

test("a reconnect or an event invalidates even a positive idle reply in flight", async () => {
  const f = fixture();
  try {
    await f.request("ping");
    const child = f.current();
    f.advance(60_000);
    const check = child.lastId;
    await f.request("ws-open", { id: "reconnected" });
    child.reply(true, { idle: true }, check);
    await Promise.resolve();
    expect(child.ended).toBe(false);

    f.advance(60_000);
    child.emit({ event: "ws-close", id: "reconnected" });
    await child.confirmIdle(true);
    expect(child.ended).toBe(false);
    f.advance(59_999);
    child.emit({ event: "future-native-activity" });
    const count = child.commands.length;
    f.advance(59_999);
    expect(child.commands.length).toBe(count);
    f.advance(1);
    await child.confirmIdle(true);
    expect(child.ended).toBe(true);
  } finally {
    await f.restore();
  }
});

test("only explicit idle confirmation can stop the helper, with retry after missing replies", async () => {
  const f = fixture();
  try {
    await f.request("ping");
    const child = f.current();
    for (const value of [null, {}, { idle: "true" }, { idle: 1 }]) {
      f.advance(60_000);
      expect(child.commands.at(-1)).toBe("idle-check");
      child.reply(true, value);
      await Promise.resolve();
      expect(child.ended).toBe(false);
    }
    f.advance(60_000);
    const expired = child.lastId;
    f.advance(5000);
    expect(child.commands.at(-1)).toBe("cancel");
    child.reply(true, { idle: true }, expired);
    await Promise.resolve();
    expect(child.ended).toBe(false);
    f.advance(60_000);
    await child.confirmIdle(true);
    expect(child.ended).toBe(true);
  } finally {
    await f.restore();
  }
});
