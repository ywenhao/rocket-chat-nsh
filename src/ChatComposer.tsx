import { AppComposer } from "./AppTools";
import { authorLabel, messageText } from "./ChatMessageRow";
import { editorMenu, mentionGroups } from "./composerTools";
import { readFile, stat } from "fs/promises";
import {
  batch,
  computed,
  effect,
  cleanup,
  Picker,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
} from "nsh";
import {
  Input,
  RichEditor,
  RichEditorPlugin,
  createRichEditor,
  defineExtension,
  StarterKit,
  Bold,
  Italic,
  Strike,
  Code,
  Select,
  updateAttributes,
  deleteRange,
  setBlockType,
  toggleMark,
  toggleList,
  toggleNode,
  toggleWrap,
  inputRules,
  keymap as editorKeymap,
  first,
  focus,
  selectAll,
  splitListItem,
  markRule,
  wrappingRule,
  setLink,
  setTextSelection,
  unsetLink,
  extendMarkRange,
  chain,
  suggestion,
  replaceSuggestion,
  setSuggestionOpen,
  exitSuggestion,
  type RichEditorPastedFiles,
} from "nsh/base";
import { codeLanguage, messageDocument, messageSource, webLink } from "./richText";
import { EmojiPickerButton, rememberEmoji } from "./EmojiPicker";
import { FileIcon } from "./ImageAttachment";
import { maxAttachmentBytes } from "./images";
import { searchPickerEmojis } from "./reactions";
import { t } from "nsh/i18n";
import { bannerMotion } from "./motion";
import { useDismiss } from "./overlay";
import { linkStyle, palette as c } from "./theme";
import { CaptureAction } from "./Capture";
import { Action, Icon, PresenceDot, Tool } from "./ui";
import { type Room } from "./protocol";
import type { Workspace } from "./workspace";

const mimeByExt: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  json: "application/json",
};

function fileUriToPath(uri: string): string | null {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "file:") {
      return null;
    }

    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[A-Za-z]:\//.test(pathname)) {
      pathname = pathname.slice(1);
    }

    return pathname || null;
  } catch {
    return null;
  }
}

export async function readLocalFileUri(
  uri: string,
  mimeHint?: string,
): Promise<File | "tooLarge" | null> {
  const filePath = fileUriToPath(uri);

  if (!filePath) {
    return null;
  }

  const info = await stat(filePath);

  if (!info.isFile()) {
    return null;
  }

  if (info.size > maxAttachmentBytes) {
    return "tooLarge";
  }

  const bytes = await readFile(filePath);
  const name = filePath.split(/[\\/]/).pop() || "attachment";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const type = mimeHint || mimeByExt[ext] || "application/octet-stream";
  return new File([new Uint8Array(bytes)], name, { type });
}

const codeLanguages = [
  "SQL",
  "JavaScript",
  "TypeScript",
  "TSX",
  "JSX",
  "JSON",
  "HTML",
  "CSS",
  "Python",
  "Go",
  "Rust",
  "Java",
  "C",
  "C++",
  "C#",
  "PHP",
  "Ruby",
  "Kotlin",
  "Swift",
  "Bash",
  "PowerShell",
  "YAML",
  "XML",
  "Markdown",
  "Dockerfile",
  "Diff",
].map((title) => ({ title, value: codeLanguage(title.toLowerCase()) }));

const formats = [
  { icon: "bold", type: "bold", command: toggleMark("bold") },
  { icon: "italic", type: "italic", command: toggleMark("italic") },
  { icon: "strike", type: "strike", command: toggleMark("strike") },
  { icon: "code", type: "code", command: toggleMark("code") },
  { icon: "codeBlock", type: "codeBlock", command: toggleNode("codeBlock", "paragraph") },
  { icon: "list", type: "bulletList", command: toggleList("bulletList", "listItem") },
  { icon: "ordered", type: "orderedList", command: toggleList("orderedList", "listItem") },
  { icon: "quote", type: "blockquote", command: toggleWrap("blockquote") },
] as const;

type SuggestionItem = {
  kind: "mention" | "channel" | "command" | "emoji" | "canned";
  value: string;
  label: string;
  detail?: string;
  insert?: string;
  privateRoom?: boolean;
  team?: boolean;
};

function docStartsWithSlash(
  doc: { content?: { type?: string; text?: string; content?: unknown[] }[] } | null,
): boolean {
  const firstBlock = doc?.content?.find((node) => {
    if (node.type !== "paragraph") {
      return true;
    }

    return Boolean(node.content?.length);
  });

  if (!firstBlock || firstBlock.type !== "paragraph") {
    return false;
  }

  for (const inline of (firstBlock.content ?? []) as { type?: string; text?: string }[]) {
    if (inline.type === "text" && inline.text) {
      const trimmed = inline.text.trimStart();
      if (trimmed) {
        return trimmed.startsWith("/");
      }
    } else if (inline.type && inline.type !== "hardBreak") {
      return false;
    }
  }

  return false;
}

export function Composer(p: {
  w: Workspace;
  room: Room;
  hide: () => void;
  focusTarget: (focus: () => void) => void;
}) {
  const w = p.w;
  const rid = p.room.id;
  const version = w.composerVersion();
  const picker = signal(false);
  const linking = signal(false);
  const address = signal("");
  const remoteSuggestions = signal<SuggestionItem[]>([]);
  const suggestionIndex = signal(0);
  const locked = computed(() => !w.canPost() || w.sending());
  const disabled = computed(
    () =>
      locked() ||
      linking() ||
      (!w.editing() && w.collisions().has("room:" + rid)) ||
      (!w.outgoing() && !w.file() && !w.extraFiles().length),
  );
  const revision = signal(0);
  const contentHeight = signal(0);
  let composing = false;
  let lookupTimer: number | undefined;
  let lookupVersion = 0;
  let lastLookupKey = "";
  let lastOpenKey = "";
  const openState = {
    mention: false,
    channel: false,
    command: false,
    emoji: false,
    canned: false,
  };

  const seenKeys = { mention: 0, channel: 0, command: 0, emoji: 0, canned: 0 };

  const submit = new RichEditorPlugin("chat-submit").captureKeys(
    ["Enter", "Escape", "ArrowUp"],
    (key) => {
      if (!alive || composing || editor.composing) {
        return key === "ArrowUp" ? false : true;
      }

      if (key === "Enter" && !locked() && startCodeFence()) {
        return true;
      }

      const currentSuggestion = activeSuggestion();

      if (key === "ArrowUp") {
        if (
          !editor.isEmpty ||
          currentSuggestion ||
          w.editing() ||
          w.sending() ||
          w.file() ||
          w.extraFiles().length
        ) {
          return false;
        }

        const list = w.items();

        for (let i = list.length - 1; i >= 0; i--) {
          const candidate = list[i];

          if (candidate.uid === w.me.id && w.canEdit(candidate)) {
            w.edit(candidate);
            return true;
          }
        }

        return false;
      }

      if (key === "Escape") {
        if (currentSuggestion) {
          editor.run(exitSuggestion(currentSuggestion.kind));
          return true;
        }

        if (linking()) {
          closeLink();
          return true;
        }

        if (picker()) {
          picker.set(false);
          return true;
        }

        if (w.editing() && !w.sending()) {
          w.cancelEdit();
          return true;
        }

        p.hide();
        return true;
      }

      if (currentSuggestion && currentSuggestion.state.open && suggestions().length > 0) {
        const list = suggestions();
        applySuggestion(list[Math.min(suggestionIndex(), list.length - 1)]);
        return true;
      }

      send();
      return true;
    },
  );

  submit.capturing = true;
  submit.handlePaste((_slice, clipboard) => {
    if (!alive || locked() || editor.isActive("codeBlock") || !clipboard.text.includes("```")) {
      return false;
    }

    const source = clipboard.text.replace(/\r\n?/g, "\n");
    const doc = messageDocument(source);

    if (
      !doc.content?.some((n) => n.type === "codeBlock") ||
      messageSource(doc) !== source.trim()
    ) {
      return false;
    }

    return editor.insertContent(doc.content);
  });
  // Chat owns Enter, suggestions and shortcuts ahead of the native editor keymap.
  const bindings = defineExtension({
    name: "chatBindings",
    priority: 1000,
    addProseMirrorPlugins: () => [
      suggestion({
        key: "mention",
        char: "@",
        captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"],
      }),

      suggestion({
        key: "channel",
        char: "#",
        captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"],
      }),

      suggestion({
        key: "command",
        char: "/",
        captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"],
      }),

      suggestion({
        key: "canned",
        char: "!",
        captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"],
      }),

      suggestion({
        key: "emoji",
        char: ":",
        captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"],
      }),

      submit,
      // Bind Mod-a and Mod-e ahead of the platform defaults so cross-platform
      // Select All and inline-code shortcuts always take precedence over host
      // Ctrl-a/Ctrl-e bindings (especially on macOS).
      editorKeymap({
        "Mod-a": selectAll(),
        "Mod-e": toggleMark("code"),
        "Shift-Enter": first([{ command: "newlineInCode" }, splitListItem("listItem")]),
      }),

      inputRules([
        // Only recognize a delimiter at a word boundary. Keep URLs,
        // identifiers such as file_name_id and "2 * 3 * 4" intact.
        markRule("(?:^|\\s)\\*\\*([^*\\s][^*\\n]*)\\*\\*$", "bold"),
        markRule("(?:^|\\s)\\*([^*\\s][^*\\n]*)\\*$", "bold"),
        markRule("(?:^|\\s)_([^_\\s][^_\\n]*)_$", "italic"),
        markRule("(?:^|\\s)~~([^~\\s][^~\\n]*)~~$", "strike"),
        markRule("(?:^|\\s)~([^~\\s][^~\\n]*)~$", "strike"),
        markRule("`([^`\\n]+)`$", "code"),
        wrappingRule("^>\\s$", "blockquote"),
        wrappingRule("^[-*]\\s$", "bulletList"),
        wrappingRule("^1\\.\\s$", "orderedList"),
      ]),
    ],
  });

  const kit = StarterKit.configure({
    codeBlockHighlight: true,
    // Keep pasted images inside their paragraph. A block would add empty lines
    // to the outgoing text, while file uploads are handled separately.
    image: { inline: true },
    bold: false,
    italic: false,
    strike: false,
    code: false,
    highlight: false,
    typography: false,
    trailingNode: false,
    link: { autolink: false, linkOnPaste: false, openOnClick: false },
  });

  const marks = [Bold, Italic, Strike, Code].map((mark) =>
    mark.extend({ addInputRules: () => [], addPasteRules: () => [] }),
  );

  const editor = createRichEditor({ doc: w.draft(), extensions: [kit, ...marks, bindings] });

  function startCodeFence() {
    const { anchor, head, type } = editor.selection;
    if (type !== "text" || !head || anchor !== head) {
      return false;
    }

    const { start, end, parent } = editor.resolve(head) as {
      start: number;
      end: number;
      parent: string;
    };

    if (parent !== "paragraph" || head !== end || end - start > 51) {
      return false;
    }

    const line = editor.textBetween(start, end);
    const fence = /^```([\w.+#-]{0,48})$/.exec(line);
    if (!fence) {
      return false;
    }

    return editor.run(
      chain([
        deleteRange({ from: start, to: end }),
        setBlockType("codeBlock", { language: codeLanguage(fence[1]) || null }),
      ]),
    );
  }

  const inCodeBlock = computed(() => {
    revision();
    return editor.isActive("codeBlock");
  });

  const isLinkActive = computed(() => {
    revision();
    return editor.isActive("link");
  });

  const language = computed(() => {
    if (!inCodeBlock()) {
      return "";
    }

    revision();
    const attrs = editor.getAttributes("codeBlock") as { language?: string } | null;
    return codeLanguage(attrs?.language);
  });

  const languageItems = computed(() => {
    const value = language();
    const items = [{ value: "", title: t("format.plainText") }, ...codeLanguages];
    if (!items.some((item) => item.value === value)) {
      items.push({ value, title: value });
    }

    return items;
  });

  if (w.draft()) {
    const cursor = w.draftCursor(rid);
    if (!cursor || !editor.run(setTextSelection(cursor.anchor, cursor.head))) {
      editor.run(focus("end"));
    }
  }

  let alive = true;
  const refocus = () => {
    if (alive && !locked() && !composing && !linking()) {
      editor.focus();
    }
  };

  if (w.focusedComposerRoom === rid) {
    p.focusTarget(refocus);
  }

  const activeSuggestion = computed(() => {
    revision();
    if (locked() || editor.isActive("codeBlock")) {
      return null;
    }

    const quick = editor.suggestion("canned");

    if (
      quick?.active &&
      p.room.livechat &&
      w.allowed("view-canned-responses", p.room, w.isLivechatAgent())
    ) {
      return { kind: "canned" as const, state: quick };
    }

    const mention = editor.suggestion("mention");
    if (mention?.active) {
      return { kind: "mention" as const, state: mention };
    }

    const channel = editor.suggestion("channel");
    if (channel?.active) {
      return { kind: "channel" as const, state: channel };
    }

    const command = editor.suggestion("command");
    if (command?.active && docStartsWithSlash(editor.doc)) {
      return { kind: "command" as const, state: command };
    }

    const emoji = editor.suggestion("emoji");
    if (emoji?.active && (emoji.query ?? "").trim().length >= 2) {
      return { kind: "emoji" as const, state: emoji };
    }

    return null;
  });

  const suggestions = computed<SuggestionItem[]>(() => {
    const current = activeSuggestion();
    if (!current) {
      return [];
    }

    const q = (current.state.query ?? "").trim().toLowerCase();
    const seen = new Set<string>();
    const list: SuggestionItem[] = [];
    const push = (item: SuggestionItem) => {
      if (list.length >= 8) {
        return false;
      }

      const key = item.value.toLowerCase();
      if (!key || seen.has(key)) {
        return true;
      }

      if (
        q &&
        !key.includes(q) &&
        !item.label.toLowerCase().includes(q) &&
        !(item.detail ?? "").toLowerCase().includes(q)
      ) {
        return true;
      }

      seen.add(key);
      list.push(item);
      return list.length < 8;
    };

    if (current.kind === "canned") {
      for (const item of remoteSuggestions()) {
        if (item.kind === "canned" && !push(item)) {
          break;
        }
      }
    } else if (current.kind === "mention") {
      if (q) {
        for (const group of mentionGroups(w.groups(), w.rooms(), w.me.profile.username)) {
          // A member name alone must never select the entire group.
          if (group.label.slice(1).toLowerCase().includes(q) && !push(group)) {
            break;
          }
        }
      }

      for (const item of remoteSuggestions()) {
        if (item.kind === "mention" && !push(item)) {
          break;
        }
      }

      if (list.length < 8) {
        for (const m of w.items()) {
          if (
            m.username &&
            !push({
              kind: "mention",
              value: m.username,
              label: "@" + m.username,
              detail: m.author && m.author !== m.username ? m.author : undefined,
            })
          ) {
            break;
          }
        }
      }

      if (list.length < 8) {
        for (const r of w.rooms()) {
          if (
            r.section === "direct" &&
            r.username &&
            !push({
              kind: "mention",
              value: r.username,
              label: "@" + r.username,
              detail: r.name && r.name !== r.username ? r.name : undefined,
            })
          ) {
            break;
          }
        }
      }

      push({ kind: "mention", value: "all", label: "@all", detail: t("mention.all") });
      push({ kind: "mention", value: "here", label: "@here", detail: t("mention.here") });
    } else if (current.kind === "command") {
      for (const cmd of w.commands()) {
        if (
          !push({
            kind: "command",
            value: cmd.command,
            label: "/" + cmd.command + (cmd.params ? " " + cmd.params : ""),
            detail: cmd.description || undefined,
          })
        ) {
          break;
        }
      }
    } else if (current.kind === "emoji") {
      for (const { code: name, glyph } of searchPickerEmojis(q, 8)) {
        if (
          !push({
            kind: "emoji",
            value: name,
            label: `${glyph} :${name}:`,
            insert: glyph,
          })
        ) {
          break;
        }
      }

      if (list.length < 8) {
        for (const custom of w.customEmojis()) {
          if (
            (custom.name.toLowerCase().includes(q) ||
              custom.aliases.some((a) => a.toLowerCase().includes(q))) &&
            !push({
              kind: "emoji",
              value: custom.name,
              label: `:${custom.name}:`,
              insert: `:${custom.name}: `,
            })
          ) {
            break;
          }
        }
      }
    } else {
      for (const r of w.rooms()) {
        if (r.section === "direct") {
          continue;
        }

        const slug = r.slug || r.name;
        if (
          !push({
            kind: "channel",
            value: slug,
            label: "#" + slug,
            detail: r.name !== slug ? r.name : r.topic || undefined,
            privateRoom: r.private,
          })
        ) {
          break;
        }
      }

      if (list.length < 8) {
        for (const item of remoteSuggestions()) {
          if (item.kind === "channel" && !push(item)) {
            break;
          }
        }
      }
    }

    return list;
  });

  function applySuggestion(item: SuggestionItem) {
    if (!alive || locked()) {
      return;
    }

    if (item.kind === "canned") {
      if (item.insert) {
        editor.run(replaceSuggestion(item.insert, "canned"));
      }
    } else if (item.kind === "emoji") {
      const insert = item.insert ?? `:${item.value}: `;
      editor.run(replaceSuggestion(insert, "emoji"));
      rememberEmoji(`:${item.value}:`);
    } else {
      const prefix = item.kind === "mention" ? "@" : item.kind === "command" ? "/" : "#";
      editor.run(replaceSuggestion(item.insert ?? prefix + item.value + " ", item.kind));
    }

    batch(() => {
      remoteSuggestions.set([]);
      suggestionIndex.set(0);
    });

    sync(true);
    editor.focus();
  }

  effect(() => {
    const current = activeSuggestion();

    if (!current) {
      clearTimeout(lookupTimer);
      ++lookupVersion;
      lastLookupKey = "";
      remoteSuggestions.set([]);
      suggestionIndex.set(0);
      return;
    }

    if (current.kind === "command") {
      clearTimeout(lookupTimer);
      ++lookupVersion;
      lastLookupKey = "";
      remoteSuggestions.set([]);
      suggestionIndex.set(0);
      void w.loadCommands();
      return;
    }

    if (current.kind === "emoji") {
      clearTimeout(lookupTimer);
      ++lookupVersion;
      lastLookupKey = "";
      remoteSuggestions.set([]);
      suggestionIndex.set(0);
      void w.loadCustomEmojis();
      return;
    }

    const q = (current.state.query ?? "").trim();
    const key = current.kind + ":" + q;
    if (key === lastLookupKey) {
      return;
    }

    lastLookupKey = key;
    suggestionIndex.set(0);
    clearTimeout(lookupTimer);
    const req = ++lookupVersion;
    const kind = current.kind;
    lookupTimer = setTimeout(() => {
      if (!alive) {
        return;
      }

      if (kind === "canned") {
        void w.client
          .cannedResponses(q)
          .then((items) => {
            if (
              !alive ||
              req !== lookupVersion ||
              w.selected() !== rid ||
              activeSuggestion()?.kind !== "canned"
            ) {
              return;
            }

            remoteSuggestions.set(
              items
                .filter(
                  (item) =>
                    item.shortcut &&
                    item.text &&
                    (!item.departmentId || item.departmentId === p.room.department),
                )
                .map((item) => ({
                  kind: "canned",
                  value: item.shortcut,
                  label: "!" + item.shortcut,
                  detail: item.text,
                  insert: item.text,
                })),
            );
          })
          .catch(() => {
            if (alive && req === lookupVersion) {
              remoteSuggestions.set([]);
            }
          });
      } else if (kind === "mention") {
        const matches: SuggestionItem[] = [];
        const publish = () => {
          if (
            !alive ||
            req !== lookupVersion ||
            w.selected() !== rid ||
            activeSuggestion()?.kind !== "mention"
          ) {
            return;
          }

          remoteSuggestions.set(
            [...matches].sort((a, b) => Number(!!a.team) - Number(!!b.team)),
          );
        };

        void w.client
          .exportRecipients(q)
          .then((users) => {
            matches.push(
              ...users.map((u) => ({
                kind: "mention" as const,
                value: u.username,
                label: "@" + u.username,
                detail: u.name && u.name !== u.username ? u.name : undefined,
              })),
            );

            publish();
          })
          .catch(() => {});
        if (!w.policy().Troubleshoot_Disable_Teams_Mention) {
          void w.client
            .mentionTeams(q)
            .then((teams) => {
              matches.push(
                ...teams.map((team) => ({
                  kind: "mention" as const,
                  team: true,
                  value: team.name,
                  label: "@" + team.name,
                  detail: t("nav.teams"),
                })),
              );

              publish();
            })
            .catch(() => {});
        }
      } else {
        void w.client
          .autocompleteRooms(q)
          .then((rooms) => {
            if (
              !alive ||
              req !== lookupVersion ||
              w.selected() !== rid ||
              activeSuggestion()?.kind !== "channel"
            ) {
              return;
            }

            remoteSuggestions.set(
              rooms.map((r) => ({
                kind: "channel" as const,
                value: r.name,
                label: "#" + r.name,
                detail: r.label !== r.name ? r.label : undefined,
              })),
            );
          })
          .catch(() => {});
      }
    }, 80);
  });

  effect(() => {
    const current = activeSuggestion();
    const list = suggestions();

    if (!current) {
      lastOpenKey = "";
      openState.mention = false;
      openState.channel = false;
      openState.command = false;
      openState.emoji = false;
      openState.canned = false;
      return;
    }

    const openKey = current.kind + ":" + (current.state.query ?? "");

    if (openKey !== lastOpenKey) {
      lastOpenKey = openKey;
      openState[current.kind] = current.state.open;
    }

    const shouldOpen = list.length > 0;

    if (openState[current.kind] !== shouldOpen) {
      openState[current.kind] = shouldOpen;
      editor.run(setSuggestionOpen(shouldOpen, current.kind));
    }
  });

  const unsubscribeRevision = editor.on("revision", ({ revision: next }) => {
    if (!alive) {
      return;
    }

    revision.set(next);
    if (locked()) {
      return;
    }

    const current = activeSuggestion();
    if (!current || current.state.keyCount <= seenKeys[current.kind]) {
      return;
    }

    seenKeys[current.kind] = current.state.keyCount;
    const list = suggestions();
    if (!list.length) {
      return;
    }

    if (current.state.lastKey === "ArrowDown") {
      suggestionIndex.set((suggestionIndex() + 1) % list.length);
    } else if (current.state.lastKey === "ArrowUp") {
      suggestionIndex.set((suggestionIndex() - 1 + list.length) % list.length);
    } else if (current.state.lastKey === "Enter" || current.state.lastKey === "Tab") {
      applySuggestion(list[Math.min(suggestionIndex(), list.length - 1)]);
    }
  });

  cleanup(() => {
    alive = false;
    clearTimeout(lookupTimer);
    w.activity.stopTyping();
    unsubscribeRevision();
    editor.dispose();
    submit.dispose();
    bindings.dispose();
    kit.dispose();
    for (const mark of marks) {
      mark.dispose();
    }
  });

  function sync(changed = false) {
    if (alive && w.selected() === rid && w.composerVersion() === version && !w.sending()) {
      w.draft.set(editor.isEmpty ? null : editor.doc);
      if (changed) {
        w.typing();
      }
    }
  }

  function send() {
    if (
      !alive ||
      locked() ||
      linking() ||
      composing ||
      editor.composing ||
      w.selected() !== rid ||
      version !== w.composerVersion()
    ) {
      return;
    }

    sync();
    if (disabled()) {
      return;
    }

    picker.set(false);
    void w.send();
  }

  function openLink() {
    if (linking()) {
      closeLink();
      return;
    }

    const selection = editor.selection;
    if (selection.type === "text" && selection.anchor === selection.head) {
      editor.run(extendMarkRange("link"));
    }

    const current = editor.getAttributes("link") as { href?: string } | null;
    address.set(current?.href ?? "");
    picker.set(false);
    linking.set(true);
  }

  function closeLink() {
    linking.set(false);
    editor.focus();
  }

  useDismiss(() => linking(), closeLink, 10);
  useDismiss(
    () => Boolean(w.editing()) && !w.sending(),
    () => w.cancelEdit(),
    10,
  );

  function applyLink() {
    const href = webLink(address().trim());
    if (!href || locked()) {
      return;
    }

    const selection = editor.selection;
    if (editor.isActive("link")) {
      editor.run(chain([extendMarkRange("link"), setLink({ href })]));
    } else if (selection.type === "text" && selection.anchor === selection.head) {
      editor.insertContent({
        type: "text",
        text: href,
        marks: [{ type: "link", attrs: { href } }],
      });
    } else {
      editor.run(setLink({ href }));
    }

    closeLink();
  }

  async function pick() {
    if (!w.uploadsEnabled()) {
      return;
    }

    try {
      const pickedList = await Picker.pickFiles({ multiple: true, maxSize: w.uploadLimit() });
      if (!alive || !pickedList.length || w.selected() !== rid || w.sending() || w.editing()) {
        return;
      }

      let anyTooLarge = false;

      for (const picked of pickedList) {
        if (picked.file) {
          w.stageFile(picked.file);
        } else {
          anyTooLarge = true;
        }
      }

      if (anyTooLarge) {
        w.error.set({ key: "error.tooLarge" });
      }
    } catch {
      if (alive) {
        w.error.set({ key: "error.fileRead" });
      }
    }
  }

  async function handlePasteFiles(paste: RichEditorPastedFiles) {
    if (!alive || locked() || w.editing() || !w.uploadsEnabled() || w.selected() !== rid) {
      return;
    }

    if (paste.tooLarge.length > 0 && !paste.files.length && !paste.uris.length) {
      w.error.set({ key: "error.tooLarge" });
      return;
    }

    let tooLarge = paste.tooLarge.length > 0;

    if (paste.files.length) {
      for (const pasted of paste.files) {
        if (pasted.data.byteLength > maxAttachmentBytes) {
          tooLarge = true;
          continue;
        }

        const name = pasted.name || "pasted-image.png";
        const type = pasted.mime || "application/octet-stream";
        w.stageFile(new File([new Uint8Array(pasted.data)], name, { type }));
      }

      if (tooLarge) {
        w.error.set({ key: "error.tooLarge" });
      }

      return;
    }

    if (paste.uris.length) {
      let readFailed = false;

      for (const uri of paste.uris) {
        try {
          const file = await readLocalFileUri(uri);
          if (!alive || w.selected() !== rid || w.sending() || w.editing()) {
            return;
          }

          if (file === "tooLarge") {
            tooLarge = true;
          } else if (file) {
            w.stageFile(file);
          } else {
            readFailed = true;
          }
        } catch {
          readFailed = true;
        }
      }

      if (!alive) {
        return;
      }

      if (tooLarge) {
        w.error.set({ key: "error.tooLarge" });
      } else if (readFailed) {
        w.error.set({ key: "error.fileRead" });
      }
    }
  }

  return (
    <View>
      <If when={activeSuggestion() && suggestions().length > 0}>
        <View
          testID="composer-suggestions"
          style={{
            marginHorizontal: 20,
            marginTop: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c().border,
            backgroundColor: c().paper,
            overflow: "hidden",
          }}
        >
          <Each of={suggestions()} key={(item) => item.kind + ":" + item.value}>
            {(item, index) => {
              const chosen = () =>
                index() === Math.min(suggestionIndex(), suggestions().length - 1);
              return (
                <View
                  role="button"
                  testID={"suggestion-" + item().value}
                  onPress={() => applySuggestion(item())}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    cursor: "pointer",
                    backgroundColor: chosen() ? c().tint : "transparent",
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <If when={item().team}>
                    <Icon name="team" size={13} color={c().muted} />
                  </If>

                  <If
                    when={
                      !item().team &&
                      item().kind === "mention" &&
                      item().value !== "all" &&
                      item().value !== "here"
                    }
                  >
                    <PresenceDot
                      status={w.peerPresenceByUsername(item().value)?.status ?? "offline"}
                    />
                  </If>

                  <If when={item().kind === "channel"}>
                    <Icon
                      name={item().privateRoom ? "hashLock" : "hash"}
                      size={13}
                      color={c().muted}
                    />
                  </If>

                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: chosen() ? c().accent : c().ink,
                    }}
                  >
                    {item().label}
                  </Text>

                  <If when={item().detail}>
                    <Text style={{ flex: 1, fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                      {item().detail}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      <View
        style={{
          marginHorizontal: 20,
          marginTop: 8,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: c().line,
          overflow: "hidden",
          backgroundColor: c().paper,
        }}
        focusWithinStyle={{ borderColor: c().accent }}
      >
        <If when={w.editing() ? null : w.collisions().get("room:" + rid)}>
          {(conflict) => (
            <View style={{ gap: 4, padding: 8, backgroundColor: c().tint }}>
              <Text style={{ fontSize: 13, color: c().ink, numberOfLines: 2 }}>
                {t("composeTools.conflict") +
                  " · " +
                  (messageSource(conflict().doc ?? null) || t("composeTools.empty"))}
              </Text>

              <View style={{ flexDirection: "row", gap: 6 }}>
                <Action
                  id="draft-mine"
                  label={t("composeTools.mine")}
                  action={() => {
                    if (!editor.composing) {
                      w.resolveDraft("room:" + rid, false);
                    }
                  }}
                />

                <Action
                  id="draft-other"
                  label={t("composeTools.other")}
                  action={() => {
                    if (!editor.composing) {
                      w.resolveDraft("room:" + rid, true);
                    }
                  }}
                />
              </View>
            </View>
          )}
        </If>

        <If when={p.w.editing()}>
          <View
            style={{
              flexDirection: "row",
              paddingHorizontal: 10,
              backgroundColor: c().tint,
              alignItems: "center",
            }}
          >
            <Text style={{ flex: 1, fontSize: 13, color: c().accent }}>
              {t("composer.editing")}
            </Text>

            <Tool
              id="cancel-edit"
              label={t("composer.cancel")}
              icon="close"
              action={() => p.w.cancelEdit()}
            />
          </View>
        </If>

        <If when={p.w.quoting()}>
          {(quoted) => {
            const m = bannerMotion();

            return (
              <View
                testID="quote-banner"
                style={{
                  flexDirection: "row",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  gap: 8,
                  backgroundColor: c().panel,
                  borderLeftWidth: 3,
                  borderLeftColor: c().accent,
                  alignItems: "center",
                  ...m.style,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: 12, fontWeight: 600, color: c().accent }}>
                    {p.w.quoteCount() > 1
                      ? t("forward.preview", { count: p.w.quoteCount(), room: p.room.name })
                      : t("quote.replyingTo", { author: authorLabel(quoted(), p.w) })}
                  </Text>

                  <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                    {messageText(quoted()) || quoted().attachment || ""}
                  </Text>
                </View>

                <Tool
                  id="cancel-quote"
                  label={t("quote.cancel")}
                  icon="close"
                  action={() => p.w.cancelQuote()}
                />
              </View>
            );
          }}
        </If>

        <If when={p.w.outbox().some((item) => item.rid === rid)}>
          {() => {
            const m = bannerMotion();

            return (
              <View
                testID="outbox-banner"
                style={{
                  padding: 8,
                  gap: 6,
                  backgroundColor: c().panel,
                  borderBottomWidth: 1,
                  borderBottomColor: c().border,
                  ...m.style,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: 600, color: c().accent }}>
                  {t("queue.title")}
                </Text>

                <Each of={p.w.outbox().filter((item) => item.rid === rid)} key={(q) => q.id}>
                  {(q) => (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text
                        style={{ flex: 1, fontSize: 12, color: c().text, numberOfLines: 1 }}
                      >
                        {q().text}
                      </Text>

                      <Action
                        id={"queue-retry-" + q().id}
                        primary
                        disabled={
                          q().status === "sending" || p.w.cachedOffline() || !p.w.canPost()
                        }
                        label={t("queue.retry")}
                        action={() => void p.w.retryQueued(q())}
                      />

                      <Action
                        disabled={q().status === "sending"}
                        label={t("message.edit")}
                        action={() => p.w.editQueued(q())}
                      />

                      <Action
                        disabled={q().status === "sending"}
                        label={t("message.cancel")}
                        action={() => p.w.cancelQueued(q().id)}
                      />
                    </View>
                  )}
                </Each>
              </View>
            );
          }}
        </If>

        <If when={p.w.uploading()?.rid === rid ? p.w.uploading() : null}>
          {(upload) => (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 12,
              }}
            >
              <Text style={{ flex: 1, fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                {t("composer.uploadProgress", {
                  index: upload().index,
                  total: upload().total,
                  name: upload().name,
                })}
              </Text>

              <If when={upload().percent !== undefined}>
                <Text testID="upload-percent" style={{ fontSize: 12, color: c().ink }}>
                  {upload().percent + "%"}
                </Text>
              </If>

              <Action
                id="cancel-upload"
                label={t("message.cancel")}
                action={() => p.w.cancelUpload()}
              />
            </View>
          )}
        </If>

        <If when={p.w.file()}>
          {(file) => (
            <View
              style={{
                flexDirection: "row",
                paddingHorizontal: 12,
                gap: 8,
                alignItems: "center",
                backgroundColor: c().panel,
              }}
            >
              <FileIcon file={file()} />
              <Input
                testID="attachment-name"
                readonly={locked()}
                accessibilityLabel={t("composer.fileName")}
                value={p.w.fileName()}
                onChange={(e) => p.w.fileName.set(e.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 28,
                  paddingHorizontal: 6,
                  color: c().ink,
                  fontSize: 13,
                  backgroundColor: c().paper,
                  borderRadius: 5,
                }}
              />

              <Input
                testID="attachment-caption"
                accessibilityLabel={t(
                  file().type.startsWith("image/")
                    ? "composer.imageAlt"
                    : "composer.fileCaption",
                )}
                readonly={locked()}
                placeholder={t(
                  file().type.startsWith("image/")
                    ? "composer.imageAlt"
                    : "composer.fileCaption",
                )}
                value={p.w.fileCaption()}
                onChange={(e) => p.w.fileCaption.set(e.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 28,
                  fontSize: 12,
                  color: c().ink,
                  placeholderColor: c().muted,
                  backgroundColor: c().paper,
                  borderWidth: 1,
                  borderColor: c().border,
                  borderRadius: 5,
                  paddingHorizontal: 8,
                }}
              />

              <Tool
                id="clear-attachment"
                label={t("composer.remove")}
                icon="close"
                disabled={locked()}
                action={() => {
                  p.w.file.set(null);
                  p.w.fileName.set("");
                  p.w.fileCaption.set("");
                }}
              />
            </View>
          )}
        </If>

        <Each of={p.w.extraFiles()} key={(item) => item.id}>
          {(item) => (
            <View
              testID={"extra-attachment-" + item().id}
              style={{
                flexDirection: "row",
                paddingHorizontal: 12,
                paddingVertical: 4,
                gap: 8,
                alignItems: "center",
                backgroundColor: c().panel,
                borderTopWidth: 1,
                borderTopColor: c().border,
              }}
            >
              <FileIcon file={item().file} />
              <Input
                testID={"attachment-name-" + item().id}
                readonly={locked()}
                accessibilityLabel={t("composer.fileName")}
                value={item().name}
                onChange={(e) => p.w.updateStagedFile(item().id, { name: e.value })}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 28,
                  paddingHorizontal: 6,
                  color: c().ink,
                  fontSize: 13,
                  backgroundColor: c().paper,
                  borderRadius: 5,
                }}
              />

              <Input
                testID={"attachment-caption-" + item().id}
                accessibilityLabel={t(
                  item().file.type.startsWith("image/")
                    ? "composer.imageAlt"
                    : "composer.fileCaption",
                )}
                placeholder={t(
                  item().file.type.startsWith("image/")
                    ? "composer.imageAlt"
                    : "composer.fileCaption",
                )}
                value={item().description}
                readonly={locked()}
                onChange={(e) => p.w.updateStagedFile(item().id, { description: e.value })}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 28,
                  fontSize: 12,
                  color: c().text,
                  placeholderColor: c().muted,
                  backgroundColor: c().paper,
                  paddingHorizontal: 6,
                  borderRadius: 5,
                }}
              />

              <Tool
                label={t("composer.remove")}
                icon="close"
                disabled={locked()}
                action={() => p.w.removeStagedFile(item().id)}
              />
            </View>
          )}
        </Each>

        <If when={inCodeBlock()}>
          <View
            style={{
              flexDirection: "row",
              paddingHorizontal: 12,
              paddingTop: 6,
              alignItems: "center",
              gap: 8,
            }}
          >
            <Icon name="codeBlock" size={15} color={c().muted} />
            <Select
              testID="code-language"
              accessibilityLabel={t("format.codeLanguage")}
              items={languageItems()}
              value={language()}
              disabled={locked()}
              onChange={({ value }) => {
                if (!alive || locked() || !editor.isActive("codeBlock")) {
                  return;
                }

                editor.run(updateAttributes("codeBlock", { language: value || null }));
                sync(true);
                editor.focus();
              }}
              trigger={
                <View
                  style={{
                    flexDirection: "row",
                    gap: 6,
                    alignItems: "center",
                    paddingHorizontal: 8,
                    height: 26,
                    borderRadius: 6,
                    cursor: "pointer",
                    backgroundColor: c().panel,
                  }}
                >
                  <Text style={{ fontSize: 12, color: c().text, numberOfLines: 1 }}>
                    {languageItems().find((item) => item.value === language())?.title}
                  </Text>

                  <Icon name="down" size={12} color={c().muted} />
                </View>
              }
              popupStyle={{
                backgroundColor: c().paper,
                borderColor: c().border,
                borderWidth: 1,
                borderRadius: 8,
                padding: 4,
                minWidth: 154,
                maxHeight: 260,
              }}
              itemStyle={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                fontSize: 13,
                color: c().text,
                borderRadius: 5,
              }}
            />
          </View>
        </If>

        <RichEditor
          editor={editor}
          testID="composer"
          onContextMenu={(e) => {
            if (!composing) {
              void editorMenu(
                editor,
                () => !locked(),
                () => alive && w.selected() === rid && w.composerVersion() === version,
                e.pagePosition,
                !p.room.encrypted,
              ).catch(() => {});
            }
          }}
          accessibilityLabel={t("composer.message")}
          showOnlyWhenEditable={false}
          editable={!locked()}
          autoFocus={!w.threadSelection && (version > 0 || w.focusedComposerRoom === rid)}
          onFocus={() => {
            w.threadSelection = undefined;
            w.focusedComposerRoom = rid;
            p.focusTarget(refocus);
          }}
          onChange={() => sync(true)}
          onSelectionChange={({ selection }) => {
            if (
              alive &&
              !composing &&
              w.composerVersion() === version &&
              (selection.kind === "text" || selection.kind === "all")
            ) {
              w.rememberCursor(rid, { anchor: selection.anchor, head: selection.head });
            }
          }}
          onBlur={() => w.activity.stopTyping()}
          onCompositionChange={(event) => {
            composing = event.composing;
          }}
          onPasteFiles={({ paste }) => void handlePasteFiles(paste)}
          pasteMaxSize={w.uploadLimit()}
          placeholder={
            p.room.encrypted
              ? t("composer.encrypted")
              : p.room.readonly
                ? t("composer.readonly")
                : t(p.room.section === "direct" ? "composer.direct" : "composer.room", {
                    name: p.room.name,
                  })
          }
          onContentSizeChange={({ contentSize }) =>
            contentHeight.set(Math.ceil(contentSize.height))
          }
          style={{
            height: Math.min(
              windowSize().height < 620 ? 98 : 176,
              Math.max(62, contentHeight() + 16),
            ),
          }}
          styles={{
            root: { color: c().ink, fontSize: 15, paddingHorizontal: 12, paddingVertical: 8 },
            placeholder: { color: c().muted },
            caret: { backgroundColor: c().accent },
            marks: {
              bold: { fontWeight: 700 },
              italic: { fontStyle: "italic" },
              strike: { textDecorationLine: "line-through" },
              code: { color: c().codeText, backgroundColor: c().code, fontFamily: "monospace" },
              link: linkStyle(),
            },

            nodes: {
              codeBlock: {
                color: c().codeText,
                backgroundColor: c().code,
                fontFamily: "monospace",
              },

              blockquote: { borderLeftWidth: 3, borderLeftColor: c().line, paddingLeft: 10 },
            },
          }}
        />

        <If when={linking()}>
          <View style={{ gap: 5, padding: 8, backgroundColor: c().panel }}>
            <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
              <Input
                testID="link-url"
                autoFocus
                value={address()}
                placeholder="https://example.com"
                accessibilityLabel={t("format.url")}
                autoCorrect={false}
                autoCapitalize="none"
                onChange={(e) => address.set(e.value)}
                onSubmit={applyLink}
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: c().ink,
                  placeholderColor: c().muted,
                  backgroundColor: c().paper,
                  fontSize: 14,
                  height: 35,
                  paddingHorizontal: 8,
                  borderRadius: 6,
                }}
              />

              <If when={isLinkActive()}>
                <Action
                  id="unlink"
                  label={t("format.unlink")}
                  action={() => {
                    editor.run(unsetLink());
                    closeLink();
                  }}
                />
              </If>

              <Action
                id="apply-link"
                label={t("format.apply")}
                primary
                disabled={!webLink(address().trim()) || locked()}
                action={applyLink}
              />

              <Tool icon="close" label={t("message.cancel")} action={closeLink} />
            </View>

            <If when={address().trim() && !webLink(address().trim())}>
              <Text style={{ color: c().accent, fontSize: 13 }}>{t("format.invalid")}</Text>
            </If>
          </View>
        </If>

        <View
          style={{
            height: 39,
            paddingHorizontal: 5,
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: c().composer,
          }}
        >
          <EmojiPickerButton
            id="emoji"
            w={w}
            open={picker()}
            disabled={locked() || linking()}
            onOpenChange={(open) => picker.set(open)}
            insert={(text) => {
              editor.insertContent(text, "text");
              sync(true);
              editor.focus();
            }}
          />

          <View
            style={{ backgroundColor: c().line, marginHorizontal: 6, width: 1, height: 18 }}
          />

          <Scroll
            horizontal
            scrollbar={false}
            style={{ flexShrink: 1, minWidth: 0 }}
            contentStyle={{ flexDirection: "row", alignItems: "center" }}
          >
            <Each of={formats}>
              {(f) => {
                const isActive = computed(() => {
                  revision();
                  return editor.isActive(f().type);
                });

                const isDisabled = computed(
                  () => locked() || linking() || (f().type !== "codeBlock" && inCodeBlock()),
                );

                return (
                  <Tool
                    id={"format-" + f().icon}
                    icon={f().icon}
                    label={t(`format.${f().icon}`)}
                    active={isActive()}
                    disabled={isDisabled()}
                    action={() => {
                      editor.run(f().command);
                      editor.focus();
                    }}
                  />
                );
              }}
            </Each>

            <Tool
              id="format-link"
              icon="link"
              label={t("format.link")}
              active={linking() || isLinkActive()}
              disabled={locked() || inCodeBlock()}
              action={openLink}
            />
          </Scroll>

          <AppComposer
            w={w}
            room={p.room}
            getValue={() => w.outgoing()}
            disabled={locked() || !!w.editing()}
          />

          <If when={!p.room.encrypted}>
            <CaptureAction w={w} disabled={locked() || !!w.editing() || w.cachedOffline()} />
          </If>

          <Tool
            id="attach"
            label={t("composer.attach")}
            icon="clip"
            disabled={locked() || !!p.w.editing() || !w.uploadsEnabled()}
            action={pick}
          />

          <View style={{ flex: 1 }} />

          <If
            when={
              windowSize().width > 940 ||
              (p.w.sending() &&
                (p.w.uploading()?.rid === rid || p.w.file() || p.w.extraFiles().length > 0))
            }
          >
            <Text style={{ fontSize: 11, color: c().muted, marginRight: 9 }}>
              {p.w.sending()
                ? t(
                    p.w.uploading()?.rid === rid || p.w.file() || p.w.extraFiles().length > 0
                      ? "composer.uploading"
                      : "composer.sending",
                  )
                : t("composer.newline")}
            </Text>
          </If>

          <Tool
            id="send"
            label={t("composer.send")}
            icon="send"
            color={disabled() ? c().muted : c().accent}
            disabled={disabled()}
            action={send}
          />
        </View>
      </View>
    </View>
  );
}
