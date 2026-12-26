import { localStamp, formatLocalTime } from "./language";
import { cleanup, Clipboard, computed, effect, Image, signal, Text, View } from "nsh";
import { Popover, TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { EmojiPicker, emojiPopupStyle } from "./EmojiPicker";
import { openMessageLink } from "./ExternalLinks";
import { FileAttachment, ImageAttachment, SealedAttachment } from "./ImageAttachment";
import { imageURL } from "./images";
import { MessageInline } from "./MessageInline";
import { useDismiss } from "./overlay";
import { copyableMessageText } from "./permissions";
import { customEmojiUrl, reactionList } from "./reactions";
import { displayMessage, documentHasTasks } from "./richText";
import type { Message, Room } from "./protocol";
import { linkStyle, palette as c } from "./theme";
import { Action, authorName, Avatar, Icon, Tip, useMainPopup } from "./ui";
import type { Workspace } from "./workspace";

export function formatShortTime(ts?: number) {
  if (!ts) {
    return "";
  }

  return formatLocalTime(ts);
}

export function ThreadBody(p: {
  message: Message;
  text: string;
  mentions?: Message["mentions"];
  w: Workspace;
  openUser?: (username: string) => void;
}) {
  const document = computed(() => displayMessage(p.text));
  const editable = computed(() => documentHasTasks(document()) && p.w.canEdit(p.message));
  const handleTaskPress = (e: { index: number; checked: boolean }) => {
    void p.w.toggleTask(p.message, e.index, e.checked);
  };

  async function open(url: string) {
    await openMessageLink(p.w, url);
  }

  return (
    <TextView
      document={document()}
      contextMenu={[{ id: "copy" }, { id: "copyLink" }, { id: "openLink" }]}
      onTaskPress={editable() ? handleTaskPress : undefined}
      links="report"
      onLinkPress={(e) => void open(e.url)}
      renderCustom={(node) => (
        <MessageInline node={node} mentions={p.mentions} w={p.w} openUser={p.openUser} />
      )}
      selectable
      styles={{
        root: { fontSize: 13, lineHeight: 20, color: c().text },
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
      }}
    />
  );
}

export function ThreadMessageAttachments(p: { w: Workspace; message: Message }) {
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

  const threadGallery = () => {
    const root = p.w.activeThread();
    const replies = p.w.threadItems();
    return root ? [root, ...replies] : replies;
  };

  return (
    <>
      <Each of={p.message.sealed ?? []} key={(file) => file.fileId}>
        {(file) => <SealedAttachment w={p.w} rid={p.message.rid} file={file()} />}
      </Each>

      <Each of={images()} key={(img) => img.url}>
        {(img) => <ImageAttachment w={p.w} image={img()} gallery={threadGallery} />}
      </Each>

      <Each of={files()} key={(file) => file.url}>
        {(file) => <FileAttachment w={p.w} file={file()} />}
      </Each>
    </>
  );
}

export function ThreadReplyRow(p: {
  w: Workspace;
  room: Room;
  reply: Message;
  focused?: boolean;
  layout: (message: Message, y: number, height: number) => void;
  openUser?: (username: string) => void;
  onEdit: (m: Message) => void;
}) {
  const hovered = signal(false);
  const reacting = signal(false);

  useMainPopup(reacting, () => reacting.set(false));
  const confirmingDelete = signal(false);
  useDismiss(confirmingDelete, () => confirmingDelete.set(false), 10);
  const copied = signal(false);
  let copyTimer: number | undefined;
  let alive = true;

  cleanup(() => {
    alive = false;
    clearTimeout(copyTimer);
  });

  const reactions = computed(() => reactionList(p.reply.reactions, p.w.me.profile.username));
  effect(() => {
    if (reactions().some((r) => r.glyph === r.emoji)) {
      void p.w.loadCustomEmojis();
    }
  });
  const canReact = () => !p.room.encrypted && !p.reply.placeholder && !p.reply.systemType;
  const author = () => authorName(p.reply, p.w.me);

  async function copyReply() {
    const text = copyableMessageText(p.reply, p.reply.text || p.reply.attachment || "");
    if (!text) {
      return;
    }

    await Clipboard.writeText(text).catch(() => {});
    if (!alive) {
      return;
    }

    copied.set(true);
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      if (alive) {
        copied.set(false);
      }
    }, 1000);
  }

  return (
    <View
      testID={"thread-reply-" + p.reply.id}
      onLayout={({ bounds }) => p.layout(p.reply, bounds.origin.y, bounds.size.height)}
      ref={(ref) => {
        if (p.focused) {
          ref.reveal({ vertical: "nearest", animated: false });
        }
      }}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={{
        flexDirection: "row",
        gap: 8,
        alignItems: "flex-start",
        paddingHorizontal: 6,
        paddingVertical: 5,
        borderRadius: 7,
        backgroundColor: p.focused ? c().tint : undefined,
      }}
      hoverStyle={{ backgroundColor: c().panel }}
    >
      <View
        role={p.reply.username ? "button" : undefined}
        onPress={
          p.reply.username && p.openUser ? () => p.openUser!(p.reply.username!) : undefined
        }
        style={{ cursor: p.reply.username && p.openUser ? "pointer" : "default" }}
      >
        <Avatar
          name={author()}
          src={p.reply.uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(p.reply.username)}
          size={28}
          square
        />
      </View>

      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
          <View
            role={p.reply.username ? "button" : undefined}
            onPress={
              p.reply.username && p.openUser ? () => p.openUser!(p.reply.username!) : undefined
            }
            style={{ cursor: p.reply.username && p.openUser ? "pointer" : "default" }}
          >
            <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink }}>{author()}</Text>
          </View>

          <If when={p.reply.time}>
            <Text
              style={{ fontSize: 11, color: c().muted }}
              tooltip={<Tip text={localStamp(p.reply.time)} />}
            >
              {formatShortTime(p.reply.time) +
                (p.reply.edited ? " · " + t("message.edited") : "")}
            </Text>
          </If>
        </View>

        <If
          when={
            p.reply.text ||
            (!p.reply.images?.length && !p.reply.files?.length && !p.reply.sealed?.length)
          }
        >
          <ThreadBody
            message={p.reply}
            text={p.reply.text || p.reply.attachment || t("message.system")}
            mentions={p.reply.mentions}
            w={p.w}
            openUser={p.openUser}
          />
        </If>

        <ThreadMessageAttachments w={p.w} message={p.reply} />

        <If when={reactions().length > 0}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, paddingTop: 2 }}>
            <Each of={reactions()} key={(r) => r.emoji}>
              {(r) => {
                const customUrl = () =>
                  r().glyph === r().emoji
                    ? customEmojiUrl(p.w.client.base, r().emoji, p.w.customEmojis())
                    : undefined;
                return (
                  <View
                    role="button"
                    testID={"thread-reaction-" + p.reply.id + "-" + r().emoji}
                    tooltip={<Tip text={r().emoji} />}
                    onPress={() => void p.w.react(p.reply, r().emoji)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 3,
                      height: 22,
                      paddingHorizontal: 6,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: r().reacted ? c().accent : c().border,
                      backgroundColor: r().reacted ? c().tint : c().paper,
                      cursor: "pointer",
                    }}
                  >
                    <If
                      when={customUrl()}
                      else={<Text style={{ fontSize: 13, color: c().ink }}>{r().glyph}</Text>}
                    >
                      {(src) => <Image src={src()} style={{ width: 14, height: 14 }} />}
                    </If>

                    <Text style={{ fontSize: 11, color: r().reacted ? c().accent : c().text }}>
                      {String(r().count)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        <If when={confirmingDelete()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 2 }}>
            <Action label={t("message.cancel")} action={() => confirmingDelete.set(false)} />
            <Action
              id={"thread-confirm-del-" + p.reply.id}
              primary
              label={t("message.delete")}
              action={() => {
                confirmingDelete.set(false);
                void p.w.remove(p.reply);
              }}
            />
          </View>
        </If>
      </View>

      <If when={hovered() || reacting() || copied()}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 2,
            borderWidth: 1,
            borderColor: c().border,
            borderRadius: 6,
            backgroundColor: c().paper,
            padding: 1,
          }}
        >
          <If when={copied()}>
            <Text style={{ fontSize: 11, color: c().muted, paddingHorizontal: 4 }}>
              {t("message.copied")}
            </Text>
          </If>

          <If when={canReact()}>
            <Popover
              open={reacting()}
              onOpenChange={({ open }) => reacting.set(open)}
              placement="bottom"
              align="end"
              offset={4}
              popupStyle={emojiPopupStyle()}
              trigger={
                <View
                  role="button"
                  testID={"thread-react-" + p.reply.id}
                  tooltip={<Tip text={t("message.react")} />}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 5,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Icon name="smilePlus" size={14} color={c().text} />
                </View>
              }
            >
              <EmojiPicker
                w={p.w}
                quick
                searchId="thread-react-emoji-search"
                close={() => reacting.set(false)}
                onSelect={({ token }) => {
                  reacting.set(false);
                  void p.w.react(p.reply, token);
                }}
              />
            </Popover>
          </If>

          <View
            role="button"
            tooltip={<Tip text={t("message.copy")} />}
            onPress={() => void copyReply()}
            style={{
              width: 24,
              height: 24,
              borderRadius: 5,
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
            hoverStyle={{ backgroundColor: c().hover }}
          >
            <Icon name="copy" size={14} color={c().text} />
          </View>

          <If when={p.w.canEdit(p.reply)}>
            <View
              role="button"
              testID={"thread-edit-" + p.reply.id}
              tooltip={<Tip text={t("message.edit")} />}
              onPress={() => p.onEdit(p.reply)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
              hoverStyle={{ backgroundColor: c().hover }}
            >
              <Icon name="edit" size={14} color={c().text} />
            </View>
          </If>

          <If when={p.w.canDelete(p.reply)}>
            <View
              role="button"
              testID={"thread-del-" + p.reply.id}
              tooltip={<Tip text={t("message.delete")} />}
              onPress={() => confirmingDelete.set(true)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
              hoverStyle={{ backgroundColor: c().hover }}
            >
              <Icon name="trash" size={14} color={c().accent} />
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
