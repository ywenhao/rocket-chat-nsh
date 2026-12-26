import { workspaceURL, inviteLink } from "./protocol";

export interface DeepLinkTarget {
  kind: "room" | "auth" | "invite";
  invitation?: string;
  action?: string;
  base: string;
  rid?: string;
  roomPath?: string;
  msgId?: string;
  callId?: string;
  rawUrl: string;
}

function normalizeHost(host: string): string | null {
  const trimmed = host.trim();

  if (!trimmed) {
    return null;
  }

  try {
    return workspaceURL(trimmed);
  } catch {
    return null;
  }
}

export function parseDeepLink(raw: string): DeepLinkTarget | null {
  const input = raw.trim();

  if (!input) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }

  let action = "";
  const params = parsed.searchParams;

  if (parsed.protocol === "rocketchat:") {
    action = (
      parsed.hostname ||
      parsed.pathname.replace(/^\/+/, "").split("/")[0] ||
      ""
    ).toLowerCase();
  } else if (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === "go.rocket.chat" &&
    !parsed.port &&
    !parsed.username &&
    !parsed.password
  ) {
    action = parsed.pathname.replace(/^\/+/, "").split("/")[0]?.toLowerCase() ?? "";
  } else {
    return null;
  }

  if (action === "invite") {
    const link = inviteLink(input);
    return link
      ? { kind: "invite", base: link.base, invitation: link.token, rawUrl: input }
      : null;
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.hash ||
    params.getAll("host").length !== 1
  ) {
    return null;
  }

  const hostParam = params.get("host") ?? "";
  const base = normalizeHost(
    hostParam && params.get("secure") === "no" && !hostParam.includes("://")
      ? "http://" + hostParam
      : hostParam,
  );

  if (!base) {
    return null;
  }

  if (action === "auth") {
    if (
      parsed.protocol === "rocketchat:" &&
      !(
        (/^auth$/i.test(parsed.hostname) && ["", "/"].includes(parsed.pathname)) ||
        (!parsed.hostname && /^\/+auth\/?$/i.test(parsed.pathname))
      )
    ) {
      return null;
    }

    if (parsed.protocol === "https:" && !/^\/auth\/?$/i.test(parsed.pathname)) {
      return null;
    }

    return { kind: "auth", action, base, rawUrl: input };
  }

  if (
    action === "room" ||
    action === "channel" ||
    action === "direct" ||
    action === "group" ||
    action === "conference"
  ) {
    const rid = params.get("rid")?.trim() || undefined;
    const roomPath = params.get("path")?.trim() || params.get("name")?.trim() || undefined;
    const msgId = params.get("msg")?.trim() || params.get("messageId")?.trim() || undefined;
    let callId: string | undefined;

    if (action === "conference") {
      callId = params.get("callId") || undefined;

      if (
        params.has("callUrl") ||
        params.getAll("path").length > 1 ||
        params.getAll("callId").length > 1 ||
        params.has("name") ||
        params.getAll("rid").length > 1 ||
        (params.has("path") && !roomPath)
      ) {
        return null;
      }

      if (
        parsed.protocol === "rocketchat:" &&
        (!/^conference$/i.test(parsed.hostname) || !["", "/"].includes(parsed.pathname))
      ) {
        return null;
      }

      if (parsed.protocol === "https:" && !/^\/conference\/?$/i.test(parsed.pathname)) {
        return null;
      }

      if (roomPath) {
        const found = /^\/?conference\/([\w-]{1,160})\/?(?:\?scheduled=(?:true|1))?$/.exec(
          roomPath,
        );

        if (!found || (callId && callId !== found[1])) {
          return null;
        }

        callId = found[1];
      }

      if (!callId || !/^([\w-]{1,160})$/.test(callId)) {
        return null;
      }
    }

    if (!rid && !roomPath && !callId) {
      return null;
    }

    const target: DeepLinkTarget = { kind: "room", action, base, rawUrl: input };
    if (rid) {
      target.rid = rid;
    }

    if (roomPath) {
      target.roomPath = roomPath;
    }

    if (msgId) {
      target.msgId = msgId;
    }

    if (callId) {
      target.callId = callId;
    }

    return target;
  }

  return null;
}

export function extractDeepLinkFromArgs(args: readonly string[]): DeepLinkTarget | null {
  for (const arg of args) {
    const trimmed = arg.trim();
    if (!trimmed) {
      continue;
    }

    if (/^(?:rocketchat:|https:\/\/go\.rocket\.chat\/)/i.test(trimmed)) {
      const target = parseDeepLink(trimmed);
      if (target) {
        return target;
      }
    }
  }

  return null;
}
