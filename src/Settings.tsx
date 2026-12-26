import { cleanup, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input, Radio, RadioGroup } from "nsh/base";
import { Application, isAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import { DeviceSettings } from "./Capture";
import { ScreenCheck } from "./Meeting";
import process from "process";
import { BrowserSettings } from "./ExternalLinks";
import { CallHistory, PhoneSettings } from "./PhonePanel";
import type { Phone } from "./phone";
import type { AccountPage } from "./AccountMenu";
import {
  hasUnsavedPreferences,
  managed,
  preferenceError,
  requestLocalReset,
  retryPreferences,
} from "./preferences";
import { clearAllCaches } from "./cache";
import {
  currentFontScale,
  navigationModes,
  workspaceNavigation,
  setWorkspaceNavigation,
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
import { colorTransition, dialogBackdrop, dialogMotion } from "./motion";
import { useMountDismiss } from "./overlay";
import { mergedFeatures, previewNames } from "./features";
import { AuthorizationPanel } from "./AuthorizationPanel";
import { mailRequest } from "./accountLinks";
import { AccountForm } from "./Profile";
import { reason, type ServerUserPreferences } from "./protocol";
import { palette as c, type Theme } from "./theme";
import { supportsTrayIndicator, trayModes, type setupTray } from "./tray";
import { supportsDockBadge, type setupNotifications } from "./notifications";
import { Action, Avatar, Icon, LanguageSwitch, ThemeSwitch, Tip, Tool } from "./ui";
import type { Workspace } from "./workspace";
import { CustomStatus, NumberPreference, SidebarGroups, Source } from "./SettingsSections";

interface PreferencesProps {
  phone: Phone;
  theme: Theme;
  selectLanguage: (language: Language) => void;
  tray: ReturnType<typeof setupTray>;
  notifications: ReturnType<typeof setupNotifications>;
  idle: ReturnType<typeof setupIdle>;
  openDownloads?: () => void;
  openDiagnostics?: () => void;
  login: () => void;
  discardHistories: () => void;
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
  const mailURL = signal("");
  const mailBusy = signal(false);
  const mailError = signal<Notice | null>(null);
  const mailToken = () => mailRequest(mailURL(), p.w.client.base, p.w.me.id);
  const cancelMail = new AbortController();

  cleanup(() => cancelMail.abort());

  async function unsubscribe() {
    const target = mailToken();
    if (!target || mailBusy() || p.w.mailUnsubscribed() === target.createdAt) {
      return;
    }

    mailBusy.set(true);
    mailError.set(null);
    try {
      await p.w.unsubscribe(target, cancelMail.signal);
    } catch (error) {
      if (alive) {
        mailError.set(reason(error));
      }
    } finally {
      if (alive) {
        mailBusy.set(false);
      }
    }
  }

  const cleared = signal(false);
  const clearing = signal(false);
  const confirmClear = signal(false);

  async function clearHistory(all: boolean) {
    if (clearing()) {
      return;
    }

    cleared.set(false);
    clearing.set(true);
    confirmClear.set(false);
    if (all) {
      p.discardHistories();
    }

    const ok = await (all ? clearAllCaches() : p.w.clearOfflineCache());
    if (!alive) {
      return;
    }

    clearing.set(false);
    cleared.set(ok);
    if (!ok) {
      preferenceError.set(true);
    }
  }

  const resetting = signal(false);
  const confirmReset = signal(false);

  function resetLocal() {
    if (!confirmReset() || resetting()) {
      return;
    }

    resetting.set(true);
    void requestLocalReset().catch(() => {
      if (alive) {
        resetting.set(false);
        preferenceError.set(true);
      }
    });
  }

  const launchLogin = signal<boolean | null>(null);
  const launchBusy = signal(false);
  const notificationTestBusy = signal(false);
  const notificationTestResult = signal<boolean | null>(null);
  const srvPrefs = signal<ServerUserPreferences | null>(null);
  let original: ServerUserPreferences | undefined;
  const featureValues = () =>
    mergedFeatures(p.w.policy().featureDefaults ?? [], srvPrefs()?.featuresPreview ?? []);
  const srvPrefsBusy = signal(false);
  const srvPrefsSaved = signal(false);
  const srvPrefsErr = signal<Notice | null>(null);
  let alive = true;

  cleanup(() => {
    alive = false;
  });

  async function testNotification() {
    if (notificationTestBusy()) {
      return;
    }

    notificationTestBusy.set(true);
    notificationTestResult.set(null);
    const sent = await p.notifications.sendTestNotification();

    if (alive) {
      notificationTestResult.set(sent);
      notificationTestBusy.set(false);
    }
  }

  async function loadServerPrefs() {
    if (srvPrefsBusy()) {
      return;
    }

    srvPrefsBusy.set(true);
    srvPrefsErr.set(null);
    srvPrefsSaved.set(false);

    try {
      const prefs = await p.w.client.getUserPreferences();

      if (alive) {
        original = prefs;
        srvPrefs.set(prefs);
      }
    } catch (e) {
      if (alive) {
        srvPrefsErr.set(reason(e));
      }
    } finally {
      if (alive) {
        srvPrefsBusy.set(false);
      }
    }
  }

  async function saveServerPrefs() {
    const cur = srvPrefs();
    if (!cur || srvPrefsBusy()) {
      return;
    }

    srvPrefsBusy.set(true);
    srvPrefsErr.set(null);
    srvPrefsSaved.set(false);

    try {
      const changed: Partial<ServerUserPreferences> = {};
      if (cur.autoImageLoad !== original?.autoImageLoad) {
        changed.autoImageLoad = cur.autoImageLoad;
      }

      if (cur.collapseMediaByDefault !== original?.collapseMediaByDefault) {
        changed.collapseMediaByDefault = cur.collapseMediaByDefault;
      }

      if (cur.featuresPreview !== original?.featuresPreview) {
        const latest = await p.w.client.policy();
        if (!alive) {
          return;
        }

        if (!latest.AllowFeaturePreview) {
          srvPrefsErr.set({ key: "error.forbidden" });
          return;
        }

        changed.featuresPreview = cur.featuresPreview;
      }

      if (Object.keys(changed).length) {
        await p.w.client.setUserPreferences(changed);
      }

      await p.w.refreshProfile().catch(() => {});

      if (alive) {
        original = cur;
        srvPrefsSaved.set(true);
      }
    } catch (e) {
      if (alive) {
        srvPrefsErr.set(reason(e));
      }
    } finally {
      if (alive) {
        srvPrefsBusy.set(false);
      }
    }
  }

  if (isAvailable) {
    void Application.launchAtLogin()
      .then((val) => {
        if (alive) {
          launchLogin.set(val);
        }
      })
      .catch(() => {});
  }

  async function toggleLaunchAtLogin() {
    if (launchBusy() || launchLogin() === null) {
      return;
    }

    launchBusy.set(true);
    const next = !launchLogin();

    try {
      await Application.setLaunchAtLogin(next);
      if (alive) {
        launchLogin.set(next);
      }
    } catch {
      // platform does not support launch at login in dev host
    } finally {
      if (alive) {
        launchBusy.set(false);
      }
    }
  }

  const matches = (keywords: string) => {
    const q = p.filter.trim().toLowerCase();
    return !q || keywords.toLowerCase().includes(q);
  };

  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ padding: 22, gap: 22 }}>
      <If when={preferenceError()}>
        <View style={{ ...row, flexWrap: "wrap" }}>
          <Text style={{ color: c().accent }}>{t("error.saveLocal")}</Text>

          <If when={hasUnsavedPreferences()}>
            <Action
              id="preferences-retry"
              label={t("prefs.retrySave")}
              action={retryPreferences}
            />
          </If>
        </View>
      </If>

      <If when={matches("language 语言 " + t("account.language"))}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("account.language")}</Text>
            <Source name="language" />
          </View>

          <LanguageSwitch select={p.selectLanguage} />
        </View>
      </If>

      <If when={matches("theme appearance 主题 外观 " + t("theme.label"))}>
        <View style={{ gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("theme.label")}</Text>
            <Source name="appearance" />
          </View>

          <View style={row}>
            <ThemeSwitch theme={p.theme} idPrefix="settings-theme" />
            <Text style={{ fontSize: 13, color: c().muted }}>
              {t(`theme.${p.theme.preference()}`)}
            </Text>
          </View>
        </View>
      </If>

      <If
        when={
          supportsTrayIndicator() && matches("tray unread badge 托盘 未读 " + t("tray.display"))
        }
      >
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("tray.display")}</Text>
            <Source name="trayMode" />
          </View>

          <RadioGroup
            axis="horizontal"
            accessibilityLabel={t("tray.display")}
            style={{ ...row, padding: 2, gap: 2, borderRadius: 9, backgroundColor: c().title }}
          >
            <Each of={trayModes}>
              {(option) => (
                <Radio
                  testID={"tray-" + option()}
                  disabled={managed("trayMode")}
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
        when={
          supportsDockBadge() &&
          matches(
            "dock badge unread icon 程序坞 角标 未读 图标 " +
              t("notifications.dockBadge") +
              " " +
              t("notifications.dockBadgeOn") +
              " " +
              t("notifications.dockBadgeOff"),
          )
        }
      >
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("notifications.dockBadge")}</Text>
            <Source name="dockBadge" />
          </View>

          <RadioGroup
            axis="horizontal"
            accessibilityLabel={t("notifications.dockBadge")}
            style={{ ...row, padding: 2, gap: 2, borderRadius: 9, backgroundColor: c().title }}
          >
            <Each of={[true, false] as const}>
              {(option) => (
                <Radio
                  testID={option() ? "dock-badge-on" : "dock-badge-off"}
                  disabled={managed("dockBadge")}
                  checked={p.notifications.dockBadge() === option()}
                  onChange={() => p.notifications.setDockBadge(option())}
                  style={{
                    height: 32,
                    paddingHorizontal: 13,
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
                      color: p.notifications.dockBadge() === option() ? c().accent : c().text,
                      fontWeight: p.notifications.dockBadge() === option() ? 600 : 400,
                    }}
                  >
                    {t(option() ? "notifications.dockBadgeOn" : "notifications.dockBadgeOff")}
                  </Text>
                </Radio>
              )}
            </Each>
          </RadioGroup>
        </View>
      </If>

      <If
        when={matches(
          "notification desktop 通知 提醒 " +
            t("notifications.title") +
            " " +
            t("notifications.test"),
        )}
      >
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("notifications.title")}</Text>
            <Source name="notifications" />
          </View>

          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Action
              id="notifications-toggle"
              disabled={managed("notifications")}
              primary={p.notifications.enabled()}
              label={t(
                p.notifications.enabled() ? "notifications.enabled" : "notifications.disabled",
              )}
              action={() => p.notifications.setEnabled(!p.notifications.enabled())}
            />

            <If when={p.notifications.enabled()}>
              <Source name="notificationsPreview" />
              <Action
                id="notifications-preview"
                disabled={managed("notificationsPreview")}
                primary={p.notifications.preview()}
                label={t(
                  p.notifications.preview()
                    ? "notifications.previewOn"
                    : "notifications.previewOff",
                )}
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
              style={{
                fontSize: 12,
                color: notificationTestResult() ? c().infoText : c().accent,
              }}
            >
              {t(
                notificationTestResult()
                  ? "notifications.testSent"
                  : "notifications.testFailed",
              )}
            </Text>
          </If>
        </View>
      </If>

      <If
        when={matches(
          "摄像头 麦克风 扬声器 设备 证书 录音 测试 audio video mic device speaker camera tls certificate test",
        )}
      >
        <DeviceSettings w={p.w} />
      </If>

      <If
        when={
          process.platform === "linux" &&
          matches("屏幕 共享 预览 设备 测试 screen share preview device test")
        }
      >
        <ScreenCheck w={p.w} rid="" />
      </If>

      <If
        when={matches(
          "浏览器 浏览器选择 企业 登录 链接 协议 browser links enterprise sso mailto",
        )}
      >
        <BrowserSettings w={p.w} />
      </If>

      <If
        when={matches(
          "电话 快捷 拨号 协议 通话记录 history phone dial tel callto shortcut " +
            t("phone.title"),
        )}
      >
        <PhoneSettings phone={p.phone} />
        <CallHistory w={p.w} phone={p.phone} />
      </If>

      <If when={matches("calendar outlook 日历 同步 " + t("calendar.calendarMinutes"))}>
        <NumberPreference name="calendarMinutes" />
      </If>

      <If when={matches("document preview pdf 文档 预览 " + t("calendar.documentLimit"))}>
        <NumberPreference name="documentLimit" />
      </If>

      <If when={matches("idle away auto 空闲 自动离开 " + t("idle.title"))}>
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("idle.title")}</Text>
            <Source name="rocket-chat-nsh.idle.v1" />
          </View>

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
                  disabled={managed("rocket-chat-nsh.idle.v1")}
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

      <If
        when={matches(
          "workspace navigation tabs sidebar 工作区 导航 侧栏 标签 隐藏 " +
            t("workspace.navigation"),
        )}
      >
        <View style={{ gap: 8 }}>
          <View style={row}>
            <Text style={label()}>{t("workspace.navigation")}</Text>
            <Source name="workspaceNavigation" />
          </View>

          <View style={{ ...row, flexWrap: "wrap" }}>
            <Each of={navigationModes}>
              {(mode) => (
                <Action
                  id={"navigation-" + mode()}
                  disabled={managed("workspaceNavigation")}
                  primary={workspaceNavigation() === mode()}
                  label={t(`workspace.${mode()}`)}
                  action={() => setWorkspaceNavigation(mode())}
                />
              )}
            </Each>
          </View>
        </View>
      </If>

      <If
        when={matches(
          "density compact comfortable font scale 密度 字体 缩放 " + t("prefs.density"),
        )}
      >
        <View style={{ alignItems: "flex-start", gap: 10 }}>
          <View style={row}>
            <Text style={label()}>{t("prefs.density")}</Text>
            <Source name="messageDensity" />
          </View>

          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Action
              id="density-comfortable"
              disabled={managed("messageDensity")}
              primary={messageDensity() === "comfortable"}
              label={t("prefs.comfortable")}
              action={() => setMessageDensity("comfortable")}
            />

            <Action
              id="density-compact"
              disabled={managed("messageDensity")}
              primary={messageDensity() === "compact"}
              label={t("prefs.compact")}
              action={() => setMessageDensity("compact")}
            />

            <Action
              id="sidebar-extended"
              disabled={managed("sidebarViewMode")}
              primary={sidebarExtended()}
              label={t("extra.sidebarExtended")}
              action={() => setSidebarExtended(!sidebarExtended())}
            />
          </View>

          <View style={row}>
            <Text style={{ fontSize: 12, color: c().muted }}>{t("sidebar.display")}</Text>
            <Source name="sidebarViewMode" />
          </View>

          <View style={row}>
            <Text style={label()}>{t("prefs.fontScale")}</Text>
            <Source name="fontScale" />
          </View>

          <View style={{ ...row, flexWrap: "wrap", gap: 6 }}>
            <Each of={fontScales}>
              {(scale) => (
                <Action
                  id={"font-scale-" + String(scale()).replace(".", "_")}
                  disabled={managed("fontScale")}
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

          <If when={confirmReset()}>
            <Text style={{ fontSize: 13, color: c().text }}>{t("prefs.resetWarning")}</Text>

            <View style={{ ...row, flexWrap: "wrap" }}>
              <Action
                id="app-reset-confirm"
                primary
                disabled={resetting()}
                label={t("prefs.resetRestart")}
                action={resetLocal}
              />

              <Action
                id="app-reset-cancel"
                disabled={resetting()}
                label={t("message.cancel")}
                action={() => confirmReset.set(false)}
              />
            </View>
          </If>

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

            <Action
              id="app-reset"
              label={t("prefs.resetLocal")}
              disabled={resetting()}
              action={() => confirmReset.set(true)}
            />

            <Action
              id="reset-window"
              label={t("prefs.resetWindow")}
              action={resetWindowPlacement}
            />

            <Action
              id="clear-cache"
              label={t("idle.clearCache")}
              disabled={clearing()}
              action={() => void clearHistory(false)}
            />

            <Action
              id="clear-cache-all"
              disabled={clearing()}
              label={t("idle.clearAll")}
              action={() => confirmClear.set(true)}
            />

            <If when={confirmClear()}>
              <Text style={label()}>{t("idle.clearWarning")}</Text>
              <Action
                id="clear-cache-confirm"
                primary
                label={t("security.confirm")}
                action={() => void clearHistory(true)}
              />

              <Action label={t("message.cancel")} action={() => confirmClear.set(false)} />
            </If>

            <If when={p.openDownloads}>
              {(open) => (
                <Action id="settings-downloads" label={t("menu.downloads")} action={open()} />
              )}
            </If>

            <If when={p.openDiagnostics}>
              {(open) => (
                <Action
                  id="settings-diagnostics"
                  label={t("menu.diagnostics")}
                  action={open()}
                />
              )}
            </If>

            <If when={p.openAdmin && p.w.canOpenConsole()}>
              <Action
                id="settings-admin"
                label={t("admin.title")}
                action={() => p.openAdmin!()}
              />
            </If>

            <If when={cleared()}>
              <Text style={{ fontSize: 12, color: c().muted }}>{t("idle.cacheCleared")}</Text>
            </If>
          </View>
        </View>
      </If>

      <If when={matches("sidebar folders groups 侧栏 分组 " + t("sidebar.groups"))}>
        <SidebarGroups w={p.w} />
      </If>

      <If when={matches("oauth authorize 应用 授权 " + t("prefs.oauthTitle"))}>
        <AuthorizationPanel w={p.w} login={p.login} />
      </If>

      <If when={matches("unsubscribe mail announcement 退订 邮件 " + t("prefs.unsubscribe"))}>
        <View style={{ gap: 6 }}>
          <Text style={label()}>{t("prefs.unsubscribe")}</Text>
          <Input
            testID="unsubscribe-link"
            value={mailURL()}
            masked
            readonly={mailBusy()}
            onChange={(e) => {
              mailURL.set(e.value);
              mailError.set(null);
            }}
            placeholder={t("prefs.unsubscribeLink")}
            accessibilityLabel={t("prefs.unsubscribeLink")}
            style={{
              color: c().text,
              paddingHorizontal: 8,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: c().line,
              height: 34,
            }}
          />

          <If when={mailURL().trim() && !mailToken()}>
            <Text style={{ color: c().accent }}>{t("prefs.wrongLink")}</Text>
          </If>

          <If when={mailToken()}>
            {(request) => (
              <If
                when={request().createdAt !== p.w.mailUnsubscribed()}
                else={
                  <Text testID="unsubscribe-done" style={{ color: c().muted }}>
                    {t("prefs.unsubscribed")}
                  </Text>
                }
              >
                <Text style={{ color: c().text, fontSize: 13 }}>
                  {t("prefs.unsubscribeHint", {
                    site: p.w.client.base,
                    name: p.w.me.profile.username,
                  })}
                </Text>

                <View style={row}>
                  <Action
                    id="unsubscribe-confirm"
                    disabled={mailBusy()}
                    label={t("security.confirm")}
                    action={() => void unsubscribe()}
                  />

                  <Action
                    disabled={mailBusy()}
                    label={t("message.cancel")}
                    action={() => mailURL.set("")}
                  />
                </View>
              </If>
            )}
          </If>

          <If when={mailError()}>
            <Text style={{ color: c().accent }}>{noticeText(mailError())}</Text>
          </If>
        </View>
      </If>

      <If
        when={matches("server sync preferences image media preview 服务端 偏好 同步 预览功能")}
      >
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
                    disabled={srvPrefsBusy()}
                    label={t("extra.autoImageLoad")}
                    action={() => {
                      srvPrefsSaved.set(false);
                      srvPrefs.set({ ...sp(), autoImageLoad: !sp().autoImageLoad });
                    }}
                  />

                  <Action
                    id="server-pref-collapse"
                    primary={sp().collapseMediaByDefault}
                    disabled={srvPrefsBusy()}
                    label={t("extra.collapseMedia")}
                    action={() => {
                      srvPrefsSaved.set(false);
                      srvPrefs.set({
                        ...sp(),
                        collapseMediaByDefault: !sp().collapseMediaByDefault,
                      });
                    }}
                  />

                  <If when={p.w.policy().AllowFeaturePreview}>
                    <Text style={{ fontSize: 12, color: c().muted }}>
                      {t("admin.featureExplanation")}
                    </Text>

                    <Each of={previewNames}>
                      {(item) => (
                        <Action
                          id={"preview-" + item()}
                          label={t(`admin.${item()}`)}
                          disabled={srvPrefsBusy()}
                          primary={featureValues().some((v) => v.name === item() && v.value)}
                          action={() => {
                            srvPrefsSaved.set(false);
                            srvPrefs.set({
                              ...sp(),
                              featuresPreview: featureValues().map((v) =>
                                v.name === item() ? { ...v, value: !v.value } : v,
                              ),
                            });
                          }}
                        />
                      )}
                    </Each>
                  </If>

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
  const backdrop = dialogBackdrop("#0b122060");

  return (
    <Dialog
      testID="settings"
      animation="none"
      accessibilityLabel={title()}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: custom()
          ? Math.min(430, windowSize().width - 36)
          : Math.min(744, windowSize().width - 40),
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
                  focusVisibleStyle={{
                    outlineWidth: 2,
                    outlineColor: c().accent,
                    outlineOffset: -2,
                  }}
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
                  <Icon
                    name={item().icon}
                    size={17}
                    color={selected() ? c().accent : c().muted}
                  />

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
          <Text style={{ flex: 1, fontSize: 18, fontWeight: 700, color: c().ink }}>
            {title()}
          </Text>

          <If when={p.page === "preferences"}>
            <Input
              testID="settings-search"
              autoFocus
              accessibilityLabel={t("prefs.search")}
              focusStyle={{ borderColor: c().accent }}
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
            phone={p.phone}
            tray={p.tray}
            notifications={p.notifications}
            idle={p.idle}
            selectLanguage={p.selectLanguage}
            openDownloads={p.openDownloads}
            openDiagnostics={p.openDiagnostics}
            openAdmin={p.openAdmin}
            login={p.login}
            discardHistories={p.discardHistories}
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
