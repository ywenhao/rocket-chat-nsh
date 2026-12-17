import { signal } from "nsh";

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
  [/(\bauthorization\s*[:=]\s*)(?:(?:Bearer|Basic|Digest)\s+)?[^\s,;'"&]+/gi, "$1[REDACTED]"],
  [/(\b(?:cookie|set-cookie)\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]"],
  [/(\b(?:x-auth-token|rc_token|x-2fa-code)\s*[:=]\s*)([^\s,;'"&]+)/gi, "$1[REDACTED]"],
  [
    /("(?:authToken|token|password|newPassword|currentPassword|private_key|passphrase|secret|code|totp|resume|E2EKey|E2ESuggestedKey|e2eKey)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3",
  ],
  [/([?&](?:token|authToken|rc_token|resumeToken|password|code|pass)=)([^&\s]+)/gi, "$1[REDACTED]"],
  [/((?:https?|wss?):\/\/)([^@/\s]+)@/gi, "$1[REDACTED]@"],
];

export function sanitizeLogText(text: string): string {
  let clean = text;
  for (const [pattern, replacement] of sensitivePatterns) {
    clean = clean.replace(pattern, replacement);
  }
  return clean.slice(0, 1200);
}

export function logEvent(level: LogLevel, category: LogCategory, message: string, workspace?: string) {
  const cleanMessage = sanitizeLogText(message);
  const cleanWorkspace = workspace ? sanitizeLogText(workspace) : undefined;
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
    current.length >= maxEntries ? current.slice(current.length - maxEntries + 1) : current.slice();
  list.push(next);
  entries.set(list);
}

export function logEntries(): LogEntry[] {
  return entries();
}

export function clearLogs() {
  entries.set([]);
}

export function filterLogs(
  list: readonly LogEntry[],
  filter: { level?: LogLevel | "all"; category?: LogCategory | "all"; query?: string },
): LogEntry[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  return list.filter((item) => {
    if (filter.level && filter.level !== "all" && item.level !== filter.level) return false;
    if (filter.category && filter.category !== "all" && item.category !== filter.category) return false;
    if (!q) return true;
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
