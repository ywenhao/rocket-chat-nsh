import { exists, readFile, unlink } from "fs/promises";
import type { NotificationPermission, ShowNotificationOptions } from "nsh";
import type { SaveFileOptions } from "nsh/desktop";
import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import zh from "../locales/zh-CN.json";
import { emailAddresses, exportAccess, exportJSON, validDates } from "../src/export";
import { clampImagePan, imagePanCursor, previewLimits } from "../src/ImageAttachment";
import { decodeMessage, decodePresence, roomIndex, type Identity } from "../src/protocol";
import { supportsTrayIndicator } from "../src/tray";
import {
  fixtureFile,
  fixtureGif,
  hostPlatform,
  desktop,
  preferences,
  signedIn,
  v1,
  user,
  png,
  imageResponse,
  imagePath,
  imageAddress,
  originalImagePath,
  originalImageAddress,
  photo,
  routes,
  login,
  grants,
  exportRoutes,
  exportsSent,
  openExport,
} from "./appTestHarness";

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
  expect(
    app.shows(supportsTrayIndicator(hostPlatform) ? "id:tray-number" : "id:dock-badge-on"),
  ).toBe(true);

  expect(
    app.shows(supportsTrayIndicator(hostPlatform) ? "id:dock-badge-on" : "id:tray-number"),
  ).toBe(false);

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

test("native notifications send a local avatar and offer reply only for a visible message", async () => {
  const shown: ShowNotificationOptions[] = [];
  const closed: string[] = [];
  const app = await open("./Notifications.fixture.tsx", {
    platform: hostPlatform,
    network: { "https://chat.example.org/avatar/alice?*": imageResponse },
    modules: {
      process: { "default.dataDir": null, "default.env": {} },
      nsh: {
        "Notifications.permission": () => "granted",
        "Notifications.show": (options: ShowNotificationOptions) => {
          shown.push(options);
          return true;
        },
        "Notifications.close": (id: string) => {
          closed.push(id);
        },
      },
    },
  });

  await app.waitFor("text:[true,false,false]");
  expect(shown).toHaveLength(3);
  expect(shown[0].icon).toBe("data:image/gif;base64," + fixtureGif);
  expect(shown[0].actions).toEqual([{ id: "reply", label: en.desk.reply }]);
  expect(shown[1].body).toBe(en.message.encrypted);
  expect(shown[2].body).toBe(en.notifications.hiddenBody);
  for (const item of shown.slice(1)) {
    expect(item.icon).toBe(undefined);
    expect(item.actions).toBe(undefined);
  }

  await app.waitUntil(() => closed.length === shown.length);
  expect(closed).toEqual(shown.map(({ id }) => id));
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

test("a lightbox never stretches a source pixel over multiple screen pixels by default", () => {
  const size = { width: 1200, height: 720 };
  expect(previewLimits(undefined, 1)).toEqual({});
  expect(previewLimits(size, 1)).toEqual({ maxWidth: 1200, maxHeight: 720 });
  expect(previewLimits(size, 1.25)).toEqual({ maxWidth: 960, maxHeight: 576 });
  expect(previewLimits(size, 2)).toEqual({ maxWidth: 600, maxHeight: 360 });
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
      [originalImageAddress]: imageResponse,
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

  // The viewer fills the window below the live workspace and window controls.
  const checkPreviewSize = (width: number, height: number) => {
    const bar = app.layout("id:title-bar")!;
    expect(bar).toMatchObject({ x: 0, y: 0, width, hidden: false });
    expect(app.layout("id:window-maximize")).toMatchObject({
      y: 0,
      height: bar.height,
      clipped: false,
    });
    expect(app.layout("id:image-lightbox")).toMatchObject({
      x: 0,
      y: bar.height,
      width,
      height: height - bar.height,
    });
    const toolbar = app.layout("id:image-lightbox-toolbar")!;
    expect(toolbar).toMatchObject({ x: 0, y: bar.height, width });
    const close = app.layout("id:image-lightbox-close")!;
    const save = app.layout("id:image-save")!;
    expect(close.hidden).toBe(false);
    expect(close.x + close.width).toBe(width - 14);
    expect(close.y).toBe(toolbar.y + 8);
    expect(close.x).toBeGreaterThan(save.x + save.width);
    const image = app.layout("id:image-lightbox-preview")!;
    expect(image).toMatchObject({
      x: 14,
      y: toolbar.y + toolbar.height + 14,
      width: width - 28,
    });
    expect(image.y + image.height).toBe(height - 14);
  };

  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox-preview");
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

test("the image viewer leaves the title bar interactive and keeps keyboard input out of chat", async () => {
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: { body: { messages: [photo] } },
      [imageAddress]: imageResponse,
      [originalImageAddress]: imageResponse,
    },
  });
  await app.type("id:composer", "draft");
  await app.waitFor("id:image-open");
  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox-preview");

  // The headless runner can hover native window controls but does not
  // implement the window manager's maximize and restore actions.
  await app.hover("id:window-maximize");
  await app.waitFor("text:" + zh.window.maximize);
  await app.hover("id:image-lightbox-stage");
  await app.keyboard.press("Shift+Tab");
  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  expect(app.texts()).toContain("75%");
  await app.setViewport(1600, 1000);
  await app.setViewport(1170, 780);
  expect(app.texts()).toContain("75%");
  expect(app.shows("id:image-lightbox-preview")).toBe(true);

  await app.keyboard.press("Escape");
  expect(app.shows("id:image-lightbox")).toBe(false);
  expect(app.window("main").state()?.visible).toBe(true);
  await app.keyboard.press("x");
  expect(app.value("id:composer")).toBe("draftx");

  await app.press("id:image-open");
  await app.waitFor("id:image-lightbox-preview");
  await app.press("id:add");
  await app.waitFor("id:server");
  expect(app.shows("id:image-lightbox")).toBe(false);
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
    const bar = app.layout("id:title-bar")!;
    const close = app.layout("id:image-lightbox-close")!;
    expect(close).toMatchObject({
      x: width - 14 - close.width,
      y: bar.height + 8,
      hidden: false,
    });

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
