import { cleanup, signal, Storage, type Accessor } from "nsh";
import type { Presence } from "./protocol";

const STORAGE_KEY = "rocket-chat-nsh.idle.v1";

export const autoAwayOptions = [0, 5, 10, 15, 30] as const;
type AutoAwayMinutes = (typeof autoAwayOptions)[number];

export interface IdleWorkspace {
  readonly key: string;
  presence(): Presence;
  canSetStatus(status: Presence): boolean;
  changeStatus(change: { status: Presence }): Promise<boolean>;
}

export function parseAutoAwayMinutes(raw: string | null): AutoAwayMinutes {
  const value = Number(raw);
  return autoAwayOptions.includes(value as AutoAwayMinutes) ? (value as AutoAwayMinutes) : 5;
}

// Pure deterministic tracker so unit tests can verify idle transitions and
// manual status preservation without wall-clock sleeps.
export class IdleTracker {
  private lastActivity: number;
  private readonly autoAway = new Set<string>();
  private minutes: AutoAwayMinutes;

  constructor(
    private readonly spaces: () => readonly IdleWorkspace[],
    initialMinutes: AutoAwayMinutes = 5,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.minutes = initialMinutes;
    this.lastActivity = now();
  }

  getMinutes() {
    return this.minutes;
  }

  setMinutes(next: AutoAwayMinutes) {
    this.minutes = next;
    if (next === 0) {
      void this.restoreAll();
    } else {
      this.lastActivity = this.now();
    }
  }

  // If the user explicitly switches status while away, stop tracking auto-away
  // for that workspace so returning active never overwrites manual busy/offline/away.
  noteManualStatus(workspaceKey: string) {
    this.autoAway.delete(workspaceKey);
  }

  isAutoAway(workspaceKey: string) {
    return this.autoAway.has(workspaceKey);
  }

  touch() {
    this.lastActivity = this.now();
    if (this.autoAway.size > 0) void this.restoreAll();
  }

  async check() {
    const limit = this.minutes;
    if (limit <= 0) return;
    if (this.now() - this.lastActivity < limit * 60_000) return;
    for (const w of this.spaces()) {
      if (this.autoAway.has(w.key)) continue;
      // Only transition workspaces currently "online". Preserve manual away, busy, offline.
      if (w.presence() !== "online" || !w.canSetStatus("away")) continue;
      this.autoAway.add(w.key);
      const ok = await w.changeStatus({ status: "away" }).catch(() => false);
      if (!ok) this.autoAway.delete(w.key);
    }
  }

  async restoreAll() {
    const keys = [...this.autoAway];
    this.autoAway.clear();
    if (!keys.length) return;
    const byKey = new Map(this.spaces().map((w) => [w.key, w]));
    for (const key of keys) {
      const w = byKey.get(key);
      if (!w || w.presence() !== "away" || !w.canSetStatus("online")) continue;
      await w.changeStatus({ status: "online" }).catch(() => false);
    }
  }
}

export function setupIdle(spaces: Accessor<readonly IdleWorkspace[]>) {
  const minutes = signal<AutoAwayMinutes>(5);
  const tracker = new IdleTracker(() => spaces(), 5);
  let alive = true;

  void Storage.getItem(STORAGE_KEY)
    .then((raw) => {
      if (!alive || raw === null) return;
      const saved = parseAutoAwayMinutes(raw);
      minutes.set(saved);
      tracker.setMinutes(saved);
    })
    .catch(() => {});

  const timer = setInterval(() => {
    if (alive) void tracker.check();
  }, 15_000);

  cleanup(() => {
    alive = false;
    clearInterval(timer);
  });

  function setMinutes(next: AutoAwayMinutes) {
    minutes.set(next);
    tracker.setMinutes(next);
    void Storage.setItem(STORAGE_KEY, String(next)).catch(() => {});
  }

  return {
    minutes,
    setMinutes,
    touch: () => tracker.touch(),
    noteManualStatus: (key: string) => tracker.noteManualStatus(key),
  };
}
