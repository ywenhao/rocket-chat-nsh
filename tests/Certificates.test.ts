import { expect, test } from "nsh/test";
import {
  buildSiteTlsPayload,
  clearRevokedCertificate,
  clearWorkspaceNetworkConfig,
  formatFingerprint,
  getWorkspaceNetworkConfig,
  inspectSiteCertificate,
  listTrustedCertificates,
  markCertificateRevoked,
  NativeEnterpriseWebSocket,
  nativeHttpFetch,
  removeTrustedCertificate,
  resetEnterpriseNetworkForTests,
  setWorkspaceClientIdentity,
  setWorkspaceProxy,
  trustSiteCertificate,
  validProxyUrl,
  workspaceUsesNativeNetwork,
  type InspectedCertificate,
} from "../src/certificates";
import {
  setNativeBridgeTransport,
  type NativeEvent,
  type NativeTransport,
} from "../src/nativeBridge";

const FP_A =
  "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";
const FP_B =
  "11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF:11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF";

function createMockTransport(
  handler: (
    cmd: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>,
) {
  const listeners = new Set<(ev: NativeEvent) => void>();
  const calls: { cmd: string; params: Record<string, unknown> }[] = [];
  const transport: NativeTransport = {
    async request<T>(cmd: string, params: Record<string, unknown> = {}, signal?: AbortSignal) {
      calls.push({ cmd, params });

      return (await handler(cmd, params, signal)) as T;
    },

    onEvent(fn) {
      listeners.add(fn);

      return () => listeners.delete(fn);
    },

    close() {
      listeners.clear();
    },
  };

  const emit = (ev: NativeEvent) => {
    for (const fn of listeners) {
      fn(ev);
    }
  };

  return { transport, calls, emit };
}

test("LINK-07 & LINK-08: per-site TLS trust, expiry/revocation blocking, host filtering and removal", async () => {
  resetEnterpriseNetworkForTests();

  try {
    let activeFp = FP_A;
    const { transport } = createMockTransport(async (cmd, params) => {
      if (cmd !== "tls-inspect") {
        throw new Error("unexpected " + cmd);
      }

      const tls = params.tls as {
        trustedFingerprints: string[];
        revokedFingerprints: string[];
      };

      const revoked = tls.revokedFingerprints.includes(formatFingerprint(activeFp));
      const pinned = tls.trustedFingerprints.includes(formatFingerprint(activeFp));

      return {
        host: "corp-a.internal",
        port: 443,
        subject: "CN=corp-a.internal",
        issuer: "CN=Corp Internal CA",
        validFrom: "2026-01-01 00:00:00 UTC",
        validUntil: "2028-01-01 00:00:00 UTC",
        fingerprint: activeFp,
        pem: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
        expired: false,
        notYetValid: false,
        revoked,
        verified: pinned && !revoked,
        trustSource: revoked ? "untrusted" : pinned ? "site" : "untrusted",
        error: revoked ? "Certificate revoked" : pinned ? undefined : "Unknown CA",
      };
    });

    setNativeBridgeTransport(transport);

    // 1. Untrusted self-signed cert returns details with verified=false.
    const first = await inspectSiteCertificate("https://corp-a.internal");
    expect(first?.verified).toBe(false);
    expect(first?.trustSource).toBe("untrusted");
    expect(first?.subject).toBe("CN=corp-a.internal");
    expect(first?.fingerprint).toBe(FP_A);

    // 2. Expired or revoked certs cannot be trusted.
    const expiredCert: InspectedCertificate = {
      ...first!,
      expired: true,
    };

    let threwExpired = false;
    try {
      await trustSiteCertificate(expiredCert, "pin");
    } catch {
      threwExpired = true;
    }

    expect(threwExpired).toBe(true);

    // 3. Trusting for corp-a.internal scopes trust ONLY to corp-a.internal.
    const entry = await trustSiteCertificate(first!, "pin");
    expect(workspaceUsesNativeNetwork("https://corp-a.internal")).toBe(true);
    expect(workspaceUsesNativeNetwork("https://corp-b.internal")).toBe(false);

    const verified = await inspectSiteCertificate("https://corp-a.internal");
    expect(verified?.verified).toBe(true);
    expect(verified?.trustSource).toBe("site");

    // 4. Certificate rotation (fingerprint changes) requires re-verification.
    activeFp = FP_B;
    const rotated = await inspectSiteCertificate("https://corp-a.internal");
    expect(rotated?.verified).toBe(false);
    expect(rotated?.fingerprint).toBe(FP_B);

    // 5. Revocation clears pinned trust and blocks connection on re-verify.
    activeFp = FP_A;
    await markCertificateRevoked(FP_A);
    expect(listTrustedCertificates("corp-a")).toEqual([]);
    const revokedCheck = await inspectSiteCertificate("https://corp-a.internal");
    expect(revokedCheck?.revoked).toBe(true);
    expect(revokedCheck?.verified).toBe(false);

    // 6. Clearing revocation allows re-trusting, host filtering, and confirmed removal.
    await clearRevokedCertificate(FP_A);
    const entry2 = await trustSiteCertificate({ ...first!, revoked: false }, "pin");
    expect(entry2.id).not.toBe(entry.id);
    expect(listTrustedCertificates("corp-a.internal").length).toBe(1);
    expect(listTrustedCertificates("other-host").length).toBe(0);
    expect(await removeTrustedCertificate(entry2.id)).toBe(true);
    expect(listTrustedCertificates("").length).toBe(0);
  } finally {
    setNativeBridgeTransport(null);
    resetEnterpriseNetworkForTests();
  }
});

test("LINK-09: client cert and proxy auth stay strictly isolated across workspaces and abort on cancel", async () => {
  resetEnterpriseNetworkForTests();

  try {
    const scopeA = "https://alpha.corp|user-1";
    const scopeB = "https://beta.corp|user-2";

    await setWorkspaceClientIdentity(
      "https://alpha.corp",
      {
        label: "alice-mtls.p12",
        p12Base64: "AQID",
        p12Passphrase: "secret",
      },

      scopeA,
    );

    await setWorkspaceProxy(
      "https://alpha.corp",
      {
        url: "http://proxy.alpha.corp:8080",
        username: "proxy-alice",
        password: "pw",
      },

      scopeA,
    );

    // Workspace B remains completely isolated with no mTLS or proxy settings.
    expect(workspaceUsesNativeNetwork("https://alpha.corp", scopeA)).toBe(true);
    expect(workspaceUsesNativeNetwork("https://beta.corp", scopeB)).toBe(false);
    expect(
      getWorkspaceNetworkConfig("https://beta.corp", scopeB).clientIdentity,
    ).toBeUndefined();
    expect(getWorkspaceNetworkConfig("https://beta.corp", scopeB).proxy).toBeUndefined();

    // Embedded credentials in proxy URL are rejected.
    expect(validProxyUrl("http://user:pass@proxy.corp:8080")).toBe(false);
    expect(validProxyUrl("http://proxy.corp:8080")).toBe(true);

    const payloadA = buildSiteTlsPayload("https://alpha.corp", scopeA);
    expect(payloadA.clientIdentity?.p12Base64).toBe("AQID");
    expect(payloadA.proxy?.username).toBe("proxy-alice");

    // Verify cancellation aborts in-flight enterprise HTTP requests cleanly.
    const { transport, calls, emit } = createMockTransport(async (cmd, _params, signal) => {
      if (cmd === "http-request") {
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ status: 200, headers: {}, body: "ok", bodyBase64: false }),
            2000,
          );

          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("Cancelled"));
          });
        });
      }

      if (cmd === "ws-open") {
        return { opened: true };
      }

      return { ok: true };
    });

    setNativeBridgeTransport(transport);

    const abortController = new AbortController();
    const pendingReq = nativeHttpFetch("https://alpha.corp/api/v1/info", {
      signal: abortController.signal,
      workspaceKey: scopeA,
    });

    abortController.abort();

    let aborted = false;
    try {
      await pendingReq;
    } catch {
      aborted = true;
    }

    expect(aborted).toBe(true);

    // Verify enterprise WebSocket bridge forwards scoped TLS payload and cleans up on close.
    const received: string[] = [];
    const ws = new NativeEnterpriseWebSocket(
      "wss://alpha.corp/websocket",
      "https://alpha.corp",
      scopeA,
    );

    await new Promise((r) => setTimeout(r, 10));
    ws.onmessage = (ev) => received.push(ev.data);
    const openCall = calls.find((c) => c.cmd === "ws-open");
    expect(openCall).toBeTruthy();
    const wsId = typeof openCall?.params.id === "string" ? openCall.params.id : "";
    emit({ event: "ws-message", id: wsId, text: '{"msg":"connected"}' });
    expect(received).toEqual(['{"msg":"connected"}']);
    ws.close();
    expect(calls.some((c) => c.cmd === "ws-close" && c.params.id === wsId)).toBe(true);

    // Clearing workspace A network config leaves no lingering secrets.
    clearWorkspaceNetworkConfig("https://alpha.corp", scopeA);
    expect(
      getWorkspaceNetworkConfig("https://alpha.corp", scopeA).clientIdentity,
    ).toBeUndefined();
    expect(getWorkspaceNetworkConfig("https://alpha.corp", scopeA).proxy).toBeUndefined();

    // Cross-origin TLS payload (e.g., S3 redirect or external LiveKit host) inherits workspace
    // CA roots and proxy, but NEVER leaks workspace mTLS client identity or leaf pins.
    const alphaCa: InspectedCertificate = {
      origin: "https://alpha.corp",
      host: "alpha.corp",
      port: 443,
      subject: "CN=Alpha Root CA",
      issuer: "CN=Alpha Root CA",
      serial: "CA01",
      validFrom: "2026-01-01T00:00:00Z",
      validUntil: "2030-01-01T00:00:00Z",
      validFromTs: 1767225600,
      validUntilTs: 1893456000,
      fingerprint: FP_A,
      pem: "-----BEGIN CERTIFICATE-----\nQUxQSEFfQ0E=\n-----END CERTIFICATE-----\n",
      san: ["alpha.corp"],
      expired: false,
      notYetValid: false,
      revoked: false,
      verified: false,
      trustSource: "untrusted",
    };

    const alphaPin: InspectedCertificate = {
      ...alphaCa,
      subject: "CN=alpha.corp",
      fingerprint: FP_B,
      pem: "-----BEGIN CERTIFICATE-----\nQUxQSEFfTEVBRg==\n-----END CERTIFICATE-----\n",
    };

    await trustSiteCertificate(alphaCa, "ca");
    await trustSiteCertificate(alphaPin, "pin");
    await setWorkspaceClientIdentity(
      "https://alpha.corp",
      { label: "alpha-mtls.p12", p12Base64: "AQID", p12Passphrase: "secret" },
      scopeA,
    );
    await setWorkspaceProxy(
      "https://alpha.corp",
      { url: "http://proxy.corp:8080", username: "u", password: "p" },
      scopeA,
    );

    const s3Payload = buildSiteTlsPayload("https://s3.external.example/file.zip", scopeA);
    expect(s3Payload.trustedPems).toContain(alphaCa.pem);
    expect(s3Payload.proxy?.url).toBe("http://proxy.corp:8080");
    expect(s3Payload.clientIdentity).toBeUndefined();
    expect(s3Payload.trustedFingerprints).toEqual([]);

    // Pre-login origin-scoped network config is inherited by workspace-keyed lookups after login.
    await setWorkspaceProxy("https://prelogin.corp", { url: "http://pre-proxy.corp:3128" });
    expect(
      getWorkspaceNetworkConfig("https://prelogin.corp", "https://prelogin.corp|u99").proxy
        ?.url,
    ).toBe("http://pre-proxy.corp:3128");

    // Origin-scoped revocation only affects the targeted origin and leaves other origins intact.
    await markCertificateRevoked(FP_B, "https://alpha.corp");
    expect(buildSiteTlsPayload("https://alpha.corp", scopeA).revokedFingerprints).toContain(
      FP_B,
    );
    expect(buildSiteTlsPayload("https://other.corp").revokedFingerprints).not.toContain(FP_B);
    await clearRevokedCertificate(FP_B, "https://alpha.corp");
    expect(buildSiteTlsPayload("https://alpha.corp", scopeA).revokedFingerprints).not.toContain(
      FP_B,
    );
  } finally {
    setNativeBridgeTransport(null);
    resetEnterpriseNetworkForTests();
  }
});
