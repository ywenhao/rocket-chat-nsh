import { effect, Scroll, signal, Text, View } from "nsh";
import { Input, TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { panelWidth } from "./ExportPanel";
import { displayMessage } from "./richText";
import type { Message, Room } from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

function authorOf(message: Message, w: Workspace) {
  return message.uid === w.me.id ? w.me.name : message.author || t("message.systemAuthor");
}

function ThreadBody(p: { text: string }) {
  return (
    <TextView
      document={displayMessage(p.text)}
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

export function ThreadPanel(p: { w: Workspace; room: Room; close: () => void }) {
  const draft = signal("");
  const alsoSend = signal(false);
  const locked = () =>
    p.room.readonly || p.room.encrypted || p.w.threadSending() || p.w.status() === "expired";

  effect(() => {
    const root = p.w.activeThread();
    draft.set(root ? p.w.threadDraft(root.id) : "");
    alsoSend.set(false);
  });

  async function send() {
    const root = p.w.activeThread();
    if (!root || locked() || !draft().trim()) return;
    if (await p.w.sendThreadReply(root, draft(), alsoSend())) {
      draft.set("");
      alsoSend.set(false);
    }
  }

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
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink, numberOfLines: 1 }}>
          {t(p.w.activeThread() ? "thread.title" : "thread.list")}
        </Text>
        <If when={p.w.activeThread()}>
          {(root) => {
            const following = () => (root().replies ?? []).includes(p.w.me.id);
            return (
              <Action
                id="thread-follow"
                primary={following()}
                label={t(following() ? "thread.following" : "thread.follow")}
                action={() => void p.w.toggleFollowThread(root())}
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
                      name={authorOf(item(), p.w)}
                      src={item().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(item().username)}
                      size={22}
                      square
                    />
                    <Text
                      style={{ flex: 1, fontSize: 13, fontWeight: 600, color: c().ink, numberOfLines: 1 }}
                    >
                      {authorOf(item(), p.w)}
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
          </Scroll>
        }
      >
        {(root) => (
          <View style={{ flex: 1, minHeight: 0 }}>
            <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 12 }}>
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
                    name={authorOf(root(), p.w)}
                    src={root().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(root().username)}
                    size={26}
                    square
                  />
                  <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink, flex: 1, numberOfLines: 1 }}>
                    {authorOf(root(), p.w)}
                  </Text>
                </View>
                <ThreadBody text={root().text || root().attachment || t("message.system")} />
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
                      name={authorOf(reply(), p.w)}
                      src={reply().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(reply().username)}
                      size={28}
                      square
                    />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                        {authorOf(reply(), p.w)}
                      </Text>
                      <ThreadBody text={reply().text || reply().attachment || t("message.system")} />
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
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Input
                  testID="thread-composer"
                  value={draft()}
                  onChange={(e) => {
                    draft.set(e.value);
                    p.w.setThreadDraft(root().id, e.value);
                  }}
                  onSubmit={() => void send()}
                  readonly={locked()}
                  placeholder={t("thread.replyPlaceholder")}
                  accessibilityLabel={t("thread.replyPlaceholder")}
                  style={{
                    flex: 1,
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
