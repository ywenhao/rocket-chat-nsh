import { authorizedCallback, parseAuthorization, type Authorization } from "./authorization";
import { nativeHttpFetch, workspaceUsesNativeNetwork } from "./certificates";
import type { WorkspaceE2E } from "./e2e";
import { maxDownloadBytes } from "./export";
import { parseFeatures, previewDefaults } from "./features";
import { imageURL, readBinary, readImage, validUploadName } from "./images";
import { ManagementApi } from "./management";
import type { WorkspacePermissions } from "./permissions";
import {
  decodeMessage,
  errorKey,
  joinState,
  locationText,
  mergeMessages,
  RequestError,
  retryDelay,
  roomIndex,
  shortNameTarget,
  timestamp,
  workspaceURL,
  WorkspaceDestination,
} from "./protocolDecoders";
import {
  accountSettings,
  displaySettings,
  maxAvatarSize,
  mediaSettings,
  messageBoolSettings,
  messageNumberSettings,
  presences,
  type AccountPolicy,
  type Identity,
  type JoinState,
  type Message,
  type OAuthProvider,
  type OutlookConfig,
  type Presence,
  type Profile,
  type ResponseBody,
  type ServerRoom,
  type Subscription,
  type Verification,
  type VerificationMethod,
  type WireMessage,
} from "./protocolTypes";
import { loginPayload, passwordPayload, type ExternalLogin } from "./sso";
import {
  fileValidator,
  largeDownload,
  largeNativeDownload,
  uploadStream,
  type Progress,
} from "./transfers";
import { evaluateServerCompatibility } from "./updater";

const multipartEncoder = new TextEncoder();

async function encodeMultipartFormData(form: FormData) {
  const boundary = "nsh-" + crypto.randomUUID();
  const entries: [string, string | File][] = [];
  form.forEach((value, key) => {
    entries.push([key, value]);
  });

  const parts: Uint8Array[] = [];
  let total = 0;
  const pushBytes = (chunk: Uint8Array) => {
    parts.push(chunk);
    total += chunk.byteLength;
    if (total > 24 * 1024 * 1024) {
      throw new RequestError(0, "error.downloadSize");
    }
  };

  for (const [key, value] of entries) {
    const cleanKey = key.replace(/"/g, "%22").replace(/[\r\n]/g, "");

    if (value instanceof File) {
      const cleanName = value.name.replace(/"/g, "%22").replace(/[\r\n]/g, "");
      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(value.type)
        ? value.type
        : "application/octet-stream";
      pushBytes(
        multipartEncoder.encode(
          "--" +
            boundary +
            '\r\nContent-Disposition: form-data; name="' +
            cleanKey +
            '"; filename="' +
            cleanName +
            '"\r\nContent-Type: ' +
            mime +
            "\r\n\r\n",
        ),
      );
      pushBytes(await value.bytes());
      pushBytes(multipartEncoder.encode("\r\n"));
    } else {
      pushBytes(
        multipartEncoder.encode(
          "--" +
            boundary +
            '\r\nContent-Disposition: form-data; name="' +
            cleanKey +
            '"\r\n\r\n' +
            String(value) +
            "\r\n",
        ),
      );
    }
  }

  pushBytes(multipartEncoder.encode("--" + boundary + "--\r\n"));

  const merged = new Uint8Array(total);
  let offset = 0;

  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }

  return {
    contentType: "multipart/form-data; boundary=" + boundary,
    bodyBase64: Buffer.from(merged.buffer, merged.byteOffset, merged.byteLength).toString(
      "base64",
    ),
  };
}

function buildResponseHeaders(
  headers: Record<string, string>,
  rawHeaders?: [string, string][],
) {
  const out = new Headers();

  if (Array.isArray(rawHeaders) && rawHeaders.length) {
    for (const [k, v] of rawHeaders) {
      try {
        out.append(k, v);
      } catch {
        /* Ignore invalid header pairs. */
      }
    }

    return out;
  }

  return new Headers(headers);
}

export class ClientBase {
  protected token = "";
  protected uid = "";
  protected abort = new AbortController();
  protected grants = new AbortController();

  protected workspaceScope() {
    return this.uid ? this.base + "|" + this.uid : this.base;
  }

  protected async nativeFetchResponse(
    url: string,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      bodyBase64?: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {},
  ): Promise<Response> {
    const nativeRes = await nativeHttpFetch(url, {
      ...options,
      responseBase64: true,
      workspaceKey: this.workspaceScope(),
    });

    const bytes = nativeRes.body ? Buffer.from(nativeRes.body, "base64") : new Uint8Array(0);
    const nullBody =
      nativeRes.status === 204 || nativeRes.status === 205 || nativeRes.status === 304;
    return new Response(nullBody ? null : bytes, {
      status: nativeRes.status,
      headers: buildResponseHeaders(nativeRes.headers, nativeRes.rawHeaders),
    });
  }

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

  credentials() {
    return this.token && this.uid
      ? { base: this.base, uid: this.uid, token: this.token }
      : null;
  }

  protected authHeaders(): Record<string, string> {
    return this.token ? { "X-Auth-Token": this.token, "X-User-Id": this.uid } : {};
  }

  // Rocket.Chat's /avatar/ and /file-upload/ Express routes verify rc_uid/rc_token
  // cookies when FileUpload_ProtectFiles is enabled. Only send on same-origin
  // requests with redirect: "error".
  protected mediaHeaders(): Record<string, string> {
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

  protected async request<T>(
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

    const workspaceScope = this.workspaceScope();
    const useNative = workspaceUsesNativeNetwork(this.base, workspaceScope);
    const upload = data instanceof FormData;
    const part = upload && progress ? data.get("file") : null;
    // One-chunk files only have start/finish transitions. Preserve native
    // FormData encoding (including the original filename) on that path.
    if (part instanceof File && (part.size <= 65536 || useNative)) {
      progress?.(0);
    }

    const stream =
      !useNative && part instanceof File && part.size > 65536 && progress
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
      const method = methodOverride ?? (data ? "POST" : "GET");

      if (useNative) {
        let nativeBody: string | undefined;
        let bodyBase64 = false;

        if (upload) {
          const encoded = await encodeMultipartFormData(data);
          headers["Content-Type"] = encoded.contentType;
          nativeBody = encoded.bodyBase64;
          bodyBase64 = true;
        } else if (data) {
          nativeBody = JSON.stringify(data);
        }

        const nativeRes = await nativeHttpFetch(this.base + "/api/" + path, {
          method,
          headers,
          body: nativeBody,
          bodyBase64,
          signal: reqSignal,
          timeoutMs,
          workspaceKey: workspaceScope,
        });

        if (upload && progress) {
          progress(99);
        }

        status = nativeRes.status;
        ok = status >= 200 && status < 300;
        responseHeaders = buildResponseHeaders(nativeRes.headers, nativeRes.rawHeaders);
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

      if (code === "totp-required" || code === "totp-invalid" || code === "invalid-totp") {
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

  async probe(input: string, scope?: string) {
    const url = this.base + "/api/info";
    let response: Response;
    const fallback = shortNameTarget(input);
    const probeScope = scope || this.workspaceScope();

    try {
      // No authentication headers, cookies or automatic redirects on discovery.
      const probeSignal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]);

      if (workspaceUsesNativeNetwork(this.base, probeScope)) {
        const nativeRes = await nativeHttpFetch(url, {
          method: "GET",
          signal: probeSignal,
          timeoutMs: 15000,
          workspaceKey: probeScope,
        });

        response = new Response(nativeRes.body, {
          status: nativeRes.status,
          headers: buildResponseHeaders(nativeRes.headers, nativeRes.rawHeaders),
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
    const resumeUid = login.kind === "resume" ? login.uid : undefined;
    const resumeScope = resumeUid ? this.base + "|" + resumeUid : undefined;
    await this.probe(this.base, resumeScope);
    return this.signIn(loginPayload(login, code), resumeUid);
  }

  async loginWithLink(token: string) {
    await this.probe(this.base);
    return this.signIn({ loginToken: token });
  }

  protected async signIn(payload: object, expected?: string) {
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
    const reqSignal = AbortSignal.any([this.abort.signal, cancel, AbortSignal.timeout(15000)]);
    let status = 0;
    let redirectLocation = "";

    try {
      if (workspaceUsesNativeNetwork(endpoint, this.workspaceScope())) {
        const nativeRes = await nativeHttpFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          signal: reqSignal,
          timeoutMs: 15000,
          workspaceKey: this.workspaceScope(),
        });

        status = nativeRes.status;
        redirectLocation = new Headers(nativeRes.headers).get("location") ?? "";
      } else {
        const response = await fetch(endpoint, {
          method: "POST",
          redirect: "manual",
          credentials: "omit",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          signal: reqSignal,
        });

        status = response.status;
        redirectLocation = response.headers.get("location") ?? "";
      }
    } catch {
      throw new RequestError(0, "error.network");
    }

    const location = status === 302 && authorizedCallback(checked, redirectLocation);
    if (
      !location ||
      location.includes(encodeURIComponent(this.token)) ||
      cancel.aborted ||
      this.abort.signal.aborted
    ) {
      throw new RequestError(status, "error.invalidResponse");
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
    const byId = new Map<string, unknown>();

    for (let i = 0; i < settings.length; i++) {
      const item = settings[i];
      if (!byId.has(item._id)) {
        byId.set(item._id, item.value);
      }
    }

    const result: AccountPolicy = {};
    if (byId.has(previewDefaults)) {
      result.featureDefaults = parseFeatures(byId.get(previewDefaults));
    }

    const brand = byId.get("theme-color-primary-color");
    if (typeof brand === "string" && /^#[0-9a-f]{6}$/i.test(brand)) {
      result.brandColor = brand;
    }

    for (const id of ["Assets_favicon_32", "Assets_favicon_192"]) {
      const asset = byId.get(id) as { url?: unknown; defaultUrl?: unknown } | undefined;
      const url = asset?.url || asset?.defaultUrl;

      if (typeof url === "string" && url) {
        result.brandIcon = url;
        break;
      }
    }

    const siteName = byId.get("Site_Name");
    if (typeof siteName === "string" && siteName.trim()) {
      result.Site_Name = siteName.trim();
    }

    for (const key of accountSettings) {
      const value = byId.get("Accounts_" + key);
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }

    for (const key of Object.keys(displaySettings) as (keyof typeof displaySettings)[]) {
      const value = byId.get(displaySettings[key]);
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }

    for (const key of messageBoolSettings) {
      const value = byId.get(key);
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }

    for (const key of mediaSettings) {
      const value = byId.get(key);
      if (typeof value === "string") {
        result[key] = value;
      }
    }

    for (const key of messageNumberSettings) {
      const value = byId.get(key);
      if (typeof value === "number" && Number.isFinite(value)) {
        result[key] = value;
      }
    }

    const iceServers = byId.get("VoIP_TeamCollab_Ice_Servers");
    if (typeof iceServers === "string" && iceServers.trim()) {
      result.VoIP_TeamCollab_Ice_Servers = iceServers.trim();
    }

    const confWindow = byId.get("VideoConf_Conference_Window_Enabled");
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
    const grants = new Map<string, string[]>();

    for (let i = 0; i < update.length; i++) {
      const entry = update[i];
      if (Array.isArray(entry.roles)) {
        grants.set(entry._id, entry.roles);
      }
    }

    return {
      grants,
      mail: grants.get("mail-messages") ?? [],
      pdf: grants.get("export-messages-as-pdf") ?? [],
      edit: grants.get("edit-message"),
      delete: grants.get("delete-message"),
      deleteOwn: grants.get("delete-own-message"),
      forceDelete: grants.get("force-delete-message"),
      bypassTimeLimit: grants.get("bypass-time-limit-edit-and-delete"),
      pin: grants.get("pin-message"),
      postReadonly: grants.get("post-readonly"),
      cleanHistory: grants.get("clean-channel-history"),
    };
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
    const url = this.base + "/avatar/" + username + "?" + params.toString();
    const reqSignal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]);
    const response = workspaceUsesNativeNetwork(url, this.workspaceScope())
      ? await this.nativeFetchResponse(url, {
          headers: this.mediaHeaders(),
          signal: reqSignal,
          timeoutMs: 15000,
        })
      : await fetch(url, {
          headers: this.mediaHeaders(),
          redirect: "error",
          signal: reqSignal,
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
    const url = this.base + "/avatar/room/" + roomId + "?" + params.toString();
    const reqSignal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]);
    const response = workspaceUsesNativeNetwork(url, this.workspaceScope())
      ? await this.nativeFetchResponse(url, {
          headers: this.mediaHeaders(),
          signal: reqSignal,
          timeoutMs: 15000,
        })
      : await fetch(url, {
          headers: this.mediaHeaders(),
          redirect: "error",
          signal: reqSignal,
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

  private async attachmentResponse(
    initial: string,
    cancel: AbortSignal,
    destination?: (url: string) => void,
    method: "GET" | "HEAD" = "GET",
  ) {
    // The first URL was reconstructed from our own /file-upload/ route. A signed
    // object-storage URL is a separate, unauthenticated request, even on the same host.
    let target = initial;
    let renewed = false;

    for (let hop = 0; hop < 6; hop++) {
      const original = target === initial;
      const response = workspaceUsesNativeNetwork(target, this.workspaceScope())
        ? await this.nativeFetchResponse(target, {
            method,
            headers: original ? this.mediaHeaders() : {},
            signal: cancel,
            timeoutMs: 60000,
          })
        : await fetch(target, {
            method,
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

    const reqSignal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]);
    const response = workspaceUsesNativeNetwork(url.href, this.workspaceScope())
      ? await this.nativeFetchResponse(url.href, {
          signal: reqSignal,
          timeoutMs: 8000,
        })
      : await fetch(url.href, {
          redirect: "error",
          credentials: "omit",
          signal: reqSignal,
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
    const useNative = workspaceUsesNativeNetwork(url, this.workspaceScope());
    const probeMethod: "HEAD" | "GET" =
      useNative || (expected !== undefined && expected > maxDownloadBytes) ? "HEAD" : "GET";
    let target = url;
    let response: Response;

    try {
      response = await this.attachmentResponse(
        url,
        AbortSignal.any([cancel, AbortSignal.timeout(60000)]),
        (value) => {
          target = value;
        },
        probeMethod,
      );

      if (probeMethod === "HEAD" && (response.status === 405 || response.status === 501)) {
        await response.body?.cancel();

        if (!useNative) {
          target = url;
          response = await this.attachmentResponse(
            url,
            AbortSignal.any([cancel, AbortSignal.timeout(60000)]),
            (value) => {
              target = value;
            },
            "GET",
          );
        }
      }
    } catch (error) {
      if (error instanceof RequestError) {
        throw error;
      }

      throw new RequestError(0, "error.network");
    }

    const headFallbackToNative =
      probeMethod === "HEAD" &&
      useNative &&
      (response.status === 405 || response.status === 501);

    if (!response.ok && !headFallbackToNative) {
      await response.body?.cancel();
      throw new RequestError(
        response.status,
        response.status === 403 ? "error.forbidden" : "error.http",
      );
    }

    const size = Number(response.headers.get("content-length")) || expected || 0;
    const targetUsesNative = workspaceUsesNativeNetwork(target, this.workspaceScope());

    // Stream directly to disk via rc-native whenever native TLS/proxy is active
    // (avoids NSH's 8 MiB stdout line limit and enables >8 MiB enterprise downloads).
    if (targetUsesNative) {
      await response.body?.cancel();
      return largeNativeDownload({
        account: this.base + "|" + this.uid,
        source: url,
        target,
        headers: target === url ? this.mediaHeaders() : {},
        destination: path,
        size,
        validator: headFallbackToNative ? "" : fileValidator(response.headers),
        signal: cancel,
        progress,
        workspaceKey: this.workspaceScope(),
      });
    }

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

    if (probeMethod === "HEAD") {
      await response.body?.cancel();
      response = await this.attachmentResponse(
        target,
        AbortSignal.any([cancel, AbortSignal.timeout(60000)]),
        undefined,
        "GET",
      );

      if (!response.ok) {
        await response.body?.cancel();
        throw new RequestError(
          response.status,
          response.status === 403 ? "error.forbidden" : "error.http",
        );
      }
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

  async rooms(onRestricted?: (status: Map<string, JoinState>) => void, signal?: AbortSignal) {
    const [rooms, subs] = await Promise.all([
      this.request<{ update?: ServerRoom[] }>(
        "v1/rooms.get",
        undefined,
        undefined,
        undefined,
        undefined,
        signal,
      ),

      this.request<{ update?: Subscription[] }>(
        "v1/subscriptions.get",
        undefined,
        undefined,
        undefined,
        undefined,
        signal,
      ),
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
    signal?: AbortSignal,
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
    }>(
      "v1/rooms.history?" + params.toString(),
      undefined,
      undefined,
      undefined,
      (headers) => {
        const serverTime = Date.parse(headers.get("date") ?? "");
        // Use the server clock even for rooms whose latest page is empty. Subtract the
        // round trip so the checkpoint cannot run past the start of the history request.
        if (Number.isFinite(serverTime)) {
          checkpoint = Math.max(0, serverTime - Math.max(0, Date.now() - started));
        }
      },

      signal,
    );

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
      const older = await this.history(rid, previous, false, signal);

      return { ...older, messages: mergeMessages(older.messages, messages, rid) };
    }

    return {
      messages,
      previous: cursor === String(previous) ? "" : cursor,
      checkpoint,
    };
  }

  async changes(roomId: string, since: number, isCurrent = () => true, signal?: AbortSignal) {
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
        undefined,
        undefined,
        undefined,
        undefined,
        signal,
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
    const decoded = (updated: WireMessage[], deleted: SyncPage["deleted"]) => {
      const main: Message[] = [];
      const replies: Message[] = [];

      for (let i = 0; i < updated.length; i++) {
        const raw = updated[i];
        const msg = decodeMessage(raw);
        if (!raw.tmid || raw.tshow) {
          main.push(msg);
        }

        if (raw.tmid) {
          replies.push(msg);
        }
      }

      return {
        updated: main,
        replies,
        deleted: [...new Set(deleted.map((m) => m._id))],
      };
    };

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
      if (options.signal?.aborted) {
        throw new RequestError(0, "error.network");
      }

      if (options.valid && !options.valid()) {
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
}
