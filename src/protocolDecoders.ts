import { messageFiles, messageImages, type WireAttachment } from "./images";
import type { ErrorKey, Notice } from "./language";
import { decodeReactions } from "./reactions";
import {
  maxAvatarSize,
  presenceCodes,
  presences,
  type Badge,
  type Identity,
  type IncomingNotification,
  type JoinState,
  type Message,
  type MessageAction,
  type MessageDeletion,
  type MessageQuote,
  type MessageRichAttachment,
  type MessageUrlPreview,
  type RegistrationField,
  type Room,
  type ServerRoom,
  type Stamp,
  type Subscription,
  type VerificationMethod,
  type WireMessage,
} from "./protocolTypes";

export async function avatarData(image: Blob) {
  const type = image.type.toLowerCase().split(";")[0];

  if (!/^image\/(png|jpeg|gif|webp)$/.test(type) || !image.size || image.size > maxAvatarSize) {
    throw new RequestError(0, "error.avatarFile");
  }

  return (
    "data:" + type + ";base64," + Buffer.from(await image.arrayBuffer()).toString("base64")
  );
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

export function timestamp(value: Stamp) {
  const date = typeof value === "object" ? value?.$date : value;

  return (typeof date === "string" ? Date.parse(date) : date) || 0;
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

function shouldReplaceMessage(prior: Message, incoming: Message): boolean {
  // A cached removal is final even if an old page or send acknowledgement arrives later.
  if (
    prior.systemType === "rm" &&
    (incoming.systemType !== "rm" || (prior.removedBy && !incoming.removedBy))
  ) {
    return false;
  }

  const incomingEncryptedStub =
    incoming.placeholder === "message.encrypted" && !incoming.decrypted;
  if (prior.decrypted && incomingEncryptedStub && incoming.updated <= prior.updated) {
    return false;
  }

  return (
    incoming.updated > prior.updated ||
    (incoming.updated === prior.updated && (incoming.decrypted || !prior.decrypted))
  );
}

// HTTP history, send acknowledgements and DDP echoes can arrive in any order.
export function mergeMessages(current: Message[], incoming: Message[], rid: string) {
  if (!incoming.length) {
    return current;
  }

  // Dominant live DDP path: single message append or recent-tail update.
  if (incoming.length === 1) {
    const m = incoming[0];
    if (m.rid !== rid || !m.id) {
      return current;
    }

    const len = current.length;
    if (len === 0) {
      return [m];
    }

    let existingIdx = -1;

    for (let i = len - 1; i >= 0; i--) {
      if (current[i].id === m.id) {
        existingIdx = i;
        break;
      }
    }

    if (existingIdx >= 0) {
      const prior = current[existingIdx];
      if (!shouldReplaceMessage(prior, m)) {
        return current;
      }

      const next = current.slice();
      next[existingIdx] = m;

      if (m.time !== prior.time) {
        next.sort((a, b) => a.time - b.time);
      }

      return next;
    }

    if (m.time >= current[len - 1].time) {
      return [...current, m];
    }

    const next = current.slice();
    let lo = 0;
    let hi = len;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (next[mid].time <= m.time) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    next.splice(lo, 0, m);
    return next;
  }

  const byID = new Map<string, Message>();

  for (let i = 0; i < current.length; i++) {
    byID.set(current[i].id, current[i]);
  }

  let changed = false;

  for (let i = 0; i < incoming.length; i++) {
    const m = incoming[i];
    if (m.rid !== rid || !m.id) {
      continue;
    }

    const prior = byID.get(m.id);

    if (!prior) {
      byID.set(m.id, m);
      changed = true;
      continue;
    }

    if (shouldReplaceMessage(prior, m)) {
      byID.set(m.id, m);
      changed = true;
    }
  }

  if (!changed) {
    return current;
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

export function errorKey(status: number, code?: string): ErrorKey {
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

export function retryDelay(headers: Headers) {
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
