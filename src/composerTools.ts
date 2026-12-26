import { Clipboard } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { type RichEditorSession, undo, redo, selectAll, insertText } from "nsh/base";
import process from "process";
import { t } from "nsh/i18n";
import { runPrivate } from "./nativeTools";
import type { SidebarGroup } from "./sessions";
import type { Room } from "./protocol";
import { webLink } from "./richText";

export function mentionGroups(groups: SidebarGroup[], rooms: Room[], self: string) {
  const peers = new Map(
    rooms
      .filter(
        (r) =>
          r.section === "direct" &&
          r.username &&
          r.username !== self &&
          /^[\p{L}\p{M}\p{N}_.-]+$/u.test(r.username) &&
          !/^(all|here)$/i.test(r.username),
      )
      .map((r) => [r.id, "@" + r.username]),
  );

  return groups.flatMap((g) => {
    const members = [
      ...new Set(g.roomIds.map((id) => peers.get(id)).filter((v): v is string => !!v)),
    ];

    if (!members.length) {
      return [];
    }

    const insert = members.join(" ");
    return [
      {
        kind: "mention" as const,
        value: "group-" + g.id,
        label: "@" + g.name,
        insert: insert + " ",
        detail: insert,
        team: true,
      },
    ];
  });
}

export function spellings(output: string) {
  const match = /^& [^\n]+? \d+ \d+: (.+)$/m.exec(output);
  return match
    ? [
        ...new Set(match[1].split(", ").filter((s) => /^[\p{L}\p{M}' -]{1,72}$/u.test(s))),
      ].slice(0, 10)
    : [];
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

  if (spell && editable() && process.platform === "linux" && /^[a-zA-Z]{2,48}$/.test(text)) {
    list = await runPrivate(
      "/usr/bin/hunspell",
      ["-a", "-i", "UTF-8"],
      "^" + text + "\n",
      undefined,
      900,
    )
      .then((r) => spellings(r.output))
      .catch(() => []);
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
