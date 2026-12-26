import type { AppButton, ComponentLink } from "./appActions";
import { ClientRooms } from "./clientRooms";
import type { EncryptedContent } from "./e2e";
import type { SiteOption } from "./features";
import type { SiteVersion } from "./lifecycle";
import { LiveConnection } from "./liveConnection";
import { safeSetting } from "./managementTypes";
import { decodeMessage, registrationFields, RequestError, timestamp } from "./protocolDecoders";
import type {
  AdminRoomItem,
  AdminSettingItem,
  AdminStatsSummary,
  AdminUserItem,
  CallFilter,
  CallRecord,
  ChatEvents,
  LivechatInquiry,
  PersonalAccessToken,
  PublicWorkspaceMeta,
  SessionDevice,
  Stamp,
  Verification,
  VideoConferenceCallConfig,
  VideoConferenceCapabilities,
  VideoConferenceItem,
  VideoConferenceJoinResult,
  VideoConferenceProvider,
  VideoConferenceStartResult,
  WireMessage,
} from "./protocolTypes";

export class Client extends ClientRooms {
  static fromSession(base: string, uid: string, token: string) {
    const client = new Client(base);
    client.uid = uid;
    client.token = token;
    return client;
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

  async queuedInquiries(offset = 0, count = 25): Promise<LivechatInquiry[]> {
    const params = new URLSearchParams({ count: String(count), offset: String(offset) });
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
    }>("v1/livechat/inquiries.queuedForUser?" + params.toString());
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
    const raw = query.trim();
    const q = raw.toLowerCase();
    const params = new URLSearchParams({
      count: String(count),
      offset: String(offset),
    });

    if (raw) {
      params.set("searchTerm", raw);
    }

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
    const raw = filter.trim();
    const q = raw.toLowerCase();
    const params = new URLSearchParams({
      count: String(count),
      offset: String(offset),
    });

    if (raw) {
      const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      params.set("query", JSON.stringify({ _id: { $regex: escaped, $options: "i" } }));
    }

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
