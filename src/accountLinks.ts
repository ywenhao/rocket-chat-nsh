import { workspaceURL } from "./protocol";

function siteLink(input: string, base: string, route: string) {
  if (!input.trim() || /[\\\r\n\t]/.test(input)) {
    return;
  }

  try {
    const url = new URL(input.trim());
    if (url.username || url.password || url.hash) {
      return;
    }

    const root = new URL(workspaceURL(base));
    if (url.origin !== root.origin) {
      return;
    }

    const prefix = root.pathname.replace(/\/+$/, "") + "/" + route + "/";
    if (!url.pathname.startsWith(prefix)) {
      return;
    }

    const path = url.pathname.slice(prefix.length).replace(/\/$/, "");

    return { url, path };
  } catch {
    return;
  }
}

export interface LoginLink {
  token: string;
  rid?: string;
  expires?: number;
}

export function parseLoginLink(input: string, base: string): LoginLink | undefined {
  const parsed = siteLink(input, base, "login-token");

  if (!parsed || !/^[a-zA-Z0-9_~.=-]{8,1024}$/.test(parsed.path)) {
    return;
  }

  const params = parsed.url.searchParams;

  for (const key of params.keys()) {
    if (!["rid", "expires"].includes(key) || params.getAll(key).length !== 1) {
      return;
    }
  }

  const rid = params.get("rid") ?? undefined;

  if (rid !== undefined && !/^[\w-]{1,160}$/.test(rid)) {
    return;
  }

  const expiry = params.get("expires");

  if (expiry !== null && !/^\d{10}(\d{3})?$/.test(expiry)) {
    return;
  }

  const expires = expiry ? Number(expiry) * (expiry.length === 10 ? 1000 : 1) : undefined;

  if (expires !== undefined && expires <= Date.now()) {
    return;
  }

  return { token: parsed.path, rid, expires };
}

const submitted = new Set<string>();

async function loginLinkKey(base: string, token: string) {
  return Buffer.from(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify([base, token])),
    ),
  ).toString("hex");
}

export async function reserveLoginLink(base: string, token: string) {
  // Only a fingerprint is retained in memory. The server consumes the token.
  const key = await loginLinkKey(base, token);

  if (submitted.has(key)) {
    return false;
  }

  if (submitted.size >= 256) {
    submitted.delete(submitted.values().next().value!);
  }

  submitted.add(key);
  return true;
}

export async function releaseLoginLink(base: string, token: string) {
  submitted.delete(await loginLinkKey(base, token));
}

export function mailRequest(input: string, base: string, userId: string) {
  const parsed = siteLink(input, base, "mailer/unsubscribe");

  if (!parsed || parsed.url.search) {
    return;
  }

  const parts = parsed.path.split("/");

  if (parts.length !== 2 || parts[0] !== userId || !/^\d{10,15}$/.test(parts[1])) {
    return;
  }

  return { _id: userId, createdAt: parts[1] };
}
