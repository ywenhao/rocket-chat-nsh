import {
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  signal,
  Scroll,
  Text,
  View,
  windowSize,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import { currentWindow, Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import { downloadItems, transferProgress } from "./downloads";
import { titleBarHeight, workspaceNavigation } from "./desktop";
import { colorTransition } from "./motion";
import { palette as c } from "./theme";
import { Icon, Tip, Tool, type Glyph } from "./ui";
import { type Room } from "./protocol";
import { unreadLabel } from "./tray";
import type { Workspace } from "./workspace";
import { Badge } from "./Sidebar";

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
  const tabWidth = computed(() => (windowSize().width < 850 ? 148 : 205));
  const tabs = () => workspaceNavigation() === "tabs";
  const keyboard = workspaceFocus(() => p.spaces, p.activate);
  const downloads = computed(() =>
    downloadItems(p.current?.status() === "expired" ? "" : (p.current?.key ?? "")),
  );

  const hasDownloads = computed(() => downloads().length > 0);
  const transfers = computed(() => transferProgress(downloads()), {
    equals: (a, b) =>
      a.active === b.active && a.percent === b.percent && a.unknown === b.unknown,
  });

  const transferText = computed(() =>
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
      .join(" · "),
  );

  const overflow = computed(
    () =>
      p.spaces.length * (tabWidth() + 5) > windowSize().width - 288 - (hasDownloads() ? 96 : 0),
  );

  let strip: ScrollRef | undefined;
  let lastScrolledWorkspace: Workspace | null = null;
  let lastScrolledX = -1;

  effect(() => {
    const index = p.current ? p.spaces.indexOf(p.current) : -1;
    if (index < 0) {
      return;
    }

    const x = overflow()
      ? Math.max(0, (index + 0.5) * (tabWidth() + 5) - (windowSize().width - 288) / 2)
      : 0;

    if (lastScrolledWorkspace === p.current && Math.abs(lastScrolledX - x) < 1) {
      return;
    }

    lastScrolledWorkspace = p.current;
    lastScrolledX = x;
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
        height: titleBarHeight,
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
                  height: titleBarHeight,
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

export function workspaceLabel(w: Workspace) {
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

export function MediaIndicator(p: { w: Workspace }) {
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
