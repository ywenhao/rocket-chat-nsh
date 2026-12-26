import { AccessApi } from "./access";
import { RequestError, type CannedResponseItem, type Presence } from "./protocol";
import { IntegrationApi } from "./integrations";
import { SupportApi } from "./support";
import { sanitizeLogText } from "./logger";
import { validDates } from "./export";

export type Request = <T>(
  path: string,
  data?: object,
  cancel?: AbortSignal,
  method?: "DELETE" | "PUT",
) => Promise<T>;
export interface DepartmentSettings {
  name: string;
  email: string;
  description?: string;
  enabled: boolean;
  showOnRegistration: boolean;
  showOnOfflineForm: boolean;
  allowReceiveForwardOffline?: boolean;
  requestTagBeforeClosingChat?: boolean;
  chatClosingTags?: string[];
}

export interface Department extends DepartmentSettings {
  _id: string;
  _updatedAt?: string;
  archived?: boolean;
  parentId?: string;
}

export interface DepartmentMember {
  agentId: string;
  username: string;
  name?: string;
}

export interface ServiceField {
  _id: string;
  label: string;
  type?: string;
  scope: "visitor" | "room";
  visibility: string;
  required?: boolean;
  options?: string;
  searchable?: boolean;
  regexp?: string;
  defaultValue?: string;
  public?: boolean;
}

export interface SupportRule {
  _id?: string;
  name: string;
  description: string;
  enabled: boolean;
  runOnce: boolean;
  conditions: { name: string; value: string | null }[];
  actions: {
    name: string;
    params?: { sender?: string; msg?: string; name?: string; serviceUrl?: string };
  }[];
}

export interface AgentUser {
  _id: string;
  username: string;
  name?: string;
  status?: string;
  statusLivechat?: string;
}

export interface SiteStatistics {
  createdAt: string;
  totalUsers: number;
  activeUsers: number;
  onlineUsers: number;
  totalRooms: number;
  totalMessages: number;
}

export type SettingValue = string | number | boolean;
export interface SettingItem {
  _id: string;
  value: SettingValue;
  blocked?: boolean;
  readonly?: boolean;
  type?: string;
}

export function dateSpan(from: string, to: string) {
  if (!from || !to || !validDates(from, to)) {
    throw new RequestError(400, "error.invalidResponse");
  }
  return {
    start: new Date(from + "T00:00:00").toISOString(),
    end: new Date(to + "T23:59:59.999").toISOString(),
  };
}

export type AssetKind = "emoji" | "sound";
export interface SiteAsset {
  id: string;
  name: string;
  aliases: string[];
  extension: string;
  version?: string;
}

export function validateAsset(kind: AssetKind, file: File) {
  const allowed = kind === "emoji" ? /\.(gif|png|jpe?g|webp)$/i : /\.(wav|mp3)$/i;
  if (!file.size || !allowed.test(file.name)) {
    throw new RequestError(0, "error.fileType");
  }
  if (file.size > (kind === "sound" ? 5 : 16) * 1024 * 1024) {
    throw new RequestError(0, "error.tooLarge");
  }
}

export interface Role {
  _id: string;
  name: string;
  scope: "Users" | "Subscriptions";
  description?: string;
}

export interface AdminMail {
  from: string;
  recipients: string[];
  subject: string;
  body: string;
}

export interface ImportOperation {
  _id: string;
  importerKey: string;
  ts: string;
  status: string;
  valid: boolean;
  count?: { total?: number; completed?: number; error?: number };
}

export type ImportKind = "users" | "channels" | "contacts";
export interface ImportRow {
  kind: ImportKind;
  id: string;
  label: string;
  selected: boolean;
  conflict?: boolean;
}

interface ImportPreview {
  waiting?: boolean;
  message_count: number;
  users: {
    user_id: string;
    username?: string;
    email: string;
    do_import: boolean;
    is_email_taken?: boolean;
  }[];
  channels: { channel_id: string; name?: string; do_import: boolean }[];
  contacts?: { id: string; name: string; do_import: boolean }[];
}

export function importSelection(rows: ImportRow[]) {
  const group = (kind: ImportKind) => {
    const records = rows.filter((row) => row.kind === kind);
    const list = records.filter((r) => r.selected).map((r) => r.id);
    return list.length && list.length === records.length ? { all: true } : { all: false, list };
  };
  return { users: group("users"), channels: group("channels"), contacts: group("contacts") };
}

export function finishedImport(op: ImportOperation) {
  return (
    !op.valid ||
    ["importer_done", "importer_import_failed", "importer_import_cancelled"].includes(op.status)
  );
}

export type AuditMode = "messages" | "auditions" | "settings";
export interface AuditQuery {
  mode: AuditMode;
  from: string;
  to: string;
  room: string;
  user: string;
  term: string;
}

export interface AuditResult {
  id: string;
  date: string;
  actor: string;
  title: string;
  detail: string;
}

type Author = { username?: string; name?: string; type?: string };
interface AuditEvent {
  _id: string;
  ts: string;
  actor: Author;
  data: { key: string; value: unknown }[];
}

interface AuditAccess {
  _id: string;
  ts: string;
  u: Author;
  results: number;
  fields: {
    room?: string;
    users?: string[];
    rids?: string[];
    startDate?: string;
    endDate?: string;
    msg?: string;
  };
}

interface Visitor {
  _id: string;
  name?: string;
  fname?: string;
  username?: string;
  visitorEmails?: { address: string }[];
  phone?: { phoneNumber: string }[];
}

export interface OAuthApp {
  id: string;
  name: string;
  active: boolean;
  redirectUri: string;
  clientId: string;
}

export function callbackAddresses(input: string) {
  const parts = input
    .split(/[,，\n]/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const valid =
    parts.length > 0 &&
    parts.every((part) => {
      if (!/^https?:\/\//i.test(part) || /[\s#\\]/.test(part)) {
        return false;
      }
      try {
        const u = new URL(part);
        return !!u.hostname && !u.username && !u.password;
      } catch {
        return false;
      }
    });
  return valid ? [...new Set(parts)].join(",") : "";
}

export interface Consultation {
  closed?: boolean;
  requested?: boolean;
  hasPDF?: boolean;
  id: string;
  name: string;
  visitorId?: string;
  agent?: string;
  department?: string;
  onHold: boolean;
}

interface ChatRoom {
  open?: boolean;
  transcriptRequest?: object;
  pdfTranscriptFileId?: string;
  _id: string;
  fname?: string;
  name?: string;
  v?: Visitor;
  departmentId?: string;
  department?: { name?: string };
  servedBy?: Author;
  onHold?: boolean;
}

interface DeviceSession {
  sessionId: string;
  loginAt?: string;
  current?: boolean;
  device?: { name?: string; os?: { name?: string; version?: string } };
  _user?: Author;
}

export interface SubscriptionInfo {
  activeModules: string[];
  tags: { name: string }[];
  hasValidLicense: boolean;
  trial?: boolean;
}

function who(u?: Author) {
  return u?.username || u?.name || u?.type || "";
}

export function safeSetting(id: string, value: unknown, type?: string) {
  if (
    /(password|secret|token|key|credential|passphrase|certificate|webhook|smtp|ldap_bind|oauth|saml|private|signature|authorization|cookie|url|dsn)/i.test(
      id,
    ) ||
    type === "password" ||
    type === "code" ||
    (typeof value === "object" && value !== null)
  ) {
    return "••••";
  }
  return typeof value === "string"
    ? value.slice(0, 500)
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";
}

function visitName(v: Visitor) {
  return v.name || v.fname || v.username || v._id;
}

export const importFileLimit = 32 * 1024 * 1024;

export const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;
type HoursDay = (typeof weekdays)[number];
interface ServiceHours {
  _id: string;
  _updatedAt?: string;
  type: "default";
  name: string;
  active: boolean;
  timezone: { name: string };
  departments?: { _id: string }[];
  workHours: {
    day: HoursDay;
    open: boolean;
    start: { time: string };
    finish: { time: string };
  }[];
}

export interface Schedule {
  id: string;
  revision?: string;
  name: string;
  active: boolean;
  timezone: string;
  departments: string;
  days: { day: HoursDay; open: boolean; start: string; finish: string }[];
}

const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function scheduleStatus(value: Schedule, now = new Date()) {
  if (
    !value.timezone ||
    value.days.length !== weekdays.length ||
    value.days.some(
      (d, i) =>
        d.day !== weekdays[i] ||
        !clockPattern.test(d.start) ||
        !clockPattern.test(d.finish) ||
        (d.open && d.start >= d.finish),
    )
  ) {
    return null;
  }
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: value.timezone,
      weekday: "long",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(now);
    const part = (name: string) => parts.find((p) => p.type === name)?.value;
    const row = value.days.find((d) => d.day === part("weekday"));
    const time = part("hour") + ":" + part("minute");
    if (!row || !clockPattern.test(time)) {
      return null;
    }
    return value.active && row.open && row.start <= time && time < row.finish;
  } catch {
    return null;
  }
}

export function schedulePayload(s: Schedule) {
  if (!s.id || scheduleStatus(s) === null) {
    throw new RequestError(400, "error.hoursUnsupported");
  }
  return {
    _id: s.id,
    name: s.name,
    type: "default",
    active: s.active,
    timezoneName: s.timezone,
    timezone: s.timezone,
    departmentsToApplyBusinessHour: s.departments,
    daysOpen: s.days.filter((d) => d.open).map((d) => d.day),
    workHours: s.days,
  };
}

export class ManagementApi {
  readonly access: AccessApi;
  readonly support: SupportApi;
  readonly integrations: IntegrationApi;
  constructor(private readonly request: Request) {
    this.access = new AccessApi(request);
    this.support = new SupportApi(request);
    this.integrations = new IntegrationApi(request);
  }

  async businessHours(cancel: AbortSignal): Promise<Schedule> {
    const { businessHour: b } = await this.request<{ businessHour: ServiceHours }>(
      "livechat/business-hour?type=default",
      undefined,
      cancel,
    );
    if (
      !b?._id ||
      b.type !== "default" ||
      typeof b.active !== "boolean" ||
      !b.timezone?.name ||
      !Array.isArray(b.workHours) ||
      b.workHours.some(
        (h) =>
          !weekdays.includes(h.day) ||
          typeof h.open !== "boolean" ||
          !h.start?.time ||
          !h.finish?.time,
      ) ||
      new Set(b.workHours.map((h) => h.day)).size !== b.workHours.length
    ) {
      throw new RequestError(400, "error.hoursUnsupported");
    }
    return {
      id: b._id,
      revision: b._updatedAt,
      name: b.name,
      active: b.active,
      timezone: b.timezone.name,
      departments: b.departments?.map((dep) => dep._id).join(",") ?? "",
      days: weekdays.map((day) => {
        const row = b.workHours.find((h) => h.day === day);
        return {
          day,
          open: row?.open ?? false,
          start: row?.start.time ?? "08:00",
          finish: row?.finish.time ?? "20:00",
        };
      }),
    };
  }

  async saveBusinessHours(old: Schedule, next: Schedule, cancel: AbortSignal) {
    const data = schedulePayload(next);
    const current = await this.businessHours(cancel);
    if (
      cancel.aborted ||
      next.id !== old.id ||
      JSON.stringify(current) !== JSON.stringify(old)
    ) {
      throw new RequestError(409, "error.hoursChanged");
    }
    await this.request("livechat/business-hours.save", data, cancel);
    const saved = await this.businessHours(cancel);
    if (JSON.stringify(schedulePayload(saved)) !== JSON.stringify(data)) {
      throw new RequestError(409, "error.hoursChanged");
    }
    return saved;
  }

  async serverLogs(cancel: AbortSignal) {
    try {
      const { queue } = await this.request<{ queue: { string: string; ts: string }[] }>(
        "stdout.queue",
        undefined,
        cancel,
      );
      if (!Array.isArray(queue)) {
        return null;
      }
      return queue
        .slice(-100)
        .flatMap((item) => {
          if (typeof item?.string !== "string") {
            return [];
          }
          const time = Date.parse(item.ts);
          return [
            (Number.isFinite(time) ? new Date(time).toISOString() + " " : "") +
              // oxlint-disable-next-line no-control-regex -- Strip ANSI terminal color sequences.
              sanitizeLogText(item.string.slice(0, 8192).replace(/\x1b\[[\d;]*m/g, "")),
          ];
        })
        .reverse();
    } catch (e) {
      if (e instanceof RequestError && [404, 405, 410].includes(e.status)) {
        return null;
      }
      throw e;
    }
  }

  async sounds(offset: number, query: string, cancel: AbortSignal) {
    const params = new URLSearchParams({ offset: String(offset), count: "30" });
    if (query.trim()) {
      params.set("name", query.trim());
    }
    const { sounds, total } = await this.request<{
      sounds: { _id: string; name: string; extension: string; random?: number }[];
      total: number;
    }>("custom-sounds.list?" + params.toString(), undefined, cancel);
    return {
      list: sounds
        .filter((s) => s._id && s.name)
        .map((s) => ({
          id: s._id,
          name: s.name,
          aliases: [],
          extension: s.extension,
          version: String(s.random ?? 0),
        })),
      total,
    };
  }

  saveAsset(
    kind: AssetKind,
    id: string,
    name: string,
    aliases: string,
    file: File | null,
    cancel: AbortSignal,
  ) {
    if (!name.trim() || (!file && !id)) {
      throw new RequestError(0, "error.fileRead");
    }
    const data = new FormData();
    if (id) {
      data.append("_id", id);
    }
    data.append("name", name.trim());
    if (kind === "emoji") {
      const names = [
        ...new Set(
          aliases
            .split(/[,，]/u)
            .map((s) => s.trim().replace(/^:|:$/g, ""))
            .filter(Boolean),
        ),
      ];
      const trimmedName = name.trim();
      if (
        names.includes(trimmedName) ||
        [trimmedName, ...names].some((value) => /[\s,:><&"'()\\/]/.test(value))
      ) {
        throw new RequestError(400, "error.emojiName");
      }
      data.append("aliases", names.join(","));
    }
    if (file) {
      validateAsset(kind, file);
      data.append(kind, file, file.name);
    }
    const prefix = kind === "emoji" ? "emoji-custom" : "custom-sounds";
    return this.request(prefix + (id ? ".update" : ".create"), data, cancel);
  }

  deleteAsset(kind: AssetKind, id: string, cancel: AbortSignal) {
    if (!id) {
      throw new RequestError(400, "error.forbidden");
    }
    return kind === "emoji"
      ? this.request("emoji-custom.delete", { emojiId: id }, cancel)
      : this.request("custom-sounds.delete", { _id: id }, cancel);
  }

  async oauthApps(cancel: AbortSignal): Promise<OAuthApp[]> {
    const { oauthApps } = await this.request<{
      oauthApps?: {
        _id: string;
        name: string;
        redirectUri: string | string[];
        clientId: string;
        active: boolean;
      }[];
    }>("oauth-apps.list", undefined, cancel);
    if (!Array.isArray(oauthApps)) {
      return [];
    }
    return oauthApps
      .filter((app) => app?._id && app.name)
      .map((app) => ({
        id: app._id,
        name: app.name,
        active: app.active === true,
        clientId: app.clientId,
        redirectUri: Array.isArray(app.redirectUri)
          ? app.redirectUri.join(",")
          : app.redirectUri,
      }));
  }

  async saveOAuth(app: OAuthApp, cancel: AbortSignal) {
    const values = {
      name: app.name.trim(),
      active: app.active,
      redirectUri: callbackAddresses(app.redirectUri),
    };
    if (!values.name || !values.redirectUri) {
      throw new RequestError(400, "error.callback");
    }
    if (app.id) {
      await this.request("oauth-apps.update", { ...values, appId: app.id }, cancel);
      return;
    }
    const { application } = await this.request<{
      application: { clientId: string; clientSecret: string };
    }>("oauth-apps.create", values, cancel);
    return { clientId: application.clientId, secret: application.clientSecret };
  }

  removeOAuth(appId: string, cancel: AbortSignal) {
    if (!appId) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return this.request("oauth-apps.delete", { appId }, cancel);
  }
  transcript(
    id: string,
    action: "pdf" | "email" | "cancel",
    cancel: AbortSignal,
    details?: { email: string; subject: string },
  ) {
    const rid = encodeURIComponent(id);
    if (action === "pdf") {
      return this.request("omnichannel/" + rid + "/request-transcript", {}, cancel);
    }
    if (action === "cancel") {
      return this.request("livechat/transcript/" + rid, undefined, cancel, "DELETE");
    }
    if (!details?.subject.trim() || !details.email.trim()) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return this.request("livechat/transcript/" + rid, details, cancel);
  }

  async statistics(from: string, to: string, cancel: AbortSignal) {
    const span = dateSpan(from, to);
    const result: SiteStatistics[] = [];
    const seen = new Set<string>();
    let offset = 0;
    for (;;) {
      if (cancel.aborted) {
        return [];
      }
      const params = new URLSearchParams({
        count: "50",
        offset: String(offset),
        sort: JSON.stringify({ createdAt: -1 }),
      });
      const { statistics, total } = await this.request<{
        statistics: SiteStatistics[];
        total: number;
      }>("statistics.list?" + params.toString(), undefined, cancel);
      if (!statistics?.length) {
        break;
      }
      const previous = seen.size;
      for (const s of statistics) {
        if (!s.createdAt || seen.has(s.createdAt)) {
          continue;
        }
        seen.add(s.createdAt);
        const time = Date.parse(s.createdAt);
        if (time >= Date.parse(span.start) && time <= Date.parse(span.end)) {
          result.push({
            createdAt: s.createdAt,
            totalUsers: s.totalUsers,
            activeUsers: s.activeUsers,
            onlineUsers: s.onlineUsers,
            totalRooms: s.totalRooms,
            totalMessages: s.totalMessages,
          });
        }
      }
      offset += statistics.length;
      if (
        offset >= total ||
        previous === seen.size ||
        Date.parse(statistics.at(-1)!.createdAt) < Date.parse(span.start)
      ) {
        break;
      }
    }
    return result;
  }

  async serviceReports(from: string, to: string, department: string, cancel: AbortSignal) {
    const span = dateSpan(from, to);
    const params = new URLSearchParams(span);
    const rooms = new URLSearchParams({ createdAt: JSON.stringify(span), count: "50" });
    if (department.trim()) {
      params.set("departmentId", department.trim());
      rooms.set("departmentId", department.trim());
    }
    const [summary, sample] = await Promise.all([
      this.request<{ totalizers: { title: string; value: number | string }[] }>(
        "livechat/analytics/dashboards/conversation-totalizers?" + params.toString(),
        undefined,
        cancel,
      ),
      this.request<{ rooms: (ChatRoom & { ts?: string })[]; total: number }>(
        "livechat/rooms?" + rooms.toString(),
        undefined,
        cancel,
      ),
    ]);
    const counts = Object.fromEntries(
      summary.totalizers.map((t) => [t.title, Number(t.value)]),
    );
    const items = sample.rooms.map((r) => ({
      id: r._id,
      name: r.fname || r.name || r._id,
      agent: who(r.servedBy),
      created: r.ts,
    }));
    return { counts, items, matched: sample.total, from, to, department };
  }

  async liveTotals(cancel: AbortSignal) {
    const [queued, active, closed] = await Promise.all(
      [
        "livechat/inquiries.list?count=1",
        "livechat/rooms?open=true&queued=false&count=1",
        "livechat/rooms?open=false&count=1",
      ].map((path) => this.request<{ total: number }>(path, undefined, cancel)),
    );
    if (![queued, active, closed].every((d) => Number.isSafeInteger(d.total))) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return {
      queued: queued.total,
      active: active.total,
      closed: closed.total,
      time: Date.now(),
    };
  }

  async operators(
    role: "agent" | "manager",
    term: string,
    available: boolean,
    offset: number,
    cancel: AbortSignal,
  ) {
    const params = new URLSearchParams({ count: "30", offset: String(offset) });
    if (term.trim()) {
      params.set("text", term.trim());
    }
    if (role === "agent" && available) {
      params.set("onlyAvailable", "true");
    }
    return this.request<{ users: AgentUser[]; total: number }>(
      "livechat/users/" + role + "?" + params.toString(),
      undefined,
      cancel,
    );
  }
  assignOperator(
    role: "agent" | "manager",
    name: string,
    remove: boolean,
    cancel: AbortSignal,
  ) {
    if (!name.trim()) {
      throw new RequestError(400, "error.username");
    }
    return remove
      ? this.request(
          "livechat/users/" + role + "/" + encodeURIComponent(name),
          undefined,
          cancel,
          "DELETE",
        )
      : this.request("livechat/users/" + role, { username: name.trim() }, cancel);
  }

  departments(term: string, archived: boolean, offset: number, cancel: AbortSignal) {
    const params = new URLSearchParams({ count: "30", offset: String(offset) });
    if (term.trim()) {
      params.set("text", term.trim());
    }
    return this.request<{ departments: Department[]; total: number }>(
      (archived ? "livechat/departments/archived?" : "livechat/department?") +
        params.toString(),
      undefined,
      cancel,
    );
  }

  async department(id: string, cancel: AbortSignal) {
    const result = await this.request<{ department: Department }>(
      "livechat/department/" + encodeURIComponent(id),
      undefined,
      cancel,
    );
    if (!result.department || result.department._id !== id) {
      throw new RequestError(404, "error.forbidden");
    }
    return result.department;
  }

  async saveDepartment(
    previous: Department | null,
    input: DepartmentSettings,
    cancel: AbortSignal,
  ) {
    const department = { ...input, name: input.name.trim(), email: input.email.trim() };
    if (
      !department.name ||
      !/^[^\s@]+@[^\s@]+$/.test(department.email) ||
      (department.requestTagBeforeClosingChat && !department.chatClosingTags?.length)
    ) {
      throw new RequestError(400, "error.invalidResponse");
    }
    if (previous) {
      const latest = await this.department(previous._id, cancel);
      if (
        latest.archived ||
        previous.parentId !== latest.parentId ||
        Object.keys(input).some(
          (key) =>
            JSON.stringify(previous[key as keyof DepartmentSettings]) !==
            JSON.stringify(latest[key as keyof DepartmentSettings]),
        )
      ) {
        return false;
      }
      await this.request(
        "livechat/department/" + encodeURIComponent(previous._id),
        {
          department,
          ...(latest.parentId ? { departmentUnit: { _id: latest.parentId } } : {}),
        },
        cancel,
        "PUT",
      );
    } else {
      const limit = await this.request<{ isDepartmentCreationAvailable: boolean }>(
        "livechat/department/isDepartmentCreationAvailable",
        undefined,
        cancel,
      );
      if (!limit.isDepartmentCreationAvailable) {
        throw new RequestError(403, "error.forbidden");
      }
      await this.request("livechat/department", { department }, cancel);
    }
    return true;
  }

  archiveDepartment(id: string, archive: boolean, cancel: AbortSignal) {
    return this.request(
      "livechat/department/" + encodeURIComponent(id) + (archive ? "/archive" : "/unarchive"),
      {},
      cancel,
    );
  }

  departmentMembers(id: string, offset: number, cancel: AbortSignal) {
    return this.request<{ agents: DepartmentMember[]; total: number }>(
      "livechat/department/" + encodeURIComponent(id) + "/agents?count=30&offset=" + offset,
      undefined,
      cancel,
    );
  }
  changeDepartmentMember(
    id: string,
    member: DepartmentMember,
    remove: boolean,
    cancel: AbortSignal,
  ) {
    const change = { agentId: member.agentId, username: member.username };
    if (!change.agentId || !change.username) {
      throw new RequestError(400, "error.username");
    }
    return this.request(
      "livechat/department/" + encodeURIComponent(id) + "/agents",
      { upsert: remove ? [] : [change], remove: remove ? [change] : [] },
      cancel,
    );
  }

  serviceFields(offset: number, cancel: AbortSignal) {
    return this.request<{ customFields: ServiceField[]; total: number }>(
      "livechat/custom-fields?count=30&offset=" + offset,
      undefined,
      cancel,
    );
  }

  storeField(field: ServiceField, create: boolean, cancel: AbortSignal) {
    const {
      _id,
      label,
      type,
      scope,
      visibility,
      required,
      options,
      searchable,
      regexp,
      defaultValue,
    } = field;
    if (!/^[0-9a-z_-]+$/i.test(_id) || !label.trim()) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return this.request(
      "livechat/custom-fields.save",
      {
        customFieldId: create ? null : _id,
        customFieldData: {
          field: _id,
          label,
          type,
          scope,
          visibility,
          required,
          options,
          searchable,
          regexp,
          defaultValue,
          public: field.public,
        },
      },
      cancel,
    );
  }

  removeField(customFieldId: string, cancel: AbortSignal) {
    return this.request("livechat/custom-fields.delete", { customFieldId }, cancel);
  }

  rules(offset: number, cancel: AbortSignal) {
    return this.request<{ triggers: SupportRule[]; total: number }>(
      "livechat/triggers?count=30&offset=" + offset,
      undefined,
      cancel,
    );
  }

  storeRule(rule: SupportRule, cancel: AbortSignal) {
    const { _id, name, description, enabled, runOnce, conditions, actions } = rule;
    return this.request(
      "livechat/triggers",
      { _id, name, description, enabled, runOnce, conditions, actions },
      cancel,
    );
  }

  removeRule(id: string, cancel: AbortSignal) {
    return this.request(
      "livechat/triggers/" + encodeURIComponent(id),
      undefined,
      cancel,
      "DELETE",
    );
  }

  async serviceSettings(webhook: boolean, cancel: AbortSignal) {
    const result = webhook
      ? (
          await this.request<{ settings: SettingItem[] }>(
            "livechat/integrations.settings",
            undefined,
            cancel,
          )
        ).settings
      : (
          await this.request<{ appearance: SettingItem[] }>(
            "livechat/appearance",
            undefined,
            cancel,
          )
        ).appearance;
    return result
      .filter(
        (item) =>
          item._id === "Livechat_secret_token" ||
          ["string", "boolean", "number"].includes(typeof item.value),
      )
      .map(({ _id, value, blocked, readonly }) => ({
        _id,
        value: _id === "Livechat_secret_token" ? "" : value,
        blocked: !!blocked || !!readonly,
      }));
  }
  saveAppearance(changes: { _id: string; value: SettingValue }[], cancel: AbortSignal) {
    return this.request("livechat/appearance", changes, cancel);
  }

  saveServiceHooks(values: Record<string, SettingValue>, cancel: AbortSignal) {
    return this.request("omnichannel/integrations", values, cancel);
  }

  testServiceHooks(cancel: AbortSignal) {
    return this.request("livechat/webhook.test", {}, cancel);
  }

  async allowedDomains(cancel: AbortSignal) {
    const result = await this.request<SettingItem>(
      "settings/Livechat_AllowedDomainsList",
      undefined,
      cancel,
    );
    return typeof result.value === "string" ? result.value : undefined;
  }

  async roles(cancel: AbortSignal) {
    const { roles } = await this.request<{ roles: Role[] }>("roles.list", undefined, cancel);
    return roles.filter((r) => r._id && (r.scope === "Users" || r.scope === "Subscriptions"));
  }

  async roleMembers(role: string, roomId: string, offset: number, cancel: AbortSignal) {
    const params = new URLSearchParams({ role, count: "25", offset: String(offset) });
    if (roomId) {
      params.set("roomId", roomId);
    }
    const { users, total } = await this.request<{
      users: { _id: string; username: string }[];
      total: number;
    }>("roles.getUsersInRole?" + params.toString(), undefined, cancel);
    return { users, more: users.length > 0 && users.length + offset < total };
  }

  changeRole(role: Role, username: string, room: string, grant: boolean, cancel: AbortSignal) {
    const scoped = role.scope === "Subscriptions";
    if (!username.trim() || (scoped && !room.trim())) {
      throw new RequestError(400, "error.forbidden");
    }
    return this.request(
      grant ? "roles.addUserToRole" : "roles.removeUserFromRole",
      {
        roleId: role._id,
        username: username.trim().replace(/^@/, ""),
        ...(scoped ? (grant ? { roomId: room.trim() } : { scope: room.trim() }) : {}),
      },
      cancel,
    );
  }

  changePermission(permissionId: string, role: string, grant: boolean, cancel: AbortSignal) {
    return this.request(
      grant ? "permissions.addRole" : "permissions.removeRole",
      { permissionId, role },
      cancel,
    );
  }

  mail(data: AdminMail, cancel: AbortSignal) {
    if (
      !data.recipients.length ||
      data.recipients.some((user) => !user.trim()) ||
      !data.body.includes("[unsubscribe]")
    ) {
      throw new RequestError(400, "error.exportRecipient");
    }
    return this.request(
      "mailer",
      {
        from: data.from,
        subject: data.subject,
        body: data.body,
        dryrun: false,
        query: JSON.stringify({ username: { $in: data.recipients } }),
      },
      cancel,
    );
  }

  saveStatus(id: string, name: string, statusType: Presence, cancel: AbortSignal) {
    return this.request(
      "custom-user-status." + (id ? "update" : "create"),
      { ...(id ? { _id: id } : {}), name: name.trim(), statusType },
      cancel,
    );
  }

  removeStatus(customUserStatusId: string, cancel: AbortSignal) {
    return this.request("custom-user-status.delete", { customUserStatusId }, cancel);
  }

  saveCanned(entry: CannedResponseItem, cancel: AbortSignal) {
    const { id, shortcut, text, scope, departmentId, tags } = entry;
    if (
      !scope ||
      !text.trim() ||
      !shortcut.trim() ||
      (scope === "department" && !departmentId)
    ) {
      throw new RequestError(400, "error.forbidden");
    }
    return this.request(
      "canned-responses",
      {
        ...(id ? { _id: id } : {}),
        shortcut: shortcut.trim(),
        text: text.trim(),
        scope,
        ...(scope === "department" ? { departmentId } : {}),
        ...(tags ? { tags } : {}),
      },
      cancel,
    );
  }

  removeCanned(id: string, cancel: AbortSignal) {
    if (!id || id === "." || id === "..") {
      throw new RequestError(400, "error.forbidden");
    }
    return this.request(
      "canned-responses/" + encodeURIComponent(id),
      undefined,
      cancel,
      "DELETE",
    );
  }

  async license(cancel?: AbortSignal) {
    const { license } = await this.request<{ license: SubscriptionInfo }>(
      "licenses.info",
      undefined,
      cancel,
    );
    if (!Array.isArray(license?.activeModules)) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return {
      activeModules: license.activeModules,
      hasValidLicense: license.hasValidLicense,
      trial: license.trial,
      tags: (license.tags ?? []).map(({ name }) => ({ name })),
    };
  }

  async registration(cancel?: AbortSignal) {
    const { registrationStatus: s } = await this.request<{
      registrationStatus: {
        workspaceId?: string;
        uniqueId?: string;
        workspaceRegistered: boolean;
      };
    }>("cloud.registrationStatus", undefined, cancel);
    return { id: s.workspaceId || s.uniqueId || "", registered: s.workspaceRegistered };
  }

  async history(cancel?: AbortSignal) {
    const rows = await this.request<ImportOperation[]>(
      "getLatestImportOperations",
      undefined,
      cancel,
    );
    if (!Array.isArray(rows)) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return rows;
  }

  importers(cancel?: AbortSignal) {
    return this.request<{ key: string; name: string }[]>("importers.list", undefined, cancel);
  }

  async currentImport(cancel?: AbortSignal) {
    const { operation } = await this.request<{ operation?: ImportOperation }>(
      "getCurrentImportOperation",
      undefined,
      cancel,
    );
    return operation;
  }

  importProgress(cancel?: AbortSignal) {
    return this.request<{ step: string; count: { completed: number; total: number } }>(
      "getImportProgress",
      undefined,
      cancel,
    );
  }

  async uploadImport(file: File, importerKey: string, cancel: AbortSignal) {
    if (!file.size || file.size > importFileLimit || !importerKey) {
      throw new RequestError(0, "error.fileRead");
    }
    const current = await this.currentImport(cancel);
    if (current && !finishedImport(current)) {
      throw new RequestError(409, "error.importChanged");
    }
    const binaryContent = Buffer.from(await file.arrayBuffer()).toString("base64");
    await this.request(
      "uploadImportFile",
      {
        binaryContent,
        contentType: file.type || "application/octet-stream",
        fileName: file.name,
        importerKey,
      },
      cancel,
    );
  }

  async preview(cancel?: AbortSignal) {
    const data = await this.request<ImportPreview>("getImportFileData", undefined, cancel);
    if (data.waiting) {
      return null;
    }
    if (!Array.isArray(data.users) || !Array.isArray(data.channels)) {
      throw new RequestError(0, "error.invalidResponse");
    }
    const rows: ImportRow[] = [
      ...data.users.map((user): ImportRow => ({
        kind: "users",
        id: user.user_id,
        label: user.username || user.email || user.user_id,
        selected: !!user.do_import,
        conflict: user.is_email_taken,
      })),
      ...data.channels.map((chan): ImportRow => ({
        kind: "channels",
        id: chan.channel_id,
        label: chan.name || chan.channel_id,
        selected: !!chan.do_import,
      })),
      ...(data.contacts || []).map((contact): ImportRow => ({
        kind: "contacts",
        id: contact.id,
        label: contact.name || contact.id,
        selected: !!contact.do_import,
      })),
    ];
    if (
      rows.some((row) => !row.id) ||
      new Set(rows.map((row) => row.kind + ":" + row.id)).size !== rows.length
    ) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return { rows, messages: data.message_count };
  }

  async startImport(id: string, rows: ImportRow[], cancel: AbortSignal) {
    const current = await this.currentImport(cancel);
    if (
      !current?.valid ||
      current._id !== id ||
      current.status !== "importer_user_selection" ||
      !rows.some((row) => row.selected)
    ) {
      throw new RequestError(409, "error.importChanged");
    }
    return this.request("startImport", { input: importSelection(rows) }, cancel);
  }

  async audit(q: AuditQuery, offset: number, cancel: AbortSignal) {
    if (!q.from || !q.to || !validDates(q.from, q.to)) {
      throw new RequestError(400, "error.exportDates");
    }
    const start = new Date(q.from + "T00:00:00");
    const end = new Date(q.to + "T00:00:00");
    end.setDate(end.getDate() + 1);
    const term = q.term.trim();
    const rid = q.room.trim();
    const users = q.user
      .split(/[,，\s]+/)
      .map((u) => u.replace(/^@/, ""))
      .filter(Boolean);
    const startDate = start.toISOString();
    const endDate = end.toISOString();
    if (q.mode === "messages") {
      if (!rid && !users.length) {
        throw new RequestError(400, "error.auditTarget");
      }
      const { messages } = await this.request<{
        messages: {
          _id: string;
          rid: string;
          ts: string;
          u: Author;
          msg: string;
          t?: string;
        }[];
      }>(
        "audit.messages",
        {
          startDate: new Date(+start - 1).toISOString(),
          endDate,
          users,
          msg: term,
          type: rid ? "c" : "u",
          ...(rid ? { rid } : {}),
        },
        cancel,
      );
      const items = messages
        .filter((m) => !rid || !users.length || users.includes(who(m.u)))
        .map((m): AuditResult => ({
          id: m._id,
          date: m.ts,
          actor: who(m.u),
          title: m.rid,
          detail: m.t === "e2e" ? "🔒" : m.msg,
        }));
      return { items, more: false };
    }
    if (q.mode === "auditions") {
      const { auditions } = await this.request<{ auditions: AuditAccess[] }>(
        "audit.auditions?" + new URLSearchParams({ startDate, endDate }).toString(),
        undefined,
        cancel,
      );
      const items = auditions
        .filter((a) => !users.length || users.includes(who(a.u)))
        .map((a): AuditResult => ({
          id: a._id,
          date: a.ts,
          actor: who(a.u),
          title: [
            a.fields.room,
            a.fields.users?.join(", "),
            a.fields.rids?.join(", "),
            String(a.results),
          ]
            .filter(Boolean)
            .join(" · "),
          detail: [a.fields.startDate, a.fields.endDate, a.fields.msg]
            .filter(Boolean)
            .join(" · "),
        }));
      return { items, more: false };
    }
    const params = new URLSearchParams({
      start: startDate,
      end: new Date(+end - 1).toISOString(),
      count: "25",
      offset: String(offset),
    });
    if (term) {
      params.set("settingId", term);
    }
    const { events, total } = await this.request<{ events: AuditEvent[]; total: number }>(
      "audit.settings?" + params.toString(),
      undefined,
      cancel,
    );
    const items = events.map((event): AuditResult => {
      const field = (key: string) => event.data.find((d) => d.key === key)?.value;
      const id = field("id");
      const title = typeof id === "string" ? id : "";
      return {
        id: event._id,
        date: event.ts,
        actor: who(event.actor),
        title,
        detail: [field("previous"), field("current")]
          .map((value) => safeSetting(title, value))
          .join(" → "),
      };
    });
    return { items, more: items.length > 0 && offset + items.length < total };
  }

  async sessions(filter: string, offset: number, cancel: AbortSignal) {
    const params = new URLSearchParams({
      filter: filter.trim(),
      offset: String(offset),
      count: "25",
    });
    const { sessions, total } = await this.request<{
      sessions: DeviceSession[];
      total: number;
    }>("sessions/list.all?" + params.toString(), undefined, cancel);
    const items = sessions.map((s) => ({
      id: s.sessionId,
      username: who(s._user),
      current: !!s.current,
      login: s.loginAt,
      device: [s.device?.name, s.device?.os?.name, s.device?.os?.version]
        .filter(Boolean)
        .join(" "),
    }));
    return { items, more: items.length > 0 && offset + items.length < total };
  }

  revokeSession(sessionId: string, cancel: AbortSignal) {
    return this.request("sessions/logout", { sessionId }, cancel);
  }

  async visitors(term: string, offset: number, cancel: AbortSignal) {
    const params = new URLSearchParams({
      term: term.trim(),
      count: "25",
      offset: String(offset),
    });
    const { visitors, total } = await this.request<{ visitors: Visitor[]; total: number }>(
      "livechat/visitors.search?" + params.toString(),
      undefined,
      cancel,
    );
    const items = visitors.map((v) => ({ id: v._id, name: visitName(v) }));
    return { items, more: items.length > 0 && offset + items.length < total };
  }

  async visitor(visitorId: string, cancel: AbortSignal) {
    const { visitor: v } = await this.request<{ visitor: Visitor }>(
      "livechat/visitors.info?visitorId=" + encodeURIComponent(visitorId),
      undefined,
      cancel,
    );
    if (v?._id !== visitorId) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return {
      id: visitorId,
      name: visitName(v),
      emails: (v.visitorEmails || []).map((e) => e.address),
      phones: (v.phone || []).map((p) => p.phoneNumber),
    };
  }

  async chats(
    filter: {
      term: string;
      agent: string;
      department: string;
      held: boolean;
      closed?: boolean;
    },
    offset: number,
    cancel: AbortSignal,
  ) {
    const params = new URLSearchParams({
      count: "25",
      offset: String(offset),
      open: filter.closed ? "false" : "true",
    });
    if (filter.term.trim()) {
      params.set("roomName", filter.term.trim());
    }
    if (filter.agent.trim()) {
      params.set("agents[]", filter.agent.trim());
    }
    if (filter.department.trim()) {
      params.set("departmentId", filter.department.trim());
    }
    if (filter.held) {
      params.set("onhold", "true");
    }
    const { rooms, total } = await this.request<{ rooms: ChatRoom[]; total: number }>(
      "livechat/rooms?" + params.toString(),
      undefined,
      cancel,
    );
    const items = rooms.map((r): Consultation => ({
      id: r._id,
      name: r.fname || r.name || r.v?.name || r._id,
      visitorId: r.v?._id,
      agent: who(r.servedBy),
      department: r.department?.name || r.departmentId,
      onHold: !!r.onHold,
      closed: r.open === false || !!filter.closed,
      requested: !!r.transcriptRequest,
      hasPDF: !!r.pdfTranscriptFileId,
    }));
    return { items, more: items.length > 0 && offset + items.length < total };
  }

  hold(roomId: string, onHold: boolean, cancel: AbortSignal) {
    return this.request(
      onHold ? "livechat/room.onHold" : "livechat/room.resumeOnHold",
      { roomId },
      cancel,
    );
  }
}
