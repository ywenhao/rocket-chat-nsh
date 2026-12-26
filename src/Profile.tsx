import { batch, cleanup, Clipboard, computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { E2EDialog } from "./EnterprisePanels";
import { noticeText, type ErrorKey, type Notice } from "./language";
import {
  reason,
  RequestError,
  type PersonalAccessToken,
  type Profile,
  type SessionDevice,
  type Verification,
  type VerificationMethod,
} from "./protocol";
import { palette as c } from "./theme";
import { Action } from "./ui";
import type { Workspace } from "./workspace";
import { AvatarEditor, Field, TwoFactorSection } from "./ProfileSections";

const row = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
const hint = () => ({ color: c().muted, fontSize: 13 });
const fields = ["name", "username", "nickname", "email", "bio"] as const;

export function AccountForm(p: { w: Workspace; security: boolean }) {
  const w = p.w;
  // Untouched fields follow the server when an avatar change or reconnect
  // refreshes the profile while this form is open.
  const edits = signal<Partial<Profile>>({});
  const original = new Map<keyof Profile, string>();
  const conflicts = signal<(keyof Profile)[]>([]);
  const password = signal("");
  const confirm = signal("");
  const code = signal("");
  const method = signal<VerificationMethod | null>(null);
  const pendingSecAction = signal<{
    run: (verification?: Verification) => Promise<void>;
  } | null>(null);
  const busy = signal(false);
  const saved = signal(false);
  const error = signal<Notice | null>(null);
  let active = true;

  cleanup(() => {
    active = false;
    password.set("");
    confirm.set("");
    code.set("");
  });

  const locked = () =>
    w.status() === "expired" ||
    w.policy().AllowUserProfileChange === false ||
    (p.security &&
      (w.policy().AllowPasswordChange === false ||
        (w.me.hasPassword === false && w.policy().AllowPasswordChangeForOAuthUsers !== true)));
  const readonly = (field: keyof Profile) =>
    locked() ||
    (field === "name" && w.policy().AllowRealNameChange === false) ||
    (field === "username" && w.policy().AllowUsernameChange === false) ||
    (field === "email" && w.policy().AllowEmailChange === false);
  const changes = computed(() => {
    const data: Partial<Profile> = {};

    for (const key of fields) {
      const value = edits()[key]?.trim();
      if (value !== undefined && !readonly(key) && value !== w.me.profile[key].trim()) {
        data[key] = value;
      }
    }

    return data;
  });

  const invalid = computed((): ErrorKey | null => {
    if (p.security) {
      if (password().length > 256) {
        return "error.passwordLength";
      }

      if (confirm() && confirm() !== password()) {
        return "error.passwordMismatch";
      }

      return null;
    }

    const data = changes();
    if (data.name === "" && w.policy().RequireNameForSignUp) {
      return "error.name";
    }

    if (data.username === "") {
      return "error.username";
    }

    if (data.email !== undefined && !/^[^\s@]+@[^\s@]+$/.test(data.email)) {
      return "error.email";
    }

    if ((data.nickname?.length ?? 0) > 120 || (data.bio?.length ?? 0) > 260) {
      return "error.profileLength";
    }

    return null;
  });

  const disabled = () =>
    busy() ||
    (pendingSecAction()
      ? !(method() === "password" ? code() : code().trim())
      : locked() ||
        !!invalid() ||
        !!conflicts().length ||
        (p.security
          ? !password() || password() !== confirm()
          : !Object.keys(changes()).length) ||
        (!!method() && !(method() === "password" ? code() : code().trim())));

  function edited() {
    saved.set(false);
    error.set(null);
  }

  function cancelVerification() {
    pendingSecAction.set(null);
    method.set(null);
    code.set("");
    edited();
  }

  async function save() {
    if (disabled()) {
      return;
    }

    const verification = method();
    const secAction = pendingSecAction();

    if (secAction && verification) {
      busy.set(true);
      edited();

      try {
        await secAction.run({
          method: verification,
          code: verification === "password" ? code() : code().trim(),
        });

        if (active) {
          cancelVerification();
        }
      } catch (e) {
        if (!active) {
          return;
        }

        if (e instanceof RequestError && e.challenge) {
          method.set(e.challenge);
          if (e.key === "error.verification") {
            error.set(reason(e));
          }
        } else {
          cancelVerification();
          secNotice.set(reason(e));
        }
      } finally {
        if (active) {
          code.set("");
          busy.set(false);
        }
      }

      return;
    }

    const data = p.security ? { newPassword: password() } : changes();
    busy.set(true);
    edited();

    try {
      if (!p.security) {
        await w.recheckProfilePolicy();
        if (!active) {
          return;
        }

        const changed = fields.filter((key) => key in data);

        if (locked() || changed.some(readonly)) {
          cancelVerification();
          error.set({ key: "error.forbidden" });
          return;
        }

        const stale = changed.filter(
          (key) =>
            original.get(key) !== w.me.profile[key] &&
            edits()[key]?.trim() !== w.me.profile[key].trim(),
        );

        if (stale.length) {
          cancelVerification();
          conflicts.set(stale);
          return;
        }
      }

      await w.client.updateInfo(
        data,
        verification
          ? { method: verification, code: verification === "password" ? code() : code().trim() }
          : undefined,
      );

      if (active) {
        batch(() => {
          password.set("");
          confirm.set("");
          cancelVerification();
        });
      }

      if (!p.security) {
        try {
          await w.refreshProfile();

          if (active) {
            original.clear();
            conflicts.set([]);
            edits.set({});
          }
        } catch {
          if (active) {
            error.set({ key: "error.profileRefresh" });
          }

          return;
        }
      }

      if (active) {
        saved.set(true);
      }
    } catch (e) {
      if (!active) {
        return;
      }

      if (e instanceof RequestError && e.challenge) {
        method.set(e.challenge);
        if (e.key === "error.verification") {
          error.set(reason(e));
        }
      } else {
        error.set(reason(e));
      }
    } finally {
      if (active) {
        code.set("");
        busy.set(false);
      }
    }
  }

  const field = (key: keyof Profile) => (
    <Field
      id={"profile-" + key}
      label={t(`account.${key}`)}
      value={edits()[key] ?? w.me.profile[key]}
      change={(value) => {
        edited();
        if (!original.has(key)) {
          original.set(key, w.me.profile[key]);
        }

        edits.update((prev) => ({ ...prev, [key]: value }));
      }}
      locked={busy() || readonly(key)}
      multiline={key === "bio"}
    />
  );

  const showE2E = signal(false);
  const sessions = signal<SessionDevice[] | null>(null);
  const pats = signal<PersonalAccessToken[] | null>(null);
  const patName = signal("");
  const generatedPat = signal("");
  const secNotice = signal<Notice | null>(null);
  const secInfo = signal("");
  const secBusy = signal(false);

  cleanup(() => {
    generatedPat.set("");
  });

  async function loadSessions(force = false) {
    if (!force && secBusy()) {
      return;
    }

    secBusy.set(true);
    secNotice.set(null);

    try {
      const list = await w.client.listSessions();
      if (active) {
        sessions.set(list);
      }
    } catch (e) {
      if (active) {
        secNotice.set(reason(e));
      }
    } finally {
      if (active) {
        secBusy.set(false);
      }
    }
  }

  async function loadPats(force = false) {
    if (!force && secBusy()) {
      return;
    }

    secBusy.set(true);
    secNotice.set(null);

    try {
      const list = await w.client.listPATs();
      if (active) {
        pats.set(list);
      }
    } catch (e) {
      if (active) {
        secNotice.set(reason(e));
      }
    } finally {
      if (active) {
        secBusy.set(false);
      }
    }
  }

  async function runSecuredAction(op: (verification?: Verification) => Promise<void>) {
    if (secBusy() || busy()) {
      return;
    }

    secBusy.set(true);
    secNotice.set(null);

    try {
      await op(undefined);
    } catch (e) {
      if (!active) {
        return;
      }

      if (e instanceof RequestError && e.challenge) {
        pendingSecAction.set({ run: op });
        method.set(e.challenge);
        code.set("");
        error.set(null);
      } else {
        secNotice.set(reason(e));
      }
    } finally {
      if (active) {
        secBusy.set(false);
      }
    }
  }

  async function createPat() {
    const name = patName().trim();
    if (!name || secBusy()) {
      return;
    }

    generatedPat.set("");
    await runSecuredAction(async (verification) => {
      const token = await w.client.generatePAT(name, false, verification);

      if (active) {
        generatedPat.set(token);
        patName.set("");
        await loadPats(true);
      }
    });
  }

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 22, gap: 16 }}>
        <If when={locked()}>
          <Text style={hint()}>{t("account.locked")}</Text>
        </If>

        <If when={!method() && !p.security}>
          <AvatarEditor w={w} busy={busy()} setBusy={(value) => busy.set(value)} />

          <View style={row}>
            {field("name")}
            {field("username")}
          </View>

          <View style={row}>
            {field("nickname")}
            {field("email")}
          </View>

          <View style={row}>{field("bio")}</View>

          <If when={conflicts().length > 0}>
            <Text style={{ color: c().accent, fontSize: 13 }}>{t("account.conflict")}</Text>

            <Each of={conflicts()}>
              {(key) => (
                <Text style={hint()}>
                  {t(`account.${key()}`)} · {w.me.profile[key()]}
                </Text>
              )}
            </Each>

            <View style={row}>
              <Action
                id="profile-use-server"
                label={t("account.useServer")}
                action={() => {
                  const next = { ...edits() };

                  for (const key of conflicts()) {
                    delete next[key];
                    original.delete(key);
                  }

                  edits.set(next);
                  conflicts.set([]);
                }}
              />

              <Action
                id="profile-keep-local"
                label={t("account.keepLocal")}
                action={() => {
                  for (const key of conflicts()) {
                    original.set(key, w.me.profile[key]);
                  }

                  conflicts.set([]);
                }}
              />
            </View>
          </If>
        </If>

        <If when={!method() && p.security}>
          <If when={!locked()}>
            <Text style={hint()}>{t("account.securityInfo")}</Text>
          </If>

          <View style={row}>
            <Field
              id="new-password"
              label={t("account.newPassword")}
              value={password()}
              secret
              locked={locked() || busy()}
              change={(value) => {
                edited();
                password.set(value);
              }}
            />
          </View>

          <View style={row}>
            <Field
              id="confirm-password"
              label={t("account.confirm")}
              value={confirm()}
              secret
              locked={locked() || busy()}
              change={(value) => {
                edited();
                confirm.set(value);
              }}
              submit={save}
            />
          </View>

          <View style={{ height: 1, backgroundColor: c().border, marginVertical: 2 }} />

          <View style={{ gap: 10 }}>
            <View style={row}>
              <Text style={{ color: c().ink, fontWeight: 600, fontSize: 13, flex: 1 }}>
                {t("e2e.title")}
              </Text>

              <Text style={hint()}>{t("e2e.status", { state: w.e2e.state() })}</Text>
            </View>

            <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
              <If when={!w.e2e.isReady()}>
                <Action
                  id="security-e2e-unlock"
                  primary
                  label={t(w.e2e.state() === "uninitialized" ? "e2e.initialize" : "e2e.unlock")}
                  action={() => {
                    void w.syncE2EState().then((ok) => {
                      if (!active) {
                        return;
                      }

                      if (ok) {
                        showE2E.set(true);
                      } else {
                        secNotice.set({ key: "error.network" });
                      }
                    });
                  }}
                />
              </If>

              <If when={w.e2e.isReady()}>
                <Action
                  id="security-e2e-lock"
                  label={t("e2e.lock")}
                  action={() => w.lockE2E()}
                />
              </If>

              <Action
                id="security-e2e-reset"
                label={t("e2e.reset")}
                disabled={secBusy()}
                action={() => {
                  void runSecuredAction(async (verification) => {
                    await w.resetE2E(verification);
                    if (active) {
                      secInfo.set(t("e2e.resetDone"));
                    }
                  });
                }}
              />
            </View>
          </View>

          <View style={{ height: 1, backgroundColor: c().border, marginVertical: 2 }} />
          <TwoFactorSection
            w={w}
            allowTotp={
              w.policy().TwoFactorAuthentication_Enabled !== false &&
              w.policy().TwoFactorAuthentication_By_TOTP_Enabled !== false
            }
            emailBusy={secBusy()}
            toggleEmail={(enable) => {
              if (secBusy()) {
                return;
              }

              secBusy.set(true);
              secNotice.set(null);
              void w.client
                .toggleEmail2FA(enable)
                .then(() => {
                  if (active) {
                    secInfo.set(
                      t(enable ? "security.email2faEnabled" : "security.email2faDisabled"),
                    );
                  }
                })
                .catch((e: unknown) => {
                  if (active) {
                    secNotice.set(reason(e));
                  }
                })
                .finally(() => {
                  if (active) {
                    secBusy.set(false);
                  }
                });
            }}
          />

          <View style={{ height: 1, backgroundColor: c().border, marginVertical: 2 }} />

          <View style={{ gap: 10 }}>
            <View style={row}>
              <Text style={{ color: c().ink, fontWeight: 600, fontSize: 13, flex: 1 }}>
                {t("security.devices")}
              </Text>

              <Action
                id="security-load-sessions"
                label={t("security.loadDevices")}
                disabled={secBusy()}
                action={() => void loadSessions()}
              />
            </View>

            <If when={sessions()}>
              {(list) => (
                <View style={{ gap: 6 }}>
                  <Each of={list()} key={(s) => s.id}>
                    {(dev) => (
                      <View
                        style={{
                          ...row,
                          padding: 8,
                          borderRadius: 6,
                          backgroundColor: c().panel,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                            {dev().deviceName} {dev().osName ? `(${dev().osName})` : ""}
                            {dev().current ? ` · ${t("security.currentDevice")}` : ""}
                          </Text>

                          <Text style={{ fontSize: 11, color: c().muted }}>{dev().ip}</Text>
                        </View>

                        <If when={!dev().current}>
                          <Action
                            disabled={secBusy()}
                            label={t("security.revoke")}
                            action={() => {
                              if (secBusy()) {
                                return;
                              }

                              secBusy.set(true);
                              secNotice.set(null);
                              void w.client
                                .logoutSession(dev().id)
                                .then(() => (active ? loadSessions(true) : undefined))
                                .catch((e: unknown) => {
                                  if (active) {
                                    secNotice.set(reason(e));
                                  }
                                })
                                .finally(() => {
                                  if (active) {
                                    secBusy.set(false);
                                  }
                                });
                            }}
                          />
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </If>
          </View>

          <View style={{ height: 1, backgroundColor: c().border, marginVertical: 2 }} />

          <View style={{ gap: 10 }}>
            <View style={row}>
              <Text style={{ color: c().ink, fontWeight: 600, fontSize: 13, flex: 1 }}>
                {t("security.pats")}
              </Text>

              <Action
                id="security-load-pats"
                label={t("security.loadPats")}
                disabled={secBusy()}
                action={() => void loadPats()}
              />
            </View>

            <View style={row}>
              <Input
                testID="pat-name-input"
                accessibilityLabel={t("security.patName")}
                placeholder={t("security.patName")}
                value={patName()}
                onChange={(e) => patName.set(e.value)}
                onSubmit={() => void createPat()}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 34,
                  borderWidth: 1,
                  borderColor: c().line,
                  borderRadius: 7,
                  paddingHorizontal: 10,
                  fontSize: 13,
                  color: c().ink,
                  placeholderColor: c().muted,
                }}
              />

              <Action
                id="pat-create"
                primary
                disabled={!patName().trim() || secBusy()}
                label={t("security.createPat")}
                action={() => void createPat()}
              />
            </View>

            <If when={generatedPat()}>
              <View
                selectable
                style={{ ...row, padding: 8, borderRadius: 6, backgroundColor: c().info }}
              >
                <Text style={{ flex: 1, fontSize: 12, color: c().infoText, numberOfLines: 2 }}>
                  {generatedPat()}
                </Text>

                <Action
                  label={t("message.copy")}
                  action={() => void Clipboard.writeText(generatedPat())}
                />
              </View>
            </If>

            <If when={pats()}>
              {(list) => (
                <View style={{ gap: 6 }}>
                  <Each of={list()} key={(tk) => tk.name}>
                    {(tk) => (
                      <View
                        style={{
                          ...row,
                          padding: 8,
                          borderRadius: 6,
                          backgroundColor: c().panel,
                        }}
                      >
                        <Text style={{ flex: 1, fontSize: 13, color: c().ink }}>
                          {tk().name} {tk().lastTokenPart ? `(…${tk().lastTokenPart})` : ""}
                        </Text>

                        <Action
                          disabled={secBusy()}
                          label={t("security.revoke")}
                          action={() => {
                            const name = tk().name;
                            void runSecuredAction(async (verification) => {
                              await w.client.removePAT(name, verification);
                              if (active) {
                                await loadPats(true);
                              }
                            });
                          }}
                        />
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </If>
          </View>

          <If when={secInfo()}>
            <Text style={{ fontSize: 12, color: c().infoText }}>{secInfo()}</Text>
          </If>

          <If when={secNotice()}>
            <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(secNotice())}</Text>
          </If>

          <If when={showE2E()}>
            <E2EDialog w={w} close={() => showE2E.set(false)} />
          </If>
        </If>

        <If when={method()}>
          <Text style={hint()}>{t("account.verifyInfo")}</Text>

          <View style={row}>
            <Field
              id="verification"
              label={
                method() === "password"
                  ? t("account.password")
                  : method() === "email"
                    ? t("account.emailCode")
                    : t("account.totp")
              }
              value={code()}
              change={(value) => {
                edited();
                code.set(value);
              }}
              secret
              locked={busy()}
              submit={save}
            />
          </View>
        </If>
      </Scroll>

      <View
        style={{
          gap: 10,
          borderTopWidth: 1,
          borderTopColor: c().border,
          paddingHorizontal: 22,
          paddingVertical: 14,
        }}
      >
        <If when={invalid() || error()}>
          <Text accessibilityLiveRegion="polite" style={{ ...hint(), color: c().accent }}>
            {invalid() ? t(invalid()!) : noticeText(error())}
          </Text>
        </If>

        <View style={{ ...row, justifyContent: "flex-end" }}>
          <If when={saved()}>
            <Text accessibilityLiveRegion="polite" style={hint()}>
              {p.security ? t("account.passwordSaved") : t("account.saved")}
            </Text>
          </If>

          <If when={method()}>
            <Action
              id="cancel-verification"
              action={cancelVerification}
              label={t("account.cancel")}
              disabled={busy()}
            />
          </If>

          <Action
            id={p.security ? "save-password" : "save-profile"}
            primary
            disabled={disabled()}
            action={save}
            label={
              busy()
                ? t("account.saving")
                : method()
                  ? t("account.verify")
                  : p.security
                    ? t("account.passwordSave")
                    : t("account.save")
            }
          />
        </View>
      </View>
    </View>
  );
}
