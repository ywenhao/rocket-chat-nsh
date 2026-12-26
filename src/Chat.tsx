import { AppComposer, ExternalTools, AppForm, MessageBlocks } from "./AppTools";
import { editorMenu, mentionGroups } from "./composerTools";
import { localStamp, formatLocalTime, formatLocalDate } from "./language";
import { readFile, stat } from "fs/promises";
import {
  Clipboard,
  Image,
  computed,
  effect,
  type ListRef,
  type InputRef,
  type Signal,
  keymap,
  cleanup,
  createMotion,
  List,
  Picker,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import {
  Dialog,
  Input,
  Popover,
  RichEditor,
  TextView,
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
  type TextViewDocument,
} from "nsh/base";
import {
  codeLanguage,
  displayMessage,
  messageDocument,
  messageSource,
  webLink,
} from "./richText";
import { activityText } from "./activity";
import { EmojiPicker, EmojiPickerButton, emojiPopupStyle, rememberEmoji } from "./EmojiPicker";
import { ExportPanel, panelWidth, useExportSelection } from "./ExportPanel";
import { selectable } from "./export";
import { FileAttachment, FileIcon, ImageAttachment, SealedAttachment } from "./ImageAttachment";
import { imageURL, maxAttachmentBytes } from "./images";
import { MessageAuthor, MessageInline, RemovalNotice } from "./MessageInline";
import { copyableMessageText } from "./permissions";
import {
  customEmojiUrl,
  formatReactionTooltip,
  reactionList,
  searchPickerEmojis,
} from "./reactions";
import {
  ForwardDialog,
  MembersPanel,
  PinnedPanel,
  ServerSearchPanel,
  StarredPanel,
  TeamInfoPanel,
  UserCardDialog,
  type RoomTool,
} from "./RoomPanels";
import { t } from "nsh/i18n";
import { focusedWindow } from "nsh/desktop";
import { messageDensity } from "./desktop";
import {
  DiscussionsPanel,
  E2EDialog,
  MentionsPanel,
  ReadReceiptsDialog,
  ReportMessageDialog,
  RoomFilesPanel,
  RoomSettingsPanel,
  TeamChannelsPanel,
  VideoConfPanel,
} from "./EnterprisePanels";
import { formatSystemMessage } from "./systemMessages";
import {
  backdropMotion,
  bannerMotion,
  colorTransition,
  dialogBackdrop,
  hoverBarMotion,
  playPop,
  pressTransition,
  TypingDots,
} from "./motion";
import { roomIcon } from "./Navigation";
import { useDismiss } from "./overlay";
import { ThreadPanel } from "./ThreadPanel";
import { linkStyle, palette as c } from "./theme";
import { openMessageLink, openWeb } from "./ExternalLinks";
import { CaptureAction } from "./Capture";
import { CalendarPanel } from "./CalendarPanel";
import {
  Action,
  authorName,
  Avatar,
  Icon,
  PresenceDot,
  RoleBadge,
  Tip,
  Tool,
  useMainPopup,
  type Glyph,
} from "./ui";
import {
  messageQuotes,
  quoteLink,
  reason,
  stripLeadingQuote,
  type Message,
  type Room,
} from "./protocol";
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

async function readLocalFileUri(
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

function timeLabel(ts: number) {
  if (!ts) {
    return "";
  }
  const now = new Date();
  const date = new Date(ts);
  const prefix = now.toDateString() === date.toDateString() ? "" : formatLocalDate(date) + " ";
  return prefix + formatLocalTime(date);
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

function Composer(p: {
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
  const locked = () => !w.canPost() || w.sending();
  const disabled = () =>
    locked() ||
    linking() ||
    (!w.editing() && w.collisions().has("room:" + rid)) ||
    (!w.outgoing() && !w.file() && !w.extraFiles().length);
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
  const active = (type: string) => {
    revision();
    return editor.isActive(type);
  };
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
  const language = computed(() => {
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
    if (command?.active && messageSource(editor.doc).trimStart().startsWith("/")) {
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
      const key = item.value.toLowerCase();
      if (!key || seen.has(key)) {
        return;
      }
      if (
        q &&
        !key.includes(q) &&
        !item.label.toLowerCase().includes(q) &&
        !(item.detail ?? "").toLowerCase().includes(q)
      ) {
        return;
      }
      seen.add(key);
      list.push(item);
    };
    if (current.kind === "canned") {
      for (const item of remoteSuggestions()) {
        if (item.kind === "canned") {
          push(item);
        }
      }
    } else if (current.kind === "mention") {
      if (q) {
        for (const group of mentionGroups(w.groups(), w.rooms(), w.me.profile.username)) {
          // A member name alone must never select the entire group.
          if (group.label.slice(1).toLowerCase().includes(q)) {
            push(group);
          }
        }
      }
      for (const item of remoteSuggestions()) {
        if (item.kind === "mention") {
          push(item);
        }
      }
      for (const m of w.items()) {
        if (m.username) {
          push({
            kind: "mention",
            value: m.username,
            label: "@" + m.username,
            detail: m.author && m.author !== m.username ? m.author : undefined,
          });
        }
      }
      for (const r of w.rooms()) {
        if (r.section === "direct" && r.username) {
          push({
            kind: "mention",
            value: r.username,
            label: "@" + r.username,
            detail: r.name && r.name !== r.username ? r.name : undefined,
          });
        }
      }
      push({ kind: "mention", value: "all", label: "@all", detail: t("mention.all") });
      push({ kind: "mention", value: "here", label: "@here", detail: t("mention.here") });
    } else if (current.kind === "command") {
      for (const cmd of w.commands()) {
        push({
          kind: "command",
          value: cmd.command,
          label: "/" + cmd.command + (cmd.params ? " " + cmd.params : ""),
          detail: cmd.description || undefined,
        });
      }
    } else if (current.kind === "emoji") {
      for (const { code: name, glyph } of searchPickerEmojis(q, 8)) {
        push({
          kind: "emoji",
          value: name,
          label: `${glyph} :${name}:`,
          insert: glyph,
        });
      }
      for (const custom of w.customEmojis()) {
        if (
          custom.name.toLowerCase().includes(q) ||
          custom.aliases.some((a) => a.toLowerCase().includes(q))
        ) {
          push({
            kind: "emoji",
            value: custom.name,
            label: `:${custom.name}:`,
            insert: `:${custom.name}: `,
          });
        }
      }
    } else {
      for (const r of w.rooms()) {
        if (r.section === "direct") {
          continue;
        }
        const slug = r.slug || r.name;
        push({
          kind: "channel",
          value: slug,
          label: "#" + slug,
          detail: r.name !== slug ? r.name : r.topic || undefined,
          privateRoom: r.private,
        });
      }
      for (const item of remoteSuggestions()) {
        if (item.kind === "channel") {
          push(item);
        }
      }
    }
    return list.slice(0, 8);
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
    remoteSuggestions.set([]);
    suggestionIndex.set(0);
    sync(true);
    editor.focus();
  }
  effect(() => {
    const current = activeSuggestion();
    if (!current) {
      clearTimeout(lookupTimer);
      lastLookupKey = "";
      remoteSuggestions.set([]);
      suggestionIndex.set(0);
      return;
    }
    if (current.kind === "command") {
      void w.loadCommands();
      return;
    }
    if (current.kind === "emoji") {
      void w.loadCustomEmojis();
      suggestionIndex.set(0);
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
            if (!alive || req !== lookupVersion) {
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
        <If when={active("codeBlock")}>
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
              <If when={active("link")}>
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
              {(f) => (
                <Tool
                  id={"format-" + f().icon}
                  icon={f().icon}
                  label={t(`format.${f().icon}`)}
                  active={active(f().type)}
                  disabled={
                    locked() || linking() || (f().type !== "codeBlock" && active("codeBlock"))
                  }
                  action={() => {
                    editor.run(f().command);
                    editor.focus();
                  }}
                />
              )}
            </Each>
            <Tool
              id="format-link"
              icon="link"
              label={t("format.link")}
              active={linking() || active("link")}
              disabled={locked() || active("codeBlock")}
              action={openLink}
            />
          </Scroll>
          <AppComposer
            w={w}
            room={p.room}
            value={w.outgoing()}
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
              (p.w.sending() && (p.w.file() || p.w.extraFiles().length > 0))
            }
          >
            <Text style={{ fontSize: 11, color: c().muted, marginRight: 9 }}>
              {p.w.sending()
                ? t(
                    p.w.file() || p.w.extraFiles().length > 0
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

function Body(p: {
  message: Message;
  text: string;
  mentions?: Message["mentions"];
  w: Workspace;
  openUser?: (username: string) => void;
}) {
  const document = computed(() => displayMessage(p.text));
  async function open(url: string) {
    await openMessageLink(p.w, url);
  }
  return (
    <TextView
      document={document()}
      contextMenu={[{ id: "copy" }, { id: "copyLink" }, { id: "openLink" }]}
      onTaskPress={
        p.w.canEdit(p.message)
          ? (e) => void p.w.toggleTask(p.message, e.index, e.checked)
          : undefined
      }
      links="report"
      onLinkPress={(e) => void open(e.url)}
      renderCustom={(node) => (
        <MessageInline node={node} mentions={p.mentions} w={p.w} openUser={p.openUser} />
      )}
      selectable
      styles={{
        root: { fontSize: 14, lineHeight: 20, color: c().text },
        paragraph: { marginVertical: 0, color: c().text, lineHeight: 20 },
        strong: { fontWeight: 700 },
        link: linkStyle(),
        code: { color: c().codeText, backgroundColor: c().code, fontFamily: "monospace" },
        codeBlock: {
          backgroundColor: c().paper,
          borderColor: c().border,
          borderRadius: 2,
          marginVertical: 3,
        },
        codeBlockCode: { color: c().codeText, fontFamily: "monospace" },
        blockquote: {
          borderLeftColor: c().line,
          borderLeftWidth: 3,
          paddingLeft: 10,
          marginVertical: 2,
        },
        list: { marginVertical: 0 },
        listMarker: { color: c().muted },
      }}
    />
  );
}

function authorLabel(message: Message, workspace: Workspace) {
  const actor = message.removedBy;
  if (actor && actor.uid !== workspace.me.id) {
    return (
      actor.author ||
      (actor.username && (workspace.displayNameOf(actor.username) || actor.username)) ||
      ""
    );
  }
  return authorName(actor ?? message, workspace.me);
}

function messageText(message: Message) {
  const sys = formatSystemMessage(message);
  if (sys) {
    return sys;
  }
  return message.placeholder ? t(message.placeholder) : message.text;
}

function formatDateDivider(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((today - target) / 86_400_000);
  if (diffDays === 0) {
    return t("date.today");
  }
  if (diffDays === 1) {
    return t("date.yesterday");
  }
  return formatLocalDate(date, true);
}

function splitTextLinks(text: string): { text: string; url?: string }[] {
  const parts: { text: string; url?: string }[] = [];
  const regex = /https?:\/\/[^\s<>()]+/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push({ text: text.slice(last, match.index) });
    }
    let raw = match[0];
    let suffix = "";
    while (raw.length > 8 && /[.,;:!?)}\]]$/.test(raw)) {
      suffix = raw.slice(-1) + suffix;
      raw = raw.slice(0, -1);
    }
    const safe = webLink(raw);
    parts.push(safe ? { text: raw, url: safe } : { text: raw });
    if (suffix) {
      parts.push({ text: suffix });
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    parts.push({ text: text.slice(last) });
  }
  return parts.length ? parts : [{ text }];
}

function InlineLinkText(p: {
  text: string;
  color: string;
  fontSize?: number;
  singleLine?: boolean;
  maxLines?: number;
  onError?: () => void;
}) {
  const size = p.fontSize ?? 13;
  async function open(url: string) {
    const res = await openWeb(url).catch(() => ({ opened: false }));
    if (!res.opened) {
      p.onError?.();
    }
  }
  if (p.singleLine) {
    const line = computed((): TextViewDocument => {
      const text = p.text.replace(/\s+/g, " ").trim();
      const parsed = displayMessage(text);
      if (parsed.blocks.length === 1 && parsed.blocks[0].type === "paragraph") {
        return parsed;
      }
      return {
        blocks: [
          {
            type: "paragraph",
            content: splitTextLinks(text).map(({ text, url }) => {
              const span = { type: "text" as const, text };
              return url ? { type: "link", url, content: [span] } : span;
            }),
          },
        ],
      };
    });
    return (
      <TextView
        document={line()}
        onLinkPress={(e) => {
          const url = webLink(e.url);
          if (url) {
            void open(url);
          }
        }}
        styles={{
          root: { fontSize: size, color: p.color },
          paragraph: {
            marginVertical: 0,
            fontSize: size,
            color: p.color,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          },
          link: linkStyle(),
        }}
      />
    );
  }
  const segments = computed(() => splitTextLinks(p.text));
  return (
    <If
      when={segments().every((s) => !s.url)}
      else={
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          <Each of={segments()} key={(_, i) => String(i)}>
            {(seg) => (
              <If
                when={seg().url}
                else={
                  <Text
                    style={{
                      fontSize: size,
                      color: p.color,
                      flexShrink: 0,
                    }}
                  >
                    {seg().text}
                  </Text>
                }
              >
                {(url) => (
                  <View
                    role="link"
                    onPress={() => void open(url())}
                    tooltip={<Tip text={url()} placement="bottom" maxWidth={360} />}
                    style={{ cursor: "pointer", flexShrink: 0 }}
                  >
                    <Text
                      style={{
                        fontSize: size,
                        ...linkStyle(),
                      }}
                    >
                      {seg().text}
                    </Text>
                  </View>
                )}
              </If>
            )}
          </Each>
        </View>
      }
    >
      <Text
        style={{
          fontSize: size,
          color: p.color,
          numberOfLines: p.maxLines === undefined ? 2 : p.maxLines || undefined,
          flexShrink: 1,
        }}
      >
        {p.text}
      </Text>
    </If>
  );
}

function Row(p: {
  message: Message;
  room: Room;
  w: Workspace;
  remove: () => void;
  selecting: boolean;
  selected: boolean;
  highlighted: boolean;
  firstUnread: boolean;
  dateLabel?: string;
  toggle: () => void;
  jump: (id: string) => void;
  openThread: (message: Message) => void;
  openForward: (message: Message) => void;
  openUser: (username: string) => void;
  onReport: (message: Message) => void;
  onReceipts: (message: Message) => void;
  onDiscuss: (message: Message) => void;
}) {
  const author = () => authorLabel(p.message, p.w);
  const messageTime = () => (p.message.time ? formatLocalTime(p.message.time) : "");
  const images = computed(() => {
    const base = p.w.client.base;
    return p.message.images
      ? p.message.images.filter((image) => imageURL(base, image.url))
      : [];
  });
  const files = computed(() => {
    const base = p.w.client.base;
    return p.message.files ? p.message.files.filter((file) => imageURL(base, file.url)) : [];
  });
  const quotes = computed(() => messageQuotes(p.message));
  const reactions = computed(() => reactionList(p.message.reactions, p.w.me.profile.username));
  const showTranslated = signal(false);
  const translating = signal(false);
  const translatedText = () => {
    const tr = p.message.translations;
    if (!tr) {
      return "";
    }
    const lang = p.room.autoTranslateLanguage;
    if (lang && tr[lang]) {
      return tr[lang];
    }
    return Object.values(tr)[0] || "";
  };
  const text = () => {
    if (showTranslated() && translatedText()) {
      return translatedText();
    }
    return messageText(p.message);
  };
  const displayText = () => (quotes().length ? stripLeadingQuote(text()) : text());
  const copyText = () => copyableMessageText(p.message, displayText());
  const hover = signal(false);
  const reacting = signal(false);
  const moreOpen = signal(false);
  useMainPopup(reacting, () => reacting.set(false));
  useMainPopup(moreOpen, () => moreOpen.set(false));
  useDismiss(reacting, () => reacting.set(false), 18);
  useDismiss(moreOpen, () => moreOpen.set(false), 18);
  const copied = signal(false);
  let lastMessageId = p.message.id;
  effect(() => {
    const id = p.message.id;
    if (id !== lastMessageId) {
      lastMessageId = id;
      clearTimeout(timeout);
      showTranslated.set(false);
      translating.set(false);
      hover.set(false);
      reacting.set(false);
      moreOpen.set(false);
      copied.set(false);
    }
  });
  const mine = () => p.message.uid === p.w.me.id;
  const starred = () => p.w.isStarred(p.message);
  const following = () => (p.message.replies ?? []).includes(p.w.me.id);
  const isSystem = () => Boolean(p.message.systemType && p.message.systemType !== "e2e");
  const canReact = () => !p.room.encrypted && !p.message.placeholder && !isSystem();
  effect(() => {
    if (reactions().some((r) => r.glyph === r.emoji)) {
      void p.w.loadCustomEmojis();
    }
  });
  interface MessageMenuEntry {
    id: string;
    label: string;
    icon: Glyph;
    filled?: boolean;
    color?: string;
    danger?: boolean;
    action: () => void;
  }
  const menuSections = computed(() => {
    const closeAnd = (fn: () => void) => () => {
      moreOpen.set(false);
      fn();
    };
    const communication: MessageMenuEntry[] = [];
    if (
      !mine() &&
      p.message.username &&
      p.room.section !== "direct" &&
      !p.message.placeholder
    ) {
      communication.push({
        id: "reply-dm",
        label: t("message.replyDm"),
        icon: "replyDm",
        action: closeAnd(() => {
          void p.w.replyInDirect(p.message).catch((e: unknown) => {
            if (alive) {
              p.w.error.set(reason(e));
            }
          });
        }),
      });
    }
    if (!p.room.encrypted && !p.message.placeholder && !p.message.tmid && !isSystem()) {
      communication.push({
        id: "start-discussion",
        label: t("discussions.start"),
        icon: "discussion",
        action: closeAnd(() => p.onDiscuss(p.message)),
      });
    }

    const interaction: MessageMenuEntry[] = [];
    if (!p.room.encrypted && !p.message.placeholder && !p.message.tmid && !isSystem()) {
      interaction.push({
        id: "follow-msg",
        label: following() ? t("message.unfollow") : t("message.follow"),
        icon: "bell",
        action: closeAnd(() => void p.w.toggleFollowThread(p.message)),
      });
    }
    if (p.w.canPin(p.message)) {
      interaction.push({
        id: "pin",
        label: p.message.pinned ? t("message.unpin") : t("message.pin"),
        icon: "pin",
        color: p.message.pinned ? c().accent : undefined,
        action: closeAnd(() => void p.w.togglePin(p.message)),
      });
    }
    if (p.w.canStar(p.message)) {
      interaction.push({
        id: "star",
        label: starred() ? t("message.unstar") : t("message.star"),
        icon: "star",
        filled: starred(),
        color: starred() ? "#e2951a" : undefined,
        action: closeAnd(() => void p.w.toggleStar(p.message)),
      });
    }
    if (!mine() && !p.message.placeholder) {
      interaction.push({
        id: "mark-unread",
        label: t("message.markUnread"),
        icon: "flag",
        action: closeAnd(() => void p.w.markMessageUnread(p.message)),
      });
    }
    if (canReact()) {
      interaction.push({
        id: "react-menu",
        label: t("message.reactions"),
        icon: "smile",
        action: () => {
          moreOpen.set(false);
          reacting.set(true);
        },
      });
    }
    if (!p.room.encrypted && !p.message.placeholder && !isSystem() && p.message.text) {
      interaction.push({
        id: "translate-msg",
        label: t(showTranslated() ? "extra.showOriginal" : "extra.translate"),
        icon: "translate",
        color: showTranslated() ? c().accent : undefined,
        action: closeAnd(() => void toggleTranslate()),
      });
    }

    const duplication: MessageMenuEntry[] = [];
    if (!p.message.placeholder) {
      duplication.push({
        id: "copy-link",
        label: t("message.copyLink"),
        icon: "link",
        action: closeAnd(() => void copy(quoteLink(p.w.client.base, p.room, p.message.id))),
      });
    }
    if (copyText()) {
      duplication.push({
        id: "copy-text",
        label: t("message.copyText"),
        icon: "copy",
        action: closeAnd(() => void copy(copyText())),
      });
    }
    if (!p.message.placeholder) {
      duplication.push({
        id: "read-receipts",
        label: t("message.readReceipts"),
        icon: "check",
        action: closeAnd(() => p.onReceipts(p.message)),
      });
    }

    if (!isSystem() && !p.message.placeholder) {
      for (const a of p.w.apps.available("messageAction", p.room, !!p.message.tmid)) {
        interaction.push({
          id: "message-app-" + a.appId + "/" + a.actionId,
          label: a.labelI18n,
          icon: "more",
          action: closeAnd(() => void p.w.apps.start(a, p.room.id, p.message)),
        });
      }
    }
    const management: MessageMenuEntry[] = [];
    if (p.w.canEdit(p.message)) {
      management.push({
        id: "edit",
        label: t("message.edit"),
        icon: "edit",
        action: closeAnd(() => p.w.edit(p.message)),
      });
    }
    if (!mine() && !p.message.placeholder) {
      management.push({
        id: "report-msg",
        label: t("message.report"),
        icon: "report",
        danger: true,
        action: closeAnd(() => p.onReport(p.message)),
      });
    }
    if (p.w.canDelete(p.message)) {
      management.push({
        id: "delete",
        label: t("message.delete"),
        icon: "trash",
        danger: true,
        action: closeAnd(p.remove),
      });
    }

    return [communication, interaction, duplication, management].filter(
      (group) => group.length > 0,
    );
  });
  let timeout: number | undefined;
  let alive = true;
  cleanup(() => {
    alive = false;
    clearTimeout(timeout);
  });
  async function toggleTranslate() {
    if (translating()) {
      return;
    }
    if (showTranslated()) {
      showTranslated.set(false);
      return;
    }
    if (translatedText()) {
      showTranslated.set(true);
      return;
    }
    const id = p.message.id;
    translating.set(true);
    try {
      const updated = await p.w.translateMessage(p.message, p.room.autoTranslateLanguage);
      if (
        alive &&
        p.message.id === id &&
        updated?.translations &&
        Object.keys(updated.translations).length
      ) {
        showTranslated.set(true);
      }
    } catch (e) {
      if (alive) {
        p.w.error.set(reason(e));
      }
    } finally {
      if (alive && p.message.id === id) {
        translating.set(false);
      }
    }
  }
  async function copy(value: string) {
    if (!value) {
      return;
    }
    const id = p.message.id;
    if ((await Clipboard.writeText(value)) === "failed") {
      if (alive) {
        p.w.error.set({ key: "error.copyFailed" });
      }
      return;
    }
    if (!alive || p.message.id !== id) {
      return;
    }
    copied.set(true);
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      if (alive && p.message.id === id) {
        copied.set(false);
      }
    }, 1000);
  }
  return (
    <View>
      <If when={p.dateLabel}>
        <View
          testID="date-divider"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 20,
            paddingVertical: 8,
          }}
        >
          <View style={{ flex: 1, height: 1, backgroundColor: c().border }} />
          <View
            style={{
              paddingHorizontal: 10,
              paddingVertical: 2,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: c().border,
              backgroundColor: c().panel,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: 600, color: c().muted }}>
              {p.dateLabel}
            </Text>
          </View>
          <View style={{ flex: 1, height: 1, backgroundColor: c().border }} />
        </View>
      </If>
      <If when={p.firstUnread}>
        <View
          testID="unread-divider"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 20,
            paddingVertical: 4,
          }}
        >
          <View style={{ flex: 1, height: 1, backgroundColor: c().accent }} />
          <Text style={{ fontSize: 11, fontWeight: 600, color: c().accent }}>
            {t("room.unreadDivider")}
          </Text>
          <View style={{ flex: 1, height: 1, backgroundColor: c().accent }} />
        </View>
      </If>
      <If when={p.message.systemType === "rm"}>
        <View
          testID={"message-" + p.message.id}
          style={{ paddingHorizontal: 20 }}
          hoverStyle={{ backgroundColor: c().panel }}
        >
          <RemovalNotice w={p.w} message={p.message} openUser={p.openUser} />
        </View>
      </If>
      <If when={isSystem() && p.message.systemType !== "rm"}>
        <View
          testID={"message-" + p.message.id}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 20,
            paddingVertical: 4,
          }}
        >
          <View style={{ width: 37, alignItems: "flex-end" }}>
            <Icon name="info" size={14} color={c().muted} />
          </View>
          <Text style={{ flex: 1, fontSize: 13, color: c().muted, fontStyle: "italic" }}>
            {displayText() || author()}
          </Text>
          <Text
            testID={"message-time-" + p.message.id}
            style={{ fontSize: 11, color: c().muted }}
            tooltip={<Tip text={localStamp(p.message.time)} />}
          >
            {messageTime()}
          </Text>
        </View>
      </If>
      <If when={!isSystem()}>
        <View
          testID={"message-" + p.message.id}
          onMouseEnter={() => hover.set(true)}
          onMouseLeave={() => {
            hover.set(false);
          }}
          onContextMenu={() => {
            if (p.selecting || !menuSections().length) {
              return;
            }
            hover.set(true);
            reacting.set(false);
            moreOpen.set(true);
          }}
          hoverStyle={{ backgroundColor: c().panel }}
          style={{
            flexDirection: "row",
            paddingHorizontal: p.selecting ? 12 : 20,
            gap: 12,
            paddingVertical: messageDensity() === "compact" ? 3 : 7,
            backgroundColor: p.selected || p.highlighted ? c().tint : "transparent",
            ...colorTransition(220),
          }}
        >
          <If when={p.selecting}>
            <View
              style={{
                width: 18,
                height: 18,
                borderRadius: 5,
                marginTop: 2,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
                borderColor: p.selected ? c().solid : c().line,
                backgroundColor: p.selected ? c().solid : c().paper,
              }}
            >
              <If when={p.selected}>
                <Icon name="check" color="#ffffff" size={15} />
              </If>
            </View>
          </If>
          <View
            role={p.message.username ? "button" : undefined}
            onPress={p.message.username ? () => p.openUser(p.message.username!) : undefined}
            style={{ cursor: p.message.username ? "pointer" : "default" }}
          >
            <Avatar
              name={author()}
              size={37}
              square
              src={
                p.message.uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(p.message.username)
              }
            />
          </View>
          <View style={{ flex: 1, gap: 3, minWidth: 0 }} selectable>
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}
            >
              <MessageAuthor
                id={p.message.id}
                name={author()}
                username={p.message.username}
                mine={mine()}
                openUser={p.openUser}
              />
              <If when={p.w.workspaceRolesOf(p.message.uid).length > 0}>
                {() => {
                  const roles = () => p.w.workspaceRolesOf(p.message.uid);
                  return (
                    <RoleBadge
                      testID={"workspace-roles-" + p.message.id}
                      roles={roles()}
                      label={t("message.workspaceRoles", { roles: roles().join(", ") })}
                    />
                  );
                }}
              </If>
              <If when={p.w.roomRolesOf(p.message.uid).length > 0}>
                {() => {
                  const roles = () => p.w.roomRolesOf(p.message.uid);
                  return (
                    <RoleBadge
                      testID={"room-roles-" + p.message.id}
                      roles={roles()}
                      label={t("message.roomRoles", { roles: roles().join(", ") })}
                    />
                  );
                }}
              </If>
              <If when={p.message.bot}>
                <RoleBadge roles={[t("message.bot")]} label={t("message.bot")} />
              </If>
              <Text
                testID={"message-time-" + p.message.id}
                style={{ fontSize: 12, color: c().muted }}
                tooltip={
                  <Tip
                    text={
                      localStamp(p.message.time) +
                      (p.message.edited
                        ? " · " +
                          t("message.editedDetail", {
                            time: localStamp(p.message.editedAt ?? p.message.updated),
                            user: p.message.editedBy ? "@" + p.message.editedBy : author(),
                          })
                        : "")
                    }
                  />
                }
              >
                {messageTime() +
                  (p.message.decrypted ? " · 🔒" : "") +
                  (p.message.edited ? " · " + t("message.edited") : "") +
                  (p.message.pinned ? " · " + t("message.pinned") : "") +
                  (starred() ? " · " + t("message.starred") : "")}
              </Text>
            </View>
            <If when={p.message.tmid}>
              {(parentId) => (
                <View
                  role="button"
                  testID={"thread-context-" + p.message.id}
                  onPress={() => {
                    const id = parentId();
                    const rid = p.message.rid;
                    const existing = p.w.items().find((m) => m.id === id);
                    if (existing) {
                      p.openThread(existing);
                      return;
                    }
                    void p.w.client
                      .getMessage(id)
                      .then(async (fetched) => {
                        if (
                          !alive ||
                          p.w.selected() !== rid ||
                          !fetched ||
                          fetched.rid !== rid
                        ) {
                          return;
                        }
                        let root = fetched;
                        if (p.room.encrypted && fetched.encryptedRaw) {
                          const plain = await p.w.e2e.openMessage(
                            rid,
                            fetched.encryptedRaw,
                            p.w.client.base,
                          );
                          if (!alive || p.w.selected() !== rid) {
                            return;
                          }
                          if (plain && (plain.text || plain.sealed)) {
                            root = {
                              ...fetched,
                              ...plain,
                              placeholder: undefined,
                              decrypted: true,
                            };
                          }
                        }
                        p.openThread(root);
                      })
                      .catch((e: unknown) => {
                        if (alive) {
                          p.w.error.set(reason(e));
                        }
                      });
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                    alignSelf: "flex-start",
                  }}
                >
                  <Icon name="thread" size={12} color={c().accent} />
                  <Text style={{ fontSize: 11, fontWeight: 600, color: c().accent }}>
                    {t("thread.repliedToThread")}
                  </Text>
                </View>
              )}
            </If>
            <Each of={quotes()} key={(q, i) => (q.id || "quote") + "-" + i}>
              {(q) => (
                <View
                  testID={"quoted-" + (q().id || "quote")}
                  role="button"
                  onPress={() => q().id && p.jump(q().id)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    gap: 2,
                    borderRadius: 6,
                    borderLeftWidth: 3,
                    borderLeftColor: c().accent,
                    backgroundColor: c().panel,
                    cursor: q().id ? "pointer" : "default",
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <If when={q().author || q().ts}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <If when={q().author}>
                        <Text style={{ fontSize: 12, fontWeight: 600, color: c().ink }}>
                          {q().author}
                        </Text>
                      </If>
                      <If when={q().ts}>
                        {(ts) => (
                          <Text style={{ fontSize: 11, color: c().muted }}>
                            {formatLocalTime(ts())}
                          </Text>
                        )}
                      </If>
                    </View>
                  </If>
                  <Text style={{ fontSize: 13, color: c().muted, numberOfLines: 2 }}>
                    {q().text || t("message.attachment")}
                  </Text>
                </View>
              )}
            </Each>
            <If when={p.message.blocks?.length && !p.room.encrypted}>
              <MessageBlocks w={p.w} message={p.message} />
            </If>
            <If when={displayText()}>
              <Body
                message={p.message}
                text={displayText()}
                mentions={p.message.mentions}
                w={p.w}
                openUser={p.openUser}
              />
            </If>
            <If when={p.message.drid}>
              {(drid) => (
                <View
                  testID={"discussion-card-" + p.message.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: c().border,
                    backgroundColor: c().panel,
                    alignSelf: "flex-start",
                    maxWidth: 420,
                  }}
                >
                  <Icon name="discussion" size={16} color={c().accent} />
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: c().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {t("discussions.messagesCount", { count: p.message.dcount ?? 0 })}
                    </Text>
                  </View>
                  <Action
                    id={"open-discussion-" + drid()}
                    label={t("discussions.open")}
                    action={() => p.w.select(drid())}
                  />
                </View>
              )}
            </If>
            <Each of={p.message.sealed ?? []} key={(file) => file.fileId}>
              {(file) => <SealedAttachment w={p.w} rid={p.message.rid} file={file()} />}
            </Each>
            <Each of={images()} key={(image) => image.url}>
              {(image) => <ImageAttachment w={p.w} image={image()} />}
            </Each>
            <Each of={files()} key={(file) => file.url}>
              {(file) => <FileAttachment w={p.w} file={file()} />}
            </Each>
            <If
              when={p.message.attachment !== undefined && !images().length && !files().length}
            >
              <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
                <Icon name="clip" size={15} color={c().muted} />
                <Text style={{ color: c().muted, fontSize: 13, numberOfLines: 1 }}>
                  {p.message.attachment || t("message.attachment")}
                </Text>
              </View>
            </If>
            <Each of={p.message.urls ?? []} key={(u) => u.url}>
              {(preview) => {
                const collapsed = signal(false);
                return (
                  <View
                    testID={"url-preview-" + p.message.id}
                    style={{
                      borderLeftWidth: 3,
                      borderLeftColor: c().line,
                      borderRadius: 6,
                      backgroundColor: c().panel,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      gap: 3,
                      maxWidth: 460,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text
                        style={{ fontSize: 11, color: c().muted, flex: 1, numberOfLines: 1 }}
                      >
                        {preview().host}
                      </Text>
                      <View
                        role="button"
                        onPress={() => collapsed.update((v) => !v)}
                        style={{ cursor: "pointer", paddingHorizontal: 4 }}
                      >
                        <Text style={{ fontSize: 11, color: c().muted }}>
                          {collapsed() ? t("preview.expand") : t("preview.collapse")}
                        </Text>
                      </View>
                    </View>
                    <If when={!collapsed()}>
                      <View
                        role="link"
                        onPress={() => void openWeb(preview().url).catch(() => {})}
                        style={{ cursor: "pointer" }}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            ...linkStyle(),
                            numberOfLines: 2,
                          }}
                        >
                          {preview().title}
                        </Text>
                      </View>
                      <If when={preview().description}>
                        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 3 }}>
                          {preview().description}
                        </Text>
                      </If>
                    </If>
                  </View>
                );
              }}
            </Each>
            <Each
              of={p.message.richAttachments ?? []}
              key={(_, i) => p.message.id + "-rich-" + i}
            >
              {(att) => (
                <View
                  testID={"rich-attachment-" + p.message.id}
                  style={{
                    borderLeftWidth: 3,
                    borderLeftColor: att().color || c().accent,
                    borderRadius: 6,
                    backgroundColor: c().panel,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    gap: 4,
                    maxWidth: 480,
                  }}
                >
                  <If when={att().authorName}>
                    <Text style={{ fontSize: 12, fontWeight: 600, color: c().muted }}>
                      {att().authorName}
                    </Text>
                  </If>
                  <If when={att().title}>
                    <View
                      role={att().titleLink ? "link" : undefined}
                      onPress={
                        att().titleLink
                          ? () => void openWeb(att().titleLink!).catch(() => {})
                          : undefined
                      }
                      style={{ cursor: att().titleLink ? "pointer" : "default" }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          ...(att().titleLink ? linkStyle() : { color: c().ink }),
                        }}
                      >
                        {att().title}
                      </Text>
                    </View>
                  </If>
                  <If when={att().text}>
                    <Text style={{ fontSize: 13, color: c().text }}>{att().text}</Text>
                  </If>
                  <If when={att().actions?.length}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={att().actions ?? []} key={(_, i) => p.message.id + "-act-" + i}>
                        {(action, index) => {
                          const busy = signal(false);
                          const confirm = signal(false);
                          let requestId = "";
                          async function run() {
                            if (busy()) {
                              return;
                            }
                            const item = action();
                            if (item.kind === "link") {
                              const result = await openWeb(item.url).catch(() => ({
                                opened: false,
                              }));
                              if (alive && !result.opened) {
                                p.w.error.set({ key: "error.openLink" });
                              }
                              return;
                            }
                            if (item.kind === "send" && !confirm()) {
                              confirm.set(true);
                              return;
                            }
                            busy.set(true);
                            requestId ||= crypto.randomUUID().replace(/-/g, "").slice(0, 17);
                            const ok = await p.w.runCard(p.message, item, requestId);
                            if (!alive) {
                              return;
                            }
                            if (ok) {
                              requestId = "";
                              confirm.set(false);
                            }
                            busy.set(false);
                          }
                          const preview = () => {
                            const item = action();
                            return item.kind === "send" && confirm() ? item.message : "";
                          };
                          return (
                            <View style={{ gap: 4 }}>
                              <If when={preview()}>
                                <Text style={{ color: c().text, fontSize: 13 }}>
                                  {preview()}
                                </Text>
                              </If>
                              <Action
                                id={"card-action-" + p.message.id + "-" + index()}
                                disabled={
                                  busy() ||
                                  (action().kind !== "link" &&
                                    (!p.w.canPost() || p.w.sending() || !!p.w.editing()))
                                }
                                label={confirm() ? t("export.send") : action().label}
                                action={() => void run()}
                              />
                              <If when={confirm()}>
                                <Action
                                  label={t("message.cancel")}
                                  disabled={busy()}
                                  action={() => confirm.set(false)}
                                />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                  <If when={att().fields?.length}>
                    <View
                      style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}
                    >
                      <Each of={att().fields ?? []} key={(_, fi) => String(fi)}>
                        {(field) => (
                          <View
                            style={{ minWidth: field().short ? 140 : 280, flexGrow: 1, gap: 1 }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: 700, color: c().ink }}>
                              {field().title}
                            </Text>
                            <Text style={{ fontSize: 12, color: c().muted }}>
                              {field().value}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <If when={reactions().length > 0}>
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 5,
                  paddingTop: 2,
                }}
              >
                <Each of={reactions()} key={(r) => r.emoji}>
                  {(r) => {
                    const customUrl = () =>
                      r().glyph === r().emoji
                        ? customEmojiUrl(p.w.client.base, r().emoji, p.w.customEmojis())
                        : undefined;
                    const tipText = () =>
                      formatReactionTooltip(
                        r(),
                        p.w.me.profile.username,
                        (u) => p.w.displayNameOf(u),
                        {
                          you: (emoji) => t("message.reactionYou", { emoji }),
                          youAndUsers: (users, emoji) =>
                            t("message.reactionYouAndUsers", { users, emoji }),
                          users: (users, emoji) => t("message.reactionUsers", { users, emoji }),
                          youAndMore: (users, count, emoji) =>
                            t("message.reactionYouAndMore", { users, count, emoji }),
                          usersAndMore: (users, count, emoji) =>
                            t("message.reactionUsersAndMore", { users, count, emoji }),
                        },
                      );
                    return (
                      <View
                        role="button"
                        testID={"reaction-" + p.message.id + "-" + r().emoji.replace(/:/g, "")}
                        accessibilityLabel={tipText()}
                        tooltip={
                          <Tip
                            text={tipText()}
                            placement="top"
                            delay={200}
                            maxWidth={280}
                            onOpen={() => void p.w.loadReactionNames(p.message)}
                          />
                        }
                        onPress={() => void p.w.react(p.message, r().emoji)}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          height: 24,
                          paddingHorizontal: 7,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: r().reacted ? c().accent : c().border,
                          backgroundColor: r().reacted ? c().tint : c().panel,
                          cursor: "pointer",
                          ...pressTransition(),
                        }}
                        hoverStyle={{ backgroundColor: c().hover }}
                        activeStyle={{ scale: 0.92 }}
                      >
                        <If
                          when={customUrl()}
                          else={
                            <Text
                              style={{
                                fontSize: r().glyph === r().emoji ? 12 : 14,
                                color: c().ink,
                              }}
                            >
                              {r().glyph}
                            </Text>
                          }
                        >
                          {(src) => <Image src={src()} style={{ width: 16, height: 16 }} />}
                        </If>
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: r().reacted ? 700 : 500,
                            color: r().reacted ? c().accent : c().text,
                          }}
                        >
                          {String(r().count)}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
                <If when={canReact()}>
                  <View
                    role="button"
                    testID={"reaction-add-" + p.message.id}
                    accessibilityLabel={t("message.react")}
                    tooltip={<Tip text={t("message.react")} placement="top" delay={200} />}
                    onPress={() => {
                      reacting.update((v) => !v);
                    }}
                    style={{
                      width: 26,
                      height: 24,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: c().border,
                      backgroundColor: c().panel,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      ...pressTransition(),
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                    activeStyle={{ scale: 0.92 }}
                  >
                    <Icon name="smilePlus" size={14} color={c().muted} />
                  </View>
                </If>
              </View>
            </If>
            <If when={(p.message.tcount ?? 0) > 0 && !p.message.tmid}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingTop: 2,
                  flexWrap: "wrap",
                }}
              >
                <View
                  role="button"
                  testID={"thread-summary-" + p.message.id}
                  onPress={() => p.openThread(p.message)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 6,
                    backgroundColor: c().tint,
                    cursor: "pointer",
                    ...pressTransition(),
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                  activeStyle={{ scale: 0.96 }}
                >
                  <Icon name="thread" size={14} color={c().accent} />
                  <Text style={{ fontSize: 12, fontWeight: 600, color: c().accent }}>
                    {t("export.replies", { count: p.message.tcount ?? 0 })}
                  </Text>
                </View>
                <If when={(p.message.replies?.length ?? 0) > 0}>
                  <Text style={{ fontSize: 11, color: c().muted }}>
                    {t("thread.participants", { count: p.message.replies?.length ?? 0 })}
                  </Text>
                </If>
                <If when={p.message.tlm}>
                  {(tlm) => (
                    <Text
                      style={{ fontSize: 11, color: c().muted }}
                      tooltip={<Tip text={localStamp(tlm())} />}
                    >
                      {timeLabel(tlm())}
                    </Text>
                  )}
                </If>
                <View
                  role="button"
                  testID={"thread-follow-pill-" + p.message.id}
                  tooltip={
                    <Tip text={following() ? t("message.unfollow") : t("message.follow")} />
                  }
                  onPress={() => void p.w.toggleFollowThread(p.message)}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 6,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Icon
                    name={following() ? "bell" : "bellOff"}
                    size={13}
                    color={following() ? c().accent : c().muted}
                  />
                </View>
              </View>
            </If>
          </View>
          <If when={p.selecting}>
            <View
              testID={"select-" + p.message.id}
              role="checkbox"
              accessibilityState={{ checked: p.selected }}
              accessibilityLabel={t("export.select", { author: author() })}
              onPress={p.toggle}
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                cursor: "pointer",
              }}
            />
          </If>
          <If when={!p.selecting && copied() && !hover() && !moreOpen() && !reacting()}>
            <View
              style={{
                position: "absolute",
                top: 4,
                right: 15,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderWidth: 1,
                borderRadius: 6,
                borderColor: c().border,
                backgroundColor: c().paper,
              }}
            >
              <Text style={{ fontSize: 12, color: c().muted }}>{t("message.copied")}</Text>
            </View>
          </If>
          <If when={!p.selecting && (hover() || moreOpen() || reacting())}>
            {() => {
              const barMotion = hoverBarMotion();
              const popupStyle = {
                backgroundColor: c().paper,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                padding: 4,
                boxShadow: "0 4px 18px #11182724",
              };
              return (
                <View
                  style={{
                    position: "absolute",
                    top: 2,
                    right: 15,
                    maxWidth: "94%",
                    alignItems: "flex-end",
                    gap: 4,
                    ...barMotion.style,
                  }}
                >
                  <View
                    testID="message-toolbar"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      padding: 2,
                      gap: 1,
                      borderWidth: 1,
                      borderRadius: 8,
                      borderColor: c().border,
                      backgroundColor: c().paper,
                      boxShadow: "0 2px 8px #11182714",
                    }}
                  >
                    <If when={copied()}>
                      <Text style={{ fontSize: 12, color: c().muted, marginHorizontal: 7 }}>
                        {t("message.copied")}
                      </Text>
                    </If>
                    <If when={canReact()}>
                      <Popover
                        open={reacting()}
                        onOpenChange={({ open }) => {
                          reacting.set(open);
                          if (open) {
                            moreOpen.set(false);
                          }
                        }}
                        placement="bottom"
                        align="end"
                        offset={4}
                        popupStyle={emojiPopupStyle()}
                        trigger={
                          <View
                            testID="react-open"
                            role="button"
                            accessibilityLabel={t("message.react")}
                            accessibilityState={{ expanded: reacting() }}
                            tooltip={<Tip text={t("message.react")} />}
                            style={{
                              width: 32,
                              height: 32,
                              flexShrink: 0,
                              borderRadius: 7,
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                              backgroundColor: reacting() ? c().tint : "transparent",
                              ...pressTransition(),
                            }}
                            hoverStyle={{ backgroundColor: c().hover }}
                            activeStyle={{ opacity: 0.78, scale: 0.94 }}
                          >
                            <Icon name="smilePlus" color={reacting() ? c().accent : c().text} />
                          </View>
                        }
                      >
                        <EmojiPicker
                          w={p.w}
                          quick
                          searchId="react-emoji-search"
                          close={() => reacting.set(false)}
                          onSelect={({ token }) => {
                            reacting.set(false);
                            hover.set(false);
                            void p.w.react(p.message, token);
                          }}
                        />
                      </Popover>
                    </If>
                    <If when={p.w.canPost() && !p.message.placeholder && !isSystem()}>
                      <Tool
                        id="quote"
                        label={t("quote.action")}
                        icon="quote"
                        action={() => {
                          hover.set(false);
                          p.w.quote(p.message);
                        }}
                      />
                    </If>
                    <If
                      when={
                        !p.room.encrypted &&
                        !p.message.placeholder &&
                        !p.message.tmid &&
                        !isSystem()
                      }
                    >
                      <Tool
                        id="reply-thread"
                        label={t("thread.reply")}
                        icon="thread"
                        action={() => {
                          hover.set(false);
                          p.openThread(p.message);
                        }}
                      />
                    </If>
                    <If when={!p.room.encrypted && !p.message.placeholder && !isSystem()}>
                      <Tool
                        id="forward"
                        label={t("message.forward")}
                        icon="forward"
                        action={() => {
                          hover.set(false);
                          p.openForward(p.message);
                        }}
                      />
                    </If>
                    <If when={menuSections().length > 0}>
                      <Popover
                        open={moreOpen()}
                        onOpenChange={({ open }) => {
                          moreOpen.set(open);
                          if (open) {
                            reacting.set(false);
                          }
                        }}
                        placement="bottom"
                        align="end"
                        offset={4}
                        popupStyle={popupStyle}
                        trigger={
                          <View
                            testID="message-more"
                            role="button"
                            accessibilityLabel={t("message.more")}
                            accessibilityState={{ expanded: moreOpen() }}
                            tooltip={<Tip text={t("message.more")} />}
                            style={{
                              width: 32,
                              height: 32,
                              flexShrink: 0,
                              borderRadius: 7,
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                              backgroundColor: moreOpen() ? c().tint : "transparent",
                              ...pressTransition(),
                            }}
                            hoverStyle={{ backgroundColor: c().hover }}
                            activeStyle={{ opacity: 0.78, scale: 0.94 }}
                          >
                            <Icon
                              name="moreVertical"
                              fill
                              color={moreOpen() ? c().accent : c().text}
                            />
                          </View>
                        }
                      >
                        <View
                          testID="message-more-menu"
                          style={{ minWidth: 184, paddingVertical: 2 }}
                        >
                          <Each of={menuSections()}>
                            {(section, sIdx) => (
                              <View>
                                <If when={sIdx() > 0}>
                                  <View
                                    style={{
                                      height: 1,
                                      backgroundColor: c().border,
                                      marginVertical: 4,
                                    }}
                                  />
                                </If>
                                <Each of={section()} key={(item) => item.id}>
                                  {(item) => (
                                    <View
                                      role="button"
                                      testID={item().id}
                                      accessibilityLabel={item().label}
                                      onPress={() => item().action()}
                                      style={{
                                        flexDirection: "row",
                                        alignItems: "center",
                                        gap: 10,
                                        height: 34,
                                        paddingHorizontal: 10,
                                        borderRadius: 6,
                                        cursor: "pointer",
                                        ...colorTransition(100),
                                      }}
                                      hoverStyle={{ backgroundColor: c().hover }}
                                    >
                                      <Icon
                                        name={item().icon}
                                        size={16}
                                        fill={item().filled}
                                        color={
                                          item().color ??
                                          (item().danger ? c().accent : c().text)
                                        }
                                      />
                                      <Text
                                        style={{
                                          fontSize: 13,
                                          color: item().danger ? c().accent : c().ink,
                                        }}
                                      >
                                        {item().label}
                                      </Text>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            )}
                          </Each>
                        </View>
                      </Popover>
                    </If>
                  </View>
                </View>
              );
            }}
          </If>
        </View>
      </If>
    </View>
  );
}

const roomHeaderHeight = 47;

export function Chat(p: {
  w: Workspace;
  current: () => Workspace | null;
  room: Room;
  tool: Signal<RoomTool>;
  hide: () => void;
  blocked: boolean;
  canAutoRead: boolean;
  searchHit: Pick<Message, "rid" | "id" | "tmid"> | null;
  openSearchHit: (message: Message) => void;
  consumeSearchHit: () => void;
}) {
  const owner = p.w;
  const info = signal(false);
  const external = signal<"apps" | "support" | null>(null);
  const headerWidth = signal(0);
  const leaving = signal(false);
  const archiving = signal(false);
  const showAnnouncement = signal(false);
  const awayFromBottom = signal(false);
  const newBelowCount = signal(0);
  let lastMessageId = "";
  const search = signal(false);
  let searchSeed = "";
  let findInput: InputRef | undefined;
  let restoreFocus: (() => void) | undefined;
  let findAnchor: { id: string; offset: number } | undefined;
  let findSequence = 0;
  let previouslyBlocked = false;
  function refocusChat() {
    queueMicrotask(() => {
      if (!alive || p.blocked || p.tool() === "search") {
        return;
      }
      if (search()) {
        findInput?.focus();
      } else {
        restoreFocus?.();
      }
    });
  }
  effect(() => {
    const blocked = p.blocked;
    if (previouslyBlocked && !blocked) {
      refocusChat();
    }
    previouslyBlocked = blocked;
  });
  const query = signal("");
  const visibleMessages = signal<Set<string>>(new Set());
  const firstUnreadId = computed(() => p.w.firstUnreadId());
  const autoReadPending = signal(false);
  const deletion = signal<Message | null>(null);
  const forwarding = signal<Message | null>(null);
  const reporting = signal<Message | null>(null);
  const receiptsFor = signal<Message | null>(null);
  const showE2E = signal(false);
  const selectedUser = signal<string | null>(null);
  const dragging = signal(false);
  const highlighted = signal<string | null>(null);
  const quoteMissing = signal(false);
  const focusedReply = signal<string | null>(null);
  const findCursor = signal(0);
  const jumpDateText = signal("");
  let timeline: ListRef | undefined;
  const savedPosition = p.w.readingPosition(p.room.id);
  const restoreStage = signal<"waiting" | "positioning" | "done">(
    savedPosition ? "waiting" : "done",
  );
  let restoreTarget: { id: string; offset: number } | undefined;
  let fetchingAnchor = false;
  let scrollDistance: number | undefined;
  let readingRequest = 0;
  let jumpRequest = 0;
  let highlightTimer: number | undefined;
  let quoteTimer: number | undefined;
  let replyTimer: number | undefined;
  let alive = true;
  useDismiss(
    () => showAnnouncement(),
    () => showAnnouncement.set(false),
    20,
  );
  useDismiss(
    () => !!deletion(),
    () => deletion.set(null),
    10,
  );
  useDismiss(
    () => info(),
    () => info.set(false),
    10,
  );
  useDismiss(() => search(), closeSearch, 10);
  const selection = useExportSelection(p.w);
  const exporting = () => p.tool() === "export" && p.w.exportAccess().allowed;
  const threading = () => p.tool() === "threads";
  const isTeam = () => p.room.section === "teams";
  const teamInfoOpen = () => isTeam() && p.tool() === "teamInfo";
  const rightPanelOpen = () =>
    exporting() ||
    threading() ||
    p.tool() === "members" ||
    p.tool() === "pinned" ||
    p.tool() === "starred" ||
    p.tool() === "search" ||
    p.tool() === "files" ||
    p.tool() === "mentions" ||
    p.tool() === "discussions" ||
    p.tool() === "calendar" ||
    p.tool() === "videoconf" ||
    p.tool() === "settings" ||
    teamInfoOpen() ||
    p.tool() === "teamChannels";
  const selecting = () => exporting() && selection.method() !== "file";
  const closeExport = () => {
    p.tool.set(null);
    selection.reset();
  };
  const closeThreads = () => {
    p.w.closeThread();
    if (p.tool() === "threads") {
      p.tool.set(null);
    }
  };
  const openPanel = (next: RoomTool) => {
    deletion.set(null);
    info.set(false);
    if (next !== "threads") {
      p.w.closeThread();
    }
    p.tool.set(p.tool() === next ? null : next);
  };
  const toggleInfo = () => {
    if (isTeam()) {
      openPanel("teamInfo");
    } else {
      info.update((open) => !open);
    }
  };
  const openThreadsList = () => {
    deletion.set(null);
    info.set(false);
    p.w.closeThread();
    focusedReply.set(null);
    p.tool.set("threads");
    void p.w.loadThreadsList();
  };
  const openMessageThread = (message: Message, replyId?: string) => {
    deletion.set(null);
    info.set(false);
    focusedReply.set(replyId ?? null);
    p.tool.set("threads");
    return p.w.openThread(message, replyId);
  };
  effect(() => {
    if (p.tool() === "export" && !p.w.exportAccess().allowed) {
      closeExport();
    }
  });
  effect(() => {
    if (p.current() === owner && p.tool() !== "threads" && owner.activeThread()) {
      owner.closeThread();
    }
  });
  cleanup(() => {
    alive = false;
    clearTimeout(highlightTimer);
    clearTimeout(quoteTimer);
    clearTimeout(replyTimer);
    if (p.current() === owner) {
      owner.closeThread();
      p.tool.set(null);
    }
  });
  const filtered = computed(() => {
    const q = query().trim().toLowerCase();
    return q
      ? p.w
          .items()
          .filter(
            (m) =>
              messageText(m).toLowerCase().includes(q) ||
              authorLabel(m, p.w).toLowerCase().includes(q),
          )
      : p.w.items();
  });
  const preparingPosition = () =>
    restoreStage() === "waiting" &&
    !p.w.cachedOffline() &&
    !p.w.error() &&
    (!p.room.encrypted || p.w.roomKeyReady());
  function preparePosition(id: string | undefined) {
    if (!alive || restoreStage() !== "waiting" || !savedPosition) {
      return;
    }
    if (id) {
      const currentList = preparingPosition() ? undefined : timeline;
      restoreTarget = { id, offset: id === savedPosition.messageId ? savedPosition.offset : 0 };
      restoreStage.set("positioning");
      if (currentList) {
        restorePosition(currentList);
      }
    } else {
      restoreStage.set("done");
    }
  }
  function restorePosition(ref: ListRef) {
    if (!restoreTarget) {
      return;
    }
    const { id, offset } = restoreTarget;
    restoreTarget = undefined;
    const index = filtered().findIndex((m) => m.id === id);
    if (index >= 0) {
      ref.scrollToIndex({ index, viewOffset: -offset, animated: false });
    }
    void ref
      .measureScrollPosition()
      .catch(() => null)
      .then(() => {
        if (alive && restoreStage() === "positioning") {
          restoreStage.set("done");
        }
      });
  }
  effect(() => {
    if (!savedPosition || restoreStage() !== "waiting" || p.searchHit?.rid === p.room.id) {
      return;
    }
    if (p.room.encrypted && !p.w.roomKeyReady()) {
      return;
    }
    if (p.w.cachedOffline()) {
      if (p.w.items().some((m) => m.id === savedPosition.messageId)) {
        preparePosition(savedPosition.messageId);
      }
      return;
    }
    if (!p.w.historyReady() || p.w.loading() || fetchingAnchor) {
      return;
    }
    if (p.w.items().some((m) => m.id === savedPosition.messageId)) {
      preparePosition(savedPosition.messageId);
    } else {
      fetchingAnchor = true;
      void p.w.findReadingAnchor(savedPosition).then(preparePosition);
    }
  });
  function captureReadingPosition() {
    if (
      !timeline ||
      restoreStage() !== "done" ||
      query().trim() ||
      scrollDistance === undefined
    ) {
      return;
    }
    const request = ++readingRequest;
    if (scrollDistance <= 2) {
      p.w.rememberReadingPosition(p.room.id, null);
      return;
    }
    const ref = timeline;
    const messages = filtered();
    void ref
      .measureScrollPosition()
      .then((position) => {
        if (
          !alive ||
          request !== readingRequest ||
          timeline !== ref ||
          messages !== filtered() ||
          !position
        ) {
          return;
        }
        const anchor = messages[position.index];
        if (anchor && Number.isFinite(position.offset)) {
          p.w.rememberReadingPosition(p.room.id, {
            messageId: anchor.id,
            time: anchor.time,
            offset: Math.round(position.offset * 100) / 100,
          });
        }
      })
      .catch(() => {});
  }
  effect(() => {
    if (
      autoReadPending() ||
      !p.canAutoRead ||
      p.blocked ||
      restoreStage() !== "done" ||
      p.w.historicalJump() ||
      query().trim()
    ) {
      return;
    }
    const first = firstUnreadId() ?? p.w.items().at(-1)?.id;
    if (!first || !visibleMessages().has(first)) {
      return;
    }
    const read = p.w.markRead();
    if (!read) {
      return;
    }
    // Re-evaluate the current viewport if more unread messages arrived during this request.
    autoReadPending.set(true);
    void read.finally(() => {
      if (alive) {
        autoReadPending.set(false);
      }
    });
  });
  effect(() => {
    const messages = p.w.items();
    const previous = lastMessageId;
    lastMessageId = messages.at(-1)?.id ?? "";
    if (!awayFromBottom() || !previous || previous === lastMessageId || query().trim()) {
      return;
    }
    const index = messages.findIndex((m) => m.id === previous);
    if (index >= 0) {
      newBelowCount.update((n) => n + messages.length - index - 1);
    }
  });
  function jumpTo(id: string) {
    const request = ++jumpRequest;
    const scrollAndHighlight = () => {
      if (query().trim() && !filtered().some((m) => m.id === id)) {
        query.set("");
      }
      queueMicrotask(() => {
        if (!alive || request !== jumpRequest) {
          return;
        }
        const index = filtered().findIndex((m) => m.id === id);
        if (index >= 0) {
          timeline?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
        }
      });
      quoteMissing.set(false);
      highlighted.set(id);
      clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => highlighted.set(null), 2500);
    };
    const loaded = p.w.items().some((m) => m.id === id);
    const context = p.w.loadMessageContext(id);
    if (loaded) {
      scrollAndHighlight();
      return;
    }
    void context.then((found) => {
      if (!alive || request !== jumpRequest) {
        return;
      }
      if (found) {
        scrollAndHighlight();
      } else {
        showMissingMessage();
      }
    });
  }
  function showMissingMessage() {
    quoteMissing.set(true);
    clearTimeout(quoteTimer);
    quoteTimer = setTimeout(() => quoteMissing.set(false), 3000);
  }
  async function jumpToSearchHit(hit: Pick<Message, "id" | "tmid">) {
    if (!hit.tmid) {
      jumpTo(hit.id);
      return;
    }
    const request = ++jumpRequest;
    const found = await p.w.loadMessageContext(hit.tmid);
    if (!alive || request !== jumpRequest) {
      return;
    }
    const root = found ? p.w.items().find((m) => m.id === hit.tmid) : undefined;
    if (!root) {
      showMissingMessage();
      return;
    }
    await openMessageThread(root, hit.id);
    if (
      !alive ||
      request !== jumpRequest ||
      p.w.activeThread()?.id !== root.id ||
      focusedReply() !== hit.id
    ) {
      return;
    }
    if (!p.w.threadItems().some((m) => m.id === hit.id)) {
      showMissingMessage();
    }
    clearTimeout(replyTimer);
    replyTimer = setTimeout(() => focusedReply.set(null), 2500);
  }
  effect(() => {
    const hit = p.searchHit;
    if (
      !hit ||
      hit.rid !== p.room.id ||
      p.w.loading() ||
      (!p.w.historyReady() && !p.w.error())
    ) {
      return;
    }
    untracked(() => {
      restoreTarget = undefined;
      restoreStage.set("done");
      p.consumeSearchHit();
      void jumpToSearchHit(hit);
    });
  });
  function closeSearch() {
    const anchor = findAnchor;
    ++findSequence;
    findAnchor = undefined;
    const filteredBefore = !!query().trim();
    if (anchor && filteredBefore && p.w.items().some((m) => m.id === anchor.id)) {
      restoreStage.set("positioning");
      restoreTarget = anchor;
    }
    query.set("");
    search.set(false);
    queueMicrotask(() => {
      if (alive && !search() && timeline && restoreTarget) {
        restorePosition(timeline);
      }
    });
    refocusChat();
  }
  function toggleSearch() {
    const win = focusedWindow();
    if (p.blocked || (win && !win.main)) {
      return;
    }
    if (p.tool() === "search") {
      p.tool.set(null);
    }
    if (search()) {
      closeSearch();
      return;
    }
    const list = timeline;
    const items = p.w.items();
    const request = ++findSequence;
    if (list && restoreStage() === "done") {
      void list
        .measureScrollPosition()
        .then((pos) => {
          if (!pos || !alive || request !== findSequence || !search()) {
            return;
          }
          const first = items[pos.index];
          if (first) {
            findAnchor = { id: first.id, offset: pos.offset };
          }
        })
        .catch(() => {});
    }
    query.set("");
    search.set(true);
  }
  function openMessageSearch() {
    if (p.room.encrypted || exporting()) {
      toggleSearch();
      return;
    }
    searchSeed = query().trim();
    if (search()) {
      closeSearch();
    }
    openPanel("search");
  }
  async function handleFileDrop(e: {
    uris: string[];
    mimeTypes: string[];
    files: {
      file: File | null;
      name: string;
      type: string;
      size: number;
      status: "read" | "tooLarge";
    }[];
  }) {
    dragging.set(false);
    if (!alive || !p.w.canPost() || p.w.sending() || p.w.editing() || !p.w.uploadsEnabled()) {
      return;
    }
    if (e.files.length) {
      let tooLarge = false;
      for (const dropped of e.files) {
        if (dropped.status === "tooLarge" || dropped.size > maxAttachmentBytes) {
          tooLarge = true;
        } else if (dropped.file) {
          p.w.stageFile(dropped.file);
        }
      }
      if (tooLarge) {
        p.w.error.set({ key: "error.tooLarge" });
      }
      return;
    }
    if (!e.uris.length) {
      return;
    }
    let tooLarge = false;
    let readFailed = false;
    for (let i = 0; i < e.uris.length; i++) {
      try {
        const file = await readLocalFileUri(e.uris[i], e.mimeTypes[i]);
        if (!alive || p.w.selected() !== p.room.id || p.w.sending() || p.w.editing()) {
          return;
        }
        if (file === "tooLarge") {
          tooLarge = true;
        } else if (file) {
          p.w.stageFile(file);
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
      p.w.error.set({ key: "error.tooLarge" });
    } else if (readFailed) {
      p.w.error.set({ key: "error.fileRead" });
    }
  }
  interface HeaderToolboxItem {
    id: string;
    label: string;
    icon: Glyph;
    group: string;
    active: boolean;
    action: () => void;
  }
  const openExport = () => {
    deletion.set(null);
    info.set(false);
    p.w.activity.stopTyping();
    selection.reset();
    p.tool.set("export");
  };
  const headerActions = computed(() => {
    const isDirect = p.room.section === "direct";
    const isSingleDm = isDirect && !!p.room.username;
    const list: HeaderToolboxItem[] = [
      {
        id: "info",
        label: isSingleDm ? t("room.userInfo") : isTeam() ? t("room.teamInfo") : t("room.info"),
        icon: isSingleDm ? "user" : "info",
        group: "info",
        active: isTeam() ? teamInfoOpen() : info(),
        action: toggleInfo,
      },
    ];
    if (!p.room.encrypted) {
      list.push({
        id: "room-threads",
        label: t("thread.list"),
        icon: "thread",
        group: "chat",
        active: threading(),
        action: () => (threading() ? closeThreads() : openThreadsList()),
      });
    }
    if (p.room.teamMain && p.room.teamId) {
      list.push({
        id: "room-team-channels",
        label: t("extra.teamChannels"),
        icon: "hash",
        group: "team",
        active: p.tool() === "teamChannels",
        action: () => openPanel("teamChannels"),
      });
    }
    if (!p.room.encrypted) {
      list.push({
        id: "room-discussions",
        label: t("discussions.title"),
        icon: "discussion",
        group: "chat",
        active: p.tool() === "discussions",
        action: () => openPanel("discussions"),
      });
    }
    list.push({
      id: "find",
      label: t("room.find"),
      icon: "search",
      group: "search",
      active: search() || p.tool() === "search",
      action: openMessageSearch,
    });
    if (!p.room.encrypted && !isDirect) {
      list.push({
        id: "room-mentions",
        label: t("mentions.title"),
        icon: "at",
        group: "chat",
        active: p.tool() === "mentions",
        action: () => openPanel("mentions"),
      });
    }
    if (!isSingleDm) {
      list.push({
        id: "room-members",
        label: p.room.teamMain ? t("room.teamMembers") : t("room.members"),
        icon: "users",
        group: "members",
        active: p.tool() === "members",
        action: () => openPanel("members"),
      });
    }
    list.push({
      id: "room-files",
      label: t("files.title"),
      icon: "clip",
      group: "attachments",
      active: p.tool() === "files",
      action: () => openPanel("files"),
    });
    if (!p.room.encrypted) {
      list.push(
        {
          id: "room-pinned",
          label: t("room.pinnedList"),
          icon: "pin",
          group: "attachments",
          active: p.tool() === "pinned",
          action: () => openPanel("pinned"),
        },
        {
          id: "room-starred",
          label: t("room.starredList"),
          icon: "star",
          group: "attachments",
          active: p.tool() === "starred",
          action: () => openPanel("starred"),
        },
      );
    }
    list.push({
      id: "room-calendar",
      label: t("calendar.title"),
      icon: "calendar",
      group: "preferences",
      active: p.tool() === "calendar",
      action: () => openPanel("calendar"),
    });
    list.push({
      id: "room-settings",
      label: t("room.notificationPrefs"),
      icon: "bell",
      group: "preferences",
      active: p.tool() === "settings",
      action: () => openPanel("settings"),
    });
    if (p.w.exportAccess().allowed) {
      list.push({
        id: "export-messages",
        label: t("export.title"),
        icon: "mail",
        group: "preferences",
        active: p.tool() === "export",
        action: openExport,
      });
    }
    if (p.w.canPrune(p.room)) {
      list.push({
        id: "room-prune-action",
        label: t("room.pruneMessages"),
        icon: "eraser",
        group: "preferences",
        active: false,
        action: () => openPanel("settings"),
      });
    }
    if (!p.room.encrypted && !p.w.cachedOffline()) {
      if (p.w.apps.links().length) {
        list.push({
          id: "workspace-tools",
          label: t("integrated.component"),
          icon: "link",
          group: "apps",
          active: false,
          action: () => external.set("apps"),
        });
      }
      if (p.room.livechat && p.w.isLivechatAgent() && p.w.apps.support()) {
        list.push({
          id: "customer-tool",
          label: t("integrated.support"),
          icon: "link",
          group: "apps",
          active: false,
          action: () => external.set("support"),
        });
      }
      for (const a of p.w.apps.available("roomAction", p.room)) {
        list.push({
          id: "room-app-" + a.appId + "/" + a.actionId,
          label: a.labelI18n,
          icon: "more",
          group: "apps",
          active: false,
          action: () => void p.w.apps.start(a, p.room.id),
        });
      }
    }
    return list;
  });
  const headerVisibleCount = () => {
    // Leave space for the name, video call, and More. Extra actions use the existing menu.
    const width = headerWidth();
    return width ? Math.max(0, Math.min(6, Math.floor((width - 245) / 34))) : 6;
  };
  const visibleHeaderActions = computed(() => {
    const actions = headerActions();
    const visible = actions.slice(0, headerVisibleCount());
    const find = actions.find((item) => item.id === "find");
    // Keep search reachable while a drawer takes up part of a narrow chat.
    if (visible.length >= 2 && find && !visible.includes(find)) {
      visible[visible.length - 1] = find;
    }
    return visible;
  });
  useMainPopup(
    () => p.tool() === "more",
    () => {
      if (p.tool() === "more") {
        p.tool.set(null);
      }
    },
  );
  useDismiss(
    () => p.tool() === "more",
    () => {
      if (p.tool() === "more") {
        p.tool.set(null);
      }
    },
    18,
  );
  const favMotion = createMotion();
  const overflowHeaderSections = computed(() => {
    const rest = headerActions().filter((item) => !visibleHeaderActions().includes(item));
    const sections: HeaderToolboxItem[][] = [];
    const byGroup = new Map<string, HeaderToolboxItem[]>();
    for (const item of rest) {
      let bucket = byGroup.get(item.group);
      if (!bucket) {
        bucket = [];
        byGroup.set(item.group, bucket);
        sections.push(bucket);
      }
      bucket.push(item);
    }
    return sections;
  });
  cleanup(keymap.bind("mod+f", toggleSearch, { when: "always", overFocused: true }));
  return (
    <View
      testID="chat-drop-zone"
      onFileDragEnter={() => {
        if (p.w.canPost() && !p.w.editing() && p.w.uploadsEnabled()) {
          dragging.set(true);
        }
      }}
      onFileDragLeave={() => dragging.set(false)}
      onFileDrop={(e) => void handleFileDrop(e)}
      style={{
        flex: 1,
        minWidth: 0,
        backgroundColor: c().paper,
        paddingRight: rightPanelOpen() ? panelWidth() : 0,
      }}
    >
      <View
        testID="room-header"
        onLayout={({ bounds }) => headerWidth.set(bounds.size.width)}
        style={{
          height: roomHeaderHeight,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 10,
          paddingVertical: 4,
          marginRight: teamInfoOpen() ? -panelWidth() : 0,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          <View style={favMotion.style}>
            <Tool
              id="favorite"
              label={p.room.favorite ? t("room.unfavorite") : t("room.favorite")}
              icon="star"
              filled={p.room.favorite}
              color={p.room.favorite ? "#e2951a" : c().text}
              action={() => {
                if (!p.room.favorite) {
                  playPop(favMotion);
                }
                void p.w.favorite();
              }}
            />
          </View>
          {(() => {
            const isSingleDm = p.room.section === "direct" && !!p.room.username;
            const peer = () => (isSingleDm ? p.w.peerStatusOf(p.room) : undefined);
            return (
              <>
                <View
                  testID="room-header-identity"
                  role={isSingleDm || isTeam() ? "button" : undefined}
                  accessibilityLabel={p.room.name}
                  tooltip={<Tip text={p.room.name} placement="bottom" maxWidth={420} />}
                  onPress={
                    isSingleDm
                      ? () => selectedUser.set(p.room.username!)
                      : isTeam()
                        ? toggleInfo
                        : undefined
                  }
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    cursor: isSingleDm || isTeam() ? "pointer" : "default",
                    flexShrink: 1,
                    minWidth: 0,
                    maxWidth: !isSingleDm && p.room.topic ? "58%" : "100%",
                  }}
                >
                  <Avatar name={p.room.name} src={p.w.roomAvatarOf(p.room)} size={26} square />
                  <If when={isSingleDm} else={<Icon name={roomIcon(p.room)} color={c().ink} />}>
                    <PresenceDot
                      status={peer()?.status ?? "offline"}
                      label={
                        t(`presence.${peer()?.status ?? "offline"}`) +
                        (peer()?.statusText ? ` · ${peer()?.statusText}` : "")
                      }
                    />
                  </If>
                  <Text
                    testID="room-header-name"
                    style={{
                      fontSize: 16,
                      fontWeight: 700,
                      color: c().ink,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                      flexShrink: 1,
                      minWidth: 0,
                    }}
                  >
                    {p.room.name}
                  </Text>
                </View>
                <If when={p.room.encrypted}>
                  <View tooltip={<Tip text={t("room.encryptedBadge")} placement="bottom" />}>
                    <Icon name="lock" size={14} color={c().muted} />
                  </View>
                </If>
                <If when={p.room.readonly}>
                  <View
                    tooltip={<Tip text={t("room.readonly")} placement="bottom" />}
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: c().panel,
                      borderWidth: 1,
                      borderColor: c().border,
                    }}
                  >
                    <Text style={{ fontSize: 10, fontWeight: 600, color: c().muted }}>
                      {t("room.readonlyShort")}
                    </Text>
                  </View>
                </If>
                <If when={p.room.muted}>
                  <View tooltip={<Tip text={t("room.muted")} placement="bottom" />}>
                    <Icon name="bellOff" size={14} color={c().muted} />
                  </View>
                </If>
                <If when={isSingleDm && peer()?.statusText}>
                  <Text
                    style={{
                      fontSize: 12,
                      color: c().muted,
                      flex: 1,
                      minWidth: 0,
                      marginLeft: 5,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                    tooltip={
                      <Tip text={peer()?.statusText ?? ""} placement="bottom" maxWidth={360} />
                    }
                  >
                    {peer()?.statusText}
                  </Text>
                </If>
                <If when={!isSingleDm && p.room.topic}>
                  <View
                    testID="room-header-topic"
                    tooltip={<Tip text={p.room.topic} placement="bottom" maxWidth={420} />}
                    style={{ flex: 1, minWidth: 0, marginLeft: 7, overflow: "hidden" }}
                  >
                    <InlineLinkText
                      text={p.room.topic}
                      color={c().muted}
                      fontSize={13}
                      singleLine
                      onError={() => p.w.error.set({ key: "error.openLink" })}
                    />
                  </View>
                </If>
              </>
            );
          })()}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <Tool
            label={t("call.title")}
            id="room-videoconf"
            icon="video"
            active={p.tool() === "videoconf"}
            tooltipPlacement="bottom"
            action={() => openPanel("videoconf")}
          />
          <View
            style={{ width: 1, height: 18, backgroundColor: c().line, marginHorizontal: 3 }}
          />
          <Each of={visibleHeaderActions()} key={(item) => item.id}>
            {(item) => (
              <Tool
                label={item().label}
                id={item().id}
                icon={item().icon}
                active={item().active}
                tooltipPlacement="bottom"
                action={item().action}
              />
            )}
          </Each>
          <If when={overflowHeaderSections().length > 0}>
            <Popover
              open={p.tool() === "more"}
              onOpenChange={({ open }) => {
                if (open) {
                  p.tool.set("more");
                } else if (p.tool() === "more") {
                  p.tool.set(null);
                }
              }}
              placement="bottom"
              align="end"
              offset={4}
              popupStyle={{
                backgroundColor: c().paper,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                padding: 4,
                boxShadow: "0 4px 18px #11182724",
              }}
              trigger={
                <View
                  testID="room-more"
                  role="button"
                  accessibilityLabel={t("export.more")}
                  accessibilityState={{ expanded: p.tool() === "more" }}
                  tooltip={<Tip text={t("export.more")} placement="bottom" />}
                  style={{
                    width: 32,
                    height: 32,
                    flexShrink: 0,
                    borderRadius: 7,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    backgroundColor: p.tool() === "more" ? c().tint : "transparent",
                    ...pressTransition(),
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                  activeStyle={{ opacity: 0.78, scale: 0.94 }}
                >
                  <Icon
                    name="moreVertical"
                    fill
                    color={p.tool() === "more" ? c().accent : c().text}
                  />
                </View>
              }
            >
              <View testID="room-more-menu" style={{ minWidth: 186, paddingVertical: 2 }}>
                <Each of={overflowHeaderSections()}>
                  {(section, sIdx) => (
                    <View>
                      <If when={sIdx() > 0}>
                        <View
                          style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }}
                        />
                      </If>
                      <Each of={section()} key={(item) => item.id}>
                        {(item) => (
                          <View
                            testID={item().id}
                            role="button"
                            accessibilityLabel={item().label}
                            onPress={() => {
                              if (p.tool() === "more") {
                                p.tool.set(null);
                              }
                              item().action();
                            }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 10,
                              height: 34,
                              paddingHorizontal: 10,
                              borderRadius: 6,
                              cursor: "pointer",
                              backgroundColor: item().active ? c().tint : "transparent",
                              ...colorTransition(100),
                            }}
                            hoverStyle={{ backgroundColor: c().hover }}
                          >
                            <Icon
                              name={item().icon}
                              size={16}
                              color={item().active ? c().accent : c().text}
                            />
                            <Text
                              style={{
                                fontSize: 13,
                                color: item().active ? c().accent : c().ink,
                                fontWeight: item().active ? 600 : 400,
                              }}
                            >
                              {item().label}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Popover>
          </If>
        </View>
      </View>
      <If when={p.room.prid}>
        {(parentId) => (
          <View
            testID="discussion-parent-bar"
            style={{
              paddingHorizontal: 14,
              paddingVertical: 6,
              backgroundColor: c().panel,
              borderBottomWidth: 1,
              borderBottomColor: c().border,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Action
              id="discussion-back-parent"
              label={t("discussions.backToParent")}
              action={() => p.w.select(parentId())}
            />
          </View>
        )}
      </If>
      <If when={p.room.announcement}>
        <View
          testID="room-announcement-bar"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            backgroundColor: c().info,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
        >
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <InlineLinkText
              text={p.room.announcement}
              color={c().infoText}
              fontSize={13}
              onError={() => p.w.error.set({ key: "error.openLink" })}
            />
          </View>
          <If when={p.room.announcement.length > 90 || p.room.announcement.includes("\n")}>
            <Action
              id="announcement-expand"
              label={t("preview.expand")}
              action={() => showAnnouncement.set(true)}
            />
          </If>
        </View>
      </If>
      <If when={showAnnouncement()}>
        <Dialog
          open
          animation="none"
          backdropStyle={dialogBackdrop()}
          onOpenChange={({ open }) => {
            if (!open) {
              showAnnouncement.set(false);
            }
          }}
          style={{
            margin: "auto",
            backgroundColor: c().paper,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c().border,
            padding: 18,
            width: 500,
            maxWidth: "92%",
            gap: 12,
          }}
        >
          <View testID="announcement-dialog" style={{ gap: 10 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={{ fontSize: 16, fontWeight: 700, color: c().ink }}>
                {t("extra.roomAnnouncement")}
              </Text>
              <Tool
                label={t("message.cancel")}
                icon="close"
                action={() => showAnnouncement.set(false)}
              />
            </View>
            <Scroll style={{ maxHeight: 320 }}>
              <InlineLinkText
                text={p.room.announcement}
                color={c().text}
                fontSize={14}
                maxLines={0}
                onError={() => p.w.error.set({ key: "error.openLink" })}
              />
            </Scroll>
          </View>
        </Dialog>
      </If>
      <If when={info() && !isTeam()}>
        {() => {
          const m = bannerMotion();
          const isSingleDm = p.room.section === "direct" && !!p.room.username;
          const peer = () => (isSingleDm ? p.w.peerStatusOf(p.room) : undefined);
          return (
            <View
              testID="room-info-panel"
              style={{ padding: 12, gap: 6, backgroundColor: c().panel, ...m.style }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Avatar name={p.room.name} src={p.w.roomAvatarOf(p.room)} size={32} square />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <If when={isSingleDm}>
                      <PresenceDot status={peer()?.status ?? "offline"} />
                    </If>
                    <Text style={{ fontWeight: 700, color: c().ink, numberOfLines: 1 }}>
                      {p.room.name + "  ·  " + t(`section.${p.room.section}`)}
                    </Text>
                  </View>
                  <If when={isSingleDm}>
                    <Text style={{ fontSize: 12, color: c().muted }}>
                      {"@" +
                        p.room.username +
                        (peer()?.statusText ? ` · ${peer()?.statusText}` : "")}
                    </Text>
                  </If>
                </View>
                <If when={!leaving()}>
                  <Action
                    id="room-leave"
                    label={t(p.room.section === "direct" ? "rooms.closeDm" : "rooms.leave")}
                    action={() => leaving.set(true)}
                  />
                </If>
              </View>
              <If when={!isSingleDm}>
                <If when={p.room.description}>
                  <Text style={{ fontSize: 13, color: c().text }}>{p.room.description}</Text>
                </If>
                <Text style={{ fontSize: 13, color: c().muted }}>
                  {p.room.topic || t("room.noTopic")}
                </Text>
              </If>
              <Text style={{ fontSize: 12, color: c().muted }}>
                {p.w.client.base} · {t(`status.${p.w.status()}`)}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                <If when={isSingleDm}>
                  <Action
                    id="room-user-card"
                    primary
                    label={t("room.userInfo")}
                    action={() => {
                      info.set(false);
                      selectedUser.set(p.room.username!);
                    }}
                  />
                </If>
                <If when={!isSingleDm && p.w.canEditRoom(p.room)}>
                  <Action
                    id="room-info-edit"
                    label={t("extra.roomEditTitle")}
                    action={() => openPanel("settings")}
                  />
                  <If when={!archiving()}>
                    <Action
                      id="room-archive"
                      label={t("room.archive")}
                      action={() => archiving.set(true)}
                    />
                  </If>
                </If>
                <Action
                  id="room-hide"
                  label={t("rooms.hide")}
                  action={() => {
                    info.set(false);
                    void p.w.hideRoom(p.room);
                  }}
                />
              </View>
              <If when={archiving()}>
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}
                >
                  <Text style={{ flex: 1, fontSize: 13, color: c().text }}>
                    {t("room.confirmArchive", { name: p.room.name })}
                  </Text>
                  <Action label={t("message.cancel")} action={() => archiving.set(false)} />
                  <Action
                    id="confirm-archive"
                    primary
                    label={t("room.archive")}
                    action={() => {
                      archiving.set(false);
                      info.set(false);
                      void p.w.archiveRoom(p.room, true);
                    }}
                  />
                </View>
              </If>
              <If when={leaving()}>
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}
                >
                  <Text style={{ flex: 1, fontSize: 13, color: c().text }}>
                    {t(
                      p.room.section === "direct"
                        ? "rooms.confirmCloseDm"
                        : "rooms.confirmLeave",
                      {
                        name: p.room.name,
                      },
                    )}
                  </Text>
                  <Action label={t("message.cancel")} action={() => leaving.set(false)} />
                  <Action
                    id="confirm-leave"
                    primary
                    label={t(p.room.section === "direct" ? "rooms.closeDm" : "rooms.leave")}
                    action={() => {
                      leaving.set(false);
                      void p.w.leaveRoom(p.room);
                    }}
                  />
                </View>
              </If>
            </View>
          );
        }}
      </If>
      <If when={search()}>
        {() => {
          const m = bannerMotion();
          return (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                paddingHorizontal: 12,
                paddingVertical: 6,
                alignItems: "center",
                backgroundColor: c().panel,
                gap: 6,
                ...m.style,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flexGrow: 1,
                  flexBasis: 210,
                  minWidth: 0,
                }}
              >
                <Icon name="search" size={16} />
                <Input
                  autoFocus
                  ref={(ref) => {
                    findInput = ref;
                  }}
                  testID="find-input"
                  accessibilityLabel={t("room.search")}
                  placeholder={t("room.search")}
                  value={query()}
                  onChange={(e) => {
                    query.set(e.value);
                    findCursor.set(0);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 80,
                    height: 32,
                    fontSize: 14,
                    color: c().text,
                    placeholderColor: c().muted,
                  }}
                />
                <Text style={{ color: c().muted, fontSize: 13 }}>
                  {t(filtered().length === 1 ? "room.match" : "room.matches", {
                    count: filtered().length,
                  })}
                </Text>
                <If when={query().trim() && filtered().length > 1}>
                  <Text testID="find-cursor" style={{ color: c().muted, fontSize: 12 }}>
                    {`${Math.min(findCursor(), filtered().length - 1) + 1}/${filtered().length}`}
                  </Text>
                  <Tool
                    id="find-prev"
                    icon="up"
                    label={t("extra.findPrev")}
                    action={() => {
                      const len = filtered().length;
                      const next = (findCursor() - 1 + len) % len;
                      findCursor.set(next);
                      const target = filtered()[next];
                      if (target) {
                        jumpTo(target.id);
                      }
                    }}
                  />
                  <Tool
                    id="find-next"
                    icon="down"
                    label={t("extra.findNext")}
                    action={() => {
                      const len = filtered().length;
                      const next = (findCursor() + 1) % len;
                      findCursor.set(next);
                      const target = filtered()[next];
                      if (target) {
                        jumpTo(target.id);
                      }
                    }}
                  />
                </If>
                <Tool label={t("room.closeSearch")} icon="close" action={toggleSearch} />
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flexShrink: 0,
                  flexWrap: "wrap",
                }}
              >
                <Input
                  testID="find-date"
                  accessibilityLabel={t("extra.jumpDate")}
                  placeholder={t("extra.jumpDate")}
                  value={jumpDateText()}
                  onChange={(e) => jumpDateText.set(e.value)}
                  onSubmit={() => {
                    void p.w.jumpToDate(jumpDateText()).then((id) => {
                      if (id && alive) {
                        jumpTo(id);
                      }
                    });
                  }}
                  style={{
                    width: 136,
                    height: 30,
                    fontSize: 12,
                    color: c().text,
                    placeholderColor: c().muted,
                    backgroundColor: c().paper,
                    borderWidth: 1,
                    borderColor: c().border,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                  }}
                />
                <If when={!p.room.encrypted && !exporting()}>
                  <Action
                    id="server-search-open"
                    label={t("room.find")}
                    action={openMessageSearch}
                  />
                </If>
              </View>
            </View>
          );
        }}
      </If>
      <If when={p.w.cachedOffline()}>
        <View
          testID="offline-banner"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 6,
            backgroundColor: c().info,
            alignItems: "center",
          }}
        >
          <Text style={{ fontSize: 12, color: c().infoText }}>{t("room.offlineBanner")}</Text>
        </View>
      </If>
      <If when={p.w.unreadMark()}>
        {(mark) => (
          <View
            testID="unread-banner"
            style={{
              paddingHorizontal: 14,
              paddingVertical: 6,
              backgroundColor: c().tint,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ flex: 1, fontSize: 12, fontWeight: 600, color: c().accent }}>
              {t("room.unreadBanner", { count: mark().count })}
            </Text>
            <If when={firstUnreadId()}>
              {(targetId) => (
                <Action
                  id="jump-unread"
                  label={t("room.jumpUnread")}
                  action={() => {
                    jumpTo(targetId());
                    void p.w.markRoomRead(p.room);
                  }}
                />
              )}
            </If>
            <Action
              id="dismiss-unread"
              label={t("room.markRead")}
              action={() => void p.w.markRoomRead(p.room)}
            />
          </View>
        )}
      </If>
      <If when={quoteMissing()}>
        <View
          testID="quote-missing"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 6,
            backgroundColor: c().tint,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: 12, color: c().accent }}>{t("quote.missing")}</Text>
        </View>
      </If>
      <If when={p.w.historicalJump()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 5,
            backgroundColor: c().panel,
            borderBottomWidth: 1,
            borderBottomColor: c().border,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Action
            id="jump-latest"
            primary
            label={t("extra.jumpLatest")}
            action={() => {
              void p.w.returnToLatest().then(() => {
                if (!alive) {
                  return;
                }
                p.w.rememberReadingPosition(p.room.id, null);
                const last = filtered().length - 1;
                if (last >= 0) {
                  timeline?.scrollToIndex({ index: last, viewPosition: 1, animated: false });
                }
              });
            }}
          />
        </View>
      </If>
      <If
        when={filtered().length > 0 && !preparingPosition()}
        else={
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
            <Icon name={p.room.encrypted ? "lock" : "chat"} color={c().muted} size={36} />
            <Text style={{ color: c().muted, fontSize: 14 }}>
              {p.w.loading() || preparingPosition()
                ? t("room.loading")
                : p.room.encrypted && !p.w.roomKeyReady()
                  ? t("room.encrypted")
                  : query()
                    ? t("room.noMatches")
                    : t("room.noMessages")}
            </Text>
            <If when={p.room.encrypted && !p.w.roomKeyReady()}>
              <Action
                id="e2e-open-dialog"
                primary
                label={t(p.w.e2e.state() === "uninitialized" ? "e2e.initialize" : "e2e.unlock")}
                action={() => {
                  void p.w.syncE2EState().then(() => {
                    if (alive) {
                      showE2E.set(true);
                    }
                  });
                }}
              />
            </If>
          </View>
        }
      >
        <View style={{ flex: 1, minHeight: 0 }}>
          <List
            ref={(ref) => {
              timeline = ref;
              restorePosition(ref);
            }}
            each={filtered()}
            testID="timeline"
            keyExtractor={(m) => m.id}
            smoothWheel
            style={{ flex: 1 }}
            estimatedItemSize={74}
            initialScrollAtEnd={restoreStage() !== "positioning"}
            contentStyle={{ paddingVertical: 8 }}
            maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 0, animated: false }}
            onViewableItemsChange={({ viewableItems }) => {
              visibleMessages.set(new Set(viewableItems.map(({ key }) => key)));
            }}
            scrollEventThrottle={80}
            onScroll={(e) => {
              const dist = e.contentSize.height - (e.offset.y + e.size.height);
              scrollDistance = dist;
              const away = dist > 220;
              awayFromBottom.set(away);
              if (!away) {
                newBelowCount.set(0);
              }
              captureReadingPosition();
            }}
            onScrollEnd={captureReadingPosition}
            onLoadMoreAtStart={() => {
              if (p.w.previous() && !p.w.loading() && !query().trim()) {
                void p.w.load(true);
              }
            }}
            header={
              <If when={p.w.previous() && !p.w.loading()}>
                <View style={{ alignItems: "center", paddingTop: 5, paddingBottom: 4 }}>
                  <Action
                    id="older"
                    label={t("room.loadEarlier")}
                    action={() => void p.w.load(true)}
                  />
                </View>
              </If>
            }
          >
            {(item, index) => {
              const showDate = () => {
                const cur = item().time;
                if (!cur) {
                  return undefined;
                }
                const pTime = filtered()[index() - 1]?.time;
                if (!pTime || new Date(cur).toDateString() !== new Date(pTime).toDateString()) {
                  return formatDateDivider(cur);
                }
                return undefined;
              };
              return (
                <Row
                  message={item()}
                  room={p.room}
                  w={p.w}
                  remove={() => deletion.set(item())}
                  selecting={selecting() && selectable(item(), p.room.id)}
                  selected={selecting() && selection.ids().has(item().id)}
                  highlighted={highlighted() === item().id}
                  firstUnread={firstUnreadId() === item().id}
                  dateLabel={showDate()}
                  toggle={() => selection.toggle(item().id)}
                  jump={jumpTo}
                  openThread={openMessageThread}
                  openForward={(m) => forwarding.set(m)}
                  openUser={(u) => selectedUser.set(u)}
                  onReport={(m) => reporting.set(m)}
                  onReceipts={(m) => receiptsFor.set(m)}
                  onDiscuss={(m) => {
                    const title = (m.text || m.attachment || p.room.name).slice(0, 60);
                    void p.w.createDiscussion(p.room.id, title, m.id).catch((e: unknown) => {
                      if (alive) {
                        p.w.error.set(reason(e));
                      }
                    });
                  }}
                />
              );
            }}
          </List>
          <If when={awayFromBottom()}>
            <View
              role="button"
              testID="jump-bottom"
              onPress={() => {
                awayFromBottom.set(false);
                p.w.rememberReadingPosition(p.room.id, null);
                newBelowCount.set(0);
                const last = filtered().length - 1;
                if (last >= 0) {
                  timeline?.scrollToIndex({ index: last, viewPosition: 1, animated: true });
                }
              }}
              style={{
                position: "absolute",
                right: 18,
                bottom: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 18,
                borderWidth: 1,
                borderColor: newBelowCount() > 0 ? c().accent : c().border,
                backgroundColor: newBelowCount() > 0 ? c().accent : c().paper,
                boxShadow: "0 4px 14px #00000024",
                cursor: "pointer",
                ...pressTransition(),
              }}
              hoverStyle={{ opacity: 0.92 }}
              activeStyle={{ scale: 0.96 }}
            >
              <Icon
                name="arrowDown"
                size={14}
                color={newBelowCount() > 0 ? "#ffffff" : c().ink}
              />
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: newBelowCount() > 0 ? "#ffffff" : c().ink,
                }}
              >
                {newBelowCount() > 0
                  ? t("room.newMessagesBelow", { count: newBelowCount() })
                  : t("extra.jumpLatest")}
              </Text>
            </View>
          </If>
        </View>
      </If>
      <If when={deletion()}>
        {(m) => (
          <View
            style={{
              flexDirection: "row",
              paddingHorizontal: 20,
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ color: c().text, flex: 1, numberOfLines: 1 }}>
              {t(m().tcount ? "message.confirmThread" : "message.confirm")} {messageText(m())}
            </Text>
            <Action label={t("message.cancel")} action={() => deletion.set(null)} />
            <Action
              id="confirm-delete"
              label={t("message.delete")}
              primary
              action={() => {
                void p.w.remove(m());
                deletion.set(null);
              }}
            />
          </View>
        )}
      </If>
      <View
        style={{
          display: selecting() ? "none" : "flex",
          flexDirection: "column",
          flexShrink: 0,
        }}
      >
        <Each of={[p.w.composerVersion()]} key={(version) => version}>
          {() => (
            <Composer
              w={p.w}
              room={p.room}
              hide={p.hide}
              focusTarget={(focus) => {
                restoreFocus = focus;
              }}
            />
          )}
        </Each>
        <View
          style={{
            height: 20,
            marginHorizontal: 20,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
          }}
        >
          <If when={activityText(p.w.activity.participants())}>
            <TypingDots color={c().accent} />
          </If>
          <Text
            testID="room-activity"
            accessibilityLiveRegion="polite"
            style={{ color: c().muted, fontSize: 12, numberOfLines: 1, flex: 1 }}
          >
            {activityText(p.w.activity.participants())}
          </Text>
        </View>
      </View>
      <If when={dragging()}>
        {() => {
          const dropMotion = backdropMotion();
          return (
            <View
              testID="file-drop-overlay"
              style={{
                position: "absolute",
                top: 48,
                right: rightPanelOpen() ? panelWidth() + 12 : 12,
                bottom: 12,
                left: 12,
                borderRadius: 12,
                borderWidth: 2,
                borderColor: c().accent,
                backgroundColor: c().tint,
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                ...dropMotion.style,
              }}
            >
              <Icon name="clip" size={28} color={c().accent} />
              <Text style={{ fontSize: 15, fontWeight: 700, color: c().accent }}>
                {t("composer.dropHint")}
              </Text>
            </View>
          );
        }}
      </If>
      <If when={exporting()}>
        <ExportPanel
          w={p.w}
          selection={selection}
          close={closeExport}
          visible={filtered()}
          searching={!!query().trim()}
        />
      </If>
      <If when={threading()}>
        <ThreadPanel
          w={p.w}
          room={p.room}
          close={closeThreads}
          onJumpRoot={jumpTo}
          canAutoRead={
            p.canAutoRead &&
            !p.blocked &&
            !selectedUser() &&
            !forwarding() &&
            !reporting() &&
            !receiptsFor() &&
            !deletion()
          }
          focusTarget={(focus) => {
            restoreFocus = focus;
          }}
          focusedReply={focusedReply()}
          openUser={(u) => selectedUser.set(u)}
        />
      </If>
      <If when={p.tool() === "members"}>
        <MembersPanel
          w={p.w}
          room={p.room}
          close={() => p.tool.set(null)}
          openUser={(u) => selectedUser.set(u)}
        />
      </If>
      <If when={p.tool() === "pinned"}>
        <PinnedPanel
          w={p.w}
          room={p.room}
          close={() => p.tool.set(null)}
          onJump={(m) => jumpTo(m.id)}
        />
      </If>
      <If when={p.tool() === "starred"}>
        <StarredPanel
          w={p.w}
          room={p.room}
          close={() => p.tool.set(null)}
          onJump={(m) => jumpTo(m.id)}
        />
      </If>
      <If when={p.tool() === "search" && !p.room.encrypted}>
        <ServerSearchPanel
          w={p.w}
          room={p.room}
          initialQuery={searchSeed}
          close={() => p.tool.set(null)}
          onJump={(m) => {
            if (m.rid !== p.room.id) {
              return p.openSearchHit(m);
            }
            if (windowSize().width < 925) {
              p.tool.set(null);
            }
            void jumpToSearchHit(m);
          }}
        />
      </If>
      <If when={p.tool() === "files"}>
        <RoomFilesPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>
      <If when={p.tool() === "mentions"}>
        <MentionsPanel w={p.w} room={p.room} jump={jumpTo} close={() => p.tool.set(null)} />
      </If>
      <If when={p.tool() === "discussions" && !p.room.encrypted}>
        <DiscussionsPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>
      <If when={p.tool() === "calendar"}>
        <CalendarPanel w={p.w} close={() => p.tool.set(null)} />
      </If>
      <If when={external()}>
        <ExternalTools
          w={p.w}
          room={p.room}
          support={external() === "support"}
          close={() => external.set(null)}
        />
      </If>
      <Each of={p.w.apps.surface() ? [p.w.apps.surface()!] : []} key={(s) => s.version}>
        {(item) => <AppForm w={p.w} view={item().view} />}
      </Each>
      <If when={p.tool() === "videoconf"}>
        <VideoConfPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>
      <If when={p.tool() === "settings"}>
        <RoomSettingsPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>
      <If when={teamInfoOpen()}>
        <TeamInfoPanel
          w={p.w}
          room={p.room}
          top={roomHeaderHeight}
          close={() => p.tool.set(null)}
          edit={() => openPanel("settings")}
          viewChannels={() => openPanel("teamChannels")}
        />
      </If>
      <If when={p.tool() === "teamChannels"}>
        <TeamChannelsPanel
          w={p.w}
          room={p.room}
          openRoom={(rid) => {
            p.tool.set(null);
            p.w.select(rid);
          }}
          close={() => p.tool.set(null)}
        />
      </If>
      <If when={showE2E()}>
        <E2EDialog w={p.w} close={() => showE2E.set(false)} />
      </If>
      <If when={reporting()}>
        {(msg) => (
          <ReportMessageDialog w={p.w} message={msg()} close={() => reporting.set(null)} />
        )}
      </If>
      <If when={receiptsFor()}>
        {(msg) => (
          <ReadReceiptsDialog w={p.w} message={msg()} close={() => receiptsFor.set(null)} />
        )}
      </If>
      <If when={selectedUser()}>
        {(username) => (
          <UserCardDialog w={p.w} username={username()} close={() => selectedUser.set(null)} />
        )}
      </If>
      <If when={forwarding()}>
        {(msg) => <ForwardDialog w={p.w} message={msg()} close={() => forwarding.set(null)} />}
      </If>
    </View>
  );
}
