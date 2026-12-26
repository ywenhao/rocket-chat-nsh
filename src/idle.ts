import process, { type ChildProcess } from "process";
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
  if (raw === null || !raw.trim()) {
    return 5;
  }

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
  private readonly locks = new Set<string>();
  private readonly sending = new Set<string>();
  private readonly restoring = new Map<string, Promise<void>>();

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
      this.locks.clear();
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

  async systemEvent(source: string, active: boolean) {
    if (active) {
      this.locks.add(source);
      await this.check();
    } else if (this.locks.delete(source) && !this.locks.size) {
      this.lastActivity = this.now();
      await this.restoreAll();
    }
  }

  private due() {
    return (
      this.minutes > 0 &&
      (this.locks.size > 0 || this.now() - this.lastActivity >= this.minutes * 60000)
    );
  }

  msUntilNextCheck(): number | null {
    if (this.minutes <= 0) {
      return null;
    }

    if (this.locks.size > 0) {
      return 30_000;
    }

    const remaining = this.minutes * 60000 - (this.now() - this.lastActivity);
    return remaining > 0 ? Math.max(1000, remaining) : 30_000;
  }

  touch() {
    if (this.locks.size) {
      return;
    }

    this.lastActivity = this.now();
    if (this.autoAway.size > 0) {
      void this.restoreAll();
    }
  }

  async check() {
    if (this.checking) {
      return;
    }

    if (!this.due()) {
      return;
    }

    this.checking = true;

    try {
      for (const w of this.spaces()) {
        if (!this.due()) {
          break;
        }

        if (this.autoAway.has(w.key)) {
          continue;
        }
        // Only transition workspaces currently "online". Preserve manual away, busy, offline.
        if (w.presence() !== "online" || !w.canSetStatus("away")) {
          continue;
        }

        this.autoAway.add(w.key);
        this.sending.add(w.key);
        const ok = await w.changeStatus({ status: "away" }, true).catch(() => false);
        this.sending.delete(w.key);

        if (!ok) {
          this.autoAway.delete(w.key);
          continue;
        }

        // If user became active while the away request was in flight, restore immediately.
        if (!this.due()) {
          await this.restoreAll();
          break;
        }
      }
    } finally {
      this.checking = false;
    }
  }

  async restoreAll() {
    if (this.autoAway.size === 0) {
      return;
    }

    const wait: Promise<void>[] = [];

    for (const key of Array.from(this.autoAway)) {
      const existing = this.restoring.get(key);

      if (existing) {
        wait.push(existing);
        continue;
      }

      if (this.sending.has(key)) {
        continue;
      }

      const w = this.spaces().find((item) => item.key === key);

      if (!w || w.presence() !== "away" || !w.canSetStatus("online")) {
        this.autoAway.delete(key);
        continue;
      }

      this.sending.add(key);
      const task = w
        .changeStatus({ status: "online" }, true)
        .catch(() => false)
        .then((ok) => {
          this.sending.delete(key);
          this.restoring.delete(key);
          if (ok) {
            this.autoAway.delete(key);
          }

          if (this.locks.size > 0) {
            void this.check();
          }
        });
      this.restoring.set(key, task);
      wait.push(task);
    }

    if (wait.length) {
      await Promise.all(wait);
    }
  }
}

export function systemState(line: string, member: "ActiveChanged" | "PrepareForSleep") {
  const result = /\.(ActiveChanged|PrepareForSleep) \((true|false),?\)/.exec(line);
  return result && result[1] === member ? result[2] === "true" : undefined;
}

function watchSystem(tracker: IdleTracker) {
  const monitors: ChildProcess[] = [];

  if (process.platform === "linux" && process.dataDir && process.env.DBUS_SESSION_BUS_ADDRESS) {
    for (const [bus, service, member] of [
      ["--session", "org.freedesktop.ScreenSaver", "ActiveChanged"],
      ["--session", "org.gnome.ScreenSaver", "ActiveChanged"],
      ["--system", "org.freedesktop.login1", "PrepareForSleep"],
    ] as const) {
      try {
        const child = process.spawn(
          "/usr/bin/gdbus",
          [
            "monitor",
            bus,
            "--dest",
            service,
            ...(bus === "--system" ? ["--object-path", "/org/freedesktop/login1"] : []),
          ],

          { lines: true },
        );

        monitors.push(child);
        child.on("stdout", (line) => {
          const active = systemState(line, member);
          if (active !== undefined) {
            void tracker.systemEvent(service, active);
          }
        });
        let disposed = false;
        const disposeOnce = () => {
          if (disposed) {
            return;
          }

          disposed = true;
          try {
            child.dispose();
          } catch {
            /* Already disposed. */
          }
        };

        child.on("exit", () => {
          const idx = monitors.indexOf(child);
          if (idx >= 0) {
            monitors.splice(idx, 1);
          }

          void tracker.systemEvent(service, false);
          disposeOnce();
        });
      } catch {
        /* Desktop without a D-Bus session. Idle and wake detection still work. */
      }
    }
  }

  return () => {
    for (const child of monitors.splice(0)) {
      try {
        child.kill();
      } catch {
        /* Process already exited. */
      }
    }
  };
}

export function setupIdle(spaces: Accessor<readonly IdleWorkspace[]>) {
  const minutes = signal<AutoAwayMinutes>(5);
  const tracker = new IdleTracker(() => spaces(), 5);
  let stopWatching: (() => void) | undefined;

  function watch(value: AutoAwayMinutes) {
    if (value) {
      stopWatching ??= watchSystem(tracker);
    } else {
      stopWatching?.();
      stopWatching = undefined;
    }
  }

  let alive = true;
  let picked = false;
  let timer: number | undefined;

  function scheduleCheck() {
    clearTimeout(timer);
    timer = undefined;

    if (!alive) {
      return;
    }

    const delay = tracker.msUntilNextCheck();
    if (delay === null) {
      return;
    }

    timer = setTimeout(() => {
      timer = undefined;
      if (!alive) {
        return;
      }

      void tracker.check().finally(() => {
        if (alive && timer === undefined) {
          scheduleCheck();
        }
      });
    }, delay);
  }

  scheduleCheck();

  void readPreference(STORAGE_KEY)
    .then((raw) => {
      if (!alive || picked || raw === null) {
        return;
      }

      const saved = parseAutoAwayMinutes(raw);
      minutes.set(saved);
      tracker.setMinutes(saved);
      scheduleCheck();
    })
    .catch(() => {})
    .finally(() => {
      if (alive) {
        watch(minutes());
      }
    });

  function stop() {
    alive = false;
    stopWatching?.();
    stopWatching = undefined;
    clearTimeout(timer);
    timer = undefined;
  }

  cleanup(stop);

  function setMinutes(next: AutoAwayMinutes) {
    if (managed(STORAGE_KEY)) {
      return;
    }

    picked = true;
    minutes.set(next);
    tracker.setMinutes(next);
    watch(next);
    scheduleCheck();
    savePreference(STORAGE_KEY, String(next));
  }

  return {
    stop,
    minutes,
    setMinutes,
    touch: () => tracker.touch(),
    onWake: () => {
      void tracker.systemEvent("org.freedesktop.login1", false);
      tracker.touch();
      void tracker.check();
    },

    noteManualStatus: (key: string) => tracker.noteManualStatus(key),
  };
}
