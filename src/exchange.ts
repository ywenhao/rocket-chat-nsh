import { SaxesParser } from "saxes";
import process from "process";
import { runPrivate } from "./nativeTools";

export type CalendarIssue =
  | "endpoint"
  | "credentials"
  | "keyring"
  | "authentication"
  | "network"
  | "certificate"
  | "incomplete"
  | "unauthorized"
  | "unavailable"
  | "partial"
  | "managed"
  | "tool";

export class CalendarFailure extends Error {
  readonly issue: CalendarIssue;

  constructor(issue: CalendarIssue) {
    super(issue);
    this.issue = issue;
  }
}

export interface ExchangeLogin {
  login: string;
  password: string;
}

export interface CalendarEvent {
  id: string;
  externalId?: string;
  subject: string;
  description: string;
  startTime: string;
  endTime?: string;
  reminderMinutesBeforeStart: number;
  busy: boolean;
  meetingUrl?: string;
  isAllDay?: boolean;
  isCanceled?: boolean;
}

export function ewsEndpoint(input: string) {
  const raw = input.trim();

  if (
    !raw ||
    /[\\?#\p{Cc}\s]/u.test(raw) ||
    /^(?:[a-z][\w+.-]*:)(?!\d+(?:\/|$)|\/\/)/i.test(raw)
  ) {
    throw new CalendarFailure("endpoint");
  }

  try {
    const url = new URL(raw.includes("://") ? raw : "https://" + raw);

    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !url.hostname
    ) {
      throw new Error();
    }

    let prefix = url.pathname.replace(/\/+$/, "");
    while (/\/(ews|exchange\.asmx)$/i.test(prefix)) {
      prefix = prefix.replace(/\/+(ews|exchange\.asmx)$/i, "");
    }

    return url.origin + prefix + "/ews/exchange.asmx";
  } catch {
    throw new CalendarFailure("endpoint");
  }
}

export function calendarDay(date: Date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);

  return {
    start: start.toISOString(),
    end: new Date(next.getTime() - 1).toISOString(),
    next: next.toISOString(),
  };
}

async function soap(
  endpoint: string,
  credentials: ExchangeLogin,
  operation: "GetItem" | "FindItem",
  body: string,
  signal: AbortSignal,
) {
  const { login, password } = credentials;

  if (
    !login.trim() ||
    !password.trim() ||
    login.includes(":") ||
    /\p{Cc}/u.test(login + password)
  ) {
    throw new CalendarFailure("credentials");
  }

  const xml =
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2013"/></s:Header><s:Body>' +
    body +
    "</s:Body></s:Envelope>";
  // curl handles the NTLM handshake and default OS certificate validation.
  // -q disables curlrc, URLs and credentials travel on stdin only. Never follow redirects.
  const input =
    "url = " +
    JSON.stringify(endpoint) +
    "\nuser = " +
    JSON.stringify(login.trim() + ":" + password) +
    "\ndata-raw = " +
    JSON.stringify(xml) +
    "\n";
  const result = await runPrivate(
    process.platform === "windows" ? "curl.exe" : "/usr/bin/curl",
    [
      "-q",
      "--silent",
      "--globoff",
      "--proto",
      "=https,http",
      "--ntlm",
      "--max-time",
      "12",
      "--max-filesize",
      "4194304",
      "--header",
      "Content-Type: text/xml; charset=utf-8",
      "--header",
      "SOAPAction: http://schemas.microsoft.com/exchange/services/2006/messages/" + operation,
      "--write-out",
      "\\n%{http_code}",
      "--config",
      "-",
    ],

    input,
    signal,
  ).catch((e) => {
    throw new CalendarFailure((e as { code?: string })?.code === "ENOENT" ? "tool" : "network");
  });

  const status = Number(result.output.slice(-3));

  if (result.code === 60 || result.code === 51 || result.code === 77) {
    throw new CalendarFailure("certificate");
  }

  if (status === 401 || status === 403) {
    throw new CalendarFailure("authentication");
  }

  if (result.code !== 0 || status !== 200) {
    throw new CalendarFailure("network");
  }

  return parseExchange(result.output.slice(0, -3).trim(), operation);
}

export function parseExchange(xml: string, operation: "GetItem" | "FindItem") {
  const items: Record<string, string>[] = [];
  const stack: string[] = [];
  let rejected = false;
  let roots = 0;
  let replies = 0;
  let successes = 0;
  let containers = 0;
  let total: number | undefined;
  let current: Record<string, string> | undefined;
  let field = "";
  let value = "";

  function invalid(): never {
    throw new CalendarFailure("incomplete");
  }

  try {
    const parser = new SaxesParser({ xmlns: true });
    parser.on("doctype", invalid);
    parser.on("opentag", (tag) => {
      const name = tag.local;
      const parent = stack.at(-1);
      stack.push(name);
      if (stack.length > 48) {
        invalid();
      }

      const attr = (key: string) => tag.attributes[key]?.value;
      if (name === "Fault") {
        invalid();
      }

      if (name === operation + "ResponseMessage") {
        if (attr("ResponseClass") !== "Success") {
          rejected = true;
        }

        replies++;
      }

      if (name === "RootFolder") {
        roots++;
        const count = attr("TotalItemsInView");

        if (
          operation !== "FindItem" ||
          parent !== "FindItemResponseMessage" ||
          attr("IncludesLastItemInRange") !== "true" ||
          !count ||
          !/^\d+$/.test(count)
        ) {
          invalid();
        }

        total = Number(count);
      }

      if (name === "Items") {
        if (parent !== (operation === "FindItem" ? "RootFolder" : "GetItemResponseMessage")) {
          invalid();
        }

        containers++;
      }

      if (parent === "Items" && name !== "CalendarItem") {
        invalid();
      }

      if (name === "CalendarItem") {
        if (current || parent !== "Items") {
          invalid();
        }

        current = {};
      }

      if (current && parent === "CalendarItem" && name === "ItemId") {
        if (current.ItemId) {
          invalid();
        }

        current.ItemId = attr("Id") ?? "";
      }

      field = name;
      value = "";
    });

    parser.on("text", (s) => {
      value += s;
    });

    parser.on("cdata", (s) => {
      value += s;
    });

    parser.on("closetag", (tag) => {
      stack.pop();

      if (tag.local === "ResponseCode") {
        if (value === "ErrorAccessDenied" || value === "ErrorInvalidCredentials") {
          throw new CalendarFailure("authentication");
        }

        if (stack.at(-1) !== operation + "ResponseMessage" || value !== "NoError") {
          invalid();
        }

        successes++;
      }

      if (
        current &&
        stack.at(-1) === "CalendarItem" &&
        field === tag.local &&
        [
          "Subject",
          "Body",
          "Start",
          "End",
          "ReminderMinutesBeforeStart",
          "LegacyFreeBusyStatus",
          "IsCancelled",
          "IsAllDayEvent",
          "MeetingWorkspaceUrl",
          "OnlineMeetingUrl",
        ].includes(field)
      ) {
        current[field] = value;
      }

      if (tag.local === "CalendarItem") {
        if (!current?.ItemId || items.length >= 1000) {
          invalid();
        }

        items.push(current);
        current = undefined;
      }

      field = "";
      value = "";
    });

    parser.write(xml).close();

    if (
      rejected ||
      !replies ||
      replies !== successes ||
      containers !== replies ||
      current ||
      stack.length
    ) {
      invalid();
    }

    if (operation === "FindItem" && (roots !== 1 || replies !== 1 || items.length !== total)) {
      invalid();
    }

    if (new Set(items.map((i) => i.ItemId)).size !== items.length) {
      invalid();
    }

    return items;
  } catch (e) {
    if (e instanceof CalendarFailure) {
      throw e;
    }

    throw new CalendarFailure("incomplete");
  }
}

export function exchangeEvent(item: Record<string, string>): CalendarEvent {
  const start = Date.parse(item.Start);
  const end = Date.parse(item.End);

  if (!item.ItemId || !Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    throw new CalendarFailure("incomplete");
  }

  const reminder = Number(item.ReminderMinutesBeforeStart);

  return {
    id: item.ItemId,
    subject: item.Subject || "",
    description: item.Body || "",
    startTime: new Date(start).toISOString(),
    endTime: new Date(end).toISOString(),
    busy: item.LegacyFreeBusyStatus === "Busy",
    isCanceled: item.IsCancelled === "true",
    isAllDay: item.IsAllDayEvent === "true",
    meetingUrl: item.OnlineMeetingUrl || item.MeetingWorkspaceUrl,
    reminderMinutesBeforeStart: Number.isSafeInteger(reminder) && reminder >= 0 ? reminder : 0,
  };
}

export async function fetchExchange(
  endpoint: string,
  login: ExchangeLogin,
  date: Date,
  signal: AbortSignal,
) {
  const { start, end, next } = calendarDay(date);
  const listing = await soap(
    endpoint,
    login,
    "FindItem",
    '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape><m:CalendarView StartDate="' +
      start +
      '" EndDate="' +
      end +
      '" MaxEntriesReturned="1000"/><m:ParentFolderIds><t:DistinguishedFolderId Id="calendar"/></m:ParentFolderIds></m:FindItem>',
    signal,
  );

  const result: CalendarEvent[] = [];

  for (let offset = 0; offset < listing.length; offset += 40) {
    const ids = listing.slice(offset, offset + 40).map((i) => i.ItemId);
    if (ids.some((id) => id.length > 2048 || !/^[\w+=/.-]+$/.test(id))) {
      throw new CalendarFailure("incomplete");
    }

    const items = await soap(
      endpoint,
      login,
      "GetItem",
      "<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>" +
        '<t:FieldURI FieldURI="item:Subject"/>' +
        '<t:FieldURI FieldURI="item:Body"/>' +
        '<t:FieldURI FieldURI="calendar:Start"/>' +
        '<t:FieldURI FieldURI="calendar:End"/>' +
        '<t:FieldURI FieldURI="item:ReminderMinutesBeforeStart"/>' +
        '<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>' +
        '<t:FieldURI FieldURI="calendar:IsCancelled"/>' +
        '<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>' +
        '<t:FieldURI FieldURI="calendar:MeetingWorkspaceUrl"/>' +
        '<t:FieldURI FieldURI="calendar:OnlineMeetingUrl"/>' +
        "</t:AdditionalProperties></m:ItemShape><m:ItemIds>" +
        ids.map((id) => '<t:ItemId Id="' + id + '"/>').join("") +
        "</m:ItemIds></m:GetItem>",
      signal,
    );

    if (items.length !== ids.length || items.some((i) => !ids.includes(i.ItemId))) {
      throw new CalendarFailure("incomplete");
    }

    for (const row of items) {
      const event = exchangeEvent(row);
      if (!event.isCanceled && event.endTime! > start && event.startTime < next) {
        result.push(event);
      }
    }
  }

  return result;
}
