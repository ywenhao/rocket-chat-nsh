import type { SiteVersion } from "./lifecycle";
import { decodeRing, type RingEvent } from "./desktopAlerts";
import {
  nativeHttpFetch,
  NativeEnterpriseWebSocket,
  workspaceUsesNativeNetwork,
} from "./certificates";
import type { AppButton, ComponentLink, Control } from "./appActions";
import type { Attribute } from "./access";
import { uploadStream, largeDownload, fileValidator, type Progress } from "./transfers";
import { loginPayload, passwordPayload, type ExternalLogin } from "./sso";
import { authorizedCallback, parseAuthorization, type Authorization } from "./authorization";
import { ManagementApi, safeSetting } from "./management";
import { evaluateServerCompatibility } from "./updater";
import type { ErrorKey, Notice } from "./language";
import type { EncryptedContent, SealedFile, WorkspaceE2E } from "./e2e";
import { maxDownloadBytes, type RoomExport } from "./export";
import type { WorkspacePermissions } from "./permissions";
import { decodeReactions, type ReactionMap } from "./reactions";
import {
  imageURL,
  messageFiles,
  messageImages,
  readBinary,
  readImage,
  validUploadName,
  type AttachmentFile,
  type AttachmentImage,
  type WireAttachment,
  type WireFile,
} from "./images";

export type Section = "teams" | "channels" | "direct";
export interface Room {
  abacAttributes?: Attribute[];
  abacAttributesRedacted?: boolean;
  id: string;
  name: string;
  slug?: string;
  username?: string;
  peerId?: string;
  section: Section;
  topic: string;
  announcement: string;
  description?: string;
  private: boolean;
  encrypted: boolean;
  readonly: boolean;
  archived?: boolean;
  favorite: boolean;
  unread: number;
  userMentions?: number;
  groupMentions?: number;
  alert?: boolean;
  hideUnreadStatus?: boolean;
  hideMentionStatus?: boolean;
  muted?: boolean;
  mutedUsers?: string[];
  ignoredUsers?: string[];
  blocked?: boolean;
  desktopNotifications?: string;
  mobilePushNotifications?: string;
  emailNotifications?: string;
  lastSeen?: number;
  lastMessageText?: string;
  lastMessageTime?: number;
  autoTranslate?: boolean;
  autoTranslateLanguage?: string;
  roles?: string[];
  exportable?: boolean;
  teamId?: string;
  teamMain?: boolean;
  prid?: string;
  avatarETag?: string;
  e2eKeyId?: string;
  e2eKey?: string;
  suggestedE2EKey?: string;
  oldRoomKeys?: { E2EKey?: string; e2eKeyId?: string }[];
  livechat?: boolean;
  federated?: boolean;
  unreadThreads?: string[];
  mentionedThreads?: string[];
  visitorToken?: string;
  visitorId?: string;
  onHold?: boolean;
  agent?: string;
  department?: string;
}

export interface RoomFileItem {
  id: string;
  name: string;
  type: string;
  typeGroup: string;
  size: number;
  url: string;
  uploadedAt: number;
  username?: string;
  description?: string;
}

export interface DiscussionItem {
  id: string;
  name: string;
  prid: string;
  msgs: number;
  lastMessageTime: number;
}

export interface SlashCommandItem {
  command: string;
  params?: string;
  description?: string;
}

export interface CustomEmojiItem {
  id?: string;
  version?: string;
  name: string;
  aliases: string[];
  extension: string;
}

export interface CustomStatusItem {
  id: string;
  name: string;
  statusType: Presence;
}

export interface SessionDevice {
  id: string;
  deviceName: string;
  osName: string;
  ip: string;
  loginAt: number;
  current: boolean;
}

export interface PersonalAccessToken {
  name: string;
  lastTokenPart: string;
  createdAt: number;
  bypassTwoFactor: boolean;
}

export interface ReadReceiptItem {
  id: string;
  userId: string;
  username: string;
  name: string;
  ts: number;
}

export interface VideoConferenceItem {
  id: string;
  rid: string;
  title?: string;
  type?: "direct" | "videoconference" | "livechat" | "voip";
  status: number;
  providerName: string;
  createdAt: number;
  usersCount?: number;
}

export interface VideoConferenceProvider {
  key: string;
  label: string;
}

export interface VideoConferenceCapabilities {
  mic?: boolean;
  cam?: boolean;
  title?: boolean;
}

export interface VideoConferenceCallConfig {
  providerName: string;
  livekit?: {
    serverUrl: string;
    token: string;
    roomName: string;
  };
}

export interface VideoConferenceStartResult {
  type: "direct" | "videoconference" | "livechat";
  callId: string;
  rid?: string;
  calleeId?: string;
  providerName: string;
}

export interface VideoConferenceJoinResult {
  url: string;
  providerName: string;
  callId?: string;
  rid?: string;
}

export interface DirectoryItem {
  id: string;
  name: string;
  username?: string;
  topic?: string;
  usersCount?: number;
  private?: boolean;
  type: "users" | "channels" | "teams";
}

export interface RegistrationField {
  key: string;
  label: string;
  required: boolean;
  options: string[];
  min: number;
  max: number;
}

export function registrationFields(raw: unknown): RegistrationField[] {
  if (typeof raw !== "string" || !raw.trim()) {
    return [];
  }
  try {
    const fields: unknown = JSON.parse(raw);
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      return [];
    }
    const result: RegistrationField[] = [];
    for (const [key, metadata] of Object.entries(fields)) {
      if (
        !key ||
        ["__proto__", "constructor", "prototype"].includes(key) ||
        !metadata ||
        typeof metadata !== "object"
      ) {
        continue;
      }
      const spec = metadata as Record<string, unknown>;
      const options =
        spec.type === "select" && Array.isArray(spec.options)
          ? spec.options.filter((s): s is string => typeof s === "string")
          : [];
      result.push({
        key,
        label: typeof spec.label === "string" ? spec.label : key,
        required: spec.required === true,
        options,
        min: typeof spec.minLength === "number" ? spec.minLength : 0,
        max: typeof spec.maxLength === "number" && spec.maxLength > 0 ? spec.maxLength : 0,
      });
    }
    return result;
  } catch {
    return [];
  }
}

export interface OutlookConfig {
  Enabled?: boolean;
  Exchange_Url?: string;
}

export interface PublicWorkspaceMeta {
  abac?: boolean;
  supportTool?: string;
  uniqueId?: string;
  outlook?: OutlookConfig;
  customFields: RegistrationField[];
  approval: boolean;
  verification: boolean;
  ldap: boolean;
  crowd?: boolean;
  setupWizard?: "pending" | "in_progress";
  siteName: string;
  registrationForm: string;
  terms: string;
  privacy: string;
  legal: string;
  e2eEnabled: boolean;
  readReceiptsEnabled: boolean;
  videoConfEnabled: boolean;
  livechatEnabled: boolean;
  autoTranslateEnabled: boolean;
}

export interface InviteItem {
  id: string;
  rid: string;
  url: string;
  uses: number;
  maxUses: number;
  days: number;
  expires: number;
}

export interface ModerationReportItem {
  userId: string;
  username: string;
  name: string;
  count: number;
  lastMessage: string;
}
import {
  previewDefaults,
  parseFeatures,
  validOption,
  type ConfigId,
  type SiteOption,
  type FeatureValue,
} from "./features";

export interface ServerUserPreferences {
  featuresPreview?: FeatureValue[];
  autoImageLoad: boolean;
  collapseMediaByDefault: boolean;
  desktopNotifications: string;
  emailNotificationMode: string;
  enableAutoAway: boolean;
  idleTimeLimit: number;
}

export interface CannedResponseItem {
  id: string;
  shortcut: string;
  text: string;
  scope?: "user" | "department" | "global";
  departmentId?: string;
  tags?: string[];
}

export interface LivechatInquiry {
  slaId?: string;
  priorityId?: string;
  due?: number;
  id: string;
  rid: string;
  name: string;
  message: string;
  ts: number;
}

export interface AdminStatsSummary {
  version: string;
  totalUsers: number;
  onlineUsers: number;
  totalRooms: number;
  totalMessages: number;
}

export interface AdminUserItem {
  id: string;
  username: string;
  name: string;
  active: boolean;
  roles: string[];
}

export interface AdminRoomItem {
  id: string;
  name: string;
  t: string;
  usersCount: number;
  msgs: number;
  archived: boolean;
}

export interface AdminSettingItem {
  id: string;
  type: string;
  value: string;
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
  utcOffset?: number;
  email?: string;
}

export interface SpotlightResult {
  users: { id: string; username: string; name: string; status: Presence; statusText: string }[];
  rooms: { id: string; name: string; slug: string; private: boolean; topic: string }[];
}

export interface MessageUrlPreview {
  url: string;
  host: string;
  title: string;
  description?: string;
  image?: string;
}

export type MessageAction = { label: string } & (
  | { kind: "link"; url: string }
  | { kind: "send" | "reply"; message: string }
  | { kind: "quote"; id: string }
);
export interface MessageRichAttachment {
  actions?: MessageAction[];
  color?: string;
  authorName?: string;
  title?: string;
  titleLink?: string;
  text?: string;
  fields?: { title: string; value: string; short?: boolean }[];
}

export interface CallRecord {
  _id: string;
  uid: string;
  callId: string;
  direction: "inbound" | "outbound";
  state: "ended" | "not-answered" | "failed" | "error" | "transferred" | "prevented";
  ts: string;
  duration: number;
  contactUsername?: string;
  contactId?: string;
  contactName?: string;
  externalContactName?: string;
  contactExtension?: string;
}

export type CallFilter = "all" | "inbound" | "outbound" | "missed";
export interface OAuthProvider {
  provider?: string;
  casURL?: string;
  popup?: boolean;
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

export interface RoomRoleEntry {
  uid: string;
  username?: string;
  name?: string;
  roles: string[];
}

export interface Message {
  id: string;
  rid: string;
  author: string;
  uid: string;
  bot?: boolean;
  text: string;
  placeholder?: "message.encrypted" | "message.system";
  time: number;
  updated: number;
  edited?: boolean;
  editedAt?: number;
  editedBy?: string;
  removedBy?: { uid: string; username?: string; author: string };
  attachment?: string;
  images?: AttachmentImage[];
  files?: AttachmentFile[];
  urls?: MessageUrlPreview[];
  richAttachments?: MessageRichAttachment[];
  username?: string;
  mentions?: { username: string; name?: string; teamId?: string }[];
  tmid?: string;
  tshow?: boolean;
  tlm?: number;
  replies?: string[];
  tcount?: number;
  blocks?: Control[];
  attachments?: WireAttachment[];
  reactions?: ReactionMap;
  pinned?: boolean;
  pinnedBy?: string;
  starredIds?: string[];
  encryptedRaw?: string | EncryptedContent;
  decrypted?: boolean;
  sealed?: SealedFile[];
  drid?: string;
  dcount?: number;
  systemType?: string;
  translations?: Record<string, string>;
}

interface MessageQuote {
  id: string;
  author: string;
  text: string;
  ts?: number;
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
  if (!Array.isArray(message.attachments)) {
    return [];
  }
  const quotes: MessageQuote[] = [];
  for (const item of message.attachments) {
    if (typeof item?.message_link !== "string" || !item.message_link) {
      continue;
    }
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
      ts: item.ts ? timestamp(item.ts) || undefined : undefined,
    });
  }
  return quotes;
}

export function stripLeadingQuote(text: string) {
  return text.replace(/^(?:\[\s*\]\([^)]+\?msg=[^)]+\)\s*)+/u, "");
}

export const presences = ["online", "away", "busy", "offline"] as const;
export type Presence = (typeof presences)[number];
const presenceCodes: readonly Presence[] = ["offline", "online", "away", "busy"];

// The per-user DDP stream carries [username, numeric status, status text, ...].
export function decodePresence(value: unknown) {
  if (!Array.isArray(value)) {
    return;
  }
  const [, code, message] = value;
  const status = Number.isInteger(code) ? presenceCodes[code] : undefined;
  const text = typeof message === "string" ? message : message === null ? "" : undefined;
  return status || text !== undefined ? { status, text } : undefined;
}

// stream-notify-logged "user-status" carries [uid, username, numeric/string status, statusText, ...].
export function decodeLoggedUserStatus(value: unknown) {
  if (!Array.isArray(value)) {
    return;
  }
  const [rawId, rawUsername, code, message] = value;
  const id = typeof rawId === "string" && rawId ? rawId : undefined;
  const username = typeof rawUsername === "string" && rawUsername ? rawUsername : undefined;
  if (!id && !username) {
    return;
  }
  const status = Number.isInteger(code)
    ? presenceCodes[code as number]
    : typeof code === "string"
      ? presences.find((p) => p === code)
      : undefined;
  const text = typeof message === "string" ? message : message === null ? "" : undefined;
  return status || text !== undefined ? { id, username, status, text } : undefined;
}

export function catchupNotification(
  room: Room,
  me: Identity,
  changes: Message[],
  since: number,
  removed: Pick<ReadonlySet<string>, "has">,
): IncomingNotification | undefined {
  const mode =
    room.desktopNotifications && room.desktopNotifications !== "default"
      ? room.desktopNotifications
      : me.preferences?.desktopNotifications;
  if (
    !since ||
    room.muted ||
    mode === "nothing" ||
    (!hasRoomUnread(room) && !room.unreadThreads?.length)
  ) {
    return;
  }
  let newest: Message | undefined;
  for (const m of changes) {
    if (
      !m.id ||
      m.rid !== room.id ||
      m.uid === me.id ||
      removed.has(m.id) ||
      m.edited ||
      (m.systemType && m.systemType !== "e2e") ||
      m.time <= Math.max(since, newest?.time ?? 0)
    ) {
      continue;
    }
    const mention = m.mentions?.some(
      (u) =>
        u.username === me.profile.username || u.username === "here" || u.username === "all",
    );
    const thread = m.tmid && room.unreadThreads?.includes(m.tmid);
    if (
      !thread &&
      (m.time <= (room.lastSeen ?? 0) || !hasRoomUnread(room) || (m.tmid && !m.tshow))
    ) {
      continue;
    }
    if (
      !mention &&
      !thread &&
      mode !== "all" &&
      (mode === "mentions" || room.section !== "direct")
    ) {
      continue;
    }
    newest = m;
  }
  if (!newest) {
    return;
  }
  return {
    id: newest.id,
    rid: room.id,
    tmid: newest.tmid,
    title: room.name,
    senderId: newest.uid,
    senderName: newest.author,
    body: room.encrypted ? "" : newest.text,
    encrypted: room.encrypted,
  };
}

export function decodeNotification(value: unknown): IncomingNotification | undefined {
  if (!value || typeof value !== "object") {
    return;
  }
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
  if (!rid) {
    return;
  }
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
  outlook?: OutlookConfig;
  id: string;
  name: string;
  profile: Profile;
  presence: Presence;
  statusText: string;
  avatarETag?: string;
  hasPassword?: boolean;
  requirePasswordChange?: boolean;
  totpEnabled?: boolean;
  roles?: string[];
  preferences?: {
    featuresPreview?: FeatureValue[] | string;
    autoImageLoad?: boolean;
    collapseMediaByDefault?: boolean;
    desktopNotifications?: string;
  };
}

const accountSettings = [
  "AllowFeaturePreview",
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
  "TwoFactorAuthentication_Enabled",
  "TwoFactorAuthentication_By_TOTP_Enabled",
] as const;
const displaySettings = {
  useRealName: "UI_Use_Real_Name",
  autoImageLoad: "Accounts_Default_User_Preferences_autoImageLoad",
  collapseMediaByDefault: "Accounts_Default_User_Preferences_collapseMediaByDefault",
} as const;
const messageBoolSettings = [
  "Troubleshoot_Disable_Teams_Mention",
  "Message_AllowEditing",
  "Message_AllowDeleting",
  "Message_ShowDeletedStatus",
  "FileUpload_Enabled",
  "FileUpload_Enabled_Direct",
  "E2E_Enable_Encrypt_Files",
  "Message_AllowPinning",
  "Message_AllowStarring",
] as const;
const messageNumberSettings = [
  "FileUpload_MaxFileSize",
  "Message_AllowEditing_BlockEditInMinutes",
  "Message_AllowDeleting_BlockDeleteInMinutes",
] as const;
const mediaSettings = [
  "FileUpload_MediaTypeBlackList",
  "FileUpload_MediaTypeWhiteList",
] as const;
export type AccountPolicy = Partial<
  Record<
    | (typeof accountSettings)[number]
    | keyof typeof displaySettings
    | (typeof messageBoolSettings)[number],
    boolean
  > &
    Record<(typeof mediaSettings)[number], string> &
    Record<(typeof messageNumberSettings)[number], number> & {
      Site_Name: string;
      featureDefaults: FeatureValue[];
      brandIcon: string;
      brandColor: string;
      VoIP_TeamCollab_Ice_Servers: string;
      VideoConf_Conference_Window_Enabled: boolean;
    }
>;
export type VerificationMethod = "password" | "totp" | "email";
interface Verification {
  method: VerificationMethod;
  code: string;
}

export const maxAvatarSize = 8 * 1024 * 1024;

export async function avatarData(image: Blob) {
  const type = image.type.toLowerCase().split(";")[0];
  if (!/^image\/(png|jpeg|gif|webp)$/.test(type) || !image.size || image.size > maxAvatarSize) {
    throw new RequestError(0, "error.avatarFile");
  }
  return (
    "data:" + type + ";base64," + Buffer.from(await image.arrayBuffer()).toString("base64")
  );
}

interface ServerRoom {
  abacAttributes?: Attribute[];
  abacAttributesRedacted?: boolean;
  _id: string;
  t: string;
  name?: string;
  fname?: string;
  topic?: string;
  announcement?: string;
  description?: string;
  teamId?: string;
  teamMain?: boolean;
  prid?: string;
  avatarETag?: string;
  encrypted?: boolean;
  e2eKeyId?: string;
  ro?: boolean;
  federated?: boolean;
  archived?: boolean;
  lm?: Stamp;
  lastMessage?: { msg?: string; t?: string; ts?: Stamp };
  uids?: string[];
  v?: { token?: string; _id?: string };
  onHold?: boolean;
  servedBy?: { username?: string; name?: string };
  departmentId?: string;
  muted?: string[];
}

interface Subscription extends Partial<ServerRoom> {
  rid: string;
  status?: string;
  inviter?: { username?: string };
  roles?: string[];
  open?: boolean;
  f?: boolean;
  unread?: number;
  userMentions?: number;
  groupMentions?: number;
  alert?: boolean;
  tunread?: string[];
  tunreadUser?: string[];
  tunreadGroup?: string[];
  unreadAlert?: string;
  hideUnreadStatus?: boolean;
  hideMentionStatus?: boolean;
  disableNotifications?: boolean;
  ignored?: string[];
  blocker?: boolean;
  desktopNotifications?: string;
  mobilePushNotifications?: string;
  emailNotifications?: string;
  autoTranslate?: boolean;
  autoTranslateLanguage?: string;
  E2EKey?: string;
  E2ESuggestedKey?: string;
  suggestedE2EKey?: string;
  oldRoomKeys?: { E2EKey?: string; e2eKeyId?: string }[];
  ls?: Stamp;
}

export type Badge = number | "dot";

export function hasRoomUnread(room: Room) {
  return !!(room.unread || room.alert || room.userMentions || room.groupMentions);
}

// Mentions may already be counted as unread. Thread receipts are independent.
export function roomBadge(room: Room): Badge {
  if (room.hideUnreadStatus || room.muted) {
    return 0;
  }
  const mentions = room.hideMentionStatus
    ? 0
    : (room.userMentions ?? 0) + (room.groupMentions ?? 0);
  return room.unread || mentions || (room.alert || room.unreadThreads?.length ? "dot" : 0);
}

function threadIds(...groups: (string[] | undefined)[]) {
  return [
    ...new Set(
      groups.flatMap((ids) =>
        Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && id) : [],
      ),
    ),
  ];
}

export function combineBadges(badges: readonly Badge[]): Badge {
  let total = 0;
  let dot = false;
  for (const value of badges) {
    if (value === "dot") {
      dot = true;
    } else {
      total += value;
    }
  }
  return total || (dot ? "dot" : 0);
}

export type JoinState = "pending" | "rejected";
export function joinState(status: unknown): JoinState | undefined {
  if (typeof status !== "string") {
    return;
  }
  if (/^(?:PENDING|REQUESTED|PENDING_APPROVAL|WAITING)$/i.test(status)) {
    return "pending";
  }
  if (/^(?:REJECTED|DENIED|BANNED|DECLINED)$/i.test(status)) {
    return "rejected";
  }
  return;
}

export function roomIndex(rooms: ServerRoom[], subs: Subscription[], myUid?: string): Room[] {
  const index = new Map(rooms.map((room) => [room._id, room]));
  const visible: Room[] = [];
  for (const sub of subs) {
    const room = index.get(sub.rid);
    if (
      !room ||
      sub.open === false ||
      room.archived ||
      joinState(sub.status) ||
      sub.status === "INVITED"
    ) {
      continue;
    }
    const dm = room.t === "d";
    const peer = dm && sub.name && !sub.name.includes(",") ? sub.name : undefined;
    const uids = Array.isArray(room.uids)
      ? room.uids.filter((id): id is string => typeof id === "string" && !!id)
      : [];
    let peerId =
      dm && peer && uids.length > 0 && uids.length <= 2
        ? ((myUid ? uids.find((id) => id !== myUid) : undefined) ?? uids[0])
        : undefined;
    if (!peerId && dm && peer && myUid) {
      if (sub.rid === myUid + myUid) {
        peerId = myUid;
      } else if (sub.rid.startsWith(myUid) && sub.rid.length > myUid.length) {
        peerId = sub.rid.slice(myUid.length);
      } else if (sub.rid.endsWith(myUid) && sub.rid.length > myUid.length) {
        peerId = sub.rid.slice(0, -myUid.length);
      }
    }
    visible.push({
      id: sub.rid,
      name: (dm ? sub.fname || sub.name : room.fname || room.name) || sub.name || sub.rid,
      slug: room.name || sub.name,
      username: peer,
      peerId,
      section: dm ? "direct" : room.teamMain || sub.teamMain ? "teams" : "channels",
      private: room.t === "p",
      roles: Array.isArray(sub.roles) ? sub.roles : [],
      exportable: ["c", "p", "d"].includes(room.t),
      encrypted: !!(room.encrypted || sub.encrypted),
      readonly: !!room.ro,
      archived: !!room.archived,
      topic: room.topic || "",
      announcement: room.announcement || "",
      description: room.description || "",
      ...(room.abacAttributesRedacted
        ? { abacAttributesRedacted: true }
        : Array.isArray(room.abacAttributes)
          ? { abacAttributes: room.abacAttributes }
          : {}),
      favorite: !!sub.f,
      unread: sub.unread && Number.isSafeInteger(sub.unread) && sub.unread > 0 ? sub.unread : 0,
      userMentions:
        sub.userMentions && Number.isSafeInteger(sub.userMentions) && sub.userMentions > 0
          ? sub.userMentions
          : 0,
      groupMentions:
        sub.groupMentions && Number.isSafeInteger(sub.groupMentions) && sub.groupMentions > 0
          ? sub.groupMentions
          : 0,
      alert: !!sub.alert && sub.unreadAlert !== "nothing",
      hideUnreadStatus: !!sub.hideUnreadStatus,
      hideMentionStatus: !!sub.hideMentionStatus,
      muted: !!sub.disableNotifications,
      mutedUsers: Array.isArray(room.muted)
        ? room.muted.filter((u): u is string => typeof u === "string" && !!u)
        : undefined,
      ignoredUsers: Array.isArray(sub.ignored)
        ? sub.ignored.filter((u): u is string => typeof u === "string" && !!u)
        : undefined,
      blocked: sub.blocker === true ? true : undefined,
      desktopNotifications: sub.desktopNotifications || "default",
      mobilePushNotifications: sub.mobilePushNotifications || "default",
      emailNotifications: sub.emailNotifications || "default",
      lastSeen: sub.ls ? timestamp(sub.ls) : undefined,
      lastMessageText:
        room.lastMessage?.t === "e2e" ? undefined : room.lastMessage?.msg || undefined,
      lastMessageTime: room.lm
        ? timestamp(room.lm)
        : room.lastMessage?.ts
          ? timestamp(room.lastMessage.ts)
          : undefined,
      autoTranslate: !!sub.autoTranslate,
      autoTranslateLanguage: sub.autoTranslateLanguage || undefined,
      teamId: room.teamId || sub.teamId,
      teamMain: !!(room.teamMain || sub.teamMain),
      prid: room.prid || sub.prid,
      avatarETag:
        typeof room.avatarETag === "string" && room.avatarETag ? room.avatarETag : undefined,
      e2eKeyId: room.e2eKeyId,
      e2eKey: typeof sub.E2EKey === "string" ? sub.E2EKey : undefined,
      suggestedE2EKey:
        typeof sub.E2ESuggestedKey === "string"
          ? sub.E2ESuggestedKey
          : typeof sub.suggestedE2EKey === "string"
            ? sub.suggestedE2EKey
            : undefined,
      oldRoomKeys: Array.isArray(sub.oldRoomKeys) ? sub.oldRoomKeys : undefined,
      livechat: room.t === "l",
      federated: room.federated === true,
      unreadThreads: threadIds(sub.tunread, sub.tunreadUser, sub.tunreadGroup),
      mentionedThreads: threadIds(sub.tunreadUser, sub.tunreadGroup),
      visitorToken: room.v?.token,
      visitorId: room.v?._id,
      onHold: room.onHold ?? sub.onHold,
      agent: room.servedBy?.username || room.servedBy?.name,
      department: room.departmentId,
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
  location?: { type?: string; coordinates?: number[] };
  _id: string;
  rid: string;
  msg?: string;
  t?: string;
  ts: Stamp;
  _updatedAt?: Stamp;
  editedAt?: Stamp;
  editedBy?: { _id?: string; username?: string; name?: string };
  u?: { _id: string; name?: string; username?: string };
  mentions?: unknown;
  bot?: unknown;
  file?: WireFile;
  blocks?: Control[];
  attachments?: WireAttachment[];
  urls?: {
    url?: string;
    ignoreParse?: boolean;
    parsedUrl?: { host?: string };
    meta?: {
      ogTitle?: string;
      pageTitle?: string;
      ogDescription?: string;
      description?: string;
      ogImage?: string;
    };
  }[];
  tmid?: string;
  tshow?: boolean;
  tlm?: Stamp;
  replies?: string[];
  tcount?: number;
  reactions?: unknown;
  pinned?: boolean;
  pinnedBy?: { username?: string };
  starred?: { _id?: string }[];
  content?: EncryptedContent;
  drid?: string;
  dcount?: number;
  translations?: Record<string, unknown>;
}

function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) {
    return undefined;
  }
  try {
    const parsed = new URL(raw.trim());
    if (
      !parsed.username &&
      !parsed.password &&
      (parsed.protocol === "http:" || parsed.protocol === "https:")
    ) {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function decodeUrlPreviews(urls: WireMessage["urls"]): MessageUrlPreview[] | undefined {
  if (!Array.isArray(urls)) {
    return undefined;
  }
  const out: MessageUrlPreview[] = [];
  for (const item of urls) {
    if (!item || item.ignoreParse) {
      continue;
    }
    const url = safeHttpUrl(item.url);
    if (!url) {
      continue;
    }
    const title = (item.meta?.ogTitle || item.meta?.pageTitle || "").trim();
    const description = (item.meta?.ogDescription || item.meta?.description || "").trim();
    if (!title && !description) {
      continue;
    }
    let host = typeof item.parsedUrl?.host === "string" ? item.parsedUrl.host.trim() : "";
    if (!host) {
      try {
        host = new URL(url).host;
      } catch {
        host = "";
      }
    }
    out.push({
      url,
      host,
      title: title || host || url,
      description: description || undefined,
      image: safeHttpUrl(item.meta?.ogImage),
    });
  }
  return out.length ? out : undefined;
}

function decodeRichAttachments(
  attachments: WireAttachment[] | undefined,
): MessageRichAttachment[] | undefined {
  if (!Array.isArray(attachments)) {
    return undefined;
  }
  const out: MessageRichAttachment[] = [];
  for (const item of attachments) {
    if (!item || typeof item !== "object") {
      continue;
    }
    if (item.message_link || item.image_url || item.title_link_download) {
      continue;
    }
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const text = typeof item.text === "string" ? item.text.trim() : "";
    const authorName = typeof item.author_name === "string" ? item.author_name.trim() : "";
    const fields = Array.isArray(item.fields)
      ? item.fields
          .filter(
            (f): f is { title: string; value: string; short?: boolean } =>
              typeof f?.title === "string" && typeof f?.value === "string",
          )
          .map((f) => ({ title: f.title, value: f.value, short: !!f.short }))
      : [];
    const actions: MessageAction[] = [];
    if (Array.isArray(item.actions)) {
      for (const action of item.actions) {
        if (
          action?.type !== "button" ||
          typeof action.text !== "string" ||
          !action.text.trim()
        ) {
          continue;
        }
        const label = action.text.trim();
        if (action.url) {
          const url = safeHttpUrl(action.url);
          if (url) {
            actions.push({ label, kind: "link", url });
          }
          continue;
        }
        if (!action.msg_in_chat_window) {
          continue;
        }
        if (
          action.msg_processing_type === "respondWithQuotedMessage" &&
          typeof action.msgId === "string" &&
          action.msgId
        ) {
          actions.push({ label, kind: "quote", id: action.msgId });
        } else if (typeof action.msg === "string" && action.msg.trim()) {
          if (action.msg_processing_type === "respondWithMessage") {
            actions.push({ label, kind: "reply", message: action.msg.trim() });
          } else if (
            !action.msg_processing_type ||
            action.msg_processing_type === "sendMessage"
          ) {
            actions.push({ label, kind: "send", message: action.msg.trim() });
          }
        }
      }
    }
    if (!title && !text && !fields.length && !actions.length) {
      continue;
    }
    const color =
      typeof item.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(item.color.trim())
        ? item.color.trim()
        : undefined;
    out.push({
      color,
      authorName: authorName || undefined,
      title: title || undefined,
      titleLink: safeHttpUrl(item.title_link),
      text: text || undefined,
      fields: fields.length ? fields : undefined,
      actions: actions.length ? actions : undefined,
    });
  }
  return out.length ? out : undefined;
}

export function decodeUserMentions(raw: unknown): Message["mentions"] {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const mentions: NonNullable<Message["mentions"]> = [];
  for (const item of raw) {
    if (item?.type === "team" || item?.teamId) {
      const teamId = item.teamId ?? item._id;
      if (
        typeof teamId === "string" &&
        teamId &&
        typeof item.name === "string" &&
        /^[\p{L}\p{M}\p{N}_.-]+$/u.test(item.name)
      ) {
        mentions.push({ username: item.name, name: item.name, teamId });
      }
      continue;
    }
    if (typeof item?.username !== "string") {
      continue;
    }
    const username = item.username.trim();
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!username) {
      continue;
    }
    mentions.push(name && name !== username ? { username, name } : { username });
  }
  return mentions.length ? mentions : undefined;
}

export function locationText(point: WireMessage["location"]) {
  const [lon, lat] = Array.isArray(point?.coordinates) ? point.coordinates : [];
  return point?.type === "Point" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
    ? "📍 geo:" + lat + "," + lon
    : "";
}

// A removal keeps the original sender and position, never the body or attachments.
export function removedMessage(
  m: Pick<
    Message,
    | "id"
    | "rid"
    | "author"
    | "uid"
    | "username"
    | "time"
    | "updated"
    | "tmid"
    | "tcount"
    | "tlm"
  >,
  actor?: Message["removedBy"],
): Message {
  const uid = typeof actor?.uid === "string" ? actor.uid : "";
  const username = typeof actor?.username === "string" ? actor.username : undefined;
  const author = typeof actor?.author === "string" ? actor.author : "";
  const sameSender = uid && m.uid ? uid === m.uid : !!username && username === m.username;
  return {
    id: m.id,
    rid: m.rid,
    author: m.author,
    uid: m.uid,
    username: m.username,
    time: m.time,
    updated: m.updated,
    tmid: m.tmid,
    tcount: m.tcount,
    tlm: m.tlm,
    text: "",
    placeholder: "message.system",
    systemType: "rm",
    removedBy: sameSender
      ? { uid: uid || m.uid, username: username || m.username, author: author || m.author }
      : uid || username || author
        ? { uid, username, author }
        : undefined,
  };
}

export function decodeMessage(m: WireMessage): Message {
  const header = {
    id: m._id,
    rid: m.rid,
    author: m.u?.name || m.u?.username || "",
    uid: m.u?._id || "",
    username: m.u?.username,
    time: timestamp(m.ts),
    updated: timestamp(m._updatedAt ?? m.ts),
    tmid: m.tmid,
    tlm: m.tlm ? timestamp(m.tlm) : undefined,
    tcount: m.tcount,
  };
  // Rocket.Chat keeps the sender in u and writes the deletion actor to editedBy.
  if (m.t === "rm") {
    return removedMessage(header, {
      uid: m.editedBy?._id ?? "",
      username: m.editedBy?.username,
      author: m.editedBy?.name ?? "",
    });
  }
  const text = m.t === "e2e" ? "" : m.msg || locationText(m.location);
  const images = m.t === "e2e" ? undefined : messageImages(m.file, m.attachments);
  const files = m.t === "e2e" ? undefined : messageFiles(m.file, m.attachments);
  const urls = m.t === "e2e" ? undefined : decodeUrlPreviews(m.urls);
  const richAttachments = m.t === "e2e" ? undefined : decodeRichAttachments(m.attachments);
  const starredIds = Array.isArray(m.starred)
    ? m.starred.map((s) => s?._id).filter((id): id is string => typeof id === "string" && !!id)
    : undefined;
  const translations: Record<string, string> | undefined =
    m.t !== "e2e" && m.translations && typeof m.translations === "object"
      ? Object.fromEntries(
          Object.entries(m.translations).filter(([, v]) => typeof v === "string") as [
            string,
            string,
          ][],
        )
      : undefined;
  const encryptedRaw =
    m.t === "e2e"
      ? m.content && typeof m.content === "object" && typeof m.content.ciphertext === "string"
        ? m.content
        : typeof m.msg === "string" && m.msg
          ? m.msg
          : undefined
      : undefined;
  return {
    ...header,
    mentions: m.t === "e2e" ? undefined : decodeUserMentions(m.mentions),
    bot: !!m.bot,
    tshow: m.tshow,
    replies: m.replies,
    blocks:
      m.t !== "e2e" && Array.isArray(m.blocks)
        ? m.blocks.slice(0, 100).filter((b) => b && typeof b.type === "string")
        : undefined,
    attachments: m.t !== "e2e" && Array.isArray(m.attachments) ? m.attachments : undefined,
    reactions: m.t === "e2e" ? undefined : decodeReactions(m.reactions),
    pinned: !!m.pinned,
    pinnedBy: typeof m.pinnedBy?.username === "string" ? m.pinnedBy.username : undefined,
    starredIds: starredIds?.length ? starredIds : undefined,
    encryptedRaw,
    drid: typeof m.drid === "string" ? m.drid : undefined,
    dcount: typeof m.dcount === "number" ? m.dcount : undefined,
    systemType: typeof m.t === "string" && m.t ? m.t : undefined,
    translations: translations && Object.keys(translations).length ? translations : undefined,
    text,
    placeholder:
      m.t === "e2e"
        ? "message.encrypted"
        : !text &&
            !m.file &&
            !images &&
            !files &&
            !m.blocks?.length &&
            !(Array.isArray(m.attachments) && m.attachments.length)
          ? "message.system"
          : undefined,
    attachment:
      m.t !== "e2e" && (m.file || images || files)
        ? m.file?.name || images?.[0].title || files?.[0].title || ""
        : undefined,
    images,
    files,
    urls,
    richAttachments,
    edited: !!m.editedAt,
    editedAt: m.editedAt ? timestamp(m.editedAt) || undefined : undefined,
    editedBy:
      typeof m.editedBy?.username === "string" && m.editedBy.username
        ? m.editedBy.username
        : undefined,
  };
}

// HTTP history, send acknowledgements and DDP echoes can arrive in any order.
export function mergeMessages(current: Message[], incoming: Message[], rid: string) {
  const byID = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) {
    if (m.rid !== rid || !m.id) {
      continue;
    }
    const prior = byID.get(m.id);
    if (!prior) {
      byID.set(m.id, m);
      continue;
    }

    // A cached removal is final even if an old page or send acknowledgement arrives later.
    if (
      prior.systemType === "rm" &&
      (m.systemType !== "rm" || (prior.removedBy && !m.removedBy))
    ) {
      continue;
    }
    const incomingEncryptedStub = m.placeholder === "message.encrypted" && !m.decrypted;
    if (prior.decrypted && incomingEncryptedStub && m.updated <= prior.updated) {
      continue;
    }
    if (
      m.updated > prior.updated ||
      (m.updated === prior.updated && (m.decrypted || !prior.decrypted))
    ) {
      byID.set(m.id, m);
    }
  }
  return [...byID.values()].sort((a, b) => a.time - b.time);
}

export function workspaceURL(input: string) {
  const value = input.trim();
  if (!value) {
    throw new RequestError(0, "error.missingAddress");
  }
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : "https://" + value);
  } catch {
    throw new RequestError(0, "error.invalidAddress");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RequestError(0, "error.https");
  }
  if (
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(value)
  ) {
    throw new RequestError(0, "error.unsafeAddress");
  }
  return (url.origin + url.pathname).replace(/\/+$/, "");
}

export function inviteLink(raw: string) {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.hash) {
      return null;
    }
    let base = "";
    let token = "";
    const isGoInvite =
      url.protocol === "https:" &&
      url.hostname.toLowerCase() === "go.rocket.chat" &&
      !url.port &&
      /^\/invite\/?$/i.test(url.pathname);
    const isSchemeInvite =
      url.protocol === "rocketchat:" &&
      !url.port &&
      ((/^invite$/i.test(url.hostname) && (url.pathname === "" || url.pathname === "/")) ||
        (!url.hostname && /^\/+invite\/?$/i.test(url.pathname)));
    if (isGoInvite || isSchemeInvite) {
      const host = url.searchParams.get("host") || "";
      const path = url.searchParams.get("path") || "";
      const parts = /^(.*?)(?:^|\/)invite\/([a-zA-Z0-9_-]{1,256})$/.exec(path);
      if (
        !parts ||
        !host ||
        url.searchParams.getAll("host").length !== 1 ||
        url.searchParams.getAll("path").length !== 1
      ) {
        return null;
      }
      const prefix = parts[1];
      if (
        prefix &&
        (/[?#\\]/.test(prefix) ||
          prefix
            .replace(/^\/+|\/+$/g, "")
            .split("/")
            .some((seg) => !seg || seg === "." || seg === ".."))
      ) {
        return null;
      }
      const site = workspaceURL(
        !host.includes("://") && url.searchParams.get("secure") === "no"
          ? "http://" + host
          : host,
      );
      const siteUrl = new URL(site);
      const sitePath = siteUrl.pathname.replace(/\/+$/, "");
      const cleanPrefix = prefix ? "/" + prefix.replace(/^\/+|\/+$/g, "") : "";
      if (!cleanPrefix || cleanPrefix === sitePath) {
        base = site;
      } else if (sitePath && cleanPrefix.startsWith(sitePath + "/")) {
        base = workspaceURL(siteUrl.origin + cleanPrefix);
      } else {
        base = workspaceURL(site + cleanPrefix);
      }
      token = parts[2];
    } else {
      if (url.hostname.toLowerCase() === "go.rocket.chat") {
        return null;
      }
      const match = /^(.*)\/invite\/([a-zA-Z0-9_-]{1,256})$/.exec(url.pathname);
      if (!match || url.search || !["http:", "https:"].includes(url.protocol)) {
        return null;
      }
      base = workspaceURL(url.origin + match[1]);
      token = match[2];
    }
    return { base, token };
  } catch {
    return null;
  }
}

export class WorkspaceDestination extends Error {
  constructor(readonly base: string) {
    super("Confirm workspace destination");
  }
}

export function shortNameTarget(input: string) {
  const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\/[^?#]*)?$/i.exec(input.trim());
  if (!match || /^(localhost|[0-9]+)$/i.test(match[1])) {
    return null;
  }
  return workspaceURL("https://" + match[1] + ".rocket.chat" + (match[2] || ""));
}

export class RequestError extends Error {
  constructor(
    public status: number,
    readonly key: ErrorKey,
    readonly challenge?: VerificationMethod,
    readonly retryAfterMs?: number,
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
  if (
    code === "error-user-registration-secret" ||
    code === "error-user-registration-custom-field"
  ) {
    return "error.registration";
  }
  if (code === "error-user-lacks-message-impersonate-permission") {
    return "error.hookActor";
  }
  if (code === "error-action-not-allowed") {
    return "error.forbidden";
  }
  if (code === "error-invalid-dates") {
    return "error.exportDates";
  }
  if (code === "error-invalid-recipient") {
    return "error.exportRecipient";
  }
  if (code === "restricted-workspace") {
    return "error.restricted";
  }
  if (
    code === "error-room-is-read-only" ||
    code === "You can't send messages because the room is readonly."
  ) {
    return "error.roomReadOnly";
  }
  if (code === "totp-required") {
    return "error.twoFactor";
  }
  if (code === "totp-invalid" || code === "invalid-totp" || code === "error-invalid-password") {
    return "error.verification";
  }
  if (code === "totp-max-attempts") {
    return "error.rateLimit";
  }
  if (
    code === "error-not-allowed" ||
    code === "error-status-not-allowed" ||
    code === "error-presence-disabled"
  ) {
    return "error.forbidden";
  }
  if (code?.startsWith("error-password-") || code?.startsWith("error-invalid-new-password")) {
    return "error.passwordPolicy";
  }
  if (code === "error-invalid-username" || code === "error-field-unavailable-username") {
    return "error.username";
  }
  if (code === "error-invalid-email" || code === "error-email-already-in-use") {
    return "error.email";
  }
  if (code === "error-duplicate-channel-name") {
    return "error.channelDuplicate";
  }
  if (code === "error-invalid-room-name") {
    return "error.channelName";
  }
  if (
    code &&
    [
      "error-you-are-last-owner",
      "error-remove-last-owner",
      "last-owner-can-not-be-removed",
    ].includes(code)
  ) {
    return "error.lastOwner";
  }
  if (code === "error-join-request-pending" || code === "error-pending-approval") {
    return "error.pendingRoom";
  }
  if (code === "error-join-request-denied" || code === "error-join-request-rejected") {
    return "error.joinDenied";
  }
  if (code === "error-code-required" || code === "error-code-invalid") {
    return "error.joinCode";
  }
  if (status === 401) {
    return "error.unauthorized";
  }
  if (status === 403) {
    return "error.forbidden";
  }
  if (status === 429) {
    return "error.rateLimit";
  }
  return "error.http";
}

function retryDelay(headers: Headers) {
  const after = headers.get("Retry-After");
  if (after) {
    const delay = Number.isFinite(Number(after))
      ? Number(after) * 1000
      : Date.parse(after) - Date.now();
    if (delay > 0) {
      return delay;
    }
  }
  const reset = Number(headers.get("X-RateLimit-Reset"));
  const deadline = reset < 1e12 ? reset * 1000 : reset;
  return deadline > Date.now() ? deadline - Date.now() : 5000;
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
  private grants = new AbortController();
  invalidateGrants() {
    this.grants.abort();
    this.grants = new AbortController();
  }
  onUnauthorized?: () => void;
  readonly management = new ManagementApi(
    <T>(path: string, data?: object, cancel?: AbortSignal, method?: "DELETE" | "PUT") =>
      this.request<T>(
        "v1/" + path,
        data,
        undefined,
        method,
        undefined,
        cancel ? AbortSignal.any([this.grants.signal, cancel]) : this.grants.signal,
      ),
  );
  constructor(readonly base: string) {}

  static fromSession(base: string, uid: string, token: string) {
    const client = new Client(base);
    client.uid = uid;
    client.token = token;
    return client;
  }

  credentials() {
    return this.token && this.uid
      ? { base: this.base, uid: this.uid, token: this.token }
      : null;
  }

  private authHeaders(): Record<string, string> {
    return this.token ? { "X-Auth-Token": this.token, "X-User-Id": this.uid } : {};
  }

  // Rocket.Chat's /avatar/ and /file-upload/ Express routes verify rc_uid/rc_token
  // cookies when FileUpload_ProtectFiles is enabled. Only send on same-origin
  // requests with redirect: "error".
  private mediaHeaders(): Record<string, string> {
    if (!this.token) {
      return {};
    }
    return {
      ...this.authHeaders(),
      Cookie: `rc_uid=${encodeURIComponent(this.uid)}; rc_token=${encodeURIComponent(this.token)}`,
    };
  }

  dispose() {
    this.onUnauthorized = undefined;
    this.abort.abort();
  }

  private async request<T>(
    path: string,
    data?: object,
    verification?: Verification,
    methodOverride?: "GET" | "POST" | "DELETE" | "PUT",
    onHeaders?: (headers: Headers) => void,
    cancel?: AbortSignal,
    progress?: (percent: number) => void,
  ): Promise<T> {
    // Privileged reads outside ManagementApi also belong to this grant snapshot.
    if (
      /^(?:v1\/(?:statistics|users\.list|rooms\.(?:adminRooms|bannedUsers)|settings(?:\/[^?]+)?|moderation\.[^?]+|listInvites|livechat\/[^?]+|canned-responses|audit\.[^?]+))(?:\?|$)/.test(
        path,
      ) &&
      !data
    ) {
      cancel = cancel ? AbortSignal.any([this.grants.signal, cancel]) : this.grants.signal;
    }
    const headers: Record<string, string> = path === "info" ? {} : this.authHeaders();
    if (verification) {
      headers["X-2FA-Method"] = verification.method;
      if (verification.method === "password") {
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(verification.code),
        );
        headers["X-2FA-Code"] = Buffer.from(digest).toString("hex");
      } else {
        headers["X-2FA-Code"] = verification.code;
      }
    }
    const upload = data instanceof FormData;
    const part = upload && progress ? data.get("file") : null;
    // One-chunk files only have start/finish transitions. Preserve native
    // FormData encoding (including the original filename) on that path.
    if (part instanceof File && part.size <= 65536) {
      progress?.(0);
    }
    const stream =
      part instanceof File && part.size > 65536 && progress
        ? uploadStream(part, progress)
        : undefined;
    if (stream) {
      headers["Content-Type"] = stream.type;
    }
    if ((data && !upload) || path.startsWith("v1/calendar-events.")) {
      headers["Content-Type"] = "application/json";
    }
    let response: Response;
    let text: string;
    let status = 0;
    let ok = false;
    let responseHeaders: Headers;
    try {
      // Explicit sign-out runs after the workspace has cancelled its other requests.
      const timeoutMs =
        upload || path === "v1/uploadImportFile" || path === "v1/getImportFileData"
          ? 90000
          : 15000;
      const timeout = AbortSignal.timeout(timeoutMs);
      const reqSignal =
        path === "v1/logout"
          ? timeout
          : AbortSignal.any(
              cancel ? [this.abort.signal, timeout, cancel] : [this.abort.signal, timeout],
            );
      const workspaceScope = this.uid ? this.base + "|" + this.uid : this.base;
      const method = methodOverride ?? (data ? "POST" : "GET");
      if (!upload && !stream && workspaceUsesNativeNetwork(this.base, workspaceScope)) {
        const nativeRes = await nativeHttpFetch(this.base + "/api/" + path, {
          method,
          headers,
          body: data ? JSON.stringify(data) : undefined,
          signal: reqSignal,
          timeoutMs,
          workspaceKey: workspaceScope,
        });
        status = nativeRes.status;
        ok = status >= 200 && status < 300;
        responseHeaders = new Headers(nativeRes.headers);
        onHeaders?.(responseHeaders);
        text = nativeRes.body;
      } else {
        response = await fetch(this.base + "/api/" + path, {
          headers,
          redirect: "error",
          method,
          body: stream?.body ?? (upload ? data : data ? JSON.stringify(data) : undefined),
          duplex: stream ? "half" : undefined,
          signal: reqSignal,
        });
        status = response.status;
        ok = response.ok;
        responseHeaders = response.headers;
        onHeaders?.(responseHeaders);
        text = await response.text();
      }
    } catch {
      throw new RequestError(0, "error.network");
    }
    if (cancel?.aborted) {
      throw new RequestError(403, "error.forbidden");
    }
    if (path === "v1/logout" && ok && !text) {
      return undefined as T;
    }

    // A failed second-factor challenge can also be a 401. Verify the session separately.
    if (
      status === 401 &&
      this.token &&
      path !== "v1/me" &&
      path !== "v1/logout" &&
      !verification
    ) {
      this.onUnauthorized?.();
    }
    let body: ResponseBody & T;
    try {
      body = JSON.parse(text);
    } catch {
      throw new RequestError(status, "error.invalidResponse");
    }
    if (!body || !ok || body.success === false || body.status === "error") {
      const code = body?.errorType || body?.error;
      if (
        code === "error-calendar-managed-by-server-sync" ||
        body?.error === "error-calendar-managed-by-server-sync"
      ) {
        throw new RequestError(status, "error.managedCalendar");
      }
      const method = body?.details?.method;
      let challenge: VerificationMethod | undefined;
      if (code === "totp-required" || code === "totp-invalid") {
        if (method === "password" || method === "totp" || method === "email") {
          challenge = method;
        } else if (path === "v1/login") {
          challenge = "totp";
        }
      }
      throw new RequestError(
        status,
        errorKey(status, typeof code === "string" ? code : undefined),
        challenge,
        status === 429 ? retryDelay(responseHeaders) : undefined,
      );
    }
    return body;
  }

  async probe(input: string) {
    const url = this.base + "/api/info";
    let response: Response;
    const fallback = shortNameTarget(input);
    try {
      // No authentication headers, cookies or automatic redirects on discovery.
      const probeSignal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]);
      if (workspaceUsesNativeNetwork(this.base)) {
        const nativeRes = await nativeHttpFetch(url, {
          method: "GET",
          signal: probeSignal,
          timeoutMs: 15000,
        });
        response = new Response(nativeRes.body, {
          status: nativeRes.status,
          headers: nativeRes.headers,
        });
      } else {
        response = await fetch(url, {
          redirect: "manual",
          credentials: "omit",
          signal: probeSignal,
        });
      }
    } catch {
      if (fallback && !this.abort.signal.aborted) {
        throw new WorkspaceDestination(fallback);
      }
      throw new RequestError(0, "error.network");
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) {
        throw new RequestError(0, "error.unsafeAddress");
      }
      let target: URL;
      try {
        target = new URL(location, url);
      } catch {
        throw new RequestError(0, "error.unsafeAddress");
      }
      if (
        (this.base.startsWith("https:") && target.protocol !== "https:") ||
        !/\/api\/info\/?$/.test(target.pathname)
      ) {
        throw new RequestError(0, "error.unsafeAddress");
      }
      target.pathname = target.pathname.replace(/\/api\/info\/?$/, "");
      const proposed = workspaceURL(target.href);
      if (proposed === this.base) {
        throw new RequestError(0, "error.unknownWorkspace");
      }
      throw new WorkspaceDestination(proposed);
    }
    const info = (await response.json().catch(() => null)) as {
      version?: string;
      success?: boolean;
      minimumClientVersions?: { desktop?: string };
    } | null;
    if (
      !response.ok ||
      info?.success === false ||
      typeof info?.version !== "string" ||
      !info.version
    ) {
      if (fallback && ![401, 403, 429].includes(response.status)) {
        throw new WorkspaceDestination(fallback);
      }
      throw new RequestError(response.status, "error.unknownWorkspace");
    }
    const major = /^v?(\d+)\.\d+/.exec(info.version);
    if (
      !major ||
      Number(major[1]) < 2 ||
      evaluateServerCompatibility(info.version, info.minimumClientVersions?.desktop).status ===
        "clientOutdated"
    ) {
      throw new RequestError(0, "error.unsupportedSite");
    }
  }

  async login(
    user: string,
    password: string,
    code?: string,
    input = this.base,
    directory?: "ldap" | "crowd",
  ): Promise<Identity> {
    await this.probe(input);
    return this.signIn(passwordPayload(user, password, code, directory));
  }

  async externalLogin(login: ExternalLogin, code?: string) {
    await this.probe(this.base);
    return this.signIn(
      loginPayload(login, code),
      login.kind === "resume" ? login.uid : undefined,
    );
  }

  async loginWithLink(token: string) {
    await this.probe(this.base);
    return this.signIn({ loginToken: token });
  }

  private async signIn(payload: object, expected?: string) {
    const { data } = await this.request<{ data: { userId: string; authToken: string } }>(
      "v1/login",
      payload,
    );
    if (!data?.authToken || !data.userId) {
      throw new RequestError(0, "error.noToken");
    }
    if (expected && data.userId !== expected) {
      throw new RequestError(401, "error.account");
    }
    this.uid = data.userId;
    this.token = data.authToken;
    return this.me();
  }

  sendLoginEmailCode(emailOrUsername: string) {
    return this.request("v1/users.2fa.sendEmailCode", {
      emailOrUsername: emailOrUsername.trim(),
    });
  }

  async unsubscribeMail(link: { _id: string; createdAt: string }, signal: AbortSignal) {
    if (link._id !== this.uid || !/^\d{10,15}$/.test(link.createdAt)) {
      throw new RequestError(403, "error.forbidden");
    }
    return this.request("v1/mailer.unsubscribe", link, undefined, undefined, undefined, signal);
  }

  async checkAuthorization(input: string, signal: AbortSignal) {
    const request = parseAuthorization(input, this.base);
    if (!request || !this.uid || !this.token) {
      throw new RequestError(400, "error.forbidden");
    }
    const { oauthApp: app } = await this.request<{
      oauthApp?: {
        _id: string;
        clientId: string;
        name: string;
        active: boolean;
        redirectUri: string | string[];
      };
    }>(
      "v1/oauth-apps.get?clientId=" + encodeURIComponent(request.clientId),
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    const allowedRedirects = Array.isArray(app?.redirectUri)
      ? app.redirectUri.filter((u): u is string => typeof u === "string").map((u) => u.trim())
      : typeof app?.redirectUri === "string"
        ? app.redirectUri.split(/[\n,]/).map((u) => u.trim())
        : [];
    if (
      !app?.active ||
      !app.name?.trim() ||
      !app._id ||
      app.clientId !== request.clientId ||
      !allowedRedirects.includes(request.redirect)
    ) {
      throw new RequestError(403, "error.forbidden");
    }
    return { ...request, id: app._id, name: app.name, account: this.uid };
  }

  async authorizeApplication(
    grant: Authorization & { id: string; name: string; account: string },
    cancel: AbortSignal,
  ) {
    const endpoint = this.base + "/oauth/authorize?" + grant.query;
    const checked = await this.checkAuthorization(endpoint, cancel);
    if (
      checked.id !== grant.id ||
      checked.name !== grant.name ||
      checked.account !== grant.account ||
      checked.clientId !== grant.clientId ||
      checked.redirect !== grant.redirect ||
      checked.scope !== grant.scope ||
      checked.state !== grant.state ||
      checked.query !== grant.query
    ) {
      throw new RequestError(403, "error.forbidden");
    }
    const body = new URLSearchParams(checked.query);
    body.set("allow", "yes");
    body.set("access_token", this.token);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.any([this.abort.signal, cancel, AbortSignal.timeout(15000)]),
      });
    } catch {
      throw new RequestError(0, "error.network");
    }
    const location =
      response.status === 302 &&
      authorizedCallback(checked, response.headers.get("location") ?? "");
    if (
      !location ||
      location.includes(encodeURIComponent(this.token)) ||
      cancel.aborted ||
      this.abort.signal.aborted
    ) {
      throw new RequestError(response.status, "error.invalidResponse");
    }
    return location;
  }

  async oauthProviders(): Promise<OAuthProvider[]> {
    const { services } = await this.request<{
      services?: {
        name?: string;
        service?: string;
        buttonLabelText?: string;
        showButton?: boolean;
        loginStyle?: string;
        clientConfig?: { provider?: string };
        login_url?: string;
        enabled?: boolean;
      }[];
    }>("v1/settings.oauth");
    if (!Array.isArray(services)) {
      return [];
    }
    const seen = new Set<string>();
    const list: OAuthProvider[] = [];
    for (const item of services) {
      const name =
        (typeof item?.service === "string" && item.service) ||
        (typeof item?.name === "string" && item.name) ||
        "";
      // hideButtonOnMobile does not apply to the desktop client.
      if (
        !/^[\w.-]{1,128}$/.test(name) ||
        /^\.+$/.test(name) ||
        item.enabled === false ||
        item.showButton === false ||
        seen.has(name)
      ) {
        continue;
      }
      seen.add(name);
      const label =
        (typeof item?.buttonLabelText === "string" && item.buttonLabelText.trim()) ||
        name.charAt(0).toUpperCase() + name.slice(1);
      list.push({
        name,
        label,
        popup: item.loginStyle === "popup",
        provider:
          typeof item.clientConfig?.provider === "string"
            ? item.clientConfig.provider
            : undefined,
        casURL: typeof item.login_url === "string" ? item.login_url : undefined,
      });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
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
        requirePasswordChange?: boolean;
        services?: { password?: { exists?: boolean }; totp?: { enabled?: boolean } };
        settings?: {
          preferences?: Identity["preferences"];
          calendar?: { outlook?: OutlookConfig };
        };
      }
    >("v1/me");
    if (me._id !== this.uid) {
      throw new RequestError(401, "error.account");
    }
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
      requirePasswordChange: me.requirePasswordChange === true,
      hasPassword: me.services?.password?.exists,
      totpEnabled: me.services?.totp?.enabled,
      preferences: me.settings?.preferences,
      outlook: me.settings?.calendar?.outlook,
    };
  }

  async policy(): Promise<AccountPolicy> {
    const ids: string[] = [
      "Site_Name",
      "Assets_favicon_32",
      "Assets_favicon_192",
      "theme-color-primary-color",
      "VoIP_TeamCollab_Ice_Servers",
      "VideoConf_Conference_Window_Enabled",
      previewDefaults,
      ...accountSettings.map((key) => "Accounts_" + key),
      ...Object.values(displaySettings),
      ...messageBoolSettings,
      ...messageNumberSettings,
      ...mediaSettings,
    ];
    const { settings: rawSettings } = await this.request<{
      settings?: { _id: string; value: unknown }[];
    }>("v1/settings.public?_id=" + ids.join(",") + "&count=" + ids.length);
    const settings = Array.isArray(rawSettings) ? rawSettings : [];
    const result: AccountPolicy = {};
    const features = settings.find((item) => item._id === previewDefaults);
    if (features) {
      result.featureDefaults = parseFeatures(features.value);
    }
    const brand = settings.find((item) => item._id === "theme-color-primary-color")?.value;
    if (typeof brand === "string" && /^#[0-9a-f]{6}$/i.test(brand)) {
      result.brandColor = brand;
    }
    for (const id of ["Assets_favicon_32", "Assets_favicon_192"]) {
      const asset = settings.find((item) => item._id === id)?.value as
        | { url?: unknown; defaultUrl?: unknown }
        | undefined;
      const url = asset?.url || asset?.defaultUrl;
      if (typeof url === "string" && url) {
        result.brandIcon = url;
        break;
      }
    }
    const siteName = settings.find((setting) => setting._id === "Site_Name")?.value;
    if (typeof siteName === "string" && siteName.trim()) {
      result.Site_Name = siteName.trim();
    }
    for (const key of accountSettings) {
      const value = settings.find((setting) => setting._id === "Accounts_" + key)?.value;
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }
    for (const key of Object.keys(displaySettings) as (keyof typeof displaySettings)[]) {
      const value = settings.find((setting) => setting._id === displaySettings[key])?.value;
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }
    for (const key of messageBoolSettings) {
      const value = settings.find((setting) => setting._id === key)?.value;
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }
    for (const key of mediaSettings) {
      const value = settings.find((setting) => setting._id === key)?.value;
      if (typeof value === "string") {
        result[key] = value;
      }
    }
    for (const key of messageNumberSettings) {
      const value = settings.find((setting) => setting._id === key)?.value;
      if (typeof value === "number" && Number.isFinite(value)) {
        result[key] = value;
      }
    }
    const iceServers = settings.find(
      (setting) => setting._id === "VoIP_TeamCollab_Ice_Servers",
    )?.value;
    if (typeof iceServers === "string" && iceServers.trim()) {
      result.VoIP_TeamCollab_Ice_Servers = iceServers.trim();
    }
    const confWindow = settings.find(
      (setting) => setting._id === "VideoConf_Conference_Window_Enabled",
    )?.value;
    if (typeof confWindow === "boolean") {
      result.VideoConf_Conference_Window_Enabled = confWindow;
    }
    return result;
  }

  async workspacePermissions(): Promise<WorkspacePermissions> {
    const { update: rawUpdate } = await this.request<{
      update?: { _id: string; roles: string[] }[];
    }>("v1/permissions.listAll");
    const update = Array.isArray(rawUpdate) ? rawUpdate : [];
    const optionalRoles = (id: string) => {
      const found = update.find((item) => item._id === id);
      return found && Array.isArray(found.roles) ? found.roles : undefined;
    };
    return {
      grants: new Map(
        update
          .filter((entry) => Array.isArray(entry.roles))
          .map((entry) => [entry._id, entry.roles]),
      ),
      mail: optionalRoles("mail-messages") ?? [],
      pdf: optionalRoles("export-messages-as-pdf") ?? [],
      edit: optionalRoles("edit-message"),
      delete: optionalRoles("delete-message"),
      deleteOwn: optionalRoles("delete-own-message"),
      forceDelete: optionalRoles("force-delete-message"),
      bypassTimeLimit: optionalRoles("bypass-time-limit-edit-and-delete"),
      pin: optionalRoles("pin-message"),
      postReadonly: optionalRoles("post-readonly"),
      cleanHistory: optionalRoles("clean-channel-history"),
    };
  }

  async mentionTeams(name: string) {
    if (!name.trim()) {
      return [];
    }
    const { teams } = await this.request<{ teams?: { _id: string; name: string }[] }>(
      "v1/teams.autocomplete?name=" + encodeURIComponent(name.trim()),
    );
    if (!Array.isArray(teams)) {
      return [];
    }
    return teams
      .filter(
        (t) =>
          t?._id &&
          typeof t.name === "string" &&
          /^[\p{L}\p{M}\p{N}_.-]+$/u.test(t.name) &&
          !/^(all|here)$/i.test(t.name),
      )
      .slice(0, 4);
  }

  async exportRecipients(term: string) {
    const selector = encodeURIComponent(JSON.stringify({ term }));
    const { items } = await this.request<{ items?: { username: string; name?: string }[] }>(
      "v1/users.autocomplete?selector=" + selector,
    );
    if (!Array.isArray(items)) {
      return [];
    }
    return items.filter((u) => typeof u?.username === "string" && u.username).slice(0, 6);
  }

  async directoryChannels(text: string): Promise<DirectoryRoom[]> {
    const params = new URLSearchParams({ type: "channels", count: "20" });
    if (text.trim()) {
      params.set("text", text.trim());
    }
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
    if (!Array.isArray(result)) {
      return [];
    }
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
    if (!clean.length) {
      throw new RequestError(0, "error.dmRecipient");
    }
    const body = clean.length === 1 ? { username: clean[0] } : { usernames: clean.join(",") };
    const { room } = await this.request<{ room: { _id?: string; rid?: string } }>(
      "v1/im.create",
      body,
    );
    const id = room?.rid || room?._id || "";
    if (!id) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return id;
  }

  async createChannel(
    name: string,
    options: { private: boolean; readOnly?: boolean; members?: string[] },
  ): Promise<string> {
    const clean = name.trim();
    if (!clean) {
      throw new RequestError(0, "error.channelName");
    }
    const members = [...new Set((options.members ?? []).map((u) => u.trim()).filter(Boolean))];
    const payload = {
      name: clean,
      readOnly: !!options.readOnly,
      ...(members.length ? { members } : {}),
    };
    if (options.private) {
      const { group } = await this.request<{ group: { _id: string } }>(
        "v1/groups.create",
        payload,
      );
      if (!group?._id) {
        throw new RequestError(0, "error.invalidResponse");
      }
      return group._id;
    }
    const { channel } = await this.request<{ channel: { _id: string } }>(
      "v1/channels.create",
      payload,
    );
    if (!channel?._id) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return channel._id;
  }

  async joinByName(name: string, joinCode?: string) {
    const roomName = name.trim().replace(/^#/, "");
    if (!roomName || /[\\/?#]/.test(roomName)) {
      throw new RequestError(400, "error.invalidInvite");
    }
    const { room } = await this.request<{ room?: { _id?: string } }>("v1/rooms.join", {
      roomName,
      ...(joinCode ? { joinCode } : {}),
    });
    if (!room?._id) {
      throw new RequestError(0, "error.pendingRoom");
    }
    return room._id;
  }

  async joinByInvitation(input: string) {
    let token = input.trim();
    const link = inviteLink(token);
    if (link?.base === this.base) {
      token = link.token;
    }
    if (!/^[A-Za-z\d_-]{1,256}$/.test(token)) {
      throw new RequestError(400, "error.invalidInvite");
    }
    const valid = await this.request<{ valid: boolean }>("v1/validateInviteToken", { token });
    if (valid.valid !== true) {
      throw new RequestError(400, "error.invalidInvite");
    }
    const result = await this.request<{ room?: { rid?: string } }>("v1/useInviteToken", {
      token,
    });
    if (!result.room?.rid) {
      throw new RequestError(0, "error.pendingRoom");
    }
    return result.room.rid;
  }

  async pendingInvitations() {
    const { update } = await this.request<{ update?: Subscription[] }>("v1/subscriptions.get");
    if (!Array.isArray(update)) {
      return [];
    }
    return update
      .filter((s) => s?.status === "INVITED" && !!s.inviter && s.rid)
      .map((s) => ({
        rid: s.rid,
        name: s.fname || s.name || s.rid,
        inviter: s.inviter?.username,
      }));
  }

  respondToInvitation(roomId: string, accept: boolean) {
    return this.request("v1/rooms.invite", { roomId, action: accept ? "accept" : "reject" });
  }

  async joinChannel(roomId: string, joinCode?: string): Promise<string> {
    const body = joinCode?.trim() ? { roomId, joinCode: joinCode.trim() } : { roomId };
    const result = await this.request<{
      channel?: { _id?: string };
      pending?: boolean;
      status?: string;
    }>("v1/channels.join", body);
    if (result.channel?._id && result.channel._id !== roomId) {
      throw new RequestError(400, "error.invalidResponse");
    }
    if (joinState(result.status) === "rejected") {
      throw new RequestError(403, "error.joinDenied");
    }
    if (result.pending === true || joinState(result.status) === "pending") {
      throw new RequestError(0, "error.pendingRoom");
    }
    return roomId;
  }

  async leaveRoom(
    room: Pick<Room, "id" | "section" | "private" | "livechat" | "teamMain" | "teamId">,
  ) {
    if (room.livechat) {
      throw new RequestError(400, "error.forbidden");
    }
    if (room.teamMain && room.teamId) {
      await this.leaveTeam(room.teamId);
      return;
    }
    const endpoint =
      room.section === "direct"
        ? "v1/im.close"
        : room.private
          ? "v1/groups.leave"
          : "v1/channels.leave";
    await this.request(endpoint, { roomId: room.id });
  }

  async autocompleteRooms(name: string) {
    const selector = encodeURIComponent(JSON.stringify({ name }));
    const { items } = await this.request<{
      items: { _id: string; name?: string; fname?: string; t?: string }[];
    }>("v1/rooms.autocomplete.channelAndPrivate?selector=" + selector);
    if (!Array.isArray(items)) {
      return [];
    }
    return items
      .filter((r) => typeof r?.name === "string" && r.name)
      .slice(0, 6)
      .map((r) => ({
        id: r._id,
        name: r.name!,
        label: r.fname || r.name!,
        private: r.t === "p",
      }));
  }

  readThread(tmid: string) {
    return this.request("v1/chat.readThread", { tmid });
  }

  async threadsList(rid: string, count = 50, offset = 0) {
    const params = new URLSearchParams({ rid, count: String(count), offset: String(offset) });
    const { threads } = await this.request<{ threads: WireMessage[] }>(
      "v1/chat.getThreadsList?" + params.toString(),
    );
    return Array.isArray(threads) ? threads.map(decodeMessage) : [];
  }

  async threadMessages(tmid: string, offset = 0, count = 50, aroundId?: string) {
    const params = new URLSearchParams({ tmid, count: String(count) });
    if (aroundId) {
      params.set("aroundId", aroundId);
    } else if (offset > 0) {
      params.set("offset", String(offset));
    }
    const page = await this.request<{
      messages: WireMessage[];
      offset?: number;
      total?: number;
    }>("v1/chat.getThreadMessages?" + params.toString());
    const messages = Array.isArray(page.messages) ? page.messages.map(decodeMessage) : [];
    const nextOffset = (page.offset ?? offset) + messages.length;
    const hasMore =
      messages.length > 0 &&
      (typeof page.total === "number" ? nextOffset < page.total : messages.length >= count);
    return { messages, nextOffset, hasMore };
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
    return this.request(starred ? "v1/chat.starMessage" : "v1/chat.unStarMessage", {
      messageId,
    });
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

  async searchMessages(
    roomId: string,
    searchText: string,
    offset = 0,
    count = 25,
    cancel?: AbortSignal,
  ) {
    const params = new URLSearchParams({
      roomId,
      searchText: searchText.trim(),
      count: String(count),
      offset: String(offset),
    });
    const res = await this.request<{ messages?: WireMessage[]; total?: number }>(
      "v1/chat.search?" + params.toString(),
      undefined,
      undefined,
      undefined,
      undefined,
      cancel,
    );
    const messages = Array.isArray(res.messages) ? res.messages.map(decodeMessage) : [];
    const hasMore =
      typeof res.total === "number"
        ? offset + messages.length < res.total
        : messages.length >= count;
    return { messages, hasMore: messages.length > 0 && hasMore };
  }

  async roomRoles(rid: string): Promise<RoomRoleEntry[]> {
    const res = await this.request<{
      roles?: {
        u?: { _id?: string; username?: string; name?: string };
        roles?: unknown;
      }[];
    }>("v1/rooms.roles?rid=" + encodeURIComponent(rid));
    if (!Array.isArray(res.roles)) {
      return [];
    }
    const out: RoomRoleEntry[] = [];
    for (const item of res.roles) {
      const uid = item?.u?._id;
      if (typeof uid !== "string" || !uid || !Array.isArray(item.roles)) {
        continue;
      }
      const roles = item.roles.filter((r): r is string => typeof r === "string" && !!r.trim());
      if (!roles.length) {
        continue;
      }
      out.push({
        uid,
        username: typeof item.u?.username === "string" ? item.u.username : undefined,
        name: typeof item.u?.name === "string" ? item.u.name : undefined,
        roles,
      });
    }
    return out;
  }

  async roomMembers(
    room: Pick<Room, "id" | "section" | "private" | "livechat">,
    filter = "",
    offset = 0,
    count = 30,
  ) {
    if (room.livechat) {
      return { members: [], total: 0, hasMore: false };
    }
    const endpoint =
      room.section === "direct"
        ? "v1/im.members"
        : room.private
          ? "v1/groups.members"
          : "v1/channels.members";
    const params = new URLSearchParams({
      roomId: room.id,
      count: String(count),
      offset: String(offset),
    });
    if (filter.trim()) {
      params.set("filter", filter.trim());
    }
    const res = await this.request<{
      members?: {
        _id: string;
        username?: string;
        name?: string;
        status?: string;
        statusText?: string;
      }[];
      total?: number;
    }>(endpoint + "?" + params.toString());
    const rawMembers = Array.isArray(res.members) ? res.members : [];
    const members: RoomMember[] = rawMembers
      .filter(
        (m) => typeof m?._id === "string" && typeof m?.username === "string" && !!m.username,
      )
      .map((m) => ({
        id: m._id,
        username: m.username!,
        name: m.name || m.username!,
        status: presences.find((p) => p === m.status) ?? "offline",
        statusText: m.statusText ?? "",
      }));
    const total = typeof res.total === "number" ? res.total : offset + members.length;
    const hasMore =
      typeof res.total === "number"
        ? rawMembers.length > 0 && offset + rawMembers.length < res.total
        : members.length >= count;
    return { members, total, hasMore };
  }

  async userInfo(username: string, byId = false): Promise<UserProfileInfo> {
    const params = new URLSearchParams(
      byId ? { userId: username.trim() } : { username: username.trim() },
    );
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
        utcOffset?: number;
        emails?: { address?: string }[];
      };
    }>("v1/users.info?" + params.toString());
    if (!user?._id || !user.username) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return {
      id: user._id,
      username: user.username,
      name: user.name || user.username,
      nickname: user.nickname ?? "",
      status: presences.find((p) => p === user.status) ?? "offline",
      statusText: user.statusText ?? "",
      bio: user.bio ?? "",
      roles: Array.isArray(user.roles) ? user.roles : [],
      utcOffset:
        typeof user.utcOffset === "number" && Number.isFinite(user.utcOffset)
          ? user.utcOffset
          : undefined,
      email: typeof user.emails?.[0]?.address === "string" ? user.emails[0].address : undefined,
    };
  }

  async usersPresence(ids: string[]) {
    const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.trim()))];
    if (!unique.length) {
      return [];
    }
    const out: { id: string; username?: string; status: Presence; statusText: string }[] = [];
    for (let i = 0; i < unique.length; i += 50) {
      const chunk = unique.slice(i, i + 50);
      const params = new URLSearchParams();
      // Use repeated `ids` parameters (?ids=a&ids=b) rather than comma-separated
      // values: Rocket.Chat 8.0-8.4 OpenAPI coercion breaks comma-separated `ids`,
      // while repeated `ids` works across Rocket.Chat 5.x through 8.8+.
      for (const id of chunk) {
        params.append("ids", id);
      }
      const res = await this.request<{
        users?: { _id?: string; username?: string; status?: string; statusText?: string }[];
      }>("v1/users.presence?" + params.toString());
      if (!Array.isArray(res.users)) {
        continue;
      }
      for (const u of res.users) {
        if (typeof u?._id !== "string" || !u._id) {
          continue;
        }
        out.push({
          id: u._id,
          username: typeof u.username === "string" ? u.username : undefined,
          status: presences.find((p) => p === u.status) ?? "offline",
          statusText: typeof u.statusText === "string" ? u.statusText : "",
        });
      }
    }
    return out;
  }

  async spotlight(query: string): Promise<SpotlightResult> {
    const q = query.trim();
    if (!q) {
      return { users: [], rooms: [] };
    }
    const params = new URLSearchParams({ query: q });
    const res = await this.request<{
      users?: {
        _id?: string;
        username?: string;
        name?: string;
        status?: string;
        statusText?: string;
      }[];
      rooms?: { _id?: string; name?: string; fname?: string; t?: string; topic?: string }[];
    }>("v1/spotlight?" + params.toString());
    return {
      users: Array.isArray(res.users)
        ? res.users
            .filter(
              (u) =>
                typeof u?._id === "string" && typeof u?.username === "string" && !!u.username,
            )
            .map((u) => ({
              id: u._id!,
              username: u.username!,
              name: u.name || u.username!,
              status: presences.find((p) => p === u.status) ?? "offline",
              statusText: typeof u.statusText === "string" ? u.statusText : "",
            }))
        : [],
      rooms: Array.isArray(res.rooms)
        ? res.rooms
            .filter(
              (r) => typeof r?._id === "string" && typeof r?.name === "string" && !!r.name,
            )
            .map((r) => ({
              id: r._id!,
              name: r.fname || r.name!,
              slug: r.name!,
              private: r.t === "p",
              topic: typeof r.topic === "string" ? r.topic : "",
            }))
        : [],
    };
  }

  markUnread(firstMessageId: string) {
    return this.request("v1/subscriptions.unread", {
      firstUnreadMessage: { _id: firstMessageId },
    });
  }

  markRoomUnread(roomId: string) {
    return this.request("v1/subscriptions.unread", { roomId });
  }

  async exportRoom(data: RoomExport) {
    const result = await this.request<{ success: boolean; missing?: string[] }>(
      "v1/rooms.export",
      data,
    );
    if (result.success !== true) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return Array.isArray(result.missing) ? result.missing : [];
  }

  setStatus(change: { status: Presence } | { message: string; expiresAt?: string }) {
    return this.request("v1/users.setStatus", change);
  }

  async updateInfo(
    data: Partial<Profile> | { newPassword: string },
    verification?: Verification,
  ) {
    // Rocket.Chat uses the password digest as the fallback second factor. Never
    // send currentPassword alongside a TOTP or email code, which it overrides.
    if (verification?.method === "password") {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verification.code),
      );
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
      if (url.protocol !== "https:" || url.username || url.password) {
        throw new RequestError(0, "error.avatarUrl");
      }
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
    if (!trimmed || trimmed === "." || trimmed === ".." || /[\\/?#\r\n\t]/.test(trimmed)) {
      return "";
    }
    const username = encodeURIComponent(trimmed);
    const params = new URLSearchParams({ size: "160", etag: etag ?? "" });
    const response = await fetch(this.base + "/avatar/" + username + "?" + params.toString(), {
      headers: this.mediaHeaders(),
      redirect: "error",
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok || Number(response.headers.get("content-length")) > maxAvatarSize) {
      await response.body?.cancel();
      return "";
    }
    const contentType =
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (
      etag &&
      contentType === "image/svg+xml" &&
      response.headers.get("last-modified") !== "Thu, 01 Jan 2015 00:00:00 GMT"
    ) {
      const bytes = await readBinary(response, 256 * 1024).catch(() => null);
      return bytes && bytes.byteLength > 0
        ? "data:image/svg+xml;base64," + Buffer.from(bytes).toString("base64")
        : "";
    }
    return readImage(response, maxAvatarSize).catch(() => "");
  }

  avatar(me: Identity) {
    return this.avatarFor(me.profile.username, me.avatarETag);
  }

  async avatarForRoom(rawRoomId: string, etag?: string) {
    const trimmed = rawRoomId.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || /[\\/?#\r\n\t]/.test(trimmed)) {
      return "";
    }
    const roomId = encodeURIComponent(trimmed);
    const params = new URLSearchParams({ size: "160", etag: etag ?? "" });
    const response = await fetch(
      this.base + "/avatar/room/" + roomId + "?" + params.toString(),
      {
        headers: this.mediaHeaders(),
        redirect: "error",
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]),
      },
    );
    if (!response.ok || Number(response.headers.get("content-length")) > maxAvatarSize) {
      await response.body?.cancel();
      return "";
    }
    const contentType =
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (
      etag &&
      contentType === "image/svg+xml" &&
      response.headers.get("last-modified") !== "Thu, 01 Jan 2015 00:00:00 GMT"
    ) {
      const bytes = await readBinary(response, 256 * 1024).catch(() => null);
      return bytes && bytes.byteLength > 0
        ? "data:image/svg+xml;base64," + Buffer.from(bytes).toString("base64")
        : "";
    }
    return readImage(response, maxAvatarSize).catch(() => "");
  }

  private async attachmentResponse(
    initial: string,
    cancel: AbortSignal,
    destination?: (url: string) => void,
  ) {
    // The first URL was reconstructed from our own /file-upload/ route. A signed
    // object-storage URL is a separate, unauthenticated request, even on the same host.
    let target = initial;
    let renewed = false;
    for (let hop = 0; hop < 6; hop++) {
      const original = target === initial;
      const response = await fetch(target, {
        redirect: "manual",
        ...(original ? {} : { credentials: "omit" as const }),
        headers: original ? this.mediaHeaders() : {},
        signal: cancel,
      });
      if (!original && !renewed && [401, 403, 410].includes(response.status)) {
        await response.body?.cancel();
        renewed = true;
        target = initial;
        continue;
      }
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        destination?.(target);
        return response;
      }
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) {
        break;
      }
      let next: URL;
      try {
        next = new URL(location, target);
      } catch {
        break;
      }
      if (
        next.protocol !== "https:" ||
        next.username ||
        next.password ||
        next.hash ||
        next.href === initial ||
        next.href.includes(this.token) ||
        /[?&](?:rc_token|authToken|X-Auth-Token|rc_uid)=/i.test(next.search)
      ) {
        break;
      }
      target = next.href;
    }
    throw new RequestError(0, "error.forbidden");
  }

  async workspaceIcon(path: string) {
    if (!path || /[\\\r\n]/.test(path) || path.startsWith("//")) {
      return "";
    }
    const url = new URL(path.replace(/^\//, ""), this.base + "/");
    if (
      !url.href.startsWith(this.base + "/") ||
      url.username ||
      url.password ||
      !/\/(?:images\/logo|assets)\//.test(url.pathname)
    ) {
      return "";
    }
    const response = await fetch(url.href, {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]),
    });
    return readImage(response, 256 * 1024);
  }

  async image(source: string, signal: AbortSignal) {
    const url = imageURL(this.base, source);
    if (!url || !this.token) {
      throw new Error("Invalid image URL");
    }
    return readImage(
      await this.attachmentResponse(
        url,
        AbortSignal.any([this.abort.signal, signal, AbortSignal.timeout(30000)]),
      ),
    );
  }

  async saveFile(
    source: string,
    path: string,
    signal: AbortSignal,
    progress: Progress = () => {},
    expected?: number,
  ) {
    const url = imageURL(this.base, source);
    if (!url || !this.token) {
      throw new RequestError(0, "error.forbidden");
    }
    const cancel = AbortSignal.any([this.abort.signal, signal]);
    let target = url;
    let response: Response;
    try {
      response = await this.attachmentResponse(
        url,
        AbortSignal.any([cancel, AbortSignal.timeout(60000)]),
        (value) => {
          target = value;
        },
      );
    } catch (error) {
      if (error instanceof RequestError) {
        throw error;
      }
      throw new RequestError(0, "error.network");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new RequestError(
        response.status,
        response.status === 403 ? "error.forbidden" : "error.http",
      );
    }
    const size = Number(response.headers.get("content-length")) || expected || 0;
    if (size > maxDownloadBytes) {
      await response.body?.cancel();
      return largeDownload({
        account: this.base + "|" + this.uid,
        source: url,
        target,
        headers: target === url ? this.mediaHeaders() : {},
        destination: path,
        size,
        validator: fileValidator(response.headers),
        signal: cancel,
        progress,
      });
    }
    return readBinary(response, maxDownloadBytes, progress).catch((e) => {
      throw new RequestError(
        0,
        e instanceof Error && e.message === "TOO_LARGE"
          ? "error.downloadSize"
          : "error.network",
      );
    });
  }

  async downloadFile(
    source: string,
    signal: AbortSignal,
    progress?: (received: number, total?: number) => void,
    limit = maxDownloadBytes,
  ) {
    const url = imageURL(this.base, source);
    if (!url || !this.token) {
      throw new RequestError(0, "error.forbidden");
    }
    let response: Response;
    try {
      response = await this.attachmentResponse(
        url,
        AbortSignal.any([this.abort.signal, signal, AbortSignal.timeout(60000)]),
      );
    } catch (error) {
      if (error instanceof RequestError) {
        throw error;
      }
      throw new RequestError(0, "error.network");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new RequestError(
        response.status,
        response.status === 403 ? "error.forbidden" : "error.http",
      );
    }
    try {
      return await readBinary(response, Math.min(limit, maxDownloadBytes), progress);
    } catch (error) {
      if (error instanceof Error && error.message === "TOO_LARGE") {
        throw new RequestError(
          0,
          limit < maxDownloadBytes ? "error.previewLimit" : "error.downloadSize",
        );
      }
      throw new RequestError(0, "error.network");
    }
  }

  async rooms(onRestricted?: (status: Map<string, JoinState>) => void) {
    const [rooms, subs] = await Promise.all([
      this.request<{ update?: ServerRoom[] }>("v1/rooms.get"),
      this.request<{ update?: Subscription[] }>("v1/subscriptions.get"),
    ]);
    const roomList = Array.isArray(rooms.update) ? rooms.update : [];
    const subList = Array.isArray(subs.update) ? subs.update : [];
    const restricted = new Map<string, JoinState>();
    for (const s of subList) {
      const state = joinState(s?.status);
      if (state) {
        restricted.set(s.rid, state);
      }
    }
    onRestricted?.(restricted);
    return roomIndex(roomList, subList, this.uid);
  }

  async history(
    rid: string,
    previous?: string,
    includeBoundary = true,
  ): Promise<{ messages: Message[]; previous: string; checkpoint: number }> {
    // Rocket.Chat 9.1 uses an exclusive millisecond cursor. Re-read the
    // boundary millisecond so simultaneous posts are merged by message ID.
    const ms = Number(previous);
    const overlap =
      includeBoundary && Number.isSafeInteger(ms) && ms > 0 && String(ms) === String(previous);
    const params = new URLSearchParams({ roomId: rid, count: overlap ? "51" : "50" });
    if (previous) {
      params.set("previous", overlap ? String(ms + 1) : previous);
    }
    const started = Date.now();
    let checkpoint = 0;
    const result = await this.request<{
      messages: WireMessage[];
      cursor?: { previous?: string };
    }>("v1/rooms.history?" + params.toString(), undefined, undefined, undefined, (headers) => {
      const serverTime = Date.parse(headers.get("date") ?? "");
      // Use the server clock even for rooms whose latest page is empty. Subtract the
      // round trip so the checkpoint cannot run past the start of the history request.
      if (Number.isFinite(serverTime)) {
        checkpoint = Math.max(0, serverTime - Math.max(0, Date.now() - started));
      }
    });
    const rawMessages = Array.isArray(result.messages) ? result.messages : [];
    if (!checkpoint) {
      for (const m of rawMessages) {
        if (m.rid === rid) {
          checkpoint = Math.max(checkpoint, timestamp(m._updatedAt ?? m.ts));
        }
      }
    }
    const messages = rawMessages.filter((m) => !m.tmid || m.tshow).map(decodeMessage);
    const cursor = result.cursor?.previous ? String(result.cursor.previous) : "";
    if (overlap && cursor === String(previous)) {
      // An entire page can share a timestamp. Advance with the server cursor
      // once, avoiding an endless loop if a workspace caps the page size.
      const older = await this.history(rid, previous, false);
      return { ...older, messages: mergeMessages(older.messages, messages, rid) };
    }
    return {
      messages,
      previous: cursor === String(previous) ? "" : cursor,
      checkpoint,
    };
  }

  async changes(roomId: string, since: number, isCurrent = () => true) {
    type SyncType = "UPDATED" | "DELETED";
    type SyncPage = {
      updated: WireMessage[];
      deleted: { _id: string }[];
      cursor?: { next?: string | null };
    };
    const start = Math.max(0, since - 1); // The server's timestamp comparisons are exclusive.
    const page = async (params: URLSearchParams) => {
      params.set("roomId", roomId);
      const { result } = await this.request<{ result?: SyncPage }>(
        "v1/chat.syncMessages?" + params,
      );
      if (!Array.isArray(result?.updated) || !Array.isArray(result.deleted)) {
        throw new RequestError(0, "error.invalidResponse");
      }
      return result;
    };
    const cursorPage = (type: SyncType, next: string) =>
      page(new URLSearchParams({ type, next, count: "50" }));
    const legacyPage = () =>
      page(new URLSearchParams({ lastUpdate: new Date(start).toISOString() }));
    const decoded = (updated: WireMessage[], deleted: SyncPage["deleted"]) => ({
      updated: updated.filter((m) => !m.tmid || m.tshow).map(decodeMessage),
      replies: updated.filter((m) => m.tmid).map(decodeMessage),
      deleted: [...new Set(deleted.map((m) => m._id))],
    });
    let initial: [SyncPage, SyncPage];
    try {
      initial = await Promise.all([
        cursorPage("UPDATED", String(start)),
        cursorPage("DELETED", String(start)),
      ]);
    } catch (e) {
      if (!isCurrent()) {
        return decoded([], []);
      }
      if (!(e instanceof RequestError) || (e.status !== 400 && e.status !== 404)) {
        throw e;
      }
      const legacy = await legacyPage();
      return decoded(legacy.updated, legacy.deleted);
    }
    let [updates, deletions] = initial;
    if (!isCurrent()) {
      return decoded([], []);
    }
    if (deletions.cursor?.next) {
      // Rocket.Chat 9.1 sorts the trash by the original update time but advances by deletion time.
      // Read all tombstones through lastUpdate when a deletion crosses the page boundary.
      deletions = await legacyPage();
    }
    const updated = [...updates.updated];
    const cursors = new Set<string>();
    while (isCurrent() && updates.cursor?.next) {
      const next = updates.cursor.next;
      if (cursors.has(next)) {
        // Many updates at an identical millisecond can fill a page before the cursor advances.
        const legacy = await legacyPage();
        return decoded(legacy.updated, legacy.deleted);
      }
      cursors.add(next);
      const ms = Number(next);
      // Include the boundary millisecond to retain messages sharing the last row's update time.
      const cursor =
        Number.isSafeInteger(ms) && ms > 0 && String(ms) === next ? String(ms - 1) : next;
      updates = await cursorPage("UPDATED", cursor);
      for (const message of updates.updated) {
        updated.push(message);
      }
    }
    if (!isCurrent()) {
      return decoded([], []);
    }
    return decoded(updated, deletions.deleted);
  }

  // mediaConfirm creates a new message on every call, even with the same file ID.
  // Keep the receipt with the staged File until the server acknowledges it.
  private readonly pendingFiles = new WeakMap<
    File,
    { rid: string; tmid?: string; fileId: string; msg?: string }
  >();

  private async confirmPostedFile(
    file: File,
    receipt: { rid: string; tmid?: string; fileId: string; msg?: string },
    signal?: AbortSignal,
  ) {
    const { rid, tmid, fileId } = receipt;
    const params = new URLSearchParams(
      tmid ? { tmid, count: "50" } : { roomId: rid, count: "50" },
    );
    const path = tmid ? "v1/chat.getThreadMessages?" : "v1/rooms.history?";
    for (let page = 0; page < 10; page++) {
      if (signal?.aborted) {
        break;
      }
      const recent = await this.request<{
        messages?: WireMessage[];
        total?: number;
        cursor?: { previous?: string };
      }>(path + params.toString(), undefined, undefined, undefined, undefined, signal).catch(
        () => null,
      );
      if (!Array.isArray(recent?.messages) || !recent.messages.length) {
        break;
      }
      const posted = recent.messages.find(
        (m) =>
          m._id &&
          m.rid === rid &&
          m.tmid === tmid &&
          m.u?._id === this.uid &&
          m.file?._id === fileId,
      );
      if (posted) {
        this.pendingFiles.delete(file);
        return decodeMessage(posted);
      }
      if (tmid) {
        if (recent.messages.length < 50) {
          break;
        }
        const offset = (page + 1) * 50;
        if (recent.total !== undefined && offset >= recent.total) {
          break;
        }
        params.set("offset", String(offset));
      } else {
        const nextCursor = recent.cursor?.previous ? String(recent.cursor.previous) : "";
        if (!nextCursor && recent.messages.length < 50) {
          break;
        }
        const oldest = Math.min(...recent.messages.map((m) => timestamp(m.ts)));
        const prev =
          nextCursor || (Number.isFinite(oldest) && oldest > 0 ? String(oldest) : "");
        if (!prev || prev === params.get("previous")) {
          break;
        }
        params.set("previous", prev);
      }
    }
    throw new RequestError(0, "error.uploadUnconfirmed");
  }

  async upload(
    rid: string,
    file: File,
    msg: string,
    tmid?: string,
    options: {
      name?: string;
      description?: string;
      signal?: AbortSignal;
      progress?: (percent: number) => void;
      encryption?: WorkspaceE2E;
      valid?: () => boolean;
    } = {},
  ) {
    const ensure = () => {
      if (options.signal?.aborted || (options.valid && !options.valid())) {
        throw new RequestError(403, "error.forbidden");
      }
    };
    ensure();
    const pending = this.pendingFiles.get(file);
    if (pending && pending.rid === rid && pending.tmid === tmid) {
      const posted = await this.confirmPostedFile(file, pending, options.signal);
      ensure();
      const original =
        options.encryption && posted.encryptedRaw
          ? await options.encryption.decryptForRoom(rid, posted.encryptedRaw)
          : pending.msg;
      return { ...posted, recoveredDraft: original !== msg };
    }
    const body = new FormData();
    const fileName = (options.name ?? file.name).trim();
    if (!validUploadName(fileName)) {
      throw new RequestError(0, "error.invalidFileName");
    }
    const sealed = await options.encryption?.prepareFile(
      rid,
      file,
      fileName,
      options.description?.trim() ?? "",
    );
    ensure();
    if (options.encryption && !sealed) {
      throw new RequestError(403, "error.forbidden");
    }
    if (sealed) {
      body.append("file", sealed.file, sealed.file.name);
      body.append("content", JSON.stringify(sealed.content));
      options.progress?.(0);
    } else {
      body.append("file", file, fileName);
    }
    const room = encodeURIComponent(rid);
    const staged = await this.request<{ file: { _id: string; url: string } }>(
      "v1/rooms.media/" + room,
      body,
      undefined,
      undefined,
      undefined,
      options.signal,
      // The streaming encoder only sends the binary part, not encrypted metadata.
      sealed ? undefined : options.progress,
    );
    const fileId = staged.file?._id;
    if (!fileId) {
      throw new RequestError(0, "error.noFileId");
    }
    options.progress?.(100);
    if (options.signal?.aborted) {
      throw new RequestError(0, "error.network");
    }
    ensure();
    if (
      sealed &&
      (typeof staged.file.url !== "string" ||
        !imageURL(this.base, staged.file.url)?.startsWith(
          this.base + "/file-upload/" + fileId + "/",
        ))
    ) {
      throw new RequestError(400, "error.invalidResponse");
    }
    const metadata = sealed
      ? await sealed.confirm(fileId, staged.file.url, msg, tmid)
      : {
          msg,
          tmid,
          fileName,
          description: options.description?.trim() || undefined,
        };
    ensure();
    if (!metadata || (sealed && !sealed.valid())) {
      throw new RequestError(403, "error.forbidden");
    }

    // Confirmation publishes the message. Do not interrupt a commit in progress.
    try {
      const result = await this.request<{ message: WireMessage }>(
        "v1/rooms.mediaConfirm/" + room + "/" + encodeURIComponent(fileId),
        metadata,
      );
      if (
        result.message?.rid === rid &&
        result.message._id &&
        result.message.tmid === tmid &&
        (!sealed ||
          (result.message.t === "e2e" &&
            result.message.u?._id === this.uid &&
            result.message.file?._id === fileId))
      ) {
        return decodeMessage(result.message);
      }
    } catch (error) {
      if (!(error instanceof RequestError) || (error.status >= 400 && error.status < 500)) {
        throw error;
      }
    }
    const receipt = { rid, tmid, fileId, msg: sealed ? undefined : msg };
    this.pendingFiles.set(file, receipt);
    return this.confirmPostedFile(file, receipt, options.signal);
  }

  async sendLocation(rid: string, coordinates: [number, number]) {
    const location = { type: "Point", coordinates };
    if (!locationText(location)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    const result = await this.request<{ message: WireMessage }>("v1/chat.sendMessage", {
      message: { rid, location },
    });
    if (result.message?.rid !== rid || !result.message._id) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return decodeMessage(result.message);
  }

  async send(
    rid: string,
    id: string,
    text: string,
    thread?: { tmid: string; tshow?: boolean },
  ) {
    let result: { message: WireMessage };
    try {
      const payload = thread
        ? {
            _id: id,
            rid,
            msg: text,
            tmid: thread.tmid,
            ...(thread.tshow ? { tshow: true } : {}),
          }
        : { _id: id, rid, msg: text };
      result = await this.request("v1/chat.sendMessage", { message: payload });
    } catch (e) {
      // A lost response is ambiguous. Verify the original ID without sending twice.
      if (
        !(e instanceof RequestError) ||
        (e.status >= 400 && e.status < 500 && e.status !== 409)
      ) {
        throw e;
      }
      result = await this.request<{ message: WireMessage }>(
        "v1/chat.getMessage?msgId=" + encodeURIComponent(id),
      ).catch(() => {
        throw new RequestError(0, "error.sendUnconfirmed");
      });
    }
    if (
      result.message?._id !== id ||
      result.message.rid !== rid ||
      result.message.u?._id !== this.uid
    ) {
      throw new RequestError(0, "error.mismatch");
    }
    return decodeMessage(result.message);
  }

  async edit(roomId: string, msgId: string, text: string) {
    const { message } = await this.request<{ message?: WireMessage }>("v1/chat.update", {
      roomId,
      msgId,
      text,
    });
    if (!message?._id) {
      throw new RequestError(0, "error.invalidResponse");
    }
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

  private validCall(item: CallRecord) {
    return (
      item?.uid === this.uid &&
      !!item._id &&
      ["inbound", "outbound"].includes(item.direction) &&
      ["ended", "not-answered", "failed", "error", "transferred", "prevented"].includes(
        item.state,
      ) &&
      Number.isFinite(Date.parse(item.ts))
    );
  }

  async callHistory(filter: CallFilter, offset: number, signal: AbortSignal) {
    const params = new URLSearchParams({ count: "25", offset: String(offset) });
    if (filter !== "all") {
      params.set("direction", filter === "missed" ? "inbound" : filter);
    }
    if (filter === "missed") {
      params.set("state", "not-answered");
    }
    const response = await this.request<{ items: CallRecord[]; total: number }>(
      "v1/call-history.list?" + params,
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    if (
      !Array.isArray(response.items) ||
      !response.items.every((item) => this.validCall(item))
    ) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return response;
  }

  async callRecord(id: string, signal: AbortSignal) {
    const { item } = await this.request<{ item: CallRecord }>(
      "v1/call-history.info?historyId=" + encodeURIComponent(id),
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    if (!this.validCall(item) || item._id !== id) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return item;
  }

  async calendarRequest(
    action: "list" | "update" | "import" | "delete",
    data: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    const listing = action === "list";
    const query = listing ? "?date=" + encodeURIComponent(String(data.date)) : "";
    return this.request<{
      success?: boolean;
      data?: unknown;
      total?: number;
      count?: number;
      hasMore?: boolean;
      id?: string;
    }>(
      "v1/calendar-events." + action + query,
      listing ? undefined : data,
      undefined,
      undefined,
      undefined,
      AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    );
  }

  async serverInfo(): Promise<SiteVersion> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.readServerInfo();
      } catch (e) {
        if (
          attempt >= 2 ||
          this.abort.signal.aborted ||
          (e instanceof RequestError && e.status > 0 && e.status < 500)
        ) {
          throw e;
        }
        await new Promise<void>((done) => setTimeout(done, 2000));
        this.abort.signal.throwIfAborted();
      }
    }
  }

  private async readServerInfo(): Promise<SiteVersion> {
    const info = await this.request<{
      version?: string;
      minimumClientVersions?: { desktop?: string };
      supportedVersions?: { signed?: string };
      commit?: { hash?: string };
      info?: { commit?: { hash?: string } };
    }>("info");
    return {
      version: typeof info.version === "string" ? info.version : "",
      signed: info.supportedVersions?.signed,
      hash: info.commit?.hash ?? info.info?.commit?.hash,
      minimumDesktop:
        typeof info.minimumClientVersions?.desktop === "string"
          ? info.minimumClientVersions.desktop
          : undefined,
    };
  }

  async legacySiteId() {
    const query = encodeURIComponent(JSON.stringify({ _id: "uniqueID" }));
    const result = await this.request<{ settings?: { _id: string; value: unknown }[] }>(
      "v1/settings.public?query=" + query,
    );
    const id = result.settings?.find((entry) => entry._id === "uniqueID")?.value;
    return typeof id === "string" ? id : undefined;
  }

  async publicSettings(): Promise<PublicWorkspaceMeta> {
    const ids = [
      "Site_Name",
      "uniqueID",
      "Outlook_Calendar_Enabled",
      "Outlook_Calendar_Exchange_Url",
      "Accounts_RegistrationForm",
      "Accounts_ManuallyApproveNewUsers",
      "Accounts_EmailVerification",
      "Accounts_CustomFields",
      "LDAP_Enable",
      "CROWD_Enable",
      "Show_Setup_Wizard",
      "ABAC_Enabled",
      "Layout_Terms_of_Service",
      "Layout_Privacy_Policy",
      "Layout_Legal_Notice",
      "E2E_Enable",
      "Message_Read_Receipt_Enabled",
      "VideoConf_Default_Provider",
      "Livechat_enabled",
      "AutoTranslate_Enabled",
      "Omnichannel_External_Frame_URL",
      "Omnichannel_External_Frame_Enabled",
    ];
    const params = new URLSearchParams({ _id: ids.join(","), count: String(ids.length) });
    const res = await this.request<{ settings?: { _id: string; value?: unknown }[] }>(
      "v1/settings.public?" + params.toString(),
    );
    const map = new Map<string, unknown>();
    for (const s of res.settings ?? []) {
      if (typeof s?._id === "string") {
        map.set(s._id, s.value);
      }
    }
    return {
      uniqueId:
        typeof map.get("uniqueID") === "string" ? String(map.get("uniqueID")) : undefined,
      siteName:
        typeof map.get("Site_Name") === "string" ? (map.get("Site_Name") as string) : "",
      outlook: {
        Enabled: map.has("Outlook_Calendar_Enabled")
          ? map.get("Outlook_Calendar_Enabled") === true
          : undefined,
        Exchange_Url:
          typeof map.get("Outlook_Calendar_Exchange_Url") === "string"
            ? String(map.get("Outlook_Calendar_Exchange_Url"))
            : "",
      },
      approval: map.get("Accounts_ManuallyApproveNewUsers") === true,
      verification: map.get("Accounts_EmailVerification") === true,
      ldap: map.get("LDAP_Enable") === true,
      abac: map.get("ABAC_Enabled") === true,
      supportTool:
        map.get("Omnichannel_External_Frame_Enabled") === true &&
        typeof map.get("Omnichannel_External_Frame_URL") === "string"
          ? String(map.get("Omnichannel_External_Frame_URL"))
          : "",
      crowd: map.get("CROWD_Enable") === true,
      setupWizard:
        map.get("Show_Setup_Wizard") === "pending"
          ? "pending"
          : map.get("Show_Setup_Wizard") === "in_progress"
            ? "in_progress"
            : undefined,
      customFields: registrationFields(map.get("Accounts_CustomFields")),
      registrationForm:
        typeof map.get("Accounts_RegistrationForm") === "string"
          ? (map.get("Accounts_RegistrationForm") as string)
          : "",
      terms:
        typeof map.get("Layout_Terms_of_Service") === "string"
          ? (map.get("Layout_Terms_of_Service") as string)
          : "",
      privacy:
        typeof map.get("Layout_Privacy_Policy") === "string"
          ? (map.get("Layout_Privacy_Policy") as string)
          : "",
      legal:
        typeof map.get("Layout_Legal_Notice") === "string"
          ? (map.get("Layout_Legal_Notice") as string)
          : "",
      e2eEnabled: map.get("E2E_Enable") === true,
      readReceiptsEnabled: map.get("Message_Read_Receipt_Enabled") === true,
      videoConfEnabled: Boolean(map.get("VideoConf_Default_Provider")),
      livechatEnabled: map.get("Livechat_enabled") === true,
      autoTranslateEnabled: map.get("AutoTranslate_Enabled") === true,
    };
  }

  async setupFields(signal: AbortSignal) {
    const result = await this.request<{
      settings?: {
        _id: string;
        value?: unknown;
        values?: { key: string; i18nLabel?: string }[];
      }[];
    }>("v1/setupWizard.parameters", undefined, undefined, undefined, undefined, signal);
    if (!Array.isArray(result.settings)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return result.settings;
  }

  async saveDeployment(
    edits: SiteOption[],
    desiredSite: string,
    finish: boolean,
    signal: AbortSignal,
    verification?: Verification,
  ) {
    // On a new server Rocket.Chat may copy Organization_Name to Site_Name
    // during the bulk write. Check it before closing the wizard.
    if (edits.length) {
      await this.saveSiteOptions(edits, signal, verification);
    }
    const after = await this.setupFields(signal);
    if (
      edits.some(
        (s) => s._id !== "Site_Name" && after.find((f) => f._id === s._id)?.value !== s.value,
      )
    ) {
      throw new RequestError(400, "error.staleSetup");
    }
    if (after.find((f) => f._id === "Site_Name")?.value !== desiredSite) {
      await this.saveSiteOptions(
        [{ _id: "Site_Name", value: desiredSite }],
        signal,
        verification,
      );
      if (
        (await this.setupFields(signal)).find((f) => f._id === "Site_Name")?.value !==
        desiredSite
      ) {
        throw new RequestError(400, "error.staleSetup");
      }
    }
    if (finish) {
      await this.saveSiteOptions(
        [{ _id: "Show_Setup_Wizard", value: "completed" }],
        signal,
        verification,
      );
    }
  }
  registerUser(data: {
    name: string;
    username: string;
    email: string;
    pass: string;
    secret?: string;
    reason?: string;
    customFields?: Record<string, string>;
  }) {
    return this.request<{ user?: { active?: boolean; emails?: { verified?: boolean }[] } }>(
      "v1/users.register",
      data,
    );
  }

  forgotPassword(email: string) {
    return this.request("v1/users.forgotPassword", { email: email.trim() });
  }

  async saveRoomSettings(
    rid: string,
    settings: {
      roomName?: string;
      roomTopic?: string;
      roomAnnouncement?: string;
      roomDescription?: string;
      readOnly?: boolean;
      encrypted?: boolean;
    },
  ) {
    await this.request("v1/rooms.saveRoomSettings", { rid, ...settings });
  }

  async archiveRoom(room: Pick<Room, "id" | "private" | "livechat">, archive: boolean) {
    if (room.livechat) {
      throw new RequestError(400, "error.forbidden");
    }
    const base = room.private ? "v1/groups." : "v1/channels.";
    await this.request(base + (archive ? "archive" : "unarchive"), { roomId: room.id });
  }

  deleteRoom(room: Pick<Room, "id" | "private" | "livechat">) {
    if (room.livechat) {
      return Promise.reject(new RequestError(400, "error.forbidden"));
    }
    return this.request(room.private ? "v1/groups.delete" : "v1/channels.delete", {
      roomId: room.id,
    });
  }

  cleanRoomHistory(
    roomId: string,
    opts: { latest: string; oldest: string; excludePinned?: boolean; filesOnly?: boolean },
  ) {
    return this.request("v1/rooms.cleanHistory", {
      roomId,
      latest: opts.latest,
      oldest: opts.oldest,
      inclusive: true,
      excludePinned: !!opts.excludePinned,
      filesOnly: !!opts.filesOnly,
    });
  }

  async findOrCreateInvite(rid: string, days = 1, maxUses = 0): Promise<InviteItem> {
    const res = await this.request<{
      _id?: string;
      rid?: string;
      url?: string;
      uses?: number;
      maxUses?: number;
      days?: number;
      expires?: Stamp;
    }>("v1/findOrCreateInvite", { rid, days, maxUses });
    return {
      id: res._id || "",
      rid: res.rid || rid,
      url: res.url || (res._id ? `${this.base}/invite/${res._id}` : ""),
      uses: res.uses || 0,
      maxUses: res.maxUses || maxUses,
      days: res.days || days,
      expires: res.expires ? timestamp(res.expires) : 0,
    };
  }

  async previewPublicChannel(roomId: string, count = 15): Promise<Message[]> {
    const params = new URLSearchParams({ roomId, count: String(count) });
    const res = await this.request<{ messages?: WireMessage[] }>(
      "v1/channels.history?" + params.toString(),
    );
    return Array.isArray(res.messages) ? res.messages.map(decodeMessage).reverse() : [];
  }

  addRoomsToTeam(teamId: string, rooms: string[]) {
    return this.request("v1/teams.addRooms", { teamId, rooms });
  }

  removeRoomFromTeam(teamId: string, roomId: string) {
    return this.request("v1/teams.removeRoom", { teamId, roomId });
  }

  leaveTeam(teamId: string, rooms?: string[]) {
    return this.request("v1/teams.leave", { teamId, ...(rooms?.length ? { rooms } : {}) });
  }

  saveAutoTranslate(
    roomId: string,
    field: "autoTranslate" | "autoTranslateLanguage",
    value: boolean | string,
  ) {
    const typedValue =
      field === "autoTranslate"
        ? typeof value === "boolean"
          ? value
          : value !== "0" && value !== "false" && value !== ""
        : String(value);
    return this.request("v1/autotranslate.saveSettings", { roomId, field, value: typedValue });
  }

  async translateMessage(messageId: string, targetLanguage?: string): Promise<Message | null> {
    const res = await this.request<{ message?: WireMessage }>(
      "v1/autotranslate.translateMessage",
      {
        messageId,
        ...(targetLanguage ? { targetLanguage } : {}),
      },
    );
    return res.message?._id ? decodeMessage(res.message) : null;
  }

  async getUserPreferences(): Promise<ServerUserPreferences> {
    let p: Record<string, unknown>;
    try {
      const res = await this.request<{ preferences?: Record<string, unknown> }>(
        "v1/users.getPreferences",
      );
      p = res.preferences ?? {};
    } catch (e) {
      // Rocket.Chat 9.1 returns 400 for a new account with no user.settings.
      if (!(e instanceof RequestError) || e.status !== 400) {
        throw e;
      }
      const me = await this.me();
      if (!me.preferences) {
        throw e;
      }
      p = me.preferences;
    }
    return {
      featuresPreview: parseFeatures(p.featuresPreview),
      autoImageLoad: p.autoImageLoad !== false,
      collapseMediaByDefault: p.collapseMediaByDefault === true,
      desktopNotifications:
        typeof p.desktopNotifications === "string" ? p.desktopNotifications : "all",
      emailNotificationMode:
        typeof p.emailNotificationMode === "string" ? p.emailNotificationMode : "mentions",
      enableAutoAway: p.enableAutoAway !== false,
      idleTimeLimit: typeof p.idleTimeLimit === "number" ? p.idleTimeLimit : 300,
    };
  }

  async siteOption(id: ConfigId, signal: AbortSignal) {
    const result = await this.request<SiteOption>(
      "v1/settings/" + encodeURIComponent(id),
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    if (result._id !== id || !["string", "boolean", "number"].includes(typeof result.value)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return { _id: id, value: result.value };
  }

  saveSiteOptions(changes: SiteOption[], signal: AbortSignal, verification?: Verification) {
    if (!changes.length || changes.some((item) => !validOption(item))) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return this.request(
      "v1/settings",
      { settings: changes },
      verification,
      undefined,
      undefined,
      signal,
    );
  }

  setUserPreferences(data: Partial<ServerUserPreferences>) {
    return this.request("v1/users.setPreferences", { userId: this.uid, data });
  }

  returnInquiryToQueue(roomId: string, departmentId?: string) {
    return this.request("v1/livechat/inquiries.returnAsInquiry", {
      roomId,
      ...(departmentId ? { departmentId } : {}),
    });
  }

  async forwardLivechatRoom(roomId: string, usernameOrId: string) {
    let userId = usernameOrId.trim();
    if (!userId) {
      throw new RequestError(400, "error.invalidResponse");
    }
    try {
      const info = await this.userInfo(userId);
      if (info.id) {
        userId = info.id;
      }
    } catch {
      // Allow passing a raw agent _id when username lookup does not match.
    }
    return this.request("v1/livechat/room.forward", { roomId, userId, clientAction: true });
  }

  async cannedResponses(
    text = "",
    shortcut = "",
    cancel?: AbortSignal,
  ): Promise<CannedResponseItem[]> {
    const params = new URLSearchParams({ count: "25" });
    if (text.trim()) {
      params.set("text", text.trim());
    }
    if (shortcut.trim()) {
      params.set("shortcut", shortcut.trim());
    }
    const res = await this.request<{
      cannedResponses?: ({ _id: string } & Partial<CannedResponseItem>)[];
    }>(
      "v1/canned-responses?" + params.toString(),
      undefined,
      undefined,
      undefined,
      undefined,
      cancel,
    );
    return Array.isArray(res.cannedResponses)
      ? res.cannedResponses.map((c) => ({
          id: c._id,
          shortcut: c.shortcut || "",
          scope: c.scope,
          departmentId: c.departmentId,
          tags: c.tags,
          text: c.text || "",
        }))
      : [];
  }

  async listInvites(): Promise<InviteItem[]> {
    const res = await this.request<
      {
        _id: string;
        rid?: string;
        uses?: number;
        maxUses?: number;
        days?: number;
        expires?: Stamp;
      }[]
    >("v1/listInvites");
    return Array.isArray(res)
      ? res.map((i) => ({
          id: i._id,
          rid: i.rid || "",
          url: `${this.base}/invite/${i._id}`,
          uses: i.uses || 0,
          maxUses: i.maxUses || 0,
          days: i.days || 0,
          expires: i.expires ? timestamp(i.expires) : 0,
        }))
      : [];
  }

  removeInvite(id: string) {
    return this.request(
      "v1/removeInvite/" + encodeURIComponent(id),
      undefined,
      undefined,
      "DELETE",
    );
  }

  async moderationReports(): Promise<ModerationReportItem[]> {
    const res = await this.request<{
      reports?: {
        userId?: string;
        username?: string;
        name?: string;
        count?: number;
        message?: string;
      }[];
    }>("v1/moderation.reportsByUsers?count=25");
    return Array.isArray(res.reports)
      ? res.reports
          .filter((r) => typeof r.userId === "string" && r.userId)
          .map((r) => ({
            userId: r.userId!,
            username: r.username || "",
            name: r.name || r.username || r.userId!,
            count: r.count || 0,
            lastMessage: r.message || "",
          }))
      : [];
  }

  dismissModerationReports(userId: string) {
    return this.request("v1/moderation.dismissReports", { userId });
  }

  saveRoomNotification(
    roomId: string,
    notifications: {
      disableNotifications?: "0" | "1";
      desktopNotifications?: string;
      mobilePushNotifications?: string;
      emailNotifications?: string;
    },
  ) {
    return this.request("v1/rooms.saveNotification", { roomId, notifications });
  }

  hideRoom(room: Pick<Room, "id" | "section" | "private" | "livechat">) {
    if (room.livechat) {
      return Promise.reject(new RequestError(400, "error.forbidden"));
    }
    const endpoint =
      room.section === "direct"
        ? "v1/im.close"
        : room.private
          ? "v1/groups.close"
          : "v1/channels.close";
    return this.request(endpoint, { roomId: room.id });
  }

  inviteUser(room: Pick<Room, "id" | "private" | "livechat">, userId: string) {
    if (room.livechat) {
      return Promise.reject(new RequestError(400, "error.forbidden"));
    }
    return this.request(room.private ? "v1/groups.invite" : "v1/channels.invite", {
      roomId: room.id,
      userId,
    });
  }

  kickUser(room: Pick<Room, "id" | "private" | "livechat">, userId: string) {
    if (room.livechat) {
      return Promise.reject(new RequestError(400, "error.forbidden"));
    }
    return this.request(room.private ? "v1/groups.kick" : "v1/channels.kick", {
      roomId: room.id,
      userId,
    });
  }

  muteUser(roomId: string, username: string, mute: boolean) {
    return this.request(mute ? "v1/rooms.muteUser" : "v1/rooms.unmuteUser", {
      roomId,
      username,
    });
  }

  async setMemberRole(
    room: Pick<Room, "id" | "private" | "livechat" | "teamId" | "teamMain">,
    userId: string,
    role: "moderator" | "owner" | "leader",
    add: boolean,
  ) {
    if (room.livechat) {
      return Promise.reject(new RequestError(400, "error.forbidden"));
    }
    if (room.teamMain && room.teamId) {
      const list = await this.roomRoles(room.id);
      const current = list.find((entry) => entry.uid === userId)?.roles ?? [];
      if (
        role === "owner" &&
        !add &&
        !list.some((entry) => entry.uid !== userId && entry.roles.includes("owner"))
      ) {
        throw new RequestError(400, "error.lastOwner");
      }
      const roles = add
        ? [...new Set([...current, role])]
        : current.filter((item) => item !== role);
      return this.request("v1/teams.updateMember", {
        teamId: room.teamId,
        member: { userId, roles },
      });
    }
    const prefix = room.private ? "v1/groups." : "v1/channels.";
    const action = (add ? "add" : "remove") + role[0].toUpperCase() + role.slice(1);
    return this.request(prefix + action, { roomId: room.id, userId });
  }

  async transferOwnership(room: Room, recipient: string) {
    if (!this.uid || this.uid === recipient || room.livechat || room.section === "direct") {
      throw new RequestError(403, "error.forbidden");
    }
    const owners = async () =>
      new Set(
        (await this.roomRoles(room.id))
          .filter((entry) => entry.roles.includes("owner"))
          .map((entry) => entry.uid),
      );
    const current = await owners();
    if (!current.has(this.uid)) {
      throw new RequestError(403, "error.forbidden");
    }
    if (!current.has(recipient)) {
      await this.setMemberRole(room, recipient, "owner", true);
    }
    const confirmed = await owners();
    if (!confirmed.has(recipient)) {
      throw new RequestError(409, "error.transferIncomplete");
    }
    if (confirmed.has(this.uid)) {
      await this.setMemberRole(room, this.uid, "owner", false);
    }
    const after = await owners();
    if (!after.has(recipient) || after.has(this.uid)) {
      throw new RequestError(409, "error.transferIncomplete");
    }
  }

  reportUser(userId: string, description: string) {
    return this.request("v1/moderation.reportUser", {
      userId,
      description: description.trim(),
    });
  }

  setBanned(roomId: string, userId: string, ban: boolean) {
    return this.request(ban ? "v1/rooms.banUser" : "v1/rooms.unbanUser", { roomId, userId });
  }

  async bannedUsers(roomId: string, offset = 0) {
    const params = new URLSearchParams({ roomId, offset: String(offset), count: "25" });
    const { bannedUsers, total } = await this.request<{
      bannedUsers: { _id: string; username: string; name?: string }[];
      total: number;
    }>("v1/rooms.bannedUsers?" + params.toString());
    if (!Array.isArray(bannedUsers)) {
      throw new RequestError(0, "error.invalidResponse");
    }
    const members = bannedUsers.map((u): RoomMember => ({
      id: u._id,
      username: u.username,
      name: u.name || u.username,
      status: "offline",
      statusText: "",
    }));
    return { members, hasMore: members.length > 0 && offset + members.length < total };
  }

  blockUser(rid: string, blocked: string, block: boolean) {
    return this.request("v1/im.blockUser", { roomId: rid, blocked, block });
  }

  ignoreUser(rid: string, userId: string, ignore: boolean) {
    const params = new URLSearchParams({ rid, userId, ignore: String(ignore) });
    return this.request("v1/chat.ignoreUser?" + params.toString());
  }

  async roomFiles(
    room: Pick<Room, "id" | "section" | "private" | "livechat">,
    query = "",
    typeGroup = "",
    offset = 0,
    count = 25,
  ): Promise<{ files: RoomFileItem[]; hasMore: boolean }> {
    if (room.livechat) {
      return { files: [], hasMore: false };
    }
    const endpoint =
      room.section === "direct"
        ? "v1/im.files"
        : room.private
          ? "v1/groups.files"
          : "v1/channels.files";
    const params = new URLSearchParams({
      roomId: room.id,
      count: String(count),
      offset: String(offset),
    });
    if (query.trim()) {
      params.set("name", query.trim());
    }
    if (typeGroup && typeGroup !== "all") {
      params.set("typeGroup", typeGroup);
    }
    const res = await this.request<{
      files?: {
        _id: string;
        name?: string;
        type?: string;
        typeGroup?: string;
        size?: number;
        url?: string;
        uploadedAt?: Stamp;
        user?: { username?: string };
        description?: string;
      }[];
      total?: number;
    }>(endpoint + "?" + params.toString());
    const rawFiles = Array.isArray(res.files) ? res.files : [];
    const files: RoomFileItem[] = rawFiles
      .filter((f) => typeof f?._id === "string")
      .map((f) => {
        const safeName = f.name || "file";
        const canonical = `/file-upload/${encodeURIComponent(f._id)}/${encodeURIComponent(safeName)}`;
        const safeUrl = f.url && imageURL(this.base, f.url) ? f.url : canonical;
        return {
          id: f._id,
          name: safeName,
          type: f.type || "",
          typeGroup: f.typeGroup || "other",
          size: typeof f.size === "number" ? f.size : 0,
          url: safeUrl,
          uploadedAt: f.uploadedAt ? timestamp(f.uploadedAt) : 0,
          username: f.user?.username,
          description: f.description,
        };
      });
    const hasMore =
      typeof res.total === "number"
        ? rawFiles.length > 0 && offset + rawFiles.length < res.total
        : files.length >= count;
    return { files, hasMore };
  }

  async mentionedMessages(roomId: string, offset = 0, count = 25) {
    const params = new URLSearchParams({
      roomId,
      count: String(count),
      offset: String(offset),
    });
    const res = await this.request<{ messages?: WireMessage[]; total?: number }>(
      "v1/chat.getMentionedMessages?" + params.toString(),
    );
    const rawMessages = Array.isArray(res.messages) ? res.messages : [];
    const messages = rawMessages.map(decodeMessage);
    const hasMore =
      typeof res.total === "number"
        ? rawMessages.length > 0 && offset + rawMessages.length < res.total
        : messages.length >= count;
    return { messages, hasMore };
  }

  async directory(type: "users" | "channels" | "teams", text = "", offset = 0, count = 25) {
    const params = new URLSearchParams({ type, count: String(count), offset: String(offset) });
    if (text.trim()) {
      params.set("text", text.trim());
    }
    if (type === "users") {
      params.set("workspace", "local");
    }
    const res = await this.request<{
      result?: {
        _id: string;
        name?: string;
        fname?: string;
        username?: string;
        topic?: string;
        usersCount?: number;
        t?: string;
      }[];
      total?: number;
    }>("v1/directory?" + params.toString());
    const rawResult = Array.isArray(res.result) ? res.result : [];
    const items: DirectoryItem[] = rawResult
      .filter((r) => typeof r?._id === "string")
      .map((r) => ({
        id: r._id,
        name: r.fname || r.name || r.username || r._id,
        username: r.username,
        topic: r.topic || "",
        usersCount: typeof r.usersCount === "number" ? r.usersCount : undefined,
        private: r.t === "p",
        type,
      }));
    const hasMore =
      typeof res.total === "number"
        ? rawResult.length > 0 && offset + rawResult.length < res.total
        : items.length >= count;
    return { items, hasMore };
  }

  async getMessage(msgId: string): Promise<Message | null> {
    const res = await this.request<{ message?: WireMessage }>(
      "v1/chat.getMessage?msgId=" + encodeURIComponent(msgId),
    );
    return res.message?._id ? decodeMessage(res.message) : null;
  }

  async historyAround(rid: string, aroundId: string) {
    const params = new URLSearchParams({ roomId: rid, count: "50", aroundId });
    const res = await this.request<{ messages?: WireMessage[] }>(
      "v1/rooms.history?" + params.toString(),
    );
    return Array.isArray(res.messages)
      ? res.messages.filter((m) => !m.tmid || m.tshow).map(decodeMessage)
      : [];
  }

  async historyAtDate(
    room: Pick<Room, "id" | "section" | "private" | "livechat">,
    timeMs: number,
  ) {
    const cutoff = timeMs + 86_400_000;
    const latest = new Date(cutoff).toISOString();
    const endpoint = room.livechat
      ? "v1/rooms.history"
      : room.section === "direct"
        ? "v1/im.history"
        : room.private
          ? "v1/groups.history"
          : "v1/channels.history";
    const params = new URLSearchParams({ roomId: room.id, count: "50" });
    if (room.livechat) {
      params.set("previous", String(cutoff));
    } else {
      params.set("latest", latest);
    }
    const res = await this.request<{ messages?: WireMessage[] }>(
      endpoint + "?" + params.toString(),
    );
    return Array.isArray(res.messages)
      ? res.messages.filter((m) => !m.tmid || m.tshow).map(decodeMessage)
      : [];
  }

  async createDiscussion(prid: string, name: string, pmid?: string, reply?: string) {
    const res = await this.request<{ discussion?: { _id?: string } }>(
      "v1/rooms.createDiscussion",
      {
        prid,
        t_name: name.trim(),
        ...(pmid ? { pmid } : {}),
        ...(reply?.trim() ? { reply: reply.trim() } : {}),
      },
    );
    return res.discussion?._id ?? "";
  }

  async roomDiscussions(
    roomId: string,
    text = "",
    offset = 0,
    count = 25,
  ): Promise<{ items: DiscussionItem[]; hasMore: boolean }> {
    const params = new URLSearchParams({
      roomId,
      count: String(count),
      offset: String(offset),
    });
    if (text.trim()) {
      params.set("text", text.trim());
    }
    const res = await this.request<{
      discussions?: {
        _id: string;
        fname?: string;
        name?: string;
        prid?: string;
        msgs?: number;
        lm?: Stamp;
      }[];
      total?: number;
    }>("v1/rooms.getDiscussions?" + params.toString());
    const rawDiscussions = Array.isArray(res.discussions) ? res.discussions : [];
    const items: DiscussionItem[] = rawDiscussions
      .filter((d) => typeof d?._id === "string")
      .map((d) => ({
        id: d._id,
        name: d.fname || d.name || d._id,
        prid: d.prid || roomId,
        msgs: typeof d.msgs === "number" ? d.msgs : 0,
        lastMessageTime: d.lm ? timestamp(d.lm) : 0,
      }));
    const hasMore =
      typeof res.total === "number"
        ? rawDiscussions.length > 0 && offset + rawDiscussions.length < res.total
        : items.length >= count;
    return { items, hasMore };
  }

  async createTeam(name: string, isPrivate: boolean, members: string[] = []) {
    const res = await this.request<{ team?: { _id?: string; roomId?: string } }>(
      "v1/teams.create",
      {
        name: name.trim(),
        type: isPrivate ? 1 : 0,
        ...(members.length ? { members } : {}),
      },
    );
    return res.team?.roomId || "";
  }

  convertTeam(room: Room) {
    if (room.teamMain && room.teamId) {
      return this.request("v1/teams.convertToChannel", {
        teamId: room.teamId,
        roomsToRemove: [],
      });
    }
    if (room.section !== "channels" || room.livechat || room.teamId || room.prid) {
      return Promise.reject(new RequestError(0, "error.forbidden"));
    }
    return room.private
      ? this.request("v1/groups.convertToTeam", { roomId: room.id })
      : this.request("v1/channels.convertToTeam", { channelId: room.id });
  }

  setDefaultTeamRoom(roomId: string, isDefault: boolean) {
    return this.request("v1/teams.updateRoom", { roomId, isDefault });
  }

  async teamRooms(teamId: string, filter = "") {
    const params = new URLSearchParams({ teamId, count: "50" });
    if (filter.trim()) {
      params.set("filter", filter.trim());
    }
    const res = await this.request<{
      rooms?: {
        _id: string;
        name?: string;
        fname?: string;
        t?: string;
        topic?: string;
        teamDefault?: boolean;
      }[];
    }>("v1/teams.listRooms?" + params.toString());
    return Array.isArray(res.rooms)
      ? res.rooms.map((r) => ({
          id: r._id,
          name: r.fname || r.name || r._id,
          private: r.t === "p",
          topic: r.topic || "",
          automatic: !!r.teamDefault,
        }))
      : [];
  }

  reportMessage(messageId: string, description: string) {
    return this.request("v1/chat.reportMessage", {
      messageId,
      description: description.trim(),
    });
  }

  async readReceipts(messageId: string): Promise<ReadReceiptItem[]> {
    const res = await this.request<{
      receipts?: {
        _id?: string;
        userId?: string;
        ts?: Stamp;
        user?: { username?: string; name?: string };
      }[];
    }>("v1/chat.getMessageReadReceipts?messageId=" + encodeURIComponent(messageId));
    return Array.isArray(res.receipts)
      ? res.receipts.map((r, i) => ({
          id: r._id || String(i),
          userId: r.userId || "",
          username: r.user?.username || "",
          name: r.user?.name || r.user?.username || "",
          ts: r.ts ? timestamp(r.ts) : 0,
        }))
      : [];
  }

  async commandsList(): Promise<SlashCommandItem[]> {
    const res = await this.request<{
      commands?: { command?: string; params?: string; description?: string }[];
    }>("v1/commands.list?count=100");
    return Array.isArray(res.commands)
      ? res.commands
          .filter((c) => typeof c?.command === "string" && c.command)
          .map((c) => ({ command: c.command!, params: c.params, description: c.description }))
      : [];
  }

  runCommand(command: string, roomId: string, params = "", tmid?: string) {
    return this.request("v1/commands.run", {
      command: command.replace(/^\//, ""),
      roomId,
      params,
      ...(tmid ? { tmid } : {}),
    });
  }

  async customEmojis(cancel?: AbortSignal): Promise<CustomEmojiItem[]> {
    const res = await this.request<{
      emojis?: {
        update?: {
          _id?: string;
          _updatedAt?: string;
          name?: string;
          aliases?: string[];
          extension?: string;
        }[];
      };
    }>("v1/emoji-custom.list", undefined, undefined, undefined, undefined, cancel);
    const list = res.emojis?.update;
    return Array.isArray(list)
      ? list
          .filter((e) => typeof e?.name === "string" && e.name)
          .map((e) => ({
            id: e._id,
            version: typeof e._updatedAt === "string" ? e._updatedAt : undefined,
            name: e.name!,
            aliases: Array.isArray(e.aliases)
              ? e.aliases.filter((a) => typeof a === "string")
              : [],
            extension: e.extension || "png",
          }))
      : [];
  }

  async customStatuses(): Promise<CustomStatusItem[]> {
    const res = await this.request<{
      statuses?: { _id?: string; name?: string; statusType?: string }[];
    }>("v1/custom-user-status.list?count=50");
    return Array.isArray(res.statuses)
      ? res.statuses
          .filter((s) => typeof s?.name === "string" && s.name)
          .map((s) => ({
            id: s._id || s.name!,
            name: s.name!,
            statusType: presences.find((p) => p === s.statusType) ?? "online",
          }))
      : [];
  }

  // E2EE REST endpoints
  async fetchE2EKeys(): Promise<{ publicKey: string; privateKey: string } | null> {
    const res = await this.request<{ public_key?: string; private_key?: string }>(
      "v1/e2e.fetchMyKeys",
    );
    if (
      typeof res.public_key === "string" &&
      res.public_key &&
      typeof res.private_key === "string" &&
      res.private_key
    ) {
      return { publicKey: res.public_key, privateKey: res.private_key };
    }
    return null;
  }

  setE2EKeys(public_key: string, private_key: string) {
    return this.request("v1/e2e.setUserPublicAndPrivateKeys", { public_key, private_key });
  }

  requestSubscriptionKeys() {
    return this.request("v1/e2e.requestSubscriptionKeys", {});
  }

  resetOwnE2EKey(verification?: Verification) {
    return this.request("v1/users.resetE2EKey", {}, verification);
  }

  setRoomKeyID(rid: string, keyID: string) {
    return this.request("v1/e2e.setRoomKeyID", { rid, keyID });
  }

  updateGroupKey(rid: string, uid: string, key: string) {
    return this.request("v1/e2e.updateGroupKey", { rid, uid, key });
  }

  acceptSuggestedGroupKey(rid: string) {
    return this.request("v1/e2e.acceptSuggestedGroupKey", { rid });
  }

  async getUsersOfRoomWithoutKey(rid: string): Promise<{ id: string; publicKey: string }[]> {
    const res = await this.request<{
      users?: { _id?: string; e2e?: { public_key?: string } }[];
    }>("v1/e2e.getUsersOfRoomWithoutKey?rid=" + encodeURIComponent(rid));
    return Array.isArray(res.users)
      ? res.users
          .filter((u) => typeof u?._id === "string" && typeof u?.e2e?.public_key === "string")
          .map((u) => ({ id: u._id!, publicKey: u.e2e!.public_key! }))
      : [];
  }

  provideUsersSuggestedGroupKeys(
    usersSuggestedGroupKeys: Record<string, { _id: string; key: string }[]>,
  ) {
    return this.request("v1/e2e.provideUsersSuggestedGroupKeys", { usersSuggestedGroupKeys });
  }

  async sendEncrypted(
    rid: string,
    id: string,
    content: EncryptedContent,
    thread?: { tmid: string; tshow?: boolean },
  ) {
    const payload = {
      _id: id,
      rid,
      t: "e2e",
      content,
      ...(thread ? { tmid: thread.tmid, ...(thread.tshow ? { tshow: true } : {}) } : {}),
    };
    const result = await this.request<{ message: WireMessage }>("v1/chat.sendMessage", {
      message: payload,
    });
    if (result.message?._id !== id || result.message.rid !== rid) {
      throw new RequestError(0, "error.mismatch");
    }
    return decodeMessage(result.message);
  }

  // Account Security: Sessions, PATs, Email 2FA
  async beginTotp(verification?: Verification) {
    const result = await this.request<{ secret: string }>(
      "v1/users.enableTotp",
      {},
      verification,
    );
    if (typeof result.secret !== "string" || !result.secret) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return result.secret;
  }

  async confirmTotp(code: string, regenerate: boolean, verification?: Verification) {
    const path = regenerate ? "v1/users.regenerateTotpCodes" : "v1/users.validateTotp";
    const result = await this.request<{ codes: string[] }>(
      path,
      { code: code.trim() },
      verification,
    );
    if (
      !Array.isArray(result.codes) ||
      !result.codes.length ||
      !result.codes.every((s) => typeof s === "string" && s)
    ) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return result.codes;
  }

  async disableTotp(code: string) {
    const result = await this.request<{ disabled: boolean }>("v1/users.disableTotp", {
      code: code.trim(),
    });
    if (!result.disabled) {
      throw new RequestError(400, "error.verification");
    }
  }

  async totpCodesRemaining() {
    const { remaining } = await this.request<{ remaining: number }>(
      "v1/users.totpCodesRemaining",
    );
    if (!Number.isSafeInteger(remaining) || remaining < 0) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return remaining;
  }

  async listSessions(offset = 0, count = 25): Promise<SessionDevice[]> {
    const res = await this.request<{
      sessions?: {
        sessionId?: string;
        _id?: string;
        ip?: string;
        current?: boolean;
        loginAt?: Stamp;
        device?: { name?: string; os?: { name?: string } };
      }[];
    }>(`v1/sessions/list?count=${count}&offset=${offset}`);
    return Array.isArray(res.sessions)
      ? res.sessions.map((s, idx) => ({
          id: s.sessionId || s._id || String(idx),
          deviceName: s.device?.name || "Desktop",
          osName: s.device?.os?.name || "",
          ip: s.ip || "",
          loginAt: s.loginAt ? timestamp(s.loginAt) : 0,
          current: Boolean(s.current),
        }))
      : [];
  }

  logoutSession(sessionId: string) {
    return this.request("v1/sessions/logout.me", { sessionId });
  }

  async listPATs(): Promise<PersonalAccessToken[]> {
    const res = await this.request<{
      tokens?: {
        name?: string;
        lastTokenPart?: string;
        createdAt?: Stamp;
        bypassTwoFactor?: boolean;
      }[];
    }>("v1/users.getPersonalAccessTokens");
    return Array.isArray(res.tokens)
      ? res.tokens
          .filter((tk) => typeof tk?.name === "string")
          .map((tk) => ({
            name: tk.name!,
            lastTokenPart: tk.lastTokenPart || "",
            createdAt: tk.createdAt ? timestamp(tk.createdAt) : 0,
            bypassTwoFactor: !!tk.bypassTwoFactor,
          }))
      : [];
  }

  async generatePAT(
    tokenName: string,
    bypassTwoFactor = false,
    verification?: Verification,
  ): Promise<string> {
    const res = await this.request<{ token?: string }>(
      "v1/users.generatePersonalAccessToken",
      { tokenName: tokenName.trim(), bypassTwoFactor },
      verification,
    );
    return res.token || "";
  }

  removePAT(tokenName: string, verification?: Verification) {
    return this.request("v1/users.removePersonalAccessToken", { tokenName }, verification);
  }

  toggleEmail2FA(enable: boolean) {
    return this.request(enable ? "v1/users.2fa.enableEmail" : "v1/users.2fa.disableEmail", {});
  }

  appButtons() {
    return this.request<AppButton[]>("apps/actionButtons");
  }

  async externalComponents() {
    const result = await this.request<{ externalComponents: ComponentLink[] }>(
      "apps/externalComponents",
    );
    return result.externalComponents;
  }

  interact(id: string, data: object, signal: AbortSignal) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new RequestError(403, "error.forbidden");
    }
    return this.request<Record<string, unknown>>(
      "apps/ui.interaction/" + id,
      data,
      undefined,
      undefined,
      undefined,
      AbortSignal.any([this.grants.signal, signal]),
    );
  }

  async conference(callId: string, signal: AbortSignal) {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    const info = await this.request<{
      _id: string;
      rid: string;
      title?: string;
      status: number;
      providerName?: string;
    }>(
      "v1/video-conference.info?callId=" + encodeURIComponent(callId),
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    if (
      info._id !== callId ||
      typeof info.rid !== "string" ||
      !info.rid ||
      ![0, 1, 2, 3, 4].includes(info.status)
    ) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return {
      ...info,
      title: typeof info.title === "string" ? info.title : undefined,
      providerName: typeof info.providerName === "string" ? info.providerName : undefined,
    };
  }

  // Video Conferences
  async listVideoConferences(roomId: string): Promise<VideoConferenceItem[]> {
    const res = await this.request<{
      data?: {
        _id: string;
        rid?: string;
        title?: string;
        type?: "direct" | "videoconference" | "livechat" | "voip";
        status?: number;
        providerName?: string;
        createdAt?: Stamp;
        users?: unknown[];
      }[];
    }>("v1/video-conference.list?roomId=" + encodeURIComponent(roomId) + "&count=20");
    return Array.isArray(res.data)
      ? res.data.map((item) => ({
          id: item._id,
          rid: item.rid || roomId,
          title: typeof item.title === "string" ? item.title : undefined,
          type: item.type,
          status: typeof item.status === "number" ? item.status : 0,
          providerName: item.providerName || "Video",
          createdAt: item.createdAt ? timestamp(item.createdAt) : 0,
          usersCount: Array.isArray(item.users) ? item.users.length : undefined,
        }))
      : [];
  }

  async videoConferenceProviders(signal?: AbortSignal): Promise<VideoConferenceProvider[]> {
    const res = await this.request<{ data?: { key?: string; label?: string }[] }>(
      "v1/video-conference.providers",
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    return Array.isArray(res.data)
      ? res.data
          .filter(
            (p): p is { key: string; label: string } => typeof p?.key === "string" && !!p.key,
          )
          .map((p) => ({
            key: p.key,
            label: typeof p.label === "string" && p.label ? p.label : p.key,
          }))
      : [];
  }

  async videoConferenceCapabilities(
    signal?: AbortSignal,
  ): Promise<{ providerName: string; capabilities: VideoConferenceCapabilities }> {
    const res = await this.request<{
      providerName?: string;
      capabilities?: VideoConferenceCapabilities;
    }>("v1/video-conference.capabilities", undefined, undefined, undefined, undefined, signal);
    return {
      providerName: typeof res.providerName === "string" ? res.providerName : "",
      capabilities: {
        mic: res.capabilities?.mic === true,
        cam: res.capabilities?.cam === true,
        title: res.capabilities?.title === true,
      },
    };
  }

  async videoConferenceJoinable(signal?: AbortSignal): Promise<VideoConferenceItem[]> {
    const res = await this.request<{
      calls?: {
        callId: string;
        name?: string;
        createdAt?: Stamp;
        usersCount?: number;
      }[];
    }>("v1/video-conference.joinable", undefined, undefined, undefined, undefined, signal);
    return Array.isArray(res.calls)
      ? res.calls
          .filter((c) => typeof c?.callId === "string" && !!c.callId)
          .map((c) => ({
            id: c.callId,
            rid: "",
            title: typeof c.name === "string" ? c.name : undefined,
            status: 1,
            providerName: "Video",
            createdAt: c.createdAt ? timestamp(c.createdAt) : 0,
            usersCount: typeof c.usersCount === "number" ? c.usersCount : undefined,
          }))
      : [];
  }

  async startVideoConference(
    roomId: string,
    title?: string,
    allowRinging = true,
    signal?: AbortSignal,
  ): Promise<VideoConferenceStartResult> {
    const payload: Record<string, unknown> = { roomId, allowRinging };
    if (title?.trim()) {
      payload.title = title.trim();
    }
    const res = await this.request<{
      data?: {
        type?: "direct" | "videoconference" | "livechat";
        callId?: string;
        rid?: string;
        calleeId?: string;
        providerName?: string;
      };
    }>("v1/video-conference.start", payload, undefined, "POST", undefined, signal);
    const data = res.data;
    if (!data?.callId || !/^[\w-]{1,160}$/.test(data.callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    return {
      type: data.type === "direct" || data.type === "livechat" ? data.type : "videoconference",
      callId: data.callId,
      rid: typeof data.rid === "string" ? data.rid : roomId,
      calleeId: typeof data.calleeId === "string" ? data.calleeId : undefined,
      providerName: typeof data.providerName === "string" ? data.providerName : "Video",
    };
  }

  async joinVideoConference(
    callId: string,
    state?: { mic?: boolean; cam?: boolean },
    signal?: AbortSignal,
  ): Promise<VideoConferenceJoinResult> {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    const payload: Record<string, unknown> = { callId };
    if (state) {
      payload.state = state;
    }
    const res = await this.request<{
      url?: string;
      providerName?: string;
      callId?: string;
      rid?: string;
    }>("v1/video-conference.join", payload, undefined, "POST", undefined, signal);
    return {
      url: typeof res.url === "string" ? res.url : "",
      providerName: typeof res.providerName === "string" ? res.providerName : "Video",
      callId: typeof res.callId === "string" ? res.callId : callId,
      rid: typeof res.rid === "string" ? res.rid : undefined,
    };
  }

  async videoConferenceCallConfig(
    callId: string,
    signal?: AbortSignal,
  ): Promise<VideoConferenceCallConfig> {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    const res = await this.request<{
      providerName?: string;
      livekit?: { serverUrl?: string; token?: string; roomName?: string };
    }>(
      "v1/video-conference.callConfig?callId=" + encodeURIComponent(callId),
      undefined,
      undefined,
      undefined,
      undefined,
      signal,
    );
    const lk = res.livekit;
    return {
      providerName: typeof res.providerName === "string" ? res.providerName : "",
      livekit:
        lk &&
        typeof lk.serverUrl === "string" &&
        lk.serverUrl &&
        typeof lk.token === "string" &&
        lk.token
          ? {
              serverUrl: lk.serverUrl,
              token: lk.token,
              roomName: typeof lk.roomName === "string" ? lk.roomName : callId,
            }
          : undefined,
    };
  }

  async leaveVideoConference(callId: string, signal?: AbortSignal) {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    await this.request(
      "v1/video-conference.leave",
      { callId },
      undefined,
      "POST",
      undefined,
      signal,
    );
  }

  async heartbeatVideoConference(callId: string, signal?: AbortSignal) {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    await this.request(
      "v1/video-conference.heartbeat",
      { callId },
      undefined,
      "POST",
      undefined,
      signal,
    );
  }

  async cancelVideoConference(callId: string, signal?: AbortSignal) {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    await this.request(
      "v1/video-conference.cancel",
      { callId },
      undefined,
      "POST",
      undefined,
      signal,
    );
  }

  async declineVideoConference(callId: string, signal?: AbortSignal) {
    if (!/^[\w-]{1,160}$/.test(callId)) {
      throw new RequestError(400, "error.invalidResponse");
    }
    await this.request(
      "v1/video-conference.decline",
      { callId },
      undefined,
      "POST",
      undefined,
      signal,
    );
  }

  async ringVideoConference(callId: string, userId: string, signal?: AbortSignal) {
    if (!/^[\w-]{1,160}$/.test(callId) || !userId) {
      throw new RequestError(400, "error.invalidResponse");
    }
    const res = await this.request<{ rang?: boolean }>(
      "v1/video-conference.ring",
      { callId, userId },
      undefined,
      "POST",
      undefined,
      signal,
    );
    return res.rang === true;
  }

  // Omnichannel Livechat Agent
  setLivechatAgentStatus(status: "available" | "not-available") {
    return this.request("v1/livechat/agent.status", { status });
  }

  async queuedInquiries(): Promise<LivechatInquiry[]> {
    const res = await this.request<{
      inquiries?: {
        _id: string;
        rid?: string;
        name?: string;
        message?: string;
        ts?: Stamp;
        priorityId?: string;
        slaId?: string;
        estimatedWaitingTimeQueue?: number;
      }[];
    }>("v1/livechat/inquiries.queuedForUser?count=25");
    return Array.isArray(res.inquiries)
      ? res.inquiries.map((q) => ({
          id: q._id,
          rid: q.rid || "",
          name: q.name || "Visitor",
          slaId: q.slaId,
          priorityId: q.priorityId,
          due:
            q.slaId && q.ts && q.estimatedWaitingTimeQueue && q.estimatedWaitingTimeQueue > 0
              ? timestamp(q.ts) + q.estimatedWaitingTimeQueue * 60000
              : undefined,
          message: q.message || "",
          ts: q.ts ? timestamp(q.ts) : 0,
        }))
      : [];
  }

  takeInquiry(inquiryId: string) {
    return this.request("v1/livechat/inquiries.take", { inquiryId });
  }

  closeLivechatRoom(rid: string, comment = "", tags: string[] = []) {
    return this.request("v1/livechat/room.closeByUser", {
      rid,
      ...(comment ? { comment } : {}),
      ...(tags.length ? { tags } : {}),
    });
  }

  // Admin Overview (role-gated)
  async adminStats(): Promise<AdminStatsSummary> {
    const res = await this.request<{
      version?: string;
      totalUsers?: number;
      onlineUsers?: number;
      totalRooms?: number;
      totalMessages?: number;
    }>("v1/statistics?refresh=false");
    return {
      version: res.version || "",
      totalUsers: res.totalUsers || 0,
      onlineUsers: res.onlineUsers || 0,
      totalRooms: res.totalRooms || 0,
      totalMessages: res.totalMessages || 0,
    };
  }

  async adminUsers(query = "", offset = 0, count = 25): Promise<AdminUserItem[]> {
    const q = query.trim().toLowerCase();
    const params = new URLSearchParams({
      count: String(q ? Math.max(count, 100) : count),
      offset: String(offset),
    });
    const res = await this.request<{
      users?: {
        _id: string;
        username?: string;
        name?: string;
        active?: boolean;
        roles?: string[];
      }[];
    }>("v1/users.list?" + params.toString());
    const mapped = Array.isArray(res.users)
      ? res.users.map((u) => ({
          id: u._id,
          username: u.username || "",
          name: u.name || u.username || "",
          active: u.active !== false,
          roles: Array.isArray(u.roles) ? u.roles : [],
        }))
      : [];
    if (!q) {
      return mapped;
    }
    return mapped.filter(
      (u) => u.username.toLowerCase().includes(q) || u.name.toLowerCase().includes(q),
    );
  }

  adminSetUserActive(userId: string, activeStatus: boolean) {
    return this.request("v1/users.setActiveStatus", { userId, activeStatus });
  }

  async adminRooms(filter = "", offset = 0, count = 25): Promise<AdminRoomItem[]> {
    const params = new URLSearchParams({ count: String(count), offset: String(offset) });
    if (filter.trim()) {
      params.set("filter", filter.trim());
    }
    const res = await this.request<{
      rooms?: {
        _id: string;
        name?: string;
        fname?: string;
        t?: string;
        usersCount?: number;
        msgs?: number;
        archived?: boolean;
      }[];
    }>("v1/rooms.adminRooms?" + params.toString());
    return Array.isArray(res.rooms)
      ? res.rooms.map((r) => ({
          id: r._id,
          name: r.fname || r.name || r._id,
          t: r.t || "c",
          usersCount: r.usersCount || 0,
          msgs: r.msgs || 0,
          archived: !!r.archived,
        }))
      : [];
  }

  async adminSettings(filter = "", offset = 0, count = 30): Promise<AdminSettingItem[]> {
    const q = filter.trim().toLowerCase();
    const params = new URLSearchParams({
      count: String(q ? Math.max(count, 200) : count),
      offset: String(offset),
    });
    const res = await this.request<{
      settings?: { _id: string; type?: string; value?: unknown }[];
    }>("v1/settings?" + params.toString());
    const mapped = Array.isArray(res.settings)
      ? res.settings.map((s) => ({
          id: s._id,
          type: s.type || "",
          value: safeSetting(s._id, s.value, s.type),
        }))
      : [];
    return q ? mapped.filter((s) => s.id.toLowerCase().includes(q)) : mapped;
  }

  subscribe(events: ChatEvents) {
    return new LiveConnection(this.base, this.uid, this.token, events);
  }

  async logout() {
    try {
      if (this.token) {
        await this.request("v1/logout", {});
      }
    } finally {
      this.abort.abort();
      this.token = "";
      this.uid = "";
    }
  }
}

export type Status = "connecting" | "connected" | "reconnecting" | "limited" | "expired";
interface ChatEvents {
  status: (status: Status, cause?: "network" | "server") => void;
  activity: (args: unknown) => void;
  threadActivity?: (tmid: string, args: unknown) => void;
  presence: (status?: Presence, text?: string) => void;
  authenticated: () => void;
  message: (message: Message) => void;
  roomKeyRequested?: (rid: string) => void;
  deletedMessage?: (id: string) => void;
  deletedBatch?: (event: MessageDeletion) => void;
  threadMessage?: (message: Message) => void;
  notification?: (notification: IncomingNotification) => void;
  ring?: (event: RingEvent) => void;
  mediaSignal?: (signal: unknown) => void;
  interaction?: (event: unknown) => void;
  appsChanged?: () => void;
  avatarUpdated?: (username: string) => void;
  roomAvatarUpdated?: (rid: string) => void;
  peerPresence?: (change: {
    id?: string;
    username?: string;
    status?: Presence;
    text?: string;
  }) => void;
  ready: () => void;
  refreshRooms: () => void;
  membershipRemoved?: (rid: string) => void;
  accessChanged?: (rid?: string, badgesOnly?: boolean) => void;
  nameChanged?: (uid: string, name: string, username?: string) => void;
  statusOptionsChanged?: () => void;
}

export function withoutAttachments(message: Message): Message {
  const attachments = message.attachments?.filter(
    (item) => item.type !== "file" && !item.image_url && !item.title_link_download,
  );
  return {
    ...message,
    images: undefined,
    files: undefined,
    attachment: undefined,
    attachments: attachments?.length ? attachments : undefined,
  };
}

export interface MessageDeletion {
  rid: string;
  ids?: Set<string>;
  matches: (message: Message) => boolean;
  filesOnly: boolean;
  showDeletedStatus: boolean;
}

export function decodeDeletion(rid: string, data: unknown): MessageDeletion | undefined {
  if (!data || typeof data !== "object" || !rid) {
    return;
  }
  const value = data as Record<string, unknown>;
  if (value.rid !== undefined && value.rid !== rid) {
    return;
  }
  if (value.users !== undefined && !Array.isArray(value.users)) {
    return;
  }
  const users = new Set(Array.isArray(value.users) ? value.users : []);
  let ids: Set<string> | undefined;
  const limits: { op: string; time: number }[] = [];
  if (value.ids !== undefined) {
    if (!Array.isArray(value.ids)) {
      return;
    }
    ids = new Set(value.ids.filter((id): id is string => typeof id === "string" && !!id));
    if (!ids.size) {
      return;
    }
  } else {
    if (!value.ts || typeof value.ts !== "object") {
      return;
    }
    for (const [op, date] of Object.entries(value.ts)) {
      if (!["$gt", "$gte", "$lt", "$lte"].includes(op)) {
        return;
      }
      const raw = typeof date === "object" ? date?.$date : date;
      const time = typeof raw === "string" ? Date.parse(raw) : raw;
      if (!Number.isFinite(time)) {
        return;
      }
      limits.push({ op, time });
    }
    if (!limits.length) {
      return;
    }
  }
  return {
    rid,
    ids,
    filesOnly: value.filesOnly === true,
    showDeletedStatus: value.showDeletedStatus === true,
    matches(message) {
      if (message.rid !== rid || (ids && !ids.has(message.id))) {
        return false;
      }
      if (value.excludePinned && message.pinned) {
        return false;
      }
      if (value.ignoreDiscussion && message.drid) {
        return false;
      }
      if (users.size && !users.has(message.username)) {
        return false;
      }
      return limits.every(({ op, time }) => {
        if (op === "$gt") {
          return message.time > time;
        }
        if (op === "$gte") {
          return message.time >= time;
        }
        if (op === "$lt") {
          return message.time < time;
        }
        return message.time <= time;
      });
    },
  };
}

export interface MessageSearchProvider {
  global: boolean;
  pageSize: number;
}

interface Frame {
  msg: string;
  session?: string;
  id?: string;
  result?: { id?: string };
  error?: unknown;
  subs?: string[];
  collection?: string;
  fields?: { eventName?: string; args?: unknown[] };
}

export class LiveConnection {
  private socket?: WebSocket | NativeEnterpriseWebSocket;
  private readonly searchRequests = new Map<string, (frame?: Frame) => void>();
  private authenticated = false;
  private sequence = 0;
  private rid = "";
  private attempt = 0;
  private timer?: number;
  private watchdog?: number;
  private heartbeat?: number;
  private stopped = false;
  private roomSub = "";
  private roomKeyId?: string;
  private keyRequestSub = "";
  private activitySub = "";
  private deleteSub = "";
  private bulkDeleteSub = "";
  private sessionId = "";
  private readonly watchedPresence = new Set<string>();

  constructor(
    private base: string,
    private uid: string,
    private token: string,
    private events: ChatEvents,
  ) {
    this.connect();
  }

  private write(frame: object) {
    if (this.socket?.readyState === 1) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  private searchMethod(
    method: "rocketchatSearch.getProvider" | "rocketchatSearch.search",
    params: unknown[],
    signal: AbortSignal,
  ) {
    return new Promise<unknown>((resolve, reject) => {
      if (!this.authenticated || this.socket?.readyState !== 1 || signal.aborted) {
        reject(new RequestError(0, "error.network"));
        return;
      }
      const id = "search-" + ++this.sequence;
      const abort = () => finish();
      const timer = setTimeout(abort, 15000);
      const finish = (frame?: Frame) => {
        if (!this.searchRequests.delete(id)) {
          return;
        }
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (!frame) {
          reject(new RequestError(0, "error.network"));
        } else if (frame.error) {
          const code = (frame.error as { error?: unknown }).error;
          const status =
            typeof code === "number" ? code : code === "too-many-requests" ? 429 : 400;
          reject(new RequestError(status, errorKey(status, String(code))));
        } else {
          resolve(frame.result);
        }
      };
      this.searchRequests.set(id, finish);
      signal.addEventListener("abort", abort);
      try {
        this.write({ msg: "method", id, method, params });
      } catch {
        abort();
      }
    });
  }

  async messageSearchProvider(signal: AbortSignal): Promise<MessageSearchProvider | null> {
    const provider = (await this.searchMethod("rocketchatSearch.getProvider", [], signal)) as
      | { settings?: { GlobalSearchEnabled?: unknown; PageSize?: number } }
      | undefined;
    if (!provider?.settings) {
      return null;
    }
    const size = provider.settings.PageSize;
    return {
      global: provider.settings.GlobalSearchEnabled === true,
      pageSize: size && Number.isSafeInteger(size) && size > 0 ? Math.min(size, 100) : 10,
    };
  }

  async searchMessages(
    rid: string,
    text: string,
    limit: number,
    searchAll: boolean,
    signal: AbortSignal,
  ) {
    const data = (await this.searchMethod(
      "rocketchatSearch.search",
      [text, { uid: this.uid, rid }, { limit, searchAll }],
      signal,
    )) as { message?: { docs?: WireMessage[] } } | undefined;
    const docs = data?.message?.docs;
    if (!Array.isArray(docs)) {
      throw new RequestError(0, "error.invalidResponse");
    }
    return { messages: docs.slice(0, limit).map(decodeMessage), hasMore: docs.length >= limit };
  }

  select(rid: string, roomKeyId?: string) {
    if (this.roomSub) {
      this.write({ msg: "unsub", id: this.roomSub });
    }
    if (this.keyRequestSub) {
      this.write({ msg: "unsub", id: this.keyRequestSub });
    }
    if (this.activitySub) {
      this.write({ msg: "unsub", id: this.activitySub });
    }
    if (this.deleteSub) {
      this.write({ msg: "unsub", id: this.deleteSub });
    }
    if (this.bulkDeleteSub) {
      this.write({ msg: "unsub", id: this.bulkDeleteSub });
    }
    this.rid = rid;
    this.roomKeyId = roomKeyId;
    this.keyRequestSub = "";
    this.roomSub = "";
    this.activitySub = "";
    this.deleteSub = "";
    this.bulkDeleteSub = "";
    if (!rid || !this.authenticated) {
      return;
    }
    this.roomSub = "room-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-room-messages",
      id: this.roomSub,
      params: [rid, false],
    });
    if (roomKeyId && this.events.roomKeyRequested) {
      this.keyRequestSub = "key-" + ++this.sequence;
      this.write({
        msg: "sub",
        name: "stream-notify-room",
        id: this.keyRequestSub,
        params: [rid + "/e2e.keyRequest", false],
      });
    }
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
    this.bulkDeleteSub = "bulk-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-notify-room",
      id: this.bulkDeleteSub,
      params: [rid + "/deleteMessageBulk", false],
    });
  }

  watchPresence(ids: string[]) {
    const added: string[] = [];
    for (const id of ids) {
      if (typeof id !== "string" || !id || id === this.uid || this.watchedPresence.has(id)) {
        continue;
      }
      this.watchedPresence.add(id);
      added.push(id);
    }
    if (!added.length || !this.authenticated) {
      return;
    }
    for (let i = 0; i < added.length; i += 100) {
      this.write({
        msg: "sub",
        id: "presence-" + ++this.sequence,
        name: "stream-user-presence",
        params: ["", { added: added.slice(i, i + 100) }],
      });
    }
  }

  publishActivity(rid: string, name: string, actions: string[], tmid?: string) {
    if (!this.authenticated || !rid || !name) {
      return;
    }
    this.write({
      msg: "method",
      method: "stream-notify-room",
      id: "action-" + ++this.sequence,
      params: [rid + "/user-activity", name, actions, tmid ? { tmid } : {}],
    });
  }

  notifyVideoConference(
    targetUid: string,
    action: "call" | "accepted" | "confirmed" | "rejected" | "canceled" | "join" | "end",
    params: { uid: string; rid: string; callId: string },
  ) {
    if (!this.authenticated || !targetUid) {
      return false;
    }
    this.write({
      msg: "method",
      method: "stream-notify-user",
      id: "vconf-" + ++this.sequence,
      params: [targetUid + "/video-conference", { action, params }],
    });
    return true;
  }

  sendMediaSignal(signal: Record<string, unknown>) {
    if (!this.authenticated || !this.uid) {
      return false;
    }
    this.write({
      msg: "method",
      method: "stream-notify-user",
      id: "mcall-" + ++this.sequence,
      params: [this.uid + "/media-calls", JSON.stringify(signal)],
    });
    return true;
  }

  private retryDelay() {
    const maxDelay = Math.min(30000, 1500 * 2 ** this.attempt++);
    return Math.round(maxDelay * (0.8 + 0.2 * Math.random()));
  }

  private connect() {
    this.events.status(this.attempt ? "reconnecting" : "connecting");
    const retry = () => {
      this.disconnect();
      if (this.stopped) {
        return;
      }
      this.timer = setTimeout(() => this.connect(), this.retryDelay());
      this.events.status("reconnecting", "network");
    };
    let socket: WebSocket | NativeEnterpriseWebSocket;
    try {
      const wsUrl = this.base.replace(/^http/, "ws") + "/websocket";
      const scope = this.uid ? this.base + "|" + this.uid : this.base;
      socket = workspaceUsesNativeNetwork(this.base, scope)
        ? new NativeEnterpriseWebSocket(wsUrl, this.base, scope)
        : new WebSocket(wsUrl);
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
      if (this.socket === socket) {
        retry();
      }
    };
    socket.onopen = () => {
      if (socket === this.socket) {
        this.write({ msg: "connect", version: "1", support: ["1", "pre2", "pre1"] });
      }
    };
    socket.onmessage = (event: { data: unknown }) => {
      if (this.socket !== socket || typeof event.data !== "string") {
        return;
      }
      let frame: Frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!frame?.msg) {
        return;
      }
      this.receive(frame);
      if (this.socket === socket) {
        watch();
      }
    };
  }

  private isAuthExpiredError(err: unknown): boolean {
    if (!err || typeof err !== "object") {
      return false;
    }
    const obj = err as { error?: unknown; reason?: unknown; message?: unknown };
    const code = obj.error;
    const reason = typeof obj.reason === "string" ? obj.reason : "";
    const message = typeof obj.message === "string" ? obj.message : "";
    const text = `${reason} ${message}`.toLowerCase();
    if (
      code === 429 ||
      code === "too-many-requests" ||
      (typeof code === "number" && code >= 500) ||
      /too many|rate limit|slow down|temporar|timeout|try again|unavailable|econn|network/.test(
        text,
      )
    ) {
      return false;
    }
    if (code === 401 || code === "not-authorized" || code === "error-invalid-user") {
      return true;
    }
    if (code === 403) {
      return (
        !text ||
        /logged out|invalid|expired|token|user not found|unauthorized|incorrect|disabled/.test(
          text,
        )
      );
    }
    return false;
  }

  private receive(f: Frame) {
    if (f.msg === "result" && f.id && this.searchRequests.has(f.id)) {
      this.searchRequests.get(f.id)?.(f);
      return;
    }
    if (f.msg === "ping") {
      this.write({ msg: "pong", id: f.id });
    }
    if (f.msg === "connected") {
      this.sessionId = f.session ?? "";
      this.write({
        msg: "method",
        method: "login",
        id: "login",
        params: [{ resume: this.token }],
      });
    }
    if (f.msg === "result" && f.id === "login") {
      if (f.error) {
        if (this.isAuthExpiredError(f.error)) {
          this.stop();
          this.events.status("expired");
        } else {
          this.disconnect();
          if (!this.stopped) {
            this.timer = setTimeout(() => this.connect(), this.retryDelay());
            this.events.status("reconnecting", "server");
          }
        }
        return;
      }
      if (f.result?.id !== this.uid) {
        this.stop();
        this.events.status("expired");
        return;
      }
      this.authenticated = true;
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(
        () => this.write({ msg: "ping", id: String(++this.sequence) }),
        30000,
      );
      this.attempt = 0;
      this.events.status("connected");
      const tracked = [this.uid, ...this.watchedPresence];
      for (let i = 0; i < tracked.length; i += 100) {
        this.write({
          msg: "sub",
          id: i === 0 ? "presence" : "presence-" + ++this.sequence,
          name: "stream-user-presence",
          params: ["", { added: tracked.slice(i, i + 100) }],
        });
      }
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
        id: "rooms",
        params: [this.uid + "/rooms-changed", false],
      });
      if (this.events.interaction) {
        this.write({
          msg: "sub",
          name: "stream-notify-user",
          id: "ui-actions",
          params: [this.uid + "/uiInteraction", false],
        });
      }
      if (this.events.appsChanged) {
        this.write({
          msg: "sub",
          name: "stream-apps",
          id: "app-changes",
          params: ["apps", false],
        });
      }
      if (this.events.ring) {
        this.write({
          msg: "sub",
          name: "stream-notify-user",
          id: "ring",
          params: [this.uid + "/video-conference", false],
        });
      }
      if (this.events.mediaSignal) {
        this.write({
          msg: "sub",
          name: "stream-notify-user",
          id: "media-signal",
          params: [this.uid + "/media-signal", false],
        });
      }
      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "notify",
        params: [this.uid + "/notification", false],
      });
      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "logout",
        params: [this.uid + "/force_logout", false],
      });
      for (const topic of [
        "roles-change",
        "permissions-changed",
        "Users:NameChanged",
        "updateCustomUserStatus",
        "deleteCustomUserStatus",
      ]) {
        this.write({
          msg: "sub",
          name: "stream-notify-logged",
          id: topic,
          params: [topic, false],
        });
      }
      this.write({
        msg: "sub",
        name: "stream-notify-logged",
        id: "avatars",
        params: ["updateAvatar", false],
      });
      this.write({
        msg: "sub",
        name: "stream-notify-logged",
        id: "user-status",
        params: ["user-status", false],
      });
      this.select(this.rid, this.roomKeyId);
    }
    if (!this.authenticated) {
      return;
    }
    if (f.msg === "ready" && f.subs?.includes(this.roomSub)) {
      this.events.status("connected");
      this.events.ready();
    }
    if (f.msg === "nosub" && f.id === this.roomSub && f.error) {
      this.events.status("limited");
    }
    if (f.msg !== "changed") {
      return;
    }
    const fields = f.fields;
    if (
      this.keyRequestSub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/e2e.keyRequest" &&
      fields.args?.[0] === this.roomKeyId
    ) {
      this.events.roomKeyRequested?.(this.rid);
      return;
    }
    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/force_logout"
    ) {
      const target = fields.args?.[0];
      if (target == null || target === "" || target === this.sessionId) {
        this.stop();
        this.events.status("expired");
      }
      return;
    }
    if (
      this.bulkDeleteSub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/deleteMessageBulk"
    ) {
      const deletion = decodeDeletion(this.rid, fields.args?.[0]);
      if (deletion) {
        this.events.deletedBatch?.(deletion);
      }
      return;
    }
    if (
      this.activitySub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/user-activity"
    ) {
      const meta = Array.isArray(fields.args)
        ? (fields.args[2] as { tmid?: unknown } | undefined)
        : undefined;
      if (typeof meta?.tmid === "string" && meta.tmid) {
        this.events.threadActivity?.(meta.tmid, fields.args);
      } else {
        this.events.activity(fields.args);
      }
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
    if (
      f.collection === "stream-user-presence" &&
      typeof fields?.eventName === "string" &&
      fields.eventName
    ) {
      const raw = fields.args?.[0];
      const change = decodePresence(raw);
      if (change) {
        if (fields.eventName === this.uid) {
          this.events.presence(change.status, change.text);
        }
        const username =
          Array.isArray(raw) && typeof raw[0] === "string" && raw[0] ? raw[0] : undefined;
        this.events.peerPresence?.({
          id: fields.eventName,
          username,
          status: change.status,
          text: change.text,
        });
      }
    }
    if (
      f.collection === "stream-notify-user" &&
      (fields?.eventName === this.uid + "/subscriptions-changed" ||
        fields?.eventName === this.uid + "/rooms-changed")
    ) {
      const value = fields.args?.[1] as
        | { rid?: unknown; status?: unknown; u?: { _id?: unknown } }
        | undefined;
      if (
        fields.eventName === this.uid + "/subscriptions-changed" &&
        typeof value?.rid === "string" &&
        (fields.args?.[0] === "removed" || value.status === "BANNED") &&
        (!value.u?._id || value.u._id === this.uid)
      ) {
        this.events.membershipRemoved?.(value.rid);
      }
      this.events.refreshRooms();
    }
    if (f.collection === "stream-notify-logged" && fields?.eventName === "Users:NameChanged") {
      const user = fields.args?.[0] as
        | { _id?: unknown; name?: unknown; username?: unknown }
        | undefined;
      if (typeof user?._id === "string" && user._id && typeof user.name === "string") {
        this.events.nameChanged?.(
          user._id,
          user.name,
          typeof user.username === "string" ? user.username : undefined,
        );
      }
    }
    if (
      f.collection === "stream-notify-logged" &&
      (fields?.eventName === "updateCustomUserStatus" ||
        fields?.eventName === "deleteCustomUserStatus")
    ) {
      this.events.statusOptionsChanged?.();
    }
    if (
      f.collection === "stream-notify-logged" &&
      fields?.eventName === "permissions-changed"
    ) {
      this.events.accessChanged?.();
    }
    if (f.collection === "stream-notify-logged" && fields?.eventName === "roles-change") {
      const role = fields.args?.[0] as { scope?: unknown; u?: { _id?: unknown } } | undefined;
      const scope = typeof role?.scope === "string" ? role.scope : undefined;
      if (role?.u?._id === this.uid) {
        this.events.accessChanged?.(scope);
      } else if (scope && scope === this.rid) {
        this.events.accessChanged?.(scope, true);
      }
    }
    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/uiInteraction"
    ) {
      this.events.interaction?.(fields.args?.[0]);
    }
    if (
      f.collection === "stream-apps" &&
      fields?.eventName === "apps" &&
      Array.isArray(fields.args?.[0]) &&
      fields.args[0][0] === "actions/changed"
    ) {
      this.events.appsChanged?.();
    }
    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/video-conference"
    ) {
      const event = decodeRing(fields.args?.[0]);
      if (event) {
        this.events.ring?.(event);
      }
    }
    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/media-signal"
    ) {
      const payload = fields.args?.[0];
      if (payload && typeof payload === "object") {
        this.events.mediaSignal?.(payload);
      }
    }
    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/notification"
    ) {
      const incoming = decodeNotification(fields.args?.[0]);
      if (incoming) {
        this.events.notification?.(incoming);
      }
    }
    if (f.collection === "stream-notify-logged" && fields?.eventName === "updateAvatar") {
      const payload = fields.args?.[0] as { username?: unknown; rid?: unknown } | undefined;
      if (typeof payload?.username === "string" && payload.username) {
        this.events.avatarUpdated?.(payload.username);
      }
      if (typeof payload?.rid === "string" && payload.rid) {
        this.events.roomAvatarUpdated?.(payload.rid);
      }
    }
    if (f.collection === "stream-notify-logged" && fields?.eventName === "user-status") {
      const change = decodeLoggedUserStatus(fields.args?.[0]);
      if (change) {
        this.events.peerPresence?.(change);
      }
    }
    if (f.collection === "stream-room-messages" && fields?.eventName === this.rid) {
      const message = fields.args?.[0] as WireMessage | undefined;
      if (message?._id && message.rid === this.rid) {
        // Rocket.Chat 9.1 emits au for an invitation and uj for a direct join.
        if (this.keyRequestSub && (message.t === "au" || message.t === "uj")) {
          this.events.roomKeyRequested?.(this.rid);
        }
        const decoded = decodeMessage(message);
        if (decoded.tmid) {
          this.events.threadMessage?.(decoded);
        }
        if (!decoded.tmid || message.tshow) {
          this.events.message(decoded);
        }
      }
    }
  }

  private disconnect() {
    for (const finish of this.searchRequests.values()) {
      finish();
    }
    clearTimeout(this.watchdog);
    clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = undefined;
    this.sessionId = "";
    this.authenticated = false;
    this.roomSub = "";
    this.keyRequestSub = "";
    this.activitySub = "";
    this.deleteSub = "";
    this.bulkDeleteSub = "";
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
    }
  }

  reconnect() {
    if (this.stopped || !this.token) {
      return;
    }
    clearTimeout(this.timer);
    this.disconnect();
    this.stopped = false;
    this.attempt = 0;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.disconnect();
    this.token = "";
  }
}
