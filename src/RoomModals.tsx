import { cleanup, Clipboard, computed, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { noticeText, type Notice } from "./language";
import { dialogBackdrop, dialogMotion } from "./motion";
import { useMountDismiss } from "./overlay";
import { canPostInRoom } from "./permissions";
import { reason, type Message, type UserProfileInfo } from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, PresenceDot, Tool, userLocalTime } from "./ui";
import type { Workspace } from "./workspace";

export function UserCardDialog(p: { w: Workspace; username: string; close: () => void }) {
  const cached = p.w.cachedUserProfile(p.username);
  const info = signal<UserProfileInfo | null>(cached);
  const loading = signal(!cached);
  const startingDm = signal(false);
  const busyAction = signal(false);
  const ignoredOverride = signal<boolean | null>(null);
  const blockedOverride = signal<boolean | null>(null);
  const ignored = () => {
    const ov = ignoredOverride();
    if (ov !== null) {
      return ov;
    }

    const uid = info()?.id;
    return !!uid && !!p.w.room()?.ignoredUsers?.includes(uid);
  };

  const blocked = () => {
    const ov = blockedOverride();
    if (ov !== null) {
      return ov;
    }

    const activeRoom = p.w.room();

    return (
      activeRoom?.section === "direct" &&
      activeRoom.username === p.username &&
      !!activeRoom.blocked
    );
  };

  const copiedUsername = signal(false);
  const error = signal<Notice | null>(null);
  const callError = signal("");
  let copyTimer: number | undefined;
  let alive = true;

  useMountDismiss(p.close, 20);

  if (!cached) {
    void p.w
      .getUserProfile(p.username)
      .then((data) => {
        if (!alive) {
          return;
        }

        info.set(data);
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
  }

  cleanup(() => {
    alive = false;
    clearTimeout(copyTimer);
  });

  async function startDm() {
    if (startingDm()) {
      return;
    }

    startingDm.set(true);

    try {
      await p.w.openDirectWith(p.username);
      if (alive) {
        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        startingDm.set(false);
      }
    }
  }

  const isSelf = () => p.username === p.w.me.profile.username;
  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122060");

  return (
    <Dialog
      testID="user-card"
      animation="none"
      accessibilityLabel={t("userCard.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(380, windowSize().width - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
        ...dlg.style,
      }}
    >
      <View
        style={{
          height: 50,
          paddingLeft: 16,
          paddingRight: 10,
          flexDirection: "row",
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t("userCard.title")}
        </Text>

        <Tool id="user-card-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>

      <View style={{ padding: 18, gap: 12, minHeight: 168 }}>
        <If when={loading()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("userCard.loading")}</Text>
        </If>

        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <If when={callError()}>
          <Text testID="user-card-call-error" style={{ fontSize: 13, color: c().accent }}>
            {callError()}
          </Text>
        </If>

        <If when={info()}>
          {(u) => (
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <Avatar name={u().name} src={p.w.avatarOf(u().username)} size={54} square />

                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    style={{ fontSize: 16, fontWeight: 700, color: c().ink, numberOfLines: 1 }}
                  >
                    {u().name}
                  </Text>

                  <Text style={{ fontSize: 13, color: c().muted, numberOfLines: 1 }}>
                    {"@" + u().username + (u().nickname ? " · " + u().nickname : "")}
                  </Text>

                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingTop: 2,
                    }}
                  >
                    <PresenceDot
                      status={p.w.peerPresenceByUsername(u().username)?.status ?? u().status}
                    />

                    <Text style={{ fontSize: 12, color: c().text, numberOfLines: 1 }}>
                      {t(
                        `presence.${p.w.peerPresenceByUsername(u().username)?.status ?? u().status}`,
                      ) +
                        ((p.w.peerPresenceByUsername(u().username)?.statusText ??
                        u().statusText)
                          ? " · " +
                            (p.w.peerPresenceByUsername(u().username)?.statusText ??
                              u().statusText)
                          : "")}
                    </Text>
                  </View>
                </View>
              </View>

              <If when={u().roles.length > 0}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Each of={u().roles}>
                    {(role) => (
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          backgroundColor: c().panel,
                          borderWidth: 1,
                          borderColor: c().border,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: 600, color: c().muted }}>
                          {role()}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              <Text style={{ fontSize: 13, color: u().bio ? c().text : c().muted }}>
                {u().bio || t("userCard.noBio")}
              </Text>

              <If when={u().utcOffset !== undefined || u().email}>
                <View style={{ gap: 4 }}>
                  <If when={u().utcOffset !== undefined}>
                    <Text
                      testID="user-card-localtime"
                      style={{ fontSize: 12, color: c().muted }}
                    >
                      {t("userCard.localTime", { time: userLocalTime(u().utcOffset!) })}
                    </Text>
                  </If>

                  <If when={u().email}>
                    <Text style={{ fontSize: 12, color: c().muted }}>{u().email}</Text>
                  </If>
                </View>
              </If>

              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "flex-end",
                  gap: 8,
                  paddingTop: 4,
                  flexWrap: "wrap",
                }}
              >
                <Action
                  id="user-card-copy"
                  label={copiedUsername() ? t("message.copied") : t("userCard.copyUsername")}
                  action={() => {
                    void Clipboard.writeText("@" + u().username).then((status) => {
                      if (!alive || status === "failed") {
                        return;
                      }

                      copiedUsername.set(true);
                      clearTimeout(copyTimer);
                      copyTimer = setTimeout(() => {
                        if (alive) {
                          copiedUsername.set(false);
                        }
                      }, 1200);
                    });
                  }}
                />

                <If when={!isSelf()}>
                  <If when={p.w.room()}>
                    {(room) => (
                      <Action
                        id="user-card-ignore"
                        disabled={busyAction()}
                        label={t(ignored() ? "userCard.unignore" : "userCard.ignore")}
                        action={() => {
                          if (busyAction()) {
                            return;
                          }

                          busyAction.set(true);
                          const next = !ignored();
                          void p.w.client
                            .ignoreUser(room().id, u().id, next)
                            .then(() => {
                              if (alive) {
                                ignoredOverride.set(next);
                              }

                              void p.w.refreshRooms();
                            })
                            .catch((e: unknown) => {
                              if (alive) {
                                error.set(reason(e));
                              }
                            })
                            .finally(() => {
                              if (alive) {
                                busyAction.set(false);
                              }
                            });
                        }}
                      />
                    )}
                  </If>

                  <If
                    when={
                      p.w.room()?.section === "direct" && p.w.room()?.username === u().username
                    }
                  >
                    <Action
                      id="user-card-block"
                      disabled={busyAction()}
                      label={t(blocked() ? "userCard.unblock" : "userCard.block")}
                      action={() => {
                        const activeRoom = p.w.room();
                        if (!activeRoom || busyAction()) {
                          return;
                        }

                        busyAction.set(true);
                        const next = !blocked();
                        void p.w.client
                          .blockUser(activeRoom.id, u().id, next)
                          .then(() => {
                            if (alive) {
                              blockedOverride.set(next);
                            }

                            void p.w.refreshRooms();
                          })
                          .catch((e: unknown) => {
                            if (alive) {
                              error.set(reason(e));
                            }
                          })
                          .finally(() => {
                            if (alive) {
                              busyAction.set(false);
                            }
                          });
                      }}
                    />
                  </If>

                  <If when={p.w.mediaCall.canCallInternal()}>
                    <Action
                      id="user-card-voice-call"
                      disabled={busyAction()}
                      label={t("voice.call")}
                      action={() => {
                        callError.set("");
                        const res = p.w.mediaCall.dial({
                          type: "user",
                          id: u().id,
                          displayName: u().name || "@" + u().username,
                          username: u().username,
                        });

                        if (res.ok) {
                          p.close();
                        } else {
                          const key =
                            res.reason === "pending-incoming-call"
                              ? "voice.blockedByIncoming"
                              : res.reason === "busy"
                                ? "voice.busy"
                                : "error.forbidden";
                          callError.set(t(key));
                        }
                      }}
                    />
                  </If>

                  <Action
                    id="user-card-dm"
                    primary
                    disabled={startingDm()}
                    label={t("userCard.message")}
                    action={() => void startDm()}
                  />
                </If>
              </View>
            </View>
          )}
        </If>
      </View>
    </Dialog>
  );
}

export function ForwardDialog(p: { w: Workspace; message: Message; close: () => void }) {
  const filter = signal("");
  const chosen = signal<string[]>([]);
  const selecting = signal(false);
  const messages = signal(new Set([p.message.id]));
  const items = computed(() =>
    p.w
      .items()
      .filter(
        (m) =>
          m.rid === p.message.rid &&
          !m.systemType &&
          !m.placeholder &&
          !m.encryptedRaw &&
          !m.decrypted,
      ),
  );

  const selected = computed(() => items().filter((m) => messages().has(m.id)));
  const limited = () => {
    const room = p.w.room();

    return (
      !room ||
      room.id !== p.message.rid ||
      room.encrypted ||
      room.private ||
      room.section === "direct" ||
      room.livechat ||
      !!room.prid
    );
  };

  const idsByRoom = new Map<string, string>();
  const sentTo = signal<string[]>([]);
  const sending = signal(false);
  const status = signal("");
  let alive = true;

  useMountDismiss(p.close, 20);

  cleanup(() => {
    alive = false;
  });

  const targets = computed(() => {
    const q = filter().trim().toLowerCase();
    return p.w.rooms().filter((r) => {
      if (
        limited() ||
        r.livechat ||
        sentTo().includes(r.id) ||
        r.encrypted ||
        !canPostInRoom(p.w.me, r, p.w.permissions())
      ) {
        return false;
      }

      return !q || r.name.toLowerCase().includes(q);
    });
  });

  function toggle(id: string) {
    chosen.update((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  }

  async function submit() {
    const ids = chosen();

    if (
      !ids.length ||
      sending() ||
      limited() ||
      !selected().length ||
      selected().length !== messages().size
    ) {
      return;
    }

    sending.set(true);
    status.set("");

    try {
      const sent = await p.w.forwardMessages(selected(), ids, idsByRoom, () => alive);
      if (!alive) {
        return;
      }

      if (sent.length === ids.length) {
        p.close();
      } else {
        sentTo.update((list) => [...list, ...sent]);
        chosen.set(ids.filter((id) => !sent.includes(id)));
        status.set(
          t("forward.partial", { sent: sent.length, failed: ids.length - sent.length }),
        );
      }
    } catch (e) {
      if (alive) {
        status.set(noticeText(reason(e)));
      }
    } finally {
      if (alive) {
        sending.set(false);
      }
    }
  }

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122060");

  return (
    <Dialog
      testID="forward-dialog"
      animation="none"
      accessibilityLabel={t("forward.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(440, windowSize().width - 36),
        height: Math.min(500, windowSize().height - 40),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 10px 40px #11182735",
        ...dlg.style,
      }}
    >
      <View
        style={{
          height: 50,
          paddingLeft: 16,
          paddingRight: 10,
          flexDirection: "row",
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t("forward.title")}
        </Text>

        <Tool id="forward-close" label={t("message.cancel")} icon="close" action={p.close} />
      </View>

      <View style={{ flex: 1, minHeight: 0, padding: 14, gap: 10 }}>
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            borderLeftWidth: 3,
            borderLeftColor: c().accent,
            backgroundColor: c().panel,
          }}
        >
          <Text style={{ fontSize: 13, color: c().text, numberOfLines: 2 }}>
            {selected().length === 1
              ? selected()[0].text || selected()[0].attachment || ""
              : t("forward.preview", {
                  count: selected().length,
                  room: p.w.room()?.name || "",
                })}
          </Text>
        </View>

        <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
          <Action
            id="forward-choose"
            primary={selecting()}
            disabled={sending() || !!sentTo().length}
            label={t(selecting() ? "security.confirm" : "forward.choose")}
            action={() => selecting.set(!selecting())}
          />

          <Action
            id="forward-quote"
            disabled={!selected().length || sending() || !p.w.canPost() || p.w.sending()}
            label={t("forward.quote")}
            action={() => {
              p.w.quoteBatch(selected());
              p.close();
            }}
          />
        </View>

        <If when={selecting()}>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 4 }}>
            <Each of={items()} key={(m) => m.id}>
              {(item) => (
                <View
                  role="checkbox"
                  accessibilityState={{ checked: messages().has(item().id) }}
                  testID={"forward-message-" + item().id}
                  style={{
                    padding: 8,
                    borderRadius: 6,
                    cursor: "pointer",
                    backgroundColor: messages().has(item().id) ? c().tint : c().panel,
                  }}
                  onPress={() => {
                    if (sending()) {
                      return;
                    }

                    const set = new Set(messages());
                    if (!set.delete(item().id)) {
                      set.add(item().id);
                    }

                    messages.set(set);
                    idsByRoom.clear();
                  }}
                >
                  <Text style={{ color: c().text, fontSize: 13, numberOfLines: 2 }}>
                    {messages().has(item().id) ? "✓ " : ""}
                    {item().author} · {item().text || item().attachment}
                  </Text>
                </View>
              )}
            </Each>
          </Scroll>
        </If>

        <If when={!selecting() && limited()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("forward.restricted")}</Text>
        </If>

        <If when={!selecting() && !limited()}>
          <Input
            testID="forward-filter"
            value={filter()}
            onChange={(e) => filter.set(e.value)}
            placeholder={t("forward.filter")}
            accessibilityLabel={t("forward.filter")}
            style={{
              height: 36,
              borderWidth: 1,
              borderColor: c().line,
              borderRadius: 7,
              paddingHorizontal: 10,
              fontSize: 13,
              color: c().ink,
              placeholderColor: c().muted,
            }}
          />

          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 4 }}>
            <Each of={targets()} key={(r) => r.id}>
              {(r) => {
                const selected = () => chosen().includes(r().id);

                return (
                  <View
                    role="checkbox"
                    testID={"forward-room-" + r().id}
                    accessibilityState={{ checked: selected() }}
                    onPress={() => toggle(r().id)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 7,
                      cursor: "pointer",
                      backgroundColor: selected() ? c().tint : "transparent",
                    }}
                    hoverStyle={{ backgroundColor: selected() ? c().tint : c().hover }}
                  >
                    <View
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: 4,
                        borderWidth: 1,
                        borderColor: selected() ? c().solid : c().line,
                        backgroundColor: selected() ? c().solid : c().paper,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <If when={selected()}>
                        <Icon name="check" size={12} color="#fff" />
                      </If>
                    </View>

                    <Text style={{ flex: 1, fontSize: 14, color: c().ink, numberOfLines: 1 }}>
                      {r().name}
                    </Text>
                  </View>
                );
              }}
            </Each>

            <If when={targets().length === 0}>
              <Text style={{ fontSize: 13, color: c().muted, padding: 10 }}>
                {t("forward.empty")}
              </Text>
            </If>
          </Scroll>

          <If when={status()}>
            <Text style={{ fontSize: 13, color: c().accent }}>{status()}</Text>
          </If>

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Action label={t("message.cancel")} action={p.close} />
            <Action
              id="forward-submit"
              primary
              disabled={
                chosen().length === 0 ||
                sending() ||
                !selected().length ||
                selected().length !== messages().size
              }
              label={t("forward.send")}
              action={() => void submit()}
            />
          </View>
        </If>
      </View>
    </Dialog>
  );
}
