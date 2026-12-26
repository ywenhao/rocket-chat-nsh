import { cleanup, signal, Text, View, Scroll, windowSize } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { Action } from "./ui";
import { palette as c } from "./theme";
import { Field, note, body, row } from "./ManagementControls";
import { listenForLogin, parseAuthReturn, loginPage, type ExternalLogin } from "./sso";
import { Client, RequestError, reason, type Identity, type OAuthProvider } from "./protocol";
import { Workspace, AccountSetupRequired } from "./workspace";
import { noticeText, type Notice } from "./language";
import { openWeb } from "./ExternalLinks";
import { useMountDismiss } from "./overlay";
import { reserveLoginLink } from "./accountLinks";

export function EnterpriseLogin(p: {
  base: string;
  service?: OAuthProvider;
  close: () => void;
  connected: (w: Workspace) => void;
  setup: (s: AccountSetupRequired) => void;
}) {
  const base = p.base;
  const service = p.service;
  const client = new Client(base);
  const error = signal<Notice | null>(null);
  const busy = signal(false);
  const email = signal("");
  const code = signal("");
  const challenge = signal<"email" | "totp" | null>(null);
  const identity = signal<Identity | null>(null);
  const credential = signal<ExternalLogin | null>(null);
  let samlRequest: string | undefined;
  let alive = true;
  let handedOff = false;
  let redeeming = false;
  const timer = setTimeout(() => {
    if (alive) {
      p.close();
    }
  }, 5 * 60_000);

  useMountDismiss(p.close, 31);

  cleanup(() => {
    alive = false;
    clearTimeout(timer);
    code.set("");
    email.set("");
    credential.set(null);

    if (!handedOff) {
      client.dispose();
      void client.logout().catch(() => {});
    }
  });

  async function verify() {
    const login = credential();
    if (!login || busy() || identity() || (challenge() && !code().trim())) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      const me = await client.externalLogin(login, code());

      if (!alive) {
        void client.logout().catch(() => {});
        return;
      }

      credential.set(null);
      challenge.set(null);
      identity.set(me);
    } catch (e) {
      if (!alive) {
        return;
      }

      if (e instanceof RequestError && (e.challenge === "totp" || e.challenge === "email")) {
        const prevChallenge = challenge();
        if (prevChallenge) {
          error.set(reason(e));
        }

        challenge.set(
          prevChallenge === "email" && e.challenge === "totp" && e.key === "error.verification"
            ? "email"
            : e.challenge,
        );
      } else {
        error.set(reason(e));
        if (login.kind !== "cas") {
          credential.set(null);
          challenge.set(null);
        }
      }
    } finally {
      code.set("");
      if (alive) {
        busy.set(false);
      }
    }
  }

  cleanup(
    listenForLogin((raw) => {
      if (!alive || identity() || busy() || credential() || redeeming) {
        return;
      }

      const login = parseAuthReturn(raw, base, service?.name);

      if (!login || (login.kind === "saml" && samlRequest && login.token !== samlRequest)) {
        error.set({ key: "error.invalidLoginLink" });
        return;
      }

      redeeming = true;
      void reserveLoginLink(base, login.token)
        .then((fresh) => {
          if (!alive) {
            return;
          }

          if (!fresh) {
            error.set({ key: "error.invalidLoginLink" });
            return;
          }

          credential.set(login);
          return verify();
        })
        .catch(() => {
          if (alive) {
            error.set({ key: "error.generic" });
          }
        })
        .finally(() => {
          redeeming = false;
        });
    }),
  );

  async function start() {
    try {
      const target = loginPage(base, service);
      samlRequest = target.saml;
      if (target.cas) {
        credential.set({ kind: "cas", token: target.cas });
      }

      if (!(await openWeb(target.url, true)).opened && alive) {
        error.set({ key: "error.openLink" });
      }
    } catch {
      if (alive) {
        error.set({ key: "error.openLink" });
      }
    }
  }

  async function finish() {
    const me = identity();
    if (!me || busy()) {
      return;
    }

    busy.set(true);

    try {
      if (!me.profile.username || me.requirePasswordChange) {
        throw new AccountSetupRequired(client, me);
      }

      const w = await Workspace.finishSetup(client);

      if (!alive) {
        w.close();
        void w.client.logout().catch(() => {});
        return;
      }

      handedOff = true;
      p.connected(w);
    } catch (e) {
      if (!alive) {
        return;
      }

      if (e instanceof AccountSetupRequired) {
        handedOff = true;
        p.setup(e);
        p.close();
      } else {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  async function resend() {
    if (busy() || !email().trim()) {
      return;
    }

    busy.set(true);

    try {
      await client.sendLoginEmailCode(email());
      if (alive) {
        error.set(null);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  void start();

  return (
    <Dialog
      animation="none"
      testID="sso-dialog"
      accessibilityLabel={t("sso.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={{ backgroundColor: "#0b122080" }}
      style={{
        width: Math.min(445, windowSize().width - 36),
        maxHeight: windowSize().height - 42,
        margin: "auto",
        borderRadius: 12,
        backgroundColor: c().paper,
      }}
    >
      <Scroll contentStyle={{ gap: 12, padding: 20 }}>
        <Text style={{ ...body(), fontWeight: 600, fontSize: 17 }}>
          {service?.label || t("sso.title")}
        </Text>

        <Text style={note()}>{base}</Text>
        <If when={!credential() && !identity() && !error()}>
          <Text style={body()}>{t("sso.wait")}</Text>
        </If>

        <If when={credential()?.kind === "cas" && !challenge()}>
          <Action id="sso-cas-done" label={t("sso.cas")} disabled={busy()} action={verify} />
        </If>

        <If when={challenge()}>
          <Text style={body()}>{t(challenge() === "email" ? "sso.email" : "sso.backup")}</Text>
          <Field masked id="sso-code" label={t("sso.code")} value={code} submit={verify} />

          <If when={challenge() === "email"}>
            <Field id="sso-email" label={t("sso.account")} value={email} />
            <Action
              id="sso-resend"
              label={t("login.resendCode")}
              disabled={busy() || !email().trim()}
              action={resend}
            />
          </If>

          <Action
            id="sso-verify"
            label={t("login.verifyLogin")}
            primary
            disabled={busy() || !code().trim()}
            action={verify}
          />
        </If>

        <If when={identity()}>
          {(me) => (
            <View style={{ gap: 8 }}>
              <Text style={body()}>{t("sso.check")}</Text>
              <Text testID="sso-account" style={body()}>
                {me().name + " · @" + (me().profile.username || me().id)}
              </Text>

              <Action
                id="sso-continue"
                label={t("login.signIn")}
                disabled={busy()}
                primary
                action={finish}
              />
            </View>
          )}
        </If>

        <If when={error()}>
          <Text style={{ ...body(), color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <View style={row}>
          <Action id="sso-cancel" label={t("message.cancel")} action={p.close} />
        </View>
      </Scroll>
    </Dialog>
  );
}
