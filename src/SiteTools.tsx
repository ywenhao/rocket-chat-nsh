import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { emailAddresses } from "./export";
import { callbackAddresses, type Consultation, type OAuthApp } from "./management";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

export function OAuthPanel(p: { w: Workspace }) {
  const api = p.w.client.management;
  const task = useTask();
  const apps = signal<OAuthApp[]>([]);
  const name = signal("");
  const id = signal("");
  const callbacks = signal("");
  const active = signal(false);
  const action = signal<"save" | "delete" | null>(null);
  const pending = signal<OAuthApp | null>(null);
  const created = signal<{ clientId: string; secret: string } | undefined>(undefined);
  const reveal = signal(false);
  const can = () => p.w.sitePermission("manage-oauth-apps");

  function refresh() {
    if (!can()) {
      return;
    }

    void task.run(
      (token) => api.oauthApps(token),
      (list) => apps.set(list),
    );
  }

  function edit(app?: OAuthApp) {
    name.set(app?.name ?? "");
    id.set(app?.id ?? "");
    active.set(app?.active ?? false);
    callbacks.set(app?.redirectUri ?? "");
    pending.set(null);
    action.set(null);
    reveal.set(false);
    created.set(undefined);
  }

  function save() {
    const app = pending();
    if (!app || !can() || task.busy() || !action()) {
      return;
    }

    const deleting = action() === "delete";
    void task.run(
      async (signal) => {
        if (deleting) {
          await api.removeOAuth(app.id, signal);
          return;
        }

        return api.saveOAuth(app, signal);
      },

      (result) => {
        edit();
        created.set(result);
        refresh();
      },
    );
  }

  refresh();

  return (
    <View style={{ gap: 8 }}>
      <If when={created()}>
        {(app) => (
          <View style={card()}>
            <Text style={body()}>{t("admin.secretOnce")}</Text>
            <View selectable>
              <Text style={body()}>Client ID · {app().clientId}</Text>
            </View>

            <If
              when={reveal()}
              else={
                <Action
                  id="oauth-reveal"
                  label={t("admin.showSecret")}
                  action={() => reveal.set(true)}
                />
              }
            >
              <View selectable>
                <Text style={body()}>{app().secret}</Text>
              </View>
            </If>

            <Action
              id="oauth-dismiss"
              label={t("admin.discardSecret")}
              action={() => {
                reveal.set(false);
                created.set(undefined);
              }}
            />
          </View>
        )}
      </If>

      <If
        when={pending()}
        else={
          <View style={card()}>
            <View style={row}>
              <Field
                id="oauth-name"
                value={name}
                label={t("admin.assetName")}
                disabled={task.busy()}
              />

              <Action
                id="oauth-active"
                primary={active()}
                disabled={task.busy()}
                label={t(active() ? "admin.activeApp" : "admin.inactiveApp")}
                action={() => active.set(!active())}
              />
            </View>

            <View style={row}>
              <Field
                id="oauth-callback"
                value={callbacks}
                label={t("admin.callbacks")}
                disabled={task.busy()}
              />
            </View>

            <If when={callbacks() && !callbackAddresses(callbacks())}>
              <Text style={note()}>{t("error.callback")}</Text>
            </If>

            <View style={row}>
              <Action
                primary
                id="oauth-save"
                label={t("admin.save")}
                disabled={task.busy() || !name().trim() || !callbackAddresses(callbacks())}
                action={() => {
                  action.set("save");
                  pending.set({
                    name: name().trim(),
                    id: id(),
                    active: active(),
                    clientId: "",
                    redirectUri: callbackAddresses(callbacks()),
                  });
                }}
              />

              <If when={id()}>
                <Action label={t("message.cancel")} action={() => edit()} />
              </If>
            </View>
          </View>
        }
      >
        {(app) => (
          <View style={card()}>
            <Text style={body()}>
              {action() === "delete"
                ? t("admin.assetDelete", { name: app().name })
                : t("admin.applyApp")}
            </Text>

            <Text style={body()}>
              {app().name} · {t(app().active ? "admin.activeApp" : "admin.inactiveApp")}
            </Text>

            <Text style={note()}>{app().redirectUri}</Text>

            <View style={row}>
              <Action
                primary
                id="oauth-confirm"
                label={t("security.confirm")}
                disabled={task.busy()}
                action={save}
              />

              <Action
                label={t("message.cancel")}
                disabled={task.busy()}
                action={() => pending.set(null)}
              />
            </View>
          </View>
        )}
      </If>

      <Feedback task={task} empty={!apps().length} />

      <Each of={apps()} key={(app) => app.id}>
        {(app) => (
          <View style={card()}>
            <Text style={body()}>
              {app().name} · {t(app().active ? "admin.activeApp" : "admin.inactiveApp")}
            </Text>

            <View selectable>
              <Text style={note()}>
                {app().clientId} · {app().redirectUri}
              </Text>
            </View>

            <View style={row}>
              <Action
                id={"oauth-edit-" + app().id}
                label={t("admin.edit")}
                disabled={task.busy() || !!pending()}
                action={() => edit(app())}
              />

              <Action
                id={"oauth-delete-" + app().id}
                label={t("admin.remove")}
                disabled={task.busy() || !!pending()}
                action={() => {
                  action.set("delete");
                  pending.set(app());
                }}
              />
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

export function TranscriptPanel(p: { w: Workspace; chat: Consultation; licensed: boolean }) {
  const task = useTask();
  const open = signal(false);
  const email = signal("");
  const subject = signal("");
  const requested = signal(!!p.chat.requested);
  const done = signal(false);
  const pdf = () => !!p.chat.closed;
  const can = () =>
    pdf()
      ? p.licensed && p.w.sitePermission("request-pdf-transcript")
      : p.w.sitePermission("send-omnichannel-chat-transcript");
  const action = () => (pdf() ? "pdf" : requested() ? "cancel" : "email");
  const valid = () =>
    action() !== "email" ||
    (emailAddresses(email())?.length === 1 && !!subject().trim() && !/[\r\n]/.test(subject()));
  const label = () =>
    t(
      pdf()
        ? "admin.transcriptPDF"
        : requested()
          ? "admin.transcriptCancel"
          : "admin.transcript",
    );

  function submit() {
    if (!open() || !can() || !valid() || task.busy()) {
      return;
    }

    const kind = action();
    const targetEmail = kind === "email" ? (emailAddresses(email())?.[0] ?? "") : "";
    if (kind === "email" && !targetEmail) {
      return;
    }

    void task.run(
      (signal) =>
        p.w.client.management.transcript(p.chat.id, kind, signal, {
          email: targetEmail,
          subject: subject().trim(),
        }),
      () => {
        requested.set(kind === "email");
        done.set(true);
        open.set(false);
        email.set("");
        subject.set("");
      },
    );
  }

  return (
    <If when={can()}>
      <View style={{ gap: 6 }}>
        <If
          when={pdf() && p.chat.hasPDF}
          else={
            <If when={!done() || !pdf()}>
              <View style={row}>
                <Action
                  id={"transcript-" + p.chat.id}
                  label={label()}
                  disabled={task.busy()}
                  action={() => {
                    done.set(false);
                    open.set(!open());
                  }}
                />
              </View>
            </If>
          }
        >
          <Text style={note()}>{t("admin.transcriptReady")}</Text>
        </If>

        <If when={open()}>
          <Text style={body()}>
            {t("admin.transcriptConfirm", { name: p.chat.name })} · {label()}
          </Text>

          <If when={action() === "email"}>
            <View style={row}>
              <Field
                id="transcript-email"
                value={email}
                label={t("admin.transcriptMail")}
                disabled={task.busy()}
              />

              <Field
                id="transcript-subject"
                value={subject}
                label={t("export.subject")}
                disabled={task.busy()}
              />
            </View>
          </If>

          <View style={row}>
            <Action
              id="transcript-confirm"
              primary
              disabled={!valid() || task.busy()}
              label={t("security.confirm")}
              action={submit}
            />

            <Action
              label={t("message.cancel")}
              disabled={task.busy()}
              action={() => {
                open.set(false);
                email.set("");
                subject.set("");
              }}
            />
          </View>
        </If>

        <Feedback task={task} />
        <If when={done()}>
          <Text style={note()}>{t("admin.sent")}</Text>
        </If>
      </View>
    </If>
  );
}
