import { managed, readPreference, savePreference } from "./preferences";
import { cleanup, signal, type Accessor } from "nsh";
import type { Presence } from "./protocol";

const STORAGE_KEY = "rocket-chat-nsh.idle.v1";

export const autoAwayOptions = [0, 5, 10, 15, 30] as const;
type AutoAwayMinutes = (typeof autoAwayOptions)[number];

export interface IdleWorkspace {
  readonly key: string;
  presence(): Presence;
  canSetStatus(status: Presence): boolean;
  changeStatus(change: { status: Presence }, automatic?: boolean): Promise<boolean>;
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
  private checking = false;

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
    if (this.checking) return;
    const limit = this.minutes;
    if (limit <= 0) return;
    if (this.now() - this.lastActivity < limit * 60_000) return;
    this.checking = true;
    try {
      for (const w of this.spaces()) {
        if (this.now() - this.lastActivity < this.minutes * 60_000 || this.minutes <= 0) break;
        if (this.autoAway.has(w.key)) continue;
        // Only transition workspaces currently "online". Preserve manual away, busy, offline.
        if (w.presence() !== "online" || !w.canSetStatus("away")) continue;
        this.autoAway.add(w.key);
        const ok = await w.changeStatus({ status: "away" }, true).catch(() => false);
        if (!ok) {
          this.autoAway.delete(w.key);
          continue;
        }
        // If user became active while the away request was in flight, restore immediately.
        if (this.minutes <= 0 || this.now() - this.lastActivity < this.minutes * 60_000) {
          await this.restoreAll();
          break;
        }
      }
    } finally {
      this.checking = false;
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
      await w.changeStatus({ status: "online" }, true).catch(() => false);
    }
  }
}

export function setupIdle(spaces: Accessor<readonly IdleWorkspace[]>) {
  const minutes = signal<AutoAwayMinutes>(5);
  const tracker = new IdleTracker(() => spaces(), 5);
  let alive = true;
  let picked = false;

  void readPreference(STORAGE_KEY)
    .then((raw) => {
      if (!alive || picked || raw === null) return;
      const saved = parseAutoAwayMinutes(raw);
      minutes.set(saved);
      tracker.setMinutes(saved);
    })
    .catch(() => {});

  const timer = setInterval(() => {
    if (alive) void tracker.check();
  }, 15_000);

  function stop() {
    alive = false;
    clearInterval(timer);
  }
  cleanup(stop);

  function setMinutes(next: AutoAwayMinutes) {
    if (managed(STORAGE_KEY)) return;
    picked = true;
    minutes.set(next);
    tracker.setMinutes(next);
    savePreference(STORAGE_KEY, String(next));
  }

  return {
    stop,
    minutes,
    setMinutes,
    touch: () => tracker.touch(),
    onWake: () => {
      tracker.touch();
      void tracker.check();
    },
    noteManualStatus: (key: string) => tracker.noteManualStatus(key),
  };
}
