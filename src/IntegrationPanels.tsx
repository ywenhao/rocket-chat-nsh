import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { Action } from "./ui";
import {
  validHook,
  validInbox,
  usesChannel,
  outgoingEvents,
  type HookData,
  type HookView,
  type HookType,
  type Inbox,
  type InboxData,
  type MailServer,
} from "./integrations";
import type { Workspace } from "./workspace";

export function managesHooks(w: Workspace, kind: HookType, existing?: HookView | null) {
  return (
    w.sitePermission("manage-" + kind + "-integrations") ||
    (w.sitePermission("manage-own-" + kind + "-integrations") &&
      (!existing || existing.owner === w.me.id))
  );
}

function csv(input: string) {
  return [
    ...new Set(
      input
        .split(/[,，\n]/u)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

export function HooksPanel(p: { w: Workspace; kind: HookType }) {
  const api = p.w.client.management.integrations;
  const task = useTask();
  const kind = p.kind;
  const incoming = kind === "incoming";
  const items = signal<HookView[]>([]);
  const total = signal(0);
  const current = signal<HookView | null>(null);
  const name = signal("");
  const username = signal(incoming ? "" : p.w.me.profile.username);
  const enabled = signal(false);
  const channel = signal("");
  const event = signal<HookData["event"]>("sendMessage");
  const urls = signal("");
  const token = signal("");
  const words = signal("");
  const target = signal("");
  const pending = signal(false);
  const stale = signal(false);
  const path = signal("");
  const reveal = signal(false);
  const locked = () => task.busy() || pending();
  const form = (): HookData => ({
    name: name().trim(),
    username: username().trim().replace(/^@/, ""),
    channel: channel().trim(),
    event: event(),
    enabled: enabled(),
    urls: csv(urls()),
    triggerWords: csv(words()),
    targetRoom: target().trim(),
  });

  const needsToken = () =>
    !incoming &&
    (!current() || JSON.stringify(current()?.urls) !== JSON.stringify(form().urls));
  const valid = () =>
    managesHooks(p.w, kind, current()) &&
    validHook(kind, form()) &&
    (!needsToken() || !!token().trim());

  function edit(item?: HookView) {
    current.set(item ?? null);
    pending.set(false);
    stale.set(false);
    reveal.set(false);
    path.set("");
    name.set(item?.name ?? "");
    username.set(item?.username ?? (incoming ? "" : p.w.me.profile.username));
    channel.set(item?.channel ?? "");
    enabled.set(!!item?.enabled);
    event.set(item?.event ?? "sendMessage");
    urls.set(item?.urls.join(",") ?? "");
    token.set("");
    words.set(item?.triggerWords.join(",") ?? "");
    target.set(item?.targetRoom ?? "");
  }

  const rawOffset = signal(0);

  function load(more = false) {
    if (!more) {
      items.set([]);
      rawOffset.set(0);
      total.set(0);
    }

    const nextOffset = more ? rawOffset() : 0;
    void task.run(
      (cancel) => api.hooks(kind, nextOffset, cancel),
      (page) => {
        items.update((old) => {
          const seen = new Set(old.map((item) => item.id));
          return [...old, ...page.items.filter((item) => !seen.has(item.id))];
        });

        rawOffset.set(nextOffset + page.rawCount);
        total.set(page.rawCount ? page.total : nextOffset);
      },
    );
  }

  function apply() {
    if (!pending() || !valid() || task.busy()) {
      return;
    }

    pending.set(false);
    void task.run(
      (cancel) => api.saveHook(kind, current(), form(), token(), cancel),
      (result) => {
        if (!result) {
          stale.set(true);
          return;
        }

        edit();
        path.set(result.path);
        load();
      },
    );
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <If when={!!path()}>
        <View style={card()}>
          <Text style={note()}>{t("admin.newHook")}</Text>

          <If
            when={reveal()}
            else={
              <Action
                id="hook-reveal"
                label={t("admin.showSecret")}
                action={() => reveal.set(true)}
              />
            }
          >
            <View selectable>
              <Text style={body()}>{p.w.client.base + path()}</Text>
            </View>
          </If>

          <Action
            id="hook-dismiss"
            label={t("message.cancel")}
            action={() => {
              path.set("");
              reveal.set(false);
            }}
          />
        </View>
      </If>

      <View style={card()}>
        <If when={incoming}>
          <Text style={note()}>{t("error.hookActor")}</Text>
        </If>

        <View style={row}>
          <Field
            id="integration-name"
            label={t("admin.assetName")}
            value={name}
            disabled={locked()}
          />

          <Field
            id="integration-actor"
            label={t("admin.actor")}
            value={username}
            disabled={locked() || (incoming && !!current())}
          />

          <Action
            id="integration-enabled"
            primary={enabled()}
            disabled={locked()}
            label={t(enabled() ? "admin.enabled" : "admin.disabled")}
            action={() => enabled.set(!enabled())}
          />
        </View>

        <If when={!incoming}>
          <View style={row}>
            <Each of={outgoingEvents}>
              {(e) => (
                <Action
                  id={"integration-" + e()}
                  label={t(`admin.${e()}`)}
                  disabled={locked()}
                  primary={event() === e()}
                  action={() => event.set(e())}
                />
              )}
            </Each>
          </View>
        </If>

        <View style={row}>
          <If when={incoming || usesChannel(event())}>
            <Field
              id="integration-channel"
              value={channel}
              label={t("admin.hookChannel")}
              disabled={locked()}
            />
          </If>

          <If when={!incoming && event() === "sendMessage"}>
            <Field
              id="integration-words"
              value={words}
              label={t("admin.hookWords")}
              disabled={locked()}
            />
          </If>

          <If when={!incoming && event() === "userCreated"}>
            <Field
              id="integration-target"
              value={target}
              label={t("admin.hookChannel")}
              disabled={locked()}
            />
          </If>
        </View>

        <If when={!incoming}>
          <Text style={note()}>
            {t(needsToken() ? "admin.newHookToken" : "admin.retainToken")}
          </Text>

          <View style={row}>
            <Field
              masked
              id="integration-urls"
              label={t("admin.hookURLs")}
              value={urls}
              disabled={locked()}
            />

            <Field
              masked
              id="integration-token"
              label={t("admin.hookToken")}
              value={token}
              disabled={locked()}
            />
          </View>

          <If when={valid()}>
            <Text style={note()}>
              {form()
                .urls.map((v) => new URL(v).origin)
                .join(" · ")}
            </Text>
          </If>
        </If>

        <View style={row}>
          <Action
            id="integration-save"
            label={t("admin.save")}
            primary
            disabled={locked() || stale() || !valid()}
            action={() => pending.set(true)}
          />

          <Action label={t("message.cancel")} disabled={task.busy()} action={() => edit()} />
          <Action
            label={t("nav.refresh")}
            disabled={locked()}
            action={() => {
              edit();
              load();
            }}
          />
        </View>

        <If when={pending()}>
          <Text style={body()}>
            {[
              name(),
              username(),
              t(enabled() ? "admin.enabled" : "admin.disabled"),
              channel(),
              target(),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>

          <If when={!incoming && enabled()}>
            <Text style={note()}>{t("admin.shareEvents")}</Text>
          </If>

          <View style={row}>
            <Action
              id="integration-confirm"
              label={t("security.confirm")}
              primary
              action={apply}
            />

            <Action label={t("message.cancel")} action={() => pending.set(false)} />
          </View>
        </If>
      </View>

      <If when={stale()}>
        <Text style={note()}>{t("admin.changedSettings")}</Text>
      </If>

      <Feedback task={task} empty={!items().length} />

      <Each of={items()} key={(item) => item.id}>
        {(item) => (
          <View style={card()}>
            <View style={row}>
              <Text style={{ ...body(), flex: 1 }}>
                {item().name} · {t(item().enabled ? "admin.enabled" : "admin.disabled")}
              </Text>

              <If
                when={!item().protected && managesHooks(p.w, kind, item())}
                else={<Text style={note()}>{t("admin.hookReadonly")}</Text>}
              >
                <Action
                  id={"integration-edit-" + item().name}
                  label={t("admin.edit")}
                  disabled={locked()}
                  action={() => edit(item())}
                />
              </If>
            </View>

            <Text style={note()}>{[item().channel, "@" + item().username].join(" · ")}</Text>
          </View>
        )}
      </Each>

      <If when={rawOffset() < total()}>
        <Action disabled={locked()} label={t("room.loadMore")} action={() => load(true)} />
      </If>
    </View>
  );
}

function mailFields(port: number) {
  const server = signal("");
  const username = signal("");
  const password = signal("");
  const number = signal(String(port));
  const secure = signal(true);

  return {
    server,
    username,
    password,
    number,
    secure,
    value: (): MailServer => ({
      server: server().trim(),
      username: username().trim(),
      password: password(),
      port: /^\d+$/.test(number()) ? Number(number()) : 0,
      secure: secure(),
    }),

    reset(item?: MailServer) {
      server.set(item?.server ?? "");
      username.set(item?.username ?? "");
      password.set("");
      number.set(String(item?.port ?? port));
      secure.set(item?.secure ?? true);
    },
  };
}

export function InboxPanel(p: { w: Workspace }) {
  const api = p.w.client.management.integrations;
  const task = useTask();
  const items = signal<Inbox[]>([]);
  const total = signal(0);
  const current = signal<Inbox | null>(null);
  const name = signal("");
  const email = signal("");
  const active = signal(false);
  const department = signal("");
  const details = signal("");
  const sender = signal("");
  const servers = { smtp: mailFields(465), imap: mailFields(993) };
  const pending = signal(false);
  const status = signal<"sent" | "changedSettings" | null>(null);
  const locked = () => task.busy() || pending();

  function data(): InboxData {
    return {
      name: name().trim(),
      email: email().trim(),
      department: department().trim(),
      active: active(),
      description: details().trim(),
      senderInfo: sender().trim(),
      smtp: servers.smtp.value(),
      imap: { ...servers.imap.value(), maxRetries: current()?.imap.maxRetries ?? 5 },
    };
  }

  function edit(item?: Inbox) {
    pending.set(false);
    status.set(null);
    current.set(item ?? null);
    name.set(item?.name ?? "");
    email.set(item?.email ?? "");
    active.set(!!item?.active);
    department.set(item?.department ?? "");
    details.set(item?.description ?? "");
    sender.set(item?.senderInfo ?? "");
    servers.imap.reset(item?.imap);
    servers.smtp.reset(item?.smtp);
  }

  function load(more = false) {
    if (!more) {
      items.set([]);
      total.set(0);
    }

    void task.run(
      (cancel) => api.inboxes(items().length, cancel),
      (page) => {
        items.update((old) => [...old, ...page.items]);
        total.set(page.total);
      },
    );
  }

  function save() {
    if (
      !pending() ||
      task.busy() ||
      !p.w.sitePermission("manage-email-inbox") ||
      !validInbox(data(), current())
    ) {
      return;
    }

    pending.set(false);
    void task.run(
      (cancel) => api.saveInbox(current(), data(), cancel),
      (ok) => {
        if (ok) {
          edit();
          load();
        }

        status.set(ok ? "sent" : "changedSettings");
      },
    );
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <View style={card()}>
        <View style={row}>
          <Field
            id="inbox-name"
            value={name}
            label={t("admin.assetName")}
            disabled={locked()}
          />

          <Field
            id="inbox-email"
            value={email}
            label={t("admin.depEmail")}
            disabled={locked()}
          />

          <Action
            id="inbox-enabled"
            primary={active()}
            label={t(active() ? "admin.enabled" : "admin.disabled")}
            disabled={locked()}
            action={() => active.set(!active())}
          />
        </View>

        <View style={row}>
          <Field
            id="inbox-department"
            value={department}
            label={t("admin.department")}
            disabled={locked()}
          />

          <Field
            id="inbox-description"
            value={details}
            label={t("admin.ruleDescription")}
            disabled={locked()}
          />

          <Field
            id="inbox-sender"
            value={sender}
            label={t("admin.mailSender")}
            disabled={locked()}
          />
        </View>

        <Text style={note()}>{t("admin.inboxSecret")}</Text>

        <Each of={["imap", "smtp"] as const}>
          {(key) => {
            const field = servers[key()];
            const prefix = "inbox-" + key() + "-";

            return (
              <View style={{ gap: 5 }}>
                <View style={row}>
                  <Text style={body()}>{key().toUpperCase()}</Text>
                  <Field
                    id={prefix + "server"}
                    label={t("admin.mailServer")}
                    value={field.server}
                    disabled={locked()}
                  />

                  <Field
                    id={prefix + "port"}
                    label={t("admin.mailPort")}
                    value={field.number}
                    disabled={locked()}
                  />

                  <Action
                    id={prefix + "secure"}
                    label={t(field.secure() ? "admin.tlsOn" : "admin.tlsOff")}
                    primary={field.secure()}
                    disabled={locked()}
                    action={() => field.secure.set(!field.secure())}
                  />
                </View>

                <View style={row}>
                  <Field
                    id={prefix + "user"}
                    label={t("admin.actor")}
                    value={field.username}
                    disabled={locked()}
                  />

                  <Field
                    masked
                    id={prefix + "pass"}
                    label={t("account.password")}
                    value={field.password}
                    disabled={locked()}
                  />
                </View>
              </View>
            );
          }}
        </Each>

        <View style={row}>
          <Action
            id="inbox-save"
            primary
            label={t("admin.save")}
            disabled={locked() || !validInbox(data(), current())}
            action={() => pending.set(true)}
          />

          <Action label={t("message.cancel")} disabled={task.busy()} action={() => edit()} />
          <Action
            label={t("nav.refresh")}
            disabled={locked()}
            action={() => {
              edit();
              load();
            }}
          />
        </View>

        <If when={pending()}>
          <Text style={body()}>
            {[
              email(),
              department(),
              t(active() ? "admin.enabled" : "admin.disabled"),
              ...["imap", "smtp"].map((k) => {
                const cfg = servers[k as "imap" | "smtp"].value();

                return (
                  cfg.server +
                  ":" +
                  cfg.port +
                  " " +
                  t(cfg.secure ? "admin.tlsOn" : "admin.tlsOff")
                );
              }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>

          <View style={row}>
            <Action id="inbox-confirm" primary label={t("security.confirm")} action={save} />
            <Action label={t("message.cancel")} action={() => pending.set(false)} />
          </View>
        </If>

        <If when={status()}>{(v) => <Text style={note()}>{t(`admin.${v()}`)}</Text>}</If>
      </View>

      <Feedback task={task} empty={!items().length} />

      <Each of={items()} key={(i) => i._id}>
        {(item) => (
          <View style={row}>
            <Text style={{ ...body(), flex: 1 }}>
              {[
                item().name,
                item().email,
                item().department,
                t(item().active ? "admin.enabled" : "admin.disabled"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>

            <Action
              id={"inbox-edit-" + item().name}
              label={t("admin.edit")}
              disabled={locked()}
              action={() => edit(item())}
            />
          </View>
        )}
      </Each>

      <If when={items().length < total()}>
        <Action label={t("room.loadMore")} disabled={locked()} action={() => load(true)} />
      </If>
    </View>
  );
}
