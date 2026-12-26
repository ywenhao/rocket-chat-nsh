import { Input } from "nsh/base";
import { palette as c } from "./theme";
import { signal, View, Text } from "nsh";
import { t } from "nsh/i18n";
import { RequestError, type VerificationMethod, type Client } from "./protocol";
import { setupKeys, type SiteOption } from "./features";
import { body, note, card, row, Field, Feedback, useTask } from "./ManagementControls";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

type Fields = Awaited<ReturnType<Client["setupFields"]>>;
const labels = ["site", "organization", "industry", "size", "country"] as const;

export function setupData(fields: Fields, values: Record<string, string>) {
  const edits: SiteOption[] = [];

  for (const key of setupKeys) {
    const field = fields.find((f) => f._id === key);
    if (!field) {
      continue;
    }

    const value = values[key]?.trim();

    if (
      !value ||
      value.length > 200 ||
      (field.values?.length && !field.values.some((o) => o.key === value))
    ) {
      return;
    }

    if (value !== field.value) {
      edits.push({ _id: key, value });
    }
  }

  return fields.some((f) => f._id === "Site_Name") ? edits : undefined;
}

export function SetupPanel(p: { w: Workspace }) {
  const task = useTask();
  const client = p.w.client;
  const fields = signal<Fields>([]);
  const values = signal<Record<string, string>>({});
  const review = signal(false);
  const saved = signal(false);
  const proof = signal("");
  const method = signal<VerificationMethod | undefined>(undefined);
  const canEdit = () =>
    p.w.isAdmin() && p.w.sitePermission("edit-privileged-setting") && p.w.setupPending();
  const changes = () => setupData(fields(), values());

  function load() {
    review.set(false);
    proof.set("");
    method.set(undefined);
    void task.run(
      (signal) => client.setupFields(signal),
      (list) => {
        fields.set(list);
        values.set(
          Object.fromEntries(
            list
              .filter((x) => typeof x.value === "string")
              .map((x) => [x._id, String(x.value)]),
          ),
        );
      },
    );
  }

  function save(complete: boolean) {
    if (!canEdit() || task.busy()) {
      return;
    }

    const edits = changes();
    const kind = method();
    if (!edits || (kind && !proof())) {
      return;
    }

    const check = kind ? { method: kind, code: proof() } : undefined;
    proof.set("");
    void task.run(
      async (signal) => {
        // A completed wizard returns 403. Never write without a fresh server step.
        const current = await client.setupFields(signal);

        if (
          !setupData(current, values()) ||
          setupKeys.some(
            (key) =>
              fields().find((f) => f._id === key)?.value !==
              current.find((f) => f._id === key)?.value,
          )
        ) {
          throw new RequestError(400, "error.staleSetup");
        }

        if (!canEdit() || signal.aborted) {
          throw new RequestError(403, "error.forbidden");
        }

        try {
          await client.saveDeployment(
            edits,
            values().Site_Name.trim(),
            complete,
            signal,
            check,
          );
        } catch (e) {
          if (!signal.aborted && e instanceof RequestError && e.challenge) {
            method.set(e.challenge);
          }

          throw e;
        }

        if (complete && (await client.publicSettings()).setupWizard) {
          throw new RequestError(400, "error.staleSetup");
        }
      },

      () => {
        p.w.siteName.set(values().Site_Name.trim());
        saved.set(true);
        if (complete) {
          p.w.setupPending.set(false);
        } else {
          load();
        }
      },
    );
  }

  load();

  return (
    <View style={card()}>
      <Text style={{ ...body(), fontWeight: 600 }}>{t("deploy.title")}</Text>
      <Text style={note()}>{t("deploy.note")}</Text>
      <Feedback task={task} />
      <If when={saved()}>
        <Text style={note()}>{t("admin.sent")}</Text>
      </If>

      <Each of={setupKeys}>
        {(key, i) => {
          const field = () => fields().find((f) => f._id === key());
          const value = () => values()[key()] ?? "";

          function edit(v: string) {
            values.update((old) => ({ ...old, [key()]: v }));
            saved.set(false);
          }

          const input = signal("");
          const options = () =>
            field()
              ?.values?.filter(
                (v) =>
                  v.key?.toLowerCase().includes(input().toLowerCase()) ||
                  v.i18nLabel?.toLowerCase().includes(input().toLowerCase()),
              )
              .slice(0, 10) ?? [];
          return (
            <If when={field()}>
              <View style={{ gap: 5 }}>
                <Text style={body()}>{t(`deploy.${labels[i()]}`) + " · " + value()}</Text>

                <If when={!review() && !task.busy()}>
                  <If
                    when={!!field()?.values?.length}
                    else={<SetupText name={key()} value={value()} change={edit} />}
                  >
                    <View style={row}>
                      <Field
                        id={"setup-" + key()}
                        label={t("directory.search")}
                        value={input}
                      />
                    </View>

                    <View style={row}>
                      <Each of={options()}>
                        {(entry) => (
                          <Action
                            id={"choice-" + key() + "-" + entry().key}
                            primary={entry().key === value()}
                            label={
                              entry()
                                .i18nLabel?.replace(/^Country_/, "")
                                .replaceAll("_", " ") || entry().key
                            }
                            action={() => edit(entry().key)}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </If>
              </View>
            </If>
          );
        }}
      </Each>

      <If when={method()}>
        <View style={row}>
          <Field
            id="setup-proof"
            masked
            label={t(method() === "password" ? "account.password" : "sso.code")}
            value={proof}
          />
        </View>
      </If>

      <View style={row}>
        <If
          when={review()}
          else={
            <Action
              id="setup-next"
              label={t("deploy.review")}
              disabled={!changes() || task.busy()}
              action={() => review.set(true)}
            />
          }
        >
          <Action
            id="setup-back"
            label={t("login.back")}
            disabled={task.busy()}
            action={() => {
              review.set(false);
              proof.set("");
              method.set(undefined);
            }}
          />

          <Action
            id="setup-save"
            label={t("deploy.later")}
            disabled={task.busy() || !changes()?.length || (!!method() && !proof().trim())}
            action={() => save(false)}
          />

          <Action
            id="setup-finish"
            label={t("deploy.finish")}
            primary
            disabled={task.busy() || (!!method() && !proof().trim())}
            action={() => save(true)}
          />
        </If>

        <Action label={t("nav.refresh")} disabled={task.busy()} action={load} />
      </View>
    </View>
  );
}

function SetupText(p: { name: string; value: string; change: (value: string) => void }) {
  return (
    <Input
      testID={"setup-" + p.name}
      value={p.value}
      maxLength={200}
      onChange={({ value }) => p.change(value)}
      style={{
        height: 34,
        paddingHorizontal: 8,
        borderWidth: 1,
        borderRadius: 6,
        borderColor: c().line,
        color: c().text,
      }}
    />
  );
}
