import { expect, test, type OpenOptions } from "nsh/test";
import zh from "../locales/zh-CN.json";
import config from "../nsh.json";
import { resolveUpdates, enterpriseRelease } from "../src/updatePolicy";
import {
  hostPlatform,
  fixtureFile,
  desktop,
  preferences,
  signedIn,
  base,
  v1,
  user,
  routes,
  editPrivateAccess,
} from "./appTestHarness";

test("document window keeps only the newest request, restores and clears closed previews", async () => {
  const files = ["slow", "latest"].map((id, i) => ({
    _id: id,
    rid: "one",
    ts: 100 + i,
    u: user,
    file: { _id: id, name: id + ".txt", type: "text/plain", size: 40 },
    attachments: [
      {
        type: "file",
        title: id + ".txt",
        title_link: "/file-upload/" + id + "/" + id + ".txt",
      },
    ],
  }));

  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: files } },
      "https://chat.example.org/tenant/file-upload/slow/slow.txt": {
        delay: 2500,
        body: "previous contents",
      },

      "https://chat.example.org/tenant/file-upload/latest/latest.txt": { body: "new contents" },
    },
  });

  const openDoc = (id: string) => app.press("id:message-" + id + " >> id:file-preview-doc");
  await openDoc("slow");
  await app.waitFor("id:document-viewer");
  await app.press("id:doc-minimize");
  expect(app.window("document").state()?.minimized).toBe(true);
  await openDoc("latest");
  await app.waitFor("text:new contents");
  expect(app.windowIds()).toEqual(["main", "document"]);
  expect(app.window("document").state()?.minimized).toBe(false);
  await app.wait(2600);
  expect(app.texts()).not.toContain("previous contents");
  await app.hover("id:doc-minimize");
  await app.wait(80);
  await app.hover("id:doc-maximize");
  await app.wait(350);
  expect(app.texts()).toContain(zh.window.maximize);
  expect(app.texts()).not.toContain(zh.window.minimize);
  await app.hover("id:window-close");
  await app.wait(380);
  expect(app.texts()).not.toContain(zh.window.maximize);
  expect(app.texts()).toContain(zh.window.close);
  await app.hover("id:composer");
  await app.wait(180);
  expect(app.texts()).not.toContain(zh.window.close);
  await openDoc("slow");
  expect(app.texts()).not.toContain("new contents");
  await app.window("document").pressClose();
  await app.wait(2600);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts()).not.toContain("previous contents");
  await openDoc("latest");
  await app.waitFor("text:new contents");
  await app.keyboard.press("escape");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.window("main").state()?.visible).toBe(true);
});

test("explicit quit drains the active account once and removes the tray after normal close", async () => {
  const tray: boolean[] = [];
  const privateDir = fixtureFile("playback");
  const removed: string[] = [];
  const staged: string[] = [];
  const stale = "rc-00000000-0000-0000-0000-000000000001.media";
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "audio",
              rid: "one",
              ts: 100,
              u: user,
              file: { _id: "snd", name: "audio.mp3", type: "audio/mpeg", size: 8 },
              attachments: [
                { type: "file", title: "audio.mp3", title_link: "/file-upload/snd/audio.mp3" },
              ],
            },
          ],
        },
      },

      "https://chat.example.org/tenant/file-upload/snd/audio.mp3": {
        headers: { "content-type": "audio/mpeg" },
        body: "audio-x",
      },
    },

    modules: {
      ...(hostPlatform === "linux"
        ? {
            process: {
              "default.dataDir": privateDir,
              "default.env": {},
              "default.cacheDir": privateDir,
            },

            "fs/promises": {
              readFile: () => "null",
              mkdir: () => {},
              readdir: () => [stale, "other.media"],
              writeFile: (path: string) => {
                staged.push(path);
              },

              unlink: (path: string) => {
                removed.push(path);
              },
            },
          }
        : {}),
      "nsh/desktop": {
        "Tray.set": (value: unknown) => {
          tray.push(!!value);
        },
      },
    },
  });

  await app.press("id:audio-toggle");
  await app.waitUntil(() => app.audio().some((item) => item.command === "resume"));
  await app.type("id:composer", "pending before quit");
  await app.window("main").pressClose();
  expect(app.quit()).toBe(false);
  await app.reopen();
  await app.quitRequest();
  await app.waitUntil(() => app.quit());
  expect(JSON.stringify(app.storage())).toContain("pending before quit");
  expect(tray.includes(true)).toBe(true);
  expect(tray.slice(-2)).toEqual([true, false]);
  expect(app.audio().filter((item) => item.command === "close")).toHaveLength(1);

  if (hostPlatform === "linux") {
    expect(staged).toHaveLength(1);
    expect(staged[0].startsWith(privateDir + "/playback/rc-")).toBe(true);
    expect(staged[0]).not.toContain("audio.mp3");
    expect(removed).toEqual([privateDir + "/playback/" + stale, staged[0]]);
  }
});

test("distributors control the feed and store identifiers cannot redirect to arbitrary URLs", () => {
  const source = { github: "ywenhao/rocket-chat-nsh" };
  const build = { canUpdate: true };
  expect(resolveUpdates(build, source).kind).toBe("direct");
  expect(resolveUpdates({ canUpdate: false }, source).kind).toBe("disabled");
  const locked = { ROCKET_CHAT_NSH_DISABLE_UPDATES: "1" };
  const unlocked = { ROCKET_CHAT_NSH_DISABLE_UPDATES: "0" };
  expect(resolveUpdates(build, source, locked).kind).toBe("disabled");
  expect(resolveUpdates(build, source, unlocked).kind).toBe("direct");
  expect(resolveUpdates({ canUpdate: false }, source, unlocked).kind).toBe("disabled");
  expect(
    resolveUpdates(build, { url: "https://updates.example", publicKey: "key" }, locked).kind,
  ).toBe("disabled");

  expect(resolveUpdates(build, { url: "https://updates.example/manifest" }).kind).toBe(
    "disabled",
  );

  expect(
    resolveUpdates(build, { url: "http://updates.example/manifest", publicKey: "key" }).kind,
  ).toBe("disabled");

  expect(
    resolveUpdates(build, { url: "https://updates.example/manifest", publicKey: "key" }),
  ).toEqual({
    kind: "enterprise",
    origin: "https://updates.example",
  });

  expect(enterpriseRelease("https://updates.example.bad/app", "https://updates.example")).toBe(
    "",
  );

  expect(enterpriseRelease("https://updates.example/app", "https://updates.example")).toBe(
    "https://updates.example/app",
  );

  for (const [type, id, expected] of [
    ["apple", "12345678", "https://apps.apple.com/app/id12345678"],
    ["microsoft", "9ABCDEF12345", "https://apps.microsoft.com/detail/9ABCDEF12345"],
    ["snap", "rocket-chat-nsh", "https://snapcraft.io/rocket-chat-nsh"],
    ["flatpak", config.id, "https://flathub.org/apps/" + config.id],
  ]) {
    expect(resolveUpdates({ ...build, store: { type, id } }, source)).toEqual({
      kind: "store",
      url: expected,
    });

    expect(resolveUpdates({ ...build, store: { type, id: "../../?bad" } }, source).kind).toBe(
      "disabled",
    );
  }
});

test("store builds offer only the matching store and never invoke the native updater", async () => {
  let checks = 0;
  const app = await signedIn({
    clock: {},
    modules: {
      process: { "default.env": { FLATPAK_ID: config.id } },
      "nsh/updater": {
        checkForUpdate: () => {
          checks++;
          return null;
        },
      },
    },
  });

  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.press("id:diag-tab-about");
  await app.press("id:update-store");
  expect(app.openedUrls()).toEqual(["https://flathub.org/apps/" + config.id]);
  expect(app.shows("id:update-check")).toBe(false);
  expect(app.shows("id:update-channel-pre")).toBe(false);
  expect(app.shows("id:update-download")).toBe(false);
  expect(checks).toBe(0);
  expect(app.requests().some((r) => r.url.includes("github.com"))).toBe(false);
});

test("room calendar preserves chat and cancels the separate Outlook prompt without sending credentials", async () => {
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: {
        body: {
          ...user,
          settings: {
            calendar: {
              outlook: { Enabled: true, Exchange_Url: "https://mail.example.test/sub/EWS" },
            },
          },
        },
      },

      [v1 + "calendar-events.list?*"]: {
        body: {
          success: true,
          data: [
            {
              _id: "appointment",
              subject: "Daily",
              description: "Read notes",
              startTime: new Date().toISOString(),
            },
          ],
        },
      },
    },
  });

  await app.type("id:composer", "Keep my place");
  await app.press("id:room-more");
  await app.press("id:room-calendar");
  await app.waitFor("id:calendar-event-appointment");
  await app.press("id:calendar-event-appointment");
  expect(app.texts()).toContain("Read notes");
  await app.press("id:calendar-back");
  await app.press("id:calendar-sync");
  await app.waitFor("id:calendar-credentials");
  await app.type("id:calendar-login", "demo");
  await app.type("id:calendar-password", "cancelled-credential");
  await app.press("id:calendar-cancel");
  expect(app.shows("id:calendar-credentials")).toBe(false);
  expect(JSON.stringify(app.storage())).not.toContain("cancelled-credential");
  expect(app.requests().some((req) => req.url.includes("mail.example.test"))).toBe(false);
  await app.press("id:calendar-panel-close");
  expect(app.value("id:composer")).toBe("Keep my place");
});

test("phone links are opt-in and only an explicit confirmation can hand off a normalized number", async () => {
  const app = await signedIn({ clock: {}, clipboard: "tel:%2B44%20(0)20%20123%204567;ext=12" });
  await preferences(app);
  await app.type("id:settings-search", "电话");
  expect(app.shows("id:phone-paste")).toBe(false);
  await app.press("id:phone-enable");
  await app.press("id:phone-paste");
  await app.waitFor("id:phone-number");
  expect(app.value("id:phone-number")).toBe("+44201234567;ext=12");
  expect(app.openedUrls()).toHaveLength(0);
  expect(JSON.stringify(app.storage())).not.toContain("44201234567");
  await app.press("id:phone-cancel");
  expect(app.openedUrls()).toHaveLength(0);
  await preferences(app);
  await app.press("id:phone-open");
  expect(app.enabled("id:phone-confirm")).toBe(false);
  await app.type("id:phone-number", "555 0100");
  await app.press("id:phone-confirm");
  await app.waitUntil(() => !app.shows("id:phone-dialog"));
  expect(app.openedUrls()).toEqual(["sip:5550100"]);
});

test("phone links persist a workspace choice and drop a removed account", async () => {
  const sessions = ["a", "b"].map((uid) => ({
    base: "https://chat.example.org/tenant",
    uid,
    username: uid,
    token: "fake-" + uid,
    roomId: "one",
  }));

  const opts: OpenOptions = {
    clock: {},
    clipboard: "callto://12345",
    storage: {
      sessions: JSON.stringify({ sessions }),
      "phonePreferences:v1": JSON.stringify({ enabled: true }),
    },

    network: {
      ...routes,
      [v1 + "me"]: (req) => {
        const uid = sessions.find((s) => Object.values(req.headers).includes(s.uid))!.uid;

        return { body: { _id: uid, username: uid } };
      },
    },
  };

  const app = await desktop(opts);
  await app.waitFor("id:composer");
  await preferences(app);
  await app.press("id:phone-paste");
  await app.waitFor("id:phone-account-1");
  await app.clock!.fastForward(120001);
  expect(app.shows("id:phone-dialog")).toBe(false);
  expect(app.openedUrls()).toEqual([]);
  await preferences(app);
  await app.press("id:phone-paste");
  await app.waitFor("id:phone-account-1");
  await app.press("id:phone-remember");
  await app.press("id:phone-account-1");
  expect(app.value("id:phone-number")).toBe("12345");
  expect(app.texts().some((t) => t.startsWith("b · "))).toBe(true);
  await app.press("id:phone-cancel");
  const saved = app.storage()["phonePreferences:v1"];
  expect(saved).toContain("|b");
  const other = await desktop({
    ...opts,
    storage: {
      ...opts.storage,
      sessions: JSON.stringify({ sessions: [sessions[0]] }),
      "phonePreferences:v1": saved,
    },
  });

  await other.waitFor("id:composer");
  await preferences(other);
  await other.press("id:phone-paste");
  await other.waitFor("id:phone-number");
  expect(other.texts().some((t) => t.startsWith("a · "))).toBe(true);
  expect(other.storage()["phonePreferences:v1"]).not.toContain("|b");
});

test("phone links reject reserved shortcuts and diagnose unavailable system registrations", async () => {
  const keys: string[] = [];
  const app = await signedIn({
    platform: "linux", // Raw shortcut recording needs the headless Linux keyboard driver.
    clock: {},
    modules: {
      "nsh/desktop": {
        "GlobalShortcut.register": (key: string) => {
          keys.push(key);
          return false;
        },
      },
    },
  });

  await preferences(app);
  await app.type("id:settings-search", "电话");
  await app.press("id:phone-enable");
  await app.press("id:phone-record");
  await app.keyboard.press("mod+c");
  expect(keys).toHaveLength(0);
  await app.keyboard.press("Escape");
  expect(app.shows("id:phone-record")).toBe(true);
  await app.press("id:phone-record");
  await app.keyboard.press("mod+shift+j");
  await app.press("id:phone-shortcut-save");
  await app.waitFor("text:" + zh.phone.conflict);
  await app.press("id:phone-shortcut-clear");
  await app.press("id:phone-check");
  await app.waitFor("id:phone-copy-status");
  await app.press("id:phone-copy-status");
  expect(app.clipboard()).toContain("tel:");
  expect(app.clipboard()).toContain("callto:");
});

test("keyring unlock restores only the missing account and a failed logout cleanup never revives it", async () => {
  let unlocked = false;
  const saved = {
    base: "https://chat.example.org/tenant",
    uid: "me",
    keyring: true,
    roomId: "one",
  };

  const other = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(saved.base + "|user2")),
  ).toString("hex");
  const storage = {
    sessions: JSON.stringify({
      sessions: [
        null,
        { ...saved, base: "file:///invalid" },
        saved,
        { base: saved.base, uid: "user2", keyring: true },
      ],
    }),
  };

  const options: OpenOptions = {
    platform: "linux",
    clock: {},
    storage,
    network: {
      ...routes,
      [v1 + "me"]: (req) => {
        const uid = Object.values(req.headers).includes("user2") ? "user2" : "me";

        return { body: { _id: uid, username: uid } };
      },
    },

    modules: {
      process: {
        "default.dataDir": "/virtual/app",
        "default.platform": "linux",
        "default.env": { DBUS_SESSION_BUS_ADDRESS: "test" },
        "default.run": (_: string, args: string[]) => {
          if (args.at(-1) === other) {
            return { code: 0, stdout: "old-credential", stderr: "" };
          }

          if (!unlocked) {
            return { code: 2, stdout: "", stderr: "locked" };
          }

          return {
            code: 0,
            stdout: args[0] === "lookup" ? "temporary-test-value\n" : "",
            stderr: "",
          };
        },
      },

      "fs/promises": { readFile: () => "null" },
    },
  };

  const app = await desktop(options);
  await app.waitFor("id:composer");
  await app.waitFor("id:retry-accounts");
  expect(app.texts()).toContain(zh.error.lockedAccounts);
  expect(app.storage().sessions).not.toContain("old-credential");
  expect(app.storage().sessions).toContain("keyring");
  unlocked = true;
  await app.press("id:retry-accounts");
  await app.waitFor("id:tab-me");
  await app.press("id:tab-me");
  await app.waitFor("id:composer");
  expect(JSON.stringify(app.storage())).not.toContain("temporary-test-value");

  expect(
    app
      .requests()
      .filter((r) => r.url === v1 + "me")
      .some((r) => Object.values(r.headers).includes("temporary-test-value")),
  ).toBe(true);
  unlocked = false;
  await app.press("id:account");
  await app.press("id:logout");
  await app.waitUntil(() => !!JSON.parse(app.storage().sessions).removing?.length);
  const loggedOut = app.storage();
  expect(JSON.parse(loggedOut.sessions).sessions.map((s: { uid: string }) => s.uid)).toEqual([
    "user2",
  ]);

  unlocked = true;
  const restarted = await desktop({ ...options, storage: loggedOut });
  await restarted.waitFor("id:composer");
  await restarted.waitUntil(() => !JSON.parse(restarted.storage().sessions).removing);
  expect(restarted.shows("id:tab-me")).toBe(false);
  expect(restarted.storage().sessions).not.toContain("old-credential");
});

test("history pagination overlaps the cursor millisecond and advances past a repeated boundary", async () => {
  const item = (id: string, ts: number) => ({ _id: id, rid: "one", msg: id, ts, u: user });
  const same = item("boundary", 1000);
  const cursors: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: (req) => {
        const params = new URL(req.url).searchParams;
        const before = params.get("previous");

        if (!before) {
          return {
            body: {
              messages: [same, item("latest-message", 1001)],
              cursor: { previous: "1000" },
            },
          };
        }

        cursors.push(before + "/" + params.get("count"));

        if (before === "1001") {
          return {
            body: {
              messages: [same, item("missing-twin", 1000)],
              cursor: { previous: "1000" },
            },
          };
        }

        return { body: { messages: [item("prior-message", 900)] } };
      },
    },
  });

  await app.waitFor("id:message-boundary");

  if (app.shows("id:older")) {
    await app.press("id:older");
  }

  await app.waitFor("id:message-prior-message");
  expect(app.texts().filter((t) => t === "boundary")).toHaveLength(1);
  expect(app.texts()).toContain("missing-twin");
  expect(cursors).toEqual(["1001/51", "1000/50"]);
  expect(app.shows("id:older")).toBe(false);
});

test("PDF preview keeps Save As available without Poppler and enforces the configured limit before fetching", async () => {
  const files = ["small", "large"].map((id, i) => ({
    _id: id,
    rid: "one",
    ts: 100 + i,
    u: user,
    file: { _id: id, name: id + ".pdf", type: "application/pdf", size: i ? 2097152 : 200 },
    attachments: [
      {
        type: "file",
        title: id + ".pdf",
        title_link: "/file-upload/" + id + "/" + id + ".pdf",
      },
    ],
  }));

  const app = await signedIn({
    clock: {},
    storage: { documentLimit: "1" },
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: files } },
      "https://chat.example.org/tenant/file-upload/small/small.pdf": { body: "%PDF-1.4" },
    },
  });

  await app.press("id:message-small >> id:file-preview-doc");
  await app.waitFor("text:" + zh.error.pdfTools);
  expect(app.enabled("id:doc-save")).toBe(true);
  await app.press("id:doc-close");
  await app.press("id:message-large >> id:file-preview-doc");
  await app.waitFor("text:" + zh.error.previewLimit);
  expect(app.enabled("id:doc-save")).toBe(true);
  expect(app.requests().some((r) => r.url.includes("large.pdf"))).toBe(false);
});

test("phone shortcuts release the registered binding on clear and disable", async () => {
  const released: string[] = [];
  const app = await signedIn({
    platform: "linux", // View.onKeyDown is simulated here. Registration is verified separately.
    clock: {},
    storage: {
      "phonePreferences:v1": JSON.stringify({ enabled: true, shortcut: "mod+shift+j" }),
    },

    modules: {
      "nsh/desktop": {
        "GlobalShortcut.register": () => true,
        "GlobalShortcut.unregister": (key: string) => {
          released.push(key);
        },
      },
    },
  });

  await preferences(app);
  await app.type("id:settings-search", "电话");
  await app.waitFor("text:" + zh.phone.registered);
  await app.press("id:phone-shortcut-clear");
  expect(released).toEqual(["mod+shift+j"]);
  await app.press("id:phone-record");
  await app.keyboard.press("mod+shift+h");
  await app.press("id:phone-shortcut-save");
  await app.waitFor("text:" + zh.phone.registered);
  await app.press("id:phone-enable");
  expect(released).toEqual(["mod+shift+j", "mod+shift+h"]);
  expect(app.openedUrls()).toEqual([]);
});

test("enterprise login binds OAuth to the initiating path and account, requires confirmation and accepts a recovery code", async () => {
  const sent: unknown[] = [];
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.oauth"]: {
        body: { services: [{ service: "company", custom: true, buttonLabelText: "Company" }] },
      },

      ["POST " + v1 + "login"]: (req) => {
        const payload = JSON.parse(req.body!);
        sent.push(payload);
        if (!payload.totp) {
          return { status: 401, body: { error: "totp-required", details: { method: "totp" } } };
        }

        return { body: { data: { userId: "me", authToken: "fixture-only" } } };
      },
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant");
  await app.submit("id:server");
  await app.waitFor("id:sso-company");
  await app.press("id:sso-company");
  expect(app.openedUrls()).toEqual([
    "https://chat.example.org/tenant/oauth/company?loginClient=desktop",
  ]);

  const link =
    "rocketchat://auth?host=https%3A%2F%2Fchat.example.org&token=callback-test&userId=me";
  for (const invalid of [
    link.replace(".org", ".org%2Fother"),
    link.replace("chat.example.org", "wrong.test"),
    link + "&userId=me",
    link + "&type=saml",
  ]) {
    await app.openWithUrl(invalid);
  }

  expect(sent).toHaveLength(0);
  await app.openWithUrl(link);
  await app.waitFor("id:sso-code");
  await app.openWithUrl(link);
  expect(sent).toHaveLength(1);
  await app.type("id:sso-code", "one-time-backup");
  await app.press("id:sso-verify");
  await app.waitFor("id:sso-account");
  expect(sent).toEqual([
    { resume: "callback-test" },
    { totp: { login: { resume: "callback-test" }, code: "one-time-backup" } },
  ]);

  expect(app.shows("id:composer")).toBe(false);
  await app.press("id:sso-continue");
  await app.waitFor("id:composer");
  expect(JSON.stringify(app.storage())).not.toContain("callback-test");
  expect(JSON.stringify(app.storage())).not.toContain("one-time-backup");
});

test("enterprise login cancels SAML callbacks and keeps CAS separate from OAuth", async () => {
  const sent: unknown[] = [];
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.oauth"]: {
        body: {
          services: [
            { service: "saml", clientConfig: { provider: "staff" } },
            { service: "cas", login_url: "https://cas.example.org/enter" },
          ],
        },
      },

      ["POST " + v1 + "login"]: (req) => {
        sent.push(JSON.parse(req.body!));
        return routes["POST " + v1 + "login"];
      },
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant");
  await app.submit("id:server");
  await app.waitFor("id:sso-saml");
  await app.press("id:sso-saml");
  expect(app.openedUrls()[0]).toContain("/tenant/_saml/authorize/staff/id-");
  const callback = (url: string) =>
    "rocketchat://auth?type=saml&host=chat.example.org&credentialToken=" +
    new URL(url).pathname.split("/").pop();
  const result = callback(app.openedUrls()[0]);
  await app.press("id:sso-cancel");
  await app.openWithUrl(result);
  expect(sent).toHaveLength(0);
  await app.press("id:sso-cas");
  const url = new URL(app.openedUrls()[1]);
  const service = url.searchParams.get("service")!;
  expect(service).toContain("https://chat.example.org/tenant/_cas/");
  await app.press("id:sso-cas-done");
  await app.waitFor("id:sso-account");
  expect(sent[0]).toEqual({ cas: { credentialToken: service.split("/").pop() } });
  await app.press("id:sso-cancel");
  await app.press("id:sso-saml");
  await app.openWithUrl(result);
  expect(sent).toHaveLength(1);
  const current = callback(app.openedUrls()[2]);
  await app.openWithUrl(current);
  await app.waitFor("id:sso-account");

  expect(sent[1]).toEqual({
    saml: true,
    credentialToken: current.split("credentialToken=")[1],
  });

  await app.press("id:sso-continue");
  await app.waitFor("text:Welcome");
});

test("enterprise login refuses a mismatched account before loading any private data", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.oauth"]: { body: { services: [{ name: "github" }] } },
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant");
  await app.submit("id:server");
  await app.waitFor("id:sso-github");
  await app.press("id:sso-github");
  await app.openWithUrl(
    "rocketchat://auth?host=chat.example.org&token=not-mine&userId=someone",
  );

  await app.waitFor("text:" + zh.error.account);
  expect(app.requests().some((r) => r.url === v1 + "me")).toBe(false);
  expect(app.storage().sessions).toBe(undefined);
  await app.clock!.fastForward(300001);
  expect(app.shows("id:sso-dialog")).toBe(false);
});

test("enterprise room approval waits for membership, suppresses preview and allows reapplying", async () => {
  let attempts = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "directory?*"]: {
        body: { result: [{ _id: "limited", name: "Restricted", t: "c" }] },
      },

      [v1 + "rooms.get"]: () => ({
        body: {
          update: [
            { _id: "one", name: "Lobby", t: "c" },
            { _id: "limited", name: "Restricted", t: "c" },
          ],
        },
      }),

      [v1 + "subscriptions.get"]: () => ({
        body: {
          update: [
            { rid: "one" },
            { rid: "limited", status: attempts === 3 ? "JOINED" : "PENDING" },
          ],
        },
      }),

      ["POST " + v1 + "channels.join"]: () =>
        ++attempts === 2
          ? { status: 403, body: { errorType: "error-join-request-denied" } }
          : { body: { channel: { _id: "limited" } } },
    },
  });

  await app.press("id:new-room");
  await app.press("id:create-new-browse");
  await app.waitFor("id:join-limited");
  expect(app.shows("id:preview-limited")).toBe(false);
  await app.press("id:join-limited");
  await app.waitFor("text:" + zh.error.pendingRoom);
  await app.press("id:join-limited");
  await app.waitFor("text:" + zh.error.joinDenied);
  expect(app.requests().some((r) => r.url.includes("roomId=limited"))).toBe(false);
  await app.press("id:join-limited");
  await app.waitFor("id:room-limited");
  expect(attempts).toBe(3);
});

test("native tools keep location opt-in and external applications confirmable per account", async () => {
  const messages: unknown[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        messages.push(message);

        return { body: { message: { ...message, ts: 320, u: user, _id: "pin" } } };
      },
    },
  });

  await app.type("id:composer", "still editing");
  await app.press("id:capture-options");
  await app.press("id:capture-location");
  await app.type("id:location-lat", "99");
  await app.type("id:location-lon", "116");
  expect(app.enabled("id:location-send")).toBe(false);
  await app.press("id:capture-cancel");
  expect(messages).toHaveLength(0);
  await app.press("id:capture-options");
  await app.press("id:capture-location");
  await app.type("id:location-lat", "39.9");
  await app.type("id:location-lon", "116.1");
  await app.press("id:location-send");
  await app.waitFor("id:message-pin");
  expect(messages).toEqual([
    { rid: "one", location: { type: "Point", coordinates: [116.1, 39.9] } },
  ]);

  expect(app.value("id:composer")).toBe("still editing");
  const link = "text:geo:39.9,116.1";
  await app.press(link);
  await app.waitFor("id:link-confirm");
  await app.press("id:external-cancel");
  expect(app.openedUrls()).toEqual([]);
  await app.press(link);
  await app.press("id:external-remember");
  await app.press("id:external-proceed");
  await app.waitUntil(() => !app.shows("id:link-confirm"));
  await app.press(link);
  expect(app.openedUrls()).toEqual(["geo:39.9,116.1", "geo:39.9,116.1"]);
  await preferences(app);
  await app.press("id:external-forget");
  await app.keyboard.press("Escape");
  await app.press(link);
  await app.waitFor("id:link-confirm");
});

test("native tools show call history for the active identity, filter missed calls and prefill without dialing", async () => {
  const record = {
    _id: "record",
    uid: "me",
    direction: "inbound",
    state: "not-answered",
    contactExtension: "+44201000",
    duration: 0,
    ts: "2026-01-10T10:10:30.000Z",
  };

  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "call-history.list?*"]: { body: { items: [record], total: 1 } },
      [v1 + "call-history.info?*"]: { body: { item: record } },
    },
  });

  await preferences(app);
  await app.type("id:settings-search", "通话记录");
  await app.press("id:phone-enable");
  await app.press("id:call-history");
  await app.waitFor("id:call-record");
  await app.press("id:calls-missed");
  await app.waitFor("id:call-record");

  expect(
    app
      .requests()
      .some((r) => r.url.includes("state=not-answered") && r.url.includes("direction=inbound")),
  ).toBe(true);
  await app.press("id:call-record");
  await app.waitFor("id:call-dial");
  await app.press("id:call-dial");
  await app.waitFor("id:phone-number");
  expect(app.value("id:phone-number")).toBe("+44201000");
  expect(app.openedUrls()).toEqual([]);
});

test("native tools recheck member access after a private room attribute edit and purge revoked history", async () => {
  const app = await editPrivateAccess(true);
  expect(app.texts()).not.toContain("Welcome");
});

test("native tools keep the draft when the membership refresh fails after an access edit", async () => {
  const app = await editPrivateAccess(false);
  expect(app.shows("id:room-one")).toBe(true);
  expect(app.value("id:composer")).toBe("keep this draft");
});

test("native tools manage attribute definitions with scope and license checks", async () => {
  const admin = { ...user, roles: ["operator"] };
  let attempts = 0;
  const gates = [
    "view-privileged-setting",
    "abac-management",
    "manage-abac-admin-room-attributes",
    "manage-abac-admin-rooms",
  ];

  const network: NonNullable<OpenOptions["network"]> = {
    ...routes,
    [v1 + "me"]: { body: admin },
    [v1 + "permissions.listAll"]: {
      body: { update: gates.map((_id) => ({ _id, roles: ["operator"] })) },
    },

    [v1 + "settings.public?*"]: { body: { settings: [{ _id: "ABAC_Enabled", value: true }] } },
    [v1 + "licenses.info"]: { body: { license: { activeModules: ["abac"] } } },
    [v1 + "abac/attributes?*"]: {
      body: { total: 1, attributes: [{ _id: "a1", key: "site", values: ["A", "B"] }] },
    },

    [v1 + "abac/rooms?*"]: {
      body: {
        total: 1,
        rooms: [{ _id: "private", name: "Private", abacAttributesRedacted: true }],
      },
    },

    [v1 + "abac/attributes/a1"]: { body: { _id: "a1", key: "site", values: ["A", "B"] } },
    [v1 + "abac/attributes/site/is-in-use"]: { body: { inUse: true } },
    ["PUT " + v1 + "abac/attributes/a1"]: () => {
      attempts++;

      return { body: { success: true } };
    },
  };

  const app = await signedIn({ clock: {}, network });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.waitFor("id:admin-access");
  await app.press("id:admin-access");
  await app.waitFor("id:attribute-edit-a1");
  await app.press("id:attribute-edit-a1");
  await app.clear("id:attribute-values");
  await app.type("id:attribute-values", "B");
  await app.press("id:attribute-save");
  await app.press("id:attribute-confirm");
  await app.waitFor("text:" + zh.error.attributeUsed);
  expect(attempts).toBe(0);
  await app.press("id:attribute-scope-a1");
  await app.waitFor("text:Private");
  expect(app.shows("id:access-room-private")).toBe(false);
  expect(app.shows("id:admin-privacy")).toBe(false);
  const basic = await signedIn({
    clock: {},
    network: {
      ...network,
      [v1 + "licenses.info"]: { body: { license: { activeModules: [] } } },
    },
  });

  await preferences(basic);
  await basic.press("id:settings-admin");
  await basic.waitFor("id:admin-ai");
  expect(basic.shows("id:admin-access")).toBe(false);
});

test("native tools resume the deployment wizard, review before saving, and hide it after completion", async () => {
  const fields = [
    { _id: "Site_Name", value: "Example" },
    { _id: "Organization_Name", value: "Company" },
    { _id: "Size", value: "0", values: [{ key: "0" }, { key: "1" }] },
  ];

  let status = "in_progress";
  const writes: unknown[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["admin"] } },
      [v1 + "settings.public?*"]: () => ({
        body: { settings: [{ _id: "Show_Setup_Wizard", value: status }] },
      }),

      [v1 + "setupWizard.parameters"]: () => ({
        body: { settings: fields, success: true, serverAlreadyRegistered: false },
      }),

      ["POST " + v1 + "settings"]: (req) => {
        const changes = JSON.parse(req.body!).settings;
        writes.push(changes);

        for (const edit of changes) {
          if (edit._id === "Show_Setup_Wizard") {
            status = edit.value;
          } else {
            fields.find((f) => f._id === edit._id)!.value = edit.value;
          }
        }

        return { body: { success: true } };
      },
    },
  });

  await app.waitFor("id:continue-deployment");
  await app.press("id:continue-deployment");
  await app.waitFor("id:setup-Site_Name");
  await app.clear("id:setup-Site_Name");
  await app.type("id:setup-Site_Name", "New site");
  await app.press("id:setup-next");
  await app.press("id:setup-back");
  expect(app.value("id:setup-Site_Name")).toBe("New site");
  expect(writes).toHaveLength(0);
  await app.press("id:setup-next");
  await app.press("id:setup-save");
  await app.waitFor("id:setup-Site_Name");
  expect(app.value("id:setup-Site_Name")).toBe("New site");
  await app.press("id:setup-next");
  await app.press("id:setup-finish");
  await app.waitUntil(() => !app.shows("id:admin-setup"));
  expect(writes).toEqual([
    [{ _id: "Site_Name", value: "New site" }],
    [{ _id: "Show_Setup_Wizard", value: "completed" }],
  ]);
});

test("native tools keep server identity options private and correctly prefer LDAP over legacy Crowd", async () => {
  for (const ldap of [true, false]) {
    let payload: unknown;
    const app = await desktop({
      clock: {},
      network: {
        ...routes,
        [v1 + "settings.public?*"]: {
          body: {
            settings: [
              { _id: "LDAP_Enable", value: ldap },
              { _id: "CROWD_Enable", value: true },
            ],
          },
        },

        [v1 + "settings.oauth"]: {
          body: { services: [{ service: ldap ? "ldap" : "crowd", secret: "unused" }] },
        },

        ["POST " + v1 + "login"]: (req) => {
          payload = JSON.parse(req.body!);
          return routes["POST " + v1 + "login"];
        },
      },
    });

    await app.type("id:server", "https://chat.example.org/tenant");
    await app.submit("id:server");
    if (ldap) {
      await app.waitFor("text:" + zh.login.ldap);
    }

    expect(app.shows("id:sso-providers")).toBe(false);
    await app.type("id:username", "someone");
    await app.type("id:password", "fixture-password");
    await app.press("id:connect");
    await app.waitFor("id:composer");
    expect(payload).toEqual(
      ldap
        ? { ldap: true, username: "someone", ldapPass: "fixture-password", ldapOptions: {} }
        : { crowd: true, username: "someone", crowdPassword: "fixture-password" },
    );

    expect(JSON.stringify(app.storage())).not.toContain("fixture-password");
  }
});

test("native tools reject a duplicate first administrator when deployment changes during registration", async () => {
  let wizard = "pending";
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.public?*"]: () => ({
        body: { settings: [{ _id: "Show_Setup_Wizard", value: wizard }] },
      }),

      [v1 + "settings.oauth"]: { body: { services: [] } },
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant");
  await app.submit("id:server");
  await app.waitFor("id:setup-first");
  await app.press("id:setup-first");
  await app.type("id:register-name", "Admin");
  await app.type("id:username", "tester");
  await app.type("id:register-email", "admin@example.org");
  await app.type("id:password", "local-only");
  wizard = "in_progress";
  await app.press("id:register-submit");
  await app.waitFor("text:" + zh.error.staleSetup);
  expect(app.requests().some((r) => r.url.includes("users.register"))).toBe(false);
});

test("desktop extensions open native app forms and deliver the current draft and form state once", async () => {
  const events: { type: string; rid: string; payload: { message?: string; view?: unknown } }[] =
    [];
  const app = await signedIn({
    network: {
      ...routes,
      [base + "apps/actionButtons"]: {
        body: [
          {
            appId: "forms",
            actionId: "survey",
            labelI18n: "Survey",
            context: "messageBoxAction",
            when: { roomTypes: ["public_channel"] },
          },

          {
            appId: "forms",
            actionId: "forbidden",
            labelI18n: "Managers",
            context: "messageBoxAction",
            when: { hasOneRole: ["admin"] },
          },
        ],
      },

      ["POST " + base + "apps/ui.interaction/forms"]: (req) => {
        const value = JSON.parse(req.body!);
        events.push(value);
        const info = { appId: "forms", triggerId: value.triggerId };
        if (value.type === "viewSubmit") {
          return { body: { ...info, type: "modal.close", viewId: "form" } };
        }

        return {
          body: {
            ...info,
            type: "modal.open",
            view: {
              appId: "forms",
              id: "form",
              title: { text: "Survey title" },
              blocks: [
                {
                  type: "input",
                  blockId: "answer",
                  label: { text: "Response" },
                  element: { type: "plain_text_input", actionId: "response" },
                },
              ],

              submit: { type: "button", text: { text: "Submit" } },
            },
          },
        };
      },
    },
  });

  await app.type("id:composer", "Keep this draft");
  await app.waitFor("id:composer-apps");
  await app.press("id:composer-apps");
  await app.waitFor("id:run-forms/survey");
  expect(app.shows("id:run-forms/forbidden")).toBe(false);
  await app.press("id:run-forms/survey");
  await app.waitFor("id:app-input-response");

  expect(events[0]).toMatchObject({
    rid: "one",
    type: "actionButton",
    payload: { message: "Keep this draft", context: "messageBoxAction" },
  });

  await app.type("id:app-input-response", "Selected answer");
  await app.press("id:app-submit");
  await app.waitUntil(() => !app.shows("id:app-form"));
  expect(events.length).toBe(2);

  expect(events[1]).toMatchObject({
    rid: "one",
    type: "viewSubmit",
    payload: { view: { id: "form", state: { answer: { response: "Selected answer" } } } },
  });

  expect(app.value("id:composer")).toBe("Keep this draft");
});

test("desktop extensions filter disabled components and support returning to the list", async () => {
  const app = await signedIn({
    network: {
      ...routes,
      [base + "apps/externalComponents"]: {
        body: {
          externalComponents: [
            {
              appId: "tool",
              name: "Workspace handbook",
              url: "https://tools.example.org/docs",
            },

            {
              appId: "blocked",
              name: "Private",
              url: "https://tools.example.org/?token=secret",
            },
          ],
        },
      },
    },
  });

  await app.waitFor("text:Welcome");
  await app.press("id:room-more");
  await app.waitFor("id:workspace-tools");
  await app.press("id:workspace-tools");
  await app.waitFor("id:component-tool");
  expect(app.shows("id:component-blocked")).toBe(false);
  await app.press("id:component-tool");
  await app.waitFor("text:https://tools.example.org/docs");
  await app.press("id:tools-back");
  await app.waitFor("id:component-tool");
  await app.press("id:tools-close");
  expect(app.shows("id:external-tools")).toBe(false);
});

test("desktop extensions scope customer tools to the agent and current guest room", async () => {
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["livechat-agent"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: [{ _id: "view-l-room", roles: ["livechat-agent"] }] },
      },

      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            {
              _id: "Omnichannel_External_Frame_URL",
              value: "https://support.example.org/console",
            },

            { _id: "Omnichannel_External_Frame_Enabled", value: true },
          ],
        },
      },

      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "lc", t: "l", fname: "Guest", v: { _id: "v9", token: "private-guest" } },
            { _id: "one", name: "Lobby", t: "c" },
          ],
        },
      },

      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "lc" }, { rid: "one" }] } },
      [v1 + "rooms.history?*"]: { body: { messages: [] } },
    },
  });

  await app.press("id:room-lc");
  await app.press("id:room-more");
  await app.waitFor("id:customer-tool");
  await app.press("id:customer-tool");
  await app.waitFor("id:tools-open");
  expect(app.texts()).toContain("https://support.example.org/console?uid=me&rid=lc");
  expect(app.texts().join(" ")).not.toContain("private-guest");
  expect(app.texts().join(" ")).not.toContain("fixture-only");
  await app.press("id:tools-close");
  await app.press("id:room-one");
  await app.press("id:room-more");
  expect(app.shows("id:customer-tool")).toBe(false);
});

test("desktop extensions validate conference links and leave the active conversation intact", async () => {
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "video-conference.info?callId=abc"]: {
        body: { _id: "abc", rid: "one", title: "Daily standup", status: 1 },
      },

      [v1 + "video-conference.info?callId=other"]: {
        body: { _id: "other", rid: "not-a-member", status: 1 },
      },
    },
  });

  await app.type("id:composer", "Draft to preserve");
  await app.openWithUrl(
    "rocketchat://conference?host=chat.example.org/tenant&path=conference%2Fabc%3Fscheduled%3Dtrue",
  );

  await app.waitFor("id:meeting-preflight");
  await app.waitUntil(() => app.texts().some((s) => s.includes("Daily standup")));
  expect(app.texts()).toContain(zh.share.note);
  await app.press("id:meeting-close");
  expect(app.value("id:composer")).toBe("Draft to preserve");
  await app.openWithUrl("rocketchat://conference?host=chat.example.org/tenant&callId=other");
  await app.waitFor("id:recheck-meeting");
  expect(app.texts()).toContain(zh.share.invalid);
  expect(app.requests().some((r) => r.url.includes("video-conference.join"))).toBe(false);
  await app.press("id:meeting-close");
});

test("desktop extensions expand a local group into editable mentions and expose selection actions", async () => {
  const initial = await signedIn();
  const storage = initial.storage();
  const sessions = JSON.parse(storage.sessions);
  sessions.sessions[0].groups = [{ id: "dev", name: "Devs", roomIds: ["dm1", "one", "dm2"] }];
  const app = await desktop({
    storage: { ...storage, sessions: JSON.stringify(sessions) },
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "dm1", t: "d", usernames: ["sample", "ada"], uids: ["me", "a"] },
            { _id: "dm2", t: "d", usernames: ["sample", "bob"], uids: ["me", "b"] },
          ],
        },
      },

      [v1 + "subscriptions.get"]: {
        body: {
          update: [{ rid: "one" }, { rid: "dm1", name: "ada" }, { rid: "dm2", name: "bob" }],
        },
      },
    },
  });

  await app.waitFor("id:composer");
  await app.type("id:composer", "@devs");
  await app.waitFor("id:suggestion-group-dev");
  await app.press("id:suggestion-group-dev");
  expect(app.value("id:composer")?.trim()).toBe("@ada @bob");
  await app.rightClick("id:composer");
  expect(app.menu()?.find((m) => m.label === zh.composeTools.cut)?.disabled).toBe(true);
  await app.chooseMenuItem(zh.composeTools.all);
  await app.rightClick("id:composer");
  expect(app.menu()?.find((m) => m.label === zh.message.copy)?.disabled).toBe(false);
  await app.closeMenu();
  expect(app.requests().some((r) => r.url.endsWith("chat.sendMessage"))).toBe(false);
});

test("desktop extensions ask before an official support lookup and reject unsigned schedules", async () => {
  const official = "https://releases.rocket.chat/v2/server/supportedVersions";
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: { settings: [{ _id: "uniqueID", value: "workspace-id" }] },
      },

      [official + "?*"]: { body: { signed: "invalid" } },
    },
  });

  const requests = () => app.requests().filter((req) => req.url.startsWith(official));
  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.press("id:diag-tab-server");
  await app.waitFor("id:diag-official-support");
  await app.press("id:diag-official-support");
  await app.waitFor("id:diag-cancel-support");

  expect(
    app
      .texts()
      .some((text) => text.includes("workspace-id") && text.includes("chat.example.org")),
  ).toBe(true);
  await app.press("id:diag-cancel-support");
  expect(requests().length).toBe(0);
  await app.press("id:diag-official-support");
  await app.press("id:diag-confirm-support");
  await app.waitFor("text:" + zh.supportCycle.failed);
  expect(requests().length).toBe(1);

  expect(requests()[0].url).toBe(
    official + "?domain=chat.example.org&uniqueId=workspace-id&source=desktop",
  );

  expect(JSON.stringify(requests()[0])).not.toContain("fixture-only");
  expect(app.storage()["server-support:v1:https://chat.example.org/tenant"]).toBe(undefined);
});

test("phone shortcuts use the host keymap and release a saved shortcut when disabled", async () => {
  const actions: string[] = [];
  const app = await signedIn({
    storage: {
      "phonePreferences:v1": JSON.stringify({ enabled: true, shortcut: "mod+shift+j" }),
    },

    modules: {
      "nsh/desktop": {
        "GlobalShortcut.register": (key: string) => {
          actions.push("bind " + key);
          return true;
        },

        "GlobalShortcut.unregister": (key: string) => {
          actions.push("release " + key);
        },
      },
    },
  });

  await preferences(app);
  await app.type("id:settings-search", "电话");
  await app.waitFor("text:" + zh.phone.registered);
  await app.press("id:phone-enable");
  expect(actions).toEqual(["bind mod+shift+j", "release mod+shift+j"]);
  expect(app.openedUrls()).toEqual([]);
});

test("business hours validate local times, preserve closed days and detect concurrent changes", async () => {
  let revision = 1;
  let zone = "UTC";
  let saves = 0;
  let hours = [{ day: "Monday", open: true, start: "08:00", finish: "17:00" }];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["manager"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-livechat-manager", "view-livechat-business-hours"].map((_id) => ({
            _id,
            roles: ["manager"],
          })),
        },
      },

      [v1 + "livechat/business-hour?*"]: () => ({
        body: {
          businessHour: {
            _id: "default",
            _updatedAt: String(revision),
            type: "default",
            active: true,
            name: "",
            timezone: { name: zone },
            workHours: hours.map((d) => ({
              ...d,
              start: { time: d.start },
              finish: { time: d.finish },
            })),
          },
        },
      }),

      ["POST " + v1 + "livechat/business-hours.save"]: (req) => {
        const data = JSON.parse(req.body!);
        hours = data.workHours;
        zone = data.timezoneName;
        revision++;
        saves++;

        return { body: { success: true } };
      },
    },
  });

  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-service");
  await app.press("id:service-hours");
  await app.waitFor("id:hours-zone");
  await app.clear("id:hours-zone");
  await app.type("id:hours-zone", "Asia/Shanghai");
  await app.clear("id:start-Monday");
  await app.type("id:start-Monday", "17:00");
  expect(app.enabled("id:hours-save")).toBe(false);
  await app.clear("id:start-Monday");
  await app.type("id:start-Monday", "09:15");
  await app.press("id:hours-save");
  await app.waitFor("text:" + zh.admin.hoursSaved);
  expect(zone).toBe("Asia/Shanghai");
  expect(hours).toHaveLength(7);
  expect(hours[1].open).toBe(false);
  revision++;
  await app.press("id:hours-Tuesday");
  await app.press("id:hours-save");
  await app.waitFor("text:" + zh.error.hoursChanged);
  expect(saves).toBe(1);
});

test("server log polling hides credentials, stops on missing routes and respects view-logs", async () => {
  let reads = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["reader"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: [{ _id: "view-logs", roles: ["reader"] }] },
      },

      [v1 + "stdout.queue"]: () =>
        ++reads <= 3
          ? {
              body: {
                queue: [
                  {
                    ts: "2025-10-01T00:00:00Z",
                    string: "hello server " + reads + " X-Auth-Token: private-value",
                  },
                ],
              },
            }
          : { status: 404, body: { success: false } },
    },
  });

  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-logs");
  await app.waitUntil(() => app.texts().some((s) => s.includes("hello server")));
  expect(app.texts().join(" ")).not.toContain("private-value");
  expect(app.shows("id:admin-service")).toBe(false);
  await app.press("id:server-log-follow");
  await app.waitUntil(() => app.texts().some((s) => s.includes("hello server 2")));
  await app.clock!.runFor(5100);
  await app.waitUntil(() => app.texts().some((s) => s.includes("hello server 3")));
  await app.clock!.runFor(5100);
  await app.waitFor("text:" + zh.admin.logsMissing);
  expect(app.shows("id:server-log-follow")).toBe(false);
  expect(app.texts().join(" ")).not.toContain("hello server");
  await app.clock!.runFor(12000);
  expect(reads).toBe(4);
});

test("cancelled SAML challenges cannot resume after retry, second factor, logout or account change", async () => {
  let count = 0;
  let who = user;
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.oauth"]: {
        body: { services: [{ service: "saml", clientConfig: { provider: "staff" } }] },
      },

      ["POST " + v1 + "login"]: (req) => {
        count++;
        const body = JSON.parse(req.body!);
        if (!body.totp) {
          return { status: 401, body: { error: "totp-required", details: { method: "totp" } } };
        }

        return { body: { data: { userId: who._id, authToken: "test-session-" + count } } };
      },

      [v1 + "me"]: () => ({ body: who }),
    },
  });

  async function start() {
    await app.waitFor("id:server");
    await app.clear("id:server");
    await app.type("id:server", "https://chat.example.org/tenant");
    await app.submit("id:server");
    await app.waitFor("id:sso-saml");
  }

  async function callback() {
    await app.press("id:sso-saml");

    return (
      "rocketchat://auth?type=saml&host=chat.example.org&credentialToken=" +
      new URL(app.openedUrls().at(-1)!).pathname.split("/").pop()
    );
  }

  async function complete(url: string) {
    await app.openWithUrl(url);
    await app.waitFor("id:sso-code");
    await app.type("id:sso-code", "fixture-factor");
    await app.press("id:sso-verify");
    await app.waitFor("id:sso-account");
    await app.press("id:sso-continue");
    await app.waitFor("id:composer");
  }

  await start();
  const cancelled = await callback();
  await app.openWithUrl(cancelled);
  await app.waitFor("id:sso-code");
  await app.press("id:sso-cancel");
  const again = await callback();
  await app.openWithUrl(cancelled);
  expect(count).toBe(1);
  await complete(again);
  expect(count).toBe(3);
  await app.press("id:account");
  await app.press("id:logout");
  who = { ...user, _id: "second", username: "other" };
  await start();
  const last = await callback();
  await app.openWithUrl(again);
  await app.openWithUrl(cancelled);
  expect(count).toBe(3);
  await complete(last);
  expect(count).toBe(5);
  expect(JSON.stringify(app.storage())).not.toContain("fixture-factor");
  expect(JSON.stringify(app.storage())).not.toContain("credentialToken");
});

test("security 2FA controls stay compact on one row and user card reuses cached profiles without loading flash", async () => {
  let profileRequests = 0;
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "m-card",
              rid: "one",
              msg: "Hello",
              ts: 200,
              u: { _id: "u2", username: "bob", name: "李明" },
            },
          ],
        },
      },

      [v1 + "users.info?*"]: () => {
        profileRequests += 1;

        return {
          body: {
            user: {
              _id: "u2",
              username: "bob",
              name: "李明",
              status: "online",
              bio: "Backend engineer",
              roles: ["user"],
              utcOffset: 8,
            },
          },
        };
      },
    },
  });

  await app.press("id:account");
  await app.press("id:profile");
  await app.waitFor("id:settings");
  await app.press("id:settings-security");
  await app.waitFor("id:totp-start");
  const totp = app.layout("id:totp-start")!;
  const emailOn = app.layout("id:security-email2fa-on")!;
  const emailOff = app.layout("id:security-email2fa-off")!;
  expect(totp.width).toBeLessThan(220);
  expect(Math.abs(totp.y - emailOn.y)).toBeLessThan(2);
  expect(Math.abs(emailOn.y - emailOff.y)).toBeLessThan(2);
  await app.press("id:settings-close");

  await app.press("id:author-m-card");
  await app.waitFor("id:user-card >> text:Backend engineer");
  expect(profileRequests).toBe(1);
  await app.press("id:user-card-close");

  await app.press("id:author-m-card");
  expect(app.shows("id:user-card >> text:Backend engineer")).toBe(true);
  expect(app.shows("id:user-card >> text:" + zh.userCard.loading)).toBe(false);
  expect(profileRequests).toBe(1);
  await app.press("id:user-card-close");
});

test("E2E-22: cold-start scheduled conference link returns to original workspace after leave and restart", async () => {
  const secondBase = "https://second.example.org/api/v1/";
  const secondRoutes: OpenOptions["network"] = {
    ...routes,
    [secondBase + "me"]: {
      body: { _id: "me2", username: "second", name: "Second User", status: "online" },
    },

    [secondBase + "rooms.get"]: {
      body: { update: [{ _id: "r2", name: "SecondRoom", t: "c" }] },
    },

    [secondBase + "subscriptions.get"]: {
      body: { update: [{ rid: "r2", name: "SecondRoom", t: "c" }] },
    },

    [secondBase + "settings.public?*"]: { body: { settings: [] } },
    [secondBase + "permissions.listAll"]: { body: { update: [] } },
    [secondBase + "rooms.history?*"]: { body: { messages: [] } },
    [secondBase + "video-conference.info?callId=sched-22"]: {
      body: {
        _id: "sched-22",
        rid: "r2",
        title: "Weekly Sync",
        providerName: "jitsi",
        status: 1,
      },
    },

    ["POST " + secondBase + "video-conference.join"]: {
      body: { url: "https://meet.second.example.org/sched-22", providerName: "jitsi" },
    },

    [secondBase + "video-conference.callConfig?callId=sched-22"]: {
      body: { providerName: "jitsi" },
    },

    ["POST " + secondBase + "video-conference.leave"]: {
      body: { success: true },
    },
  };

  const initial = await signedIn({ network: secondRoutes });
  const seed = initial.storage();
  const parsed = JSON.parse(seed.sessions) as {
    sessions: Record<string, unknown>[];
    active: string;
  };

  parsed.sessions.push({
    base: "https://second.example.org",
    uid: "me2",
    token: "tok2",
    username: "second",
    name: "Second User",
    roomId: "r2",
  });

  parsed.active = "https://chat.example.org/tenant|me";
  const twoWorkspaceStorage = { ...seed, sessions: JSON.stringify(parsed) };

  const launched = await desktop({ storage: twoWorkspaceStorage, network: secondRoutes });
  await launched.openWithUrl(
    "rocketchat://conference?host=second.example.org&path=conference%2Fsched-22%3Fscheduled%3Dtrue",
  );

  await launched.waitFor("id:meeting-preflight");
  await launched.waitFor("id:meeting-join");
  await launched.press("id:meeting-join");
  await launched.waitFor("id:meeting-active-stage");
  await launched.press("id:meeting-leave");
  await launched.waitUntil(() => !launched.shows("id:meeting-preflight"));
  await launched.waitFor("text:Lobby");

  const savedAfter = JSON.parse(launched.storage().sessions) as { active?: string };
  expect(savedAfter.active).toBe("https://chat.example.org/tenant|me");

  const restarted = await desktop({ storage: launched.storage(), network: secondRoutes });
  await restarted.waitFor("text:Lobby");
  expect(restarted.texts()).toContain("Lobby");
});
