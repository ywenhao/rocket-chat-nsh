import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Input } from "nsh/base";
import {
  aiSettings,
  privacyKeys,
  previewNames,
  previewSwitch,
  previewDefaults,
  parseFeatures,
  mergedFeatures,
  validOption,
  type ConfigId,
  type SiteOption,
} from "./features";
import { row, body, note, card, Feedback, Field, useTask } from "./ManagementControls";
import { RequestError, type VerificationMethod } from "./protocol";
import { palette as c } from "./theme";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

export function SiteOptions(p: { w: Workspace; features?: boolean; privacy?: boolean }) {
  const task = useTask();
  const client = p.w.client;
  const initial = signal<SiteOption[]>([]);
  const fields = signal<SiteOption[]>([]);
  const pending = signal(false);
  const proof = signal("");
  const method = signal<VerificationMethod | undefined>(undefined);
  const status = signal<"sent" | "changedSettings" | null>(null);
  const canEdit = () =>
    p.w.sitePermission("edit-privileged-setting") &&
    (!p.features || p.w.sitePermission("manage-feature-preview"));
  const locked = () => !canEdit() || task.busy() || pending();
  const ids: ConfigId[] = p.privacy
    ? [...privacyKeys]
    : p.features
      ? [previewSwitch, previewDefaults]
      : aiSettings.map((s) => s[0]);
  const value = (id: ConfigId) => fields().find((s) => s._id === id)?.value;
  const changes = () =>
    fields().filter(
      (s) => !initial().some((initial) => initial._id === s._id && initial.value === s.value),
    );
  const valid = () => changes().every(validOption);
  const features = () => mergedFeatures(parseFeatures(value(previewDefaults)), []);

  function edit(id: ConfigId, next: SiteOption["value"]) {
    if (locked()) {
      return;
    }

    status.set(null);
    fields.update((list) =>
      list.map((item) => (item._id === id ? { ...item, value: next } : item)),
    );
  }

  function cancel() {
    pending.set(false);
    proof.set("");
    method.set(undefined);
  }

  function load() {
    cancel();
    void task.run(
      async (token) => {
        const results = await Promise.all(
          ids.map(async (id): Promise<SiteOption | null> => {
            if (token.aborted) {
              return null;
            }

            try {
              return await client.siteOption(id, token);
            } catch (e) {
              if (e instanceof RequestError && [400, 404].includes(e.status)) {
                return null;
              }

              throw e;
            }
          }),
        );

        return results.filter((item): item is SiteOption => item !== null);
      },

      (list) => {
        initial.set(list);
        fields.set(list);
      },
    );
  }

  function save() {
    const edits = changes();
    if (!canEdit() || !pending() || !edits.length || !valid() || task.busy()) {
      return;
    }

    const challenge = method();
    if (challenge && !proof().trim()) {
      return;
    }

    const verification = challenge ? { method: challenge, code: proof() } : undefined;
    proof.set("");
    void task.run(
      async (token) => {
        const currentValues = await Promise.all(
          edits.map((field) => client.siteOption(field._id, token)),
        );

        for (let i = 0; i < edits.length; i++) {
          const field = edits[i];
          if (
            currentValues[i].value !== initial().find((item) => item._id === field._id)?.value
          ) {
            return "changedSettings" as const;
          }
        }

        try {
          if (token.aborted || !canEdit()) {
            throw new RequestError(403, "error.forbidden");
          }

          await client.saveSiteOptions(edits, token, verification);
        } catch (error) {
          if (!token.aborted && error instanceof RequestError && error.challenge) {
            method.set(error.challenge);
          }

          throw error;
        }

        if (!token.aborted && p.features) {
          await p.w.recheckProfilePolicy().catch(() => {});
        }

        return "sent" as const;
      },

      (result) => {
        cancel();
        status.set(result);
        if (result === "sent") {
          load();
        }
      },
    );
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <Feedback task={task} empty={!fields().length} />

      <If when={p.features}>
        <Text style={note()}>{t("admin.featureDefaults")}</Text>

        <If when={typeof value(previewSwitch) === "boolean"}>
          <Action
            id="feature-allow"
            label={t("admin.featureAllow")}
            primary={value(previewSwitch) === true}
            disabled={locked()}
            action={() => edit(previewSwitch, !value(previewSwitch))}
          />
        </If>

        <If when={value(previewDefaults) !== undefined}>
          <View style={row}>
            <Each of={previewNames}>
              {(name) => (
                <Action
                  id={"default-" + name()}
                  label={t(`admin.${name()}`)}
                  primary={features().some((v) => v.name === name() && v.value)}
                  disabled={locked()}
                  action={() => {
                    edit(
                      previewDefaults,
                      JSON.stringify(
                        features().map((v) =>
                          v.name === name() ? { ...v, value: !v.value } : v,
                        ),
                      ),
                    );
                  }}
                />
              )}
            </Each>
          </View>
        </If>
      </If>

      <If when={p.privacy}>
        <Text style={note()}>{t("deploy.visitors")}</Text>

        <Each of={privacyKeys}>
          {(key) => (
            <If when={value(key()) !== undefined}>
              <View style={row}>
                <Text style={body()}>
                  {t(
                    key() === privacyKeys[0]
                      ? "deploy.unknown"
                      : key() === privacyKeys[1]
                        ? "deploy.unverified"
                        : "deploy.verification",
                  )}
                </Text>

                <If
                  when={key() === privacyKeys[2]}
                  else={
                    <Action
                      id={"privacy-" + key()}
                      primary={!!value(key())}
                      label={t(value(key()) ? "admin.enabled" : "admin.disabled")}
                      disabled={locked()}
                      action={() => edit(key(), !value(key()))}
                    />
                  }
                >
                  <Each of={["never", "once", "always"] as const}>
                    {(v) => (
                      <Action
                        id={"verify-" + v()}
                        label={t(`deploy.${v()}`)}
                        primary={value(key()) === v()}
                        disabled={locked()}
                        action={() => edit(key(), v())}
                      />
                    )}
                  </Each>
                </If>
              </View>
            </If>
          )}
        </Each>
      </If>

      <If when={!p.features && !p.privacy}>
        <Text style={note()}>{t("admin.aiNote")}</Text>

        <Each of={["AI_LLM_", "AI_Intelligent_Search_"]}>
          {(group) => {
            const spec = () =>
              aiSettings.filter(([id]) => id.startsWith(group()) && value(id) !== undefined);
            return (
              <If when={spec().length}>
                <View style={card()}>
                  <Text style={{ ...body(), fontWeight: 700 }}>
                    {t(group() === "AI_LLM_" ? "admin.aiProvider" : "admin.aiSearch")}
                  </Text>

                  <Each of={spec()} key={(s) => s[0]}>
                    {(entry) => {
                      const [id, label, type] = entry();

                      return (
                        <View style={row}>
                          <Text style={{ ...body(), width: 163 }}>{t(`admin.${label}`)}</Text>

                          <If
                            when={type === "toggle"}
                            else={
                              <Input
                                testID={"option-" + id}
                                accessibilityLabel={t(`admin.${label}`)}
                                readonly={locked()}
                                value={String(value(id) ?? "")}
                                onChange={({ value }) =>
                                  edit(
                                    id,
                                    type === "percent" && /^\d+$/.test(value)
                                      ? Number(value)
                                      : value,
                                  )
                                }
                                style={{
                                  ...body(),
                                  flex: 1,
                                  minWidth: 120,
                                  height: 34,
                                  paddingHorizontal: 8,
                                  borderWidth: 1,
                                  borderColor: c().line,
                                  borderRadius: 6,
                                }}
                              />
                            }
                          >
                            <Action
                              id={"option-" + id}
                              disabled={locked()}
                              primary={!!value(id)}
                              label={t(value(id) ? "admin.enabled" : "admin.disabled")}
                              action={() => edit(id, !value(id))}
                            />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            );
          }}
        </Each>
      </If>

      <If when={status()}>
        {(result) => <Text style={note()}>{t(`admin.${result()}`)}</Text>}
      </If>

      <If
        when={pending()}
        else={
          <View style={row}>
            <If when={canEdit()}>
              <Action
                id="options-save"
                label={t("admin.save")}
                primary
                disabled={!changes().length || !valid() || task.busy()}
                action={() => pending.set(true)}
              />
            </If>

            <Action
              id="options-reload"
              label={t("nav.refresh")}
              disabled={task.busy()}
              action={load}
            />
          </View>
        }
      >
        <Text style={body()}>{t("admin.reviewSettings")}</Text>

        <Each of={changes()}>
          {(s) => (
            <Text style={note()}>
              {s()._id} · {String(s().value)}
            </Text>
          )}
        </Each>

        <View style={row}>
          <If when={method()}>
            {(kind) => (
              <Field
                id="options-proof"
                masked
                disabled={task.busy()}
                value={proof}
                label={t(
                  kind() === "password"
                    ? "account.password"
                    : kind() === "totp"
                      ? "account.totp"
                      : "account.emailCode",
                )}
              />
            )}
          </If>

          <Action
            id="options-confirm"
            primary
            disabled={task.busy() || (!!method() && !proof())}
            label={t("security.confirm")}
            action={save}
          />

          <Action label={t("message.cancel")} disabled={task.busy()} action={cancel} />
        </View>
      </If>
    </View>
  );
}
