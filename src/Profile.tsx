import { batch, cleanup, Clipboard, computed, Picker, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { E2EDialog } from "./EnterprisePanels";
import { noticeText, type ErrorKey, type Notice } from "./language";
import {
  avatarData,
  maxAvatarSize,
  reason,
  RequestError,
  type PersonalAccessToken,
  type Profile,
  type SessionDevice,
  type VerificationMethod,
} from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Tool } from "./ui";
import type { Workspace } from "./workspace";

const row = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
const hint = () => ({ color: c().muted, fontSize: 13 });
const fields = ["name", "username", "nickname", "email", "bio"] as const;

function Field(p: {
  id: string;
  label: string;
  value: string;
  change: (value: string) => void;
  locked?: boolean;
  secret?: boolean;
  multiline?: boolean;
  submit?: () => void;
}) {
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
      <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{p.label}</Text>
      <Input
        testID={p.id}
        accessibilityLabel={p.label}
        value={p.value}
        onChange={(e) => p.change(e.value)}
        onSubmit={p.submit}
        readonly={p.locked}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        masked={p.secret}
        multiline={p.multiline}
        style={{
          height: p.multiline ? 70 : 36,
          paddingHorizontal: 10,
          paddingVertical: p.multiline ? 8 : 0,
          backgroundColor: p.locked ? c().panel : c().paper,
          borderRadius: 7,
          borderColor: c().line,
          borderWidth: 1,
          fontSize: 14,
          color: p.locked ? c().muted : c().ink,
        }}
        focusStyle={{ borderColor: c().accent }}
      />
    </View>
  );
}

type AvatarDraft =
  | { type: "file"; file: File; preview: string }
  | { type: "url" }
  | { type: "reset" };

function AvatarEditor(p: { w: Workspace; busy: boolean; setBusy: (value: boolean) => void }) {
  const w = p.w;
  const draft = signal<AvatarDraft | null>(null);
  const url = signal("");
  const error = signal<Notice | null>(null);
  const saved = signal(false);
  const locked = () => w.policy().AllowUserAvatarChange === false || w.status() === "expired";
  const preview = () => {
    const next = draft();
    if (next?.type === "file") {
      return next.preview;
    }
    return next?.type === "reset" ? "" : w.avatar();
  };
  let active = true;
  cleanup(() => {
    active = false;
  });
  function stage(next: AvatarDraft | null) {
    draft.set(next);
    url.set("");
    saved.set(false);
    error.set(null);
  }

  async function pick() {
    if (locked() || p.busy) {
      return;
    }
    p.setBusy(true);
    error.set(null);
    saved.set(false);
    try {
      const [item] = await Picker.pickFiles({
        filters: [
          { name: t("account.photo"), extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
        ],
        maxSize: maxAvatarSize,
      });
      if (!item || !active) {
        return;
      }
      if (!item.file) {
        throw new RequestError(0, "error.avatarFile");
      }
      const image = await avatarData(item.file);
      if (active) {
        stage({ type: "file", file: item.file, preview: image });
      }
    } catch (e) {
      if (active) {
        error.set(e instanceof RequestError ? reason(e) : { key: "error.fileRead" });
      }
    } finally {
      if (active) {
        p.setBusy(false);
      }
    }
  }

  async function apply() {
    const next = draft();
    if (locked() || p.busy || !next) {
      return;
    }
    p.setBusy(true);
    error.set(null);
    try {
      await w.client.setAvatar(
        next.type === "file" ? next.file : next.type === "url" ? url().trim() : null,
      );
      if (active) {
        stage(null);
      }
      try {
        await w.refreshProfile(true);
        if (active) {
          saved.set(true);
        }
      } catch {
        if (active) {
          error.set({ key: "error.profileRefresh" });
        }
      }
    } catch (e) {
      if (active) {
        error.set(reason(e));
      }
    } finally {
      if (active) {
        p.setBusy(false);
      }
    }
  }
  return (
    <View style={{ gap: 10 }}>
      <View style={{ ...row, gap: 15 }}>
        <Avatar name={w.me.name} size={64} src={preview()} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
            {t("account.photo")}
          </Text>
          <View style={row}>
            <Action
              id="avatar-pick"
              label={t("account.choose")}
              action={pick}
              disabled={locked() || p.busy}
            />
            <Tool
              id="avatar-url"
              icon="link"
              label={t("account.url")}
              action={() => stage({ type: "url" })}
              disabled={locked() || p.busy}
            />
            <Tool
              id="avatar-reset"
              icon="refresh"
              label={t("account.reset")}
              action={() => stage({ type: "reset" })}
              disabled={locked() || p.busy}
            />
          </View>
        </View>
      </View>
      <If when={draft()?.type === "url"}>
        <Field
          id="avatar-address"
          label={t("account.url")}
          value={url()}
          change={(value) => url.set(value)}
          locked={p.busy}
        />
      </If>
      <If when={draft()?.type === "reset"}>
        <Text style={hint()}>{t("account.resetConfirm")}</Text>
      </If>
      <If when={draft()}>
        <View style={{ ...row, justifyContent: "flex-end" }}>
          <Action
            label={t("account.cancel")}
            id="avatar-cancel"
            action={() => stage(null)}
            disabled={p.busy}
          />
          <Action
            label={t("account.setAvatar")}
            id="avatar-apply"
            primary
            action={apply}
            disabled={p.busy || (draft()?.type === "url" && !url().trim())}
          />
        </View>
      </If>
      <If when={error()}>
        <Text accessibilityLiveRegion="polite" style={{ ...hint(), color: c().accent }}>
          {noticeText(error())}
        </Text>
      </If>
      <If when={saved()}>
        <Text accessibilityLiveRegion="polite" style={hint()}>
          {t("account.avatarSaved")}
        </Text>
      </If>
    </View>
  );
}

function TwoFactorSection(p: {
  w: Workspace;
  allowTotp: boolean;
  emailBusy: boolean;
  toggleEmail: (enable: boolean) => void;
}) {
  const enabled = signal(p.w.me.totpEnabled === true);
  const operation = signal<"start" | "verify" | "regenerate" | "disable" | "remaining" | null>(
    null,
  );
  const secret = signal("");
  const token = signal("");
  const challenge = signal<VerificationMethod | null>(null);
  const proof = signal("");
  const codes = signal<string[]>([]);
  const remaining = signal<number | null>(null);
  const busy = signal(false);
  const notice = signal<Notice | null>(null);
  let alive = true;
  function reset() {
    secret.set("");
    token.set("");
    proof.set("");
    codes.set([]);
    challenge.set(null);
    operation.set(null);
    notice.set(null);
  }
  cleanup(() => {
    alive = false;
    reset();
  });

  async function submit() {
    const mode = operation();
    if (!mode || busy()) {
      return;
    }
    if ((mode === "disable" || mode === "verify" || mode === "regenerate") && !token().trim()) {
      return;
    }
    const method = challenge();
    const verification = method
      ? { method, code: method === "password" ? proof() : proof().trim() }
      : undefined;
    if (method && !verification?.code) {
      return;
    }
    busy.set(true);
    notice.set(null);
    try {
      if (mode === "start") {
        const key = await p.w.client.beginTotp(verification);
        if (!alive) {
          return;
        }
        secret.set(key);
        operation.set("verify");
      } else if (mode === "remaining") {
        const count = await p.w.client.totpCodesRemaining();
        if (!alive) {
          return;
        }
        remaining.set(count);
        operation.set(null);
      } else if (mode === "disable") {
        await p.w.client.disableTotp(token());
        if (!alive) {
          return;
        }
        enabled.set(false);
        remaining.set(null);
        reset();
      } else {
        const recovery = await p.w.client.confirmTotp(
          token(),
          mode === "regenerate",
          verification,
        );
        if (!alive) {
          return;
        }
        enabled.set(true);
        reset();
        codes.set(recovery);
        remaining.set(recovery.length);
      }
      challenge.set(null);
      if (mode === "disable" || mode === "verify") {
        void p.w.refreshProfile().catch(() => {});
      }
    } catch (e) {
      if (!alive) {
        return;
      }
      if (e instanceof RequestError && e.challenge) {
        challenge.set(e.challenge);
      } else if (mode === "start" || mode === "remaining") {
        operation.set(null);
      }
      notice.set(reason(e));
    } finally {
      proof.set("");
      busy.set(false);
    }
  }

  const totpFlow = () => (!!operation() && operation() !== "remaining") || codes().length > 0;
  const emailButtons = () => (
    <>
      <Action
        id="security-email2fa-on"
        label={t("security.enableEmail2fa")}
        disabled={p.emailBusy}
        action={() => p.toggleEmail(true)}
      />
      <Action
        id="security-email2fa-off"
        label={t("security.disableEmail2fa")}
        disabled={p.emailBusy}
        action={() => p.toggleEmail(false)}
      />
    </>
  );

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: c().ink, fontWeight: 600, fontSize: 13 }}>
        {t("security.twoFactor")}
      </Text>
      <If when={!totpFlow() && (!p.allowTotp || !enabled())}>
        <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
          <If when={p.allowTotp && !enabled()}>
            <Action
              id="totp-start"
              label={t("security.addTotp")}
              disabled={busy()}
              action={() => {
                operation.set("start");
                void submit();
              }}
            />
          </If>
          {emailButtons()}
        </View>
      </If>
      <If when={p.allowTotp && !totpFlow() && enabled()}>
        <View style={{ gap: 8 }}>
          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Action
              id="totp-remaining"
              label={t("security.countCodes")}
              disabled={busy()}
              action={() => {
                operation.set("remaining");
                void submit();
              }}
            />
            <Action
              id="totp-regenerate"
              label={t("security.regenerate")}
              disabled={busy()}
              action={() => operation.set("regenerate")}
            />
            <Action
              id="totp-disable"
              label={t("security.disableTotp")}
              disabled={busy()}
              action={() => operation.set("disable")}
            />
          </View>
          <If when={remaining() !== null}>
            <Text style={hint()}>{t("security.remaining", { count: remaining() ?? 0 })}</Text>
          </If>
          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>{emailButtons()}</View>
        </View>
      </If>
      <If when={p.allowTotp && totpFlow()}>
        <View style={{ gap: 8, padding: 12, borderRadius: 8, backgroundColor: c().panel }}>
          <If when={!!secret()}>
            <Text style={hint()}>{t("security.enterSecret")}</Text>
            <View
              selectable
              style={{ backgroundColor: c().paper, borderRadius: 6, padding: 10 }}
            >
              <Text testID="totp-secret" style={{ fontSize: 14, color: c().ink }}>
                {secret()}
              </Text>
            </View>
          </If>
          <If when={operation() === "regenerate"}>
            <Text style={hint()}>{t("security.replaceCodes")}</Text>
          </If>
          <If when={operation() && operation() !== "remaining"}>
            <If when={operation() !== "start"}>
              <View style={row}>
                <Field
                  id="totp-code"
                  label={t("account.totp")}
                  secret
                  value={token()}
                  locked={busy()}
                  change={(value) => token.set(value)}
                  submit={submit}
                />
              </View>
            </If>
            <If when={challenge()}>
              <View style={row}>
                <Field
                  id="totp-verify"
                  value={proof()}
                  secret
                  locked={busy()}
                  label={
                    challenge() === "password"
                      ? t("account.password")
                      : challenge() === "email"
                        ? t("account.emailCode")
                        : t("account.totp")
                  }
                  change={(value) => proof.set(value)}
                  submit={submit}
                />
              </View>
            </If>
            <View style={{ ...row, gap: 8 }}>
              <Action
                id="totp-confirm"
                primary
                label={t("security.confirm")}
                disabled={
                  busy() ||
                  (operation() !== "start" && !token().trim()) ||
                  (!!challenge() && !proof())
                }
                action={() => void submit()}
              />
              <Action
                id="totp-cancel"
                label={t("message.cancel")}
                action={reset}
                disabled={busy()}
              />
            </View>
          </If>
          <If when={codes().length > 0}>
            <Text style={hint()}>{t("security.keepCodes")}</Text>
            <View
              selectable
              style={{ backgroundColor: c().paper, borderRadius: 6, padding: 10 }}
            >
              <Text testID="totp-codes" style={{ fontSize: 14, color: c().ink }}>
                {codes().join("\n")}
              </Text>
            </View>
            <View style={row}>
              <Action id="totp-done" label={t("security.savedCodes")} action={reset} />
            </View>
          </If>
        </View>
        <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>{emailButtons()}</View>
      </If>
      <If when={notice()}>
        <Text style={{ color: c().accent, fontSize: 12 }}>{noticeText(notice())}</Text>
      </If>
    </View>
  );
}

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
    locked() ||
    busy() ||
    !!invalid() ||
    !!conflicts().length ||
    (p.security ? !password() || password() !== confirm() : !Object.keys(changes()).length) ||
    (!!method() && !(method() === "password" ? code() : code().trim()));

  function edited() {
    saved.set(false);
    error.set(null);
  }

  function cancelVerification() {
    method.set(null);
    code.set("");
    edited();
  }

  async function save() {
    if (disabled()) {
      return;
    }
    const verification = method();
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

  async function createPat() {
    if (!patName().trim() || secBusy()) {
      return;
    }
    secBusy.set(true);
    secNotice.set(null);
    generatedPat.set("");
    try {
      const token = await w.client.generatePAT(patName());
      if (active) {
        generatedPat.set(token);
        patName.set("");
        await loadPats(true);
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
                    void w.syncE2EState().then(() => {
                      if (active) {
                        showE2E.set(true);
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
                  if (secBusy()) {
                    return;
                  }
                  secBusy.set(true);
                  secNotice.set(null);
                  void w
                    .resetE2E()
                    .then(() => {
                      if (active) {
                        secInfo.set(t("e2e.resetDone"));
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
                            if (secBusy()) {
                              return;
                            }
                            secBusy.set(true);
                            secNotice.set(null);
                            void w.client
                              .removePAT(tk().name)
                              .then(() => (active ? loadPats(true) : undefined))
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
