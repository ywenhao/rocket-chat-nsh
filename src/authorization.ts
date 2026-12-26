// An OAuth application asks to use this Rocket.Chat account. This is distinct
// from signing in to Rocket.Chat with a third-party identity provider.
export interface Authorization {
  clientId: string;
  redirect: string;
  scope: string;
  state: string;
  query: string;
}

export function parseAuthorization(input: string, base: string): Authorization | undefined {
  if (!input.trim() || input.length > 8192 || /[\s\\#]/.test(input.trim())) {
    return;
  }

  try {
    const url = new URL(input.trim());
    const expected = new URL(base + "/oauth/authorize");

    if (
      url.origin !== expected.origin ||
      url.pathname !== expected.pathname ||
      url.username ||
      url.password
    ) {
      return;
    }

    const params = url.searchParams;
    const fields = [
      "response_type",
      "client_id",
      "redirect_uri",
      "scope",
      "state",
      "code_challenge",
      "code_challenge_method",
    ];

    for (const key of params.keys()) {
      if (!fields.includes(key) || params.getAll(key).length !== 1) {
        return;
      }
    }

    const clientId = params.get("client_id") ?? "";
    const state = params.get("state") ?? "";
    const scope = params.get("scope") ?? "";
    const redirect = params.get("redirect_uri") ?? "";

    if (
      params.get("response_type") !== "code" ||
      !/^[a-zA-Z0-9._~-]{1,256}$/.test(clientId) ||
      !/^[!-~]{1,1024}$/.test(state) ||
      !/^[a-zA-Z0-9._:/ -]{0,512}$/.test(scope)
    ) {
      return;
    }

    if (params.has("code_challenge") || params.has("code_challenge_method")) {
      if (
        params.get("code_challenge_method") !== "S256" ||
        !/^[A-Za-z0-9_-]{43}$/.test(params.get("code_challenge") ?? "")
      ) {
        return;
      }
    }

    if (
      !/^https?:\/\//.test(redirect) ||
      /[\\#,\s]/.test(redirect) ||
      Array.from(redirect).some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
    ) {
      return;
    }

    const dest = new URL(redirect);

    if (
      !dest.hostname ||
      dest.username ||
      dest.password ||
      (dest.protocol !== "https:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(dest.hostname)) ||
      ["state", "code", "access_token", "token", "error"].some((k) => dest.searchParams.has(k))
    ) {
      return;
    }

    return { clientId, state, redirect, scope, query: params.toString() };
  } catch {
    return;
  }
}

// Validate the complete callback before handing off. Never follow redirects
// with the workspace token, and never forward parameters added by the server.
export function authorizedCallback(request: Authorization, location: string) {
  try {
    if (!location || /[\s\\#]/.test(location)) {
      return;
    }

    const target = new URL(location);
    const expected = new URL(request.redirect);
    const params = target.searchParams;
    const code = params.get("code") ?? "";

    if (
      target.username ||
      target.password ||
      target.origin !== expected.origin ||
      target.pathname !== expected.pathname ||
      params.getAll("state").length !== 1 ||
      params.get("state") !== request.state ||
      params.getAll("code").length !== 1 ||
      !/^[A-Za-z0-9._~-]{1,1024}$/.test(code)
    ) {
      return;
    }

    params.delete("state");
    params.delete("code");
    if (params.toString() !== expected.searchParams.toString()) {
      return;
    }

    expected.searchParams.set("code", code);
    expected.searchParams.set("state", request.state);
    return expected.toString();
  } catch {
    return;
  }
}
