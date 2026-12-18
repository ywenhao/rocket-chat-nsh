import { cleanup, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input, Radio, RadioGroup } from "nsh/base";
import { Application, isAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import type { AccountPage } from "./AccountMenu";
import { clearAllCaches } from "./cache";
import {
  currentFontScale,
  fontScales,
  messageDensity,
  resetWindowPlacement,
  setMessageDensity,
  setSidebarExtended,
  sidebarExtended,
  updateFontScale,
} from "./desktop";
import { autoAwayOptions, type setupIdle } from "./idle";
import { noticeText, type Language, type Notice } from "./language";
import { colorTransition, dialogMotion } from "./motion";
import { useMountDismiss } from "./overlay";
import { AccountForm } from "./Profile";
import { reason, type ServerUserPreferences } from "./protocol";
import { palette as c, type Theme } from "./theme";
import { trayModes, type setupTray } from "./tray";
import type { setupNotifications } from "./notifications";
import { Action, Avatar, Icon, LanguageSwitch, ThemeSwitch, Tip, Tool } from "./ui";
import type { Workspace } from "./workspace";

interface PreferencesProps {
  theme: Theme;
  selectLanguage: (language: Language) => void;
  tray: ReturnType<typeof setupTray>;
  notifications: ReturnType<typeof setupNotifications>;
  idle: ReturnType<typeof setupIdle>;
  openDownloads?: () => void;
  openDiagnostics?: () => void;
  openAdmin?: () => void;
}

const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
const label = () => ({ color: c().ink, fontWeight: 600, fontSize: 14 }) as const;
const pages = [
  { page: "profile", icon: "user" },
  { page: "security", icon: "lock" },
  { page: "preferences", icon: "preferences" },
] as const;

function Preferences(p: PreferencesProps & { filter: string; w: Workspace }) {
  const cleared = signal(false);
  const launchLogin = signal<boolean | null>(null);
  const launchBusy = signal(false);
  const notificationTestBusy = signal(false);
  const notificationTestResult = signal<boolean | null>(null);
  const srvPrefs = signal<ServerUserPreferences | null>(null);
  const srvPrefsBusy = signal(false);
  const srvPrefsSaved = signal(false);
  const srvPrefsErr = signal<Notice | null>(null);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  async function testNotification() {
    if (notificationTestBusy()) return;
    notificationTestBusy.set(true);
    notificationTestResult.set(null);
    const sent = await p.notifications.sendTestNotification();
    if (alive) {
      notificationTestResult.set(sent);
      notificationTestBusy.set(false);
    }
  }

  async function loadServerPrefs() {
    if (srvPrefsBusy()) return;
    srvPrefsBusy.set(true);
    srvPrefsErr.set(null);
    srvPrefsSaved.set(false);
    try {
      const prefs = await p.w.client.getUserPreferences();
      if (alive) srvPrefs.set(prefs);
    } catch (e) {
      if (alive) srvPrefsErr.set(reason(e));
    } finally {
      if (alive) srvPrefsBusy.set(false);
    }
  }

  async function saveServerPrefs() {
    const cur = srvPrefs();
    if (!cur || srvPrefsBusy()) return;
    srvPrefsBusy.set(true);
    srvPrefsErr.set(null);
    srvPrefsSaved.set(false);
    try {
      await p.w.client.setUserPreferences(cur);
      await p.w.refreshProfile().catch(() => {});
      if (alive) srvPrefsSaved.set(true);
    } catch (e) {
      if (alive) srvPrefsErr.set(reason(e));
    } finally {
      if (alive) srvPrefsBusy.set(false);
    }
  }
  if (isAvailable) {
    void Application.launchAtLogin()
      .then((val) => {
        if (alive) launchLogin.set(val);
      })
      .catch(() => {});
  }
  async function toggleLaunchAtLogin() {
    if (launchBusy() || launchLogin() === null) return;
    launchBusy.set(true);
    const next = !launchLogin();
    try {
      await Application.setLaunchAtLogin(next);
      if (alive) launchLogin.set(next);
    } catch {
      // platform does not support launch at login in dev host
    } finally {
      if (alive) launchBusy.set(false);
    }
  }
  const matches = (keywords: string) => {
    const q = p.filter.trim().toLowerCase();
    return !q || keywords.toLowerCase().includes(q);
  };
  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ padding: 22, gap: 22 }}>
      <If when={matches("language 语言 " + t("account.language"))}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("account.language")}</Text>
          <LanguageSwitch select={p.selectLanguage} />
        </View>
      </If>
      <If when={matches("theme appearance 主题 外观 " + t("theme.label"))}>
        <View style={{ gap: 10 }}>
          <Text style={label()}>{t("theme.label")}</Text>
          <View style={row}>
            <ThemeSwitch theme={p.theme} idPrefix="settings-theme" />
            <Text style={{ fontSize: 13, color: c().muted }}>{t(`theme.${p.theme.preference()}`)}</Text>
          </View>
        </View>
      </If>
      <If when={matches("tray unread badge 托盘 未读 " + t("tray.display"))}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("tray.display")}</Text>
          <RadioGroup
            axis="horizontal"
            accessibilityLabel={t("tray.display")}
            style={{ ...row, padding: 2, gap: 2, borderRadius: 9, backgroundColor: c().title }}
          >
            <Each of={trayModes}>
              {(option) => (
                <Radio
                  testID={"tray-" + option()}
                  checked={p.tray.mode() === option()}
                  onChange={() => p.tray.select(option())}
                  style={{
                    height: 32,
                    paddingHorizontal: windowSize().width < 700 ? 8 : 13,
                    cursor: "pointer",
                    borderRadius: 7,
                    justifyContent: "center",
                  }}
                  checkedStyle={{ backgroundColor: c().paper }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      color: p.tray.mode() === option() ? c().accent : c().text,
                      fontWeight: p.tray.mode() === option() ? 600 : 400,
                    }}
                  >
                    {t(`tray.${option()}`)}
                  </Text>
                </Radio>
              )}
            </Each>
          </RadioGroup>
        </View>
      </If>
      <If
        when={matches(
          "notification desktop 通知 提醒 " + t("notifications.title") + " " + t("notifications.test"),
        )}
      >
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("notifications.title")}</Text>
          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Action
              id="notifications-toggle"
              primary={p.notifications.enabled()}
              label={t(p.notifications.enabled() ? "notifications.enabled" : "notifications.disabled")}
              action={() => p.notifications.setEnabled(!p.notifications.enabled())}
            />
            <If when={p.notifications.enabled()}>
              <Action
                id="notifications-preview"
                primary={p.notifications.preview()}
                label={t(p.notifications.preview() ? "notifications.previewOn" : "notifications.previewOff")}
                action={() => p.notifications.setPreview(!p.notifications.preview())}
              />
            </If>
          </View>
          <Action
            id="notifications-test"
            primary
            disabled={notificationTestBusy()}
            label={t("notifications.test")}
            action={() => void testNotification()}
          />
          <If when={notificationTestResult() !== null}>
            <Text
              testID="notifications-test-result"
              accessibilityLiveRegion="polite"
              style={{ fontSize: 12, color: notificationTestResult() ? c().infoText : c().accent }}
            >
              {t(notificationTestResult() ? "notifications.testSent" : "notifications.testFailed")}
            </Text>
          </If>
        </View>
      </If>
      <If when={matches("idle away auto 空闲 自动离开 " + t("idle.title"))}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("idle.title")}</Text>
          <RadioGroup
            axis="horizontal"
            accessibilityLabel={t("idle.title")}
            style={{
              ...row,
              padding: 2,
              gap: 2,
              borderRadius: 9,
              backgroundColor: c().title,
              flexWrap: "wrap",
            }}
          >
            <Each of={autoAwayOptions}>
              {(option) => (
                <Radio
                  testID={"idle-" + option()}
                  checked={p.idle.minutes() === option()}
                  onChange={() => p.idle.setMinutes(option())}
                  style={{
                    height: 32,
                    paddingHorizontal: windowSize().width < 700 ? 8 : 11,
                    cursor: "pointer",
                    borderRadius: 7,
                    justifyContent: "center",
                  }}
                  checkedStyle={{ backgroundColor: c().paper }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      color: p.idle.minutes() === option() ? c().accent : c().text,
                      fontWeight: p.idle.minutes() === option() ? 600 : 400,
                    }}
                  >
                    {option() === 0 ? t("idle.off") : t("idle.minutes", { count: option() })}
                  </Text>
                </Radio>
              )}
            </Each>
          </RadioGroup>
        </View>
      </If>
      <If when={matches("density compact comfortable font scale 密度 字体 缩放 " + t("prefs.density"))}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("prefs.density")}</Text>
          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Action
              id="density-comfortable"
              primary={messageDensity() === "comfortable"}
              label={t("prefs.comfortable")}
              action={() => setMessageDensity("comfortable")}
            />
            <Action
              id="density-compact"
              primary={messageDensity() === "compact"}
              label={t("prefs.compact")}
              action={() => setMessageDensity("compact")}
            />
            <Action
              id="sidebar-extended"
              primary={sidebarExtended()}
              label={t("extra.sidebarExtended")}
              action={() => setSidebarExtended(!sidebarExtended())}
            />
          </View>
          <Text style={label()}>{t("prefs.fontScale")}</Text>
          <View style={{ ...row, flexWrap: "wrap", gap: 6 }}>
            <Each of={fontScales}>
              {(scale) => (
                <Action
                  id={"font-scale-" + String(scale()).replace(".", "_")}
                  primary={currentFontScale() === scale()}
                  label={Math.round(scale() * 100) + "%"}
                  action={() => updateFontScale(scale())}
                />
              )}
            </Each>
          </View>
        </View>
      </If>
      <If
        when={matches(
          "startup login window reset cache admin downloads diagnostics 缓存 开机 窗口 诊断 下载 管理 " +
            t("idle.cache") +
            " " +
            t("admin.title"),
        )}
      >
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("idle.cache")}</Text>
          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <If when={launchLogin() !== null}>
              <Action
                id="launch-at-login"
                primary={launchLogin() === true}
                disabled={launchBusy()}
                label={t(launchLogin() ? "prefs.launchLoginOn" : "prefs.launchLoginOff")}
                action={() => void toggleLaunchAtLogin()}
              />
            </If>
            <Action id="reset-window" label={t("prefs.resetWindow")} action={resetWindowPlacement} />
            <Action
              id="clear-cache"
              label={t("idle.clearCache")}
              action={() => {
                void clearAllCaches().then(() => {
                  if (alive) cleared.set(true);
                });
              }}
            />
            <If when={p.openDownloads}>
              {(open) => <Action id="settings-downloads" label={t("menu.downloads")} action={open()} />}
            </If>
            <If when={p.openDiagnostics}>
              {(open) => <Action id="settings-diagnostics" label={t("menu.diagnostics")} action={open()} />}
            </If>
            <If when={p.openAdmin && (p.w.isAdmin() || p.w.isLivechatAgent())}>
              <Action id="settings-admin" label={t("admin.title")} action={() => p.openAdmin!()} />
            </If>
            <If when={cleared()}>
              <Text style={{ fontSize: 12, color: c().muted }}>{t("idle.cacheCleared")}</Text>
            </If>
          </View>
        </View>
      </If>
      <If when={matches("server sync preferences image media 服务端 偏好 同步")}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <Text style={label()}>{t("extra.serverPrefs")}</Text>
          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Action
              id="server-prefs-load"
              disabled={srvPrefsBusy()}
              label={t("extra.loadServerPrefs")}
              action={() => void loadServerPrefs()}
            />
            <If when={srvPrefs()}>
              {(sp) => (
                <>
                  <Action
                    id="server-pref-autoimg"
                    primary={sp().autoImageLoad}
                    label={t("extra.autoImageLoad")}
                    action={() => srvPrefs.set({ ...sp(), autoImageLoad: !sp().autoImageLoad })}
                  />
                  <Action
                    id="server-pref-collapse"
                    primary={sp().collapseMediaByDefault}
                    label={t("extra.collapseMedia")}
                    action={() =>
                      srvPrefs.set({ ...sp(), collapseMediaByDefault: !sp().collapseMediaByDefault })
                    }
                  />
                  <Action
                    id="server-prefs-save"
                    primary
                    disabled={srvPrefsBusy()}
                    label={t("extra.saveServerPrefs")}
                    action={() => void saveServerPrefs()}
                  />
                </>
              )}
            </If>
          </View>
          <If when={srvPrefsSaved()}>
            <Text testID="server-prefs-synced" style={{ fontSize: 12, color: c().infoText }}>
              {t("extra.serverPrefsSynced")}
            </Text>
          </If>
          <If when={srvPrefsErr()}>
            <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(srvPrefsErr())}</Text>
          </If>
        </View>
      </If>
    </Scroll>
  );
}

function CustomStatus(p: { w: Workspace; close: () => void }) {
  const w = p.w;
  const text = signal(w.statusText());
  let active = true;
  cleanup(() => {
    active = false;
  });
  void w.loadCustomStatuses();
  async function save() {
    if (text().trim() === w.statusText() || w.changingStatus()) return;
    if ((await w.changeStatus({ message: text().trim() })) && active) p.close();
  }
  return (
    <Scroll style={{ flexShrink: 1 }} contentStyle={{ padding: 22, gap: 16 }}>
      <Input
        testID="status-text"
        value={text()}
        onChange={(event) => text.set(event.value)}
        onSubmit={save}
        autoFocus
        maxLength={120}
        readonly={w.changingStatus()}
        accessibilityLabel={t("presence.custom")}
        placeholder={t("presence.placeholder")}
        style={{
          borderWidth: 1,
          borderColor: c().line,
          borderRadius: 7,
          height: 40,
          color: c().ink,
          placeholderColor: c().muted,
          paddingHorizontal: 12,
          fontSize: 14,
        }}
        focusStyle={{ borderColor: c().accent }}
      />
      <If when={w.customStatuses().length > 0}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Each of={w.customStatuses()} key={(s) => s.id}>
            {(preset) => (
              <Action
                label={preset().name}
                action={() => {
                  text.set(preset().name);
                }}
              />
            )}
          </Each>
        </View>
      </If>
      <If when={w.statusError()}>
        <Text accessibilityLiveRegion="polite" style={{ color: c().accent, fontSize: 13 }}>
          {noticeText(w.statusError())}
        </Text>
      </If>
      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Action
          id="clear-status"
          label={t("presence.clear")}
          action={() => text.set("")}
          disabled={!text() || w.changingStatus()}
        />
        <Action
          id="save-status"
          primary
          label={w.changingStatus() ? t("account.saving") : t("account.save")}
          action={save}
          disabled={text().trim() === w.statusText() || w.changingStatus()}
        />
      </View>
    </Scroll>
  );
}

export function Settings(
  p: PreferencesProps & {
    w: Workspace;
    page: AccountPage;
    navigate: (page: AccountPage) => void;
    close: () => void;
  },
) {
  const prefFilter = signal("");
  useMountDismiss(p.close, 20);
  const custom = () => p.page === "custom";
  const title = () => (p.page === "custom" ? t("presence.custom") : t(`account.${p.page}`));
  const dlg = dialogMotion();
  return (
    <Dialog
      testID="settings"
      animation="none"
      accessibilityLabel={title()}
      onOpenChange={({ open }) => {
        if (!open) p.close();
      }}
      backdropStyle={{ backgroundColor: "#0b122060" }}
      style={{
        margin: "auto",
        width: custom() ? Math.min(430, windowSize().width - 36) : Math.min(744, windowSize().width - 40),
        height: custom() ? "auto" : Math.min(576, windowSize().height - 40),
        maxHeight: windowSize().height - 40,
        flexDirection: "row",
        backgroundColor: c().paper,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
        ...dlg.style,
      }}
    >
      <If when={!custom()}>
        <View
          style={{
            width: windowSize().width < 700 ? 150 : 182,
            padding: 10,
            gap: 4,
            backgroundColor: c().panel,
            borderRightColor: c().border,
            borderRightWidth: 1,
          }}
        >
          <Text style={{ color: c().ink, fontSize: 16, fontWeight: 700, padding: 10 }}>
            {t("nav.settings")}
          </Text>
          <Each of={pages}>
            {(item) => {
              const selected = () => item().page === p.page;
              return (
                <View
                  role="tab"
                  accessibilityState={{ selected: selected() }}
                  testID={"settings-" + item().page}
                  onPress={() => p.navigate(item().page)}
                  style={{
                    ...row,
                    height: 38,
                    paddingHorizontal: 10,
                    cursor: "pointer",
                    borderRadius: 7,
                    backgroundColor: selected() ? c().tint : "transparent",
                    ...colorTransition(130),
                  }}
                  hoverStyle={{ backgroundColor: selected() ? c().tint : c().hover }}
                >
                  <Icon name={item().icon} size={17} color={selected() ? c().accent : c().muted} />
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: selected() ? 600 : 400,
                      color: selected() ? c().accent : c().text,
                    }}
                  >
                    {t(`account.${item().page}`)}
                  </Text>
                </View>
              );
            }}
          </Each>
          <View style={{ flex: 1 }} />
          <View style={{ ...row, padding: 6 }}>
            <Avatar name={p.w.me.name} src={p.w.avatar()} size={30} square />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ ...label(), fontSize: 13, numberOfLines: 1 }}>{p.w.me.name}</Text>
              <Text
                style={{ fontSize: 11, color: c().muted, numberOfLines: 1 }}
                tooltip={<Tip text={p.w.client.base} />}
              >
                {p.w.name}
              </Text>
            </View>
          </View>
        </View>
      </If>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View
          style={{
            ...row,
            height: 58,
            paddingLeft: 22,
            paddingRight: 14,
            borderBottomColor: c().border,
            borderBottomWidth: 1,
          }}
        >
          <Text style={{ flex: 1, fontSize: 18, fontWeight: 700, color: c().ink }}>{title()}</Text>
          <If when={p.page === "preferences"}>
            <Input
              testID="settings-search"
              accessibilityLabel={t("prefs.search")}
              placeholder={t("prefs.search")}
              value={prefFilter()}
              onChange={(e) => prefFilter.set(e.value)}
              style={{
                width: 150,
                height: 32,
                borderWidth: 1,
                borderColor: c().line,
                borderRadius: 7,
                paddingHorizontal: 8,
                fontSize: 13,
                color: c().ink,
                placeholderColor: c().muted,
              }}
            />
          </If>
          <Tool id="settings-close" label={t("account.close")} icon="close" action={p.close} />
        </View>
        <If when={custom()}>
          <CustomStatus w={p.w} close={p.close} />
        </If>
        <If when={p.page === "preferences"}>
          <Preferences
            w={p.w}
            filter={prefFilter()}
            theme={p.theme}
            tray={p.tray}
            notifications={p.notifications}
            idle={p.idle}
            selectLanguage={p.selectLanguage}
            openDownloads={p.openDownloads}
            openDiagnostics={p.openDiagnostics}
            openAdmin={p.openAdmin}
          />
        </If>
        <If when={p.page === "profile"}>
          <AccountForm w={p.w} security={false} />
        </If>
        <If when={p.page === "security"}>
          <AccountForm w={p.w} security />
        </If>
      </View>
    </Dialog>
  );
}
