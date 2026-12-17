import { cleanup, effect, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input, TextView, type TextViewCustomNode } from "nsh/base";
import { t } from "nsh/i18n";
import { panelWidth } from "./ExportPanel";
import { colorTransition, panelMotion, TypingDots } from "./motion";
import { displayMessage, webLink } from "./richText";
import type { Room } from "./protocol";
import { palette as c } from "./theme";
import { Action, authorName, Avatar, Icon, MentionBadge, Tool } from "./ui";
import type { Workspace } from "./workspace";

function ThreadBody(p: { text: string; w: Workspace }) {
  async function open(url: string) {
    const safe = webLink(url);
    if (!safe) return;
    const result = await openUrl(safe).catch(() => ({ opened: false }));
    if (!result.opened) p.w.error.set({ key: "error.openLink" });
  }
  function renderCustom(node: TextViewCustomNode) {
    if (node.name !== "mention") return <Text style={{ color: c().text }}>{node.text ?? ""}</Text>;
    const kind = node.attributes?.kind === "channel" ? "channel" : "user";
    const value = node.attributes?.value ?? "";
    return (
      <MentionBadge
        kind={kind}
        value={value}
        selfUsername={p.w.me.profile.username}
        displayName={kind === "user" ? p.w.displayNameOf(value) : undefined}
      />
    );
  }
  return (
    <TextView
      document={displayMessage(p.text)}
      links="report"
      onLinkPress={(e) => void open(e.url)}
      renderCustom={renderCustom}
      selectable
      styles={{
        root: { fontSize: 13, lineHeight: 20, color: c().text },
        paragraph: { marginVertical: 0, color: c().text, lineHeight: 20 },
        strong: { fontWeight: 700 },
        link: { color: c().infoText, textDecorationLine: "underline" },
        code: { color: c().codeText, backgroundColor: c().code, fontFamily: "monospace" },
      }}
    />
  );
}

export function ThreadPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  onJumpRoot?: (id: string) => void;
}) {
  const draft = signal("");
  const alsoSend = signal(false);
  const followBusy = signal(false);
  let alive = true;
  let currentThreadId = "";
  const locked = () => !p.w.canPost() || p.room.encrypted || p.w.threadSending();

  effect(() => {
    const root = p.w.activeThread();
    const nextId = root?.id ?? "";
    if (nextId !== currentThreadId) {
      if (currentThreadId) p.w.publishThreadTyping(currentThreadId, false);
      currentThreadId = nextId;
      draft.set(root ? p.w.threadDraft(root.id) : "");
      alsoSend.set(false);
    }
  });

  cleanup(() => {
    alive = false;
    if (currentThreadId) p.w.publishThreadTyping(currentThreadId, false);
  });

  async function send() {
    const root = p.w.activeThread();
    if (!root || locked() || !draft().trim()) return;
    p.w.publishThreadTyping(root.id, false);
    if (
      (await p.w.sendThreadReply(root, draft(), alsoSend())) &&
      alive &&
      p.w.activeThread()?.id === root.id
    ) {
      draft.set("");
      alsoSend.set(false);
    }
  }

  const enter = panelMotion();
  return (
    <View
      testID={p.w.activeThread() ? "thread-panel" : "threads-panel"}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: panelWidth(),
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
          style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 700, color: c().ink, numberOfLines: 1 }}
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
                  if (followBusy()) return;
                  followBusy.set(true);
                  void p.w.toggleFollowThread(root()).finally(() => {
                    if (alive) followBusy.set(false);
                  });
                }}
              />
            );
          }}
        </If>
        <Tool id="thread-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>

      <If
        when={p.w.activeThread()}
        else={
          <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 10 }}>
            <If when={p.w.threadListLoading()}>
              <Text style={{ color: c().muted, fontSize: 13 }}>{t("room.loading")}</Text>
            </If>
            <If when={!p.w.threadListLoading() && !p.w.threadList().length}>
              <Text style={{ color: c().muted, fontSize: 13 }}>{t("thread.empty")}</Text>
            </If>
            <Each of={p.w.threadList()} key={(item) => item.id}>
              {(item) => (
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
                      src={item().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(item().username)}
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
                    <Text style={{ fontSize: 11, color: c().accent, fontWeight: 600 }}>
                      {t("export.replies", { count: item().tcount ?? 0 })}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 13, color: c().text, numberOfLines: 2 }}>
                    {item().text || item().attachment || t("message.system")}
                  </Text>
                </View>
              )}
            </Each>
            <If when={p.w.threadListHasMore() && !p.w.threadListLoading()}>
              <Action
                id="threads-more"
                label={t("room.loadMore")}
                action={() => void p.w.loadThreadsList(true)}
              />
            </If>
          </Scroll>
        }
      >
        {(root) => (
          <View style={{ flex: 1, minHeight: 0 }}>
            <Scroll smoothWheel style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 12 }}>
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
                  <Avatar
                    name={authorName(root(), p.w.me)}
                    src={root().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(root().username)}
                    size={26}
                    square
                  />
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: c().ink,
                      flex: 1,
                      minWidth: 0,
                      numberOfLines: 1,
                    }}
                  >
                    {authorName(root(), p.w.me)}
                  </Text>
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
                <ThreadBody text={root().text || root().attachment || t("message.system")} w={p.w} />
              </View>
              <If when={p.w.threadLoading()}>
                <Text style={{ color: c().muted, fontSize: 12 }}>{t("room.loading")}</Text>
              </If>
              <If when={!p.w.threadLoading() && !p.w.threadItems().length}>
                <Text style={{ color: c().muted, fontSize: 12 }}>{t("thread.noReplies")}</Text>
              </If>
              <Each of={p.w.threadItems()} key={(reply) => reply.id}>
                {(reply) => (
                  <View
                    testID={"thread-reply-" + reply().id}
                    style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}
                  >
                    <Avatar
                      name={authorName(reply(), p.w.me)}
                      src={reply().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(reply().username)}
                      size={28}
                      square
                    />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                        {authorName(reply(), p.w.me)}
                      </Text>
                      <ThreadBody text={reply().text || reply().attachment || t("message.system")} w={p.w} />
                    </View>
                  </View>
                )}
              </Each>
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
              <If when={p.w.threadTyping().length > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <TypingDots color={c().accent} />
                  <Text testID="thread-typing" style={{ fontSize: 12, color: c().muted }}>
                    {t(p.w.threadTyping().length > 1 ? "activity.typingMany" : "activity.typing", {
                      names: p.w.threadTyping().join(", "),
                    })}
                  </Text>
                </View>
              </If>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Input
                  testID="thread-composer"
                  value={draft()}
                  onChange={(e) => {
                    draft.set(e.value);
                    p.w.setThreadDraft(root().id, e.value);
                    p.w.publishThreadTyping(root().id, Boolean(e.value.trim()));
                  }}
                  onSubmit={() => void send()}
                  readonly={locked()}
                  placeholder={t("thread.replyPlaceholder")}
                  accessibilityLabel={t("thread.replyPlaceholder")}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: 36,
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
                  disabled={locked() || !draft().trim()}
                  color={locked() || !draft().trim() ? c().muted : c().accent}
                  action={() => void send()}
                />
              </View>
              <View
                role="checkbox"
                testID="thread-also-send"
                accessibilityState={{ checked: alsoSend() }}
                onPress={() => alsoSend.update((v) => !v)}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, cursor: "pointer" }}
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
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
