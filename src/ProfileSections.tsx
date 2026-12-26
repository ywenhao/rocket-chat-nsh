import { cleanup, Picker, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { noticeText, type Notice } from "./language";
import {
  avatarData,
  maxAvatarSize,
  reason,
  RequestError,
  type VerificationMethod,
} from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Tool } from "./ui";
import type { Workspace } from "./workspace";

const row = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
const hint = () => ({ color: c().muted, fontSize: 13 });

export function Field(p: {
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

export function AvatarEditor(p: {
  w: Workspace;
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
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

export function TwoFactorSection(p: {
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
