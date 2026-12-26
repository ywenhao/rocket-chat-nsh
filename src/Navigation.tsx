import { platform, signal, View, windowSize, type InputRef, type JSX } from "nsh";
import { Input, Popover } from "nsh/base";
import { t } from "nsh/i18n";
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
import { colorTransition } from "./motion";
import type { RoomDialogTab } from "./Rooms";
import { useDismiss } from "./overlay";
import { palette as c } from "./theme";
import { Icon, Tool, useMainPopup } from "./ui";
import { MenuSectionHeading, RailPopupButton, SidebarMenuRow } from "./Sidebar";

export { roomIcon, TabStrip, WorkspaceRail } from "./TabStrip";
export {
  findSidebarOffscreenUnreads,
  groupSidebarRooms,
  hasSidebarRoomMention,
  HomeView,
  isSidebarRoomUnread,
  Sidebar,
  type SidebarOffscreenUnreads,
  type SidebarUnreadTarget,
} from "./Sidebar";
export { SignIn } from "./SignInView";

export function Toolbar(p: {
  children: JSX.Element;
  query: string;
  change: (v: string) => void;
  toggle: () => void;
  onRef: (ref: InputRef) => void;
  open: () => void;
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
  const searchFocused = signal(false);

  useMainPopup(displayOpen, () => displayOpen.set(false));
  useMainPopup(createOpen, () => createOpen.set(false));

  useDismiss(displayOpen, () => displayOpen.set(false), 18);
  useDismiss(createOpen, () => createOpen.set(false), 18);

  // Handle Escape before the global tray shortcut hides the main window.
  useDismiss(
    () => searchFocused() && !!p.query,
    () => p.change(""),
    15,
  );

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
            if (open) {
              createOpen.set(false);
            }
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
              setting="sidebarViewMode"
              label={t("sidebar.extended")}
              radio
              checked={sidebarViewMode() === "extended"}
              action={() => setSidebarViewMode("extended")}
            />

            <SidebarMenuRow
              id="sidebar-view-medium"
              setting="sidebarViewMode"
              label={t("sidebar.medium")}
              radio
              checked={sidebarViewMode() === "medium"}
              action={() => setSidebarViewMode("medium")}
            />

            <SidebarMenuRow
              id="sidebar-view-condensed"
              setting="sidebarViewMode"
              label={t("sidebar.condensed")}
              radio
              checked={sidebarViewMode() === "condensed"}
              action={() => setSidebarViewMode("condensed")}
            />

            <SidebarMenuRow
              id="sidebar-hide-avatars"
              setting="sidebarHideAvatars"
              label={t("sidebar.hideAvatars")}
              checked={sidebarHideAvatars()}
              action={() => setSidebarHideAvatars(!sidebarHideAvatars())}
            />

            <View style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }} />
            <MenuSectionHeading label={t("sidebar.sortBy")} />
            <SidebarMenuRow
              id="sidebar-sort-activity"
              setting="sidebarSortBy"
              label={t("sidebar.activity")}
              radio
              checked={sidebarSortBy() === "activity"}
              action={() => setSidebarSortBy("activity")}
            />

            <SidebarMenuRow
              id="sidebar-sort-alphabetical"
              setting="sidebarSortBy"
              label={t("sidebar.alphabetical")}
              radio
              checked={sidebarSortBy() === "alphabetical"}
              action={() => setSidebarSortBy("alphabetical")}
            />

            <View style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }} />
            <MenuSectionHeading label={t("sidebar.groupBy")} />
            <SidebarMenuRow
              id="sidebar-group-unread"
              setting="sidebarGroupUnread"
              label={t("sidebar.unreadOnTop")}
              checked={sidebarGroupUnread()}
              action={() => setSidebarGroupUnread(!sidebarGroupUnread())}
            />

            <SidebarMenuRow
              id="sidebar-group-favorites"
              setting="sidebarGroupFavorites"
              label={t("sidebar.favorites")}
              checked={sidebarGroupFavorites()}
              action={() => setSidebarGroupFavorites(!sidebarGroupFavorites())}
            />

            <SidebarMenuRow
              id="sidebar-group-types"
              setting="sidebarGroupTypes"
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
            if (open) {
              displayOpen.set(false);
            }
          }}
          placement="bottom"
          align="start"
          offset={4}
          popupStyle={popupStyle()}
          trigger={
            <RailPopupButton
              id="new-room"
              label={t("nav.createNew")}
              icon="plus"
              active={createOpen()}
            />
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
          onFocus={() => searchFocused.set(true)}
          onBlur={() => searchFocused.set(false)}
          onChange={(e) => p.change(e.value)}
          onKeyDown={p.onSearchKeyDown}
          testID="search"
          placeholder={`${t("nav.search")}  (${platform.os === "macos" ? "⌘K" : "Ctrl+K"})`}
          accessibilityLabel={t("nav.search")}
          onSubmit={p.open}
          style={{
            color: "#fcfcfe",
            fontSize: 13,
            height: 29,
            flex: 1,
            placeholderColor: c().railMuted,
          }}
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

      <If when={windowSize().width > 780}>
        <Tool
          rail
          label={t("nav.previous")}
          icon="left"
          tooltipPlacement="bottom"
          action={() => p.go(-1)}
        />

        <Tool
          rail
          label={t("nav.next")}
          icon="right"
          tooltipPlacement="bottom"
          action={() => p.go(1)}
        />
      </If>

      <View style={{ width: windowSize().width > 900 ? 200 : 42, alignItems: "flex-end" }}>
        {p.children}
      </View>
    </View>
  );
}
