import {
  cleanup,
  Clipboard,
  computed,
  effect,
  List,
  openUrl,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
  type JSX,
  type ListRef,
} from "nsh";
import { Dialog, Input, Switch, TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { DateField, panelWidth } from "./ExportPanel";
import { validDates } from "./export";
import { noticeText, type Notice } from "./language";
import { dialogBackdrop, dialogMotion, panelMotion, pressTransition } from "./motion";
import { useDismiss, useMountDismiss } from "./overlay";
import { canPostInRoom } from "./permissions";
import {
  reason,
  RequestError,
  type Message,
  type MessageDeletion,
  type MessageSearchProvider,
  withoutAttachments,
  type Room,
  type RoomMember,
  type UserProfileInfo,
} from "./protocol";
import { displayMessage, webLink } from "./richText";
import { linkStyle, palette as c } from "./theme";
import {
  Action,
  authorName,
  Avatar,
  Icon,
  PresenceDot,
  RoleBadge,
  Tool,
  userLocalTime,
  type Glyph,
} from "./ui";
import type { Workspace } from "./workspace";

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

function MessageCard(p: {
  w: Workspace;
  message: Message;
  testIDPrefix: string;
  onJump: (message: Message) => void;
  roomName?: string;
  actionLabel?: string;
  actionId?: string;
  onAction?: () => void;
}) {
  const author = () => authorName(p.message, p.w.me);
  return (
    <View
      testID={p.testIDPrefix + "-" + p.message.id}
      style={{
        padding: 10,
        gap: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: c().border,
        backgroundColor: c().panel,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Avatar
          name={author()}
          src={p.message.uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(p.message.username)}
          size={24}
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
          {author()}
        </Text>
      </View>
      <If when={p.roomName}>
        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>{p.roomName}</Text>
      </If>
      <Text style={{ fontSize: 13, color: c().text, numberOfLines: 4 }}>
        {p.message.placeholder
          ? t(p.message.placeholder)
          : p.message.text || p.message.attachment || ""}
      </Text>
      <View
        style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}
      >
        <Action
          id={p.testIDPrefix + "-jump-" + p.message.id}
          label={t("room.jump")}
          action={() => p.onJump(p.message)}
        />
        <If when={p.actionLabel && p.onAction}>
          <Action id={p.actionId} label={p.actionLabel!} action={() => p.onAction!()} />
        </If>
      </View>
    </View>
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

export function PinnedPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  onJump: (message: Message) => void;
}) {
  const list = signal<Message[]>([]);
  const loading = signal(true);
  const error = signal<Notice | null>(null);
  let alive = true;

  async function load() {
    loading.set(true);
    error.set(null);
    try {
      const items = await p.w.client.pinnedMessages(p.room.id);
      if (alive) {
        list.set(items);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        loading.set(false);
      }
    }
  }

  void load();
  cleanup(() => {
    alive = false;
  });

  async function unpin(message: Message) {
    if ((await p.w.togglePin({ ...message, pinned: true })) && alive) {
      list.update((items) => items.filter((item) => item.id !== message.id));
    }
  }

  return (
    <PanelShell testID="pinned-panel" title={t("room.pinnedList")} close={p.close}>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 10, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <Each of={list()} key={(m) => m.id}>
          {(m) => (
            <MessageCard
              w={p.w}
              message={m()}
              testIDPrefix="pinned"
              onJump={p.onJump}
              actionLabel={p.w.canPin(m()) ? t("message.unpin") : undefined}
              actionId={"unpin-" + m().id}
              onAction={() => void unpin(m())}
            />
          )}
        </Each>
        <If when={!loading() && list().length === 0 && !error()}>
          <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
            {t("room.noPinned")}
          </Text>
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

export function StarredPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  onJump: (message: Message) => void;
}) {
  const list = signal<Message[]>([]);
  const loading = signal(true);
  const error = signal<Notice | null>(null);
  let alive = true;

  async function load() {
    loading.set(true);
    error.set(null);
    try {
      const items = await p.w.client.starredMessages(p.room.id);
      if (alive) {
        list.set(items);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        loading.set(false);
      }
    }
  }

  void load();
  cleanup(() => {
    alive = false;
  });

  async function unstar(message: Message) {
    const starred: Message = {
      ...message,
      starredIds: [...new Set([...(message.starredIds ?? []), p.w.me.id])],
    };
    if ((await p.w.toggleStar(starred)) && alive) {
      list.update((items) => items.filter((item) => item.id !== message.id));
    }
  }

  return (
    <PanelShell testID="starred-panel" title={t("room.starredList")} close={p.close}>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 10, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <Each of={list()} key={(m) => m.id}>
          {(m) => (
            <MessageCard
              w={p.w}
              message={m()}
              testIDPrefix="starred"
              onJump={p.onJump}
              actionLabel={t("message.unstar")}
              actionId={"unstar-" + m().id}
              onAction={() => void unstar(m())}
            />
          )}
        </Each>
        <If when={!loading() && list().length === 0 && !error()}>
          <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
            {t("room.noStarred")}
          </Text>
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

export function ServerSearchPanel(p: {
  w: Workspace;
  room: Room;
  initialQuery: string;
  close: () => void;
  onJump: (message: Message) => void;
}) {
  const query = signal(p.initialQuery);
  const showFilters = signal(false);
  const author = signal("");
  const date = signal("");
  const filename = signal("");
  const kinds = ["link", "pinned", "starred"] as const;
  const kind = signal<(typeof kinds)[number] | null>(null);
  const filteredQuery = computed(() => {
    const terms = [query().trim()];
    const username = author().trim().replace(/^@/, "");
    if (username) {
      terms.push("from:" + username);
    }
    if (date()) {
      terms.push("on:" + date().split("-").reverse().join("/"));
    }
    const file = filename().trim();
    if (file) {
      terms.push('file-title:"' + file + '"');
    }
    if (kind() === "link") {
      terms.push("has:link");
    }
    if (kind() === "pinned") {
      terms.push("is:pinned");
    }
    if (kind() === "starred") {
      terms.push("has:star");
    }
    return terms.join(" ").trim();
  });
  const invalidFilter = computed(
    () =>
      !validDates(date(), "") ||
      (!!author().trim() && !/^@?[a-z0-9._-]+$/i.test(author().trim())) ||
      /["\r\n]/.test(filename()),
  );
  const filterStyle = () => ({
    flex: 1,
    minWidth: 0,
    height: 32,
    fontSize: 13,
    borderWidth: 1,
    borderColor: c().line,
    borderRadius: 7,
    paddingHorizontal: 8,
    color: c().ink,
    placeholderColor: c().muted,
    backgroundColor: c().paper,
  });
  const results = signal<Message[]>([]);
  let deletions: MessageDeletion[] = [];
  function applyRemoval(list: Message[], deletion: MessageDeletion) {
    return list.flatMap((message) => {
      if (!deletion.matches(message)) {
        return [message];
      }
      if (!deletion.filesOnly || filename().trim() || !message.text.trim()) {
        return [];
      }
      return [withoutAttachments(message)];
    });
  }
  effect(() => {
    const deletion = p.w.lastDeletion();
    if (!deletion) {
      return;
    }
    deletions.push(deletion);
    if (deletions.length > 128) {
      deletions.shift();
    }
    untracked(() => results.update((list) => applyRemoval(list, deletion)));
  });
  const loading = signal(false);
  const hasMore = signal(false);
  const searched = signal(false);
  const error = signal<Notice | null>(null);
  const provider = signal<MessageSearchProvider | null>(null);
  const global = signal(false);
  const useGlobal = () => !!provider()?.global && global() && !p.w.cachedOffline();
  const rooms = computed(
    () =>
      new Map(
        p.w.status() === "expired"
          ? []
          : p.w
              .rooms()
              .filter((room) => !room.encrypted && (useGlobal() || room.id === p.room.id))
              .map((room) => [room.id, room]),
      ),
  );
  const hits = computed(() => results().filter((message) => rooms().has(message.rid)));
  const panelId = "server-search-panel";
  const title = () => (p.w.cachedOffline() ? "composeTools.offline" : "room.find");
  const unavailable = () => !rooms().has(p.room.id);
  let offset = 0;
  let debounce: number | undefined;
  let request: AbortController | undefined;
  let resultList: ListRef | undefined;
  let discovery: Promise<void> | undefined;
  let alive = true;

  effect(() => {
    const connection = p.w.messageSearch;
    const controller = new AbortController();
    provider.set(null);
    global.set(false);
    discovery = connection
      ?.messageSearchProvider(controller.signal)
      .then((settings) => {
        if (!controller.signal.aborted) {
          provider.set(settings);
        }
      })
      .catch(() => {
        // Older deployments may only expose the room-scoped REST endpoint.
      });
    cleanup(() => controller.abort());
  });

  function invalidate() {
    clearTimeout(debounce);
    request?.abort();
    request = undefined;
    offset = 0;
    deletions = [];
    loading.set(false);
    results.set([]);
    error.set(null);
    hasMore.set(false);
    searched.set(false);
  }
  effect(() => {
    const text = filteredQuery();
    const invalid = invalidFilter();
    const offline = p.w.cachedOffline();
    const all = global();
    const expired = p.w.status() === "expired";
    untracked(() => {
      invalidate();
      if (text && !invalid && !expired && (!all || !offline)) {
        debounce = setTimeout(() => void run(true), 300);
      }
    });
  });
  cleanup(() => {
    alive = false;
    clearTimeout(debounce);
    request?.abort();
  });

  async function run(reset: boolean) {
    clearTimeout(debounce);
    const q = filteredQuery();
    if (!alive || !q || invalidFilter() || unavailable() || loading()) {
      return;
    }
    if (reset) {
      invalidate();
      resultList?.scrollToOffset({ offset: 0, animated: false });
    }
    const controller = new AbortController();
    request = controller;
    const signal = controller.signal;
    const rid = p.room.id;
    const local = p.w.cachedOffline();
    const current = () =>
      alive && !signal.aborted && local === p.w.cachedOffline() && !unavailable();
    loading.set(true);
    error.set(null);
    try {
      if (discovery) {
        await discovery;
      }
      if (!current()) {
        return;
      }
      const settings = provider();
      const all = useGlobal();
      const limit = offset + (settings?.pageSize ?? 25);
      const connection = p.w.messageSearch;
      if ((all || settings) && !connection) {
        throw new RequestError(0, "error.network");
      }
      // DDP takes a growing limit. REST and the offline archive take a page offset.
      const page = local
        ? await p.w.searchOffline(rid, {
            query: query().trim(),
            author: author().trim(),
            date: date(),
            kind: kind(),
            filename: filename().trim(),
            offset,
          })
        : settings && connection
          ? await connection.searchMessages(rid, q, limit, all, signal)
          : await p.w.client.searchMessages(rid, q, offset, 25, signal);
      if (!current() || all !== useGlobal() || settings !== provider()) {
        return;
      }
      const merged = new Map((settings ? [] : hits()).map((m) => [m.id, m]));
      for (const message of page.messages) {
        if (
          message.id &&
          rooms().has(message.rid) &&
          message.systemType !== "rm" &&
          message.placeholder !== "message.encrypted"
        ) {
          merged.set(message.id, message);
        }
      }
      const next = settings ? page.messages.length : offset + page.messages.length;
      hasMore.set(
        page.hasMore &&
          next > offset &&
          (settings !== null || !offset || merged.size > hits().length),
      );
      offset = next;
      results.set(deletions.reduce(applyRemoval, [...merged.values()]));
      searched.set(true);
    } catch (e) {
      if (!current()) {
        return;
      }
      if (e instanceof RequestError && (e.key === "error.forbidden" || e.status === 404)) {
        results.set([]);
        hasMore.set(false);
      }
      error.set(reason(e));
    } finally {
      if (request === controller && alive) {
        request = undefined;
        loading.set(false);
      }
    }
  }

  return (
    <PanelShell testID={panelId} title={t(title())} close={p.close}>
      <View
        style={{
          padding: 10,
          flexDirection: "row",
          gap: 6,
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Input
          testID="server-search-input"
          value={query()}
          onChange={(e) => query.set(e.value)}
          onSubmit={() => void run(true)}
          autoFocus
          placeholder={t(title())}
          accessibilityLabel={t(title())}
          style={{
            flex: 1,
            minWidth: 0,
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
        <Tool
          id={panelId + "-filters"}
          label={t("room.filters")}
          icon="sort"
          active={showFilters() || filteredQuery() !== query().trim()}
          action={() => showFilters.update((value) => !value)}
        />
        <Action
          id="server-search-go"
          primary
          label={t("room.searchAction")}
          disabled={!filteredQuery() || invalidFilter() || loading() || unavailable()}
          action={() => void run(true)}
        />
      </View>
      <If when={provider()?.global && !p.w.cachedOffline()}>
        <Switch
          testID="global-search"
          checked={useGlobal()}
          onChange={({ checked }) => global.set(checked)}
          accessibilityLabel={t("room.globalSearch")}
          style={{
            flexDirection: "row-reverse",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 12,
            height: 42,
            cursor: "pointer",
            borderBottomWidth: 1,
            borderBottomColor: c().border,
          }}
          trackStyle={{
            width: 34,
            height: 20,
            borderRadius: 10,
            padding: 3,
            backgroundColor: useGlobal() ? c().solid : c().line,
          }}
          thumbStyle={{
            width: 14,
            height: 14,
            borderRadius: 7,
            backgroundColor: "#fff",
            translate: [useGlobal() ? 14 : 0, 0],
          }}
        >
          <Text style={{ fontSize: 14, color: c().ink }}>{t("room.globalSearch")}</Text>
        </Switch>
      </If>
      <If when={showFilters()}>
        <View
          style={{ padding: 10, gap: 8, borderBottomColor: c().border, borderBottomWidth: 1 }}
        >
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Input
              testID={panelId + "-author"}
              value={author()}
              placeholder={t("room.searchAuthor")}
              accessibilityLabel={t("room.searchAuthor")}
              style={filterStyle()}
              onChange={(e) => author.set(e.value)}
              onSubmit={() => void run(true)}
            />
            <Input
              testID={panelId + "-filename"}
              value={filename()}
              placeholder={t("composer.fileName")}
              accessibilityLabel={t("composer.fileName")}
              style={filterStyle()}
              onChange={(e) => filename.set(e.value)}
              onSubmit={() => void run(true)}
            />
          </View>
          <DateField
            id={panelId + "-date"}
            label={t("room.searchDate")}
            value={date}
            placeholder="YYYY-MM-DD"
            disabled={false}
          />
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            <Each of={kinds}>
              {(value) => (
                <Action
                  id={panelId + "-" + value()}
                  primary={kind() === value()}
                  label={
                    value() === "link"
                      ? t("format.link")
                      : value() === "starred"
                        ? t("message.starred")
                        : t("message.pinned")
                  }
                  action={() => kind.set(kind() === value() ? null : value())}
                />
              )}
            </Each>
            <Action
              id={panelId + "-reset"}
              label={t("room.clearFilters")}
              action={() => {
                author.set("");
                date.set("");
                filename.set("");
                kind.set(null);
              }}
            />
          </View>
          <If when={invalidFilter()}>
            <Text style={{ color: c().accent, fontSize: 12 }}>{t("room.invalidFilter")}</Text>
          </If>
        </View>
      </If>
      <List
        testID={panelId + "-results"}
        each={hits()}
        keyExtractor={(m) => m.id}
        estimatedItemSize={116}
        style={{ flex: 1 }}
        contentStyle={{ padding: 10, gap: 8 }}
        maintainVisibleContentPosition={{}}
        ref={(ref) => {
          resultList = ref;
        }}
        footer={
          <View style={{ gap: 6 }}>
            <If when={error()}>
              <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
            </If>
            <If when={searched() && !loading() && hits().length === 0 && !error()}>
              <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
                {t("room.noMatches")}
              </Text>
            </If>
            <If when={hasMore() && !loading()}>
              <Action
                id="server-search-more"
                label={t("room.loadMore")}
                disabled={unavailable()}
                action={() => void run(false)}
              />
            </If>
            <If when={loading()}>
              <Text style={{ fontSize: 12, color: c().muted, padding: 8 }}>
                {t("export.searching")}
              </Text>
            </If>
          </View>
        }
      >
        {(m) => (
          <MessageCard
            w={p.w}
            message={m()}
            roomName={useGlobal() ? rooms().get(m().rid)?.name : undefined}
            testIDPrefix="search-hit"
            onJump={(m) => {
              if (rooms().has(m.rid)) {
                p.onJump(m);
              }
            }}
          />
        )}
      </List>
    </PanelShell>
  );
}

export function UserCardDialog(p: { w: Workspace; username: string; close: () => void }) {
  const cached = p.w.cachedUserProfile(p.username);
  const info = signal<UserProfileInfo | null>(cached);
  const loading = signal(!cached);
  const startingDm = signal(false);
  const busyAction = signal(false);
  const ignoredOverride = signal<boolean | null>(null);
  const blockedOverride = signal<boolean | null>(null);
  const ignored = () => {
    const ov = ignoredOverride();
    if (ov !== null) {
      return ov;
    }
    const uid = info()?.id;
    return !!uid && !!p.w.room()?.ignoredUsers?.includes(uid);
  };
  const blocked = () => {
    const ov = blockedOverride();
    if (ov !== null) {
      return ov;
    }
    const activeRoom = p.w.room();
    return (
      activeRoom?.section === "direct" &&
      activeRoom.username === p.username &&
      !!activeRoom.blocked
    );
  };
  const copiedUsername = signal(false);
  const error = signal<Notice | null>(null);
  const callError = signal("");
  let copyTimer: number | undefined;
  let alive = true;
  useMountDismiss(p.close, 20);

  if (!cached) {
    void p.w
      .getUserProfile(p.username)
      .then((data) => {
        if (!alive) {
          return;
        }
        info.set(data);
      })
      .catch((e: unknown) => {
        if (alive) {
          error.set(reason(e));
        }
      })
      .finally(() => {
        if (alive) {
          loading.set(false);
        }
      });
  }

  cleanup(() => {
    alive = false;
    clearTimeout(copyTimer);
  });

  async function startDm() {
    if (startingDm()) {
      return;
    }
    startingDm.set(true);
    try {
      await p.w.openDirectWith(p.username);
      if (alive) {
        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        startingDm.set(false);
      }
    }
  }

  const isSelf = () => p.username === p.w.me.profile.username;
  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122060");

  return (
    <Dialog
      testID="user-card"
      animation="none"
      accessibilityLabel={t("userCard.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(380, windowSize().width - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
        ...dlg.style,
      }}
    >
      <View
        style={{
          height: 50,
          paddingLeft: 16,
          paddingRight: 10,
          flexDirection: "row",
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t("userCard.title")}
        </Text>
        <Tool id="user-card-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>
      <View style={{ padding: 18, gap: 12, minHeight: 168 }}>
        <If when={loading()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("userCard.loading")}</Text>
        </If>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={callError()}>
          <Text testID="user-card-call-error" style={{ fontSize: 13, color: c().accent }}>
            {callError()}
          </Text>
        </If>
        <If when={info()}>
          {(u) => (
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <Avatar name={u().name} src={p.w.avatarOf(u().username)} size={54} square />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    style={{ fontSize: 16, fontWeight: 700, color: c().ink, numberOfLines: 1 }}
                  >
                    {u().name}
                  </Text>
                  <Text style={{ fontSize: 13, color: c().muted, numberOfLines: 1 }}>
                    {"@" + u().username + (u().nickname ? " · " + u().nickname : "")}
                  </Text>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingTop: 2,
                    }}
                  >
                    <PresenceDot
                      status={p.w.peerPresenceByUsername(u().username)?.status ?? u().status}
                    />
                    <Text style={{ fontSize: 12, color: c().text, numberOfLines: 1 }}>
                      {t(
                        `presence.${p.w.peerPresenceByUsername(u().username)?.status ?? u().status}`,
                      ) +
                        ((p.w.peerPresenceByUsername(u().username)?.statusText ??
                        u().statusText)
                          ? " · " +
                            (p.w.peerPresenceByUsername(u().username)?.statusText ??
                              u().statusText)
                          : "")}
                    </Text>
                  </View>
                </View>
              </View>
              <If when={u().roles.length > 0}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Each of={u().roles}>
                    {(role) => (
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          backgroundColor: c().panel,
                          borderWidth: 1,
                          borderColor: c().border,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: 600, color: c().muted }}>
                          {role()}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
              <Text style={{ fontSize: 13, color: u().bio ? c().text : c().muted }}>
                {u().bio || t("userCard.noBio")}
              </Text>
              <If when={u().utcOffset !== undefined || u().email}>
                <View style={{ gap: 4 }}>
                  <If when={u().utcOffset !== undefined}>
                    <Text
                      testID="user-card-localtime"
                      style={{ fontSize: 12, color: c().muted }}
                    >
                      {t("userCard.localTime", { time: userLocalTime(u().utcOffset!) })}
                    </Text>
                  </If>
                  <If when={u().email}>
                    <Text style={{ fontSize: 12, color: c().muted }}>{u().email}</Text>
                  </If>
                </View>
              </If>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "flex-end",
                  gap: 8,
                  paddingTop: 4,
                  flexWrap: "wrap",
                }}
              >
                <Action
                  id="user-card-copy"
                  label={copiedUsername() ? t("message.copied") : t("userCard.copyUsername")}
                  action={() => {
                    void Clipboard.writeText("@" + u().username).then((status) => {
                      if (!alive || status === "failed") {
                        return;
                      }
                      copiedUsername.set(true);
                      clearTimeout(copyTimer);
                      copyTimer = setTimeout(() => {
                        if (alive) {
                          copiedUsername.set(false);
                        }
                      }, 1200);
                    });
                  }}
                />
                <If when={!isSelf()}>
                  <If when={p.w.room()}>
                    {(room) => (
                      <Action
                        id="user-card-ignore"
                        disabled={busyAction()}
                        label={t(ignored() ? "userCard.unignore" : "userCard.ignore")}
                        action={() => {
                          if (busyAction()) {
                            return;
                          }
                          busyAction.set(true);
                          const next = !ignored();
                          void p.w.client
                            .ignoreUser(room().id, u().id, next)
                            .then(() => {
                              if (alive) {
                                ignoredOverride.set(next);
                              }
                              void p.w.refreshRooms();
                            })
                            .catch((e: unknown) => {
                              if (alive) {
                                error.set(reason(e));
                              }
                            })
                            .finally(() => {
                              if (alive) {
                                busyAction.set(false);
                              }
                            });
                        }}
                      />
                    )}
                  </If>
                  <If
                    when={
                      p.w.room()?.section === "direct" && p.w.room()?.username === u().username
                    }
                  >
                    <Action
                      id="user-card-block"
                      disabled={busyAction()}
                      label={t(blocked() ? "userCard.unblock" : "userCard.block")}
                      action={() => {
                        const activeRoom = p.w.room();
                        if (!activeRoom || busyAction()) {
                          return;
                        }
                        busyAction.set(true);
                        const next = !blocked();
                        void p.w.client
                          .blockUser(activeRoom.id, u().id, next)
                          .then(() => {
                            if (alive) {
                              blockedOverride.set(next);
                            }
                            void p.w.refreshRooms();
                          })
                          .catch((e: unknown) => {
                            if (alive) {
                              error.set(reason(e));
                            }
                          })
                          .finally(() => {
                            if (alive) {
                              busyAction.set(false);
                            }
                          });
                      }}
                    />
                  </If>
                  <If when={p.w.mediaCall.canCallInternal()}>
                    <Action
                      id="user-card-voice-call"
                      disabled={busyAction()}
                      label={t("voice.call")}
                      action={() => {
                        callError.set("");
                        const res = p.w.mediaCall.dial({
                          type: "user",
                          id: u().id,
                          displayName: u().name || "@" + u().username,
                          username: u().username,
                        });
                        if (res.ok) {
                          p.close();
                        } else {
                          const key =
                            res.reason === "pending-incoming-call"
                              ? "voice.blockedByIncoming"
                              : res.reason === "busy"
                                ? "voice.busy"
                                : "error.forbidden";
                          callError.set(t(key));
                        }
                      }}
                    />
                  </If>
                  <Action
                    id="user-card-dm"
                    primary
                    disabled={startingDm()}
                    label={t("userCard.message")}
                    action={() => void startDm()}
                  />
                </If>
              </View>
            </View>
          )}
        </If>
      </View>
    </Dialog>
  );
}

export function ForwardDialog(p: { w: Workspace; message: Message; close: () => void }) {
  const filter = signal("");
  const chosen = signal<string[]>([]);
  const selecting = signal(false);
  const messages = signal(new Set([p.message.id]));
  const items = computed(() =>
    p.w
      .items()
      .filter(
        (m) =>
          m.rid === p.message.rid &&
          !m.systemType &&
          !m.placeholder &&
          !m.encryptedRaw &&
          !m.decrypted,
      ),
  );
  const selected = computed(() => items().filter((m) => messages().has(m.id)));
  const limited = () => {
    const room = p.w.room();
    return (
      !room ||
      room.id !== p.message.rid ||
      room.encrypted ||
      room.private ||
      room.section === "direct" ||
      room.livechat ||
      !!room.prid
    );
  };
  const idsByRoom = new Map<string, string>();
  const sentTo = signal<string[]>([]);
  const sending = signal(false);
  const status = signal("");
  let alive = true;
  useMountDismiss(p.close, 20);
  cleanup(() => {
    alive = false;
  });

  const targets = computed(() => {
    const q = filter().trim().toLowerCase();
    return p.w.rooms().filter((r) => {
      if (
        limited() ||
        r.livechat ||
        sentTo().includes(r.id) ||
        r.encrypted ||
        !canPostInRoom(p.w.me, r, p.w.permissions())
      ) {
        return false;
      }
      return !q || r.name.toLowerCase().includes(q);
    });
  });

  function toggle(id: string) {
    chosen.update((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  }

  async function submit() {
    const ids = chosen();
    if (
      !ids.length ||
      sending() ||
      limited() ||
      !selected().length ||
      selected().length !== messages().size
    ) {
      return;
    }
    sending.set(true);
    status.set("");
    try {
      const sent = await p.w.forwardMessages(selected(), ids, idsByRoom, () => alive);
      if (!alive) {
        return;
      }
      if (sent.length === ids.length) {
        p.close();
      } else {
        sentTo.update((list) => [...list, ...sent]);
        chosen.set(ids.filter((id) => !sent.includes(id)));
        status.set(
          t("forward.partial", { sent: sent.length, failed: ids.length - sent.length }),
        );
      }
    } catch (e) {
      if (alive) {
        status.set(noticeText(reason(e)));
      }
    } finally {
      if (alive) {
        sending.set(false);
      }
    }
  }

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122060");

  return (
    <Dialog
      testID="forward-dialog"
      animation="none"
      accessibilityLabel={t("forward.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(440, windowSize().width - 36),
        height: Math.min(500, windowSize().height - 40),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
        ...dlg.style,
      }}
    >
      <View
        style={{
          height: 50,
          paddingLeft: 16,
          paddingRight: 10,
          flexDirection: "row",
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t("forward.title")}
        </Text>
        <Tool id="forward-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>
      <View style={{ flex: 1, minHeight: 0, padding: 14, gap: 10 }}>
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            borderLeftWidth: 3,
            borderLeftColor: c().accent,
            backgroundColor: c().panel,
          }}
        >
          <Text style={{ fontSize: 13, color: c().text, numberOfLines: 2 }}>
            {selected().length === 1
              ? selected()[0].text || selected()[0].attachment || ""
              : t("forward.preview", {
                  count: selected().length,
                  room: p.w.room()?.name || "",
                })}
          </Text>
        </View>
        <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
          <Action
            id="forward-choose"
            primary={selecting()}
            disabled={sending() || !!sentTo().length}
            label={t(selecting() ? "security.confirm" : "forward.choose")}
            action={() => selecting.set(!selecting())}
          />
          <Action
            id="forward-quote"
            disabled={!selected().length || sending() || !p.w.canPost() || p.w.sending()}
            label={t("forward.quote")}
            action={() => {
              p.w.quoteBatch(selected());
              p.close();
            }}
          />
        </View>
        <If when={selecting()}>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 4 }}>
            <Each of={items()} key={(m) => m.id}>
              {(item) => (
                <View
                  role="checkbox"
                  accessibilityState={{ checked: messages().has(item().id) }}
                  testID={"forward-message-" + item().id}
                  style={{
                    padding: 8,
                    borderRadius: 6,
                    cursor: "pointer",
                    backgroundColor: messages().has(item().id) ? c().tint : c().panel,
                  }}
                  onPress={() => {
                    if (sending()) {
                      return;
                    }
                    const set = new Set(messages());
                    if (!set.delete(item().id)) {
                      set.add(item().id);
                    }
                    messages.set(set);
                    idsByRoom.clear();
                  }}
                >
                  <Text style={{ color: c().text, fontSize: 13, numberOfLines: 2 }}>
                    {messages().has(item().id) ? "✓ " : ""}
                    {item().author} · {item().text || item().attachment}
                  </Text>
                </View>
              )}
            </Each>
          </Scroll>
        </If>
        <If when={!selecting() && limited()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("forward.restricted")}</Text>
        </If>
        <If when={!selecting() && !limited()}>
          <Input
            testID="forward-filter"
            value={filter()}
            onChange={(e) => filter.set(e.value)}
            placeholder={t("forward.filter")}
            accessibilityLabel={t("forward.filter")}
            style={{
              height: 36,
              borderWidth: 1,
              borderColor: c().line,
              borderRadius: 7,
              paddingHorizontal: 10,
              fontSize: 13,
              color: c().ink,
              placeholderColor: c().muted,
            }}
          />
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 4 }}>
            <Each of={targets()} key={(r) => r.id}>
              {(r) => {
                const selected = () => chosen().includes(r().id);
                return (
                  <View
                    role="checkbox"
                    testID={"forward-room-" + r().id}
                    accessibilityState={{ checked: selected() }}
                    onPress={() => toggle(r().id)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 7,
                      cursor: "pointer",
                      backgroundColor: selected() ? c().tint : "transparent",
                    }}
                    hoverStyle={{ backgroundColor: selected() ? c().tint : c().hover }}
                  >
                    <View
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: 4,
                        borderWidth: 1,
                        borderColor: selected() ? c().solid : c().line,
                        backgroundColor: selected() ? c().solid : c().paper,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <If when={selected()}>
                        <Icon name="check" size={12} color="#fff" />
                      </If>
                    </View>
                    <Text style={{ flex: 1, fontSize: 14, color: c().ink, numberOfLines: 1 }}>
                      {r().name}
                    </Text>
                  </View>
                );
              }}
            </Each>
            <If when={targets().length === 0}>
              <Text style={{ fontSize: 13, color: c().muted, padding: 10 }}>
                {t("forward.empty")}
              </Text>
            </If>
          </Scroll>
          <If when={status()}>
            <Text style={{ fontSize: 13, color: c().accent }}>{status()}</Text>
          </If>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Action label={t("message.cancel")} action={p.close} />
            <Action
              id="forward-submit"
              primary
              disabled={
                chosen().length === 0 ||
                sending() ||
                !selected().length ||
                selected().length !== messages().size
              }
              label={t("forward.send")}
              action={() => void submit()}
            />
          </View>
        </If>
      </View>
    </Dialog>
  );
}
