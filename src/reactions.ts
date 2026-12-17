export type ReactionMap = Record<string, { usernames: string[] }>;

interface ReactionItem {
  emoji: string;
  glyph: string;
  usernames: string[];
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

const emojiMap: Record<string, string> = {
  ":thumbsup:": "👍",
  ":+1:": "👍",
  ":thumbsdown:": "👎",
  ":-1:": "👎",
  ":heart:": "❤️",
  ":smile:": "😄",
  ":grinning:": "😀",
  ":joy:": "😂",
  ":laughing:": "😆",
  ":blush:": "😊",
  ":wink:": "😉",
  ":tada:": "🎉",
  ":rocket:": "🚀",
  ":fire:": "🔥",
  ":clap:": "👏",
  ":thinking:": "🤔",
  ":eyes:": "👀",
  ":100:": "💯",
  ":sparkles:": "✨",
  ":pray:": "🙏",
  ":ok_hand:": "👌",
  ":wave:": "👋",
  ":sob:": "😭",
  ":sweat_smile:": "😅",
  ":white_check_mark:": "✅",
  ":check:": "✅",
  ":x:": "❌",
  ":warning:": "⚠️",
  ":star:": "⭐",
  ":partying_face:": "🥳",
};

export function reactionGlyph(shortcode: string): string {
  return emojiMap[shortcode.toLowerCase()] ?? shortcode;
}

export function decodeReactions(value: unknown): ReactionMap | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: ReactionMap = {};
  let hasAny = false;
  for (const [emoji, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!emoji || !raw || typeof raw !== "object") continue;
    const usernames = (raw as { usernames?: unknown }).usernames;
    if (!Array.isArray(usernames)) continue;
    const clean = [...new Set(usernames.filter((u): u is string => typeof u === "string" && !!u))];
    if (!clean.length) continue;
    result[emoji] = { usernames: clean };
    hasAny = true;
  }
  return hasAny ? result : undefined;
}

export function reactionList(reactions: ReactionMap | undefined, selfUsername: string): ReactionItem[] {
  if (!reactions) return [];
  const list: ReactionItem[] = [];
  for (const [emoji, data] of Object.entries(reactions)) {
    const usernames = data?.usernames ?? [];
    if (!usernames.length) continue;
    list.push({
      emoji,
      glyph: reactionGlyph(emoji),
      usernames,
      count: usernames.length,
      reacted: !!selfUsername && usernames.includes(selfUsername),
    });
  }
  return list;
}

export function toggleReactionMap(
  reactions: ReactionMap | undefined,
  emoji: string,
  username: string,
): { next: ReactionMap | undefined; shouldReact: boolean } {
  const current = reactions?.[emoji]?.usernames ?? [];
  const reacted = current.includes(username);
  const nextUsers = reacted ? current.filter((u) => u !== username) : [...current, username];
  const copy: ReactionMap = { ...reactions };
  if (nextUsers.length) copy[emoji] = { usernames: nextUsers };
  else delete copy[emoji];
  return {
    next: Object.keys(copy).length ? copy : undefined,
    shouldReact: !reacted,
  };
}
