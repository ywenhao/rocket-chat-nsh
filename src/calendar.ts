import { signal, Storage } from "nsh";
import {
  CalendarFailure,
  calendarDay,
  ewsEndpoint,
  fetchExchange,
  type ExchangeLogin,
  type CalendarEvent,
  type CalendarIssue,
} from "./exchange";
import type { Client, OutlookConfig } from "./protocol";
import { exchangeBinding } from "./sessions";
import { vault } from "./nativeTools";
import { logEvent } from "./logger";

function modern(version: string, minor: number) {
  const [major, release] = version.split(".").map(Number);
  return major > 7 || (major === 7 && release >= minor);
}

export function outlookAddress(version: string, user?: OutlookConfig, site?: OutlookConfig) {
  const options = modern(version, 8) ? user : site;

  if (options?.Enabled !== true) {
    return "";
  }

  return ewsEndpoint(options.Exchange_Url ?? "");
}

export function calendarProblem(e: unknown): CalendarIssue {
  if (e instanceof CalendarFailure) {
    return e.issue;
  }

  const err = e as { status?: number; key?: string };

  if (err?.key === "error.managedCalendar") {
    return "managed";
  }

  if (err?.status === 401) {
    return "unauthorized";
  }

  if (err?.status === 403 || err?.status === 404) {
    return "unavailable";
  }

  if (err?.status === 0 || (err?.status && err.status >= 500)) {
    return "network";
  }

  return "incomplete";
}

type Request = Client["calendarRequest"];

export async function calendarList(request: Request, date: Date, signal: AbortSignal) {
  const result = await request("list", { date: date.toISOString() }, signal);
  const data = result.data;

  if (
    !result.success ||
    !Array.isArray(data) ||
    result.hasMore ||
    (result.total !== undefined && result.total !== data.length) ||
    (result.count !== undefined && result.count !== data.length)
  ) {
    throw new CalendarFailure("incomplete");
  }

  const ids = new Set<string>();
  return data
    .map((event): CalendarEvent => {
      if (
        !event ||
        typeof event._id !== "string" ||
        !event._id ||
        ids.has(event._id) ||
        typeof event.subject !== "string" ||
        typeof event.startTime !== "string" ||
        !Number.isFinite(Date.parse(event.startTime)) ||
        (event.endTime != null &&
          (typeof event.endTime !== "string" ||
            !Number.isFinite(Date.parse(event.endTime)) ||
            Date.parse(event.endTime) < Date.parse(event.startTime))) ||
        (event.externalId != null && typeof event.externalId !== "string")
      ) {
        throw new CalendarFailure("incomplete");
      }

      ids.add(event._id);

      return {
        id: event._id,
        subject: event.subject,
        description: typeof event.description === "string" ? event.description : "",
        startTime: new Date(event.startTime).toISOString(),
        endTime: event.endTime ? new Date(event.endTime).toISOString() : undefined,
        busy: event.busy === true,
        reminderMinutesBeforeStart: Number(event.reminderMinutesBeforeStart) || 0,
        externalId: event.externalId || undefined,
        meetingUrl: typeof event.meetingUrl === "string" ? event.meetingUrl : undefined,
      };
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export async function calendarDayList(
  request: Request,
  date: Date,
  signal: AbortSignal,
  extraStartDates: Date[] = [],
) {
  const day = calendarDay(date);
  const start = new Date(day.start);
  const end = new Date(day.end);
  const overlapsDay = (e: CalendarEvent) =>
    e.startTime < day.next && (e.endTime ? e.endTime > day.start : e.startTime >= day.start);

  const queryDates: Date[] = [start];
  const seenUtcDays = new Set<string>([start.toISOString().slice(0, 10)]);

  for (const candidate of [end, ...extraStartDates]) {
    const key = candidate.toISOString().slice(0, 10);
    if (!seenUtcDays.has(key)) {
      seenUtcDays.add(key);
      queryDates.push(candidate);
    }
  }

  const pages: CalendarEvent[][] = [];

  for (const d of queryDates) {
    pages.push(await calendarList(request, d, signal));
  }

  if (pages.length === 1) {
    return pages[0].filter(overlapsDay);
  }

  const merged = new Map<string, CalendarEvent>();

  for (const list of pages) {
    for (const e of list) {
      if (overlapsDay(e) && !merged.has(e.id)) {
        merged.set(e.id, e);
      }
    }
  }

  return [...merged.values()].sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export function calendarChanges(
  events: CalendarEvent[],
  remote: CalendarEvent[],
  version: string,
  date: Date,
) {
  const existing = new Map<string, CalendarEvent>();
  const remove = new Set<string>();
  const seen = new Set<string>();
  const writes: { action: "import" | "update" | "delete"; data: Record<string, unknown> }[] =
    [];
  const day = calendarDay(date);

  for (const e of events) {
    if (
      !e.externalId ||
      e.startTime >= day.next ||
      (e.endTime ? e.endTime <= day.start : e.startTime < day.start)
    ) {
      continue;
    }

    if (existing.has(e.externalId)) {
      remove.add(e.id);
    } else {
      existing.set(e.externalId, e);
    }
  }

  function fields(e: CalendarEvent) {
    return {
      subject: e.subject,
      startTime: e.startTime,
      description: e.description,
      reminderMinutesBeforeStart: e.reminderMinutesBeforeStart,
      ...(modern(version, 5) ? { endTime: e.endTime, busy: e.busy } : {}),
    };
  }

  for (const e of remote) {
    if (e.isCanceled) {
      continue;
    }

    if (!e.id || seen.has(e.id)) {
      throw new CalendarFailure("incomplete");
    }

    seen.add(e.id);
    const before = existing.get(e.id);
    if (!before) {
      writes.push({ action: "import", data: { externalId: e.id, ...fields(e) } });
    } else if (JSON.stringify(fields(e)) !== JSON.stringify(fields(before))) {
      writes.push({ action: "update", data: { eventId: before.id, ...fields(e) } });
    }

    existing.delete(e.id);
  }

  for (const event of existing.values()) {
    remove.add(event.id);
  }

  for (const eventId of remove) {
    writes.push({ action: "delete", data: { eventId } });
  }

  return writes;
}

export async function syncCalendar(
  request: Request,
  date: Date,
  version: string,
  signal: AbortSignal,
  load: () => Promise<CalendarEvent[]>,
) {
  const remote = await load();

  if (signal.aborted) {
    throw new CalendarFailure("unavailable");
  }

  const day = calendarDay(date);
  const overnightStarts = remote
    .filter((e) => !e.isCanceled && e.startTime < day.start)
    .map((e) => new Date(e.startTime))
    .filter((d) => Number.isFinite(d.getTime()));
  const local = await calendarDayList(request, date, signal, overnightStarts);
  const changes = calendarChanges(local, remote, version, date);
  let failed = 0;
  let done = 0;

  for (const { action, data } of changes) {
    if (signal.aborted) {
      throw new CalendarFailure("unavailable");
    }

    // A failed import/update must not leave the calendar empty.
    if (action === "delete" && failed) {
      break;
    }

    try {
      const response = await request(action, data, signal);
      if (!response.success) {
        throw new CalendarFailure("incomplete");
      }

      done++;
    } catch (e) {
      const issue = calendarProblem(e);

      if (
        issue === "unauthorized" ||
        issue === "managed" ||
        issue === "unavailable" ||
        issue === "network"
      ) {
        throw e;
      }

      failed++;
    }
  }

  if (failed) {
    throw new CalendarFailure("partial");
  }

  return done;
}

export async function removeCalendarBinding(key: string) {
  const marker = exchangeBinding(key);

  if (await Storage.getItem(marker)) {
    await Storage.setItem(marker, "revoked");
    await vault.remove("exchange", key);
    await Storage.removeItem(marker);
  }
}

export class AccountCalendar {
  readonly endpoint = signal("");
  readonly busy = signal(false);
  readonly ready = signal(false);
  readonly issue = signal<CalendarIssue | null>(null);
  readonly updated = signal(0);
  readonly changes = signal(0);
  readonly remembered = signal(false);
  private readonly client: Client;
  private readonly key: string;
  private version = "";
  private login?: ExchangeLogin;
  private interval = 60;
  private timer?: number;
  private policyTimer?: number;
  private controller = new AbortController();
  private running?: Promise<void>;
  private queued = false;
  private disposed = false;
  private storageTask = Promise.resolve();
  private readonly load: typeof fetchExchange;

  constructor(client: Client, key: string, load = fetchExchange) {
    this.client = client;
    this.key = key;
    this.load = load;
  }

  private record(e: unknown, stage = "discovery") {
    const issue = calendarProblem(e);
    this.issue.set(issue);
    logEvent("warn", "network", "Calendar " + stage + ": " + issue, this.client.base);
  }

  private reset() {
    this.controller.abort();
    this.controller = new AbortController();
    clearTimeout(this.timer);
    clearTimeout(this.policyTimer);
    this.queued = false;
    this.running = undefined;
    this.busy.set(false);
    this.login = undefined;
    this.ready.set(false);
    this.remembered.set(false);
    this.issue.set(null);
    this.updated.set(0);
    this.changes.set(0);
  }

  private store(operation: () => Promise<void>) {
    const result = this.storageTask.then(operation).then(
      () => true,
      () => {
        if (!this.disposed) {
          this.issue.set("keyring");
        }

        return false;
      },
    );

    this.storageTask = result.then(() => {});
    return result;
  }

  suspend() {
    if (this.disposed) {
      return;
    }

    this.reset();
    this.endpoint.set("");
  }

  async bind(version: string, user?: OutlookConfig, site?: OutlookConfig) {
    if (this.disposed || !/^\d+\.\d+/.test(version)) {
      return;
    }

    // An unavailable settings response is not a confirmed revocation.
    const config = modern(version, 8) ? user : site;

    if (typeof config?.Enabled !== "boolean") {
      this.suspend();
      return;
    }

    this.version = version;
    let endpoint = "";
    try {
      endpoint = outlookAddress(version, user, site);
    } catch (e) {
      this.reset();
      this.endpoint.set("");
      this.record(e);
      return;
    }

    if (this.endpoint() === endpoint && endpoint) {
      return;
    }

    this.reset();
    this.endpoint.set(endpoint);
    const { signal } = this.controller;
    await this.store(async () => {
      const marker = await Storage.getItem(exchangeBinding(this.key));
      if (signal.aborted || !marker) {
        return;
      }

      if (marker !== endpoint) {
        await removeCalendarBinding(this.key);
        return;
      }

      const saved = JSON.parse(await vault.read("exchange", this.key)) as ExchangeLogin & {
        endpoint?: string;
      };

      if (signal.aborted) {
        return;
      }

      if (saved.endpoint !== endpoint || !saved.login?.trim() || !saved.password?.trim()) {
        throw new Error();
      }

      this.login = saved;
      this.ready.set(true);
      this.remembered.set(true);
      this.schedule(100);
    });
  }

  setPeriod(minutes: number) {
    if (this.disposed || minutes === this.interval) {
      return;
    }

    this.interval = minutes;
    if (!this.ready()) {
      return;
    }

    clearTimeout(this.timer);
    clearTimeout(this.policyTimer);
    this.policyTimer = setTimeout(() => void this.sync(), 10000);
  }

  async connect(login: ExchangeLogin, remember: boolean) {
    if (this.disposed || !this.endpoint() || this.busy()) {
      return;
    }

    if (!login.login.trim() || !login.password.trim()) {
      this.issue.set("credentials");
      return;
    }

    this.reset();
    const endpoint = this.endpoint();
    const { signal } = this.controller;
    this.login = { ...login, login: login.login.trim() };
    const bound = this.login;
    await this.sync();
    if (signal.aborted || !this.ready()) {
      return;
    }

    await this.store(async () => {
      if (signal.aborted) {
        return;
      }

      if (remember) {
        await vault.write("exchange", this.key, JSON.stringify({ ...bound, endpoint }));
        try {
          await Storage.setItem(exchangeBinding(this.key), endpoint);
        } catch (e) {
          await vault.remove("exchange", this.key);
          throw e;
        }

        if (!signal.aborted) {
          this.remembered.set(true);
        }
      } else {
        await removeCalendarBinding(this.key);
      }
    });
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), ms);
  }

  sync() {
    if (this.disposed || !this.login || !this.endpoint()) {
      return Promise.resolve();
    }

    if (this.running) {
      this.queued = true;
      return this.running;
    }

    const credentials = this.login;
    const endpoint = this.endpoint();
    const { signal } = this.controller;
    clearTimeout(this.timer);
    clearTimeout(this.policyTimer);
    let stage = "account";
    this.queued = false;
    this.busy.set(true);
    this.issue.set(null);
    this.running = Promise.resolve()
      .then(async () => {
        for (;;) {
          stage = "account";
          if (signal.aborted) {
            return;
          }

          const account = this.client.credentials();
          if (!account || account.base + "|" + account.uid !== this.key) {
            throw new CalendarFailure("unauthorized");
          }

          const today = new Date();
          const count = await syncCalendar(
            (action, data, abort) => {
              stage = "workspace " + action;
              return this.client.calendarRequest(action, data, abort);
            },

            today,
            this.version,
            signal,
            () => {
              stage = "Exchange";
              return this.load(endpoint, credentials, today, signal);
            },
          );

          if (signal.aborted) {
            return;
          }

          this.updated.set(Date.now());
          this.changes.set(count);
          this.ready.set(true);
          logEvent(
            "info",
            "network",
            "Calendar sync completed, changes=" + count,
            this.client.base,
          );

          if (!this.queued) {
            break;
          }

          this.queued = false;
        }

        this.schedule(this.interval * 60000);
      })
      .catch((e) => {
        if (signal.aborted) {
          return;
        }

        this.record(e, stage);

        if (
          !this.ready() ||
          this.issue() === "authentication" ||
          this.issue() === "unauthorized" ||
          this.issue() === "managed"
        ) {
          this.login = undefined;
          this.ready.set(false);
        } else {
          this.schedule(this.interval * 60000);
        }
      })
      .finally(() => {
        if (signal.aborted) {
          return;
        }

        this.busy.set(false);
        this.running = undefined;
        this.queued = false;
      });
    return this.running;
  }

  clear() {
    this.reset();
    return this.store(() => removeCalendarBinding(this.key));
  }

  close() {
    this.disposed = true;
    this.reset();
    return this.storageTask;
  }
}
