import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import {
  calendarMinutes,
  documentLimit,
  updateNumber,
  type NumberSetting,
  managed,
  preferenceSource,
  type PreferenceKey,
} from "./preferences";
import { noticeText } from "./language";
import { palette as c } from "./theme";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
const label = () => ({ color: c().ink, fontWeight: 600, fontSize: 14 }) as const;

export function SidebarGroups(p: { w: Workspace }) {
  const name = signal("");
  const editing = signal("");
  const removing = signal("");
  const invalid = () =>
    !name().trim() ||
    p.w
      .groups()
      .some(
        (group) =>
          group.id !== editing() && group.name.toLowerCase() === name().trim().toLowerCase(),
      );

  function reset() {
    name.set("");
    editing.set("");
    removing.set("");
  }

  function save() {
    if (invalid()) {
      return;
    }

    if (editing()) {
      p.w.setGroups(
        p.w.groups().map((g) => (g.id === editing() ? { ...g, name: name().trim() } : g)),
      );
    } else {
      p.w.setGroups([
        ...p.w.groups(),
        { id: crypto.randomUUID(), name: name().trim(), roomIds: [] },
      ]);
    }

    reset();
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={label()}>{t("sidebar.groups")}</Text>
      <Text style={{ color: c().muted, fontSize: 12 }}>{t("sidebar.groupsHint")}</Text>

      <View style={row}>
        <Input
          testID="custom-group-name"
          accessibilityLabel={t("sidebar.groupName")}
          placeholder={t("sidebar.groupName")}
          maxLength={64}
          value={name()}
          onChange={({ value }) => name.set(value)}
          onSubmit={save}
          style={{
            height: 34,
            flex: 1,
            minWidth: 0,
            fontSize: 13,
            color: c().ink,
            backgroundColor: c().paper,
            borderRadius: 6,
            borderColor: c().line,
            borderWidth: 1,
            paddingHorizontal: 8,
          }}
        />

        <Action
          id="custom-group-save"
          primary
          disabled={invalid()}
          label={t(editing() ? "admin.save" : "admin.add")}
          action={save}
        />

        <If when={editing()}>
          <Action label={t("message.cancel")} action={reset} />
        </If>
      </View>

      <Each of={p.w.groups()} key={(group) => group.id}>
        {(group) => (
          <View style={{ gap: 6 }}>
            <View
              style={row}
              testID={"custom-group-" + group().name}
              dragValue={{ groupId: group().id }}
              canDrop={(value) =>
                !!value &&
                typeof value === "object" &&
                "groupId" in value &&
                value.groupId !== group().id
              }
              onDrop={({ value }) => {
                if (
                  value &&
                  typeof value === "object" &&
                  "groupId" in value &&
                  typeof value.groupId === "string"
                ) {
                  p.w.moveGroup(value.groupId, group().id);
                }
              }}
            >
              <Text style={{ flex: 1, color: c().ink, fontSize: 14, numberOfLines: 1 }}>
                ≡ {group().name}
              </Text>

              <Action
                id={"group-rename-" + group().name}
                label={t("sidebar.rename")}
                action={() => {
                  reset();
                  editing.set(group().id);
                  name.set(group().name);
                }}
              />

              <Action
                id={"group-remove-" + group().name}
                label={t("admin.remove")}
                action={() => removing.set(group().id)}
              />
            </View>

            <If when={removing() === group().id}>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <Action
                  id="group-confirm-remove"
                  label={t("sidebar.removeGroup")}
                  action={() => {
                    p.w.setGroups(p.w.groups().filter((g) => g.id !== group().id));
                    reset();
                  }}
                />

                <Action label={t("message.cancel")} action={reset} />
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function Source(p: { name: PreferenceKey }) {
  return (
    <Text testID={"source-" + p.name} style={{ fontSize: 11, color: c().muted }}>
      {t(preferenceSource(p.name))}
    </Text>
  );
}

export function NumberPreference(p: { name: NumberSetting }) {
  const current = p.name === "calendarMinutes" ? calendarMinutes : documentLimit;
  const input = signal(String(current()));
  const invalid = signal(false);
  const apply = () => {
    if (!updateNumber(p.name, input())) {
      invalid.set(true);
      return;
    }

    input.set(String(current()));
    invalid.set(false);
  };

  return (
    <View style={{ gap: 6 }}>
      <View style={{ ...row, flexWrap: "wrap" }}>
        <Text style={label()}>{t(`calendar.${p.name}`)}</Text>
        <Source name={p.name} />
      </View>

      <View style={row}>
        <If
          when={!managed(p.name)}
          else={<Text style={{ color: c().ink, fontSize: 14 }}>{current()}</Text>}
        >
          <Input
            testID={"number-" + p.name}
            accessibilityLabel={t(`calendar.${p.name}`)}
            value={input()}
            maxLength={8}
            onChange={({ value }) => {
              input.set(value);
              invalid.set(false);
            }}
            onSubmit={apply}
            style={{
              width: 88,
              height: 32,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: c().border,
              paddingHorizontal: 8,
              color: c().text,
            }}
          />

          <Action id={"apply-" + p.name} label={t("calendar.apply")} action={apply} />
          <If when={invalid()}>
            <Text style={{ color: c().accent, fontSize: 12 }}>{t("calendar.invalid")}</Text>
          </If>
        </If>
      </View>
    </View>
  );
}

export function CustomStatus(p: { w: Workspace; close: () => void }) {
  const w = p.w;
  const text = signal(w.statusText());
  const duration = signal(0);
  const unchanged = () => text().trim() === w.statusText() && (!text().trim() || !duration());
  let active = true;

  cleanup(() => {
    active = false;
  });

  void w.loadCustomStatuses();

  async function save() {
    if (unchanged() || w.changingStatus()) {
      return;
    }

    const message = text().trim();
    const expiresAt =
      duration() && message
        ? new Date(Date.now() + duration() * 60000).toISOString()
        : undefined;
    if ((await w.changeStatus({ message, expiresAt })) && active) {
      p.close();
    }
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

      <If when={!!text().trim()}>
        <Text style={label()}>{t("presence.clearAfter")}</Text>

        <View style={{ ...row, flexWrap: "wrap" }}>
          <Each of={[0, 30, 60, 240, 1440]}>
            {(minutes) => (
              <Action
                id={"status-expiry-" + minutes()}
                primary={duration() === minutes()}
                disabled={w.changingStatus()}
                label={
                  minutes() === 0
                    ? t("presence.never")
                    : minutes() === 30
                      ? t("presence.halfHour")
                      : t("presence.hours", { count: minutes() / 60 })
                }
                action={() => duration.set(minutes())}
              />
            )}
          </Each>
        </View>
      </If>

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
          disabled={unchanged() || w.changingStatus()}
        />
      </View>
    </Scroll>
  );
}
