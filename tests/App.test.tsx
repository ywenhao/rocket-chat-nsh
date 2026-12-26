import { exists, readFile, unlink, writeFile } from "fs/promises";
import type { NotificationPermission, ShowNotificationOptions } from "nsh";
import type { SaveFileOptions } from "nsh/desktop";
import { expect, open, test, type App, type OpenOptions, type Platform } from "nsh/test";
import { homedir, platform as hostOS } from "os";
import en from "../locales/en.json";
import zh from "../locales/zh-CN.json";
import config from "../nsh.json";
import { parsePlacement } from "../src/desktop";
import { preferenceFiles } from "../src/preferenceFiles";
import { resolveUpdates, enterpriseRelease } from "../src/updatePolicy";
import { migratePreferences } from "../src/preferences";
import { parseLoginLink } from "../src/accountLinks";
import { Workspace } from "../src/workspace";
import { parseWorkspaceAddresses } from "../src/workspaceAddresses";
import { shortNameTarget } from "../src/protocol";
import {
  displayMessage,
  messageDocument,
  messageSource,
  taskUpdate,
  webLink,
} from "../src/richText";
import { initialLanguage } from "../src/language";
import {
  emailAddresses,
  exportAccess,
  exportJSON,
  validDates,
  writeExportParts,
  type ExportPart,
} from "../src/export";
import { transferProgress, type DownloadItem } from "../src/downloads";
import { imageURL, maxAttachmentBytes, readImage } from "../src/images";
import { clampImagePan, imagePanCursor } from "../src/ImageAttachment";
import { findSidebarOffscreenUnreads } from "../src/Navigation";
import { trayFrame, trayModes } from "../src/tray";
import {
  encryptE2EContent,
  encryptPrivateKeyJwk,
  generateRoomSessionKey,
  generateUserKeyPair,
  wrapRoomKeyForPublicKey,
} from "../src/e2e";
import {
  combineBadges,
  RequestError,
  decodeMessage,
  decodePresence,
  mergeMessages,
  roomIndex,
  workspaceURL,
  type Identity,
} from "../src/protocol";

const detectedHost = hostOS();
const hostPlatform: Platform =
  detectedHost === "macos" || detectedHost === "windows" ? detectedHost : "linux";

function fixtureFile(name: string) {
  return `${homedir()}/.rc-nsh-test-${crypto.randomUUID()}-${name}`;
}

const desktop = (options: OpenOptions = {}) =>
  open("../App.tsx", {
    platform: hostPlatform,
    locale: "zh-CN",
    width: 1170,
    height: 780,
    ...options,
  });

async function preferences(app: App) {
  await app.press("id:account");
  await app.press("id:preferences");
}

async function signedIn(options: OpenOptions = {}) {
  const app = await desktop({ network: routes, ...options });
  await login(app);
  await app.waitFor("id:composer");
  return app;
}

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
    "tray-off",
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

const base = "https://chat.example.org/tenant/api/";
const v1 = base + "v1/";
const user = { _id: "me", username: "sample" };
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
// The network stub sends text bodies as UTF-8. This GIF survives that round trip.
const fixtureGif = "R0lGODlhAQABAAAAACwAAAAAAQABAMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAkQBADs=";
const imageResponse = {
  headers: { "content-type": "image/gif" },
  body: new TextDecoder().decode(Buffer.from(fixtureGif, "base64")),
};

const imagePath = "/file-upload/thumb-id/hello%20world.gif";
const imageAddress = "https://chat.example.org/tenant" + imagePath;
const originalImagePath = "/file-upload/original-id/hello%20world.gif";
const originalImageAddress = "https://chat.example.org/tenant" + originalImagePath;
const photo = {
  _id: "photo",
  rid: "one",
  ts: 400,
  u: user,
  file: { _id: "original-id", name: "hello world.gif", type: "image/gif" },
  attachments: [
    {
      type: "file",
      title: "hello world.gif",
      title_link: originalImagePath,
      title_link_download: true,
      image_url: imagePath,
      image_preview: png,
      image_type: "image/gif",
      image_size: 3912,
      image_dimensions: { width: 960, height: 480 },
    },
  ],
};

const routes = {
  [base + "info"]: { body: { version: "9.1" } },
  ["POST " + v1 + "login"]: { body: { data: { userId: user._id, authToken: "fixture-only" } } },
  [v1 + "me"]: { body: user },
  [v1 + "settings.public?*"]: { body: { settings: [] } },
  [v1 + "permissions.listAll"]: { body: { update: [], remove: [], success: true } },
  [v1 + "rooms.get"]: {
    body: {
      update: [
        { _id: "one", t: "c", name: "Lobby" },
        { _id: "two", t: "p", name: "Secret", encrypted: true },
      ],
    },
  },
  [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one" }, { rid: "two" }] } },
  [v1 + "rooms.history?*"]: {
    body: { messages: [{ _id: "a", rid: "one", msg: "Welcome", ts: 100, u: user }] },
  },
  [v1 + "chat.syncMessages?*"]: { body: { result: { updated: [], deleted: [] } } },
  ["POST " + v1 + "logout"]: { status: 200, body: "" },
} satisfies OpenOptions["network"];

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

async function login(app: App) {
  if (!app.shows("id:server")) {
    await app.press("id:add");
  }
  await app.type("id:server", "https://chat.example.org/tenant/");
  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
}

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
  expect(trayFrame("number", 0)).toBe("plain");
  expect(trayFrame("number", "dot")).toBe("dot");
  expect(trayFrame("number", 99)).toBe(99);
  expect(trayFrame("number", 100)).toBe(99);
  const rooms = roomIndex([{ _id: "r", name: "Lobby", t: "c" }], [{ rid: "r", alert: true }]);
  expect(rooms[0]).toMatchObject({ unread: 0, alert: true });
  const muted = roomIndex(
    [{ _id: "r", t: "c" }],
    [{ rid: "r", alert: true, unreadAlert: "nothing" }],
  );
  expect(muted[0]).toMatchObject({ unread: 0, alert: false });
});

test("blink alternates the whole unbadged icon with transparency only while unread", () => {
  for (const mode of trayModes) {
    expect(trayFrame(mode, 0, true)).toBe("plain");
    expect(trayFrame(mode, 0, false)).toBe("plain");
  }
  for (const unread of ["dot", 1, 150] as const) {
    expect(trayFrame("dot", unread)).toBe("dot");
    expect(trayFrame("blink", unread, true)).toBe("plain");
    expect(trayFrame("blink", unread, false)).toBe("transparent");
    expect(trayFrame("off", unread)).toBe("plain");
  }
  expect(trayFrame("number", 6)).toBe(6);
});

test("tray settings default to a dot, save immediately and keep in-app counts and drafts intact", async () => {
  const unreadRoutes = {
    ...routes,
    [v1 + "subscriptions.get"]: {
      body: { update: [{ rid: "one" }, { rid: "two", unread: 6 }] },
    },
  };
  const app = await signedIn({ width: 620, height: 475, clock: {}, network: unreadRoutes });
  await app.type("id:composer", "unsent");
  await preferences(app);
  expect(app.texts()).toContain("托盘未读提醒");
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
  const restarted = await desktop({ storage: app.storage(), network: unreadRoutes });
  await restarted.waitFor("id:room-one");
  await preferences(restarted);
  expect(restarted.viewStyle("id:tray-off")!.backgroundColor).toBe(selected);
  expect(restarted.viewStyle("id:tray-dot")!.backgroundColor).not.toBe(selected);
  expect(restarted.shows("label:6 unread")).toBe(true);
  const invalid = await signedIn({ storage: { trayMode: "unknown" }, network: unreadRoutes });
  await preferences(invalid);
  expect(invalid.viewStyle("id:tray-dot")!.backgroundColor).toBe(selected);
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

async function richChat() {
  const sent: string[] = [];
  const updates: string[] = [];
  const messages = [{ _id: "a", rid: "one", msg: "Welcome", ts: 100, u: user }];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: () => ({ body: { messages } }),
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        sent.push(message.msg);
        const saved = { ...message, ts: 1000 + sent.length, u: user };
        messages.push(saved);
        return { body: { message: saved } };
      },
      ["POST " + v1 + "chat.update"]: (req) => {
        const { roomId, msgId, text } = JSON.parse(req.body!);
        updates.push(text);
        return {
          body: {
            message: {
              _id: msgId,
              rid: roomId,
              msg: text,
              ts: 1001,
              editedAt: 2000,
              _updatedAt: 2000,
              u: user,
            },
          },
        };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  return { app, sent, updates };
}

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

test("formatting survives a failed send and cannot be sent twice while pending", async () => {
  let attempts = 0;
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: (request) => {
        const { message } = JSON.parse(request.body!);
        attempts++;
        expect(message.msg).toBe("*Try again*");
        if (attempts === 1) {
          return { status: 403, body: { success: false } };
        }
        return { delay: 1000, body: { message: { ...message, ts: 900, u: user } } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "  Try again   ");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("mod+b");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((s) => s.includes("无权")));
  expect(app.value("id:composer")).toBe("  Try again   ");
  await app.keyboard.press("enter");
  expect(app.enabled("id:send")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.value("id:composer") === "");
  expect(attempts).toBe(2);
});

test("composer select-all, clear and formatting shortcuts work on every desktop platform", async () => {
  for (const target of ["linux", "windows", "macos"] as const) {
    const sent: string[] = [];
    const app = await desktop({
      platform: target,
      network: {
        ...routes,
        ["POST " + v1 + "chat.sendMessage"]: (req) => {
          const { message } = JSON.parse(req.body!);
          sent.push(message.msg);
          return { body: { message: { ...message, ts: 1000 + sent.length, u: user } } };
        },
      },
    });
    await login(app);
    await app.waitFor("text:Welcome");
    await app.type("id:composer", "stale");
    await app.clear("id:composer");
    expect(app.value("id:composer")).toBe("");
    await app.type("id:composer", "Title");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+b");
    await app.keyboard.press("enter");
    await app.waitUntil(() => sent.length === 1 && app.value("id:composer") === "");
    expect(sent[0]).toBe("*Title*");
    await app.type("id:composer", "code");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+e");
    await app.keyboard.press("enter");
    await app.waitUntil(() => sent.length === 2);
    expect(sent[1]).toBe("`code`");
  }
});

test("the avatar opens a compact menu and modal without moving the conversation", async () => {
  const app = await signedIn({ width: 620, height: 475 });
  const before = app.layout("id:composer")!;
  await app.press("id:account");
  for (const text of [
    "状态",
    "自定义状态",
    "在线",
    "离开",
    "忙碌",
    "离线",
    "账户",
    "资料",
    "偏好设置",
  ]) {
    expect(app.texts()).toContain(text);
  }
  expect(app.texts()).not.toContain("键盘快捷键");
  expect(app.texts()).not.toContain("无障碍与外观");
  expect(app.shows("id:settings")).toBe(false);
  expect(app.layout("id:logout")!.clipped).toBe(false);
  expect(app.layout("id:composer")).toEqual(before);
  await app.keyboard.press("Escape");
  expect(app.window("main").state()?.visible).toBe(true);
  expect(app.shows("id:profile")).toBe(false);
  await app.press("id:account");
  await app.press("id:profile");
  expect(app.enabled("id:save-profile")).toBe(false);
  expect(app.enabled("id:avatar-pick")).toBe(true);
  await app.press("id:settings-security");
  expect(app.enabled("id:save-password")).toBe(false);
  await app.press("id:settings-preferences");
  expect(app.shows("id:tray-number")).toBe(true);
  await app.press("id:settings-close");
  expect(app.layout("id:composer")).toEqual(before);
});

test("presence changes use the active user, retain the selected status on a custom message and handle rejection", async () => {
  let allowOffline = false;
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, status: "away", statusText: "Review" } },
      ["POST " + v1 + "users.setStatus"]: (req) =>
        JSON.parse(req.body!).status === "offline" && !allowOffline
          ? { status: 403, body: { errorType: "error-status-not-allowed" } }
          : { body: { success: true } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  const badge = "id:account >> id:avatar-presence";
  const badgeFor = (status: string) => badge + " >> id:presence-dot-" + status;
  expect(app.layout(badge)).toMatchObject({ width: 12, height: 12, clipped: false });
  expect(app.layout(badgeFor("away"))).toMatchObject({ width: 10, height: 10 });
  await app.hover("id:account");
  await app.waitFor("text:" + user.username + " · " + zh.presence.away + " · Review");
  await app.press("id:account");
  for (const status of ["online", "away", "busy", "offline"]) {
    expect(app.layout("id:status-" + status + " >> id:presence-dot-" + status)).toMatchObject({
      width: 12,
      height: 12,
    });
  }
  expect(app.accessibility("id:status-away")?.checked).toBe("true");
  expect(app.texts()).toContain("Review");
  await app.press("id:status-busy");
  await app.waitFor(badgeFor("busy"));
  await app.press("id:account");
  expect(app.accessibility("id:status-busy")?.checked).toBe("true");
  await app.press("id:custom-status");
  expect(app.value("id:status-text")).toBe("Review");
  await app.clear("id:status-text");
  await app.type("id:status-text", "  Meeting  ");
  await app.press("id:save-status");
  await app.waitUntil(() => !app.shows("id:status-text"));
  await app.press("id:account");
  expect(app.texts()).toContain("Meeting");
  expect(app.accessibility("id:status-busy")?.checked).toBe("true");
  await app.press("id:custom-status");
  await app.press("id:clear-status");
  await app.press("id:save-status");
  await app.waitUntil(() => !app.shows("id:status-text"));
  await app.press("id:account");
  expect(app.texts()).not.toContain("Meeting");
  await app.press("id:status-offline");
  await app.waitFor("text:" + zh.error.forbidden);
  await app.press("id:account");
  expect(app.accessibility("id:status-busy")?.checked).toBe("true");
  const requests = app.requests().filter((r) => r.url.endsWith("users.setStatus"));
  expect(requests.map((r) => JSON.parse(r.body!))).toEqual([
    { status: "busy" },
    { message: "Meeting" },
    { message: "" },
    { status: "offline" },
  ]);
  expect(requests.every((r) => Object.values(r.headers).includes("fixture-only"))).toBe(true);
  allowOffline = true;
  await app.press("id:status-offline");
  await app.waitFor(badgeFor("offline"));
  await app.press("id:account");
  expect(app.accessibility("id:status-offline")?.checked).toBe("true");
  await app.press("id:status-online");
  await app.waitFor(badgeFor("online"));
  await app.setColorScheme("dark");
  expect(app.layout(badgeFor("online"))).toMatchObject({
    width: 10,
    height: 10,
    clipped: false,
  });
});

test("the server can restrict presence and account controls independently", async () => {
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            "AllowInvisibleStatusOption",
            "AllowUserStatusMessageChange",
            "AllowUserAvatarChange",
            "AllowEmailChange",
            "AllowPasswordChange",
          ].map((key) => ({ _id: "Accounts_" + key, value: false })),
        },
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:account");
  expect(app.enabled("id:status-offline")).toBe(false);
  expect(app.enabled("id:status-away")).toBe(true);
  expect(app.enabled("id:custom-status")).toBe(false);
  await app.press("id:profile");
  expect(app.enabled("id:avatar-pick")).toBe(false);
  expect(app.enabled("id:profile-email")).toBe(false);
  expect(app.enabled("id:profile-name")).toBe(true);
  await app.press("id:settings-security");
  expect(app.enabled("id:new-password")).toBe(false);
});

test("the profile edits only changed fields and reloads the display name without losing drafts", async () => {
  const me = {
    ...user,
    name: "Casey",
    nickname: "tester",
    emails: [{ address: "casey@example.org" }],
    bio: "Notes",
  };
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: () => ({ body: me }),
      ["POST " + v1 + "users.updateOwnBasicInfo"]: (req) => {
        Object.assign(me, JSON.parse(req.body!).data);
        return { body: { success: true, user: me } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "Unsent");
  await app.press("id:account");
  await app.press("id:profile");
  expect(app.value("id:profile-email")).toBe("casey@example.org");
  expect(app.value("id:profile-username")).toBe("sample");
  expect(app.enabled("id:save-profile")).toBe(false);
  await app.clear("id:profile-name");
  await app.type("id:profile-name", "  Sky  ");
  await app.clear("id:profile-nickname");
  await app.type("id:profile-bio", " updated");
  await app.press("id:save-profile");
  await app.waitFor("text:" + zh.account.saved);
  expect(app.enabled("id:save-profile")).toBe(false);
  expect(app.value("id:profile-name")).toBe("Sky");
  const requests = app.requests().filter((r) => r.url.endsWith("updateOwnBasicInfo"));
  expect(requests.map((r) => JSON.parse(r.body!))).toEqual([
    { data: { name: "Sky", nickname: "", bio: "Notes updated" } },
  ]);
  await app.press("id:settings-close");
  expect(app.shows("id:tab-Sky")).toBe(true);
  expect(app.texts()).toContain("Sky");
  expect(app.value("id:composer")).toBe("Unsent");
  expect(app.requests().filter((r) => r.url.endsWith("/me"))).toHaveLength(3);
});

test("another device editing the same profile field requires resolving the conflict before posting", async () => {
  let name = "Initial";
  const app = await signedIn({
    clock: {},
    network: { ...routes, [v1 + "me"]: () => ({ body: { ...user, name } }) },
  });
  await app.press("id:account");
  await app.press("id:profile");
  await app.clear("id:profile-name");
  await app.type("id:profile-name", "Local edit");
  name = "Server edit";
  await app.press("id:save-profile");
  await app.waitFor("id:profile-use-server");
  expect(app.requests().some((request) => request.url.endsWith("updateOwnBasicInfo"))).toBe(
    false,
  );
  await app.press("id:profile-use-server");
  expect(app.value("id:profile-name")).toBe("Server edit");
});

test("authenticator enrollment, code regeneration and disable never store recovery material", async () => {
  let enabled = false;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: () => ({ body: { ...user, services: { totp: { enabled } } } }),
      ["POST " + v1 + "users.enableTotp"]: { body: { secret: "FIXTUREKEY" } },
      ["POST " + v1 + "users.validateTotp"]: (req) => {
        enabled = JSON.parse(req.body!).code === "123456";
        return { body: { codes: ["recovery-one", "recovery-two"] } };
      },
      [v1 + "users.totpCodesRemaining"]: { body: { remaining: 1 } },
      ["POST " + v1 + "users.regenerateTotpCodes"]: { body: { codes: ["replacement"] } },
      ["POST " + v1 + "users.disableTotp"]: () => {
        enabled = false;
        return { body: { disabled: true } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-security");
  await app.press("id:totp-start");
  await app.waitFor("text:FIXTUREKEY");
  await app.type("id:totp-code", "123456");
  await app.press("id:totp-confirm");
  await app.waitFor("id:totp-codes");
  expect(enabled).toBe(true);
  expect(app.shows("id:totp-secret")).toBe(false);
  expect(JSON.stringify(app.storage())).not.toContain("recovery-one");
  await app.press("id:totp-done");
  await app.press("id:totp-remaining");
  await app.waitFor("text:" + zh.security.remaining.replace("%{count}", "1"));
  await app.press("id:totp-regenerate");
  await app.type("id:totp-code", "654321");
  await app.press("id:totp-confirm");
  await app.waitFor("text:replacement");
  await app.press("id:totp-done");
  await app.press("id:totp-disable");
  await app.type("id:totp-code", "234567");
  await app.press("id:totp-confirm");
  await app.waitFor("id:totp-start");
  expect(enabled).toBe(false);
  expect(JSON.stringify(app.storage())).not.toContain("FIXTUREKEY");
});

test("a password challenge uses only a SHA-256 digest for the current password and clears sensitive fields", async () => {
  let attempts = 0;
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "users.updateOwnBasicInfo"]: () =>
        ++attempts === 1
          ? {
              status: 400,
              body: { errorType: "totp-required", details: { method: "password" } },
            }
          : { body: { success: true, user } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:account");
  await app.press("id:profile");
  await app.press("id:settings-security");
  const secret = " new fixture ";
  await app.type("id:new-password", secret);
  await app.type("id:confirm-password", "different");
  expect(app.enabled("id:save-password")).toBe(false);
  expect(app.texts()).toContain(zh.error.passwordMismatch);
  await app.clear("id:confirm-password");
  await app.type("id:confirm-password", secret);
  await app.press("id:save-password");
  await app.waitFor("id:verification");
  expect(app.texts()).toContain(zh.account.password);
  expect(app.enabled("id:save-password")).toBe(false);
  await app.type("id:verification", "  fixture pass  ");
  await app.press("id:save-password");
  await app.waitFor("text:" + zh.account.passwordSaved);
  expect(app.value("id:new-password")).toBe("");
  expect(app.value("id:confirm-password")).toBe("");
  const requests = app.requests().filter((r) => r.url.endsWith("updateOwnBasicInfo"));
  expect(requests.map((r) => JSON.parse(r.body!))).toEqual([
    { data: { newPassword: secret } },
    {
      data: {
        newPassword: secret,
        currentPassword: "8d494f4b025c0728a2bf517108947a69bbc574e6ce63cdc78ea3dcd97a697663",
      },
    },
  ]);
  expect(JSON.stringify(app.storage())).not.toContain("new fixture");
  expect(JSON.stringify(app.storage())).not.toContain("fixture pass");
});

test("the self presence stream decodes numeric states and partial text changes", () => {
  for (const [code, status] of ["offline", "online", "away", "busy"].entries()) {
    expect(decodePresence(["sample", code, "Notes"])).toEqual({ status, text: "Notes" });
  }
  expect(decodePresence(["sample", null, ""])).toMatchObject({ text: "" });
  expect(decodePresence(["sample", 8])).toBe(undefined);
  expect(decodePresence("busy")).toBe(undefined);
});

test("the email and TOTP challenges send scoped verification headers and allow an explicit retry", async () => {
  for (const method of ["email", "totp"]) {
    let count = 0;
    const app = await desktop({
      network: {
        ...routes,
        ["POST " + v1 + "users.updateOwnBasicInfo"]: () => {
          count++;
          if (count === 3) {
            return { body: { success: true, user } };
          }
          return {
            status: 400,
            body: {
              errorType: count === 1 ? "totp-required" : "totp-invalid",
              details: { method },
            },
          };
        },
      },
    });
    await login(app);
    await app.waitFor("text:Welcome");
    await app.press("id:account");
    await app.press("id:profile");
    await app.type("id:profile-email", "viewer@example.org");
    await app.press("id:save-profile");
    await app.waitFor("id:verification");
    expect(app.texts()).toContain(method === "email" ? zh.account.emailCode : zh.account.totp);
    await app.type("id:verification", "123456");
    await app.press("id:save-profile");
    await app.waitFor("text:" + zh.error.verification);
    expect(app.value("id:verification")).toBe("");
    expect(app.enabled("id:save-profile")).toBe(false);
    await app.type("id:verification", "654321");
    await app.press("id:save-profile");
    await app.waitFor("text:" + zh.account.saved);
    const writes = app.requests().filter((r) => r.url.endsWith("updateOwnBasicInfo"));
    expect(writes).toHaveLength(3);
    const headers = Object.fromEntries(
      Object.entries(writes[2].headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(headers).toMatchObject({ "x-2fa-code": "654321", "x-2fa-method": method });
    expect(JSON.parse(writes[2].body!)).toEqual({ data: { email: "viewer@example.org" } });
    expect(JSON.stringify(app.requests().filter((r) => r.method === "GET"))).not.toContain(
      "654321",
    );
    expect(JSON.stringify(app.storage())).not.toContain("654321");
  }
});

test("avatar preview waits for confirmation, validates links and reloads images only from the workspace", async () => {
  const me = { ...user, avatarETag: "old", avatarUrl: "https://invalid.example/leak" };
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: { body: me },
      ["POST " + v1 + "users.setAvatar"]: { body: { success: true } },
      ["POST " + v1 + "users.resetAvatar"]: { body: { success: true } },
      "https://chat.example.org/tenant/avatar/sample?*": { status: 404, body: "" },
    },
  });
  const avatarWrites = () =>
    app.requests().filter((r) => r.url.endsWith("Avatar") && r.method === "POST");
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:account");
  await app.press("id:profile");
  app.onPick(() => [{ name: "invalid.txt", type: "text/plain", data: new Uint8Array([1, 2]) }]);
  await app.press("id:avatar-pick");
  await app.waitFor("text:" + zh.error.avatarFile);
  app.onPick(() => [
    {
      name: "avatar.png",
      type: "image/png",
      data: new Uint8Array(Buffer.from(png, "base64")),
    },
  ]);
  await app.press("id:avatar-pick");
  await app.waitFor("id:avatar-apply");
  expect(avatarWrites()).toHaveLength(0);
  await app.press("id:avatar-apply");
  await app.waitFor("text:" + zh.account.avatarSaved);
  expect(avatarWrites()[0].url).toBe(v1 + "users.setAvatar");
  expect(
    Object.values(avatarWrites()[0].headers).some((v) => v.includes("multipart/form-data")),
  ).toBe(true);
  await app.press("id:avatar-url");
  await app.type("id:avatar-address", "http://example.org/avatar");
  await app.press("id:avatar-apply");
  await app.waitFor("text:" + zh.error.avatarUrl);
  expect(avatarWrites()).toHaveLength(1);
  await app.clear("id:avatar-address");
  await app.type("id:avatar-address", "https://example.org/avatar");
  await app.press("id:avatar-apply");
  await app.waitFor("text:" + zh.account.avatarSaved);
  expect(JSON.parse(avatarWrites()[1].body!)).toEqual({
    userId: "me",
    avatarUrl: "https://example.org/avatar",
  });
  await app.press("id:avatar-reset");
  expect(avatarWrites()).toHaveLength(2);
  await app.press("id:avatar-apply");
  await app.waitFor("text:" + zh.account.avatarSaved);
  expect(JSON.parse(avatarWrites()[2].body!)).toEqual({ userId: "me" });
  expect(avatarWrites()[2].url).toBe(v1 + "users.resetAvatar");
  expect(
    app.requests().every((r) => r.url.startsWith("https://chat.example.org/tenant/")),
  ).toBe(true);
  const gets = app.requests().filter((r) => r.url.includes("/avatar/sample?"));
  expect(gets.length).toBeGreaterThan(1);
  expect(
    gets.every(
      (r) =>
        !r.url.includes("fixture-only") && Object.values(r.headers).includes("fixture-only"),
    ),
  ).toBe(true);
});

test("an open settings dialog pauses automatic read receipts until dismissal", async () => {
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one", unread: 7 }] } },
      [v1 + "rooms.history?*"]: {
        delay: 1000,
        body: { messages: [{ _id: "new", rid: "one", msg: "Later", ts: 123, u: user }] },
      },
      ["POST " + v1 + "subscriptions.read"]: { body: { success: true } },
    },
  });
  await login(app);
  await app.waitFor("id:room-one");
  await preferences(app);
  await app.wait(1100);
  const read = () => app.requests().filter((r) => r.url.endsWith("subscriptions.read"));
  expect(app.texts()).toContain("Later");
  expect(read()).toHaveLength(0);
  await app.press("id:settings-close");
  await app.waitUntil(() => read().length === 1);
});

test("a delayed response cannot move another account's presence or keep its password form open", async () => {
  let logins = 0;
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "login"]: () => {
        logins++;
        return { body: { data: { userId: "u" + logins, authToken: "fixture" + logins } } };
      },
      [v1 + "me"]: () => ({
        body: { _id: "u" + logins, username: "user" + logins, status: "online" },
      }),
      ["POST " + v1 + "users.setStatus"]: { delay: 1000, body: { success: true } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await login(app);
  await app.waitFor("id:tab-user2");
  await app.press("id:account");
  await app.press("id:profile");
  await app.press("id:settings-security");
  await app.type("id:new-password", "local-only");
  await app.press("id:settings-close");
  await app.press("id:account");
  await app.press("id:status-away");
  await app.press("id:tab-user1");
  await app.wait(1100);
  await app.press("id:account");
  expect(app.accessibility("id:status-online")?.checked).toBe("true");
  await app.press("id:profile");
  await app.press("id:settings-security");
  expect(app.value("id:new-password")).toBe("");
  await app.press("id:settings-close");
  await app.press("id:tab-user2");
  await app.press("id:account");
  expect(app.accessibility("id:status-away")?.checked).toBe("true");
  const change = app.requests().find((r) => r.url.endsWith("users.setStatus"))!;
  expect(Object.values(change.headers)).toContain("fixture2");
});

test("refreshing an avatar retains edits without overwriting remotely updated profile fields", async () => {
  let name = "Casey";
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: () => ({ body: { ...user, name } }),
      ["POST " + v1 + "users.resetAvatar"]: () => {
        name = "Sky";
        return { body: { success: true } };
      },
      ["POST " + v1 + "users.updateOwnBasicInfo"]: { body: { success: true } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:account");
  await app.press("id:profile");
  await app.type("id:profile-bio", "In progress");
  await app.press("id:avatar-reset");
  await app.press("id:avatar-apply");
  await app.waitFor("text:" + zh.account.avatarSaved);
  expect(app.value("id:profile-name")).toBe("Sky");
  expect(app.value("id:profile-bio")).toBe("In progress");
  await app.press("id:save-profile");
  await app.waitFor("text:" + zh.account.saved);
  const request = app.requests().find((r) => r.url.endsWith("updateOwnBasicInfo"))!;
  expect(JSON.parse(request.body!)).toEqual({ data: { bio: "In progress" } });
});

test("password policy errors keep the form available but secrets are discarded on dismissal", async () => {
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "users.updateOwnBasicInfo"]: {
        status: 400,
        body: { errorType: "error-password-in-history" },
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:account");
  await app.press("id:profile");
  await app.press("id:settings-security");
  await app.type("id:new-password", "reused fixture");
  await app.type("id:confirm-password", "reused fixture");
  await app.press("id:save-password");
  await app.waitFor("text:" + zh.error.passwordPolicy);
  expect(app.enabled("id:new-password")).toBe(true);
  await app.keyboard.press("Escape");
  expect(app.window("main").state()?.visible).toBe(true);
  await preferences(app);
  await app.press("id:settings-security");
  expect(app.value("id:new-password")).toBe("");
  expect(app.value("id:confirm-password")).toBe("");
  expect(app.requests().filter((r) => r.url.endsWith("updateOwnBasicInfo"))).toHaveLength(1);
  expect(JSON.stringify(app.storage())).not.toContain("reused fixture");
});

const grants = [
  { _id: "mail-messages", roles: ["owner"] },
  { _id: "export-messages-as-pdf", roles: ["user"] },
];
const exportRoutes = {
  ...routes,
  [v1 + "me"]: { body: { ...user, name: "Sample", roles: ["user"] } },
  [v1 + "permissions.listAll"]: { body: { update: grants, remove: [], success: true } },
  [v1 + "subscriptions.get"]: {
    body: {
      update: [
        { rid: "one", roles: ["owner"] },
        { rid: "two", roles: ["owner"] },
      ],
    },
  },
  [v1 + "rooms.history?*"]: {
    body: {
      messages: [
        { _id: "a", rid: "one", msg: "Welcome", ts: 100, u: user },
        { _id: "b", rid: "one", msg: "Second line", ts: 200, u: { _id: "b", username: "bob" } },
        { _id: "secret", rid: "one", t: "e2e", msg: "SECRET", ts: 300, u: user },
      ],
    },
  },
  [v1 + "users.autocomplete?*"]: { body: { items: [{ username: "bob", name: "Bob" }] } },
  ["POST " + v1 + "rooms.export"]: { body: { success: true }, delay: 450 },
} satisfies OpenOptions["network"];
const exportsSent = (app: App) => app.requests().filter((r) => r.url === v1 + "rooms.export");
async function openExport(app: App) {
  await app.press("id:room-more");
  await app.press("id:export-messages");
  await app.waitFor("id:export-panel");
}

test("export visibility respects the room role and the separate PDF permission", async () => {
  const app = await desktop({
    network: {
      ...exportRoutes,
      [v1 + "permissions.listAll"]: { body: { update: grants.slice(0, 1) } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "Keep this draft");
  await openExport(app);
  expect(app.shows("id:select-secret")).toBe(false);
  await app.press("id:select-a");
  expect(app.texts()).toContain("已选 1 条消息");
  await app.press("id:export-method");
  await app.press("text:下载文件");
  expect(app.texts()).toContain("已选 0 条消息");
  expect(app.texts()).toContain("JSON");
  expect(app.texts()).not.toContain("PDF");
  await app.keyboard.press("Escape");
  expect(app.shows("id:export-panel")).toBe(false);
  expect(app.value("id:composer")).toBe("Keep this draft");
  await openExport(app);
  await app.press("id:room-two");
  expect(app.shows("id:export-panel")).toBe(false);
  expect(app.shows("id:export-messages")).toBe(false);
  expect(exportsSent(app)).toHaveLength(0);
});

test("export sends selected message IDs and validated users and emails exactly once", async () => {
  const app = await desktop({ clock: {}, network: exportRoutes });
  await login(app);
  await app.waitFor("text:Welcome");
  await openExport(app);
  await app.press("id:export-submit");
  expect(app.texts()).toContain(zh.error.exportSelection);
  await app.press("id:export-all");
  expect(app.texts()).toContain("已选 2 条消息");
  await app.press("id:select-a");
  await app.press("id:export-submit");
  expect(app.texts()).toContain(zh.error.exportRecipient);
  await app.type("id:export-user", "bo");
  await app.waitFor("id:recipient-bob");
  await app.press("id:recipient-bob");
  await app.type("id:export-emails", "outside");
  await app.press("id:export-submit");
  expect(app.texts()).toContain(zh.error.exportEmail);
  await app.type("id:export-emails", "@example.org, test@example.org");
  await app.press("id:export-submit");
  expect(app.enabled("id:export-submit")).toBe(false);
  await app.waitFor("id:export-queued");
  const sent = exportsSent(app);
  expect(sent).toHaveLength(1);
  expect(sent[0].method).toBe("POST");
  expect(Object.values(sent[0].headers)).toContain("fixture-only");
  expect(JSON.parse(sent[0].body!)).toEqual({
    type: "email",
    rid: "one",
    subject: "来自「Lobby」的消息",
    toUsers: ["bob"],
    toEmails: ["outside@example.org", "test@example.org"],
    messages: ["b"],
  });
  expect(app.enabled("id:export-submit")).toBe(false);
  await app.press("id:export-reset");
  expect(app.value("id:export-emails")).toBe("");
});

test("export validates date ranges and sends a server file request without message IDs or recipients", async () => {
  const app = await desktop({ locale: "en", clock: {}, network: exportRoutes });
  await login(app);
  await app.waitFor("text:Welcome");
  await openExport(app);
  await app.press("id:export-method");
  await app.press("text:Send file via email");
  expect(app.shows("id:select-a")).toBe(false);
  await app.press("id:export-format");
  await app.press("text:JSON");
  await app.type("id:export-from", "2026-12-01");
  await app.type("id:export-to", "2026-11-30");
  await app.press("id:export-submit");
  expect(app.texts()).toContain(en.error.exportDates);
  await app.press("id:export-to-clear");
  await app.type("id:export-to", "2026-12-16");
  await app.press("id:export-submit");
  await app.waitFor("id:export-queued");
  const writes = exportsSent(app);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0].body!)).toEqual({
    rid: "one",
    type: "file",
    format: "json",
    dateFrom: "2026-12-01",
    dateTo: "2026-12-16",
  });
});

test("export stays unavailable when membership or permission is missing", async () => {
  const app = await desktop({ network: routes });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:room-more");
  expect(app.shows("id:export-messages")).toBe(false);
  expect(exportsSent(app)).toHaveLength(0);
});

test("export scopes permissions to room roles and prevents chat data from leaking into JSON", () => {
  const room = roomIndex(
    [{ _id: "one", t: "d" }],
    [{ rid: "one", fname: "Alex", roles: ["owner"] }],
  )[0];
  const me: Identity = {
    id: "me",
    name: "Sample",
    roles: ["user"],
    presence: "online",
    statusText: "private status",
    profile: {
      username: "sample",
      name: "Sample",
      bio: "private bio",
      nickname: "",
      email: "private@example.org",
    },
  };
  expect(exportAccess(me, room, { mail: ["owner"], pdf: ["owner"] })).toEqual({
    allowed: true,
    pdf: false,
  });
  expect(exportAccess(me, room, { mail: ["owner"], pdf: ["user"] })).toEqual({
    allowed: true,
    pdf: true,
  });
  expect(
    exportAccess(me, { ...room, encrypted: true }, { mail: ["owner"], pdf: ["user"] }).allowed,
  ).toBe(false);
  expect(
    exportAccess(me, { ...room, roles: [] }, { mail: ["owner"], pdf: ["user"] }).allowed,
  ).toBe(false);
  const selected = decodeMessage({
    ...photo,
    attachments: [
      { ...photo.attachments[0], title_link: "/file-upload/secret/private?authToken=private" },
    ],
  });
  const thread = decodeMessage({
    _id: "reply",
    rid: "one",
    msg: "Reply",
    ts: 500,
    tmid: "photo",
    u: user,
  });
  const other = decodeMessage({
    _id: "elsewhere",
    rid: "two",
    msg: "private",
    ts: 600,
    tmid: "photo",
    u: user,
  });
  const encrypted = decodeMessage({
    _id: "locked",
    rid: "one",
    msg: "private",
    ts: 700,
    t: "e2e",
    u: user,
  });
  const unselected = decodeMessage({
    _id: "plain",
    rid: "one",
    msg: "private",
    ts: 800,
    u: user,
  });
  const data = exportJSON(
    room,
    me,
    "https://chat.example.org/tenant",
    [selected, thread, other, encrypted, unselected],
    new Set(["photo", "locked"]),
  );
  expect(data).not.toContain("private");
  const result = JSON.parse(data);
  expect(result.userExport).toEqual({
    id: "me",
    username: "sample",
    name: "Sample",
    roles: ["user"],
  });
  expect(result.messages).toHaveLength(2);
  expect(result.messages[0]).toMatchObject({ _id: "photo", ts: new Date(400).toISOString() });
  expect(result.messages[0].attachments[0].image_url).toBe(imagePath);
  expect(result.messages[1].tmid).toBe("photo");
});

test("export supports an open date range and rejects invalid dates and address lists", () => {
  expect(validDates("", "")).toBe(true);
  expect(validDates("", "2024-02-29")).toBe(true);
  expect(validDates("2026-01-20", "2026-01-20")).toBe(true);
  expect(validDates("2025-02-29", "")).toBe(false);
  expect(validDates("2026-03-01", "2026-02-28")).toBe(false);
  expect(emailAddresses(" a@example.org，b@example.org,a@example.org ")).toEqual([
    "a@example.org",
    "b@example.org",
  ]);
  expect(emailAddresses("a@example.org, ")).toBe(null);
  expect(emailAddresses("a@example.org\nBcc: b@example.org")).toBe(null);
});

test("export rechecks the current room membership before writing a local file", async () => {
  const path = fixtureFile("messages.json");
  let membership = true;
  let revokeAtSave = false;
  let choices = 0;
  const app = await desktop({
    clock: {},
    modules: {
      "nsh/desktop": {
        "FileDialog.saveFile": ({ fileName }: SaveFileOptions) => {
          expect(fileName).toMatch(/\.json$/);
          if (++choices === 1) {
            return null;
          }
          if (revokeAtSave) {
            membership = false;
          }
          return path;
        },
      },
    },
    network: {
      ...exportRoutes,
      [v1 + "subscriptions.get"]: () =>
        membership ? exportRoutes[v1 + "subscriptions.get"] : { body: { update: [] } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await openExport(app);
  await app.press("id:export-method");
  await app.press("text:下载文件");
  await app.press("id:export-all");
  try {
    await app.press("id:export-submit");
    await app.waitUntil(() => choices === 1 && app.enabled("id:export-submit"));
    expect(app.shows("id:export-error")).toBe(false);
    expect(await exists(path)).toBe(false);

    await app.press("id:export-submit");
    await app.waitFor("id:export-path");
    const saved = await readFile(path, "utf8");
    expect(JSON.parse(saved).messages.map((m: { _id: string }) => m._id)).toEqual(["a", "b"]);
    await unlink(path);

    revokeAtSave = true;
    await app.press("id:select-b");
    await app.press("id:export-submit");
    await app.waitFor("id:export-error");
    expect(app.texts()).toContain(zh.error.forbidden);
    expect(choices).toBe(3);
    expect(await exists(path)).toBe(false);
    expect(exportsSent(app)).toHaveLength(0);
  } finally {
    await unlink(path).catch(() => {});
  }
});

test("export preserves selection after a refusal and distinguishes missing recipients from confirmed delivery", async () => {
  let attempts = 0;
  const app = await desktop({
    clock: {},
    network: {
      ...exportRoutes,
      ["POST " + v1 + "rooms.export"]: () =>
        ++attempts === 1
          ? { status: 400, body: { success: false, errorType: "error-action-not-allowed" } }
          : { body: { success: true, missing: ["bob"] } },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await openExport(app);
  await app.press("id:select-b");
  await app.type("id:export-user", "bo");
  await app.waitFor("id:recipient-bob");
  await app.press("id:recipient-bob");
  await app.press("id:export-submit");
  await app.waitFor("id:export-error");
  expect(app.texts()).toContain(zh.error.forbidden);
  expect(app.texts()).toContain("已选 1 条消息");
  expect(attempts).toBe(1);
  await app.press("id:export-submit");
  await app.waitFor("id:export-queued");
  expect(app.texts().some((s) => s.includes("没有可用邮箱") && s.includes("bob"))).toBe(true);
  expect(attempts).toBe(2);
});

test("export selection follows search results and keeps the narrow timeline usable", async () => {
  const app = await signedIn({ width: 620, height: 475, locale: "en", network: exportRoutes });
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "Unsent draft");
  await openExport(app);
  await app.press("id:export-method");
  await app.press("text:Download file");
  expect(app.texts()).toContain("Download file");
  expect(app.shows("id:export-emails")).toBe(false);
  expect(app.layout("id:export-submit")!.clipped).toBe(false);
  expect(app.layout("id:timeline")!.width > 300).toBe(true);
  await app.keyboard.press("mod+f");
  await app.type("id:find-input", "Welcome");
  await app.press("id:export-all");
  expect(app.texts()).toContain("Selected messages · 1");
  await app.press("id:export-clear");
  expect(app.texts()).toContain("Selected messages · 0");
  await app.press("id:export-close");
  expect(app.value("id:composer")).toBe("Unsent draft");
});

test("restores saved workspace sessions across restarts, preserves offline sessions and drops expired tokens", async () => {
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "three", t: "c", name: "Design" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one" }, { rid: "three" }] } },
      [v1 + "rooms.history?*"]: (req) => ({
        body: {
          messages: [
            {
              _id: req.url.includes("three") ? "m3" : "m1",
              rid: req.url.includes("three") ? "three" : "one",
              msg: req.url.includes("three") ? "Design notes" : "Lobby welcome",
              ts: 100,
              u: user,
            },
          ],
        },
      }),
    },
  });
  await login(app);
  await app.waitFor("text:Lobby welcome");
  await app.press("id:room-three");
  await app.waitFor("text:Design notes");
  const saved = app.storage();
  expect(saved.sessions).toContain("fixture-only");
  expect(saved.sessions).toContain("three");
  expect(JSON.stringify(saved)).not.toContain("test-only");

  // Restart restores workspace and last selected room without calling login or flashing SignIn.
  const restored = await desktop({
    clock: {},
    storage: saved,
    network: {
      ...routes,
      [v1 + "me"]: { delay: 500, body: user },
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "three", t: "c", name: "Design" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one" }, { rid: "three" }] } },
      [v1 + "rooms.history?*"]: (req) => ({
        body: {
          messages: [
            {
              _id: req.url.includes("three") ? "m3" : "m1",
              rid: req.url.includes("three") ? "three" : "one",
              msg: req.url.includes("three") ? "Design notes" : "Lobby welcome",
              ts: 100,
              u: user,
            },
          ],
        },
      }),
    },
  });
  expect(restored.shows("id:startup-loading")).toBe(true);
  expect(restored.shows("id:server")).toBe(false);
  await restored.waitFor("text:Design notes");
  expect(restored.shows("id:startup-loading")).toBe(false);
  expect(restored.requests().some((r) => r.url.endsWith("v1/login"))).toBe(false);
  // Cold restart must NEVER wipe saved sessions before spaces[] is populated (even without switching rooms).
  expect(restored.storage().sessions).toContain("fixture-only");

  // Second consecutive cold restart without interacting must still restore the same session cleanly.
  const restoredAgain = await desktop({
    storage: restored.storage(),
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "three", t: "c", name: "Design" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one" }, { rid: "three" }] } },
      [v1 + "rooms.history?*"]: (req) => ({
        body: {
          messages: [
            {
              _id: req.url.includes("three") ? "m3" : "m1",
              rid: req.url.includes("three") ? "three" : "one",
              msg: req.url.includes("three") ? "Design notes" : "Lobby welcome",
              ts: 100,
              u: user,
            },
          ],
        },
      }),
    },
  });
  await restoredAgain.waitFor("text:Design notes");
  expect(restoredAgain.storage().sessions).toContain("fixture-only");

  // Transient server error preserves saved session so offline restarts do not log users out.
  const offline = await desktop({
    storage: saved,
    network: {
      ...routes,
      [v1 + "me"]: { status: 503, body: { error: "unavailable" } },
    },
  });
  await offline.waitUntil(() => offline.requests().some((r) => r.url === v1 + "me"));
  expect(offline.storage().sessions).toContain("fixture-only");
  expect(offline.texts()).not.toContain(zh.error.sessionExpired);

  // 401 drops expired credentials and informs the user.
  const expired = await desktop({
    storage: saved,
    network: {
      ...routes,
      [v1 + "me"]: { status: 401, body: { error: "unauthorized" } },
    },
  });
  await expired.waitFor("text:" + zh.error.sessionExpired);
  expect(JSON.stringify(expired.storage())).not.toContain("fixture-only");
  expect(expired.value("id:server")).toBe("https://chat.example.org/tenant");
  expect(expired.value("id:username")).toBe("sample");
  expect(expired.value("id:password")).toBe("");

  // Explicit logout clears persisted credentials.
  await restored.press("id:account");
  await restored.press("id:logout");
  expect(JSON.stringify(restored.storage())).not.toContain("fixture-only");
});

test("persists desktop notification and preview toggles in preferences", async () => {
  const app = await signedIn();
  await preferences(app);
  expect(app.shows("id:notifications-toggle")).toBe(true);
  expect(app.shows("id:notifications-preview")).toBe(true);
  await app.press("id:notifications-preview");
  expect(app.storage().notificationsPreview).toBe("off");
  await app.press("id:notifications-toggle");
  expect(app.storage().notifications).toBe("off");
  expect(app.shows("id:notifications-preview")).toBe(false);
  const restarted = await desktop({ storage: app.storage(), network: routes });
  await restarted.waitFor("id:room-one");
  await preferences(restarted);
  expect(restarted.texts()).toContain(zh.notifications.disabled);
  expect(restarted.shows("id:notifications-preview")).toBe(false);
  await restarted.press("id:notifications-toggle");
  expect(restarted.texts()).toContain(zh.notifications.previewOff);
  await restarted.setViewport(620, 475);
  expect(restarted.layout("id:notifications-toggle")!.clipped).toBe(false);
  expect(restarted.layout("id:notifications-preview")!.clipped).toBe(false);
});

test("tests system notifications independently of message notification preferences", async () => {
  let permission: NotificationPermission = "denied";
  let permissionRequests = 0;
  const shown: ShowNotificationOptions[] = [];
  const app = await signedIn({
    storage: { notifications: "off", notificationsPreview: "off" },
    modules: {
      nsh: {
        "Notifications.permission": () => permission,
        "Notifications.requestPermission": () => {
          permissionRequests++;
          permission = "granted";
          return permission;
        },
        "Notifications.show": (notification: ShowNotificationOptions) => {
          shown.push(notification);
          return true;
        },
      },
    },
  });
  await preferences(app);
  await app.type("id:settings-search", zh.notifications.test);
  await app.press("id:notifications-test");
  await app.waitFor("text:" + zh.notifications.testFailed);
  expect(shown).toHaveLength(0);
  expect(permissionRequests).toBe(0);

  permission = "default";
  await app.press("id:notifications-test");
  await app.waitFor("text:" + zh.notifications.testSent);
  expect(permissionRequests).toBe(1);
  expect(shown).toEqual([
    {
      id: "desktop-notification-test",
      title: zh.notifications.test,
      body: zh.notifications.testBody,
    },
  ]);
  expect(app.storage()).toMatchObject({ notifications: "off", notificationsPreview: "off" });
});

test("fetches authenticated same-origin avatars for other users and direct messages", async () => {
  const pngBytes = Buffer.from(png, "base64");
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "dm-alice", t: "d" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [{ rid: "one" }, { rid: "dm-alice", name: "alice", fname: "Alice" }],
        },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "a",
              rid: "one",
              msg: "Hi from Bob",
              ts: 100,
              u: { _id: "u-bob", username: "bob", name: "Bob" },
            },
            {
              _id: "b",
              rid: "one",
              msg: "Second from Bob",
              ts: 200,
              u: { _id: "u-bob", username: "bob", name: "Bob" },
            },
          ],
        },
      },
      "https://chat.example.org/tenant/avatar/alice?*": {
        headers: { "content-type": "image/png" },
        body: pngBytes,
      },
      "https://chat.example.org/tenant/avatar/bob?*": {
        headers: { "content-type": "image/png" },
        body: pngBytes,
      },
    },
  });
  await login(app);
  await app.waitFor("text:Hi from Bob");
  await app.waitUntil(
    () =>
      app.requests().some((r) => r.url.includes("/avatar/alice?")) &&
      app.requests().some((r) => r.url.includes("/avatar/bob?")),
  );
  const avatarReqs = app.requests().filter((r) => r.url.includes("/avatar/"));
  expect(avatarReqs.filter((r) => r.url.includes("/avatar/alice?"))).toHaveLength(1);
  expect(avatarReqs.filter((r) => r.url.includes("/avatar/bob?"))).toHaveLength(1);
  expect(
    avatarReqs.every(
      (r) =>
        r.url.startsWith("https://chat.example.org/tenant/avatar/") &&
        Object.values(r.headers).includes("fixture-only") &&
        Object.values(r.headers).includes("me") &&
        Object.values(r.headers).some(
          (v) => v.includes("rc_uid=me") && v.includes("rc_token=fixture-only"),
        ),
    ),
  ).toBe(true);
});

test("creates direct messages and channels, joins directory channels with code retry and leaves rooms", async () => {
  const roomList = [{ _id: "one", t: "c", name: "Lobby" }];
  const subList: { rid: string; name?: string; fname?: string }[] = [{ rid: "one" }];
  let joinAttempts = 0;
  let leaveAttempts = 0;
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.get"]: () => ({ body: { update: [...roomList] } }),
      [v1 + "subscriptions.get"]: () => ({ body: { update: [...subList] } }),
      [v1 + "users.autocomplete?*"]: (req) => ({
        body: {
          items: req.url.includes("al")
            ? [{ username: "alice", name: "Alice" }]
            : [{ username: "bob", name: "Bob" }],
        },
      }),
      ["POST " + v1 + "im.create"]: (req) => {
        const body = JSON.parse(req.body!);
        expect(body).toEqual({ usernames: "bob,alice" });
        roomList.push({ _id: "dm-group", t: "d", name: "bob,alice" });
        subList.push({ rid: "dm-group", name: "bob,alice", fname: "Bob, Alice" });
        return { body: { room: { _id: "dm-group" } } };
      },
      ["POST " + v1 + "groups.create"]: (req) => {
        const body = JSON.parse(req.body!);
        expect(body).toEqual({ name: "design-ops", readOnly: true });
        roomList.push({ _id: "priv-1", t: "p", name: "design-ops" });
        subList.push({ rid: "priv-1", name: "design-ops" });
        return { body: { group: { _id: "priv-1" } } };
      },
      [v1 + "directory?*"]: {
        body: {
          result: [{ _id: "pub-2", name: "release-notes", topic: "Releases", t: "c" }],
        },
      },
      ["POST " + v1 + "channels.join"]: (req) => {
        const body = JSON.parse(req.body!);
        if (++joinAttempts === 1) {
          expect(body).toEqual({ roomId: "pub-2" });
          return { status: 400, body: { errorType: "error-code-required" } };
        }
        if (joinAttempts === 2) {
          expect(body).toEqual({ roomId: "pub-2", joinCode: "wrong" });
          return { status: 400, body: { errorType: "error-code-invalid" } };
        }
        expect(body).toEqual({ roomId: "pub-2", joinCode: "secret123" });
        roomList.push({ _id: "pub-2", t: "c", name: "release-notes" });
        subList.push({ rid: "pub-2", name: "release-notes" });
        return { body: { channel: { _id: "pub-2" } } };
      },
      ["POST " + v1 + "channels.leave"]: (req) => {
        expect(JSON.parse(req.body!)).toEqual({ roomId: "pub-2" });
        if (++leaveAttempts === 1) {
          return { status: 400, body: { errorType: "error-you-are-last-owner" } };
        }
        const i = roomList.findIndex((r) => r._id === "pub-2");
        if (i >= 0) {
          roomList.splice(i, 1);
        }
        const s = subList.findIndex((r) => r.rid === "pub-2");
        if (s >= 0) {
          subList.splice(s, 1);
        }
        return { body: { success: true } };
      },
      [v1 + "rooms.history?*"]: { body: { messages: [] } },
    },
  });
  await login(app);
  await app.waitFor("id:new-room");

  // Create multi-user DM (via Create new menu)
  await app.press("id:new-room");
  await app.waitFor("id:create-new-menu");
  await app.press("id:create-new-dm");
  await app.waitFor("id:room-dialog");
  await app.type("id:dm-search", "bo");
  await app.waitFor("id:pick-user-bob");
  await app.press("id:pick-user-bob");
  await app.type("id:dm-search", "al");
  await app.waitFor("id:pick-user-alice");
  await app.press("id:pick-user-alice");
  await app.press("id:create-dm");
  await app.waitUntil(() => !app.shows("id:room-dialog"));
  await app.waitFor("id:room-dm-group");

  // Create private read-only channel (opens directly onto Create channel tab)
  await app.press("id:new-room");
  await app.press("id:create-new-channel");
  await app.waitFor("id:room-dialog");
  await app.type("id:channel-name", "design-ops");
  await app.press("id:channel-private");
  await app.press("id:channel-readonly");
  await app.press("id:create-channel");
  await app.waitUntil(() => !app.shows("id:room-dialog"));
  await app.waitFor("id:room-priv-1");

  // Browse directory & join with join code retry (required -> invalid -> valid)
  await app.press("id:new-room");
  await app.press("id:create-new-browse");
  await app.waitFor("id:room-dialog");
  await app.waitFor("id:join-pub-2");
  await app.press("id:join-pub-2");
  await app.waitFor("id:join-code");
  expect(app.texts()).toContain(zh.error.joinCode);
  await app.type("id:join-code", "wrong");
  await app.press("id:submit-join-code");
  await app.waitFor("text:" + zh.error.joinCode);
  await app.clear("id:join-code");
  await app.type("id:join-code", "secret123");
  await app.press("id:submit-join-code");
  await app.waitUntil(() => !app.shows("id:room-dialog"));
  await app.waitFor("id:room-pub-2");

  // Leave channel: last-owner error, then confirmed leave
  await app.press("id:info");
  await app.press("id:room-leave");
  await app.press("id:confirm-leave");
  await app.waitUntil(() => app.texts().some((s) => s.includes(zh.error.lastOwner)));
  await app.press("id:room-leave");
  await app.press("id:confirm-leave");
  await app.waitUntil(() => !app.shows("id:room-pub-2"));
});

test("renders file attachments with authenticated download, oversize protection and image lightbox", async () => {
  const filePath = "/file-upload/f1/spec.pdf";
  const fileAddress = "https://chat.example.org/tenant" + filePath;
  const savedFile = fixtureFile("selected.pdf");
  let fileAttempts = 0;
  const app = await desktop({
    modules: { "nsh/desktop": { "FileDialog.saveFile": () => savedFile } },
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "doc1",
              rid: "one",
              ts: 100,
              u: user,
              file: { _id: "f1", name: "spec.pdf", type: "application/pdf", size: 2048 },
              attachments: [{ type: "file", title: "spec.pdf", title_link: filePath }],
            },
            {
              _id: "ext",
              rid: "one",
              ts: 200,
              u: user,
              attachments: [
                {
                  type: "file",
                  title: "evil.pdf",
                  title_link: "https://evil.example/evil.pdf",
                },
              ],
            },
            photo,
          ],
        },
      },
      [fileAddress]: () => {
        fileAttempts++;
        if (fileAttempts === 1) {
          return { status: 500, body: "boom" };
        }
        if (fileAttempts === 2) {
          return {
            headers: {
              "content-type": "application/pdf",
              "content-length": String(9 * 1024 * 1024),
            },
            body: "too-big",
          };
        }
        return {
          headers: { "content-type": "application/pdf" } as Record<string, string>,
          body: "%PDF-1.4\n",
        };
      },
      [imageAddress]: imageResponse,
    },
  });
  await login(app);
  await app.waitFor("id:file-card");
  expect(app.texts()).toContain("spec.pdf");
  expect(app.requests().some((r) => r.url.includes("evil.example"))).toBe(false);

  // Download failure -> retry -> 8 MiB oversize guard -> retry success with open/reveal actions
  await app.press("id:file-download");
  await app.waitFor("id:file-retry");
  const downloadReq = app.requests().find((r) => r.url === fileAddress)!;
  expect(Object.values(downloadReq.headers)).toContain("fixture-only");
  expect(Object.values(downloadReq.headers)).toContain("me");
  await app.press("id:file-retry");
  await app.waitFor("text:" + zh.error.downloadSize);
  expect(fileAttempts).toBe(2);
  try {
    await app.press("id:file-retry");
    await app.waitFor("id:file-open");
    expect(app.shows("id:file-reveal")).toBe(true);
    expect(app.shows("id:file-copy-path")).toBe(true);
    expect(app.texts()).toContain("已保存到 " + savedFile);
    expect(await readFile(savedFile, "utf8")).toBe("%PDF-1.4\n");
  } finally {
    await unlink(savedFile).catch(() => {});
  }

  // The lightbox uses the entire window and follows its size while open.
  const checkPreviewSize = (width: number, height: number) => {
    expect(app.layout("id:image-lightbox")).toMatchObject({ x: 0, y: 0, width, height });
    const toolbar = app.layout("id:image-lightbox-toolbar")!;
    expect(toolbar).toMatchObject({ x: 0, y: 0, width });
    const close = app.layout("id:image-lightbox-close")!;
    const save = app.layout("id:image-save")!;
    expect(close.hidden).toBe(false);
    expect(close.x + close.width).toBe(width - 14);
    expect(close.y).toBe(8);
    expect(close.x).toBeGreaterThan(save.x + save.width);
    const image = app.layout("id:image-lightbox-preview")!;
    expect(image).toMatchObject({ x: 14, y: toolbar.height + 14, width: width - 28 });
    expect(image.y + image.height).toBe(height - 14);
  };
  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox");
  checkPreviewSize(1170, 780);
  expect(app.accessibility("id:image-zoom-in")?.name).toBe(zh.extra.zoomIn);
  expect(app.accessibility("id:image-zoom-out")?.name).toBe(zh.extra.zoomOut);
  expect(app.shows("id:image-zoom-reset")).toBe(false);
  expect(app.texts()).toContain("100%");
  await app.drag("id:image-lightbox-stage", { x: 80, y: -40 });
  await app.press("id:image-zoom-in");
  expect(app.texts()).toContain("125%");
  expect(app.shows("id:image-zoom-reset")).toBe(true);
  expect(app.accessibility("id:image-zoom-reset")?.name).toBe(zh.extra.resetZoom);
  const resetBtn = app.layout("id:image-zoom-reset")!;
  const zoomOutBtn = app.layout("id:image-zoom-out")!;
  expect(resetBtn.x + resetBtn.width).toBeLessThan(zoomOutBtn.x);
  expect(Math.abs(resetBtn.y - zoomOutBtn.y)).toBeLessThan(2);
  await app.dragAndHold("id:image-lightbox-stage", { x: 80, y: -40 });
  await app.drop();
  await app.press("id:image-zoom-reset");
  expect(app.texts()).toContain("100%");
  expect(app.shows("id:image-zoom-reset")).toBe(false);
  await app.press("id:image-zoom-in");
  expect(app.texts()).toContain("125%");
  await app.drag("id:image-lightbox-stage", { x: 60, y: 30 });
  await app.setViewport(1440, 920);
  expect(app.texts()).toContain("125%");
  await app.press("id:image-zoom-out");
  expect(app.texts()).toContain("100%");
  expect(app.shows("id:image-zoom-reset")).toBe(false);
  checkPreviewSize(1440, 920);
  await app.setViewport(620, 475);
  checkPreviewSize(620, 475);
  await app.press("id:image-lightbox-close");
  expect(app.shows("id:image-lightbox")).toBe(false);
  expect(imagePanCursor(1, false)).toBe("default");
  expect(imagePanCursor(0.75, true)).toBe("default");
  expect(imagePanCursor(1.25, false)).toBe("grab");
  expect(imagePanCursor(1.25, true)).toBe("grabbing");
  expect(clampImagePan(80, -40, 1, 1000, 600)).toEqual({ x: 0, y: 0 });
  expect(clampImagePan(80, -40, 1.25, 1000, 600)).toEqual({ x: 80, y: -40 });
  expect(clampImagePan(500, -400, 1.25, 1000, 600)).toEqual({ x: 125, y: -75 });
});

test("image gallery keeps Close at the top right with navigation and a long filename", async () => {
  const other = {
    _id: "other-image",
    rid: "one",
    ts: 450,
    u: user,
    attachments: [
      {
        ...photo.attachments[0],
        title: "Long filename ".repeat(15) + ".gif",
        image_url: originalImagePath,
        collapsed: true,
      },
    ],
  };
  const app = await signedIn({
    width: 620,
    height: 475,
    locale: "en",
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [photo, other] } },
      [imageAddress]: imageResponse,
      [originalImageAddress]: imageResponse,
    },
  });
  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  await app.waitFor("id:image-next");
  await app.press("id:image-next");
  await app.waitUntil(() => app.requests().some((req) => req.url === originalImageAddress));
  for (const width of [620, 1170, 620]) {
    await app.setViewport(width, 475);
    const close = app.layout("id:image-lightbox-close")!;
    expect(close).toMatchObject({ x: width - 14 - close.width, y: 8, hidden: false });
    for (const id of ["prev", "next", "zoom-out", "zoom-in", "copy", "save"]) {
      const tool = app.layout("id:image-" + id)!;
      expect(tool.hidden).toBe(false);
      expect(tool.x).toBeGreaterThanOrEqual(0);
      expect(close.x).toBeGreaterThan(tool.x + tool.width);
    }
  }
  await app.press("id:image-lightbox-close");
  expect(app.shows("id:image-lightbox")).toBe(false);
});

test("supports quote replies with jump highlighting and full thread conversations", async () => {
  const sentPayloads: Record<string, unknown>[] = [];
  const follows: string[] = [];
  const unfollows: string[] = [];
  const bob = { _id: "u-bob", username: "bob", name: "Bob" };
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "m1",
              rid: "one",
              msg: "Root message",
              ts: 100,
              u: bob,
              tcount: 1,
              tlm: 150,
              replies: [],
            },
            {
              _id: "m2",
              rid: "one",
              msg: "[ ](https://chat.example.org/tenant/channel/Lobby?msg=m1) Quoted reply",
              ts: 200,
              u: user,
              attachments: [
                {
                  author_name: "Bob",
                  message_link: "https://chat.example.org/tenant/channel/Lobby?msg=m1",
                  text: "Root message",
                },
              ],
            },
            {
              _id: "m3",
              rid: "one",
              msg: "[ ](https://chat.example.org/tenant/channel/Lobby?msg=gone) Orphan quote",
              ts: 300,
              u: user,
              attachments: [
                {
                  author_name: "Bob",
                  message_link: "https://chat.example.org/tenant/channel/Lobby?msg=gone",
                  text: "Deleted message",
                },
              ],
            },
          ],
        },
      },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        sentPayloads.push(message);
        return { body: { message: { ...message, ts: 500, u: user } } };
      },
      [v1 + "chat.getThreadMessages?*"]: {
        body: {
          messages: [
            { _id: "tr1", rid: "one", tmid: "m1", msg: "First reply", ts: 150, u: bob },
          ],
        },
      },
      ["POST " + v1 + "chat.update"]: (req) => {
        const { msgId, text } = JSON.parse(req.body!);
        return {
          body: {
            message: { _id: msgId, rid: "one", tmid: "m1", msg: text, ts: 600, u: user },
          },
        };
      },
      [v1 + "chat.getThreadsList?*"]: {
        body: {
          threads: [
            {
              _id: "m1",
              rid: "one",
              msg: "Root message",
              ts: 100,
              u: bob,
              tcount: 2,
              tlm: 500,
            },
          ],
        },
      },
      ["POST " + v1 + "chat.followMessage"]: (req) => {
        follows.push(JSON.parse(req.body!).mid);
        return { body: { success: true } };
      },
      ["POST " + v1 + "chat.unfollowMessage"]: (req) => {
        unfollows.push(JSON.parse(req.body!).mid);
        return { body: { success: true } };
      },
      "https://chat.example.org/tenant/avatar/bob?*": { status: 404, body: "" },
    },
  });
  await login(app);
  await app.waitFor("id:quoted-m1");
  expect(app.texts()).toContain("Quoted reply");
  expect(app.texts().some((s) => s.includes("?msg=m1"))).toBe(false);

  // Clicking loaded quote highlights it; clicking missing quote shows notice
  await app.press("id:quoted-m1");
  expect(app.shows("id:quote-missing")).toBe(false);
  await app.press("id:quoted-gone");
  await app.waitFor("id:quote-missing");

  // Hover message -> quote -> send verifies official Rocket.Chat quote link format
  await app.hover("id:message-m1");
  await app.press("id:quote");
  await app.waitFor("id:quote-banner");
  await app.type("id:composer", "Agreed!");
  await app.press("id:send");
  await app.waitUntil(() => sentPayloads.length === 1);
  expect(sentPayloads[0].msg).toBe(
    "[ ](https://chat.example.org/tenant/channel/Lobby?msg=m1) Agreed!",
  );
  expect(app.shows("id:quote-banner")).toBe(false);

  // Open thread from summary pill, send reply with tshow (auto-follows), then unfollow and re-follow
  await app.press("id:thread-summary-m1");
  await app.waitFor("id:thread-panel");
  await app.waitFor("id:thread-reply-tr1");
  await app.type("id:thread-composer", "Thread broadcast");
  await app.press("id:thread-also-send");
  await app.press("id:thread-send");
  await app.waitUntil(() => sentPayloads.length === 2);
  expect(sentPayloads[1]).toMatchObject({ tmid: "m1", tshow: true, msg: "Thread broadcast" });
  expect(app.texts()).toContain("Thread broadcast");
  expect(app.texts()).toContain(zh.thread.following);

  await app.type("id:thread-composer", "Unsent reply");
  await app.hover("id:thread-reply-" + sentPayloads[1]._id);
  await app.press("id:thread-edit-" + sentPayloads[1]._id);
  await app.clear("id:thread-composer");
  await app.type("id:thread-composer", "Edited reply");
  await app.press("id:thread-send");
  await app.waitFor("text:Edited reply");
  expect(app.value("id:thread-composer")).toBe("Unsent reply");

  await app.press("id:thread-follow");
  await app.waitUntil(() => unfollows.length === 1);
  expect(unfollows).toEqual(["m1"]);
  expect(app.texts()).toContain(zh.thread.follow);
  await app.press("id:thread-follow");
  await app.waitUntil(() => follows.length === 1);
  expect(follows).toEqual(["m1"]);
  expect(app.texts()).toContain(zh.thread.following);

  await app.press("id:thread-back");
  await app.waitFor("id:threads-panel");
  await app.waitFor("id:thread-item-m1");
  await app.press("id:thread-item-m1");
  await app.waitFor("id:thread-composer");
  await app.press("id:thread-emoji");
  await app.waitFor("id:emoji-search");
  await app.type("id:emoji-search", "熊猫");
  await app.press("id:emoji-item-panda_face");
  expect(app.value("id:thread-composer")).toBe("Unsent reply🐼");
  await app.press("id:thread-back");
  await app.keyboard.press("Escape");
  expect(app.shows("id:threads-panel")).toBe(false);
  expect(app.window("main").state()?.visible).toBe(true);
});

test("autocompletes @mentions and #channels with keyboard navigation and Escape dismissal", async () => {
  const sent: string[] = [];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "users.autocomplete?*"]: {
        body: {
          items: [
            { username: "alice", name: "Alice Chen" },
            { username: "bob", name: "Bob Li" },
          ],
        },
      },
      [v1 + "rooms.autocomplete.channelAndPrivate?*"]: {
        body: {
          items: [{ _id: "r3", name: "engineering", fname: "Engineering", t: "c" }],
        },
      },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        sent.push(message.msg);
        return { body: { message: { ...message, ts: 500, u: user } } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  // Type @ -> suggestions popup -> ArrowDown + Enter selects second user without sending
  await app.type("id:composer", "Hi @");
  await app.waitFor("id:suggestion-alice");
  await app.waitFor("id:suggestion-bob");
  await app.waitFor("id:suggestion-all");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => !app.shows("id:composer-suggestions"));
  expect(app.value("id:composer")).toBe("Hi @bob ");
  expect(sent).toHaveLength(0);

  // Escape dismisses active suggestion popup without hiding window
  await app.type("id:composer", "@al");
  await app.waitFor("id:suggestion-alice");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:composer-suggestions"));
  expect(app.window("main").state()?.visible).toBe(true);
  await app.clear("id:composer");

  // #channel autocomplete selects room via Tab without sending, then Enter sends final text
  await app.type("id:composer", "See #eng");
  await app.waitFor("id:suggestion-engineering");
  await app.keyboard.press("Tab");
  await app.waitUntil(() => !app.shows("id:composer-suggestions"));
  expect(app.value("id:composer")).toBe("See #engineering ");
  expect(sent).toHaveLength(0);
  await app.keyboard.press("Enter");
  await app.waitUntil(() => sent.length === 1);
  expect(sent).toEqual(["See #engineering"]);
});

test("adds and removes message reactions with live chip counts", async () => {
  const reactCalls: { messageId: string; emoji: string; shouldReact: boolean }[] = [];
  const app = await desktop({
    network: {
      ...routes,
      ["POST " + v1 + "chat.react"]: (req) => {
        reactCalls.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  await app.hover("id:message-a");
  await app.press("id:react-open");
  await app.waitFor("id:quick-react-bar");
  await app.press("id:quick-react-thumbsup");
  await app.waitFor("id:reaction-a-thumbsup");
  expect(reactCalls).toEqual([{ messageId: "a", emoji: ":thumbsup:", shouldReact: true }]);

  await app.press("id:reaction-a-thumbsup");
  await app.waitUntil(() => !app.shows("id:reaction-a-thumbsup"));
  expect(reactCalls).toHaveLength(2);
  expect(reactCalls[1]).toEqual({ messageId: "a", emoji: ":thumbsup:", shouldReact: false });

  await app.hover("id:account");
  await app.hover("id:message-a");
  await app.waitFor("id:react-open");
  await app.press("id:react-open");
  await app.waitFor("id:react-emoji-search");
  await app.press("id:emoji-tab-food");
  await app.press("id:emoji-item-grapes");
  await app.waitFor("id:reaction-a-grapes");
  expect(reactCalls[2]).toEqual({ messageId: "a", emoji: ":grapes:", shouldReact: true });
});

test("pins, stars, forwards messages, copies attachment fallback and permalink", async () => {
  const pins: string[] = [];
  const unpins: string[] = [];
  const stars: string[] = [];
  const unstars: string[] = [];
  const forwarded: { rid: string; msg: string }[] = [];
  const attachMsg = {
    _id: "att1",
    rid: "one",
    msg: "",
    ts: 200,
    u: user,
    attachments: [{ description: "Release checklist caption", title: "spec.pdf" }],
  };
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "three", t: "c", name: "Announcements" },
            { _id: "two", t: "p", name: "Secret", encrypted: true },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { rid: "one", roles: ["owner"] },
            { rid: "three", roles: ["owner"] },
            { rid: "two", roles: ["owner"] },
          ],
        },
      },
      [v1 + "permissions.listAll"]: {
        body: {
          update: [
            { _id: "pin-message", roles: ["owner", "admin"] },
            { _id: "delete-own-message", roles: ["user"] },
          ],
        },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [{ _id: "a", rid: "one", msg: "Welcome", ts: 100, u: user }, attachMsg],
        },
      },
      ["POST " + v1 + "chat.pinMessage"]: (req) => {
        pins.push(JSON.parse(req.body!).messageId);
        return { body: { success: true } };
      },
      ["POST " + v1 + "chat.unPinMessage"]: (req) => {
        unpins.push(JSON.parse(req.body!).messageId);
        return { body: { success: true } };
      },
      ["POST " + v1 + "chat.starMessage"]: (req) => {
        stars.push(JSON.parse(req.body!).messageId);
        return { body: { success: true } };
      },
      ["POST " + v1 + "chat.unStarMessage"]: (req) => {
        unstars.push(JSON.parse(req.body!).messageId);
        return { body: { success: true } };
      },
      [v1 + "chat.getPinnedMessages?*"]: {
        body: {
          messages: [{ _id: "a", rid: "one", msg: "Welcome", ts: 100, pinned: true, u: user }],
        },
      },
      [v1 + "chat.getStarredMessages?*"]: {
        body: {
          messages: [
            {
              _id: "a",
              rid: "one",
              msg: "Welcome",
              ts: 100,
              starred: [{ _id: "u1" }],
              u: user,
            },
          ],
        },
      },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        forwarded.push({ rid: message.rid, msg: message.msg });
        return { body: { message: { ...message, ts: 600, u: user } } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  // Pin & Star message "a" from the More menu (primary bar keeps only react/quote/thread/forward/more)
  await app.hover("id:message-a");
  expect(app.shows("id:pin")).toBe(false);
  expect(app.shows("id:star")).toBe(false);
  await app.press("id:message-more");
  await app.press("id:pin");
  await app.waitUntil(() => pins.includes("a"));
  await app.hover("id:message-a");
  await app.press("id:message-more");
  await app.press("id:star");
  await app.waitUntil(() => stars.includes("a"));

  // Copy permalink
  await app.hover("id:message-a");
  await app.press("id:message-more");
  await app.press("id:copy-link");
  expect(app.clipboard()).toBe("https://chat.example.org/tenant/channel/Lobby?msg=a");

  // Attachment-only message copy falls back to description
  await app.hover("id:message-att1");
  await app.press("id:message-more");
  await app.press("id:copy-text");
  expect(app.clipboard()).toBe("Release checklist caption");

  // Forward message to Announcements (encrypted room Secret must not appear)
  await app.hover("id:message-a");
  await app.press("id:forward");
  await app.waitFor("id:forward-dialog");
  expect(app.shows("id:forward-room-two")).toBe(false);
  await app.press("id:forward-room-three");
  await app.press("id:forward-submit");
  await app.waitUntil(() => !app.shows("id:forward-dialog"));
  expect(forwarded).toEqual([
    { rid: "three", msg: "[ ](https://chat.example.org/tenant/channel/Lobby?msg=a)" },
  ]);

  // Pinned panel lists and unpins message (via room More menu)
  await app.press("id:room-more");
  await app.press("id:room-pinned");
  await app.waitFor("id:pinned-panel");
  await app.waitFor("id:pinned-a");
  await app.press("id:unpin-a");
  await app.waitUntil(() => unpins.includes("a"));

  // Starred panel lists and unstars message (via room More menu)
  await app.press("id:room-more");
  await app.press("id:room-starred");
  await app.waitFor("id:starred-panel");
  await app.waitFor("id:starred-a");
  await app.press("id:unstar-a");
  await app.waitUntil(() => unstars.includes("a"));
});

test("runs server-side full-text search with pagination and opens member list and user profile card", async () => {
  const searchQueries: string[] = [];
  const createdDms: string[] = [];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "chat.search?*"]: (req) => {
        const url = new URL(req.url);
        searchQueries.push(url.searchParams.get("searchText") ?? "");
        return {
          body: {
            messages: [
              { _id: "a", rid: "one", msg: "Welcome quarterly report", ts: 100, u: user },
            ],
            total: 1,
          },
        };
      },
      [v1 + "channels.members?*"]: {
        body: {
          members: [
            {
              _id: "u2",
              username: "bob",
              name: "Bob Li",
              status: "online",
              statusText: "Reviewing PRs",
            },
          ],
          total: 1,
        },
      },
      [v1 + "users.info?*"]: {
        body: {
          user: {
            _id: "u2",
            username: "bob",
            name: "Bob Li",
            nickname: "Bobby",
            status: "online",
            statusText: "Reviewing PRs",
            bio: "Backend engineer",
            roles: ["user", "moderator"],
          },
        },
      },
      ["POST " + v1 + "im.create"]: (req) => {
        createdDms.push(JSON.parse(req.body!).username);
        return { body: { room: { _id: "dm-bob", rid: "dm-bob" } } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  expect(app.shows("id:workspace-search-open")).toBe(false);
  await app.press("id:find");
  await app.waitFor("id:server-search-panel");
  expect(app.shows("id:global-search")).toBe(false);
  await app.type("id:server-search-input", "quarterly");
  await app.press("id:server-search-go");
  await app.waitFor("id:search-hit-a");
  expect(searchQueries).toEqual(["quarterly"]);
  await app.press("id:server-search-panel-filters");
  await app.type("id:server-search-panel-author", "@bob");
  await app.type("id:server-search-panel-date", "2026-12-21");
  await app.type("id:server-search-panel-filename", "Plan A");
  await app.press("id:server-search-panel-pinned");
  await app.press("id:server-search-go");
  await app.waitFor("id:search-hit-a");
  expect(searchQueries.at(-1)).toBe(
    'quarterly from:bob on:21/12/2026 file-title:"Plan A" is:pinned',
  );
  await app.press("id:server-search-panel-reset");
  expect(app.value("id:server-search-panel-date")).toBe("");

  // Open members panel -> click bob -> open User Profile Card -> click Direct message
  await app.press("id:room-members");
  await app.waitFor("id:members-panel");
  await app.waitFor("id:member-bob");
  await app.press("id:member-bob");
  await app.waitFor("id:user-card");
  await app.waitFor("text:Backend engineer");
  await app.press("id:user-card-dm");
  await app.waitUntil(() => createdDms.includes("bob"));
  expect(createdDms).toEqual(["bob"]);
});

const providerRoute = "POST https://ddp.invalid/rocketchatSearch.getProvider";
const messageSearchRoute = "POST https://ddp.invalid/rocketchatSearch.search";
async function searchDesktop(
  network: Exclude<OpenOptions["network"], "live" | null | undefined>,
) {
  const app = await open("./SearchApp.fixture.tsx", {
    platform: hostPlatform,
    locale: "zh-CN",
    width: 1170,
    height: 780,
    clock: {},
    network: { ...routes, ...network },
  });
  await login(app);
  await app.waitFor("id:composer");
  await app.press("id:find");
  await app.waitFor("id:server-search-panel");
  return app;
}

test("message search hides the global toggle unless the provider explicitly enables it", async () => {
  const calls: unknown[] = [];
  const app = await searchDesktop({
    [providerRoute]: { body: { settings: { GlobalSearchEnabled: false, PageSize: 10 } } },
    [messageSearchRoute]: (req) => {
      calls.push(JSON.parse(req.body!));
      return {
        body: {
          message: {
            docs: [
              { _id: "local", rid: "one", msg: "local", ts: 20, u: user },
              { _id: "wrong", rid: "two", msg: "wrong", ts: 20, u: user },
            ],
          },
        },
      };
    },
  });
  await app.type("id:server-search-input", "term");
  await app.wait(200);
  expect(calls).toHaveLength(0);
  await app.waitFor("id:search-hit-local");
  expect(app.shows("id:global-search")).toBe(false);
  expect(app.shows("id:search-hit-wrong")).toBe(false);
  expect(calls).toEqual([["term", { uid: "me", rid: "one" }, { limit: 10, searchAll: false }]]);
});

test("global search follows the provider, expands the limit and jumps to a different room", async () => {
  const target = {
    _id: "cross-room",
    rid: "other",
    msg: "A result in another room",
    ts: 2900,
    u: user,
  };
  const first = { _id: "first", rid: "one", msg: "First match", ts: 3000, u: user };
  const calls: unknown[] = [];
  const app = await searchDesktop({
    [providerRoute]: { body: { settings: { GlobalSearchEnabled: true, PageSize: 2 } } },
    [messageSearchRoute]: (req) => {
      const params = JSON.parse(req.body!);
      calls.push(params);
      const docs = params[2].searchAll
        ? [first, { ...target, _id: "excluded", rid: "two" }, target]
        : [first];
      return { body: { message: { docs: docs.slice(0, params[2].limit) } } };
    },
    [v1 + "rooms.get"]: {
      body: {
        update: [
          { _id: "one", t: "c", name: "Lobby" },
          { _id: "other", t: "c", name: "Release Notes" },
          { _id: "two", t: "p", name: "Secret", encrypted: true },
        ],
      },
    },
    [v1 + "subscriptions.get"]: {
      body: { update: [{ rid: "one" }, { rid: "other" }, { rid: "two" }] },
    },
    [v1 + "chat.getMessage?msgId=cross-room"]: { body: { message: target } },
    [v1 + "rooms.history?*"]: (req) => ({
      body: {
        messages: new URL(req.url).searchParams.has("aroundId")
          ? [target]
          : [
              {
                ...target,
                rid: new URL(req.url).searchParams.get("roomId"),
                _id: "latest",
                msg: "Latest",
                ts: 4000,
              },
            ],
      },
    }),
  });
  await app.waitFor("id:global-search");
  expect(app.accessibility("id:global-search")?.checked).toBe("false");
  await app.type("id:server-search-input", "match");
  await app.submit("id:server-search-input");
  await app.waitFor("id:search-hit-first");
  await app.press("id:global-search");
  await app.waitFor("id:server-search-more");
  expect(app.shows("id:search-hit-excluded")).toBe(false);
  await app.press("id:server-search-more");
  await app.waitFor("id:search-hit-cross-room >> text:Release Notes");
  expect(calls).toEqual([
    ["match", { uid: "me", rid: "one" }, { limit: 2, searchAll: false }],
    ["match", { uid: "me", rid: "one" }, { limit: 2, searchAll: true }],
    ["match", { uid: "me", rid: "one" }, { limit: 4, searchAll: true }],
  ]);
  expect(app.requests().some((r) => r.url.includes("chat.search"))).toBe(false);
  await app.press("id:search-hit-jump-cross-room");
  await app.waitFor("id:message-cross-room");
  expect(app.shows("id:server-search-panel")).toBe(false);
  expect(app.requests().some((req) => req.url.includes("aroundId=cross-room"))).toBe(true);
  await app.press("id:find");
  await app.waitFor("id:global-search");
  expect(app.accessibility("id:global-search")?.checked).toBe("false");
  expect(app.value("id:server-search-input")).toBe("");
});

test("changing or closing a search ignores delayed replies and cancels its debounce", async () => {
  const calls: string[] = [];
  const app = await searchDesktop({
    [providerRoute]: { body: { settings: { GlobalSearchEnabled: true } } },
    [messageSearchRoute]: (req) => {
      const [text] = JSON.parse(req.body!);
      calls.push(text);
      return {
        delay: text === "old" ? 1700 : 0,
        body: { message: { docs: [{ _id: text, rid: "one", msg: text, ts: 100, u: user }] } },
      };
    },
  });
  await app.waitFor("id:global-search");
  await app.type("id:server-search-input", "old");
  await app.wait(360);
  await app.clear("id:server-search-input");
  await app.type("id:server-search-input", "current");
  await app.submit("id:server-search-input");
  await app.waitFor("id:search-hit-current");
  await app.wait(1800);
  expect(app.shows("id:search-hit-old")).toBe(false);
  expect(app.shows("id:search-hit-current")).toBe(true);
  await app.type("id:server-search-input", "-cancel");
  await app.press("id:server-search-panel-close");
  await app.wait(500);
  expect(calls).toEqual(["old", "current"]);
  expect(app.shows("id:server-search-panel")).toBe(false);
});

test("room search opens a thread around its matching reply and pages from the server offset", async () => {
  const root = { _id: "root", rid: "one", msg: "Thread starter", ts: 100, u: user };
  const reply = { ...root, _id: "match", tmid: "root", msg: "Matching reply", ts: 500 };
  const next = { ...reply, _id: "next-reply", msg: "A later reply", ts: 800 };
  const requests: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [root] } },
      [v1 + "chat.search?*"]: { body: { messages: [reply] } },
      [v1 + "chat.getThreadMessages?*"]: (req) => {
        const p = new URL(req.url).searchParams;
        requests.push(p.get("aroundId") ?? p.get("offset") ?? "initial");
        return p.has("aroundId")
          ? { body: { messages: [reply], offset: 120, total: 122 } }
          : { body: { messages: [next], offset: 121, total: 122 } };
      },
    },
  });
  await app.press("id:find");
  await app.type("id:server-search-input", "Matching");
  await app.press("id:server-search-go");
  await app.press("id:search-hit-jump-match");
  await app.waitFor("id:thread-reply-match");
  expect(app.layout("id:thread-reply-match")?.clipped).toBe(false);
  expect(app.shows("id:message-match")).toBe(false);
  await app.press("id:thread-load-more");
  await app.waitFor("id:thread-reply-next-reply");
  expect(requests).toEqual(["match", "121"]);
});

test("shows display names for mentions and previews the right users in chat and threads", async () => {
  const bob = { _id: "u-bob", username: "bob", name: "Bob Li" };
  const shi = { _id: "u-shi", username: "heshihai", name: "何诗海" };
  let dmCreated = false;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, name: "张超" } },
      [v1 + "rooms.get"]: () => ({
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            ...(dmCreated
              ? [{ _id: "dm-bob", t: "d", name: "bob", usernames: [user.username, "bob"] }]
              : []),
          ],
        },
      }),
      [v1 + "subscriptions.get"]: () => ({
        body: {
          update: [
            { rid: "one" },
            ...(dmCreated ? [{ rid: "dm-bob", name: "bob", fname: "Bob Li" }] : []),
          ],
        },
      }),
      [v1 + "rooms.history?*"]: (req) => ({
        body: {
          messages: req.url.includes("dm-bob")
            ? [{ _id: "dm-hello", rid: "dm-bob", msg: "Private conversation", ts: 500, u: bob }]
            : [
                {
                  _id: "m1",
                  rid: "one",
                  msg: "Hi @bob @heshihai @sample @all @here #Lobby",
                  ts: 100,
                  u: user,
                  mentions: [
                    { ...bob, type: "user" },
                    { ...shi, type: "user" },
                  ],
                  tcount: 1,
                  tlm: 150,
                },
              ],
        },
      }),
      [v1 + "chat.getThreadMessages?*"]: {
        body: {
          messages: [
            {
              _id: "tr1",
              rid: "one",
              tmid: "m1",
              msg: "Thanks @bob",
              ts: 150,
              u: user,
              mentions: [bob],
            },
          ],
        },
      },
      [v1 + "rooms.roles?*"]: {
        body: { roles: [{ u: { _id: bob._id, username: bob.username }, roles: ["leader"] }] },
      },
      [v1 + "users.info?username=bob"]: {
        body: { user: { ...bob, status: "online", bio: "Backend engineer", utcOffset: 0 } },
      },
      "https://chat.example.org/tenant/avatar/bob?*": {
        headers: { "content-type": "image/png" },
        body: Buffer.from(png, "base64"),
      },
      ["POST " + v1 + "im.create"]: (req) => {
        expect(JSON.parse(req.body!)).toEqual({ username: "bob" });
        dmCreated = true;
        return { body: { room: { _id: "dm-bob" } } };
      },
    },
  });
  const card = "id:mention-user-card";
  const requests = () => app.requests().filter((req) => req.url.includes("users.info?"));
  await app.waitFor("id:mention-user-bob >> text:@Bob Li");
  expect(app.shows("id:mention-user-heshihai >> text:@何诗海")).toBe(true);
  expect(app.shows("id:mention-user-sample >> text:@张超")).toBe(true);
  expect(app.shows("id:mention-user-bob >> text:@bob")).toBe(false);
  for (const mention of ["user-all", "user-here", "channel-Lobby"]) {
    await app.hover("id:mention-" + mention);
    await app.wait(450);
    expect(app.shows(card)).toBe(false);
  }
  expect(requests()).toHaveLength(0);

  await app.hover("id:mention-user-bob");
  await app.wait(100);
  expect(app.shows(card)).toBe(false);
  expect(requests()).toHaveLength(0);
  await app.waitFor("id:mention-user-localtime");
  await app.waitFor(card + " >> id:avatar-image");
  expect(app.shows(card + " >> id:presence-dot-online")).toBe(true);
  expect(app.shows(card + " >> text:Leader")).toBe(true);
  expect(app.shows(card + " >> text:Bob Li")).toBe(true);
  expect(app.texts().some((s) => s.includes("(UTC+0)"))).toBe(true);

  await app.hover("id:mention-user-full-profile");
  await app.wait(400);
  expect(app.shows(card)).toBe(true);
  await app.press("id:mention-user-full-profile");
  await app.waitFor("text:Backend engineer");
  expect(requests()).toHaveLength(1);
  await app.press("id:user-card-close");
  expect(app.shows(card)).toBe(false);

  await app.hover("id:mention-user-bob");
  await app.waitFor(card);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows(card));
  expect(app.shows("id:composer")).toBe(true);

  await app.press("id:mention-user-bob");
  await app.waitFor("id:user-card");
  await app.press("id:user-card-close");
  await app.press("id:thread-summary-m1");
  const threadMention = "id:thread-reply-tr1 >> id:mention-user-bob";
  await app.waitFor(threadMention + " >> text:@Bob Li");
  await app.hover(threadMention);
  await app.waitFor("id:mention-user-dm");
  await app.press("id:mention-user-dm");
  await app.waitFor("text:Private conversation");
  expect(requests()).toHaveLength(1);
  expect(app.shows(card)).toBe(false);
});

test("shows every message header and preserves short upward scrolls in the timeline", async () => {
  const sender = { _id: "u2", username: "alice", name: "Alice" };
  const started = Date.parse("2024-06-15T12:30:15Z");
  const history = Array.from({ length: 40 }, (_, i) => ({
    _id: "wheel-" + i,
    rid: "one",
    msg: "Message " + i,
    ts: started + i * 1000,
    u: sender,
  }));
  const app = await signedIn({
    clock: {},
    locale: "en",
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: () => ({ body: { messages: history } }),
      [v1 + "chat.syncMessages?*"]: { body: { result: { updated: [], deleted: [] } } },
      "https://chat.example.org/tenant/avatar/alice?*": {
        headers: { "content-type": "image/png" },
        body: Buffer.from(png, "base64"),
      },
    },
  });
  await app.waitFor("id:message-wheel-39");
  expect(app.spanStyle("id:message-wheel-39 >> text:Message 39")).toMatchObject({
    fontSize: 14,
    lineHeight: 20,
  });
  for (const id of ["wheel-37", "wheel-38"]) {
    await app.waitFor("id:message-" + id + " >> id:avatar-image");
    expect(app.shows("id:author-" + id)).toBe(true);
    expect(app.shows("id:message-time-" + id)).toBe(true);
  }
  expect(app.texts().some((s) => /^\d{1,2}:30(?:\s+[AP]M)?$/.test(s))).toBe(true);
  await app.hover("id:message-time-wheel-38");
  await app.waitUntil(() =>
    app.texts().some((s) => s.includes("2024") && /:\d{2}:53\b/.test(s)),
  );

  await app.wheel("id:message-time-wheel-38", { y: -160 });
  await app.wait(250);
  expect(app.texts().some((s) => s.includes("2024") && /:\d{2}:53\b/.test(s))).toBe(false);
  await app.wheel("id:message-wheel-36", { y: 240 });
  await app.wait(220);

  history.push({
    ...history[39],
    _id: "at-bottom",
    msg: "Arrived at the bottom",
    ts: started + 40_000,
  });
  await app.press("id:refresh");
  await app.waitFor("id:message-at-bottom");
  expect(app.layout("id:message-at-bottom")?.clipped).toBe(false);

  const position = () => app.layout("id:message-wheel-38")!.y;
  for (const id of ["wheel-35", "wheel-37", "wheel-36"]) {
    const row = "id:message-" + id;
    const before = position();
    const height = app.layout(row)!.height;
    await app.wheel(row, { y: -5 });
    await app.hover(row);
    await app.wait(180);
    expect(Math.abs(position() - (before + 5))).toBeLessThan(1);
    expect(app.layout(row)!.height).toBe(height);
  }

  const readingPosition = position();
  history.push({
    ...history[39],
    _id: "while-reading",
    msg: "Arrived while reading",
    ts: started + 41_000,
  });
  await app.press("id:refresh");
  await app.waitFor("id:message-while-reading");
  expect(Math.abs(position() - readingPosition)).toBeLessThan(1);
});

test("restart restores a historical message and the exact offset within its row", async () => {
  const history = Array.from({ length: 100 }, (_, i) => ({
    _id: "reading-" + i,
    rid: "one",
    msg: "Position " + i,
    ts: 1000 + i * 100,
    u: user,
  }));
  const network: NonNullable<OpenOptions["network"]> = {
    ...routes,
    [v1 + "rooms.history?*"]: { body: { messages: history.slice(0, 50) } },
  };
  const app = await signedIn({ clock: {}, network });
  await app.waitFor("id:message-reading-49");
  await app.wheel("id:timeline", { y: -1133 });
  const storedPosition = () =>
    JSON.parse(app.storage().sessions).sessions[0].readingPositions?.one;
  await app.waitUntil(() => Math.abs(storedPosition()?.offset ?? 0) > 2);
  const saved = storedPosition();
  const row = "id:message-" + saved.messageId;
  const relativePosition = (a: App) => a.layout(row)!.y - a.layout("id:timeline")!.y;
  const originalPosition = relativePosition(app);
  const storage = Object.fromEntries(
    Object.entries(app.storage()).filter(([key]) => !key.startsWith("rocket-chat-nsh.cache.")),
  );
  const restarted = await desktop({
    clock: {},
    storage,
    network: {
      ...network,
      [v1 + "chat.getMessage?*"]: (req) => ({
        body: {
          message: history.find((m) => m._id === new URL(req.url).searchParams.get("msgId")),
        },
      }),
      [v1 + "rooms.history?*"]: (req) => ({
        body: {
          messages: new URL(req.url).searchParams.has("aroundId")
            ? history.slice(0, 50)
            : history.slice(50),
        },
      }),
    },
  });
  await restarted.waitFor(row);
  expect(Math.abs(relativePosition(restarted) - originalPosition)).toBeLessThan(2);
  expect(
    restarted.requests().some((req) => req.url.includes("aroundId=" + saved.messageId)),
  ).toBe(true);
  expect(restarted.shows("id:jump-latest")).toBe(true);
});

test("preserves unread messages outside the timeline viewport and clears the banner once read", async () => {
  let unread = 25;
  let lastSeen = 150;
  const unreadMarked: string[] = [];
  const readRooms: string[] = [];
  const other = { _id: "u2", name: "Bob", username: "bob" };
  const history = [
    { _id: "old1", rid: "u-room", msg: "Already read", ts: 100, u: other },
    { _id: "new1", rid: "u-room", msg: "First unread msg", ts: 200, u: other },
    ...Array.from({ length: 24 }, (_, i) => ({
      _id: "later-" + i,
      rid: "u-room",
      msg: "Later message " + i,
      ts: 1000 + i * 1000,
      u: i % 2 ? user : other,
    })),
  ];
  const app = await desktop({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "u-room", t: "c", name: "Alerts" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: () => ({
        body: {
          update: [
            { rid: "one", unread: 0 },
            { rid: "u-room", unread, alert: unread > 0, ls: lastSeen },
          ],
        },
      }),
      [v1 + "rooms.history?*"]: (req) => {
        const rid = new URL(req.url).searchParams.get("roomId");
        if (rid === "u-room") {
          return { body: { messages: history } };
        }
        return {
          body: { messages: [{ _id: "a", rid: "one", msg: "Welcome", ts: 100, u: other }] },
        };
      },
      [v1 + "chat.syncMessages?*"]: { body: { result: { updated: [], deleted: [] } } },
      ["POST " + v1 + "subscriptions.read"]: (req) => {
        readRooms.push(JSON.parse(req.body!).rid);
        unread = 0;
        lastSeen = 25_000;
        return { delay: 250, body: { success: true } };
      },
      ["POST " + v1 + "subscriptions.unread"]: (req) => {
        unreadMarked.push(JSON.parse(req.body!).firstUnreadMessage._id);
        unread = 25;
        lastSeen = 199;
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  await app.press("id:room-u-room");
  await app.waitFor("text:Later message 23");
  await app.waitFor("id:unread-banner");
  expect(readRooms).toEqual([]);
  await app.press("id:jump-unread");
  await app.waitFor("text:First unread msg");
  await app.waitUntil(() => !app.shows("id:unread-banner") && !app.shows("id:unread-divider"));
  expect(readRooms).toEqual(["u-room"]);

  // Older messages merged above the viewport do not increase the new-message count below it.
  await app.waitFor("id:jump-bottom");
  history.unshift({ _id: "old0", rid: "u-room", msg: "Earlier history", ts: 50, u: other });
  await app.press("id:refresh");
  await app.waitFor("text:Earlier history");
  expect(app.texts()).toContain(zh.extra.jumpLatest);

  // Explicitly marking the visible message unread keeps it unread.
  await app.hover("id:message-new1");
  await app.press("id:message-more");
  await app.press("id:mark-unread");
  await app.waitUntil(() => unreadMarked.includes("new1"));
  await app.waitFor("id:unread-banner");
  await app.waitFor("id:unread-divider");
  await app.wait(350);
  expect(readRooms).toEqual(["u-room"]);

  // Reading on another device clears both markers on subscription refresh.
  unread = 0;
  lastSeen = 25_000;
  await app.press("id:refresh");
  await app.waitUntil(() => !app.shows("id:unread-banner") && !app.shows("id:unread-divider"));
  expect(readRooms).toEqual(["u-room"]);

  // The explicit Mark as read button also clears the room after its receipt.
  await app.hover("id:message-new1");
  await app.press("id:message-more");
  await app.press("id:mark-unread");
  await app.waitFor("id:unread-banner");
  await app.press("id:dismiss-unread");
  await app.waitUntil(() => !app.shows("id:unread-banner") && !app.shows("id:unread-divider"));
  expect(readRooms).toEqual(["u-room", "u-room"]);
});

test("attaches images via clipboard paste and files via drag-and-drop", async () => {
  let uploadedName = "";
  const tmpFile = fixtureFile("drop.png");
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(tmpFile, pngBytes);
  const fileUri =
    hostPlatform === "windows" ? "file:///" + tmpFile.replace(/\\/g, "/") : "file://" + tmpFile;
  try {
    const app = await desktop({
      network: {
        ...routes,
        ["POST " + v1 + "rooms.media/one"]: (req) => {
          const match = req.body?.match(/filename="([^"]+)"/);
          uploadedName = match?.[1] ?? "uploaded";
          return { body: { file: { _id: "f-paste" } } };
        },
        ["POST " + v1 + "rooms.mediaConfirm/one/f-paste"]: {
          body: {
            message: {
              _id: "m-up",
              rid: "one",
              msg: "",
              ts: 800,
              u: user,
              file: { _id: "f-paste", name: "pasted.png", type: "image/png" },
            },
          },
        },
      },
    });
    await login(app);
    await app.waitFor("text:Welcome");

    // 1. Paste image into composer
    await app.paste("id:composer", { files: [tmpFile] });
    await app.waitFor("id:clear-attachment");
    await app.press("id:clear-attachment");
    await app.waitUntil(() => !app.shows("id:clear-attachment"));

    // 2. Drag-and-drop file onto chat drop zone and send
    await app.dropFiles("id:chat-drop-zone", [fileUri]);
    await app.waitFor("id:clear-attachment");
    await app.press("id:send");
    await app.waitUntil(() => !!uploadedName);
    expect(uploadedName).toBe(tmpFile.split("/").at(-1));
  } finally {
    await unlink(tmpFile).catch(() => {});
  }
});

test("hydrates cached messages offline on restart and clears cache on sign out", async () => {
  const app1 = await desktop({ network: routes });
  await login(app1);
  await app1.waitFor("text:Welcome");
  await app1.wait(450);
  const savedStorage = app1.storage();
  const cacheKeys = Object.keys(savedStorage).filter((k) =>
    k.startsWith("rocket-chat-nsh.cache.v1."),
  );
  expect(cacheKeys.length).toBeGreaterThan(0);

  // Restart offline: me() fails with network error -> opens cached rooms & messages with offline banner
  const app2 = await desktop({
    storage: savedStorage,
    network: {
      [v1 + "me"]: { error: "network" },
    },
  });
  await app2.waitFor("id:offline-banner");
  await app2.waitFor("text:Welcome");

  await app2.press("id:find");
  await app2.type("id:server-search-input", "Welcome");
  await app2.press("id:server-search-go");
  await app2.waitFor("id:search-hit-a");
  expect(app2.requests().some((r) => r.url.includes("chat.search"))).toBe(false);
  await app2.press("id:search-hit-jump-a");
  await app2.waitFor("text:Welcome");

  // Sign out wipes the workspace cache cleanly
  await app2.press("id:account");
  await app2.press("id:logout");
  await app2.waitFor("id:server");
  const afterLogout = Object.keys(app2.storage()).filter(
    (k) => k.startsWith("rocket-chat-nsh.cache.v1.") && !k.endsWith(".index"),
  );
  expect(afterLogout).toEqual([]);
});

test("handles login 2FA email challenge with resend/retry and discovers workspace SSO providers", async () => {
  let resent = "";
  let attempts = 0;
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.oauth"]: {
        body: {
          services: [
            { name: "github", buttonLabelText: "GitHub" },
            { name: "keycloak", buttonLabelText: "Keycloak SSO" },
          ],
          success: true,
        },
      },
      ["POST " + v1 + "users.2fa.sendEmailCode"]: (req) => {
        resent = JSON.parse(req.body!).emailOrUsername;
        return { body: { success: true } };
      },
      ["POST " + v1 + "login"]: (req) => {
        attempts++;
        const body = JSON.parse(req.body!);
        if (!body.code) {
          return {
            status: 401,
            body: { status: "error", error: "totp-required", details: { method: "email" } },
          };
        }
        if (body.code !== "654321") {
          return {
            status: 401,
            body: { status: "error", error: "totp-invalid", details: { method: "email" } },
          };
        }
        return { body: { data: { userId: user._id, authToken: "tok-2fa" } } };
      },
    },
  });

  await app.type("id:server", "https://chat.example.org/tenant/");
  await app.submit("id:server");
  await app.waitFor("id:sso-providers");
  expect(app.texts()).toContain("GitHub");
  expect(app.texts()).toContain("Keycloak SSO");

  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
  await app.waitFor("id:login-2fa-panel");
  expect(app.accessibility("id:connect")).toMatchObject({
    name: zh.login.verifyLogin,
    busy: false,
  });

  await app.press("id:resend-2fa");
  await app.waitUntil(() => resent === "sample");

  await app.type("id:login-2fa-code", "000000");
  await app.press("id:connect");
  await app.waitFor(`text:${zh.error.verification}`);
  expect(app.accessibility("id:connect")).toMatchObject({
    name: zh.login.verifyLogin,
    busy: false,
  });

  await app.clear("id:login-2fa-code");
  await app.type("id:login-2fa-code", "654321");
  await app.press("id:connect");
  await app.waitFor("text:Welcome");
  expect(attempts).toBe(3);
});

test("persists auto-away preference, clears offline cache and enforces edit/delete time limits", async () => {
  const oldTs = Date.now() - 20 * 60_000;
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "Message_AllowEditing", value: true },
            { _id: "Message_AllowEditing_BlockEditInMinutes", value: 5 },
            { _id: "Message_AllowDeleting", value: true },
            { _id: "Message_AllowDeleting_BlockDeleteInMinutes", value: 5 },
          ],
        },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [{ _id: "old", rid: "one", msg: "Ancient msg", ts: oldTs, u: user }],
        },
      },
    },
  });
  await login(app);
  await app.waitFor("text:Ancient msg");

  // Past 5-minute edit/delete window -> edit and delete tools are hidden
  await app.hover("id:message-old");
  expect(app.shows("id:edit")).toBe(false);
  expect(app.shows("id:delete")).toBe(false);

  // Auto-away preference persists and clear-cache works
  await preferences(app);
  await app.press("id:idle-10");
  await app.press("id:clear-cache");
  await app.waitFor(`text:${zh.idle.cacheCleared}`);
  expect(app.storage()["rocket-chat-nsh.idle.v1"]).toBe("10");
});

test("unlocks E2EE rooms, decrypts real rc.v2.aes-sha2 messages, encrypts sends and wipes keys on lock", async () => {
  const passphrase = "amber-cedar-falcon-maple-quartz-river";
  const pair = await generateUserKeyPair();
  const publicKey = JSON.stringify(pair.publicJwk);
  const privateKey = JSON.stringify(
    await encryptPrivateKeyJwk(user._id, pair.privateJwk, passphrase),
  );
  const roomSession = await generateRoomSessionKey();
  const wrappedRoomKey = await wrapRoomKeyForPublicKey(
    publicKey,
    roomSession.keyId,
    roomSession.jwkString,
  );
  const cipherMsg = await encryptE2EContent(
    roomSession.key,
    roomSession.keyId,
    "Top secret UI message",
  );
  const sentPayloads: Record<string, unknown>[] = [];
  let receipt = "";
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: { settings: [{ _id: "E2E_Enable_Encrypt_Files", value: true }] },
      },
      ["POST " + v1 + "rooms.media/two"]: {
        body: { file: { _id: "protected", url: "/file-upload/protected/opaque" } },
      },
      ["POST " + v1 + "rooms.mediaConfirm/two/protected"]: (req) => {
        receipt = req.body!;
        return {
          body: {
            message: {
              ...JSON.parse(receipt),
              _id: "protected-msg",
              rid: "two",
              file: { _id: "protected" },
              ts: 500,
              u: user,
            },
          },
        };
      },
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "two", t: "p", name: "Vault", encrypted: true, e2eKeyId: roomSession.keyId },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { rid: "one", roles: ["owner"] },
            { rid: "two", roles: ["owner"], E2EKey: wrappedRoomKey },
          ],
        },
      },
      [v1 + "rooms.history?*"]: (req) => {
        const rid = new URL(req.url).searchParams.get("roomId");
        if (rid === "two") {
          return {
            body: {
              messages: [
                {
                  _id: "sec1",
                  rid: "two",
                  t: "e2e",
                  msg: "",
                  content: cipherMsg,
                  ts: 200,
                  u: user,
                },
              ],
            },
          };
        }
        return {
          body: { messages: [{ _id: "a", rid: "one", msg: "Welcome", ts: 100, u: user }] },
        };
      },
      [v1 + "e2e.fetchMyKeys"]: { body: { public_key: publicKey, private_key: privateKey } },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        sentPayloads.push(message);
        return { body: { message: { ...message, ts: 300, u: user } } };
      },
    },
  });
  await login(app);
  await app.press("id:room-two");
  await app.waitFor("id:e2e-open-dialog");
  expect(app.texts().some((s) => s.includes("Top secret UI message"))).toBe(false);

  // Unlock E2EE via passphrase dialog -> existing message decrypts in place
  await app.press("id:e2e-open-dialog");
  await app.waitFor("id:e2e-dialog");
  await app.type("id:e2e-passphrase", passphrase);
  await app.press("id:e2e-submit");
  await app.waitUntil(() => !app.shows("id:e2e-dialog"));
  await app.waitFor("text:Top secret UI message");

  // Sending in encrypted room posts rc.v2.aes-sha2 ciphertext without plaintext leakage
  await app.type("id:composer", "Encrypted reply 42");
  await app.press("id:send");
  await app.waitUntil(() => sentPayloads.length === 1);
  expect(sentPayloads[0].t).toBe("e2e");
  expect((sentPayloads[0].content as { algorithm?: string }).algorithm).toBe("rc.v2.aes-sha2");
  expect(JSON.stringify(sentPayloads[0])).not.toContain("Encrypted reply 42");
  await app.waitFor("text:Encrypted reply 42");

  app.onPick(() => [
    { name: "confidential.png", type: "image/png", data: new Uint8Array(70000).fill(97) },
  ]);
  await app.press("id:attach");
  await app.waitFor("id:clear-attachment");
  await app.type("id:attachment-caption", "image description");
  await app.type("id:composer", "attachment caption");
  await app.press("id:send");
  await app.waitFor("id:sealed-protected");
  expect(app.texts()).toContain("attachment caption");
  expect(app.texts()).toContain("image description");
  expect(app.shows("id:sealed-preview-protected")).toBe(true);
  const posted = JSON.parse(receipt);
  expect(posted.t).toBe("e2e");
  expect(posted.msg).toBe("");
  expect(posted.fileContent.algorithm).toBe("rc.v2.aes-sha2");
  const network = JSON.stringify(app.requests().filter((r) => r.url.includes("rooms.media")));
  for (const text of [
    "confidential.png",
    "image description",
    "attachment caption",
    "aaaaaaaaaaaa",
  ]) {
    expect(network).not.toContain(text);
    expect(JSON.stringify(app.storage())).not.toContain(text);
  }

  // Locking E2EE in Security tab wipes memory keys and restores locked banner
  await app.press("id:account");
  await app.press("id:profile");
  await app.waitFor("id:settings");
  await app.press("id:settings-security");
  await app.waitFor("id:security-e2e-lock");
  await app.press("id:security-e2e-lock");
  await app.press("id:settings-close");
  await app.waitFor("id:e2e-open-dialog");
  expect(app.shows("id:sealed-protected")).toBe(false);
  expect(app.texts().join(" ")).not.toContain("confidential.png");
});

test("routes known deep links directly and prompts confirmation for unknown hosts", async () => {
  const app = await signedIn();
  await app.waitFor("text:Welcome");

  // Known workspace deep link switches room immediately
  await app.openWithUrl("rocketchat://room?host=chat.example.org/tenant&rid=two");
  await app.waitUntil(() => app.shows("id:e2e-open-dialog") || app.texts().includes("Secret"));

  // Unknown host deep link requires explicit confirmation before opening Sign-In
  await app.openWithUrl("rocketchat://room?host=team.example.net&rid=r99");
  await app.waitFor("id:deeplink-confirm");
  await app.press("id:deeplink-allow");
  await app.waitFor("id:server");
  expect(app.value("id:server")).toBe("https://team.example.net");
});

test("supports room files, mentions, discussions, meeting history, room settings and hide room", async () => {
  const notifCalls: Record<string, unknown>[] = [];
  const roomSaveCalls: Record<string, unknown>[] = [];
  const hiddenRooms: string[] = [];
  const attachmentURL = "https://chat.example.org/tenant/file-upload/f1/arch.pdf";
  const savePath = fixtureFile("archive.pdf");
  let attempts = 0;
  const roomsList: Record<string, unknown>[] = [
    { _id: "one", t: "c", name: "Lobby", topic: "Old topic" },
    { _id: "two", t: "c", name: "Backup" },
  ];
  const subsList: Record<string, unknown>[] = [
    { rid: "one", roles: ["owner"] },
    { rid: "two", roles: ["owner"] },
  ];
  const app = await desktop({
    modules: {
      "nsh/desktop": {
        "FileDialog.saveFile": ({ fileName }: SaveFileOptions) => {
          expect(fileName).toBe("arch.pdf");
          return savePath;
        },
      },
    },
    network: {
      ...routes,
      [v1 + "rooms.get"]: () => ({ body: { update: roomsList } }),
      [v1 + "subscriptions.get"]: () => ({ body: { update: subsList } }),
      [v1 + "channels.files?*"]: {
        body: {
          files: [
            {
              _id: "f1",
              name: "arch.pdf",
              type: "application/pdf",
              size: 4096,
              url: "/file-upload/f1/arch.pdf",
            },
          ],
          total: 1,
        },
      },
      [attachmentURL]: () =>
        ++attempts === 1
          ? { status: 500, body: "download failed" }
          : { headers: { "content-type": "application/pdf" }, body: "%PDF-1.4\n" },
      [v1 + "chat.getMentionedMessages?*"]: {
        body: {
          messages: [{ _id: "a", rid: "one", msg: "Ping @sample", ts: 100, u: user }],
          total: 1,
        },
      },
      [v1 + "rooms.getDiscussions?*"]: {
        body: { discussions: [{ _id: "disc0", fname: "Existing topic", msgs: 3 }], total: 1 },
      },
      ["POST " + v1 + "rooms.createDiscussion"]: () => {
        const disc = { _id: "disc1", prid: "one", t: "p", name: "disc1", fname: "API Design" };
        roomsList.push(disc);
        subsList.push({ rid: "disc1", roles: ["owner"] });
        return { body: { discussion: disc } };
      },
      [v1 + "video-conference.list?*"]: {
        body: {
          data: [
            {
              _id: "call-1",
              providerName: "Jitsi",
              url: "https://meet.example.org/call-1",
              createdAt: 100,
            },
          ],
        },
      },
      ["POST " + v1 + "rooms.saveNotification"]: (req) => {
        notifCalls.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "rooms.saveRoomSettings"]: (req) => {
        roomSaveCalls.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "channels.close"]: (req) => {
        hiddenRooms.push(JSON.parse(req.body!).roomId);
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  // Files panel (inside room More menu)
  await app.press("id:room-more");
  await app.press("id:room-files");
  await app.waitFor("id:files-panel");
  await app.waitFor("text:arch.pdf");

  const fileDownload = (status: DownloadItem["status"]) =>
    (JSON.parse(app.storage()["downloadsHistory:v1"] ?? "[]") as DownloadItem[]).find(
      (item) => item.name === "arch.pdf" && item.status === status,
    );
  try {
    await app.press("id:files-panel >> text:" + zh.file.download);
    await app.waitUntil(() => !!fileDownload("failed"));
    await app.press("id:files-close");
    await app.press("id:transfer-summary");
    await app.press(
      "id:download-row-" + fileDownload("failed")!.id + " >> text:" + zh.file.retry,
    );
    await app.waitUntil(() => !!fileDownload("completed"));
    expect(attempts).toBe(2);
    expect(await readFile(savePath, "utf8")).toBe("%PDF-1.4\n");
    await app.press("id:downloads-close");
  } finally {
    await unlink(savePath).catch(() => {});
  }

  // Mentions panel (promoted directly onto header toolbar)
  await app.press("id:room-mentions");
  await app.waitFor("id:mentions-panel");
  await app.waitFor("text:Ping @sample");
  await app.press("id:mentions-close");

  // Meeting history displays server records without auto-launching external conference URLs.
  await app.press("id:room-videoconf");
  await app.waitFor("id:videoconf-panel >> text:Jitsi");
  expect(app.texts()).toContain(zh.call.title);
  expect(app.shows("id:videoconf-new")).toBe(true);
  expect(app.texts()).not.toContain("https://meet.example.org/call-1");
  expect(app.openedUrls()).toHaveLength(0);
  expect(
    app
      .requests()
      .filter((req) => req.url.includes("video-conference."))
      .map((req) => req.url),
  ).toEqual([v1 + "video-conference.list?roomId=one&count=20"]);
  await app.press("id:call-close");

  // Room Settings & Notifications (inside room More menu)
  await app.press("id:room-more");
  await app.press("id:room-settings");
  await app.waitFor("id:room-settings-panel");
  await app.press("id:room-mute-toggle");
  await app.press("id:room-notif-save");
  await app.waitUntil(() => notifCalls.length === 1);
  await app.clear("id:room-edit-topic");
  await app.type("id:room-edit-topic", "Sprint 12");
  await app.press("id:room-edit-save");
  await app.waitUntil(() => roomSaveCalls.length === 1);
  expect(roomSaveCalls[0]).toMatchObject({ rid: "one", roomTopic: "Sprint 12" });
  await app.press("id:room-settings-close");

  // Discussions panel (promoted directly onto header toolbar) -> create discussion -> switch back
  await app.press("id:room-discussions");
  await app.waitFor("id:discussions-panel");
  await app.waitFor("text:Existing topic");
  await app.type("id:discussion-name", "API Design");
  await app.press("id:discussion-create");
  await app.waitFor("id:discussion-parent-bar");
  await app.press("id:discussion-back-parent");
  await app.waitUntil(() => !app.shows("id:discussion-parent-bar"));

  // Hide room (still inside Room Info drawer)
  await app.press("id:info");
  await app.press("id:room-hide");
  await app.waitUntil(() => hiddenRooms.includes("one"));
});

test("supports directory, create team, unread filter, slash commands and custom emojis", async () => {
  const teamPayloads: Record<string, unknown>[] = [];
  const commandRuns: Record<string, unknown>[] = [];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "two", t: "c", name: "Quiet" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { rid: "one", unread: 2, alert: true },
            { rid: "two", unread: 0, alert: false },
          ],
        },
      },
      [v1 + "directory?*"]: (req) => {
        const type = new URL(req.url).searchParams.get("type") ?? "channels";
        if (type === "users") {
          return {
            body: { result: [{ _id: "u2", username: "alice", name: "Alice" }], total: 1 },
          };
        }
        if (type === "teams") {
          return { body: { result: [{ _id: "t1", name: "Core", roomId: "rt1" }], total: 1 } };
        }
        return {
          body: { result: [{ _id: "c9", name: "design", topic: "UI specs" }], total: 1 },
        };
      },
      ["POST " + v1 + "teams.create"]: (req) => {
        teamPayloads.push(JSON.parse(req.body!));
        return { body: { team: { _id: "team-1", roomId: "team-room-1" } } };
      },
      [v1 + "commands.list?*"]: {
        body: {
          commands: [{ command: "topic", description: "Set room topic", params: "[topic]" }],
        },
      },
      ["POST " + v1 + "commands.run"]: (req) => {
        commandRuns.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      [v1 + "emoji-custom.list"]: {
        body: {
          emojis: {
            update: [{ _id: "e1", name: "rocket_nsh", aliases: ["rnsh"], extension: "png" }],
          },
        },
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");

  // No standalone "Unread only" bar above sidebar; unread grouping lives in Display menu
  expect(app.shows("id:filter-unread")).toBe(false);
  expect(app.shows("id:room-two")).toBe(true);
  await app.press("id:sidebar-display");
  await app.waitFor("id:sidebar-display-menu");
  await app.press("id:sidebar-group-unread");
  expect(app.storage().sidebarGroupUnread).toBe("1");
  await app.press("id:sidebar-group-unread");
  expect(app.storage().sidebarGroupUnread).toBe("0");
  await app.keyboard.press("Escape");

  // Directory dialog browses channels, users, teams
  await app.press("id:directory");
  await app.waitFor("id:directory-dialog");
  await app.waitFor("text:design");
  await app.press("id:dir-tab-users");
  await app.waitFor("text:Alice");
  await app.press("id:dir-tab-teams");
  await app.waitFor("text:Core");
  await app.press("id:dir-close");

  // Create Team tab inside room modal (via Create new menu)
  await app.press("id:new-room");
  await app.press("id:create-new-team");
  await app.waitFor("id:room-dialog");
  await app.type("id:team-name", "Platform");
  await app.press("id:team-private");
  await app.press("id:create-team");
  await app.waitUntil(() => teamPayloads.length === 1);
  expect(teamPayloads[0]).toMatchObject({ name: "Platform", type: 1 });

  // Slash command autocomplete + execution via commands.run
  await app.type("id:composer", "/top");
  await app.waitFor("id:suggestion-topic");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => !app.shows("id:composer-suggestions"));
  await app.type("id:composer", "New sprint");
  await app.press("id:send");
  await app.waitUntil(() => commandRuns.length === 1);
  expect(commandRuns[0]).toMatchObject({
    command: "topic",
    roomId: "one",
    params: "New sprint",
  });

  // Custom emoji picker search & insert
  await app.press("id:emoji");
  await app.waitFor("id:emoji-search");
  await app.type("id:emoji-search", "rnsh");
  await app.waitFor("id:emoji-item-rocket_nsh");
  await app.press("id:emoji-item-rocket_nsh");
  expect(app.value("id:composer")).toContain(":rocket_nsh:");
});

test("browses the full emoji grid, searches Chinese names and remembers skin tone and recents", async () => {
  const app = await signedIn();
  await app.setViewport(620, 475);
  await app.press("id:emoji");
  await app.waitFor("id:emoji-grid");
  expect(app.layout("id:emoji-picker")!.clipped).toBe(false);
  for (const [category, code] of [
    ["flags", "checkered_flag"],
    ["food", "grapes"],
    ["people", "melting_face"],
  ]) {
    await app.press("id:emoji-tab-" + category);
    await app.waitFor("id:emoji-item-" + code);
    expect(app.layout("id:emoji-item-" + code)!.clipped).toBe(false);
  }
  await app.type("id:emoji-search", "熊猫");
  await app.waitFor("id:emoji-item-panda_face");
  await app.hover("id:emoji-item-panda_face");
  await app.waitFor("id:emoji-preview");
  expect(app.texts()).toContain(":panda_face:");
  await app.press("id:emoji-item-panda_face");
  expect(app.value("id:composer")).toBe("🐼");
  await app.press("id:emoji");
  await app.waitFor("id:emoji-skin-tone");
  await app.press("id:emoji-skin-tone");
  await app.press("id:emoji-tone-3");
  await app.type("id:emoji-search", "thumbsup");
  await app.press("id:emoji-item-thumbsup");
  expect(app.value("id:composer")).toContain("👍🏽");
  await app.waitUntil(
    () =>
      app.storage()["emojiTone:v1"] === "3" &&
      String(app.storage()["recentEmojis:v1"]).includes("thumbsup_tone3"),
  );
  const restored = await desktop({
    network: routes,
    storage: app.storage(),
    width: 620,
    height: 475,
  });
  await restored.waitFor("id:composer");
  await restored.press("id:emoji");
  await restored.waitFor("id:emoji-grid");
  expect(restored.texts()).toContain("✋🏽");
  await restored.press("id:emoji-tab-recent");
  await restored.waitFor("id:emoji-item-thumbsup_tone3");
  await restored.keyboard.press("Escape");
  await restored.waitUntil(() => !restored.shows("id:emoji-picker"));
  expect(restored.window("main").state()?.visible).toBe(true);
});

test("opens markdown document viewer, downloads manager, diagnostics and update checker", async () => {
  const docPath = "/file-upload/md1/notes.md";
  const docUrl = "https://chat.example.org/tenant" + docPath;
  const app = await desktop({
    network: {
      ...routes,
      "https://chat.example.org/tenant/api/info": {
        body: { version: "9.1.0", minimumClientVersions: { desktop: "4.0.0" } },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "md-msg",
              rid: "one",
              ts: 100,
              u: user,
              file: { _id: "md1", name: "notes.md", type: "text/markdown", size: 64 },
              attachments: [{ type: "file", title: "notes.md", title_link: docPath }],
            },
          ],
        },
      },
      [docUrl]: {
        headers: { "content-type": "text/markdown" },
        body: "# Release Plan\n\n- Native viewer works",
      },
      "https://api.github.com/repos/ywenhao/rocket-chat-nsh/releases?*": {
        body: [
          {
            tag_name: "v9.9.9",
            html_url: "https://github.com/ywenhao/rocket-chat-nsh/releases/tag/v9.9.9",
            body: "## Highlights\n- Faster sync",
            draft: false,
            prerelease: false,
          },
        ],
      },
    },
  });
  await login(app);
  await app.waitFor("id:file-preview-doc");

  // Markdown Document Viewer opens natively and toggles raw source
  await app.press("id:file-preview-doc");
  await app.waitFor("id:document-viewer");
  expect(app.windowIds()).toEqual(["main", "document"]);
  await app.press("id:doc-toggle-source");
  await app.waitFor("id:doc-raw");
  expect(app.texts().some((s) => s.includes("# Release Plan"))).toBe(true);
  await app.press("id:doc-close");

  // Preferences search, density, font scale, Downloads & Diagnostics dialogs
  await preferences(app);
  await app.press("id:density-compact");
  await app.press("id:font-scale-1_1");
  await app.type("id:settings-search", "诊断");
  await app.waitFor("id:settings-diagnostics");
  await app.press("id:settings-downloads");
  await app.waitFor("id:downloads-dialog");
  await app.press("id:downloads-close");

  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.waitFor("id:diagnostics-dialog");
  await app.press("id:diag-tab-server");
  await app.waitFor("text:chat.example.org");
  await app.press("id:diag-tab-about");
  await app.press("id:update-check");
  await app.waitFor("id:update-download");
  expect(app.texts().some((s) => s.includes("9.9.9"))).toBe(true);
  await app.press("id:update-skip");
  await app.waitUntil(() => !app.shows("id:update-download"));
  await app.press("id:diag-close");
});

test("downloads a stable NSH update, preserves drafts and retries an install failure", async () => {
  const checks: unknown[] = [];
  let downloads = 0;
  let installs = 0;
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.11.0", packages: false },
        checkForUpdate: (options: unknown) => {
          checks.push(options);
          return {
            version: "9.9.9",
            notes: "New stable release",
            url: "https://github.com/ywenhao/rocket-chat-nsh/releases/tag/v9.9.9",
            canInstall: true,
            shell: false,
          };
        },
        downloadUpdate: () => {
          downloads++;
          if (downloads === 1) {
            throw new Error("offline");
          }
        },
        installAndRestart: () => {
          installs++;
          if (installs === 1) {
            throw new Error("application is locked");
          }
        },
      },
    },
  });
  await app.type("id:composer", "Unsent draft before updating");
  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.press("id:diag-tab-about");
  expect(app.texts().some((text) => text.includes("NSH 0.11.0"))).toBe(true);
  await app.press("id:update-check");
  await app.waitFor("text:New stable release");
  expect(checks).toEqual([{ locale: "zh-CN" }]);
  expect(app.requests().some((request) => request.url.includes("api.github.com"))).toBe(false);
  await app.press("id:update-download");
  await app.waitFor("text:" + zh.update.downloadFailed);
  expect(app.shows("id:update-install")).toBe(false);
  await app.press("id:update-download");
  await app.waitFor("id:update-install");
  expect(installs).toBe(0);
  await app.press("id:update-install");
  await app.waitFor("text:" + zh.update.installFailed);
  expect(JSON.stringify(app.storage())).toContain("Unsent draft before updating");
  await app.press("id:update-install");
  await app.waitUntil(() => installs === 2);
  expect(downloads).toBe(2);
});

test("keeps prerelease checks and older releases available as manual downloads", async () => {
  let nativeChecks = 0;
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.11.0", packages: false },
        checkForUpdate: () => {
          nativeChecks++;
          throw new Error("Manifest not found");
        },
      },
    },
    network: {
      ...routes,
      "https://api.github.com/repos/ywenhao/rocket-chat-nsh/releases?*": {
        body: [
          { tag_name: "v9.9.9", prerelease: false },
          { tag_name: "v9.10.0-beta.1", prerelease: true },
        ],
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.press("id:diag-tab-about");
  await app.press("id:update-check");
  await app.waitFor("text:" + zh.update.openRelease);
  expect(app.texts()).toContain(zh.update.available.replace("%{version}", "9.9.9"));
  await app.press("id:update-channel-pre");
  await app.press("id:update-check");
  await app.waitFor("text:" + zh.update.available.replace("%{version}", "9.10.0-beta.1"));
  expect(nativeChecks).toBe(1);
  expect(app.texts()).toContain(zh.update.openRelease);
});

test("supports sign-in register/forgot/legal docs, security sessions/PATs/email2FA and admin console", async () => {
  const registered: Record<string, unknown>[] = [];
  const forgotEmails: string[] = [];
  let enabledEmail2fa = false;
  const adminMe = { ...user, roles: ["user", "admin", "livechat-agent"] };
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "Layout_Terms_of_Service", value: "Workspace Terms of Service Content" },
          ],
        },
      },
      ["POST " + v1 + "users.register"]: (req) => {
        registered.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "users.forgotPassword"]: (req) => {
        forgotEmails.push(JSON.parse(req.body!).email);
        return { body: { success: true } };
      },
      [v1 + "me"]: { body: adminMe },
      [v1 + "sessions/list?*"]: {
        body: {
          sessions: [
            { _id: "s1", sessionId: "s1", device: { name: "Linux Desktop" }, ip: "127.0.0.1" },
          ],
        },
      },
      [v1 + "users.getPersonalAccessTokens"]: {
        body: {
          tokens: [
            { name: "ci-bot", createdAt: "2026-12-17T00:00:00Z", lastTokenPart: "abcd" },
          ],
        },
      },
      ["POST " + v1 + "users.generatePersonalAccessToken"]: {
        body: { token: "pat_generated_secret_1234" },
      },
      ["POST " + v1 + "users.2fa.enableEmail"]: () => {
        enabledEmail2fa = true;
        return { body: { success: true } };
      },
      [v1 + "statistics?*"]: {
        body: {
          version: "9.1.0",
          totalUsers: 12,
          onlineUsers: 4,
          totalRooms: 8,
          totalMessages: 320,
        },
      },
      [v1 + "livechat/inquiries.queuedForUser?*"]: {
        body: {
          inquiries: [{ _id: "inq1", rid: "lr1", name: "Visitor One", status: "queued" }],
        },
      },
    },
  });

  // Sign-In: check server metadata -> legal doc, forgot password, and register
  await app.type("id:server", "https://chat.example.org/tenant/");
  await app.press("id:open-register");
  await app.waitFor("id:legal-terms");
  await app.press("id:legal-terms");
  await app.waitFor("id:legal-dialog");
  await app.waitFor("text:Workspace Terms of Service Content");
  await app.keyboard.press("Escape");
  await app.press("text:" + zh.login.back);
  expect(app.shows("id:legal-terms")).toBe(false);

  await app.press("id:open-forgot");
  await app.type("id:forgot-email", "user@example.org");
  await app.press("id:forgot-submit");
  await app.waitUntil(() => forgotEmails.includes("user@example.org"));

  await app.press("id:open-register");
  await app.type("id:register-name", "New User");
  await app.type("id:register-email", "new@example.org");
  await app.type("id:username", "newuser");
  await app.type("id:password", "StrongPass123!");
  await app.press("id:register-submit");
  await app.waitUntil(() => registered.length === 1);
  expect(registered[0]).toMatchObject({ username: "newuser", email: "new@example.org" });

  // Sign in as admin + livechat-agent -> Security sessions, PATs, Email 2FA
  await app.clear("id:username");
  await app.clear("id:password");
  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
  await app.waitFor("text:Welcome");

  await app.press("id:account");
  await app.press("id:profile");
  await app.waitFor("id:settings");
  await app.press("id:settings-security");
  await app.press("id:security-email2fa-on");
  await app.waitUntil(() => enabledEmail2fa);
  await app.press("id:security-load-sessions");
  await app.waitUntil(() => app.texts().some((s) => s.includes("Linux Desktop")));
  await app.press("id:security-load-pats");
  await app.waitUntil(() => app.texts().some((s) => s.includes("ci-bot")));
  await app.type("id:pat-name-input", "release-token");
  await app.press("id:pat-create");
  await app.waitUntil(() => app.texts().some((s) => s.includes("pat_generated_secret_1234")));

  // Admin & Omnichannel console is visible for admin/livechat-agent
  await app.press("id:settings-preferences");
  await app.waitFor("id:settings-admin");
  await app.press("id:settings-admin");
  await app.waitFor("id:admin-dialog");
  await app.waitFor("text:Rocket.Chat 9.1.0");
  await app.press("id:admin-tab-omnichannel");
  await app.waitFor("text:Visitor One");
  await app.press("id:admin-close");
});

test("queues failed outgoing sends for lossless retry and supports report, read receipts and reply-in-DM", async () => {
  let sendAttempts = 0;
  const sentIds: string[] = [];
  const reports: Record<string, unknown>[] = [];
  const createdDms: string[] = [];
  const bob = { _id: "u-bob", username: "bob", name: "Bob" };

  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [{ _id: "m1", rid: "one", msg: "Hello from Bob", ts: 100, u: bob }],
        },
      },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        sendAttempts++;
        const { message } = JSON.parse(req.body!);
        sentIds.push(message._id);
        if (sendAttempts === 1) {
          return { error: "network" };
        }
        return { body: { message: { ...message, ts: 200, u: user } } };
      },
      ["POST " + v1 + "chat.reportMessage"]: (req) => {
        reports.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      [v1 + "chat.getMessageReadReceipts?*"]: {
        body: {
          receipts: [
            { _id: "r1", ts: 150, user: { _id: "u-bob", username: "bob", name: "Bob" } },
          ],
        },
      },
      ["POST " + v1 + "im.create"]: (req) => {
        createdDms.push(JSON.parse(req.body!).username);
        return { body: { room: { _id: "dm-bob", rid: "dm-bob" } } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Hello from Bob");

  // Network failure queues outgoing message -> Retry uses exact same client _id without duplicating
  await app.type("id:composer", "Retry me reliably");
  await app.press("id:send");
  await app.waitFor("id:outbox-banner");
  expect(sentIds).toHaveLength(1);
  await app.press("id:queue-retry-" + sentIds[0]);
  await app.waitUntil(() => !app.shows("id:outbox-banner"));
  expect(sentIds).toEqual([sentIds[0], sentIds[0]]);
  await app.waitFor("text:Retry me reliably");

  // Report message
  await app.hover("id:message-m1");
  await app.press("id:message-more");
  await app.press("id:report-msg");
  await app.waitFor("id:report-dialog");
  await app.type("id:report-reason", "Spam content");
  await app.press("id:report-submit");
  await app.waitUntil(() => reports.length === 1);
  expect(reports[0]).toEqual({ messageId: "m1", description: "Spam content" });

  // Read receipts dialog
  await app.hover("id:message-m1");
  await app.press("id:message-more");
  await app.press("id:read-receipts");
  await app.waitFor("id:receipts-dialog");
  await app.waitFor("text:Bob");
  await app.press("id:receipts-close");

  // Reply in DM opens DM with Bob
  await app.hover("id:message-m1");
  await app.press("id:message-more");
  await app.press("id:reply-dm");
  await app.waitUntil(() => createdDms.includes("bob"));
});

test("dismisses stacked overlays LIFO on Escape and blocks unsafe E2EE uploads and slash commands", async () => {
  const {
    generateUserKeyPair,
    encryptPrivateKeyJwk,
    generateRoomSessionKey,
    wrapRoomKeyForPublicKey,
  } = await import("../src/e2e");
  const pair = await generateUserKeyPair();
  const passphrase = "ALPHA-BRAVO-CHARL-DELTA-ECHO2-FOXTR";
  const storedPriv = await encryptPrivateKeyJwk(user._id, pair.privateJwk, passphrase);
  const roomKey = await generateRoomSessionKey();
  const wrappedRoomKey = await wrapRoomKeyForPublicKey(
    JSON.stringify(pair.publicJwk),
    roomKey.keyId,
    roomKey.jwkString,
  );
  let uploadCalls = 0;
  let slashCalls = 0;

  const app = await desktop({
    network: {
      ...routes,
      [v1 + "e2e.fetchMyKeys"]: {
        body: {
          public_key: JSON.stringify(pair.publicJwk),
          private_key: JSON.stringify(storedPriv),
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            {
              _id: "s-enc",
              rid: "enc1",
              t: "p",
              name: "vault",
              E2EKey: wrappedRoomKey,
              unread: 0,
            },
          ],
        },
      },
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "enc1", t: "p", name: "vault", encrypted: true, e2eKeyId: roomKey.keyId },
          ],
        },
      },
      [v1 + "groups.history?*"]: { body: { messages: [] } },
      ["POST " + v1 + "rooms.media/*"]: () => {
        uploadCalls++;
        return { body: { file: { _id: "f1" } } };
      },
      ["POST " + v1 + "commands.run"]: () => {
        slashCalls++;
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("id:e2e-open-dialog");

  // Unlock E2EE room via Settings -> Security -> E2E dialog, and verify Escape closes E2E dialog BEFORE Settings
  await preferences(app);
  await app.press("id:settings-security");
  await app.press("id:security-e2e-unlock");
  await app.waitFor("id:e2e-dialog");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:e2e-dialog"));
  expect(app.shows("id:settings")).toBe(true);
  expect(app.window("main").state()?.visible).toBe(true);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:settings"));
  expect(app.window("main").state()?.visible).toBe(true);

  // Unlock from banner and verify E2EE room blocks attachments, clipboard image paste and slash commands
  await app.press("id:e2e-open-dialog");
  await app.waitFor("id:e2e-dialog");
  await app.type("id:e2e-passphrase", passphrase);
  await app.press("id:e2e-submit");
  await app.waitUntil(() => !app.shows("id:e2e-dialog"));

  expect(app.enabled("id:attach")).toBe(false);
  const tmpFile = fixtureFile("e2e.png");
  await writeFile(tmpFile, Buffer.from(png, "base64"));
  try {
    await app.paste("id:composer", { files: [tmpFile] });
    expect(app.shows("id:clear-attachment")).toBe(false);
    expect(uploadCalls).toBe(0);
  } finally {
    await unlink(tmpFile).catch(() => {});
  }
  await app.type("id:composer", "/shrug");
  await app.press("id:send");
  expect(slashCalls).toBe(0);

  // Escape closes inline Find bar without hiding main window
  await app.keyboard.press("mod+f");
  await app.waitFor("id:find-input");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:find-input"));
  expect(app.window("main").state()?.visible).toBe(true);
});

test("keeps long team titles and topics on one line and opens the team information drawer", async () => {
  const name = "非常长的 Rocket.Chat 团队名称".repeat(6);
  const handbook = "https://docs.example.org/handbook";
  const prototype = "http://share.intranet/团队文件夹/产品设计/YCPrediction/原型设计/";
  const wiki = "http://wiki.example.org/display/WEB3/web3";
  const gitlab = "https://gitlab.intranet/web3?from=项目#讨论";
  const topic =
    "项目 Wiki: " + wiki + "，项目 GitLab：" + gitlab + "。\n" + "团队完整话题。".repeat(20);
  const hidden: unknown[] = [];
  const left: unknown[] = [];
  let teamListed = true;
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "rooms.get"]: () => ({
        body: {
          update: [
            ...(teamListed
              ? [
                  {
                    _id: "one",
                    name: "team-long",
                    fname: name,
                    t: "p",
                    topic,
                    description: "[团队手册](" + handbook + ")",
                    announcement: "原型地址：" + prototype + "。",
                    teamId: "team-1",
                    teamMain: true,
                    avatarETag: "logo",
                  },
                ]
              : []),
            { _id: "two", name: "Lobby", t: "c" },
          ],
        },
      }),
      [v1 + "subscriptions.get"]: () => ({
        body: { update: [...(teamListed ? [{ rid: "one" }] : []), { rid: "two" }] },
      }),
      "https://chat.example.org/tenant/avatar/room/one?*": {
        headers: { "content-type": "image/png" },
        body: Buffer.from(png, "base64"),
      },
      [v1 + "teams.listRooms?*"]: {
        body: { rooms: [{ _id: "planning", name: "planning", t: "c" }] },
      },
      ["POST " + v1 + "groups.close"]: (req) => {
        hidden.push(JSON.parse(req.body!));
        return { status: 403, body: { errorType: "error-not-allowed" } };
      },
      ["POST " + v1 + "teams.leave"]: (req) => {
        left.push(JSON.parse(req.body!));
        teamListed = false;
        return { body: { success: true } };
      },
    },
  });
  const verifyHeader = () => {
    const frame = app.layout("id:room-header")!;
    const title = app.layout("id:room-header-name")!;
    const summary = app.layout("id:room-header-topic")!;
    const more = app.layout("id:room-more")!;
    expect(frame.height).toBe(47);
    expect(title.height).toBeLessThan(27);
    expect(summary.height).toBeGreaterThan(0);
    expect(summary.height).toBeLessThan(27);
    expect(summary.width).toBeGreaterThan(25);
    expect(more.x).toBeGreaterThan(summary.x);
    expect(more.y + more.height).toBeLessThan(frame.y + frame.height);
  };
  verifyHeader();
  await app.setViewport(620, 475);
  verifyHeader();
  const compactHeader = app.layout("id:room-header")!;
  await app.press("id:room-header-identity");
  await app.waitFor("id:team-info-panel");
  expect(app.shows("id:room-info-panel")).toBe(false);
  expect(app.layout("id:team-info-panel")!.y).toBe(app.layout("id:room-header")!.y + 47);
  expect(app.layout("id:team-info-panel")!.clipped).toBe(false);
  expect(app.layout("id:room-header")!.width).toBe(compactHeader.width);
  await app.waitFor("id:team-info-avatar >> id:avatar-image");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:team-info-panel"));
  expect(app.window("main").state()?.visible).toBe(true);

  await app.setViewport(1170, 780);
  await app.press("id:info");
  await app.waitFor("id:team-info-announcement");
  const topicField = app.layout("id:team-info-topic")!;
  expect(topicField.height).toBeGreaterThan(27);
  await app.setColorScheme("light");
  expect(app.openedUrls()).toHaveLength(0);
  for (const [field, label] of [
    ["description", "团队手册"],
    ["announcement", prototype],
    ["topic", wiki],
    ["topic", gitlab],
  ]) {
    const link = "id:team-info-" + field + " >> text:" + label;
    expect(app.spanStyle(link)).toMatchObject({ color: "#115ad1ff", underline: true });
    await app.press(link);
  }
  expect(app.openedUrls()).toEqual([handbook, prototype, wiki, gitlab]);
  await app.scroll("id:team-info-scroll", 350);
  await app.press("id:team-info-view-channels");
  await app.waitFor("id:team-room-planning");
  expect(app.shows("id:team-info-panel")).toBe(false);
  await app.press("id:team-channels-close");

  await app.press("id:info");
  await app.waitFor("id:team-info-hide");
  await app.press("id:team-info-hide");
  await app.waitUntil(() => hidden.length === 1);
  expect(hidden).toEqual([{ roomId: "one" }]);
  expect(app.shows("id:team-info-panel")).toBe(true);
  await app.waitUntil(() => app.enabled("id:team-info-leave"));
  await app.press("id:team-info-leave");
  await app.waitFor("id:team-info-confirm-leave");
  expect(left).toHaveLength(0);
  await app.press("id:team-info-cancel");
  await app.press("id:team-info-leave");
  await app.press("id:team-info-confirm-leave");
  await app.waitUntil(() => !app.shows("id:room-one"));
  expect(left).toEqual([{ teamId: "team-1" }]);
  expect(app.shows("id:team-info-panel")).toBe(false);
});

test("supports room invite links, 2-step history prune, room delete, auto-translate and team channels", async () => {
  let inviteCalls = 0;
  let cleanCalls: Record<string, unknown>[] = [];
  let deletedRids: string[] = [];
  let autoTranslateCalls: Record<string, unknown>[] = [];
  let translateCalls = 0;
  let teamRooms = [
    { _id: "ch-a", name: "alpha", t: "c", isDefault: true },
    { _id: "ch-b", name: "beta", t: "p", isDefault: false },
  ];

  const app = await desktop({
    network: {
      ...routes,
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { _id: "s1", rid: "one", t: "c", name: "design", unread: 0, roles: ["owner"] },
          ],
        },
      },
      [v1 + "rooms.get"]: {
        body: {
          update: [{ _id: "one", t: "c", name: "design", teamId: "team-1", teamMain: true }],
        },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "m-hi",
              rid: "one",
              msg: "Bonjour",
              ts: 100,
              u: { _id: "u2", username: "bob", name: "Bob" },
            },
          ],
        },
      },
      ["POST " + v1 + "findOrCreateInvite"]: () => {
        inviteCalls++;
        return { body: { _id: "inv1", url: "https://chat.example.org/invite/inv1" } };
      },
      ["POST " + v1 + "autotranslate.saveSettings"]: (req) => {
        autoTranslateCalls.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "autotranslate.translateMessage"]: () => {
        translateCalls++;
        return {
          body: {
            message: {
              _id: "m-hi",
              rid: "one",
              msg: "Bonjour",
              translations: { en: "Hello" },
              ts: 100,
              u: { _id: "u2", username: "bob", name: "Bob" },
            },
          },
        };
      },
      ["POST " + v1 + "rooms.cleanHistory"]: (req) => {
        cleanCalls.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "channels.delete"]: (req) => {
        deletedRids.push(JSON.parse(req.body!).roomId);
        return { body: { success: true } };
      },
      [v1 + "teams.listRooms?*"]: () => ({ body: { rooms: teamRooms } }),
      ["POST " + v1 + "teams.removeRoom"]: (req) => {
        const rid = JSON.parse(req.body!).roomId;
        teamRooms = teamRooms.filter((r) => r._id !== rid);
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Bonjour");

  // Translate a single message inline
  await app.hover("id:message-m-hi");
  await app.press("id:message-more");
  await app.press("id:translate-msg");
  await app.waitUntil(() => translateCalls === 1);
  await app.waitFor("text:Hello");

  // Open Team Channels panel directly from header toolbar (official Rocket.Chat layout)
  await app.press("id:room-team-channels");
  await app.waitFor("id:team-channels-panel");
  await app.waitFor("id:team-room-ch-a");
  await app.waitFor("id:team-room-ch-b");
  await app.press("id:team-channels-close");

  // Room Settings from room More menu: invite link + boolean autoTranslate + invalid date guard + 2-step prune + room delete
  await app.press("id:room-more");
  await app.press("id:room-settings");
  await app.waitFor("id:room-invite-create");
  await app.press("id:room-invite-create");
  await app.waitUntil(() => inviteCalls === 1);
  await app.waitFor("id:room-invite-url");
  expect(app.texts().some((s) => s.includes("https://chat.example.org/invite/inv1"))).toBe(
    true,
  );

  await app.press("id:room-autotranslate-toggle");
  await app.clear("id:room-autotranslate-lang");
  await app.type("id:room-autotranslate-lang", "fr");
  await app.press("id:room-autotranslate-save");
  await app.waitUntil(() => autoTranslateCalls.length === 2);
  expect(autoTranslateCalls[0]).toMatchObject({
    roomId: "one",
    field: "autoTranslate",
    value: true,
  });
  expect(autoTranslateCalls[1]).toMatchObject({
    roomId: "one",
    field: "autoTranslateLanguage",
    value: "fr",
  });

  // Invalid date range must NOT arm confirmation or call cleanHistory
  await app.type("id:room-prune-oldest", "2025-12-31");
  await app.type("id:room-prune-latest", "2025-01-01");
  await app.press("id:room-prune-submit");
  expect(app.shows("id:room-prune-confirm")).toBe(false);
  expect(cleanCalls).toHaveLength(0);

  // Valid range requires explicit 2-step confirmation
  await app.clear("id:room-prune-oldest");
  await app.type("id:room-prune-oldest", "2025-01-01");
  await app.clear("id:room-prune-latest");
  await app.type("id:room-prune-latest", "2025-12-31");
  await app.press("id:room-prune-submit");
  await app.waitFor("id:room-prune-confirm");
  expect(cleanCalls).toHaveLength(0);
  await app.press("id:room-prune-confirm");
  await app.waitUntil(() => cleanCalls.length === 1);
  await app.waitFor("id:room-prune-done");

  // Permanent room deletion with confirmation
  await app.press("id:room-delete");
  await app.waitFor("id:room-delete-confirm");
  await app.press("id:room-delete-confirm");
  await app.waitUntil(() => deletedRids.includes("one"));
});

test("supports Find Prev/Next, Jump-to-Date, Back-to-Latest, channel preview and offline sign-in", async () => {
  const historyUrls: string[] = [];
  let joinedPublic = false;

  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { _id: "m1", rid: "one", msg: "needle one", ts: 100, u: user },
            { _id: "m2", rid: "one", msg: "other text", ts: 200, u: user },
            { _id: "m3", rid: "one", msg: "needle two", ts: 300, u: user },
          ],
        },
      },
      [v1 + "channels.history?*"]: (req) => {
        historyUrls.push(req.url);
        if (req.url.includes("roomId=pub-1")) {
          return {
            body: {
              messages: [
                { _id: "pm1", rid: "pub-1", msg: "Preview message here", ts: 500, u: user },
              ],
            },
          };
        }
        return {
          body: {
            messages: [
              { _id: "old-1", rid: "one", msg: "Historic archive message", ts: 50, u: user },
            ],
          },
        };
      },
      [v1 + "directory?*"]: {
        body: {
          result: [{ _id: "pub-1", name: "announcements", t: "c", topic: "News" }],
        },
      },
      ["POST " + v1 + "channels.join"]: () => {
        joinedPublic = true;
        return { body: { channel: { _id: "pub-1", name: "announcements", t: "c" } } };
      },
    },
  });

  // Offline sign-in notice appears when network is down
  await app.setNetworkState({ kind: "none" });
  await app.waitFor("id:offline-login-banner");
  await app.setNetworkState({ kind: "wifi" });
  await app.waitUntil(() => !app.shows("id:offline-login-banner"));

  await login(app);
  await app.waitFor("text:needle one");

  // Find Prev/Next navigation
  await app.keyboard.press("mod+f");
  await app.type("id:find-input", "needle");
  await app.waitFor("id:find-cursor");
  expect(app.texts().some((s) => s.includes("1/2"))).toBe(true);
  await app.press("id:find-next");
  expect(app.texts().some((s) => s.includes("2/2"))).toBe(true);
  await app.press("id:find-prev");
  expect(app.texts().some((s) => s.includes("1/2"))).toBe(true);

  // Jump-to-Date + Back-to-Latest
  await app.type("id:find-date", "2024-06-15");
  await app.submit("id:find-date");
  await app.waitFor("id:jump-latest");
  expect(historyUrls.some((u) => u.includes("latest=2024-06-16"))).toBe(true);
  await app.press("id:jump-latest");
  await app.waitUntil(() => !app.shows("id:jump-latest"));

  // Public channel preview before joining (via Create new -> Browse channels)
  await app.press("id:new-room");
  await app.press("id:create-new-browse");
  await app.waitFor("id:preview-pub-1");
  await app.press("id:preview-pub-1");
  await app.waitFor("id:channel-preview-box");
  await app.waitUntil(() => app.texts().some((s) => s.includes("Preview message here")));
  expect(joinedPublic).toBe(false);
  await app.press("id:preview-join-now");
  await app.waitUntil(() => joinedPublic);
});

test("supports Admin invites/moderation/omnichannel, server prefs refresh and narrow-window layout without clipping", async () => {
  const returned: Record<string, unknown>[] = [];
  const closed: Record<string, unknown>[] = [];
  const savedPrefs: Record<string, unknown>[] = [];
  let meCalls = 0;

  const app = await desktop({
    width: 620,
    height: 475,
    network: {
      ...routes,
      [v1 + "me"]: () => {
        meCalls++;
        return {
          body: {
            ...user,
            roles: ["admin", "livechat-agent"],
            settings: { preferences: { autoImageLoad: true, collapseMediaByDefault: false } },
          },
        };
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [{ _id: "s-lc", rid: "lc-1", t: "l", name: "Visitor", unread: 0 }],
        },
      },
      [v1 + "rooms.get"]: {
        body: {
          update: [{ _id: "lc-1", t: "l", name: "Visitor" }],
        },
      },
      [v1 + "rooms.history?*"]: { body: { messages: [] } },
      [v1 + "statistics"]: {
        body: { version: "9.1.0", totalUsers: 5, totalRooms: 3, totalMessages: 42 },
      },
      [v1 + "listInvites"]: {
        body: [{ _id: "inv-a", rid: "one", uses: 1, maxUses: 10 }],
      },
      [v1 + "moderation.reportsByUsers?*"]: {
        body: {
          reports: [
            {
              userId: "u9",
              username: "spammer",
              name: "Spammer",
              count: 2,
              message: "Bad msg",
            },
          ],
        },
      },
      [v1 + "livechat/inquiries.queuedForUser?*"]: {
        body: {
          inquiries: [
            { _id: "inq-1", rid: "lc-1", name: "Visitor One", message: "Help please" },
          ],
        },
      },
      ["POST " + v1 + "livechat/inquiries.returnAsInquiry"]: (req) => {
        returned.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "livechat/room.closeByUser"]: (req) => {
        closed.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      [v1 + "users.getPreferences"]: {
        body: { preferences: { autoImageLoad: true, collapseMediaByDefault: false } },
      },
      ["POST " + v1 + "users.setPreferences"]: (req) => {
        savedPrefs.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
    },
  });
  await login(app);

  // Server preferences sync triggers users.setPreferences AND refreshes profile (v1/me)
  await preferences(app);
  const meBefore = meCalls;
  await app.press("id:server-prefs-load");
  await app.waitFor("id:server-prefs-save");
  await app.press("id:server-pref-collapse");
  await app.press("id:server-prefs-save");
  await app.waitUntil(() => savedPrefs.length === 1 && meCalls > meBefore);
  expect(savedPrefs[0]).toMatchObject({ data: { collapseMediaByDefault: true } });

  // Open Admin Console at narrow 620x475 and check zero tab clipping + Invites/Moderation/Omnichannel endpoints
  await app.press("id:settings-admin");
  await app.waitFor("id:admin-dialog");
  for (const tabId of [
    "id:admin-tab-overview",
    "id:admin-tab-users",
    "id:admin-tab-rooms",
    "id:admin-tab-settings",
    "id:admin-tab-invites",
    "id:admin-tab-moderation",
    "id:admin-tab-omnichannel",
  ]) {
    const box = app.layout(tabId);
    expect(box).toBeTruthy();
    expect(box!.clipped).toBe(false);
  }
  await app.press("id:admin-tab-invites");
  await app.waitUntil(() => app.texts().some((s) => s.includes("inv-a")));
  await app.press("id:admin-tab-moderation");
  await app.waitUntil(() => app.texts().some((s) => s.includes("@spammer")));
  await app.press("id:admin-tab-omnichannel");
  await app.waitFor("id:return-inquiry-inq-1");
  await app.press("id:return-inquiry-inq-1");
  await app.waitUntil(() => returned.length === 1);
  expect(returned[0]).toEqual({ roomId: "lc-1" });

  await app.type("id:livechat-close-comment", "Resolved");
  await app.press("id:livechat-close-go");
  await app.waitUntil(() => closed.length === 1);
  expect(closed[0]).toMatchObject({ rid: "lc-1", comment: "Resolved" });
  await app.press("id:admin-close");
});

test("renders custom team/channel room icons, full Unicode emoji reactions, inline reaction add button and More menu follow action", async () => {
  const pngBytes = Buffer.from(png, "base64");
  const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#00a86b"/></svg>`;
  const followed: string[] = [];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: { settings: [{ _id: "Site_Name", value: "智云视界" }] },
      },
      [v1 + "permissions.listAll"]: {
        body: {
          update: [{ _id: "clean-channel-history", roles: ["admin", "owner", "moderator"] }],
          remove: [],
          success: true,
        },
      },
      [v1 + "rooms.get"]: {
        body: {
          update: [
            {
              _id: "team-web3",
              t: "p",
              name: "web3",
              teamId: "t-web3",
              teamMain: true,
              avatarETag: "et-png",
            },
            { _id: "ch-cloud", t: "c", name: "cloud", teamId: "t-web3", avatarETag: "et-svg" },
            { _id: "ch-plain", t: "c", name: "plain" },
            { _id: "dm-alice", t: "d", name: "alice" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { rid: "team-web3", name: "web3", teamMain: true, roles: ["moderator"] },
            { rid: "ch-cloud", name: "cloud" },
            { rid: "ch-plain", name: "plain" },
            { rid: "dm-alice", t: "d", name: "alice", fname: "Alice" },
          ],
        },
      },
      "https://chat.example.org/tenant/avatar/room/team-web3?*": {
        headers: { "content-type": "image/png" },
        body: pngBytes,
      },
      "https://chat.example.org/tenant/avatar/room/ch-cloud?*": {
        headers: {
          "content-type": "image/svg+xml",
          "last-modified": "Wed, 17 Dec 2026 06:00:00 GMT",
        },
        body: svgIcon,
      },
      "https://chat.example.org/tenant/avatar/room/ch-plain?*": {
        headers: {
          "content-type": "image/svg+xml",
          "last-modified": "Thu, 01 Jan 2015 00:00:00 GMT",
        },
        body: svgIcon,
      },
      [v1 + "rooms.roles?*"]: {
        body: {
          roles: [
            {
              u: { _id: "u-zl", username: "zhanglong", name: "张茂" },
              roles: ["moderator", "leader", "owner"],
            },
          ],
        },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "m-react",
              rid: "team-web3",
              msg: "@all Upgrade notice :palms_up_together:",
              ts: 100,
              u: { _id: "u-zl", username: "zhanglong", name: "张茂" },
              reactions: {
                ":palms_up_together:": {
                  usernames: ["sample", "tyb", "hsh", "zyb"],
                  names: ["sample", "唐元彬", "何诗海", "赵义博"],
                },
              },
            },
          ],
        },
      },
      ["POST " + v1 + "chat.followMessage"]: (req) => {
        followed.push(JSON.parse(req.body!).mid);
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("id:reaction-m-react-palms_up_together");

  // Workspace tab prefers Site_Name over domain, and sidebar omits legacy unread-only bar
  expect(app.texts()).toContain("智云视界");
  expect(app.shows("id:filter-unread")).toBe(false);

  // Room icon mapping uses top-right lock variants for private teams and private channels
  const { roomIcon } = await import("../src/Navigation");
  expect(
    roomIcon({
      id: "t-priv",
      name: "web3",
      section: "teams",
      topic: "",
      announcement: "",
      private: true,
      encrypted: false,
      readonly: false,
      favorite: false,
      unread: 0,
      alert: false,
      roles: [],
      exportable: true,
    }),
  ).toBe("teamLock");
  expect(
    roomIcon({
      id: "t-pub",
      name: "pub-team",
      section: "teams",
      topic: "",
      announcement: "",
      private: false,
      encrypted: false,
      readonly: false,
      favorite: false,
      unread: 0,
      alert: false,
      roles: [],
      exportable: true,
    }),
  ).toBe("team");
  expect(
    roomIcon({
      id: "c-priv",
      name: "fe",
      section: "channels",
      topic: "",
      announcement: "",
      private: true,
      encrypted: false,
      readonly: false,
      favorite: false,
      unread: 0,
      alert: false,
      roles: [],
      exportable: true,
    }),
  ).toBe("hashLock");
  expect(
    roomIcon({
      id: "c-pub",
      name: "general",
      section: "channels",
      topic: "",
      announcement: "",
      private: false,
      encrypted: false,
      readonly: false,
      favorite: false,
      unread: 0,
      alert: false,
      roles: [],
      exportable: true,
    }),
  ).toBe("hash");

  // Full Unicode shortcode rendered in both reaction pill and message body, with inline add-reaction button
  expect(app.texts()).toContain("🤲");
  expect(app.texts()).toContain("4");
  expect(app.shows("id:reaction-add-m-react")).toBe(true);

  // Message header shows display name, @username, and room role badge ("Moderator +2") + inline @all mention
  expect(app.texts()).toContain("张茂");
  expect(app.texts()).toContain("@zhanglong");
  await app.waitFor("id:room-roles-m-react");
  expect(app.texts()).toContain("Moderator +2");
  expect(app.shows("id:mention-user-all >> text:@all")).toBe(true);
  await app.hover("id:mention-user-all");
  await app.waitFor("text:" + zh.mention.allTooltip);

  // Room avatars fetched for teams & channels on authenticated origin
  await app.waitUntil(
    () =>
      app
        .requests()
        .some((r) => r.url.includes("/avatar/room/team-web3?size=160&etag=et-png")) &&
      app.requests().some((r) => r.url.includes("/avatar/room/ch-cloud?size=160&etag=et-svg")),
  );
  // Fallback initial for ch-plain stays visible (fallback SVG ignored), while custom icons render images
  expect(app.shows("id:avatar-image")).toBe(true);

  // Compact hover toolbar + follow action inside More menu
  await app.hover("id:message-m-react");
  expect(app.shows("id:react-open")).toBe(true);
  expect(app.shows("id:quote")).toBe(true);
  expect(app.shows("id:reply-thread")).toBe(true);
  expect(app.shows("id:forward")).toBe(true);
  expect(app.shows("id:message-more")).toBe(true);
  expect(app.shows("id:follow-msg")).toBe(false);
  await app.press("id:message-more");
  await app.waitFor("id:message-more-menu");
  await app.press("id:follow-msg");
  await app.waitUntil(() => followed.includes("m-react"));

  // Official Rocket.Chat team room header toolbar: featured video + 6 normal icons + grouped More menu
  expect(app.shows("id:room-videoconf")).toBe(true);
  expect(app.shows("id:info")).toBe(true);
  expect(app.shows("id:room-threads")).toBe(true);
  expect(app.shows("id:room-team-channels")).toBe(true);
  expect(app.shows("id:room-discussions")).toBe(true);
  expect(app.shows("id:find")).toBe(true);
  expect(app.shows("id:room-mentions")).toBe(true);
  expect(app.shows("id:room-members")).toBe(false);
  expect(app.shows("id:room-more")).toBe(true);
  await app.press("id:room-more");
  await app.waitFor("id:room-more-menu");
  expect(app.shows("id:room-members")).toBe(true);
  expect(app.shows("id:room-files")).toBe(true);
  expect(app.shows("id:room-pinned")).toBe(true);
  expect(app.shows("id:room-starred")).toBe(true);
  expect(app.shows("id:room-settings")).toBe(true);
  expect(app.shows("id:room-prune-action")).toBe(true);
  await app.keyboard.press("Escape");

  // Channel header toolbar (even when channel belongs to a team): no # team-channels, members promoted to slot #6, no prune without permission
  await app.press("id:room-ch-cloud");
  await app.waitUntil(
    () => app.shows("id:room-members") && !app.shows("id:room-team-channels"),
  );
  expect(app.shows("id:room-videoconf")).toBe(true);
  expect(app.shows("id:info")).toBe(true);
  expect(app.shows("id:room-threads")).toBe(true);
  expect(app.shows("id:room-discussions")).toBe(true);
  expect(app.shows("id:find")).toBe(true);
  expect(app.shows("id:room-mentions")).toBe(true);
  expect(app.shows("id:room-members")).toBe(true);
  expect(app.shows("id:room-files")).toBe(false);
  await app.press("id:room-more");
  await app.waitFor("id:room-more-menu");
  expect(app.shows("id:room-files")).toBe(true);
  expect(app.shows("id:room-pinned")).toBe(true);
  expect(app.shows("id:room-starred")).toBe(true);
  expect(app.shows("id:room-settings")).toBe(true);
  expect(app.shows("id:room-prune-action")).toBe(false);
  await app.keyboard.press("Escape");

  // 1-on-1 DM header toolbar: user info + threads + discussions + search + files + pinned; More menu only starred + notifications
  await app.press("id:room-dm-alice");
  await app.waitUntil(() => app.shows("id:room-files") && app.shows("id:room-pinned"));
  expect(app.shows("id:room-videoconf")).toBe(true);
  expect(app.shows("id:info")).toBe(true);
  expect(app.shows("id:room-threads")).toBe(true);
  expect(app.shows("id:room-discussions")).toBe(true);
  expect(app.shows("id:find")).toBe(true);
  expect(app.shows("id:room-files")).toBe(true);
  expect(app.shows("id:room-pinned")).toBe(true);
  expect(app.shows("id:room-team-channels")).toBe(false);
  expect(app.shows("id:room-mentions")).toBe(false);
  expect(app.shows("id:room-members")).toBe(false);
  expect(app.shows("id:room-starred")).toBe(false);
  await app.press("id:room-more");
  await app.waitFor("id:room-more-menu");
  expect(app.shows("id:room-starred")).toBe(true);
  expect(app.shows("id:room-settings")).toBe(true);
  expect(app.shows("id:room-prune-action")).toBe(false);
  await app.keyboard.press("Escape");

  // Switch back to team-web3 for navbar checks
  await app.press("id:room-team-web3");
  await app.waitFor("id:reaction-m-react-palms_up_together");

  // Left navbar: Home, Directory, Display (View/Sort/Group), Create new (without Marketplace)
  expect(app.shows("id:nav-home")).toBe(true);
  expect(app.shows("id:directory")).toBe(true);
  expect(app.shows("id:sidebar-display")).toBe(true);
  expect(app.shows("id:new-room")).toBe(true);
  await app.press("id:nav-home");
  await app.waitFor("id:home-view");
  await app.press("id:home-room-team-web3");
  await app.waitUntil(() => !app.shows("id:home-view"));

  await app.press("id:sidebar-display");
  await app.waitFor("id:sidebar-display-menu");
  await app.press("id:sidebar-view-condensed");
  await app.press("id:sidebar-sort-alphabetical");
  await app.press("id:sidebar-hide-avatars");
  expect(app.storage().sidebarViewMode).toBe("condensed");
  expect(app.storage().sidebarSortBy).toBe("alphabetical");
  expect(app.storage().sidebarHideAvatars).toBe("1");
  // Reset display toggles cleanly so subsequent tests stay on default medium + visible avatars
  await app.press("id:sidebar-view-medium");
  await app.press("id:sidebar-sort-activity");
  await app.press("id:sidebar-hide-avatars");
  await app.keyboard.press("Escape");
});

test("supports live DM presence, Spotlight search, URL/rich/discussion cards, thread filters and user local time", async () => {
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            {
              _id: "one",
              t: "c",
              name: "Lobby",
              topic: "Wiki https://wiki.example.org",
              announcement: "Notice https://share.example.org",
            },
            { _id: "dm-alice", t: "d", name: "alice", uids: [user._id, "u-alice"] },
            { _id: user._id + "u-bob", t: "d", name: "bob" },
            { _id: "dm-carol", t: "d", name: "carol", uids: [user._id, "u-carol"] },
            { _id: "disc-1", t: "p", name: "api-talk", prid: "one" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { rid: "one", name: "Lobby", unread: 0 },
            { rid: "dm-alice", t: "d", name: "alice", fname: "Alice", unread: 0 },
            { rid: user._id + "u-bob", t: "d", name: "bob", fname: "Bob", unread: 0 },
            { rid: "dm-carol", t: "d", name: "carol", fname: "Carol", unread: 0 },
            { rid: "disc-1", t: "p", name: "api-talk", prid: "one", unread: 0 },
          ],
        },
      },
      [v1 + "users.presence?*"]: {
        body: {
          users: [
            {
              _id: "u-alice",
              username: "alice",
              status: "online",
              statusText: "Reviewing PRs",
            },
            { _id: "u-bob", username: "bob", status: "away", statusText: "Lunch" },
            { _id: "u-carol", username: "carol", status: "busy", statusText: "In meeting" },
          ],
        },
      },
      [v1 + "spotlight?*"]: {
        body: {
          users: [
            {
              _id: "u-zoe",
              username: "zoe",
              name: "Zoe Lin",
              status: "away",
              statusText: "Lunch",
            },
          ],
          rooms: [{ _id: "ch-ops", name: "ops", fname: "Ops", t: "c", topic: "Infra" }],
        },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "m-card",
              rid: "one",
              msg: "Docs https://docs.example.org",
              ts: Date.now(),
              u: { _id: "u-alice", username: "alice", name: "Alice" },
              drid: "disc-1",
              dcount: 3,
              urls: [
                {
                  url: "https://docs.example.org",
                  parsedUrl: { host: "docs.example.org" },
                  meta: { ogTitle: "Rocket.Chat Docs", ogDescription: "API Reference" },
                },
              ],
              attachments: [
                {
                  color: "#2de0a5",
                  title: "Deploy succeeded",
                  text: "Release v0.3.3 live",
                },
              ],
            },
            {
              _id: "m-tshow",
              rid: "one",
              tmid: "m-card",
              tshow: true,
              msg: "Also broadcast to channel",
              ts: Date.now() + 1000,
              u: { _id: "u-alice", username: "alice", name: "Alice" },
            },
          ],
        },
      },
      [v1 + "chat.getThreadsList?*"]: {
        body: {
          threads: [
            {
              _id: "m-card",
              rid: "one",
              msg: "Docs https://docs.example.org",
              ts: Date.now(),
              tcount: 2,
              tlm: Date.now() + 1000,
              replies: [user._id],
              u: { _id: "u-alice", username: "alice", name: "Alice" },
            },
          ],
        },
      },
      [v1 + "users.info?*"]: {
        body: {
          user: {
            _id: "u-alice",
            username: "alice",
            name: "Alice",
            status: "online",
            statusText: "Reviewing PRs",
            bio: "Staff Engineer",
            roles: ["user"],
            utcOffset: 8,
            emails: [{ address: "alice@example.org" }],
          },
        },
      },
    },
  });
  await login(app);
  await app.waitFor("id:url-preview-m-card");

  // Date divider pill, OpenGraph URL preview, rich bot attachment, discussion card, and tshow thread context
  expect(app.shows("id:date-divider")).toBe(true);
  expect(app.texts()).toContain("Rocket.Chat Docs");
  expect(app.shows("id:rich-attachment-m-card")).toBe(true);
  expect(app.texts()).toContain("Deploy succeeded");
  expect(app.shows("id:discussion-card-m-card")).toBe(true);
  expect(app.shows("id:thread-context-m-tshow")).toBe(true);

  // Live DM peer presence dots (online, away, busy) use repeated ids= params and render reactively
  await app.waitFor("id:room-dm-alice >> id:presence-dot-online");
  await app.waitFor("id:room-" + user._id + "u-bob >> id:presence-dot-away");
  await app.waitFor("id:room-dm-carol >> id:presence-dot-busy");
  const presenceReq = app.requests().find((r) => r.url.includes("users.presence?"));
  expect(presenceReq?.url).toContain("ids=u-alice");
  expect(presenceReq?.url).toContain("ids=u-bob");
  expect(presenceReq?.url).toContain("ids=u-carol");
  expect(presenceReq?.url).not.toContain("%2C");
  expect(presenceReq?.url).not.toContain(",");
  await app.press("id:room-dm-alice");
  await app.waitFor("text:Reviewing PRs");
  const online = " >> id:presence-dot-online";
  const dotSize = { width: 12, height: 12, clipped: false };
  expect(app.layout("id:room-dm-alice" + online)).toMatchObject(dotSize);
  expect(app.layout("id:room-header-identity" + online)).toMatchObject(dotSize);
  await app.press("id:info");
  await app.waitFor("id:room-user-card");
  expect(app.layout("id:room-info-panel" + online)).toMatchObject(dotSize);
  await app.press("id:room-user-card");
  await app.waitFor("id:user-card-localtime");
  expect(app.layout("id:user-card" + online)).toMatchObject(dotSize);
  expect(app.texts()).toContain("alice@example.org");
  expect(app.shows("id:user-card-copy")).toBe(true);
  await app.press("id:user-card-close");

  // Spotlight remote search shows unmatched users & channels
  await app.type("id:search", "zo");
  await app.waitFor("id:spotlight-user-zoe");
  expect(app.layout("id:spotlight-user-zoe >> id:presence-dot-away")).toMatchObject(dotSize);
  expect(app.shows("id:spotlight-room-ch-ops")).toBe(true);
  await app.clear("id:search");

  // Thread panel filter tabs & search
  await app.press("id:room-one");
  await app.press("id:room-threads");
  await app.waitFor("id:threads-filter-following");
  await app.press("id:threads-filter-following");
  await app.waitFor("id:thread-item-m-card");
  await app.press("id:thread-close");
});

test("sidebar shows More unreads / Unread mentions bubbles when unread rooms scroll offscreen and scrolls to them on click", async () => {
  // Pure unit checks for offscreen detection & mention prioritization
  const mkRoom = (id: string, extra: Partial<ReturnType<typeof roomIndex>[number]> = {}) => ({
    id,
    name: id,
    section: "channels" as const,
    topic: "",
    announcement: "",
    private: false,
    encrypted: false,
    readonly: false,
    favorite: false,
    unread: 0,
    ...extra,
  });
  const sampleItems = [
    { room: mkRoom("r1", { unread: 2 }), top: 40, height: 39 },
    { room: mkRoom("r2", { unread: 1, userMentions: 1 }), top: 79, height: 39 },
    { room: mkRoom("r3", { unread: 5, hideUnreadStatus: true }), top: 118, height: 39 },
    { room: mkRoom("r4"), top: 200, height: 39 },
    { room: mkRoom("r5", { unread: 3 }), top: 520, height: 39 },
    { room: mkRoom("r6", { unread: 1, groupMentions: 1 }), top: 559, height: 39 },
  ];
  const offscreen = findSidebarOffscreenUnreads(sampleItems, 180, 300);
  expect(offscreen.previous).toEqual({ roomId: "r2", top: 79, height: 39, mention: true });
  expect(offscreen.next).toEqual({ roomId: "r6", top: 559, height: 39, mention: true });
  const visibleAll = findSidebarOffscreenUnreads(sampleItems, 0, 700);
  expect(visibleAll).toEqual({ previous: null, next: null });

  // End-to-end sidebar scroll test: ch-02 (normal unread) near top, ch-25 (@mention unread) at bottom
  const manyRooms = Array.from({ length: 25 }, (_, i) => {
    const num = String(i + 1).padStart(2, "0");
    return { _id: "ch-" + num, t: "c" as const, name: "channel-" + num };
  });
  const manySubs = manyRooms.map((r, i) => ({
    rid: r._id,
    name: r.name,
    unread: i === 1 ? 3 : i === 24 ? 2 : 0,
    userMentions: i === 24 ? 1 : 0,
    alert: i === 1 || i === 24,
  }));
  const app = await desktop({
    height: 460,
    network: {
      ...routes,
      [v1 + "rooms.get"]: { body: { update: manyRooms } },
      [v1 + "subscriptions.get"]: { body: { update: manySubs } },
      [v1 + "rooms.history?*"]: { body: { messages: [] } },
      ["POST " + v1 + "subscriptions.read"]: { body: { success: true } },
    },
  });
  await login(app);
  await app.waitFor("id:room-ch-01");
  // Initially at top: ch-25 (mention) is offscreen below, ch-02 is visible near top
  await app.waitFor("id:sidebar-unreads-below");
  expect(app.texts()).toContain(zh.nav.unreadMentions);
  expect(app.shows("id:sidebar-unreads-above")).toBe(false);

  // Clicking the bottom bubble scrolls down to ch-25, hiding bottom bubble and showing top bubble for ch-02
  await app.press("id:sidebar-unreads-below");
  await app.waitFor("id:sidebar-unreads-above");
  expect(app.shows("id:sidebar-unreads-below")).toBe(false);
  expect(app.texts()).toContain(zh.nav.moreUnreads);
  expect(app.layout("id:room-ch-25")!.clipped).toBe(false);

  // Clicking the top bubble scrolls back up to ch-02, hiding top bubble and showing bottom bubble again
  await app.press("id:sidebar-unreads-above");
  await app.waitFor("id:sidebar-unreads-below");
  expect(app.shows("id:sidebar-unreads-above")).toBe(false);
  expect(app.layout("id:room-ch-02")!.clipped).toBe(false);
});

test("uses room grants for member reporting, leadership and confirmed ban changes", async () => {
  const submitted: object[] = [];
  const member = { _id: "u2", username: "bob", name: "Bob" };
  let banned = false;
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one", roles: ["owner"] }] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: [
            { _id: "ban-user", roles: ["owner"] },
            { _id: "edit-room", roles: [] },
            { _id: "remove-user", roles: [] },
            { _id: "add-user-to-joined-room", roles: [] },
            { _id: "mute-user", roles: ["owner"] },
            { _id: "set-leader", roles: ["owner"] },
            { _id: "set-moderator", roles: [] },
          ],
        },
      },
      [v1 + "channels.members?*"]: () => ({
        body: { members: banned ? [user] : [user, member], total: banned ? 1 : 2 },
      }),
      [v1 + "rooms.bannedUsers?*"]: () => ({
        body: { bannedUsers: banned ? [member] : [], total: banned ? 1 : 0 },
      }),
      ["POST " + v1 + "moderation.reportUser"]: (req) => {
        submitted.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "channels.addLeader"]: (req) => {
        submitted.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "rooms.banUser"]: (req) => {
        submitted.push(JSON.parse(req.body!));
        banned = true;
        return { body: { success: true } };
      },
      ["POST " + v1 + "rooms.unbanUser"]: (req) => {
        submitted.push(JSON.parse(req.body!));
        banned = false;
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("text:Welcome");
  await app.press("id:room-members");
  await app.waitFor("id:member-self");
  expect(app.shows("id:member-mod-bob")).toBe(false);
  expect(app.shows("id:member-kick-bob")).toBe(false);
  expect(app.shows("id:members-invite-input")).toBe(false);
  expect(app.shows("id:member-mute-bob")).toBe(true);
  await app.press("id:member-leader-bob");
  await app.waitUntil(() => submitted.length === 1 && app.enabled("id:member-report-bob"));
  await app.press("id:member-report-bob");
  await app.type("id:member-report-reason", "  unsolicited  ");
  await app.press("id:member-report-submit");
  await app.waitUntil(() => submitted.length === 2 && app.enabled("id:member-ban-bob"));
  await app.press("id:member-ban-bob");
  expect(banned).toBe(false);
  await app.press("id:member-ban-confirm");
  await app.waitUntil(
    () => banned && !app.shows("id:member-bob") && app.enabled("id:members-banned"),
  );
  await app.press("id:members-banned");
  await app.waitFor("id:member-ban-bob");
  await app.press("id:member-ban-bob");
  await app.press("id:member-ban-confirm");
  await app.waitUntil(() => !banned && !app.shows("id:member-bob"));
  const target = { roomId: "one", userId: "u2" };
  expect(submitted).toEqual([
    target,
    { userId: "u2", description: "unsolicited" },
    target,
    target,
  ]);
});

const enterpriseLicense = {
  body: {
    license: {
      hasValidLicense: true,
      activeModules: ["auditing", "device-management", "livechat-enterprise"],
      tags: [{ name: "Enterprise" }],
    },
  },
};

test("management checks import identity and submits only reviewed rows", async () => {
  let taskId = "i1";
  let started = false;
  const starts: object[] = [];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["operator"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["run-import", "view-import-operations", "manage-cloud"].map((_id) => ({
            _id,
            roles: ["operator"],
          })),
        },
      },
      [v1 + "licenses.info"]: enterpriseLicense,
      [v1 + "cloud.registrationStatus"]: {
        body: {
          registrationStatus: {
            workspaceId: "site-id",
            workspaceRegistered: true,
            token: "private-credential",
          },
        },
      },
      [v1 + "getCurrentImportOperation"]: () => ({
        body: {
          operation: {
            _id: taskId,
            importerKey: "csv",
            status: started ? "importer_done" : "importer_user_selection",
            valid: true,
          },
        },
      }),
      [v1 + "getLatestImportOperations"]: {
        body: [
          {
            _id: "history1",
            importerKey: "csv",
            ts: "2026-05-02T00:00:00Z",
            status: "importer_done",
            count: { completed: 12, total: 12 },
          },
        ],
      },
      [v1 + "importers.list"]: { body: [{ key: "csv", name: "CSV" }] },
      [v1 + "getImportFileData"]: {
        body: {
          users: [
            { user_id: "u1", username: "a", do_import: true },
            { user_id: "u2", username: "b", do_import: true },
          ],
          channels: [{ channel_id: "c1", name: "chat", do_import: true }],
          message_count: 2,
        },
      },
      ["POST " + v1 + "startImport"]: (req) => {
        starts.push(JSON.parse(req.body!));
        started = true;
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await preferences(app);
  await app.press("id:settings-admin");
  await app.waitUntil(() => app.texts().some((t) => t.includes("site-id")));
  expect(app.texts().join(" ")).not.toContain("private-credential");
  expect(app.shows("id:admin-tab-users")).toBe(false);
  expect(app.shows("id:admin-audit")).toBe(false);
  await app.press("id:admin-imports");
  await app.waitFor("id:import-check-users-u2");
  await app.press("id:import-start");
  taskId = "i2";
  await app.press("id:import-confirm");
  await app.waitFor("text:" + zh.error.importChanged);
  expect(starts).toHaveLength(0);
  await app.press("id:import-refresh");
  await app.waitFor("id:import-check-users-u2");
  await app.press("id:import-check-users-u2");
  await app.press("id:import-start");
  await app.press("id:import-confirm");
  await app.waitFor("id:import-kind-csv");
  expect(starts).toEqual([
    {
      input: {
        users: { all: false, list: ["u1"] },
        channels: { all: true },
        contacts: { all: false, list: [] },
      },
    },
  ]);
});

test("management scopes audits, masks private settings and confirms a device revocation", async () => {
  const actions: object[] = [];
  const grants = [
    "view-device-management",
    "logout-device-management",
    "can-audit",
    "can-audit-log",
  ];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["auditor"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: grants.map((_id) => ({ _id, roles: ["auditor"] })) },
      },
      [v1 + "licenses.info"]: enterpriseLicense,
      ["POST " + v1 + "audit.messages"]: (req) => {
        actions.push(JSON.parse(req.body!));
        return {
          body: { messages: [{ _id: "r", rid: "one", u: { username: "bob" }, msg: "Result" }] },
        };
      },
      [v1 + "audit.auditions?*"]: {
        body: {
          auditions: [
            { _id: "au", u: { username: "ann" }, results: 2, fields: { room: "Lobby" } },
            { _id: "other", u: { username: "bob" }, results: 4, fields: { room: "Other" } },
          ],
        },
      },
      [v1 + "audit.settings?*"]: {
        body: {
          events: [
            {
              _id: "e",
              actor: { type: "user", username: "ann" },
              data: [
                { key: "id", value: "SMTP_Password" },
                { key: "current", value: "private-setting" },
              ],
            },
          ],
          total: 1,
        },
      },
      [v1 + "sessions/list.all?*"]: {
        body: {
          sessions: [
            { sessionId: "d1", _user: { username: "bob" }, device: { name: "desktop" } },
            { sessionId: "d2", current: true },
          ],
          total: 2,
        },
      },
      ["POST " + v1 + "sessions/logout"]: (req) => {
        actions.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await preferences(app);
  await app.press("id:settings-admin");
  await app.waitFor("id:admin-audit");
  await app.press("id:admin-audit");
  await app.type("id:audit-user", "@bob");
  await app.type("id:audit-room", "one");
  await app.press("id:audit-go");
  await app.waitFor("text:Result");
  expect(actions[0]).toMatchObject({ rid: "one", type: "c", users: ["bob"] });
  await app.press("id:audit-reset");
  expect(app.shows("text:Result")).toBe(false);
  await app.press("id:admin-auditions");
  await app.type("id:audit-user", "ann");
  await app.press("id:audit-go");
  await app.waitFor("id:audit-expand-au");
  expect(app.shows("id:audit-expand-other")).toBe(false);
  await app.press("id:admin-security");
  await app.press("id:audit-go");
  await app.waitFor("id:audit-expand-e");
  await app.press("id:audit-expand-e");
  expect(app.texts().join(" ")).not.toContain("private-setting");
  expect(app.texts().join(" ")).toContain("••••");
  await app.press("id:admin-devices");
  await app.waitFor("id:device-revoke-d1");
  expect(app.shows("id:device-revoke-d2")).toBe(false);
  await app.press("id:device-revoke-d1");
  expect(actions).toHaveLength(1);
  await app.press("id:device-confirm");
  await app.waitUntil(() => actions.length === 2);
  expect(actions[1]).toEqual({ sessionId: "d1" });
});

test("management limits agent queries, isolates contacts and refreshes held chats", async () => {
  const filters: string[] = [];
  const holds: string[] = [];
  const chat = () => ({
    _id: "lc",
    t: "l",
    fname: "Guest",
    v: { _id: "v9", token: "never-render" },
    servedBy: { username: "agent-1" },
    departmentId: "support",
    onHold: holds.length === 1,
  });
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["livechat-agent"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-l-room", "on-hold-livechat-room"].map((_id) => ({
            _id,
            roles: ["livechat-agent"],
          })),
        },
      },
      [v1 + "licenses.info"]: enterpriseLicense,
      [v1 + "livechat/inquiries.queuedForUser?*"]: { body: { inquiries: [] } },
      [v1 + "livechat/visitors.search?*"]: {
        body: { visitors: [{ _id: "v9", name: "Guest" }], total: 1 },
      },
      [v1 + "livechat/visitors.info?*"]: {
        body: {
          visitor: {
            _id: "v9",
            name: "Guest",
            token: "never-render",
            visitorEmails: [{ address: "public@example.org" }],
            phone: [{ phoneNumber: "123456" }],
          },
        },
      },
      [v1 + "livechat/rooms?*"]: (req) => {
        filters.push(req.url);
        return { body: { rooms: [chat()], total: 1 } };
      },
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "lc" }] } },
      [v1 + "rooms.get"]: () => ({ body: { update: [chat()] } }),
      [v1 + "rooms.history?*"]: { body: { messages: [] } },
      ["POST " + v1 + "livechat/room.onHold"]: (req) => {
        holds.push(JSON.parse(req.body!).roomId);
        return { body: { success: true } };
      },
      ["POST " + v1 + "livechat/room.resumeOnHold"]: (req) => {
        holds.push(JSON.parse(req.body!).roomId);
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await preferences(app);
  await app.press("id:settings-admin");
  await app.waitFor("id:omni-visitors");
  await app.press("id:omni-visitors");
  await app.waitFor("id:visitor-info-v9");
  await app.press("id:visitor-info-v9");
  await app.waitUntil(() => app.texts().some((v) => v.includes("public@example.org")));
  expect(app.texts().join(" ")).not.toContain("never-render");
  await app.press("id:omni-chats");
  expect(app.texts().join(" ")).not.toContain("public@example.org");
  expect(app.shows("id:omni-agent")).toBe(false);
  await app.type("id:omni-department", "support");
  await app.press("id:omni-search");
  await app.waitFor("id:chat-hold-lc");
  await app.press("id:chat-hold-lc");
  await app.waitUntil(() => app.texts().includes(zh.admin.resume));
  await app.press("id:chat-hold-lc");
  await app.waitUntil(() => holds.length === 2 && app.shows("id:chat-open-lc"));
  expect(holds).toEqual(["lc", "lc"]);
  expect(filters.every((url) => new URL(url).searchParams.get("agents[]") === "me")).toBe(true);
  expect(new URL(filters.at(-1)!).searchParams.get("departmentId")).toBe("support");
  await app.press("id:chat-open-lc");
  await app.waitUntil(() => !app.shows("id:admin-dialog"));
});

test("workspace discovery imports only safe addresses, and verifies the short name fallback", async () => {
  expect(
    parseWorkspaceAddresses(
      JSON.stringify({
        First: "http://intra/",
        Bad: "https://n:p@host",
        Second: "https://chat.example/a",
        New: "http://intra",
        Query: "https://other/?token=test",
      }),
    ),
  ).toEqual([
    { title: "New", url: "http://intra" },
    { title: "Second", url: "https://chat.example/a" },
  ]);
  expect(
    parseWorkspaceAddresses(
      JSON.stringify({
        "rocket.chat.hosts": JSON.stringify(["https://old.example/", "file:///secret"]),
      }),
    ),
  ).toEqual([{ title: "old.example", url: "https://old.example" }]);
  expect(shortNameTarget("localhost")).toBe(null);
  expect(shortNameTarget("http://intra")).toBe(null);
  expect(shortNameTarget("marketing/tenant")).toBe("https://marketing.rocket.chat/tenant");
  const app = await desktop({
    network: { "https://marketing/api/info": { status: 404, body: {} } },
  });
  await app.type("id:server", "marketing");
  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
  await app.waitFor("id:destination-confirm");
  expect(app.value("id:password")).toBe("");
  expect(
    app.requests().some((r) => r.url.includes("rocket.chat") || r.url.endsWith("/login")),
  ).toBe(false);
  await app.press("id:destination-confirm");
  expect(app.value("id:server")).toBe("https://marketing.rocket.chat");
});

test("workspace discovery requires confirmation on redirect and rejects old versions before login", async () => {
  const app = await desktop({
    network: {
      ...routes,
      [base + "info"]: {
        status: 302,
        headers: { location: "https://next.example/path/api/info" },
        body: "",
      },
      "https://next.example/path/api/info": { body: { version: "1.9.0" } },
    },
  });
  await login(app);
  await app.waitFor("id:destination-confirm");
  expect(app.requests().some((r) => r.url.endsWith("/login"))).toBe(false);
  await app.press("id:destination-confirm");
  expect(app.value("id:server")).toBe("https://next.example/path");
  await app.type("id:password", "new-secret");
  await app.press("id:connect");
  await app.waitFor("text:" + zh.error.unsupportedSite);
  expect(app.requests().some((r) => r.url.endsWith("/login"))).toBe(false);
});

test("workspace discovery scopes invited registration fields, verification and approval to the server", async () => {
  const submitted: object[] = [];
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "Accounts_RegistrationForm", value: "Secret URL" },
            { _id: "Accounts_ManuallyApproveNewUsers", value: true },
            { _id: "Accounts_EmailVerification", value: true },
            {
              _id: "Accounts_CustomFields",
              value: JSON.stringify({
                id: { required: true, minLength: 2 },
                unit: { type: "select", options: ["HQ", "IT"] },
              }),
            },
          ],
        },
      },
      ["POST " + v1 + "users.register"]: (req) => {
        submitted.push(JSON.parse(req.body!));
        return { body: { user: { active: false } } };
      },
    },
  });
  await app.type("id:server", "https://chat.example.org/tenant");
  await app.press("id:open-register");
  await app.waitFor("id:register-custom-id");
  await app.type("id:register-name", "My Name");
  await app.type("id:register-email", "m@example.org");
  await app.type("id:username", "myname");
  await app.type("id:password", "private");
  await app.type("id:register-invite", "code");
  await app.type("id:register-reason", "internal");
  await app.press("id:register-option-unit-HQ");
  expect(app.enabled("id:register-submit")).toBe(false);
  await app.type("id:register-custom-id", "a2");
  await app.press("id:register-submit");
  await app.waitFor("id:auth-info");
  expect(submitted[0]).toMatchObject({
    secret: "code",
    customFields: { id: "a2", unit: "HQ" },
    reason: "internal",
  });
  expect(app.texts().join(" ")).toContain(zh.login.approve);
  expect(app.texts().join(" ")).toContain(zh.login.verify);
  expect(app.value("id:password")).toBe("");
  expect(JSON.stringify(app.storage())).not.toContain("private");
});

test("workspace discovery blocks rooms until required password and username changes are verified", async () => {
  let requirePasswordChange = true;
  let username = "";
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: () => ({ body: { ...user, username, requirePasswordChange } }),
      ["POST " + v1 + "users.updateOwnBasicInfo"]: (req) => {
        const { data } = JSON.parse(req.body!);
        if (data.newPassword) {
          requirePasswordChange = false;
        }
        if (data.username) {
          username = data.username;
        }
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await app.waitFor("id:setup-password");
  expect(app.requests().some((r) => r.url.endsWith("rooms.get"))).toBe(false);
  await app.type("id:setup-password", "test-change");
  await app.type("id:setup-confirm", "test-change");
  await app.press("id:setup-finish");
  await app.waitFor("id:setup-name");
  await app.type("id:setup-name", "updated");
  await app.press("id:setup-finish");
  await app.waitFor("text:Welcome");
  expect(username).toBe("updated");
  expect(JSON.stringify(app.storage())).not.toContain("test-change");
});

test("transfer handling strips credentials on redirects and renews expired signed links", async () => {
  let probes = 0;
  const oldLink = "https://objects.example.org/blob?sig=old";
  const newLink = "https://objects.example.org/blob?sig=new";
  const path = fixtureFile("signed-download.png");
  const app = await signedIn({
    modules: { "nsh/desktop": { "FileDialog.saveFile": () => path } },
    network: {
      ...routes,
      [v1 + "me"]: {
        body: { ...user, settings: { preferences: { collapseMediaByDefault: true } } },
      },
      [v1 + "rooms.history?*"]: { body: { messages: [photo] } },
      [originalImageAddress]: () => ({
        status: 302,
        headers: { location: ++probes === 1 ? oldLink : newLink },
        body: "",
      }),
      [oldLink]: { status: 403, body: "expired" },
      [newLink]: imageResponse,
    },
  });
  const saved = () =>
    (JSON.parse(app.storage()["downloadsHistory:v1"] ?? "[]") as DownloadItem[]).find(
      (item) => item.status === "completed",
    );
  try {
    await app.waitFor("id:image-download");
    await app.press("id:image-download");
    await app.waitUntil(() => !!saved());
    const requests = app.requests().filter((r) => r.url.includes("objects.example.org"));
    expect(requests.map((r) => r.url)).toEqual([oldLink, newLink]);
    for (const req of requests) {
      expect(
        Object.keys(req.headers)
          .map((k) => k.toLowerCase())
          .filter((k) => ["cookie", "authorization", "x-auth-token", "x-user-id"].includes(k)),
      ).toEqual([]);
    }
    expect(app.storage()["downloadsHistory:v1"]).not.toContain("sig=");
    await app.press("id:transfer-summary");
    await app.waitFor("id:download-row-" + saved()!.id);
  } finally {
    await unlink(path).catch(() => {});
  }
});

test("transfer handling splits oversized exports without losing ranges or counting unknown bytes", async () => {
  const results: ExportPart[] = [];
  const records = ["a", "b", "c", "d"].map((_id, i) =>
    decodeMessage({ _id, rid: "r", ts: i + 1, msg: "x", u: user }),
  );
  await writeExportParts(
    records,
    async (part) => {
      if (part.length > 2 || part.some((m) => m.id === "b")) {
        throw new RequestError(0, "error.exportSize");
      }
      return part.map((m) => m.id).join("");
    },
    (part) => results.push(part),
    new AbortController().signal,
  );
  expect(results).toEqual([
    { from: 1, to: 1, path: "a" },
    { from: 2, to: 2, path: "" },
    { from: 3, to: 4, path: "cd" },
  ]);
  const offered: string[] = [];
  await writeExportParts(
    records,
    async (part) => {
      if (part.length > 2) {
        throw new RequestError(0, "error.exportSize");
      }
      offered.push(part.map((m) => m.id).join(""));
      return null;
    },
    (part) => results.push(part),
    new AbortController().signal,
  );
  expect(offered).toEqual(["ab"]);
  expect(results).toHaveLength(3);
  const dl: DownloadItem = {
    id: "1",
    name: "a",
    status: "downloading",
    workspace: "site",
    time: 1,
  };
  expect(
    transferProgress([
      dl,
      { ...dl, size: 100, received: 50 },
      { ...dl, size: 300, received: 50 },
    ]),
  ).toEqual({ active: 3, percent: 25, unknown: 1 });
});

test("extended console scopes role membership, permission changes, email and custom status updates", async () => {
  const grants = ["access-permissions", "manage-user-status", "send-mail", "ban-user"];
  const actions: Array<Record<string, unknown>> = [];
  let added = false;
  let created = false;
  const app = await desktop({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["manager"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: grants.map((_id) => ({ _id, roles: ["manager"] })) },
      },
      [v1 + "roles.list"]: {
        body: { roles: [{ _id: "owner", name: "Owner", scope: "Subscriptions" }] },
      },
      [v1 + "roles.getUsersInRole?*"]: () => ({
        body: { users: added ? [{ _id: "b", username: "bob" }] : [], total: added ? 1 : 0 },
      }),
      ["POST " + v1 + "roles.addUserToRole"]: (req) => {
        added = true;
        actions.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "roles.removeUserFromRole"]: (req) => {
        added = false;
        actions.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "permissions.addRole"]: (req) => {
        actions.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      ["POST " + v1 + "mailer"]: (req) => {
        actions.push(JSON.parse(req.body!));
        return { body: { success: true } };
      },
      [v1 + "custom-user-status.list?*"]: () => ({
        body: {
          statuses: created ? [{ _id: "busy", name: "Review", statusType: "busy" }] : [],
        },
      }),
      ["POST " + v1 + "custom-user-status.create"]: (req) => {
        actions.push(JSON.parse(req.body!));
        created = true;
        return { body: { success: true } };
      },
    },
  });
  await login(app);
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-roles");
  await app.waitFor("id:role-select-owner");
  await app.press("id:role-select-owner");
  await app.waitUntil(() => app.enabled("id:role-user"));
  await app.type("id:role-user", "bob");
  await app.press("id:role-grant");
  expect(actions.length).toBe(0);
  await app.press("id:role-confirm");
  await app.waitFor("id:role-remove-bob");
  await app.press("id:role-remove-bob");
  await app.press("id:role-confirm");
  await app.waitUntil(() => actions.length === 2 && app.enabled("id:role-permissions"));
  expect(actions[0]).toEqual({ username: "bob", roomId: "one", roleId: "owner" });
  expect(actions[1]).toEqual({ username: "bob", scope: "one", roleId: "owner" });
  await app.press("id:role-permissions");
  await app.press("id:permission-ban-user");
  await app.press("id:role-confirm");
  await app.waitUntil(() => actions.length === 3);
  expect(actions[2]).toEqual({ role: "owner", permissionId: "ban-user" });
  await app.press("id:admin-mailer");
  await app.type("id:mail-from", "admin@example.org");
  await app.type("id:mail-to", "bob, alice");
  await app.type("id:mail-subject", "Welcome");
  await app.type("id:mail-body", "Hello");
  await app.press("id:mail-preview");
  expect(actions.length).toBe(3);
  await app.press("id:mail-send");
  await app.waitUntil(() => actions.length === 4);
  expect(actions[3].body).toContain("[unsubscribe]");
  expect(JSON.parse(String(actions[3].query))).toEqual({ username: { $in: ["bob", "alice"] } });
  await app.press("id:admin-statuses");
  await app.waitUntil(() => app.enabled("id:status-admin-name"));
  await app.type("id:status-admin-name", "Review");
  await app.press("id:status-admin-busy");
  await app.press("id:status-admin-save");
  await app.waitFor("id:status-admin-edit-busy");
  expect(actions[4]).toEqual({ name: "Review", statusType: "busy" });
});

test("extended console maintains quick replies and inserts them in a live chat without sending", async () => {
  const records: object[] = [];
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["agent"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-canned-responses", "save-canned-responses", "view-l-room"].map(
            (_id) => ({
              _id,
              roles: ["agent"],
            }),
          ),
        },
      },
      [v1 + "licenses.info"]: {
        body: {
          license: { hasValidLicense: true, activeModules: ["canned-responses"], tags: [] },
        },
      },
      [v1 + "livechat/inquiries.queuedForUser?*"]: { body: { inquiries: [] } },
      [v1 + "rooms.get"]: { body: { update: [{ _id: "one", t: "l", name: "visitor" }] } },
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "one", t: "l" }] } },
      [v1 + "canned-responses?*"]: () => ({ body: { cannedResponses: records } }),
      ["POST " + v1 + "canned-responses"]: (req) => {
        records.push({ _id: "reply1", ...JSON.parse(req.body!) });
        return { body: { success: true } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-tab-overview");
  await app.waitFor("id:admin-snippets");
  await app.press("id:admin-snippets");
  await app.waitUntil(() => app.enabled("id:snippet-shortcut"));
  await app.type("id:snippet-shortcut", "hello");
  await app.type("id:snippet-text", "Welcome to support");
  await app.press("id:snippet-save");
  await app.waitUntil(() => records.length === 1 && app.enabled("id:snippet-shortcut"));
  expect(records[0]).toMatchObject({ scope: "user", shortcut: "hello" });
  await app.press("id:admin-close");
  await app.type("id:composer", "!he");
  await app.waitFor("id:suggestion-hello");
  await app.press("id:suggestion-hello");
  expect(app.value("id:composer")).toBe("Welcome to support");
  expect(app.requests().some((r) => r.url.endsWith("chat.sendMessage"))).toBe(false);
});

test("extended console navigation persists and startup can retry retained offline sessions", async () => {
  let reachable = false;
  const app = await desktop({
    storage: {
      sessions: JSON.stringify({
        sessions: [
          { base: "https://chat.example.org/tenant", uid: "me", token: "fixture-only" },
        ],
      }),
    },
    network: {
      ...routes,
      [v1 + "me"]: () =>
        reachable ? { body: user } : { status: 503, body: { success: false } },
    },
  });
  await app.waitFor("id:retry-accounts");
  reachable = true;
  await app.press("id:retry-accounts");
  await app.waitFor("text:Welcome");
  const dragWidth = app.layout("id:window-drag")!.width;
  await app.press("id:room-two");
  await app.waitFor("text:" + zh.room.encrypted);
  expect(app.shows("id:workspace-back")).toBe(false);
  expect(app.shows("id:workspace-forward")).toBe(false);
  expect(app.layout("id:window-drag")!.width).toBe(dragWidth);
  await app.press("label:" + zh.nav.previous);
  await app.waitFor("text:Welcome");
  await app.press("label:" + zh.nav.next);
  await app.waitFor("text:" + zh.room.encrypted);
  await app.press("id:room-one");
  await preferences(app);
  await app.press("id:navigation-rail");
  await app.waitFor("id:workspace-rail");
  await app.press("id:navigation-hidden");
  expect(app.shows("id:workspace-list")).toBe(true);
  const second = await desktop({ storage: app.storage(), network: routes });
  await second.waitFor("text:Welcome");
  expect(second.shows("id:tab-sample")).toBe(false);
  expect(second.shows("id:workspace-list")).toBe(true);
});

test("sidebar folders support local sorting, moving rooms, rename and delete without removing rooms", async () => {
  const app = await signedIn();
  await preferences(app);
  await app.type("id:settings-search", "分组");
  await app.type("id:custom-group-name", "Work");
  await app.press("id:custom-group-save");
  await app.type("id:custom-group-name", "Home");
  await app.press("id:custom-group-save");
  await app.drag("id:custom-group-Home", "id:custom-group-Work", { hold: 680 });
  await app.waitUntil(
    () => JSON.parse(app.storage().sessions).sessions[0].groups[0].name === "Home",
  );
  await app.press("id:group-rename-Work");
  await app.clear("id:custom-group-name");
  await app.type("id:custom-group-name", "Project");
  await app.press("id:custom-group-save");
  await app.press("id:settings-close");
  await app.waitFor("id:sidebar-group-Project");
  await app.drag("id:room-one", "id:sidebar-group-Project", { hold: 680 });
  await app.waitUntil(() =>
    JSON.parse(app.storage().sessions).sessions[0].groups[1].roomIds.includes("one"),
  );
  const reboot = await desktop({ storage: app.storage(), network: routes });
  await reboot.waitFor("id:sidebar-group-Project");
  await reboot.press("id:sidebar-group-Project");
  expect(reboot.shows("id:room-one")).toBe(false);
  await preferences(reboot);
  await reboot.type("id:settings-search", "分组");
  await reboot.press("id:group-remove-Project");
  await reboot.press("id:group-confirm-remove");
  await reboot.press("id:settings-close");
  await reboot.waitFor("id:room-one");
  expect(reboot.shows("id:sidebar-group-Project")).toBe(false);
});

test("sidebar folders never include banned or invited memberships and display a safe same-site icon", async () => {
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: {
          update: [
            { _id: "one", t: "c", name: "General" },
            { _id: "bad", t: "p", name: "Banned" },
            { _id: "future", t: "p", name: "Invited" },
          ],
        },
      },
      [v1 + "subscriptions.get"]: {
        body: {
          update: [
            { rid: "one" },
            { rid: "bad", status: "BANNED" },
            { rid: "future", status: "INVITED", inviter: { username: "user" } },
          ],
        },
      },
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "Site_Name", value: "Brand" },
            { _id: "Assets_favicon_32", value: { url: "images/logo/brand.gif" } },
          ],
        },
      },
      ["https://chat.example.org/tenant/images/logo/brand.gif"]: imageResponse,
    },
  });
  await app.waitFor("id:workspace-icon");
  expect(app.shows("id:room-future")).toBe(false);
  expect(app.shows("id:room-bad")).toBe(false);
  const icon = app.requests().find((r) => r.url.endsWith("/brand.gif"));
  expect(JSON.stringify(icon?.headers)).not.toContain("fixture-only");
});

test("sidebar folders guard cross-site invitations and accept direct room names only after membership refresh", async () => {
  let joined = false;
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "directory?*"]: { body: { result: [], total: 0 } },
      [v1 + "rooms.get"]: () => ({
        body: {
          update: [
            { _id: "one", t: "c", name: "Lobby" },
            { _id: "secret", t: "p", name: "Secret" },
          ],
        },
      }),
      [v1 + "subscriptions.get"]: () => ({
        body: { update: joined ? [{ rid: "one" }, { rid: "secret" }] : [{ rid: "one" }] },
      }),
      ["POST " + v1 + "rooms.join"]: (req) => {
        joined = JSON.parse(req.body!).roomName === "Secret";
        return { body: { room: { _id: "secret" } } };
      },
    },
  });
  await app.press("id:new-room");
  await app.press("id:create-new-browse");
  await app.press("id:join-direct");
  await app.type("id:direct-value", "https://chat.example.org/other/invite/abc");
  await app.press("id:direct-join-submit");
  await app.waitFor("text:" + zh.error.invalidInvite);
  expect(app.requests().some((r) => r.url.endsWith("validateInviteToken"))).toBe(false);
  await app.press("id:direct-room");
  await app.type("id:direct-value", "#Secret");
  await app.press("id:direct-join-submit");
  await app.waitFor("id:room-secret");
  expect(joined).toBe(true);
});

test("batch quotes and forwards follow the timeline and retry only failed destinations", async () => {
  const sent: { rid: string; _id: string; msg: string }[] = [];
  const app = await signedIn({
    network: {
      ...routes,
      [v1 + "rooms.get"]: {
        body: { update: ["one", "three", "four"].map((_id) => ({ _id, t: "c", name: _id })) },
      },
      [v1 + "subscriptions.get"]: {
        body: { update: ["one", "three", "four"].map((rid) => ({ rid })) },
      },
      [v1 + "rooms.history?*"]: {
        body: {
          messages: ["a", "b", "c"].map((_id, i) => ({
            _id,
            rid: "one",
            msg: "message " + _id,
            ts: 100 + i,
            u: user,
          })),
        },
      },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const { message } = JSON.parse(req.body!);
        sent.push(message);
        if (message.rid === "four" && sent.filter((m) => m.rid === "four").length === 1) {
          return { status: 403, body: { errorType: "error-not-allowed" } };
        }
        return { body: { message: { ...message, ts: 500, u: user } } };
      },
    },
  });
  const choose = async () => {
    await app.hover("id:message-a");
    await app.hover("id:message-c");
    await app.waitFor("id:forward");
    await app.press("id:forward");
    await app.press("id:forward-choose");
    await app.press("id:forward-message-a");
    await app.press("id:forward-choose");
  };
  const links =
    "[ ](https://chat.example.org/tenant/channel/one?msg=a) [ ](https://chat.example.org/tenant/channel/one?msg=c)";
  await choose();
  await app.press("id:forward-quote");
  await app.type("id:composer", "reply");
  await app.press("id:send");
  await app.waitUntil(() => sent.length === 1 && !app.shows("id:quote-banner"));
  expect(sent[0].msg).toBe(links + " reply");
  await choose();
  await app.press("id:forward-room-three");
  await app.press("id:forward-room-four");
  await app.press("id:forward-submit");
  await app.waitUntil(() => sent.length === 3 && !app.shows("id:forward-room-three"));
  await app.press("id:forward-submit");
  await app.waitUntil(() => !app.shows("id:forward-dialog"));
  expect(sent.map((m) => m.rid)).toEqual(["one", "three", "four", "four"]);
  expect(sent.slice(1).every((m) => m.msg === links)).toBe(true);
  expect(sent[2]._id).toBe(sent[3]._id);
  expect(sent[1]._id).not.toBe(sent[2]._id);
});

// NSH 0.11's headless driver delivers raw View.onKeyDown events only for the
// Linux platform. Exercise raw keys there and the keymap on every host.
async function restoredWorkspaceNavigation(rawKeys: boolean) {
  const sessions = ["a", "b", "c"].map((uid) => ({
    uid,
    username: uid,
    base: "https://chat.example.org/tenant",
    token: "test-" + uid,
    roomId: "one",
  }));
  const fetched: string[] = [];
  const app = await desktop({
    platform: rawKeys ? "linux" : hostPlatform,
    storage: { sessions: JSON.stringify({ sessions, active: sessions[1].base + "|b" }) },
    network: {
      ...routes,
      [v1 + "me"]: (req) => {
        const account = sessions.find((s) => Object.values(req.headers).includes(s.uid))!;
        return { body: { _id: account.uid, username: account.username } };
      },
      [v1 + "rooms.history?*"]: (req) => {
        const id = sessions.find((s) => Object.values(req.headers).includes(s.uid))!.uid;
        fetched.push(id);
        return {
          body: {
            messages: [{ _id: "item" + id, rid: "one", msg: "owner " + id, ts: 100, u: user }],
          },
        };
      },
    },
  });
  await app.waitFor("text:owner b");
  expect(fetched).toEqual(["b"]);
  await app.press("id:tab-b");
  await app.keyboard.press(rawKeys ? "ArrowRight" : "ctrl+tab");
  await app.waitFor("text:owner c");
  await app.keyboard.press(rawKeys ? "Home" : "ctrl+tab");
  await app.waitFor("text:owner a");
  await app.keyboard.press(rawKeys ? "ArrowLeft" : "ctrl+shift+tab");
  await app.waitFor("text:owner c");
  expect(fetched).toEqual(["b", "c", "a"]);
  if (!rawKeys) {
    await app.type("id:composer", "留在 C");
    await app.keyboard.press("ctrl+tab");
    await app.waitFor("text:owner a");
    expect(app.value("id:composer")).toBe("");
    await app.keyboard.press("ctrl+shift+tab");
    await app.waitFor("text:owner c");
    expect(app.value("id:composer")).toBe("留在 C");
    await preferences(app);
    await app.keyboard.press("ctrl+tab");
    await app.keyboard.press("Escape");
    expect(app.value("id:composer")).toBe("留在 C");
  }
  await app.drag("id:tab-c", "id:tab-a", { hold: 650 });
  expect(fetched).toEqual(["b", "c", "a"]);
  await app.press("id:account");
  await app.press("id:logout");
  await app.waitUntil(() => !app.shows("id:tab-c"));
  expect(app.shows("id:tab-b")).toBe(true);
}

test("restored accounts load history on first activation and maintain keyboard workspace navigation", () =>
  restoredWorkspaceNavigation(false));
test("restored accounts navigate focusable tabs with arrows and Home", () =>
  restoredWorkspaceNavigation(true));

test("an upload with a lost receipt is reconciled by file ID without sending a second attachment", async () => {
  let probes = 0;
  let commits = 0;
  const app = await signedIn({
    network: {
      ...routes,
      ["POST " + v1 + "rooms.media/one"]: { body: { file: { _id: "receipt" } } },
      ["POST " + v1 + "rooms.mediaConfirm/one/receipt"]: () => {
        commits++;
        return { error: "offline" };
      },
      [v1 + "rooms.history?*"]: () => {
        if (!commits) {
          return routes[v1 + "rooms.history?*"];
        }
        probes++;
        return {
          body: {
            messages: [
              {
                _id: "uploaded",
                rid: "one",
                file: { _id: probes === 1 ? "unrelated" : "receipt", name: "doc.txt" },
                ts: 200,
                u: user,
              },
            ],
          },
        };
      },
    },
  });
  app.onPick(() => [{ name: "doc.txt", type: "text/plain", data: new Uint8Array([65]) }]);
  await app.press("id:attach");
  await app.type("id:composer", "caption");
  await app.press("id:send");
  await app.waitUntil(() => probes === 1 && app.enabled("id:send"));
  expect(app.shows("id:message-uploaded")).toBe(false);
  await app.clear("id:composer");
  await app.type("id:composer", "keep my changes");
  await app.press("id:send");
  await app.waitFor("id:message-uploaded");
  expect(app.value("id:composer")).toBe("keep my changes");
  expect(commits).toBe(1);
  expect(app.requests().filter((r) => r.url.includes("/rooms.media/"))).toHaveLength(1);
});

test("reopening a rich draft preserves its caret and quote without storing the original body", async () => {
  const app = await signedIn({ clock: {} });
  await app.waitFor("id:message-a");
  await app.hover("id:message-a");
  await app.press("id:quote");
  await app.type("id:composer", "Hi你好🐼!");
  await app.keyboard.press("ArrowLeft");
  await app.wait(500);
  const key = "drafts:v1:" + encodeURIComponent("https://chat.example.org/tenant|me");
  const stored = JSON.parse(app.storage()[key]);
  expect(stored.context.one.quotes).toEqual(["a"]);
  expect(stored.context.one.cursor.anchor).toBeGreaterThan(1);
  expect(app.storage()[key]).not.toContain("Welcome");
  const resumed = await desktop({ clock: {}, storage: app.storage(), network: routes });
  await resumed.waitFor("id:quote-banner");
  await resumed.type("id:composer", "X");
  expect(resumed.value("id:composer")).toBe("Hi你好🐼X!");
  await resumed.press("id:cancel-quote");
  await resumed.wait(450);
  expect(JSON.parse(resumed.storage()[key]).context.one.quotes).toBe(undefined);
});

test("long thread positions restore by reply and pixel independently from the main timeline", async () => {
  const replies = Array.from({ length: 40 }, (_, i) => ({
    _id: "tr" + i,
    tmid: "thread",
    rid: "one",
    ts: 500 + i,
    msg: "Reply number " + i,
    u: user,
  }));
  const params: string[] = [];
  const network: OpenOptions["network"] = {
    ...routes,
    [v1 + "rooms.history?*"]: {
      body: {
        messages: [
          {
            _id: "thread",
            rid: "one",
            ts: 100,
            msg: "Open thread",
            tcount: 40,
            tlm: 600,
            u: user,
          },
        ],
      },
    },
    [v1 + "chat.getThreadMessages?*"]: (req) => {
      params.push(new URL(req.url).searchParams.get("aroundId") ?? "");
      return { body: { messages: replies, total: 40, offset: 0 } };
    },
  };
  const app = await signedIn({ clock: {}, network });
  await app.press("id:thread-summary-thread");
  await app.waitFor("id:thread-reply-tr39");
  await app.wheel("id:thread-scroll", { y: -850 });
  await app.wait(550);
  const session = JSON.parse(app.storage().sessions).sessions[0];
  const pos = session.threadPositions?.["one|thread"];
  expect(!!pos).toBe(true);
  const row = "id:thread-reply-" + pos.messageId;
  const y = app.layout(row)!.y;
  expect(y).toBeGreaterThan(0);
  const resumed = await desktop({ clock: {}, network, storage: app.storage() });
  await resumed.waitFor("id:thread-summary-thread");
  await resumed.press("id:thread-summary-thread");
  await resumed.waitFor(row);
  await resumed.wait(350);
  expect(params).toEqual(["", pos.messageId]);
  expect(Math.abs(resumed.layout(row)!.y - y)).toBeLessThan(3);
});

test("custom emoji aliases render inline and in reactions, and media tools obey server permissions", async () => {
  let removed = false;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["editor"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: [{ _id: "manage-emoji", roles: ["editor"] }] },
      },
      [v1 + "emoji-custom.list"]: () => ({
        body: {
          emojis: {
            update: removed
              ? []
              : [{ _id: "custom1", name: "nshdance", aliases: ["nshjoy"], extension: "gif" }],
          },
        },
      }),
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            {
              _id: "abc",
              rid: "one",
              ts: 300,
              u: user,
              msg: "Hi :nshjoy:",
              reactions: { ":nshdance:": { usernames: ["a"] } },
            },
          ],
        },
      },
      ["https://chat.example.org/tenant/emoji-custom/nshdance.gif"]: imageResponse,
      ["POST " + v1 + "emoji-custom.delete"]: (req) => {
        removed = JSON.parse(req.body!).emojiId === "custom1";
        return { body: { success: true } };
      },
    },
  });
  await app.waitFor("id:inline-emoji-nshjoy");
  expect(app.shows("id:reaction-abc-nshdance")).toBe(true);
  await preferences(app);
  await app.press("id:settings-admin");
  expect(app.shows("id:admin-sound")).toBe(false);
  await app.press("id:admin-emoji");
  await app.waitFor("id:asset-edit-nshdance");
  expect(app.enabled("id:asset-save")).toBe(false);
  await app.press("id:asset-edit-nshdance");
  expect(app.value("id:asset-aliases")).toBe("nshjoy");
  await app.press("id:asset-delete-nshdance");
  expect(removed).toBe(false);
  await app.press("id:asset-confirm");
  await app.waitUntil(() => !app.shows("id:asset-edit-nshdance"));
  expect(removed).toBe(true);
});

test("OAuth configuration validates callbacks and withholds credentials until requested", async () => {
  const received: unknown[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["admin-apps"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: [{ _id: "manage-oauth-apps", roles: ["admin-apps"] }] },
      },
      [v1 + "oauth-apps.list"]: {
        body: {
          oauthApps: [
            {
              _id: "123",
              name: "Internal",
              active: false,
              redirectUri: "http://chat.intra/return",
              clientId: "public",
              clientSecret: "never-list-me",
            },
          ],
        },
      },
      ["POST " + v1 + "oauth-apps.create"]: (req) => {
        received.push(JSON.parse(req.body!));
        return { body: { application: { clientId: "new", clientSecret: "reveal-once" } } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-oauth");
  await app.waitFor("id:oauth-edit-123");
  expect(app.texts().join("")).not.toContain("never-list-me");
  await app.type("id:oauth-name", "New");
  await app.type("id:oauth-callback", "http://user:password@chat.intra");
  expect(app.enabled("id:oauth-save")).toBe(false);
  await app.clear("id:oauth-callback");
  await app.type("id:oauth-callback", "http://chat.intra/callback");
  await app.press("id:oauth-save");
  expect(received).toHaveLength(0);
  await app.press("id:oauth-confirm");
  await app.waitFor("id:oauth-reveal");
  expect(received).toEqual([
    { name: "New", active: false, redirectUri: "http://chat.intra/callback" },
  ]);
  expect(app.texts()).not.toContain("reveal-once");
  await app.press("id:oauth-reveal");
  expect(app.texts()).toContain("reveal-once");
  await app.press("id:oauth-dismiss");
  expect(app.texts()).not.toContain("reveal-once");
  expect(JSON.stringify(app.storage())).not.toContain("reveal-once");
});

test("support transcripts schedule or cancel email for active chats and request licensed PDFs after close", async () => {
  const calls: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["livechat-agent"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: [
            "view-l-room",
            "send-omnichannel-chat-transcript",
            "request-pdf-transcript",
          ].map((_id) => ({ _id, roles: ["livechat-agent"] })),
        },
      },
      [v1 + "licenses.info"]: enterpriseLicense,
      [v1 + "livechat/inquiries.queuedForUser?*"]: { body: { inquiries: [] } },
      [v1 + "livechat/rooms?*"]: (req) => {
        const open = new URL(req.url).searchParams.get("open") === "true";
        return {
          body: {
            rooms: [
              {
                _id: open ? "current" : "old",
                t: "l",
                open,
                fname: "Customer",
                servedBy: { username: "me" },
              },
            ],
            total: 1,
          },
        };
      },
      ["POST " + v1 + "livechat/transcript/current"]: (req) => {
        calls.push(JSON.parse(req.body!).email);
        return { body: { success: true } };
      },
      ["DELETE " + v1 + "livechat/transcript/current"]: () => {
        calls.push("cancel");
        return { body: { success: true } };
      },
      ["POST " + v1 + "omnichannel/old/request-transcript"]: () => {
        calls.push("pdf");
        return { body: { success: true } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:omni-chats");
  await app.waitFor("id:transcript-current");
  await app.press("id:transcript-current");
  await app.type("id:transcript-subject", "Receipt");
  expect(app.enabled("id:transcript-confirm")).toBe(false);
  await app.type("id:transcript-email", "guest@example.test");
  await app.press("id:transcript-confirm");
  await app.waitFor("text:" + zh.admin.transcriptCancel);
  await app.press("id:transcript-current");
  await app.press("id:transcript-confirm");
  await app.waitUntil(() => calls.length === 2);
  await app.press("id:omni-closed");
  await app.waitFor("id:transcript-old");
  expect(app.shows("id:chat-open-old")).toBe(false);
  await app.press("id:transcript-old");
  expect(app.shows("id:transcript-email")).toBe(false);
  await app.press("id:transcript-confirm");
  expect(calls).toEqual(["guest@example.test", "cancel", "pdf"]);
});

test("signing back into a removed workspace ignores the old logout and keeps new account data", async () => {
  let count = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "login"]: () => ({
        body: { data: { userId: "me", authToken: "new-session-" + ++count } },
      }),
      ["POST " + v1 + "logout"]: { delay: 1400, body: { success: true } },
    },
  });
  await app.type("id:composer", "old draft");
  await app.wait(460);
  await app.press("id:account");
  await app.press("id:logout");
  await login(app);
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe("");
  await app.type("id:composer", "only new content");
  await app.wait(1800);
  expect(JSON.stringify(app.storage())).not.toContain("old draft");
  expect(JSON.parse(app.storage().sessions).sessions[0].token).toBe("new-session-2");
  const resumed = await desktop({ clock: {}, storage: app.storage(), network: routes });
  await resumed.waitFor("id:composer");
  expect(resumed.value("id:composer")).toBe("only new content");
});

test("service settings isolate secrets, test only saved endpoints and refuse stale edits", async () => {
  let value = "https://hooks.example.test/service";
  let tests = 0;
  const saves: object[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["manager"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-livechat-manager", "view-livechat-webhooks"].map((_id) => ({
            _id,
            roles: ["manager"],
          })),
        },
      },
      [v1 + "livechat/integrations.settings"]: () => ({
        body: {
          settings: [
            { _id: "Livechat_webhookUrl", value },
            { _id: "Livechat_http_timeout", value: 5000 },
            { _id: "Livechat_secret_token", value: "do-not-display" },
            { _id: "Livechat_webhook_on_close", value: true },
          ],
        },
      }),
      ["POST " + v1 + "omnichannel/integrations"]: (req) => {
        const data = JSON.parse(req.body!);
        saves.push(data);
        value = data.LivechatWebhookUrl;
        return { body: { success: true } };
      },
      ["POST " + v1 + "livechat/webhook.test"]: () => {
        tests++;
        return { body: { success: true } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-service");
  await app.press("id:service-hooks");
  const endpoint = "id:config-Livechat_webhookUrl";
  await app.waitFor(endpoint);
  expect(app.texts().join("")).not.toContain("do-not-display");
  expect(app.shows("id:config-Livechat_secret_token")).toBe(false);
  expect(app.shows("id:service-fields")).toBe(false);
  await app.clear(endpoint);
  await app.type(endpoint, "javascript:invalid");
  expect(app.enabled("id:config-save")).toBe(false);
  await app.clear(endpoint);
  await app.type(endpoint, "http://support.intra/hook");
  expect(app.enabled("id:config-test")).toBe(false);
  await app.press("id:config-save");
  await app.press("id:config-confirm");
  await app.waitUntil(() => app.enabled("id:config-test"));
  expect(saves).toEqual([
    { LivechatWebhookUrl: "http://support.intra/hook", LivechatSecretToken: "" },
  ]);
  await app.press("id:config-test");
  expect(tests).toBe(0);
  await app.press("id:config-confirm");
  await app.waitUntil(() => tests === 1);
  await app.type(endpoint, "/changed");
  await app.type("id:hook-new-token", "replacement-only");
  await app.press("id:config-save");
  await app.press("id:config-confirm");
  await app.waitUntil(() => app.enabled("id:config-test"));
  expect(saves[1]).toEqual({
    LivechatWebhookUrl: "http://support.intra/hook/changed",
    LivechatSecretToken: "replacement-only",
  });
  expect(JSON.stringify(app.storage())).not.toContain("replacement-only");
  await app.type(endpoint, "changed");
  value = "https://changed.example.test";
  await app.press("id:config-save");
  await app.press("id:config-confirm");
  await app.waitFor("text:" + zh.admin.changedSettings);
  expect(saves).toHaveLength(2);
});

test("local reset requires confirmation and is consumed once before loading sessions", async () => {
  const app = await signedIn({ clock: {} });
  await app.type("id:composer", "unpublished");
  await app.wait(500);
  await preferences(app);
  await app.press("id:app-reset");
  expect(app.texts()).toContain(zh.prefs.resetWarning);
  expect(app.storage()["resetOnNextStart:v1"]).toBe(undefined);
  await app.press("id:app-reset-cancel");
  expect(app.storage()["resetOnNextStart:v1"]).toBe(undefined);
  expect(JSON.stringify(app.storage())).toContain("unpublished");
  const reset = await desktop({
    clock: {},
    storage: {
      ...app.storage(),
      "transfer:v1:corrupt": "{",
      "resetOnNextStart:v1": "confirmed",
    },
    network: routes,
  });
  await reset.waitFor("id:server");
  expect(reset.storage().sessions).toBe(undefined);
  expect(JSON.stringify(reset.storage())).not.toContain("unpublished");
  expect(reset.storage()["resetOnNextStart:v1"]).toBe(undefined);
  expect(reset.requests().some((r) => r.url.endsWith("v1/me"))).toBe(false);
  await login(reset);
  await reset.waitFor("id:composer");
  const restarted = await desktop({ clock: {}, network: routes, storage: reset.storage() });
  await restarted.waitFor("text:Welcome");
  expect(restarted.storage().preferencesSchema).toBe("2");
});

test("automatic session recovery is bounded, retains credentials and lets the user resume manually", async () => {
  let attempts = 0;
  let offline = true;
  const app = await desktop({
    clock: {},
    storage: {
      sessions: JSON.stringify({
        sessions: [
          { base: "https://chat.example.org/tenant", uid: "me", token: "remember-this" },
        ],
      }),
    },
    network: {
      ...routes,
      [v1 + "me"]: () => {
        attempts++;
        return offline ? { status: 503, body: { success: false } } : { body: user };
      },
    },
  });
  await app.waitFor("id:retry-accounts");
  expect(app.shows("id:server")).toBe(false);
  await app.wait(3500);
  await app.wait(10500);
  await app.wait(30000);
  expect(attempts).toBe(3);
  expect(app.storage().sessions).toContain("remember-this");
  expect(app.shows("id:restore-logs")).toBe(true);
  offline = false;
  await app.press("id:retry-accounts");
  await app.waitFor("text:Welcome");
  expect(attempts).toBe(4);
});

test("new accounts read effective settings and save only intentional changes, with site preview policy rechecked", async () => {
  const writes: Array<Record<string, unknown>> = [];
  let allow = true;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: {
        body: {
          ...user,
          settings: {
            preferences: {
              autoImageLoad: true,
              collapseMediaByDefault: false,
              featuresPreview: [{ name: "future", value: true }],
            },
          },
        },
      },
      [v1 + "users.getPreferences"]: { status: 400, body: { success: false } },
      [v1 + "settings.public?*"]: () => ({
        body: {
          settings: [
            { _id: "Accounts_AllowFeaturePreview", value: allow },
            {
              _id: "Accounts_Default_User_Preferences_featuresPreview",
              value: '[{"name":"aiSearch","value":true}]',
            },
          ],
        },
      }),
      ["POST " + v1 + "users.setPreferences"]: (req) => {
        writes.push(JSON.parse(req.body!).data);
        return { body: { success: true } };
      },
    },
  });
  await preferences(app);
  await app.press("id:server-prefs-load");
  await app.waitFor("id:preview-aiSearch");
  await app.press("id:server-pref-collapse");
  await app.press("id:server-prefs-save");
  await app.waitFor("id:server-prefs-synced");
  expect(writes[0]).toEqual({ collapseMediaByDefault: true });
  await app.press("id:preview-sidebarRail");
  allow = false;
  await app.press("id:server-prefs-save");
  await app.waitFor("text:" + zh.error.forbidden);
  expect(writes.length).toBe(1);
  allow = true;
  await app.press("id:server-prefs-save");
  await app.waitFor("id:server-prefs-synced");
  const save = writes[1].featuresPreview as { name: string; value: boolean }[];
  expect(save.filter((s) => s.value).map((s) => s.name)).toEqual([
    "aiSearch",
    "sidebarRail",
    "future",
  ]);
});

test("AI options request supported fields, validate weights and handle confirmation challenges without persisting proof", async () => {
  let changed = 0;
  let attempts = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["operator"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-privileged-setting", "edit-privileged-setting"].map((_id) => ({
            _id,
            roles: ["operator"],
          })),
        },
      },
      [v1 + "settings/*"]: (req) => {
        const key = req.url.split("/").at(-1)!;
        return key === "AI_Intelligent_Search_Recency_Weight"
          ? { body: { _id: key, value: changed } }
          : { status: 404, body: { success: false } };
      },
      ["POST " + v1 + "settings"]: (req) => {
        attempts++;
        if (!Object.values(req.headers).includes("012398")) {
          return {
            status: 401,
            body: { errorType: "totp-required", details: { method: "totp" } },
          };
        }
        changed = JSON.parse(req.body!).settings[0].value;
        return { body: { success: true } };
      },
    },
  });
  const field = "id:option-AI_Intelligent_Search_Recency_Weight";
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-ai");
  await app.waitFor(field);
  expect(app.requests().some((r) => r.url.includes("API_Key"))).toBe(false);
  await app.clear(field);
  await app.type(field, "101");
  expect(app.enabled("id:options-save")).toBe(false);
  await app.clear(field);
  await app.type(field, "50");
  await app.press("id:options-save");
  expect(attempts).toBe(0);
  await app.press("id:options-confirm");
  await app.waitFor("id:options-proof");
  await app.type("id:options-proof", "012398");
  await app.press("id:options-confirm");
  await app.waitFor("text:" + zh.admin.sent);
  expect(changed).toBe(50);
  expect(attempts).toBe(2);
  expect(JSON.stringify(app.storage())).not.toContain("012398");
});

test("service monitor stops polling on navigation and reports validate samples and department scope", async () => {
  let polls = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["manager"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-livechat-manager", "view-livechat-rooms"].map((_id) => ({
            _id,
            roles: ["manager"],
          })),
        },
      },
      [v1 + "livechat/inquiries.list?*"]: () => ({ body: { total: ++polls } }),
      [v1 + "livechat/rooms?*"]: (req) => {
        const args = new URL(req.url).searchParams;
        if (args.has("open")) {
          return { body: { total: 2, rooms: [] } };
        }
        return {
          body: {
            rooms: [{ _id: "chat1", name: args.get("departmentId") || "all" }],
            total: 1,
          },
        };
      },
      [v1 + "livechat/analytics/dashboards/conversation-totalizers?*"]: {
        body: {
          totalizers: [
            { title: "Total_conversations", value: 2 },
            { title: "Open_conversations", value: 2 },
          ],
        },
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-service");
  await app.press("id:service-monitor");
  await app.waitFor("id:service-totals");
  await app.wait(15500);
  expect(polls).toBe(2);
  await app.press("id:service-report");
  await app.waitFor("id:report-sample");
  await app.type("id:report-department", "desk");
  await app.press("id:report-search");
  await app.waitFor("text:desk");
  expect(app.texts()).toContain(zh.admin.checkTotal);
  await app.wait(17000);
  expect(polls).toBe(2);
});

test("rich tables, task lists and scrollable code preserve the original source", () => {
  const markup = "| A | B |\n|---|---|\n| 3 | *4* |\n\n- [x] alpha\n- [ ] beta";
  const blocks = displayMessage(markup).blocks;
  const table = blocks.find((b) => b.type === "table");
  const list = blocks.find((b) => b.type === "list");
  expect(table?.head).toHaveLength(2);
  expect(table?.rows?.length).toBe(1);
  expect(list?.items.map((i) => i.checked)).toEqual([true, false]);
  const code = "```js\n- [ ] inside code\n" + "x".repeat(150) + "\n```\n";
  const codeBlock = displayMessage(code).blocks[0];
  expect(codeBlock.type === "codeBlock" && !codeBlock.wrap).toBe(true);
  expect(taskUpdate(code + markup, 1, true)).toBe(
    code + markup.replace("[ ] beta", "[x] beta"),
  );
  expect(taskUpdate(markup, 0, true)).toBe(undefined);
  expect(messageSource(messageDocument("first\nsecond"))).toBe("first\nsecond");
});

test("native card actions keep drafts, confirm sends, reject unsafe links and resolve only local quotes", async () => {
  const sends: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { _id: "source", rid: "one", ts: 50, msg: "Quoted", u: user },
            {
              _id: "card",
              rid: "one",
              msg: "Actions",
              ts: 100,
              u: { _id: "bot", username: "bot" },
              attachments: [
                {
                  actions: [
                    {
                      type: "button",
                      text: "Reply",
                      msg_in_chat_window: true,
                      msg_processing_type: "respondWithMessage",
                      msg: "draft answer",
                    },
                    {
                      type: "button",
                      text: "Quote",
                      msg_in_chat_window: true,
                      msg_processing_type: "respondWithQuotedMessage",
                      msgId: "source",
                    },
                    {
                      type: "button",
                      text: "Send",
                      msg_in_chat_window: true,
                      msg: "confirm this",
                    },
                    { type: "button", text: "Untrusted", url: "javascript:alert(1)" },
                    {
                      type: "button",
                      text: "Embedded",
                      url: "https://user:password@example.org",
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const m = JSON.parse(req.body!).message;
        sends.push(m.msg);
        return { body: { message: { ...m, ts: 300, u: user } } };
      },
    },
  });
  await app.waitFor("id:card-action-card-0");
  expect(app.shows("text:Untrusted")).toBe(false);
  expect(app.shows("text:Embedded")).toBe(false);
  await app.type("id:composer", "keep");
  await app.press("id:card-action-card-0");
  expect(app.value("id:composer")).toContain("draft answer");
  expect(app.value("id:composer")).toContain("keep");
  await app.press("id:card-action-card-1");
  await app.waitFor("id:quote-banner");
  await app.press("id:card-action-card-2");
  expect(sends.length).toBe(0);
  await app.press("id:card-action-card-2");
  await app.waitUntil(() => sends.length === 1);
  expect(sends).toEqual(["confirm this"]);
  expect(app.value("id:composer")).toContain("keep");
});

test("temporary login links are site bound, restore destinations and never persist the one-time token", async () => {
  const site = "https://chat.example.org/tenant";
  const link = site + "/login-token/temporary-fixture?rid=two";
  for (const bad of [
    link.replace("/tenant/", "/else/"),
    link.replace("example.org", "example.net"),
    link + "&expires=1000000000",
  ]) {
    expect(parseLoginLink(bad, site)).toBe(undefined);
  }
  const parsed = parseLoginLink(link, site)!;
  const sent: unknown[] = [];
  const originalFetch = globalThis.fetch;
  const originalSocket = WebSocket;
  let w: Workspace | undefined;
  try {
    Reflect.set(
      globalThis,
      "WebSocket",
      class {
        close() {}
      },
    );
    Reflect.set(globalThis, "fetch", async (url: string, init?: RequestInit) => {
      if (url === v1 + "login") {
        if (init?.method !== "POST" || typeof init.body !== "string") {
          throw new Error("Expected a JSON login request");
        }
        sent.push(JSON.parse(init.body));
        return Response.json({ data: { userId: user._id, authToken: "restored" } });
      }
      const match = routes[url as keyof typeof routes];
      return Response.json(match?.body ?? { settings: [] });
    });
    w = await Workspace.signInWithLink(site, parsed);
    expect(w.selected()).toBe("two");
    expect(JSON.stringify(w.sessionRecord())).not.toContain(parsed.token);
    w.close();
    await w.client.logout();
    const result = await Workspace.signInWithLink(site, parsed).catch((e: unknown) =>
      e instanceof RequestError ? e.key : undefined,
    );
    expect(result).toBe("error.invalidLoginLink");
    expect(sent).toEqual([{ loginToken: "temporary-fixture" }]);
  } finally {
    w?.close();
    Reflect.set(globalThis, "fetch", originalFetch);
    Reflect.set(globalThis, "WebSocket", originalSocket);
  }
});

test("mail unsubscribe rejects other users and remembers accepted links after restart", async () => {
  const accepted: unknown[] = [];
  const network: OpenOptions["network"] = {
    ...routes,
    ["POST " + v1 + "mailer.unsubscribe"]: (req) => {
      accepted.push(JSON.parse(req.body!));
      return { body: { success: true } };
    },
  };
  const app = await signedIn({ clock: {}, network });
  const link = "https://chat.example.org/tenant/mailer/unsubscribe/me/1700000000000";
  await preferences(app);
  await app.type("id:unsubscribe-link", link.replace("/me/", "/other/"));
  expect(app.shows("id:unsubscribe-confirm")).toBe(false);
  await app.clear("id:unsubscribe-link");
  await app.type("id:unsubscribe-link", link);
  expect(accepted.length).toBe(0);
  await app.press("id:unsubscribe-confirm");
  await app.waitFor("id:unsubscribe-done");
  expect(accepted).toEqual([{ _id: "me", createdAt: "1700000000000" }]);
  const reopened = await desktop({ clock: {}, storage: app.storage(), network });
  await reopened.waitFor("id:account");
  await preferences(reopened);
  await reopened.type("id:unsubscribe-link", link);
  expect(reopened.shows("id:unsubscribe-done")).toBe(true);
  expect(accepted.length).toBe(1);
});

test("team mentions use the native group directory and honor disabled workspaces", async () => {
  const search = async (disabled: boolean) => {
    const app = await signedIn({
      clock: {},
      network: {
        ...routes,
        [v1 + "settings.public?*"]: {
          body: { settings: [{ _id: "Troubleshoot_Disable_Teams_Mention", value: disabled }] },
        },
        [v1 + "users.autocomplete?*"]: { body: { items: [] } },
        [v1 + "teams.autocomplete?*"]: { body: { teams: [{ _id: "abc", name: "desk-team" }] } },
      },
    });
    await app.type("id:composer", "@desk");
    await app.wait(450);
    return app;
  };
  const app = await search(false);
  await app.waitFor("id:suggestion-desk-team");
  await app.press("id:suggestion-desk-team");
  expect(app.value("id:composer")?.trim()).toBe("@desk-team");
  const second = await search(true);
  expect(second.requests().some((r) => r.url.includes("teams.autocomplete"))).toBe(false);
  expect(second.shows("id:suggestion-desk-team")).toBe(false);
});

test("threads preserve pasted lines and distinguish submission from Shift+Enter and IME confirmation", async () => {
  const sent: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { _id: "post", rid: "one", ts: 100, u: user, msg: "Root", tcount: 1, tlm: 105 },
          ],
        },
      },
      [v1 + "chat.getThreadMessages?*"]: { body: { messages: [], total: 0 } },
      ["POST " + v1 + "chat.sendMessage"]: (req) => {
        const m = JSON.parse(req.body!).message;
        sent.push(m.msg);
        return { body: { message: { ...m, ts: 900, u: user } } };
      },
    },
  });
  await app.press("id:thread-summary-post");
  await app.waitFor("id:thread-composer");
  const editor = "id:thread-composer";
  await app.type(editor, "   ");
  await app.keyboard.press("Enter");
  expect(sent).toEqual([]);
  await app.paste(editor, { text: "第一行\nsecond" });
  await app.keyboard.press("Shift+Enter");
  await app.compose(editor, "zui");
  await app.compose(editor, "最");
  await app.keyboard.press("Enter");
  expect(sent).toEqual([]);
  await app.type(editor, "后  ");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => sent.length === 1);
  expect(sent).toEqual(["第一行\nsecond\n最后"]);
});

test("thread receipts wait for the visible last page and retry a late subscription only in the foreground", async () => {
  let unread = true;
  let receipts = 0;
  const replies = Array.from({ length: 36 }, (_, i) => ({
    _id: "r" + i,
    rid: "one",
    tmid: "parent",
    u: user,
    ts: 500 + i,
    msg: "Line " + i,
  }));
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "subscriptions.get"]: () => ({
        delay: 200,
        body: { update: [{ rid: "one", tunread: unread ? ["parent"] : [] }] },
      }),
      [v1 + "rooms.history?*"]: {
        body: {
          messages: [
            { _id: "parent", rid: "one", ts: 100, u: user, msg: "Root", tcount: 36, tlm: 535 },
          ],
        },
      },
      [v1 + "chat.getThreadMessages?*"]: (req) => {
        const offset = Number(new URL(req.url).searchParams.get("offset"));
        return { body: { messages: replies.slice(offset, offset + 18), total: 36, offset } };
      },
      ["POST " + v1 + "chat.readThread"]: (req) => {
        expect(JSON.parse(req.body!).tmid).toBe("parent");
        receipts++;
        unread = false;
        return { body: { success: true } };
      },
    },
  });
  await app.press("id:thread-summary-parent");
  await app.waitFor("id:thread-load-more");
  await app.wait(150);
  expect(receipts).toBe(0);
  await app.press("id:thread-load-more");
  await app.waitFor("id:thread-reply-r35");
  await app.wheel("id:thread-scroll", { y: 4000 });
  await app.waitUntil(() => receipts === 1);
  await app.wheel("id:thread-scroll", { y: -4000 });
  await app.wait(250);
  unread = true;
  await app.press("id:refresh");
  await app.wait(500);
  expect(receipts).toBe(1);
  await app.wheel("id:thread-scroll", { y: 4000 });
  await app.waitUntil(() => receipts === 2);
  await app.wait(250);
  unread = true;
  await app.press("id:refresh");
  await app.window("main").pressClose();
  await app.wait(600);
  expect(receipts).toBe(2);
  await app.reopen();
  await app.waitUntil(() => receipts === 3);
});

test("OAuth consent binds the registered application, interaction and callback to one account", async () => {
  const callback = "https://calendar.example.test/connect";
  const url =
    "https://chat.example.org/tenant/oauth/authorize?" +
    new URLSearchParams({
      response_type: "code",
      client_id: "public-app",
      redirect_uri: callback,
      scope: "profile",
      state: "one-off",
    });
  const valid = callback + "?code=short-lived&state=one-off";
  let redirect = valid;
  let posts = 0;
  let active = true;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "oauth-apps.get?clientId=public-app"]: () => ({
        body: {
          oauthApp: {
            _id: "id",
            clientId: "public-app",
            name: "Fixture app",
            clientSecret: "never-render",
            active,
            redirectUri: callback,
          },
        },
      }),
      ["POST " + url]: (req) => {
        posts++;
        const data = new URLSearchParams(req.body!);
        expect(data.get("access_token")).toBe("fixture-only");
        expect(data.get("allow")).toBe("yes");
        return { status: 302, headers: { location: redirect }, body: "" };
      },
    },
  });
  await preferences(app);
  const inspect = async (value: string) => {
    await app.paste("id:oauth-request", { text: value });
    await app.press("id:oauth-review");
  };
  for (const invalid of [
    url.replace("tenant", "other"),
    url + "&state=other",
    url.replace("calendar", "other"),
  ]) {
    await inspect(invalid);
    await app.waitFor("id:oauth-clear");
    await app.press("id:oauth-clear");
  }
  await inspect(url);
  await app.waitFor("id:oauth-deny");
  expect(app.texts().join(" ")).toContain("Fixture app");
  expect(app.texts().join(" ")).not.toContain("never-render");
  await app.press("id:oauth-deny");
  expect(posts).toBe(0);
  await inspect(url);
  await app.waitFor("id:oauth-allow");
  active = false;
  await app.press("id:oauth-allow");
  await app.waitFor("id:oauth-clear");
  expect(posts).toBe(0);
  active = true;
  for (const target of [
    valid.replace("calendar", "other"),
    valid + "&extra=private",
    valid.replace("one-off", "wrong"),
  ]) {
    await app.press("id:oauth-clear");
    redirect = target;
    await inspect(url);
    await app.waitFor("id:oauth-allow");
    await app.press("id:oauth-allow");
    await app.waitFor("id:oauth-clear");
    expect(app.openedUrls()).toEqual([]);
  }
  redirect = valid;
  await app.press("id:oauth-clear");
  await inspect(url);
  await app.waitFor("id:oauth-allow");
  await app.press("id:oauth-allow");
  await app.waitUntil(() => app.openedUrls().length > 0);
  expect(app.openedUrls()).toEqual([valid]);
  expect(JSON.stringify(app.storage())).not.toContain("one-off");
  expect(JSON.stringify(app.storage())).not.toContain("short-lived");
  expect(app.requests().some((req) => req.url.startsWith(callback))).toBe(false);
  await inspect("https://other.test");
  await app.waitFor("id:oauth-login");
  await app.press("id:oauth-login");
  await app.waitFor("id:server");
  expect(app.value("id:server")).toBe("https://chat.example.org/tenant");
  expect(app.shows("id:oauth-allow")).toBe(false);
});

test("support policies preserve department membership, restrict tag scope, confirm writes and honor licensing", async () => {
  const saves: object[] = [];
  const add = (req: { body?: string | null }) => {
    saves.push(JSON.parse(req.body!));
    return { body: { success: true } };
  };
  const network: OpenOptions["network"] = {
    ...routes,
    [v1 + "me"]: { body: { ...user, roles: ["manager"] } },
    [v1 + "permissions.listAll"]: {
      body: {
        update: [
          "manage-livechat-sla",
          "manage-livechat-tags",
          "manage-livechat-priorities",
          "manage-livechat-units",
          "manage-livechat-monitors",
          "view-livechat-manager",
          "manage-livechat-departments",
          "view-livechat-departments",
        ].map((_id) => ({ _id, roles: ["manager"] })),
      },
    },
    [v1 + "licenses.info"]: enterpriseLicense,
    [v1 + "livechat/monitors?*"]: {
      body: { monitors: [{ _id: "super", username: "sam" }], total: 1 },
    },
    [v1 + "livechat/units?*"]: {
      body: {
        units: [
          { _id: "u", name: "Ops", visibility: "private", numMonitors: 1, numDepartments: 2 },
        ],
        total: 1,
      },
    },
    [v1 + "livechat/units/u/monitors"]: {
      body: { monitors: [{ _id: "join", monitorId: "super", username: "sam" }] },
    },
    [v1 + "livechat/units/u/departments?*"]: (req) => ({
      body: {
        departments: [{ _id: req.url.endsWith("offset=0") ? "east" : "west" }],
        total: 2,
      },
    }),
    [v1 + "livechat/tags?*"]: { body: { tags: [], total: 0 } },
    [v1 + "livechat/sla?*"]: { body: { sla: [], total: 0 } },
    [v1 + "livechat/priorities?*"]: {
      body: { priorities: [{ _id: "p1", name: "High", sortItem: 2 }], total: 1 },
    },
    ["POST " + v1 + "livechat/units/u"]: add,
    ["POST " + v1 + "livechat/monitors.delete"]: add,
    ["POST " + v1 + "livechat/tags.save"]: add,
    ["POST " + v1 + "livechat/sla"]: add,
    ["PUT " + v1 + "livechat/priorities/p1"]: add,
  };
  const app = await signedIn({ clock: {}, network });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-service");
  async function save() {
    const before = saves.length;
    await app.press("id:policy-save");
    expect(saves.length).toBe(before);
    await app.press("id:policy-confirm");
    await app.waitUntil(() => saves.length === before + 1);
  }
  await app.press("id:service-units");
  await app.waitFor("id:policy-edit-u");
  await app.press("id:policy-edit-u");
  await app.waitFor("id:monitor-remove-sam");
  await app.type("id:policy-name", " Two");
  await save();
  expect(saves[0]).toEqual({
    unitData: { name: "Ops Two", visibility: "private" },
    unitDepartments: [{ departmentId: "east" }, { departmentId: "west" }],
    unitMonitors: [{ monitorId: "super", username: "sam" }],
  });
  await app.press("id:service-tags");
  await app.waitUntil(() => app.enabled("id:policy-name"));
  await app.type("id:policy-name", "Solved");
  await app.type("id:policy-departments", "east，east, west");
  await save();
  expect(saves[1]).toEqual({
    tagData: { name: "Solved", description: "" },
    tagDepartments: ["east", "west"],
  });
  await app.press("id:service-sla");
  await app.waitUntil(() => app.enabled("id:policy-name"));
  await app.type("id:policy-name", "VIP");
  await app.type("id:policy-minutes", "0");
  expect(app.enabled("id:policy-save")).toBe(false);
  await app.clear("id:policy-minutes");
  await app.type("id:policy-minutes", "15");
  await save();
  expect(saves[2]).toEqual({ name: "VIP", description: "", dueTimeInMinutes: 15 });
  await app.press("id:service-priorities");
  await app.waitFor("id:policy-edit-p1");
  await app.press("id:policy-edit-p1");
  await app.clear("id:policy-name");
  await app.type("id:policy-name", "Rush");
  await save();
  expect(saves[3]).toEqual({ name: "Rush" });
  await app.press("id:service-monitors");
  await app.waitFor("id:policy-remove-super");
  await app.press("id:policy-remove-super");
  await app.press("id:policy-confirm");
  await app.waitUntil(() => saves.length === 5);
  expect(saves[4]).toEqual({ username: "sam" });
  const basic = await signedIn({
    clock: {},
    network: {
      ...network,
      [v1 + "licenses.info"]: { body: { license: { activeModules: [] } } },
    },
  });
  await preferences(basic);
  await basic.press("id:settings-admin");
  await basic.press("id:admin-service");
  expect(basic.shows("id:service-units")).toBe(false);
  expect(basic.shows("id:service-departments")).toBe(true);
});

test("support policies apply to queued inquiries and require a scoped tag before closing a conversation", async () => {
  const writes: object[] = [];
  let requests = 0;
  const add = (req: { body?: string | null }) => {
    writes.push(JSON.parse(req.body!));
    return { body: { success: true } };
  };
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["livechat-agent"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["view-l-room", "close-livechat-room"].map((_id) => ({
            _id,
            roles: ["livechat-agent"],
          })),
        },
      },
      [v1 + "licenses.info"]: enterpriseLicense,
      [v1 + "rooms.get"]: {
        body: { update: [{ _id: "lc", t: "l", fname: "Visitor", departmentId: "east" }] },
      },
      [v1 + "subscriptions.get"]: { body: { update: [{ rid: "lc", t: "l" }] } },
      [v1 + "livechat/department/east"]: {
        body: {
          department: {
            _id: "east",
            requestTagBeforeClosingChat: true,
            chatClosingTags: ["Closed"],
          },
        },
      },
      [v1 + "livechat/tags?*"]: (req) => ({
        body: {
          tags: req.url.includes("department=east") ? [{ _id: "a", name: "Resolved" }] : [],
          total: 1,
        },
      }),
      [v1 + "livechat/sla?*"]: {
        body: { sla: [{ _id: "gold", name: "Gold", dueTimeInMinutes: 10 }], total: 1 },
      },
      [v1 + "livechat/priorities?*"]: {
        body: { priorities: [{ _id: "rush", name: "Urgent", sortItem: 1 }], total: 1 },
      },
      [v1 + "livechat/inquiries.queuedForUser?*"]: () => {
        requests++;
        return {
          body: {
            inquiries: [
              {
                _id: "q",
                rid: "pending",
                name: "Guest",
                ts: 100,
                ...(writes.length ? { slaId: "gold", estimatedWaitingTimeQueue: 10 } : {}),
              },
            ],
          },
        };
      },
      ["PUT " + v1 + "livechat/inquiry.setSLA"]: add,
      ["POST " + v1 + "livechat/room/pending/priority"]: add,
      ["POST " + v1 + "livechat/room.closeByUser"]: add,
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.waitFor("id:queue-sla-q");
  await app.press("id:queue-sla-q");
  await app.waitFor("id:queue-choose-gold");
  await app.press("id:queue-choose-gold");
  await app.waitUntil(() => writes.length === 1 && app.enabled("id:queue-priority-q"));
  await app.press("id:queue-priority-q");
  await app.waitFor("id:queue-choose-rush");
  await app.press("id:queue-choose-rush");
  await app.waitUntil(() => writes.length === 2 && requests >= 3);
  await app.waitFor("id:close-tag-Resolved");
  expect(app.enabled("id:livechat-close-go")).toBe(false);
  await app.press("id:close-tag-Resolved");
  await app.press("id:livechat-close-go");
  await app.waitUntil(() => writes.length === 3);
  expect(writes).toEqual([
    { roomId: "pending", sla: "gold" },
    { priorityId: "rush" },
    { rid: "lc", tags: ["Resolved"] },
  ]);
});

test("closing local find, settings, downloads and logs restores the editor selection and scroll anchor", async () => {
  const history = Array.from({ length: 40 }, (_, i) => ({
    _id: "history" + i,
    rid: "one",
    ts: 1000 + 100 * i,
    msg: "History " + i,
    u: user,
  }));
  const app = await signedIn({
    clock: {},
    network: { ...routes, [v1 + "rooms.history?*"]: { body: { messages: history } } },
  });
  await app.type("id:composer", "abcdefg");
  await app.keyboard.press("ArrowLeft");
  await app.wheel("id:timeline", { y: -718 });
  await app.wait(450);
  const pos = () => app.layout("id:message-history27")!.y;
  const y = pos();
  await app.keyboard.press("mod+f");
  await app.type("id:find-input", "missing from this conversation");
  expect(app.shows("id:timeline")).toBe(false);
  await app.keyboard.press("Escape");
  await app.wait(300);
  expect(Math.abs(pos() - y)).toBeLessThan(2);
  await app.keyboard.press("Backspace");
  expect(app.value("id:composer")).toBe("abcdeg");
  for (const [step, after] of [
    ["settings", "abcdg"],
    ["downloads", "abcg"],
    ["diagnostics", "abg"],
  ]) {
    await preferences(app);
    await app.type("id:settings-search", "诊断");
    if (step !== "settings") {
      await app.press("id:settings-" + step);
      const field = step === "downloads" ? "id:downloads-search" : "id:diag-log-search";
      await app.waitFor(field);
      expect(app.value(field)).toBe("");
      await app.type(field, "independent");
    }
    await app.keyboard.press("Escape");
    await app.wait(280);
    await app.keyboard.press("Backspace");
    expect(app.value("id:composer")).toBe(after);
    expect(Math.abs(pos() - y)).toBeLessThan(2);
  }
});

test("cache clearing is account-scoped and pending writes cannot undo a confirmed clear", async () => {
  const prefix = "rocket-chat-nsh.cache.v1.";
  const key = prefix + "https://chat.example.org/tenant|me";
  const other = prefix + "https://chat.example.org/tenant|another";
  const app = await signedIn({ clock: {}, storage: { [other]: "unrelated" }, network: routes });
  await app.type("id:composer", "retain me");
  await app.wait(550);
  expect(!!app.storage()[key]).toBe(true);
  await app.press("id:refresh");
  await preferences(app);
  await app.press("id:clear-cache");
  await app.waitFor("text:" + zh.idle.cacheCleared);
  await app.wait(900);
  expect(app.storage()[key]).toBe(undefined);
  expect(app.storage()[other]).toBe("unrelated");
  await app.press("id:clear-cache-all");
  expect(app.storage()[other]).toBe("unrelated");
  await app.press("id:clear-cache-confirm");
  await app.waitUntil(() => !app.storage()[other]);
  await app.press("id:settings-close");
  expect(app.value("id:composer")).toBe("retain me");
  await app.press("id:refresh");
  await app.wait(600);
  expect(!!app.storage()[key]).toBe(true);
});

test("visitor trigger previews match local examples without storing examples, and disabling preserves the rule", async () => {
  let rule = {
    _id: "rule",
    name: "Plans",
    description: "",
    enabled: true,
    runOnce: true,
    conditions: [{ name: "page-url", value: "/plans" }],
    actions: [{ name: "send-message", params: { sender: "queue", msg: "Help?" } }],
  };
  const changes: object[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["admin"] } },
      [v1 + "livechat/triggers?*"]: () => ({ body: { triggers: [rule], total: 1 } }),
      ["POST " + v1 + "livechat/triggers"]: (req) => {
        rule = JSON.parse(req.body!);
        changes.push(rule);
        return { body: { success: true } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  await app.press("id:admin-service");
  await app.press("id:service-rules");
  await app.waitFor("id:rule-edit-Plans");
  await app.press("id:rule-edit-Plans");
  await app.type("id:rule-example", "https://private.example.test/pricing");
  expect(app.texts()).toContain(zh.admin.ruleMiss);
  await app.type("id:rule-example", "/plans");
  expect(app.texts()).toContain(zh.admin.ruleMatch);
  await app.type("id:rule-value", "(.*)+");
  expect(app.texts()).toContain(zh.admin.rulePreviewLimited);
  const before = rule;
  await app.press("id:rule-toggle-Plans");
  await app.press("id:rule-confirm");
  await app.waitUntil(() => changes.length === 1);
  expect(changes).toEqual([{ ...before, enabled: false }]);
  expect(JSON.stringify(app.storage())).not.toContain("private.example.test");
});

test("integration edits never re-use a webhook token or mail password after a destination change", async () => {
  const saves: Record<string, unknown>[] = [];
  const hook = {
    _id: "h1",
    type: "webhook-outgoing",
    _createdBy: { _id: "me" },
    name: "QA",
    username: "sam",
    enabled: true,
    channel: ["#support"],
    event: "sendMessage",
    urls: ["https://old.example.test/hooks"],
    token: "old-hook-secret",
  };
  const server = {
    server: "old.mail.example.test",
    port: 993,
    secure: true,
    username: "sam",
    password: "old-inbox-secret",
  };
  const inbox = {
    _id: "box",
    name: "Support",
    email: "sam@example.test",
    department: "helpers",
    active: true,
    imap: server,
    smtp: { ...server, port: 465 },
  };
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["manager"] } },
      [v1 + "permissions.listAll"]: {
        body: {
          update: ["manage-own-outgoing-integrations", "manage-email-inbox"].map((_id) => ({
            _id,
            roles: ["manager"],
          })),
        },
      },
      [v1 + "integrations.list?*"]: {
        body: {
          integrations: [
            hook,
            { ...hook, _id: "h2", name: "Other", _createdBy: { _id: "other" } },
            { ...hook, _id: "h3", name: "Complex", scriptEnabled: true },
          ],
          total: 3,
        },
      },
      [v1 + "integrations.get?*"]: { body: { integration: hook } },
      ["PUT " + v1 + "integrations.update"]: (req) => {
        const data = JSON.parse(req.body!);
        saves.push(data);
        return { body: { integration: { ...hook, enabled: data.enabled } } };
      },
      [v1 + "email-inbox.list?*"]: { body: { emailInboxes: [inbox], total: 1 } },
      [v1 + "email-inbox/box"]: { body: inbox },
      ["POST " + v1 + "email-inbox"]: (req) => {
        saves.push(JSON.parse(req.body!));
        return { body: { _id: "box" } };
      },
    },
  });
  await preferences(app);
  await app.press("id:settings-admin");
  expect(app.shows("id:admin-incoming")).toBe(false);
  await app.press("id:admin-outgoing");
  await app.waitFor("id:integration-edit-QA");
  expect(app.shows("id:integration-edit-Other")).toBe(false);
  expect(app.shows("id:integration-edit-Complex")).toBe(false);
  await app.press("id:integration-edit-QA");
  expect(app.value("id:integration-token")).toBe("");
  await app.clear("id:integration-urls");
  await app.type("id:integration-urls", "https://new.example.test/hooks");
  expect(app.enabled("id:integration-save")).toBe(false);
  await app.type("id:integration-token", "new-hook-secret");
  await app.press("id:integration-enabled");
  await app.press("id:integration-save");
  expect(saves.length).toBe(0);
  await app.press("id:integration-confirm");
  await app.waitUntil(() => saves.length === 1);
  expect(saves[0]).toMatchObject({
    integrationId: "h1",
    token: "new-hook-secret",
    urls: ["https://new.example.test/hooks"],
    enabled: false,
  });
  expect(JSON.stringify(saves)).not.toContain("old-hook-secret");
  await app.press("id:admin-inboxes");
  await app.waitFor("id:inbox-edit-Support");
  await app.press("id:inbox-edit-Support");
  expect(app.value("id:inbox-imap-pass")).toBe("");
  await app.clear("id:inbox-imap-server");
  await app.type("id:inbox-imap-server", "replacement.example.test");
  expect(app.enabled("id:inbox-save")).toBe(false);
  await app.type("id:inbox-imap-pass", "new-inbox-secret");
  await app.press("id:inbox-enabled");
  await app.press("id:inbox-save");
  await app.press("id:inbox-confirm");
  await app.waitUntil(() => saves.length === 2);
  expect(saves[1]).toMatchObject({
    active: false,
    department: "helpers",
    imap: { server: "replacement.example.test", password: "new-inbox-secret" },
    smtp: { password: "old-inbox-secret" },
  });
  for (const secret of [
    "old-inbox-secret",
    "new-inbox-secret",
    "old-hook-secret",
    "new-hook-secret",
  ]) {
    expect(app.texts().join(" ")).not.toContain(secret);
    expect(JSON.stringify(app.storage())).not.toContain(secret);
  }
});

test("desktop policy locks individual choices without overwriting personal preferences", async () => {
  const storage = { appearance: "light", sidebarExtended: "1", notificationsPreview: "on" };
  const app = await signedIn({
    storage,
    clock: {},
    modules: {
      process: { "default.dataDir": "/virtual/app", "default.env": {} },
      "fs/promises": {
        readFile: (path: string) =>
          path.endsWith("overridden-settings.json")
            ? JSON.stringify({
                appearance: "dark",
                sidebarExtended: "0",
                notificationsPreview: "off",
                language: "invalid",
                calendarMinutes: 90,
                documentLimit: 4,
                sessions: "invalid",
              })
            : "null",
      },
    },
  });
  await preferences(app);
  expect(app.enabled("id:settings-theme-light")).toBe(false);
  expect(app.enabled("id:sidebar-extended")).toBe(false);
  expect(app.enabled("id:notifications-preview")).toBe(false);
  expect(app.shows("id:number-calendarMinutes")).toBe(false);
  expect(app.shows("id:number-documentLimit")).toBe(false);
  expect(app.texts()).toContain("60");
  expect(app.texts()).toContain("4");
  expect(app.enabled("id:language-en")).toBe(true);
  expect(app.texts()).toContain(zh.prefs.managed);
  expect(app.texts()).toContain(zh.prefs.default);
  expect(app.storage().appearance).toBe("light");
  expect(app.storage().sidebarViewMode).toBe("extended");
  expect(app.storage().notificationsPreview).toBe("on");
  const restored = await desktop({ storage: app.storage(), clock: {}, network: routes });
  await restored.waitFor("id:composer");
  await preferences(restored);
  expect(restored.enabled("id:settings-theme-light")).toBe(true);
  expect(restored.texts()).toContain(zh.prefs.personal);
  expect(restored.value("id:number-calendarMinutes")).toBe("60");
  expect(restored.value("id:number-documentLimit")).toBe("8");
  expect(restored.texts()).toContain(zh.theme.light);
  expect(restored.texts()).toContain(zh.notifications.previewOn);
});

test("desktop preferences survive busy files, cross-device rename and failed writes with explicit retry", async () => {
  const disk = new Map<string, string>();
  let failure = "EROFS";
  let renames = 0;
  const modules = {
    process: { "default.dataDir": "/virtual/app", "default.env": {} },
    "fs/promises": {
      mkdir: () => {},
      readFile: (path: string) => disk.get(path) ?? "null",
      writeFile: (path: string, body: string) => {
        if (failure === "EROFS" || failure === "ENOSPC") {
          throw new Error(failure);
        }
        disk.set(path, body);
      },
      unlink: (path: string) => {
        disk.delete(path);
      },
      rename: (from: string, to: string) => {
        renames++;
        if (failure) {
          throw Object.assign(new Error(failure), { code: failure });
        }
        disk.set(to, disk.get(from)!);
        disk.delete(from);
      },
    },
  };
  const app = await signedIn({ storage: { appearance: "light" }, clock: {}, modules });
  await preferences(app);
  await app.press("id:settings-theme-dark");
  await app.waitFor("id:preferences-retry");
  expect(app.storage().appearance).toBe("light");
  failure = "";
  await app.press("id:preferences-retry");
  await app.waitUntil(() => app.storage().appearance === "dark");
  expect(renames).toBe(1);
  failure = "ENOSPC";
  await app.press("id:settings-theme-system");
  await app.waitFor("id:preferences-retry");
  expect(app.storage().appearance).toBe("dark");
  expect(disk.size).toBe(1);
  failure = "";
  await app.press("id:preferences-retry");
  await app.waitUntil(() => app.storage().appearance === "system");
  expect(disk.size).toBe(2);
  expect([...disk.values()].join()).not.toContain("token");
  const restarted = await desktop({ modules, clock: {}, storage: { appearance: "dark" } });
  await restarted.waitFor("id:theme-light");
  await restarted.setColorScheme("light");
  expect(restarted.viewStyle("id:root")!.backgroundColor).toBe(
    app.viewStyle("id:root")!.backgroundColor,
  );
});

test("desktop preferences retry migrations at the last successful version", async () => {
  const old = JSON.stringify({ x: 10, y: 20, width: 850, height: 650, maximized: true });
  const data: Record<string, string> = {
    sidebarExtended: "1",
    windowPlacement: old,
    unrelated: "keep",
  };
  let fail = true;
  const store = {
    getItem: async (k: string) => data[k] ?? null,
    setItem: async (k: string, v: string) => {
      if (fail && k === "windowPlacement:v1") {
        throw new Error("disk full");
      }
      data[k] = v;
    },
  };
  let interrupted = false;
  try {
    await migratePreferences(parsePlacement, store);
  } catch {
    interrupted = true;
  }
  expect(interrupted).toBe(true);
  expect(data.preferencesSchema).toBe("1");
  expect(data.sidebarViewMode).toBe("extended");
  fail = false;
  await migratePreferences(parsePlacement, store);
  expect(data.preferencesSchema).toBe("2");
  expect(JSON.parse(data["windowPlacement:v1"]).mode).toBe("maximized");
  expect(data.windowPlacement).toBe(old);
  const latest = { ...data };
  await migratePreferences(parsePlacement, store);
  expect(data).toEqual(latest);
  data.preferencesSchema = "9";
  expect(await migratePreferences(parsePlacement, store)).toBe(false);
  expect(data).toEqual({ ...latest, preferencesSchema: "9" });
});

test("desktop preferences fall back only on rename failures and keep the previous generation", async () => {
  for (const code of ["EBUSY", "EXDEV", "EACCES", "EPERM", "UNKNOWN"]) {
    const disk = new Map<string, string>();
    let attempts = 0;
    let fail = false;
    const io = {
      async mkdir() {},
      async readFile(path: string) {
        return disk.get(path) ?? "null";
      },
      async writeFile(path: string, data: string) {
        if (fail) {
          throw new Error("ENOSPC");
        }
        disk.set(path, data);
      },
      async unlink(path: string) {
        disk.delete(path);
      },
      async rename() {
        attempts++;
        throw Object.assign(new Error(code), { code });
      },
    } as unknown as NonNullable<Parameters<typeof preferenceFiles>[1]>;
    const files = preferenceFiles("/private", io);
    await files.save({ appearance: "light" });
    await files.save({ appearance: "dark" });
    expect(attempts).toBe(1);
    fail = true;
    let failed = false;
    try {
      await files.save({ appearance: "system" });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect((await preferenceFiles("/private", io).restore()).data).toEqual({
      appearance: "dark",
    });
    disk.set("/private/desktop-preferences-0.json", "{");
    expect(await preferenceFiles("/private", io).restore()).toEqual({
      data: { appearance: "light" },
      damaged: true,
    });
    await files.clear();
    expect(disk.size).toBe(0);
  }
});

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
              startTime: "2026-12-23T03:04:00.000Z",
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
  await app.wait(120001);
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
  await app.wait(300001);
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

async function editPrivateAccess(revoke: boolean) {
  const grants = ["edit-room-abac-attributes"];
  let removed = false;
  let interrupted = false;
  let recovered = false;
  let changes = 0;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "me"]: { body: { ...user, roles: ["operator"] } },
      [v1 + "permissions.listAll"]: {
        body: { update: grants.map((_id) => ({ _id, roles: ["operator"] })) },
      },
      [v1 + "settings.public?*"]: {
        body: { settings: [{ _id: "ABAC_Enabled", value: true }] },
      },
      [v1 + "rooms.get"]: () => {
        if (changes && !revoke && !interrupted) {
          interrupted = true;
          return { status: 503, body: { success: false } };
        }
        if (interrupted) {
          recovered = true;
        }
        return {
          body: {
            update: removed
              ? []
              : [
                  {
                    _id: "one",
                    name: "Classified",
                    t: "p",
                    abacAttributes: [{ key: "area", values: changes ? ["A", "B"] : ["A"] }],
                  },
                ],
          },
        };
      },
      [v1 + "subscriptions.get"]: () => ({ body: { update: removed ? [] : [{ rid: "one" }] } }),
      [v1 + "abac/attributes.listAssignable?rid=one"]: {
        body: { attributes: [{ key: "area", values: ["A", "B"] }], requiredKeys: ["area"] },
      },
      ["POST " + v1 + "abac/rooms.evaluateMembership"]: {
        body: {
          checked: 1,
          count: 1,
          editor: revoke ? "nonCompliant" : "compliant",
          members: [
            { _id: "me", name: "Editor", verdict: revoke ? "nonCompliant" : "compliant" },
          ],
        },
      },
      ["POST " + v1 + "abac/rooms/one/attributes"]: (req) => {
        expect(JSON.parse(req.body!)).toEqual({ attributes: { area: ["A", "B"] } });
        removed = revoke;
        changes++;
        return { body: { success: true } };
      },
    },
  });
  await app.waitFor("text:Welcome");
  await app.type("id:composer", "keep this draft");
  await app.press("id:room-more");
  await app.press("id:room-settings");
  await app.waitFor("id:access-room-one");
  await app.press("id:access-room-one");
  await app.waitFor("id:access-value-area-B");
  expect(app.enabled("id:access-review")).toBe(false);
  await app.press("id:access-value-area-B");
  await app.press("id:access-review");
  await app.waitFor("id:access-apply");
  expect(app.texts().includes(zh.access.self)).toBe(revoke);
  expect(changes).toBe(0);
  await app.press("id:access-apply");
  if (revoke) {
    await app.waitUntil(() => !app.shows("id:room-one"));
  } else {
    await app.waitUntil(() => interrupted);
    await app.clock!.runFor(1000);
    await app.waitUntil(() => recovered);
  }
  expect(changes).toBe(1);
  return app;
}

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
