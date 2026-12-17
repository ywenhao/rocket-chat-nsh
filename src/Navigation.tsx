import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  network,
  openUrl,
  signal,
  Scroll,
  Text,
  View,
  windowSize,
  type InputRef,
  type JSX,
  type ViewRef,
} from "nsh";
import { Dialog, Input } from "nsh/base";
import { currentWindow, Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import { clearWorkspaceCache } from "./cache";
import { sidebarExtended } from "./desktop";
import { noticeText, type Language, type Notice } from "./language";
import {
  animateLayout,
  bannerMotion,
  cardEnterMotion,
  colorTransition,
  dialogMotion,
  playShake,
  PulseDot,
  springTransform,
} from "./motion";
import { useDismiss } from "./overlay";
import { palette as c, type Theme } from "./theme";
import { Action, Avatar, Icon, LanguageSwitch, ThemeSwitch, Tool, type Glyph } from "./ui";
import {
  Client,
  type OAuthProvider,
  type PublicWorkspaceMeta,
  RequestError,
  type Room,
  reason,
  workspaceURL,
} from "./protocol";
import { unreadLabel } from "./tray";
import { Workspace } from "./workspace";

export function roomIcon(room: Room): Glyph {
  return room.section === "teams"
    ? "team"
    : room.section === "direct"
      ? "user"
      : room.private
        ? "lock"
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
              tooltip={w().client.base + " · " + w().me.name}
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
                {p.spaces.filter((other) => other.name === w().name).length > 1
                  ? w().me.name + " · " + w().name
                  : w().name}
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
                tooltip={label()}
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

function Badge(p: { count: number | "dot" }) {
  return (
    <View
      accessibilityLabel={unreadLabel(p.count)}
      style={{
        backgroundColor: "#d52958",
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

export function Toolbar(p: {
  children: JSX.Element;
  query: string;
  change: (v: string) => void;
  toggle: () => void;
  onRef: (ref: InputRef) => void;
  open: () => void;
  go: (by: number) => void;
  refresh: () => void;
  createRoom: () => void;
  openDirectory?: () => void;
}) {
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
          width: windowSize().width > 900 ? 260 : 136,
          alignItems: "center",
        }}
      >
        <Tool id="toggle" rail label={t("nav.toggle")} icon="menu" action={p.toggle} />
        <Tool id="refresh" rail label={t("nav.refreshAll")} icon="refresh" action={p.refresh} />
        <Tool id="new-room" rail label={t("rooms.title")} icon="plus" action={p.createRoom} />
        <If when={p.openDirectory}>
          {(open) => <Tool id="directory" rail label={t("directory.title")} icon="team" action={open()} />}
        </If>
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
          testID="search"
          placeholder={t("nav.search") + "  (Ctrl+K)"}
          accessibilityLabel={t("nav.search")}
          onSubmit={p.open}
          style={{ color: "#fcfcfe", fontSize: 13, height: 29, flex: 1, placeholderColor: c().railMuted }}
        />
        <If when={p.query}>
          <Tool rail label={t("nav.clear")} icon="close" action={() => p.change("")} />
        </If>
      </View>
      <If when={windowSize().width > 780}>
        <Tool rail label={t("nav.previous")} icon="left" action={() => p.go(-1)} />
        <Tool rail label={t("nav.next")} icon="right" action={() => p.go(1)} />
      </If>
      <View style={{ width: windowSize().width > 900 ? 200 : 42, alignItems: "flex-end" }}>{p.children}</View>
    </View>
  );
}

const sections = ["favorites", "teams", "channels", "direct"] as const;

export function Sidebar(p: {
  workspace: Workspace;
  rooms: Room[];
  query: string;
  choose: (id: string) => void;
  account: () => void;
}) {
  const folded = signal<string[]>([]);
  const unreadOnly = signal(false);
  const visibleRooms = computed(() =>
    unreadOnly() ? p.rooms.filter((r) => r.unread > 0 || r.alert) : p.rooms,
  );
  const groups = computed(() =>
    sections
      .map((section) => ({
        section,
        rooms: visibleRooms().filter((room) =>
          section === "favorites" ? room.favorite : room.section === section && !room.favorite,
        ),
      }))
      .filter((group) => group.rooms.length),
  );
  return (
    <View
      testID="sidebar"
      style={{ width: windowSize().width > 1000 ? 280 : 224, backgroundColor: c().rail }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingTop: 6,
          paddingBottom: 2,
        }}
      >
        <View
          role="button"
          testID="filter-unread"
          onPress={() => unreadOnly.set(!unreadOnly())}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 6,
            cursor: "pointer",
            backgroundColor: unreadOnly() ? c().railActive : "transparent",
            ...colorTransition(130),
          }}
          hoverStyle={{ backgroundColor: c().railHover }}
        >
          <Icon name="unread" size={13} color={unreadOnly() ? "#ffffff" : c().railMuted} />
          <Text style={{ fontSize: 11, fontWeight: 600, color: unreadOnly() ? "#ffffff" : c().railMuted }}>
            {t("nav.unreadOnly")}
          </Text>
        </View>
      </View>
      <Scroll smoothWheel style={{ flex: 1 }} contentStyle={{ paddingTop: 2, paddingBottom: 12 }}>
        <Each of={groups()} key={(g) => g.section}>
          {(group) => {
            const closed = () => !p.query && folded().includes(group().section);
            let groupRef: ViewRef | undefined;
            function toggle() {
              const name = group().section;
              animateLayout(groupRef);
              folded.update((list) =>
                list.includes(name) ? list.filter((s) => s !== name) : [...list, name],
              );
            }
            return (
              <View ref={(node) => (groupRef = node)}>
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
                </View>
                <If when={!closed()}>
                  <Each of={group().rooms} key={(r) => r.id}>
                    {(room) => {
                      const active = () => p.workspace.selected() === room().id;
                      return (
                        <View
                          role="button"
                          onPress={() => p.choose(room().id)}
                          onContextMenu={(e) => {
                            const r = room();
                            void Menu.popup(
                              [
                                {
                                  label: r.favorite ? t("room.unfavorite") : t("room.favorite"),
                                  onSelect: () => {
                                    p.choose(r.id);
                                    void p.workspace.favorite();
                                  },
                                },
                                { label: t("rooms.hide"), onSelect: () => void p.workspace.hideRoom(r) },
                                {
                                  label: r.section === "direct" ? t("rooms.closeDm") : t("rooms.leave"),
                                  destructive: true,
                                  onSelect: () => void p.workspace.leaveRoom(r),
                                },
                              ],
                              e.pagePosition,
                            ).catch(() => {});
                          }}
                          testID={"room-" + room().id}
                          accessibilityState={{ selected: active() }}
                          style={{
                            flexDirection: "row",
                            minHeight: sidebarExtended() ? 52 : 39,
                            paddingVertical: sidebarExtended() ? 6 : 0,
                            alignItems: "center",
                            gap: 7,
                            paddingHorizontal: 12,
                            borderLeftWidth: 3,
                            borderLeftColor: active() ? "#ff5477" : "transparent",
                            backgroundColor: active() ? c().railActive : "transparent",
                            cursor: "pointer",
                            ...colorTransition(120),
                          }}
                          hoverStyle={{ backgroundColor: active() ? c().railActive : c().railHover }}
                        >
                          <Avatar
                            name={room().name}
                            src={
                              room().section === "direct" ? p.workspace.avatarOf(room().username) : undefined
                            }
                            size={27}
                            square
                          />
                          <Icon name={roomIcon(room())} color={c().railMuted} size={15} />
                          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text
                              style={{
                                fontSize: 14,
                                numberOfLines: 1,
                                color: active() || room().unread || room().alert ? "#fff" : c().railText,
                                fontWeight: active() || room().unread || room().alert ? 600 : 400,
                              }}
                            >
                              {room().name}
                            </Text>
                            <If
                              when={sidebarExtended() && (room().lastMessageText || room().lastMessageTime)}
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
                          <If when={room().unread > 0 || room().alert}>
                            <Badge count={room().unread || "dot"} />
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
        <If when={!groups().length}>
          <Text style={{ padding: 18, color: c().railMuted, fontSize: 13 }}>
            {p.query ? t("nav.noMatches") : t("nav.noRooms")}
          </Text>
        </If>
      </Scroll>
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
