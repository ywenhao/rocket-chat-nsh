import { OffscreenCanvas, signal } from "nsh";
import { expect, test } from "nsh/test";
import { t } from "nsh/i18n";
import { mentionGroups, spellings } from "../src/composerTools";
import { filterButton, safeComponentUrl, supportLink, validForm } from "../src/appActions";
import { parseDeepLink } from "../src/deeplink";
import { MediaUse } from "../src/devices";
import {
  appImageEntry,
  needsDesktopIndex,
  phoneLaunchCommand,
  withDesktopMetadata,
} from "../src/phone";
import { Ringing, decodeRing, notificationIcon } from "../src/desktopAlerts";
import { appBadgeCount, supportsDockBadge } from "../src/notifications";
import { parsePreferences } from "../src/preferences";
import {
  isMainWindowShown,
  supportsTrayIndicator,
  traySummary,
  unreadLabel,
} from "../src/tray";
import { drawIcon, drawPresence, setMainTipsSuppressed, useMainPopup } from "../src/ui";
import { updateProgressPercent } from "../src/appUpdater";
import { drawUpdateProgressRing } from "../src/UpdateDialog";
import {
  ScreenQueue,
  SourceList,
  pickerKind,
  monitors,
  windowIds,
  type DisplaySource,
} from "../src/screen";
import { verifiedList, evaluateSupport, warningText, type SupportList } from "../src/lifecycle";
import { enterpriseRelease, resolveUpdates } from "../src/updatePolicy";
import { buildWorkspaceCache } from "../src/cache";
import { historySQL, snapshotSQL } from "../src/offline";
import type { Room, Message } from "../src/protocol";
import type { Presence, Status } from "../src/protocol";

const room: Room = {
  id: "one",
  name: "Team",
  section: "channels",
  topic: "",
  announcement: "",
  private: false,
  encrypted: false,
  readonly: false,
  favorite: false,
  unread: 0,
};

const sample: Message = {
  id: "message",
  rid: room.id,
  uid: "a",
  author: "Ada",
  text: "Hello",
  time: 5,
  updated: 6,
};

test("SQLite uses parameter-safe strings, skips decrypted content and orders timestamp ties by id", () => {
  const cache = buildWorkspaceCache([room, { ...room, id: "secret", encrypted: true }], null);
  const text = "L'atelier\n.quit\n你好";
  const sql = snapshotSQL(cache, [
    { ...sample, text },
    { ...sample, id: "other", decrypted: true },
    { ...sample, rid: "secret" },
  ]);

  expect(sql.split("INSERT INTO messages").length).toBe(2);
  expect(sql.split("INSERT INTO rooms").length).toBe(2);
  expect(sql.includes(".quit")).toBe(false);
  expect(sql.includes(Buffer.from(text.replaceAll("\n", "\\n")).toString("hex"))).toBe(true);
  const query = historySQL(room.id, {
    query: text,
    before: sample,
    filename: text,
    author: text,
  });

  expect(query).not.toContain(".quit");
  expect(query).toContain("(stamp,mid)<(5,");
  expect(query).toContain("ORDER BY stamp DESC,mid DESC LIMIT 41");
  expect(query).toContain("IS NOT 'rm'");
});

test("mention groups omit broadcasts, oneself, channels and duplicate contacts", () => {
  const peers = ["me", "all", "Here", "alice", "alice", "小明"].map((username, i) => ({
    ...room,
    id: String(i),
    section: "direct" as const,
    username,
  }));

  const result = mentionGroups(
    [{ id: "one", name: "Friends", roomIds: [...peers.map((r) => r.id), "one"] }],
    [room, ...peers],
    "me",
  );

  expect(result[0].insert).toBe("@alice @小明 ");
  expect(spellings("& speling 3 1: spelling, spelling, <bad>, spieling\n")).toEqual([
    "spelling",
    "spieling",
  ]);
});

test("screen source parsing prefers the portal on Wayland and keeps physical X11 bounds", () => {
  expect(pickerKind({ DISPLAY: ":1", XDG_SESSION_TYPE: "x11" }, "linux")).toBe("x11");

  expect(
    pickerKind(
      { DISPLAY: ":1", WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "x11" },
      "linux",
    ),
  ).toBe("portal");
  expect(pickerKind({}, "linux")).toBe("portal");
  expect(pickerKind({ WAYLAND_DISPLAY: "wayland-0" }, "darwin")).toBe("x11");
  expect(pickerKind({ WAYLAND_DISPLAY: "wayland-0" }, "win32")).toBe("x11");
  expect(monitors("Monitors: 2\n 0: +*DP-1 960/200x540/112+140+20 DP-1\n 1: invalid")).toEqual([
    { kind: "screen", id: "DP-1", name: "DP-1", bounds: [140, 20, 1099, 559] },
  ]);

  expect(windowIds("ids: 0x0, 0x15, 0x1a, 0x15")).toEqual(["0x1a", "0x15"]);
});

test("enumeration coalesces requests and drops unavailable windows independently of displays", async () => {
  let time = 100;
  const queries: string[] = [];
  const list = new SourceList(
    async (kind) => {
      queries.push(kind);
      return time === 100 ? [{ name: "Editor", kind, id: "one" } as DisplaySource] : [];
    },

    () => time,
  );

  const a = list.list("window");
  const b = list.list("window");
  expect((await a)[0].name).toBe("Editor");
  expect(await b).toEqual(await a);
  await list.list("screen");
  time = 4100;
  expect(await list.list("window")).toEqual([]);
  expect(queries).toEqual(["window", "screen", "window"]);
  list.dispose();
  expect(await list.list("screen")).toEqual([]);
});

test("screen queue binds to the requesting window, handles cancellations and ignores stale frames", async () => {
  const queue = new ScreenQueue(1000);
  const owner = { window: "main", room: "a", meeting: "m", account: "one" };
  let release!: (value: string) => void;
  let stopped = false;
  const start: string[] = [];
  const first = queue.request(
    owner,
    () => true,
    (signal) =>
      new Promise<string>((resolve) => {
        release = resolve;
        start.push("first");
        signal.addEventListener("abort", () => {
          stopped = true;
        });
      }),
  );

  const duplicate = queue.request(
    owner,
    () => true,
    async () => "wrong",
  );

  const second = queue.request(
    { ...owner, window: "other" },
    () => true,
    async () => {
      start.push("second");
      return "fresh";
    },
  );

  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(start).toEqual(["first"]);
  queue.cancel(owner);
  expect(await first).toBe(null);
  expect(await duplicate).toBe(null);
  expect(await second).toBe("fresh");
  release("stale");
  expect(stopped).toBe(true);
  expect(start).toEqual(["first", "second"]);

  expect(
    await queue.request(
      owner,
      () => false,
      async () => "gone",
    ),
  ).toBe(null);
  const timeout = new ScreenQueue(10);

  expect(
    await timeout.request(
      owner,
      () => true,
      () => new Promise<string>(() => {}),
    ),
  ).toBe(null);
});

test("device labels distinguish a meeting from concurrent workspace capture", () => {
  const use = new MediaUse();
  const roomRelease = use.begin(["microphone"]);
  const callRelease = use.begin(["microphone", "screen"], "standup");
  expect(use.active()).toEqual(["microphone", "screen"]);
  expect(use.details().map((d) => d.meeting)).toEqual([undefined, "standup"]);
  roomRelease();
  roomRelease();
  expect(use.active()).toEqual(["microphone", "screen"]);
  callRelease();
  expect(use.active()).toEqual([]);
});

test("conference links require a matching path, host and call id", () => {
  const valid =
    "rocketchat://conference?host=chat.example.org%2Ftenant&path=conference%2Fabc-1%3Fscheduled%3Dtrue";
  expect(parseDeepLink(valid)).toMatchObject({
    action: "conference",
    callId: "abc-1",
    base: "https://chat.example.org/tenant",
  });

  for (const suffix of [
    "&callId=x",
    "&host=other",
    "&path=other",
    "&callUrl=https://other",
    "#other",
  ]) {
    expect(parseDeepLink(valid + suffix)).toBe(null);
  }

  expect(
    parseDeepLink("rocketchat://conference?host=chat.example.org&path=channel%2Froom"),
  ).toBe(null);
});

test("alert icons require small local raster bytes and a matching media type", () => {
  const image =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const url = "data:image/png;base64," + image;
  expect(notificationIcon(url)).toBe(url);

  for (const input of [
    "https://other.example.org/pic",
    "data:image/gif;base64," + image,
    "data:image/svg+xml;base64," + image,
    "data:image/png;base64," + image.repeat(5000),
  ]) {
    expect(notificationIcon(input)).toBe("");
  }
});

test("overlapping rings stay account-scoped until the last call ends or the user dismisses it", () => {
  const a = { key: "a" };
  const b = { key: "b" };
  let total = 0;
  let pulses = 0;
  const ringing = new Ringing<typeof a>(
    () => pulses++,
    (list) => {
      total = list.length;
    },
  );

  const call = decodeRing({
    action: "ring",
    params: { callId: "call", rid: "general", uid: "peer" },
  })!;
  expect(decodeRing({ action: "ring", params: {} })).toBe(undefined);
  ringing.update(a, call, "self", true);
  ringing.update(a, call, "self", true);
  ringing.update(b, call, "self", true);
  expect(total).toBe(2);
  expect(pulses).toBe(1);
  ringing.update(a, { ...call, action: "join" }, "self", true);
  expect(total).toBe(2);
  ringing.update(a, { ...call, uid: "self", action: "join" }, "self", true);
  expect(total).toBe(1);
  ringing.clear(b, call.rid, call.callId);
  ringing.update(b, call, "self", true);
  expect(total).toBe(0);
  ringing.update(a, { ...call, callId: "next" }, "self", true);
  expect(pulses).toBe(2);
  ringing.update(a, { ...call, callId: "next", action: "end" }, "self", true);
  expect(total).toBe(0);
  ringing.clear();
});

test("presence icons use the DM sidebar colors at both avatar and standalone sizes", () => {
  const colors = { online: "#22be88", away: "#b08c30", busy: "#c75765", offline: "#8b9098" };

  for (const size of [10, 12]) {
    const ctx = new OffscreenCanvas(size, size).getContext("2d");

    for (const status of ["online", "away", "busy", "offline"] as const) {
      ctx.save();
      drawPresence(ctx, status, size);
      expect(ctx.fillStyle).toBe(colors[status]);
      ctx.restore();
    }
  }
});

test("platform unread indicators separate macOS Dock badges from Windows and Linux tray icons", () => {
  expect(supportsDockBadge("macos")).toBe(true);
  expect(supportsDockBadge("windows")).toBe(false);
  expect(supportsDockBadge("linux")).toBe(false);

  expect(supportsTrayIndicator("windows")).toBe(true);
  expect(supportsTrayIndicator("linux")).toBe(true);
  expect(supportsTrayIndicator("macos")).toBe(false);

  expect(appBadgeCount(7, true, "macos")).toBe(7);
  expect(appBadgeCount("dot", true, "macos")).toBe(1);
  expect(appBadgeCount(0, true, "macos")).toBe(0);
  expect(appBadgeCount(7, false, "macos")).toBe(0);

  expect(appBadgeCount(7, true, "windows")).toBe(0);
  expect(appBadgeCount("dot", true, "windows")).toBe(0);
  expect(appBadgeCount(7, true, "linux")).toBe(0);
  expect(appBadgeCount("dot", true, "linux")).toBe(0);

  expect(parsePreferences({ dockBadge: "off", trayMode: "blink" })).toEqual({
    dockBadge: "off",
    trayMode: "blink",
  });

  expect(parsePreferences({ dockBadge: "invalid" })).toEqual({});
});

test("sidebar update progress ring calculates clamped percentages and renders progress and ready strokes", () => {
  expect(updateProgressPercent(null)).toBe(undefined);
  expect(updateProgressPercent({ received: 40 })).toBe(undefined);
  expect(updateProgressPercent({ received: 0, total: 100 })).toBe(0);
  expect(updateProgressPercent({ received: 42, total: 100 })).toBe(42);
  expect(updateProgressPercent({ received: 140, total: 100 })).toBe(100);

  const ctx = new OffscreenCanvas(30, 30).getContext("2d");
  drawUpdateProgressRing(ctx, 30, 30, 0);
  expect(ctx.strokeStyle).toBe("rgba(241, 243, 247, 0.16)");

  drawUpdateProgressRing(ctx, 30, 30, 45);
  expect(ctx.strokeStyle).toBe("#f1f3f7");

  drawUpdateProgressRing(ctx, 30, 30, 100);
  expect(ctx.strokeStyle).toBe("#f1f3f7");

  const readyCtx = new OffscreenCanvas(24, 24).getContext("2d");
  drawIcon(readyCtx, "downloadCheck", 24, 24, "#f1f3f7");
  expect(readyCtx.strokeStyle).toBe("#f1f3f7");
  expect(readyCtx.fillStyle).toBe("#f1f3f7");
});

test("tray shows connection loss ahead of offline presence and retains enabled unread counts", () => {
  const w = {
    status: signal<Status>("reconnecting"),
    presence: signal<Presence>("offline"),
    cachedOffline: signal(true),
  };

  expect(traySummary([w], 2, true)).toBe(
    ["Rocket Chat NSH", t("desk.lost"), unreadLabel(2)].join(" · "),
  );

  w.status.set("connected");
  expect(traySummary([w], 2, false)).toBe("Rocket Chat NSH · " + t("presence.offline"));
});

test("tray menu Show returns early only when the main window is already shown", () => {
  expect(isMainWindowShown(false, { visible: true, minimized: false })).toBe(true);
  expect(isMainWindowShown(true, { visible: true, minimized: false })).toBe(false);
  expect(isMainWindowShown(false, { visible: false, minimized: false })).toBe(false);
  expect(isMainWindowShown(false, { visible: true, minimized: true })).toBe(false);
  expect(isMainWindowShown(false, null)).toBe(false);
  expect(isMainWindowShown(false, undefined)).toBe(false);
});

test("suppressing main tooltips closes active main popups and reports whether any were open", () => {
  const open = signal(false);

  useMainPopup(open, () => open.set(false));
  expect(setMainTipsSuppressed(true)).toBe(false);
  expect(setMainTipsSuppressed(false)).toBe(false);
  open.set(true);
  expect(setMainTipsSuppressed(true)).toBe(true);
  expect(open()).toBe(false);
  expect(setMainTipsSuppressed(true)).toBe(false);
  expect(setMainTipsSuppressed(false)).toBe(false);
});

test("app controls enforce the room, message context, permissions and hidden actions", () => {
  const b = {
    appId: "poll",
    context: "messageAction" as const,
    actionId: "vote",
    labelI18n: "Vote",
    when: {
      roomTypes: ["public_channel"],
      messageActionContext: ["threads"],
      hasOneRole: ["user"],
      hasAllPermissions: ["view"],
    },
  };

  const visible = (r: Room, hidden: string[] = [], thread = true, allowed = true) =>
    filterButton(b, "messageAction", r, ["user"], () => allowed, hidden, thread);
  expect(visible(room)).toBe(true);
  expect(visible(room, ["poll/vote"])).toBe(false);
  expect(visible(room, [], false)).toBe(false);
  expect(visible(room, [], true, false)).toBe(false);
  expect(visible({ ...room, private: true })).toBe(false);
  expect(visible({ ...room, encrypted: true })).toBe(false);
  expect(validForm({ appId: "other", id: "view", blocks: [] }, "poll")).toBe(false);
});

test("support links use only ids, reject token parameters and limit HTTP to the workspace origin", () => {
  const base = "http://chat.example.org/sub";
  expect(supportLink("help", base, "me", "a+b")).toBe(base + "/help?uid=me&rid=a%2Bb");

  for (const url of [
    "http://elsewhere.test",
    "javascript:alert(1)",
    "https://me@elsewhere.test",
    "https://example.org/?authToken=hidden",
    "https://example.org/#secret",
  ]) {
    expect(safeComponentUrl(url, base)).toBe(undefined);
  }
});

test("version notices use scoped exceptions, countdowns, role filters and fallback language", () => {
  const list: SupportList = {
    enforcementStartDate: "2026-01-01T00:00:00Z",
    versions: [{ version: "9.1.0", expiration: "2026-03-01T00:00:00Z" }],
    exceptions: {
      domain: "chat.example.org",
      uniqueId: "org",
      versions: [{ version: "sha-abc123", expiration: "2026-04-01T00:00:00Z" }],
    },

    messages: [
      { remainingDays: 2, roles: ["admin"], title: "admin" },
      { remainingDays: 5, title: "all" },
    ],

    i18n: {
      en: { admin: "Admin: {{instance_ws_name}}", all: "{{remaining_days}} days" },
      "zh-CN": { all: "还有 {{remaining_days}} 天" },
    },
  };

  const now = Date.parse("2026-02-27T01:00:00Z");
  const site = { version: "9.1.4", uniqueId: "other", hash: "abc123def" };
  const base = "https://chat.example.org/team";
  const check = evaluateSupport(list, site, base, now)!;
  expect(check.days).toBe(2);

  expect(warningText(list, check, site, base, "Team", ["admin"], "zh-CN", now)?.text).toBe(
    "Admin: Team",
  );

  expect(warningText(list, check, site, base, "Team", [], "zh-CN", now)?.text).toBe(
    "还有 2 天",
  );

  const march = Date.parse("2026-03-02T00:00:00Z");
  expect(evaluateSupport(list, site, base, march)?.expired).toBe(true);
  expect(evaluateSupport(list, { ...site, uniqueId: "org" }, base, march)?.expired).toBe(false);

  expect(
    evaluateSupport(list, { ...site, uniqueId: "org" }, "https://other.test", march)?.expired,
  ).toBe(true);
  expect(evaluateSupport(list, { version: "9.2.0" }, base, march)?.expired).toBe(false);
});

test("version lists accept signed data from the expected key only", async () => {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const keys = await crypto.subtle.generateKey(
    { ...algorithm, publicExponent: new Uint8Array([1, 0, 1]), modulusLength: 2048 },
    true,
    ["sign", "verify"],
  );

  const encode = (data: Uint8Array) =>
    Buffer.from(data)
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  const key = encode(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)));
  const payload = { versions: [{ version: "9.1.2", expiration: "2027-07-01T00:00:00Z" }] };
  const sign = async (body: object) => {
    const data = [{ alg: "RS256" }, body]
      .map((o) => encode(new TextEncoder().encode(JSON.stringify(o))))
      .join(".");
    const signature = await crypto.subtle.sign(
      algorithm.name,
      keys.privateKey,
      new TextEncoder().encode(data),
    );

    return data + "." + encode(new Uint8Array(signature));
  };

  const valid = await sign(payload);
  expect(await verifiedList(valid, key)).toEqual(payload);
  expect(await verifiedList(valid)).toBe(undefined);
  const noExceptions = await sign({ ...payload, exceptions: {} });
  expect(await verifiedList(noExceptions, key)).toEqual(payload);
  expect(await verifiedList(noExceptions)).toBe(undefined);

  for (const exceptions of [
    [],
    false,
    "invalid",
    { domain: "chat.example.org" },
    { versions: [{}] },
  ]) {
    expect(await verifiedList(await sign({ ...payload, exceptions }), key)).toBe(undefined);
  }

  expect(await verifiedList("header.invalid.signature", key)).toBe(undefined);
});

test("Linux menu comments and categories follow the package only on NSH-generated launchers", () => {
  const header = "[Desktop Entry]\n";
  const comment =
    "Comment=Unofficial OSX, Windows, and Linux Desktop Clients for Rocket.Chat Nsh\n";
  const categories = "Categories=GTK;Network;InstantMessaging;\n";
  const body = "Type=Application\nExec=RocketChatNSH %u\nX-NSH-Generated=true\n";
  const expected = header + comment + categories + body;
  expect(withDesktopMetadata(header + body)).toBe(expected);
  expect(withDesktopMetadata(header + "Categories=Utility;\n" + body)).toBe(expected);
  expect(withDesktopMetadata(header + "Comment=Previous\n" + categories + body)).toBe(expected);
  expect(withDesktopMetadata(expected)).toBe(expected);

  const action = "\n[Desktop Action Open]\nComment=Open chat\n";
  expect(withDesktopMetadata(header + body + action)).toBe(expected + action);
  const custom = header + "Comment=Custom\nCategories=Office;\nExec=custom %u\n";
  expect(withDesktopMetadata(custom)).toBe(custom);
});

test("Linux phone links use the installed or portable launcher and reject unrelated commands", () => {
  const header = "[Desktop Entry]\nType=Application\nMimeType=x-scheme-handler/rocketchat;\n";
  const system = header + "StartupWMClass=io.github.ywenhao.rocketchatnsh\n";
  const generated = header + "X-NSH-Generated=true\n";
  for (const command of [
    "RocketChatNSH %u",
    "/usr/bin/RocketChatNSH %U",
    '"/opt/Rocket Chat NSH/RocketChatNSH" %u',
  ]) {
    expect(phoneLaunchCommand(system + "Exec=" + command)).toBe(command);
    expect(phoneLaunchCommand(generated + "Exec=" + command)).toBe(command);
  }

  const exec = "Exec=RocketChatNSH %u";
  for (const entry of [
    header + exec,
    system + "Hidden=true\n" + exec,
    system + "Exec=other %u",
    system + "Exec=RocketChatNSH --extra %u",
    system + "Exec=RocketChatNSH %f",
    system + "[Desktop Action Open]\n" + exec,
    generated + "X-NSH-Development=true\n" + exec,
    system.replace("handler/rocketchat", "handler/other") + exec,
  ]) {
    expect(phoneLaunchCommand(entry)).toBe("");
  }
});

test("Linux protocol registration indexes only an unindexed NSH desktop entry", () => {
  const entry = "X-NSH-Generated=true\nMimeType=x-scheme-handler/rocketchat;\n";
  const other = "[MIME Cache]\nx-scheme-handler/rocketchat=other.desktop;";
  expect(needsDesktopIndex(entry, other)).toBe(true);

  expect(needsDesktopIndex(entry, other + "io.github.ywenhao.rocketchatnsh.desktop;\n")).toBe(
    false,
  );

  expect(needsDesktopIndex(entry.replace("rocketchat", "tel"), "")).toBe(false);
  expect(needsDesktopIndex(entry.replace("true", "false"), "")).toBe(false);

  expect(
    needsDesktopIndex(entry, "x-scheme-handler/tel=io.github.ywenhao.rocketchatnsh.desktop;"),
  ).toBe(true);
});

test("AppImage links survive unmount without changing other launchers or accepting field codes", () => {
  const mount = "/tmp/.mount_Rocket123";
  const image = "/home/test/应用程序/Rocket Chat NSH.AppImage";
  const prefix = mount + "/usr/lib/io.github.ywenhao.rocketchatnsh/";
  const runner = prefix + "RocketChatNSH";
  const entry =
    "X-NSH-Generated=true\nExec=" +
    runner +
    " %u\nTryExec=" +
    runner +
    "\nIcon=" +
    prefix +
    "io.github.ywenhao.rocketchatnsh.png\n";
  const fixed = appImageEntry(entry, image, mount);
  const header = "[Desktop Entry]\nType=Application\nMimeType=x-scheme-handler/rocketchat;\n";
  for (const launcher of [entry, fixed]) {
    expect(phoneLaunchCommand(header + launcher, image, mount)).toBe('"' + image + '" %u');
  }

  expect(fixed).toBe(
    'X-NSH-Generated=true\nExec="' +
      image +
      '" %u\nTryExec=' +
      image +
      "\nIcon=io.github.ywenhao.rocketchatnsh\n",
  );

  expect(appImageEntry(entry, image, mount, false)).toBe(
    'X-NSH-Generated=true\nExec="' +
      image +
      '" %u\nTryExec=' +
      image +
      "\nIcon=" +
      prefix +
      "io.github.ywenhao.rocketchatnsh.png\n",
  );

  expect(appImageEntry(entry, image, mount + "/")).toBe(fixed);
  expect(appImageEntry(fixed, image, mount)).toBe(fixed);
  expect(appImageEntry(entry, image, "/")).toBe(entry);
  expect(appImageEntry(entry, image, "/tmp/another")).toBe(entry);
  const custom = entry.replace("true", "false");
  expect(appImageEntry(custom, image, mount)).toBe(custom);

  for (const bad of [
    "relative.AppImage",
    "/tmp/%u.AppImage",
    '/tmp/a".AppImage',
    "/tmp/\n.AppImage",
  ]) {
    expect(appImageEntry(entry, bad, mount)).toBe(entry);
  }
});

test("offline filename filter queries attachment fields only and enterprise GitHub updater pins repo path", () => {
  const sql = historySQL(room.id, { filename: "title" });
  expect(sql).toContain("json_each(payload,'$.files')");
  expect(sql).toContain("json_extract(value,'$.title')");
  expect(sql).not.toContain("json_extract(payload,'$.files'),''");

  const gh = resolveUpdates({ canUpdate: true }, { github: "Acme/Client" });

  expect(gh).toEqual({
    kind: "enterprise",
    origin: "https://github.com",
    pathPrefix: "/acme/client/",
  });

  expect(resolveUpdates({ canUpdate: true }, { github: "Acme/.." })).toEqual({
    kind: "disabled",
  });

  if (gh.kind === "enterprise") {
    expect(
      enterpriseRelease(
        "https://github.com/Acme/Client/releases/tag/v1",
        gh.origin,
        gh.pathPrefix,
      ),
    ).toBe("https://github.com/Acme/Client/releases/tag/v1");
    expect(
      enterpriseRelease(
        "https://github.com/other/repo/releases/tag/v1",
        gh.origin,
        gh.pathPrefix,
      ),
    ).toBe("");
  }
});
