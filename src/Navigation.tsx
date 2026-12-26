import { formatLocalTime } from "./language";
import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  network,
  // Picker,
  platform,
  signal,
  Scroll,
  Text,
  untracked,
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
import { EnterpriseLogin } from "./EnterpriseLogin";
import { parseLoginLink } from "./accountLinks";
import { downloadItems, transferProgress } from "./downloads";
import {
  setSidebarGroupFavorites,
  workspaceNavigation,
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
  dialogBackdrop,
  dialogMotion,
  playShake,
  pressTransition,
  PulseDot,
  springTransform,
} from "./motion";
import type { RoomDialogTab } from "./Rooms";
import { useDismiss } from "./overlay";
import { palette as c, type Theme } from "./theme";
import {
  Action,
  Avatar,
  Icon,
  LanguageSwitch,
  PresenceDot,
  ThemeSwitch,
  Tip,
  Tool,
  useMainPopup,
  type Glyph,
} from "./ui";
import {
  Client,
  type OAuthProvider,
  type PublicWorkspaceMeta,
  type VerificationMethod,
  WorkspaceDestination,
  RequestError,
  type Room,
  type SpotlightResult,
  quoteLink,
  roomBadge,
  combineBadges,
  hasRoomUnread,
  reason,
  workspaceURL,
} from "./protocol";
import type { SidebarGroup } from "./sessions";
import { managed, preferenceSource, type PreferenceKey } from "./preferences";
import { unreadLabel } from "./tray";
import { AccountSetupRequired, Workspace } from "./workspace";
import {
  parseWorkspaceAddresses,
  combineWorkspaceAddresses,
  saveWorkspaceAddresses,
  workspaceAddresses,
  type WorkspaceAddress,
} from "./workspaceAddresses";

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

const workspaceKeys = [
  "Home",
  "End",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
] as const;

function workspaceFocus(spaces: () => Workspace[], activate: (w: Workspace) => void) {
  const refs = new Map<Workspace, ViewRef>();
  function bind(w: Workspace, view: ViewRef) {
    refs.set(w, view);
    cleanup(() => {
      if (refs.get(w) === view) {
        refs.delete(w);
      }
    });
  }

  function move(w: Workspace, key: string) {
    const list = spaces();
    const index = list.indexOf(w);
    if (index < 0 || !workspaceKeys.some((name) => name === key)) {
      return;
    }
    const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? list.length - 1
          : (index + step + list.length) % list.length;
    const target = list[next];
    if (!target || target === w) {
      return;
    }
    activate(target);
    queueMicrotask(() => {
      const view = refs.get(target);
      view?.focus();
      view?.reveal({ horizontal: "nearest", vertical: "nearest", animated: false });
    });
  }

  function select(w: Workspace) {
    if (!w.threadSelection && w.focusedComposerRoom !== w.selected()) {
      refs.get(w)?.focus();
    }
    activate(w);
  }
  return { bind, move, select };
}

export function TabStrip(p: {
  spaces: Workspace[];
  current: Workspace | null;
  adding: boolean;
  activate: (w: Workspace) => void;
  add: () => void;
  move?: (w: Workspace, delta: number) => void;
  remove?: (w: Workspace) => void;
  downloads: () => void;
}) {
  const win = currentWindow();
  const mode = () => win.state()?.mode ?? "normal";
  const controls = ["minimize", "maximize", "close"] as const;
  const tabWidth = () => (windowSize().width < 850 ? 148 : 205);
  const tabs = () => workspaceNavigation() === "tabs";
  const keyboard = workspaceFocus(() => p.spaces, p.activate);
  const downloads = computed(() =>
    downloadItems(p.current?.status() === "expired" ? "" : (p.current?.key ?? "")),
  );
  const transfers = computed(() => transferProgress(downloads()));
  const transferText = () =>
    [
      transfers().percent === null
        ? ""
        : t("downloads.summary", {
            active: transfers().active,
            percent: transfers().percent ?? 0,
          }),
      transfers().unknown ? t("downloads.unknown", { count: transfers().unknown }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const overflow = () =>
    p.spaces.length * (tabWidth() + 5) >
    windowSize().width - 288 - (downloads().length ? 96 : 0);
  let strip: ScrollRef | undefined;
  effect(() => {
    const index = p.current ? p.spaces.indexOf(p.current) : -1;
    if (index < 0) {
      return;
    }
    const x = overflow()
      ? Math.max(0, (index + 0.5) * (tabWidth() + 5) - (windowSize().width - 288) / 2)
      : 0;
    queueMicrotask(() => strip?.scrollTo({ x, animated: false }));
  });
  function listWorkspaces() {
    void Menu.popup(
      p.spaces.map((w) => ({
        label: workspaceLabel(w),
        checked: p.current === w,
        onSelect: () => {
          if (p.spaces.includes(w)) {
            p.activate(w);
          }
        },
      })),
    ).catch(() => {});
  }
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
        ref={(ref) => {
          strip = ref;
        }}
        desktop={{ windowDrag: false }}
        horizontal
        scrollbar={false}
        style={{ flexShrink: 1, minWidth: 0 }}
        contentStyle={{
          flexDirection: "row",
          gap: 5,
          alignItems: "center",
          paddingHorizontal: 5,
        }}
      >
        <Each of={tabs() ? p.spaces : []} key={(workspace) => workspace.key}>
          {(w) => (
            <View
              role="tab"
              focusable
              ref={(ref) => keyboard.bind(w(), ref)}
              captureKeys={workspaceKeys}
              onKeyDown={(e) => {
                if (!e.isComposing) {
                  keyboard.move(w(), e.key);
                }
              }}
              focusStyle={{ borderWidth: 2, borderColor: c().accent }}
              dragValue={{ workspace: w().key }}
              canDrop={(value) =>
                !!value &&
                typeof value === "object" &&
                "workspace" in value &&
                value.workspace !== w().key
              }
              onDrop={({ value }) => {
                if (!value || typeof value !== "object" || !("workspace" in value)) {
                  return;
                }
                const index = p.spaces.findIndex((space) => space.key === value.workspace);
                if (index >= 0) {
                  p.move?.(p.spaces[index], p.spaces.indexOf(w()) - index);
                }
              }}
              onPress={() => keyboard.select(w())}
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
                    {
                      label: t("idle.clearCache"),
                      onSelect: () =>
                        void target.clearOfflineCache().then((ok) => {
                          if (!ok) {
                            target.error.set({ key: "error.saveLocal" });
                          }
                        }),
                    },
                    p.move &&
                      idx > 0 && {
                        label: t("workspace.moveLeft"),
                        onSelect: () => p.move!(target, -1),
                      },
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
              accessibilityLabel={workspaceLabel(w())}
              accessibilityState={{ selected: !p.adding && w() === p.current }}
              tooltip={<Tip text={workspaceLabel(w())} placement="bottom" />}
              style={{
                width: tabWidth(),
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
              <If
                when={w().brandIcon()}
                else={
                  <Icon
                    name="chat"
                    color={
                      w().policy().brandColor || (w() === p.current ? c().accent : c().muted)
                    }
                    size={17}
                  />
                }
              >
                <Image
                  testID="workspace-icon"
                  src={w().brandIcon()}
                  style={{ width: 17, height: 17, objectFit: "contain" }}
                  onError={() => w().brandIcon.set("")}
                />
              </If>
              <Text
                style={{
                  flex: 1,
                  color: c().ink,
                  fontWeight: 500,
                  fontSize: 13,
                  numberOfLines: 1,
                }}
              >
                {(() => {
                  const title = w().displayName();
                  const sameTitle = p.spaces.filter((other) => other.displayName() === title);
                  if (sameTitle.length <= 1) {
                    return title;
                  }
                  const sameHost = sameTitle.filter((other) => other.name === w().name);
                  if (sameHost.length > 1) {
                    return w().me.name + " · " + title;
                  }
                  return title + " · " + w().name;
                })()}
              </Text>
              <MediaIndicator w={w()} />
              <If when={!!w().unread()}>
                <Badge count={w().unread()} />
              </If>
            </View>
          )}
        </Each>
      </Scroll>
      <If when={p.spaces.length > 0 && (!tabs() || overflow())}>
        <Tool
          id="workspace-list"
          label={t("workspace.list")}
          icon="down"
          action={listWorkspaces}
        />
      </If>
      <If when={p.spaces.length > 0}>
        <Tool
          id="add"
          label={p.adding ? t("nav.cancelAdd") : t("nav.add")}
          icon={p.adding ? "close" : "plus"}
          action={p.add}
        />
      </If>
      <View testID="window-drag" style={{ flex: 1, minWidth: 48, height: "100%" }} />
      <If when={downloads().length && !p.adding}>
        <View
          testID="transfer-summary"
          desktop={{ windowDrag: false }}
          role="button"
          accessibilityLabel={t("downloads.recent")}
          onPress={p.downloads}
          tooltip={
            <Tip
              text={[
                transferText(),
                ...downloads()
                  .slice(0, 3)
                  .map((item) => item.name),
              ]
                .filter(Boolean)
                .join("\n")}
            />
          }
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            cursor: "pointer",
            padding: 6,
            borderRadius: 6,
          }}
          hoverStyle={{ backgroundColor: c().hover }}
        >
          <Icon name="download" color={c().accent} size={17} />
          <If when={transfers().active}>
            <Text style={{ color: c().ink, fontSize: 12 }}>
              {[
                transfers().percent === null ? "" : transfers().percent + "%",
                transfers().unknown ? "? × " + transfers().unknown : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </If>
        </View>
      </If>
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

function workspaceLabel(w: Workspace) {
  return [
    w.displayName(),
    "@" + w.me.profile.username,
    w.client.base,
    w.unread() ? unreadLabel(w.unread()) : "",
    ...w.mediaUse
      .details()
      .map(
        (item) =>
          (item.meeting ? t("share.meeting") + " " + item.meeting : t("share.room")) +
          " · " +
          item.sources.map((k) => t(`capture.${k}`)).join(", "),
      ),
  ]
    .filter(Boolean)
    .join(" · ");
}

function MediaIndicator(p: { w: Workspace }) {
  return (
    <If when={p.w.mediaUse.active().length}>
      <View
        testID="workspace-media"
        accessibilityLabel={workspaceLabel(p.w)}
        style={{ flexDirection: "row", gap: 2 }}
      >
        <Each of={p.w.mediaUse.active()}>
          {(device) => (
            <Icon
              name={
                device() === "camera"
                  ? "video"
                  : device() === "screen"
                    ? "monitor"
                    : "microphone"
              }
              color={c().accent}
              size={13}
            />
          )}
        </Each>
      </View>
    </If>
  );
}

export function WorkspaceRail(p: {
  spaces: Workspace[];
  current: Workspace;
  activate: (workspace: Workspace) => void;
  add: () => void;
}) {
  const keyboard = workspaceFocus(() => p.spaces, p.activate);
  return (
    <View
      testID="workspace-rail"
      style={{
        width: 50,
        backgroundColor: c().bar,
        gap: 6,
        alignItems: "center",
        paddingVertical: 8,
      }}
    >
      <Scroll style={{ flex: 1, width: 50 }} contentStyle={{ gap: 6, alignItems: "center" }}>
        <Each of={p.spaces} key={(w) => w.key}>
          {(w) => (
            <View
              testID={"rail-" + w().me.name}
              role="button"
              focusable
              ref={(ref) => keyboard.bind(w(), ref)}
              captureKeys={workspaceKeys}
              onKeyDown={(e) => {
                if (!e.isComposing) {
                  keyboard.move(w(), e.key);
                }
              }}
              focusStyle={{ borderWidth: 2, borderColor: c().accent }}
              accessibilityState={{ selected: w() === p.current }}
              accessibilityLabel={workspaceLabel(w())}
              tooltip={<Tip text={workspaceLabel(w())} />}
              onPress={() => keyboard.select(w())}
              style={{
                width: 38,
                height: 38,
                backgroundColor:
                  p.current === w() ? w().policy().brandColor || c().solid : c().railHover,
                borderRadius: 10,
                justifyContent: "center",
                alignItems: "center",
                cursor: "pointer",
              }}
            >
              <If
                when={w().brandIcon()}
                else={
                  <Text style={{ fontSize: 14, color: c().railText, fontWeight: 700 }}>
                    {Array.from(w().displayName()).slice(0, 2).join("").toUpperCase()}
                  </Text>
                }
              >
                <Image
                  src={w().brandIcon()}
                  style={{ width: 27, height: 27, objectFit: "contain" }}
                  onError={() => w().brandIcon.set("")}
                />
              </If>
              <MediaIndicator w={w()} />
              <If when={!!w().unread()}>
                <View style={{ position: "absolute", right: -3, top: -3 }}>
                  <Badge count={w().unread()} />
                </View>
              </If>
            </View>
          )}
        </Each>
      </Scroll>
      <Tool id="rail-add" icon="plus" label={t("nav.add")} action={p.add} />
    </View>
  );
}

function Badge(p: { count: number | "dot"; tone?: "danger" | "warning" | "muted" }) {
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

export function groupSidebarRooms(
  rooms: Room[],
  custom: SidebarGroup[] = [],
  searching = false,
): SidebarBlock[] {
  const list = [...rooms];
  if (sidebarSortBy() === "alphabetical") {
    list.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    list.sort((a, b) => (b.lastMessageTime ?? 0) - (a.lastMessageTime ?? 0));
  }
  const out: SidebarBlock[] = [];
  const claimed = new Set<string>();
  for (const group of custom) {
    const ids = new Set(group.roomIds);
    const matching = list.filter((room) => !claimed.has(room.id) && ids.has(room.id));
    if (!searching || matching.length) {
      out.push({ section: `custom/${group.id}`, rooms: matching, group });
    }
    for (const room of matching) {
      claimed.add(room.id);
    }
  }
  if (sidebarGroupUnread()) {
    const unread = list.filter((r) => !claimed.has(r.id) && isSidebarRoomUnread(r));
    if (unread.length) {
      out.push({ section: "unread", rooms: unread });
      for (const r of unread) {
        claimed.add(r.id);
      }
    }
  }
  if (sidebarGroupFavorites()) {
    const favs = list.filter((r) => !claimed.has(r.id) && r.favorite);
    if (favs.length) {
      out.push({ section: "favorites", rooms: favs });
      for (const r of favs) {
        claimed.add(r.id);
      }
    }
  }
  const remaining = list.filter((r) => !claimed.has(r.id));
  if (sidebarGroupTypes()) {
    for (const section of typedSections) {
      const subset = remaining.filter((r) => r.section === section);
      if (subset.length) {
        out.push({ section, rooms: subset });
      }
    }
  } else if (remaining.length) {
    out.push({ section: "conversations", rooms: remaining });
  }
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
  const info = () => p.workspace.peerStatusOf(p.room);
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
  account: () => void;
}) {
  const folded = signal<string[]>([]);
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
    layoutTick.update((n) => n + 1);
  });

  const laidOutRooms = computed(() => {
    if (layoutTick() < 0) {
      return { items: [], totalHeight: 0 };
    }
    const rowHeight =
      sidebarViewMode() === "extended" ? 52 : sidebarViewMode() === "condensed" ? 30 : 39;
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
          smoothWheel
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
                      layoutTick.update((n) => n + 1);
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
                                roomFrames.set(id, {
                                  y: e.bounds.origin.y,
                                  h: e.bounds.size.height,
                                });
                                layoutTick.update((n) => n + 1);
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
                            />
                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                              <Text
                                style={{
                                  fontSize: sidebarViewMode() === "condensed" ? 13 : 14,
                                  numberOfLines: 1,
                                  color:
                                    active() || isSidebarRoomUnread(room())
                                      ? "#fff"
                                      : room().muted
                                        ? c().railMuted
                                        : c().railText,
                                  fontWeight:
                                    active() || isSidebarRoomUnread(room()) ? 600 : 400,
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
        role="button"
        onPress={p.account}
        style={{
          padding: 16,
          gap: 8,
          borderTopWidth: 1,
          borderTopColor: c().divider,
          cursor: "pointer",
        }}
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
            active={
              p.workspace.status() === "connecting" || p.workspace.status() === "reconnecting"
            }
          />
          <Text style={{ color: c().railText, fontSize: 12, numberOfLines: 1, flex: 1 }}>
            {p.workspace.me.name +
              "  ·  " +
              (p.workspace.disconnectCause()
                ? t(
                    p.workspace.disconnectCause() === "server"
                      ? "error.serverRejected"
                      : "error.reconnectFailed",
                  )
                : t(`status.${p.workspace.status()}`))}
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
  initialUsername?: string;
  connected: (w: Workspace) => void;
  cancel?: () => void;
}) {
  const address = signal(p.initial);
  const usingLink = signal(false);
  const oneTime = signal("");
  const user = signal(p.initialUsername ?? "");
  const password = signal("");
  const twoFactor = signal<"totp" | "email" | null>(null);
  const code = signal("");
  const codeSent = signal(false);
  const resending = signal(false);
  const enterprise = signal<{ base: string; service: OAuthProvider } | null>(null);
  const settingsLoading = signal(false);
  let registeringAdmin = false;
  const ssoProviders = signal<OAuthProvider[]>([]);
  const authMode = signal<"login" | "register" | "forgot">("login");
  const regName = signal("");
  const regEmail = signal("");
  const invite = signal("");
  const regReason = signal("");
  const custom = signal<Record<string, string>>({});
  const destination = signal("");
  const addresses = signal<WorkspaceAddress[]>([]);
  const preview = signal<WorkspaceAddress[]>([]);
  let metadataClient: Client | undefined;
  const setup = signal<AccountSetupRequired | null>(null);
  const setupName = signal("");
  const newPassword = signal("");
  const confirmPassword = signal("");
  const proof = signal("");
  const method = signal<VerificationMethod | null>(null);
  const authInfo = signal("");
  const publicMeta = signal<PublicWorkspaceMeta | null>(null);
  const legalModal = signal<{ title: string; body: string } | null>(null);
  const pendingAction = signal<
    "login" | "addresses" | "setup" | "link" | "register" | "forgot" | null
  >(null);
  const busy = () => pendingAction() !== null;
  const signingIn = () => pendingAction() === "login";
  const error = signal<Notice | null>(null);
  const cardMotion = cardEnterMotion();
  effect(() => {
    if (error()) {
      playShake(cardMotion);
    }
  });
  let username: InputRef | undefined;
  let secret: InputRef | undefined;
  let cancelled = false;
  void workspaceAddresses().then((entries) => {
    if (!cancelled) {
      addresses.set(entries);
    }
  });
  function clearSetup() {
    const pending = setup();
    setup.set(null);
    newPassword.set("");
    confirmPassword.set("");
    setupName.set("");
    proof.set("");
    method.set(null);
    if (pending) {
      void pending.client.logout().catch(() => {});
    }
  }

  function changeAddress(value: string) {
    metadataClient?.dispose();
    metadataClient = undefined;
    oneTime.set("");
    usingLink.set(false);
    address.set(value);
    enterprise.set(null);
    registeringAdmin = false;
    ssoProviders.set([]);
    publicMeta.set(null);
    legalModal.set(null);
    settingsLoading.set(false);
    authInfo.set("");
    error.set(null);
    destination.set("");
    invite.set("");
    regReason.set("");
    custom.set({});
    password.set("");
    code.set("");
    twoFactor.set(null);
  }

  /* Workspace import is temporarily hidden on the sign-in page.
  async function importAddresses() {
    if (busy()) return;
    pendingAction.set("addresses");
    error.set(null);
    try {
      const [item] = await Picker.pickFiles({
        filters: [{ name: "JSON", extensions: ["json"] }],
        maxSize: 1024 * 1024,
      });
      if (cancelled || !item) return;
      if (!item.file) throw new RequestError(0, "error.fileRead");
      const entries = parseWorkspaceAddresses(await item.file.text());
      if (!entries.length) throw new RequestError(0, "error.addressImport");
      if (!cancelled) preview.set(entries);
    } catch (e) {
      if (!cancelled) error.set(reason(e));
    } finally {
      if (!cancelled) pendingAction.set(null);
    }
  }
  */
  async function saveAddresses(entries: WorkspaceAddress[]) {
    if (busy()) {
      return;
    }
    pendingAction.set("addresses");
    try {
      const clean = combineWorkspaceAddresses(
        parseWorkspaceAddresses(JSON.stringify(entries.filter((item) => !item.policy))),
      );
      await saveWorkspaceAddresses(clean);
      if (!cancelled) {
        addresses.set(clean);
        preview.set([]);
      }
    } catch {
      if (!cancelled) {
        error.set({ key: "error.saveLocal" });
      }
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }

  async function completeSetup() {
    const pending = setup();
    if (!pending || busy()) {
      return;
    }
    const changePassword = pending.identity.requirePasswordChange;
    if (changePassword && (!newPassword() || newPassword() !== confirmPassword())) {
      return error.set({ key: "error.passwordMismatch" });
    }
    if (!changePassword && !setupName().trim()) {
      return;
    }
    const verification = method();
    if (verification && !proof()) {
      return;
    }
    pendingAction.set("setup");
    error.set(null);
    try {
      await pending.client.updateInfo(
        changePassword ? { newPassword: newPassword() } : { username: setupName().trim() },
        verification ? { method: verification, code: proof() } : undefined,
      );
      if (cancelled) {
        return;
      }
      const workspace = await Workspace.finishSetup(pending.client);
      if (cancelled) {
        workspace.close();
        return;
      }
      setup.set(null);
      clearSetup();
      p.connected(workspace);
    } catch (e) {
      if (cancelled) {
        return;
      }
      if (e instanceof AccountSetupRequired) {
        setup.set(e);
        method.set(null);
        newPassword.set("");
        confirmPassword.set("");
      } else if (e instanceof RequestError && e.challenge) {
        method.set(e.challenge);
        if (verification) {
          error.set(reason(e));
        }
      } else {
        if (e instanceof RequestError && e.status === 401) {
          clearSetup();
        }
        error.set(reason(e));
      }
      proof.set("");
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }
  useDismiss(
    () => !!legalModal(),
    () => legalModal.set(null),
    25,
  );
  cleanup(() => {
    cancelled = true;
    metadataClient?.dispose();
    clearSetup();
    password.set("");
    code.set("");
    oneTime.set("");
  });
  function switchAuthMode(next: "login" | "register" | "forgot", firstAdmin = false) {
    registeringAdmin = firstAdmin;
    batch(() => {
      oneTime.set("");
      usingLink.set(false);
      authMode.set(next);
      password.set("");
      invite.set("");
      custom.set({});
      regReason.set("");
      destination.set("");
      error.set(null);
      authInfo.set("");
      if (next !== "forgot" && !publicMeta()) {
        loadSignInOptions();
      }
    });
  }
  const disabled = () =>
    busy() ||
    !!destination() ||
    !!setup() ||
    !address().trim() ||
    !user().trim() ||
    !password() ||
    (twoFactor() !== null && !code().trim());
  const registerDisabled = () =>
    busy() ||
    settingsLoading() ||
    !address().trim() ||
    !regName().trim() ||
    !user().trim() ||
    !regEmail().trim() ||
    !password() ||
    publicMeta()?.registrationForm === "Disabled" ||
    (publicMeta()?.registrationForm === "Secret URL" && !invite().trim()) ||
    !!publicMeta()?.customFields.some((field) => {
      const value = custom()[field.key]?.trim() || "";
      return (
        (!value && field.required) ||
        (!!value && (value.length < field.min || (!!field.max && value.length > field.max))) ||
        (!!value && !!field.options.length && !field.options.includes(value))
      );
    });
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

  async function submitLink() {
    if (busy() || !usingLink() || !address().trim()) {
      return;
    }
    const link = parseLoginLink(oneTime(), address());
    if (!link) {
      error.set({ key: "error.invalidLoginLink" });
      return;
    }
    error.set(null);
    pendingAction.set("link");
    oneTime.set("");
    try {
      const workspace = await Workspace.signInWithLink(address(), link);
      if (cancelled) {
        workspace.close();
        await workspace.client.logout();
        return;
      }
      p.connected(workspace);
    } catch (e) {
      if (cancelled) {
        if (e instanceof AccountSetupRequired) {
          void e.client
            .logout()
            .catch(() => {})
            .finally(() => e.client.dispose());
        }
      } else {
        if (e instanceof AccountSetupRequired) {
          usingLink.set(false);
          setup.set(e);
        } else {
          error.set(
            e instanceof WorkspaceDestination ? { key: "error.invalidLoginLink" } : reason(e),
          );
        }
      }
    } finally {
      pendingAction.set(null);
    }
  }

  async function login() {
    if (disabled() || usingLink()) {
      return;
    }
    pendingAction.set("login");
    error.set(null);
    let keepSecretFor2FA = false;
    try {
      const workspace = await Workspace.open(
        address(),
        user(),
        password(),
        twoFactor() ? code().trim() : undefined,
        undefined,
        publicMeta()?.ldap ? "ldap" : publicMeta()?.crowd ? "crowd" : undefined,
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
      if (cancelled) {
        if (e instanceof AccountSetupRequired) {
          void e.client
            .logout()
            .catch(() => {})
            .finally(() => e.client.dispose());
        }
      } else {
        if (e instanceof WorkspaceDestination) {
          destination.set(e.base);
        } else if (e instanceof AccountSetupRequired) {
          setup.set(e);
        } else if (
          e instanceof RequestError &&
          (e.challenge === "totp" || e.challenge === "email")
        ) {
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
        pendingAction.set(null);
        if (!keepSecretFor2FA) {
          password.set("");
          code.set("");
          twoFactor.set(null);
        }
      });
    }
  }

  async function resendEmailCode() {
    if (resending() || !address().trim() || !user().trim()) {
      return;
    }
    resending.set(true);
    error.set(null);
    codeSent.set(false);
    try {
      const client = new Client(workspaceURL(address()));
      await client.sendLoginEmailCode(user());
      if (!cancelled) {
        codeSent.set(true);
      }
    } catch (e) {
      if (!cancelled) {
        error.set(reason(e));
      }
    } finally {
      if (!cancelled) {
        resending.set(false);
      }
    }
  }

  // Fetch only after the user confirms an address, never for partially typed hosts.
  function loadSignInOptions() {
    if (cancelled || metadataClient || !address().trim() || authMode() === "forgot") {
      return;
    }
    let base: string;
    try {
      base = workspaceURL(address());
    } catch (e) {
      if (authMode() === "register") {
        error.set(reason(e));
      }
      return;
    }
    const client = new Client(base);
    metadataClient = client;
    const current = () => !cancelled && metadataClient === client;
    settingsLoading.set(true);
    // A slow or unavailable provider list must not hold up password login or registration.
    const providers = client.oauthProviders().then((list) => {
      if (current()) {
        ssoProviders.set(list.filter(({ name }) => name !== "ldap" && name !== "crowd"));
      }
    });
    const settings = client
      .publicSettings()
      .then((meta) => {
        if (current()) {
          publicMeta.set(meta);
        }
      })
      .finally(() => {
        if (current()) {
          settingsLoading.set(false);
        }
      });
    void Promise.allSettled([providers, settings]).then((results) => {
      if (current() && results.some((result) => result.status === "rejected")) {
        metadataClient = undefined;
      }
    });
  }

  function selectAddress(value: string) {
    changeAddress(value);
    loadSignInOptions();
  }
  effect(() => {
    const initial = p.initial;
    if (initial) {
      untracked(() => selectAddress(initial));
    }
  });

  async function submitRegister() {
    if (registerDisabled()) {
      return;
    }
    pendingAction.set("register");
    error.set(null);
    authInfo.set("");
    try {
      const client = new Client(workspaceURL(address()));
      const meta = publicMeta();
      if (registeringAdmin) {
        const status = await client.publicSettings();
        if (cancelled) {
          return;
        }
        if (status.setupWizard !== "pending") {
          publicMeta.set(status);
          switchAuthMode("login");
          throw new RequestError(409, "error.staleSetup");
        }
      }
      const result = await client.registerUser({
        name: regName().trim(),
        username: user().trim(),
        email: regEmail().trim(),
        pass: password(),
        ...(invite().trim() ? { secret: invite().trim() } : {}),
        ...(regReason().trim() ? { reason: regReason().trim() } : {}),
        ...(meta?.customFields.length
          ? {
              customFields: Object.fromEntries(
                meta.customFields.map((f) => [f.key, custom()[f.key]?.trim() || ""]),
              ),
            }
          : {}),
      });
      if (!cancelled) {
        if (meta?.setupWizard === "pending") {
          publicMeta.set({ ...meta, setupWizard: "in_progress" });
        }
        const approve = result.user?.active === false || meta?.approval;
        const verify =
          meta?.verification && !result.user?.emails?.some((mail) => mail.verified);
        authInfo.set(
          [approve ? t("login.approve") : "", verify ? t("login.verify") : ""]
            .filter(Boolean)
            .join(" ") || t("login.registered"),
        );
        invite.set("");
        password.set("");
        custom.set({});
        regReason.set("");
        regName.set("");
        regEmail.set("");
        authMode.set("login");
      }
    } catch (e) {
      if (!cancelled) {
        error.set(reason(e));
      }
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }

  async function submitForgot() {
    if (busy() || !address().trim() || !regEmail().trim()) {
      return;
    }
    pendingAction.set("forgot");
    error.set(null);
    authInfo.set("");
    try {
      const client = new Client(workspaceURL(address()));
      await client.forgotPassword(regEmail());
      if (!cancelled) {
        authInfo.set(t("login.resetSent"));
        regEmail.set("");
        authMode.set("login");
        if (!publicMeta()) {
          loadSignInOptions();
        }
      }
    } catch (e) {
      if (!cancelled) {
        error.set(reason(e));
      }
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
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
        contentStyle={{
          alignItems: "center",
          paddingVertical:
            windowSize().height > (authMode() === "register" ? 820 : 650) ? 64 : 14,
        }}
      >
        <View
          style={{
            width: 410,
            padding: 24,
            backgroundColor: c().paper,
            borderWidth: 1,
            borderColor: c().border,
            borderRadius: 14,
            gap: authMode() === "register" ? 8 : 11,
            ...cardMotion.style,
          }}
        >
          <Icon name="chat" size={32} color={c().accent} />
          <Text style={{ fontWeight: 700, fontSize: 22, color: c().ink }}>
            {t("login.connect")}
          </Text>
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
                  <Text style={{ fontSize: 12, color: c().accent }}>
                    {t("extra.offlineNotice")}
                  </Text>
                </View>
              );
            }}
          </If>
          <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
            {t("login.address")}
          </Text>
          <Input
            value={address()}
            onChange={(e) => changeAddress(e.value)}
            testID="server"
            accessibilityLabel={t("login.address")}
            placeholder="https://chat.example.com"
            autoFocus
            readonly={busy() || twoFactor() !== null || !!setup()}
            autoCapitalize="none"
            autoCorrect={false}
            onBlur={loadSignInOptions}
            onSubmit={() => {
              if (authMode() === "forgot") {
                void submitForgot();
              } else {
                loadSignInOptions();
                username?.focus();
              }
            }}
            style={field()}
            focusStyle={{ borderColor: c().accent }}
          />
          <If when={!usingLink() && !setup() && twoFactor() === null && authMode() === "login"}>
            <If when={ssoProviders().length > 0}>
              <View
                testID="sso-providers"
                style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
              >
                <Each of={ssoProviders()} key={(item) => item.name}>
                  {(item) => (
                    <Action
                      id={"sso-" + item().name}
                      label={item().label}
                      disabled={busy()}
                      action={() =>
                        enterprise.set({ base: workspaceURL(address()), service: item() })
                      }
                    />
                  )}
                </Each>
              </View>
            </If>
            <If when={publicMeta()?.setupWizard}>
              <Text testID="setup-intro" style={{ fontSize: 13, color: c().infoText }}>
                {t(publicMeta()?.setupWizard === "pending" ? "deploy.first" : "deploy.resume")}
              </Text>
              <If when={publicMeta()?.setupWizard === "pending"}>
                <Action
                  id="setup-first"
                  label={t("deploy.register")}
                  disabled={busy()}
                  action={() => switchAuthMode("register", true)}
                />
              </If>
            </If>
            <If when={publicMeta()?.ldap}>
              <Text style={{ color: c().muted, fontSize: 13 }}>{t("login.ldap")}</Text>
            </If>
            <If when={preview().length}>
              <Each of={preview()} key={(entry) => entry.url}>
                {(entry) => (
                  <Text style={{ fontSize: 12, color: c().ink }}>
                    {entry().title} · {entry().url}
                  </Text>
                )}
              </Each>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Action
                  id="addresses-save"
                  primary
                  label={t("login.saveSites")}
                  disabled={busy()}
                  action={() => void saveAddresses([...addresses(), ...preview()])}
                />
                <Action
                  label={t("message.cancel")}
                  disabled={busy()}
                  action={() => preview.set([])}
                />
              </View>
            </If>
            <Each of={addresses()} key={(entry) => entry.url}>
              {(entry, index) => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    role="button"
                    testID={"address-select-" + index()}
                    onPress={() => {
                      if (!busy()) {
                        selectAddress(entry().url);
                      }
                    }}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      cursor: "pointer",
                      padding: 6,
                      borderRadius: 6,
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: c().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {entry().title}
                    </Text>
                    <Text style={{ fontSize: 12, color: c().muted }}>{entry().url}</Text>
                  </View>
                  <If
                    when={entry().policy}
                    else={
                      <Action
                        id={"address-remove-" + index()}
                        label={t("login.forgetSite")}
                        disabled={busy()}
                        action={() =>
                          void saveAddresses(
                            addresses().filter((site) => site.url !== entry().url),
                          )
                        }
                      />
                    }
                  >
                    <Text style={{ fontSize: 12, color: c().muted }}>
                      {t(entry().policy === "installed" ? "prefs.installed" : "prefs.managed")}
                    </Text>
                  </If>
                </View>
              )}
            </Each>
            {/*
            <View style={{ flexDirection: "row" }}>
              <Action
                id="addresses-import"
                label={t("login.importSites")}
                disabled={busy()}
                action={() => void importAddresses()}
              />
            </View>
            */}
          </If>
          <If when={destination()}>
            <Text style={{ fontSize: 13, color: c().ink }}>{t("login.siteChanged")}</Text>
            <Text
              testID="destination-url"
              style={{ fontSize: 14, fontWeight: 600, color: c().ink }}
            >
              {destination()}
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Action
                id="destination-confirm"
                primary
                label={t("login.confirmSite")}
                action={() => selectAddress(destination())}
              />
              <Action label={t("message.cancel")} action={() => destination.set("")} />
            </View>
          </If>
          <If when={setup()}>
            {(pending) => (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 14, color: c().ink }}>
                  {t(
                    pending().identity.requirePasswordChange
                      ? "login.changeRequired"
                      : "login.userSetup",
                  )}
                </Text>
                <If
                  when={pending().identity.requirePasswordChange}
                  else={
                    <Input
                      testID="setup-name"
                      accessibilityLabel={t("login.user")}
                      placeholder={t("login.user")}
                      value={setupName()}
                      onChange={({ value }) => setupName.set(value)}
                      readonly={busy()}
                      style={field()}
                    />
                  }
                >
                  <Input
                    testID="setup-password"
                    accessibilityLabel={t("account.newPassword")}
                    masked
                    autoComplete="off"
                    placeholder={t("account.newPassword")}
                    value={newPassword()}
                    onChange={({ value }) => newPassword.set(value)}
                    readonly={busy()}
                    style={field()}
                  />
                  <Input
                    testID="setup-confirm"
                    accessibilityLabel={t("account.confirm")}
                    masked
                    autoComplete="off"
                    placeholder={t("account.confirm")}
                    value={confirmPassword()}
                    onChange={({ value }) => confirmPassword.set(value)}
                    readonly={busy()}
                    style={field()}
                  />
                </If>
                <If when={method()}>
                  <Input
                    testID="setup-proof"
                    accessibilityLabel={t(
                      method() === "password" ? "login.password" : "login.twoFactorCode",
                    )}
                    masked
                    autoComplete="off"
                    placeholder={t(
                      method() === "password" ? "login.password" : "login.twoFactorCode",
                    )}
                    value={proof()}
                    onChange={({ value }) => proof.set(value)}
                    readonly={busy()}
                    style={field()}
                  />
                </If>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Action
                    id="setup-finish"
                    primary
                    label={t("security.confirm")}
                    disabled={busy()}
                    action={() => void completeSetup()}
                  />
                  <Action
                    id="setup-cancel"
                    label={t("message.cancel")}
                    disabled={busy()}
                    action={() => {
                      clearSetup();
                      error.set(null);
                    }}
                  />
                </View>
              </View>
            )}
          </If>
          <If when={twoFactor() === null && authMode() === "register"}>
            <If when={publicMeta()?.registrationForm === "Disabled"}>
              <Text style={{ color: c().muted, fontSize: 13 }}>
                {t("login.registrationDisabled")}
              </Text>
            </If>
            <If
              when={
                publicMeta()?.registrationForm === "Secret URL" ||
                !publicMeta()?.registrationForm
              }
            >
              <Input
                testID="register-invite"
                accessibilityLabel={t("login.secret")}
                masked
                autoComplete="off"
                placeholder={t("login.secret")}
                value={invite()}
                onChange={({ value }) => invite.set(value)}
                readonly={busy()}
                style={field()}
              />
            </If>
            <If when={publicMeta()?.approval}>
              <Input
                testID="register-reason"
                accessibilityLabel={t("login.reason")}
                placeholder={t("login.reason")}
                value={regReason()}
                onChange={({ value }) => regReason.set(value)}
                readonly={busy()}
                style={field()}
              />
            </If>
            <Each of={publicMeta()?.customFields || []} key={(f) => f.key}>
              {(f) => (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: c().text, fontSize: 13 }}>
                    {f().label}
                    {f().required ? " *" : ""}
                  </Text>
                  <If
                    when={f().options.length}
                    else={
                      <Input
                        testID={"register-custom-" + f().key}
                        accessibilityLabel={f().label}
                        readonly={busy()}
                        value={custom()[f().key] || ""}
                        onChange={({ value }) => custom.set({ ...custom(), [f().key]: value })}
                        style={field()}
                      />
                    }
                  >
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={f().options} key={(option) => option}>
                        {(option) => (
                          <Action
                            id={"register-option-" + f().key + "-" + option()}
                            disabled={busy()}
                            primary={custom()[f().key] === option()}
                            label={option()}
                            action={() => custom.set({ ...custom(), [f().key]: option() })}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("account.name")}
            </Text>
            <Input
              testID="register-name"
              accessibilityLabel={t("account.name")}
              value={regName()}
              onChange={(e) => regName.set(e.value)}
              readonly={busy()}
              style={field()}
            />
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("account.email")}
            </Text>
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
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("account.email")}
            </Text>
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
          <If when={usingLink()}>
            <Text style={{ fontSize: 13, color: c().text }}>{t("login.linkPrompt")}</Text>
            <Input
              testID="login-link-input"
              masked
              value={oneTime()}
              onChange={(e) => oneTime.set(e.value)}
              readonly={busy()}
              autoCorrect={false}
              autoCapitalize="none"
              accessibilityLabel={t("login.loginLink")}
              style={field()}
            />
            <Text style={{ fontSize: 13, color: c().text }}>
              {t("login.linkSite", { site: address() })}
            </Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Action
                id="login-link-confirm"
                primary
                label={t("security.confirm")}
                action={() => void submitLink()}
                disabled={busy() || !oneTime().trim()}
              />
              <Action
                id="login-link-cancel"
                label={t("message.cancel")}
                disabled={busy()}
                action={() => switchAuthMode("login")}
              />
            </View>
          </If>
          <If
            when={!usingLink() && !setup() && twoFactor() === null && authMode() !== "forgot"}
          >
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("login.user")}
            </Text>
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
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("login.password")}
            </Text>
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
          <If
            when={
              authMode() === "register" &&
              (publicMeta()?.terms || publicMeta()?.privacy || publicMeta()?.legal)
            }
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <If when={publicMeta()?.terms}>
                <Action
                  id="legal-terms"
                  label={t("login.terms")}
                  action={() =>
                    legalModal.set({ title: t("login.terms"), body: publicMeta()!.terms })
                  }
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
                  action={() =>
                    legalModal.set({ title: t("login.legal"), body: publicMeta()!.legal })
                  }
                />
              </If>
            </View>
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
                <Action
                  id="cancel-2fa"
                  label={t("login.back")}
                  disabled={busy()}
                  action={cancelTwoFactor}
                />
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
          <If when={!setup() && !usingLink()}>
            <If
              when={authMode() === "login"}
              else={
                <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                  <Action
                    label={t("login.back")}
                    disabled={busy()}
                    action={() => switchAuthMode("login")}
                  />
                  <Action
                    id={authMode() === "register" ? "register-submit" : "forgot-submit"}
                    primary
                    disabled={authMode() === "register" ? registerDisabled() : forgotDisabled()}
                    label={t(authMode() === "register" ? "login.register" : "login.sendReset")}
                    action={() =>
                      void (authMode() === "register" ? submitRegister() : submitForgot())
                    }
                  />
                </View>
              }
            >
              <Action
                id="connect"
                primary
                loading={signingIn()}
                label={
                  signingIn()
                    ? t("login.submitting")
                    : twoFactor() !== null
                      ? t("login.verifyLogin")
                      : t("login.signIn")
                }
                disabled={disabled()}
                action={login}
              />
            </If>
          </If>
          <If
            when={
              !usingLink() &&
              !setup() &&
              twoFactor() === null &&
              authMode() === "login" &&
              address().trim()
            }
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 }}>
              {/*
                <Action
                  id="open-login-link"
                  label={t("login.loginLink")}
                  disabled={busy() || settingsLoading()}
                  action={() => {
                    switchAuthMode("login");
                    usingLink.set(true);
                  }}
                />
                <Action
                  id="check-sso"
                  label={t("login.checkSso")}
                  disabled={settingsLoading() || busy()}
                  action={loadSignInOptions}
                />
                */}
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
          </If>
        </View>
      </Scroll>
      <If when={enterprise()}>
        {(request) => (
          <EnterpriseLogin
            base={request().base}
            service={request().service}
            connected={p.connected}
            setup={(value) => setup.set(value)}
            close={() => enterprise.set(null)}
          />
        )}
      </If>
      <If when={legalModal()}>
        {(doc) => {
          const dlg = dialogMotion();
          const backdrop = dialogBackdrop("#0b122090");
          return (
            <Dialog
              testID="legal-dialog"
              animation="none"
              accessibilityLabel={doc().title}
              onOpenChange={({ open }) => {
                if (!open) {
                  legalModal.set(null);
                }
              }}
              backdropStyle={backdrop}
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
                <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
                  {doc().title}
                </Text>
                <Tool
                  id="legal-close"
                  icon="close"
                  label={t("message.cancel")}
                  action={() => legalModal.set(null)}
                />
              </View>
              <Scroll smoothWheel style={{ flex: 1 }} contentStyle={{ padding: 16 }}>
                <View selectable>
                  <Text style={{ fontSize: 13, lineHeight: 20, color: c().text }}>
                    {doc().body}
                  </Text>
                </View>
              </Scroll>
            </Dialog>
          );
        }}
      </If>
    </View>
  );
}
