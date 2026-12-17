import { cleanup, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input, Radio, RadioGroup } from "nsh/base";
import { t } from "nsh/i18n";
import type { AccountPage } from "./AccountMenu";
import { clearAllCaches } from "./cache";
import { autoAwayOptions, type setupIdle } from "./idle";
import { noticeText, type Language } from "./language";
import { AccountForm } from "./Profile";
import { palette as c, type Theme } from "./theme";
import { trayModes, type setupTray } from "./tray";
import type { setupNotifications } from "./notifications";
import { Action, Avatar, Icon, LanguageSwitch, ThemeSwitch, Tool } from "./ui";
import type { Workspace } from "./workspace";

interface PreferencesProps {
  theme: Theme;
  selectLanguage: (language: Language) => void;
  tray: ReturnType<typeof setupTray>;
  notifications: ReturnType<typeof setupNotifications>;
  idle: ReturnType<typeof setupIdle>;
}

const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
const label = () => ({ color: c().ink, fontWeight: 600, fontSize: 14 }) as const;
const pages = [
  { page: "profile", icon: "user" },
  { page: "security", icon: "lock" },
  { page: "preferences", icon: "preferences" },
] as const;

function Preferences(p: PreferencesProps) {
  const cleared = signal(false);
  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ padding: 22, gap: 24 }}>
      <View style={{ alignItems: "flex-start", gap: 10 }}>
        <Text style={label()}>{t("account.language")}</Text>
        <LanguageSwitch select={p.selectLanguage} />
      </View>
      <View style={{ gap: 10 }}>
        <Text style={label()}>{t("theme.label")}</Text>
        <View style={row}>
          <ThemeSwitch theme={p.theme} idPrefix="settings-theme" />
          <Text style={{ fontSize: 13, color: c().muted }}>{t(`theme.${p.theme.preference()}`)}</Text>
        </View>
      </View>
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
      </View>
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
      <View style={{ alignItems: "flex-start", gap: 10 }}>
        <Text style={label()}>{t("idle.cache")}</Text>
        <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
          <Action
            id="clear-cache"
            label={t("idle.clearCache")}
            action={() => {
              void clearAllCaches().then(() => cleared.set(true));
            }}
          />
          <If when={cleared()}>
            <Text style={{ fontSize: 12, color: c().muted }}>{t("idle.cacheCleared")}</Text>
          </If>
        </View>
      </View>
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
  async function save() {
    if (text().trim() === w.statusText() || w.changingStatus()) return;
    if ((await w.changeStatus({ message: text().trim() })) && active) p.close();
  }
  return (
    <View style={{ padding: 22, gap: 16 }}>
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
    </View>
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
  const custom = () => p.page === "custom";
  const title = () => (p.page === "custom" ? t("presence.custom") : t(`account.${p.page}`));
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
        width: custom() ? 430 : Math.min(744, windowSize().width - 40),
        height: custom() ? "auto" : Math.min(576, windowSize().height - 40),
        flexDirection: "row",
        backgroundColor: c().paper,
        borderRadius: 14,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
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
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ ...label(), fontSize: 13, numberOfLines: 1 }}>{p.w.me.name}</Text>
              <Text style={{ fontSize: 11, color: c().muted, numberOfLines: 1 }} tooltip={p.w.client.base}>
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
          <Tool id="settings-close" label={t("account.close")} icon="close" action={p.close} />
        </View>
        <If when={custom()}>
          <CustomStatus w={p.w} close={p.close} />
        </If>
        <If when={p.page === "preferences"}>
          <Preferences
            theme={p.theme}
            tray={p.tray}
            notifications={p.notifications}
            idle={p.idle}
            selectLanguage={p.selectLanguage}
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
