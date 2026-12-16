import {
  Clipboard,
  openUrl,
  computed,
  effect,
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
} from "nsh/base";
import { displayMessage, webLink } from "./richText";
import { activityText } from "./activity";
import { ExportMenu, ExportPanel, panelWidth, useExportSelection } from "./ExportPanel";
import { selectable } from "./export";
import { FileIcon, ImageAttachment } from "./ImageAttachment";
import { imageURL, maxAttachmentBytes } from "./images";
import { t } from "nsh/i18n";
import { roomIcon } from "./Navigation";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, Tool } from "./ui";
import type { Message, Room } from "./protocol";
import type { Workspace } from "./workspace";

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

function Composer(p: { w: Workspace; room: Room; hide: () => void }) {
  const w = p.w;
  const rid = p.room.id;
  const version = w.composerVersion();
  const picker = signal(false);
  const linking = signal(false);
  const address = signal("");
  const locked = () => p.room.readonly || p.room.encrypted || w.sending() || w.status() === "expired";
  const disabled = () => locked() || linking() || (!w.outgoing() && !w.file());
  const revision = signal(0);
  const contentHeight = signal(0);
  const active = (type: string) => {
    revision();
    return editor.isActive(type);
  };
  const submit = new RichEditorPlugin("chat-submit").captureKeys(["Enter", "Escape"], (key) => {
    if (!alive || editor.composing) return;
    if (key === "Escape") p.hide();
    else send();
  });
  submit.capturing = true;
  const editor = createRichEditor({
    doc: w.draft(),
    plugins: [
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
  editor.on("revision", ({ revision: next }) => revision.set(next));
  cleanup(() => {
    alive = false;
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

  return (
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
          <Tool id="cancel-edit" label={t("composer.cancel")} icon="close" action={() => p.w.cancelEdit()} />
        </View>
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
        pasteMaxSize={maxAttachmentBytes}
        placeholder={
          p.room.encrypted
            ? t("composer.encrypted")
            : p.room.readonly
              ? t("composer.readonly")
              : t(p.room.section === "direct" ? "composer.direct" : "composer.room", { name: p.room.name })
        }
        onContentSizeChange={({ contentSize }) => contentHeight.set(Math.ceil(contentSize.height))}
        style={{ height: Math.min(windowSize().height < 620 ? 98 : 176, Math.max(62, contentHeight() + 16)) }}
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
        <If when={p.w.client}>
          <Tool
            id="attach"
            label={t("composer.attach")}
            icon="clip"
            disabled={locked() || !!p.w.editing()}
            action={pick}
          />
        </If>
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
  w: Workspace;
  remove: () => void;
  selecting: boolean;
  selected: boolean;
  toggle: () => void;
}) {
  const author = () => authorLabel(p.message, p.w);
  const images = computed(() => {
    const base = p.w.client?.base;
    return base && p.message.images ? p.message.images.filter((image) => imageURL(base, image.url)) : [];
  });
  const text = () => messageText(p.message);
  const hover = signal(false);
  const copied = signal(false);
  const mine = () => p.message.uid === p.w.me.id;
  let timeout: number | undefined;
  cleanup(() => clearTimeout(timeout));
  async function copy() {
    if ((await Clipboard.writeText(text())) === "failed") return;
    copied.set(true);
    clearTimeout(timeout);
    timeout = setTimeout(() => copied.set(false), 1000);
  }
  return (
    <View
      testID={"message-" + p.message.id}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      onContextMenu={() => hover.set(true)}
      hoverStyle={{ backgroundColor: c().panel }}
      style={{
        flexDirection: "row",
        paddingHorizontal: p.selecting ? 12 : 20,
        gap: 12,
        paddingVertical: 7,
        backgroundColor: p.selected ? c().tint : "transparent",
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
      <Avatar name={author()} size={37} square src={p.message.uid === p.w.me.id ? p.w.avatar() : undefined} />
      <View style={{ flex: 1, gap: 3, minWidth: 0 }} selectable>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
          <Text
            style={{
              fontSize: 15,
              fontWeight: 700,
              numberOfLines: 1,
              flexShrink: 1,
              color: mine() ? c().accent : c().ink,
            }}
          >
            {author()}
          </Text>
          <Text style={{ fontSize: 12, color: c().muted }}>
            {timeLabel(p.message.time) + (p.message.edited ? " · " + t("message.edited") : "")}
          </Text>
        </View>
        <If when={text()}>
          <Body text={text()} w={p.w} />
        </If>
        <Each of={images()} key={(image) => image.url}>
          {(image) => <ImageAttachment w={p.w} image={image()} />}
        </Each>
        <If when={p.message.attachment !== undefined && !images().length}>
          <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
            <Icon name="clip" size={15} color={c().muted} />
            <Text style={{ color: c().muted, fontSize: 13, numberOfLines: 1 }}>
              {p.message.attachment || t("message.attachment")}
            </Text>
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
          <If when={text()}>
            <Tool label={t("message.copy")} icon="copy" action={copy} />
          </If>
          <If when={mine() && !p.w.room()?.readonly}>
            <If when={p.message.attachment === undefined && !p.message.placeholder}>
              <Tool id="edit" label={t("message.edit")} icon="edit" action={() => p.w.edit(p.message)} />
            </If>
            <Tool id="delete" label={t("message.delete")} icon="trash" color={c().accent} action={p.remove} />
          </If>
        </View>
      </If>
    </View>
  );
}

export function Chat(p: {
  w: Workspace;
  room: Room;
  tool: Signal<"more" | "export" | null>;
  connect: () => void;
  hide: () => void;
  blocked: boolean;
}) {
  const info = signal(false);
  const search = signal(false);
  const query = signal("");
  const deletion = signal<Message | null>(null);
  const selection = useExportSelection(p.w);
  const exporting = () => p.tool() === "export" && p.w.exportAccess().allowed;
  const selecting = () => exporting() && selection.method() !== "file";
  const closeExport = () => {
    p.tool.set(null);
    selection.reset();
  };
  effect(() => {
    if (p.tool() && !p.w.exportAccess().allowed) closeExport();
  });
  cleanup(() => p.tool.set(null));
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
  function toggleSearch() {
    if (p.blocked) return;
    query.set("");
    search.update((v) => !v);
  }
  cleanup(keymap.bind("mod+f", toggleSearch));
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        backgroundColor: c().paper,
        paddingRight: exporting() ? panelWidth() : 0,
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
      <If when={!p.w.client || p.room.announcement}>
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
            {p.w.client ? p.room.announcement : t("room.demo")}
          </Text>
          <If when={!p.w.client}>
            <View role="button" testID="sign-in" onPress={p.connect} style={{ cursor: "pointer" }}>
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: c().infoText,
                  textDecorationLine: "underline",
                }}
              >
                {t("login.connect")}
              </Text>
            </View>
          </If>
        </View>
      </If>
      <If when={info()}>
        <View style={{ padding: 12, gap: 6, backgroundColor: c().panel }}>
          <Text style={{ fontWeight: 600, color: c().ink }}>
            {p.room.name + "  ·  " + t(`section.${p.room.section}`)}
          </Text>
          <Text style={{ fontSize: 13, color: c().muted }}>{p.room.topic || t("room.noTopic")}</Text>
          <Text style={{ fontSize: 13, color: c().muted }}>
            {p.w.client?.base || t("room.local")} · {t(`status.${p.w.status()}`)}
          </Text>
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
          <Tool label={t("room.closeSearch")} icon="close" action={toggleSearch} />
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
              w={p.w}
              remove={() => deletion.set(item())}
              selecting={selecting() && selectable(item(), p.room.id)}
              selected={selecting() && selection.ids().has(item().id)}
              toggle={() => selection.toggle(item().id)}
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
      <If when={exporting()}>
        <ExportPanel
          w={p.w}
          selection={selection}
          close={closeExport}
          visible={filtered()}
          searching={!!query().trim()}
        />
      </If>
    </View>
  );
}
