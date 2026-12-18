import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  network,
  openUrl,
  platform,
  signal,
  Scroll,
  Text,
  View,
  windowSize,
  type InputRef,
  type JSX,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import { Dialog, Input, Popover } from "nsh/base";
import { currentWindow, Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import { clearWorkspaceCache } from "./cache";
import {
  setSidebarGroupFavorites,
  setSidebarGroupTypes,
  setSidebarGroupUnread,
  setSidebarHideAvatars,
  setSidebarSortBy,
  setSidebarViewMode,
  sidebarGroupFavorites,
  sidebarGroupTypes,
  sidebarGroupUnread,
  sidebarHideAvatars,
  sidebarSortBy,
  sidebarViewMode,
} from "./desktop";
import { noticeText, type Language, type Notice } from "./language";
import {
  animateLayout,
  bannerMotion,
  cardEnterMotion,
  colorTransition,
  dialogMotion,
  playShake,
  pressTransition,
  PulseDot,
  springTransform,
} from "./motion";
import type { RoomDialogTab } from "./Rooms";
import { useDismiss } from "./overlay";
import { palette as c, type Theme } from "./theme";
import { Action, Avatar, Icon, LanguageSwitch, PresenceDot, ThemeSwitch, Tip, Tool, type Glyph } from "./ui";
import {
  Client,
  type OAuthProvider,
  type PublicWorkspaceMeta,
  RequestError,
  type Room,
  type SpotlightResult,
  quoteLink,
  reason,
  workspaceURL,
} from "./protocol";
import { unreadLabel } from "./tray";
import { Workspace } from "./workspace";

export function roomIcon(room: Room): Glyph {
  return room.section === "teams"
    ? room.private
      ? "teamLock"
      : "team"
    : room.section === "direct"
      ? "user"
      : room.private
        ? "hashLock"
        : "hash";
}

export function TabStrip(p: {
  spaces: Workspace[];
  current: Workspace | null;
  adding: boolean;
  activate: (w: Workspace) => void;
  add: () => void;
  move?: (w: Workspace, delta: -1 | 1) => void;
  remove?: (w: Workspace) => void;
}) {
  const win = currentWindow();
  const mode = () => win.state()?.mode ?? "normal";
  const controls = ["minimize", "maximize", "close"] as const;
  return (
    <View
      testID="title-bar"
      desktop={{ windowDrag: true }}
      style={{
        height: 41,
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingLeft: 8,
        backgroundColor: c().title,
      }}
    >
      <Icon name="chat" color={c().accent} size={23} />
      <Scroll
        desktop={{ windowDrag: false }}
        horizontal
        scrollbar={false}
        style={{ flexShrink: 1, minWidth: 0 }}
        contentStyle={{ flexDirection: "row", gap: 5, alignItems: "center", paddingHorizontal: 5 }}
      >
        <Each of={p.spaces}>
          {(w) => (
            <View
              role="tab"
              onPress={() => p.activate(w())}
              onContextMenu={(e) => {
                const target = w();
                const idx = p.spaces.indexOf(target);
                void Menu.popup(
                  [
                    {
                      label: t("workspace.copyUrl"),
                      onSelect: () => void Clipboard.writeText(target.client.base),
                    },
                    { label: t("workspace.reconnect"), onSelect: () => target.reconnect() },
                    { label: t("idle.clearCache"), onSelect: () => void clearWorkspaceCache(target.key) },
                    p.move &&
                      idx > 0 && { label: t("workspace.moveLeft"), onSelect: () => p.move!(target, -1) },
                    p.move &&
                      idx < p.spaces.length - 1 && {
                        label: t("workspace.moveRight"),
                        onSelect: () => p.move!(target, 1),
                      },
                    p.remove && { type: "separator" },
                    p.remove && {
                      label: t("workspace.remove"),
                      destructive: true,
                      onSelect: () => p.remove!(target),
                    },
                  ],
                  e.pagePosition,
                ).catch(() => {});
              }}
              testID={"tab-" + w().me.name}
              accessibilityState={{ selected: !p.adding && w() === p.current }}
              tooltip={
                <Tip
                  text={
                    (w().siteName().trim() ? w().siteName().trim() + " · " : "") +
                    w().client.base +
                    " · " +
                    w().me.name
                  }
                  placement="bottom"
                />
              }
              style={{
                width: windowSize().width < 850 ? 148 : 205,
                height: 32,
                borderRadius: 6,
                gap: 7,
                paddingHorizontal: 10,
                alignItems: "center",
                flexDirection: "row",
                cursor: "pointer",
                backgroundColor: !p.adding && w() === p.current ? c().paper : "transparent",
                ...colorTransition(140),
              }}
              hoverStyle={{ backgroundColor: c().panel }}
            >
              <Icon name="chat" color={w() === p.current ? c().accent : c().muted} size={17} />
              <Text style={{ flex: 1, color: c().ink, fontWeight: 500, fontSize: 13, numberOfLines: 1 }}>
                {(() => {
                  const title = w().displayName();
                  const sameTitle = p.spaces.filter((other) => other.displayName() === title);
                  if (sameTitle.length <= 1) return title;
                  const sameHost = sameTitle.filter((other) => other.name === w().name);
                  if (sameHost.length > 1) return w().me.name + " · " + title;
                  return title + " · " + w().name;
                })()}
              </Text>
              <If when={!!w().unread()}>
                <Badge count={w().unread()} />
              </If>
            </View>
          )}
        </Each>
      </Scroll>
      <If when={p.spaces.length > 0}>
        <Tool
          id="add"
          label={p.adding ? t("nav.cancelAdd") : t("nav.add")}
          icon={p.adding ? "close" : "plus"}
          action={p.add}
        />
      </If>
      <View testID="window-drag" style={{ flex: 1, minWidth: 48, height: "100%" }} />
      <View desktop={{ windowDrag: false }} style={{ flexDirection: "row", flexShrink: 0 }}>
        <Each of={controls}>
          {(control) => {
            const close = control() === "close";
            const maximize = control() === "maximize";
            const exitFullScreen = () => maximize && mode() === "fullScreen";
            const restore = () => maximize && mode() !== "normal";
            const label = () =>
              exitFullScreen()
                ? t("window.exitFullScreen")
                : restore()
                  ? t("window.restore")
                  : t(`window.${control()}`);
            const hovered = signal(false);
            return (
              <View
                testID={"window-" + control()}
                role="button"
                accessibilityLabel={label()}
                tooltip={<Tip text={label()} placement="bottom" />}
                desktop={{ windowControl: exitFullScreen() ? undefined : control() }}
                onPress={exitFullScreen() ? () => win.setMode("normal") : undefined}
                onMouseEnter={() => hovered.set(true)}
                onMouseLeave={() => hovered.set(false)}
                style={{
                  width: 46,
                  height: 41,
                  alignItems: "center",
                  justifyContent: "center",
                  ...colorTransition(110),
                }}
                hoverStyle={{ backgroundColor: close ? "#d8203c" : c().border }}
                activeStyle={{ opacity: 0.72 }}
              >
                <Icon
                  name={close ? "windowClose" : restore() ? "restore" : control()}
                  size={14}
                  color={close && hovered() ? "#ffffff" : c().ink}
                />
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

function Badge(p: { count: number | "dot"; tone?: "danger" | "warning" | "muted" }) {
  const bg = p.tone === "warning" ? "#f38c39" : p.tone === "muted" ? "rgba(255,255,255,0.22)" : "#d52958";
  return (
    <View
      accessibilityLabel={unreadLabel(p.count)}
      style={{
        backgroundColor: bg,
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

function RailPopupButton(p: { id: string; label: string; icon: Glyph; active: boolean }) {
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

function MenuSectionHeading(p: { label: string }) {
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

function SidebarMenuRow(p: {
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
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#ffffff" }} />
            </If>
          </If>
        </View>
      </If>
    </View>
  );
}

export function Toolbar(p: {
  children: JSX.Element;
  query: string;
  change: (v: string) => void;
  toggle: () => void;
  onRef: (ref: InputRef) => void;
  open: () => void;
  messageSearchOpen: boolean;
  openMessageSearch: () => void;
  onSearchKeyDown?: (e: { key: string }) => void;
  go: (by: number) => void;
  refresh: () => void;
  homeActive?: boolean;
  openHome?: () => void;
  createRoom: (tab?: RoomDialogTab) => void;
  openDiscussion?: () => void;
  openDirectory?: () => void;
}) {
  const displayOpen = signal(false);
  const createOpen = signal(false);
  const popupStyle = () => ({
    backgroundColor: c().paper,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c().border,
    padding: 4,
    boxShadow: "0 4px 18px #11182724",
  });
  return (
    <View
      style={{
        height: 46,
        paddingHorizontal: 10,
        backgroundColor: c().bar,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          width: windowSize().width > 900 ? 268 : 204,
          alignItems: "center",
          gap: 2,
        }}
      >
        <Tool
          id="toggle"
          rail
          label={t("nav.toggle")}
          icon="menu"
          tooltipPlacement="bottom"
          action={p.toggle}
        />
        <If when={p.openHome}>
          {(openHome) => (
            <Tool
              id="nav-home"
              rail
              label={t("nav.home")}
              icon="home"
              active={!!p.homeActive}
              color={p.homeActive ? "#ffffff" : undefined}
              tooltipPlacement="bottom"
              action={openHome()}
            />
          )}
        </If>
        <If when={p.openDirectory}>
          {(openDir) => (
            <Tool
              id="directory"
              rail
              label={t("directory.title")}
              icon="directory"
              tooltipPlacement="bottom"
              action={openDir()}
            />
          )}
        </If>
        <Popover
          open={displayOpen()}
          onOpenChange={({ open }) => {
            displayOpen.set(open);
            if (open) createOpen.set(false);
          }}
          placement="bottom"
          align="start"
          offset={4}
          popupStyle={popupStyle()}
          trigger={
            <RailPopupButton
              id="sidebar-display"
              label={t("nav.display")}
              icon="sort"
              active={displayOpen()}
            />
          }
        >
          <View testID="sidebar-display-menu" style={{ minWidth: 210, paddingVertical: 2 }}>
            <MenuSectionHeading label={t("sidebar.display")} />
            <SidebarMenuRow
              id="sidebar-view-extended"
              label={t("sidebar.extended")}
              radio
              checked={sidebarViewMode() === "extended"}
              action={() => setSidebarViewMode("extended")}
            />
            <SidebarMenuRow
              id="sidebar-view-medium"
              label={t("sidebar.medium")}
              radio
              checked={sidebarViewMode() === "medium"}
              action={() => setSidebarViewMode("medium")}
            />
            <SidebarMenuRow
              id="sidebar-view-condensed"
              label={t("sidebar.condensed")}
              radio
              checked={sidebarViewMode() === "condensed"}
              action={() => setSidebarViewMode("condensed")}
            />
            <SidebarMenuRow
              id="sidebar-hide-avatars"
              label={t("sidebar.hideAvatars")}
              checked={sidebarHideAvatars()}
              action={() => setSidebarHideAvatars(!sidebarHideAvatars())}
            />
            <View style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }} />
            <MenuSectionHeading label={t("sidebar.sortBy")} />
            <SidebarMenuRow
              id="sidebar-sort-activity"
              label={t("sidebar.activity")}
              radio
              checked={sidebarSortBy() === "activity"}
              action={() => setSidebarSortBy("activity")}
            />
            <SidebarMenuRow
              id="sidebar-sort-alphabetical"
              label={t("sidebar.alphabetical")}
              radio
              checked={sidebarSortBy() === "alphabetical"}
              action={() => setSidebarSortBy("alphabetical")}
            />
            <View style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }} />
            <MenuSectionHeading label={t("sidebar.groupBy")} />
            <SidebarMenuRow
              id="sidebar-group-unread"
              label={t("sidebar.unreadOnTop")}
              checked={sidebarGroupUnread()}
              action={() => setSidebarGroupUnread(!sidebarGroupUnread())}
            />
            <SidebarMenuRow
              id="sidebar-group-favorites"
              label={t("sidebar.favorites")}
              checked={sidebarGroupFavorites()}
              action={() => setSidebarGroupFavorites(!sidebarGroupFavorites())}
            />
            <SidebarMenuRow
              id="sidebar-group-types"
              label={t("sidebar.types")}
              checked={sidebarGroupTypes()}
              action={() => setSidebarGroupTypes(!sidebarGroupTypes())}
            />
          </View>
        </Popover>
        <Popover
          open={createOpen()}
          onOpenChange={({ open }) => {
            createOpen.set(open);
            if (open) displayOpen.set(false);
          }}
          placement="bottom"
          align="start"
          offset={4}
          popupStyle={popupStyle()}
          trigger={
            <RailPopupButton id="new-room" label={t("nav.createNew")} icon="plus" active={createOpen()} />
          }
        >
          <View testID="create-new-menu" style={{ minWidth: 186, paddingVertical: 2 }}>
            <MenuSectionHeading label={t("createNew.title")} />
            <SidebarMenuRow
              id="create-new-dm"
              label={t("createNew.direct")}
              icon="chat"
              action={() => {
                createOpen.set(false);
                p.createRoom("dm");
              }}
            />
            <If when={p.openDiscussion}>
              {(openDisc) => (
                <SidebarMenuRow
                  id="create-new-discussion"
                  label={t("createNew.discussion")}
                  icon="discussion"
                  action={() => {
                    createOpen.set(false);
                    openDisc()();
                  }}
                />
              )}
            </If>
            <SidebarMenuRow
              id="create-new-channel"
              label={t("createNew.channel")}
              icon="hash"
              action={() => {
                createOpen.set(false);
                p.createRoom("create");
              }}
            />
            <SidebarMenuRow
              id="create-new-team"
              label={t("createNew.team")}
              icon="team"
              action={() => {
                createOpen.set(false);
                p.createRoom("team");
              }}
            />
            <View style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }} />
            <SidebarMenuRow
              id="create-new-browse"
              label={t("createNew.browse")}
              icon="search"
              action={() => {
                createOpen.set(false);
                p.createRoom("browse");
              }}
            />
          </View>
        </Popover>
        <Tool
          id="refresh"
          rail
          label={t("nav.refreshAll")}
          icon="refresh"
          tooltipPlacement="bottom"
          action={p.refresh}
        />
      </View>
      <View
        style={{
          flex: 1,
          height: 31,
          borderRadius: 6,
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: c().field,
          borderColor: c().divider,
          borderWidth: 1,
          paddingLeft: 10,
          gap: 8,
          ...colorTransition(140),
        }}
        focusWithinStyle={{ borderColor: "#94b1dc" }}
      >
        <Icon name="search" color={c().railMuted} size={16} />
        <Input
          ref={p.onRef}
          value={p.query}
          onChange={(e) => p.change(e.value)}
          onKeyDown={p.onSearchKeyDown}
          testID="search"
          placeholder={`${t("nav.search")}  (${platform.os === "macos" ? "⌘K" : "Ctrl+K"})`}
          accessibilityLabel={t("nav.search")}
          onSubmit={p.open}
          style={{ color: "#fcfcfe", fontSize: 13, height: 29, flex: 1, placeholderColor: c().railMuted }}
        />
        <If when={p.query}>
          <Tool
            rail
            label={t("nav.clear")}
            icon="close"
            tooltipPlacement="bottom"
            action={() => p.change("")}
          />
        </If>
      </View>
      <Tool
        id="workspace-search-open"
        rail
        label={t("room.workspaceSearch")}
        icon="chat"
        active={p.messageSearchOpen}
        tooltipPlacement="bottom"
        action={p.openMessageSearch}
      />
      <If when={windowSize().width > 780}>
        <Tool rail label={t("nav.previous")} icon="left" tooltipPlacement="bottom" action={() => p.go(-1)} />
        <Tool rail label={t("nav.next")} icon="right" tooltipPlacement="bottom" action={() => p.go(1)} />
      </If>
      <View style={{ width: windowSize().width > 900 ? 200 : 42, alignItems: "flex-end" }}>{p.children}</View>
    </View>
  );
}

const typedSections = ["teams", "channels", "direct"] as const;
type SidebarSection = "unread" | "favorites" | "teams" | "channels" | "direct" | "conversations";

export function groupSidebarRooms(rooms: Room[]): { section: SidebarSection; rooms: Room[] }[] {
  const list = [...rooms];
  if (sidebarSortBy() === "alphabetical") {
    list.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    list.sort((a, b) => (b.lastMessageTime ?? 0) - (a.lastMessageTime ?? 0));
  }
  const out: { section: SidebarSection; rooms: Room[] }[] = [];
  const claimed = new Set<string>();
  if (sidebarGroupUnread()) {
    const unread = list.filter((r) => r.unread > 0 || r.alert);
    if (unread.length) {
      out.push({ section: "unread", rooms: unread });
      for (const r of unread) claimed.add(r.id);
    }
  }
  if (sidebarGroupFavorites()) {
    const favs = list.filter((r) => !claimed.has(r.id) && r.favorite);
    if (favs.length) {
      out.push({ section: "favorites", rooms: favs });
      for (const r of favs) claimed.add(r.id);
    }
  }
  const remaining = list.filter((r) => !claimed.has(r.id));
  if (sidebarGroupTypes()) {
    for (const section of typedSections) {
      const subset = remaining.filter((r) => r.section === section);
      if (subset.length) out.push({ section, rooms: subset });
    }
  } else if (remaining.length) {
    out.push({ section: "conversations", rooms: remaining });
  }
  return out;
}

function peerPresenceLabel(status: "online" | "away" | "busy" | "offline", statusText?: string) {
  const base = t(`presence.${status}`);
  return statusText?.trim() ? `${base} · ${statusText.trim()}` : base;
}

function RoomTypeGlyph(p: {
  workspace: Workspace;
  room: Room;
  size?: number;
  color: string;
  onDarkSurface?: boolean;
}) {
  const info = () => p.workspace.peerStatusOf(p.room);
  return (
    <If
      when={p.room.section === "direct" && !!p.room.username}
      else={<Icon name={roomIcon(p.room)} color={p.color} size={p.size ?? 15} />}
    >
      <PresenceDot
        status={info().status}
        size={12}
        onDarkSurface={p.onDarkSurface}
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
  const unreadRooms = computed(() => p.rooms.filter((r) => r.unread > 0 || r.alert));
  const recentRooms = computed(() =>
    [...p.rooms].sort((a, b) => (b.lastMessageTime ?? 0) - (a.lastMessageTime ?? 0)).slice(0, 8),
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
          <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>{t("home.quickActions")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Action id="home-directory" primary label={t("directory.title")} action={p.openDirectory} />
            <Action id="home-new-dm" label={t("createNew.direct")} action={() => p.createRoom("dm")} />
            <Action
              id="home-new-channel"
              label={t("createNew.channel")}
              action={() => p.createRoom("create")}
            />
            <Action id="home-new-team" label={t("createNew.team")} action={() => p.createRoom("team")} />
          </View>
        </View>
        <If when={recentRooms().length > 0}>
          <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>{t("home.recentRooms")}</Text>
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
                    <Avatar name={room().name} src={p.workspace.roomAvatarOf(room())} size={30} square />
                    <RoomTypeGlyph workspace={p.workspace} room={room()} size={15} color={c().muted} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 14, fontWeight: 600, color: c().ink, numberOfLines: 1 }}>
                        {room().name}
                      </Text>
                      <If when={room().lastMessageText || room().topic}>
                        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                          {room().lastMessageText || room().topic}
                        </Text>
                      </If>
                    </View>
                    <If when={room().unread > 0 || room().alert}>
                      <Badge count={room().unread || "dot"} />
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

export function hasSidebarRoomMention(
  room: Pick<Room, "userMentions" | "groupMentions" | "hideMentionStatus">,
): boolean {
  if (room.hideMentionStatus) return false;
  return (room.userMentions ?? 0) > 0 || (room.groupMentions ?? 0) > 0;
}

export function isSidebarRoomUnread(
  room: Pick<
    Room,
    "unread" | "alert" | "userMentions" | "groupMentions" | "hideUnreadStatus" | "hideMentionStatus"
  >,
): boolean {
  if (room.hideUnreadStatus) return false;
  return !!(room.unread > 0 || room.alert || hasSidebarRoomMention(room));
}

export function findSidebarOffscreenUnreads(
  items: readonly { room: Room; top: number; height: number }[],
  scrollY: number,
  viewportHeight: number,
): SidebarOffscreenUnreads {
  if (viewportHeight <= 0 || !items.length) return { previous: null, next: null };
  const viewTop = Math.max(0, scrollY);
  const viewBottom = viewTop + viewportHeight;
  let prevMention: SidebarUnreadTarget | null = null;
  let prevUnread: SidebarUnreadTarget | null = null;
  let nextMention: SidebarUnreadTarget | null = null;
  let nextUnread: SidebarUnreadTarget | null = null;

  for (const item of items) {
    const mention = hasSidebarRoomMention(item.room);
    const unread = isSidebarRoomUnread(item.room);
    if (!unread && !mention) continue;
    const bottom = item.top + item.height;
    if (bottom <= viewTop + 2) {
      if (mention) prevMention = { roomId: item.room.id, top: item.top, height: item.height, mention: true };
      if (unread) prevUnread = { roomId: item.room.id, top: item.top, height: item.height, mention: false };
    } else if (item.top >= viewBottom - 2) {
      if (mention && !nextMention) {
        nextMention = { roomId: item.room.id, top: item.top, height: item.height, mention: true };
      }
      if (unread && !nextUnread) {
        nextUnread = { roomId: item.room.id, top: item.top, height: item.height, mention: false };
      }
    }
  }

  return {
    previous: prevMention ?? prevUnread,
    next: nextMention ?? nextUnread,
  };
}

function MoreUnreadsBubble(p: { direction: "up" | "down"; mention: boolean; onPress: () => void }) {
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
  account: () => void;
}) {
  const folded = signal<string[]>([]);
  const groups = computed(() => groupSidebarRooms(p.rooms));
  let listRef: ScrollRef | undefined;
  const scrollY = signal(0);
  const viewportHeight = signal(0);
  const contentHeight = signal(0);
  const layoutTick = signal(0);
  const groupOffsets = new Map<string, number>();
  const roomFrames = new Map<string, { y: number; h: number }>();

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
    if (key === lastLayoutKey) return;
    lastLayoutKey = key;
    groupOffsets.clear();
    roomFrames.clear();
    layoutTick.update((n) => n + 1);
  });

  const laidOutRooms = computed(() => {
    if (layoutTick() < 0) return { items: [], totalHeight: 0 };
    const rowHeight = sidebarViewMode() === "extended" ? 52 : sidebarViewMode() === "condensed" ? 30 : 39;
    const headerHeight = 31;
    let cursor = 6;
    const items: { room: Room; top: number; height: number }[] = [];
    for (const group of groups()) {
      const closed = !p.query && folded().includes(group.section);
      const groupTop = groupOffsets.get(group.section) ?? cursor;
      let relCursor = headerHeight;
      if (!closed) {
        for (const room of group.rooms) {
          const frame = roomFrames.get(room.id);
          const top = groupTop + (frame ? frame.y : relCursor);
          const height = frame ? frame.h : rowHeight;
          items.push({ room, top, height });
          relCursor = frame ? frame.y + frame.h : relCursor + height;
        }
      }
      cursor = groupTop + relCursor;
    }
    return { items, totalHeight: cursor + 12 };
  });

  const offscreenUnreads = computed(() => {
    const laid = laidOutRooms();
    const vh = viewportHeight();
    const maxScroll = Math.max(0, Math.max(contentHeight(), laid.totalHeight) - vh);
    const effectiveY = Math.min(scrollY(), maxScroll);
    return findSidebarOffscreenUnreads(laid.items, effectiveY, vh);
  });

  function scrollToUnread(target: SidebarUnreadTarget) {
    const vh = viewportHeight();
    if (!listRef || vh <= 0) return;
    const desired = Math.max(0, Math.round(target.top - Math.max(0, (vh - target.height) / 2)));
    const total = Math.max(contentHeight(), laidOutRooms().totalHeight);
    const maxY = Math.max(0, Math.round(total - vh));
    const nextY = maxY > 0 ? Math.min(desired, maxY) : desired;
    listRef.scrollTo({ y: nextY, animated: true });
  }
  function openRoomMenu(r: Room, position?: { x: number; y: number }) {
    const roomUrl = quoteLink(p.workspace.client.base, r, "").replace(/\?msg=$/, "");
    const hasUnread = r.unread > 0 || !!r.alert;
    void Menu.popup(
      [
        {
          label: r.favorite ? t("room.unfavorite") : t("room.favorite"),
          onSelect: () => void p.workspace.favorite(r.id),
        },
        hasUnread
          ? { label: t("room.markRead"), onSelect: () => void p.workspace.markRoomRead(r) }
          : { label: t("message.markUnread"), onSelect: () => void p.workspace.markRoomUnread(r) },
        {
          label: r.muted ? t("room.unmute") : t("room.mute"),
          onSelect: () => void p.workspace.toggleRoomMute(r),
        },
        {
          label: t("room.copyLink"),
          onSelect: () => void Clipboard.writeText(roomUrl),
        },
        { type: "separator" },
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
  const hasSpotlight = () => !!p.query.trim() && (spotlightUsers().length > 0 || spotlightRooms().length > 0);
  return (
    <View
      testID="sidebar"
      style={{ width: windowSize().width > 1000 ? 280 : 224, backgroundColor: c().rail }}
    >
      <View style={{ flex: 1, position: "relative" }}>
        <Scroll
          ref={(node) => (listRef = node)}
          testID="sidebar-list"
          smoothWheel
          style={{ flex: 1 }}
          contentStyle={{ paddingTop: 6, paddingBottom: 12 }}
          onLayout={(e) => {
            if (e.bounds.size.height > 0 && Math.abs(viewportHeight() - e.bounds.size.height) > 0.5) {
              viewportHeight.set(e.bounds.size.height);
            }
          }}
          onScroll={(e) => {
            scrollY.set(Math.max(0, e.offset.y));
            if (e.size.height > 0 && Math.abs(viewportHeight() - e.size.height) > 0.5) {
              viewportHeight.set(e.size.height);
            }
            if (e.contentSize.height > 0 && Math.abs(contentHeight() - e.contentSize.height) > 0.5) {
              contentHeight.set(e.contentSize.height);
            }
          }}
        >
          <Each of={groups()} key={(g) => g.section}>
            {(group) => {
              const closed = () => !p.query && folded().includes(group().section);
              const collapsedUnread = () =>
                group().rooms.reduce(
                  (sum, r) => sum + (r.hideUnreadStatus ? 0 : r.unread > 0 ? r.unread : r.alert ? 1 : 0),
                  0,
                );
              const collapsedMention = () => group().rooms.some((r) => hasSidebarRoomMention(r));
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
                      layoutTick.update((n) => n + 1);
                    }
                  }}
                >
                  <View
                    role="button"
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
                    <Text style={{ fontSize: 12, fontWeight: 600, color: c().railMuted }}>
                      {t(`section.${group().section}`)}
                    </Text>
                    <View style={{ rotate: closed() ? "0deg" : "90deg", ...springTransform() }}>
                      <Icon name="right" size={14} color={c().railMuted} />
                    </View>
                    <View style={{ flex: 1 }} />
                    <If when={closed() && collapsedUnread() > 0}>
                      <Badge count={collapsedUnread()} tone={collapsedMention() ? "danger" : "muted"} />
                    </If>
                  </View>
                  <If when={!closed()}>
                    <Each of={group().rooms} key={(r) => r.id}>
                      {(room) => {
                        const active = () => p.workspace.selected() === room().id;
                        const hovered = signal(false);
                        const highlighted = () =>
                          !!p.query.trim() && p.highlightedKey === "room:" + room().id;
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
                                roomFrames.set(id, { y: e.bounds.origin.y, h: e.bounds.size.height });
                                layoutTick.update((n) => n + 1);
                              }
                            }}
                            onPress={() => p.choose(room().id)}
                            onMouseEnter={() => hovered.set(true)}
                            onMouseLeave={() => hovered.set(false)}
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
                            hoverStyle={{ backgroundColor: active() ? c().railActive : c().railHover }}
                          >
                            <If when={!sidebarHideAvatars()}>
                              <Avatar
                                name={room().name}
                                src={p.workspace.roomAvatarOf(room())}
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
                              onDarkSurface
                            />
                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                              <Text
                                style={{
                                  fontSize: sidebarViewMode() === "condensed" ? 13 : 14,
                                  numberOfLines: 1,
                                  color:
                                    active() || (!room().muted && (room().unread || room().alert))
                                      ? "#fff"
                                      : room().muted
                                        ? c().railMuted
                                        : c().railText,
                                  fontWeight:
                                    active() || (!room().muted && (room().unread || room().alert))
                                      ? 600
                                      : 400,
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
                                <Text style={{ fontSize: 11, color: c().railMuted, numberOfLines: 1 }}>
                                  {[
                                    room().lastMessageText,
                                    room().lastMessageTime
                                      ? new Date(room().lastMessageTime!).toLocaleTimeString([], {
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        })
                                      : "",
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </Text>
                              </If>
                            </View>
                            <If when={p.workspace.hasDraft(room().id)}>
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
                            <If when={(room().userMentions ?? 0) > 0}>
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
                                <Text style={{ fontSize: 10, fontWeight: 700, color: "#fff" }}>@</Text>
                              </View>
                            </If>
                            <If when={(room().unread > 0 || room().alert) && !hovered()}>
                              <Badge count={room().unread || "dot"} tone={badgeTone()} />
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
                      <PresenceDot status={u().status} size={11} onDarkSurface />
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
                      <Icon name={r().private ? "hashLock" : "hash"} size={14} color={c().railMuted} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 13, color: c().railText, numberOfLines: 1 }}>
                          {r().name}
                        </Text>
                        <If when={r().topic}>
                          <Text style={{ fontSize: 11, color: c().railMuted, numberOfLines: 1 }}>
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
        role="button"
        onPress={p.account}
        style={{ padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: c().divider, cursor: "pointer" }}
      >
        <View style={{ flexDirection: "row", gap: 7, alignItems: "center" }}>
          <Icon name="chat" size={25} color="#ff5576" />
          <Text style={{ fontWeight: 700, color: "#ff607d", fontSize: 19 }}>Rocket.Chat</Text>
          <Text style={{ fontWeight: 600, color: c().railMuted, fontSize: 11 }}>NSH</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 7, alignItems: "center" }}>
          <PulseDot
            size={8}
            color={p.workspace.status() === "connected" ? "#3cd5a1" : "#ffb961"}
            active={p.workspace.status() === "connecting" || p.workspace.status() === "reconnecting"}
          />
          <Text style={{ color: c().railText, fontSize: 12, numberOfLines: 1, flex: 1 }}>
            {p.workspace.me.name + "  ·  " + t(`status.${p.workspace.status()}`)}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function SignIn(p: {
  theme: Theme;
  selectLanguage: (language: Language) => void;
  initial: string;
  connected: (w: Workspace) => void;
  cancel?: () => void;
}) {
  const address = signal(p.initial);
  effect(() => {
    if (p.initial) address.set(p.initial);
  });
  const user = signal("");
  const password = signal("");
  const twoFactor = signal<"totp" | "email" | null>(null);
  const code = signal("");
  const codeSent = signal(false);
  const resending = signal(false);
  const ssoLoading = signal(false);
  const ssoChecked = signal(false);
  const ssoProviders = signal<OAuthProvider[]>([]);
  const ssoBase = signal("");
  const authMode = signal<"login" | "register" | "forgot">("login");
  const regName = signal("");
  const regEmail = signal("");
  const authInfo = signal("");
  const publicMeta = signal<PublicWorkspaceMeta | null>(null);
  const legalModal = signal<{ title: string; body: string } | null>(null);
  const busy = signal(false);
  const error = signal<Notice | null>(null);
  const cardMotion = cardEnterMotion();
  effect(() => {
    if (error()) playShake(cardMotion);
  });
  let username: InputRef | undefined;
  let secret: InputRef | undefined;
  let cancelled = false;
  useDismiss(
    () => !!legalModal(),
    () => legalModal.set(null),
    25,
  );
  cleanup(() => {
    cancelled = true;
    password.set("");
    code.set("");
  });
  function switchAuthMode(next: "login" | "register" | "forgot") {
    batch(() => {
      authMode.set(next);
      error.set(null);
      authInfo.set("");
    });
  }
  const disabled = () =>
    busy() || !address().trim() || !user().trim() || !password() || (twoFactor() !== null && !code().trim());
  const registerDisabled = () =>
    busy() || !address().trim() || !regName().trim() || !user().trim() || !regEmail().trim() || !password();
  const forgotDisabled = () => busy() || !address().trim() || !regEmail().trim();

  function cancelTwoFactor() {
    batch(() => {
      twoFactor.set(null);
      code.set("");
      codeSent.set(false);
      password.set("");
      error.set(null);
    });
  }

  async function login() {
    if (disabled()) return;
    busy.set(true);
    error.set(null);
    let keepSecretFor2FA = false;
    try {
      const workspace = await Workspace.open(
        address(),
        user(),
        password(),
        twoFactor() ? code().trim() : undefined,
      );
      if (cancelled) {
        workspace.close();
        await workspace.client.logout();
      } else {
        batch(() => {
          password.set("");
          code.set("");
          twoFactor.set(null);
        });
        p.connected(workspace);
      }
    } catch (e) {
      if (!cancelled) {
        if (e instanceof RequestError && (e.challenge === "totp" || e.challenge === "email")) {
          keepSecretFor2FA = true;
          const alreadyPrompted = twoFactor() !== null;
          batch(() => {
            twoFactor.set(e.challenge === "email" ? "email" : "totp");
            code.set("");
            error.set(alreadyPrompted ? reason(e) : null);
          });
        } else {
          error.set(reason(e));
        }
      }
    } finally {
      batch(() => {
        busy.set(false);
        if (!keepSecretFor2FA) {
          password.set("");
          code.set("");
          twoFactor.set(null);
        }
      });
    }
  }

  async function resendEmailCode() {
    if (resending() || !address().trim() || !user().trim()) return;
    resending.set(true);
    error.set(null);
    codeSent.set(false);
    try {
      const client = new Client(workspaceURL(address()));
      await client.sendLoginEmailCode(user());
      if (!cancelled) codeSent.set(true);
    } catch (e) {
      if (!cancelled) error.set(reason(e));
    } finally {
      if (!cancelled) resending.set(false);
    }
  }

  async function checkSso() {
    if (ssoLoading() || !address().trim()) return;
    ssoLoading.set(true);
    error.set(null);
    try {
      const base = workspaceURL(address());
      const client = new Client(base);
      const [list, meta] = await Promise.all([
        client.oauthProviders().catch(() => []),
        client.publicSettings().catch(() => null),
      ]);
      if (!cancelled) {
        batch(() => {
          ssoBase.set(base);
          ssoProviders.set(list);
          ssoChecked.set(true);
          if (meta) publicMeta.set(meta);
        });
      }
    } catch (e) {
      if (!cancelled) error.set(reason(e));
    } finally {
      if (!cancelled) ssoLoading.set(false);
    }
  }

  async function submitRegister() {
    if (
      busy() ||
      !address().trim() ||
      !regName().trim() ||
      !user().trim() ||
      !regEmail().trim() ||
      !password()
    )
      return;
    busy.set(true);
    error.set(null);
    authInfo.set("");
    try {
      const client = new Client(workspaceURL(address()));
      await client.registerUser({
        name: regName().trim(),
        username: user().trim(),
        email: regEmail().trim(),
        pass: password(),
      });
      if (!cancelled) {
        authInfo.set(t("login.registered"));
        regName.set("");
        regEmail.set("");
        authMode.set("login");
      }
    } catch (e) {
      if (!cancelled) error.set(reason(e));
    } finally {
      if (!cancelled) busy.set(false);
    }
  }

  async function submitForgot() {
    if (busy() || !address().trim() || !regEmail().trim()) return;
    busy.set(true);
    error.set(null);
    authInfo.set("");
    try {
      const client = new Client(workspaceURL(address()));
      await client.forgotPassword(regEmail());
      if (!cancelled) {
        authInfo.set(t("login.resetSent"));
        regEmail.set("");
        authMode.set("login");
      }
    } catch (e) {
      if (!cancelled) error.set(reason(e));
    } finally {
      if (!cancelled) busy.set(false);
    }
  }

  const field = () => ({
    height: 40,
    fontSize: 14,
    borderWidth: 1,
    borderColor: c().line,
    color: c().ink,
    placeholderColor: c().muted,
    borderRadius: 7,
    backgroundColor: c().paper,
    paddingHorizontal: 12,
    ...colorTransition(130),
  });
  return (
    <View style={{ flex: 1, backgroundColor: c().panel }}>
      <View
        style={{
          height: 46,
          paddingHorizontal: 14,
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: c().bar,
          justifyContent: "space-between",
        }}
      >
        <If when={p.cancel} else={<View />}>
          {(cancel) => (
            <Tool
              label={t("login.back")}
              rail
              icon="left"
              action={() => {
                cancelled = true;
                cancel()();
              }}
            />
          )}
        </If>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <LanguageSwitch select={p.selectLanguage} rail />
          <ThemeSwitch theme={p.theme} rail />
        </View>
      </View>
      <Scroll
        smoothWheel
        style={{ flex: 1 }}
        contentStyle={{ alignItems: "center", paddingVertical: windowSize().height > 650 ? 64 : 14 }}
      >
        <View
          style={{
            width: 410,
            padding: 24,
            backgroundColor: c().paper,
            borderWidth: 1,
            borderColor: c().border,
            borderRadius: 14,
            gap: 11,
            ...cardMotion.style,
          }}
        >
          <Icon name="chat" size={32} color={c().accent} />
          <Text style={{ fontWeight: 700, fontSize: 22, color: c().ink }}>{t("login.connect")}</Text>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("login.description")}</Text>
          <If when={network().kind === "none"}>
            {() => {
              const m = bannerMotion();
              return (
                <View
                  testID="offline-login-banner"
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    backgroundColor: c().tint,
                    ...m.style,
                  }}
                >
                  <Text style={{ fontSize: 12, color: c().accent }}>{t("extra.offlineNotice")}</Text>
                </View>
              );
            }}
          </If>
          <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("login.address")}</Text>
          <Input
            value={address()}
            onChange={(e) => {
              address.set(e.value);
              ssoChecked.set(false);
              ssoProviders.set([]);
            }}
            testID="server"
            accessibilityLabel={t("login.address")}
            placeholder="https://chat.example.com"
            autoFocus
            readonly={busy() || twoFactor() !== null}
            autoCapitalize="none"
            autoCorrect={false}
            onSubmit={() => {
              if (authMode() === "forgot") void submitForgot();
              else username?.focus();
            }}
            style={field()}
            focusStyle={{ borderColor: c().accent }}
          />
          <If when={twoFactor() === null && authMode() === "register"}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("account.name")}</Text>
            <Input
              testID="register-name"
              accessibilityLabel={t("account.name")}
              value={regName()}
              onChange={(e) => regName.set(e.value)}
              readonly={busy()}
              style={field()}
            />
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("account.email")}</Text>
            <Input
              testID="register-email"
              accessibilityLabel={t("account.email")}
              value={regEmail()}
              onChange={(e) => regEmail.set(e.value)}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              style={field()}
            />
          </If>
          <If when={twoFactor() === null && authMode() === "forgot"}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("account.email")}</Text>
            <Input
              testID="forgot-email"
              accessibilityLabel={t("account.email")}
              value={regEmail()}
              onChange={(e) => regEmail.set(e.value)}
              onSubmit={() => void submitForgot()}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              style={field()}
            />
          </If>
          <If when={twoFactor() === null && authMode() !== "forgot"}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("login.user")}</Text>
            <Input
              ref={(node) => {
                username = node;
              }}
              value={user()}
              onChange={(e) => user.set(e.value)}
              testID="username"
              accessibilityLabel={t("login.user")}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              onSubmit={() => secret?.focus()}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("login.password")}</Text>
            <Input
              ref={(node) => {
                secret = node;
              }}
              masked
              value={password()}
              onChange={(e) => password.set(e.value)}
              testID="password"
              accessibilityLabel={t("login.password")}
              autoComplete="off"
              readonly={busy()}
              onSubmit={() => void (authMode() === "register" ? submitRegister() : login())}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
          </If>
          <If when={twoFactor() !== null}>
            <View
              testID="login-2fa-panel"
              style={{
                padding: 12,
                borderRadius: 8,
                backgroundColor: c().panel,
                borderWidth: 1,
                borderColor: c().border,
                gap: 8,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>
                {t("login.twoFactorTitle")}
              </Text>
              <Text style={{ fontSize: 13, color: c().muted }}>
                {t(twoFactor() === "email" ? "login.twoFactorEmail" : "login.twoFactorTotp")}
              </Text>
              <Input
                testID="login-2fa-code"
                autoFocus
                value={code()}
                onChange={(e) => code.set(e.value)}
                onSubmit={() => void (authMode() === "register" ? submitRegister() : login())}
                autoComplete="off"
                autoCorrect={false}
                readonly={busy()}
                placeholder={t("login.twoFactorCode")}
                accessibilityLabel={t("login.twoFactorCode")}
                style={field()}
                focusStyle={{ borderColor: c().accent }}
              />
              <If when={codeSent()}>
                <Text style={{ fontSize: 12, color: c().accent }}>{t("login.codeSent")}</Text>
              </If>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Action id="cancel-2fa" label={t("login.back")} action={cancelTwoFactor} />
                <If when={twoFactor() === "email"}>
                  <Action
                    id="resend-2fa"
                    label={t("login.resendCode")}
                    disabled={resending() || busy()}
                    action={() => void resendEmailCode()}
                  />
                </If>
              </View>
            </View>
          </If>
          <If when={authInfo()}>
            <Text testID="auth-info" style={{ color: c().infoText, fontSize: 13 }}>
              {authInfo()}
            </Text>
          </If>
          <If when={error()}>
            <Text accessibilityLiveRegion="polite" style={{ color: c().accent, fontSize: 13 }}>
              {noticeText(error())}
            </Text>
          </If>
          <If
            when={authMode() === "login"}
            else={
              <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                <Action label={t("login.back")} disabled={busy()} action={() => switchAuthMode("login")} />
                <Action
                  id={authMode() === "register" ? "register-submit" : "forgot-submit"}
                  primary
                  disabled={authMode() === "register" ? registerDisabled() : forgotDisabled()}
                  label={t(authMode() === "register" ? "login.register" : "login.sendReset")}
                  action={() => void (authMode() === "register" ? submitRegister() : submitForgot())}
                />
              </View>
            }
          >
            <Action
              id="connect"
              primary
              label={
                busy()
                  ? t("login.signingIn")
                  : twoFactor() !== null
                    ? t("login.verifyLogin")
                    : t("login.signIn")
              }
              disabled={disabled()}
              action={login}
            />
          </If>
          <If when={twoFactor() === null && authMode() === "login" && address().trim()}>
            <View style={{ gap: 8, paddingTop: 4 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Action
                  id="check-sso"
                  label={t("login.checkSso")}
                  disabled={ssoLoading() || busy()}
                  action={() => void checkSso()}
                />
                <Action
                  id="open-register"
                  label={t("login.register")}
                  disabled={busy()}
                  action={() => switchAuthMode("register")}
                />
                <Action
                  id="open-forgot"
                  label={t("login.forgotPassword")}
                  disabled={busy()}
                  action={() => switchAuthMode("forgot")}
                />
              </View>
              <If when={publicMeta()?.terms || publicMeta()?.privacy || publicMeta()?.legal}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <If when={publicMeta()?.terms}>
                    <Action
                      id="legal-terms"
                      label={t("login.terms")}
                      action={() => legalModal.set({ title: t("login.terms"), body: publicMeta()!.terms })}
                    />
                  </If>
                  <If when={publicMeta()?.privacy}>
                    <Action
                      id="legal-privacy"
                      label={t("login.privacy")}
                      action={() =>
                        legalModal.set({ title: t("login.privacy"), body: publicMeta()!.privacy })
                      }
                    />
                  </If>
                  <If when={publicMeta()?.legal}>
                    <Action
                      id="legal-notice"
                      label={t("login.legal")}
                      action={() => legalModal.set({ title: t("login.legal"), body: publicMeta()!.legal })}
                    />
                  </If>
                </View>
              </If>
              <If when={ssoChecked()}>
                <If
                  when={ssoProviders().length > 0}
                  else={<Text style={{ fontSize: 12, color: c().muted }}>{t("login.ssoNone")}</Text>}
                >
                  <View testID="sso-providers" style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, color: c().muted }}>{t("login.ssoHint")}</Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={ssoProviders()} key={(item) => item.name}>
                        {(item) => (
                          <View
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 6,
                              backgroundColor: c().panel,
                              borderWidth: 1,
                              borderColor: c().border,
                            }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: 600, color: c().ink }}>
                              {item().label}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                    <Action
                      id="sso-open-browser"
                      label={t("login.ssoOpen")}
                      action={() => void openUrl(ssoBase())}
                    />
                  </View>
                </If>
              </If>
            </View>
          </If>
        </View>
      </Scroll>
      <If when={legalModal()}>
        {(doc) => {
          const dlg = dialogMotion();
          return (
            <Dialog
              testID="legal-dialog"
              animation="none"
              accessibilityLabel={doc().title}
              onOpenChange={({ open }) => {
                if (!open) legalModal.set(null);
              }}
              backdropStyle={{ backgroundColor: "#0b122090" }}
              style={{
                margin: "auto",
                width: Math.min(540, windowSize().width - 36),
                height: Math.min(460, windowSize().height - 36),
                backgroundColor: c().paper,
                borderRadius: 12,
                overflow: "hidden",
                ...dlg.style,
              }}
            >
              <View
                style={{
                  height: 48,
                  paddingHorizontal: 14,
                  flexDirection: "row",
                  alignItems: "center",
                  borderBottomWidth: 1,
                  borderBottomColor: c().border,
                }}
              >
                <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>{doc().title}</Text>
                <Tool
                  id="legal-close"
                  icon="close"
                  label={t("message.cancel")}
                  action={() => legalModal.set(null)}
                />
              </View>
              <Scroll smoothWheel style={{ flex: 1 }} contentStyle={{ padding: 16 }}>
                <View selectable>
                  <Text style={{ fontSize: 13, lineHeight: 20, color: c().text }}>{doc().body}</Text>
                </View>
              </Scroll>
            </Dialog>
          );
        }}
      </If>
    </View>
  );
}
