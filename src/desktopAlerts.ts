const BASE64_BODY_RE = /^[a-zA-Z0-9+/]+={0,2}$/;
const GIF_MAGIC_RE = /^47494638(37|39)61/;

export function notificationIcon(value: string) {
  if (!value || value.length > 350000) {
    return "";
  }

  let kind: "png" | "jpeg" | "gif" | "" = "";
  let prefixLen = 0;

  if (value.startsWith("data:image/png;base64,")) {
    kind = "png";
    prefixLen = 22;
  } else if (value.startsWith("data:image/jpeg;base64,")) {
    kind = "jpeg";
    prefixLen = 23;
  } else if (value.startsWith("data:image/gif;base64,")) {
    kind = "gif";
    prefixLen = 22;
  } else {
    return "";
  }

  const raw = value.slice(prefixLen);
  if (!raw || !BASE64_BODY_RE.test(raw)) {
    return "";
  }

  const pad = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
  const byteLen = Math.floor(((raw.length - pad) * 3) / 4);

  if (byteLen < 16 || byteLen > 256 * 1024) {
    return "";
  }

  const header = Buffer.from(raw.slice(0, 12), "base64").subarray(0, 8).toString("hex");

  if (
    kind === "png"
      ? header !== "89504e470d0a1a0a"
      : kind === "gif"
        ? !GIF_MAGIC_RE.test(header)
        : !header.startsWith("ffd8ff")
  ) {
    return "";
  }

  // NSH accepts the complete data URL. Never delegate an authenticated URL
  // to the platform notification service or keep a second cache of avatars.
  return value;
}

export type RingEvent = { rid: string; callId: string; uid: string; action: string };

export function decodeRing(value: unknown) {
  const item = value as { action?: string; params?: RingEvent };
  const p = item?.params;
  const action = item?.action;

  if (
    !p ||
    !action ||
    !["call", "ring", "canceled", "accepted", "confirmed", "join", "rejected", "end"].includes(
      action,
    ) ||
    ![p.callId, p.rid, p.uid].every((s) => typeof s === "string" && /^[\w.-]{1,160}$/.test(s))
  ) {
    return;
  }

  return { rid: p.rid, callId: p.callId, uid: p.uid, action };
}

export class Ringing<T extends { key: string }> {
  private entries = new Map<string, { w: T; call: RingEvent; timer: number }>();
  private pulse?: number;
  private dismissed = new Map<string, number>();

  constructor(
    private readonly attention: () => void,
    private readonly changed: (list: { w: T; call: RingEvent }[]) => void,
  ) {}

  update(w: T, event: RingEvent, self: string, allowed: boolean) {
    const key = JSON.stringify([w.key, event.rid, event.callId]);
    const now = Date.now();

    for (const [call, until] of this.dismissed) {
      if (until <= now) {
        this.dismissed.delete(call);
      }
    }

    const old = this.entries.get(key);
    if (old && old.w !== w) {
      return;
    }

    if (!["call", "ring"].includes(event.action)) {
      if (["join", "accepted", "rejected"].includes(event.action) && event.uid !== self) {
        return;
      }

      if (
        (event.action === "canceled" || event.action === "confirmed") &&
        old &&
        event.uid !== old.call.uid
      ) {
        return;
      }

      if (old) {
        this.dismiss(key);
      } else if (event.action === "end") {
        this.dismissed.delete(key);
      }

      return;
    }

    if (
      this.dismissed.has(key) ||
      !allowed ||
      event.uid === self ||
      (!old && this.entries.size >= 32) ||
      (old && old.call.uid !== event.uid)
    ) {
      return;
    }

    if (old) {
      clearTimeout(old.timer);
    }

    this.entries.set(key, { w, call: event, timer: setTimeout(() => this.remove(key), 35000) });
    if (!old) {
      this.sync();
    }
  }

  clear(w?: T, rid?: string, callId?: string) {
    for (const [k, item] of this.entries) {
      if (
        (!w || w === item.w) &&
        (!rid || rid === item.call.rid) &&
        (!callId || callId === item.call.callId)
      ) {
        if (callId) {
          this.dismiss(k);
        } else {
          this.remove(k);
        }
      }
    }

    if (!w) {
      this.dismissed.clear();
    }
  }

  private dismiss(key: string) {
    this.dismissed.set(key, Date.now() + 35000);
    if (this.dismissed.size > 128) {
      this.dismissed.delete(this.dismissed.keys().next().value!);
    }

    this.remove(key);
  }

  private remove(key: string) {
    const item = this.entries.get(key);
    if (!item) {
      return;
    }

    clearTimeout(item.timer);
    this.entries.delete(key);
    this.sync();
  }

  private sync() {
    if (this.entries.size && !this.pulse) {
      this.attention();
      this.pulse = setInterval(this.attention, 3000);
    }

    if (!this.entries.size) {
      clearInterval(this.pulse);
      this.pulse = undefined;
    }

    this.changed([...this.entries.values()].map(({ w, call }) => ({ w, call })));
  }
}
