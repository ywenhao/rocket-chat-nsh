import { expect, test, type OpenOptions } from "nsh/test";
import zh from "../locales/zh-CN.json";
import { parsePlacement } from "../src/desktop";
import { preferenceFiles } from "../src/preferenceFiles";
import { migratePreferences } from "../src/preferences";
import { parseLoginLink } from "../src/accountLinks";
import { Workspace } from "../src/workspace";
import { displayMessage, messageDocument, messageSource, taskUpdate } from "../src/richText";
import { RequestError } from "../src/protocol";
import {
  desktop,
  preferences,
  signedIn,
  v1,
  user,
  imageResponse,
  routes,
  login,
  enterpriseLicense,
  restoredWorkspaceNavigation,
} from "./appTestHarness";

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
  await app.clock!.fastForward(3500);
  await app.clock!.fastForward(10500);
  await app.clock!.fastForward(30000);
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
  await app.clock!.fastForward(15500);
  expect(polls).toBe(2);
  await app.press("id:service-report");
  await app.waitFor("id:report-sample");
  await app.type("id:report-department", "desk");
  await app.press("id:report-search");
  await app.waitFor("text:desk");
  expect(app.texts()).toContain(zh.admin.checkTotal);
  await app.clock!.fastForward(17000);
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

test("restores the saved outer window size without adding GTK frame insets", async () => {
  const size = { width: 940, height: 610 };
  const placement = { mode: "normal", bounds: { origin: { x: 12, y: 20 }, size } };
  const app = await desktop({
    platform: "linux",
    width: 1168,
    height: 778,
    storage: { "windowPlacement:v1": JSON.stringify(placement) },
  });

  await app.waitFor("id:server");
  expect(app.window("main").state()?.placement.bounds.size).toEqual(size);
});

test("quit retries the current window placement after a failed disk write", async () => {
  const attempts: string[] = [];
  const app = await desktop({
    platform: "linux",
    clock: {},
    modules: {
      nsh: {
        "Storage.setItem": (key: string, value: string) => {
          if (key === "windowPlacement:v1") {
            attempts.push(value);
            if (attempts.length === 1) {
              throw new Error("simulated disk full");
            }
          }
        },
      },
    },
  });

  await app.waitFor("id:server");
  await app.setViewport(923, 673);
  await app.clock!.fastForward(650);
  expect(attempts).toHaveLength(1);
  await app.quitRequest();
  await app.waitUntil(() => app.quit());
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  expect(JSON.parse(attempts[1]).bounds.size).toEqual({ width: 923, height: 673 });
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
