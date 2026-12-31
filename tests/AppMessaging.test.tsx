import { readFile, unlink, writeFile } from "fs/promises";
import type { SaveFileOptions } from "nsh/desktop";
import { expect, test, type App, type OpenOptions } from "nsh/test";
import zh from "../locales/zh-CN.json";
import config from "../nsh.json";
import { type DownloadItem } from "../src/downloads";
import {
  encryptE2EContent,
  encryptPrivateKeyJwk,
  generateRoomSessionKey,
  generateUserKeyPair,
  wrapRoomKeyForPublicKey,
} from "../src/e2e";
import {
  hostPlatform,
  fixtureFile,
  desktop,
  preferences,
  signedIn,
  v1,
  user,
  png,
  routes,
  login,
  providerRoute,
  messageSearchRoute,
  searchDesktop,
} from "./appTestHarness";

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

test("scrolling to the start requests older messages once even with a repeated cursor", async () => {
  const history = Array.from({ length: 100 }, (_, i) => ({
    _id: "page-" + i,
    rid: "one",
    msg: "Row " + i,
    ts: 10000 + 100 * i,
    u: user,
  }));
  const requests: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.history?*"]: (req) => {
        const previous = new URL(req.url).searchParams.get("previous") || "";
        requests.push(previous);
        return previous === "15000"
          ? { body: { messages: history.slice(0, 50) } }
          : { body: { messages: history.slice(50), cursor: { previous: "15000" } } };
      },
    },
  });

  await app.waitFor("id:message-page-99");
  await app.wheel("id:timeline", { y: -12000 });
  await app.waitUntil(() => requests.length >= 3);
  await app.waitFor("id:message-page-50");
  await app.wheel("id:timeline", { y: -12000 });
  await app.waitFor("id:message-page-0");
  await app.wait(650);
  expect(requests).toEqual(["", "15001", "15000"]);
  expect(app.shows("id:older")).toBe(false);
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
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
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

  expect(app.shows("id:sidebar-app-version")).toBe(true);
  expect(app.texts()).toContain(`v${config.version}`);
  await app.press("id:sidebar-app-version");
  expect(app.openedUrls()).toEqual(["https://github.com/ywenhao/rocket-chat-nsh/releases"]);
  expect(app.shows("id:account-menu")).toBe(false);
  await app.type("id:composer", "Unsent draft before updating");
  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.press("id:diag-tab-about");
  expect(app.texts().some((text) => text.includes("NSH 0.12.0"))).toBe(true);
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
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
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

test("checks updates silently in background, shows sidebar circular progress icon, changelog dialog, and restarts from ready checkmark", async () => {
  let checks = 0;
  let installs = 0;
  let resolveDownload!: () => void;
  let rejectDownload!: (error: Error) => void;
  let attempt = 0;

  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => {
          checks++;
          return {
            version: "9.9.9",
            notes: "## Highlights\n\n- Faster rendering\n- Smooth background update",
            url: "https://github.com/ywenhao/rocket-chat-nsh/releases/tag/v9.9.9",
            canInstall: true,
            shell: false,
          };
        },

        downloadUpdate: () => {
          attempt++;
          return new Promise<void>((resolve, reject) => {
            resolveDownload = resolve;
            rejectDownload = reject;
          });
        },

        installAndRestart: () => {
          installs++;
        },
      },
    },
  });

  // Before the 15s initial auto-check delay, no update icon or dialog is shown.
  expect(checks).toBe(0);
  expect(app.shows("id:sidebar-update-button")).toBe(false);
  expect(app.shows("id:update-changelog-dialog")).toBe(false);

  // Trigger the silent startup update check after 15s: shows sidebar icon without auto-opening a popup.
  await app.clock!.fastForward(15_000);
  await app.waitFor("id:sidebar-update-button");
  expect(checks).toBe(1);
  expect(app.shows("id:update-changelog-dialog")).toBe(false);
  expect(app.shows("id:sidebar-update-popover")).toBe(false);

  // Hovering the sidebar update icon reveals an interactive popover with changelog notes and release link.
  await app.hover("id:sidebar-update-button");
  await app.clock!.fastForward(250);
  await app.waitFor("id:sidebar-update-popover");
  expect(app.shows("id:sidebar-update-popover-notes")).toBe(true);
  expect(app.shows("id:sidebar-update-popover-link")).toBe(true);
  expect(app.texts().some((text) => text.includes("9.9.9"))).toBe(true);

  // Moving into the popover and clicking the bottom release link opens the release page and closes the popover.
  await app.hover("id:sidebar-update-popover-link");
  expect(app.shows("id:sidebar-update-popover")).toBe(true);
  await app.press("id:sidebar-update-popover-link");
  await app.waitUntil(() => !app.shows("id:sidebar-update-popover"));
  expect(app.openedUrls()).toEqual([
    "https://github.com/ywenhao/rocket-chat-nsh/releases/tag/v9.9.9",
  ]);

  // Clicking the sidebar update icon opens the changelog dialog with release notes.
  await app.press("id:sidebar-update-button");
  await app.waitFor("id:update-changelog-dialog");
  expect(app.shows("id:changelog-notes")).toBe(true);
  expect(app.texts().some((text) => text.includes("9.9.9"))).toBe(true);

  // Clicking Update starts downloading in background and closes the changelog dialog immediately.
  await app.press("id:changelog-update-start");
  await app.waitUntil(() => !app.shows("id:update-changelog-dialog"));
  expect(app.shows("id:sidebar-update-ring-indeterminate")).toBe(true);

  // Failed background download resets to retryable state and reveals error when reopened.
  rejectDownload(new Error("network drop"));
  await app.waitUntil(() => !app.shows("id:sidebar-update-ring-indeterminate"));
  await app.type("id:composer", "Draft kept before sidebar update restart");
  await app.press("id:sidebar-update-button");
  await app.waitFor("id:changelog-update-error");
  expect(attempt).toBe(1);

  // Retrying download closes dialog, downloads in background, and transitions icon to checkmark when complete.
  await app.press("id:changelog-update-start");
  await app.waitUntil(() => !app.shows("id:update-changelog-dialog"));
  expect(app.shows("id:sidebar-update-ring-indeterminate")).toBe(true);
  resolveDownload();
  await app.waitFor("id:sidebar-update-ready");

  // Checking the same version again keeps its verified download.
  await app.clock!.fastForward(4 * 60 * 60 * 1000);
  await app.waitUntil(() => checks === 2);
  expect(attempt).toBe(2);
  expect(app.shows("id:sidebar-update-ready")).toBe(true);

  // Hovering the ready update icon shows the ready title and closes cleanly on Escape.
  await app.hover("id:sidebar-update-button");
  await app.clock!.fastForward(250);
  await app.waitFor("id:sidebar-update-popover-title");
  expect(app.texts()).toContain(zh.update.popoverReady);
  expect(app.shows("id:sidebar-update-popover-link")).toBe(true);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:sidebar-update-popover"));

  // Clicking the ready checkmark icon directly saves drafts and restarts into the new version.
  await app.press("id:sidebar-update-button");
  await app.waitUntil(() => installs === 1);
  expect(JSON.stringify(app.storage())).toContain("Draft kept before sidebar update restart");
  expect(app.shows("id:update-changelog-dialog")).toBe(false);
});

async function downloadFirstSidebarUpdate(app: App) {
  await app.clock!.fastForward(15_000);
  await app.waitFor("id:sidebar-update-button");
  await app.press("id:sidebar-update-button");
  await app.press("id:changelog-update-start");
  await app.waitFor("id:sidebar-update-ready");
}

test("the update dialog keeps its actions in view when the window shrinks and grows", async () => {
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => ({
          version: "9.9.9",
          notes: "- Release note\n".repeat(120),
          canInstall: true,
        }),
        downloadUpdate: () => {},
      },
    },
  });
  await app.clock!.fastForward(15_000);
  await app.press("id:sidebar-update-button");
  await app.waitFor("id:changelog-update-start");

  const initial = app.layout("id:changelog-update-start")!;
  const { width, height } = config.window.minSize;
  await app.setViewport(width, height);
  for (const id of ["changelog-close", "changelog-update-skip", "changelog-update-start"]) {
    const button = app.layout("id:" + id)!;
    expect(button).toMatchObject({ clipped: false, hidden: false });
    expect(button.x + button.width).toBeLessThanOrEqual(width);
    expect(button.y + button.height).toBeLessThanOrEqual(height);
  }

  await app.setViewport(1170, 780);
  expect(app.layout("id:changelog-update-start")!.y).toBe(initial.y);
  await app.setViewport(width, height);
  await app.press("id:changelog-update-start");
  await app.waitUntil(() => !app.shows("id:update-changelog-dialog"));
});

for (const failure of ["draft autosave", "late draft edit", "session save"]) {
  test(`a failed ${failure} pauses the update and retry saves before restarting`, async () => {
    const draft = failure !== "session save";
    const key = draft
      ? "drafts:v1:" + encodeURIComponent("https://chat.example.org/tenant|me")
      : "sessions";
    let fail = false;
    let saved = "";
    let finishAutosave: (() => void) | undefined;
    let downloads = 0;
    const installs: string[] = [];
    const app = await signedIn({
      clock: {},
      modules: {
        nsh: {
          "Storage.setItem": (name: string, value: string) => {
            if (name !== key) {
              return;
            }

            if (!fail) {
              saved = value;
              return;
            }

            if (draft && !finishAutosave) {
              return new Promise<void>((resolve, reject) => {
                finishAutosave =
                  failure === "late draft edit"
                    ? resolve
                    : () => reject(new Error("simulated disk full"));
              });
            }

            throw new Error("simulated disk full");
          },
        },
        "nsh/updater": {
          shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
          checkForUpdate: () => ({ version: "9.9.9", canInstall: true }),
          downloadUpdate: () => {
            downloads++;
          },
          installAndRestart: () => {
            installs.push(saved);
          },
        },
      },
    });

    await downloadFirstSidebarUpdate(app);
    fail = true;
    if (draft) {
      await app.type("id:composer", "Keep this draft");
      await app.clock!.fastForward(400);
      await app.waitUntil(() => !!finishAutosave);
    } else {
      await app.press("id:room-two");
      await app.waitFor("text:" + zh.error.saveLocal);
    }

    await app.press("id:sidebar-update-button");
    if (draft) {
      await app.waitUntil(() => !app.enabled("id:sidebar-update-button"));
      expect(installs).toHaveLength(0);
      if (failure === "late draft edit") {
        await app.type("id:composer", " and this edit");
      }
      finishAutosave!();
    }

    await app.waitFor("text:" + zh.update.saveFailed);
    expect(installs).toHaveLength(0);
    expect(app.enabled("id:changelog-update-install")).toBe(true);
    fail = false;
    await app.press("id:changelog-update-install");
    await app.waitUntil(() => installs.length === 1);
    expect(downloads).toBe(1);
    if (draft) {
      expect(installs[0]).toContain(
        failure === "late draft edit" ? "and this edit" : "Keep this draft",
      );
    } else {
      expect(JSON.parse(installs[0]).sessions[0].roomId).toBe("two");
    }
  });
}

test("update retry saves an unsent message without sending it again", async () => {
  let writable = false;
  let sends = 0;
  let saved = "";
  const installs: string[] = [];
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      ["POST " + v1 + "chat.sendMessage"]: () => {
        sends++;
        return { error: "network" };
      },
    },
    modules: {
      nsh: {
        "Storage.setItem": (key: string, value: string) => {
          if (key.startsWith("outbox:v1:")) {
            if (!writable) {
              throw new Error("simulated disk full");
            }
            saved = value;
          }
        },
      },
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => ({ version: "9.9.9", canInstall: true }),
        downloadUpdate: () => {},
        installAndRestart: () => {
          installs.push(saved);
        },
      },
    },
  });

  await downloadFirstSidebarUpdate(app);
  await app.type("id:composer", "Keep in the outbox");
  await app.press("id:send");
  await app.waitFor("id:outbox-banner");
  await app.press("id:sidebar-update-button");
  await app.waitFor("text:" + zh.update.saveFailed);
  expect(installs).toHaveLength(0);

  writable = true;
  await app.press("id:changelog-update-install");
  await app.waitUntil(() => installs.length === 1);
  expect(JSON.parse(installs[0])[0]).toMatchObject({ rid: "one", text: "Keep in the outbox" });
  expect(sends).toBe(1);
});

test("a newer release refreshes the open update card and the checkmark downloads before restarting", async () => {
  let latest = "9.9.9";
  let selected = "";
  const downloads: string[] = [];
  const installs: string[] = [];
  let finish!: () => void;
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => {
          selected = latest;
          return { version: selected, notes: "Changes in " + selected, canInstall: true };
        },
        downloadUpdate: async () => {
          downloads.push(selected);
          if (downloads.length > 1) {
            await new Promise<void>((resolve) => {
              finish = resolve;
            });
          }
        },
        installAndRestart: () => {
          installs.push(selected);
        },
      },
    },
  });

  await downloadFirstSidebarUpdate(app);
  latest = "9.10.0";
  await app.hover("id:sidebar-update-button");
  await app.clock!.fastForward(250);
  await app.waitFor("text:Changes in 9.10.0");
  expect(app.texts()).toContain(zh.update.popoverNewer);
  expect(app.texts()).toContain(`v${config.version} → v9.10.0`);
  expect(app.texts()).not.toContain(zh.update.popoverReady);
  expect(app.shows("id:sidebar-update-ready")).toBe(true);
  expect(downloads).toEqual(["9.9.9"]);

  // The card is still open when the next scheduled check changes the target.
  latest = "9.10.1";
  await app.clock!.fastForward(4 * 60 * 60 * 1000);
  await app.waitFor("text:Changes in 9.10.1");
  expect(app.texts()).not.toContain("Changes in 9.10.0");
  await app.press("id:sidebar-update-popover-link");
  expect(app.openedUrls()).toEqual([
    "https://github.com/ywenhao/rocket-chat-nsh/releases/tag/v9.10.1",
  ]);

  await app.press("id:sidebar-update-button");
  await app.waitFor("id:sidebar-update-ring-indeterminate");
  expect(app.shows("id:update-changelog-dialog")).toBe(false);
  expect(app.shows("id:sidebar-update-ready")).toBe(false);
  expect(downloads).toEqual(["9.9.9", "9.10.1"]);
  expect(installs).toEqual([]);
  finish();
  await app.waitFor("id:sidebar-update-ready");
  expect(installs).toEqual([]);
  await app.press("id:sidebar-update-button");
  await app.waitUntil(() => installs.length === 1);
  expect(installs).toEqual(["9.10.1"]);
});

test("a checkmark click waits for an in-flight refresh and never installs a superseded download", async () => {
  let checks = 0;
  let downloads = 0;
  let installs = 0;
  let resume!: () => void;
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: async () => {
          checks++;
          if (checks === 2) {
            await new Promise<void>((resolve) => {
              resume = resolve;
            });
          }
          return { version: checks === 1 ? "9.9.9" : "10.0.0", canInstall: true };
        },
        downloadUpdate: () => {
          downloads++;
          if (downloads === 2) {
            throw new Error("Download interrupted");
          }
        },
        installAndRestart: () => {
          installs++;
        },
      },
    },
  });

  await downloadFirstSidebarUpdate(app);
  await app.clock!.fastForward(4 * 60 * 60 * 1000);
  await app.waitUntil(() => checks === 2);
  await app.hover("id:sidebar-update-button");
  await app.clock!.fastForward(250);
  await app.press("id:sidebar-update-button");
  await app.press("id:sidebar-update-button");
  expect(checks).toBe(2);
  expect(downloads).toBe(1);
  expect(installs).toBe(0);
  resume();
  await app.waitUntil(() => downloads === 2);
  await app.waitUntil(() => !app.shows("id:sidebar-update-ready"));
  await app.press("id:sidebar-update-button");
  await app.waitFor("text:" + zh.update.downloadFailed);
  expect(app.shows("id:changelog-update-install")).toBe(false);
  await app.press("id:changelog-update-start");
  await app.waitFor("id:sidebar-update-ready");
  expect(downloads).toBe(3);
  expect(installs).toBe(0);
});

test("a failed recheck preserves the ready update, and About offers a newer one for download only", async () => {
  let latest = "9.9.9";
  let downloads = 0;
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => {
          if (!latest) {
            throw new Error("Offline");
          }
          return { version: latest, canInstall: true };
        },
        downloadUpdate: () => {
          downloads++;
        },
      },
    },
  });

  await downloadFirstSidebarUpdate(app);
  latest = "";
  await app.hover("id:sidebar-update-button");
  await app.clock!.fastForward(250);
  await app.waitFor("text:" + zh.update.popoverReady);
  expect(app.requests().some((request) => request.url.includes("api.github.com"))).toBe(false);
  await app.keyboard.press("Escape");

  await preferences(app);
  await app.press("id:settings-diagnostics");
  await app.press("id:diag-tab-about");
  await app.waitFor("id:update-install");
  latest = "9.10.0";
  await app.press("id:update-check");
  await app.waitFor("id:update-download");
  expect(app.shows("id:update-install")).toBe(false);
  expect(app.texts()).not.toContain(zh.update.ready);
  await app.press("id:update-download");
  await app.waitFor("id:update-install");
  expect(downloads).toBe(2);
});

test("a direct checkmark click refreshes without hovering and respects a withdrawn update", async () => {
  let latest = "9.9.9";
  let selected = "";
  let installs = 0;
  const downloads: string[] = [];
  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => {
          selected = latest;
          return selected ? { version: selected, canInstall: true } : null;
        },
        downloadUpdate: () => {
          downloads.push(selected);
        },
        installAndRestart: () => {
          installs++;
        },
      },
    },
  });

  await downloadFirstSidebarUpdate(app);
  latest = "9.10.0";
  await app.press("id:sidebar-update-button");
  await app.waitUntil(() => downloads.length === 2);
  expect(downloads).toEqual(["9.9.9", "9.10.0"]);
  expect(installs).toBe(0);
  expect(app.shows("id:update-changelog-dialog")).toBe(false);

  latest = "";
  await app.waitFor("id:sidebar-update-ready");
  await app.press("id:sidebar-update-button");
  await app.waitUntil(() => !app.shows("id:sidebar-update-button"));
  expect(installs).toBe(0);
  expect(downloads.length).toBe(2);
});

test("skipping an update from the changelog dialog hides the sidebar icon across periodic checks until a newer release arrives", async () => {
  let latest = "9.9.9";
  let checks = 0;

  const app = await signedIn({
    clock: {},
    modules: {
      "nsh/updater": {
        shellInfo: { version: config.version, nshVersion: "0.12.0", packages: false },
        checkForUpdate: () => {
          checks++;
          return {
            version: latest,
            notes: "Release " + latest,
            url: "https://github.com/ywenhao/rocket-chat-nsh/releases/tag/v" + latest,
            canInstall: true,
            shell: false,
          };
        },
      },
    },
  });

  await app.clock!.fastForward(15_000);
  await app.waitFor("id:sidebar-update-button");
  await app.press("id:sidebar-update-button");
  await app.waitFor("id:update-changelog-dialog");
  await app.press("id:changelog-update-skip");
  await app.waitUntil(() => !app.shows("id:update-changelog-dialog"));
  expect(app.shows("id:sidebar-update-button")).toBe(false);

  // Next 4-hour periodic check for the same skipped version keeps the icon hidden.
  await app.clock!.fastForward(4 * 60 * 60 * 1000);
  await app.waitUntil(() => checks === 2);
  expect(app.shows("id:sidebar-update-button")).toBe(false);

  // A newer release re-shows the sidebar update icon.
  latest = "9.9.10";
  await app.clock!.fastForward(4 * 60 * 60 * 1000);
  await app.waitFor("id:sidebar-update-button");
  expect(checks).toBe(3);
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

test("hides read receipts in the message menu when the workspace omits the settings", async () => {
  const app = await signedIn();
  await app.hover("id:message-a");
  await app.press("id:message-more");
  await app.waitFor("id:copy-text");
  expect(app.shows("id:read-receipts")).toBe(false);
  expect(app.requests().some((req) => req.url.includes("chat.getMessageReadReceipts"))).toBe(
    false,
  );
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:message-more-menu"));
});

test("closes read receipts when the refreshed room requires federated receipt support", async () => {
  let federated = false;
  const app = await signedIn({
    clock: {},
    network: {
      ...routes,
      [v1 + "rooms.get"]: () => ({
        body: { update: [{ _id: "one", t: "c", name: "Lobby", federated }] },
      }),
      [v1 + "settings.public?*"]: {
        body: {
          settings: [
            { _id: "Message_Read_Receipt_Enabled", value: true },
            { _id: "Message_Read_Receipt_Store_Users", value: true },
          ],
        },
      },
      [v1 + "chat.getMessageReadReceipts?messageId=a"]: { body: { receipts: [] } },
    },
  });

  await app.hover("id:message-a");
  await app.press("id:message-more");
  await app.press("id:read-receipts");
  await app.waitFor("id:receipts-dialog");
  await app.setNetworkState({ kind: "none" });
  federated = true;
  await app.setNetworkState({ kind: "wifi" });
  await app.waitUntil(() => !app.shows("id:receipts-dialog"));
  await app.hover("id:message-a");
  await app.press("id:message-more");
  await app.waitFor("id:copy-text");
  expect(app.shows("id:read-receipts")).toBe(false);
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
      [v1 + "settings.public?*"]: (req) => {
        const ids = new URL(req.url).searchParams.get("_id")?.split(",");
        const settings = ["Message_Read_Receipt_Enabled", "Message_Read_Receipt_Store_Users"]
          .filter((id) => ids?.includes(id))
          .map((_id) => ({ _id, value: true }));
        return { body: { settings } };
      },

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

      [v1 + "chat.getMessageReadReceipts?messageId=m1"]: {
        body: {
          receipts: [
            { _id: "r1", ts: 150, user: { _id: "reader", username: "reader", name: "Reader" } },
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
  expect(app.requests().some((req) => req.url.includes("chat.getMessageReadReceipts"))).toBe(
    false,
  );
  await app.press("id:read-receipts");
  await app.waitFor("id:receipts-dialog");
  await app.waitFor("id:receipts-dialog >> text:Reader");
  await app.press("id:receipts-close");

  // Reply in DM opens DM with Bob
  await app.hover("id:message-m1");
  await app.press("id:message-more");
  await app.press("id:reply-dm");
  await app.waitUntil(() => createdDms.includes("bob"));
});
