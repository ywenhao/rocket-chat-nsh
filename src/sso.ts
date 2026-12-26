import { workspaceURL, type OAuthProvider } from "./protocol";

export type ExternalLogin =
  | { kind: "resume"; token: string; uid: string }
  | { kind: "saml" | "cas"; token: string };

export function loginPayload(input: ExternalLogin, code?: string) {
  const login =
    input.kind === "saml"
      ? { saml: true, credentialToken: input.token }
      : input.kind === "cas"
        ? { cas: { credentialToken: input.token } }
        : { resume: input.token };
  return code?.trim() ? { totp: { login, code: code.trim() } } : login;
}

export function passwordPayload(
  username: string,
  password: string,
  code?: string,
  directory?: "ldap" | "crowd",
) {
  if (!directory) {
    return code?.trim()
      ? { user: username, password, code: code.trim() }
      : { user: username, password };
  }

  const login =
    directory === "ldap"
      ? { ldap: true, username, ldapPass: password, ldapOptions: {} }
      : { crowd: true, username, crowdPassword: password };
  return code?.trim() ? { totp: { login, code: code.trim() } } : login;
}

export function loginPage(base: string, service?: OAuthProvider) {
  const nonce = crypto.randomUUID().replaceAll("-", "");

  if (service?.name === "cas" && service.casURL) {
    const url = new URL(service.casURL);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) {
      throw new Error("CAS URL");
    }

    url.searchParams.set("service", base + "/_cas/" + nonce);

    return { url: url.href, cas: nonce };
  }

  // Built-in providers such as Nextcloud use the same redirect route as custom OAuth.
  // Popup providers need the workspace login page to receive the popup response.
  const path =
    service?.name === "saml" &&
    service.provider &&
    /^[\w.-]+$/.test(service.provider) &&
    !/^\.+$/.test(service.provider)
      ? "_saml/authorize/" + encodeURIComponent(service.provider) + "/id-" + nonce
      : service &&
          !service.popup &&
          !["saml", "cas", "ldap", "crowd"].includes(service.name) &&
          /^[\w.-]+$/.test(service.name) &&
          !/^\.+$/.test(service.name)
        ? "oauth/" + encodeURIComponent(service.name)
        : "login";
  return {
    url: base + "/" + path + "?loginClient=desktop",
    saml: path.startsWith("_saml/") ? "id-" + nonce : undefined,
  };
}

// 9.1 returns the origin only, even on path deployments. Always send the
// request to the selected workspace, never a destination supplied by a link.
export function parseAuthReturn(
  raw: string,
  expected: string,
  service?: string,
): ExternalLogin | undefined {
  if (!raw || raw.length > 8192 || /[\s\\\p{Cc}]/u.test(raw)) {
    return;
  }

  try {
    const url = new URL(raw);
    const params = url.searchParams;
    const proto = url.protocol.toLowerCase();
    const urlHost = url.host.toLowerCase();
    const pathname = url.pathname.replace(/\/+$/, "").toLowerCase();

    const validSchemeAuth =
      proto === "rocketchat:" &&
      ((urlHost === "auth" && pathname === "") || (urlHost === "" && pathname === "/auth"));
    const validUniversalAuth =
      proto === "https:" && urlHost === "go.rocket.chat" && pathname === "/auth";

    if ((!validSchemeAuth && !validUniversalAuth) || url.username || url.password || url.hash) {
      return;
    }

    const rawHost = params.get("host") ?? "";
    const secureParam = params.get("secure")?.toLowerCase();
    if (secureParam !== undefined && secureParam !== "yes" && secureParam !== "no") {
      return;
    }

    const hostInput =
      secureParam === "no" && rawHost && !/^[a-z][a-z0-9+.-]*:\/\//i.test(rawHost)
        ? "http://" + rawHost
        : rawHost;
    const host = workspaceURL(hostInput);
    if (host !== expected && host !== new URL(expected).origin) {
      return;
    }

    const saml = params.get("type") === "saml";
    if (service && (service === "saml") !== saml) {
      return;
    }

    const keys = saml
      ? ["host", "type", "credentialToken", "secure"]
      : ["host", "token", "userId", "secure"];

    for (const key of params.keys()) {
      if (!keys.includes(key) || params.getAll(key).length !== 1) {
        return;
      }
    }

    const token = params.get(saml ? "credentialToken" : "token") ?? "";
    if (!token || token.length > 4096 || /[\s\p{Cc}]/u.test(token)) {
      return;
    }

    if (saml) {
      return { kind: "saml", token };
    }

    const uid = params.get("userId") ?? "";
    if (/^[a-zA-Z0-9_.-]{1,160}$/.test(uid)) {
      return { kind: "resume", token, uid };
    }
  } catch {
    return;
  }

  return;
}

let receiver: ((raw: string) => void) | undefined;

export function listenForLogin(handler: (raw: string) => void) {
  receiver = handler;

  return () => {
    if (receiver === handler) {
      receiver = undefined;
    }
  };
}

export function receiveLogin(raw: string) {
  receiver?.(raw);
}
