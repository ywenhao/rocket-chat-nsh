import process from "process";
import { openUrl, signal, Storage, Text, View, windowSize } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { body, note, row } from "./ManagementControls";
import { useMountDismiss } from "./overlay";
import { managed, readPreference, savePreference } from "./preferences";
import { Action } from "./ui";
import { palette as c } from "./theme";
import { webLink, appLink } from "./richText";
import type { Workspace } from "./workspace";

const browserIds = {
  firefox: ["firefox.desktop", "org.mozilla.firefox"],
  chrome: ["google-chrome.desktop", "com.google.Chrome"],
  chromium: ["chromium.desktop", "org.chromium.Chromium"],
};

export async function openWeb(url: string, auth = false) {
  if (!webLink(url)) {
    return { opened: false };
  }

  const choice = await readPreference(auth ? "authBrowser" : "browser");

  if (choice && Object.hasOwn(browserIds, choice) && process.dataDir) {
    const [linux, mac] = browserIds[choice as keyof typeof browserIds];

    try {
      if (process.platform === "linux") {
        const names =
          choice === "firefox"
            ? ["org.mozilla.firefox.desktop", linux]
            : choice === "chromium"
              ? ["chromium-browser.desktop", linux]
              : [linux];
        for (const name of names) {
          const status = await process.run(
            "/usr/bin/gio",
            ["launch", "/usr/share/applications/" + name, url],
            { timeoutMs: 4000 },
          );

          if (status.code === 0) {
            return { opened: true };
          }
        }
      } else if (process.platform === "macos") {
        const status = await process.run("/usr/bin/open", ["-b", mac, url], {
          timeoutMs: 4000,
        });

        if (status.code === 0) {
          return { opened: true };
        }
      }
    } catch {
      /* A missing browser is recoverable through the default handler. */
    }
  }

  return openUrl(url);
}

type Choice = { w: Workspace; url: string; scheme: string };
export const externalPrompt = signal<Choice | null>(null);
const trustKey = (key: string) => "linkChoices:v1:" + key;

export async function externalChoices(w: Workspace) {
  try {
    const list = JSON.parse((await Storage.getItem(trustKey(w.key))) ?? "[]");
    return Array.isArray(list)
      ? list.filter(
          (item): item is string =>
            typeof item === "string" && /^(mailto|sms|geo|xmpp)$/.test(item),
        )
      : [];
  } catch {
    return [];
  }
}

export async function forgetLinks(key: string) {
  await Storage.removeItem(trustKey(key));
}

async function launch({ w, url }: Choice) {
  if (w.status() === "expired") {
    return;
  }

  const result = await openUrl(url).catch(() => ({ opened: false }));

  if (!result.opened) {
    w.error.set({ key: "error.openLink" });
  }

  return result.opened;
}

export async function openMessageLink(w: Workspace, url: string) {
  if (webLink(url)) {
    const result = await openWeb(url).catch(() => ({ opened: false }));
    if (!result.opened) {
      w.error.set({ key: "error.openLink" });
    }

    return;
  }

  const safe = appLink(url);

  if (!safe) {
    return;
  }

  const choice = { w, url: safe, scheme: safe.split(":")[0].toLowerCase() };

  if ((await externalChoices(w)).includes(choice.scheme)) {
    await launch(choice);
  } else {
    externalPrompt.set(choice);
  }
}

export function ExternalPrompt(p: { target: Choice }) {
  const remember = signal(false);
  const busy = signal(false);

  function close() {
    externalPrompt.set(null);
  }

  useMountDismiss(close, 40);

  async function confirm() {
    if (busy()) {
      return;
    }

    busy.set(true);
    const target = p.target;

    try {
      if ((await launch(target)) && remember() && externalPrompt() === target) {
        const list = await externalChoices(target.w);

        if (externalPrompt() === target) {
          await Storage.setItem(
            trustKey(target.w.key),
            JSON.stringify([...new Set([...list, target.scheme])]),
          );
        }
      }
    } catch {
      target.w.error.set({ key: "error.saveLocal" });
    } finally {
      if (externalPrompt() === target) {
        close();
      }
    }
  }

  return (
    <Dialog
      animation="none"
      testID="link-confirm"
      accessibilityLabel={t("links.open")}
      onOpenChange={({ open }) => {
        if (!open) {
          close();
        }
      }}
      backdropStyle={{ backgroundColor: "#0b122080" }}
      style={{
        width: Math.min(450, windowSize().width - 30),
        margin: "auto",
        padding: 20,
        gap: 12,
        borderRadius: 12,
        backgroundColor: c().paper,
      }}
    >
      <Text style={{ ...body(), fontSize: 16, fontWeight: 600 }}>{t("links.open")}</Text>
      <Text style={note()}>{p.target.w.client.base}</Text>
      <Text style={{ ...body(), numberOfLines: 4 }}>{p.target.url}</Text>
      <Action
        id="external-remember"
        label={t("links.remember", { scheme: p.target.scheme })}
        primary={remember()}
        action={() => remember.set(!remember())}
      />

      <View style={row}>
        <Action id="external-cancel" label={t("message.cancel")} action={close} />
        <Action
          id="external-proceed"
          primary
          disabled={busy()}
          label={t("links.proceed")}
          action={confirm}
        />
      </View>
    </Dialog>
  );
}

export function BrowserSettings(p: { w: Workspace }) {
  const choices = signal<string[]>([]);

  void externalChoices(p.w).then((v) => choices.set(v));

  return (
    <View style={{ gap: 8 }}>
      <Each of={["browser", "authBrowser"] as const}>
        {(kind) => {
          const selected = signal("system");

          void readPreference(kind()).then((v) => selected.set(v || "system"));

          return (
            <View style={{ gap: 6 }}>
              <Text style={body()}>
                {t(kind() === "browser" ? "links.browser" : "links.enterprise")}
              </Text>

              <View style={row}>
                <Each
                  of={
                    process.platform === "windows"
                      ? ["system"]
                      : ["system", "firefox", "chrome", "chromium"]
                  }
                >
                  {(id) => (
                    <Action
                      id={kind() + "-" + id()}
                      primary={selected() === id()}
                      disabled={managed(kind())}
                      label={
                        id() === "system"
                          ? t("links.default")
                          : id() === "firefox"
                            ? "Firefox"
                            : id() === "chrome"
                              ? "Chrome"
                              : "Chromium"
                      }
                      action={() => {
                        savePreference(kind(), id());
                        selected.set(id());
                      }}
                    />
                  )}
                </Each>
              </View>
            </View>
          );
        }}
      </Each>

      <Text style={note()}>{t("links.fallback")}</Text>

      <If when={choices().length}>
        <Text style={body()}>{choices().join(", ")}</Text>
        <Action
          id="external-forget"
          label={t("links.forget")}
          action={() =>
            void forgetLinks(p.w.key).then(
              () => choices.set([]),
              () => p.w.error.set({ key: "error.saveLocal" }),
            )
          }
        />
      </If>
    </View>
  );
}
