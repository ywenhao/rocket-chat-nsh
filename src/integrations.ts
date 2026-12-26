import type { Request } from "./management";
import { RequestError } from "./protocol";
import { webLink } from "./richText";

export type HookType = "incoming" | "outgoing";
export const outgoingEvents = [
  "sendMessage",
  "fileUploaded",
  "roomArchived",
  "roomCreated",
  "roomJoined",
  "roomLeft",
  "userCreated",
] as const;

type HookEvent = (typeof outgoingEvents)[number];
export const usesChannel = (event: HookEvent) =>
  ["sendMessage", "fileUploaded", "roomJoined", "roomLeft"].includes(event);
type Summary = { _id: string; name: string; _updatedAt?: string };
type Hook = Summary & {
  type: string;
  username: string;
  enabled: boolean;
  channel?: string[];
  event?: HookEvent;
  urls?: string[];
  triggerWords?: string[];
  targetRoom?: string;
  token?: string;
  script?: string;
  scriptEnabled?: boolean;
  impersonateUser?: boolean;
  retryFailedCalls?: boolean;
  retryCount?: number;
  retryDelay?: string;
  triggerWordAnywhere?: boolean;
  alias?: string;
  avatar?: string;
  emoji?: string;
  runOnEdits?: boolean;
  _createdBy?: { _id?: string };
};

export interface HookData {
  name: string;
  username: string;
  enabled: boolean;
  channel: string;
  event: HookEvent;
  urls: string[];
  triggerWords: string[];
  targetRoom: string;
}

export interface HookView extends HookData {
  id: string;
  updated?: string;
  owner?: string;
  protected: boolean;
}

function hookView(item: Hook): HookView {
  return {
    id: item._id,
    updated: item._updatedAt,
    name: item.name,
    username: item.username,
    enabled: item.enabled,
    owner: item._createdBy?._id,
    channel: item.channel?.join(",") ?? "",
    event: item.event ?? "sendMessage",
    protected: !!(item.scriptEnabled || item.script?.trim() || item.impersonateUser),
    urls: item.urls ?? [],
    triggerWords: item.triggerWords ?? [],
    targetRoom: item.targetRoom ?? "",
  };
}

export function validHook(type: HookType, form: HookData) {
  if (!form.name.trim() || !form.username.trim() || !outgoingEvents.includes(form.event)) {
    return false;
  }

  const destination = (text: string) => /^[#@][^\s,]+$/.test(text.trim());

  if (type === "incoming" || usesChannel(form.event)) {
    if (!form.channel.split(",").every(destination)) {
      return false;
    }
  }

  if (type === "incoming") {
    return true;
  }

  return (
    form.urls.length > 0 &&
    form.urls.every((url) => !!webLink(url) && !/[\\#]/.test(url)) &&
    (form.event !== "userCreated" || destination(form.targetRoom))
  );
}

export interface MailServer {
  username: string;
  server: string;
  port: number;
  secure: boolean;
  password: string;
  maxRetries?: number;
}

export interface InboxData {
  name: string;
  email: string;
  active: boolean;
  description: string;
  senderInfo: string;
  department: string;
  smtp: MailServer;
  imap: MailServer;
}

export interface Inbox extends InboxData, Summary {}

function safeInbox(item: Inbox): Inbox {
  const server = (value: MailServer) => ({
    username: value.username,
    server: value.server,
    port: value.port,
    secure: value.secure,
    password: "",
  });

  return {
    _id: item._id,
    _updatedAt: item._updatedAt,
    name: item.name,
    email: item.email,
    active: item.active,
    description: item.description ?? "",
    senderInfo: item.senderInfo ?? "",
    department: item.department ?? "",
    smtp: server(item.smtp),
    imap: { ...server(item.imap), maxRetries: item.imap.maxRetries ?? 5 },
  };
}

function sameTarget(a: MailServer, b: MailServer) {
  return (
    a.server === b.server &&
    a.port === b.port &&
    a.secure === b.secure &&
    a.username === b.username
  );
}

export function validInbox(data: InboxData, previous: Inbox | null) {
  return (
    !!data.name.trim() &&
    /^[^@\s]+@[^@\s]+$/.test(data.email) &&
    ["imap", "smtp"].every((name) => {
      const key = name as "imap" | "smtp";
      const server = data[key];

      return (
        !!server.username.trim() &&
        !!server.server &&
        !/[\s/@?#\\]/.test(server.server) &&
        Number.isSafeInteger(server.port) &&
        server.port > 0 &&
        server.port <= 65535 &&
        (!!server.password || (!!previous && sameTarget(server, previous[key])))
      );
    })
  );
}

function forbidden(): never {
  throw new RequestError(403, "error.forbidden");
}

function segment(id: string) {
  if (!id || id === "." || id === "..") {
    return forbidden();
  }

  return encodeURIComponent(id);
}

export class IntegrationApi {
  constructor(private readonly request: Request) {}

  async hooks(type: HookType, offset: number, cancel: AbortSignal) {
    const result = await this.request<{ integrations?: Hook[]; total?: number }>(
      "integrations.list?type=webhook-" + type + "&count=30&offset=" + offset,
      undefined,
      cancel,
    );

    const raw = Array.isArray(result.integrations) ? result.integrations : [];

    return {
      items: raw.filter((h) => h?.type === "webhook-" + type).map(hookView),
      rawCount: raw.length,
      total: typeof result.total === "number" ? result.total : offset + raw.length,
    };
  }

  async saveHook(
    type: HookType,
    previous: HookView | null,
    data: HookData,
    newToken: string,
    cancel: AbortSignal,
  ) {
    if (!validHook(type, data) || previous?.protected) {
      return forbidden();
    }

    const incoming = type === "incoming";
    let old: Hook | undefined;

    if (previous) {
      old = (
        await this.request<{ integration: Hook }>(
          "integrations.get?integrationId=" + segment(previous.id),
          undefined,
          cancel,
        )
      ).integration;

      if (
        !old ||
        old.type !== "webhook-" + type ||
        JSON.stringify(hookView(old)) !== JSON.stringify(previous)
      ) {
        return false;
      }
    }

    const common = {
      type: "webhook-" + type,
      name: data.name,
      enabled: data.enabled,
      channel: incoming || usesChannel(data.event) ? data.channel : "",
      scriptEnabled: false,
      scriptEngine: "isolated-vm",
      ...(old ? { integrationId: old._id } : {}),
      ...(!incoming || !old ? { username: data.username } : {}),
    };
    // Never carry a callback secret across destination changes. Only a fresh
    // server response can supply the existing token for unchanged URLs.
    const keep = old && JSON.stringify(old.urls) === JSON.stringify(data.urls);
    const token = newToken.trim() || (keep ? old?.token : undefined);
    if (!incoming && !token) {
      return forbidden();
    }

    const payload = incoming
      ? common
      : {
          ...common,
          event: data.event,
          urls: data.urls,
          token,
          ...(data.event === "sendMessage"
            ? {
                triggerWords: data.triggerWords,
                triggerWordAnywhere: old?.triggerWordAnywhere,
                runOnEdits: old?.runOnEdits,
              }
            : {}),
          ...(data.event === "userCreated" ? { targetRoom: data.targetRoom } : {}),
          alias: old?.alias,
          avatar: old?.avatar,
          emoji: old?.emoji,
          retryFailedCalls: old?.retryFailedCalls,
          retryCount: old?.retryCount,
          retryDelay: old?.retryDelay,
        };
    const { integration: saved } = await this.request<{ integration: Hook }>(
      old ? "integrations.update" : "integrations.create",
      payload,
      cancel,
      old ? "PUT" : undefined,
    );

    if (
      !saved?._id ||
      saved.enabled !== data.enabled ||
      saved.type !== common.type ||
      saved.name !== data.name ||
      (old && saved._id !== old._id)
    ) {
      throw new RequestError(0, "error.invalidResponse");
    }

    return {
      path:
        incoming && !old && saved.token
          ? "/hooks/" + segment(saved._id) + "/" + segment(saved.token)
          : "",
    };
  }

  async inboxes(offset: number, cancel: AbortSignal) {
    const result = await this.request<{ emailInboxes?: Inbox[]; total?: number }>(
      "email-inbox.list?count=30&offset=" + offset,
      undefined,
      cancel,
    );

    const raw = Array.isArray(result.emailInboxes) ? result.emailInboxes : [];

    return {
      items: raw.map(safeInbox),
      total: typeof result.total === "number" ? result.total : offset + raw.length,
    };
  }

  async saveInbox(previous: Inbox | null, data: InboxData, cancel: AbortSignal) {
    if (!validInbox(data, previous)) {
      return forbidden();
    }

    const body = { ...data, ...(previous ? { _id: previous._id } : {}) };

    if (previous) {
      const latest = await this.request<Inbox>(
        "email-inbox/" + segment(previous._id),
        undefined,
        cancel,
      );

      if (JSON.stringify(safeInbox(latest)) !== JSON.stringify(previous)) {
        return false;
      }

      for (const key of ["smtp", "imap"] as const) {
        const next = data[key];

        if (!next.password) {
          const existing = latest[key];

          if (
            !sameTarget(next, existing) ||
            !existing.password ||
            /^[*•]+$/.test(existing.password)
          ) {
            return forbidden();
          }

          body[key] = { ...next, password: existing.password };
        }
      }
    }

    const result = await this.request<{ _id: string }>("email-inbox", body, cancel);
    if (!result?._id || (previous && result._id !== previous._id)) {
      throw new RequestError(0, "error.invalidResponse");
    }

    return true;
  }
}
