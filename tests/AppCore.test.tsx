import { exists, readFile, unlink, writeFile } from "fs/promises";
import type { SaveFileOptions } from "nsh/desktop";
import { expect, test } from "nsh/test";
import en from "../locales/en.json";
import zh from "../locales/zh-CN.json";
import config from "../nsh.json";
import { displayMessage, messageDocument, messageSource, webLink } from "../src/richText";
import { initialLanguage } from "../src/language";
import { type DownloadItem } from "../src/downloads";
import { imageURL, maxAttachmentBytes, readImage } from "../src/images";
import { supportsTrayIndicator, trayFrame, trayModes } from "../src/tray";
import {
  combineBadges,
  decodeMessage,
  mergeMessages,
  roomIndex,
  workspaceURL,
} from "../src/protocol";
import {
  fixtureFile,
  hostPlatform,
  desktop,
  preferences,
  signedIn,
  base,
  v1,
  user,
  png,
  fixtureGif,
  imageResponse,
  imagePath,
  imageAddress,
  originalImagePath,
  originalImageAddress,
  photo,
  routes,
  login,
  richChat,
} from "./appTestHarness";

test("follows OS appearance, permits overrides and restores the saved preference", async () => {
  const app = await signedIn();
  const background = () => app.viewStyle("id:root")!.backgroundColor;
  const light = background();
  await app.setColorScheme("dark");
  const dark = background();
  expect(light).not.toBe(dark);
  await preferences(app);
  await app.press("id:settings-theme-light");
  expect(background()).toBe(light);
  await app.press("id:settings-theme-dark");
  await app.setColorScheme("light");
  expect(background()).toBe(dark);
  expect(app.storage().appearance).toBe("dark");
  await app.press("id:settings-theme-system");
  expect(background()).toBe(light);
  expect(app.storage().appearance).toBe("system");
  const restarted = await desktop({ storage: { appearance: "dark" } });
  expect(restarted.viewStyle("id:root")!.backgroundColor).toBe(dark);
});

test("preferences share the sign-in theme without changing tray preferences or drafts", async () => {
  const app = await signedIn({ storage: { trayMode: "number" } });
  const background = () => app.viewStyle("id:root")!.backgroundColor;
  const checkChatToolbar = () => {
    expect(app.shows("id:account")).toBe(true);
    for (const mode of ["system", "light", "dark"]) {
      expect(app.shows("id:theme-" + mode)).toBe(false);
    }
  };

  const light = background();
  checkChatToolbar();
  await app.type("id:composer", "draft");
  await preferences(app);
  expect(app.texts()).toContain("主题色");
  await app.press("id:settings-theme-dark");
  const dark = background();
  expect(dark).not.toBe(light);
  expect(app.storage()).toMatchObject({ appearance: "dark", trayMode: "number" });
  await app.press("id:settings-theme-light");
  expect(background()).toBe(light);

  expect(app.viewStyle("id:settings-theme-light")!.backgroundColor).not.toBe(
    app.viewStyle("id:settings-theme-dark")!.backgroundColor,
  );

  await app.press("id:language-en");
  await app.setViewport(620, 475);
  expect(app.texts()).toContain("Theme");

  for (const id of [
    supportsTrayIndicator(hostPlatform) ? "tray-off" : "dock-badge-off",
    "settings-theme-system",
    "settings-theme-light",
    "settings-theme-dark",
    "composer",
  ]) {
    expect(app.layout("id:" + id)!.clipped).toBe(false);
  }

  await app.setColorScheme("dark");
  expect(background()).toBe(light);
  await app.press("id:settings-theme-system");
  expect(background()).toBe(dark);
  await app.setColorScheme("light");
  expect(background()).toBe(light);
  await app.press("id:settings-theme-dark");
  expect(app.value("id:composer")).toBe("draft");
  await app.press("id:settings-close");
  checkChatToolbar();
  await app.press("id:add");
  expect(background()).toBe(dark);
  await app.press("id:theme-system");
  await app.press("id:add");
  await preferences(app);
  await app.press("id:settings-theme-light");

  expect(app.storage()).toMatchObject({
    appearance: "light",
    trayMode: "number",
    language: "en",
  });

  const restarted = await desktop({ storage: app.storage(), network: routes });
  await restarted.setColorScheme("dark");
  expect(restarted.viewStyle("id:root")!.backgroundColor).toBe(light);
});

test("keeps the conversation accessible after shrinking and expanding the window", async () => {
  const app = await signedIn();
  expect(app.shows("id:sidebar")).toBe(true);
  await app.setViewport(695, 535);
  expect(app.shows("id:sidebar")).toBe(false);
  await app.press("id:toggle");
  await app.press("id:room-two");
  expect(app.shows("id:sidebar")).toBe(false);
  await app.setViewport(1170, 780);
  expect(app.layout("id:root")!.width).toBe(1170);
  expect(app.shows("id:sidebar")).toBe(true);
  expect(app.layout("id:composer")!.clipped).toBe(false);
});

test("Escape clears a room filter before hiding the window and preserves the message draft", async () => {
  const app = await signedIn();
  await app.type("id:composer", "草稿");
  await app.press("id:account");
  await app.waitFor("id:account-menu");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:account-menu")).toBe(false);
  await app.type("id:search", "missing-room");
  expect(app.shows("id:room-one")).toBe(false);
  await app.keyboard.press("Escape");
  expect(app.window("main").state()?.visible).toBe(true);
  expect(app.value("id:search")).toBe("");
  expect(app.shows("id:room-one")).toBe(true);
  expect(app.value("id:composer")).toBe("草稿");
});

test("keeps drafts separate across rooms and searches rooms and loaded messages", async () => {
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "设计组" },
            { _id: "three", t: "c", name: "前端开发" },
          ],
        },
      },

      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one" }, { rid: "three" }] } },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);

        return { body: { message: { ...message, ts: 500, u: user } } };
      },
    },
  });

  await app.type("id:composer", "第一条草稿");
  await app.type("id:search", "前端");
  expect(app.shows("id:room-one")).toBe(false);
  await app.submit("id:search");
  expect(app.value("id:composer")).toBe("");
  await app.type("id:composer", "新消息");
  await app.submit("id:composer");
  await app.waitFor("text:新消息");
  await app.keyboard.press("mod+f");
  expect(app.accessibility("id:find-input")?.name).toBe(zh.room.search);
  expect(app.accessibility("id:find-date")?.name).toBe(zh.extra.jumpDate);
  await app.type("id:find-input", "新消息");
  expect(app.texts()).toContain("1 条");
  await app.press("id:room-one");
  expect(app.value("id:composer")).toBe("第一条草稿");
  await app.press("id:send");
  await app.waitFor("text:第一条草稿");
  expect(app.value("id:composer")).toBe("");
});

test("formats, edits and deletes a message only after confirmation", async () => {
  const app = await signedIn({
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);

        return { body: { message: { ...message, ts: 500, u: user } } };
      },

      ["POST " + v1 + "chat.update"]: (req) => {
        const { roomId, msgId, text } = JSON.parse(req.body!);

        return {
          body: {
            message: {
              _id: msgId,
              rid: roomId,
              msg: text,
              ts: 500,
              _updatedAt: 600,
              editedAt: 600,
              u: user,
            },
          },
        };
      },

      ["POST " + v1 + "chat.delete"]: { body: { success: true } },
    },
  });

  await app.type("id:composer", "*hello*");
  await app.press("id:send");
  await app.waitUntil(() => app.texts().join(" ").includes("hello"));
  await app.hover("text:hello");
  await app.press("id:message-more");
  await app.press("id:edit");
  await app.clear("id:composer");
  await app.type("id:composer", "edited");
  await app.press("id:send");
  await app.waitFor("text:edited");
  await app.hover("text:edited");
  await app.press("id:message-more");
  await app.press("id:delete");
  expect(app.texts()).toContain("edited");
  await app.press("id:confirm-delete");
  await app.waitUntil(() => !app.texts().includes("edited"));
});

test("normalizes subpaths and accepts HTTP and HTTPS workspaces while rejecting unsafe URLs", () => {
  expect(workspaceURL(" chat.example.org/tenant/ ")).toBe("https://chat.example.org/tenant");
  expect(workspaceURL("http://plain.example.org/")).toBe("http://plain.example.org");
  expect(workspaceURL("http://127.0.0.1:8123/")).toBe("http://127.0.0.1:8123");

  for (const value of [
    "ftp://example.org",
    "file:///tmp",
    "https://user:pass@host",
    "https://host/?x=s",
  ]) {
    expect(() => workspaceURL(value)).toThrow();
  }
});

test("maps direct messages, private teams and favorites without showing unjoined rooms", () => {
  const rooms = roomIndex(
    [
      { _id: "d", t: "d" },
      { _id: "t", name: "Team", teamMain: true, t: "p" },
      { _id: "x", t: "c" },
    ],

    [{ rid: "d", fname: "Alice", unread: 8 }, { rid: "t", f: true }, { rid: "unrelated" }],
  );

  expect(rooms).toHaveLength(2);
  expect(rooms[0]).toMatchObject({ name: "Alice", unread: 8, section: "direct" });
  expect(rooms[1]).toMatchObject({ private: true, section: "teams", favorite: true });
});

test("keeps the newest version of a message and ignores cross-room events", () => {
  const echo = decodeMessage({
    _id: "1",
    rid: "A",
    msg: "after",
    ts: { $date: 500 },
    _updatedAt: { $date: 800 },
  });

  const ack = decodeMessage({
    _id: "1",
    rid: "A",
    msg: "before",
    ts: "1970-01-01T00:00:00.500Z",
  });

  expect(mergeMessages([echo], [echo, ack, { ...ack, rid: "B", id: "2" }], "A")).toEqual([
    echo,
  ]);
});

test("sign-in keeps only registration and password recovery below the form and does not query partial addresses", async () => {
  for (const locale of ["zh-CN", "en"]) {
    const app = await desktop({ locale, clock: {}, network: routes });
    expect(app.shows("id:addresses-import")).toBe(false);
    await app.type("id:server", "http://chat.example.org");

    for (const id of [
      "addresses-import",
      "open-login-link",
      "check-sso",
      "sso-open-browser",
      "sso-providers",
      "legal-terms",
      "legal-privacy",
      "legal-notice",
    ]) {
      expect(app.shows("id:" + id)).toBe(false);
    }

    for (const id of ["username", "password", "connect", "open-register", "open-forgot"]) {
      expect(app.shows("id:" + id)).toBe(true);
    }

    expect(app.requests().some((req) => req.url.includes("/settings."))).toBe(false);
  }
});

test("sign-in shows only the current workspace's visible providers below its address", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.oauth"]: {
        body: {
          services: [
            {
              name: "nextcloud",
              custom: false,
              hideButtonOnMobile: true,
              buttonLabelText: "Nextcloud",
            },

            { service: "nextcloud", buttonLabelText: "Duplicate" },
            { service: "hidden", showButton: false },
            { name: "disabled", enabled: false },
            { name: "../other" },
            { service: ".." },
            null,
          ],
        },
      },

      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "Accounts_RegistrationForm", value: "Public" },
            { _id: "Layout_Terms_of_Service", value: "Site terms" },
            { _id: "Layout_Privacy_Policy", value: "Private site" },
            { _id: "Layout_Legal_Notice", value: "Legal text" },
          ],
        },
      },

      "https://plain.example.org/api/v1/settings.oauth": { body: { services: [] } },
      "https://plain.example.org/api/v1/settings.public?*": { body: { settings: [] } },
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant/");
  await app.submit("id:server");
  await app.waitFor("id:sso-nextcloud");
  const provider = app.layout("id:sso-nextcloud")!;

  expect(
    provider.y > app.layout("id:server")!.y && provider.y < app.layout("id:username")!.y,
  ).toBe(true);
  expect(app.texts()).toContain("Nextcloud");
  expect(app.texts()).not.toContain("Duplicate");

  for (const id of [
    "sso-disabled",
    "sso-hidden",
    "sso-open-browser",
    "sso-..",
    "legal-privacy",
    "legal-notice",
  ]) {
    expect(app.shows("id:" + id)).toBe(false);
  }

  await app.press("id:sso-nextcloud");
  expect(app.openedUrls()).toEqual([
    "https://chat.example.org/tenant/oauth/nextcloud?loginClient=desktop",
  ]);

  await app.press("id:sso-cancel");
  await app.press("id:open-register");
  await app.waitFor("id:legal-privacy");
  expect(app.shows("id:legal-notice")).toBe(true);
  expect(app.layout("id:register-submit")!.clipped).toBe(false);
  expect(app.shows("id:sso-providers")).toBe(false);
  await app.press("id:language-en");
  expect(app.layout("id:register-submit")!.clipped).toBe(false);
  await app.press("text:" + en.login.back);
  expect(app.shows("id:legal-privacy")).toBe(false);
  expect(app.shows("id:sso-nextcloud")).toBe(true);
  expect(app.requests().filter((r) => r.url === v1 + "settings.oauth")).toHaveLength(1);
  await app.clear("id:server");
  expect(app.shows("id:sso-providers")).toBe(false);
  await app.type("id:server", "plain.example.org");
  await app.submit("id:server");
  await app.wait(50);

  expect(
    app.requests().some((r) => r.url === "https://plain.example.org/api/v1/settings.oauth"),
  ).toBe(true);
  expect(app.shows("id:sso-providers")).toBe(false);
  expect(app.shows("id:open-register")).toBe(true);
  expect(app.shows("id:open-forgot")).toBe(true);
});

test("sign-in checks a selected workspace and retries unavailable services on confirmation", async () => {
  let attempts = 0;
  const app = await desktop({
    clock: {},
    storage: {
      "workspaceAddresses:v1": JSON.stringify([
        { title: "Saved", url: "https://chat.example.org/tenant" },
      ]),
    },

    network: {
      ...routes,
      [v1 + "settings.oauth"]: () =>
        ++attempts === 1
          ? { status: 503, body: { success: false } }
          : {
              body: {
                services: [
                  { service: "company", loginStyle: "popup", buttonLabelText: "Company" },
                ],
              },
            },
    },
  });

  await app.waitFor("id:address-select-0");
  expect(attempts).toBe(0);
  await app.press("id:address-select-0");
  await app.wait(40);
  expect(attempts).toBe(1);
  expect(app.shows("id:sso-providers")).toBe(false);
  await app.submit("id:server");
  await app.waitFor("id:sso-company");
  expect(attempts).toBe(2);
  await app.press("id:sso-company");
  expect(app.openedUrls()).toEqual([
    "https://chat.example.org/tenant/login?loginClient=desktop",
  ]);
});

test("sign-in ignores late responses from a previous site and allows password login if discovery fails", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      "https://old.example.org/api/v1/settings.oauth": {
        delay: 500,
        body: { services: [{ name: "nextcloud" }] },
      },

      "https://old.example.org/api/v1/settings.public?*": {
        delay: 400,
        body: { settings: [{ _id: "LDAP_Enable", value: true }] },
      },

      [v1 + "settings.oauth"]: { status: 503, body: { success: false } },
    },
  });

  await app.type("id:server", "https://old.example.org");
  await app.submit("id:server");
  await app.clear("id:server");
  await app.type("id:server", "https://chat.example.org/tenant");
  await app.submit("id:server");
  await app.wait(600);
  expect(app.shows("id:sso-providers")).toBe(false);
  expect(app.texts()).not.toContain(zh.login.ldap);
  expect(app.texts()).not.toContain(zh.error.network);
  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
  await app.waitFor("id:composer");
});

test("keeps the sign-in button busy through authentication and room loading", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "login"]: { ...routes["POST " + v1 + "login"], delay: 600 },
      [v1 + "rooms.get"]: { ...routes[v1 + "rooms.get"], delay: 800 },
    },
  });

  const button = () => app.accessibility("id:connect");
  const loading = { name: zh.login.submitting, busy: true, disabled: true };
  expect(button()?.busy).toBe(false);
  await login(app);
  expect(button()).toMatchObject(loading);
  await expect(app.press("id:connect")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });

  await app.wait(700);
  expect(app.requests().some((r) => r.url === v1 + "rooms.get")).toBe(true);
  expect(button()).toMatchObject(loading);
  expect(app.layout("id:connect")!.clipped).toBe(false);
  await app.waitFor("text:Welcome");
  expect(app.shows("id:connect")).toBe(false);
  expect(app.requests().filter((r) => r.url === v1 + "login")).toHaveLength(1);
});

test("clears the sign-in indicator after a failed keyboard submission and allows retry", async () => {
  let attempts = 0;
  const app = await desktop({
    locale: "en",
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "login"]: () =>
        ++attempts === 1
          ? { status: 401, delay: 500, body: { status: "error" } }
          : routes["POST " + v1 + "login"],
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant/");
  await app.type("id:username", "sample");
  await app.type("id:password", "first-attempt");
  await app.submit("id:password");

  expect(app.accessibility("id:connect")).toMatchObject({
    name: en.login.submitting,
    busy: true,
    disabled: true,
  });

  await app.waitFor("text:" + en.error.unauthorized);
  expect(app.accessibility("id:connect")).toMatchObject({ name: en.login.signIn, busy: false });
  expect(app.value("id:password")).toBe("");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
  await app.waitFor("text:Welcome");
  expect(attempts).toBe(2);
});

test("signs in, sends directly, blocks plaintext in encrypted rooms and clears the account", async () => {
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);

        return { body: { message: { ...message, ts: 500, u: user } } };
      },
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "Working");
  await app.press("id:send");
  await app.waitFor("text:Working");
  expect(app.value("id:composer")).toBe("");
  await app.press("id:room-two");
  expect(app.texts()).toContain("端到端加密会话");
  expect(app.enabled("id:send")).toBe(false);
  await app.press("id:account");
  await app.press("id:logout");
  expect(app.shows("id:server")).toBe(true);
  const logout = app.requests().filter((r) => r.url === v1 + "logout" && r.method === "POST");
  expect(logout).toHaveLength(1);
  expect(Object.values(logout[0].headers)).toContain("fixture-only");
  expect(Object.values(logout[0].headers)).toContain(user._id);
  expect(JSON.stringify(app.storage())).not.toContain("fixture-only");
  expect(JSON.stringify(app.storage())).not.toContain("test-only");
  expect(app.requests().every((req) => req.url.startsWith(base))).toBe(true);
});

test("a cleared draft stays empty after restarting with a restored session", async () => {
  const app = await signedIn({ clock: {} });
  await app.type("id:composer", "temporary draft");
  await app.wait(450);
  const restored = await desktop({ storage: app.storage(), network: routes, clock: {} });
  await restored.waitFor("id:composer");
  expect(restored.value("id:composer")).toBe("temporary draft");
  await restored.clear("id:composer");
  await restored.wait(450);
  const restarted = await desktop({ storage: restored.storage(), network: routes });
  await restarted.waitFor("id:composer");
  expect(restarted.value("id:composer")).toBe("");
});

test("a room encrypted between sessions cannot restore plaintext drafts or pending messages", async () => {
  const key = encodeURIComponent("https://chat.example.org/tenant|me");
  const app = await signedIn({
    clock: {},
    storage: {
      ["drafts:v1:" + key]: JSON.stringify({
        rooms: { one: messageDocument("still here"), two: messageDocument("stale draft") },
        threads: { note: { rid: "two", text: "stale reply" } },
      }),

      ["outbox:v1:" + key]: JSON.stringify([
        { id: "pending", rid: "two", text: "stale message" },
      ]),
    },
  });

  expect(app.value("id:composer")).toBe("still here");
  await app.press("id:room-two");
  await app.wait(450);
  expect(app.shows("id:outbox-banner")).toBe(false);
  expect(JSON.stringify(app.storage())).not.toContain("stale");
  expect(JSON.stringify(app.storage())).toContain("still here");
  expect(app.requests().some((r) => r.url.endsWith("chat.sendMessage"))).toBe(false);
});

test("a late Spotlight response cannot repopulate a shorter search", async () => {
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "spotlight?*"]: {
        delay: 800,
        body: { users: [{ _id: "u-zoe", username: "zoe", name: "Zoe" }], rooms: [] },
      },
    },
  });

  await app.type("id:search", "zo");
  await app.wait(250);
  expect(app.requests().some((r) => r.url.startsWith(v1 + "spotlight?"))).toBe(true);
  await app.clear("id:search");
  await app.type("id:search", "x");
  await app.wait(900);
  expect(app.shows("id:spotlight-user-zoe")).toBe(false);
});

test("keeps the draft if a server refuses a write and never automatically retries it", async () => {
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: {
        status: 400,
        body: { errorType: "restricted-workspace" },
      },
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "keep this");
  await app.press("id:send");
  await app.waitUntil(() => app.texts().some((s) => s.includes("限制发送")));
  await preferences(app);
  await app.press("id:language-en");
  await app.press("id:settings-close");
  expect(app.texts()).toContain("Lobby · This workspace currently restricts sending messages.");
  expect(app.texts()).toContain("Welcome");
  expect(app.value("id:composer")).toBe("keep this");
  expect(app.requests().filter((req) => req.url.endsWith("chat.sendMessage"))).toHaveLength(1);
});

test("a room made read-only during send refreshes posting rights and keeps the draft", async () => {
  let locked = false;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.get"]: () => ({
        body: { update: [{ _id: "one", name: "Lobby", t: "c", ro: locked }] },
      }),

      ["POST " + v1 + "chat.sendMessage"]: () => {
        locked = true;

        return {
          status: 400,
          body: {
            success: false,
            error: "You can't send messages because the room is readonly.",
          },
        };
      },
    },
  });

  await app.type("id:composer", "pending");
  await app.press("id:send");
  await app.waitUntil(() => app.texts().some((t) => t.includes(zh.error.roomReadOnly)));
  await app.waitUntil(() => !app.enabled("id:send"));
  expect(app.value("id:composer")).toBe("pending");
  locked = false;
  await app.press("id:refresh");
  await app.waitUntil(() => app.enabled("id:send"));
  expect(app.value("id:composer")).toBe("pending");
  expect(app.requests().filter((r) => r.url.endsWith("chat.sendMessage"))).toHaveLength(1);
});

test("stages an attachment only after Send and confirms it in the same room", async () => {
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "rooms.media/one"]: { body: { file: { _id: "file-id" } } },
      ["POST " + v1 + "rooms.mediaConfirm/one/file-id"]: {
        body: {
          message: {
            _id: "uploaded",
            rid: "one",
            ts: 800,
            file: { name: "note.txt" },
            u: user,
          },
        },
      },
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  app.onPick(() => [{ name: "note.txt", type: "text/plain", data: new Uint8Array([65, 66]) }]);
  await app.press("id:attach");
  await app.waitFor("id:clear-attachment");
  await app.clear("id:attachment-name");
  await app.type("id:attachment-name", "meeting.txt");
  await app.type("id:attachment-caption", "Notes");
  await app.type("id:composer", "Summary");
  expect(app.requests().filter((r) => r.url.includes("rooms.media"))).toHaveLength(0);
  await app.press("id:send");
  await app.waitFor("id:message-uploaded");
  expect(app.shows("id:clear-attachment")).toBe(false);

  expect(
    app
      .requests()
      .filter((r) => r.url.includes("rooms.media"))
      .map((r) => r.url),
  ).toEqual([v1 + "rooms.media/one", v1 + "rooms.mediaConfirm/one/file-id"]);
  const posted = app.requests().find((r) => r.url.endsWith("/rooms.mediaConfirm/one/file-id"));

  expect(JSON.parse(posted!.body!)).toEqual({
    msg: "Summary",
    description: "Notes",
    fileName: "meeting.txt",
  });
});

test("workspace upload policy applies to the picker and pasted images", async () => {
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "FileUpload_MediaTypeWhiteList", value: "text/*" },
            { _id: "FileUpload_MediaTypeBlackList", value: "text/html" },
            { _id: "FileUpload_MaxFileSize", value: 32 },
          ],
        },
      },
    },
  });

  app.onPick(() => [{ name: "index.html", type: "text/html", data: new Uint8Array([1]) }]);
  await app.press("id:attach");
  await app.waitFor("text:" + zh.error.fileType);
  expect(app.shows("id:clear-attachment")).toBe(false);
  const path = fixtureFile("policy.png");
  await writeFile(path, new Uint8Array([1, 2]));
  try {
    await app.paste("id:composer", { files: [path] });
  } finally {
    await unlink(path);
  }

  expect(app.shows("id:clear-attachment")).toBe(false);
  expect(app.requests().some((r) => r.url.includes("rooms.media"))).toBe(false);
});

test("image attachments prefer the server thumbnail and keep encrypted files private", async () => {
  const image = decodeMessage(photo).images![0];
  expect(image).toMatchObject({ downloadUrl: originalImagePath, size: 3912 });
  expect([image.url, image.width, image.height, image.preview]).toEqual([
    imagePath,
    360,
    180,
    "data:image/png;base64," + png,
  ]);

  expect(decodeMessage({ ...photo, t: "e2e" }).images).toBe(undefined);
  expect(decodeMessage({ ...photo, attachments: [] }).images![0].url).toBe(originalImagePath);
  const nonDownloadable = decodeMessage({
    ...photo,
    attachments: [{ ...photo.attachments[0], title_link_download: false }],
  }).images![0];
  expect(nonDownloadable.downloadUrl).toBe(null);
  const small = decodeMessage({
    ...photo,
    attachments: [
      {
        ...photo.attachments[0],
        image_dimensions: { width: 48, height: 24 },
        image_preview: "not an image",
      },
    ],
  }).images![0];
  expect([small.width, small.height, small.preview]).toEqual([48, 24, undefined]);
  const response = new Response(new Uint8Array(Buffer.from(png, "base64")), {
    headers: { "content-type": "image/png" },
  });

  expect(await readImage(response)).toBe(image.preview);
});

test("image URLs stay within the authenticated workspace file route", () => {
  const host = "https://chat.example.org/tenant";

  for (const path of [imagePath, "/tenant" + imagePath, imageAddress]) {
    expect(imageURL(host, path)).toBe(imageAddress);
  }

  expect(imageURL("https://chat.example.org", imagePath)).toBe(
    "https://chat.example.org" + imagePath,
  );

  for (const path of [
    "//other.example.org" + imagePath,
    "https://other.example.org/tenant" + imagePath,
    "https://user@chat.example.org/tenant" + imagePath,
    "/another" + imagePath,
    imagePath + "?token=ignore",
    "/file-upload/../secrets",
    "/file-upload/id/%2e%2e",
    "/file-upload/id/a%2fb",
    "file:///tenant" + imagePath,
    "data:image/png;base64," + png,
  ]) {
    expect(imageURL(host, path)).toBe(undefined);
  }
});

test("image loading reserves space, sends private headers and allows a manual retry", async () => {
  let attempts = 0;
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [photo] } },
      [imageAddress]: () =>
        ++attempts === 1
          ? { status: 404, delay: 1000 }
          : {
              headers: {
                "content-type": "image/png",
                "content-length": String(maxAttachmentBytes + 1),
              },

              body: "reject",
              delay: 1000,
            },
    },
  });

  await login(app);
  await app.waitFor("id:image-loading");
  expect(app.shows("id:image-preview")).toBe(true);
  const frame = app.layout("id:image-frame")!;
  expect([frame.width, frame.height]).toEqual([360, 180]);
  const request = app.requests().find((r) => r.url === imageAddress)!;
  expect(Object.values(request.headers)).toContain("fixture-only");
  expect(Object.values(request.headers)).toContain("me");
  await app.waitFor("id:image-retry");
  expect(app.layout("id:image-frame")).toEqual(frame);
  expect(attempts).toBe(1);
  await app.press("id:image-retry");
  await app.waitFor("id:image-loading");
  await app.waitFor("id:image-retry");
  expect(attempts).toBe(2);
  expect(app.texts()).toContain(zh.image.retry);

  expect(
    app
      .requests()
      .filter((r) => !r.url.startsWith(base))
      .map((r) => r.url),
  ).toEqual([imageAddress, imageAddress]);
});

test("collapsed or manual images wait for consent and stop loading on room changes", async () => {
  const app = await desktop({
    locale: "en",
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, settings: { preferences: { autoImageLoad: false } } } },
      [v1 + "settings.public?*"]: {
        delay: 250,
        body: {
          settings: [
            { _id: "Accounts_Default_User_Preferences_collapseMediaByDefault", value: true },
          ],
        },
      },

      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { ...photo, attachments: [{ ...photo.attachments[0], collapsed: false }] },
          ],
        },
      },

      [imageAddress]: { headers: { "content-type": "image/png" }, open: true },
    },
  });

  await login(app);
  await app.waitFor("id:image-toggle");
  expect(app.shows("id:image-frame")).toBe(false);
  expect(app.shows("id:image-download")).toBe(true);
  await app.press("id:image-toggle");
  await app.waitFor("id:image-load");
  expect(app.shows("id:image-download")).toBe(true);
  expect(app.texts()).toContain(en.image.load);
  expect(app.requests().every((r) => r.url.startsWith(base))).toBe(true);
  await app.setViewport(620, 540);
  await app.press("id:toggle");
  const frame = app.layout("id:image-frame")!;
  expect(frame.width < 360 && frame.width > 150).toBe(true);
  expect(Math.abs(frame.width - 2 * frame.height) <= 1).toBe(true);
  await app.press("id:image-load");
  await app.waitFor("id:image-loading");
  await app.press("id:room-two");
  expect(app.shows("id:image-frame")).toBe(false);
  expect(app.requests().filter((r) => r.url === imageAddress)).toHaveLength(1);
});

test("the lightbox fetches and copies the original only after a thumbnail is opened", async () => {
  const copied: string[] = [];
  const original = imageResponse.body.replace("GIF89a", "GIF87a");
  const app = await signedIn({
    clock: {},
    modules: {
      nsh: { "Clipboard.writeImage": (src: string) => copied.push(src) },
    },
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [photo] } },
      [imageAddress]: imageResponse,
      [originalImageAddress]: { ...imageResponse, body: original, delay: 500 },
    },
  });

  await app.waitFor("id:image-open");
  const files = () => app.requests().filter((req) => req.url.includes("/file-upload/"));
  expect(files().map((req) => req.url)).toEqual([imageAddress]);
  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox-preview");
  expect(files().map((req) => req.url)).toEqual([imageAddress, originalImageAddress]);
  expect(Object.values(files()[1].headers)).toContain("fixture-only");
  await app.press("id:image-copy");
  await app.waitUntil(() => copied.length === 1);
  expect(copied[0]).toBe("data:image/gif;base64," + Buffer.from(original).toString("base64"));
  await app.press("id:image-lightbox-close");
  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox-preview");
  expect(files()).toHaveLength(2);
});

test("a failed original decode falls back to the thumbnail and can recover on reopen", async () => {
  const bad = { headers: { "content-type": "image/jpeg" }, body: "invalid image" };
  let attempts = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [photo] } },
      [imageAddress]: imageResponse,
      [originalImageAddress]: () => (++attempts === 1 ? bad : imageResponse),
    },
  });
  await app.failImages("data:image/jpeg;*");
  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  await app.waitFor("text:" + zh.image.thumbnailOnly);
  expect(app.shows("id:image-lightbox-preview")).toBe(true);
  await app.press("id:image-lightbox-close");
  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox-preview");
  expect(attempts).toBe(2);
  expect(app.shows("text:" + zh.image.thumbnailOnly)).toBe(false);
});

test("switching gallery images ignores a late original and loads the selected upload", async () => {
  const nextPath = "/file-upload/second/original.gif";
  const next = {
    ...photo,
    _id: "next",
    ts: 500,
    attachments: [
      {
        ...photo.attachments[0],
        title: "second.gif",
        title_link: nextPath,
        image_url: "/file-upload/second-thumb/thumbnail.gif",
        collapsed: true,
      },
    ],
  };
  const nextAddress = "https://chat.example.org/tenant" + nextPath;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [photo, next] } },
      [imageAddress]: imageResponse,
      [originalImageAddress]: { status: 404, delay: 1500 },
      [nextAddress]: imageResponse,
    },
  });

  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  await app.waitFor("id:image-next");
  expect(app.enabled("id:image-copy")).toBe(false);
  await app.press("id:image-next");
  await app.waitFor("id:image-lightbox-preview");
  await app.clock!.runFor(2000);
  expect(app.shows("text:" + zh.image.thumbnailOnly)).toBe(false);
  expect(
    app
      .requests()
      .filter((r) => r.url.includes("/file-upload/"))
      .map((r) => r.url),
  ).toEqual([imageAddress, originalImageAddress, nextAddress]);

  await app.press("id:image-prev");
  await app.waitFor("text:" + zh.image.thumbnailOnly);
  expect(app.shows("id:image-lightbox-preview")).toBe(true);
  expect(app.requests().filter((r) => r.url === imageAddress)).toHaveLength(1);
});

test("the lightbox reuses the inline image for equivalent, blocked or oversized originals", async () => {
  const pictures = [
    { title_link: imageAddress },
    { title_link: "https://outside.example" + originalImagePath },
    { title_link_download: false },
    { image_size: maxAttachmentBytes + 1 },
  ].map((change, index) => ({
    ...photo,
    _id: "item-" + index,
    ts: 100 + index,
    attachments: [{ ...photo.attachments[0], collapsed: index !== 0, ...change }],
  }));
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: pictures } },
      [imageAddress]: imageResponse,
    },
  });
  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  for (let i = 0; i < pictures.length; i++) {
    if (i) {
      await app.press("id:image-next");
    }
    await app.waitFor("id:image-lightbox-preview");
    expect(app.shows("id:image-save")).toBe(i !== 2);
    expect(app.shows("text:" + zh.image.thumbnailOnly)).toBe(i === 3);
  }
  expect(
    app
      .requests()
      .filter((r) => r.url.includes("/file-upload/"))
      .map((r) => r.url),
  ).toEqual([imageAddress]);
});

test("image header downloads the original while the thumbnail is collapsed", async () => {
  const bytes = Buffer.from(fixtureGif, "base64");
  const path = fixtureFile("renamed.png");
  const suggested: string[] = [];
  const app = await signedIn({
    modules: {
      "nsh/desktop": {
        "FileDialog.saveFile": ({ fileName }: SaveFileOptions) => {
          suggested.push(fileName ?? "");
          return suggested.length === 1 ? null : path;
        },
      },
    },

    network: {
      ...routes,
      [v1 + "me"]: {
        body: { ...user, settings: { preferences: { collapseMediaByDefault: true } } },
      },

      [v1 + "rooms.history?*"]: { body: { messages: [photo] } },
      [imageAddress]: imageResponse,
      [originalImageAddress]: imageResponse,
    },
  });

  const savedImage = () =>
    (JSON.parse(app.storage()["downloadsHistory:v1"] ?? "[]") as DownloadItem[]).find(
      (entry) => entry.name === photo.file.name && entry.status === "completed",
    );
  await app.waitFor("id:image-download");
  expect(app.texts()).toContain("(3.8 KB)");
  expect(app.shows("id:image-frame")).toBe(false);

  try {
    await app.press("id:image-download");
    await app.waitUntil(() => suggested.length === 1 && app.enabled("id:image-download"));
    expect(suggested).toEqual([photo.file.name]);
    expect(app.requests().filter((r) => r.url.includes("/file-upload/"))).toHaveLength(0);
    expect(app.storage()["downloadsHistory:v1"]).toBe(undefined);
    expect(await exists(path)).toBe(false);

    await app.press("id:image-download");
    await app.waitUntil(() => !!savedImage()?.path);
    expect(app.shows("id:image-frame")).toBe(false);
    expect(app.shows("id:image-lightbox")).toBe(false);
    const requests = app.requests().filter((request) => request.url.includes("/file-upload/"));
    expect(requests.map((request) => request.url)).toEqual([originalImageAddress]);
    expect(Object.values(requests[0].headers)).toContain("fixture-only");
    expect(Object.values(requests[0].headers)).toContain("me");
    expect(savedImage()).toMatchObject({ size: bytes.byteLength, path });
    expect(Buffer.from(await readFile(path)).toString("base64")).toBe(fixtureGif);

    await app.press("id:image-toggle");
    await app.waitFor("id:image-open");
    await app.press("id:image-open");
    await app.waitFor("id:image-lightbox");
  } finally {
    await unlink(path).catch(() => {});
  }
});

test("external and unsupported images retain the filename without any file request", async () => {
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { ...photo, attachments: [{ image_url: "https://other.example.org" + imagePath }] },
            {
              ...photo,
              _id: "svg",
              file: { name: "test.svg" },
              attachments: [{ image_url: imagePath, image_type: "image/svg+xml" }],
            },
          ],
        },
      },
    },
  });

  await login(app);
  await app.waitFor("text:" + photo.file.name);
  expect(app.texts()).toContain("test.svg");
  expect(app.shows("id:image-frame")).toBe(false);
  expect(app.requests().every((r) => r.url.startsWith(base))).toBe(true);
});

test("a picked image previews locally before upload and stays available after failure", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "rooms.media/one"]: {
        status: 403,
        body: { success: false },
        delay: 1200,
      },
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  app.onPick(() => [
    { name: "photo.png", type: "image/png", data: new Uint8Array(Buffer.from(png, "base64")) },
  ]);

  await app.press("id:attach");
  await app.waitFor("id:file-preview");
  await app.setViewport(620, 475);
  expect(app.requests().some((r) => r.url.includes("rooms.media"))).toBe(false);
  await app.press("id:send");
  expect(app.texts()).toContain(zh.composer.uploading);
  await app.waitUntil(() => app.enabled("id:send"));
  expect(app.shows("id:file-preview")).toBe(true);
  await app.press("id:clear-attachment");
  expect(app.shows("id:file-preview")).toBe(false);
  expect(app.enabled("id:send")).toBe(false);
});

test("removal notices show the right person, compact avatar and inline timestamp in rooms and threads", async () => {
  const sender = { _id: "bob", name: "张超", username: "zhangchao" };
  const moderator = { _id: "moderator", username: "moderator" };
  const original = {
    _id: "original",
    rid: "one",
    ts: 100,
    u: sender,
    msg: "Hello",
    tcount: 1,
    tlm: 600,
  };

  const removed = {
    _id: "removed",
    rid: "one",
    ts: 200,
    t: "rm",
    u: sender,
    editedAt: 9000,
    editedBy: { _id: sender._id, username: sender.username },
    msg: "discard this",
    attachments: photo.attachments,
  };

  const moderated = { ...removed, _id: "moderated", editedBy: moderator, ts: 300 };
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            original,
            removed,
            moderated,
            { ...removed, _id: "unknown", ts: 400, editedBy: undefined },
            {
              ...removed,
              _id: "long",
              ts: 500,
              editedBy: { ...moderator, name: "Very long name ".repeat(14) },
            },
          ],
        },
      },

      [v1 + "users.info?username=moderator"]: {
        body: { user: { ...moderator, name: "李明" } },
      },

      [v1 + "chat.getThreadMessages?*"]: {
        body: { messages: [{ ...moderated, _id: "reply", tmid: original._id, ts: 600 }] },
      },

      "https://chat.example.org/tenant/avatar/zhangchao?*": imageResponse,
    },
  });

  const row = "id:message-removed";
  const avatar = row + " >> id:avatar-image";
  await app.waitFor(avatar);
  await app.waitFor("id:author-moderated >> text:李明");
  expect(app.shows("id:author-removed >> text:张超")).toBe(true);
  expect(app.shows("id:author-removed >> text:@zhangchao")).toBe(true);
  expect(app.shows("id:author-moderated >> text:@moderator")).toBe(true);
  expect(app.shows("id:message-moderated >> text:张超")).toBe(false);
  expect(app.shows("id:message-unknown >> text:" + zh.system.senderMessageRemoved)).toBe(true);
  expect(app.texts()).not.toContain("discard this");
  expect(app.shows("id:image-frame")).toBe(false);
  const normal = app.layout("id:message-original >> id:avatar-image")!;
  const small = app.layout(avatar)!;
  expect(small).toMatchObject({ width: 18, height: 18 });
  expect(small.x + small.width).toBe(normal.x + normal.width);
  expect(app.layout("id:author-removed")!.x).toBe(app.layout("id:author-original")!.x);
  const label = app.layout(row + " >> text:" + zh.system.removedMessage)!;
  const stamp = app.layout("id:message-time-removed")!;
  expect(Math.abs(stamp.x - label.x - label.width - 4)).toBeLessThan(1);
  expect(app.layout(row)!.height).toBe(34);
  await app.setViewport(510, 560);
  expect(app.layout("id:message-time-long")?.clipped).toBe(false);
  expect(app.layout("id:message-long")!.height).toBe(34);
  await app.setViewport(1170, 780);
  await app.press("id:author-moderated");
  await app.waitFor("id:user-card >> text:李明");
  await app.press("id:user-card-close");
  await app.press("id:thread-summary-original");
  await app.waitFor("id:thread-reply-reply >> text:@moderator");
  expect(app.shows("id:thread-reply-reply >> text:" + zh.system.removedMessage)).toBe(true);
  expect(app.requests().filter((req) => req.url.includes("users.info?"))).toHaveLength(1);
});

test("sync replaces an existing message with the removal notice and handles anonymous removals", async () => {
  const app = await signedIn({
    locale: "en",
    clock: {},
    network: {
      ...routes,
      [v1 + "chat.syncMessages?*"]: {
        body: {
          result: {
            updated: [
              {
                _id: "a",
                rid: "one",
                t: "rm",
                ts: 100,
                u: user,
                editedBy: { _id: "mod", username: "moderator", name: "Kate" },
              },

              { _id: "anonymous", rid: "one", t: "rm", ts: 200 },
            ],

            deleted: [],
          },
        },
      },
    },
  });

  await app.waitFor("text:Welcome");
  await app.press("id:refresh");
  await app.waitFor("id:message-a >> text:" + en.system.removedMessage);
  expect(app.shows("id:author-a >> text:Kate")).toBe(true);
  expect(app.shows("id:message-anonymous >> text:" + en.system.deleted)).toBe(true);
  expect(app.shows("id:author-anonymous")).toBe(false);
  expect(app.texts()).not.toContain("Welcome");
  await app.hover("id:message-a");
  expect(app.shows("id:quote")).toBe(false);
});

test("refresh applies deletions even when the history page still includes the message", async () => {
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "chat.syncMessages?*"]: {
        body: { result: { updated: [], deleted: [{ _id: "a" }] } },
      },
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:refresh");
  await app.waitFor("text:暂无消息");
  expect(app.texts()).not.toContain("Welcome");
});

test("reconnect drains message pages, retries a failed page, and refreshes background unread counts", async () => {
  const original = {
    _id: "a",
    rid: "one",
    msg: "Old contents",
    ts: 100,
    _updatedAt: 100,
    u: user,
  };

  const deleted = { ...original, _id: "removed-offline", msg: "Deleted while offline" };
  const latest = { ...original, _id: "latest", msg: "Latest page", ts: 600, _updatedAt: 600 };
  const syncRequests: string[] = [];
  let reconnected = false;
  let failNextPage = true;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "bg", t: "c", name: "Background" },
          ],
        },
      },

      [v1 + "subscriptions.get"]: () => ({
        body: { update: [{ rid: "one" }, { rid: "bg", unread: reconnected ? 8 : 0 }] },
      }),

      [v1 + "rooms.history?*"]: () => ({
        body: { messages: reconnected ? [latest] : [original, deleted] },
      }),

      [v1 + "chat.syncMessages?*"]: (req) => {
        const params = new URL(req.url).searchParams;
        const next = params.get("next");
        const type = params.get("type");
        syncRequests.push(type ? type + ":" + next : "legacy");
        if (!type) {
          return { body: { result: { updated: [], deleted: [{ _id: deleted._id }] } } };
        }

        if (type === "DELETED") {
          return { body: { result: { updated: [], deleted: [], cursor: { next: "170" } } } };
        }

        if (next === "99") {
          return {
            body: {
              result: {
                updated: [{ ...original, msg: "Edited while offline", _updatedAt: 200 }],
                deleted: [],
                cursor: { next: "200" },
              },
            },
          };
        }

        if (next === "199" && failNextPage) {
          failNextPage = false;

          return { status: 503, body: { success: false } };
        }

        return {
          body: {
            result: {
              updated: [
                {
                  ...latest,
                  _id: "missed",
                  msg: "From an intermediate page",
                  ts: 250,
                  _updatedAt: 250,
                },
              ],

              deleted: [],
              cursor: { next: null },
            },
          },
        };
      },
    },
  });

  await app.waitFor("text:Deleted while offline");
  await app.setNetworkState({ kind: "none" });
  reconnected = true;
  await app.setNetworkState({ kind: "wifi" });
  await app.waitFor("id:alert-copy-diag");
  expect(app.texts()).toContain("Old contents");
  expect(app.texts()).toContain("Deleted while offline");
  expect(app.texts()).not.toContain("From an intermediate page");
  await app.press("id:refresh");
  await app.waitFor("text:From an intermediate page");
  expect(app.texts()).toContain("Edited while offline");
  expect(app.texts()).toContain("Latest page");
  expect(app.texts()).not.toContain("Deleted while offline");
  expect(app.shows("id:room-bg >> text:8")).toBe(true);
  expect(syncRequests.filter((req) => req === "UPDATED:99")).toHaveLength(2);
  expect(syncRequests.filter((req) => req === "UPDATED:199")).toHaveLength(2);
  expect(syncRequests.filter((req) => req === "legacy")).toHaveLength(2);
});

test("verifies an ambiguous send by its original ID without posting twice", async () => {
  let id = "";
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        id = JSON.parse(req.body!).message._id;

        return { error: "offline" };
      },

      [v1 + "chat.getMessage?*"]: (req) => {
        const received = new URL(req.url).searchParams.get("msgId");

        return {
          body: { message: { _id: received, rid: "one", u: user, ts: 210, msg: "ack test" } },
        };
      },
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "ack test");
  await app.press("id:send");
  await app.waitUntil(() => app.value("id:composer") === "");
  expect(app.shows("id:message-" + id)).toBe(true);
  expect(app.requests().filter((req) => req.url.endsWith("chat.sendMessage"))).toHaveLength(1);
});

test("isolates two accounts with identical room IDs on the same server", async () => {
  let account = 0;
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "login"]: () => {
        account++;

        return { body: { data: { userId: "u" + account, authToken: "token" + account } } };
      },

      [v1 + "me"]: () => ({ body: { _id: "u" + account, username: "user" + account } }),
    },
  });

  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "first draft");
  await login(app);
  await app.waitFor("id:tab-user2");
  expect(app.value("id:composer")).toBe("");
  await app.type("id:composer", "second draft");
  const first = app.layout("id:tab-user1")!;
  const second = app.layout("id:tab-user2")!;
  expect(second.x).toBeGreaterThan(first.x);
  expect(second.y).toBe(first.y);
  await app.press("id:tab-user1");
  expect(app.value("id:composer")).toBe("first draft");
  await app.press("id:tab-user2");
  expect(app.value("id:composer")).toBe("second draft");
  await app.drag("id:tab-user2", "id:tab-user1", { hold: 650 });
  await app.waitUntil(() => JSON.parse(app.storage().sessions).sessions[0].uid === "u2");
  expect(JSON.parse(app.storage().sessions).active).toBe("https://chat.example.org/tenant|u2");
  expect(app.value("id:composer")).toBe("second draft");
  expect(app.requests().filter((r) => r.url === v1 + "login")).toHaveLength(2);
});

test("switching accounts restores the focused conversation or thread and its selection", async () => {
  const sessions = ["alice", "bob"].map((uid) => ({
    uid,
    username: uid,
    token: "fixture-" + uid,
    base: "https://chat.example.org/tenant",
    roomId: "one",
  }));

  const app = await desktop({
    clock: {},
    storage: { sessions: JSON.stringify({ sessions, active: sessions[0].base + "|alice" }) },
    network: {
      ...routes,
      [v1 + "me"]: (req) => {
        const { uid } = sessions.find((s) => Object.values(req.headers).includes(s.uid))!;

        return { body: { _id: uid, username: uid } };
      },

      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { _id: "post", rid: "one", ts: 100, u: user, msg: "Root", tcount: 1, tlm: 105 },
          ],
        },
      },

      [v1 + "chat.getThreadMessages?*"]: { body: { messages: [], total: 0 } },
    },
  });

  await app.waitFor("id:thread-summary-post");
  await app.type("id:composer", "Alice");
  await app.keyboard.press("Shift+ArrowLeft");
  await app.keyboard.press("Shift+ArrowLeft");
  await app.press("id:tab-bob");
  await app.waitFor("id:thread-summary-post");
  await app.type("id:composer", "Bob");
  await app.press("id:thread-summary-post");
  await app.waitFor("id:thread-composer");
  await app.type("id:thread-composer", "中文草稿");
  await app.keyboard.press("mod+a");
  await app.press("id:tab-alice");
  expect(app.shows("id:thread-panel")).toBe(false);
  await app.keyboard.press("Backspace");
  expect(app.value("id:composer")).toBe("Ali");
  await app.press("id:tab-bob");
  await app.waitFor("id:thread-composer");
  await app.keyboard.press("Backspace");
  expect(app.value("id:thread-composer")).toBe("");
  await app.type("id:thread-composer", "中稿");
  await app.press("id:add");
  await app.waitFor("id:server");
  await app.keyboard.press("escape");
  await app.waitFor("id:thread-composer");
  expect(app.value("id:thread-composer")).toBe("中稿");
  expect(app.value("id:composer")).toBe("Bob");
  await app.press("id:tab-alice");
  await app.press("id:tab-bob");
  await app.keyboard.press("Backspace");
  expect(app.value("id:thread-composer")).toBe("中");
  await app.press("id:thread-close");
  await app.press("id:tab-alice");
  await app.press("id:tab-bob");
  expect(app.shows("id:thread-panel")).toBe(false);
});

test("all desktops share the same app-drawn tab bar and localized window controls", async () => {
  expect(config.window.titleBar).toEqual({ style: "hidden", height: 41, controls: "app" });
  expect(config.window.closeOnPress).toBe(false);

  for (const platform of ["linux", "windows", "macos"] as const) {
    const app = await desktop({ platform });
    const controls = ["minimize", "maximize", "close"] as const;
    const checkBar = (width: number, labels: typeof en.window) => {
      const bar = app.layout("id:title-bar")!;
      const drag = app.layout("id:window-drag")!;
      expect(bar.y).toBe(0);
      expect(drag.width).toBeGreaterThan(0);
      let x = drag.x + drag.width;

      for (const control of controls) {
        const id = "id:window-" + control;
        const box = app.layout(id)!;
        expect(box.clipped).toBe(false);
        expect(box.y).toBe(bar.y);
        expect(box.height).toBe(bar.height);
        expect(box.x).toBeGreaterThanOrEqual(x);
        expect(app.accessibility(id)).toMatchObject({ role: "button", label: labels[control] });
        x = box.x + box.width;
      }

      expect(x).toBe(width);
    };

    checkBar(1170, zh.window);
    await app.setViewport(620, 475);
    expect(app.shows("id:server")).toBe(true);
    await app.press("id:language-en");
    await app.press("id:theme-dark");
    checkBar(620, en.window);
  }
});

test("narrow windows reserve space for dragging and controls even when workspace tabs overflow", async () => {
  let account = 0;
  const app = await desktop({
    width: 620,
    height: 475,
    network: {
      ...routes,
      ["POST " + v1 + "login"]: () => {
        account++;

        return { body: { data: { userId: "u" + account, authToken: "fixture" + account } } };
      },

      [v1 + "me"]: () => ({ body: { _id: "u" + account, username: "user" + account } }),
    },
  });

  for (let i = 1; i <= 3; ++i) {
    await login(app);
    await app.waitFor("text:Welcome");
  }

  expect(app.shows("id:workspace-list")).toBe(true);
  const add = app.layout("id:add")!;
  const drag = app.layout("id:window-drag")!;
  expect(add.clipped).toBe(false);
  expect(drag.x).toBeGreaterThanOrEqual(add.x + add.width);
  expect(drag.width).toBeGreaterThanOrEqual(48);
  expect(app.layout("id:window-minimize")!.x).toBeGreaterThanOrEqual(drag.x + drag.width);
  expect(app.layout("id:window-close")!.clipped).toBe(false);
  await app.press("id:add");
  expect(app.shows("id:server")).toBe(true);
});

test("Escape and the close button hide the same window without discarding drafts", async () => {
  const app = await signedIn();
  const main = app.window("main");
  await app.type("id:composer", "unsent draft");
  await app.keyboard.press("Escape");
  expect(main.state()?.visible).toBe(false);
  expect(app.quit()).toBe(false);
  await app.reopen();
  expect(main.state()).toMatchObject({ visible: true, focused: true });
  expect(app.value("id:composer")).toBe("unsent draft");
  await main.pressClose();
  expect(main.state()?.visible).toBe(false);
  expect(app.quit()).toBe(false);
  await app.reopen();
  expect(app.windowIds()).toEqual(["main"]);
  expect(main.state()?.visible).toBe(true);
  expect(app.value("id:composer")).toBe("unsent draft");
});

test("tray badges prefer counts over alerts and cap only the displayed number", () => {
  expect(combineBadges([])).toBe(0);
  expect(combineBadges([0, "dot", "dot"])).toBe("dot");
  expect(combineBadges([0, "dot", 1])).toBe(1);
  expect(combineBadges([3, "dot", 5])).toBe(8);

  for (const os of ["linux", "windows"] as const) {
    expect(trayFrame("number", 0, true, os)).toBe("plain");
    expect(trayFrame("number", "dot", true, os)).toBe("dot");
    expect(trayFrame("number", 99, true, os)).toBe(99);
    expect(trayFrame("number", 100, true, os)).toBe(99);
  }

  for (const mode of trayModes) {
    for (const unread of [0, "dot", 1, 99, 100] as const) {
      expect(trayFrame(mode, unread, true, "macos")).toBe("plain");
      expect(trayFrame(mode, unread, false, "macos")).toBe("plain");
    }
  }

  const rooms = roomIndex([{ _id: "r", name: "Lobby", t: "c" }], [{ rid: "r", alert: true }]);
  expect(rooms[0]).toMatchObject({ unread: 0, alert: true });
  const muted = roomIndex(
    [{ _id: "r", t: "c" }],
    [{ rid: "r", alert: true, unreadAlert: "nothing" }],
  );

  expect(muted[0]).toMatchObject({ unread: 0, alert: false });
});

test("blink alternates the whole unbadged icon with transparency only while unread on Windows and Linux", () => {
  for (const os of ["linux", "windows"] as const) {
    for (const mode of trayModes) {
      expect(trayFrame(mode, 0, true, os)).toBe("plain");
      expect(trayFrame(mode, 0, false, os)).toBe("plain");
    }

    for (const unread of ["dot", 1, 150] as const) {
      expect(trayFrame("dot", unread, true, os)).toBe("dot");
      expect(trayFrame("blink", unread, true, os)).toBe("plain");
      expect(trayFrame("blink", unread, false, os)).toBe("transparent");
      expect(trayFrame("off", unread, true, os)).toBe("plain");
    }

    expect(trayFrame("number", 6, true, os)).toBe(6);
  }
});

test("Windows and Linux tray settings default to a dot, save immediately and never set taskbar badges", async () => {
  const unreadRoutes = {
    ...routes,
    [v1 + "subscriptions.get"]: {
      body: { update: [{ rid: "one" }, { rid: "two", unread: 6 }] },
    },
  };

  for (const os of ["linux", "windows"] as const) {
    const badges: number[] = [];
    const app = await signedIn({
      platform: os,
      width: 620,
      height: 475,
      clock: {},
      network: unreadRoutes,
      modules: {
        nsh: {
          "Notifications.setBadge": (count: number) => {
            badges.push(count);
          },
        },
      },
    });

    await app.type("id:composer", "unsent");
    await preferences(app);
    expect(app.texts()).toContain("托盘未读提醒");
    expect(app.shows("id:dock-badge-on")).toBe(false);
    expect(app.shows("id:dock-badge-off")).toBe(false);
    expect(badges).toEqual([]);

    const selected = app.viewStyle("id:tray-dot")!.backgroundColor;
    expect(selected).toBe(app.viewStyle("id:root")!.backgroundColor);
    expect(app.viewStyle("id:tray-number")!.backgroundColor).not.toBe(selected);

    for (const choice of ["number", "blink", "off", "dot", "blink", "off"]) {
      await app.press("id:tray-" + choice);
      expect(app.storage().trayMode).toBe(choice);
      expect(app.viewStyle("id:tray-" + choice)!.backgroundColor).toBe(selected);
      await app.clock!.runFor(1500);
      expect(app.shows("label:6 条未读")).toBe(true);
    }

    await app.press("id:language-en");
    expect(app.texts()).toContain("Tray unread indicator");
    expect(app.layout("id:tray-off")!.clipped).toBe(false);
    expect(app.shows("label:6 unread")).toBe(true);
    await app.keyboard.press("Escape");
    expect(app.shows("id:settings-close")).toBe(false);
    expect(app.window("main").state()?.visible).toBe(true);
    await app.keyboard.press("Escape");
    expect(app.window("main").state()?.visible).toBe(false);
    await app.reopen();
    expect(app.value("id:composer")).toBe("unsent");
    expect(app.storage()).toMatchObject({ trayMode: "off", language: "en" });

    const restarted = await desktop({
      platform: os,
      storage: app.storage(),
      network: unreadRoutes,
    });

    await restarted.waitFor("id:room-one");
    await preferences(restarted);
    expect(restarted.viewStyle("id:tray-off")!.backgroundColor).toBe(selected);
    expect(restarted.viewStyle("id:tray-dot")!.backgroundColor).not.toBe(selected);
    expect(restarted.shows("label:6 unread")).toBe(true);

    const invalid = await signedIn({
      platform: os,
      storage: { trayMode: "unknown" },
      network: unreadRoutes,
    });

    await preferences(invalid);
    expect(invalid.viewStyle("id:tray-dot")!.backgroundColor).toBe(selected);
    expect(badges).toEqual([]);
  }
});

test("macOS keeps the menu bar icon static and exposes a Dock unread badge toggle in settings", async () => {
  const unreadRoutes = {
    ...routes,
    [v1 + "subscriptions.get"]: {
      body: { update: [{ rid: "one" }, { rid: "two", unread: 6 }] },
    },
  };

  const badges: number[] = [];
  const trayCalls: Array<{ icon?: unknown; tooltip?: string } | null> = [];
  const app = await signedIn({
    platform: "macos",
    width: 620,
    height: 475,
    clock: {},
    storage: { trayMode: "blink" },
    network: unreadRoutes,
    modules: {
      nsh: {
        "Notifications.setBadge": (count: number) => {
          badges.push(count);
        },
      },

      "nsh/desktop": {
        "Tray.set": (options: { icon?: unknown; tooltip?: string } | null) => {
          trayCalls.push(options);
        },
      },
    },
  });

  await app.waitUntil(() => badges.includes(6));
  await app.clock!.runFor(2100);
  const nonNullTray = trayCalls.filter(
    (item): item is { icon?: unknown; tooltip?: string } => item !== null,
  );

  expect(nonNullTray.length).toBeGreaterThan(0);
  expect(
    nonNullTray.every(
      (item) => typeof item.icon !== "string" || !item.icon.startsWith("data:"),
    ),
  ).toBe(true);

  expect(nonNullTray.at(-1)?.tooltip).toContain("6 条未读");

  await preferences(app);
  expect(app.texts()).toContain(zh.notifications.dockBadge);
  expect(app.texts()).not.toContain(zh.tray.display);
  expect(app.shows("id:tray-dot")).toBe(false);
  expect(app.shows("id:tray-number")).toBe(false);
  expect(app.shows("id:tray-blink")).toBe(false);
  expect(app.shows("id:tray-off")).toBe(false);

  const selected = app.viewStyle("id:dock-badge-on")!.backgroundColor;
  expect(selected).toBe(app.viewStyle("id:root")!.backgroundColor);
  expect(app.viewStyle("id:dock-badge-off")!.backgroundColor).not.toBe(selected);

  await app.press("id:dock-badge-off");
  expect(app.storage().dockBadge).toBe("off");
  expect(app.viewStyle("id:dock-badge-off")!.backgroundColor).toBe(selected);
  await app.waitUntil(() => badges.at(-1) === 0);

  await app.press("id:language-en");
  expect(app.texts()).toContain(en.notifications.dockBadge);
  expect(app.layout("id:dock-badge-off")!.clipped).toBe(false);

  const restartedBadges: number[] = [];
  const restarted = await desktop({
    platform: "macos",
    storage: app.storage(),
    network: unreadRoutes,
    modules: {
      nsh: {
        "Notifications.setBadge": (count: number) => {
          restartedBadges.push(count);
        },
      },
    },
  });

  await restarted.waitFor("id:room-one");
  await preferences(restarted);
  expect(restarted.viewStyle("id:dock-badge-off")!.backgroundColor).toBe(selected);
  expect(restarted.viewStyle("id:dock-badge-on")!.backgroundColor).not.toBe(selected);
  expect(restartedBadges.every((n) => n === 0)).toBe(true);

  await restarted.press("id:dock-badge-on");
  expect(restarted.storage().dockBadge).toBe("on");
  await restarted.waitUntil(() => restartedBadges.at(-1) === 6);

  const invalid = await signedIn({
    platform: "macos",
    storage: { dockBadge: "unknown" },
    network: unreadRoutes,
  });

  await preferences(invalid);
  expect(invalid.viewStyle("id:dock-badge-on")!.backgroundColor).toBe(selected);
});

test("hidden workspaces do not mark pending messages read until the window is restored", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one", unread: 7 }] } },
      [v1 + "rooms.history?*"]: {
        delay: 1000,
        body: { messages: [{ _id: "new", rid: "one", msg: "While away", ts: 123, u: user }] },
      },

      ["POST " + v1 + "subscriptions.read"]: { body: { success: true } },
    },
  });

  const receipts = () => app.requests().filter((req) => req.url === v1 + "subscriptions.read");
  await login(app);
  await app.waitFor("id:room-one");
  await app.waitFor("id:unread-banner");
  await app.window("main").pressClose();
  await app.wait(1100);
  expect(receipts()).toHaveLength(0);
  expect(app.quit()).toBe(false);
  await app.reopen();
  await app.waitFor("text:While away");
  await app.waitUntil(() => receipts().length === 1);
  await app.waitUntil(() => !app.shows("id:unread-banner") && !app.shows("id:unread-divider"));
  expect(JSON.parse(receipts()[0].body!)).toEqual({ rid: "one" });
});

test("uses Simplified Chinese for Chinese locales and English for every other primary locale", async () => {
  for (const tag of ["zh", "zh-CN", "zh-Hant-TW", "zh_HK", "ZH-Hans-SG"]) {
    expect(initialLanguage(tag)).toBe("zh-CN");
  }

  for (const tag of ["en", "fr-FR", "ja-JP", "de", "zhx", ""]) {
    expect(initialLanguage(tag)).toBe("en");
  }

  const chinese = await desktop({ locale: "zh-Hant-TW" });
  expect(chinese.texts()).toContain("连接工作区");
  expect(chinese.texts()).toContain("登录");
  expect(chinese.storage().language).toBe(undefined);
  const regional = await desktop({
    locale: "en-US",
    localeSettings: { languages: ["zh-HK", "en-US"] },
  });

  expect(regional.texts()).toContain("连接工作区");
  const english = await desktop({
    locale: "fr-FR",
    localeSettings: { languages: ["fr-FR", "zh-CN"] },
  });

  expect(english.texts()).toContain("Connect to a workspace");
  expect(english.texts()).toContain("Sign in");
  expect(english.storage().language).toBe(undefined);
  const invalid = await desktop({ locale: "ja-JP", storage: { language: "de" } });
  expect(invalid.texts()).toContain("Connect to a workspace");
});

test("switches language from the account menu and keeps drafts, messages and appearance", async () => {
  const langRoutes = {
    ...routes,
    [v1 + "subscriptions.get"]: {
      body: { update: [{ rid: "one" }, { rid: "two", unread: 4 }] },
    },

    ["POST " + v1 + "rooms.favorite"]: { body: { success: true } },
    ["POST " + v1 + "chat.sendMessage"]: (req: { body?: string | null }) => {
      const { message } = JSON.parse(req.body!);

      return { body: { message: { ...message, ts: 500, u: user } } };
    },
  };

  const app = await signedIn({
    locale: "en-US",
    storage: { appearance: "dark" },
    network: langRoutes,
  });

  const background = app.viewStyle("id:root")!.backgroundColor;
  await app.press("id:favorite");
  await app.type("id:composer", "Original 消息");
  await app.press("id:send");
  await app.waitFor("text:Original 消息");
  await app.type("id:composer", "keep this draft");
  await app.press("id:account");
  expect(app.texts()).toContain("Sign out");
  await app.press("id:preferences");
  await app.press("id:language-zh-CN");
  await app.press("id:settings-close");
  await app.press("id:account");
  expect(app.texts()).toContain("退出");
  expect(app.shows("label:取消收藏")).toBe(true);
  expect(app.shows("label:4 条未读")).toBe(true);
  expect(app.texts()).toContain("Original 消息");
  expect(app.value("id:composer")).toBe("keep this draft");
  expect(app.viewStyle("id:root")!.backgroundColor).toBe(background);
  expect(app.storage()).toMatchObject({ language: "zh-CN", appearance: "dark" });
  const restarted = await desktop({
    locale: "en-US",
    storage: app.storage(),
    network: langRoutes,
  });

  await restarted.waitFor("id:room-one");
  expect(restarted.texts()).toContain("频道");
  expect(restarted.shows("label:发送")).toBe(true);
});

test("switches language at sign-in without losing form values or a visible error", async () => {
  const app = await desktop({ locale: "zh-HK", width: 620, height: 630 });
  await app.type("id:server", "ftp://chat.example.org");
  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:language-en");
  expect(app.texts()).toContain("Sign in");
  expect(app.value("id:server")).toBe("ftp://chat.example.org");
  expect(app.value("id:username")).toBe("sample");
  expect(app.enabled("id:connect")).toBe(true);
  expect(app.layout("id:language-en")!.clipped).toBe(false);
  await app.press("id:connect");
  expect(app.texts()).toContain("Use an HTTP or HTTPS workspace address.");
  await app.press("id:language-zh-CN");
  expect(app.texts()).toContain("请使用 HTTP 或 HTTPS 工作区地址");
  await app.press("id:language-en");
  expect(app.storage().language).toBe("en");
  const restarted = await desktop({ locale: "zh-CN", storage: app.storage() });
  expect(restarted.texts()).toContain("Connect to a workspace");
  expect(restarted.texts()).toContain("Sign in");
  expect(app.requests()).toHaveLength(0);
});

test("localizes server placeholders while keeping workspace data and the active account intact", async () => {
  const app = await desktop({
    width: 620,
    height: 625,
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [{ _id: "one", t: "c", name: "设计", topic: "讨论", announcement: "欢迎" }],
        },
      },

      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { _id: "a", rid: "one", msg: "原文", u: { _id: "other", name: "林" }, ts: 1 },
            { _id: "b", rid: "one", t: "e2e", msg: "ciphertext", ts: 2 },
            { _id: "c", rid: "one", file: { name: "清单.txt" }, ts: 3 },
          ],
        },
      },
    },
  });

  await login(app);
  await app.waitFor("text:原文");
  const requests = app.requests().length;
  await preferences(app);
  await app.press("id:language-en");
  await app.press("id:settings-close");
  await app.press("id:account");
  expect(app.layout("id:logout")!.clipped).toBe(false);

  for (const text of [
    "设计",
    "讨论",
    "欢迎",
    "原文",
    "林",
    "清单.txt",
    "System",
    "[Encrypted message]",
    "Sign out",
  ]) {
    expect(app.texts()).toContain(text);
  }

  expect(app.texts()).not.toContain("ciphertext");
  expect(app.requests()).toHaveLength(requests);
});

test("translation catalogs have identical keys and placeholders", () => {
  function entries(catalog: Record<string, Record<string, string>>) {
    return Object.entries(catalog)
      .flatMap(([group, items]) =>
        Object.entries(items).map(([key, text]) => {
          expect(text.trim()).not.toBe("");
          return [group + "." + key, ...(text.match(/%\{\w+\}/g) ?? []).sort()].join(" ");
        }),
      )
      .sort();
  }

  expect(entries(en)).toEqual(entries(zh));
});

test("Enter trims only the edges, Shift+Enter inserts a line and IME composition never sends", async () => {
  const { app, sent } = await richChat();
  await app.type("id:composer", "  第");
  await app.compose("id:composer", "zhong");
  await app.compose("id:composer", "");
  expect(app.value("id:composer")).toBe("  第");
  await app.compose("id:composer", "yi");
  await app.compose("id:composer", "一");
  await app.keyboard.press("Enter");
  expect(sent).toHaveLength(0);
  expect(app.value("id:composer")).toBe("  第一");
  await app.type("id:composer", "行  ");
  await app.keyboard.press("Shift+Enter");
  await app.type("id:composer", " 第二行　");
  expect(app.value("id:composer")).toBe("  第一行  \n 第二行　");
  expect(sent).toHaveLength(0);
  await app.keyboard.press("Enter");
  await app.waitUntil(() => app.value("id:composer") === "");
  expect(sent).toEqual(["第一行  \n 第二行"]);
  await app.keyboard.press("x");
  expect(app.value("id:composer")).toBe("x");
  await app.clear("id:composer");
  await app.type("id:composer", "  padded   text   ");
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 2);
  expect(sent[1]).toBe("padded   text");
});

test("empty text, whitespace and empty formatting never submit or change the composer on Enter", async () => {
  const { app, sent } = await richChat();
  await app.type("id:composer", "x");
  await app.clear("id:composer");

  for (const format of ["", "bold", "quote", "codeBlock", "list"]) {
    await app.clear("id:composer");
    if (format) {
      await app.press("id:format-" + format);
    }

    expect(app.enabled("id:send")).toBe(false);
    await app.keyboard.press("Enter");
    await app.type("id:composer", "  　 ");
    await app.keyboard.press("Shift+Enter");
    const before = app.value("id:composer");
    expect(app.enabled("id:send")).toBe(false);
    await app.keyboard.press("Enter");
    expect(app.value("id:composer")).toBe(before);
    expect(sent).toHaveLength(0);
  }
});

test("rich toolbar sends Rocket.Chat marks and blocks from visible text", async () => {
  const { app, sent } = await richChat();
  expect(app.shows("id:insert-timestamp")).toBe(false);
  const cases = [
    ["bold", "*Hello*"],
    ["italic", "_Hello_"],
    ["strike", "~Hello~"],
    ["code", "`Hello`"],
    ["quote", "> Hello\n> Next"],
    ["list", "- Hello\n- Next"],
    ["ordered", "1. Hello\n2. Next"],
    ["codeBlock", "```\nHello\nNext\n```"],
  ];

  for (const [format, wire] of cases) {
    await app.press("id:format-" + format);
    await app.type("id:composer", "Hello");
    expect(app.value("id:composer")).toBe("Hello");

    if (wire.includes("Next")) {
      await app.keyboard.press("shift+enter");
      await app.type("id:composer", "Next");
    }

    await app.keyboard.press("enter");
    await app.waitUntil(() => app.value("id:composer") === "");
    expect(sent.at(-1)).toBe(wire);
  }

  expect(sent).toHaveLength(cases.length);

  const sql = "```sql\nSELECT name FROM projects;\n```";
  await app.paste("id:composer", { text: sql });
  expect(app.value("id:composer")).toBe("SELECT name FROM projects;");
  await app.waitFor("id:code-language");
  await app.waitUntil(
    () => {
      const keyword = app.spanStyle("id:composer >> text:SELECT")?.color;
      const punctuation = app.spanStyle("id:composer >> text:;")?.color;
      return !!keyword && !!punctuation && keyword !== punctuation;
    },

    { timeout: 5000 },
  );

  await app.press("id:send");
  await app.waitUntil(() => sent.length === cases.length + 1);
  expect(sent.at(-1)).toBe(sql);
});

test("pasted inline images keep the surrounding text together through draft restoration", async () => {
  const { app, sent } = await richChat();
  const image = `<img src="data:image/png;base64,${png}" alt="图">`;
  await app.paste("id:composer", {
    text: "甲乙\n下一行",
    html: `<p>甲<a href="https://example.org/">${image}</a>乙</p><p>下一行</p>`,
  });

  expect(app.value("id:composer")).toBe("甲图乙\n下一行");
  await app.press("id:room-two");
  await app.press("id:room-one");
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe("甲图乙\n下一行");
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 1);
  expect(sent[0]).toBe("甲乙\n下一行");
  expect(app.requests().some((r) => r.url.includes("rooms.media"))).toBe(false);
});

test("highlights code while composing and keeps code languages through drafts and edits", async () => {
  const { app, sent, updates } = await richChat();
  await app.press("id:format-codeBlock");
  await app.press("id:code-language");
  await app.press("text:JavaScript");
  const source = 'const name = "示例";';
  await app.type("id:composer", source);
  await app.waitUntil(
    () => {
      const keyword = app.spanStyle("id:composer >> text:const")?.color;
      const literal = app.spanStyle("id:composer >> text:示例")?.color;
      return !!keyword && !!literal && keyword !== literal;
    },

    { timeout: 5000 },
  );

  await app.press("id:room-two");
  await app.press("id:room-one");
  await app.waitFor("id:code-language >> text:JavaScript");
  expect(app.value("id:composer")).toBe(source);
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 1);
  expect(sent[0]).toBe("```javascript\n" + source + "\n```");
  await app.waitUntil(() => !app.shows("id:code-language"));
  await app.keyboard.press("ArrowUp");
  await app.waitFor("id:code-language >> text:JavaScript");
  await app.press("id:code-language");
  await app.press("text:TypeScript");
  await app.press("id:send");
  await app.waitUntil(() => updates.length === 1);
  expect(updates[0]).toBe("```typescript\n" + source + "\n```");
});

test("typed code languages create a block without sending its fence", async () => {
  const { app, sent } = await richChat();
  await app.type("id:composer", "```sql");
  await app.keyboard.press("Enter");
  expect(sent).toHaveLength(0);
  await app.waitFor("id:code-language >> text:SQL");
  await app.type("id:composer", "SELECT 1");
  await app.keyboard.press("Shift+Enter");
  await app.type("id:composer", "FROM dual;");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => sent.length === 1);
  expect(sent[0]).toBe("```sql\nSELECT 1\nFROM dual;\n```");
  await app.waitUntil(() => app.value("id:composer") === "");
  await app.type("id:composer", "```javascript");
  await app.keyboard.press("Shift+Enter");
  await app.waitFor("id:code-language >> text:JavaScript");
  await app.type("id:composer", "const size = 2 * 3 * 4;");
  await app.press("id:code-language");
  await app.press("text:" + zh.format.plainText);
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 2);
  expect(sent[1]).toBe("```\nconst size = 2 * 3 * 4;\n```");
});

test("keeps formatted drafts when changing rooms and restores them after editing a message", async () => {
  const { app, sent, updates } = await richChat();
  await app.type("id:composer", "Title");
  await app.keyboard.press("mod+a");
  await app.press("id:format-bold");
  await app.press("id:send");
  await app.waitFor("text:Title");
  await app.waitUntil(() => app.value("id:composer") === "");
  expect(sent).toEqual(["*Title*"]);
  await app.press("id:format-italic");
  await app.type("id:composer", "draft");
  await app.press("id:room-two");
  await app.press("id:room-one");
  expect(app.value("id:composer")).toBe("draft");
  await app.waitFor("text:Title");
  await app.hover("text:Title");
  await app.press("id:message-more");
  await app.press("id:edit");
  expect(app.value("id:composer")).toBe("Title");
  await app.keyboard.press("mod+a");
  await app.press("id:format-strike");
  await app.keyboard.press("enter");
  await app.waitUntil(() => updates.length === 1);
  expect(updates[0]).toContain("*");
  expect(updates[0]).toContain("~");
  await app.waitUntil(() => app.value("id:composer") === "draft");
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 2);
  expect(sent[1]).toBe("_draft_");
});

test("links use selected text, reject unsafe URLs and open only on activation", async () => {
  const { app, sent } = await richChat();
  await app.type("id:composer", "Guide");
  await app.keyboard.press("mod+a");
  await app.press("id:format-link");
  await app.type("id:link-url", "javascript:bad");
  expect(app.enabled("id:apply-link")).toBe(false);
  await app.clear("id:link-url");
  await app.type("id:link-url", "https://example.org/guide");
  await app.press("id:apply-link");
  expect(app.value("id:composer")).toBe("Guide");
  await app.press("id:send");
  await app.waitFor("text:Guide");
  await app.waitUntil(() => app.value("id:composer") === "");
  expect(sent).toEqual(["[Guide](https://example.org/guide)"]);

  expect(app.spanStyle("text:Guide")).toMatchObject({
    fontSize: 14,
    lineHeight: 20,
    color: "#115ad1ff",
    underline: true,
  });

  await app.setColorScheme("dark");
  expect(app.spanStyle("text:Guide")).toMatchObject({ color: "#739edeff", underline: true });
  expect(app.openedUrls()).toHaveLength(0);
  await app.press("text:Guide");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()).toEqual(["https://example.org/guide"]);
  const url = "https://example.org/thread";
  await app.type("id:composer", url);
  await app.press("id:send");
  await app.waitFor("text:" + url);
  await app.setColorScheme("light");
  expect(app.spanStyle("text:" + url)).toMatchObject({ color: "#115ad1ff", underline: true });
});

test("room history renders native blocks and preserves literal content without fetching images", () => {
  const source = "*Bold* _Italic_ ~Gone~ `inline`\n> Quote\n- Item\n```ts\nlet value = 1;\n```";
  expect(messageSource(messageDocument(source))).toBe(source);
  expect(displayMessage(source).blocks.map((b) => b.type)).toEqual([
    "paragraph",
    "blockquote",
    "list",
    "codeBlock",
  ]);

  for (const [language, code] of [
    ["sql", "SELECT name FROM projects WHERE id = 42;"],
    ["javascript", 'const name = "Rocket.Chat";'],
  ]) {
    const fenced = "```" + language + "\n" + code + "\n```";
    expect(displayMessage(fenced).blocks).toEqual([
      { type: "codeBlock", language, code, wrap: true },
    ]);

    expect(messageSource(messageDocument(fenced))).toBe(fenced);
  }

  expect(messageSource(messageDocument("```\n  raw\n```"))).toBe("```\n  raw\n```");
  const image = "![photo](https://example.org/pixel)";
  expect(messageSource(messageDocument(image))).toBe(image);
  expect(webLink("javascript:alert(1)")).toBe(undefined);
  expect(webLink("https://name:pass@example.org")).toBe(undefined);
});

test("typed formatting keeps identifiers, URL paths and arithmetic literal", async () => {
  const { app, sent } = await richChat();
  const literal = "one_two_three https://example.org/a_b_c 2 * 3 * 4";
  await app.type("id:composer", literal);
  expect(app.value("id:composer")).toBe(literal);
  await app.keyboard.press("enter");
  await app.waitUntil(() => sent.length === 1 && app.value("id:composer") === "");
  expect(sent[0]).toBe(literal);
  await app.type("id:composer", "*Bold* _italic_ ~old~");
  expect(app.value("id:composer")).toBe("Bold italic old");
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 2);
  expect(sent[1]).toBe("*Bold* _italic_ ~old~");
});

test("the link tool can insert and update a URL at the cursor", async () => {
  const { app, sent } = await richChat();
  const url = "https://example.org";
  await app.press("id:format-link");
  await app.type("id:link-url", url);
  await app.submit("id:link-url");
  expect(app.value("id:composer")).toBe(url);
  await app.press("id:format-link");
  expect(app.value("id:link-url")).toBe(url);
  expect(app.shows("id:unlink")).toBe(true);
  await app.clear("id:link-url");
  await app.type("id:link-url", url + "/more");
  await app.press("id:apply-link");
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 1);
  expect(sent[0]).toBe("[" + url + "](" + url + "/more)");
});
