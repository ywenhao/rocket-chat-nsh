import type { ErrorKey, Notice } from "./language";
import { maxDownloadBytes, type RoomExport } from "./export";
import type { WorkspacePermissions } from "./permissions";
import { decodeReactions, type ReactionMap } from "./reactions";
import {
  imageURL,
  messageFiles,
  messageImages,
  readBinary,
  readImage,
  type AttachmentFile,
  type AttachmentImage,
  type WireAttachment,
  type WireFile,
} from "./images";

export type Section = "teams" | "channels" | "direct";
export interface Room {
  id: string;
  name: string;
  slug?: string;
  username?: string;
  section: Section;
  topic: string;
  announcement: string;
  private: boolean;
  encrypted: boolean;
  readonly: boolean;
  favorite: boolean;
  unread: number;
  alert?: boolean;
  lastSeen?: number;
  roles?: string[];
  exportable?: boolean;
}
export interface RoomMember {
  id: string;
  username: string;
  name: string;
  status: Presence;
  statusText: string;
}
export interface UserProfileInfo {
  id: string;
  username: string;
  name: string;
  nickname: string;
  status: Presence;
  statusText: string;
  bio: string;
  roles: string[];
}
export interface OAuthProvider {
  name: string;
  label: string;
}
export interface DirectoryRoom {
  id: string;
  name: string;
  topic: string;
  usersCount: number;
  private: boolean;
}
export interface IncomingNotification {
  id: string;
  rid: string;
  tmid?: string;
  title: string;
  body: string;
  senderId?: string;
  senderName?: string;
  encrypted?: boolean;
}
export interface Message {
  id: string;
  rid: string;
  author: string;
  uid: string;
  text: string;
  placeholder?: "message.encrypted" | "message.system";
  time: number;
  updated: number;
  edited?: boolean;
  attachment?: string;
  images?: AttachmentImage[];
  files?: AttachmentFile[];
  username?: string;
  tmid?: string;
  tlm?: number;
  replies?: string[];
  tcount?: number;
  attachments?: WireAttachment[];
  reactions?: ReactionMap;
  pinned?: boolean;
  pinnedBy?: string;
  starredIds?: string[];
}
interface MessageQuote {
  id: string;
  author: string;
  text: string;
}

export function quoteLink(
  base: string,
  room: Pick<Room, "id" | "name" | "slug" | "section" | "private">,
  msgId: string,
) {
  const kind = room.section === "direct" ? "direct" : room.private ? "group" : "channel";
  const target = room.section === "direct" ? room.id : room.slug || room.name;
  return `${base}/${kind}/${encodeURIComponent(target)}?msg=${encodeURIComponent(msgId)}`;
}

export function messageQuotes(message: Pick<Message, "attachments">): MessageQuote[] {
  if (!Array.isArray(message.attachments)) return [];
  const quotes: MessageQuote[] = [];
  for (const item of message.attachments) {
    if (typeof item?.message_link !== "string" || !item.message_link) continue;
    let id = "";
    try {
      const parsed = new URL(item.message_link, "https://local.invalid");
      id = parsed.searchParams.get("msg") || "";
    } catch {
      id = "";
    }
    quotes.push({
      id,
      author: typeof item.author_name === "string" ? item.author_name : "",
      text: typeof item.text === "string" ? item.text : "",
    });
  }
  return quotes;
}

export function stripLeadingQuote(text: string) {
  return text.replace(/^\[\s*\]\([^)]+\?msg=[^)]+\)\s*/u, "");
}
export const presences = ["online", "away", "busy", "offline"] as const;
export type Presence = (typeof presences)[number];
const presenceCodes: readonly Presence[] = ["offline", "online", "away", "busy"];

// The per-user DDP stream carries [username, numeric status, status text, ...].
export function decodePresence(value: unknown) {
  if (!Array.isArray(value)) return;
  const [, code, message] = value;
  const status = Number.isInteger(code) ? presenceCodes[code] : undefined;
  const text = typeof message === "string" ? message : message === null ? "" : undefined;
  return status || text !== undefined ? { status, text } : undefined;
}

export function decodeNotification(value: unknown): IncomingNotification | undefined {
  if (!value || typeof value !== "object") return;
  const item = value as {
    title?: unknown;
    text?: unknown;
    payload?: {
      _id?: unknown;
      rid?: unknown;
      tmid?: unknown;
      sender?: { _id?: unknown; name?: unknown; username?: unknown };
      message?: { msg?: unknown; t?: unknown };
    };
  };
  const payload = item.payload;
  const rid = typeof payload?.rid === "string" ? payload.rid : "";
  if (!rid) return;
  const encrypted = payload?.message?.t === "e2e";
  const sender = payload?.sender;
  const senderId = typeof sender?._id === "string" ? sender._id : undefined;
  const senderName =
    (typeof sender?.name === "string" && sender.name) ||
    (typeof sender?.username === "string" && sender.username) ||
    undefined;
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const rawBody =
    typeof item.text === "string"
      ? item.text
      : typeof payload?.message?.msg === "string"
        ? payload.message.msg
        : "";
  return {
    id: typeof payload?._id === "string" && payload._id ? payload._id : "",
    rid,
    tmid: typeof payload?.tmid === "string" && payload.tmid ? payload.tmid : undefined,
    title,
    body: encrypted ? "" : rawBody.trim(),
    senderId,
    senderName,
    encrypted,
  };
}
export interface Profile {
  name: string;
  username: string;
  nickname: string;
  email: string;
  bio: string;
}
export interface Identity {
  id: string;
  name: string;
  profile: Profile;
  presence: Presence;
  statusText: string;
  avatarETag?: string;
  hasPassword?: boolean;
  roles?: string[];
  preferences?: { autoImageLoad?: boolean; collapseMediaByDefault?: boolean };
}
const accountSettings = [
  "AllowUserAvatarChange",
  "AllowUserProfileChange",
  "AllowRealNameChange",
  "AllowUsernameChange",
  "AllowEmailChange",
  "AllowPasswordChange",
  "AllowPasswordChangeForOAuthUsers",
  "RequireNameForSignUp",
  "AllowUserStatusMessageChange",
  "AllowInvisibleStatusOption",
] as const;
const displaySettings = {
  useRealName: "UI_Use_Real_Name",
  autoImageLoad: "Accounts_Default_User_Preferences_autoImageLoad",
  collapseMediaByDefault: "Accounts_Default_User_Preferences_collapseMediaByDefault",
} as const;
const messageBoolSettings = [
  "Message_AllowEditing",
  "Message_AllowDeleting",
  "Message_AllowPinning",
  "Message_AllowStarring",
] as const;
const messageNumberSettings = [
  "Message_AllowEditing_BlockEditInMinutes",
  "Message_AllowDeleting_BlockDeleteInMinutes",
] as const;
export type AccountPolicy = Partial<
  Record<
    (typeof accountSettings)[number] | keyof typeof displaySettings | (typeof messageBoolSettings)[number],
    boolean
  > &
    Record<(typeof messageNumberSettings)[number], number>
>;
export type VerificationMethod = "password" | "totp" | "email";
interface Verification {
  method: VerificationMethod;
  code: string;
}
export const maxAvatarSize = 8 * 1024 * 1024;

export async function avatarData(image: Blob) {
  const type = image.type.toLowerCase().split(";")[0];
  if (!/^image\/(png|jpeg|gif|webp)$/.test(type) || !image.size || image.size > maxAvatarSize)
    throw new RequestError(0, "error.avatarFile");
  return "data:" + type + ";base64," + Buffer.from(await image.arrayBuffer()).toString("base64");
}

interface ServerRoom {
  _id: string;
  t: string;
  name?: string;
  fname?: string;
  topic?: string;
  announcement?: string;
  teamMain?: boolean;
  encrypted?: boolean;
  ro?: boolean;
  archived?: boolean;
}
interface Subscription extends Partial<ServerRoom> {
  rid: string;
  roles?: string[];
  open?: boolean;
  f?: boolean;
  unread?: number;
  alert?: boolean;
  unreadAlert?: string;
  ls?: Stamp;
}

export type Badge = number | "dot";

export function combineBadges(badges: readonly Badge[]): Badge {
  let total = 0;
  let dot = false;
  for (const value of badges) {
    if (value === "dot") dot = true;
    else total += value;
  }
  return total || (dot ? "dot" : 0);
}

export function roomIndex(rooms: ServerRoom[], subs: Subscription[]): Room[] {
  const index = new Map(rooms.map((room) => [room._id, room]));
  const visible: Room[] = [];
  for (const sub of subs) {
    const room = index.get(sub.rid);
    if (!room || sub.open === false || room.archived) continue;
    const dm = room.t === "d";
    const peer = dm && sub.name && !sub.name.includes(",") ? sub.name : undefined;
    visible.push({
      id: sub.rid,
      name: (dm ? sub.fname || sub.name : room.fname || room.name) || sub.name || sub.rid,
      slug: room.name || sub.name,
      username: peer,
      section: dm ? "direct" : room.teamMain || sub.teamMain ? "teams" : "channels",
      private: room.t === "p",
      roles: Array.isArray(sub.roles) ? sub.roles : [],
      exportable: ["c", "p", "d"].includes(room.t),
      encrypted: !!(room.encrypted || sub.encrypted),
      readonly: !!room.ro,
      topic: room.topic || "",
      announcement: room.announcement || "",
      favorite: !!sub.f,
      unread: sub.unread && Number.isSafeInteger(sub.unread) && sub.unread > 0 ? sub.unread : 0,
      alert: !!sub.alert && sub.unreadAlert !== "nothing",
      lastSeen: sub.ls ? timestamp(sub.ls) : undefined,
    });
  }
  return visible;
}

type Stamp = string | number | { $date: number };
function timestamp(value: Stamp) {
  const date = typeof value === "object" ? value?.$date : value;
  return (typeof date === "string" ? Date.parse(date) : date) || 0;
}

interface WireMessage {
  _id: string;
  rid: string;
  msg?: string;
  t?: string;
  ts: Stamp;
  _updatedAt?: Stamp;
  editedAt?: Stamp;
  u?: { _id: string; name?: string; username?: string };
  file?: WireFile;
  attachments?: WireAttachment[];
  tmid?: string;
  tshow?: boolean;
  tlm?: Stamp;
  replies?: string[];
  tcount?: number;
  reactions?: unknown;
  pinned?: boolean;
  pinnedBy?: { username?: string };
  starred?: { _id?: string }[];
}
export function decodeMessage(m: WireMessage): Message {
  const images = m.t === "e2e" ? undefined : messageImages(m.file, m.attachments);
  const files = m.t === "e2e" ? undefined : messageFiles(m.file, m.attachments);
  const starredIds = Array.isArray(m.starred)
    ? m.starred.map((s) => s?._id).filter((id): id is string => typeof id === "string" && !!id)
    : undefined;
  return {
    id: m._id,
    rid: m.rid,
    author: m.u?.name || m.u?.username || "",
    uid: m.u?._id || "",
    username: m.u?.username,
    tmid: m.tmid,
    tlm: m.tlm ? timestamp(m.tlm) : undefined,
    replies: m.replies,
    tcount: m.tcount,
    attachments: m.t !== "e2e" && Array.isArray(m.attachments) ? m.attachments : undefined,
    reactions: m.t === "e2e" ? undefined : decodeReactions(m.reactions),
    pinned: !!m.pinned,
    pinnedBy: typeof m.pinnedBy?.username === "string" ? m.pinnedBy.username : undefined,
    starredIds: starredIds?.length ? starredIds : undefined,
    text: m.t === "e2e" ? "" : m.msg || "",
    placeholder:
      m.t === "e2e"
        ? "message.encrypted"
        : !m.msg && !m.file && !images && !files && !(Array.isArray(m.attachments) && m.attachments.length)
          ? "message.system"
          : undefined,
    attachment:
      m.t !== "e2e" && (m.file || images || files)
        ? m.file?.name || images?.[0].title || files?.[0].title || ""
        : undefined,
    images,
    files,
    time: timestamp(m.ts),
    updated: timestamp(m._updatedAt ?? m.ts),
    edited: !!m.editedAt,
  };
}

// HTTP history, send acknowledgements and DDP echoes can arrive in any order.
export function mergeMessages(current: Message[], incoming: Message[], rid: string) {
  const byID = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) {
    if (m.rid !== rid || !m.id) continue;
    const prior = byID.get(m.id);
    if (!prior || m.updated > prior.updated) byID.set(m.id, m);
  }
  return [...byID.values()].sort((a, b) => a.time - b.time);
}

export function workspaceURL(input: string) {
  const value = input.trim();
  if (!value) throw new RequestError(0, "error.missingAddress");
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : "https://" + value);
  } catch {
    throw new RequestError(0, "error.invalidAddress");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new RequestError(0, "error.https");
  }
  if (!url.hostname || url.username || url.password || url.search || url.hash) {
    throw new RequestError(0, "error.unsafeAddress");
  }
  return url.href.replace(/\/+$/, "");
}

export class RequestError extends Error {
  constructor(
    public status: number,
    readonly key: ErrorKey,
    readonly challenge?: VerificationMethod,
  ) {
    super(key);
  }
}

export function reason(error: unknown, room?: string): Notice {
  return error instanceof RequestError
    ? { key: error.key, status: error.status, room }
    : { key: "error.generic", room };
}

function errorKey(status: number, code?: string): ErrorKey {
  if (code === "error-action-not-allowed") return "error.forbidden";
  if (code === "error-invalid-dates") return "error.exportDates";
  if (code === "error-invalid-recipient") return "error.exportRecipient";
  if (code === "restricted-workspace") return "error.restricted";
  if (code === "totp-required") return "error.twoFactor";
  if (code === "totp-invalid" || code === "error-invalid-password") return "error.verification";
  if (code === "totp-max-attempts") return "error.rateLimit";
  if (
    code === "error-not-allowed" ||
    code === "error-status-not-allowed" ||
    code === "error-presence-disabled"
  )
    return "error.forbidden";
  if (code?.startsWith("error-password-") || code?.startsWith("error-invalid-new-password"))
    return "error.passwordPolicy";
  if (code === "error-invalid-username" || code === "error-field-unavailable-username")
    return "error.username";
  if (code === "error-invalid-email" || code === "error-email-already-in-use") return "error.email";
  if (code === "error-duplicate-channel-name") return "error.channelDuplicate";
  if (code === "error-invalid-room-name") return "error.channelName";
  if (code === "error-you-are-last-owner") return "error.lastOwner";
  if (code === "error-code-required" || code === "error-code-invalid") return "error.joinCode";
  if (status === 401) return "error.unauthorized";
  if (status === 403) return "error.forbidden";
  if (status === 429) return "error.rateLimit";
  return "error.http";
}

interface ResponseBody {
  success?: boolean;
  status?: string;
  errorType?: string;
  error?: string;
  details?: { method?: string };
}
export class Client {
  private token = "";
  private uid = "";
  private abort = new AbortController();
  constructor(readonly base: string) {}

  static fromSession(base: string, uid: string, token: string) {
    const client = new Client(base);
    client.uid = uid;
    client.token = token;
    return client;
  }

  credentials() {
    return this.token && this.uid ? { base: this.base, uid: this.uid, token: this.token } : null;
  }

  private authHeaders(): Record<string, string> {
    return this.token ? { "X-Auth-Token": this.token, "X-User-Id": this.uid } : {};
  }

  // Rocket.Chat's /avatar/ and /file-upload/ Express routes verify rc_uid/rc_token
  // cookies when FileUpload_ProtectFiles is enabled. Only send on same-origin
  // requests with redirect: "error".
  private mediaHeaders(): Record<string, string> {
    if (!this.token) return {};
    return {
      ...this.authHeaders(),
      Cookie: `rc_uid=${encodeURIComponent(this.uid)}; rc_token=${encodeURIComponent(this.token)}`,
    };
  }

  private async request<T>(path: string, data?: object, verification?: Verification): Promise<T> {
    const headers = this.authHeaders();
    if (verification) {
      headers["X-2FA-Method"] = verification.method;
      headers["X-2FA-Code"] = verification.code;
    }
    const upload = data instanceof FormData;
    if (data && !upload) headers["Content-Type"] = "application/json";
    let response: Response;
    let text: string;
    try {
      response = await fetch(this.base + "/api/" + path, {
        headers,
        redirect: "error",
        method: data ? "POST" : "GET",
        body: upload ? data : data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(upload ? 90000 : 15000)]),
      });
      text = await response.text();
    } catch {
      throw new RequestError(0, "error.network");
    }
    if (path === "v1/logout" && response.ok && !text) return undefined as T;
    let body: ResponseBody & T;
    try {
      body = JSON.parse(text);
    } catch {
      throw new RequestError(response.status, "error.invalidResponse");
    }
    if (!body || !response.ok || body.success === false || body.status === "error") {
      const code = body?.errorType || body?.error;
      const method = body?.details?.method;
      let challenge: VerificationMethod | undefined;
      if (
        path === "v1/users.updateOwnBasicInfo" &&
        (code === "totp-required" || code === "totp-invalid") &&
        (method === "password" || method === "totp" || method === "email")
      ) {
        challenge = method;
      } else if (path === "v1/login" && (code === "totp-required" || code === "totp-invalid")) {
        challenge = method === "email" ? "email" : "totp";
      }
      throw new RequestError(
        response.status,
        errorKey(response.status, typeof code === "string" ? code : undefined),
        challenge,
      );
    }
    return body;
  }

  async login(user: string, password: string, code?: string): Promise<Identity> {
    const info = await this.request<{ version: string }>("info");
    if (!info.version) throw new RequestError(0, "error.unknownWorkspace");
    const payload = code?.trim() ? { user, password, code: code.trim() } : { user, password };
    const { data } = await this.request<{ data: { userId: string; authToken: string } }>("v1/login", payload);
    if (!data?.authToken || !data.userId) throw new RequestError(0, "error.noToken");
    this.uid = data.userId;
    this.token = data.authToken;
    return this.me();
  }

  sendLoginEmailCode(emailOrUsername: string) {
    return this.request("v1/users.2fa.sendEmailCode", { emailOrUsername: emailOrUsername.trim() });
  }

  async oauthProviders(): Promise<OAuthProvider[]> {
    const { services } = await this.request<{
      services?: { name?: string; service?: string; buttonLabelText?: string }[];
    }>("v1/settings.oauth");
    if (!Array.isArray(services)) return [];
    const seen = new Set<string>();
    const list: OAuthProvider[] = [];
    for (const item of services) {
      const name =
        (typeof item?.service === "string" && item.service) ||
        (typeof item?.name === "string" && item.name) ||
        "";
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const label =
        (typeof item?.buttonLabelText === "string" && item.buttonLabelText.trim()) ||
        name.charAt(0).toUpperCase() + name.slice(1);
      list.push({ name, label });
    }
    return list;
  }

  async me(): Promise<Identity> {
    const me = await this.request<
      Partial<Profile> & {
        _id: string;
        roles?: string[];
        emails?: { address: string }[];
        avatarETag?: string;
        status?: string;
        statusText?: string;
        statusDefault?: string;
        services?: { password?: { exists?: boolean } };
        settings?: { preferences?: Identity["preferences"] };
      }
    >("v1/me");
    if (me._id !== this.uid) throw new RequestError(0, "error.account");
    const status = me.status ?? me.statusDefault;
    return {
      id: this.uid,
      roles: Array.isArray(me.roles) ? me.roles : [],
      name: me.name || me.username || this.uid,
      profile: {
        name: me.name ?? "",
        username: me.username ?? "",
        nickname: me.nickname ?? "",
        email: me.email || me.emails?.[0]?.address || "",
        bio: me.bio ?? "",
      },
      avatarETag: me.avatarETag,
      presence: presences.find((p) => p === status) ?? "online",
      statusText: me.statusText ?? "",
      hasPassword: me.services?.password?.exists,
      preferences: me.settings?.preferences,
    };
  }

  async policy(): Promise<AccountPolicy> {
    const ids: string[] = [
      ...accountSettings.map((key) => "Accounts_" + key),
      ...Object.values(displaySettings),
      ...messageBoolSettings,
      ...messageNumberSettings,
    ];
    const { settings } = await this.request<{ settings: { _id: string; value: unknown }[] }>(
      "v1/settings.public?_id=" + ids.join(",") + "&count=" + ids.length,
    );
    const result: AccountPolicy = {};
    for (const key of accountSettings) {
      const value = settings.find((setting) => setting._id === "Accounts_" + key)?.value;
      if (typeof value === "boolean") result[key] = value;
    }
    for (const key of Object.keys(displaySettings) as (keyof typeof displaySettings)[]) {
      const value = settings.find((setting) => setting._id === displaySettings[key])?.value;
      if (typeof value === "boolean") result[key] = value;
    }
    for (const key of messageBoolSettings) {
      const value = settings.find((setting) => setting._id === key)?.value;
      if (typeof value === "boolean") result[key] = value;
    }
    for (const key of messageNumberSettings) {
      const value = settings.find((setting) => setting._id === key)?.value;
      if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
    }
    return result;
  }

  async workspacePermissions(): Promise<WorkspacePermissions> {
    const { update } = await this.request<{ update: { _id: string; roles: string[] }[] }>(
      "v1/permissions.listAll",
    );
    const optionalRoles = (id: string) => {
      const found = update.find((item) => item._id === id);
      return found && Array.isArray(found.roles) ? found.roles : undefined;
    };
    return {
      mail: optionalRoles("mail-messages") ?? [],
      pdf: optionalRoles("export-messages-as-pdf") ?? [],
      edit: optionalRoles("edit-message"),
      delete: optionalRoles("delete-message"),
      deleteOwn: optionalRoles("delete-own-message"),
      forceDelete: optionalRoles("force-delete-message"),
      bypassTimeLimit: optionalRoles("bypass-time-limit-edit-and-delete"),
      pin: optionalRoles("pin-message"),
      postReadonly: optionalRoles("post-readonly"),
    };
  }

  async exportRecipients(term: string) {
    const selector = encodeURIComponent(JSON.stringify({ term }));
    const { items } = await this.request<{ items: { username: string; name?: string }[] }>(
      "v1/users.autocomplete?selector=" + selector,
    );
    return items.filter((u) => typeof u.username === "string" && u.username).slice(0, 6);
  }

  async directoryChannels(text: string): Promise<DirectoryRoom[]> {
    const params = new URLSearchParams({ type: "channels", count: "20" });
    if (text.trim()) params.set("text", text.trim());
    const { result } = await this.request<{
      result: {
        _id: string;
        name?: string;
        fname?: string;
        topic?: string;
        usersCount?: number;
        t?: string;
      }[];
    }>("v1/directory?" + params.toString());
    if (!Array.isArray(result)) return [];
    return result
      .filter((item) => typeof item?._id === "string" && item._id)
      .map((item) => ({
        id: item._id,
        name: item.fname || item.name || item._id,
        topic: item.topic || "",
        usersCount: typeof item.usersCount === "number" ? item.usersCount : 0,
        private: item.t === "p",
      }));
  }

  async createDirect(usernames: string[]): Promise<string> {
    const clean = [...new Set(usernames.map((u) => u.trim()).filter(Boolean))];
    if (!clean.length) throw new RequestError(0, "error.dmRecipient");
    const body = clean.length === 1 ? { username: clean[0] } : { usernames: clean.join(",") };
    const { room } = await this.request<{ room: { _id?: string; rid?: string } }>("v1/im.create", body);
    const id = room?.rid || room?._id || "";
    if (!id) throw new RequestError(0, "error.invalidResponse");
    return id;
  }

  async createChannel(
    name: string,
    options: { private: boolean; readOnly?: boolean; members?: string[] },
  ): Promise<string> {
    const clean = name.trim();
    if (!clean) throw new RequestError(0, "error.channelName");
    const members = [...new Set((options.members ?? []).map((u) => u.trim()).filter(Boolean))];
    const payload = {
      name: clean,
      readOnly: !!options.readOnly,
      ...(members.length ? { members } : {}),
    };
    if (options.private) {
      const { group } = await this.request<{ group: { _id: string } }>("v1/groups.create", payload);
      if (!group?._id) throw new RequestError(0, "error.invalidResponse");
      return group._id;
    }
    const { channel } = await this.request<{ channel: { _id: string } }>("v1/channels.create", payload);
    if (!channel?._id) throw new RequestError(0, "error.invalidResponse");
    return channel._id;
  }

  async joinChannel(roomId: string, joinCode?: string): Promise<string> {
    const body = joinCode?.trim() ? { roomId, joinCode: joinCode.trim() } : { roomId };
    const { channel } = await this.request<{ channel?: { _id?: string } }>("v1/channels.join", body);
    return channel?._id || roomId;
  }

  async leaveRoom(room: Pick<Room, "id" | "section" | "private">) {
    const endpoint =
      room.section === "direct" ? "v1/im.close" : room.private ? "v1/groups.leave" : "v1/channels.leave";
    await this.request(endpoint, { roomId: room.id });
  }

  async autocompleteRooms(name: string) {
    const selector = encodeURIComponent(JSON.stringify({ name }));
    const { items } = await this.request<{
      items: { _id: string; name?: string; fname?: string; t?: string }[];
    }>("v1/rooms.autocomplete.channelAndPrivate?selector=" + selector);
    if (!Array.isArray(items)) return [];
    return items
      .filter((r) => typeof r?.name === "string" && r.name)
      .slice(0, 6)
      .map((r) => ({ id: r._id, name: r.name!, label: r.fname || r.name!, private: r.t === "p" }));
  }

  async threadsList(rid: string) {
    const params = new URLSearchParams({ rid, count: "50" });
    const { threads } = await this.request<{ threads: WireMessage[] }>(
      "v1/chat.getThreadsList?" + params.toString(),
    );
    return Array.isArray(threads) ? threads.map(decodeMessage) : [];
  }

  async threadMessages(tmid: string) {
    const params = new URLSearchParams({ tmid, count: "50" });
    const { messages } = await this.request<{ messages: WireMessage[] }>(
      "v1/chat.getThreadMessages?" + params.toString(),
    );
    return Array.isArray(messages) ? messages.map(decodeMessage) : [];
  }

  followMessage(mid: string) {
    return this.request("v1/chat.followMessage", { mid });
  }

  unfollowMessage(mid: string) {
    return this.request("v1/chat.unfollowMessage", { mid });
  }

  react(messageId: string, emoji: string, shouldReact: boolean) {
    return this.request("v1/chat.react", { messageId, emoji, shouldReact });
  }

  pin(messageId: string, pinned: boolean) {
    return this.request(pinned ? "v1/chat.pinMessage" : "v1/chat.unPinMessage", { messageId });
  }

  star(messageId: string, starred: boolean) {
    return this.request(starred ? "v1/chat.starMessage" : "v1/chat.unStarMessage", { messageId });
  }

  async pinnedMessages(roomId: string): Promise<Message[]> {
    const params = new URLSearchParams({ roomId, count: "50" });
    const { messages } = await this.request<{ messages: WireMessage[] }>(
      "v1/chat.getPinnedMessages?" + params.toString(),
    );
    return Array.isArray(messages) ? messages.map(decodeMessage) : [];
  }

  async starredMessages(roomId: string): Promise<Message[]> {
    const params = new URLSearchParams({ roomId, count: "50" });
    const { messages } = await this.request<{ messages: WireMessage[] }>(
      "v1/chat.getStarredMessages?" + params.toString(),
    );
    return Array.isArray(messages) ? messages.map(decodeMessage) : [];
  }

  async searchMessages(roomId: string, searchText: string, offset = 0, count = 25) {
    const params = new URLSearchParams({
      roomId,
      searchText: searchText.trim(),
      count: String(count),
      offset: String(offset),
    });
    const res = await this.request<{ messages?: WireMessage[]; total?: number }>(
      "v1/chat.search?" + params.toString(),
    );
    const messages = Array.isArray(res.messages) ? res.messages.map(decodeMessage) : [];
    const total = typeof res.total === "number" ? res.total : offset + messages.length;
    return { messages, hasMore: offset + messages.length < total && messages.length >= count };
  }

  async roomMembers(room: Pick<Room, "id" | "section" | "private">, filter = "", offset = 0, count = 30) {
    const endpoint =
      room.section === "direct"
        ? "v1/im.members"
        : room.private
          ? "v1/groups.members"
          : "v1/channels.members";
    const params = new URLSearchParams({ roomId: room.id, count: String(count), offset: String(offset) });
    if (filter.trim()) params.set("filter", filter.trim());
    const res = await this.request<{
      members?: { _id: string; username?: string; name?: string; status?: string; statusText?: string }[];
      total?: number;
    }>(endpoint + "?" + params.toString());
    const members: RoomMember[] = Array.isArray(res.members)
      ? res.members
          .filter((m) => typeof m?._id === "string" && typeof m?.username === "string" && !!m.username)
          .map((m) => ({
            id: m._id,
            username: m.username!,
            name: m.name || m.username!,
            status: presences.find((p) => p === m.status) ?? "offline",
            statusText: m.statusText ?? "",
          }))
      : [];
    const total = typeof res.total === "number" ? res.total : offset + members.length;
    return { members, total, hasMore: offset + members.length < total && members.length >= count };
  }

  async userInfo(username: string): Promise<UserProfileInfo> {
    const params = new URLSearchParams({ username: username.trim() });
    const { user } = await this.request<{
      user?: {
        _id: string;
        username?: string;
        name?: string;
        nickname?: string;
        status?: string;
        statusText?: string;
        bio?: string;
        roles?: string[];
      };
    }>("v1/users.info?" + params.toString());
    if (!user?._id || !user.username) throw new RequestError(0, "error.invalidResponse");
    return {
      id: user._id,
      username: user.username,
      name: user.name || user.username,
      nickname: user.nickname ?? "",
      status: presences.find((p) => p === user.status) ?? "offline",
      statusText: user.statusText ?? "",
      bio: user.bio ?? "",
      roles: Array.isArray(user.roles) ? user.roles : [],
    };
  }

  markUnread(firstMessageId: string) {
    return this.request("v1/subscriptions.unread", { firstUnreadMessage: { _id: firstMessageId } });
  }

  async exportRoom(data: RoomExport) {
    const result = await this.request<{ success: boolean; missing?: string[] }>("v1/rooms.export", data);
    if (result.success !== true) throw new RequestError(0, "error.invalidResponse");
    return Array.isArray(result.missing) ? result.missing : [];
  }

  setStatus(change: { status: Presence } | { message: string }) {
    return this.request("v1/users.setStatus", change);
  }

  async updateInfo(data: Partial<Profile> | { newPassword: string }, verification?: Verification) {
    // Rocket.Chat uses the password digest as the fallback second factor. Never
    // send currentPassword alongside a TOTP or email code, which it overrides.
    if (verification?.method === "password") {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verification.code));
      const currentPassword = Buffer.from(digest).toString("hex");
      await this.request("v1/users.updateOwnBasicInfo", { data: { ...data, currentPassword } });
    } else {
      await this.request("v1/users.updateOwnBasicInfo", { data }, verification);
    }
  }

  async setAvatar(source: File | string | null) {
    if (source === null) {
      await this.request("v1/users.resetAvatar", { userId: this.uid });
    } else if (typeof source === "string") {
      let url: URL;
      try {
        url = new URL(source);
      } catch {
        throw new RequestError(0, "error.avatarUrl");
      }
      if (url.protocol !== "https:" || url.username || url.password)
        throw new RequestError(0, "error.avatarUrl");
      await this.request("v1/users.setAvatar", { userId: this.uid, avatarUrl: url.href });
    } else {
      const body = new FormData();
      body.append("image", source, source.name);
      await this.request("v1/users.setAvatar", body);
    }
  }

  async avatarFor(rawUsername: string, etag?: string) {
    // Build the URL on the authenticated origin. A server-provided avatarUrl
    // or a redirect must never receive the workspace token.
    const trimmed = rawUsername.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || /[\\/?#\r\n\t]/.test(trimmed)) return "";
    const username = encodeURIComponent(trimmed);
    const params = new URLSearchParams({ size: "160", etag: etag ?? "" });
    const response = await fetch(this.base + "/avatar/" + username + "?" + params.toString(), {
      headers: this.mediaHeaders(),
      redirect: "error",
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok || Number(response.headers.get("content-length")) > maxAvatarSize) return "";
    return avatarData(await response.blob());
  }

  avatar(me: Identity) {
    return this.avatarFor(me.profile.username, me.avatarETag);
  }

  async image(source: string, signal: AbortSignal) {
    const url = imageURL(this.base, source);
    if (!url || !this.token) throw new Error("Invalid image URL");
    const response = await fetch(url, {
      headers: this.mediaHeaders(),
      redirect: "error",
      signal: AbortSignal.any([this.abort.signal, signal, AbortSignal.timeout(30000)]),
    });
    return readImage(response);
  }

  async downloadFile(source: string, signal: AbortSignal) {
    const url = imageURL(this.base, source);
    if (!url || !this.token) throw new RequestError(0, "error.forbidden");
    let response: Response;
    try {
      response = await fetch(url, {
        headers: this.mediaHeaders(),
        redirect: "error",
        signal: AbortSignal.any([this.abort.signal, signal, AbortSignal.timeout(60000)]),
      });
    } catch {
      throw new RequestError(0, "error.network");
    }
    try {
      return await readBinary(response, maxDownloadBytes);
    } catch (error) {
      if (error instanceof Error && error.message === "TOO_LARGE") {
        throw new RequestError(0, "error.downloadSize");
      }
      throw new RequestError(response.status, response.status === 403 ? "error.forbidden" : "error.http");
    }
  }

  async rooms() {
    const [rooms, subs] = await Promise.all([
      this.request<{ update: ServerRoom[] }>("v1/rooms.get"),
      this.request<{ update: Subscription[] }>("v1/subscriptions.get"),
    ]);
    return roomIndex(rooms.update, subs.update);
  }

  async history(rid: string, previous?: string) {
    const params = new URLSearchParams({ roomId: rid, count: "50" });
    if (previous) params.set("previous", previous);
    const result = await this.request<{ messages: WireMessage[]; cursor?: { previous?: string } }>(
      "v1/rooms.history?" + params.toString(),
    );
    return {
      messages: result.messages.filter((m) => !m.tmid || m.tshow).map(decodeMessage),
      previous: result.cursor?.previous || "",
    };
  }

  async changes(roomId: string, since: number) {
    const params = new URLSearchParams({ roomId, lastUpdate: new Date(since).toISOString() });
    const { result } = await this.request<{ result: { updated: WireMessage[]; deleted: { _id: string }[] } }>(
      "v1/chat.syncMessages?" + params.toString(),
    );
    return {
      updated: result.updated.filter((m) => !m.tmid || m.tshow).map(decodeMessage),
      deleted: result.deleted.map((m) => m._id),
    };
  }

  async upload(rid: string, file: File, msg: string) {
    const body = new FormData();
    body.append("file", file, file.name);
    const room = encodeURIComponent(rid);
    const staged = await this.request<{ file: { _id: string } }>("v1/rooms.media/" + room, body);
    if (!staged.file?._id) throw new RequestError(0, "error.noFileId");
    const result = await this.request<{ message: WireMessage }>(
      "v1/rooms.mediaConfirm/" + room + "/" + encodeURIComponent(staged.file._id),
      { msg },
    );
    if (result.message?.rid !== rid || !result.message._id)
      throw new RequestError(0, "error.uploadUnconfirmed");
    return decodeMessage(result.message);
  }

  async send(rid: string, id: string, text: string, thread?: { tmid: string; tshow?: boolean }) {
    let result: { message: WireMessage };
    try {
      const payload = thread
        ? { _id: id, rid, msg: text, tmid: thread.tmid, ...(thread.tshow ? { tshow: true } : {}) }
        : { _id: id, rid, msg: text };
      result = await this.request("v1/chat.sendMessage", { message: payload });
    } catch (e) {
      // A lost response is ambiguous. Verify the original ID without sending twice.
      if (!(e instanceof RequestError) || (e.status >= 400 && e.status < 500 && e.status !== 409)) throw e;
      result = await this.request<{ message: WireMessage }>(
        "v1/chat.getMessage?msgId=" + encodeURIComponent(id),
      ).catch(() => {
        throw new RequestError(0, "error.sendUnconfirmed");
      });
    }
    if (result.message?._id !== id || result.message.rid !== rid || result.message.u?._id !== this.uid) {
      throw new RequestError(0, "error.mismatch");
    }
    return decodeMessage(result.message);
  }

  async edit(roomId: string, msgId: string, text: string) {
    const { message } = await this.request<{ message: WireMessage }>("v1/chat.update", {
      roomId,
      msgId,
      text,
    });
    return decodeMessage(message);
  }
  remove(roomId: string, msgId: string) {
    return this.request("v1/chat.delete", { roomId, msgId });
  }
  favorite(roomId: string, favorite: boolean) {
    return this.request("v1/rooms.favorite", { roomId, favorite });
  }
  read(rid: string) {
    return this.request("v1/subscriptions.read", { rid });
  }

  subscribe(events: ChatEvents) {
    return new LiveConnection(this.base, this.uid, this.token, events);
  }
  async logout() {
    try {
      if (this.token) await this.request("v1/logout", {});
    } finally {
      this.abort.abort();
      this.token = "";
      this.uid = "";
    }
  }
}

export type Status = "connecting" | "connected" | "reconnecting" | "limited" | "expired";
interface ChatEvents {
  status: (status: Status) => void;
  activity: (args: unknown) => void;
  presence: (status?: Presence, text?: string) => void;
  authenticated: () => void;
  message: (message: Message) => void;
  deletedMessage?: (id: string) => void;
  threadMessage?: (message: Message) => void;
  notification?: (notification: IncomingNotification) => void;
  avatarUpdated?: (username: string) => void;
  ready: () => void;
  refreshRooms: () => void;
}

interface Frame {
  msg: string;
  id?: string;
  result?: { id?: string };
  error?: unknown;
  subs?: string[];
  collection?: string;
  fields?: { eventName?: string; args?: unknown[] };
}

export class LiveConnection {
  private socket?: WebSocket;
  private authenticated = false;
  private sequence = 0;
  private rid = "";
  private attempt = 0;
  private timer?: number;
  private watchdog?: number;
  private heartbeat?: number;
  private stopped = false;
  private roomSub = "";
  private activitySub = "";
  private deleteSub = "";

  constructor(
    private base: string,
    private uid: string,
    private token: string,
    private events: ChatEvents,
  ) {
    this.connect();
  }

  private write(frame: object) {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(frame));
  }

  select(rid: string) {
    if (this.roomSub) this.write({ msg: "unsub", id: this.roomSub });
    if (this.activitySub) this.write({ msg: "unsub", id: this.activitySub });
    if (this.deleteSub) this.write({ msg: "unsub", id: this.deleteSub });
    this.rid = rid;
    this.roomSub = "";
    this.activitySub = "";
    this.deleteSub = "";
    if (!rid || !this.authenticated) return;
    this.roomSub = "room-" + ++this.sequence;
    this.write({ msg: "sub", name: "stream-room-messages", id: this.roomSub, params: [rid, false] });
    this.activitySub = "activity-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-notify-room",
      id: this.activitySub,
      params: [rid + "/user-activity", { useCollection: false, args: [] }],
    });
    this.deleteSub = "del-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-notify-room",
      id: this.deleteSub,
      params: [rid + "/deleteMessage", false],
    });
  }

  publishActivity(rid: string, name: string, actions: string[]) {
    if (!this.authenticated || !rid || !name) return;
    this.write({
      msg: "method",
      method: "stream-notify-room",
      id: "action-" + ++this.sequence,
      params: [rid + "/user-activity", name, actions, {}],
    });
  }

  private connect() {
    this.events.status(this.attempt ? "reconnecting" : "connecting");
    const retry = () => {
      this.disconnect();
      if (this.stopped) return;
      this.timer = setTimeout(() => this.connect(), Math.min(30000, 1200 * 2 ** this.attempt++));
      this.events.status("reconnecting");
    };
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.base.replace(/^http/, "ws") + "/websocket");
    } catch {
      retry();
      return;
    }
    this.socket = socket;
    const watch = () => {
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(retry, this.authenticated ? 90000 : 15000);
    };
    watch();
    socket.onclose = socket.onerror = () => {
      if (this.socket === socket) retry();
    };
    socket.onopen = () => {
      if (socket === this.socket)
        this.write({ msg: "connect", version: "1", support: ["1", "pre2", "pre1"] });
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== "string") return;
      let frame: Frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!frame?.msg) return;
      this.receive(frame);
      if (this.socket === socket) watch();
    };
  }

  private receive(f: Frame) {
    if (f.msg === "ping") this.write({ msg: "pong", id: f.id });
    if (f.msg === "connected")
      this.write({ msg: "method", method: "login", id: "login", params: [{ resume: this.token }] });
    if (f.msg === "result" && f.id === "login") {
      if (f.error || f.result?.id !== this.uid) {
        this.stop();
        this.events.status("expired");
        return;
      }
      this.authenticated = true;
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => this.write({ msg: "ping", id: String(++this.sequence) }), 30000);
      this.attempt = 0;
      this.events.status("connected");
      this.write({
        msg: "sub",
        id: "presence",
        name: "stream-user-presence",
        params: ["", { added: [this.uid] }],
      });
      this.events.authenticated();
      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "subs",
        params: [this.uid + "/subscriptions-changed", false],
      });
      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "notify",
        params: [this.uid + "/notification", false],
      });
      this.write({
        msg: "sub",
        name: "stream-notify-logged",
        id: "avatars",
        params: ["updateAvatar", false],
      });
      this.select(this.rid);
    }
    if (!this.authenticated) return;
    if (f.msg === "ready" && f.subs?.includes(this.roomSub)) {
      this.events.status("connected");
      this.events.ready();
    }
    if (f.msg === "nosub" && f.id === this.roomSub && f.error) this.events.status("limited");
    if (f.msg !== "changed") return;
    const fields = f.fields;
    if (
      this.activitySub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/user-activity"
    ) {
      this.events.activity(fields.args);
    }
    if (
      this.deleteSub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/deleteMessage"
    ) {
      const payload = fields.args?.[0] as { _id?: unknown } | undefined;
      if (typeof payload?._id === "string" && payload._id) {
        this.events.deletedMessage?.(payload._id);
      }
    }
    if (f.collection === "stream-user-presence" && fields?.eventName === this.uid) {
      const change = decodePresence(fields.args?.[0]);
      if (change) this.events.presence(change.status, change.text);
    }
    if (f.collection === "stream-notify-user" && fields?.eventName === this.uid + "/subscriptions-changed") {
      this.events.refreshRooms();
    }
    if (f.collection === "stream-notify-user" && fields?.eventName === this.uid + "/notification") {
      const incoming = decodeNotification(fields.args?.[0]);
      if (incoming) this.events.notification?.(incoming);
    }
    if (f.collection === "stream-notify-logged" && fields?.eventName === "updateAvatar") {
      const payload = fields.args?.[0] as { username?: unknown } | undefined;
      if (typeof payload?.username === "string" && payload.username) {
        this.events.avatarUpdated?.(payload.username);
      }
    }
    if (f.collection === "stream-room-messages" && fields?.eventName === this.rid) {
      const message = fields.args?.[0] as WireMessage | undefined;
      if (message?._id && message.rid === this.rid) {
        const decoded = decodeMessage(message);
        if (decoded.tmid) this.events.threadMessage?.(decoded);
        if (!decoded.tmid || message.tshow) this.events.message(decoded);
      }
    }
  }

  private disconnect() {
    clearTimeout(this.watchdog);
    clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = undefined;
    this.authenticated = false;
    this.roomSub = "";
    this.activitySub = "";
    this.deleteSub = "";
    socket?.close();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.disconnect();
    this.token = "";
  }
}
