import { readFile, stat } from "fs/promises";
import {
  Clipboard,
  openUrl,
  computed,
  effect,
  type ListRef,
  type Signal,
  keymap,
  cleanup,
  List,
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
  TextView,
  RichEditorPlugin,
  createRichEditor,
  toggleMark,
  toggleList,
  toggleNode,
  toggleWrap,
  history,
  inputRules,
  keymap as editorKeymap,
  first,
  focus,
  selectAll,
  splitListItem,
  starterKeymap,
  baseKeymap,
  markRule,
  wrappingRule,
  textblockRule,
  setLink,
  unsetLink,
  extendMarkRange,
  chain,
  suggestion,
  replaceSuggestion,
  setSuggestionOpen,
  exitSuggestion,
  type RichEditorPastedFiles,
} from "nsh/base";
import { displayMessage, webLink } from "./richText";
import { activityText } from "./activity";
import { ExportMenu, ExportPanel, panelWidth, useExportSelection } from "./ExportPanel";
import { selectable } from "./export";
import { FileAttachment, FileIcon, ImageAttachment } from "./ImageAttachment";
import { imageURL, maxAttachmentBytes } from "./images";
import { copyableMessageText } from "./permissions";
import { quickReactions, reactionGlyph, reactionList } from "./reactions";
import {
  ForwardDialog,
  MembersPanel,
  PinnedPanel,
  ServerSearchPanel,
  StarredPanel,
  UserCardDialog,
  type RoomTool,
} from "./RoomPanels";
import { t } from "nsh/i18n";
import { roomIcon } from "./Navigation";
import { ThreadPanel } from "./ThreadPanel";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, Tool } from "./ui";
import { messageQuotes, quoteLink, stripLeadingQuote, type Message, type Room } from "./protocol";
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
    if (parsed.protocol !== "file:") return null;
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
    return pathname || null;
  } catch {
    return null;
  }
}

async function readLocalFileUri(uri: string, mimeHint?: string): Promise<File | "tooLarge" | null> {
  const filePath = fileUriToPath(uri);
  if (!filePath) return null;
  const info = await stat(filePath);
  if (!info.isFile()) return null;
  if (info.size > maxAttachmentBytes) return "tooLarge";
  const bytes = await readFile(filePath);
  const name = filePath.split(/[\\/]/).pop() || "attachment";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const type = mimeHint || mimeByExt[ext] || "application/octet-stream";
  return new File([new Uint8Array(bytes)], name, { type });
}

function timeLabel(ts: number) {
  if (!ts) return "";
  const now = new Date();
  const date = new Date(ts);
  const two = (n: number) => String(n).padStart(2, "0");
  const day =
    now.toDateString() === date.toDateString()
      ? ""
      : date.getFullYear() + "/" + two(date.getMonth() + 1) + "/" + two(date.getDate()) + " ";
  return day + two(date.getHours()) + ":" + two(date.getMinutes());
}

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
const faces = ["😀", "🥳", "😄", "😊", "🤔", "😅", "👍", "👏", "✨", "🚀", "❤️", "🎉"];

type SuggestionItem = {
  kind: "mention" | "channel";
  value: string;
  label: string;
  detail?: string;
};

function Composer(p: { w: Workspace; room: Room; hide: () => void }) {
  const w = p.w;
  const rid = p.room.id;
  const version = w.composerVersion();
  const picker = signal(false);
  const linking = signal(false);
  const address = signal("");
  const remoteSuggestions = signal<SuggestionItem[]>([]);
  const suggestionIndex = signal(0);
  const locked = () => !w.canPost() || w.sending();
  const disabled = () => locked() || linking() || (!w.outgoing() && !w.file());
  const revision = signal(0);
  const contentHeight = signal(0);
  let composing = false;
  let lookupTimer: number | undefined;
  let lookupVersion = 0;
  let lastLookupKey = "";
  let lastOpenKey = "";
  const openState = { mention: false, channel: false };
  const seenKeys = { mention: 0, channel: 0 };
  const active = (type: string) => {
    revision();
    return editor.isActive(type);
  };
  const submit = new RichEditorPlugin("chat-submit").captureKeys(["Enter", "Escape"], (key) => {
    if (!alive || composing || editor.composing) return;
    const currentSuggestion = activeSuggestion();
    if (key === "Escape") {
      if (currentSuggestion) {
        editor.run(exitSuggestion(currentSuggestion.kind));
        return;
      }
      if (linking()) {
        closeLink();
        return;
      }
      if (picker()) {
        picker.set(false);
        return;
      }
      p.hide();
      return;
    }
    if (currentSuggestion && currentSuggestion.state.open && suggestions().length > 0) {
      const list = suggestions();
      applySuggestion(list[Math.min(suggestionIndex(), list.length - 1)]);
      return;
    }
    send();
  });
  submit.capturing = true;
  const editor = createRichEditor({
    doc: w.draft(),
    plugins: [
      suggestion({ key: "mention", char: "@", captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"] }),
      suggestion({ key: "channel", char: "#", captureKeys: ["ArrowUp", "ArrowDown", "Enter", "Tab"] }),
      submit,
      history(),
      // Bind Mod-a and Mod-e ahead of starterKeymap/baseKeymap: in NSH 0.9.0,
      // createRichEditor runs outside the reactive graph so those built-in
      // keymaps fall back to the host OS, letting macOS Ctrl-a/Ctrl-e
      // overwrite Mod-a/Mod-e in the non-Apple lookup table.
      editorKeymap({
        "Mod-a": selectAll(),
        "Mod-e": toggleMark("code"),
        "Shift-Enter": first([{ command: "newlineInCode" }, splitListItem("listItem")]),
      }),
      starterKeymap(),
      baseKeymap(),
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
        textblockRule("^```$", "codeBlock"),
      ]),
    ],
  });
  if (w.draft()) editor.run(focus("end"));
  let alive = true;
  const activeSuggestion = computed(() => {
    revision();
    if (locked()) return null;
    const mention = editor.suggestion("mention");
    if (mention?.active) return { kind: "mention" as const, state: mention };
    const channel = editor.suggestion("channel");
    if (channel?.active) return { kind: "channel" as const, state: channel };
    return null;
  });
  const suggestions = computed<SuggestionItem[]>(() => {
    const current = activeSuggestion();
    if (!current) return [];
    const q = (current.state.query ?? "").trim().toLowerCase();
    const seen = new Set<string>();
    const list: SuggestionItem[] = [];
    const push = (item: SuggestionItem) => {
      const key = item.value.toLowerCase();
      if (!key || seen.has(key)) return;
      if (q && !key.includes(q) && !(item.detail ?? "").toLowerCase().includes(q)) return;
      seen.add(key);
      list.push(item);
    };
    if (current.kind === "mention") {
      for (const item of remoteSuggestions()) if (item.kind === "mention") push(item);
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
    } else {
      for (const r of w.rooms()) {
        if (r.section === "direct") continue;
        const slug = r.slug || r.name;
        push({
          kind: "channel",
          value: slug,
          label: "#" + slug,
          detail: r.name !== slug ? r.name : r.topic || undefined,
        });
      }
      for (const item of remoteSuggestions()) if (item.kind === "channel") push(item);
    }
    return list.slice(0, 8);
  });
  function applySuggestion(item: SuggestionItem) {
    if (!alive || locked()) return;
    const prefix = item.kind === "mention" ? "@" : "#";
    editor.run(replaceSuggestion(prefix + item.value + " ", item.kind));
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
    const q = (current.state.query ?? "").trim();
    const key = current.kind + ":" + q;
    if (key === lastLookupKey) return;
    lastLookupKey = key;
    suggestionIndex.set(0);
    clearTimeout(lookupTimer);
    const req = ++lookupVersion;
    const kind = current.kind;
    lookupTimer = setTimeout(() => {
      if (!alive) return;
      if (kind === "mention") {
        void w.client
          .exportRecipients(q)
          .then((users) => {
            if (!alive || req !== lookupVersion) return;
            remoteSuggestions.set(
              users.map((u) => ({
                kind: "mention" as const,
                value: u.username,
                label: "@" + u.username,
                detail: u.name && u.name !== u.username ? u.name : undefined,
              })),
            );
          })
          .catch(() => {});
      } else {
        void w.client
          .autocompleteRooms(q)
          .then((rooms) => {
            if (!alive || req !== lookupVersion) return;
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
  editor.on("revision", ({ revision: next }) => {
    revision.set(next);
    if (!alive || locked()) return;
    const mention = editor.suggestion("mention");
    const channel = editor.suggestion("channel");
    const current = mention?.active
      ? { kind: "mention" as const, state: mention }
      : channel?.active
        ? { kind: "channel" as const, state: channel }
        : null;
    if (!current || current.state.keyCount <= seenKeys[current.kind]) return;
    seenKeys[current.kind] = current.state.keyCount;
    const list = suggestions();
    if (!list.length) return;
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
    editor.dispose();
    submit.dispose();
  });
  function sync(changed = false) {
    if (alive && w.selected() === rid && w.composerVersion() === version && !w.sending()) {
      w.draft.set(editor.isEmpty ? null : editor.doc);
      if (changed) w.typing();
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
    )
      return;
    sync();
    if (disabled()) return;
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
  function applyLink() {
    const href = webLink(address().trim());
    if (!href || locked()) return;
    const selection = editor.selection;
    if (editor.isActive("link")) {
      editor.run(chain([extendMarkRange("link"), setLink({ href })]));
    } else if (selection.type === "text" && selection.anchor === selection.head) {
      editor.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] });
    } else editor.run(setLink({ href }));
    closeLink();
  }
  async function pick() {
    try {
      const [picked] = await Picker.pickFiles({ maxSize: maxAttachmentBytes });
      if (!alive || !picked || w.selected() !== rid || w.sending() || w.editing()) return;
      if (picked.file) w.file.set(picked.file);
      else w.error.set({ key: "error.tooLarge" });
    } catch {
      if (alive) w.error.set({ key: "error.fileRead" });
    }
  }
  async function handlePasteFiles(paste: RichEditorPastedFiles) {
    if (!alive || locked() || w.editing() || w.selected() !== rid) return;
    if (paste.tooLarge.length > 0 && !paste.files.length && !paste.uris.length) {
      w.error.set({ key: "error.tooLarge" });
      return;
    }
    const pasted = paste.files[0];
    if (pasted) {
      if (pasted.data.byteLength > maxAttachmentBytes) {
        w.error.set({ key: "error.tooLarge" });
        return;
      }
      const name = pasted.name || "pasted-image.png";
      const type = pasted.mime || "application/octet-stream";
      w.file.set(new File([new Uint8Array(pasted.data)], name, { type }));
      return;
    }
    const uri = paste.uris[0];
    if (uri) {
      try {
        const file = await readLocalFileUri(uri);
        if (!alive || w.selected() !== rid || w.sending() || w.editing()) return;
        if (file === "tooLarge") w.error.set({ key: "error.tooLarge" });
        else if (file) w.file.set(file);
        else w.error.set({ key: "error.fileRead" });
      } catch {
        if (alive) w.error.set({ key: "error.fileRead" });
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
              const chosen = () => index() === Math.min(suggestionIndex(), suggestions().length - 1);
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
        <If when={p.w.editing()}>
          <View
            style={{
              flexDirection: "row",
              paddingHorizontal: 10,
              backgroundColor: c().tint,
              alignItems: "center",
            }}
          >
            <Text style={{ flex: 1, fontSize: 13, color: c().accent }}>{t("composer.editing")}</Text>
            <Tool
              id="cancel-edit"
              label={t("composer.cancel")}
              icon="close"
              action={() => p.w.cancelEdit()}
            />
          </View>
        </If>
        <If when={p.w.quoting()}>
          {(quoted) => (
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
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ fontSize: 12, fontWeight: 600, color: c().accent }}>
                  {t("quote.replyingTo", { author: authorLabel(quoted(), p.w) })}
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
              <Text style={{ flex: 1, color: c().text, fontSize: 13, numberOfLines: 1 }}>{file().name}</Text>
              <Tool
                id="clear-attachment"
                label={t("composer.remove")}
                icon="close"
                disabled={locked()}
                action={() => p.w.file.set(null)}
              />
            </View>
          )}
        </If>
        <RichEditor
          editor={editor}
          testID="composer"
          accessibilityLabel={t("composer.message")}
          showOnlyWhenEditable={false}
          editable={!locked()}
          autoFocus={version > 0}
          onChange={() => sync(true)}
          onBlur={() => w.activity.stopTyping()}
          onCompositionChange={(event) => {
            composing = event.composing;
          }}
          onPasteFiles={({ paste }) => void handlePasteFiles(paste)}
          pasteMaxSize={maxAttachmentBytes}
          placeholder={
            p.room.encrypted
              ? t("composer.encrypted")
              : p.room.readonly
                ? t("composer.readonly")
                : t(p.room.section === "direct" ? "composer.direct" : "composer.room", { name: p.room.name })
          }
          onContentSizeChange={({ contentSize }) => contentHeight.set(Math.ceil(contentSize.height))}
          style={{
            height: Math.min(windowSize().height < 620 ? 98 : 176, Math.max(62, contentHeight() + 16)),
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
              link: { color: c().infoText, textDecorationLine: "underline" },
            },
            nodes: {
              codeBlock: { color: c().codeText, backgroundColor: c().code, fontFamily: "monospace" },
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
        <If when={picker()}>
          <View style={{ padding: 6, flexDirection: "row", flexWrap: "wrap" }}>
            <Each of={faces}>
              {(face) => (
                <View
                  role="button"
                  onPress={() => {
                    editor.insertContent(face(), "text");
                    picker.set(false);
                    editor.focus();
                  }}
                  style={{ cursor: "pointer", padding: 5, borderRadius: 5 }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Text style={{ fontSize: 20 }}>{face()}</Text>
                </View>
              )}
            </Each>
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
          <Tool
            icon="smile"
            id="emoji"
            label={t("composer.emoji")}
            active={picker()}
            disabled={locked() || linking()}
            action={() => picker.set(!picker())}
          />
          <View style={{ backgroundColor: c().line, marginHorizontal: 6, width: 1, height: 18 }} />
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
                  disabled={locked() || linking() || (f().type !== "codeBlock" && active("codeBlock"))}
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
          <Tool
            id="attach"
            label={t("composer.attach")}
            icon="clip"
            disabled={locked() || !!p.w.editing()}
            action={pick}
          />
          <View style={{ flex: 1 }} />
          <If when={windowSize().width > 940 || (p.w.sending() && p.w.file())}>
            <Text style={{ fontSize: 11, color: c().muted, marginRight: 9 }}>
              {p.w.sending()
                ? t(p.w.file() ? "composer.uploading" : "composer.sending")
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

function Body(p: { text: string; w: Workspace }) {
  const document = computed(() => displayMessage(p.text));
  async function open(url: string) {
    if (!webLink(url)) return;
    const result = await openUrl(url).catch(() => ({ opened: false }));
    if (!result.opened) p.w.error.set({ key: "error.openLink" });
  }
  return (
    <TextView
      document={document()}
      links="report"
      onLinkPress={(e) => void open(e.url)}
      selectable
      styles={{
        root: { fontSize: 15, lineHeight: 23, color: c().text },
        paragraph: { marginVertical: 0, color: c().text, lineHeight: 23 },
        strong: { fontWeight: 700 },
        link: { color: c().infoText, textDecorationLine: "underline" },
        code: { color: c().codeText, backgroundColor: c().code, fontFamily: "monospace" },
        codeBlock: { backgroundColor: c().code, borderColor: c().border, borderRadius: 6, marginVertical: 3 },
        codeBlockCode: { color: c().codeText, fontFamily: "monospace" },
        blockquote: { borderLeftColor: c().line, borderLeftWidth: 3, paddingLeft: 10, marginVertical: 2 },
        list: { marginVertical: 0 },
        listMarker: { color: c().muted },
      }}
    />
  );
}

function authorLabel(message: Message, workspace: Workspace) {
  if (message.uid === workspace.me.id) return workspace.me.name;
  return message.author || t("message.systemAuthor");
}

function messageText(message: Message) {
  return message.placeholder ? t(message.placeholder) : message.text;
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
  toggle: () => void;
  jump: (id: string) => void;
  openThread: (message: Message) => void;
  openForward: (message: Message) => void;
  openUser: (username: string) => void;
}) {
  const author = () => authorLabel(p.message, p.w);
  const images = computed(() => {
    const base = p.w.client.base;
    return p.message.images ? p.message.images.filter((image) => imageURL(base, image.url)) : [];
  });
  const files = computed(() => {
    const base = p.w.client.base;
    return p.message.files ? p.message.files.filter((file) => imageURL(base, file.url)) : [];
  });
  const quotes = computed(() => messageQuotes(p.message));
  const reactions = computed(() => reactionList(p.message.reactions, p.w.me.profile.username));
  const text = () => messageText(p.message);
  const displayText = () => (quotes().length ? stripLeadingQuote(text()) : text());
  const copyText = () => copyableMessageText(p.message, displayText());
  const hover = signal(false);
  const reacting = signal(false);
  const copied = signal(false);
  const mine = () => p.message.uid === p.w.me.id;
  const starred = () => p.w.isStarred(p.message);
  let timeout: number | undefined;
  cleanup(() => clearTimeout(timeout));
  async function copy(value: string) {
    if (!value) return;
    if ((await Clipboard.writeText(value)) === "failed") {
      p.w.error.set({ key: "error.copyFailed" });
      return;
    }
    copied.set(true);
    clearTimeout(timeout);
    timeout = setTimeout(() => copied.set(false), 1000);
  }
  return (
    <View>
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
          <Text style={{ fontSize: 11, fontWeight: 600, color: c().accent }}>{t("room.unreadDivider")}</Text>
          <View style={{ flex: 1, height: 1, backgroundColor: c().accent }} />
        </View>
      </If>
      <View
        testID={"message-" + p.message.id}
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => {
          hover.set(false);
          reacting.set(false);
        }}
        onContextMenu={() => hover.set(true)}
        hoverStyle={{ backgroundColor: c().panel }}
        style={{
          flexDirection: "row",
          paddingHorizontal: p.selecting ? 12 : 20,
          gap: 12,
          paddingVertical: 7,
          backgroundColor: p.selected || p.highlighted ? c().tint : "transparent",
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
            src={p.message.uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(p.message.username)}
          />
        </View>
        <View style={{ flex: 1, gap: 3, minWidth: 0 }} selectable>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
            <View
              role={p.message.username ? "button" : undefined}
              testID={p.message.username ? "author-" + p.message.id : undefined}
              onPress={p.message.username ? () => p.openUser(p.message.username!) : undefined}
              style={{ cursor: p.message.username ? "pointer" : "default", flexShrink: 1 }}
            >
              <Text
                style={{
                  fontSize: 15,
                  fontWeight: 700,
                  numberOfLines: 1,
                  color: mine() ? c().accent : c().ink,
                }}
              >
                {author()}
              </Text>
            </View>
            <Text style={{ fontSize: 12, color: c().muted }}>
              {timeLabel(p.message.time) +
                (p.message.edited ? " · " + t("message.edited") : "") +
                (p.message.pinned ? " · " + t("message.pinned") : "") +
                (starred() ? " · " + t("message.starred") : "")}
            </Text>
          </View>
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
                <If when={q().author}>
                  <Text style={{ fontSize: 12, fontWeight: 600, color: c().ink }}>{q().author}</Text>
                </If>
                <Text style={{ fontSize: 13, color: c().muted, numberOfLines: 2 }}>{q().text}</Text>
              </View>
            )}
          </Each>
          <If when={displayText()}>
            <Body text={displayText()} w={p.w} />
          </If>
          <Each of={images()} key={(image) => image.url}>
            {(image) => <ImageAttachment w={p.w} image={image()} />}
          </Each>
          <Each of={files()} key={(file) => file.url}>
            {(file) => <FileAttachment w={p.w} file={file()} />}
          </Each>
          <If when={p.message.attachment !== undefined && !images().length && !files().length}>
            <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
              <Icon name="clip" size={15} color={c().muted} />
              <Text style={{ color: c().muted, fontSize: 13, numberOfLines: 1 }}>
                {p.message.attachment || t("message.attachment")}
              </Text>
            </View>
          </If>
          <If when={reactions().length > 0}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingTop: 2 }}>
              <Each of={reactions()} key={(r) => r.emoji}>
                {(r) => (
                  <View
                    role="button"
                    testID={"reaction-" + p.message.id + "-" + r().emoji.replace(/:/g, "")}
                    tooltip={t("message.reactedBy", { emoji: r().glyph, users: r().usernames.join(", ") })}
                    onPress={() => void p.w.react(p.message, r().emoji)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: r().reacted ? c().accent : c().border,
                      backgroundColor: r().reacted ? c().tint : c().panel,
                      cursor: "pointer",
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <Text style={{ fontSize: 13 }}>{r().glyph}</Text>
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
                )}
              </Each>
            </View>
          </If>
          <If when={(p.message.tcount ?? 0) > 0 && !p.message.tmid}>
            <View style={{ flexDirection: "row", paddingTop: 2 }}>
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
                }}
                hoverStyle={{ backgroundColor: c().hover }}
              >
                <Icon name="thread" size={14} color={c().accent} />
                <Text style={{ fontSize: 12, fontWeight: 600, color: c().accent }}>
                  {t("export.replies", { count: p.message.tcount ?? 0 })}
                </Text>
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
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, cursor: "pointer" }}
          />
        </If>
        <If when={!p.selecting && hover()}>
          <View
            style={{
              position: "absolute",
              top: 2,
              right: 15,
              alignItems: "flex-end",
              gap: 4,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                borderWidth: 1,
                borderRadius: 8,
                borderColor: c().border,
                backgroundColor: c().paper,
              }}
            >
              <If when={copied()}>
                <Text style={{ fontSize: 12, color: c().muted, marginLeft: 7 }}>{t("message.copied")}</Text>
              </If>
              <If when={!p.room.encrypted && !p.message.placeholder}>
                <Tool
                  id="react-open"
                  label={t("message.react")}
                  icon="smile"
                  active={reacting()}
                  action={() => reacting.update((v) => !v)}
                />
              </If>
              <If when={p.w.canPost() && !p.message.placeholder}>
                <Tool id="quote" label={t("quote.action")} icon="quote" action={() => p.w.quote(p.message)} />
              </If>
              <If when={!p.room.encrypted && !p.message.placeholder && !p.message.tmid}>
                <Tool
                  id="reply-thread"
                  label={t("thread.reply")}
                  icon="thread"
                  action={() => p.openThread(p.message)}
                />
              </If>
              <If when={!p.room.encrypted && !p.message.placeholder}>
                <Tool
                  id="forward"
                  label={t("message.forward")}
                  icon="forward"
                  action={() => p.openForward(p.message)}
                />
              </If>
              <If when={p.w.canStar(p.message)}>
                <Tool
                  id="star"
                  label={starred() ? t("message.unstar") : t("message.star")}
                  icon="star"
                  filled={starred()}
                  color={starred() ? "#e2951a" : undefined}
                  action={() => void p.w.toggleStar(p.message)}
                />
              </If>
              <If when={p.w.canPin(p.message)}>
                <Tool
                  id="pin"
                  label={p.message.pinned ? t("message.unpin") : t("message.pin")}
                  icon="pin"
                  active={!!p.message.pinned}
                  action={() => void p.w.togglePin(p.message)}
                />
              </If>
              <If when={copyText()}>
                <Tool label={t("message.copy")} icon="copy" action={() => void copy(copyText())} />
              </If>
              <If when={!p.message.placeholder}>
                <Tool
                  id="copy-link"
                  label={t("message.copyLink")}
                  icon="link"
                  action={() => void copy(quoteLink(p.w.client.base, p.room, p.message.id))}
                />
              </If>
              <If when={!mine() && !p.message.placeholder}>
                <Tool
                  id="mark-unread"
                  label={t("message.markUnread")}
                  icon="unread"
                  action={() => void p.w.markMessageUnread(p.message)}
                />
              </If>
              <If when={p.w.canEdit(p.message)}>
                <Tool id="edit" label={t("message.edit")} icon="edit" action={() => p.w.edit(p.message)} />
              </If>
              <If when={p.w.canDelete(p.message)}>
                <Tool
                  id="delete"
                  label={t("message.delete")}
                  icon="trash"
                  color={c().accent}
                  action={p.remove}
                />
              </If>
            </View>
            <If when={reacting()}>
              <View
                testID="quick-react-bar"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 4,
                  gap: 2,
                  borderWidth: 1,
                  borderRadius: 8,
                  borderColor: c().border,
                  backgroundColor: c().paper,
                }}
              >
                <Each of={quickReactions}>
                  {(emoji) => (
                    <View
                      role="button"
                      testID={"quick-react-" + emoji().replace(/:/g, "")}
                      onPress={() => {
                        reacting.set(false);
                        void p.w.react(p.message, emoji());
                      }}
                      style={{ padding: 4, borderRadius: 6, cursor: "pointer" }}
                      hoverStyle={{ backgroundColor: c().hover }}
                    >
                      <Text style={{ fontSize: 16 }}>{reactionGlyph(emoji())}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}

export function Chat(p: {
  w: Workspace;
  room: Room;
  tool: Signal<RoomTool>;
  hide: () => void;
  blocked: boolean;
}) {
  const info = signal(false);
  const leaving = signal(false);
  const search = signal(false);
  const query = signal("");
  const deletion = signal<Message | null>(null);
  const forwarding = signal<Message | null>(null);
  const selectedUser = signal<string | null>(null);
  const dragging = signal(false);
  const highlighted = signal<string | null>(null);
  const quoteMissing = signal(false);
  let timeline: ListRef | undefined;
  let highlightTimer: number | undefined;
  let quoteTimer: number | undefined;
  let alive = true;
  const selection = useExportSelection(p.w);
  const exporting = () => p.tool() === "export" && p.w.exportAccess().allowed;
  const threading = () => p.tool() === "threads";
  const rightPanelOpen = () =>
    exporting() ||
    threading() ||
    p.tool() === "members" ||
    p.tool() === "pinned" ||
    p.tool() === "starred" ||
    p.tool() === "search";
  const selecting = () => exporting() && selection.method() !== "file";
  const closeExport = () => {
    p.tool.set(null);
    selection.reset();
  };
  const closeThreads = () => {
    p.w.closeThread();
    if (p.tool() === "threads") p.tool.set(null);
  };
  const openPanel = (next: RoomTool) => {
    deletion.set(null);
    info.set(false);
    if (next !== "threads") p.w.closeThread();
    p.tool.set(p.tool() === next ? null : next);
  };
  const openThreadsList = () => {
    deletion.set(null);
    info.set(false);
    p.w.closeThread();
    p.tool.set("threads");
    void p.w.loadThreadsList();
  };
  const openMessageThread = (message: Message) => {
    deletion.set(null);
    info.set(false);
    p.tool.set("threads");
    void p.w.openThread(message);
  };
  effect(() => {
    if ((p.tool() === "more" || p.tool() === "export") && !p.w.exportAccess().allowed) closeExport();
  });
  effect(() => {
    if (p.tool() !== "threads" && p.w.activeThread()) p.w.closeThread();
  });
  cleanup(() => {
    alive = false;
    clearTimeout(highlightTimer);
    clearTimeout(quoteTimer);
    p.w.closeThread();
    p.tool.set(null);
  });
  const filtered = computed(() => {
    const q = query().trim().toLowerCase();
    return q
      ? p.w
          .items()
          .filter(
            (m) => messageText(m).toLowerCase().includes(q) || authorLabel(m, p.w).toLowerCase().includes(q),
          )
      : p.w.items();
  });
  function jumpTo(id: string) {
    if (!p.w.items().some((m) => m.id === id)) {
      quoteMissing.set(true);
      clearTimeout(quoteTimer);
      quoteTimer = setTimeout(() => quoteMissing.set(false), 3000);
      return;
    }
    if (query().trim() && !filtered().some((m) => m.id === id)) query.set("");
    const index = filtered().findIndex((m) => m.id === id);
    if (index >= 0) timeline?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    quoteMissing.set(false);
    highlighted.set(id);
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => highlighted.set(null), 2500);
  }
  function toggleSearch() {
    if (p.blocked) return;
    query.set("");
    search.update((v) => !v);
  }
  async function handleFileDrop(e: {
    uris: string[];
    mimeTypes: string[];
    files: { file: File | null; name: string; type: string; size: number; status: "read" | "tooLarge" }[];
  }) {
    dragging.set(false);
    if (!alive || !p.w.canPost() || p.w.sending() || p.w.editing()) return;
    const dropped = e.files[0];
    if (dropped) {
      if (dropped.status === "tooLarge" || dropped.size > maxAttachmentBytes) {
        p.w.error.set({ key: "error.tooLarge" });
      } else if (dropped.file) {
        p.w.file.set(dropped.file);
      }
      return;
    }
    const uri = e.uris[0];
    if (!uri) return;
    try {
      const file = await readLocalFileUri(uri, e.mimeTypes[0]);
      if (!alive || p.w.selected() !== p.room.id || p.w.sending() || p.w.editing()) return;
      if (file === "tooLarge") p.w.error.set({ key: "error.tooLarge" });
      else if (file) p.w.file.set(file);
      else p.w.error.set({ key: "error.fileRead" });
    } catch {
      if (alive) p.w.error.set({ key: "error.fileRead" });
    }
  }
  cleanup(keymap.bind("mod+f", toggleSearch));
  const firstUnreadId = () => p.w.firstUnreadId();
  return (
    <View
      testID="chat-drop-zone"
      onFileDragEnter={() => {
        if (p.w.canPost() && !p.w.editing()) dragging.set(true);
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
        style={{
          height: 47,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 13,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Tool
          id="favorite"
          label={p.room.favorite ? t("room.unfavorite") : t("room.favorite")}
          icon="star"
          filled={p.room.favorite}
          color={p.room.favorite ? "#e2951a" : c().text}
          action={() => void p.w.favorite()}
        />
        <Icon name={roomIcon(p.room)} color={c().ink} />
        <Text
          style={{
            fontSize: 16,
            fontWeight: 700,
            color: c().ink,
            numberOfLines: 1,
            flexShrink: 1,
            maxWidth: "47%",
          }}
        >
          {p.room.name}
        </Text>
        <Text style={{ fontSize: 13, color: c().muted, flex: 1, marginLeft: 7, numberOfLines: 1 }}>
          {p.room.topic}
        </Text>
        <Tool
          label={t("room.members")}
          id="room-members"
          icon="users"
          active={p.tool() === "members"}
          action={() => openPanel("members")}
        />
        <If when={!p.room.encrypted}>
          <Tool
            label={t("thread.list")}
            id="room-threads"
            icon="thread"
            active={threading()}
            action={() => (threading() ? closeThreads() : openThreadsList())}
          />
          <Tool
            label={t("room.pinnedList")}
            id="room-pinned"
            icon="pin"
            active={p.tool() === "pinned"}
            action={() => openPanel("pinned")}
          />
          <Tool
            label={t("room.starredList")}
            id="room-starred"
            icon="star"
            active={p.tool() === "starred"}
            action={() => openPanel("starred")}
          />
        </If>
        <Tool label={t("room.info")} id="info" icon="info" active={info()} action={() => info.set(!info())} />
        <Tool label={t("room.find")} id="find" icon="search" active={search()} action={toggleSearch} />
        <If when={p.w.exportAccess().allowed}>
          <ExportMenu
            tool={p.tool}
            open={() => {
              deletion.set(null);
              info.set(false);
              p.w.activity.stopTyping();
              selection.reset();
              p.tool.set("export");
            }}
          />
        </If>
      </View>
      <If when={p.room.announcement}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            backgroundColor: c().info,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
          }}
        >
          <Text style={{ fontSize: 13, color: c().infoText, numberOfLines: 2, flexShrink: 1 }}>
            {p.room.announcement}
          </Text>
        </View>
      </If>
      <If when={info()}>
        <View style={{ padding: 12, gap: 6, backgroundColor: c().panel }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ fontWeight: 600, color: c().ink, flex: 1 }}>
              {p.room.name + "  ·  " + t(`section.${p.room.section}`)}
            </Text>
            <If when={!leaving()}>
              <Action
                id="room-leave"
                label={t(p.room.section === "direct" ? "rooms.closeDm" : "rooms.leave")}
                action={() => leaving.set(true)}
              />
            </If>
          </View>
          <Text style={{ fontSize: 13, color: c().muted }}>{p.room.topic || t("room.noTopic")}</Text>
          <Text style={{ fontSize: 13, color: c().muted }}>
            {p.w.client.base} · {t(`status.${p.w.status()}`)}
          </Text>
          <If when={leaving()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}>
              <Text style={{ flex: 1, fontSize: 13, color: c().text }}>
                {t(p.room.section === "direct" ? "rooms.confirmCloseDm" : "rooms.confirmLeave", {
                  name: p.room.name,
                })}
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
      </If>
      <If when={search()}>
        <View
          style={{
            flexDirection: "row",
            paddingHorizontal: 15,
            paddingVertical: 4,
            alignItems: "center",
            backgroundColor: c().panel,
            gap: 9,
          }}
        >
          <Icon name="search" size={16} />
          <Input
            autoFocus
            testID="find-input"
            placeholder={t("room.search")}
            value={query()}
            onChange={(e) => query.set(e.value)}
            style={{ flex: 1, height: 34, fontSize: 14, color: c().text, placeholderColor: c().muted }}
          />
          <Text style={{ color: c().muted, fontSize: 13 }}>
            {t(filtered().length === 1 ? "room.match" : "room.matches", { count: filtered().length })}
          </Text>
          <If when={!p.room.encrypted}>
            <Action
              id="server-search-open"
              label={t("room.serverSearch")}
              action={() => openPanel("search")}
            />
          </If>
          <Tool label={t("room.closeSearch")} icon="close" action={toggleSearch} />
        </View>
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
                <Action id="jump-unread" label={t("room.jumpUnread")} action={() => jumpTo(targetId())} />
              )}
            </If>
            <Action
              id="dismiss-unread"
              label={t("room.markRead")}
              action={() => {
                p.w.dismissUnread();
                void p.w.markRead();
              }}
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
      <If when={p.w.previous() && !p.w.loading()}>
        <View style={{ alignItems: "center", paddingTop: 5 }}>
          <Action id="older" label={t("room.loadEarlier")} action={() => void p.w.load(true)} />
        </View>
      </If>
      <If
        when={filtered().length > 0}
        else={
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
            <Icon name={p.room.encrypted ? "lock" : "chat"} color={c().muted} size={36} />
            <Text style={{ color: c().muted, fontSize: 14 }}>
              {p.w.loading()
                ? t("room.loading")
                : p.room.encrypted
                  ? t("room.encrypted")
                  : query()
                    ? t("room.noMatches")
                    : t("room.noMessages")}
            </Text>
          </View>
        }
      >
        <List
          ref={(ref) => {
            timeline = ref;
          }}
          each={filtered()}
          testID="timeline"
          keyExtractor={(m) => m.id}
          style={{ flex: 1 }}
          estimatedItemSize={74}
          initialScrollAtEnd
          contentStyle={{ paddingVertical: 8 }}
          maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 96, animated: false }}
        >
          {(item) => (
            <Row
              message={item()}
              room={p.room}
              w={p.w}
              remove={() => deletion.set(item())}
              selecting={selecting() && selectable(item(), p.room.id)}
              selected={selecting() && selection.ids().has(item().id)}
              highlighted={highlighted() === item().id}
              firstUnread={firstUnreadId() === item().id}
              toggle={() => selection.toggle(item().id)}
              jump={jumpTo}
              openThread={openMessageThread}
              openForward={(m) => forwarding.set(m)}
              openUser={(u) => selectedUser.set(u)}
            />
          )}
        </List>
      </If>
      <If when={deletion()}>
        {(m) => (
          <View style={{ flexDirection: "row", paddingHorizontal: 20, alignItems: "center", gap: 8 }}>
            <Text style={{ color: c().text, flex: 1, numberOfLines: 1 }}>
              {t("message.confirm")} {messageText(m())}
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
      <View style={{ display: selecting() ? "none" : "flex", flexDirection: "column", flexShrink: 0 }}>
        <Each of={[p.w.composerVersion()]} key={(version) => version}>
          {() => <Composer w={p.w} room={p.room} hide={p.hide} />}
        </Each>
        <View style={{ height: 20, marginHorizontal: 20, justifyContent: "center" }}>
          <Text
            testID="room-activity"
            accessibilityLiveRegion="polite"
            style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}
          >
            {activityText(p.w.activity.participants())}
          </Text>
        </View>
      </View>
      <If when={dragging()}>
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
          }}
        >
          <Icon name="clip" size={28} color={c().accent} />
          <Text style={{ fontSize: 15, fontWeight: 700, color: c().accent }}>{t("composer.dropHint")}</Text>
        </View>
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
        <ThreadPanel w={p.w} room={p.room} close={closeThreads} />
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
        <PinnedPanel w={p.w} room={p.room} close={() => p.tool.set(null)} onJump={(m) => jumpTo(m.id)} />
      </If>
      <If when={p.tool() === "starred"}>
        <StarredPanel w={p.w} room={p.room} close={() => p.tool.set(null)} onJump={(m) => jumpTo(m.id)} />
      </If>
      <If when={p.tool() === "search"}>
        <ServerSearchPanel
          w={p.w}
          room={p.room}
          initialQuery={query()}
          close={() => p.tool.set(null)}
          onJump={(m) => jumpTo(m.id)}
        />
      </If>
      <If when={selectedUser()}>
        {(username) => <UserCardDialog w={p.w} username={username()} close={() => selectedUser.set(null)} />}
      </If>
      <If when={forwarding()}>
        {(msg) => <ForwardDialog w={p.w} message={msg()} close={() => forwarding.set(null)} />}
      </If>
    </View>
  );
}
