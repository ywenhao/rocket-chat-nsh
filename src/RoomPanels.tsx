import {
  cleanup,
  computed,
  effect,
  openUrl,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type JSX,
} from "nsh";
import { Input, TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { panelWidth } from "./ExportPanel";
import { noticeText, type Notice } from "./language";
import { panelMotion, pressTransition } from "./motion";
import { useDismiss } from "./overlay";
import { reason, type Room, type RoomMember } from "./protocol";
import { displayMessage, webLink } from "./richText";
import { linkStyle, palette as c } from "./theme";
import { Action, Avatar, Icon, RoleBadge, Tool, type Glyph } from "./ui";
import type { Workspace } from "./workspace";

export { ForwardDialog, UserCardDialog } from "./RoomModals";
export { PinnedPanel, ServerSearchPanel, StarredPanel } from "./RoomSearchPanel";

export type RoomTool =
  | "more"
  | "export"
  | "threads"
  | "members"
  | "pinned"
  | "starred"
  | "search"
  | "files"
  | "mentions"
  | "discussions"
  | "calendar"
  | "videoconf"
  | "settings"
  | "teamInfo"
  | "teamChannels"
  | null;

export function PanelShell(p: {
  testID: string;
  title: string;
  icon?: Glyph;
  top?: number;
  close: () => void;
  children: JSX.Element | JSX.Element[];
}) {
  const enter = panelMotion();

  return (
    <View
      testID={p.testID}
      style={{
        position: "absolute",
        top: p.top ?? 0,
        right: 0,
        bottom: 0,
        width: panelWidth(),
        backgroundColor: c().paper,
        borderLeftWidth: 1,
        borderLeftColor: c().border,
        ...enter.style,
      }}
    >
      <View
        style={{
          height: 47,
          paddingLeft: 14,
          paddingRight: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <If when={p.icon}>{(icon) => <Icon name={icon()} size={17} color={c().ink} />}</If>
        <Text
          style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink, numberOfLines: 1 }}
        >
          {p.title}
        </Text>

        <Tool
          id={p.testID + "-close"}
          label={t("message.cancel")}
          icon="close"
          action={p.close}
        />
      </View>

      {p.children}
    </View>
  );
}

export function TeamInfoPanel(p: {
  w: Workspace;
  room: Room;
  top: number;
  close: () => void;
  edit: () => void;
  viewChannels: () => void;
}) {
  const confirming = signal<"leave" | "archive" | null>(null);
  const busy = signal(false);
  const unavailable = () => busy() || p.w.cachedOffline() || p.w.status() === "expired";
  const canLeave = () => !!(p.room.teamId && p.room.teamMain);
  const avatarSize = () => Math.min(panelWidth() - 36, Math.round(windowSize().height * 0.28));
  const details = computed(() =>
    [
      { key: "description", label: t("roomSettings.description"), text: p.room.description },
      { key: "announcement", label: t("roomSettings.announcement"), text: p.room.announcement },
      { key: "topic", label: t("roomSettings.topic"), text: p.room.topic },
    ].filter((item) => item.text?.trim()),
  );

  let alive = true;

  cleanup(() => {
    alive = false;
  });

  useDismiss(
    () => !!confirming() && !busy(),
    () => confirming.set(null),
    10,
  );

  async function mutate(action: "hide" | "leave" | "archive") {
    if (
      unavailable() ||
      (action === "leave" && !canLeave()) ||
      (action === "archive" && (p.w.accessChanging() || !p.w.canEditRoom(p.room)))
    ) {
      return;
    }

    busy.set(true);

    try {
      const done =
        action === "hide"
          ? await p.w.hideRoom(p.room)
          : action === "leave"
            ? await p.w.leaveRoom(p.room)
            : await p.w.archiveRoom(p.room, true);
      if (alive && done) {
        p.close();
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  async function openLink(value: string) {
    const url = webLink(value);
    if (!url) {
      return;
    }

    const result = await openUrl(url).catch(() => ({ opened: false }));
    if (alive && !result.opened) {
      p.w.error.set({ key: "error.openLink" });
    }
  }

  return (
    <PanelShell
      testID="team-info-panel"
      title={t("room.teamInfo")}
      icon="info"
      top={p.top}
      close={p.close}
    >
      <Scroll
        testID="team-info-scroll"
        style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ padding: 18, gap: 18 }}
      >
        <View testID="team-info-avatar" style={{ alignItems: "center" }}>
          <Avatar
            name={p.room.name}
            src={p.w.roomAvatarOf(p.room)}
            size={avatarSize()}
            square
          />
        </View>

        <View style={{ flexDirection: "row", gap: 8 }}>
          <Each of={["hide", "leave"] as const}>
            {(action) => {
              const hide = () => action() === "hide";
              const label = () => t(hide() ? "rooms.hideTeam" : "rooms.leave");

              return (
                <View
                  testID={"team-info-" + action()}
                  role="button"
                  accessibilityLabel={label()}
                  disabled={unavailable() || (!hide() && !canLeave())}
                  onPress={() => {
                    if (hide()) {
                      void mutate("hide");
                    } else {
                      confirming.set("leave");
                    }
                  }}
                  style={{
                    flex: 1,
                    height: 40,
                    borderRadius: 5,
                    flexDirection: "row",
                    gap: 6,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    backgroundColor: c().title,
                    ...pressTransition(),
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                  disabledStyle={{ opacity: 0.48 }}
                >
                  <Icon name={hide() ? "eyeOff" : "logout"} size={15} />
                  <Text style={{ fontSize: 14, color: c().ink }}>{label()}</Text>
                </View>
              );
            }}
          </Each>
        </View>

        <If when={confirming()}>
          {(action) => {
            const archive = () => action() === "archive";

            return (
              <View
                style={{ gap: 8, padding: 10, borderRadius: 6, backgroundColor: c().panel }}
              >
                <Text style={{ color: c().text, fontSize: 13 }}>
                  {t(archive() ? "room.confirmArchive" : "rooms.confirmLeave", {
                    name: p.room.name,
                  })}
                </Text>

                <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                  <Action
                    id="team-info-cancel"
                    label={t("message.cancel")}
                    disabled={busy()}
                    action={() => confirming.set(null)}
                  />

                  <Action
                    id={archive() ? "team-info-confirm-archive" : "team-info-confirm-leave"}
                    primary
                    disabled={
                      unavailable() ||
                      (archive() && (p.w.accessChanging() || !p.w.canEditRoom(p.room)))
                    }
                    label={t(archive() ? "room.archive" : "rooms.leave")}
                    action={() => void mutate(action())}
                  />
                </View>
              </View>
            );
          }}
        </If>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={p.room.private ? "teamLock" : "team"} size={19} color={c().ink} />
          <Text
            testID="team-info-name"
            style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: 700, color: c().ink }}
          >
            {p.room.name}
          </Text>
        </View>

        <Each of={details()} key={(item) => item.key}>
          {(item) => (
            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                {item().label}
              </Text>

              <TextView
                testID={"team-info-" + item().key}
                document={displayMessage(item().text ?? "", { linkBareUrls: true })}
                links="report"
                onLinkPress={(e) => void openLink(e.url)}
                selectable
                styles={{
                  root: { fontSize: 14, color: c().text },
                  paragraph: { marginVertical: 0, lineHeight: 20, color: c().text },
                  link: linkStyle(),
                }}
              />
            </View>
          )}
        </Each>

        <If when={p.room.teamId}>
          <View style={{ alignItems: "flex-start", gap: 5 }}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
              {t("extra.teamChannels")}
            </Text>

            <Action
              id="team-info-view-channels"
              label={t("rooms.viewChannels")}
              disabled={unavailable()}
              action={p.viewChannels}
            />
          </View>
        </If>

        <If when={p.w.canEditRoom(p.room)}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Action
              id="team-info-edit"
              label={t("extra.roomEditTitle")}
              disabled={unavailable()}
              action={p.edit}
            />

            <Action
              id="team-info-archive"
              label={t("room.archive")}
              disabled={unavailable()}
              action={() => confirming.set("archive")}
            />
          </View>
        </If>
      </Scroll>
    </PanelShell>
  );
}

export function MembersPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  openUser: (username: string) => void;
}) {
  const filter = signal("");
  const inviteQuery = signal("");
  const inviting = signal(false);
  const members = signal<RoomMember[]>([]);
  const loading = signal(true);
  const moderating = signal(false);
  const hasMore = signal(false);
  const error = signal<Notice | null>(null);
  const fallback = () =>
    !!(p.w.isAdmin() || p.room.roles?.some((role) => role === "owner" || role === "moderator"));
  const roomGrant = (name: string, legacy = fallback()) =>
    p.room.section !== "direct" && !p.room.livechat && p.w.allowed(name, p.room, legacy);
  const anyRoom = () => (p.room.private ? "p" : "c");
  const canInvite = () =>
    roomGrant("add-user-to-joined-room") ||
    roomGrant("add-user-to-any-" + anyRoom() + "-room", false);
  const canKick = () =>
    roomGrant("remove-user") || roomGrant("kick-user-from-any-" + anyRoom() + "-room", false);
  const canMute = () => roomGrant("mute-user");
  const canBan = () => roomGrant("ban-user");
  const banned = signal(false);
  const confirmBan = signal("");
  const transfer = signal("");
  const reporting = signal("");
  const report = signal("");
  const canAssign = (role: string) =>
    roomGrant("set-" + role, p.w.isAdmin() || !!p.room.roles?.includes("owner"));
  let requestId = 0;
  let timer: number | undefined;
  let alive = true;

  async function inviteByUsername() {
    const target = inviteQuery().trim().replace(/^@/, "");
    if (!target || inviting() || !canInvite()) {
      return;
    }

    inviting.set(true);
    error.set(null);

    try {
      const info = await p.w.client.userInfo(target);
      if (!alive || !canInvite()) {
        return;
      }

      await p.w.client.inviteUser(p.room, info.id);
      if (p.room.encrypted) {
        void p.w.shareRoomKeyWithMissingMembers(p.room.id);
      }

      if (alive) {
        inviteQuery.set("");
        void fetchPage(true);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        inviting.set(false);
      }
    }
  }

  async function moderate(action: () => Promise<unknown>) {
    if (moderating()) {
      return;
    }

    moderating.set(true);
    error.set(null);

    try {
      await action();
      if (!alive) {
        return;
      }

      confirmBan.set("");
      transfer.set("");
      await p.w.refreshMembership(p.room.id);
      if (alive) {
        await fetchPage(true);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        moderating.set(false);
      }
    }
  }

  async function fetchPage(reset: boolean) {
    const req = ++requestId;
    const offset = reset ? 0 : members().length;
    loading.set(true);
    error.set(null);

    try {
      const res = banned()
        ? await p.w.client.bannedUsers(p.room.id, offset)
        : await p.w.client.roomMembers(p.room, filter(), offset);
      if (!alive || req !== requestId) {
        return;
      }

      if (reset) {
        members.set(res.members);
      } else {
        const seen = new Set(members().map((m) => m.id));
        members.set([...members(), ...res.members.filter((m) => !seen.has(m.id))]);
      }

      hasMore.set(res.hasMore);
    } catch (e) {
      if (alive && req === requestId) {
        error.set(reason(e));
      }
    } finally {
      if (alive && req === requestId) {
        loading.set(false);
      }
    }
  }

  let initialLoad = true;

  effect(() => {
    filter();

    if (banned() && !canBan()) {
      ++requestId;
      members.set([]);
      confirmBan.set("");
      banned.set(false);
    }

    clearTimeout(timer);
    const delay = initialLoad ? 0 : 120;
    initialLoad = false;
    timer = setTimeout(() => void fetchPage(true), delay);
  });

  cleanup(() => {
    alive = false;
    clearTimeout(timer);
  });

  return (
    <PanelShell testID="members-panel" title={t("room.members")} close={p.close}>
      <View
        style={{ padding: 10, gap: 8, borderBottomWidth: 1, borderBottomColor: c().border }}
      >
        <If when={canBan()}>
          <Action
            id="members-banned"
            primary={banned()}
            label={t(banned() ? "room.members" : "members.banned")}
            disabled={moderating()}
            action={() => {
              ++requestId;
              members.set([]);
              filter.set("");
              hasMore.set(false);
              confirmBan.set("");
              reporting.set("");
              report.set("");
              banned.update((v) => !v);
            }}
          />
        </If>

        <If when={!banned()}>
          <Input
            testID="members-filter"
            value={filter()}
            onChange={(e) => filter.set(e.value)}
            placeholder={t("room.filterMembers")}
            accessibilityLabel={t("room.filterMembers")}
            style={{
              height: 34,
              borderWidth: 1,
              borderColor: c().line,
              borderRadius: 7,
              paddingHorizontal: 10,
              fontSize: 13,
              color: c().ink,
              placeholderColor: c().muted,
              backgroundColor: c().paper,
            }}
          />

          <If when={canInvite()}>
            <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
              <Input
                testID="members-invite-input"
                value={inviteQuery()}
                onChange={(e) => inviteQuery.set(e.value)}
                onSubmit={() => void inviteByUsername()}
                placeholder={t("members.inviteHint")}
                accessibilityLabel={t("members.invite")}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 32,
                  borderWidth: 1,
                  borderColor: c().line,
                  borderRadius: 7,
                  paddingHorizontal: 10,
                  fontSize: 13,
                  color: c().ink,
                  placeholderColor: c().muted,
                  backgroundColor: c().paper,
                }}
              />

              <Action
                id="members-invite-submit"
                primary
                disabled={!inviteQuery().trim() || inviting()}
                label={t("members.invite")}
                action={() => void inviteByUsername()}
              />
            </View>
          </If>
        </If>
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 10, gap: 6 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <Each of={members()} key={(m) => m.id}>
          {(member) => (
            <View
              role="button"
              testID={"member-" + member().username}
              onPress={() => p.openUser(member().username)}
              style={{
                gap: 8,
                padding: 8,
                borderRadius: 8,
                cursor: "pointer",
              }}
              hoverStyle={{ backgroundColor: c().hover }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Avatar
                  name={member().name}
                  src={p.w.avatarOf(member().username)}
                  size={32}
                  square
                  presence={{
                    status:
                      p.w.peerPresenceByUsername(member().username)?.status ?? member().status,
                    backgroundColor: c().paper,
                  }}
                />

                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: c().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {member().name}
                    </Text>

                    <If when={member().id === p.w.me.id}>
                      <Text testID="member-self" style={{ fontSize: 12, color: c().muted }}>
                        {t("room.self")}
                      </Text>
                    </If>

                    <If when={p.w.roomRolesOf(member().id).length > 0}>
                      {() => {
                        const roles = () => p.w.roomRolesOf(member().id);

                        return (
                          <RoleBadge
                            roles={roles()}
                            label={t("message.roomRoles", { roles: roles().join(", ") })}
                          />
                        );
                      }}
                    </If>
                  </View>

                  <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                    {"@" +
                      member().username +
                      (member().statusText ? " · " + member().statusText : "")}
                  </Text>
                </View>
              </View>

              <If when={member().id !== p.w.me.id}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <If when={canBan()}>
                    <Action
                      id={"member-ban-" + member().username}
                      disabled={moderating()}
                      label={t(banned() ? "members.unban" : "members.ban")}
                      action={() => confirmBan.set(member().id)}
                    />
                  </If>

                  <If when={!banned()}>
                    <Action
                      id={"member-report-" + member().username}
                      disabled={moderating()}
                      label={t("message.report")}
                      action={() => {
                        reporting.set(member().id);
                        report.set("");
                      }}
                    />
                  </If>
                </View>

                <If when={canBan() && confirmBan() === member().id}>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Action
                      id="member-ban-confirm"
                      primary
                      label={t("security.confirm")}
                      disabled={moderating()}
                      action={() =>
                        void moderate(() =>
                          p.w.client.setBanned(p.room.id, member().id, !banned()),
                        )
                      }
                    />

                    <Action label={t("message.cancel")} action={() => confirmBan.set("")} />
                  </View>
                </If>

                <If when={!banned() && reporting() === member().id}>
                  <Input
                    testID="member-report-reason"
                    placeholder={t("message.reportReason")}
                    value={report()}
                    onChange={({ value }) => report.set(value)}
                    style={{
                      height: 34,
                      color: c().ink,
                      paddingHorizontal: 8,
                      borderWidth: 1,
                      borderColor: c().line,
                      borderRadius: 6,
                    }}
                  />

                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Action
                      id="member-report-submit"
                      primary
                      label={t("message.reportSubmit")}
                      disabled={moderating() || !report().trim()}
                      action={() =>
                        void moderate(async () => {
                          await p.w.client.reportUser(member().id, report());
                          reporting.set("");
                          report.set("");
                        })
                      }
                    />

                    <Action label={t("message.cancel")} action={() => reporting.set("")} />
                  </View>
                </If>
              </If>

              <If
                when={
                  !banned() &&
                  canAssign("owner") &&
                  p.room.roles?.includes("owner") &&
                  member().id !== p.w.me.id &&
                  (!p.room.teamMain || p.w.allowed("edit-team-member", p.room))
                }
              >
                <View style={{ gap: 6 }}>
                  <Action
                    id={"member-transfer-" + member().username}
                    disabled={moderating()}
                    label={t("members.transfer")}
                    action={() => transfer.set(member().id)}
                  />

                  <If when={transfer() === member().id}>
                    <Text style={{ fontSize: 13, color: c().ink }}>
                      {t("members.confirmTransfer", { user: member().username })}
                    </Text>

                    <View style={{ flexDirection: "row", gap: 6 }}>
                      <Action
                        id="member-transfer-confirm"
                        primary
                        disabled={moderating()}
                        label={t("security.confirm")}
                        action={() =>
                          void moderate(async () => {
                            const room = p.room;
                            try {
                              await p.w.client.transferOwnership(room, member().id);
                            } catch (e) {
                              await p.w.refreshMembership(room.id);
                              throw e;
                            }
                          })
                        }
                      />

                      <Action
                        label={t("message.cancel")}
                        disabled={moderating()}
                        action={() => transfer.set("")}
                      />
                    </View>
                  </If>
                </View>
              </If>

              <If
                when={
                  !banned() &&
                  member().id !== p.w.me.id &&
                  (canMute() ||
                    canKick() ||
                    canAssign("leader") ||
                    canAssign("moderator") ||
                    canAssign("owner"))
                }
              >
                {() => {
                  const isMod = () => p.w.roomRolesOf(member().id).includes("Moderator");
                  const isOwner = () => p.w.roomRolesOf(member().id).includes("Owner");
                  const isLeader = () => p.w.roomRolesOf(member().id).includes("Leader");
                  const localMuted = signal<boolean | null>(null);
                  const mutedUser = () =>
                    p.room.mutedUsers !== undefined
                      ? p.room.mutedUsers.includes(member().username)
                      : (localMuted() ?? false);
                  return (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <If when={canAssign("leader")}>
                        <Action
                          id={"member-leader-" + member().username}
                          disabled={moderating()}
                          label={t(isLeader() ? "members.removeLeader" : "members.makeLeader")}
                          action={() =>
                            void moderate(() =>
                              p.w.client.setMemberRole(
                                p.room,
                                member().id,
                                "leader",
                                !isLeader(),
                              ),
                            )
                          }
                        />
                      </If>

                      <If when={canAssign("moderator")}>
                        <Action
                          id={"member-mod-" + member().username}
                          disabled={moderating()}
                          label={t(isMod() ? "extra.removeMod" : "extra.makeMod")}
                          action={() =>
                            void moderate(() =>
                              p.w.client.setMemberRole(
                                p.room,
                                member().id,
                                "moderator",
                                !isMod(),
                              ),
                            )
                          }
                        />
                      </If>

                      <If when={canAssign("owner")}>
                        <Action
                          id={"member-owner-" + member().username}
                          disabled={moderating()}
                          label={t(isOwner() ? "extra.removeOwner" : "extra.makeOwner")}
                          action={() =>
                            void moderate(() =>
                              p.w.client.setMemberRole(
                                p.room,
                                member().id,
                                "owner",
                                !isOwner(),
                              ),
                            )
                          }
                        />
                      </If>

                      <If when={canMute()}>
                        <Action
                          id={"member-mute-" + member().username}
                          disabled={moderating()}
                          label={t(mutedUser() ? "members.unmute" : "members.mute")}
                          action={() => {
                            const nextMute = !mutedUser();
                            void moderate(async () => {
                              await p.w.client.muteUser(p.room.id, member().username, nextMute);
                              localMuted.set(nextMute);
                            });
                          }}
                        />
                      </If>

                      <If when={canKick()}>
                        <Action
                          disabled={moderating()}
                          id={"member-kick-" + member().username}
                          label={t("members.kick")}
                          action={() =>
                            void moderate(() => p.w.client.kickUser(p.room, member().id))
                          }
                        />
                      </If>
                    </View>
                  );
                }}
              </If>
            </View>
          )}
        </Each>

        <If when={!loading() && members().length === 0 && !error()}>
          <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
            {t("room.noMembers")}
          </Text>
        </If>

        <If when={hasMore() && !loading()}>
          <Action
            id="members-more"
            label={t("room.loadMore")}
            action={() => void fetchPage(false)}
          />
        </If>

        <If when={loading()}>
          <Text style={{ fontSize: 12, color: c().muted, padding: 8 }}>
            {t("room.loading")}
          </Text>
        </If>
      </Scroll>
    </PanelShell>
  );
}
