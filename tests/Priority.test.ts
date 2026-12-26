import { mkdir, rmdir, unlink, writeFile } from "fs/promises";
import process from "process";
import { test, expect } from "nsh/test";
import { AccessApi, assignment, permitted, validAttribute } from "../src/access";
import { RoomActivity } from "../src/activity";
import {
  MediaUse,
  certificate,
  certificateDetails,
  coordinates,
  captureOptions,
  defaults,
  validDevice,
} from "../src/devices";
import { IdleTracker, systemState } from "../src/idle";
import { combineWorkspaceAddresses } from "../src/workspaceAddresses";
import {
  clearLogs,
  errorSummary,
  filterNewRuntimeErrors,
  logEntries,
  logEvent,
  listenForErrors,
  parseRuntimeLogErrors,
  reportEndpoint,
  rotatedLogPath,
  sanitizeLogText,
  syncRuntimeLogFile,
} from "../src/logger";
import type { Request } from "../src/management";
import { locationText, roomIndex, reason, type Presence } from "../src/protocol";
import { appLink, displayMessage } from "../src/richText";
import { passwordPayload, loginPayload, parseAuthReturn, loginPage } from "../src/sso";
import { fileValidator, uploadStream } from "../src/transfers";
import { setupData } from "../src/SetupPanel";

test("trusted login origin and path, challenge payloads and private callback diagnostics", () => {
  const base = "https://host.example:8800/team";
  const raw =
    "rocketchat://auth?type=saml&host=host.example:8800/team&credentialToken=single%2Fvalue";
  expect(parseAuthReturn(raw, base, "saml")).toEqual({ kind: "saml", token: "single/value" });
  expect(
    parseAuthReturn(
      "https://go.rocket.chat/auth?type=saml&host=host.example:8800/team&credentialToken=single%2Fvalue",
      base,
      "saml",
    ),
  ).toEqual({ kind: "saml", token: "single/value" });
  expect(
    parseAuthReturn(
      "rocketchat:///AUTH?host=host.example:8800/team&token=tok1&userId=u1&secure=yes",
      base,
    ),
  ).toEqual({ kind: "resume", token: "tok1", uid: "u1" });
  expect(
    parseAuthReturn(
      "rocketchat://auth?host=local.test:3000&token=tok2&userId=u2&secure=no",
      "http://local.test:3000",
    ),
  ).toEqual({ kind: "resume", token: "tok2", uid: "u2" });

  for (const url of [
    raw + "&token=extra",
    raw + "&host=host.example",
    raw.replace("8800", "8801"),
    raw.replace("/team", "/foo"),
    raw.replace("rocketchat:", "https:"),
    raw + "#part",
    raw.replace("single", "%0D"),
  ]) {
    expect(parseAuthReturn(url, base)).toBe(undefined);
  }

  expect(parseAuthReturn(raw, base, "google")).toBe(undefined);
  expect(sanitizeLogText(raw)).not.toContain("single");

  expect(passwordPayload("user", "test", undefined, "ldap")).toEqual({
    ldap: true,
    username: "user",
    ldapPass: "test",
    ldapOptions: {},
  });

  expect(passwordPayload("user", "test", "123", "crowd")).toEqual({
    totp: { code: "123", login: { crowd: true, username: "user", crowdPassword: "test" } },
  });

  expect(loginPayload({ kind: "saml", token: "ticket" }, "123")).toEqual({
    totp: { code: "123", login: { saml: true, credentialToken: "ticket" } },
  });

  expect(loginPage(base, { name: "saml", label: "Login", provider: "tenant" }).url).toContain(
    "/team/_saml/authorize/tenant/",
  );

  expect(loginPage(base).url).toBe(base + "/login?loginClient=desktop");
});

test("untrusted schemes and encoded line breaks are never forwarded, locations use GeoJSON order", () => {
  for (const raw of [
    "file:///bad",
    "javascript:1",
    "data:text/plain,test",
    "mailto:a@b.c?subject=one%0d%0atwo",
    "mailto:a@b.c?attachment=/tmp",
    "sms:--dial",
    "geo:foo",
    "xmpp://a@b",
  ]) {
    expect(appLink(raw)).toBe(undefined);
  }

  for (const raw of [
    "mailto:contact@example.org",
    "geo:35.6,98",
    "sms:+12025550100",
    "xmpp:demo@example.org",
  ]) {
    expect(appLink(raw)).toBe(raw);
  }

  expect(coordinates("30.125", "-123.4")).toEqual([-123.4, 30.125]);

  for (const lat of ["", "nan", "-91", "1e8", "90.1"]) {
    expect(coordinates(lat, "42")).toBe(null);
  }

  expect(coordinates("15", "181")).toBe(null);
  const display = locationText({ type: "Point", coordinates: [-123.4, 30.125] });
  expect(JSON.stringify(displayMessage(display))).toContain('"url":"geo:30.125,-123.4"');
  expect(locationText({ type: "Point", coordinates: [300, 1] })).toBe("");
});

test("media activity holds each recording independently and drops all timers when a room closes", () => {
  const media = new MediaUse();
  const release = media.begin(["microphone", "camera"]);
  const stop = media.begin(["screen", "microphone"]);
  expect(media.active()).toEqual(["microphone", "camera", "screen"]);
  release();
  release();
  expect(media.active()).toEqual(["microphone", "screen"]);
  stop();
  expect(media.active()).toEqual([]);
  const sent: string[][] = [];
  const activity = new RoomActivity((rid, actions) => sent.push([rid, ...actions]));
  activity.startUpload("one");
  activity.startRecording("one");
  activity.typing("one");
  activity.finishRecording("one");
  activity.close();
  expect(sent).toEqual([
    ["one", "user-uploading"],
    ["one", "user-recording", "user-uploading"],
    ["one", "user-uploading"],
    ["one"],
  ]);

  expect(validDevice("microphone", "-bad")).toBe(false);
  expect(validDevice("microphone", "source.monitor")).toBe(false);
  expect(validDevice("camera", "../../video0")).toBe(false);
  expect(captureOptions("audio", defaults, "x.wav")).not.toContain("v4l2");

  expect(captureOptions("video", { ...defaults, camera: "video2" }, "x.webm")).toContain(
    "/dev/video2",
  );
});

test("desktop lock and suspend overlap, preserve manual status and release delayed away requests", async () => {
  let presence: Presence = "online";
  const calls: Presence[] = [];
  let finish!: () => void;
  const tracker = new IdleTracker(
    () => [
      {
        key: "one",
        presence: () => presence,
        canSetStatus: () => true,
        changeStatus: async (change) => {
          calls.push(change.status);

          if (calls.length === 1) {
            await new Promise<void>((r) => {
              finish = r;
            });
          }

          presence = change.status;
          return true;
        },
      },
    ],

    5,
    () => 500,
  );

  expect(
    systemState(
      "/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)",
      "ActiveChanged",
    ),
  ).toBe(true);

  expect(
    systemState("org.freedesktop.login1.Manager.PrepareForSleep (false,)", "PrepareForSleep"),
  ).toBe(false);
  expect(systemState("unrelated (true,)", "ActiveChanged")).toBe(undefined);
  const first = tracker.systemEvent("desktop", true);
  await tracker.systemEvent("desktop", false);
  finish();
  await first;
  expect(calls).toEqual(["away", "online"]);
  await tracker.systemEvent("desktop", true);
  await tracker.systemEvent("suspend", true);
  await tracker.systemEvent("suspend", false);
  tracker.touch();
  expect(calls).toHaveLength(3);
  tracker.noteManualStatus("one");
  presence = "busy";
  await tracker.systemEvent("desktop", false);
  expect(calls).toHaveLength(3);
  tracker.setMinutes(0);
  presence = "online";
  await tracker.systemEvent("desktop", true);
  expect(calls).toHaveLength(3);
});

test("multipart uploads emit byte-based progress but never claim server confirmation", async () => {
  const p: number[] = [];
  const file = new File([new Uint8Array(151000)], 'quoted".txt', { type: "text/plain" });
  const { body, type } = uploadStream(file, (v) => p.push(v));
  const all = await new Response(body).bytes();
  const text = new TextDecoder().decode(all);
  expect(text).toContain('filename="quoted%22.txt"');
  expect(text.endsWith("--" + type.split("=")[1] + "--\r\n")).toBe(true);
  expect(p).toEqual([0, 43, 86, 99]);
  const headers = new Headers({
    ETag: 'W/"weak"',
    "Last-Modified": "Mon, 21 Dec 2026 10:00:00 GMT",
  });

  expect(fileValidator(headers)).toBe(headers.get("last-modified"));
  headers.set("etag", '"strong"');
  expect(fileValidator(headers)).toBe('"strong"');
});

test("room visibility only follows confirmed subscriptions and the wizard rejects stale select values", () => {
  const status = ["PENDING", "REQUESTED", "DENIED", "REJECTED", "BANNED", "INVITED", "JOINED"];

  expect(
    roomIndex(
      status.map((_id) => ({ _id, t: "c", name: _id })),
      status.map((s) => ({ rid: s, status: s })),
    ).map((r) => r.id),
  ).toEqual(["JOINED"]);
  const fields = [
    { _id: "Site_Name", value: "Site" },
    { _id: "Size", value: "1", values: [{ key: "1" }, { key: "2" }] },
  ];

  expect(setupData(fields, { Site_Name: " Site ", Size: "2" })).toEqual([
    { _id: "Size", value: "2" },
  ]);

  expect(setupData(fields, { Site_Name: " Site ", Size: "3" })).toBe(undefined);
});

test("access definitions protect in-use values and preview validates room attributes before replacement", async () => {
  const attrs = [{ key: "region", values: ["west", "east"] }];
  expect(validAttribute({ key: "__proto__", values: ["x"] })).toBe(false);
  expect(assignment([...attrs, ...attrs])).toBe(undefined);
  expect(permitted([], attrs, ["region"])).toBe(false);
  expect(permitted(attrs, attrs, ["team"])).toBe(false);
  expect(permitted([{ key: "region", values: ["invalid"] }], attrs, [])).toBe(false);
  const definition = { ...attrs[0], _id: "def" };
  const writes: unknown[] = [];
  const fake: Request = async <T>(
    url: string,
    data?: object,
    _?: AbortSignal,
    method?: string,
  ) => {
    if (method || data) {
      writes.push([url, data, method]);
    }

    if (url.endsWith("is-in-use")) {
      return { inUse: true } as T;
    }

    if (url.startsWith("abac/attributes.list")) {
      return { attributes: attrs, requiredKeys: ["region"] } as T;
    }

    if (url === "abac/rooms.evaluateMembership") {
      return { count: 1, checked: 1, members: [{ _id: "user", verdict: "nonCompliant" }] } as T;
    }

    return definition as T;
  };

  const api = new AccessApi(fake);
  const signal = new AbortController().signal;

  for (const remove of [true, false]) {
    const e = await api
      .save({ key: "region", values: ["west"] }, definition, remove, signal)
      .then(() => null, reason);
    expect(e?.key).toBe("error.attributeUsed");
  }

  expect(writes).toEqual([]);
  expect((await api.preview("a/b", attrs, signal)).members[0].verdict).toBe("nonCompliant");
  await api.assign("a/b", attrs, signal);
  expect(writes).toEqual([
    [
      "abac/rooms.evaluateMembership",
      { rid: "a/b", attributes: { region: ["east", "west"] } },
      undefined,
    ],

    ["abac/rooms/a%2Fb/attributes", { attributes: { region: ["east", "west"] } }, undefined],
  ]);
});

test("deployment addresses retain package priority without importing credentials or unrelated policy", () => {
  const personal = { url: "https://company.example/one", title: "local" };
  const list = combineWorkspaceAddresses(
    [personal, { ...personal, url: "http://intranet" }],
    [
      [
        { url: personal.url + "/", title: "Company", token: "not imported" },
        "https://bad:pass@host.test",
        "javascript:invalid",
      ],

      [personal, { url: "https://company.example/two", title: "Team" }],
    ],
  );

  expect(list).toEqual([
    { ...personal, title: "Company", policy: "installed" },
    { url: "https://company.example/two", title: "Team", policy: "managed" },
    { ...personal, url: "http://intranet" },
  ]);

  expect(combineWorkspaceAddresses([], ["ignored", null])).toEqual([]);
});

test("error reporting is opt-in and includes only counts, platform and version", () => {
  expect(reportEndpoint()).toBe(undefined);

  for (const url of [
    "https://x.example/?secret=value",
    "http://x.example",
    "https://name:pass@x.example",
    "https://x.example/#part",
  ]) {
    expect(reportEndpoint({ errorReportUrl: url })).toBe(undefined);
  }

  expect(reportEndpoint({ errorReportUrl: "https://x.example/errors" })).toBe(
    "https://x.example/errors",
  );

  const handlers = new Map<string, () => void>();
  const stop = listenForErrors({
    addEventListener: (name, fn) => handlers.set(name, fn),
    removeEventListener: (name) => handlers.delete(name),
  });

  const before = errorSummary().counts.app ?? 0;
  handlers.get("error")?.();
  handlers.get("unhandledrejection")?.();
  logEvent("error", "app", "private text", "https://internal.example");
  expect(errorSummary().counts.app).toBe(before + 3);
  expect(JSON.stringify(errorSummary())).not.toContain("private");
  expect(JSON.stringify(errorSummary())).not.toContain("internal");

  expect(
    sanitizeLogText(
      JSON.stringify({
        "X-Auth-Token": "private",
        authorization: "Bearer private",
        k: "private",
      }),
    ),
  ).not.toContain("private");
  stop();
  expect(handlers.size).toBe(0);
  listenForErrors({})();
});

test("runtime rolling log ingestion parses uncaught exceptions, rejections and panics with sanitization and deduplication", async () => {
  expect(rotatedLogPath("/tmp/logs/app.log")).toBe("/tmp/logs/app.1.log");
  expect(rotatedLogPath("C:\\app\\logs\\app.log")).toBe("C:\\app\\logs\\app.1.log");

  const base = Date.now() + 2000;
  const now = base + 30_000;
  const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();

  const parsed = parseRuntimeLogErrors(
    [
      `${iso(0)} INFO  js: signed in`,
      `${iso(10)} WARN  nsh_engine: slow layout`,
      `${iso(20)} ERROR rustls_platform_verifier: noise error`,
      `${iso(30)} ERROR js: uncaught exception: TypeError: bad authToken=topsecret123`,
      "          at loadRoom (src/workspace.ts:42:11)",
      "          at onTimer (App.tsx:108:5)",
      `${iso(30)} ERROR js: unhandled rejection: Error: https://alice:pw999@chat.example/api?token=xyz`,
      "          at fetchProfile (src/protocol.ts:91:7)",
      `${iso(40)} ERROR panic: thread 'main' panicked at crates/host/src/lib.rs:12:5`,
      "          stack backtrace:",
      "          0: host::run",
      "          1: frame_1",
      "          2: frame_2",
      "          3: frame_3",
      "          4: frame_4_clipped",
      `${new Date(base - 8 * 24 * 60 * 60 * 1000).toISOString()} ERROR js: uncaught exception: too old`,
    ].join("\n"),
    now,
  );

  expect(parsed).toHaveLength(3);
  expect(parsed[0].target).toBe("js");
  expect(parsed[0].message).toContain("[runtime:js] uncaught exception:");
  expect(parsed[0].message).toContain("at loadRoom (src/workspace.ts:42:11)");
  expect(parsed[0].message).not.toContain("topsecret123");

  expect(parsed[1].target).toBe("js");
  expect(parsed[1].message).toContain("[runtime:js] unhandled rejection:");
  expect(parsed[1].message).not.toContain("alice:pw999");
  expect(parsed[1].message).not.toContain("xyz");

  expect(parsed[2].target).toBe("panic");
  expect(parsed[2].message).toContain("[runtime:panic] thread 'main' panicked");
  expect(parsed[2].message).not.toContain("frame_4_clipped");

  // Same-millisecond burst cursor filtering
  const first = filterNewRuntimeErrors(parsed.slice(0, 1), { time: 0, count: 0 });
  expect(first.fresh).toHaveLength(1);
  expect(first.nextCursor).toEqual({ time: base + 30, count: 1 });

  const second = filterNewRuntimeErrors(parsed, first.nextCursor);
  expect(second.fresh).toHaveLength(2);
  expect(second.fresh[0].message).toContain("unhandled rejection");
  expect(second.nextCursor).toEqual({ time: base + 40, count: 1 });

  // End-to-end file sync with rotated app.1.log + app.log
  const dir = `${process.cacheDir ?? process.dataDir}/rc-runtime-log-test`;
  const logFile = `${dir}/app.log`;
  const rotated = `${dir}/app.1.log`;
  await mkdir(dir, { recursive: true });

  try {
    clearLogs();
    await writeFile(
      rotated,
      [
        `${iso(100)} ERROR js: uncaught exception: rotated failure password=s1`,
        "          at boot (App.tsx:10:2)",
      ].join("\n"),
    );
    await writeFile(
      logFile,
      [
        `${iso(200)} ERROR js: unhandled rejection: active failure cookie=c1`,
        `${iso(200)} ERROR panic: active panic`,
      ].join("\n"),
    );

    const beforeCount = errorSummary().counts.app ?? 0;
    const imported1 = await syncRuntimeLogFile({ logFile, now });
    expect(imported1).toBe(3);
    expect(errorSummary().counts.app).toBe(beforeCount + 3);
    expect(JSON.stringify(errorSummary())).not.toContain("rotated");
    expect(JSON.stringify(errorSummary())).not.toContain("active");

    const texts = logEntries()
      .map((e) => e.message)
      .join("\n");
    expect(texts).toContain("rotated failure");
    expect(texts).not.toContain("s1");
    expect(texts).not.toContain("c1");

    // Re-sync without file changes imports nothing
    expect(await syncRuntimeLogFile({ logFile, now })).toBe(0);

    // Appending a new error imports only the newly added line
    await writeFile(
      logFile,
      [
        `${iso(200)} ERROR js: unhandled rejection: active failure cookie=c1`,
        `${iso(200)} ERROR panic: active panic`,
        `${iso(300)} ERROR js: uncaught exception: appended crash`,
      ].join("\n"),
    );
    expect(await syncRuntimeLogFile({ logFile, now })).toBe(1);
    expect(errorSummary().counts.app).toBe(beforeCount + 4);

    // Clearing logs advances watermark past older timestamps
    clearLogs();
    const pastNow = Date.now();
    await writeFile(
      logFile,
      `${new Date(pastNow - 5000).toISOString()} ERROR js: uncaught exception: before clear\n`,
    );
    expect(await syncRuntimeLogFile({ logFile, now: pastNow })).toBe(0);
  } finally {
    await unlink(logFile).catch(() => {});
    await unlink(rotated).catch(() => {});
    await rmdir(dir).catch(() => {});
    clearLogs();
  }
});

test("certificate diagnostics use only the verified leaf, with normalized dates and a SHA-256 fingerprint", async () => {
  const info = await certificateDetails(
    "chat.example.org:8443",
    [
      "0",
      "Subject:CN = example.org",
      "Issuer:CN = Issuer",
      "Start date:Jan  8 13:00:00 2026 GMT",
      "Expire date:Feb 17 10:11:12 2027 GMT",
      "Cert:-----BEGIN CERTIFICATE-----",
      "YWJj",
      "-----END CERTIFICATE-----",
      "Subject:CN = Intermediary",
      "Expire date:never",
      "-----BEGIN CERTIFICATE-----",
      "YQ==",
      "-----END CERTIFICATE-----",
    ].join("\r\n"),
  );

  expect(info).toEqual({
    host: "chat.example.org:8443",
    subject: "CN = example.org",
    issuer: "CN = Issuer",
    validFrom: "2026-01-08 13:00:00 UTC",
    validUntil: "2027-02-17 10:11:12 UTC",
    fingerprint:
      "BA:78:16:BF:8F:01:CF:EA:41:41:40:DE:5D:AE:22:23:B0:03:61:A3:96:17:7A:9C:B4:10:FF:61:F2:00:15:AD",
  });

  expect(await certificate("http://chat.example.org", new AbortController().signal)).toBe(
    undefined,
  );

  for (const value of [
    "Subject:spoof",
    "-----BEGIN CERTIFICATE-----?-----BEGIN CERTIFICATE-----YQ==-----END CERTIFICATE-----",
    "-----BEGIN CERTIFICATE-----A=B=-----END CERTIFICATE-----",
    "-----BEGIN CERTIFICATE-----ABC-----END CERTIFICATE-----",
  ]) {
    expect(
      await certificateDetails("chat", value).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  }
});
