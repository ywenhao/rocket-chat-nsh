import {
  cleanup,
  computed,
  effect,
  Image,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import { HoverCard, type TextViewCustomNode } from "nsh/base";
import { t } from "nsh/i18n";
import { formatLocalTime, localStamp, noticeText, type Notice } from "./language";
import { useDismiss } from "./overlay";
import { reason, type Message, type UserProfileInfo } from "./protocol";
import { linkStyle, palette as c } from "./theme";
import { customEmojiUrl } from "./reactions";
import { formatSystemMessage } from "./systemMessages";
import {
  Avatar,
  Icon,
  Tip,
  MentionBadge,
  PresenceDot,
  RoleBadge,
  useMainPopup,
  userLocalTime,
} from "./ui";
import type { Workspace } from "./workspace";

export function MessageAuthor(p: {
  id: string;
  name: string;
  username?: string;
  mine?: boolean;
  compact?: boolean;
  openUser?: (username: string) => void;
}) {
  return (
    <View
      role={p.username && p.openUser ? "button" : undefined}
      testID={p.username ? "author-" + p.id : undefined}
      onPress={p.username && p.openUser ? () => p.openUser?.(p.username!) : undefined}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: p.compact ? 4 : 5,
        cursor: p.username && p.openUser ? "pointer" : "default",
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      <Text
        style={{
          fontSize: p.compact ? 14 : 15,
          fontWeight: 700,
          numberOfLines: 1,
          maxWidth: p.compact ? 240 : undefined,
          flexShrink: p.compact ? 1 : undefined,
          color: p.mine ? c().accent : c().ink,
        }}
      >
        {p.name}
      </Text>

      <If when={p.username && p.username !== p.name}>
        <Text
          style={{
            fontSize: 13,
            color: p.compact ? c().text : c().muted,
            numberOfLines: 1,
            flexShrink: p.compact ? 1 : undefined,
          }}
        >
          {"@" + p.username}
        </Text>
      </If>
    </View>
  );
}

export function RemovalNotice(p: {
  w: Workspace;
  message: Message;
  openUser?: (username: string) => void;
  thread?: boolean;
}) {
  const person = () => p.message.removedBy ?? p.message;
  const mine = () => person().uid === p.w.me.id;
  const profile = signal<UserProfileInfo | null>(null);
  const username = () =>
    mine() ? p.w.me.profile.username : person().username || profile()?.username;
  const name = computed(() => {
    if (mine()) {
      return p.w.me.name;
    }

    const { author, username } = person();

    return (
      (author !== username && author) ||
      profile()?.name ||
      (username && p.w.displayNameOf(username)) ||
      username
    );
  });

  // Moderators are usually identified by ID and username only. Reuse the profile cache.
  effect(() => {
    const user = person();
    profile.set(null);

    if (
      !p.message.removedBy ||
      mine() ||
      user.author ||
      p.w.cachedOffline() ||
      p.w.status() === "expired"
    ) {
      return;
    }

    if (user.username && untracked(() => p.w.displayNameOf(user.username!))) {
      return;
    }

    let active = true;

    cleanup(() => {
      active = false;
    });

    const request = user.username
      ? p.w.getUserProfile(user.username)
      : p.w.client.userInfo(user.uid, true);
    void request
      .then((info) => {
        if (active && (!user.uid || user.uid === info.id)) {
          profile.set(info);
        }
      })
      .catch(() => {});
  });

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        minHeight: p.thread ? 24 : 34,
        minWidth: 0,
      }}
    >
      <View
        style={{
          width: p.thread ? 28 : 37,
          flexShrink: 0,
          alignItems: "flex-end",
          marginRight: p.thread ? 4 : 8,
        }}
      >
        <If when={name()} else={<Icon name="info" size={14} color={c().muted} />}>
          {(label) => (
            <View
              role={username() && p.openUser ? "button" : undefined}
              onPress={username() && p.openUser ? () => p.openUser?.(username()!) : undefined}
              style={{ cursor: username() && p.openUser ? "pointer" : "default" }}
            >
              <Avatar
                name={label()}
                src={mine() ? p.w.avatar() : p.w.avatarOf(username())}
                size={18}
                square
                cornerRadius={3}
              />
            </View>
          )}
        </If>
      </View>

      <If when={name()}>
        {(label) => (
          <MessageAuthor
            id={p.message.id}
            name={label()}
            username={username()}
            compact
            openUser={p.openUser}
          />
        )}
      </If>

      <Text
        style={{
          fontSize: p.thread ? 13 : 14,
          color: c().text,
          numberOfLines: 1,
          flexShrink: 0,
        }}
      >
        {name() ? formatSystemMessage(p.message) : t("system.deleted")}
      </Text>

      <If when={p.message.time}>
        <Text
          testID={"message-time-" + p.message.id}
          style={{ fontSize: 12, color: c().muted, flexShrink: 0 }}
          tooltip={<Tip text={localStamp(p.message.time)} />}
        >
          {formatLocalTime(p.message.time)}
        </Text>
      </If>
    </View>
  );
}

const detailRow = {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  minHeight: 20,
} as const;

function MentionProfile(p: {
  w: Workspace;
  username: string;
  displayName?: string;
  openProfile?: (username: string) => void;
  close: () => void;
}) {
  const cached = p.w.cachedUserProfile(p.username);
  const info = signal<UserProfileInfo | null>(cached);
  const error = signal<Notice | null>(null);
  const startingDm = signal(false);
  const username = () => info()?.username ?? p.username;
  const name = () => info()?.name ?? p.displayName ?? p.username;
  const presence = () => p.w.peerPresenceByUsername(username()) ?? info();
  const roles = () => p.w.roomRolesOf(info()?.id ?? "");
  const isSelf = () => username().toLowerCase() === p.w.me.profile.username.toLowerCase();
  let alive = true;

  cleanup(() => {
    alive = false;
  });

  if (!cached) {
    void p.w.getUserProfile(p.username).then(
      (profile) => {
        if (alive) {
          info.set(profile);
        }
      },

      (e: unknown) => {
        if (alive) {
          error.set(reason(e));
        }
      },
    );
  }

  async function startDm() {
    if (startingDm()) {
      return;
    }

    startingDm.set(true);

    try {
      await p.w.openDirectWith(username());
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

  return (
    <View
      testID="mention-user-card"
      accessibilityLabel={t("userCard.title")}
      style={{ padding: 16, gap: 12 }}
    >
      <View style={{ ...detailRow, minHeight: 36, gap: 8 }}>
        <Avatar name={name()} src={p.w.avatarOf(username())} size={36} square />

        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <If when={presence()}>{(state) => <PresenceDot status={state().status} />}</If>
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
              {name()}
            </Text>
          </View>

          <If when={presence()}>
            {(state) => (
              <Text style={{ fontSize: 13, color: c().muted, numberOfLines: 1 }}>
                {state().statusText || t(`presence.${state().status}`)}
              </Text>
            )}
          </If>
        </View>
      </View>

      <View style={{ gap: 4 }}>
        <View style={detailRow}>
          <Icon name="at" size={15} />
          <Text
            style={{ flex: 1, minWidth: 0, fontSize: 13, color: c().text, numberOfLines: 1 }}
          >
            {username()}
          </Text>
        </View>

        <If when={roles().length > 0}>
          <View style={detailRow}>
            <Icon name="shield" size={15} />
            <RoleBadge label={roles().join(", ")} roles={roles()} />
          </View>
        </If>

        <If when={info()?.utcOffset !== undefined}>
          <View style={detailRow}>
            <Icon name="clock" size={15} />
            <Text testID="mention-user-localtime" style={{ fontSize: 13, color: c().text }}>
              {userLocalTime(info()!.utcOffset!)}
            </Text>
          </View>
        </If>

        <If when={p.openProfile}>
          <View
            role="link"
            testID="mention-user-full-profile"
            onPress={() => p.openProfile?.(username())}
            style={{ ...detailRow, alignSelf: "flex-start", cursor: "pointer" }}
          >
            <Icon name="link" size={15} />
            <Text style={{ ...linkStyle(), fontSize: 13 }}>{t("userCard.fullProfile")}</Text>
          </View>
        </If>
      </View>

      <If when={!info() || error()}>
        <Text style={{ fontSize: 12, color: error() ? c().accent : c().muted }}>
          {error() ? noticeText(error()) : t("userCard.loading")}
        </Text>
      </If>

      <If when={info() && !isSelf()}>
        <View
          role="button"
          testID="mention-user-dm"
          disabled={startingDm() || p.w.cachedOffline() || p.w.status() === "expired"}
          onPress={() => void startDm()}
          style={{
            ...detailRow,
            height: 29,
            justifyContent: "center",
            borderRadius: 5,
            backgroundColor: c().roleBg,
            cursor: "pointer",
          }}
          hoverStyle={{ backgroundColor: c().border }}
          disabledStyle={{ opacity: 0.45 }}
        >
          <Icon name="chat" size={13} />
          <Text style={{ fontSize: 12, fontWeight: 600, color: c().text }}>
            {t("userCard.message")}
          </Text>
        </View>
      </If>
    </View>
  );
}

export function MessageInline(p: {
  node: TextViewCustomNode;
  mentions?: Message["mentions"];
  w: Workspace;
  openUser?: (username: string) => void;
}) {
  if (p.node.name === "emoji") {
    void p.w.loadCustomEmojis();
    const failed = signal("");
    const url = () => customEmojiUrl(p.w.client.base, p.node.text ?? "", p.w.customEmojis());

    return (
      <If
        when={url() && url() !== failed() ? url() : undefined}
        else={<Text style={{ color: c().text }}>{p.node.text ?? ""}</Text>}
      >
        {(src) => (
          <View
            testID={"inline-emoji-" + p.node.attributes?.value}
            tooltip={<Tip text={p.node.text ?? ""} />}
          >
            <Image
              src={src()}
              onError={() => failed.set(src())}
              style={{ width: 19, height: 19, objectFit: "contain" }}
            />
          </View>
        )}
      </If>
    );
  }

  if (p.node.name !== "mention") {
    return <Text style={{ color: c().text }}>{p.node.text ?? ""}</Text>;
  }

  const kind = p.node.attributes?.kind === "channel" ? "channel" : "user";
  const value = p.node.attributes?.value ?? "";

  if (kind === "channel" || !value || value === "all" || value === "here") {
    function openChannel() {
      const slug = value.toLowerCase();
      const target = p.w
        .rooms()
        .find((room) => room.slug?.toLowerCase() === slug || room.name.toLowerCase() === slug);
      if (target) {
        p.w.select(target.id);
      }
    }

    return (
      <MentionBadge
        kind={kind}
        value={value}
        selfUsername={p.w.me.profile.username}
        onPress={kind === "channel" ? openChannel : undefined}
      />
    );
  }

  const mention = computed(() =>
    p.mentions?.find(({ username }) => username.replace(/^@/, "") === value),
  );

  const username = computed(() => mention()?.username ?? value);

  const displayName = computed(() => {
    if (username() === p.w.me.profile.username) {
      return p.w.me.name;
    }

    return mention()?.name || p.w.displayNameOf(username());
  });

  const open = signal(false);
  const close = () => open.set(false);
  useMainPopup(open, close);

  useDismiss(open, close, 18);

  function openProfile(username: string) {
    close();
    p.openUser?.(username);
  }

  return (
    <If
      when={mention()?.teamId}
      else={
        <HoverCard
          open={open()}
          onOpenChange={(event) => open.set(event.open)}
          openDelay={350}
          placement="top"
          align="start"
          offset={5}
          margin={8}
          popupStyle={{
            width: Math.min(400, windowSize().width - 16),
            backgroundColor: c().paper,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: c().border,
            boxShadow: "0 4px 16px #11182724",
          }}
          trigger={
            <MentionBadge
              kind="user"
              value={value}
              displayName={displayName()}
              selfUsername={p.w.me.profile.username}
              showTooltip={false}
              onPress={p.openUser ? () => openProfile(username()) : undefined}
            />
          }
        >
          <MentionProfile
            w={p.w}
            username={username()}
            displayName={displayName()}
            openProfile={p.openUser ? openProfile : undefined}
            close={close}
          />
        </HoverCard>
      }
    >
      {(teamId) => (
        <MentionBadge
          kind="user"
          value={value}
          selfUsername={p.w.me.profile.username}
          onPress={() => {
            const team = p.w.rooms().find((r) => r.teamMain && r.teamId === teamId());
            if (team) {
              p.w.select(team.id);
            }
          }}
        />
      )}
    </If>
  );
}
