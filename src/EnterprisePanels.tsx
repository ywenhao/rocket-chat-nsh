import { formatLocalTime } from "./language";
import {
  cleanup,
  Clipboard,
  effect,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { generateRecoveryPassphrase } from "./e2e";
import { noticeText, type Notice } from "./language";
import { colorTransition, dialogBackdrop, dialogMotion, playShake } from "./motion";
import { useMountDismiss } from "./overlay";
import { reason, type DirectoryItem, type Message, type ReadReceiptItem } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

export { AdminConsoleDialog } from "./AdminConsoleDialog";
export {
  DiscussionsPanel,
  MentionsPanel,
  RoomFilesPanel,
  TeamChannelsPanel,
  VideoConfPanel,
} from "./RoomActivityPanels";
export { RoomSettingsPanel } from "./RoomSettingsPanel";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const field = () =>
  ({
    height: 36,
    borderWidth: 1,
    borderRadius: 7,
    borderColor: c().line,
    backgroundColor: c().paper,
    paddingHorizontal: 10,
    fontSize: 14,
    color: c().text,
    placeholderColor: c().muted,
    ...colorTransition(130),
  }) as const;

export function DirectoryDialog(p: {
  w: Workspace;
  onProfile: (username: string) => void;
  close: () => void;
}) {
  const tab = signal<"users" | "channels" | "teams">("channels");
  const query = signal("");
  const items = signal<DirectoryItem[]>([]);
  const loading = signal(false);
  const error = signal<Notice | null>(null);
  const offset = signal(0);
  const hasMore = signal(false);
  const acting = signal(false);
  let committedQuery = "";
  let alive = true;
  let seq = 0;

  useMountDismiss(p.close, 20);

  cleanup(() => {
    alive = false;
  });

  async function load(append = false) {
    const req = ++seq;
    loading.set(true);
    error.set(null);

    if (!append) {
      committedQuery = query();
      items.set([]);
      offset.set(0);
      hasMore.set(false);
    }

    const nextOffset = append ? offset() : 0;

    try {
      const res = await p.w.client.directory(tab(), committedQuery, nextOffset, 20);
      if (!alive || req !== seq) {
        return;
      }

      items.set(append ? [...items(), ...res.items] : res.items);
      offset.set(nextOffset + res.items.length);
      hasMore.set(res.hasMore);
    } catch (e) {
      if (alive && req === seq) {
        error.set(reason(e));
      }
    } finally {
      if (alive && req === seq) {
        loading.set(false);
      }
    }
  }

  effect(() => {
    tab();
    untracked(() => void load(false));
  });

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="directory-dialog"
      animation="none"
      accessibilityLabel={t("directory.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(620, windowSize().width - 36),
        height: Math.min(540, windowSize().height - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        ...dlg.style,
      }}
    >
      <View
        style={{
          ...row,
          height: 50,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Icon name="search" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t("directory.title")}
        </Text>

        <Action
          id="dir-tab-channels"
          primary={tab() === "channels"}
          label={t("nav.channels")}
          action={() => tab.set("channels")}
        />

        <Action
          id="dir-tab-users"
          primary={tab() === "users"}
          label={t("directory.users")}
          action={() => tab.set("users")}
        />

        <Action
          id="dir-tab-teams"
          primary={tab() === "teams"}
          label={t("nav.teams")}
          action={() => tab.set("teams")}
        />

        <Tool id="dir-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>

      <View
        style={{ ...row, padding: 12, borderBottomWidth: 1, borderBottomColor: c().border }}
      >
        <Input
          testID="dir-search"
          accessibilityLabel={t("directory.search")}
          placeholder={t("directory.search")}
          value={query()}
          onChange={({ value }) => query.set(value)}
          onSubmit={() => void load(false)}
          style={{ ...field(), flex: 1, minWidth: 0 }}
        />

        <Action
          id="dir-submit"
          primary
          label={t("room.searchAction")}
          action={() => void load(false)}
        />
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <If when={loading() && !items().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>

        <If when={!loading() && !items().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("directory.empty")}</Text>
        </If>

        <Each of={items()} key={(item) => item.id}>
          {(item) => (
            <View
              testID={"dir-item-" + item().id}
              style={{
                ...row,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                backgroundColor: c().panel,
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{ fontSize: 14, fontWeight: 600, color: c().ink, numberOfLines: 1 }}
                >
                  {item().name}
                </Text>

                <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                  {item().username
                    ? "@" + item().username
                    : [
                        item().topic,
                        item().usersCount !== undefined ? `${item().usersCount}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </Text>
              </View>

              <If when={item().type === "users" && item().username}>
                <Action
                  label={t("profile.title")}
                  disabled={acting()}
                  action={() => {
                    p.close();
                    p.onProfile(item().username!);
                  }}
                />

                <Action
                  primary
                  disabled={acting()}
                  label={t("profile.startDm")}
                  action={() => {
                    if (acting()) {
                      return;
                    }

                    acting.set(true);
                    error.set(null);
                    void p.w
                      .openDirectWith(item().username!)
                      .then((rid) => {
                        if (alive && rid) {
                          p.close();
                        }
                      })
                      .catch((e: unknown) => {
                        if (alive) {
                          error.set(reason(e));
                        }
                      })
                      .finally(() => {
                        if (alive) {
                          acting.set(false);
                        }
                      });
                  }}
                />
              </If>

              <If when={item().type !== "users"}>
                <Action
                  primary
                  disabled={acting()}
                  label={t("rooms.join")}
                  action={() => {
                    if (acting()) {
                      return;
                    }

                    acting.set(true);
                    error.set(null);
                    void p.w
                      .joinChannel(item().id)
                      .then((rid) => {
                        if (alive && rid) {
                          p.close();
                        }
                      })
                      .catch((e: unknown) => {
                        if (alive) {
                          error.set(reason(e));
                        }
                      })
                      .finally(() => {
                        if (alive) {
                          acting.set(false);
                        }
                      });
                  }}
                />
              </If>
            </View>
          )}
        </Each>

        <If when={hasMore()}>
          <Action
            label={t("room.loadMore")}
            disabled={loading()}
            action={() => void load(true)}
          />
        </If>
      </Scroll>
    </Dialog>
  );
}

export function E2EDialog(p: { w: Workspace; close: () => void }) {
  const passphrase = signal("");
  const generated = signal(generateRecoveryPassphrase());
  const busy = signal(false);
  const error = signal<Notice | null>(null);
  const copied = signal(false);
  let alive = true;

  useMountDismiss(p.close, 25);

  cleanup(() => {
    alive = false;
    passphrase.set("");
    generated.set("");
  });

  const isInit = () => p.w.e2e.state() === "uninitialized";

  async function submit() {
    if (busy()) {
      return;
    }

    const initMode = isInit();
    const secret = initMode ? generated() : passphrase().trim();
    if (!secret) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      if (initMode) {
        await p.w.initializeE2E(secret);
      } else {
        await p.w.unlockE2E(secret);
      }

      if (alive) {
        passphrase.set("");
        generated.set("");
        p.close();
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

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  effect(() => {
    if (error()) {
      playShake(dlg);
    }
  });

  return (
    <Dialog
      testID="e2e-dialog"
      animation="none"
      accessibilityLabel={t("e2e.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(480, windowSize().width - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        padding: 18,
        gap: 12,
        ...dlg.style,
      }}
    >
      <View style={row}>
        <Icon name="lock" color={c().accent} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t(isInit() ? "e2e.setupTitle" : "e2e.unlockTitle")}
        </Text>

        <Tool id="e2e-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>

      <If
        when={isInit()}
        else={
          <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 13, color: c().muted }}>{t("e2e.unlockHint")}</Text>
            <Input
              testID="e2e-passphrase"
              accessibilityLabel={t("e2e.passphrase")}
              placeholder={t("e2e.passphrase")}
              masked
              value={passphrase()}
              onChange={({ value }) => passphrase.set(value)}
              onSubmit={() => void submit()}
              style={field()}
            />
          </View>
        }
      >
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("e2e.setupHint")}</Text>

          <View
            selectable
            style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
          >
            <Text
              testID="e2e-generated-passphrase"
              style={{ flex: 1, fontSize: 14, fontWeight: 700, color: c().ink }}
            >
              {generated()}
            </Text>

            <Action
              id="e2e-copy-passphrase"
              label={t(copied() ? "message.copied" : "message.copy")}
              action={() => {
                void Clipboard.writeText(generated()).then((r) => {
                  if (alive && r !== "failed") {
                    copied.set(true);
                  }
                });
              }}
            />
          </View>
        </View>
      </If>

      <If when={error()}>
        <Text testID="e2e-error" style={{ fontSize: 12, color: c().accent }}>
          {noticeText(error())}
        </Text>
      </If>

      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Action label={t("message.cancel")} action={p.close} />
        <Action
          id="e2e-submit"
          primary
          disabled={busy() || (!isInit() && !passphrase().trim())}
          label={t(isInit() ? "e2e.initialize" : "e2e.unlock")}
          action={() => void submit()}
        />
      </View>
    </Dialog>
  );
}

export function ReportMessageDialog(p: { w: Workspace; message: Message; close: () => void }) {
  const text = signal("");
  const busy = signal(false);
  const error = signal<Notice | null>(null);
  let alive = true;

  useMountDismiss(p.close, 20);

  cleanup(() => {
    alive = false;
  });

  async function submit() {
    if (!text().trim() || busy()) {
      return;
    }

    busy.set(true);
    error.set(null);

    try {
      await p.w.client.reportMessage(p.message.id, text());
      if (alive) {
        p.close();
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

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="report-dialog"
      animation="none"
      accessibilityLabel={t("message.report")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(440, windowSize().width - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        padding: 18,
        gap: 12,
        ...dlg.style,
      }}
    >
      <Text style={{ fontSize: 16, fontWeight: 700, color: c().ink }}>
        {t("message.report")}
      </Text>

      <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 2 }}>{p.message.text}</Text>
      <Input
        testID="report-reason"
        accessibilityLabel={t("message.reportReason")}
        placeholder={t("message.reportReason")}
        value={text()}
        onChange={({ value }) => text.set(value)}
        onSubmit={() => void submit()}
        style={field()}
      />

      <If when={error()}>
        <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
      </If>

      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Action label={t("message.cancel")} action={p.close} />
        <Action
          id="report-submit"
          primary
          disabled={!text().trim() || busy()}
          label={t("message.reportSubmit")}
          action={() => void submit()}
        />
      </View>
    </Dialog>
  );
}

export function ReadReceiptsDialog(p: { w: Workspace; message: Message; close: () => void }) {
  const list = signal<ReadReceiptItem[]>([]);
  const loading = signal(true);
  const error = signal<Notice | null>(null);
  let alive = true;

  useMountDismiss(p.close, 20);

  cleanup(() => {
    alive = false;
  });

  void p.w.client
    .readReceipts(p.message.id)
    .then((items) => {
      if (alive) {
        list.set(items);
      }
    })
    .catch((e: unknown) => {
      if (alive) {
        error.set(reason(e));
      }
    })
    .finally(() => {
      if (alive) {
        loading.set(false);
      }
    });

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="receipts-dialog"
      animation="none"
      accessibilityLabel={t("message.readReceipts")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(420, windowSize().width - 36),
        height: Math.min(380, windowSize().height - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        ...dlg.style,
      }}
    >
      <View
        style={{
          ...row,
          height: 48,
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("message.readReceipts")}
        </Text>

        <Tool id="receipts-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
        <If when={loading()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>

        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <If when={!loading() && !list().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("message.noReceipts")}</Text>
        </If>

        <Each of={list()} key={(item) => item.id}>
          {(item) => (
            <View style={{ ...row, padding: 8, borderRadius: 6, backgroundColor: c().panel }}>
              <Text style={{ flex: 1, fontSize: 13, color: c().ink }}>
                {item().name || "@" + item().username}
              </Text>

              <Text style={{ fontSize: 11, color: c().muted }}>
                {item().ts ? formatLocalTime(item().ts, true) : ""}
              </Text>
            </View>
          )}
        </Each>
      </Scroll>
    </Dialog>
  );
}
