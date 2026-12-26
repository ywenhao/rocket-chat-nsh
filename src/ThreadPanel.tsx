import { AppComposer } from "./AppTools";
import { localStamp } from "./language";
import {
  batch,
  cleanup,
  computed,
  effect,
  Picker,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type ScrollRef,
  type InputRef,
} from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { EmojiPickerButton } from "./EmojiPicker";
import { panelWidth } from "./ExportPanel";
import { RemovalNotice } from "./MessageInline";
import { colorTransition, panelMotion, TypingDots } from "./motion";
import { useDismiss } from "./overlay";
import type { Message, Room } from "./protocol";
import { palette as c } from "./theme";
import { Action, authorName, Avatar, Icon, Tip, Tool } from "./ui";
import type { Workspace } from "./workspace";
import {
  formatShortTime,
  ThreadBody,
  ThreadMessageAttachments,
  ThreadReplyRow,
} from "./ThreadReplyRow";

export function ThreadPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  onJumpRoot?: (id: string) => void;
  focusedReply?: string | null;
  openUser?: (username: string) => void;
  canAutoRead: boolean;
  focusTarget: (focus: () => void) => void;
}) {
  const draft = signal("");
  const workspace = p.w;
  const restoreSelection = workspace.threadSelection;
  const alsoSend = signal(false);
  const followBusy = signal(false);
  const expanded = signal(false);
  const listFilter = signal<"all" | "following" | "unread">("all");
  const listSearch = signal("");
  const emojiOpen = signal(false);
  const editingReply = signal<Message | null>(null);
  const savingEdit = signal(false);

  useDismiss(
    () => Boolean(editingReply()) && !savingEdit(),
    () => {
      editingReply.set(null);
      const root = p.w.activeThread();
      draft.set(root ? p.w.threadDraft(root.id) : "");
    },
    12,
  );
  let threadScroll: ScrollRef | undefined;
  let input: InputRef | undefined;
  let lastReplyCount = 0;
  let alive = true;
  let currentThreadId = "";
  let atEnd = true;
  let pendingPosition: ReturnType<Workspace["threadPosition"]>;
  const rows = new Map<string, { y: number; height: number }>();
  const rowsVersion = signal(0);
  const viewportHeight = signal(0);
  const scrollTop = signal(0);
  const reading = signal(false);

  // Subscriptions and replies can arrive in either order. Only acknowledge a
  // thread once its final reply is actually visible in the foreground.
  effect(() => {
    rowsVersion();
    const root = p.w.activeThread();

    if (
      !root ||
      !p.canAutoRead ||
      reading() ||
      p.w.threadLoading() ||
      p.w.threadHasMore() ||
      p.w.cachedOffline() ||
      p.w.status() === "expired" ||
      p.w.error() ||
      !p.room.unreadThreads?.includes(root.id)
    ) {
      return;
    }

    const last = p.w.threadItems().at(-1);
    const metrics = last ? rows.get(last.id) : undefined;
    const bottom = metrics ? metrics.y + metrics.height : -1;

    if (
      !last ||
      last.tmid !== root.id ||
      (last.placeholder && last.systemType !== "rm") ||
      !metrics ||
      (root.tlm && (last.time || 0) < root.tlm) ||
      !viewportHeight() ||
      bottom > scrollTop() + viewportHeight() + 1 ||
      bottom <= scrollTop()
    ) {
      return;
    }

    reading.set(true);
    void p.w.markThreadRead(root.id).finally(() => {
      if (alive) {
        reading.set(false);
      }
    });
  });

  let rowsQueued = false;

  function bumpRows() {
    if (rowsQueued) {
      return;
    }

    rowsQueued = true;
    queueMicrotask(() => {
      rowsQueued = false;
      if (alive) {
        rowsVersion.update((v) => v + 1);
      }
    });
  }

  function measureReply(reply: Message, y: number, height: number) {
    if (!currentThreadId || reply.tmid !== currentThreadId) {
      return;
    }

    const prev = rows.get(reply.id);

    if (!prev || Math.abs(prev.y - y) > 0.5 || Math.abs(prev.height - height) > 0.5) {
      rows.set(reply.id, { y, height });
      bumpRows();
    }

    if (!pendingPosition || p.focusedReply || p.w.threadLoading()) {
      return;
    }

    const anchor = pendingPosition;
    if (anchor.messageId !== reply.id) {
      return;
    }

    pendingPosition = undefined;
    threadScroll?.scrollTo({ y: Math.max(0, y + anchor.offset), animated: false });
  }

  function storePosition(y: number) {
    if (!currentThreadId || pendingPosition || p.w.threadLoading()) {
      return;
    }

    const first = p.w.threadItems().find((m) => {
      const row = rows.get(m.id);
      return row && row.y + row.height > y && m.systemType !== "rm";
    });

    if (!first) {
      return;
    }

    p.w.rememberThreadPosition(currentThreadId, {
      messageId: first.id,
      time: first.time,
      offset: y - rows.get(first.id)!.y,
    });
  }

  const locked = computed(
    () =>
      (!editingReply() && p.w.collisions().has("thread:" + p.w.activeThread()?.id)) ||
      !p.w.canPost() ||
      (p.room.encrypted && !p.w.roomKeyReady()) ||
      p.w.threadSending() ||
      savingEdit(),
  );

  const canSend = computed(() => !locked() && !!draft().trim());
  const inputHeight = computed(() => {
    const text = draft();
    let lines = 1;

    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        lines++;
        if (lines >= 5) {
          break;
        }
      }
    }

    return Math.min(104, 36 + 18 * (lines - 1));
  });

  const unreadThreadSet = computed(() => new Set(p.room.unreadThreads ?? []));

  const filteredThreads = computed(() => {
    const q = listSearch().trim().toLowerCase();
    const filter = listFilter();
    const unread = unreadThreadSet();
    return p.w.threadList().filter((item) => {
      if (filter === "following" && !(item.replies ?? []).includes(p.w.me.id)) {
        return false;
      }

      if (filter === "unread" && !unread.has(item.id)) {
        return false;
      }

      if (!q) {
        return true;
      }

      return (
        item.text.toLowerCase().includes(q) ||
        authorName(item, p.w.me).toLowerCase().includes(q) ||
        (item.attachment?.toLowerCase().includes(q) ?? false)
      );
    });
  });

  effect(() => {
    const root = p.w.activeThread();
    const nextId = root?.id ?? "";

    if (nextId !== currentThreadId) {
      if (currentThreadId) {
        p.w.publishThreadTyping(currentThreadId, false);
      }

      currentThreadId = nextId;
      rows.clear();
      pendingPosition = nextId && !p.focusedReply ? p.w.threadPosition(nextId) : undefined;
      atEnd = !pendingPosition && !p.focusedReply;
      lastReplyCount = 0;

      batch(() => {
        rowsVersion.update((v) => v + 1);
        scrollTop.set(0);
        emojiOpen.set(false);
        editingReply.set(null);
        draft.set(root ? p.w.threadDraft(root.id) : "");
        alsoSend.set(false);
      });
    }
  });

  effect(() => {
    const replies = p.w.threadItems();
    const editing = editingReply();

    if (editing) {
      const live = replies.find((m) => m.id === editing.id);
      if (!live || live.systemType === "rm" || !p.w.canEdit(live)) {
        editingReply.set(null);
        const root = p.w.activeThread();
        draft.set(root ? p.w.threadDraft(root.id) : "");
      }
    }

    if (p.w.threadLoading()) {
      return;
    }

    if (pendingPosition && replies.length && !p.focusedReply) {
      const anchor = pendingPosition;
      const target =
        replies.find((m) => m.id === anchor.messageId) ??
        replies.find((m) => m.time >= anchor.time) ??
        replies.at(-1)!;
      pendingPosition = {
        ...anchor,
        messageId: target.id,
        offset: target.id === anchor.messageId ? anchor.offset : 0,
      };

      const row = rows.get(target.id);
      if (row) {
        measureReply(target, row.y, row.height);
      }
    } else if (replies.length > lastReplyCount && atEnd && !p.focusedReply) {
      const thread = currentThreadId;
      queueMicrotask(() => {
        if (alive && currentThreadId === thread && !p.focusedReply && atEnd) {
          threadScroll?.scrollToEnd?.({ animated: false });
        }
      });
    }

    lastReplyCount = replies.length;
  });

  cleanup(() => {
    alive = false;
    if (currentThreadId) {
      p.w.publishThreadTyping(currentThreadId, false);
    }
  });

  async function send() {
    const root = p.w.activeThread();
    if (!root || locked() || !draft().trim()) {
      return;
    }

    const editing = editingReply();

    if (editing) {
      savingEdit.set(true);

      try {
        if (
          (await p.w.editThreadMessage(editing, draft())) &&
          alive &&
          p.w.activeThread()?.id === root.id &&
          editingReply() === editing
        ) {
          editingReply.set(null);
          draft.set(p.w.threadDraft(root.id));
        }
      } finally {
        if (alive) {
          savingEdit.set(false);
        }
      }

      return;
    }

    p.w.publishThreadTyping(root.id, false);

    if (
      (await p.w.sendThreadReply(root, draft(), alsoSend())) &&
      alive &&
      p.w.activeThread()?.id === root.id
    ) {
      draft.set(p.w.threadDraft(root.id));
      alsoSend.set(false);
    }
  }

  async function attachFile() {
    const root = p.w.activeThread();
    if (!root || locked() || !p.w.uploadsEnabled() || editingReply()) {
      return;
    }

    const picked = await Picker.pickFiles({
      multiple: false,
      maxSize: p.w.uploadLimit(),
    }).catch(() => []);
    const file = picked[0]?.file;
    if (!file || !alive || p.w.activeThread()?.id !== root.id || locked() || editingReply()) {
      return;
    }

    const caption = draft().trim();

    if (
      (await p.w.uploadThreadFile(root, file, caption)) &&
      alive &&
      caption &&
      p.w.activeThread()?.id === root.id
    ) {
      draft.set(p.w.threadDraft(root.id));
    }
  }

  const width = () =>
    expanded()
      ? Math.min(Math.round(panelWidth() * 1.45), Math.max(360, windowSize().width - 120))
      : panelWidth();
  const enter = panelMotion();

  return (
    <View
      testID={p.w.activeThread() ? "thread-panel" : "threads-panel"}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: width(),
        borderLeftWidth: 1,
        borderLeftColor: c().border,
        backgroundColor: c().paper,
        ...enter.style,
      }}
    >
      <View
        style={{
          height: 47,
          paddingHorizontal: 10,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <If when={p.w.activeThread()}>
          <Tool
            id="thread-back"
            label={t("thread.list")}
            icon="left"
            action={() => {
              p.w.closeThread();
              void p.w.loadThreadsList();
            }}
          />
        </If>

        <Icon name="thread" size={16} color={c().ink} />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 15,
            fontWeight: 700,
            color: c().ink,
            numberOfLines: 1,
          }}
        >
          {t(p.w.activeThread() ? "thread.title" : "thread.list")}
        </Text>

        <If when={p.w.activeThread()}>
          {(root) => {
            const following = () => (root().replies ?? []).includes(p.w.me.id);

            return (
              <Action
                id="thread-follow"
                primary={following()}
                disabled={followBusy()}
                label={t(following() ? "thread.following" : "thread.follow")}
                action={() => {
                  if (followBusy()) {
                    return;
                  }

                  followBusy.set(true);
                  void p.w.toggleFollowThread(root()).finally(() => {
                    if (alive) {
                      followBusy.set(false);
                    }
                  });
                }}
              />
            );
          }}
        </If>

        <Tool
          id="thread-expand"
          label={t(expanded() ? "preview.collapse" : "preview.expand")}
          icon={expanded() ? "restore" : "maximize"}
          action={() => expanded.update((v) => !v)}
        />

        <Tool id="thread-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>

      <If
        when={p.w.activeThread()}
        else={
          <View style={{ flex: 1, minHeight: 0 }}>
            <View
              style={{
                padding: 10,
                gap: 8,
                borderBottomWidth: 1,
                borderBottomColor: c().border,
              }}
            >
              <Input
                testID="threads-search"
                accessibilityLabel={t("thread.searchPlaceholder")}
                value={listSearch()}
                onChange={(e) => listSearch.set(e.value)}
                placeholder={t("thread.searchPlaceholder")}
                style={{
                  height: 32,
                  borderWidth: 1,
                  borderColor: c().line,
                  borderRadius: 6,
                  paddingHorizontal: 9,
                  fontSize: 12,
                  color: c().ink,
                  placeholderColor: c().muted,
                  backgroundColor: c().panel,
                }}
              />

              <View style={{ flexDirection: "row", gap: 6 }}>
                <Each of={["all", "following", "unread"] as const}>
                  {(tab) => (
                    <View
                      role="button"
                      testID={"threads-filter-" + tab()}
                      onPress={() => listFilter.set(tab())}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 6,
                        cursor: "pointer",
                        backgroundColor: listFilter() === tab() ? c().tint : c().panel,
                      }}
                      hoverStyle={{ backgroundColor: c().hover }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: listFilter() === tab() ? 700 : 500,
                          color: listFilter() === tab() ? c().accent : c().muted,
                        }}
                      >
                        {t(`thread.filter_${tab()}`)}
                        {tab() === "unread" && p.room.unreadThreads?.length
                          ? ` (${p.room.unreadThreads.length})`
                          : ""}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>

            <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 10 }}>
              <If when={p.w.threadListLoading()}>
                <Text style={{ color: c().muted, fontSize: 13 }}>{t("room.loading")}</Text>
              </If>

              <If when={!p.w.threadListLoading() && !filteredThreads().length}>
                <Text style={{ color: c().muted, fontSize: 13 }}>{t("thread.empty")}</Text>
              </If>

              <Each of={filteredThreads()} key={(item) => item.id}>
                {(item) => {
                  const following = () => (item().replies ?? []).includes(p.w.me.id);

                  return (
                    <View
                      role="button"
                      testID={"thread-item-" + item().id}
                      onPress={() => void p.w.openThread(item())}
                      style={{
                        padding: 10,
                        gap: 4,
                        borderWidth: 1,
                        borderColor: c().border,
                        borderRadius: 8,
                        backgroundColor: c().panel,
                        cursor: "pointer",
                      }}
                      hoverStyle={{ backgroundColor: c().hover }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Avatar
                          name={authorName(item(), p.w.me)}
                          src={
                            item().uid === p.w.me.id
                              ? p.w.avatar()
                              : p.w.avatarOf(item().username)
                          }
                          size={22}
                          square
                        />

                        <Text
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontSize: 13,
                            fontWeight: 600,
                            color: c().ink,
                            numberOfLines: 1,
                          }}
                        >
                          {authorName(item(), p.w.me)}
                        </Text>

                        <If when={item().tlm}>
                          {(tlm) => (
                            <Text style={{ fontSize: 11, color: c().muted }}>
                              {formatShortTime(tlm())}
                            </Text>
                          )}
                        </If>

                        <Text style={{ fontSize: 11, color: c().accent, fontWeight: 600 }}>
                          {t("export.replies", { count: item().tcount ?? 0 })}
                        </Text>

                        <View
                          role="button"
                          tooltip={
                            <Tip
                              text={following() ? t("message.unfollow") : t("message.follow")}
                            />
                          }
                          onPress={() => void p.w.toggleFollowThread(item())}
                          style={{ padding: 2, borderRadius: 4, cursor: "pointer" }}
                        >
                          <Icon
                            name={following() ? "bell" : "bellOff"}
                            size={13}
                            color={following() ? c().accent : c().muted}
                          />
                        </View>
                      </View>

                      <Text style={{ fontSize: 13, color: c().text, numberOfLines: 2 }}>
                        {item().text || item().attachment || t("message.system")}
                      </Text>

                      <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
                        <Each of={(item().replies ?? []).slice(0, 4)} key={(id) => id}>
                          {(id) => (
                            <If when={p.w.threadParticipants()[id()]}>
                              {(user) => (
                                <View tooltip={<Tip text={user().name} />}>
                                  <Avatar
                                    name={user().name}
                                    size={20}
                                    src={
                                      id() === p.w.me.id
                                        ? p.w.avatar()
                                        : p.w.avatarOf(user().username)
                                    }
                                  />
                                </View>
                              )}
                            </If>
                          )}
                        </Each>

                        <If when={(item().replies?.length ?? 0) > 4}>
                          <Text style={{ fontSize: 11, color: c().muted }}>
                            {t("thread.participants", { count: item().replies?.length ?? 0 })}
                          </Text>
                        </If>

                        <View style={{ flex: 1 }} />

                        <If when={p.room.unreadThreads?.includes(item().id)}>
                          <Tool
                            id={"thread-read-" + item().id}
                            icon="check"
                            label={t("room.markRead")}
                            action={() => void p.w.markThreadRead(item().id)}
                          />
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>

              <If when={p.w.threadListHasMore() && !p.w.threadListLoading()}>
                <Action
                  id="threads-more"
                  label={t("room.loadMore")}
                  action={() => void p.w.loadThreadsList(true)}
                />
              </If>
            </Scroll>
          </View>
        }
      >
        {(root) => (
          <View style={{ flex: 1, minHeight: 0 }}>
            <Scroll
              ref={(ref) => {
                threadScroll = ref;
              }}
              smoothWheel
              testID="thread-scroll"
              onLayout={({ bounds }) => viewportHeight.set(bounds.size.height)}
              scrollEventThrottle={80}
              onScroll={(e) => {
                atEnd = e.contentSize.height - e.offset.y - e.size.height < 10;
                scrollTop.set(e.offset.y);
                storePosition(e.offset.y);
              }}
              onScrollEnd={({ offset }) => {
                scrollTop.set(offset.y);
                storePosition(offset.y);
              }}
              style={{ flex: 1 }}
              contentStyle={{ padding: 12, gap: 10 }}
            >
              <View
                style={{
                  padding: 10,
                  gap: 6,
                  borderRadius: 8,
                  backgroundColor: c().panel,
                  borderLeftWidth: 3,
                  borderLeftColor: c().accent,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View
                    role={root().username ? "button" : undefined}
                    onPress={
                      root().username && p.openUser
                        ? () => p.openUser!(root().username!)
                        : undefined
                    }
                    style={{ cursor: root().username && p.openUser ? "pointer" : "default" }}
                  >
                    <Avatar
                      name={authorName(root(), p.w.me)}
                      src={
                        root().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(root().username)
                      }
                      size={26}
                      square
                    />
                  </View>

                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: c().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {authorName(root(), p.w.me)}
                    </Text>

                    <If when={root().time}>
                      <Text
                        style={{ fontSize: 11, color: c().muted }}
                        tooltip={<Tip text={localStamp(root().time)} />}
                      >
                        {formatShortTime(root().time)}
                      </Text>
                    </If>
                  </View>

                  <If when={p.onJumpRoot}>
                    {(jump) => (
                      <Action
                        id="thread-jump-root"
                        label={t("extra.jumpRoot")}
                        action={() => jump()(root().id)}
                      />
                    )}
                  </If>
                </View>

                <ThreadBody
                  message={root()}
                  text={root().text || root().attachment || t("message.system")}
                  mentions={root().mentions}
                  w={p.w}
                  openUser={p.openUser}
                />

                <ThreadMessageAttachments w={p.w} message={root()} />
              </View>

              <If when={p.w.threadLoading()}>
                <Text style={{ color: c().muted, fontSize: 12 }}>{t("room.loading")}</Text>
              </If>

              <If when={!p.w.threadLoading() && !p.w.threadItems().length}>
                <Text style={{ color: c().muted, fontSize: 12 }}>{t("thread.noReplies")}</Text>
              </If>

              <Each of={p.w.threadItems()} key={(reply) => reply.id}>
                {(reply) => (
                  <If
                    when={reply().systemType !== "rm"}
                    else={
                      <View
                        testID={"thread-reply-" + reply().id}
                        onLayout={({ bounds }) =>
                          measureReply(reply(), bounds.origin.y, bounds.size.height)
                        }
                        style={{ paddingHorizontal: 6 }}
                      >
                        <RemovalNotice w={p.w} message={reply()} openUser={p.openUser} thread />
                      </View>
                    }
                  >
                    <ThreadReplyRow
                      w={p.w}
                      room={p.room}
                      reply={reply()}
                      layout={measureReply}
                      focused={p.focusedReply === reply().id}
                      openUser={p.openUser}
                      onEdit={(m) => {
                        if (locked()) {
                          return;
                        }

                        editingReply.set(m);
                        draft.set(m.text);
                        queueMicrotask(() => {
                          if (alive && !locked()) {
                            input?.focus();
                          }
                        });
                      }}
                    />
                  </If>
                )}
              </Each>

              <If when={p.w.threadHasMore() && !p.w.threadLoading()}>
                <View style={{ alignItems: "center" }}>
                  <Action
                    id="thread-load-more"
                    label={t("room.loadMore")}
                    action={() => void p.w.loadMoreThreadMessages()}
                  />
                </View>
              </If>
            </Scroll>

            <View
              style={{
                padding: 10,
                gap: 8,
                borderTopWidth: 1,
                borderTopColor: c().border,
                backgroundColor: c().panel,
              }}
            >
              <If when={editingReply() ? null : p.w.collisions().get("thread:" + root().id)}>
                {(conflict) => (
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, color: c().ink, numberOfLines: 2 }}>
                      {t("composeTools.conflict") +
                        " · " +
                        (conflict().text || t("composeTools.empty"))}
                    </Text>

                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Action
                        label={t("composeTools.mine")}
                        action={() => p.w.resolveDraft("thread:" + root().id, false)}
                      />

                      <Action
                        label={t("composeTools.other")}
                        action={() => {
                          p.w.resolveDraft("thread:" + root().id, true);
                          draft.set(p.w.threadDraft(root().id));
                        }}
                      />
                    </View>
                  </View>
                )}
              </If>

              <If when={editingReply()}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: 600, color: c().accent }}>
                    {t("composer.editing")}
                  </Text>

                  <Action
                    label={t("message.cancel")}
                    disabled={savingEdit()}
                    action={() => {
                      editingReply.set(null);
                      draft.set(p.w.threadDraft(root().id));
                    }}
                  />
                </View>
              </If>

              <If when={p.w.threadTyping().length > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <TypingDots color={c().accent} />
                  <Text testID="thread-typing" style={{ fontSize: 12, color: c().muted }}>
                    {t(
                      p.w.threadTyping().length > 1 ? "activity.typingMany" : "activity.typing",
                      {
                        names: p.w.threadTyping().join(", "),
                      },
                    )}
                  </Text>
                </View>
              </If>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <AppComposer
                  w={p.w}
                  room={p.room}
                  thread={root().id}
                  getValue={() => draft()}
                  disabled={locked() || !!editingReply()}
                />

                <EmojiPickerButton
                  id="thread-emoji"
                  w={p.w}
                  disabled={locked()}
                  open={emojiOpen()}
                  onOpenChange={(open) => emojiOpen.set(open)}
                  insert={(text) => {
                    const next = draft() + text;
                    draft.set(next);

                    if (!editingReply()) {
                      p.w.setThreadDraft(root().id, next);
                      p.w.publishThreadTyping(root().id, true);
                    }
                  }}
                />

                <If when={p.w.uploadsEnabled()}>
                  <Tool
                    id="thread-attach"
                    label={t("composer.attach")}
                    icon="clip"
                    disabled={locked() || !!editingReply()}
                    action={() => void attachFile()}
                  />
                </If>

                <If when={p.w.threadProgress()?.tmid === root().id}>
                  <Text testID="thread-upload-percent" style={{ fontSize: 12, color: c().ink }}>
                    {p.w.threadProgress()?.percent + "%"}
                  </Text>
                </If>

                <Input
                  testID="thread-composer"
                  ref={(ref) => {
                    input = ref;

                    if (restoreSelection?.id === root().id) {
                      queueMicrotask(() => {
                        if (
                          !alive ||
                          locked() ||
                          workspace.activeThread()?.id !== restoreSelection.id
                        ) {
                          return;
                        }

                        ref.focus();
                        ref.setSelection(restoreSelection.start, restoreSelection.end);
                      });
                    }
                  }}
                  onFocus={() => {
                    const thread = currentThreadId;

                    if (workspace.threadSelection?.id !== thread) {
                      workspace.threadSelection = {
                        id: thread,
                        start: draft().length,
                        end: draft().length,
                      };
                    }

                    p.focusTarget(() => {
                      if (alive && thread === currentThreadId && !locked()) {
                        input?.focus();
                      }
                    });
                  }}
                  onSelectionChange={({ start, end }) => {
                    if (
                      alive &&
                      !editingReply() &&
                      workspace.threadSelection?.id === currentThreadId
                    ) {
                      workspace.threadSelection = { id: currentThreadId, start, end };
                    }
                  }}
                  multiline
                  submitBehavior="submit"
                  value={draft()}
                  onChange={(e) => {
                    draft.set(e.value);

                    if (!editingReply()) {
                      p.w.setThreadDraft(root().id, e.value);
                      p.w.publishThreadTyping(root().id, Boolean(e.value.trim()));
                    }
                  }}
                  onSubmit={() => void send()}
                  readonly={locked()}
                  placeholder={t("thread.replyPlaceholder")}
                  accessibilityLabel={t("thread.replyPlaceholder")}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: inputHeight(),
                    paddingVertical: 7,
                    borderWidth: 1,
                    borderColor: c().line,
                    borderRadius: 7,
                    backgroundColor: c().paper,
                    paddingHorizontal: 10,
                    color: c().ink,
                    placeholderColor: c().muted,
                    fontSize: 13,
                  }}
                  focusStyle={{ borderColor: c().accent }}
                />

                <Tool
                  id="thread-send"
                  label={t("composer.send")}
                  icon="send"
                  disabled={!canSend()}
                  color={!canSend() ? c().muted : c().accent}
                  action={() => void send()}
                />
              </View>

              <If when={!editingReply()}>
                <View
                  role="checkbox"
                  testID="thread-also-send"
                  accessibilityState={{ checked: alsoSend() }}
                  onPress={() => alsoSend.update((v) => !v)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    cursor: "pointer",
                  }}
                >
                  <View
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 4,
                      borderWidth: 1,
                      borderColor: alsoSend() ? c().solid : c().line,
                      backgroundColor: alsoSend() ? c().solid : c().paper,
                      alignItems: "center",
                      justifyContent: "center",
                      ...colorTransition(120),
                    }}
                  >
                    <If when={alsoSend()}>
                      <Icon name="check" size={12} color="#ffffff" />
                    </If>
                  </View>

                  <Text style={{ fontSize: 12, color: c().muted }}>{t("thread.alsoSend")}</Text>
                </View>
              </If>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
