import { batch, cleanup, computed, effect, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { noticeText, type Notice } from "./language";
import { colorTransition, dialogBackdrop, dialogMotion } from "./motion";
import { useMountDismiss } from "./overlay";
import { reason, RequestError, type DirectoryRoom, type Message } from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

export type RoomDialogTab = "dm" | "create" | "team" | "browse";

type Tab = RoomDialogTab;
const tabs: readonly {
  id: Tab;
  icon: "user" | "hash" | "team" | "search";
  labelKey: "rooms.tabDm" | "rooms.tabCreate" | "rooms.tabTeam" | "rooms.tabBrowse";
}[] = [
  { id: "dm", icon: "user", labelKey: "rooms.tabDm" },
  { id: "create", icon: "hash", labelKey: "rooms.tabCreate" },
  { id: "team", icon: "team", labelKey: "rooms.tabTeam" },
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
    ...colorTransition(130),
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

    if (!term) {
      ++request;
      results.set([]);
      searching.set(false);
      return;
    }

    const id = ++request;
    searching.set(true);
    timer = setTimeout(() => {
      void p.w.client
        .exportRecipients(term)
        .then((items) => {
          if (alive && id === request) {
            results.set(items);
          }
        })
        .catch(() => {
          if (alive && id === request) {
            results.set([]);
          }
        })
        .finally(() => {
          if (alive && id === request) {
            searching.set(false);
          }
        });
    }, 120);
  });

  const selectedSet = computed(() => new Set(p.selected));
  const available = computed(() => {
    const chosen = selectedSet();
    const self = p.w.me.profile.username;
    return results().filter((u) => u.username !== self && !chosen.has(u.username));
  });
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

                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: c().ink,
                    flex: 1,
                    numberOfLines: 1,
                  }}
                >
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

export function RoomDialog(p: {
  w: Workspace;
  initialTab?: RoomDialogTab;
  invitation?: string;
  close: () => void;
  openRoom: (id: string) => void;
}) {
  const tab = signal<Tab>(p.initialTab ?? "dm");
  const busy = signal(false);
  const error = signal<Notice | null>(null);

  // Direct message state
  const dmUsers = signal<string[]>([]);

  // Create channel state
  const channelName = signal("");
  const isPrivate = signal(false);
  const readOnly = signal(false);
  const channelMembers = signal<string[]>([]);

  // Create team state
  const teamName = signal("");
  const teamPrivate = signal(false);
  const teamMembers = signal<string[]>([]);

  // Browse channels state
  const browseQuery = signal("");
  const directory = signal<DirectoryRoom[]>([]);
  const loadingDir = signal(false);
  const joinCodeFor = signal<string | null>(null);
  const joinCode = signal("");
  const joiningDirectly = signal(!!p.invitation);
  const byInvitation = signal(true);
  const directValue = signal(p.invitation || "");
  const directCode = signal("");
  const invites = signal<{ rid: string; name: string; inviter?: string }[]>([]);

  effect(() => {
    if (tab() !== "browse") {
      return;
    }

    let current = true;
    void p.w.client
      .pendingInvitations()
      .then((list) => {
        if (current) {
          invites.set(list);
        }
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  });

  async function joinDirect(invitation?: { rid: string; accept: boolean }) {
    if (busy() || (!invitation && !directValue().trim())) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      let id = "";

      if (invitation) {
        await p.w.client.respondToInvitation(invitation.rid, invitation.accept);
        if (!alive) {
          return;
        }

        invites.set(invites().filter((item) => item.rid !== invitation.rid));
        if (!invitation.accept) {
          return;
        }

        id = invitation.rid;
      } else {
        id = byInvitation()
          ? await p.w.client.joinByInvitation(directValue())
          : await p.w.client.joinByName(directValue(), directCode().trim());
      }

      if (!alive) {
        return;
      }

      await p.w.refreshRooms();
      if (!alive) {
        return;
      }

      if (!p.w.rooms().some((r) => r.id === id)) {
        throw new RequestError(0, "error.pendingRoom");
      }

      p.openRoom(id);
      p.close();
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  const previewRoom = signal<{ id: string; name: string; messages: Message[] } | null>(null);
  const loadingPreview = signal(false);
  let previewReq = 0;

  async function openPreview(item: DirectoryRoom) {
    if (loadingPreview() || p.w.joinRequests().has(item.id) || item.private) {
      return;
    }

    const req = ++previewReq;
    loadingPreview.set(true);
    error.set(null);

    try {
      const messages = await p.w.client.previewPublicChannel(item.id, 12);

      if (
        alive &&
        req === previewReq &&
        tab() === "browse" &&
        !p.w.joinRequests().has(item.id)
      ) {
        previewRoom.set({ id: item.id, name: item.name, messages });
      }
    } catch (e) {
      if (alive && req === previewReq) {
        error.set(reason(e));
      }
    } finally {
      if (alive && req === previewReq) {
        loadingPreview.set(false);
      }
    }
  }

  let dirReq = 0;
  let dirTimer: number | undefined;
  let alive = true;

  useMountDismiss(p.close, 20);

  cleanup(() => {
    alive = false;
    clearTimeout(dirTimer);
  });

  effect(() => {
    const activeTab = tab();
    const term = browseQuery();
    clearTimeout(dirTimer);

    if (activeTab !== "browse") {
      ++dirReq;
      ++previewReq;
      loadingDir.set(false);
      loadingPreview.set(false);
      joinCodeFor.set(null);
      joinCode.set("");
      previewRoom.set(null);
      return;
    }

    const id = ++dirReq;
    loadingDir.set(true);
    joinCodeFor.set(null);
    joinCode.set("");
    dirTimer = setTimeout(
      () => {
        void p.w.client
          .directoryChannels(term)
          .then((items) => {
            if (alive && id === dirReq) {
              directory.set(items);
            }
          })
          .catch((e: unknown) => {
            if (alive && id === dirReq) {
              directory.set([]);
              error.set(reason(e));
            }
          })
          .finally(() => {
            if (alive && id === dirReq) {
              loadingDir.set(false);
            }
          });
      },

      term ? 120 : 0,
    );
  });

  async function submitDM() {
    if (busy() || !dmUsers().length) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      const id = await p.w.createDirect(dmUsers());

      if (alive) {
        if (id) {
          p.openRoom(id);
        }

        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  async function submitChannel() {
    if (busy() || !channelName().trim()) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      const id = await p.w.createChannel(channelName(), {
        private: isPrivate(),
        readOnly: readOnly(),
        members: channelMembers(),
      });

      if (alive) {
        if (id) {
          p.openRoom(id);
        }

        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  async function submitTeam() {
    if (busy() || !teamName().trim()) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      const id = await p.w.createTeam(teamName(), teamPrivate(), teamMembers());

      if (alive) {
        if (id) {
          p.openRoom(id);
        }

        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  async function join(roomId: string, code?: string) {
    if (busy()) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      previewRoom.set(null);
      const id = await p.w.joinChannel(roomId, code);

      if (alive) {
        if (id) {
          p.openRoom(id);
        }

        p.close();
      }
    } catch (e) {
      if (!alive) {
        return;
      }

      if (e instanceof RequestError && e.key === "error.joinCode") {
        joinCodeFor.set(roomId);
      }

      error.set(reason(e));
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  const joinedIds = computed(() => new Set(p.w.rooms().map((r) => r.id)));
  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122060");

  return (
    <Dialog
      testID="room-dialog"
      animation="none"
      accessibilityLabel={t("rooms.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(520, windowSize().width - 36),
        height: Math.min(540, windowSize().height - 36),
        backgroundColor: c().paper,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
        ...dlg.style,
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
        <Text style={{ flex: 1, fontSize: 17, fontWeight: 700, color: c().ink }}>
          {t("rooms.title")}
        </Text>

        <Tool
          id="room-dialog-close"
          label={t("message.cancel")}
          icon="close"
          action={p.close}
        />
      </View>

      <View
        style={{
          ...row,
          flexWrap: "wrap",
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
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
              {t("rooms.name")}
            </Text>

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

            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
              {t("rooms.members")}
            </Text>

            <UserPicker
              w={p.w}
              inputId="channel-member-search"
              selected={channelMembers()}
              add={(u) =>
                channelMembers.update((list) => (list.includes(u) ? list : [...list, u]))
              }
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

        <If when={tab() === "team"}>
          <View style={{ gap: 12 }}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
              {t("rooms.teamName")}
            </Text>

            <Input
              testID="team-name"
              value={teamName()}
              onChange={(e) => teamName.set(e.value)}
              onSubmit={() => void submitTeam()}
              readonly={busy()}
              placeholder={t("rooms.teamHint")}
              accessibilityLabel={t("rooms.teamName")}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />

            <View style={{ ...row, flexWrap: "wrap" }}>
              <Action
                id="team-public"
                primary={!teamPrivate()}
                label={t("rooms.public")}
                action={() => teamPrivate.set(false)}
              />

              <Action
                id="team-private"
                primary={teamPrivate()}
                label={t("rooms.private")}
                action={() => teamPrivate.set(true)}
              />
            </View>

            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
              {t("rooms.members")}
            </Text>

            <UserPicker
              w={p.w}
              inputId="team-member-search"
              selected={teamMembers()}
              add={(u) =>
                teamMembers.update((list) => (list.includes(u) ? list : [...list, u]))
              }
              remove={(u) => teamMembers.update((list) => list.filter((x) => x !== u))}
            />

            <View style={{ ...row, justifyContent: "flex-end", paddingTop: 4 }}>
              <Action
                id="create-team"
                primary
                disabled={busy() || !teamName().trim()}
                label={busy() ? t("export.working") : t("rooms.createTeam")}
                action={() => void submitTeam()}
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

            <Each of={invites()} key={(item) => item.rid}>
              {(item) => (
                <View style={row}>
                  <Text style={{ fontSize: 13, color: c().ink, flex: 1 }}>
                    {item().name} · @{item().inviter}
                  </Text>

                  <Action
                    id={"invite-accept-" + item().rid}
                    label={t("rooms.accept")}
                    disabled={busy()}
                    action={() => void joinDirect({ rid: item().rid, accept: true })}
                  />

                  <Action
                    id={"invite-decline-" + item().rid}
                    label={t("rooms.decline")}
                    disabled={busy()}
                    action={() => void joinDirect({ rid: item().rid, accept: false })}
                  />
                </View>
              )}
            </Each>

            <Action
              id="join-direct"
              label={t("rooms.joinDirect")}
              disabled={busy()}
              action={() => joiningDirectly.set(!joiningDirectly())}
            />

            <If when={joiningDirectly()}>
              <View style={{ gap: 8 }}>
                <View style={row}>
                  <Action
                    id="direct-invite"
                    primary={byInvitation()}
                    disabled={busy()}
                    label={t("rooms.inviteMode")}
                    action={() => {
                      byInvitation.set(true);
                      directValue.set("");
                      directCode.set("");
                    }}
                  />

                  <Action
                    id="direct-room"
                    primary={!byInvitation()}
                    disabled={busy()}
                    label={t("rooms.byName")}
                    action={() => {
                      byInvitation.set(false);
                      directValue.set("");
                      directCode.set("");
                    }}
                  />
                </View>

                <Input
                  testID="direct-value"
                  masked={byInvitation()}
                  autoComplete="off"
                  autoCorrect={false}
                  placeholder={t(byInvitation() ? "rooms.inviteMode" : "rooms.byName")}
                  value={directValue()}
                  onChange={({ value }) => directValue.set(value)}
                  readonly={busy()}
                  style={field()}
                />

                <If when={!byInvitation()}>
                  <Input
                    testID="direct-code"
                    masked
                    autoComplete="off"
                    value={directCode()}
                    placeholder={t("rooms.joinCode")}
                    onChange={({ value }) => directCode.set(value)}
                    readonly={busy()}
                    style={field()}
                  />
                </If>

                <Action
                  id="direct-join-submit"
                  primary
                  label={t("rooms.join")}
                  disabled={busy() || !directValue().trim()}
                  action={() => void joinDirect()}
                />
              </View>
            </If>

            <If when={joinCodeFor()}>
              {(rid) => (
                <View
                  style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
                >
                  <Input
                    testID="join-code"
                    value={joinCode()}
                    onChange={(e) => joinCode.set(e.value)}
                    onSubmit={() => void join(rid(), joinCode())}
                    placeholder={t("rooms.joinCode")}
                    accessibilityLabel={t("rooms.joinCode")}
                    style={{ ...field(), flex: 1, minWidth: 0 }}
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

            <If when={previewRoom()}>
              {(prev) => (
                <View
                  testID="channel-preview-box"
                  style={{
                    padding: 10,
                    gap: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: c().border,
                    backgroundColor: c().panel,
                  }}
                >
                  <View style={row}>
                    <Text style={{ flex: 1, fontSize: 13, fontWeight: 700, color: c().ink }}>
                      #{prev().name}
                    </Text>

                    <Action
                      id="preview-join-now"
                      primary
                      disabled={busy()}
                      label={t("rooms.join")}
                      action={() => void join(prev().id)}
                    />

                    <Tool
                      id="preview-close"
                      icon="close"
                      label={t("message.cancel")}
                      action={() => previewRoom.set(null)}
                    />
                  </View>

                  <If when={!prev().messages.length}>
                    <Text style={{ fontSize: 12, color: c().muted }}>
                      {t("extra.previewEmpty")}
                    </Text>
                  </If>

                  <Each of={prev().messages} key={(m) => m.id}>
                    {(m) => (
                      <Text style={{ fontSize: 12, color: c().text, numberOfLines: 2 }}>
                        {m().author}: {m().text || m().attachment || t("message.system")}
                      </Text>
                    )}
                  </Each>
                </View>
              )}
            </If>

            <Each of={directory()} key={(item) => item.id}>
              {(item) => {
                const joined = computed(() => joinedIds().has(item().id));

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
                    <Icon
                      name={item().private ? "hashLock" : "hash"}
                      size={16}
                      color={c().muted}
                    />

                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          color: c().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {item().name}
                      </Text>

                      <If when={item().topic}>
                        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                          {item().topic}
                        </Text>
                      </If>
                    </View>

                    <If when={!joined() && p.w.joinRequests().get(item().id) === "pending"}>
                      <Action
                        id={"check-join-" + item().id}
                        label={t("rooms.checkJoin")}
                        disabled={busy()}
                        action={() => {
                          error.set(null);
                          void p.w.refreshRooms();
                        }}
                      />
                    </If>

                    <If
                      when={!joined() && !item().private && !p.w.joinRequests().has(item().id)}
                    >
                      <Action
                        id={"preview-" + item().id}
                        disabled={loadingPreview()}
                        label={t("extra.previewRoom")}
                        action={() => void openPreview(item())}
                      />
                    </If>

                    <Action
                      id={(joined() ? "open-" : "join-") + item().id}
                      primary={!joined()}
                      disabled={busy()}
                      label={t(
                        joined()
                          ? "rooms.open"
                          : p.w.joinRequests().has(item().id)
                            ? "rooms.reapply"
                            : "rooms.join",
                      )}
                      action={() => {
                        if (joined()) {
                          p.openRoom(item().id);
                          p.close();
                        } else {
                          void join(item().id);
                        }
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
