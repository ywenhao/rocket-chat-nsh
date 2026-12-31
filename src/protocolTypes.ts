import type { Attribute } from "./access";
import type { Control } from "./appActions";
import type { RingEvent } from "./desktopAlerts";
import type { EncryptedContent, SealedFile } from "./e2e";
import type { FeatureValue } from "./features";
import type { AttachmentFile, AttachmentImage, WireAttachment, WireFile } from "./images";
import type { ReactionMap } from "./reactions";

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

export interface MessageQuote {
  id: string;
  author: string;
  text: string;
  ts?: number;
}

export const presences = ["online", "away", "busy", "offline"] as const;

export type Presence = (typeof presences)[number];
export const presenceCodes: readonly Presence[] = ["offline", "online", "away", "busy"];

// The per-user DDP stream carries [username, numeric status, status text, ...].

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

export const accountSettings = [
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
export const displaySettings = {
  useRealName: "UI_Use_Real_Name",
  autoImageLoad: "Accounts_Default_User_Preferences_autoImageLoad",
  collapseMediaByDefault: "Accounts_Default_User_Preferences_collapseMediaByDefault",
} as const;
export const messageBoolSettings = [
  "Troubleshoot_Disable_Teams_Mention",
  "Message_AllowEditing",
  "Message_AllowDeleting",
  "Message_ShowDeletedStatus",
  "FileUpload_Enabled",
  "FileUpload_Enabled_Direct",
  "E2E_Enable_Encrypt_Files",
  "Message_AllowPinning",
  "Message_AllowStarring",
  "Message_Read_Receipt_Enabled",
  "Message_Read_Receipt_Store_Users",
  "Federation_Service_EDU_Process_Receipt",
] as const;
export const messageNumberSettings = [
  "FileUpload_MaxFileSize",
  "Message_AllowEditing_BlockEditInMinutes",
  "Message_AllowDeleting_BlockDeleteInMinutes",
] as const;
export const mediaSettings = [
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

export interface Verification {
  method: VerificationMethod;
  code: string;
}

export const maxAvatarSize = 8 * 1024 * 1024;

export interface ServerRoom {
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

export interface Subscription extends Partial<ServerRoom> {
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

export type JoinState = "pending" | "rejected";

export type Stamp = string | number | { $date: number };

export interface WireMessage {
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

export interface ResponseBody {
  success?: boolean;
  status?: string;
  errorType?: string;
  error?: string;
  details?: { method?: string };
}

export type Status = "connecting" | "connected" | "reconnecting" | "limited" | "expired";

export interface ChatEvents {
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

export interface MessageDeletion {
  rid: string;
  ids?: Set<string>;
  matches: (message: Message) => boolean;
  filesOnly: boolean;
  showDeletedStatus: boolean;
}

export interface MessageSearchProvider {
  global: boolean;
  pageSize: number;
}

export interface Frame {
  msg: string;
  session?: string;
  id?: string;
  result?: { id?: string };
  error?: unknown;
  subs?: string[];
  collection?: string;
  fields?: { eventName?: string; args?: unknown[] };
}
