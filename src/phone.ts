import { mkdir, readFile, rename, stat, unlink, writeFile } from "fs/promises";
import { homedir } from "os";
import process from "process";
import { SaxesParser } from "saxes";
import {
  cleanup,
  Clipboard,
  effect,
  OffscreenCanvas,
  signal,
  Storage,
  type Accessor,
} from "nsh";
import { GlobalShortcut } from "nsh/desktop";
import icon from "../assets/icon.png";
import config from "../nsh.json";
import { withDesktopComment } from "./linuxDesktop";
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
  if (!/^\+?[0-9*#\s().-]+$/.test(text) || !/[0-9]/.test(text)) {
    return "";
  }

  const number = text.replace(/[\s().-]/g, "");
  return number.length <= 64 ? number : "";
}

export function parsePhoneLink(raw: string): PhoneRequest | null {
  if (raw.length > 1024 || !/^(tel|callto):/i.test(raw.trim()) || /\p{Cc}/u.test(raw)) {
    return null;
  }

  try {
    const value = decodeURIComponent(
      raw
        .trim()
        .replace(/^[^:]+:/, "")
        .split(/[?#]/)[0],
    ).replace(/^\/+|\/+$/g, "");
    if (/\p{Cc}/u.test(value)) {
      return null;
    }

    const [main, ...params] = value.split(";");
    const number = normalize(main);
    if (!number) {
      return null;
    }

    const options = params.map((p) => p.replace(/\s/g, "")).filter(Boolean);
    if (options.some((v) => !/^[A-Za-z0-9-]+(?:=[\w+.*#-]+)?$/.test(v))) {
      return null;
    }

    return { number: [number, ...options].join(";"), rawUri: raw };
  } catch {
    return null;
  }
}

export function clipboardRequest(text: string): PhoneRequest {
  const empty = { number: "", rawUri: "" };
  const raw = text.trim();

  if (!raw || raw.length > 256) {
    return empty;
  }

  const parsed = parsePhoneLink(raw);

  if (parsed) {
    return parsed;
  }

  const number = normalize(raw);
  return number.replace(/\D/g, "").length >= 3 ? { number, rawUri: raw } : empty;
}

export function phoneShortcut(input: string) {
  if (!input || input.length > 64) {
    return "";
  }

  const parts = input.toLowerCase().split("+");
  const key = parts.pop()!;
  const modifiers = ["mod", "control", "alt", "shift"].filter((m) => parts.includes(m));

  if (
    !/^(?:[a-z0-9]|f(?:[1-9]|1[0-2])|space)$/.test(key) ||
    modifiers.length !== parts.length ||
    (!modifiers.some((m) => m !== "shift") && !key.startsWith("f")) ||
    (modifiers.length === 1 &&
      ["mod", "control"].includes(modifiers[0]) &&
      "cvxazqwnk".includes(key))
  ) {
    return "";
  }

  return [...modifiers, key].join("+");
}

const schemes = ["tel", "callto"] as const;
const launcher = config.id + "-phone.desktop";
const marker = "X-Rocket-Chat-NSH-Phone=true";
const dataHome = () => process.env.XDG_DATA_HOME || homedir() + "/.local/share";
const apps = () => dataHome() + "/applications/";

// NSH's per-user protocol launcher can shadow the packaged menu entry.
export function withDesktopMetadata(entry: string) {
  const nextGroup = entry.indexOf("\n[");
  const main = nextGroup < 0 ? entry : entry.slice(0, nextGroup);
  if (!main.startsWith("[Desktop Entry]") || !/^X-NSH-Generated=true$/m.test(main)) {
    return entry;
  }

  const categories = "Categories=" + config.store.linux.categories.join(";") + ";";
  const updated = /^Categories=/m.test(main)
    ? main.replace(/^Categories=.*$/m, categories)
    : main.replace(/^\[Desktop Entry\](\r?\n)/, `$&${categories}$1`);
  return withDesktopComment(updated) + entry.slice(main.length);
}

// NSH sees the executable inside a temporary AppImage mount. Only rewrite its
// own matching entry, never another install or a user-provided command.
export function appImageEntry(
  entry: string,
  image?: string,
  mount?: string,
  useThemeIcon = true,
) {
  const root = mount?.replace(/\/+$/, "");

  if (
    !image?.startsWith("/") ||
    !/\.AppImage$/i.test(image) ||
    !root?.startsWith("/") ||
    /[\p{Cc}"\\%$`=]/u.test(image + root) ||
    !/^X-NSH-Generated=true$/m.test(entry)
  ) {
    return entry;
  }

  const prefix = root + "/usr/lib/" + config.id + "/";
  const runner = prefix + "RocketChatNSH";
  const command = /^Exec=(.+) %u$/m.exec(entry)?.[1];

  if (
    (command !== runner && command !== '"' + runner + '"') ||
    /^TryExec=(.+)$/m.exec(entry)?.[1] !== runner
  ) {
    return entry;
  }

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

  if (existing && existing.size > 0) {
    return true;
  }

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

// NSH 0.12 reuses a matching system launcher and may remove its user copy.
// Respect XDG precedence, including a user's hidden or custom override.
async function desktopEntry() {
  const filename = config.id + ".desktop";
  try {
    return await readFile(apps() + filename, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") {
      throw error;
    }
  }

  const dirs = process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share";
  for (const dir of new Set(dirs.split(":"))) {
    if (!dir.startsWith("/") || dir === dataHome()) {
      continue;
    }

    // GIO reads only our application ID from the system menu directories.
    const result = await process.run(
      "/usr/bin/gio",
      ["cat", dir + "/applications/" + filename],
      {
        timeoutMs: 2000,
      },
    );
    if (result.code === 0) {
      return result.stdout;
    }
  }

  return "";
}

export function phoneLaunchCommand(entry: string, image?: string, mount?: string) {
  const main = entry.split(/\r?\n\[/, 1)[0];
  if (
    !main.startsWith("[Desktop Entry]") ||
    !/^Type=Application$/m.test(main) ||
    /^(?:Hidden|X-NSH-Development)=true$/m.test(main) ||
    !/^MimeType=(.*)$/m.exec(main)?.[1].split(";").includes("x-scheme-handler/rocketchat")
  ) {
    return "";
  }

  const generated = /^X-NSH-Generated=true$/m.test(main);
  if (!generated && /^StartupWMClass=(.*)$/m.exec(main)?.[1] !== config.id) {
    return "";
  }

  const updated = appImageEntry(main, image, mount);
  const command = /^Exec=(.+)$/m.exec(updated)?.[1] ?? "";
  if (
    generated &&
    image?.startsWith("/") &&
    /\.AppImage$/i.test(image) &&
    !/[\p{Cc}"\\%$`=]/u.test(image) &&
    command === '"' + image + '" %u' &&
    /^TryExec=(.+)$/m.exec(updated)?.[1] === image
  ) {
    return command;
  }

  // Never copy extra flags, shell commands or field codes from a foreign entry.
  return /^(?:RocketChatNSH|\/[^\s"%]*\/RocketChatNSH|"\/[^"%\r\n]*\/RocketChatNSH") %[uU]$/.test(
    command,
  )
    ? command
    : "";
}

async function desktopCommand() {
  await indexing?.catch(() => {});
  const entry = await desktopEntry();
  return phoneLaunchCommand(entry, process.env.APPIMAGE, process.env.APPDIR);
}

// NSH can create a per-user entry on first launch. Until the desktop indexes it,
// that entry can shadow the system package's working rocketchat: handler.
export function needsDesktopIndex(entry: string, cache: string) {
  const mime = "x-scheme-handler/rocketchat";

  if (!/^X-NSH-Generated=true$/m.test(entry)) {
    return false;
  }

  const types = /^MimeType=(.+)$/m.exec(entry)?.[1]?.split(";");

  if (!types?.includes(mime)) {
    return false;
  }

  const handlers = cache.split(/\r?\n/).find((line) => line.startsWith(mime + "="));
  return !handlers
    ?.slice(mime.length + 1)
    .split(";")
    .includes(config.id + ".desktop");
}

export function indexDesktopLinks() {
  if (
    process.platform !== "linux" ||
    !process.dataDir ||
    !config.schemes.includes("rocketchat")
  ) {
    return Promise.resolve();
  }

  const task = (async () => {
    const dir = apps();
    const path = dir + config.id + ".desktop";
    const original = await readFile(path, "utf8").catch(() => "");
    if (
      !/^X-NSH-Generated=true$/m.test(original) ||
      /^X-NSH-Development=true$/m.test(original)
    ) {
      return;
    }

    const [iconReady, cache] = await Promise.all([
      ensureDesktopIcon().catch(() => false),
      readFile(dir + "mimeinfo.cache", "utf8").catch(() => ""),
    ]);
    const entry = withDesktopMetadata(
      appImageEntry(original, process.env.APPIMAGE, process.env.APPDIR, iconReady),
    );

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

    // Preserve the user's chosen default handler and any hand-written entry.
    if (needsDesktopIndex(entry, cache)) {
      await process.run("update-desktop-database", [dir], { timeoutMs: 3000 });
    }
  })();
  indexing = task;
  return task.finally(() => {
    if (indexing === task) {
      indexing = undefined;
    }
  });
}

// Register an additional handler only on explicit opt-in. Leave the user's
// default dialer and NSH's own desktop entry untouched.
async function linuxHandler(enabled: boolean) {
  if (process.platform !== "linux" || !process.dataDir) {
    return;
  }

  const path = apps() + launcher;
  const old = await readFile(path, "utf8").catch((e: unknown) => {
    if ((e as { code?: string })?.code !== "ENOENT") {
      throw e;
    }

    return "";
  });

  if (old && !old.includes("\n" + marker + "\n")) {
    if (enabled) {
      throw new Error("Different desktop entry");
    }

    return;
  }

  if (enabled) {
    const exec = await desktopCommand();
    if (!exec) {
      throw new Error("No registered application");
    }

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
    if (entry === old) {
      return;
    }

    await mkdir(apps(), { recursive: true });
    await writeFile(path, entry);
  } else if (old) {
    await unlink(path);
  } else {
    return;
  }

  await process.run("update-desktop-database", [apps()], { timeoutMs: 3000 }).catch(() => {});
}

const windowsProgId = "RocketChatNSH.Phone";
const windowsAppName = "RocketChatNSH";
const windowsCapKey = "HKCU\\Software\\RocketChatNSH\\Capabilities";
const windowsClassKey = "HKCU\\Software\\Classes\\" + windowsProgId;
const windowsMarkerName = "X-Rocket-Chat-NSH-Phone";

export function parseWindowsAssociation(stdout: string, scheme: "tel" | "callto"): Association {
  const match = /\bProgId\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(stdout);
  const handler = match?.[1]?.trim() ?? "";

  if (!handler) {
    return { scheme, status: "unknown", handler: "" };
  }

  const lower = handler.toLowerCase();
  const isOurs = lower === windowsProgId.toLowerCase() || lower === config.id.toLowerCase();

  return { scheme, status: isOurs ? "pass" : "fail", handler };
}

function matchLaunchServiceRole(
  handlers: {
    LSHandlerURLScheme?: unknown;
    LSHandlerRoleAll?: unknown;
    LSHandlerRoleViewer?: unknown;
  }[],
  scheme: "tel" | "callto",
): Association {
  const target = scheme.toLowerCase();

  for (let i = handlers.length - 1; i >= 0; i--) {
    const h = handlers[i];
    if (typeof h?.LSHandlerURLScheme !== "string") {
      continue;
    }

    if (h.LSHandlerURLScheme.toLowerCase() !== target) {
      continue;
    }

    const roleRaw =
      typeof h.LSHandlerRoleAll === "string"
        ? h.LSHandlerRoleAll
        : typeof h.LSHandlerRoleViewer === "string"
          ? h.LSHandlerRoleViewer
          : "";
    const role = roleRaw.trim();
    if (!role || role === "-") {
      continue;
    }

    return {
      scheme,
      handler: role,
      status: role.toLowerCase() === config.id.toLowerCase() ? "pass" : "fail",
    };
  }

  return { scheme, status: "unknown", handler: "" };
}

function extractXmlLaunchServiceHandlers(xml: string) {
  const handlers: Record<string, string>[] = [];
  const arrayParser = new SaxesParser();
  const aStack: string[] = [];
  let nextIsHandlers = false;
  let inArray = false;
  let arrLevel = 0;
  let entry: Record<string, string> | null = null;
  let entryKey = "";
  let buf = "";
  let reading = false;

  arrayParser.on("opentag", (tag) => {
    aStack.push(tag.name);

    if (tag.name === "array" && nextIsHandlers) {
      inArray = true;
      arrLevel = aStack.length;
      nextIsHandlers = false;
    } else if (tag.name === "dict" && inArray && aStack.length === arrLevel + 1) {
      entry = {};
      entryKey = "";
    } else if (tag.name === "key" || tag.name === "string") {
      reading = true;
      buf = "";
    } else if (!inArray && tag.name !== "key") {
      nextIsHandlers = false;
    }
  });

  arrayParser.on("text", (chunk) => {
    if (reading) {
      buf += chunk;
    }
  });

  arrayParser.on("closetag", (tag) => {
    const val = buf.trim();

    if (tag.name === "key") {
      reading = false;

      if (entry) {
        if (aStack.length === arrLevel + 2) {
          entryKey = val;
        }
      } else if (!inArray && aStack.length === 3) {
        nextIsHandlers = val === "LSHandlers";
      }
    } else if (tag.name === "string") {
      reading = false;

      if (entry && entryKey && aStack.length === arrLevel + 2) {
        entry[entryKey] = val;
        entryKey = "";
      }
    } else if (tag.name === "dict" && entry && aStack.length === arrLevel + 1) {
      handlers.push(entry);
      entry = null;
      entryKey = "";
    } else if (tag.name === "array" && inArray && aStack.length === arrLevel) {
      inArray = false;
      arrLevel = 0;
    } else if (entry && entryKey && aStack.length === arrLevel + 2) {
      entryKey = "";
    }

    aStack.pop();
  });

  arrayParser.write(xml).close();
  return handlers;
}

function parseMacOsLaunchHandlers(rawInput: string) {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  try {
    if (trimmed.startsWith("<")) {
      return extractXmlLaunchServiceHandlers(trimmed);
    }

    const parsed = JSON.parse(trimmed) as {
      LSHandlers?: {
        LSHandlerURLScheme?: unknown;
        LSHandlerRoleAll?: unknown;
        LSHandlerRoleViewer?: unknown;
      }[];
    };

    return Array.isArray(parsed?.LSHandlers) ? parsed.LSHandlers : [];
  } catch {
    return null;
  }
}

export function parseMacOsLaunchServices(
  rawInput: string,
  scheme: "tel" | "callto",
): Association {
  const handlers = parseMacOsLaunchHandlers(rawInput);
  return handlers
    ? matchLaunchServiceRole(handlers, scheme)
    : { scheme, status: "unknown", handler: "" };
}

async function windowsCommand() {
  const res = await process.run(
    "reg.exe",
    ["query", "HKCU\\Software\\Classes\\rocketchat\\shell\\open\\command", "/ve"],
    { timeoutMs: 4000 },
  );

  if (res.code !== 0) {
    return "";
  }

  const match = /REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(res.stdout);
  const cmd = match?.[1]?.trim() ?? "";

  if (!cmd || !/%1/.test(cmd) || /\p{Cc}/u.test(cmd)) {
    return "";
  }

  const lower = cmd.toLowerCase();

  if (!lower.includes("rocket chat nsh.exe") && !lower.includes("rocketchatnsh.exe")) {
    return "";
  }

  return cmd;
}

async function windowsHasMarker(key: string) {
  const res = await process
    .run("reg.exe", ["query", key, "/v", windowsMarkerName], { timeoutMs: 4000 })
    .catch(() => null);
  return !!res && res.code === 0 && /REG_SZ\s+true\b/i.test(res.stdout);
}

async function windowsKeyExists(key: string) {
  const res = await process
    .run("reg.exe", ["query", key], { timeoutMs: 4000 })
    .catch(() => null);
  return !!res && res.code === 0;
}

async function windowsHandler(enabled: boolean) {
  if (process.platform !== "windows") {
    return;
  }

  const runReg = async (args: string[]) => {
    const res = await process.run("reg.exe", args, { timeoutMs: 4000 });
    return res;
  };

  if (enabled) {
    // Non-destructive guard: refuse to overwrite keys that exist without our ownership marker.
    for (const key of [windowsClassKey, windowsCapKey]) {
      if ((await windowsKeyExists(key)) && !(await windowsHasMarker(key))) {
        throw new Error("Different Windows protocol entry");
      }
    }

    const command = await windowsCommand();
    if (!command) {
      throw new Error("No registered application");
    }

    const commands: string[][] = [
      ["add", windowsClassKey, "/ve", "/t", "REG_SZ", "/d", `URL:${config.name} Phone`, "/f"],
      ["add", windowsClassKey, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "", "/f"],
      ["add", windowsClassKey, "/v", windowsMarkerName, "/t", "REG_SZ", "/d", "true", "/f"],
      [
        "add",
        windowsClassKey + "\\shell\\open\\command",
        "/ve",
        "/t",
        "REG_SZ",
        "/d",
        command,
        "/f",
      ],

      ["add", windowsCapKey, "/v", "ApplicationName", "/t", "REG_SZ", "/d", config.name, "/f"],
      [
        "add",
        windowsCapKey,
        "/v",
        "ApplicationDescription",
        "/t",
        "REG_SZ",
        "/d",
        `${config.name} tel and callto handler`,
        "/f",
      ],

      ["add", windowsCapKey, "/v", windowsMarkerName, "/t", "REG_SZ", "/d", "true", "/f"],
      [
        "add",
        windowsCapKey + "\\URLAssociations",
        "/v",
        "tel",
        "/t",
        "REG_SZ",
        "/d",
        windowsProgId,
        "/f",
      ],

      [
        "add",
        windowsCapKey + "\\URLAssociations",
        "/v",
        "callto",
        "/t",
        "REG_SZ",
        "/d",
        windowsProgId,
        "/f",
      ],

      [
        "add",
        "HKCU\\Software\\RegisteredApplications",
        "/v",
        windowsAppName,
        "/t",
        "REG_SZ",
        "/d",
        "Software\\RocketChatNSH\\Capabilities",
        "/f",
      ],
    ];

    for (const args of commands) {
      const r = await runReg(args);
      if (r.code !== 0) {
        throw new Error("Windows protocol registration failed");
      }
    }

    return;
  }

  // Only remove registry entries we created (verify each key independently).
  const regApp = await runReg([
    "query",
    "HKCU\\Software\\RegisteredApplications",
    "/v",
    windowsAppName,
  ]).catch(() => null);

  if (
    regApp &&
    regApp.code === 0 &&
    /REG_SZ\s+Software\\RocketChatNSH\\Capabilities\b/i.test(regApp.stdout)
  ) {
    await runReg([
      "delete",
      "HKCU\\Software\\RegisteredApplications",
      "/v",
      windowsAppName,
      "/f",
    ]).catch(() => {});
  }

  if (await windowsHasMarker(windowsCapKey)) {
    await runReg(["delete", windowsCapKey, "/f"]).catch(() => {});
  }

  if (await windowsHasMarker(windowsClassKey)) {
    await runReg(["delete", windowsClassKey, "/f"]).catch(() => {});
  }
}

async function macosHandler(_enabled: boolean) {
  // On macOS, CFBundleURLTypes in Info.plist advertises app handlers; LaunchServices
  // protects user choice so users select the default calling app in System Settings / FaceTime.
  return;
}

async function platformHandler(enabled: boolean) {
  if (process.platform === "linux") {
    return linuxHandler(enabled);
  }

  if (process.platform === "windows") {
    return windowsHandler(enabled);
  }

  if (process.platform === "macos") {
    return macosHandler(enabled);
  }
}

export type Association = {
  scheme: "tel" | "callto";
  status: "pass" | "fail" | "unknown";
  handler: string;
};

export async function associations(): Promise<Association[]> {
  if (process.platform === "macos") {
    try {
      const plist =
        homedir() +
        "/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist";
      const result = await process.run(
        "/usr/bin/plutil",
        ["-convert", "xml1", "-o", "-", plist],
        {
          timeoutMs: 4000,
        },
      );

      if (result.code === 0 && result.stdout.trim()) {
        const handlers = parseMacOsLaunchHandlers(result.stdout);
        if (handlers) {
          return schemes.map((scheme) => matchLaunchServiceRole(handlers, scheme));
        }
      }
    } catch {
      /* Non-readable LaunchServices plist falls back to unknown. */
    }

    return schemes.map((scheme) => ({ scheme, status: "unknown", handler: "" }));
  }

  return Promise.all(
    schemes.map(async (scheme): Promise<Association> => {
      let handler = "";

      try {
        if (process.platform === "linux") {
          const result = await process.run(
            "xdg-mime",
            ["query", "default", "x-scheme-handler/" + scheme],
            {
              timeoutMs: 4000,
            },
          );

          if (result.code !== 0) {
            throw new Error();
          }

          handler = result.stdout.trim();
          if (!/^[\w.-]+\.desktop$/.test(handler)) {
            throw new Error();
          }

          if (![launcher, config.id + ".desktop"].includes(handler)) {
            return { scheme, status: "fail", handler };
          }

          const expected = await desktopCommand();
          if (!expected) {
            throw new Error();
          }

          const entry =
            handler === launcher
              ? await readFile(apps() + handler, "utf8")
              : await desktopEntry();

          return {
            scheme,
            handler,
            status: /^Exec=(.+)$/m.exec(entry)?.[1] === expected ? "pass" : "fail",
          };
        }

        if (process.platform === "windows") {
          const result = await process.run(
            "reg.exe",
            [
              "query",
              `HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\${scheme}\\UserChoice`,
              "/v",
              "ProgId",
            ],

            { timeoutMs: 4000 },
          );

          if (result.code === 0) {
            return parseWindowsAssociation(result.stdout, scheme);
          }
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
  if (await Storage.getItem(storageKey)) {
    await platformHandler(false);
  }
}

type Target = { request: PhoneRequest; workspace?: Workspace };

export function setupPhone(
  spaces: Accessor<Workspace[]>,
  restoring: Accessor<boolean>,
  activate: (w: Workspace) => void,
  show: () => void,
  pendingAccounts: Accessor<boolean> = () => false,
) {
  const enabled = signal(false);
  const preferred = signal("");
  const shortcut = signal("");
  const registered = signal<"pending" | "conflict" | "registered" | "off">("off");
  const target = signal<Target | null>(null);
  const registrationError = signal(false);
  const loaded = signal(false);
  const saveError = signal(false);
  let stopped = false;
  let pending: PhoneRequest | null = null;
  let expiry: number | undefined;
  let lastClipboard = -Infinity;
  let generation = 0;
  let bound = "";
  let registerQueue = Promise.resolve();
  let writes = Promise.resolve();
  let lastLink = "";
  let lastTime = 0;
  let clipboardVersion = 0;
  const available = () => spaces().filter((w) => w.status() !== "expired");

  function persist() {
    const value = JSON.stringify({
      enabled: enabled(),
      preferred: preferred(),
      shortcut: shortcut(),
    });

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
    if (!req || !available().includes(w) || !enabled()) {
      return cancel();
    }

    clearTimeout(expiry);

    if (remember) {
      preferred.set(w.key);
      persist();
    }

    activate(w);
    target.set({ workspace: w, request: req });
  }

  function start(request: PhoneRequest = { number: "", rawUri: "" }, workspace?: Workspace) {
    if (stopped || target() || pending || (loaded() && !enabled())) {
      return;
    }

    if (!loaded() || restoring()) {
      pending = request;
      expiry = setTimeout(cancel, 120000);
      return;
    }

    if (!enabled()) {
      return;
    }

    const list = available();
    if (!list.length) {
      return;
    }

    clearTimeout(expiry);
    show();
    if (workspace && !list.includes(workspace)) {
      return;
    }

    const selected =
      workspace ?? (list.length === 1 ? list[0] : list.find((w) => w.key === preferred()));
    if (selected) {
      activate(selected);
    }

    target.set({ request, workspace: selected });
    if (!selected) {
      expiry = setTimeout(cancel, 120000);
    }
  }

  function handle(raw: string) {
    const parsed = parsePhoneLink(raw);
    if (!parsed) {
      return false;
    }

    const now = Date.now();
    if (raw !== lastLink || now - lastTime > 300) {
      start(parsed);
    }

    lastLink = raw;
    lastTime = now;
    setTimeout(() => {
      if (lastTime === now) {
        lastLink = "";
      }
    }, 301);
    return true;
  }

  async function clipboard() {
    if (stopped || !enabled() || target() || pending || Date.now() - lastClipboard < 250) {
      return;
    }

    lastClipboard = Date.now();
    const ticket = ++clipboardVersion;
    const text = await Clipboard.readText().catch(() => "");
    if (ticket === clipboardVersion && enabled() && !stopped) {
      start(clipboardRequest(text));
    }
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
      if (id !== generation) {
        return;
      }

      let ok = false;

      try {
        ok = await GlobalShortcut.register(binding, () => {
          if (id === generation) {
            void clipboard();
          }
        });
      } catch {
        /* Portal unavailable. */
      }

      if (id !== generation) {
        if (ok) {
          GlobalShortcut.unregister(binding);
        }

        return;
      }

      if (ok) {
        bound = binding;
      }

      registered.set(ok ? "registered" : "conflict");
    });
  }

  function setShortcut(key: string) {
    const value = phoneShortcut(key);
    if (key && !value) {
      return false;
    }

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
    writes = writes.then(() => platformHandler(on)).catch(() => registrationError.set(true));
  }

  function toggle() {
    if (!loaded()) {
      return;
    }

    enabled.set(!enabled());
    if (!enabled()) {
      cancel();
    }

    register();
    persist();
    registerLinks(enabled());
  }

  void Storage.getItem(storageKey)
    .then((raw) => {
      if (!raw || stopped) {
        return;
      }

      const stored = JSON.parse(raw);
      preferred.set(typeof stored?.preferred === "string" ? stored.preferred : "");
      shortcut.set(typeof stored?.shortcut === "string" ? phoneShortcut(stored.shortcut) : "");
      enabled.set(stored?.enabled === true);
      register();
      if (enabled()) {
        registerLinks(true);
      }
    })
    .catch(() => {})
    .finally(() => loaded.set(true));
  effect(() => {
    if (stopped || !loaded() || restoring()) {
      return;
    }

    const list = available();
    const current = target();
    if (preferred() && !pendingAccounts() && !list.some((w) => w.key === preferred())) {
      setDefault("");
    }

    if (current && (!list.length || (current.workspace && !list.includes(current.workspace)))) {
      cancel();
    }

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
