import { allPickerEmojis, emojiShortcodeMap, type PickerEmoji } from "./emojiData";

export type ReactionMap = Record<string, { usernames: string[]; names?: string[] }>;

export interface ReactionItem {
  emoji: string;
  glyph: string;
  usernames: string[];
  names?: string[];
  count: number;
  reacted: boolean;
}

export const quickReactions = [
  ":thumbsup:",
  ":heart:",
  ":smile:",
  ":tada:",
  ":rocket:",
  ":fire:",
  ":clap:",
  ":thinking:",
] as const;

export function stripColons(shortcode: string): string {
  return shortcode.startsWith(":") && shortcode.endsWith(":") && shortcode.length > 2
    ? shortcode.slice(1, -1)
    : shortcode;
}

export function reactionGlyph(shortcode: string): string {
  const key = stripColons(shortcode).toLowerCase();
  return emojiShortcodeMap()[key] ?? shortcode;
}

export function shortnameToUnicode(text: string): string {
  if (!text.includes(":")) {
    return text;
  }

  const map = emojiShortcodeMap();
  return text.replace(
    /:([a-zA-Z0-9_+-]+):/g,
    (match, code: string) => map[code.toLowerCase()] ?? match,
  );
}

export function emojiQuery(query: string): string {
  return query
    .trim()
    .replace(/^:|:$/g, "")
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .replace(/(\p{L})-(?=\p{L})/gu, "$1 ")
    .trim();
}

export function searchPickerEmojis(query: string, limit?: number): readonly PickerEmoji[] {
  const all = allPickerEmojis();
  const q = emojiQuery(query);

  if (!q) {
    return limit === undefined ? all : all.slice(0, limit);
  }

  const exact: PickerEmoji[] = [];
  const starts: PickerEmoji[] = [];
  const contains: PickerEmoji[] = [];

  for (const entry of all) {
    const code = emojiQuery(entry.code);
    if (code === q || entry.glyph === q) {
      exact.push(entry);
    } else if (code.startsWith(q)) {
      starts.push(entry);
    } else if (code.includes(q) || emojiQuery(entry.keywords).includes(q)) {
      contains.push(entry);
    }
  }

  return [...exact, ...starts, ...contains].slice(0, limit);
}

export function customEmojiUrl(
  base: string,
  shortcode: string,
  list: readonly { name: string; aliases: string[]; extension: string; version?: string }[],
): string | undefined {
  if (!base || !list.length) {
    return undefined;
  }

  const target = stripColons(shortcode).toLowerCase();

  if (!target) {
    return undefined;
  }

  const match = list.find(
    (item) =>
      item.name.toLowerCase() === target ||
      item.aliases.some((alias) => alias.toLowerCase() === target),
  );

  if (!match?.extension || !/^[a-z0-9]+$/i.test(match.extension)) {
    return undefined;
  }

  return (
    `${base.replace(/\/+$/, "")}/emoji-custom/${encodeURIComponent(match.name)}.${encodeURIComponent(match.extension)}` +
    (match.version ? "?_dc=" + encodeURIComponent(match.version) : "")
  );
}

function unsafeReactionKey(key: string): boolean {
  return !key || key === "__proto__" || key === "constructor" || key === "prototype";
}

export function decodeReactions(value: unknown): ReactionMap | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const result: ReactionMap = {};
  let hasAny = false;

  for (const [emoji, raw] of Object.entries(value as Record<string, unknown>)) {
    if (unsafeReactionKey(emoji) || !raw || typeof raw !== "object") {
      continue;
    }

    const rawObj = raw as { usernames?: unknown; names?: unknown };
    const usernames = rawObj.usernames;
    if (!Array.isArray(usernames)) {
      continue;
    }

    const rawNames = Array.isArray(rawObj.names) ? rawObj.names : undefined;
    const clean: string[] = [];
    const cleanNames: string[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < usernames.length; i++) {
      const u = usernames[i];
      if (typeof u !== "string" || !u || seen.has(u)) {
        continue;
      }

      seen.add(u);
      clean.push(u);

      if (rawNames) {
        const n = rawNames[i];
        cleanNames.push(typeof n === "string" && n.trim() ? n.trim() : "");
      }
    }

    if (!clean.length) {
      continue;
    }

    const hasNames = rawNames && cleanNames.some(Boolean);
    result[emoji] = hasNames ? { usernames: clean, names: cleanNames } : { usernames: clean };
    hasAny = true;
  }

  return hasAny ? result : undefined;
}

export function reactionList(
  reactions: ReactionMap | undefined,
  selfUsername: string,
): ReactionItem[] {
  if (!reactions) {
    return [];
  }

  const list: ReactionItem[] = [];

  for (const [emoji, data] of Object.entries(reactions)) {
    const usernames = data?.usernames ?? [];
    if (!usernames.length) {
      continue;
    }

    const item: ReactionItem = {
      emoji,
      glyph: reactionGlyph(emoji),
      usernames,
      count: usernames.length,
      reacted: !!selfUsername && usernames.includes(selfUsername),
    };

    if (data.names?.length) {
      item.names = data.names;
    }

    list.push(item);
  }

  return list;
}

export function toggleReactionMap(
  reactions: ReactionMap | undefined,
  emoji: string,
  username: string,
  displayName?: string,
): { next: ReactionMap | undefined; shouldReact: boolean } {
  if (unsafeReactionKey(emoji)) {
    return { next: reactions, shouldReact: false };
  }

  const entry = reactions && Object.hasOwn(reactions, emoji) ? reactions[emoji] : undefined;
  const current = entry?.usernames ?? [];
  const currentNames = entry?.names;
  const index = current.indexOf(username);
  const reacted = index >= 0;
  const nextUsers = reacted ? current.filter((u) => u !== username) : [...current, username];
  let nextNames: string[] | undefined;

  if (currentNames?.length) {
    nextNames = reacted
      ? currentNames.filter((_, i) => i !== index)
      : [...currentNames, displayName?.trim() || username];
  }

  const copy: ReactionMap = { ...reactions };

  if (nextUsers.length) {
    copy[emoji] = nextNames?.some(Boolean)
      ? { usernames: nextUsers, names: nextNames }
      : { usernames: nextUsers };
  } else {
    delete copy[emoji];
  }

  return {
    next: Object.keys(copy).length ? copy : undefined,
    shouldReact: !reacted,
  };
}

export interface ReactionTooltipCopy {
  you: (emoji: string) => string;
  youAndUsers: (users: string, emoji: string) => string;
  users: (users: string, emoji: string) => string;
  youAndMore: (users: string, count: number, emoji: string) => string;
  usersAndMore: (users: string, count: number, emoji: string) => string;
}

export function formatReactionTooltip(
  item: ReactionItem,
  selfUsername: string,
  resolveName: (username: string) => string | undefined,
  copy: ReactionTooltipCopy,
): string {
  const others: string[] = [];

  for (let i = 0; i < item.usernames.length; i++) {
    const username = item.usernames[i];
    if (selfUsername && username === selfUsername) {
      continue;
    }

    const named = item.names?.[i]?.trim() || resolveName(username)?.trim();
    others.push(named || "@" + username);
  }

  const emoji = item.emoji;

  if (others.length === 0) {
    if (item.reacted) {
      return copy.you(emoji);
    }

    return copy.users(item.usernames.map((u) => "@" + u).join(", "), emoji);
  }

  if (others.length > 10) {
    const shown = others.slice(0, 10).join(", ");
    const extra = others.length - 10;
    return item.reacted
      ? copy.youAndMore(shown, extra, emoji)
      : copy.usersAndMore(shown, extra, emoji);
  }

  const shown = others.join(", ");
  return item.reacted ? copy.youAndUsers(shown, emoji) : copy.users(shown, emoji);
}
