import config from "../nsh.json";
import type { AppUpdater } from "./appUpdater";
import { formatLocalTime } from "./language";
import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  openUrl,
  signal,
  Scroll,
  Text,
  View,
  windowSize,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import { Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  sidebarGroupFavorites,
  sidebarGroupTypes,
  sidebarGroupUnread,
  sidebarHideAvatars,
  sidebarSortBy,
  sidebarViewMode,
} from "./desktop";
import {
  animateLayout,
  cardEnterMotion,
  colorTransition,
  pressTransition,
  springTransform,
} from "./motion";
import type { RoomDialogTab } from "./Rooms";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, PresenceDot, Tip, type Glyph } from "./ui";
import { SidebarUpdateButton } from "./UpdateDialog";
import { APP_RELEASES_URL } from "./updater";
import {
  type Room,
  type SpotlightResult,
  quoteLink,
  roomBadge,
  combineBadges,
  hasRoomUnread,
} from "./protocol";
import type { SidebarGroup } from "./sessions";
import { managed, preferenceSource, type PreferenceKey } from "./preferences";
import { unreadLabel } from "./tray";
import type { Workspace } from "./workspace";
import { roomIcon } from "./TabStrip";

export function Badge(p: { count: number | "dot"; tone?: "danger" | "warning" | "muted" }) {
  const bg = () =>
    p.tone === "warning"
      ? "#f38c39"
      : p.tone === "muted"
        ? "rgba(255,255,255,0.22)"
        : "#d52958";
  return (
    <View
      accessibilityLabel={unreadLabel(p.count)}
      style={{
        backgroundColor: bg(),
        borderRadius: 10,
        minWidth: p.count === "dot" ? 9 : 19,
        height: p.count === "dot" ? 9 : 18,
        paddingHorizontal: p.count === "dot" ? 0 : 5,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <Text style={{ color: "#fff", fontWeight: 600, fontSize: 11 }}>
        {p.count === "dot" ? "" : p.count > 99 ? "99+" : p.count}
      </Text>
    </View>
  );
}

export function RailPopupButton(p: {
  id: string;
  label: string;
  icon: Glyph;
  active: boolean;
}) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ expanded: p.active }}
      tooltip={<Tip text={p.label} placement="bottom" />}
      style={{
        width: 32,
        height: 32,
        flexShrink: 0,
        borderRadius: 7,
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        backgroundColor: p.active ? c().railActive : "transparent",
        ...pressTransition(),
      }}
      hoverStyle={{ backgroundColor: c().railHover }}
      activeStyle={{ opacity: 0.78, scale: 0.94 }}
    >
      <Icon name={p.icon} color={p.active ? "#ffffff" : c().railText} />
    </View>
  );
}

export function MenuSectionHeading(p: { label: string }) {
  return (
    <Text
      style={{
        fontSize: 11,
        fontWeight: 700,
        color: c().muted,
        paddingHorizontal: 10,
        paddingTop: 6,
        paddingBottom: 3,
      }}
    >
      {p.label}
    </Text>
  );
}

export function SidebarMenuRow(p: {
  setting?: PreferenceKey;
  id: string;
  label: string;
  icon?: Glyph;
  checked?: boolean;
  radio?: boolean;
  action: () => void;
}) {
  return (
    <View
      testID={p.id}
      role={p.radio ? "radio" : p.checked !== undefined ? "checkbox" : "button"}
      disabled={p.setting && managed(p.setting)}
      disabledStyle={{ opacity: 0.6 }}
      tooltip={p.setting ? <Tip text={t(preferenceSource(p.setting))} /> : undefined}
      accessibilityLabel={p.label}
      accessibilityState={p.checked !== undefined ? { checked: p.checked } : undefined}
      onPress={p.action}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        height: 33,
        paddingHorizontal: 10,
        borderRadius: 6,
        cursor: "pointer",
        ...colorTransition(100),
      }}
      hoverStyle={{ backgroundColor: c().hover }}
    >
      <If when={p.icon}>{(name) => <Icon name={name()} size={16} color={c().text} />}</If>
      <Text style={{ fontSize: 13, color: c().ink, flex: 1 }}>{p.label}</Text>

      <If when={p.checked !== undefined}>
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: p.radio ? 8 : 4,
            borderWidth: 1.5,
            borderColor: p.checked ? c().accent : c().line,
            backgroundColor: p.checked ? c().accent : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <If when={p.checked}>
            <If when={p.radio} else={<Icon name="check" size={11} color="#ffffff" />}>
              <View
                style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#ffffff" }}
              />
            </If>
          </If>
        </View>
      </If>
    </View>
  );
}

const typedSections = ["teams", "channels", "direct"] as const;

type SidebarSection =
  | "unread"
  | "favorites"
  | "teams"
  | "channels"
  | "direct"
  | "conversations";

interface SidebarBlock {
  section: SidebarSection | `custom/${string}`;
  rooms: Room[];
  group?: SidebarGroup;
}

const nameCollator = new Intl.Collator();
let lastSidebarGroupArgs:
  | {
      rooms: Room[];
      custom: SidebarGroup[];
      searching: boolean;
      sortBy: string;
      groupUnread: boolean;
      groupFavorites: boolean;
      groupTypes: boolean;
      result: SidebarBlock[];
    }
  | undefined;

export function groupSidebarRooms(
  rooms: Room[],
  custom: SidebarGroup[] = [],
  searching = false,
): SidebarBlock[] {
  const sortBy = sidebarSortBy();
  const groupUnread = sidebarGroupUnread();
  const groupFavorites = sidebarGroupFavorites();
  const groupTypes = sidebarGroupTypes();

  if (
    lastSidebarGroupArgs &&
    lastSidebarGroupArgs.rooms === rooms &&
    lastSidebarGroupArgs.custom === custom &&
    lastSidebarGroupArgs.searching === searching &&
    lastSidebarGroupArgs.sortBy === sortBy &&
    lastSidebarGroupArgs.groupUnread === groupUnread &&
    lastSidebarGroupArgs.groupFavorites === groupFavorites &&
    lastSidebarGroupArgs.groupTypes === groupTypes
  ) {
    return lastSidebarGroupArgs.result;
  }

  const list = [...rooms];

  if (sortBy === "alphabetical") {
    list.sort((a, b) => nameCollator.compare(a.name, b.name));
  } else {
    list.sort((a, b) => (b.lastMessageTime ?? 0) - (a.lastMessageTime ?? 0));
  }

  const out: SidebarBlock[] = [];
  const customOwner = new Map<string, number>();
  const customBuckets: Room[][] = custom.map(() => []);

  for (let i = 0; i < custom.length; i++) {
    const ids = custom[i].roomIds;
    for (let j = 0; j < ids.length; j++) {
      if (!customOwner.has(ids[j])) {
        customOwner.set(ids[j], i);
      }
    }
  }

  const unread: Room[] = [];
  const favs: Room[] = [];
  const remaining: Room[] = [];
  const byType: Record<(typeof typedSections)[number], Room[]> = {
    teams: [],
    channels: [],
    direct: [],
  };

  for (let i = 0; i < list.length; i++) {
    const room = list[i];
    const owner = customOwner.get(room.id);

    if (owner !== undefined) {
      customBuckets[owner].push(room);
      continue;
    }

    if (groupUnread && isSidebarRoomUnread(room)) {
      unread.push(room);
      continue;
    }

    if (groupFavorites && room.favorite) {
      favs.push(room);
      continue;
    }

    if (groupTypes) {
      byType[room.section].push(room);
    } else {
      remaining.push(room);
    }
  }

  for (let i = 0; i < custom.length; i++) {
    const matching = customBuckets[i];
    if (!searching || matching.length) {
      out.push({ section: `custom/${custom[i].id}`, rooms: matching, group: custom[i] });
    }
  }

  if (unread.length) {
    out.push({ section: "unread", rooms: unread });
  }

  if (favs.length) {
    out.push({ section: "favorites", rooms: favs });
  }

  if (groupTypes) {
    for (const section of typedSections) {
      const subset = byType[section];
      if (subset.length) {
        out.push({ section, rooms: subset });
      }
    }
  } else if (remaining.length) {
    out.push({ section: "conversations", rooms: remaining });
  }

  lastSidebarGroupArgs = {
    rooms,
    custom,
    searching,
    sortBy,
    groupUnread,
    groupFavorites,
    groupTypes,
    result: out,
  };

  return out;
}

function peerPresenceLabel(
  status: "online" | "away" | "busy" | "offline",
  statusText?: string,
) {
  const base = t(`presence.${status}`);
  return statusText?.trim() ? `${base} · ${statusText.trim()}` : base;
}

function RoomTypeGlyph(p: { workspace: Workspace; room: Room; size?: number; color: string }) {
  const info = computed(() => p.workspace.peerStatusOf(p.room), {
    equals: (a, b) => a.status === b.status && a.statusText === b.statusText,
  });

  return (
    <If
      when={p.room.section === "direct" && !!p.room.username}
      else={<Icon name={roomIcon(p.room)} color={p.color} size={p.size ?? 15} />}
    >
      <PresenceDot
        status={info().status}
        label={peerPresenceLabel(info().status, info().statusText)}
      />
    </If>
  );
}

export function HomeView(p: {
  workspace: Workspace;
  rooms: Room[];
  choose: (id: string) => void;
  close: () => void;
  openDirectory: () => void;
  createRoom: (tab?: RoomDialogTab) => void;
}) {
  const unreadRooms = computed(() => p.rooms.filter(isSidebarRoomUnread));
  const recentRooms = computed(() =>
    [...p.rooms]
      .sort((a, b) => (b.lastMessageTime ?? 0) - (a.lastMessageTime ?? 0))
      .slice(0, 8),
  );

  return (
    <Scroll
      testID="home-view"
      style={{ flex: 1, backgroundColor: c().paper }}
      contentStyle={{ padding: 28, gap: 20 }}
    >
      <View style={{ maxWidth: 760, width: "100%", alignSelf: "center", gap: 20 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <View style={{ gap: 4, flex: 1, minWidth: 220 }}>
            <Text style={{ fontSize: 22, fontWeight: 700, color: c().ink }}>
              {t("home.welcome", { workspace: p.workspace.siteName() || p.workspace.name })}
            </Text>

            <Text style={{ fontSize: 13, color: c().muted }}>{t("home.subtitle")}</Text>
          </View>

          <If when={p.workspace.room()}>
            <Action id="home-back-chat" label={t("home.backToChat")} action={p.close} />
          </If>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          <View
            style={{
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: c().border,
              backgroundColor: c().panel,
              gap: 2,
            }}
          >
            <Text style={{ fontSize: 12, color: c().muted }}>{p.workspace.client.base}</Text>
            <Text style={{ fontSize: 14, fontWeight: 600, color: c().ink }}>
              {t("home.totalRooms", { count: p.rooms.length })} ·{" "}
              {t("home.unreadRooms", { count: unreadRooms().length })}
            </Text>
          </View>
        </View>

        <View style={{ gap: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>
            {t("home.quickActions")}
          </Text>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Action
              id="home-directory"
              primary
              label={t("directory.title")}
              action={p.openDirectory}
            />

            <Action
              id="home-new-dm"
              label={t("createNew.direct")}
              action={() => p.createRoom("dm")}
            />

            <Action
              id="home-new-channel"
              label={t("createNew.channel")}
              action={() => p.createRoom("create")}
            />

            <Action
              id="home-new-team"
              label={t("createNew.team")}
              action={() => p.createRoom("team")}
            />
          </View>
        </View>

        <If when={recentRooms().length > 0}>
          <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>
              {t("home.recentRooms")}
            </Text>

            <View style={{ gap: 6 }}>
              <Each of={recentRooms()} key={(r) => r.id}>
                {(room) => (
                  <View
                    testID={"home-room-" + room().id}
                    role="button"
                    onPress={() => p.choose(room().id)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderRadius: 9,
                      borderWidth: 1,
                      borderColor: c().border,
                      backgroundColor: c().panel,
                      cursor: "pointer",
                      ...colorTransition(120),
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <Avatar
                      name={room().name}
                      src={p.workspace.roomAvatarOf(room())}
                      size={30}
                      square
                    />

                    <RoomTypeGlyph
                      workspace={p.workspace}
                      room={room()}
                      size={15}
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
                        {room().name}
                      </Text>

                      <If when={room().lastMessageText || room().topic}>
                        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                          {room().lastMessageText || room().topic}
                        </Text>
                      </If>
                    </View>

                    <If when={isSidebarRoomUnread(room())}>
                      <Badge count={roomBadge(room())} />
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      </View>
    </Scroll>
  );
}

export interface SidebarUnreadTarget {
  roomId: string;
  top: number;
  height: number;
  mention: boolean;
}

export interface SidebarOffscreenUnreads {
  previous: SidebarUnreadTarget | null;
  next: SidebarUnreadTarget | null;
}

export function hasSidebarRoomMention(room: Room): boolean {
  if (room.hideMentionStatus || room.hideUnreadStatus || room.muted) {
    return false;
  }

  return !!(room.userMentions || room.groupMentions || room.mentionedThreads?.length);
}

export function isSidebarRoomUnread(room: Room): boolean {
  return !!roomBadge(room);
}

export function findSidebarOffscreenUnreads(
  items: readonly { room: Room; top: number; height: number }[],
  scrollY: number,
  viewportHeight: number,
): SidebarOffscreenUnreads {
  if (viewportHeight <= 0 || !items.length) {
    return { previous: null, next: null };
  }

  const viewTop = Math.max(0, scrollY);
  const viewBottom = viewTop + viewportHeight;
  let prevMention: SidebarUnreadTarget | null = null;
  let prevUnread: SidebarUnreadTarget | null = null;
  let nextMention: SidebarUnreadTarget | null = null;
  let nextUnread: SidebarUnreadTarget | null = null;

  for (const item of items) {
    const mention = hasSidebarRoomMention(item.room);
    const unread = isSidebarRoomUnread(item.room);
    if (!unread && !mention) {
      continue;
    }

    const bottom = item.top + item.height;

    if (bottom <= viewTop + 2) {
      if (mention) {
        prevMention = {
          roomId: item.room.id,
          top: item.top,
          height: item.height,
          mention: true,
        };
      }

      if (unread) {
        prevUnread = {
          roomId: item.room.id,
          top: item.top,
          height: item.height,
          mention: false,
        };
      }
    } else if (item.top >= viewBottom - 2) {
      if (mention && !nextMention) {
        nextMention = {
          roomId: item.room.id,
          top: item.top,
          height: item.height,
          mention: true,
        };
      }

      if (unread && !nextUnread) {
        nextUnread = {
          roomId: item.room.id,
          top: item.top,
          height: item.height,
          mention: false,
        };
      }
    }
  }

  return {
    previous: prevMention ?? prevUnread,
    next: nextMention ?? nextUnread,
  };
}

function MoreUnreadsBubble(p: {
  direction: "up" | "down";
  mention: boolean;
  onPress: () => void;
}) {
  const isUp = () => p.direction === "up";
  const label = () => (p.mention ? t("nav.unreadMentions") : t("nav.moreUnreads"));
  const a11y = () =>
    p.mention
      ? isUp()
        ? t("nav.unreadMentionsAbove")
        : t("nav.unreadMentionsBelow")
      : isUp()
        ? t("nav.moreUnreadsAbove")
        : t("nav.moreUnreadsBelow");
  const enter = cardEnterMotion();

  return (
    <View
      style={{
        pointerEvents: "box-none",
        position: "absolute",
        left: 0,
        right: 0,
        ...(p.direction === "up" ? { top: 8 } : { bottom: 8 }),
        alignItems: "center",
      }}
    >
      <View
        role="button"
        testID={p.direction === "up" ? "sidebar-unreads-above" : "sidebar-unreads-below"}
        accessibilityLabel={a11y()}
        onPress={p.onPress}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          height: 28,
          paddingHorizontal: 12,
          borderRadius: 14,
          backgroundColor: "#156ff5",
          boxShadow: "0 2px 10px #0000004d",
          cursor: "pointer",
          ...pressTransition(),
          ...enter.style,
        }}
        hoverStyle={{ backgroundColor: "#10529e" }}
        activeStyle={{ scale: 0.96 }}
      >
        <Icon name={isUp() ? "arrowUp" : "arrowDown"} size={13} color="#ffffff" />
        <Text style={{ fontSize: 12, fontWeight: 600, color: "#ffffff" }}>{label()}</Text>
      </View>
    </View>
  );
}

export function Sidebar(p: {
  workspace: Workspace;
  rooms: Room[];
  query: string;
  spotlight?: SpotlightResult;
  highlightedKey?: string;
  openSpotlightUser?: (username: string) => void;
  openSpotlightRoom?: (roomId: string) => void;
  choose: (id: string) => void;
  updater: AppUpdater;
}) {
  const folded = signal<string[]>([]);
  const versionHovered = signal(false);
  const groups = computed(() =>
    groupSidebarRooms(p.rooms, p.workspace.groups(), !!p.query.trim()),
  );

  let listRef: ScrollRef | undefined;
  const scrollY = signal(0);
  const viewportHeight = signal(0);
  const contentHeight = signal(0);
  const layoutTick = signal(0);
  const groupOffsets = new Map<string, number>();
  const roomFrames = new Map<string, { y: number; h: number }>();
  let layoutAlive = true;
  let layoutQueued = false;

  cleanup(() => {
    layoutAlive = false;
  });

  function bumpLayout() {
    if (layoutQueued) {
      return;
    }

    layoutQueued = true;
    queueMicrotask(() => {
      layoutQueued = false;
      if (layoutAlive) {
        layoutTick.update((n) => n + 1);
      }
    });
  }

  let lastLayoutKey = "";
  let lastResetKey = "";

  effect(() => {
    const resetKey = `${p.workspace.key}\0${p.query}`;

    if (resetKey !== lastResetKey) {
      if (lastResetKey) {
        scrollY.set(0);
        listRef?.scrollTo({ y: 0, animated: false });
      }

      lastResetKey = resetKey;
    }

    const key = `${resetKey}\0${sidebarViewMode()}`;
    if (key === lastLayoutKey) {
      return;
    }

    lastLayoutKey = key;
    groupOffsets.clear();
    roomFrames.clear();
    bumpLayout();
  });

  const laidOutRooms = computed(() => {
    if (layoutTick() < 0) {
      return { items: [], unreadItems: [], totalHeight: 0 };
    }

    const rowHeight =
      sidebarViewMode() === "extended" ? 52 : sidebarViewMode() === "condensed" ? 30 : 39;
    const headerHeight = 31;
    let cursor = 6;
    const items: { room: Room; top: number; height: number }[] = [];
    const unreadItems: { room: Room; top: number; height: number }[] = [];

    for (const group of groups()) {
      const closed = !p.query && folded().includes(group.section);
      const groupTop = groupOffsets.get(group.section) ?? cursor;
      let relCursor = headerHeight;

      if (!closed) {
        for (const room of group.rooms) {
          const frame = roomFrames.get(room.id);
          const top = groupTop + (frame ? frame.y : relCursor);
          const height = frame ? frame.h : rowHeight;
          const entry = { room, top, height };
          items.push(entry);
          if (isSidebarRoomUnread(room) || hasSidebarRoomMention(room)) {
            unreadItems.push(entry);
          }

          relCursor = frame ? frame.y + frame.h : relCursor + height;
        }
      }

      cursor = groupTop + relCursor;
    }

    return { items, unreadItems, totalHeight: cursor + 12 };
  });

  const sameTarget = (a: SidebarUnreadTarget | null, b: SidebarUnreadTarget | null) =>
    a === b ||
    (!!a &&
      !!b &&
      a.roomId === b.roomId &&
      a.mention === b.mention &&
      a.top === b.top &&
      a.height === b.height);

  const offscreenUnreads = computed(
    () => {
      const laid = laidOutRooms();
      if (!laid.unreadItems.length) {
        return { previous: null, next: null };
      }

      const vh = viewportHeight();
      const maxScroll = Math.max(0, Math.max(contentHeight(), laid.totalHeight) - vh);
      const effectiveY = Math.min(scrollY(), maxScroll);
      return findSidebarOffscreenUnreads(laid.unreadItems, effectiveY, vh);
    },

    {
      equals: (a, b) => sameTarget(a.previous, b.previous) && sameTarget(a.next, b.next),
    },
  );

  function scrollToUnread(target: SidebarUnreadTarget) {
    const vh = viewportHeight();
    if (!listRef || vh <= 0) {
      return;
    }

    const desired = Math.max(0, Math.round(target.top - Math.max(0, (vh - target.height) / 2)));
    const total = Math.max(contentHeight(), laidOutRooms().totalHeight);
    const maxY = Math.max(0, Math.round(total - vh));
    const nextY = maxY > 0 ? Math.min(desired, maxY) : desired;
    listRef.scrollTo({ y: nextY, animated: true });
  }

  function openRoomMenu(r: Room, position?: { x: number; y: number }) {
    const roomUrl = quoteLink(p.workspace.client.base, r, "").replace(/\?msg=$/, "");
    const hasUnread = hasRoomUnread(r);
    void Menu.popup(
      [
        {
          label: r.favorite ? t("room.unfavorite") : t("room.favorite"),
          onSelect: () => void p.workspace.favorite(r.id),
        },

        hasUnread
          ? { label: t("room.markRead"), onSelect: () => void p.workspace.markRoomRead(r) }
          : {
              label: t("message.markUnread"),
              onSelect: () => void p.workspace.markRoomUnread(r),
            },
        {
          label: r.muted ? t("room.unmute") : t("room.mute"),
          onSelect: () => void p.workspace.toggleRoomMute(r),
        },

        {
          label: t("room.copyLink"),
          onSelect: () => void Clipboard.writeText(roomUrl),
        },

        { type: "separator" },
        ...p.workspace.groups().map((group) => ({
          label: t("sidebar.move") + " · " + group.name,
          checked: group.roomIds.includes(r.id),
          onSelect: () => p.workspace.assignGroup(r.id, group.id),
        })),

        p.workspace.groups().some((group) => group.roomIds.includes(r.id)) && {
          label: t("sidebar.ungroup"),
          onSelect: () => p.workspace.assignGroup(r.id),
        },

        { label: t("rooms.hide"), onSelect: () => void p.workspace.hideRoom(r) },
        {
          label: r.section === "direct" ? t("rooms.closeDm") : t("rooms.leave"),
          destructive: true,
          onSelect: () => void p.workspace.leaveRoom(r),
        },
      ],

      position,
    ).catch(() => {});
  }

  const spotlightUsers = () => p.spotlight?.users ?? [];
  const spotlightRooms = () => p.spotlight?.rooms ?? [];
  const hasSpotlight = () =>
    !!p.query.trim() && (spotlightUsers().length > 0 || spotlightRooms().length > 0);
  return (
    <View
      testID="sidebar"
      style={{ width: windowSize().width > 1000 ? 280 : 224, backgroundColor: c().rail }}
    >
      <View style={{ flex: 1, position: "relative" }}>
        <Scroll
          ref={(node) => (listRef = node)}
          testID="sidebar-list"
          scrollbar={c().railScrollbar}
          smoothWheel
          scrollEventThrottle={50}
          style={{ flex: 1 }}
          contentStyle={{ paddingTop: 6, paddingBottom: 12 }}
          onLayout={(e) => {
            if (
              e.bounds.size.height > 0 &&
              Math.abs(viewportHeight() - e.bounds.size.height) > 0.5
            ) {
              viewportHeight.set(e.bounds.size.height);
            }
          }}
          onScroll={(e) => {
            batch(() => {
              scrollY.set(Math.max(0, e.offset.y));
              if (e.size.height > 0 && Math.abs(viewportHeight() - e.size.height) > 0.5) {
                viewportHeight.set(e.size.height);
              }

              if (
                e.contentSize.height > 0 &&
                Math.abs(contentHeight() - e.contentSize.height) > 0.5
              ) {
                contentHeight.set(e.contentSize.height);
              }
            });
          }}
        >
          <Each of={groups()} key={(g) => g.section}>
            {(group) => {
              const closed = () => !p.query && folded().includes(group().section);
              const collapsedUnread = () => combineBadges(group().rooms.map(roomBadge));
              const collapsedMention = () =>
                group().rooms.some((r) => hasSidebarRoomMention(r));
              let groupRef: ViewRef | undefined;

              function toggle() {
                const name = group().section;
                animateLayout(groupRef);
                folded.update((list) =>
                  list.includes(name) ? list.filter((s) => s !== name) : [...list, name],
                );
              }

              return (
                <View
                  ref={(node) => (groupRef = node)}
                  onLayout={(e) => {
                    const key = group().section;
                    const prev = groupOffsets.get(key);

                    if (prev === undefined || Math.abs(prev - e.bounds.origin.y) > 0.5) {
                      groupOffsets.set(key, e.bounds.origin.y);
                      bumpLayout();
                    }
                  }}
                >
                  <View
                    role="button"
                    testID={group().group ? "sidebar-group-" + group().group!.name : undefined}
                    canDrop={(value) =>
                      !!group().group &&
                      typeof value === "object" &&
                      !!value &&
                      "workspaceKey" in value &&
                      value.workspaceKey === p.workspace.key &&
                      ("roomId" in value || "groupId" in value)
                    }
                    onDrop={({ value }) => {
                      if (
                        !group().group ||
                        !value ||
                        typeof value !== "object" ||
                        !("workspaceKey" in value) ||
                        value.workspaceKey !== p.workspace.key
                      ) {
                        return;
                      }

                      if ("roomId" in value && typeof value.roomId === "string") {
                        p.workspace.assignGroup(value.roomId, group().group!.id);
                      }

                      if ("groupId" in value && typeof value.groupId === "string") {
                        p.workspace.moveGroup(value.groupId, group().group!.id);
                      }
                    }}
                    dragValue={
                      group().group
                        ? { groupId: group().group!.id, workspaceKey: p.workspace.key }
                        : undefined
                    }
                    accessibilityState={{ expanded: !closed() }}
                    onPress={toggle}
                    style={{
                      height: 31,
                      paddingHorizontal: 16,
                      gap: 7,
                      flexDirection: "row",
                      alignItems: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: c().railMuted,
                        flexShrink: 1,
                        numberOfLines: 1,
                      }}
                    >
                      {group().group?.name ?? t(`section.${group().section as SidebarSection}`)}
                    </Text>

                    <View style={{ rotate: closed() ? "0deg" : "90deg", ...springTransform() }}>
                      <Icon name="right" size={14} color={c().railMuted} />
                    </View>

                    <View style={{ flex: 1 }} />

                    <If when={closed() && !!collapsedUnread()}>
                      <Badge
                        count={collapsedUnread()}
                        tone={collapsedMention() ? "danger" : "muted"}
                      />
                    </If>
                  </View>

                  <If when={!closed()}>
                    <Each of={group().rooms} key={(r) => r.id}>
                      {(room) => {
                        const active = computed(() => p.workspace.selected() === room().id);
                        const hovered = signal(false);
                        const highlighted = computed(
                          () => !!p.query.trim() && p.highlightedKey === "room:" + room().id,
                        );

                        const hasDraft = computed(() => p.workspace.hasDraft(room().id));
                        const unread = computed(() => isSidebarRoomUnread(room()));
                        const avatarSrc = computed(() => p.workspace.roomAvatarOf(room()));
                        const badgeTone = (): "danger" | "warning" | "muted" =>
                          (room().userMentions ?? 0) > 0
                            ? "danger"
                            : (room().groupMentions ?? 0) > 0
                              ? "warning"
                              : room().muted
                                ? "muted"
                                : "danger";
                        return (
                          <View
                            role="button"
                            onLayout={(e) => {
                              const id = room().id;
                              const prev = roomFrames.get(id);

                              if (
                                !prev ||
                                Math.abs(prev.y - e.bounds.origin.y) > 0.5 ||
                                Math.abs(prev.h - e.bounds.size.height) > 0.5
                              ) {
                                roomFrames.set(id, {
                                  y: e.bounds.origin.y,
                                  h: e.bounds.size.height,
                                });

                                bumpLayout();
                              }
                            }}
                            onPress={() => p.choose(room().id)}
                            onMouseEnter={() => hovered.set(true)}
                            onMouseLeave={() => hovered.set(false)}
                            dragValue={
                              p.workspace.groups().length
                                ? { roomId: room().id, workspaceKey: p.workspace.key }
                                : undefined
                            }
                            onContextMenu={(e) => openRoomMenu(room(), e.pagePosition)}
                            testID={"room-" + room().id}
                            accessibilityState={{ selected: active() }}
                            style={{
                              flexDirection: "row",
                              minHeight:
                                sidebarViewMode() === "extended"
                                  ? 52
                                  : sidebarViewMode() === "condensed"
                                    ? 30
                                    : 39,
                              paddingVertical: sidebarViewMode() === "extended" ? 6 : 0,
                              alignItems: "center",
                              gap: 7,
                              paddingHorizontal: 12,
                              borderLeftWidth: 3,
                              borderLeftColor: active()
                                ? "#ff5477"
                                : highlighted()
                                  ? "#6ea8fe"
                                  : "transparent",
                              backgroundColor: active()
                                ? c().railActive
                                : highlighted()
                                  ? c().railHover
                                  : "transparent",
                              cursor: "pointer",
                              ...colorTransition(120),
                            }}
                            hoverStyle={{
                              backgroundColor: active() ? c().railActive : c().railHover,
                            }}
                          >
                            <If when={!sidebarHideAvatars()}>
                              <Avatar
                                name={room().name}
                                src={avatarSrc()}
                                size={
                                  sidebarViewMode() === "extended"
                                    ? 32
                                    : sidebarViewMode() === "condensed"
                                      ? 20
                                      : 27
                                }

                                square
                              />
                            </If>

                            <RoomTypeGlyph
                              workspace={p.workspace}
                              room={room()}
                              size={15}
                              color={c().railMuted}
                            />

                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                              <Text
                                style={{
                                  fontSize: sidebarViewMode() === "condensed" ? 13 : 14,
                                  numberOfLines: 1,
                                  color:
                                    active() || unread()
                                      ? "#fff"
                                      : room().muted
                                        ? c().railMuted
                                        : c().railText,
                                  fontWeight: active() || unread() ? 600 : 400,
                                }}
                              >
                                {room().name}
                              </Text>

                              <If
                                when={
                                  sidebarViewMode() === "extended" &&
                                  (room().lastMessageText || room().lastMessageTime)
                                }
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    color: c().railMuted,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {[
                                    room().lastMessageText,
                                    room().lastMessageTime
                                      ? formatLocalTime(room().lastMessageTime!)
                                      : "",
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </Text>
                              </If>
                            </View>

                            <If when={hasDraft()}>
                              <View
                                testID={"room-draft-" + room().id}
                                tooltip={<Tip text={t("nav.draft")} placement="top" />}
                                style={{ alignItems: "center", justifyContent: "center" }}
                              >
                                <Icon name="edit" size={12} color={c().railMuted} />
                              </View>
                            </If>

                            <If when={!!room().muted}>
                              <View
                                testID={"room-muted-" + room().id}
                                tooltip={<Tip text={t("room.muted")} placement="top" />}
                                style={{ alignItems: "center", justifyContent: "center" }}
                              >
                                <Icon name="bellOff" size={13} color={c().railMuted} />
                              </View>
                            </If>

                            <If when={hasSidebarRoomMention(room())}>
                              <View
                                style={{
                                  paddingHorizontal: 5,
                                  height: 17,
                                  borderRadius: 8,
                                  backgroundColor: c().accent,
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                <Text style={{ fontSize: 10, fontWeight: 700, color: "#fff" }}>
                                  @
                                </Text>
                              </View>
                            </If>

                            <If when={isSidebarRoomUnread(room()) && !hovered()}>
                              <Badge count={roomBadge(room())} tone={badgeTone()} />
                            </If>

                            <If when={hovered()}>
                              <View
                                role="button"
                                testID={"room-menu-" + room().id}
                                accessibilityLabel={t("message.more")}
                                tooltip={<Tip text={t("message.more")} placement="top" />}
                                onPress={() => openRoomMenu(room())}
                                style={{
                                  width: 22,
                                  height: 22,
                                  borderRadius: 5,
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor: "pointer",
                                }}
                                hoverStyle={{ backgroundColor: "rgba(255,255,255,0.12)" }}
                              >
                                <Icon name="moreVertical" size={14} color={c().railText} />
                              </View>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </If>
                </View>
              );
            }}
          </Each>

          <If when={hasSpotlight()}>
            <View testID="spotlight-section" style={{ paddingTop: 8 }}>
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: c().railMuted,
                  paddingHorizontal: 16,
                  paddingVertical: 6,
                }}
              >
                {t("nav.spotlightMatches")}
              </Text>

              <Each of={spotlightUsers()} key={(u) => "su-" + u.id}>
                {(u) => {
                  const highlighted = () => p.highlightedKey === "user:" + u().username;

                  return (
                    <View
                      role="button"
                      testID={"spotlight-user-" + u().username}
                      onPress={() => p.openSpotlightUser?.(u().username)}
                      style={{
                        flexDirection: "row",
                        minHeight: 36,
                        alignItems: "center",
                        gap: 8,
                        paddingHorizontal: 14,
                        borderLeftWidth: 3,
                        borderLeftColor: highlighted() ? "#6ea8fe" : "transparent",
                        backgroundColor: highlighted() ? c().railHover : "transparent",
                        cursor: "pointer",
                      }}
                      hoverStyle={{ backgroundColor: c().railHover }}
                    >
                      <PresenceDot status={u().status} />

                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 13, color: c().railText, numberOfLines: 1 }}>
                          {u().name}
                        </Text>

                        <Text style={{ fontSize: 11, color: c().railMuted, numberOfLines: 1 }}>
                          {"@" + u().username}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>

              <Each of={spotlightRooms()} key={(r) => "sr-" + r.id}>
                {(r) => {
                  const highlighted = () => p.highlightedKey === "sroom:" + r().id;

                  return (
                    <View
                      role="button"
                      testID={"spotlight-room-" + r().id}
                      onPress={() => p.openSpotlightRoom?.(r().id)}
                      style={{
                        flexDirection: "row",
                        minHeight: 36,
                        alignItems: "center",
                        gap: 8,
                        paddingHorizontal: 14,
                        borderLeftWidth: 3,
                        borderLeftColor: highlighted() ? "#6ea8fe" : "transparent",
                        backgroundColor: highlighted() ? c().railHover : "transparent",
                        cursor: "pointer",
                      }}
                      hoverStyle={{ backgroundColor: c().railHover }}
                    >
                      <Icon
                        name={r().private ? "hashLock" : "hash"}
                        size={14}
                        color={c().railMuted}
                      />

                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 13, color: c().railText, numberOfLines: 1 }}>
                          {r().name}
                        </Text>

                        <If when={r().topic}>
                          <Text
                            style={{ fontSize: 11, color: c().railMuted, numberOfLines: 1 }}
                          >
                            {r().topic}
                          </Text>
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          <If when={!groups().length && !hasSpotlight()}>
            <Text style={{ padding: 18, color: c().railMuted, fontSize: 13 }}>
              {p.query ? t("nav.noMatches") : t("nav.noRooms")}
            </Text>
          </If>
        </Scroll>

        <If when={offscreenUnreads().previous}>
          {(target) => (
            <MoreUnreadsBubble
              direction="up"
              mention={target().mention}
              onPress={() => scrollToUnread(target())}
            />
          )}
        </If>

        <If when={offscreenUnreads().next}>
          {(target) => (
            <MoreUnreadsBubble
              direction="down"
              mention={target().mention}
              onPress={() => scrollToUnread(target())}
            />
          )}
        </If>
      </View>

      <View
        style={{
          padding: 16,
          borderTopWidth: 1,
          borderTopColor: c().divider,
          flexDirection: "row",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", gap: 7, alignItems: "center" }}>
            <Icon name="chat" size={25} color="#ff5576" />
            <Text style={{ fontWeight: 700, color: "#ff607d", fontSize: 19 }}>Rocket.Chat</Text>
            <Text style={{ fontWeight: 600, color: c().railMuted, fontSize: 11 }}>NSH</Text>
          </View>

          <View
            testID="sidebar-app-version"
            role="link"
            accessibilityLabel={t("update.releasePage")}
            onMouseEnter={() => versionHovered.set(true)}
            onMouseLeave={() => versionHovered.set(false)}
            onPress={() => void openUrl(APP_RELEASES_URL).catch(() => {})}
            focusVisibleStyle={{
              outlineWidth: 2,
              outlineColor: "#fff",
              outlineOffset: 2,
            }}
            style={{
              alignSelf: "flex-start",
              cursor: "pointer",
            }}
          >
            <Text
              style={{
                color: versionHovered() ? c().railText : c().railMuted,
                fontSize: 12,
                numberOfLines: 1,
                textDecorationLine: versionHovered() ? "underline" : "none",
                textDecorationColor: c().railText,
              }}
            >
              {`v${config.version}`}
            </Text>
          </View>
        </View>

        <SidebarUpdateButton updater={p.updater} />
      </View>
    </View>
  );
}
