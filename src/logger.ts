import config from "../nsh.json";
import policy from "./overridden-settings.json";
import { platform } from "os";
import { cleanup, signal, Storage } from "nsh";

export type LogLevel = "info" | "warn" | "error";

export type LogCategory = "app" | "network" | "ddp" | "files" | "e2e" | "deeplink";

export interface LogEntry {
  id: number;
  time: number;
  level: LogLevel;
  category: LogCategory;
  workspace?: string;
  message: string;
  count: number;
}

const maxEntries = 300;
const entries = signal<LogEntry[]>([]);
let nextId = 1;

const sensitivePatterns: [RegExp, string][] = [
  [/(\/(?:login-token|saml|_saml|_cas|reset-password|invite)\/)[^?\s#/"']+/gi, "$1[REDACTED]"],
  [/(\/(?:mailer\/unsubscribe)\/)[^\s?#]+/gi, "$1[REDACTED]"],
  [
    /([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Signature|sig|signature|secret|access_token|refresh_token|auth|ticket|key|otp|totp)=)[^&\s#]*/gi,
    "$1[REDACTED]",
  ],

  [
    /(\b(?:passphrase|password|ldapPass|crowdPassword|credentialSecret|secret|authToken|resumeToken|credentialToken|loginCode|loginToken|saml_idp_credentialToken|access_token|refresh_token|private_key|privateKey|suggestedE2EKey|apiKey)\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&]+)/gi,
    "$1[REDACTED]",
  ],

  [
    /(\bauthorization\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:(?:Bearer|Basic|Digest)\s+)?[^\s,;'"&]+)/gi,
    "$1[REDACTED]",
  ],

  [/(\b(?:cookie|set-cookie)\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]"],
  [
    /(\b(?:x-auth-token|rc_token|x-2fa-code)\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;'"&]+)/gi,
    "$1[REDACTED]",
  ],

  [
    /("(?:authToken|token|password|ldapPass|crowdPassword|credentialSecret|newPassword|currentPassword|private_key|privateKey|passphrase|secret|code|totp|credentialToken|loginCode|loginToken|saml_idp_credentialToken|resume|E2EKey|E2ESuggestedKey|e2eKey|suggestedE2EKey|X-Amz-Security-Token)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3",
  ],

  [
    /([?&](?:token|authToken|rc_token|resumeToken|credentialToken|loginCode|loginToken|saml_idp_credentialToken|password|code|pass)=)([^&\s#]+)/gi,
    "$1[REDACTED]",
  ],

  [
    /("(?:x-auth-token|x-2fa-code|authorization|cookie|set-cookie|access_token|refresh_token|apiKey|resumeToken|k|d|p|q|dp|dq|qi)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3",
  ],

  [/((?:https?|wss?):\/\/)([^/\s]+)@/gi, "$1[REDACTED]@"],
];

const SANITIZE_TRIGGER_RE = /[:=/]/;
const workspaceSanitizeCache = new Map<string, string>();
let logDirty = false;

export function sanitizeLogText(text: string): string {
  if (!SANITIZE_TRIGGER_RE.test(text)) {
    return text.slice(0, 1200);
  }

  let clean = text;

  for (const [pattern, replacement] of sensitivePatterns) {
    clean = clean.replace(pattern, replacement);
  }

  return clean.slice(0, 1200);
}

function sanitizeWorkspace(workspace: string): string {
  const cached = workspaceSanitizeCache.get(workspace);
  if (cached !== undefined) {
    return cached;
  }

  const clean = sanitizeLogText(workspace);
  if (workspaceSanitizeCache.size >= 32) {
    workspaceSanitizeCache.clear();
  }

  workspaceSanitizeCache.set(workspace, clean);
  return clean;
}

export function logEvent(
  level: LogLevel,
  category: LogCategory,
  message: string,
  workspace?: string,
) {
  const cleanMessage = sanitizeLogText(message);
  const cleanWorkspace = workspace ? sanitizeWorkspace(workspace) : undefined;
  logDirty = true;
  queueLogWrite();
  const current = entries();
  const last = current[current.length - 1];

  if (
    last &&
    last.level === level &&
    last.category === category &&
    last.workspace === cleanWorkspace &&
    last.message === cleanMessage
  ) {
    const updated = current.slice();
    updated[updated.length - 1] = { ...last, time: Date.now(), count: last.count + 1 };
    entries.set(updated);
    return;
  }

  const next: LogEntry = {
    id: nextId++,
    time: Date.now(),
    level,
    category,
    workspace: cleanWorkspace,
    message: cleanMessage,
    count: 1,
  };

  const list =
    current.length >= maxEntries
      ? current.slice(current.length - maxEntries + 1)
      : current.slice();
  list.push(next);
  entries.set(list);
}

export function logEntries(): LogEntry[] {
  return entries();
}

export function clearLogs() {
  ++logGeneration;
  hydrated = true;
  logDirty = true;
  entries.set([]);
  void flushLogHistory();
}

export function filterLogs(
  list: readonly LogEntry[],
  filter: {
    level?: LogLevel | "all";
    category?: LogCategory | "all";
    query?: string;
    workspace?: string;
  },
): LogEntry[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  return list.filter((item) => {
    if (filter.workspace && item.workspace !== filter.workspace) {
      return false;
    }

    if (filter.level && filter.level !== "all" && item.level !== filter.level) {
      return false;
    }

    if (filter.category && filter.category !== "all" && item.category !== filter.category) {
      return false;
    }

    if (!q) {
      return true;
    }

    return (
      item.message.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      (item.workspace?.toLowerCase().includes(q) ?? false)
    );
  });
}

export function formatLogsText(list: readonly LogEntry[]): string {
  return list
    .map((item) => {
      const ts = new Date(item.time).toISOString();
      const ws = item.workspace ? ` [${item.workspace}]` : "";
      const repeat = item.count > 1 ? ` (×${item.count})` : "";
      return `${ts} [${item.level.toUpperCase()}] [${item.category}]${ws} ${item.message}${repeat}`;
    })
    .join("\n");
}

const logStorageKey = "diagnosticHistory:v1";
const maxAge = 7 * 24 * 60 * 60 * 1000;
let capturing = false;
let hydrated = false;
let logGeneration = 0;
let timer: number | undefined;
let saved: Promise<void> = Promise.resolve();

export function parseLogHistory(raw: string | null, now = Date.now()): LogEntry[] {
  if (!raw) {
    return [];
  }

  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) {
      return [];
    }

    const rows: LogEntry[] = [];

    for (const line of data.slice(-maxEntries)) {
      if (!line || typeof line !== "object") {
        continue;
      }

      const item = line as LogEntry;

      if (
        !["error", "warn", "info"].includes(item.level) ||
        !["app", "network", "ddp", "files", "e2e", "deeplink"].includes(item.category) ||
        typeof item.message !== "string" ||
        !Number.isSafeInteger(item.time) ||
        item.time < now - maxAge ||
        item.time > now
      ) {
        continue;
      }

      rows.push({
        id: nextId++,
        time: item.time,
        level: item.level,
        category: item.category,
        message: sanitizeLogText(item.message),
        workspace:
          typeof item.workspace === "string" ? sanitizeLogText(item.workspace) : undefined,
        count: Number.isSafeInteger(item.count) && item.count > 0 ? item.count : 1,
      });
    }

    return rows;
  } catch {
    return [];
  }
}

function queueLogWrite() {
  if (!capturing || !hydrated || timer !== undefined) {
    return;
  }

  timer = setTimeout(() => void flushLogHistory(), 1500);
}

export function flushLogHistory() {
  clearTimeout(timer);
  timer = undefined;

  if (!capturing || !hydrated || !logDirty) {
    return saved;
  }

  logDirty = false;
  const now = Date.now();
  const recent = entries().filter((item) => now - item.time <= maxAge);
  let payload = JSON.stringify(recent);

  while (Buffer.byteLength(payload) > 96 * 1024 && recent.length) {
    recent.splice(0, Math.max(1, Math.floor(recent.length / 8)));
    payload = JSON.stringify(recent);
  }

  saved = saved
    .then(() =>
      recent.length
        ? Storage.setItem(logStorageKey, payload)
        : Storage.removeItem(logStorageKey),
    )
    .catch(() => {});
  return saved;
}

interface ErrorEvents {
  addEventListener?: (name: string, handler: () => void) => void;
  removeEventListener?: (name: string, handler: () => void) => void;
}

// Some hosts only deliver component failures via ErrorBoundary. Never
// stringify arbitrary errors or rejected values into the diagnostic report.
export function listenForErrors(host: ErrorEvents) {
  if (!host.addEventListener || !host.removeEventListener) {
    return () => {};
  }

  const error = () => logEvent("error", "app", "Unhandled application error");
  const rejection = () => logEvent("error", "app", "Unhandled promise rejection");
  host.addEventListener("error", error);
  host.addEventListener("unhandledrejection", rejection);

  return () => {
    host.removeEventListener?.("error", error);
    host.removeEventListener?.("unhandledrejection", rejection);
  };
}

export function reportEndpoint(raw: unknown = policy) {
  const target = (raw as { errorReportUrl?: unknown } | null)?.errorReportUrl;

  if (typeof target !== "string") {
    return;
  }

  try {
    const url = new URL(target);

    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    ) {
      return url.href;
    }
  } catch {
    /* An invalid reporting policy disables outbound reports. */
  }

  return;
}

export function errorSummary() {
  const counts: Partial<Record<LogCategory, number>> = {};

  for (const row of entries()) {
    if (row.level === "error") {
      counts[row.category] = Math.min((counts[row.category] ?? 0) + row.count, 1000000);
    }
  }

  return { version: config.version, platform: platform(), counts };
}

export async function sendErrorSummary(
  summary: ReturnType<typeof errorSummary>,
  signal: AbortSignal,
) {
  const url = reportEndpoint();

  if (!url) {
    throw new Error();
  }

  const result = await fetch(url, {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    body: JSON.stringify(summary),
  });

  await result.body?.cancel().catch(() => {});

  if (!result.ok) {
    throw new Error();
  }
}

export function setupLogHistory() {
  cleanup(listenForErrors(globalThis as ErrorEvents));
  const generation = ++logGeneration;
  hydrated = false;
  capturing = true;
  void Storage.getItem(logStorageKey)
    .then((raw) => {
      if (!capturing || generation !== logGeneration) {
        return;
      }

      hydrated = true;
      const preHydrated = entries().length > 0;
      const history = parseLogHistory(raw);
      entries.update((list) => [...history, ...list].slice(-maxEntries));
      if (preHydrated || (raw && !history.length)) {
        logDirty = true;
        queueLogWrite();
      }
    })
    .catch(() => {
      if (!capturing || generation !== logGeneration) {
        return;
      }

      hydrated = true;
      if (entries().length) {
        logDirty = true;
        queueLogWrite();
      }
    });
  cleanup(() => {
    ++logGeneration;
    if (hydrated) {
      void flushLogHistory();
    } else {
      clearTimeout(timer);
      timer = undefined;
    }

    capturing = false;
    hydrated = false;
  });
}
