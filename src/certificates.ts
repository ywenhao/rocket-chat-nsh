import { signal, Storage } from "nsh";
import { certificate as curlInspect, type CertificateInfo } from "./devices";
import { isNativeHelperAvailable, nativeRequest, onNativeEvent } from "./nativeBridge";

export type TrustMode = "ca" | "pin";

export interface SiteTrustEntry {
  id: string;
  origin: string;
  host: string;
  port: number;
  subject: string;
  issuer: string;
  serial?: string;
  validFrom: string;
  validUntil: string;
  validUntilTs?: number;
  fingerprint: string;
  pem: string;
  trustMode: TrustMode;
  addedAt: number;
}

export interface InspectedCertificate extends CertificateInfo {
  origin: string;
  port: number;
  serial?: string;
  validFromTs?: number;
  validUntilTs?: number;
  pem?: string;
  san?: string[];
  expired: boolean;
  notYetValid: boolean;
  revoked: boolean;
  verified: boolean;
  trustSource: "system" | "site" | "untrusted";
  error?: string;
}

export interface ClientIdentityConfig {
  label: string;
  certPem?: string;
  keyPem?: string;
  p12Base64?: string;
  p12Passphrase?: string;
}

export interface ProxyAuthConfig {
  url: string;
  username?: string;
  password?: string;
}

export interface WorkspaceNetworkConfig {
  clientIdentity?: ClientIdentityConfig;
  proxy?: ProxyAuthConfig;
}

const TRUST_KEY = "enterprise-tls-trust:v1";
const REVOKED_KEY = "enterprise-tls-revoked:v1";
const REVOKED_ORIGINS_KEY = "enterprise-tls-revoked-origins:v1";
const NETWORK_KEY = "enterprise-network-meta:v1";

export const trustedCertificates = signal<SiteTrustEntry[]>([]);
export const revokedFingerprints = signal<string[]>([]);
// Optional origin scope per revoked fingerprint (`"*"` or absent means global).
const revokedOrigins = new Map<string, Set<string>>();
// Keep sensitive client private keys, PKCS#12 passphrases and proxy passwords strictly in memory
// scoped by workspace origin/key so workspaces stay isolated and secrets never leak to logs.
const workspaceNetworkConfigs = new Map<string, WorkspaceNetworkConfig>();
export const networkConfigRevision = signal(0);

let restorePromise: Promise<void> | null = null;

export function normalizeSiteOrigin(
  raw: string,
): { origin: string; host: string; port: number } | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }

    if (parsed.username || parsed.password) {
      return null;
    }

    const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;

    return {
      origin: parsed.origin.toLowerCase(),
      host: parsed.hostname.toLowerCase(),
      port,
    };
  } catch {
    return null;
  }
}

export function normalizeFingerprint(fp: string) {
  return fp
    .trim()
    .replace(/[^0-9a-fA-F]/g, "")
    .toUpperCase();
}

export function formatFingerprint(fp: string) {
  const hex = normalizeFingerprint(fp);
  return hex.match(/../g)?.join(":") ?? fp.trim().toUpperCase();
}

function validTrustEntry(raw: unknown): raw is SiteTrustEntry {
  if (!raw || typeof raw !== "object") {
    return false;
  }

  const e = raw as Partial<SiteTrustEntry>;

  return (
    typeof e.id === "string" &&
    !!e.id &&
    typeof e.origin === "string" &&
    !!normalizeSiteOrigin(e.origin) &&
    typeof e.host === "string" &&
    !!e.host &&
    typeof e.fingerprint === "string" &&
    normalizeFingerprint(e.fingerprint).length === 64 &&
    typeof e.subject === "string" &&
    typeof e.issuer === "string" &&
    typeof e.validFrom === "string" &&
    typeof e.validUntil === "string" &&
    typeof e.pem === "string" &&
    (e.trustMode === "ca" || e.trustMode === "pin")
  );
}

export function restoreEnterpriseNetwork(): Promise<void> {
  if (restorePromise) {
    return restorePromise;
  }

  restorePromise = (async () => {
    try {
      const rawTrust = await Storage.getItem(TRUST_KEY);

      if (rawTrust) {
        const parsed = JSON.parse(rawTrust) as unknown[];
        if (Array.isArray(parsed)) {
          trustedCertificates.set(parsed.filter(validTrustEntry).slice(0, 128));
        }
      }
    } catch {
      /* Optional enterprise trust store. */
    }

    try {
      const rawRevoked = await Storage.getItem(REVOKED_KEY);

      if (rawRevoked) {
        const parsed = JSON.parse(rawRevoked) as unknown[];

        if (Array.isArray(parsed)) {
          revokedFingerprints.set(
            parsed
              .filter(
                (v): v is string =>
                  typeof v === "string" && normalizeFingerprint(v).length === 64,
              )
              .map(formatFingerprint)
              .slice(0, 256),
          );
        }
      }
    } catch {
      /* Optional revocation list. */
    }

    try {
      const rawRevokedOrigins = await Storage.getItem(REVOKED_ORIGINS_KEY);

      if (rawRevokedOrigins) {
        const parsed = JSON.parse(rawRevokedOrigins) as Record<string, unknown>;

        if (parsed && typeof parsed === "object") {
          for (const [fp, origins] of Object.entries(parsed)) {
            const norm = normalizeFingerprint(fp);
            if (norm.length !== 64 || !Array.isArray(origins)) {
              continue;
            }

            const valid = new Set<string>();

            for (const item of origins) {
              if (item === "*") {
                valid.add("*");
              } else if (typeof item === "string") {
                const site = normalizeSiteOrigin(item);
                if (site) {
                  valid.add(site.origin);
                }
              }
            }

            if (valid.size) {
              revokedOrigins.set(norm, valid);
            }
          }
        }
      }
    } catch {
      /* Optional revocation origin metadata. */
    }

    try {
      const rawNet = await Storage.getItem(NETWORK_KEY);

      if (rawNet) {
        const parsed = JSON.parse(rawNet) as Record<string, { proxyUrl?: string }>;

        if (parsed && typeof parsed === "object") {
          for (const [scope, entry] of Object.entries(parsed)) {
            if (typeof entry?.proxyUrl === "string" && validProxyUrl(entry.proxyUrl)) {
              const existing = workspaceNetworkConfigs.get(scope);

              if (!existing?.proxy) {
                workspaceNetworkConfigs.set(scope, {
                  ...existing,
                  proxy: { url: entry.proxyUrl },
                });
              }
            }
          }

          networkConfigRevision.update((n) => n + 1);
        }
      }
    } catch {
      /* Optional non-secret proxy URL metadata. */
    }
  })();
  return restorePromise;
}

async function persistTrustStore() {
  await Storage.setItem(TRUST_KEY, JSON.stringify(trustedCertificates()));
}

async function persistRevokedStore() {
  const originMap: Record<string, string[]> = {};

  for (const [fp, origins] of revokedOrigins) {
    if (origins.size) {
      originMap[fp] = [...origins];
    }
  }

  await Promise.all([
    Storage.setItem(REVOKED_KEY, JSON.stringify(revokedFingerprints())),
    Storage.setItem(REVOKED_ORIGINS_KEY, JSON.stringify(originMap)),
  ]);
}

async function persistProxyUrls() {
  const safeMeta: Record<string, { proxyUrl: string }> = {};

  for (const [scope, cfg] of workspaceNetworkConfigs) {
    if (cfg.proxy?.url && validProxyUrl(cfg.proxy.url)) {
      safeMeta[scope] = { proxyUrl: cfg.proxy.url };
    }
  }

  await Storage.setItem(NETWORK_KEY, JSON.stringify(safeMeta));
}

export function validProxyUrl(raw: string) {
  try {
    const parsed = new URL(raw.trim());

    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !!parsed.hostname &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function listTrustedCertificates(hostFilter = "") {
  const q = hostFilter.trim().toLowerCase();
  return trustedCertificates().filter(
    (entry) =>
      !q ||
      entry.host.toLowerCase().includes(q) ||
      entry.origin.toLowerCase().includes(q) ||
      entry.subject.toLowerCase().includes(q) ||
      entry.fingerprint.toLowerCase().includes(q),
  );
}

export async function trustSiteCertificate(
  info: InspectedCertificate,
  mode: TrustMode = "pin",
) {
  const site = normalizeSiteOrigin(info.origin);

  if (!site) {
    throw new Error("Invalid site origin");
  }

  if (info.expired) {
    throw new Error("Cannot trust expired certificate");
  }

  if (info.notYetValid) {
    throw new Error("Cannot trust certificate not yet valid");
  }

  if (info.revoked) {
    throw new Error("Cannot trust revoked certificate");
  }

  const fp = formatFingerprint(info.fingerprint);

  if (normalizeFingerprint(fp).length !== 64) {
    throw new Error("Invalid certificate fingerprint");
  }

  const entry: SiteTrustEntry = {
    id: crypto.randomUUID(),
    origin: site.origin,
    host: site.host,
    port: site.port,
    subject: info.subject,
    issuer: info.issuer,
    serial: info.serial,
    validFrom: info.validFrom,
    validUntil: info.validUntil,
    validUntilTs: info.validUntilTs,
    fingerprint: fp,
    pem: info.pem ?? "",
    trustMode: mode,
    addedAt: Date.now(),
  };

  trustedCertificates.update((list) => {
    const filtered = list.filter(
      (item) =>
        !(
          item.origin === entry.origin &&
          normalizeFingerprint(item.fingerprint) === normalizeFingerprint(fp)
        ),
    );

    return [entry, ...filtered].slice(0, 128);
  });

  await persistTrustStore();
  networkConfigRevision.update((n) => n + 1);
  return entry;
}

export async function removeTrustedCertificate(id: string) {
  const before = trustedCertificates().length;
  trustedCertificates.update((list) => list.filter((item) => item.id !== id));

  if (trustedCertificates().length !== before) {
    await persistTrustStore();
    networkConfigRevision.update((n) => n + 1);
    return true;
  }

  return false;
}

export async function markCertificateRevoked(fingerprint: string, origin?: string) {
  const fp = formatFingerprint(fingerprint);
  const norm = normalizeFingerprint(fp);

  if (norm.length !== 64) {
    throw new Error("Invalid certificate fingerprint");
  }

  const scopedOrigin = origin ? normalizeSiteOrigin(origin)?.origin : undefined;
  const set = revokedOrigins.get(norm) ?? new Set<string>();
  set.add(scopedOrigin ?? "*");
  revokedOrigins.set(norm, set);

  revokedFingerprints.update((list) =>
    list.includes(fp) ? list : [fp, ...list].slice(0, 256),
  );
  // Drop pinned trust for this fingerprint (scoped to the origin when provided).
  trustedCertificates.update((list) =>
    list.filter(
      (item) =>
        normalizeFingerprint(item.fingerprint) !== norm ||
        (scopedOrigin !== undefined && item.origin !== scopedOrigin),
    ),
  );

  await Promise.all([persistRevokedStore(), persistTrustStore()]);
  networkConfigRevision.update((n) => n + 1);
}

export async function clearRevokedCertificate(fingerprint: string, origin?: string) {
  const target = normalizeFingerprint(fingerprint);
  const scopedOrigin = origin ? normalizeSiteOrigin(origin)?.origin : undefined;

  if (scopedOrigin) {
    const set = revokedOrigins.get(target);
    if (set) {
      set.delete(scopedOrigin);
      set.delete("*");
      if (set.size === 0) {
        revokedOrigins.delete(target);
      }
    }

    if (!revokedOrigins.has(target)) {
      revokedFingerprints.update((list) =>
        list.filter((fp) => normalizeFingerprint(fp) !== target),
      );
    }
  } else {
    revokedOrigins.delete(target);
    revokedFingerprints.update((list) =>
      list.filter((fp) => normalizeFingerprint(fp) !== target),
    );
  }

  await persistRevokedStore();
  networkConfigRevision.update((n) => n + 1);
}

function revokedFingerprintsForOrigin(origin?: string): string[] {
  const list = revokedFingerprints();
  if (!list.length) {
    return list;
  }

  if (!origin) {
    return list;
  }

  return list.filter((fp) => {
    const scopes = revokedOrigins.get(normalizeFingerprint(fp));
    if (!scopes || !scopes.size || scopes.has("*")) {
      return true;
    }

    return scopes.has(origin);
  });
}

export function workspaceNetworkScope(base: string, workspaceKey?: string) {
  if (workspaceKey) {
    return workspaceKey;
  }

  return normalizeSiteOrigin(base)?.origin ?? base.trim().toLowerCase();
}

export function getWorkspaceNetworkConfig(
  base: string,
  workspaceKey?: string,
): WorkspaceNetworkConfig {
  const origin = normalizeSiteOrigin(base)?.origin;

  if (workspaceKey) {
    const primary = workspaceNetworkConfigs.get(workspaceKey);

    if (primary) {
      return {
        clientIdentity: primary.clientIdentity,
        proxy: primary.proxy,
      };
    }

    // Fall back to origin-level config (e.g. configured on SignInView before uid was known).
    const byOrigin = origin ? workspaceNetworkConfigs.get(origin) : undefined;
    return {
      clientIdentity: byOrigin?.clientIdentity,
      proxy: byOrigin?.proxy,
    };
  }

  const byOrigin = origin ? workspaceNetworkConfigs.get(origin) : undefined;

  return {
    clientIdentity: byOrigin?.clientIdentity,
    proxy: byOrigin?.proxy,
  };
}

export async function setWorkspaceClientIdentity(
  base: string,
  identity: ClientIdentityConfig | null,
  workspaceKey?: string,
) {
  const scope = workspaceNetworkScope(base, workspaceKey);
  const current = workspaceNetworkConfigs.get(scope) ?? {};

  if (!identity) {
    delete current.clientIdentity;
  } else {
    current.clientIdentity = { ...identity };
  }

  if (!current.clientIdentity && !current.proxy) {
    workspaceNetworkConfigs.delete(scope);
  } else {
    workspaceNetworkConfigs.set(scope, current);
  }

  networkConfigRevision.update((n) => n + 1);
}

export async function setWorkspaceProxy(
  base: string,
  proxy: ProxyAuthConfig | null,
  workspaceKey?: string,
) {
  const scope = workspaceNetworkScope(base, workspaceKey);
  const current = workspaceNetworkConfigs.get(scope) ?? {};

  if (!proxy || !proxy.url.trim()) {
    delete current.proxy;
  } else {
    if (!validProxyUrl(proxy.url)) {
      throw new Error("Invalid proxy URL");
    }

    current.proxy = {
      url: proxy.url.trim(),
      username: proxy.username?.trim() || undefined,
      password: proxy.password || undefined,
    };
  }

  if (!current.clientIdentity && !current.proxy) {
    workspaceNetworkConfigs.delete(scope);
  } else {
    workspaceNetworkConfigs.set(scope, current);
  }

  await persistProxyUrls().catch(() => {});
  networkConfigRevision.update((n) => n + 1);
}

export function clearWorkspaceNetworkConfig(base: string, workspaceKey?: string) {
  if (workspaceKey) {
    workspaceNetworkConfigs.delete(workspaceKey);
  }

  const origin = normalizeSiteOrigin(base)?.origin;

  if (origin && !workspaceKey) {
    workspaceNetworkConfigs.delete(origin);
  }

  void persistProxyUrls().catch(() => {});
  networkConfigRevision.update((n) => n + 1);
}

export function buildSiteTlsPayload(base: string, workspaceKey?: string) {
  const site = normalizeSiteOrigin(base);
  const workspaceOrigin = workspaceKey
    ? normalizeSiteOrigin(workspaceKey.split("|")[0])?.origin
    : site?.origin;
  const sameOriginAsWorkspace =
    !workspaceOrigin || !site?.origin || site.origin === workspaceOrigin;
  const entries = site
    ? trustedCertificates().filter((item) => item.origin === site.origin)
    : [];
  // Inherit workspace CA roots for related enterprise hosts (e.g. LiveKit),
  // but NEVER apply workspace leaf pins or mTLS client identity to another origin.
  const workspaceCaPems =
    !sameOriginAsWorkspace && workspaceOrigin
      ? trustedCertificates()
          .filter(
            (item) => item.origin === workspaceOrigin && item.trustMode === "ca" && item.pem,
          )
          .map((e) => e.pem)
      : [];
  const trustedPems = [
    ...new Set([
      ...entries.filter((e) => e.trustMode === "ca" && e.pem).map((e) => e.pem),
      ...workspaceCaPems,
    ]),
  ];
  const trustedFingerprints = entries
    .filter((e) => e.trustMode === "pin")
    .map((e) => e.fingerprint);
  const net = getWorkspaceNetworkConfig(base, workspaceKey);
  const clientIdentity = sameOriginAsWorkspace ? net.clientIdentity : undefined;

  return {
    trustedPems,
    trustedFingerprints,
    revokedFingerprints: revokedFingerprintsForOrigin(site?.origin),
    clientIdentity: clientIdentity
      ? {
          certPem: clientIdentity.certPem,
          keyPem: clientIdentity.keyPem,
          p12Base64: clientIdentity.p12Base64,
          p12Passphrase: clientIdentity.p12Passphrase,
        }
      : undefined,
    proxy: net.proxy
      ? {
          url: net.proxy.url,
          username: net.proxy.username,
          password: net.proxy.password,
        }
      : undefined,
  };
}

export function workspaceUsesNativeNetwork(base: string, workspaceKey?: string) {
  if (!isNativeHelperAvailable()) {
    return false;
  }

  const payload = buildSiteTlsPayload(base, workspaceKey);

  return (
    payload.trustedPems.length > 0 ||
    payload.trustedFingerprints.length > 0 ||
    payload.revokedFingerprints.length > 0 ||
    !!payload.clientIdentity ||
    !!payload.proxy
  );
}

export async function inspectSiteCertificate(
  base: string,
  signal?: AbortSignal,
  workspaceKey?: string,
): Promise<InspectedCertificate | null> {
  const site = normalizeSiteOrigin(base);

  if (!site) {
    throw new Error("Invalid site");
  }

  if (!site.origin.startsWith("https:")) {
    return null;
  }

  if (isNativeHelperAvailable()) {
    try {
      const result = await nativeRequest<Omit<InspectedCertificate, "origin">>(
        "tls-inspect",
        {
          url: site.origin + "/",
          tls: buildSiteTlsPayload(base, workspaceKey),
        },

        signal,
        15000,
      );

      return {
        ...result,
        origin: site.origin,
        fingerprint: formatFingerprint(result.fingerprint),
      };
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }

      const msg = error instanceof Error ? error.message : "";
      if (msg.includes("PROXY_AUTH_REQUIRED")) {
        throw error;
      }
      // Fall through to curl diagnostic only if the native helper is unavailable.
      if (isNativeHelperAvailable()) {
        throw error;
      }
    }
  }

  const fallback = await curlInspect(base, signal ?? new AbortController().signal);

  if (!fallback) {
    return null;
  }

  const fp = formatFingerprint(fallback.fingerprint);
  const revoked = revokedFingerprints().some(
    (r) => normalizeFingerprint(r) === normalizeFingerprint(fp),
  );

  return {
    ...fallback,
    origin: site.origin,
    port: site.port,
    fingerprint: fp,
    expired: false,
    notYetValid: false,
    revoked,
    verified: !revoked,
    trustSource: revoked ? "untrusted" : "system",
    error: revoked ? "Certificate revoked" : undefined,
  };
}

export async function nativeHttpFetch(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    bodyBase64?: boolean;
    responseBase64?: boolean;
    signal?: AbortSignal;
    timeoutMs?: number;
    workspaceKey?: string;
  },
) {
  const site = normalizeSiteOrigin(url);

  if (!site) {
    throw new Error("Invalid URL");
  }

  return nativeRequest<{
    status: number;
    headers: Record<string, string>;
    rawHeaders?: [string, string][];
    body: string;
    bodyBase64: boolean;
    peerFingerprint?: string;
  }>(
    "http-request",
    {
      url,
      method: options.method ?? "GET",
      headers: options.headers ?? {},
      body: options.body,
      bodyBase64: options.bodyBase64 ?? false,
      responseBase64: options.responseBase64 ?? false,
      timeoutMs: options.timeoutMs ?? 15000,
      tls: buildSiteTlsPayload(site.origin, options.workspaceKey),
    },

    options.signal,
    (options.timeoutMs ?? 15000) + 2000,
  );
}

export async function nativeHttpDownload(
  url: string,
  outputPath: string,
  options: {
    headers?: Record<string, string>;
    offset?: number;
    maxBytes?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
    workspaceKey?: string;
    onProgress?: (received: number, total?: number) => void;
  },
) {
  const site = normalizeSiteOrigin(url);

  if (!site) {
    throw new Error("Invalid URL");
  }

  const downloadId = "dl-" + crypto.randomUUID();
  const off = options.onProgress
    ? onNativeEvent((ev) => {
        if (ev.event === "http-download-progress" && ev.id === downloadId) {
          const received = typeof ev.received === "number" ? ev.received : 0;
          const total = typeof ev.total === "number" && ev.total > 0 ? ev.total : undefined;
          options.onProgress?.(received, total);
        }
      })
    : undefined;

  try {
    return await nativeRequest<{
      status: number;
      headers: Record<string, string>;
      rawHeaders?: [string, string][];
      bytesWritten: number;
      peerFingerprint?: string;
    }>(
      "http-download",
      {
        id: downloadId,
        url,
        outputPath,
        headers: options.headers ?? {},
        offset: options.offset ?? 0,
        maxBytes: options.maxBytes ?? 0,
        timeoutMs: options.timeoutMs ?? 3600000,
        tls: buildSiteTlsPayload(site.origin, options.workspaceKey),
      },

      options.signal,
      (options.timeoutMs ?? 3600000) + 5000,
    );
  } finally {
    off?.();
  }
}

/**
 * WebSocket-compatible wrapper backed by `rc-native` for workspaces with custom
 * site TLS trust, mTLS client certificates, or HTTP CONNECT proxy authentication.
 */

export class NativeEnterpriseWebSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;

  private readonly id = "ws-" + crypto.randomUUID();
  private readonly openAbort = new AbortController();
  private readonly off: () => void;
  private closed = false;
  private earlyMessages: string[] = [];
  private earlyClose: { code: number; reason: string } | null = null;

  constructor(
    url: string,
    base: string,
    workspaceKey?: string,
    headers: Record<string, string> = {},
  ) {
    this.off = onNativeEvent((ev) => {
      if (ev.event === "native-exit") {
        this.finishClose(1006, "Native helper exited", false);
        return;
      }

      if (ev.id !== this.id) {
        return;
      }

      if (ev.event === "ws-message" && typeof ev.text === "string") {
        if (this.readyState === 1) {
          this.onmessage?.({ data: ev.text });
        } else if (!this.closed) {
          this.earlyMessages.push(ev.text);
        }
      } else if (ev.event === "ws-close") {
        const code = typeof ev.code === "number" ? ev.code : 1006;
        const reason = typeof ev.reason === "string" ? ev.reason : "";
        if (this.readyState === 1) {
          this.finishClose(code, reason, true);
        } else if (!this.closed) {
          this.earlyClose = { code, reason };
        }
      }
    });

    void nativeRequest(
      "ws-open",
      {
        id: this.id,
        url,
        headers,
        tls: buildSiteTlsPayload(base, workspaceKey),
      },

      this.openAbort.signal,
      18000,
    ).then(
      () => {
        if (this.closed) {
          void nativeRequest("ws-close", { id: this.id }).catch(() => {});
          return;
        }

        this.readyState = 1;
        this.onopen?.();
        const buffered = this.earlyMessages.splice(0);

        for (const msg of buffered) {
          if (this.closed) {
            break;
          }

          this.onmessage?.({ data: msg });
        }

        if (this.earlyClose && !this.closed) {
          const { code, reason } = this.earlyClose;
          this.earlyClose = null;
          this.finishClose(code, reason, true);
        }
      },

      (err: unknown) => {
        if (this.closed) {
          return;
        }

        const message = err instanceof Error ? err.message : "WebSocket connection failed";
        this.onerror?.({ message });
        this.finishClose(1006, message, false);
      },
    );
  }

  send(text: string) {
    if (this.readyState !== 1 || this.closed) {
      return;
    }

    // rc-native processes ws-send FIFO on its stdin reader loop, so writes can be
    // pipelined without awaiting per-frame round-trips.
    void nativeRequest("ws-send", { id: this.id, text }).catch(() => {
      if (!this.closed) {
        this.finishClose(1006, "Send failed", true);
      }
    });
  }

  close() {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.readyState = 3;
    this.openAbort.abort();
    this.off();
    void nativeRequest("ws-close", { id: this.id }).catch(() => {});
  }

  private finishClose(code: number, reason: string, notifyNative: boolean) {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.readyState = 3;
    this.openAbort.abort();
    this.off();
    if (notifyNative) {
      void nativeRequest("ws-close", { id: this.id }).catch(() => {});
    }

    this.onclose?.({ code, reason });
  }
}

export function resetEnterpriseNetworkForTests() {
  trustedCertificates.set([]);
  revokedFingerprints.set([]);
  revokedOrigins.clear();
  workspaceNetworkConfigs.clear();
  restorePromise = null;
  networkConfigRevision.update((n) => n + 1);
}
