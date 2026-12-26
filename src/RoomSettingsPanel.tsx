import { cleanup, Clipboard, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { validDates } from "./export";
import { panelWidth } from "./ExportPanel";
import { noticeText, type Notice } from "./language";
import { colorTransition, panelMotion } from "./motion";
import { reason, type InviteItem, type Room } from "./protocol";
import { palette as c } from "./theme";
import { RoomAccess } from "./AccessPanel";
import { Action, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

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

export function RoomSettingsPanel(p: { w: Workspace; room: Room; close: () => void }) {
  const name = signal(p.room.name);
  const topic = signal(p.room.topic);
  const announcement = signal(p.room.announcement);
  const description = signal(p.room.description ?? "");
  const readOnly = signal(p.room.readonly);
  const encrypted = signal(p.room.encrypted);
  const muted = signal(!!p.room.muted);
  const desktopMode = signal(p.room.desktopNotifications || "default");
  const mobileMode = signal(p.room.mobilePushNotifications || "default");
  const emailMode = signal(p.room.emailNotifications || "default");
  const autoTranslate = signal(!!p.room.autoTranslate);
  const autoTranslateLang = signal(p.room.autoTranslateLanguage || "en");
  const invite = signal<InviteItem | null>(null);
  const inviteCopied = signal(false);
  const pruneOldest = signal("");
  const pruneLatest = signal("");
  const pruneExcludePinned = signal(true);
  const pruneFilesOnly = signal(false);
  const confirmPrune = signal(false);
  const pruneDone = signal(false);
  const confirmDelete = signal(false);
  const convert = signal("");
  const canConvert = () =>
    p.room.teamMain
      ? p.w.allowed("convert-team", p.room)
      : !p.room.teamId &&
        !p.room.prid &&
        !p.room.livechat &&
        p.room.section === "channels" &&
        p.w.allowed("create-team", p.room) &&
        p.w.allowed("edit-room", p.room);
  const saving = signal(false);
  const saved = signal(false);
  const error = signal<Notice | null>(null);
  let alive = true;
  let lastRoomId = p.room.id;

  cleanup(() => {
    alive = false;
  });

  effect(() => {
    const r = p.room;

    if (r.id !== lastRoomId) {
      lastRoomId = r.id;
      name.set(r.name);
      topic.set(r.topic);
      announcement.set(r.announcement);
      description.set(r.description ?? "");
      readOnly.set(r.readonly);
      encrypted.set(r.encrypted);
      muted.set(!!r.muted);
      desktopMode.set(r.desktopNotifications || "default");
      mobileMode.set(r.mobilePushNotifications || "default");
      emailMode.set(r.emailNotifications || "default");
      autoTranslate.set(!!r.autoTranslate);
      autoTranslateLang.set(r.autoTranslateLanguage || "en");
      invite.set(null);
      convert.set("");
      confirmPrune.set(false);
      confirmDelete.set(false);
      pruneDone.set(false);
      saved.set(false);
      error.set(null);
    }
  });

  const canEdit = () => p.w.canEditRoom(p.room);
  const modes = ["default", "all", "mentions", "nothing"] as const;
  const modeLabel = (m: (typeof modes)[number]) =>
    m === "all"
      ? t("roomSettings.modeAll")
      : m === "mentions"
        ? t("roomSettings.modeMentions")
        : m === "nothing"
          ? t("roomSettings.modeNothing")
          : t("roomSettings.modeDefault");

  async function createInviteLink() {
    if (saving()) {
      return;
    }

    saving.set(true);
    error.set(null);
    inviteCopied.set(false);

    try {
      const created = await p.w.client.findOrCreateInvite(p.room.id, 7, 25);
      if (alive) {
        invite.set(created);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        saving.set(false);
      }
    }
  }

  async function saveAutoTranslateSettings() {
    if (saving() || p.room.encrypted) {
      return;
    }

    saving.set(true);
    error.set(null);
    saved.set(false);

    try {
      await p.w.client.saveAutoTranslate(p.room.id, "autoTranslate", autoTranslate());

      if (autoTranslateLang().trim()) {
        await p.w.client.saveAutoTranslate(
          p.room.id,
          "autoTranslateLanguage",
          autoTranslateLang().trim(),
        );
      }

      await p.w.refreshRooms().catch(() => {});
      if (alive) {
        saved.set(true);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        saving.set(false);
      }
    }
  }

  async function pruneHistory() {
    const oldest = pruneOldest().trim();
    const latest = pruneLatest().trim();
    if (saving() || !p.w.canPrune(p.room) || !oldest || !latest) {
      return;
    }

    if (!validDates(oldest, latest)) {
      error.set({ key: "error.exportDates" });
      confirmPrune.set(false);
      return;
    }

    saving.set(true);
    error.set(null);
    pruneDone.set(false);

    try {
      await p.w.client.cleanRoomHistory(p.room.id, {
        oldest: oldest + "T00:00:00.000Z",
        latest: latest + "T23:59:59.999Z",
        excludePinned: pruneExcludePinned(),
        filesOnly: pruneFilesOnly(),
      });

      if (alive) {
        confirmPrune.set(false);
        pruneDone.set(true);
        if (p.w.selected() === p.room.id) {
          await p.w.load(false);
        }
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        saving.set(false);
      }
    }
  }

  async function confirmDeleteRoom() {
    if (saving() || !canEdit()) {
      return;
    }

    saving.set(true);
    error.set(null);

    try {
      await p.w.deleteRoom(p.room);
      if (alive) {
        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
        confirmDelete.set(false);
      }
    } finally {
      if (alive) {
        saving.set(false);
      }
    }
  }

  async function saveNotif() {
    if (saving()) {
      return;
    }

    saving.set(true);
    error.set(null);
    saved.set(false);

    try {
      await p.w.saveRoomNotification(p.room, {
        muted: muted(),
        desktopNotifications: desktopMode(),
        mobilePushNotifications: mobileMode(),
        emailNotifications: emailMode(),
      });

      if (alive) {
        saved.set(true);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        saving.set(false);
      }
    }
  }

  async function saveRoom() {
    if (saving() || !canEdit()) {
      return;
    }

    saving.set(true);
    error.set(null);
    saved.set(false);

    try {
      await p.w.saveRoomSettings(p.room, {
        roomTopic: topic(),
        roomAnnouncement: announcement(),
        roomDescription: description(),
        readOnly: readOnly(),
        ...(p.room.private ? { encrypted: encrypted() } : {}),
        ...(name().trim() && name().trim() !== p.room.name ? { roomName: name().trim() } : {}),
      });

      if (alive) {
        saved.set(true);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        saving.set(false);
      }
    }
  }

  const enter = panelMotion();

  return (
    <View
      testID="room-settings-panel"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: panelWidth(),
        backgroundColor: c().paper,
        borderLeftWidth: 1,
        borderLeftColor: c().border,
        ...enter.style,
      }}
    >
      <View
        style={{
          ...row,
          height: 47,
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Icon name="preferences" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("roomSettings.title")}
        </Text>

        <Tool
          id="room-settings-close"
          icon="close"
          label={t("message.cancel")}
          action={p.close}
        />
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 12 }}>
        <If when={p.w.manageAccess(p.room)}>
          <RoomAccess w={p.w} room={{ _id: p.room.id }} />
        </If>

        <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
          <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink }}>
            {t("roomSettings.notifications")}
          </Text>

          <Action
            id="room-mute-toggle"
            primary={muted()}
            label={t(muted() ? "roomSettings.unmute" : "roomSettings.mute")}
            action={() => muted.set(!muted())}
          />

          <Text style={{ fontSize: 12, color: c().muted }}>{t("roomSettings.desktop")}</Text>

          <View style={{ ...row, flexWrap: "wrap" }}>
            <Each of={modes}>
              {(mode) => (
                <Action
                  primary={desktopMode() === mode()}
                  label={modeLabel(mode())}
                  action={() => desktopMode.set(mode())}
                />
              )}
            </Each>
          </View>

          <Text style={{ fontSize: 12, color: c().muted }}>{t("roomSettings.mobile")}</Text>

          <View style={{ ...row, flexWrap: "wrap" }}>
            <Each of={modes}>
              {(mode) => (
                <Action
                  primary={mobileMode() === mode()}
                  label={modeLabel(mode())}
                  action={() => mobileMode.set(mode())}
                />
              )}
            </Each>
          </View>

          <Text style={{ fontSize: 12, color: c().muted }}>{t("roomSettings.email")}</Text>

          <View style={{ ...row, flexWrap: "wrap" }}>
            <Each of={modes}>
              {(mode) => (
                <Action
                  primary={emailMode() === mode()}
                  label={modeLabel(mode())}
                  action={() => emailMode.set(mode())}
                />
              )}
            </Each>
          </View>

          <Action
            id="room-notif-save"
            primary
            disabled={saving()}
            label={t("profile.save")}
            action={() => void saveNotif()}
          />
        </View>

        <If when={canEdit()}>
          <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
            <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink }}>
              {t("roomSettings.details")}
            </Text>

            <Input
              testID="room-edit-name"
              accessibilityLabel={t("rooms.name")}
              value={name()}
              onChange={({ value }) => name.set(value)}
              style={field()}
            />

            <Input
              testID="room-edit-topic"
              accessibilityLabel={t("roomSettings.topic")}
              placeholder={t("roomSettings.topic")}
              value={topic()}
              onChange={({ value }) => topic.set(value)}
              style={field()}
            />

            <Input
              testID="room-edit-announcement"
              accessibilityLabel={t("roomSettings.announcement")}
              placeholder={t("roomSettings.announcement")}
              value={announcement()}
              onChange={({ value }) => announcement.set(value)}
              style={field()}
            />

            <Input
              testID="room-edit-description"
              accessibilityLabel={t("roomSettings.description")}
              placeholder={t("roomSettings.description")}
              value={description()}
              onChange={({ value }) => description.set(value)}
              style={field()}
            />

            <View style={{ ...row, flexWrap: "wrap" }}>
              <Action
                id="room-edit-readonly"
                primary={readOnly()}
                label={t("rooms.readonly")}
                action={() => readOnly.set(!readOnly())}
              />

              <If when={p.room.private}>
                <Action
                  id="room-edit-e2e"
                  primary={encrypted()}
                  label={t("e2e.title")}
                  action={() => encrypted.set(!encrypted())}
                />
              </If>
            </View>

            <Action
              id="room-edit-save"
              primary
              disabled={saving()}
              label={t("profile.save")}
              action={() => void saveRoom()}
            />
          </View>
        </If>

        <If when={!p.room.encrypted}>
          <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
            <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink }}>
              {t("extra.autoTranslate")}
            </Text>

            <View style={{ ...row, flexWrap: "wrap" }}>
              <Action
                id="room-autotranslate-toggle"
                primary={autoTranslate()}
                label={t("extra.autoTranslate")}
                action={() => autoTranslate.set(!autoTranslate())}
              />

              <Input
                testID="room-autotranslate-lang"
                placeholder={t("extra.autoTranslateLang")}
                value={autoTranslateLang()}
                onChange={({ value }) => autoTranslateLang.set(value)}
                style={{ ...field(), width: 120 }}
              />

              <Action
                id="room-autotranslate-save"
                primary
                disabled={saving()}
                label={t("profile.save")}
                action={() => void saveAutoTranslateSettings()}
              />
            </View>
          </View>
        </If>

        <If when={canEdit()}>
          <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
            <If when={canConvert()}>
              <Action
                id="convert-room"
                disabled={saving()}
                label={t(p.room.teamMain ? "rooms.channelConvert" : "rooms.teamConvert")}
                action={() => convert.set(p.room.id)}
              />

              <If when={convert() === p.room.id}>
                <Text style={{ fontSize: 13, color: c().ink }}>
                  {t("rooms.convertWarning", { name: p.room.name })}
                </Text>

                <View style={row}>
                  <Action
                    id="convert-confirm"
                    disabled={saving()}
                    primary
                    label={t("security.confirm")}
                    action={() => {
                      if (!canConvert() || saving() || convert() !== p.room.id) {
                        return;
                      }

                      saving.set(true);
                      error.set(null);
                      void p.w.client
                        .convertTeam(p.room)
                        .then(() => p.w.refreshRooms())
                        .then((ok) => {
                          if (ok && alive) {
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
                            saving.set(false);
                            convert.set("");
                          }
                        });
                    }}
                  />

                  <Action
                    disabled={saving()}
                    label={t("message.cancel")}
                    action={() => convert.set("")}
                  />
                </View>
              </If>
            </If>

            <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink }}>
              {t("extra.inviteLink")}
            </Text>

            <Action
              id="room-invite-create"
              disabled={saving()}
              label={t("extra.generateInvite")}
              action={() => void createInviteLink()}
            />

            <If when={invite()}>
              {(inv) => (
                <View style={{ gap: 4 }}>
                  <View selectable>
                    <Text
                      testID="room-invite-url"
                      style={{ fontSize: 12, color: c().infoText }}
                    >
                      {inv().url}
                    </Text>
                  </View>

                  <Text style={{ fontSize: 11, color: c().muted }}>
                    {t("extra.inviteMeta", { days: inv().days, max: inv().maxUses })}
                  </Text>

                  <Action
                    id="room-invite-copy"
                    label={t(inviteCopied() ? "message.copied" : "export.copy")}
                    action={() => {
                      void Clipboard.writeText(inv().url).then((r) => {
                        if (alive && r !== "failed") {
                          inviteCopied.set(true);
                        }
                      });
                    }}
                  />
                </View>
              )}
            </If>
          </View>

          <If when={p.w.canPrune(p.room)}>
            <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
              <Text style={{ fontSize: 13, fontWeight: 700, color: c().ink }}>
                {t("extra.pruneTitle")}
              </Text>

              <Input
                testID="room-prune-oldest"
                placeholder={t("extra.pruneOldest")}
                value={pruneOldest()}
                onChange={({ value }) => pruneOldest.set(value)}
                style={field()}
              />

              <Input
                testID="room-prune-latest"
                placeholder={t("extra.pruneLatest")}
                value={pruneLatest()}
                onChange={({ value }) => pruneLatest.set(value)}
                style={field()}
              />

              <View style={{ ...row, flexWrap: "wrap" }}>
                <Action
                  id="room-prune-pinned"
                  primary={pruneExcludePinned()}
                  label={t("extra.pruneExcludePinned")}
                  action={() => pruneExcludePinned.set(!pruneExcludePinned())}
                />

                <Action
                  id="room-prune-files"
                  primary={pruneFilesOnly()}
                  label={t("extra.pruneFilesOnly")}
                  action={() => pruneFilesOnly.set(!pruneFilesOnly())}
                />
              </View>

              <If
                when={confirmPrune()}
                else={
                  <Action
                    id="room-prune-submit"
                    disabled={saving() || !pruneOldest().trim() || !pruneLatest().trim()}
                    label={t("extra.pruneSubmit")}
                    action={() => {
                      if (!validDates(pruneOldest().trim(), pruneLatest().trim())) {
                        error.set({ key: "error.exportDates" });
                        return;
                      }

                      error.set(null);
                      confirmPrune.set(true);
                    }}
                  />
                }
              >
                <View style={{ ...row, flexWrap: "wrap" }}>
                  <Action
                    id="room-prune-confirm"
                    primary
                    disabled={saving()}
                    label={t("extra.pruneConfirm")}
                    action={() => void pruneHistory()}
                  />

                  <Action label={t("message.cancel")} action={() => confirmPrune.set(false)} />
                </View>
              </If>

              <If when={pruneDone()}>
                <Text testID="room-prune-done" style={{ fontSize: 12, color: c().infoText }}>
                  {t("extra.pruneDone")}
                </Text>
              </If>
            </View>
          </If>

          <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
            <If
              when={confirmDelete()}
              else={
                <Action
                  id="room-delete"
                  disabled={saving()}
                  label={t("extra.deleteRoom")}
                  action={() => confirmDelete.set(true)}
                />
              }
            >
              <View style={{ ...row, flexWrap: "wrap" }}>
                <Action
                  id="room-delete-confirm"
                  primary
                  disabled={saving()}
                  label={t("extra.deleteRoomConfirm")}
                  action={() => void confirmDeleteRoom()}
                />

                <Action label={t("message.cancel")} action={() => confirmDelete.set(false)} />
              </View>
            </If>
          </View>
        </If>

        <If when={saved()}>
          <Text testID="room-settings-saved" style={{ fontSize: 12, color: c().infoText }}>
            {t("profile.saved")}
          </Text>
        </If>

        <If when={error()}>
          <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
        </If>
      </Scroll>
    </View>
  );
}
