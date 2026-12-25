import { mkdir, readFile, rename, stat, unlink, writeFile } from "fs/promises";
import { homedir } from "os";
import process from "process";
import { cleanup, Clipboard, effect, OffscreenCanvas, signal, Storage, type Accessor } from "nsh";
import { GlobalShortcut } from "nsh/desktop";
import icon from "../assets/icon.png";
import config from "../nsh.json";
import type { Workspace } from "./workspace";

export interface PhoneRequest {
  number: string;
  rawUri: string;
}
function normalize(value: string) {
  const text = value
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .trim()
    .split(/(?:,|\s*(?:ext(?:ension)?\.?|x)\s*[:.]?\s*\d)/i)[0]
    .replace(/^(\+\d{1,3})[ -]*\(0\)/, "$1");
  if (!/^\+?[0-9*#\s().-]+$/.test(text) || !/[0-9]/.test(text)) return "";
  const number = text.replace(/[\s().-]/g, "");
  return number.length <= 64 ? number : "";
}
export function parsePhoneLink(raw: string): PhoneRequest | null {
  if (raw.length > 1024 || !/^(tel|callto):/i.test(raw.trim()) || /\p{Cc}/u.test(raw)) return null;
  try {
    const value = decodeURIComponent(
      raw
        .trim()
        .replace(/^[^:]+:/, "")
        .split(/[?#]/)[0],
    ).replace(/^\/+|\/+$/g, "");
    if (/\p{Cc}/u.test(value)) return null;
    const [main, ...params] = value.split(";");
    const number = normalize(main);
    if (!number) return null;
    const options = params.map((p) => p.replace(/\s/g, "")).filter(Boolean);
    if (options.some((v) => !/^[A-Za-z0-9-]+(?:=[\w+.*#-]+)?$/.test(v))) return null;
    return { number: [number, ...options].join(";"), rawUri: raw };
  } catch {
    return null;
  }
}
export function clipboardRequest(text: string): PhoneRequest {
  const empty = { number: "", rawUri: "" };
  const raw = text.trim();
  if (!raw || raw.length > 256) return empty;
  const parsed = parsePhoneLink(raw);
  if (parsed) return parsed;
  const number = normalize(raw);
  return number.replace(/\D/g, "").length >= 3 ? { number, rawUri: raw } : empty;
}
export function phoneShortcut(input: string) {
  if (!input || input.length > 64) return "";
  const parts = input.toLowerCase().split("+");
  const key = parts.pop()!;
  const modifiers = ["mod", "control", "alt", "shift"].filter((m) => parts.includes(m));
  if (
    !/^(?:[a-z0-9]|f(?:[1-9]|1[0-2])|space)$/.test(key) ||
    modifiers.length !== parts.length ||
    (!modifiers.some((m) => m !== "shift") && !key.startsWith("f")) ||
    (modifiers.length === 1 && ["mod", "control"].includes(modifiers[0]) && "cvxazqwnk".includes(key))
  )
    return "";
  return [...modifiers, key].join("+");
}
const schemes = ["tel", "callto"] as const;
const launcher = config.id + "-phone.desktop";
const marker = "X-Rocket-Chat-NSH-Phone=true";
const dataHome = () => process.env.XDG_DATA_HOME || homedir() + "/.local/share";
const apps = () => dataHome() + "/applications/";
// NSH sees the executable inside a temporary AppImage mount. Only rewrite its
// own matching entry, never another install or a user-provided command.
export function appImageEntry(entry: string, image?: string, mount?: string, useThemeIcon = true) {
  const root = mount?.replace(/\/+$/, "");
  if (
    !image?.startsWith("/") ||
    !/\.AppImage$/i.test(image) ||
    !root?.startsWith("/") ||
    /[\p{Cc}"\\%$`=]/u.test(image + root) ||
    !/^X-NSH-Generated=true$/m.test(entry)
  )
    return entry;
  const prefix = root + "/usr/lib/" + config.id + "/";
  const runner = prefix + "RocketChatNSH";
  const command = /^Exec=(.+) %u$/m.exec(entry)?.[1];
  if ((command !== runner && command !== '"' + runner + '"') || /^TryExec=(.+)$/m.exec(entry)?.[1] !== runner)
    return entry;
  let updated = entry
    .replace(/^Exec=.+$/m, () => 'Exec="' + image + '" %u')
    .replace(/^TryExec=.+$/m, () => "TryExec=" + image);
  if (useThemeIcon && /^Icon=(.+)$/m.exec(updated)?.[1] === prefix + config.id + ".png") {
    updated = updated.replace(/^Icon=.+$/m, () => "Icon=" + config.id);
  }
  return updated;
}

async function ensureDesktopIcon() {
  const hicolor = dataHome() + "/icons/hicolor";
  const dir = hicolor + "/256x256/apps";
  const target = dir + "/" + config.id + ".png";
  const existing = await stat(target).catch(() => null);
  if (existing && existing.size > 0) return true;
  await mkdir(dir, { recursive: true });
  const canvas = new OffscreenCanvas(256, 256);
  canvas.getContext("2d").drawImage(icon, 0, 0, 256, 256);
  const png = await canvas.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await png.arrayBuffer());
  const temp = target + "." + crypto.randomUUID() + ".tmp";
  try {
    await writeFile(temp, bytes);
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  // Drop a stale user hicolor cache so KDE and GTK discover the new icon immediately.
  await unlink(hicolor + "/icon-theme.cache").catch(() => {});
  return true;
}

let indexing: Promise<void> | undefined;
async function desktopCommand() {
  await indexing?.catch(() => {});
  const entry = await readFile(apps() + config.id + ".desktop", "utf8");
  if (!/^X-NSH-Generated=true$/m.test(entry)) return "";
  const launcher = appImageEntry(entry, process.env.APPIMAGE, process.env.APPDIR);
  const command = /^Exec=(.+)$/m.exec(launcher)?.[1] ?? "";
  return / %[uU]$/.test(command) ? command : "";
}
// NSH creates a per-user entry on first launch. Until the desktop indexes it,
// that entry can shadow the system package's working rocketchat: handler.
export function needsDesktopIndex(entry: string, cache: string) {
  const mime = "x-scheme-handler/rocketchat";
  if (!/^X-NSH-Generated=true$/m.test(entry)) return false;
  const types = /^MimeType=(.+)$/m.exec(entry)?.[1]?.split(";");
  if (!types?.includes(mime)) return false;
  const handlers = cache.split(/\r?\n/).find((line) => line.startsWith(mime + "="));
  return !handlers
    ?.slice(mime.length + 1)
    .split(";")
    .includes(config.id + ".desktop");
}
export function indexDesktopLinks() {
  if (process.platform !== "linux" || !process.dataDir || !config.schemes.includes("rocketchat"))
    return Promise.resolve();
  const task = (async () => {
    const dir = apps();
    const path = dir + config.id + ".desktop";
    const original = await readFile(path, "utf8");
    const iconReady = await ensureDesktopIcon().catch(() => false);
    const entry = appImageEntry(original, process.env.APPIMAGE, process.env.APPDIR, iconReady);
    if (entry !== original) {
      const temp = path + "." + crypto.randomUUID() + ".tmp";
      try {
        await writeFile(temp, entry);
        await rename(temp, path);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
    }
    const cache = await readFile(dir + "mimeinfo.cache", "utf8").catch(() => "");
    // Preserve the user's chosen default handler and any hand-written entry.
    if (needsDesktopIndex(entry, cache))
      await process.run("update-desktop-database", [dir], { timeoutMs: 3000 });
  })();
  indexing = task;
  return task.finally(() => {
    if (indexing === task) indexing = undefined;
  });
}

// Register an additional handler only on explicit opt-in. Leave the user's
// default dialer and NSH's own desktop entry untouched.
async function linuxHandler(enabled: boolean) {
  if (process.platform !== "linux" || !process.dataDir) return;
  const path = apps() + launcher;
  const old = await readFile(path, "utf8").catch((e: unknown) => {
    if ((e as { code?: string })?.code !== "ENOENT") throw e;
    return "";
  });
  if (old && !old.includes("\n" + marker + "\n")) {
    if (enabled) throw new Error("Different desktop entry");
    return;
  }
  if (enabled) {
    const exec = await desktopCommand();
    if (!exec) throw new Error("No registered application");
    const entry = [
      "[Desktop Entry]",
      "Type=Application",
      "Name=" + config.name + " (Phone)",
      "NoDisplay=true",
      "Terminal=false",
      "Exec=" + exec,
      "MimeType=x-scheme-handler/tel;x-scheme-handler/callto;",
      marker,
      "",
    ].join("\n");
    if (entry === old) return;
    await writeFile(path, entry);
  } else if (old) await unlink(path);
  else return;
  await process.run("update-desktop-database", [apps()], { timeoutMs: 3000 }).catch(() => {});
}

export type Association = { scheme: "tel" | "callto"; status: "pass" | "fail" | "unknown"; handler: string };
export async function associations(): Promise<Association[]> {
  return Promise.all(
    schemes.map(async (scheme): Promise<Association> => {
      let handler = "";
      try {
        if (process.platform === "linux") {
          const result = await process.run("xdg-mime", ["query", "default", "x-scheme-handler/" + scheme], {
            timeoutMs: 4000,
          });
          if (result.code !== 0) throw new Error();
          handler = result.stdout.trim();
          if (!/^[\w.-]+\.desktop$/.test(handler)) throw new Error();
          if (![launcher, config.id + ".desktop"].includes(handler))
            return { scheme, status: "fail", handler };
          const expected = await desktopCommand();
          if (!expected) throw new Error();
          const entry = await readFile(apps() + handler, "utf8");
          return { scheme, handler, status: /^Exec=(.+)$/m.exec(entry)?.[1] === expected ? "pass" : "fail" };
        }
      } catch {
        /* Non-readable associations are not positive matches. */
      }
      return { scheme, status: "unknown", handler: "" };
    }),
  );
}
export function describeAssociation(list: Association[], timestamp: string) {
  return [
    process.platform + " · " + timestamp,
    ...list.map((x) => x.scheme + ": " + x.status + " " + x.handler),
  ].join("\n");
}

const storageKey = "phonePreferences:v1";
export async function resetPhoneHandler() {
  if (await Storage.getItem(storageKey)) await linuxHandler(false);
}
type Target = { request: PhoneRequest; workspace?: Workspace };
export function setupPhone(
  spaces: Accessor<Workspace[]>,
  restoring: Accessor<boolean>,
  activate: (w: Workspace) => void,
  show: () => void,
  pendingAccounts: Accessor<boolean> = () => false,
) {
  const enabled = signal(false),
    preferred = signal(""),
    shortcut = signal(""),
    registered = signal<"pending" | "conflict" | "registered" | "off">("off");
  const target = signal<Target | null>(null),
    registrationError = signal(false);
  const loaded = signal(false),
    saveError = signal(false);
  let stopped = false,
    pending: PhoneRequest | null = null,
    expiry: number | undefined,
    lastClipboard = -Infinity;
  let generation = 0,
    bound = "",
    registerQueue = Promise.resolve(),
    writes = Promise.resolve();
  let lastLink = "",
    lastTime = 0,
    clipboardVersion = 0;
  const available = () => spaces().filter((w) => w.status() !== "expired");
  function persist() {
    const value = JSON.stringify({ enabled: enabled(), preferred: preferred(), shortcut: shortcut() });
    writes = writes
      .then(() => Storage.setItem(storageKey, value))
      .then(() => saveError.set(false))
      .catch(() => saveError.set(true));
  }
  function cancel() {
    clearTimeout(expiry);
    pending = null;
    target.set(null);
    clipboardVersion++;
  }
  function choose(w: Workspace, remember = false) {
    const req = target()?.request;
    if (!req || !available().includes(w) || !enabled()) return cancel();
    clearTimeout(expiry);
    if (remember) {
      preferred.set(w.key);
      persist();
    }
    activate(w);
    target.set({ workspace: w, request: req });
  }
  function start(request: PhoneRequest = { number: "", rawUri: "" }, workspace?: Workspace) {
    if (stopped || target() || pending || (loaded() && !enabled())) return;
    if (!loaded() || restoring()) {
      pending = request;
      expiry = setTimeout(cancel, 120000);
      return;
    }
    if (!enabled()) return;
    const list = available();
    if (!list.length) return;
    clearTimeout(expiry);
    show();
    if (workspace && !list.includes(workspace)) return;
    const selected = workspace ?? (list.length === 1 ? list[0] : list.find((w) => w.key === preferred()));
    if (selected) activate(selected);
    target.set({ request, workspace: selected });
    if (!selected) expiry = setTimeout(cancel, 120000);
  }
  function handle(raw: string) {
    const parsed = parsePhoneLink(raw);
    if (!parsed) return false;
    const now = Date.now();
    if (raw !== lastLink || now - lastTime > 300) start(parsed);
    lastLink = raw;
    lastTime = now;
    setTimeout(() => {
      if (lastTime === now) lastLink = "";
    }, 301);
    return true;
  }
  async function clipboard() {
    if (stopped || !enabled() || target() || pending || Date.now() - lastClipboard < 250) return;
    lastClipboard = Date.now();
    const ticket = ++clipboardVersion;
    const text = await Clipboard.readText().catch(() => "");
    if (ticket === clipboardVersion && enabled() && !stopped) start(clipboardRequest(text));
  }
  function register() {
    const id = ++generation;
    if (bound) {
      GlobalShortcut.unregister(bound);
      bound = "";
    }
    const binding = shortcut();
    if (!enabled() || !binding || stopped) {
      registered.set("off");
      return;
    }
    registered.set("pending");
    registerQueue = registerQueue.then(async () => {
      if (id !== generation) return;
      let ok = false;
      try {
        ok = await GlobalShortcut.register(binding, () => {
          if (id === generation) void clipboard();
        });
      } catch {
        /* Portal unavailable. */
      }
      if (id !== generation) {
        if (ok) GlobalShortcut.unregister(binding);
        return;
      }
      if (ok) bound = binding;
      registered.set(ok ? "registered" : "conflict");
    });
  }
  function setShortcut(key: string) {
    const value = phoneShortcut(key);
    if (key && !value) return false;
    shortcut.set(value);
    persist();
    register();
    return true;
  }
  function setDefault(key: string) {
    preferred.set(key);
    persist();
  }
  function registerLinks(on: boolean) {
    registrationError.set(false);
    writes = writes.then(() => linuxHandler(on)).catch(() => registrationError.set(true));
  }
  function toggle() {
    if (!loaded()) return;
    enabled.set(!enabled());
    if (!enabled()) cancel();
    register();
    persist();
    registerLinks(enabled());
  }
  void Storage.getItem(storageKey)
    .then((raw) => {
      if (!raw || stopped) return;
      const stored = JSON.parse(raw);
      preferred.set(typeof stored?.preferred === "string" ? stored.preferred : "");
      shortcut.set(typeof stored?.shortcut === "string" ? phoneShortcut(stored.shortcut) : "");
      enabled.set(stored?.enabled === true);
      register();
      if (enabled()) registerLinks(true);
    })
    .catch(() => {})
    .finally(() => loaded.set(true));
  effect(() => {
    if (stopped || !loaded() || restoring()) return;
    const list = available(),
      current = target();
    if (preferred() && !pendingAccounts() && !list.some((w) => w.key === preferred())) setDefault("");
    if (current && (!list.length || (current.workspace && !list.includes(current.workspace)))) cancel();
    if (pending) {
      const req = pending;
      pending = null;
      clearTimeout(expiry);
      start(req);
    }
  });
  function stop() {
    if (!stopped) {
      stopped = true;
      cancel();
      register();
    }
    // A desktop portal may be waiting for a user response. Late registrations
    // are unregistered by the generation check and must not block shutdown.
    return writes;
  }
  cleanup(() => void stop());
  return {
    enabled,
    linux: process.platform === "linux",
    preferred,
    registered,
    shortcut,
    target,
    available,
    choose,
    cancel,
    handle,
    start,
    clipboard,
    toggle,
    setShortcut,
    setDefault,
    stop,
    registrationError,
    loaded,
    saveError,
  };
}
export type Phone = ReturnType<typeof setupPhone>;
