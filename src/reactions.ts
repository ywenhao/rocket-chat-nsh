import {
  allPickerEmojis,
  emojiShortcodeMap,
  releaseEmojiPickerData,
  type PickerEmoji,
} from "./emojiData";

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

const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g;
const QUERY_EDGE_COLON_RE = /^:|:$/g;
const QUERY_SPACE_RE = /[_\s]+/g;
const QUERY_HYPHEN_RE = /(\p{L})-(?=\p{L})/gu;
const EXT_RE = /^[a-z0-9]+$/i;
const EMPTY_REACTIONS: ReactionItem[] = [];

type CustomEmojiEntry = {
  name: string;
  aliases: string[];
  extension: string;
  version?: string;
};

let searchIndex: { entry: PickerEmoji; code: string; keywords: string }[] | undefined;

function pickerSearchIndex() {
  if (!searchIndex) {
    searchIndex = allPickerEmojis().map((entry) => ({
      entry,
      code: emojiQuery(entry.code),
      keywords: emojiQuery(entry.keywords),
    }));
  }

  return searchIndex;
}

const customEmojiCache = new WeakMap<
  readonly CustomEmojiEntry[],
  { base: string; map: Map<string, string> }
>();

export function releaseEmojiPickerCache() {
  searchIndex = undefined;
  releaseEmojiPickerData();
}

export function shortnameToUnicode(text: string): string {
  const first = text.indexOf(":");
  if (first < 0 || text.indexOf(":", first + 1) < 0) {
    return text;
  }

  let map: Record<string, string> | undefined;

  return text.replace(SHORTCODE_RE, (match, code: string) => {
    map ??= emojiShortcodeMap();
    return map[code.toLowerCase()] ?? match;
  });
}

export function emojiQuery(query: string): string {
  return query
    .trim()
    .replace(QUERY_EDGE_COLON_RE, "")
    .toLowerCase()
    .replace(QUERY_SPACE_RE, " ")
    .replace(QUERY_HYPHEN_RE, "$1 ")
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
  const index = pickerSearchIndex();

  for (let i = 0; i < index.length; i++) {
    const item = index[i];
    if (item.code === q || item.entry.glyph === q) {
      exact.push(item.entry);

      if (limit !== undefined && exact.length >= limit) {
        return exact.slice(0, limit);
      }
    } else if (item.code.startsWith(q)) {
      starts.push(item.entry);
    } else if (
      (limit === undefined || exact.length + starts.length + contains.length < limit) &&
      (item.code.includes(q) || item.keywords.includes(q))
    ) {
      contains.push(item.entry);
    }
  }

  const combined = [...exact, ...starts, ...contains];
  return limit === undefined ? combined : combined.slice(0, limit);
}

export function customEmojiUrl(
  base: string,
  shortcode: string,
  list: readonly CustomEmojiEntry[],
): string | undefined {
  if (!base || !list.length) {
    return undefined;
  }

  const target = stripColons(shortcode).toLowerCase();

  if (!target) {
    return undefined;
  }

  const normalizedBase = base.replace(/\/+$/, "");
  let cached = customEmojiCache.get(list);

  if (!cached || cached.base !== normalizedBase) {
    const map = new Map<string, string>();

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const validUrl =
        item.extension && EXT_RE.test(item.extension)
          ? `${normalizedBase}/emoji-custom/${encodeURIComponent(item.name)}.${encodeURIComponent(item.extension)}` +
            (item.version ? "?_dc=" + encodeURIComponent(item.version) : "")
          : "";
      const nameKey = item.name.toLowerCase();

      if (!map.has(nameKey)) {
        map.set(nameKey, validUrl);
      }

      for (let j = 0; j < item.aliases.length; j++) {
        const aliasKey = item.aliases[j].toLowerCase();
        if (!map.has(aliasKey)) {
          map.set(aliasKey, validUrl);
        }
      }
    }

    cached = { base: normalizedBase, map };
    customEmojiCache.set(list, cached);
  }

  const found = cached.map.get(target);
  return found || undefined;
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
    return EMPTY_REACTIONS;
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

  return list.length ? list : EMPTY_REACTIONS;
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
  const shownList: string[] = [];
  let extra = 0;

  for (let i = 0; i < item.usernames.length; i++) {
    const username = item.usernames[i];
    if (selfUsername && username === selfUsername) {
      continue;
    }

    if (shownList.length < 10) {
      const named = item.names?.[i]?.trim() || resolveName(username)?.trim();
      shownList.push(named || "@" + username);
    } else {
      extra++;
    }
  }

  const emoji = item.emoji;

  if (shownList.length === 0) {
    if (item.reacted) {
      return copy.you(emoji);
    }

    return copy.users(item.usernames.map((u) => "@" + u).join(", "), emoji);
  }

  const shown = shownList.join(", ");

  if (extra > 0) {
    return item.reacted
      ? copy.youAndMore(shown, extra, emoji)
      : copy.usersAndMore(shown, extra, emoji);
  }

  return item.reacted ? copy.youAndUsers(shown, emoji) : copy.users(shown, emoji);
}
