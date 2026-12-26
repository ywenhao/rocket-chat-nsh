import { cleanup, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { row, body, note, card, Feedback, useTask } from "./ManagementControls";
import { RequestError, type Client } from "./protocol";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

type Grant = Awaited<ReturnType<Client["checkAuthorization"]>>;

export function AuthorizationPanel(p: { w: Workspace; login: () => void }) {
  const task = useTask();
  const link = signal("");
  const grant = signal<Grant | null>(null);
  const outcome = signal<"declined" | "sent" | null>(null);
  let expires: number | undefined;

  cleanup(() => clearTimeout(expires));

  function clear() {
    clearTimeout(expires);
    task.clear();
    link.set("");
    grant.set(null);
    outcome.set(null);
  }

  function review() {
    if (task.busy() || !link().trim()) {
      return;
    }

    const input = link();
    clear();
    void task.run(
      (cancel) => p.w.client.checkAuthorization(input, cancel),
      (request) => {
        grant.set(request);
        expires = setTimeout(clear, 5 * 60_000);
      },
    );
  }

  function allow() {
    const request = grant();
    if (task.busy() || !request) {
      return;
    }

    clearTimeout(expires);
    grant.set(null);
    const w = p.w;
    void task.run(
      async (cancel) => {
        const callback = await w.client.authorizeApplication(request, cancel);
        if (cancel.aborted || w !== p.w || w.status() === "expired") {
          return false;
        }

        const result = await openUrl(callback).catch(() => ({ opened: false }));
        if (!result.opened) {
          throw new RequestError(0, "error.openLink");
        }

        return true;
      },

      (sent) => {
        if (sent) {
          outcome.set("sent");
        }
      },
    );
  }

  return (
    <View style={card()}>
      <Text style={body()}>{t("prefs.oauthTitle")}</Text>

      <If
        when={grant()}
        else={
          <View style={row}>
            <Input
              testID="oauth-request"
              masked
              readonly={task.busy()}
              value={link()}
              maxLength={8192}
              onChange={({ value }) => {
                outcome.set(null);
                link.set(value);
              }}
              placeholder={t("prefs.oauthPaste")}
              accessibilityLabel={t("prefs.oauthPaste")}
              style={{
                ...body(),
                flex: 1,
                minWidth: 145,
                height: 34,
                borderWidth: 1,
                borderColor: "#8493ab",
                borderRadius: 6,
                paddingHorizontal: 8,
              }}
            />

            <Action
              id="oauth-review"
              label={t("prefs.oauthReview")}
              action={review}
              disabled={task.busy() || !link().trim()}
            />
          </View>
        }
      >
        {(info) => (
          <View style={{ gap: 6 }}>
            <Text style={body()}>
              {info().name} · {info().clientId}
            </Text>

            <Text style={body()}>
              @{p.w.me.profile.username} · {p.w.client.base}
            </Text>

            <Text style={note()}>
              {t("prefs.oauthScope")} · {info().scope || t("prefs.oauthDefault")}
            </Text>

            <Text style={body()}>{t("prefs.oauthFull")}</Text>
            <Text style={note()}>{info().redirect}</Text>

            <View style={row}>
              <Action
                id="oauth-deny"
                label={t("prefs.oauthDeny")}
                action={() => {
                  clear();
                  outcome.set("declined");
                }}
              />

              <Action id="oauth-allow" primary label={t("prefs.oauthAllow")} action={allow} />
            </View>
          </View>
        )}
      </If>

      <Feedback task={task} />

      <If when={task.error()}>
        <View style={row}>
          <Action id="oauth-clear" label={t("prefs.oauthRetry")} action={clear} />
          <Action
            id="oauth-login"
            label={t("login.signIn")}
            action={() => {
              clear();
              p.login();
            }}
          />
        </View>
      </If>

      <If when={outcome()}>
        <Text style={note()}>
          {t(outcome() === "declined" ? "prefs.oauthDeclined" : "prefs.oauthSent")}
        </Text>
      </If>
    </View>
  );
}
