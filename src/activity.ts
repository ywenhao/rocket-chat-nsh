import { signal } from "nsh";
import { t } from "nsh/i18n";

// Rocket.Chat 9.1 UserAction sends a complete snapshot per user and room.
const priority = ["recording", "uploading", "typing", "playing"] as const;

type Action = (typeof priority)[number];
type Participant = { name: string; action: Action };
const timeout = 15000;
const renew = timeout / 3;

export function decodeActivity(args: unknown, self: string) {
  if (!Array.isArray(args)) {
    return;
  }

  const [name, actions, extras] = args;

  if (
    typeof name !== "string" ||
    !name.trim() ||
    name === self ||
    !Array.isArray(actions) ||
    actions.some((value) => typeof value !== "string") ||
    (extras != null && (typeof extras !== "object" || Array.isArray(extras) || extras.tmid))
  ) {
    return;
  }

  return { name, action: priority.find((key) => actions.includes("user-" + key)) };
}

export function activityText(participants: readonly Participant[]) {
  const groups: string[] = [];

  for (const action of priority) {
    const users = participants.filter((p) => p.action === action).map((p) => p.name);
    if (!users.length) {
      continue;
    }

    if (users.length > 5) {
      users.splice(4, users.length - 4, t("activity.others", { count: users.length - 4 }));
    }

    const last = users.pop()!;
    const names = !users.length
      ? last
      : t("activity.list", {
          names: users.join(t("activity.separator")),
          last,
        });
    groups.push(t(users.length ? `activity.${action}Many` : `activity.${action}`, { names }));
  }

  return groups.join(t("activity.groupSeparator"));
}

type Publish = (rid: string, actions: string[]) => void;

export class RoomActivity {
  readonly participants = signal<Participant[]>([]);
  private expires = new Map<string, number>();
  private typingRoom = "";
  private debounce?: number;
  private idle?: number;
  private lastTyping = 0;
  private uploads = new Map<string, number>();
  private recording = new Map<string, number>();

  constructor(private publish: Publish) {}

  receive(args: unknown, self: string) {
    const update = decodeActivity(args, self);
    if (!update) {
      return;
    }

    const { name, action } = update;
    clearTimeout(this.expires.get(name));

    if (!action) {
      this.remove(name);
      return;
    }

    this.expires.set(
      name,
      setTimeout(() => this.remove(name), timeout),
    );

    this.participants.update((list) => {
      const existing = list.find((p) => p.name === name);
      if (!existing) {
        return [...list, { name, action }];
      }

      if (existing.action === action) {
        return list;
      }

      return list.map((p) => (p === existing ? { name, action } : p));
    });
  }

  private remove(name: string) {
    if (this.expires.delete(name)) {
      this.participants.update((list) => list.filter((p) => p.name !== name));
    }
  }

  typing(rid: string) {
    if (this.uploads.has(rid) || this.recording.has(rid)) {
      return;
    }

    if (this.typingRoom && this.typingRoom !== rid) {
      this.stopTyping();
    }

    this.typingRoom = rid;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stopTyping(), timeout);

    // Debounce the first change, then renew only while the user is editing.
    if (
      this.debounce !== undefined ||
      (this.lastTyping && Date.now() - this.lastTyping < renew)
    ) {
      return;
    }

    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      this.lastTyping = Date.now();
      this.publish(rid, ["user-typing"]);
    }, 500);
  }

  stopTyping() {
    clearTimeout(this.debounce);
    clearTimeout(this.idle);
    if (this.lastTyping) {
      this.publish(this.typingRoom, []);
    }

    this.typingRoom = "";
    this.debounce = undefined;
    this.lastTyping = 0;
  }

  private ongoing(rid: string) {
    this.publish(rid, [
      ...(this.recording.has(rid) ? ["user-recording"] : []),
      ...(this.uploads.has(rid) ? ["user-uploading"] : []),
    ]);
  }

  startRecording(rid: string) {
    if (this.recording.has(rid)) {
      return;
    }

    if (this.typingRoom === rid) {
      this.stopTyping();
    }

    this.recording.set(
      rid,
      setInterval(() => this.ongoing(rid), renew),
    );

    this.ongoing(rid);
  }

  finishRecording(rid: string) {
    clearInterval(this.recording.get(rid));
    if (this.recording.delete(rid)) {
      this.ongoing(rid);
    }
  }

  // Uploads can outlive a room switch. Each one keeps its original destination.
  startUpload(rid: string) {
    if (this.uploads.has(rid)) {
      return;
    }

    if (this.typingRoom === rid) {
      this.stopTyping();
    }

    this.uploads.set(
      rid,
      setInterval(() => this.ongoing(rid), renew),
    );

    this.ongoing(rid);
  }

  finishUpload(rid: string) {
    clearInterval(this.uploads.get(rid));
    if (this.uploads.delete(rid)) {
      this.ongoing(rid);
    }
  }

  leave() {
    this.stopTyping();
    for (const timer of this.expires.values()) {
      clearTimeout(timer);
    }

    this.expires.clear();
    if (this.participants().length) {
      this.participants.set([]);
    }
  }

  close() {
    this.leave();
    for (const rid of this.uploads.keys()) {
      this.finishUpload(rid);
    }

    for (const rid of this.recording.keys()) {
      this.finishRecording(rid);
    }
  }
}
