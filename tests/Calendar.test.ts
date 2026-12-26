import { expect, test } from "nsh/test";
import {
  AccountCalendar,
  calendarChanges,
  calendarDayList,
  calendarList,
  calendarProblem,
  outlookAddress,
  syncCalendar,
} from "../src/calendar";
import {
  calendarDay,
  CalendarFailure,
  exchangeEvent,
  parseExchange,
  ewsEndpoint,
  type CalendarEvent,
} from "../src/exchange";
import { Client, RequestError } from "../src/protocol";
import { boundedNumber, parsePreferences } from "../src/preferences";
import { parsePhoneLink, phoneShortcut, clipboardRequest } from "../src/phone";
import { pdfLinks } from "../src/pdfPreview";
import { logEntries } from "../src/logger";

const now = new Date(2026, 2, 1, 10, 30);
const day = calendarDay(now);
const user = { Enabled: true, Exchange_Url: "mail.example.test/tenant/EWS/exchange.asmx/ews/" };
const old = { Enabled: true, Exchange_Url: "https://legacy.example.test" };
const entry = (id: string, ext?: string): CalendarEvent => ({
  id,
  externalId: ext,
  subject: "Private meeting",
  description: "Confidential notes",
  busy: true,
  startTime: now.toISOString(),
  endTime: new Date(now.getTime() + 3600000).toISOString(),
  reminderMinutesBeforeStart: 15,
});

const row = (e: CalendarEvent) => ({ ...e, _id: e.id });
const response = (items: CalendarEvent[]) => ({ success: true, data: items.map(row) });
const controller = () => new AbortController().signal;

test("Outlook discovery honors the server generation, endpoint prefix and local midnight", () => {
  expect(outlookAddress("7.7.9", user, old)).toBe(
    "https://legacy.example.test/ews/exchange.asmx",
  );

  expect(outlookAddress("7.8", user, old)).toBe(
    "https://mail.example.test/tenant/ews/exchange.asmx",
  );

  expect(outlookAddress("9.1.0", undefined, old)).toBe("");

  expect(ewsEndpoint("mail.test:8443/base/EWs/Exchange.ASMX")).toBe(
    "https://mail.test:8443/base/ews/exchange.asmx",
  );

  for (const value of [
    "file:///file",
    "https://a:b@host",
    "ftp://host",
    "https://host?url=mail",
    "bad host",
    "javascript:invalid",
  ]) {
    let blocked = false;
    try {
      ewsEndpoint(value);
    } catch {
      blocked = true;
    }

    expect(blocked).toBe(true);
  }

  expect(new Date(day.start).getDate()).toBe(1);
  expect(new Date(day.start).getHours()).toBe(0);
  expect(new Date(day.end).getHours()).toBe(23);
  expect(new Date(day.next).getDate()).toBe(2);
  expect(Date.parse(day.next) - Date.parse(day.end)).toBe(1);
});

test("Exchange accepts a complete empty folder and rejects partial, faulty and malformed SOAP responses", () => {
  const start =
    '<FindItemResponseMessage ResponseClass="Success"><ResponseCode>NoError</ResponseCode><RootFolder IncludesLastItemInRange="true" TotalItemsInView="0"><Items>';
  const end = "</Items></RootFolder></FindItemResponseMessage>";
  expect(parseExchange(start + end, "FindItem")).toEqual([]);

  for (const bad of [
    start.replace("true", "false") + end,
    start.replace('"0"', '"1"') + end,
    start.replace(' TotalItemsInView="0"', "") + end,
    start.replace('"0"', '""') + end,
    start + "<Unknown/>" + end,
    start.replace("Success", "Error") + end,
    start,
    start + "<CalendarItem/>" + end,
    "<Fault/>",
    "<!DOCTYPE x>" + start + end,
  ]) {
    let rejected = false;
    try {
      parseExchange(bad, "FindItem");
    } catch {
      rejected = true;
    }

    expect(rejected).toBe(true);
  }

  const xml =
    '<GetItemResponseMessage ResponseClass="Success"><ResponseCode>NoError</ResponseCode><Items><CalendarItem><ItemId Id="one"/><Subject>A &amp; B</Subject><Start>' +
    day.start +
    "</Start><End>" +
    day.end +
    "</End><IsCancelled>true</IsCancelled><LegacyFreeBusyStatus>Tentative</LegacyFreeBusyStatus></CalendarItem></Items></GetItemResponseMessage>";
  const parsed = exchangeEvent(parseExchange(xml, "GetItem")[0]);

  expect(parsed).toMatchObject({
    id: "one",
    subject: "A & B",
    description: "",
    isCanceled: true,
    busy: false,
  });
});

test("calendar changes use native event IDs, deduplicate external records and skip unchanged values", () => {
  const local = [
    entry("rc1", "E1"),
    entry("rc2", "E2"),
    entry("duplicate", "E2"),
    entry("rc4", "E4"),
    entry("local"),
  ];

  const remote = [{ ...entry("E1"), subject: "Updated" }, entry("E2"), entry("E3")];
  const writes = calendarChanges(local, remote, "7.5.0", now);
  expect(writes.map((v) => v.action)).toEqual(["update", "import", "delete", "delete"]);

  expect(writes[0].data).toMatchObject({
    eventId: "rc1",
    subject: "Updated",
    busy: true,
    endTime: remote[0].endTime,
  });

  expect(writes[1].data.externalId).toBe("E3");
  expect(writes.slice(2).map((v) => v.data.eventId)).toEqual(["duplicate", "rc4"]);
  expect(calendarChanges(local, remote, "7.4.9", now)[0].data.busy).toBe(undefined);
  expect(calendarChanges(local, remote, "7.4.9", now)[1].data.endTime).toBe(undefined);

  expect(
    calendarChanges(
      remote.map((v) => ({ ...v, id: "rc" + v.id, externalId: v.id })),
      remote,
      "9.1",
      now,
    ),
  ).toEqual([]);

  expect(calendarChanges(local, [], "9.1", now).some((v) => v.data.eventId === "local")).toBe(
    false,
  );
});

test("calendar writes are blocked on an incomplete side and resume without retrying successful items", async () => {
  const performed: string[] = [];
  const request: Client["calendarRequest"] = async (action) => {
    performed.push(action);

    return { ...response([entry("rc", "gone")]), hasMore: true };
  };

  const partial = await syncCalendar(request, now, "9.1", controller(), async () => []).catch(
    calendarProblem,
  );

  expect(partial).toBe("incomplete");
  const network = await syncCalendar(request, now, "9.1", controller(), async () => {
    throw new CalendarFailure("network");
  }).catch(calendarProblem);
  expect(network).toBe("network");
  expect(performed).toEqual(["list"]);
  const completed: string[] = [];
  const list: Client["calendarRequest"] = async (action, data) => {
    if (action === "list") {
      return response([entry("rc", "gone")]);
    }

    if (data.externalId === "bad") {
      throw new RequestError(400, "error.generic");
    }

    completed.push(action);

    return { success: true };
  };

  expect(
    await syncCalendar(list, now, "9.1", controller(), async () => [
      entry("bad"),
      entry("ok"),
    ]).catch(calendarProblem),
  ).toBe("partial");
  expect(completed).toEqual(["import"]);
  expect(await syncCalendar(list, now, "9.1", controller(), async () => [])).toBe(1);
  expect(completed).toEqual(["import", "delete"]);

  expect(
    await calendarList(async () => ({ success: true, data: null }), now, controller()).catch(
      calendarProblem,
    ),
  ).toBe("incomplete");
  expect(calendarProblem(new RequestError(401, "error.account"))).toBe("unauthorized");
  expect(calendarProblem(new CalendarFailure("authentication"))).toBe("authentication");
  expect(calendarProblem(new CalendarFailure("certificate"))).toBe("certificate");
});

test("concurrent manual calendar syncs share one trailing run and never reuse credentials after rebinding", async () => {
  const client = Client.fromSession("https://a.test/sub", "alpha", "fixture-only");
  let reads = 0;
  let release!: () => void;
  const processed: string[] = [];
  client.calendarRequest = async () => response([]);
  const cal = new AccountCalendar(client, client.base + "|alpha", async (url, credentials) => {
    reads++;
    processed.push(url);

    if (reads === 2) {
      await new Promise<void>((ok) => {
        release = ok;
      });
    }

    if (!credentials.login) {
      throw Error("missing login");
    }

    return [];
  });

  await cal.bind("9.1.0", user);
  await cal.connect({ login: "private-login", password: "private-pass" }, false);
  expect(cal.ready()).toBe(true);
  const first = cal.sync();
  const rest = [cal.sync(), cal.sync(), cal.sync()];
  await Promise.resolve();
  release();
  await Promise.all([first, ...rest]);
  expect(reads).toBe(3);
  await cal.bind("9.1.0", old);
  expect(cal.ready()).toBe(false);
  await cal.sync();
  expect(processed).toHaveLength(3);
  await cal.close();
  expect(JSON.stringify(logEntries())).not.toContain("private-pass");
  expect(JSON.stringify(logEntries())).not.toContain("private-login");
});

test("numeric settings clamp only valid integer input and keep policy separate", () => {
  expect(boundedNumber("calendarMinutes", "0")).toBe(1);
  expect(boundedNumber("calendarMinutes", "80")).toBe(60);
  expect(boundedNumber("documentLimit", "0")).toBe(1);
  expect(boundedNumber("calendarMinutes", "3.5")).toBe(undefined);
  expect(boundedNumber("documentLimit", "x")).toBe(undefined);

  expect(
    parsePreferences({ calendarMinutes: 0, documentLimit: 1000, credential: "ignored" }),
  ).toEqual({
    calendarMinutes: "1",
    documentLimit: "8",
  });
});

test("phone URI and clipboard parsing preserve parameters and reject command-line switches and arbitrary text", () => {
  const raw = "tel:%2B44%20(0)20%20123%204567;ext=12";
  expect(parsePhoneLink(raw)).toEqual({ number: "+44201234567;ext=12", rawUri: raw });
  expect(parsePhoneLink("callto://12345")?.number).toBe("12345");
  expect(parsePhoneLink("tel:１２３%20x99")?.number).toBe("123");
  expect(parsePhoneLink("tel:12%23")?.number).toBe("12#");

  for (const bad of [
    "--dial=123",
    "tel:broken",
    "callto:%zz",
    "https://test/123",
    "tel:123;arg=https://abc",
    "tel:1%0a2",
    "tel:1+234",
  ]) {
    expect(parsePhoneLink(bad)).toBe(null);
  }

  expect(clipboardRequest("123 ext 99").number).toBe("123");
  expect(clipboardRequest("tel:1").number).toBe("1");

  for (const text of ["12", "a1b2c3", "1".repeat(257)]) {
    expect(clipboardRequest(text)).toEqual({ rawUri: "", number: "" });
  }

  expect(phoneShortcut("mod+c")).toBe("");
  expect(phoneShortcut("shift+mod+k")).toBe("mod+shift+k");
  expect(phoneShortcut("a".repeat(65))).toBe("");
});

test("PDF link extraction rejects local commands, credentials and nested documents", () => {
  const links = pdfLinks(
    "1 Annotation https://example.org/one\n1 Annotation file:///bad\n2 Annotation https://site/next.pdf?x=1\n3 Annotation https://a:b@host/",
  );

  expect([...links]).toEqual([[1, ["https://example.org/one"]]]);
});

test("calendar cancellation stops in-flight Exchange data from reaching a rebound account", async () => {
  const client = Client.fromSession("https://a.test/sub", "alpha", "fixture-only");
  let writes = 0;
  let finish!: (value: CalendarEvent[]) => void;
  let cancellation: AbortSignal | undefined;
  client.calendarRequest = async () => {
    writes++;
    return response([]);
  };

  const cal = new AccountCalendar(client, client.base + "|alpha", (_, __, ___, signal) => {
    cancellation = signal;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });

  await cal.bind("9.1", user);
  const connecting = cal.connect({ login: "a", password: "test-password" }, false);
  await Promise.resolve();
  await cal.bind("9.1", old);
  expect(cancellation?.aborted).toBe(true);
  finish([entry("stale")]);
  await connecting;
  expect(cal.ready()).toBe(false);
  expect(cal.busy()).toBe(false);
  expect(writes).toBe(0);
  await cal.close();
});

test("calendar diagnostics expose only the failing service, operation and category", async () => {
  const client = Client.fromSession("https://a.test/sub", "alpha", "fixture-only");
  const cal = new AccountCalendar(client, client.base + "|alpha", async () => [
    entry("confidential-id"),
  ]);

  client.calendarRequest = async () => {
    throw Object.assign(new Error("Private meeting, confidential-id, private-login"), {
      status: 503,
    });
  };

  await cal.bind("9.1", user);
  await cal.connect({ login: "private-login", password: "not-for-logs" }, false);
  expect(cal.issue()).toBe("network");
  const output = JSON.stringify(logEntries());
  expect(output).toContain("Calendar workspace list: network");

  for (const sensitive of [
    "Private meeting",
    "confidential-id",
    "private-login",
    "not-for-logs",
    "mail.example.test",
  ]) {
    expect(output).not.toContain(sensitive);
  }

  await cal.close();
});

test("canceled Exchange meetings are excluded from import and removed when previously synced", async () => {
  const canceled = { ...entry("E-cancel"), isCanceled: true };
  const active = entry("E-active");
  const writes = calendarChanges(
    [entry("rc-old", "E-cancel")],
    [canceled, active],
    "9.1.0",
    now,
  );

  expect(writes.map((w) => w.action)).toEqual(["import", "delete"]);
  expect(writes[0].data.externalId).toBe("E-active");
  expect(writes[1].data.eventId).toBe("rc-old");
});

test("calendarDayList filters out adjacent-day events across non-UTC timezones", async () => {
  const yesterday = new Date(Date.parse(day.start) - 3600_000).toISOString();
  const tomorrow = new Date(Date.parse(day.next) + 3600_000).toISOString();
  const req: Client["calendarRequest"] = async () =>
    response([
      { ...entry("prev"), startTime: yesterday, endTime: day.start },
      entry("today"),
      { ...entry("next"), startTime: tomorrow, endTime: undefined },
    ]);

  const list = await calendarDayList(req, now, controller());
  expect(list.map((e) => e.id)).toEqual(["today"]);
});
