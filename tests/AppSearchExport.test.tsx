import { unlink, writeFile } from "fs/promises";
import { expect, test } from "nsh/test";
import zh from "../locales/zh-CN.json";
import { parseWorkspaceAddresses } from "../src/workspaceAddresses";
import { shortNameTarget } from "../src/protocol";
import { writeExportParts, type ExportPart } from "../src/export";
import { transferProgress, type DownloadItem } from "../src/downloads";
import { findSidebarOffscreenUnreads } from "../src/Navigation";
import { RequestError, decodeMessage, type roomIndex } from "../src/protocol";
import {
  fixtureFile,
  desktop,
  preferences,
  signedIn,
  base,
  v1,
  user,
  png,
  imageResponse,
  originalImageAddress,
  photo,
  routes,
  login,
  enterpriseLicense,
} from "./appTestHarness";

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
