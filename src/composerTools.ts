import { Clipboard } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { type RichEditorSession, undo, redo, selectAll, insertText } from "nsh/base";
import process from "process";
import { t } from "nsh/i18n";
import { runPrivate } from "./nativeTools";
import type { SidebarGroup } from "./sessions";
import type { Room } from "./protocol";
import { webLink } from "./richText";

const VALID_MENTION_USER_RE = /^[\p{L}\p{M}\p{N}_.-]+$/u;
const RESERVED_MENTION_RE = /^(all|here)$/i;
const SPELL_WORD_RE = /^[a-zA-Z]{2,48}$/;
const SPELL_LINE_RE = /^& [^\n]+? \d+ \d+: (.+)$/m;
const SPELL_ITEM_RE = /^[\p{L}\p{M}' -]{1,72}$/u;
const SPELL_CACHE_MAX = 256;
const spellCache = new Map<string, string[]>();
let hunspellMissing = false;

type MentionGroupItem = {
  kind: "mention";
  value: string;
  label: string;
  insert: string;
  detail: string;
  team: true;
};

let lastMentionKey:
  | { groups: SidebarGroup[]; rooms: Room[]; self: string; result: MentionGroupItem[] }
  | undefined;

export function mentionGroups(groups: SidebarGroup[], rooms: Room[], self: string) {
  if (!groups.length || !rooms.length) {
    return [];
  }

  if (
    lastMentionKey &&
    lastMentionKey.groups === groups &&
    lastMentionKey.rooms === rooms &&
    lastMentionKey.self === self
  ) {
    return lastMentionKey.result;
  }

  const peers = new Map<string, string>();

  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    if (
      r.section === "direct" &&
      r.username &&
      r.username !== self &&
      VALID_MENTION_USER_RE.test(r.username) &&
      !RESERVED_MENTION_RE.test(r.username)
    ) {
      peers.set(r.id, "@" + r.username);
    }
  }

  const result: MentionGroupItem[] = [];

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const seen = new Set<string>();
    const members: string[] = [];

    for (let j = 0; j < g.roomIds.length; j++) {
      const handle = peers.get(g.roomIds[j]);
      if (handle && !seen.has(handle)) {
        seen.add(handle);
        members.push(handle);
      }
    }

    if (!members.length) {
      continue;
    }

    const insert = members.join(" ");
    result.push({
      kind: "mention",
      value: "group-" + g.id,
      label: "@" + g.name,
      insert: insert + " ",
      detail: insert,
      team: true,
    });
  }

  lastMentionKey = { groups, rooms, self, result };
  return result;
}

export function spellings(output: string) {
  const match = SPELL_LINE_RE.exec(output);
  return match
    ? [...new Set(match[1].split(", ").filter((s) => SPELL_ITEM_RE.test(s)))].slice(0, 10)
    : [];
}

async function lookupSpellings(word: string): Promise<string[]> {
  if (hunspellMissing) {
    return [];
  }

  const cached = spellCache.get(word);
  if (cached) {
    spellCache.delete(word);
    spellCache.set(word, cached);
    return cached;
  }

  try {
    const r = await runPrivate(
      "/usr/bin/hunspell",
      ["-a", "-i", "UTF-8"],
      "^" + word + "\n",
      undefined,
      900,
    );

    const list = spellings(r.output);

    if (spellCache.size >= SPELL_CACHE_MAX) {
      const oldest = spellCache.keys().next().value;
      if (oldest !== undefined) {
        spellCache.delete(oldest);
      }
    }

    spellCache.set(word, list);
    return list;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "ENOENT" || code === "ERR_ACCESS_DENIED") {
      hunspellMissing = true;
    }

    return [];
  }
}

export async function editorMenu(
  editor: RichEditorSession,
  allowed: () => boolean,
  alive: () => boolean,
  position: { x: number; y: number },
  spell = true,
) {
  const revision = editor.revision;
  const valid = () => alive() && revision === editor.revision && !editor.composing;
  const editable = () => valid() && allowed();
  const { anchor, head, type } = editor.selection;
  const text =
    type === "all"
      ? editor.textBetween()
      : anchor !== head && anchor != null && head != null
        ? editor.textBetween(Math.min(anchor, head), Math.max(anchor, head))
        : "";
  const url = webLink((editor.getAttributes("link") as { href?: string } | null)?.href);
  let list: string[] = [];

  if (spell && editable() && process.platform === "linux" && SPELL_WORD_RE.test(text)) {
    list = await lookupSpellings(text);
  }

  if (!valid()) {
    return;
  }

  const command = (cmd: Parameters<typeof editor.run>[0]) => () => {
    if (editable()) {
      editor.run(cmd);
      editor.focus();
    }
  };

  const replace = list.map((label) => ({ label, onSelect: command(insertText(label)) }));
  const items: MenuItem[] = [
    ...replace.slice(0, 6),
    ...(replace.length > 6
      ? [{ label: t("composeTools.more"), submenu: replace.slice(6) }]
      : []),
    ...(replace.length ? [{ type: "separator" as const }] : []),
    {
      label: t("composeTools.undo"),
      disabled: !editable() || !editor.undoDepth,
      onSelect: command(undo()),
    },

    {
      label: t("composeTools.redo"),
      disabled: !editable() || !editor.redoDepth,
      onSelect: command(redo()),
    },

    { type: "separator" },
    {
      label: t("composeTools.cut"),
      disabled: !text || !editable(),
      onSelect: () => {
        if (editable()) {
          void Clipboard.writeText(text)
            .then((ok) => {
              if (ok !== "failed") {
                command({ command: "deleteSelection" })();
              }
            })
            .catch(() => {});
        }
      },
    },

    {
      label: t("message.copy"),
      disabled: !text,
      onSelect: () => {
        if (valid()) {
          void Clipboard.writeText(text).catch(() => {});
        }
      },
    },

    ...(url
      ? [
          {
            label: t("room.copyLink"),
            onSelect: () => {
              if (valid()) {
                void Clipboard.writeText(url).catch(() => {});
              }
            },
          },
        ]
      : []),
    {
      label: t("composeTools.paste"),
      disabled: !editable(),
      onSelect: () => {
        if (editable()) {
          void Clipboard.readText()
            .then((v) => {
              if (v) {
                command(insertText(v))();
              }
            })
            .catch(() => {});
        }
      },
    },

    {
      label: t("composeTools.all"),
      disabled: editor.isEmpty,
      onSelect: () => {
        if (valid()) {
          editor.run(selectAll());
        }
      },
    },
  ];

  await Menu.popup(items, position);
}
