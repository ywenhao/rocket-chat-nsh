import { ClientBase } from "./clientBase";
import type { RoomExport } from "./export";
import { parseFeatures, validOption, type ConfigId, type SiteOption } from "./features";
import { imageURL } from "./images";
import {
  decodeMessage,
  inviteLink,
  joinState,
  RequestError,
  timestamp,
} from "./protocolDecoders";
import {
  presences,
  type CannedResponseItem,
  type CustomEmojiItem,
  type CustomStatusItem,
  type DirectoryItem,
  type DirectoryRoom,
  type DiscussionItem,
  type InviteItem,
  type Message,
  type ModerationReportItem,
  type Presence,
  type ReadReceiptItem,
  type Room,
  type RoomFileItem,
  type RoomMember,
  type RoomRoleEntry,
  type ServerUserPreferences,
  type SlashCommandItem,
  type SpotlightResult,
  type Stamp,
  type Subscription,
  type UserProfileInfo,
  type Verification,
  type WireMessage,
} from "./protocolTypes";

export class ClientRooms extends ClientBase {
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

    const chunks: string[][] = [];

    for (let i = 0; i < unique.length; i += 50) {
      chunks.push(unique.slice(i, i + 50));
    }

    const fetchChunk = async (chunk: string[]) => {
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

      const list: { id: string; username?: string; status: Presence; statusText: string }[] =
        [];

      if (!Array.isArray(res.users)) {
        return list;
      }

      for (const u of res.users) {
        if (typeof u?._id !== "string" || !u._id) {
          continue;
        }

        list.push({
          id: u._id,
          username: typeof u.username === "string" ? u.username : undefined,
          status: presences.find((p) => p === u.status) ?? "offline",
          statusText: typeof u.statusText === "string" ? u.statusText : "",
        });
      }

      return list;
    };

    const out: { id: string; username?: string; status: Presence; statusText: string }[] = [];

    for (let i = 0; i < chunks.length; i += 4) {
      const results = await Promise.all(chunks.slice(i, i + 4).map(fetchChunk));
      for (const part of results) {
        out.push(...part);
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
}
