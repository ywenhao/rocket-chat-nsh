import type { AccountPolicy, Identity, Message, Room } from "./protocol";

export interface WorkspacePermissions {
  grants?: ReadonlyMap<string, readonly string[]>;
  mail: string[];
  pdf: string[];
  edit?: string[];
  delete?: string[];
  deleteOwn?: string[];
  forceDelete?: string[];
  bypassTimeLimit?: string[];
  pin?: string[];
  postReadonly?: string[];
  cleanHistory?: string[];
}

function hasRoomRole(me: Identity, room: Room, allowed?: readonly string[]) {
  if (!allowed?.length) {
    return false;
  }

  const roles = new Set([...(me.roles ?? []), ...(room.roles ?? [])]);
  return allowed.some((role) => roles.has(role));
}

function withinTimeLimit(messageTime: number, minutes: number | undefined, now: number) {
  if (!minutes || minutes <= 0) {
    return true;
  }

  // Rocket.Chat 9.1 rounds elapsed minutes for deletion and truncates for editing.
  return messageTime > 0 && Math.round((now - messageTime) / 60_000) <= minutes;
}

function isSystemMessage(message: Message): boolean {
  return Boolean(message.systemType && message.systemType !== "e2e");
}

export function canPostInRoom(
  me: Identity,
  room: Room | undefined,
  perms?: WorkspacePermissions,
  e2eReady = false,
) {
  if (!room || (room.encrypted && !e2eReady)) {
    return false;
  }

  if (!room.readonly) {
    return true;
  }

  return hasRoomRole(me, room, perms?.postReadonly);
}

export function canEditMessage(
  me: Identity,
  room: Room | undefined,
  message: Message,
  policy: AccountPolicy,
  perms?: WorkspacePermissions,
  now = Date.now(),
) {
  if (
    !room ||
    room.encrypted ||
    message.placeholder ||
    isSystemMessage(message) ||
    message.attachment !== undefined
  ) {
    return false;
  }

  if (!canPostInRoom(me, room, perms)) {
    return false;
  }

  const mine = message.uid === me.id;

  if (room.federated && !mine) {
    return false;
  }

  if ((!mine || policy.Message_AllowEditing === false) && !hasRoomRole(me, room, perms?.edit)) {
    return false;
  }

  const minutes = policy.Message_AllowEditing_BlockEditInMinutes;

  return (
    !minutes ||
    minutes <= 0 ||
    hasRoomRole(me, room, perms?.bypassTimeLimit) ||
    (message.time > 0 && now - message.time < minutes * 60_000)
  );
}

export function canDeleteMessage(
  me: Identity,
  room: Room | undefined,
  message: Message,
  policy: AccountPolicy,
  perms?: WorkspacePermissions,
  now = Date.now(),
  e2eReady = false,
) {
  if (!room || (room.encrypted && !e2eReady) || isSystemMessage(message)) {
    return false;
  }

  if (room.livechat || (room.federated && message.uid !== me.id)) {
    return false;
  }

  const force = hasRoomRole(me, room, perms?.forceDelete);

  if (force) {
    return true;
  }

  if (policy.Message_AllowDeleting === false) {
    return false;
  }

  if (!canPostInRoom(me, room, perms, e2eReady)) {
    return false;
  }

  const mine = message.uid === me.id;
  const canDeleteAny = hasRoomRole(me, room, perms?.delete);
  const canDeleteOwn =
    perms?.deleteOwn !== undefined ? hasRoomRole(me, room, perms.deleteOwn) : true;
  if (!canDeleteAny && !(mine && canDeleteOwn)) {
    return false;
  }

  if (!hasRoomRole(me, room, perms?.bypassTimeLimit)) {
    if (
      !withinTimeLimit(message.time, policy.Message_AllowDeleting_BlockDeleteInMinutes, now)
    ) {
      return false;
    }
  }

  return true;
}

export function canPinMessage(
  me: Identity,
  room: Room | undefined,
  message: Message,
  policy: AccountPolicy,
  perms?: WorkspacePermissions,
  e2eReady = false,
) {
  if (
    !room ||
    (room.encrypted && !e2eReady) ||
    message.placeholder ||
    isSystemMessage(message)
  ) {
    return false;
  }

  if (policy.Message_AllowPinning === false) {
    return false;
  }

  return hasRoomRole(me, room, perms?.pin);
}

export function canStarMessage(
  room: Room | undefined,
  message: Message,
  policy: AccountPolicy,
  e2eReady = false,
) {
  if (
    !room ||
    (room.encrypted && !e2eReady) ||
    message.placeholder ||
    isSystemMessage(message)
  ) {
    return false;
  }

  return policy.Message_AllowStarring !== false;
}

export function canPruneMessages(
  me: Identity,
  room: Room | undefined,
  perms?: WorkspacePermissions,
) {
  if (!room || room.encrypted) {
    return false;
  }

  if (perms?.cleanHistory) {
    return hasRoomRole(me, room, perms.cleanHistory);
  }

  if (room.section === "direct") {
    return !!me.roles?.includes("admin");
  }

  return !!(
    me.roles?.includes("admin") ||
    room.roles?.includes("owner") ||
    room.roles?.includes("moderator")
  );
}

export function copyableMessageText(message: Message, displayText: string): string {
  if (message.placeholder) {
    return "";
  }

  if (displayText.trim()) {
    return displayText;
  }

  if (message.text.trim()) {
    return message.text;
  }

  if (Array.isArray(message.attachments)) {
    for (const item of message.attachments) {
      if (typeof item?.description === "string" && item.description.trim()) {
        return item.description.trim();
      }

      if (typeof item?.title === "string" && item.title.trim()) {
        return item.title.trim();
      }

      if (typeof item?.text === "string" && item.text.trim()) {
        return item.text.trim();
      }
    }
  }

  if (message.attachment?.trim()) {
    return message.attachment.trim();
  }

  return "";
}
