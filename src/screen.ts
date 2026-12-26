import process from "process";
import { isNativeHelperAvailable, nativeRequest } from "./nativeBridge";

export type DisplaySource = {
  kind: "screen" | "window";
  id: string;
  name: string;
  bounds?: [number, number, number, number];
};

export interface PreviewFrame {
  dataUrl: string;
  sourceName?: string;
}

export function pickerKind(env: Record<string, string>, platform: string = process.platform) {
  if (platform !== "linux") {
    return "x11";
  }

  const session = (env.XDG_SESSION_TYPE ?? "").toLowerCase();
  return (session === "x11" || !session) && !env.WAYLAND_DISPLAY && !!env.DISPLAY
    ? "x11"
    : "portal";
}

export function monitors(text: string): DisplaySource[] {
  const result: DisplaySource[] = [];

  for (const line of text.split("\n")) {
    const m = /^\s*\d+:\s+[+*]*([^\s]+)\s+(\d+)(?:\/\d+)?x(\d+)(?:\/\d+)?\+(\d+)\+(\d+)/.exec(
      line,
    );

    if (!m) {
      continue;
    }

    const [width, height, x, y] = m.slice(2).map(Number);
    if (width < 2 || height < 2 || width + x > 65535 || height + y > 65535) {
      continue;
    }

    result.push({
      kind: "screen",
      id: m[1],
      name: m[1],
      bounds: [x, y, x + width - 1, y + height - 1],
    });
  }

  return result;
}

export function windowIds(text: string) {
  return [...new Set(text.match(/0x[a-fA-F0-9]{1,8}\b/g) ?? [])]
    .filter((s) => Number(s) > 0)
    .reverse()
    .slice(0, 100);
}

function validDisplaySource(raw: unknown): raw is DisplaySource {
  if (!raw || typeof raw !== "object") {
    return false;
  }

  const item = raw as Partial<DisplaySource>;

  if ((item.kind !== "screen" && item.kind !== "window") || !item.id || !item.name) {
    return false;
  }

  if (item.bounds !== undefined) {
    if (
      !Array.isArray(item.bounds) ||
      item.bounds.length !== 4 ||
      !item.bounds.every(Number.isFinite)
    ) {
      return false;
    }
  }

  return true;
}

async function enumerateFallbackLinux(
  kind: DisplaySource["kind"],
  signal?: AbortSignal,
): Promise<DisplaySource[]> {
  if (signal?.aborted) {
    return [];
  }

  const run = async (tool: string, args: string[]) => {
    if (signal?.aborted) {
      throw Error("cancelled");
    }

    const r = await process.run(tool, args, { timeoutMs: 2500 });
    if (r.code !== 0) {
      throw Error("source gone");
    }

    return r.stdout;
  };

  if (kind === "screen") {
    return monitors(await run("/usr/bin/xrandr", ["--listactivemonitors"]));
  }

  const ids = windowIds(
    await run("/usr/bin/xprop", ["-root", "_NET_CLIENT_LIST_STACKING", "_NET_CLIENT_LIST"]),
  );

  const list: DisplaySource[] = [];

  for (let i = 0; i < ids.length; i += 5) {
    if (signal?.aborted) {
      return [];
    }

    await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        if (signal?.aborted) {
          return;
        }

        const names = await run("/usr/bin/xprop", [
          "-id",
          id,
          "_NET_WM_NAME",
          "WM_NAME",
          "_NET_WM_WINDOW_TYPE",
          "_NET_WM_STATE",
        ]).catch(() => "");
        if (/_NET_WM_WINDOW_TYPE_(DOCK|DESKTOP)|_NET_WM_STATE_HIDDEN/.test(names)) {
          return;
        }

        const name = /^(?:_NET_WM_NAME|WM_NAME).*?= "(.+)"$/m
          .exec(names)?.[1]
          .trim()
          .slice(0, 150);
        if (name) {
          list.push({ kind: "window", id, name });
        }
      }),
    );
  }

  return list.sort((a, b) => a.name.localeCompare(b.name));
}

async function enumerate(
  kind: DisplaySource["kind"],
  signal?: AbortSignal,
): Promise<DisplaySource[]> {
  if (signal?.aborted) {
    return [];
  }

  if (isNativeHelperAvailable()) {
    try {
      const items = await nativeRequest<unknown>("screen-list", { kind }, signal, 4000);
      if (Array.isArray(items)) {
        return items.filter(validDisplaySource);
      }
    } catch {
      if (signal?.aborted) {
        return [];
      }

      if (isNativeHelperAvailable() && process.platform !== "linux") {
        return [];
      }
    }
  }

  if (process.platform === "linux") {
    return enumerateFallbackLinux(kind, signal);
  }

  return [];
}

export class SourceList {
  private values = new Map<string, { at: number; items: DisplaySource[] }>();
  private pending = new Map<string, Promise<DisplaySource[]>>();
  private serial = Promise.resolve();
  private controller = new AbortController();
  private disposed = false;

  constructor(
    private readonly read: (
      kind: DisplaySource["kind"],
      signal?: AbortSignal,
    ) => Promise<DisplaySource[]> = enumerate,
    private readonly now = () => Date.now(),
  ) {}

  list(kind: DisplaySource["kind"], verify = false) {
    const pending = this.pending.get(kind);
    if (pending) {
      return pending;
    }

    const old = this.values.get(kind);
    if (old && !verify && this.now() - old.at < 4000) {
      return Promise.resolve(old.items);
    }

    const query = this.serial
      .then(async () => {
        if (this.disposed) {
          return [];
        }

        const items = await this.read(kind, this.controller.signal);
        if (this.disposed) {
          return [];
        }

        this.values.set(kind, { at: this.now(), items });
        return items;
      })
      .finally(() => this.pending.delete(kind));
    this.pending.set(kind, query);
    this.serial = query.then(
      () => {},
      () => {},
    );

    return query;
  }

  dispose() {
    this.disposed = true;
    this.controller.abort();
    this.values.clear();
  }
}

export interface Owner {
  window: string;
  account: string;
  room: string;
  meeting?: string;
}

type RequestItem = {
  owner: Owner;
  run: (signal: AbortSignal) => Promise<string>;
  valid: () => boolean;
  finish: (value: string | null) => void;
  controller: AbortController;
  timer?: number;
};

export class ScreenQueue {
  private entries: RequestItem[] = [];

  constructor(private readonly timeout = 60000) {}

  request(owner: Owner, valid: () => boolean, run: RequestItem["run"]) {
    return new Promise<string | null>((finish) => {
      const item = { owner, valid, run, finish, controller: new AbortController() };
      this.entries.push(item);
      if (this.entries.length === 1) {
        this.start(item);
      }
    });
  }

  cancel(owner?: Owner) {
    const matches = this.entries.filter((item) => !owner || item.owner === owner);
    for (const item of matches) {
      this.settle(item, null);
    }
  }

  private settle(item: RequestItem, value: string | null) {
    const i = this.entries.indexOf(item);
    if (i < 0) {
      return;
    }

    this.entries.splice(i, 1);
    clearTimeout(item.timer);
    item.controller.abort();
    item.finish(value);

    if (!i) {
      queueMicrotask(() => {
        const first = this.entries[0];
        if (first && !first.timer) {
          this.start(first);
        }
      });
    }
  }

  private start(item: RequestItem) {
    if (!item.valid()) {
      this.settle(item, null);
      return;
    }

    item.timer = setTimeout(() => this.settle(item, null), this.timeout);
    void Promise.resolve()
      .then(() => item.controller.signal.throwIfAborted())
      .then(() => item.run(item.controller.signal))
      .then(
        (data) => {
          if (!item.controller.signal.aborted) {
            this.settle(item, item.valid() ? data : null);
          }
        },

        () => this.settle(item, null),
      );
  }
}

export const screenQueue = new ScreenQueue();

function validJpegDataUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    url.length <= 1_450_000 &&
    /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(url)
  );
}

/**
 * Captures a single preview frame via the standalone `rc-native` service
 * (pure-Rust X11 `x11rb` on X11, pure-Rust `zbus` ScreenCast Portal on Wayland,
 * `screencapture` on macOS, GDI on Windows — zero GJS).
 */

export async function capturePreviewDetails(
  source: DisplaySource | undefined,
  signal: AbortSignal,
): Promise<PreviewFrame | "cancelled"> {
  signal.throwIfAborted();

  if (!isNativeHelperAvailable()) {
    throw new Error("Native screen capture helper unavailable");
  }

  const result = await nativeRequest<{
    dataUrl?: string;
    sourceName?: string;
    cancelled?: boolean;
  }>(
    "screen-frame",
    {
      source: source ?? null,
      maxWidth: 480,
      quality: 78,
    },

    signal,
    60000,
  );

  signal.throwIfAborted();

  if (result?.cancelled) {
    return "cancelled";
  }

  if (!validJpegDataUrl(result?.dataUrl)) {
    throw new Error("No preview");
  }

  return {
    dataUrl: result.dataUrl,
    sourceName: typeof result.sourceName === "string" ? result.sourceName : source?.name,
  };
}

export async function capturePreview(source: DisplaySource | undefined, signal: AbortSignal) {
  const result = await capturePreviewDetails(source, signal);
  return result === "cancelled" ? "cancelled" : result.dataUrl;
}
