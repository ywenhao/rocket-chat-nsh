import { Canvas, Scroll, Text, View, windowSize } from "nsh";
import { Popover, Radio, RadioGroup } from "nsh/base";
import { t } from "nsh/i18n";
import { presences, type Presence } from "./protocol";
import { palette as c } from "./theme";
import { Avatar, Icon, type Glyph } from "./ui";
import type { Workspace } from "./workspace";

export type AccountPage = "profile" | "preferences" | "security" | "custom";

function StatusMark(p: { status: Presence; size?: number }) {
  return (
    <Canvas
      style={{ width: p.size ?? 14, height: p.size ?? 14 }}
      draw={(ctx, size) => {
        const colors = { online: "#19966e", away: "#d49a24", busy: "#e62042", offline: c().muted };
        ctx.scale(size.width / 16, size.height / 16);
        ctx.fillStyle = ctx.strokeStyle = colors[p.status];
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(8, 8, p.status === "offline" ? 5.6 : 6.6, 0, 2 * Math.PI);
        if (p.status === "offline") ctx.stroke();
        else ctx.fill();
        if (p.status === "busy" || p.status === "away") {
          ctx.beginPath();
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 1.6;
          ctx.lineCap = "round";
          if (p.status === "away") {
            ctx.moveTo(8, 4);
            ctx.lineTo(8, 8);
            ctx.lineTo(11, 10.5);
          } else {
            ctx.moveTo(5, 8);
            ctx.lineTo(11, 8);
          }
          ctx.stroke();
        }
      }}
    />
  );
}

const compact = () => windowSize().height < 540;
const row = () =>
  ({
    flexDirection: "row",
    height: compact() ? 28 : 32,
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 14,
    cursor: "pointer",
  }) as const;

function Entry(p: { id: string; label: string; icon: Glyph; action: () => void; disabled?: boolean }) {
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
  return <View style={{ height: 1, backgroundColor: c().border, marginVertical: compact() ? 3 : 5 }} />;
}

export function AccountMenu(p: {
  w: Workspace;
  open: boolean;
  toggle: (open: boolean) => void;
  navigate: (page: AccountPage) => void;
  logout: () => void;
  connect: () => void;
}) {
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
          accessibilityState={{ expanded: p.open }}
          tooltip={p.w.me.name + " · " + t("nav.settings")}
          style={{ cursor: "pointer", padding: 2 }}
        >
          <Avatar name={p.w.me.name} src={p.w.avatar()} size={30} square />
          <View
            style={{ position: "absolute", bottom: -1, right: -1, borderRadius: 8, backgroundColor: c().bar }}
          >
            <StatusMark status={p.w.presence()} size={14} />
          </View>
        </View>
      }
    >
      <Scroll
        testID="account-menu"
        style={{ width: 238, maxHeight: windowSize().height - 96 }}
        contentStyle={{ paddingVertical: 6 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9, padding: compact() ? 7 : 12 }}>
          <Avatar name={p.w.me.name} src={p.w.avatar()} size={36} square />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ color: c().ink, fontSize: 15, fontWeight: 600, numberOfLines: 1 }}>
              {p.w.me.name}
            </Text>
            <If when={p.w.statusText()}>
              <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>{p.w.statusText()}</Text>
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
                  <StatusMark status={value()} />
                  <Text style={{ flex: 1, fontSize: 14, color: c().text }}>{t(`presence.${value()}`)}</Text>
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
        <Entry id="profile" label={t("account.profile")} icon="user" action={() => p.navigate("profile")} />
        <Entry
          id="preferences"
          label={t("account.preferences")}
          icon="preferences"
          action={() => p.navigate("preferences")}
        />
        <Rule />
        <If when={p.w.client}>
          <Entry id="logout" label={t("nav.logout")} icon="logout" action={p.logout} />
        </If>
        <If when={!p.w.client}>
          <Entry id="connect-account" label={t("nav.add")} icon="plus" action={p.connect} />
        </If>
      </Scroll>
    </Popover>
  );
}
