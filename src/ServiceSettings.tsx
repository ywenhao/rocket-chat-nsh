import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { callbackAddresses, type SettingValue, type SupportRule } from "./management";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

const appearance = [
  ["Livechat_title", "widgetTitle"],
  ["Livechat_title_color", "widgetColor"],
  ["Livechat_offline_title", "widgetOffline"],
  ["Livechat_offline_title_color", "widgetOfflineColor"],
  ["Livechat_offline_message", "widgetMessage"],
  ["Livechat_display_offline_form", "widgetShowOffline"],
  ["Livechat_show_agent_info", "widgetAgent"],
  ["Livechat_show_agent_email", "widgetEmail"],
  ["Livechat_registration_form", "widgetRegistration"],
  ["Omnichannel_allow_visitors_to_close_conversation", "widgetCanEnd"],
] as const;
const hooks = [
  ["Livechat_webhookUrl", "hookURL", "LivechatWebhookUrl"],
  ["Livechat_http_timeout", "hookTimeout", "LivechatHttpTimeout"],
  ["Livechat_webhook_on_start", "hookStart", "LivechatWebhookOnStart"],
  ["Livechat_webhook_on_close", "hookClose", "LivechatWebhookOnClose"],
  ["Livechat_webhook_on_chat_taken", "hookTaken", "LivechatWebhookOnChatTaken"],
  ["Livechat_webhook_on_chat_queued", "hookQueue", "LivechatWebhookOnChatQueued"],
  ["Livechat_webhook_on_forward", "hookForward", "LivechatWebhookOnForward"],
  ["Livechat_webhook_on_offline_msg", "hookOffline", "LivechatWebhookOnOfflineMsg"],
  ["Livechat_webhook_on_agent_message", "hookAgent", "LivechatWebhookOnAgentMessage"],
  ["Livechat_webhook_on_visitor_message", "hookVisitor", "LivechatWebhookOnVisitorMessage"],
] as const;

type SettingMap = Record<string, SettingValue>;
const color = (value: SettingValue) =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

export function ServiceSettings(p: { w: Workspace; webhook?: boolean }) {
  const api = p.w.client.management;
  const task = useTask();
  const base = p.w.client.base + "/livechat";
  const original = signal<SettingMap>({});
  const values = signal<SettingMap>({});
  const locked = signal(new Set<string>());
  const replacement = signal("");
  const changingHook = () =>
    !!p.webhook && original().Livechat_webhookUrl !== values().Livechat_webhookUrl;
  const domains = signal<string | undefined>(undefined);
  const confirm = signal<"save" | "test" | null>(null);
  const status = signal<"sent" | "changedSettings" | null>(null);
  const fields = () =>
    (p.webhook ? hooks : appearance).filter(([id]) => Object.hasOwn(values(), id));
  const changes = () =>
    fields().filter(([id]) => !locked().has(id) && original()[id] !== values()[id]);
  const can = () => p.w.sitePermission("view-livechat-manager");

  function refresh() {
    replacement.set("");
    confirm.set(null);
    void task.run(
      async (signal) => {
        const list = await api.serviceSettings(!!p.webhook, signal);
        const allowed =
          !p.webhook && p.w.sitePermission("view-privileged-setting")
            ? await api.allowedDomains(signal).catch(() => undefined)
            : undefined;
        return { list, allowed };
      },

      ({ list, allowed }) => {
        const settings = Object.fromEntries(list.map((item) => [item._id, item.value]));
        locked.set(new Set(list.filter((item) => item.blocked).map((item) => item._id)));
        original.set(settings);
        values.set(settings);
        domains.set(allowed);
      },
    );
  }

  function set(id: string, value: SettingValue) {
    if (locked().has(id) || task.busy()) {
      return;
    }

    confirm.set(null);
    status.set(null);
    if (id === "Livechat_webhookUrl") {
      replacement.set("");
    }

    values.update((previous) => ({ ...previous, [id]: value }));
  }

  const valid = () =>
    (!changingHook() ||
      (!locked().has("Livechat_secret_token") && !/[\r\n]/.test(replacement()))) &&
    changes().every(([id]) => {
      const value = values()[id];
      if (id.endsWith("_color")) {
        return color(value);
      }

      if (id === "Livechat_webhookUrl") {
        const raw = String(value).trim();
        return !raw || (!/[\s,，]/u.test(raw) && callbackAddresses(raw) === raw);
      }

      if (id === "Livechat_http_timeout") {
        return (
          /^\d+$/.test(String(value)) &&
          Number.isSafeInteger(Number(value)) &&
          Number(value) > 0
        );
      }

      return true;
    });

  function apply() {
    const mode = confirm();
    const selected = changes();
    if (!mode || !can() || task.busy() || !valid()) {
      return;
    }

    if (
      mode === "test" &&
      (!p.w.sitePermission("view-livechat-webhooks") ||
        selected.length ||
        !original().Livechat_webhookUrl)
    ) {
      return;
    }

    confirm.set(null);
    status.set(null);
    void task.run(
      async (signal) => {
        const latest = await api.serviceSettings(!!p.webhook, signal);
        const keys = mode === "test" ? ["Livechat_webhookUrl"] : selected.map(([key]) => key);

        if (
          keys.some(
            (key) =>
              !latest.some(
                (v) =>
                  v._id === key &&
                  (mode === "test" || !v.blocked) &&
                  v.value === original()[key],
              ),
          )
        ) {
          return false;
        }

        if (mode === "test") {
          await api.testServiceHooks(signal);
        } else if (p.webhook) {
          const data: SettingMap = {};

          if (keys.includes("Livechat_webhookUrl")) {
            // A different path may belong to a different integration even on the same host.
            if (latest.some((v) => v._id === "Livechat_secret_token" && v.blocked)) {
              return false;
            }

            data.LivechatSecretToken = String(values().Livechat_webhookUrl ?? "").trim()
              ? replacement().trim()
              : "";
          }

          for (const [id, , name] of hooks) {
            if (keys.includes(id)) {
              data[name] =
                id === "Livechat_http_timeout"
                  ? Number(values()[id])
                  : id === "Livechat_webhookUrl"
                    ? String(values()[id] ?? "").trim()
                    : values()[id];
            }
          }

          await api.saveServiceHooks(data, signal);
        } else {
          await api.saveAppearance(
            keys.map((_id) => ({ _id, value: values()[_id] })),
            signal,
          );
        }

        return true;
      },

      (ok) => {
        status.set(ok ? "sent" : "changedSettings");
        if (ok && mode === "save") {
          refresh();
        }
      },
    );
  }

  refresh();

  return (
    <View style={{ gap: 8 }}>
      <If when={!p.webhook}>
        <View style={card()} selectable>
          <Text style={body()}>{t("admin.widgetInstall")}</Text>
          <Text style={note()}>
            {base}
            {"\n"}
            {base}/rocketchat-livechat.min.js
          </Text>

          <If when={domains() !== undefined}>
            <Text style={note()}>
              {t("admin.widgetDomains")} · {domains() || "—"}
            </Text>
          </If>
        </View>

        <View style={row}>
          <Each of={["Livechat_title", "Livechat_offline_title"]}>
            {(id) => (
              <View
                style={{
                  flex: 1,
                  minWidth: 145,
                  padding: 12,
                  borderRadius: 8,
                  backgroundColor: color(values()[id() + "_color"])
                    ? String(values()[id() + "_color"])
                    : "#385ca8",
                }}
              >
                <Text style={{ fontSize: 14, color: "#ffffff", fontWeight: 600 }}>
                  {String(values()[id()] ?? "")}
                </Text>

                <If when={id() === "Livechat_offline_title"}>
                  <Text style={{ fontSize: 12, color: "#fff" }}>
                    {String(values().Livechat_offline_message ?? "")}
                  </Text>
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>

      <Feedback task={task} empty={!fields().length} />

      <Each of={fields()} key={(entry) => entry[0]}>
        {(entry) => {
          const id = entry()[0];
          const lockedNow = () => task.busy() || locked().has(id);
          const title = () => t(`admin.${entry()[1]}`);

          return (
            <View style={row}>
              <Text style={{ ...body(), width: 158 }}>{title()}</Text>

              <If
                when={typeof values()[id] === "boolean"}
                else={
                  <Input
                    testID={"config-" + id}
                    accessibilityLabel={title()}
                    readonly={lockedNow()}
                    value={String(values()[id] ?? "")}
                    onChange={({ value }) => set(id, value)}
                    style={{
                      ...body(),
                      flex: 1,
                      minWidth: 135,
                      height: 34,
                      paddingHorizontal: 7,
                      borderWidth: 1,
                      borderRadius: 6,
                      borderColor: "#8493ab",
                    }}
                  />
                }
              >
                <Action
                  id={"config-" + id}
                  primary={values()[id] === true}
                  disabled={lockedNow()}
                  label={t(values()[id] ? "admin.enabled" : "admin.disabled")}
                  action={() => set(id, !values()[id])}
                />
              </If>
            </View>
          );
        }}
      </Each>

      <If when={changingHook()}>
        <Text style={note()}>{t("admin.hookRotate")}</Text>

        <If when={!!values().Livechat_webhookUrl && !locked().has("Livechat_secret_token")}>
          <View style={row}>
            <Field
              masked
              id="hook-new-token"
              label={t("admin.hookNewToken")}
              value={replacement}
              disabled={task.busy() || !!confirm()}
            />
          </View>
        </If>
      </If>

      <If when={!valid()}>
        <Text style={note()}>{t("admin.invalidSettings")}</Text>
      </If>

      <View style={row}>
        <Action
          id="config-save"
          disabled={task.busy() || !valid() || !changes().length}
          primary
          label={t("admin.save")}
          action={() => confirm.set("save")}
        />

        <Action
          id="config-reset"
          disabled={task.busy()}
          label={t("nav.refresh")}
          action={() => {
            status.set(null);
            refresh();
          }}
        />

        <If when={p.webhook && p.w.sitePermission("view-livechat-webhooks")}>
          <Action
            id="config-test"
            disabled={task.busy() || !!changes().length || !original().Livechat_webhookUrl}
            label={t("admin.hookTest")}
            action={() => confirm.set("test")}
          />
        </If>
      </View>

      <If when={confirm()}>
        <Text style={body()}>
          {t(confirm() === "save" ? "admin.reviewSettings" : "admin.hookConfirm")}
        </Text>

        <View style={row}>
          <Action id="config-confirm" primary label={t("security.confirm")} action={apply} />
          <Action label={t("message.cancel")} action={() => confirm.set(null)} />
        </View>
      </If>

      <If when={status()}>
        {(value) => (
          <Text testID="config-result" style={note()}>
            {t(`admin.${value()}`)}
          </Text>
        )}
      </If>
    </View>
  );
}

const conditions = [
  ["page-url", "rulePage"],
  ["time-on-site", "ruleTime"],
  ["chat-opened-by-visitor", "ruleChat"],
  ["after-guest-registration", "ruleRegister"],
] as const;

// The widget tests page-url against the parent URL. Preview only bounded,
// simple expressions on the UI thread. The server can store more complex ones.
function testURL(pattern: string, example: string) {
  if (!pattern.trim() || !example.trim()) {
    return "";
  }

  const simple = pattern.replace(/\\./g, "");

  if (
    pattern.length > 256 ||
    example.length > 1024 ||
    /[(){}|]/.test(simple) ||
    (simple.match(/[+*?]/g)?.length ?? 0) > 1
  ) {
    return t("admin.rulePreviewLimited");
  }

  try {
    return t(
      new RegExp(pattern.trim(), "g").test(example.trim())
        ? "admin.ruleMatch"
        : "admin.ruleMiss",
    );
  } catch {
    return t("admin.invalidSettings");
  }
}

export function RulePanel(p: { w: Workspace }) {
  const api = p.w.client.management;
  const task = useTask();
  const list = signal<SupportRule[]>([]);
  const total = signal(0);
  const editing = signal("");
  const name = signal("");
  const description = signal("");
  const condition = signal("page-url");
  const example = signal("");
  const value = signal("");
  const reply = signal("");
  const once = signal(true);
  const enabled = signal(false);
  const pending = signal<{ rule: SupportRule; remove: boolean } | null>(null);
  const simple = (r: SupportRule) =>
    r.conditions.length === 1 &&
    conditions.some(([key]) => r.conditions[0].name === key) &&
    r.actions.length === 1 &&
    r.actions[0].name === "send-message" &&
    r.actions[0].params?.sender === "queue";

  function load(more = false) {
    if (!more) {
      list.set([]);
      total.set(0);
    }

    void task.run(
      (cancel) => api.rules(list().length, cancel),
      (r) => {
        list.update((entries) => [...entries, ...r.triggers]);
        total.set(r.total);
      },
    );
  }

  function edit(item?: SupportRule) {
    pending.set(null);
    editing.set(item?._id || "");
    name.set(item?.name || "");
    description.set(item?.description || "");
    condition.set(item?.conditions[0]?.name || "page-url");
    example.set("");
    value.set(item?.conditions[0]?.value || "");
    reply.set(item?.actions[0]?.params?.msg || "");
    enabled.set(!!item?.enabled);
    once.set(item?.runOnce ?? true);
  }

  const hasValue = () => condition() === "page-url" || condition() === "time-on-site";

  function valid() {
    if (!name().trim() || !reply().trim()) {
      return false;
    }

    if (condition() === "time-on-site") {
      return /^\d+$/.test(value().trim()) && Number(value().trim()) <= 2147483;
    }

    if (condition() === "page-url") {
      const pattern = value().trim();
      if (!pattern) {
        return false;
      }

      try {
        new RegExp(pattern);
      } catch {
        return false;
      }
    }

    return true;
  }

  function prepare() {
    if (!valid()) {
      return;
    }

    const rule: SupportRule = {
      _id: editing() || undefined,
      name: name().trim(),
      description: description().trim(),
      enabled: enabled(),
      runOnce: once(),
      conditions: [{ name: condition(), value: hasValue() ? value().trim() : "" }],
      actions: [{ name: "send-message", params: { sender: "queue", msg: reply().trim() } }],
    };

    pending.set({ rule, remove: false });
  }

  function apply() {
    const change = pending();
    if (!change || task.busy() || !p.w.sitePermission("view-livechat-manager")) {
      return;
    }

    void task.run(
      (cancel) =>
        change.remove
          ? api.removeRule(change.rule._id!, cancel)
          : api.storeRule(change.rule, cancel),
      () => {
        edit();
        load();
      },
    );
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <View style={card()}>
        <View style={row}>
          <Field
            id="rule-name"
            label={t("admin.assetName")}
            value={name}
            disabled={task.busy()}
          />

          <Field
            id="rule-description"
            label={t("admin.ruleDescription")}
            value={description}
            disabled={task.busy()}
          />
        </View>

        <View style={row}>
          <Each of={conditions}>
            {(kind) => (
              <Action
                id={"rule-" + kind()[0]}
                label={t(`admin.${kind()[1]}`)}
                primary={condition() === kind()[0]}
                disabled={task.busy()}
                action={() => {
                  value.set("");
                  example.set("");
                  condition.set(kind()[0]);
                }}
              />
            )}
          </Each>
        </View>

        <If when={hasValue()}>
          <View style={row}>
            <Field
              id="rule-value"
              value={value}
              label={t("admin.ruleCondition")}
              disabled={task.busy()}
            />
          </View>
        </If>

        <If when={condition() === "page-url"}>
          <View style={row}>
            <Field
              id="rule-example"
              value={example}
              label={t("admin.ruleExample")}
              disabled={task.busy()}
            />

            <Text testID="rule-preview" style={note()}>
              {testURL(value(), example())}
            </Text>
          </View>
        </If>

        <View style={row}>
          <Field
            id="rule-reply"
            value={reply}
            label={t("admin.ruleReply")}
            disabled={task.busy()}
          />
        </View>

        <View style={row}>
          <Action
            id="rule-enabled"
            label={t(enabled() ? "admin.enabled" : "admin.disabled")}
            primary={enabled()}
            disabled={task.busy()}
            action={() => enabled.set(!enabled())}
          />

          <Action
            id="rule-once"
            label={t("admin.ruleOnce")}
            primary={once()}
            disabled={task.busy()}
            action={() => once.set(!once())}
          />

          <Action
            id="rule-save"
            primary
            disabled={!valid() || task.busy()}
            label={t("admin.save")}
            action={prepare}
          />

          <Action label={t("message.cancel")} disabled={task.busy()} action={() => edit()} />
        </View>
      </View>

      <Feedback task={task} empty={!list().length} />

      <If when={pending()}>
        {(change) => (
          <View style={card()}>
            <Text style={body()}>
              {change().remove
                ? t("admin.assetDelete", { name: change().rule.name })
                : [
                    t("admin.reviewSettings"),
                    change().rule.name,
                    t(change().rule.enabled ? "admin.enabled" : "admin.disabled"),
                  ].join(" · ")}
            </Text>

            <View style={row}>
              <Action
                id="rule-confirm"
                disabled={task.busy()}
                primary
                label={t("security.confirm")}
                action={apply}
              />

              <Action
                disabled={task.busy()}
                label={t("message.cancel")}
                action={() => pending.set(null)}
              />
            </View>
          </View>
        )}
      </If>

      <Each of={list()} key={(item) => item._id!}>
        {(item) => (
          <View style={card()}>
            <Text style={body()}>
              {item().name} · {t(item().enabled ? "admin.enabled" : "admin.disabled")}
            </Text>

            <Text style={note()}>{item().description}</Text>
            <If when={!simple(item())}>
              <Text style={note()}>{t("admin.ruleComplex")}</Text>
            </If>

            <View style={row}>
              <If when={simple(item())}>
                <Action
                  id={"rule-edit-" + item().name}
                  disabled={task.busy()}
                  label={t("admin.edit")}
                  action={() => edit(item())}
                />
              </If>

              <Action
                id={"rule-toggle-" + item().name}
                disabled={task.busy()}
                label={t(item().enabled ? "admin.disabled" : "admin.enabled")}
                action={() =>
                  pending.set({ rule: { ...item(), enabled: !item().enabled }, remove: false })
                }
              />

              <Action
                id={"rule-delete-" + item().name}
                disabled={task.busy()}
                label={t("admin.remove")}
                action={() => pending.set({ rule: item(), remove: true })}
              />
            </View>
          </View>
        )}
      </Each>

      <If when={list().length < total()}>
        <Action label={t("room.loadMore")} disabled={task.busy()} action={() => load(true)} />
      </If>
    </View>
  );
}
