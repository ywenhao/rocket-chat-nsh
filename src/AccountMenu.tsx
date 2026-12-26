import { computed, Scroll, Text, View, windowSize } from "nsh";
import { Popover, Radio, RadioGroup } from "nsh/base";
import { t } from "nsh/i18n";
import { colorTransition, popoverMotion } from "./motion";
import { presences } from "./protocol";
import { palette as c } from "./theme";
import { Avatar, Icon, PresenceDot, Tip, useMainPopup, type Glyph } from "./ui";
import type { Workspace } from "./workspace";

export type AccountPage = "profile" | "preferences" | "security" | "custom";

const compact = () => windowSize().height < 540;
const row = () =>
  ({
    flexDirection: "row",
    height: compact() ? 28 : 32,
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 14,
    cursor: "pointer",
    ...colorTransition(110),
  }) as const;

function Entry(p: {
  id: string;
  label: string;
  icon: Glyph;
  action: () => void;
  disabled?: boolean;
}) {
  return (
    <View
      role="button"
      testID={p.id}
      onPress={p.action}
      disabled={p.disabled}
      style={row()}
      hoverStyle={{ backgroundColor: c().hover }}
      disabledStyle={{ opacity: 0.48 }}
    >
      <Icon name={p.icon} size={16} />
      <Text style={{ fontSize: 14, color: c().text }}>{p.label}</Text>
    </View>
  );
}

function Section(p: { title: string }) {
  return (
    <Text
      style={{
        color: c().muted,
        fontSize: 12,
        fontWeight: 600,
        paddingHorizontal: 13,
        paddingVertical: compact() ? 4 : 7,
      }}
    >
      {p.title}
    </Text>
  );
}

function Rule() {
  return (
    <View
      style={{ height: 1, backgroundColor: c().border, marginVertical: compact() ? 3 : 5 }}
    />
  );
}

export function AccountMenu(p: {
  w: Workspace;
  open: boolean;
  toggle: (open: boolean) => void;
  navigate: (page: AccountPage) => void;
  logout: () => void;
}) {
  useMainPopup(
    () => p.open,
    () => p.toggle(false),
  );

  const menuMotion = computed(() => (p.open ? popoverMotion() : null));
  const statusLabel = () =>
    [t(`presence.${p.w.presence()}`), p.w.statusText()].filter(Boolean).join(" · ");
  return (
    <Popover
      open={p.open}
      onOpenChange={(event) => p.toggle(event.open)}
      placement="bottom"
      align="end"
      offset={6}
      margin={6}
      popupStyle={{
        borderWidth: 1,
        borderColor: c().border,
        backgroundColor: c().paper,
        borderRadius: 7,
        boxShadow: "0 5px 18px #11182726",
      }}
      trigger={
        <View
          testID="account"
          role="button"
          accessibilityLabel={t("nav.account")}
          accessibilityDescription={statusLabel()}
          accessibilityState={{ expanded: p.open }}
          tooltip={<Tip text={p.w.me.name + " · " + statusLabel()} placement="bottom" />}
          style={{ cursor: "pointer", padding: 3 }}
        >
          <Avatar
            name={p.w.me.name}
            src={p.w.avatar()}
            size={28}
            cornerRadius={5}
            presence={{ status: p.w.presence(), backgroundColor: c().bar }}
          />
        </View>
      }
    >
      <Scroll
        testID="account-menu"
        smoothWheel
        style={{ width: 238, maxHeight: windowSize().height - 96, ...menuMotion()?.style }}
        contentStyle={{ paddingVertical: 6 }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            padding: compact() ? 7 : 12,
          }}
        >
          <Avatar name={p.w.me.name} src={p.w.avatar()} size={36} square />

          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ color: c().ink, fontSize: 15, fontWeight: 600, numberOfLines: 1 }}>
              {p.w.me.name}
            </Text>

            <If when={p.w.statusText()}>
              <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>
                {p.w.statusText()}
              </Text>
            </If>
          </View>
        </View>

        <Rule />
        <Section title={t("presence.section")} />
        <Entry
          id="custom-status"
          label={t("presence.custom")}
          icon="edit"
          disabled={
            p.w.policy().AllowUserStatusMessageChange === false ||
            p.w.changingStatus() ||
            p.w.status() === "expired"
          }
          action={() => p.navigate("custom")}
        />

        <RadioGroup axis="vertical" accessibilityLabel={t("presence.section")}>
          <Each of={presences}>
            {(value) => {
              const selected = () => p.w.presence() === value();

              return (
                <Radio
                  testID={"status-" + value()}
                  checked={selected()}
                  disabled={!p.w.canSetStatus(value())}
                  style={row()}
                  hoverStyle={{ backgroundColor: c().hover }}
                  disabledStyle={{ opacity: 0.48 }}
                  onChange={() => {
                    void p.w.changeStatus({ status: value() });
                    p.toggle(false);
                  }}
                >
                  <PresenceDot status={value()} />
                  <Text style={{ flex: 1, fontSize: 14, color: c().text }}>
                    {t(`presence.${value()}`)}
                  </Text>

                  <View
                    style={{
                      height: 18,
                      width: 18,
                      borderRadius: 9,
                      borderWidth: selected() ? 6 : 1,
                      borderColor: selected() ? "#2373fc" : c().muted,
                      backgroundColor: selected() ? "#fff" : "transparent",
                    }}
                  />
                </Radio>
              );
            }}
          </Each>
        </RadioGroup>

        <Rule />
        <Section title={t("account.section")} />
        <Entry
          id="profile"
          label={t("account.profile")}
          icon="user"
          action={() => p.navigate("profile")}
        />

        <Entry
          id="preferences"
          label={t("account.preferences")}
          icon="preferences"
          action={() => p.navigate("preferences")}
        />

        <Rule />
        <Entry id="logout" label={t("nav.logout")} icon="logout" action={p.logout} />
      </Scroll>
    </Popover>
  );
}
