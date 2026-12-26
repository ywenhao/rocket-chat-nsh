import { NativeEnterpriseWebSocket, workspaceUsesNativeNetwork } from "./certificates";
import { decodeRing } from "./desktopAlerts";
import {
  decodeDeletion,
  decodeLoggedUserStatus,
  decodeMessage,
  decodeNotification,
  decodePresence,
  errorKey,
  RequestError,
} from "./protocolDecoders";
import type { ChatEvents, Frame, MessageSearchProvider, WireMessage } from "./protocolTypes";

export class LiveConnection {
  private socket?: WebSocket | NativeEnterpriseWebSocket;
  private readonly searchRequests = new Map<string, (frame?: Frame) => void>();
  private authenticated = false;
  private sequence = 0;
  private rid = "";
  private attempt = 0;
  private timer?: number;
  private watchdog?: number;
  private heartbeat?: number;
  private stopped = false;
  private roomSub = "";
  private roomKeyId?: string;
  private keyRequestSub = "";
  private activitySub = "";
  private deleteSub = "";
  private bulkDeleteSub = "";
  private sessionId = "";
  private readonly watchedPresence = new Set<string>();

  constructor(
    private base: string,
    private uid: string,
    private token: string,
    private events: ChatEvents,
  ) {
    this.connect();
  }

  private write(frame: object) {
    if (this.socket?.readyState === 1) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  private searchMethod(
    method: "rocketchatSearch.getProvider" | "rocketchatSearch.search",
    params: unknown[],
    signal: AbortSignal,
  ) {
    return new Promise<unknown>((resolve, reject) => {
      if (!this.authenticated || this.socket?.readyState !== 1 || signal.aborted) {
        reject(new RequestError(0, "error.network"));
        return;
      }

      const id = "search-" + ++this.sequence;
      const abort = () => finish();
      const timer = setTimeout(abort, 15000);
      const finish = (frame?: Frame) => {
        if (!this.searchRequests.delete(id)) {
          return;
        }

        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (!frame) {
          reject(new RequestError(0, "error.network"));
        } else if (frame.error) {
          const code = (frame.error as { error?: unknown }).error;
          const status =
            typeof code === "number" ? code : code === "too-many-requests" ? 429 : 400;
          reject(new RequestError(status, errorKey(status, String(code))));
        } else {
          resolve(frame.result);
        }
      };

      this.searchRequests.set(id, finish);
      signal.addEventListener("abort", abort);
      try {
        this.write({ msg: "method", id, method, params });
      } catch {
        abort();
      }
    });
  }

  async messageSearchProvider(signal: AbortSignal): Promise<MessageSearchProvider | null> {
    const provider = (await this.searchMethod("rocketchatSearch.getProvider", [], signal)) as
      | { settings?: { GlobalSearchEnabled?: unknown; PageSize?: number } }
      | undefined;
    if (!provider?.settings) {
      return null;
    }

    const size = provider.settings.PageSize;

    return {
      global: provider.settings.GlobalSearchEnabled === true,
      pageSize: size && Number.isSafeInteger(size) && size > 0 ? Math.min(size, 100) : 10,
    };
  }

  async searchMessages(
    rid: string,
    text: string,
    limit: number,
    searchAll: boolean,
    signal: AbortSignal,
  ) {
    const data = (await this.searchMethod(
      "rocketchatSearch.search",
      [text, { uid: this.uid, rid }, { limit, searchAll }],
      signal,
    )) as { message?: { docs?: WireMessage[] } } | undefined;
    const docs = data?.message?.docs;
    if (!Array.isArray(docs)) {
      throw new RequestError(0, "error.invalidResponse");
    }

    return { messages: docs.slice(0, limit).map(decodeMessage), hasMore: docs.length >= limit };
  }

  select(rid: string, roomKeyId?: string) {
    if (
      rid &&
      this.authenticated &&
      this.roomSub &&
      this.rid === rid &&
      this.roomKeyId === roomKeyId
    ) {
      return;
    }

    if (this.roomSub) {
      this.write({ msg: "unsub", id: this.roomSub });
    }

    if (this.keyRequestSub) {
      this.write({ msg: "unsub", id: this.keyRequestSub });
    }

    if (this.activitySub) {
      this.write({ msg: "unsub", id: this.activitySub });
    }

    if (this.deleteSub) {
      this.write({ msg: "unsub", id: this.deleteSub });
    }

    if (this.bulkDeleteSub) {
      this.write({ msg: "unsub", id: this.bulkDeleteSub });
    }

    this.rid = rid;
    this.roomKeyId = roomKeyId;
    this.keyRequestSub = "";
    this.roomSub = "";
    this.activitySub = "";
    this.deleteSub = "";
    this.bulkDeleteSub = "";
    if (!rid || !this.authenticated) {
      return;
    }

    this.roomSub = "room-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-room-messages",
      id: this.roomSub,
      params: [rid, false],
    });

    if (roomKeyId && this.events.roomKeyRequested) {
      this.keyRequestSub = "key-" + ++this.sequence;
      this.write({
        msg: "sub",
        name: "stream-notify-room",
        id: this.keyRequestSub,
        params: [rid + "/e2e.keyRequest", false],
      });
    }

    this.activitySub = "activity-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-notify-room",
      id: this.activitySub,
      params: [rid + "/user-activity", { useCollection: false, args: [] }],
    });

    this.deleteSub = "del-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-notify-room",
      id: this.deleteSub,
      params: [rid + "/deleteMessage", false],
    });

    this.bulkDeleteSub = "bulk-" + ++this.sequence;
    this.write({
      msg: "sub",
      name: "stream-notify-room",
      id: this.bulkDeleteSub,
      params: [rid + "/deleteMessageBulk", false],
    });
  }

  watchPresence(ids: string[]) {
    const added: string[] = [];

    for (const id of ids) {
      if (typeof id !== "string" || !id || id === this.uid || this.watchedPresence.has(id)) {
        continue;
      }

      this.watchedPresence.add(id);
      added.push(id);
    }

    if (!added.length || !this.authenticated) {
      return;
    }

    for (let i = 0; i < added.length; i += 100) {
      this.write({
        msg: "sub",
        id: "presence-" + ++this.sequence,
        name: "stream-user-presence",
        params: ["", { added: added.slice(i, i + 100) }],
      });
    }
  }

  publishActivity(rid: string, name: string, actions: string[], tmid?: string) {
    if (!this.authenticated || !rid || !name) {
      return;
    }

    this.write({
      msg: "method",
      method: "stream-notify-room",
      id: "action-" + ++this.sequence,
      params: [rid + "/user-activity", name, actions, tmid ? { tmid } : {}],
    });
  }

  notifyVideoConference(
    targetUid: string,
    action: "call" | "accepted" | "confirmed" | "rejected" | "canceled" | "join" | "end",
    params: { uid: string; rid: string; callId: string },
  ) {
    if (!this.authenticated || !targetUid) {
      return false;
    }

    this.write({
      msg: "method",
      method: "stream-notify-user",
      id: "vconf-" + ++this.sequence,
      params: [targetUid + "/video-conference", { action, params }],
    });

    return true;
  }

  sendMediaSignal(signal: Record<string, unknown>) {
    if (!this.authenticated || !this.uid) {
      return false;
    }

    this.write({
      msg: "method",
      method: "stream-notify-user",
      id: "mcall-" + ++this.sequence,
      params: [this.uid + "/media-calls", JSON.stringify(signal)],
    });

    return true;
  }

  private retryDelay() {
    const maxDelay = Math.min(30000, 1500 * 2 ** this.attempt++);
    return Math.round(maxDelay * (0.8 + 0.2 * Math.random()));
  }

  private connect() {
    this.events.status(this.attempt ? "reconnecting" : "connecting");
    const retry = () => {
      this.disconnect();
      if (this.stopped) {
        return;
      }

      this.timer = setTimeout(() => this.connect(), this.retryDelay());
      this.events.status("reconnecting", "network");
    };

    let socket: WebSocket | NativeEnterpriseWebSocket;

    try {
      const wsUrl = this.base.replace(/^http/, "ws") + "/websocket";
      const scope = this.uid ? this.base + "|" + this.uid : this.base;
      socket = workspaceUsesNativeNetwork(this.base, scope)
        ? new NativeEnterpriseWebSocket(wsUrl, this.base, scope)
        : new WebSocket(wsUrl);
    } catch {
      retry();
      return;
    }

    this.socket = socket;
    const watch = () => {
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(retry, this.authenticated ? 90000 : 15000);
    };

    watch();
    socket.onclose = socket.onerror = () => {
      if (this.socket === socket) {
        retry();
      }
    };

    socket.onopen = () => {
      if (socket === this.socket) {
        this.write({ msg: "connect", version: "1", support: ["1", "pre2", "pre1"] });
      }
    };

    socket.onmessage = (event: { data: unknown }) => {
      if (this.socket !== socket || typeof event.data !== "string") {
        return;
      }

      let frame: Frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }

      if (!frame?.msg) {
        return;
      }

      this.receive(frame);
      if (this.socket === socket) {
        watch();
      }
    };
  }

  private isAuthExpiredError(err: unknown): boolean {
    if (!err || typeof err !== "object") {
      return false;
    }

    const obj = err as { error?: unknown; reason?: unknown; message?: unknown };
    const code = obj.error;
    const reason = typeof obj.reason === "string" ? obj.reason : "";
    const message = typeof obj.message === "string" ? obj.message : "";
    const text = `${reason} ${message}`.toLowerCase();

    if (
      code === 429 ||
      code === "too-many-requests" ||
      (typeof code === "number" && code >= 500) ||
      /too many|rate limit|slow down|temporar|timeout|try again|unavailable|econn|network/.test(
        text,
      )
    ) {
      return false;
    }

    if (code === 401 || code === "not-authorized" || code === "error-invalid-user") {
      return true;
    }

    if (code === 403) {
      return (
        !text ||
        /logged out|invalid|expired|token|user not found|unauthorized|incorrect|disabled/.test(
          text,
        )
      );
    }

    return false;
  }

  private receive(f: Frame) {
    if (f.msg === "result" && f.id && this.searchRequests.has(f.id)) {
      this.searchRequests.get(f.id)?.(f);
      return;
    }

    if (f.msg === "ping") {
      this.write({ msg: "pong", id: f.id });
    }

    if (f.msg === "connected") {
      this.sessionId = f.session ?? "";
      this.write({
        msg: "method",
        method: "login",
        id: "login",
        params: [{ resume: this.token }],
      });
    }

    if (f.msg === "result" && f.id === "login") {
      if (f.error) {
        if (this.isAuthExpiredError(f.error)) {
          this.stop();
          this.events.status("expired");
        } else {
          this.disconnect();

          if (!this.stopped) {
            this.timer = setTimeout(() => this.connect(), this.retryDelay());
            this.events.status("reconnecting", "server");
          }
        }

        return;
      }

      if (f.result?.id !== this.uid) {
        this.stop();
        this.events.status("expired");
        return;
      }

      this.authenticated = true;
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(
        () => this.write({ msg: "ping", id: String(++this.sequence) }),
        30000,
      );

      this.attempt = 0;
      this.events.status("connected");
      const tracked = [this.uid, ...this.watchedPresence];

      for (let i = 0; i < tracked.length; i += 100) {
        this.write({
          msg: "sub",
          id: i === 0 ? "presence" : "presence-" + ++this.sequence,
          name: "stream-user-presence",
          params: ["", { added: tracked.slice(i, i + 100) }],
        });
      }

      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "subs",
        params: [this.uid + "/subscriptions-changed", false],
      });

      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "rooms",
        params: [this.uid + "/rooms-changed", false],
      });

      if (this.events.interaction) {
        this.write({
          msg: "sub",
          name: "stream-notify-user",
          id: "ui-actions",
          params: [this.uid + "/uiInteraction", false],
        });
      }

      if (this.events.appsChanged) {
        this.write({
          msg: "sub",
          name: "stream-apps",
          id: "app-changes",
          params: ["apps", false],
        });
      }

      if (this.events.ring) {
        this.write({
          msg: "sub",
          name: "stream-notify-user",
          id: "ring",
          params: [this.uid + "/video-conference", false],
        });
      }

      if (this.events.mediaSignal) {
        this.write({
          msg: "sub",
          name: "stream-notify-user",
          id: "media-signal",
          params: [this.uid + "/media-signal", false],
        });
      }

      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "notify",
        params: [this.uid + "/notification", false],
      });

      this.write({
        msg: "sub",
        name: "stream-notify-user",
        id: "logout",
        params: [this.uid + "/force_logout", false],
      });

      for (const topic of [
        "roles-change",
        "permissions-changed",
        "Users:NameChanged",
        "updateCustomUserStatus",
        "deleteCustomUserStatus",
      ]) {
        this.write({
          msg: "sub",
          name: "stream-notify-logged",
          id: topic,
          params: [topic, false],
        });
      }

      this.write({
        msg: "sub",
        name: "stream-notify-logged",
        id: "avatars",
        params: ["updateAvatar", false],
      });

      this.write({
        msg: "sub",
        name: "stream-notify-logged",
        id: "user-status",
        params: ["user-status", false],
      });

      this.events.authenticated();
      this.select(this.rid, this.roomKeyId);
    }

    if (!this.authenticated) {
      return;
    }

    if (f.msg === "ready" && f.subs?.includes(this.roomSub)) {
      this.events.status("connected");
      this.events.ready();
    }

    if (f.msg === "nosub" && f.id === this.roomSub && f.error) {
      this.events.status("limited");
    }

    if (f.msg !== "changed") {
      return;
    }

    const fields = f.fields;

    if (
      this.keyRequestSub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/e2e.keyRequest" &&
      fields.args?.[0] === this.roomKeyId
    ) {
      this.events.roomKeyRequested?.(this.rid);
      return;
    }

    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/force_logout"
    ) {
      const target = fields.args?.[0];

      if (target == null || target === "" || target === this.sessionId) {
        this.stop();
        this.events.status("expired");
      }

      return;
    }

    if (
      this.bulkDeleteSub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/deleteMessageBulk"
    ) {
      const deletion = decodeDeletion(this.rid, fields.args?.[0]);
      if (deletion) {
        this.events.deletedBatch?.(deletion);
      }

      return;
    }

    if (
      this.activitySub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/user-activity"
    ) {
      const meta = Array.isArray(fields.args)
        ? (fields.args[2] as { tmid?: unknown } | undefined)
        : undefined;
      if (typeof meta?.tmid === "string" && meta.tmid) {
        this.events.threadActivity?.(meta.tmid, fields.args);
      } else {
        this.events.activity(fields.args);
      }
    }

    if (
      this.deleteSub &&
      f.collection === "stream-notify-room" &&
      fields?.eventName === this.rid + "/deleteMessage"
    ) {
      const payload = fields.args?.[0] as { _id?: unknown } | undefined;
      if (typeof payload?._id === "string" && payload._id) {
        this.events.deletedMessage?.(payload._id);
      }
    }

    if (
      f.collection === "stream-user-presence" &&
      typeof fields?.eventName === "string" &&
      fields.eventName
    ) {
      const raw = fields.args?.[0];
      const change = decodePresence(raw);

      if (change) {
        if (fields.eventName === this.uid) {
          this.events.presence(change.status, change.text);
        }

        const username =
          Array.isArray(raw) && typeof raw[0] === "string" && raw[0] ? raw[0] : undefined;
        this.events.peerPresence?.({
          id: fields.eventName,
          username,
          status: change.status,
          text: change.text,
        });
      }
    }

    if (
      f.collection === "stream-notify-user" &&
      (fields?.eventName === this.uid + "/subscriptions-changed" ||
        fields?.eventName === this.uid + "/rooms-changed")
    ) {
      const value = fields.args?.[1] as
        | { rid?: unknown; status?: unknown; u?: { _id?: unknown } }
        | undefined;
      if (
        fields.eventName === this.uid + "/subscriptions-changed" &&
        typeof value?.rid === "string" &&
        (fields.args?.[0] === "removed" || value.status === "BANNED") &&
        (!value.u?._id || value.u._id === this.uid)
      ) {
        this.events.membershipRemoved?.(value.rid);
      }

      this.events.refreshRooms();
    }

    if (f.collection === "stream-notify-logged" && fields?.eventName === "Users:NameChanged") {
      const user = fields.args?.[0] as
        | { _id?: unknown; name?: unknown; username?: unknown }
        | undefined;
      if (typeof user?._id === "string" && user._id && typeof user.name === "string") {
        this.events.nameChanged?.(
          user._id,
          user.name,
          typeof user.username === "string" ? user.username : undefined,
        );
      }
    }

    if (
      f.collection === "stream-notify-logged" &&
      (fields?.eventName === "updateCustomUserStatus" ||
        fields?.eventName === "deleteCustomUserStatus")
    ) {
      this.events.statusOptionsChanged?.();
    }

    if (
      f.collection === "stream-notify-logged" &&
      fields?.eventName === "permissions-changed"
    ) {
      this.events.accessChanged?.();
    }

    if (f.collection === "stream-notify-logged" && fields?.eventName === "roles-change") {
      const role = fields.args?.[0] as { scope?: unknown; u?: { _id?: unknown } } | undefined;
      const scope = typeof role?.scope === "string" ? role.scope : undefined;
      if (role?.u?._id === this.uid) {
        this.events.accessChanged?.(scope);
      } else if (scope && scope === this.rid) {
        this.events.accessChanged?.(scope, true);
      }
    }

    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/uiInteraction"
    ) {
      this.events.interaction?.(fields.args?.[0]);
    }

    if (
      f.collection === "stream-apps" &&
      fields?.eventName === "apps" &&
      Array.isArray(fields.args?.[0]) &&
      fields.args[0][0] === "actions/changed"
    ) {
      this.events.appsChanged?.();
    }

    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/video-conference"
    ) {
      const event = decodeRing(fields.args?.[0]);
      if (event) {
        this.events.ring?.(event);
      }
    }

    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/media-signal"
    ) {
      const payload = fields.args?.[0];
      if (payload && typeof payload === "object") {
        this.events.mediaSignal?.(payload);
      }
    }

    if (
      f.collection === "stream-notify-user" &&
      fields?.eventName === this.uid + "/notification"
    ) {
      const incoming = decodeNotification(fields.args?.[0]);
      if (incoming) {
        this.events.notification?.(incoming);
      }
    }

    if (f.collection === "stream-notify-logged" && fields?.eventName === "updateAvatar") {
      const payload = fields.args?.[0] as { username?: unknown; rid?: unknown } | undefined;
      if (typeof payload?.username === "string" && payload.username) {
        this.events.avatarUpdated?.(payload.username);
      }

      if (typeof payload?.rid === "string" && payload.rid) {
        this.events.roomAvatarUpdated?.(payload.rid);
      }
    }

    if (f.collection === "stream-notify-logged" && fields?.eventName === "user-status") {
      const change = decodeLoggedUserStatus(fields.args?.[0]);
      if (change) {
        this.events.peerPresence?.(change);
      }
    }

    if (f.collection === "stream-room-messages" && fields?.eventName === this.rid) {
      const message = fields.args?.[0] as WireMessage | undefined;

      if (message?._id && message.rid === this.rid) {
        // Rocket.Chat 9.1 emits au for an invitation and uj for a direct join.
        if (this.keyRequestSub && (message.t === "au" || message.t === "uj")) {
          this.events.roomKeyRequested?.(this.rid);
        }

        const decoded = decodeMessage(message);
        if (decoded.tmid) {
          this.events.threadMessage?.(decoded);
        }

        if (!decoded.tmid || message.tshow) {
          this.events.message(decoded);
        }
      }
    }
  }

  private disconnect() {
    for (const finish of this.searchRequests.values()) {
      finish();
    }

    clearTimeout(this.watchdog);
    clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = undefined;
    this.sessionId = "";
    this.authenticated = false;
    this.roomSub = "";
    this.keyRequestSub = "";
    this.activitySub = "";
    this.deleteSub = "";
    this.bulkDeleteSub = "";

    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
    }
  }

  reconnect() {
    if (this.stopped || !this.token) {
      return;
    }

    clearTimeout(this.timer);
    this.disconnect();
    this.stopped = false;
    this.attempt = 0;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.disconnect();
    this.token = "";
  }
}
