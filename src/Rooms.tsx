import { batch, cleanup, effect, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { noticeText, type Notice } from "./language";
import { reason, RequestError, type DirectoryRoom } from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

type Tab = "dm" | "create" | "browse";
const tabs: readonly {
  id: Tab;
  icon: "user" | "hash" | "search";
  labelKey: "rooms.tabDm" | "rooms.tabCreate" | "rooms.tabBrowse";
}[] = [
  { id: "dm", icon: "user", labelKey: "rooms.tabDm" },
  { id: "create", icon: "hash", labelKey: "rooms.tabCreate" },
  { id: "browse", icon: "search", labelKey: "rooms.tabBrowse" },
];

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const field = () =>
  ({
    height: 38,
    borderWidth: 1,
    borderRadius: 7,
    borderColor: c().line,
    backgroundColor: c().paper,
    paddingHorizontal: 10,
    color: c().ink,
    placeholderColor: c().muted,
    fontSize: 14,
  }) as const;

interface UserCandidate {
  username: string;
  name?: string;
}

function UserPicker(p: {
  w: Workspace;
  inputId: string;
  selected: string[];
  add: (username: string) => void;
  remove: (username: string) => void;
}) {
  const query = signal("");
  const results = signal<UserCandidate[]>([]);
  const searching = signal(false);
  let request = 0;
  let alive = true;
  let timer: number | undefined;
  cleanup(() => {
    alive = false;
    clearTimeout(timer);
  });
  effect(() => {
    const term = query().trim();
    clearTimeout(timer);
    if (!term || !p.w.client) {
      results.set([]);
      searching.set(false);
      return;
    }
    const id = ++request;
    searching.set(true);
    timer = setTimeout(() => {
      void p.w.client
        ?.exportRecipients(term)
        .then((items) => {
          if (alive && id === request) results.set(items);
        })
        .catch(() => {
          if (alive && id === request) results.set([]);
        })
        .finally(() => {
          if (alive && id === request) searching.set(false);
        });
    }, 120);
  });
  const available = () =>
    results().filter((u) => u.username !== p.w.me.profile.username && !p.selected.includes(u.username));
  return (
    <View style={{ gap: 8 }}>
      <If when={p.selected.length > 0}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Each of={p.selected} key={(u) => u}>
            {(username) => (
              <View
                style={{
                  ...row,
                  gap: 5,
                  paddingLeft: 10,
                  paddingRight: 4,
                  height: 28,
                  borderRadius: 14,
                  backgroundColor: c().tint,
                }}
              >
                <Text style={{ fontSize: 13, color: c().accent }}>@{username()}</Text>
                <View
                  role="button"
                  testID={"remove-user-" + username()}
                  accessibilityLabel={t("export.remove", { name: username() })}
                  onPress={() => p.remove(username())}
                  style={{
                    width: 20,
                    height: 20,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <Icon name="close" size={13} color={c().accent} />
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>
      <Input
        testID={p.inputId}
        value={query()}
        onChange={(e) => query.set(e.value)}
        placeholder={t("export.userHint")}
        accessibilityLabel={t("export.userHint")}
        autoCapitalize="none"
        autoCorrect={false}
        style={field()}
        focusStyle={{ borderColor: c().accent }}
      />
      <If when={searching()}>
        <Text style={{ fontSize: 12, color: c().muted }}>{t("export.searching")}</Text>
      </If>
      <If when={!searching() && query().trim() && !available().length}>
        <Text style={{ fontSize: 12, color: c().muted }}>{t("export.noUsers")}</Text>
      </If>
      <If when={available().length > 0}>
        <View
          style={{
            borderWidth: 1,
            borderColor: c().border,
            borderRadius: 8,
            backgroundColor: c().panel,
            overflow: "hidden",
          }}
        >
          <Each of={available()} key={(u) => u.username}>
            {(candidate) => (
              <View
                role="button"
                testID={"pick-user-" + candidate().username}
                onPress={() => {
                  p.add(candidate().username);
                  query.set("");
                  results.set([]);
                }}
                style={{
                  ...row,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  cursor: "pointer",
                }}
                hoverStyle={{ backgroundColor: c().hover }}
              >
                <Avatar
                  name={candidate().name || candidate().username}
                  src={p.w.avatarOf(candidate().username)}
                  size={24}
                  square
                />
                <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink, flex: 1, numberOfLines: 1 }}>
                  {candidate().name || candidate().username}
                </Text>
                <Text style={{ fontSize: 12, color: c().muted }}>@{candidate().username}</Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function RoomDialog(p: { w: Workspace; close: () => void; openRoom: (id: string) => void }) {
  const tab = signal<Tab>("dm");
  const busy = signal(false);
  const error = signal<Notice | null>(null);

  // Direct message state
  const dmUsers = signal<string[]>([]);

  // Create channel state
  const channelName = signal("");
  const isPrivate = signal(false);
  const readOnly = signal(false);
  const channelMembers = signal<string[]>([]);

  // Browse channels state
  const browseQuery = signal("");
  const directory = signal<DirectoryRoom[]>([]);
  const loadingDir = signal(false);
  const joinCodeFor = signal<string | null>(null);
  const joinCode = signal("");
  let dirReq = 0;
  let dirTimer: number | undefined;
  let alive = true;
  cleanup(() => {
    alive = false;
    clearTimeout(dirTimer);
  });

  effect(() => {
    const activeTab = tab();
    const term = browseQuery();
    clearTimeout(dirTimer);
    if (activeTab !== "browse" || !p.w.client) return;
    const id = ++dirReq;
    loadingDir.set(true);
    dirTimer = setTimeout(
      () => {
        void p.w.client
          ?.directoryChannels(term)
          .then((items) => {
            if (alive && id === dirReq) directory.set(items);
          })
          .catch((e: unknown) => {
            if (alive && id === dirReq) {
              directory.set([]);
              error.set(reason(e));
            }
          })
          .finally(() => {
            if (alive && id === dirReq) loadingDir.set(false);
          });
      },
      term ? 120 : 0,
    );
  });

  async function submitDM() {
    if (busy() || !dmUsers().length) return;
    busy.set(true);
    error.set(null);
    try {
      const id = await p.w.createDirect(dmUsers());
      if (alive) {
        if (id) p.openRoom(id);
        p.close();
      }
    } catch (e) {
      if (alive) error.set(reason(e));
    } finally {
      if (alive) busy.set(false);
    }
  }

  async function submitChannel() {
    if (busy() || !channelName().trim()) return;
    busy.set(true);
    error.set(null);
    try {
      const id = await p.w.createChannel(channelName(), {
        private: isPrivate(),
        readOnly: readOnly(),
        members: channelMembers(),
      });
      if (alive) {
        if (id) p.openRoom(id);
        p.close();
      }
    } catch (e) {
      if (alive) error.set(reason(e));
    } finally {
      if (alive) busy.set(false);
    }
  }

  async function join(roomId: string, code?: string) {
    if (busy()) return;
    busy.set(true);
    error.set(null);
    try {
      const id = await p.w.joinChannel(roomId, code);
      if (alive) {
        if (id) p.openRoom(id);
        p.close();
      }
    } catch (e) {
      if (!alive) return;
      if (e instanceof RequestError && e.key === "error.joinCode") {
        joinCodeFor.set(roomId);
      }
      error.set(reason(e));
    } finally {
      if (alive) busy.set(false);
    }
  }

  const joinedIds = () => new Set(p.w.rooms().map((r) => r.id));

  return (
    <Dialog
      testID="room-dialog"
      animation="none"
      accessibilityLabel={t("rooms.title")}
      onOpenChange={({ open }) => {
        if (!open) p.close();
      }}
      backdropStyle={{ backgroundColor: "#0b122060" }}
      style={{
        margin: "auto",
        width: Math.min(520, windowSize().width - 36),
        height: Math.min(540, windowSize().height - 36),
        backgroundColor: c().paper,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
      }}
    >
      <View
        style={{
          ...row,
          height: 54,
          paddingLeft: 20,
          paddingRight: 12,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text style={{ flex: 1, fontSize: 17, fontWeight: 700, color: c().ink }}>{t("rooms.title")}</Text>
        <Tool id="room-dialog-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>
      <View
        style={{
          ...row,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
          backgroundColor: c().panel,
        }}
      >
        <Each of={tabs}>
          {(item) => {
            const active = () => tab() === item().id;
            return (
              <View
                role="tab"
                testID={"room-tab-" + item().id}
                accessibilityState={{ selected: active() }}
                onPress={() => {
                  batch(() => {
                    tab.set(item().id);
                    error.set(null);
                  });
                }}
                style={{
                  ...row,
                  height: 32,
                  paddingHorizontal: 12,
                  borderRadius: 7,
                  cursor: "pointer",
                  backgroundColor: active() ? c().paper : "transparent",
                }}
                hoverStyle={{ backgroundColor: active() ? c().paper : c().hover }}
              >
                <Icon name={item().icon} size={15} color={active() ? c().accent : c().muted} />
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: active() ? 600 : 400,
                    color: active() ? c().accent : c().text,
                  }}
                >
                  {t(item().labelKey)}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 20, gap: 14 }}>
        <If when={error()}>
          <Text accessibilityLiveRegion="polite" style={{ color: c().accent, fontSize: 13 }}>
            {noticeText(error())}
          </Text>
        </If>
        <If when={tab() === "dm"}>
          <View style={{ gap: 12 }}>
            <Text style={{ fontSize: 13, color: c().muted }}>{t("rooms.dmHint")}</Text>
            <UserPicker
              w={p.w}
              inputId="dm-search"
              selected={dmUsers()}
              add={(u) => dmUsers.update((list) => (list.includes(u) ? list : [...list, u]))}
              remove={(u) => dmUsers.update((list) => list.filter((x) => x !== u))}
            />
            <View style={{ ...row, justifyContent: "flex-end", paddingTop: 4 }}>
              <Action
                id="create-dm"
                primary
                disabled={busy() || !dmUsers().length}
                label={busy() ? t("export.working") : t("rooms.startDm")}
                action={() => void submitDM()}
              />
            </View>
          </View>
        </If>
        <If when={tab() === "create"}>
          <View style={{ gap: 12 }}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>{t("rooms.name")}</Text>
            <Input
              testID="channel-name"
              value={channelName()}
              onChange={(e) => channelName.set(e.value)}
              onSubmit={() => void submitChannel()}
              placeholder={t("rooms.nameHint")}
              accessibilityLabel={t("rooms.name")}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
            <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
              <Action
                id="channel-public"
                primary={!isPrivate()}
                label={t("rooms.public")}
                action={() => isPrivate.set(false)}
              />
              <Action
                id="channel-private"
                primary={isPrivate()}
                label={t("rooms.private")}
                action={() => isPrivate.set(true)}
              />
              <Action
                id="channel-readonly"
                primary={readOnly()}
                label={t("rooms.readonly")}
                action={() => readOnly.update((v) => !v)}
              />
            </View>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>{t("rooms.members")}</Text>
            <UserPicker
              w={p.w}
              inputId="channel-member-search"
              selected={channelMembers()}
              add={(u) => channelMembers.update((list) => (list.includes(u) ? list : [...list, u]))}
              remove={(u) => channelMembers.update((list) => list.filter((x) => x !== u))}
            />
            <View style={{ ...row, justifyContent: "flex-end", paddingTop: 4 }}>
              <Action
                id="create-channel"
                primary
                disabled={busy() || !channelName().trim()}
                label={busy() ? t("export.working") : t("rooms.create")}
                action={() => void submitChannel()}
              />
            </View>
          </View>
        </If>
        <If when={tab() === "browse"}>
          <View style={{ gap: 12 }}>
            <Input
              testID="browse-search"
              value={browseQuery()}
              onChange={(e) => browseQuery.set(e.value)}
              placeholder={t("rooms.browseHint")}
              accessibilityLabel={t("rooms.browseHint")}
              autoCapitalize="none"
              autoCorrect={false}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
            <If when={joinCodeFor()}>
              {(rid) => (
                <View style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
                  <Input
                    testID="join-code"
                    value={joinCode()}
                    onChange={(e) => joinCode.set(e.value)}
                    onSubmit={() => void join(rid(), joinCode())}
                    placeholder={t("rooms.joinCode")}
                    accessibilityLabel={t("rooms.joinCode")}
                    style={{ ...field(), flex: 1 }}
                    focusStyle={{ borderColor: c().accent }}
                  />
                  <Action
                    id="submit-join-code"
                    primary
                    disabled={busy() || !joinCode().trim()}
                    label={t("rooms.join")}
                    action={() => void join(rid(), joinCode())}
                  />
                </View>
              )}
            </If>
            <If when={loadingDir()}>
              <Text style={{ fontSize: 13, color: c().muted }}>{t("export.searching")}</Text>
            </If>
            <If when={!loadingDir() && !directory().length}>
              <Text style={{ fontSize: 13, color: c().muted }}>{t("rooms.noChannels")}</Text>
            </If>
            <Each of={directory()} key={(item) => item.id}>
              {(item) => {
                const joined = () => joinedIds().has(item().id);
                return (
                  <View
                    style={{
                      ...row,
                      padding: 10,
                      borderWidth: 1,
                      borderColor: c().border,
                      borderRadius: 8,
                      backgroundColor: c().panel,
                    }}
                  >
                    <Icon name={item().private ? "lock" : "hash"} size={16} color={c().muted} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 14, fontWeight: 600, color: c().ink, numberOfLines: 1 }}>
                        {item().name}
                      </Text>
                      <If when={item().topic}>
                        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                          {item().topic}
                        </Text>
                      </If>
                    </View>
                    <Action
                      id={(joined() ? "open-" : "join-") + item().id}
                      primary={!joined()}
                      disabled={busy()}
                      label={t(joined() ? "rooms.open" : "rooms.join")}
                      action={() => {
                        if (joined()) {
                          p.openRoom(item().id);
                          p.close();
                        } else void join(item().id);
                      }}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </Scroll>
    </Dialog>
  );
}
