import { validDates } from "./export";
import { RequestError } from "./protocolDecoders";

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

export interface ImportPreview {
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

export type Author = { username?: string; name?: string; type?: string };

export interface AuditEvent {
  _id: string;
  ts: string;
  actor: Author;
  data: { key: string; value: unknown }[];
}

export interface AuditAccess {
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

export interface Visitor {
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

export interface ChatRoom {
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

export interface DeviceSession {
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

export function who(u?: Author) {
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

export function visitName(v: Visitor) {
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

export type HoursDay = (typeof weekdays)[number];

export interface ServiceHours {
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

const startClockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const finishClockPattern = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;

export function schedulesEqual(a: Schedule, b: Schedule): boolean {
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.active !== b.active ||
    a.timezone !== b.timezone ||
    a.departments !== b.departments ||
    a.days.length !== b.days.length
  ) {
    return false;
  }

  for (let i = 0; i < a.days.length; i++) {
    const ad = a.days[i];
    const bd = b.days[i];
    if (ad.day !== bd.day || ad.open !== bd.open) {
      return false;
    }

    if (ad.open && (ad.start !== bd.start || ad.finish !== bd.finish)) {
      return false;
    }
  }

  return true;
}

export function scheduleStatus(value: Schedule, now = new Date()) {
  if (
    !value.timezone ||
    value.days.length !== weekdays.length ||
    value.days.some(
      (d, i) =>
        d.day !== weekdays[i] ||
        !startClockPattern.test(d.start) ||
        !finishClockPattern.test(d.finish) ||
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
    const rawHour = part("hour");
    const hour = rawHour === "24" ? "00" : rawHour;
    const minute = part("minute");
    const time = hour + ":" + minute;
    if (!row || !startClockPattern.test(time)) {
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
