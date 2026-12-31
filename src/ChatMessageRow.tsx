import { MessageBlocks } from "./AppTools";
import { localStamp, formatLocalTime, formatLocalDate } from "./language";
import { batch, Clipboard, Image, computed, effect, cleanup, signal, Text, View } from "nsh";
import { Popover, TextView, type TextViewDocument } from "nsh/base";
import { displayMessage, documentHasTasks, webLink } from "./richText";
import { EmojiPicker, emojiPopupStyle } from "./EmojiPicker";
import { FileAttachment, ImageAttachment, SealedAttachment } from "./ImageAttachment";
import { imageURL } from "./images";
import { MessageAuthor, MessageInline, RemovalNotice } from "./MessageInline";
import { copyableMessageText } from "./permissions";
import { customEmojiUrl, formatReactionTooltip, reactionList } from "./reactions";
import { t } from "nsh/i18n";
import { messageDensity } from "./desktop";
import { formatSystemMessage } from "./systemMessages";
import { colorTransition, hoverBarMotion, pressTransition } from "./motion";
import { useDismiss } from "./overlay";
import { linkStyle, palette as c } from "./theme";
import { openMessageLink, openWeb } from "./ExternalLinks";
import {
  Action,
  authorName,
  Avatar,
  Icon,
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

export function timeLabel(ts: number) {
  if (!ts) {
    return "";
  }

  const now = new Date();
  const date = new Date(ts);
  const prefix = now.toDateString() === date.toDateString() ? "" : formatLocalDate(date) + " ";
  return prefix + formatLocalTime(date);
}

function Body(p: {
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

export function authorLabel(message: Message, workspace: Workspace) {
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

export function messageText(message: Message) {
  const sys = formatSystemMessage(message);

  if (sys) {
    return sys;
  }

  return message.placeholder ? t(message.placeholder) : message.text;
}

export function formatDateDivider(ts: number): string {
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

export function InlineLinkText(p: {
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

const EMPTY_IMAGES: NonNullable<Message["images"]> = [];
const EMPTY_FILES: NonNullable<Message["files"]> = [];
const EMPTY_QUOTES: ReturnType<typeof messageQuotes> = [];

export function Row(p: {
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
  const author = computed(() => authorLabel(p.message, p.w));
  const messageTime = computed(() => (p.message.time ? formatLocalTime(p.message.time) : ""));
  const avatarSrc = computed(() =>
    p.message.uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(p.message.username),
  );

  const images = computed(() => {
    const raw = p.message.images;
    if (!raw?.length) {
      return EMPTY_IMAGES;
    }

    const base = p.w.client.base;
    const list = raw.filter((image) => imageURL(base, image.url));
    return list.length ? list : EMPTY_IMAGES;
  });

  const files = computed(() => {
    const raw = p.message.files;
    if (!raw?.length) {
      return EMPTY_FILES;
    }

    const base = p.w.client.base;
    const list = raw.filter((file) => imageURL(base, file.url));
    return list.length ? list : EMPTY_FILES;
  });

  const quotes = computed(() => {
    const list = messageQuotes(p.message);
    return list.length ? list : EMPTY_QUOTES;
  });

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

  const displayText = computed(() => (quotes().length ? stripLeadingQuote(text()) : text()));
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
      batch(() => {
        showTranslated.set(false);
        translating.set(false);
        hover.set(false);
        reacting.set(false);
        moreOpen.set(false);
        copied.set(false);
      });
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

  const EMPTY_MENU_SECTIONS: MessageMenuEntry[][] = [];

  function buildMenuSections(): MessageMenuEntry[][] {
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

    if (p.w.canViewReadReceipts(p.message)) {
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
  }

  // Keep the menu items mounted when the pointer leaves the row to click one.
  const menuSections = computed(() =>
    moreOpen() || hover() ? buildMenuSections() : EMPTY_MENU_SECTIONS,
  );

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
            if (p.selecting || !buildMenuSections().length) {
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
            <Avatar name={author()} size={37} square src={avatarSrc()} />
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

            <Each of={p.message.urls ?? []} key={(u) => p.message.id + ":" + u.url}>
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
                    const customUrl = computed(() =>
                      r().glyph === r().emoji
                        ? customEmojiUrl(p.w.client.base, r().emoji, p.w.customEmojis())
                        : undefined,
                    );

                    const tipText = computed(() =>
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
                      ),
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
