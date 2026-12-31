import { expect, open, type App, type OpenOptions, type Platform } from "nsh/test";
import { homedir, platform as hostOS } from "os";
import zh from "../locales/zh-CN.json";

export const detectedHost = hostOS();

export const hostPlatform: Platform =
  detectedHost === "macos" || detectedHost === "windows" ? detectedHost : "linux";

export function fixtureFile(name: string) {
  return `${homedir()}/.rc-nsh-test-${crypto.randomUUID()}-${name}`;
}

// NSH 0.12 supplies writable app directories in headless tests. Opt in to
// desktop services per test so fixtures never use the host's keyring or tools.
const headlessProcess = {
  "default.env": {},
  "default.dataDir": null,
  "default.cacheDir": null,
};

export const desktop = (options: OpenOptions = {}) =>
  open("../App.tsx", {
    platform: hostPlatform,
    locale: "zh-CN",
    width: 1170,
    height: 780,
    ...options,
    modules: {
      ...options.modules,
      process: { ...headlessProcess, ...options.modules?.process },
    },
  });

export async function preferences(app: App) {
  await app.press("id:account");
  await app.press("id:preferences");
}

export async function signedIn(options: OpenOptions = {}) {
  const app = await desktop({ network: routes, ...options });
  await login(app);
  await app.waitFor("id:composer");
  return app;
}

export const base = "https://chat.example.org/tenant/api/";

export const v1 = base + "v1/";

export const user = { _id: "me", username: "sample" };

export const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

// The network stub sends text bodies as UTF-8. This GIF survives that round trip.
export const fixtureGif =
  "R0lGODlhAQABAAAAACwAAAAAAQABAMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAkQBADs=";

export const imageResponse = {
  headers: { "content-type": "image/gif" },
  body: new TextDecoder().decode(Buffer.from(fixtureGif, "base64")),
};

export const imagePath = "/file-upload/thumb-id/hello%20world.gif";

export const imageAddress = "https://chat.example.org/tenant" + imagePath;

export const originalImagePath = "/file-upload/original-id/hello%20world.gif";

export const originalImageAddress = "https://chat.example.org/tenant" + originalImagePath;

export const photo = {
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

export const routes = {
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

export async function login(app: App) {
  if (!app.shows("id:server")) {
    await app.press("id:add");
  }

  await app.type("id:server", "https://chat.example.org/tenant/");
  await app.type("id:username", "sample");
  await app.type("id:password", "test-only");
  await app.press("id:connect");
}

export async function richChat() {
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

export const grants = [
  { _id: "mail-messages", roles: ["owner"] },
  { _id: "export-messages-as-pdf", roles: ["user"] },
];

export const exportRoutes = {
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

export const exportsSent = (app: App) =>
  app.requests().filter((r) => r.url === v1 + "rooms.export");

export async function openExport(app: App) {
  await app.press("id:room-more");
  await app.press("id:export-messages");
  await app.waitFor("id:export-panel");
}

export const providerRoute = "POST https://ddp.invalid/rocketchatSearch.getProvider";

export const messageSearchRoute = "POST https://ddp.invalid/rocketchatSearch.search";

export async function searchDesktop(
  network: Exclude<OpenOptions["network"], "live" | null | undefined>,
) {
  const app = await open("./SearchApp.fixture.tsx", {
    platform: hostPlatform,
    modules: { process: headlessProcess },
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

export const enterpriseLicense = {
  body: {
    license: {
      hasValidLicense: true,
      activeModules: ["auditing", "device-management", "livechat-enterprise"],
      tags: [{ name: "Enterprise" }],
    },
  },
};

// NSH 0.11's headless driver delivers raw View.onKeyDown events only for the
// Linux platform. Exercise raw keys there and the keymap on every host.
export async function restoredWorkspaceNavigation(rawKeys: boolean) {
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

export async function editPrivateAccess(revoke: boolean) {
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
