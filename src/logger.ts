import config from "../nsh.json";
import policy from "./overridden-settings.json";
import { readFile, stat } from "fs/promises";
import { platform } from "os";
import process from "process";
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
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
    "[REDACTED_PRIVATE_KEY]",
  ],
  [/(\/(?:login-token|saml|_saml|_cas|reset-password|invite)\/)[^?\s#/"']+/gi, "$1[REDACTED]"],
  [/(\/(?:mailer\/unsubscribe)\/)[^\s?#]+/gi, "$1[REDACTED]"],
  [
    /([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Signature|sig|signature|secret|access_token|refresh_token|auth|ticket|key|otp|totp)=)[^&\s#]*/gi,
    "$1[REDACTED]",
  ],

  [
    /(\b(?:passphrase|p12Passphrase|p12Base64|keyPem|password|ldapPass|crowdPassword|credentialSecret|secret|authToken|resumeToken|credentialToken|loginCode|loginToken|saml_idp_credentialToken|access_token|refresh_token|private_key|privateKey|suggestedE2EKey|apiKey)\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&]+)/gi,
    "$1[REDACTED]",
  ],

  [
    /(\b(?:proxy-)?authorization\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:(?:Bearer|Basic|Digest)\s+)?[^\s,;'"&]+)/gi,
    "$1[REDACTED]",
  ],

  [/(\b(?:cookie|set-cookie)\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]"],
  [
    /(\b(?:x-auth-token|rc_token|x-2fa-code)\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;'"&]+)/gi,
    "$1[REDACTED]",
  ],

  [
    /("(?:authToken|token|password|ldapPass|crowdPassword|credentialSecret|newPassword|currentPassword|private_key|privateKey|keyPem|p12Passphrase|p12Base64|passphrase|secret|code|totp|credentialToken|loginCode|loginToken|saml_idp_credentialToken|resume|E2EKey|E2ESuggestedKey|e2eKey|suggestedE2EKey|X-Amz-Security-Token)"\s*:\s*")((?:\\.|[^"\\])*)("|$)/gi,
    "$1[REDACTED]$3",
  ],

  [
    /([?&](?:token|authToken|rc_token|resumeToken|credentialToken|loginCode|loginToken|saml_idp_credentialToken|password|code|pass)=)([^&\s#]+)/gi,
    "$1[REDACTED]",
  ],

  [
    /("(?:x-auth-token|x-2fa-code|authorization|proxy-authorization|cookie|set-cookie|access_token|refresh_token|apiKey|resumeToken|k|d|p|q|dp|dq|qi)"\s*:\s*")((?:\\.|[^"\\])*)("|$)/gi,
    "$1[REDACTED]$3",
  ],

  [/((?:https?|wss?):\/\/)([^/\s]+)@/gi, "$1[REDACTED]@"],
];

const SANITIZE_TRIGGER_RE = /[:=/]|-----BEGIN/i;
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
  runtimeFileStats.clear();
  rotatedRecordCache.clear();
  const now = Date.now();
  runtimeCursor =
    runtimeCursor && runtimeCursor.time >= now
      ? { time: runtimeCursor.time + 1, count: 0 }
      : { time: now, count: 0 };
  runtimeCursorLoaded = true;
  if (capturing) {
    void persistRuntimeCursor(runtimeCursor);
  }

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
const runtimeLogCursorKey = "runtimeLogCursor:v1";
const maxAge = 7 * 24 * 60 * 60 * 1000;
const maxRuntimeLogBytes = 6 * 1024 * 1024;
const maxRuntimeContinuationLines = 4;
const RUNTIME_LOG_HEADER_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(ERROR|WARN|INFO|DEBUG|TRACE)\s+([^:\s]+):\s*(.*)$/;
const RUNTIME_JS_ERROR_RE = /^(?:uncaught exception|unhandled rejection)\b/i;

export interface RuntimeLogCursor {
  time: number;
  count: number;
}

export interface ParsedRuntimeError {
  time: number;
  target: string;
  message: string;
}

let capturing = false;
let hydrated = false;
let logGeneration = 0;
let timer: number | undefined;
let saved: Promise<void> = Promise.resolve();
let runtimeCursor: RuntimeLogCursor | null = null;
let runtimeCursorLoaded = false;
let runtimeSyncInFlight: Promise<number> | null = null;
const runtimeFileStats = new Map<string, { size: number; mtimeMs: number }>();
const rotatedRecordCache = new Map<
  string,
  { size: number; mtimeMs: number; records: ParsedRuntimeError[] }
>();

export function runtimeLogPath(): string | null {
  return typeof process.logFile === "string" && process.logFile.trim() ? process.logFile : null;
}

export function rotatedLogPath(logFile: string): string {
  if (/\.log$/i.test(logFile)) {
    return logFile.replace(/\.log$/i, ".1.log");
  }

  return `${logFile}.1`;
}

function parseRuntimeCursor(raw: string | null): RuntimeLogCursor {
  if (!raw) {
    return { time: 0, count: 0 };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<RuntimeLogCursor> | null;
    const time =
      typeof parsed?.time === "number" && Number.isSafeInteger(parsed.time) && parsed.time >= 0
        ? parsed.time
        : 0;
    const count =
      typeof parsed?.count === "number" &&
      Number.isSafeInteger(parsed.count) &&
      parsed.count >= 0
        ? parsed.count
        : 0;
    return { time, count };
  } catch {
    return { time: 0, count: 0 };
  }
}

function persistRuntimeCursor(cursor: RuntimeLogCursor): Promise<void> {
  return Storage.setItem(runtimeLogCursorKey, JSON.stringify(cursor)).catch(() => {});
}

export function parseRuntimeLogErrors(content: string, now = Date.now()): ParsedRuntimeError[] {
  const results: ParsedRuntimeError[] = [];
  let pending: { stamp: string; target: string; lines: string[] } | null = null;

  const flush = () => {
    if (!pending) {
      return;
    }

    const current = pending;
    pending = null;
    const parsedTime = Date.parse(current.stamp);

    if (
      !Number.isSafeInteger(parsedTime) ||
      parsedTime < now - maxAge ||
      parsedTime > now + 60_000
    ) {
      return;
    }

    const joined = current.lines.join(" | ");
    results.push({
      time: parsedTime,
      target: current.target,
      message: sanitizeLogText(`[runtime:${current.target}] ${joined}`),
    });
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const match = RUNTIME_LOG_HEADER_RE.exec(rawLine);

    if (match) {
      flush();
      const [, stamp, level, target, body] = match;
      const normalizedTarget = target.toLowerCase();
      const bodyText = body.trim();
      const isRuntimeError =
        level === "ERROR" &&
        (normalizedTarget === "panic" ||
          (normalizedTarget === "js" && RUNTIME_JS_ERROR_RE.test(bodyText)));

      if (isRuntimeError && bodyText) {
        pending = { stamp, target: normalizedTarget, lines: [bodyText] };
      }

      continue;
    }

    if (pending && pending.lines.length <= maxRuntimeContinuationLines) {
      const trimmed = rawLine.trim();
      if (trimmed) {
        pending.lines.push(trimmed);
      }
    }
  }

  flush();
  return results;
}

export function filterNewRuntimeErrors(
  records: readonly ParsedRuntimeError[],
  cursor: RuntimeLogCursor,
): { fresh: ParsedRuntimeError[]; nextCursor: RuntimeLogCursor } {
  const fresh: ParsedRuntimeError[] = [];
  let nextTime = cursor.time;
  let nextCount = cursor.count;
  let seenAtCursorTime = 0;

  for (const record of records) {
    if (record.time < cursor.time) {
      continue;
    }

    if (record.time === cursor.time) {
      seenAtCursorTime++;
      if (seenAtCursorTime <= cursor.count) {
        continue;
      }

      fresh.push(record);
      nextTime = record.time;
      nextCount = seenAtCursorTime;
      continue;
    }

    fresh.push(record);

    if (record.time === nextTime) {
      nextCount++;
    } else if (record.time > nextTime) {
      nextTime = record.time;
      nextCount = 1;
    }
  }

  return { fresh, nextCursor: { time: nextTime, count: nextCount } };
}

function appendRuntimeEntries(records: readonly ParsedRuntimeError[]) {
  if (!records.length) {
    return;
  }

  const list = entries().slice();
  const maxNow = Date.now();

  for (const record of records) {
    const entryTime = Math.min(record.time, maxNow);
    const last = list[list.length - 1];

    if (
      last &&
      last.level === "error" &&
      last.category === "app" &&
      last.workspace === undefined &&
      last.message === record.message
    ) {
      list[list.length - 1] = {
        ...last,
        time: Math.max(last.time, entryTime),
        count: last.count + 1,
      };
      continue;
    }

    list.push({
      id: nextId++,
      time: entryTime,
      level: "error",
      category: "app",
      message: record.message,
      count: 1,
    });
  }

  const trimmed = list.length > maxEntries ? list.slice(list.length - maxEntries) : list;
  logDirty = true;
  entries.set(trimmed);
  queueLogWrite();
}

async function runRuntimeLogSync(options?: {
  logFile?: string | null;
  now?: number;
  cursor?: RuntimeLogCursor;
}): Promise<number> {
  const customFile = options?.logFile !== undefined;
  const targetFile = customFile ? options.logFile : runtimeLogPath();

  if (!targetFile) {
    return 0;
  }

  const generation = logGeneration;
  let cursor: RuntimeLogCursor;

  if (options?.cursor) {
    cursor = { ...options.cursor };
  } else {
    if (!runtimeCursorLoaded) {
      const raw = await Storage.getItem(runtimeLogCursorKey).catch(() => null);
      if (generation !== logGeneration) {
        return 0;
      }

      runtimeCursor = parseRuntimeCursor(raw);
      runtimeCursorLoaded = true;
    }

    cursor = runtimeCursor ?? { time: 0, count: 0 };
  }

  const rotated = rotatedLogPath(targetFile);
  const skipUnchanged = !options?.cursor;

  let currentStat: { size: number; mtimeMs: number } | null = null;
  try {
    const info = await stat(targetFile);
    if (info.isFile() && info.size > 0 && info.size <= maxRuntimeLogBytes) {
      currentStat = { size: info.size, mtimeMs: info.mtimeMs };
    }
  } catch {
    currentStat = null;
  }

  let rotatedStat: { size: number; mtimeMs: number } | null = null;
  if (rotated !== targetFile) {
    try {
      const info = await stat(rotated);
      if (
        info.isFile() &&
        info.size > 0 &&
        info.size <= maxRuntimeLogBytes &&
        (cursor.time === 0 || info.mtimeMs >= cursor.time - 1000)
      ) {
        rotatedStat = { size: info.size, mtimeMs: info.mtimeMs };
      }
    } catch {
      rotatedStat = null;
    }
  }

  if (!currentStat && !rotatedStat) {
    return 0;
  }

  const prevCurrent = runtimeFileStats.get(targetFile);
  const prevRotated = runtimeFileStats.get(rotated);
  const currentUnchanged =
    !currentStat ||
    (prevCurrent !== undefined &&
      prevCurrent.size === currentStat.size &&
      prevCurrent.mtimeMs === currentStat.mtimeMs);
  const rotatedUnchanged =
    !rotatedStat ||
    (prevRotated !== undefined &&
      prevRotated.size === rotatedStat.size &&
      prevRotated.mtimeMs === rotatedStat.mtimeMs);

  if (skipUnchanged && currentUnchanged && rotatedUnchanged) {
    return 0;
  }

  const records: ParsedRuntimeError[] = [];

  if (rotatedStat) {
    const cachedRotated = rotatedRecordCache.get(rotated);

    if (
      cachedRotated &&
      cachedRotated.size === rotatedStat.size &&
      cachedRotated.mtimeMs === rotatedStat.mtimeMs
    ) {
      const checkNow = options?.now ?? Date.now();
      for (const rec of cachedRotated.records) {
        if (rec.time >= checkNow - maxAge && rec.time <= checkNow + 60_000) {
          records.push(rec);
        }
      }
    } else {
      try {
        const content = await readFile(rotated, "utf8");
        const nowAfterRead = options?.now ?? Date.now();
        const parsedRotated = parseRuntimeLogErrors(content, nowAfterRead);
        runtimeFileStats.set(rotated, rotatedStat);
        rotatedRecordCache.set(rotated, {
          size: rotatedStat.size,
          mtimeMs: rotatedStat.mtimeMs,
          records: parsedRotated,
        });
        records.push(...parsedRotated);
      } catch {
        /* Ignore unreadable rotated log. */
      }
    }
  }

  if (currentStat) {
    try {
      const content = await readFile(targetFile, "utf8");
      const nowAfterRead = options?.now ?? Date.now();
      runtimeFileStats.set(targetFile, currentStat);
      records.push(...parseRuntimeLogErrors(content, nowAfterRead));
    } catch {
      /* Ignore unreadable active log. */
    }
  }

  if (generation !== logGeneration) {
    return 0;
  }

  const { fresh, nextCursor } = filterNewRuntimeErrors(records, cursor);

  if (!options?.cursor) {
    const advanced =
      nextCursor.time > cursor.time ||
      (nextCursor.time === cursor.time && nextCursor.count > cursor.count);

    if (advanced) {
      runtimeCursor = nextCursor;
      runtimeCursorLoaded = true;
      if (capturing || !customFile) {
        await persistRuntimeCursor(nextCursor);
      }
    }
  }

  if (fresh.length) {
    appendRuntimeEntries(fresh);
  }

  return fresh.length;
}

export function syncRuntimeLogFile(options?: {
  logFile?: string | null;
  now?: number;
  cursor?: RuntimeLogCursor;
}): Promise<number> {
  if (options?.logFile !== undefined || options?.cursor !== undefined) {
    return runRuntimeLogSync(options);
  }

  if (runtimeSyncInFlight) {
    return runtimeSyncInFlight;
  }

  const task = runRuntimeLogSync(options).finally(() => {
    if (runtimeSyncInFlight === task) {
      runtimeSyncInFlight = null;
    }
  });
  runtimeSyncInFlight = task;
  return task;
}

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
  runtimeCursor = null;
  runtimeCursorLoaded = false;
  runtimeSyncInFlight = null;
  runtimeFileStats.clear();
  rotatedRecordCache.clear();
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

      void syncRuntimeLogFile();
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

      void syncRuntimeLogFile();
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
    runtimeCursor = null;
    runtimeCursorLoaded = false;
    runtimeSyncInFlight = null;
    runtimeFileStats.clear();
    rotatedRecordCache.clear();
  });
}
