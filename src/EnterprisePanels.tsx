import { conference, inspectConferenceWorkspace } from "./conference";
import { openMeeting } from "./Meeting";
import { localStamp, formatLocalTime } from "./language";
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
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import { downloadToFile } from "./downloads";
import { generateRecoveryPassphrase } from "./e2e";
import { validDates } from "./export";
import { panelWidth } from "./ExportPanel";
import { formatBytes } from "./images";
import { noticeText, type Notice } from "./language";
import {
  colorTransition,
  dialogBackdrop,
  dialogMotion,
  panelMotion,
  playShake,
} from "./motion";
import { QueuePolicy, CloseConversation } from "./ServicePolicies";
import { useMountDismiss } from "./overlay";
import {
  reason,
  type AdminRoomItem,
  type AdminSettingItem,
  type AdminStatsSummary,
  type AdminUserItem,
  type CannedResponseItem,
  type DirectoryItem,
  type DiscussionItem,
  type InviteItem,
  type LivechatInquiry,
  type Message,
  type ModerationReportItem,
  type ReadReceiptItem,
  type Room,
  type RoomFileItem,
  type VideoConferenceItem,
} from "./protocol";
import { palette as c } from "./theme";
import { RoomAccess } from "./AccessPanel";
import { ManagementPanel, VisitorPanel } from "./ManagementPanels";
import type { SubscriptionInfo } from "./management";
import { Action, Avatar, Icon, Tool } from "./ui";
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

export function RoomFilesPanel(p: { w: Workspace; room: Room; close: () => void }) {
  const query = signal("");
  const group = signal("all");
  const files = signal<RoomFileItem[]>([]);
  const loading = signal(false);
  const error = signal<Notice | null>(null);
  const offset = signal(0);
  const hasMore = signal(false);
  const saved = signal<Record<string, string>>({});
  const pending = new Map<string, { controller: AbortController; choosingPath: boolean }>();
  let committedQuery = "";
  let alive = true;
  let seq = 0;
  cleanup(() => {
    alive = false;
    for (const { controller, choosingPath } of pending.values()) {
      if (choosingPath) {
        controller.abort();
      }
    }
  });

  async function load(append = false) {
    const req = ++seq;
    loading.set(true);
    error.set(null);
    if (!append) {
      committedQuery = query();
      files.set([]);
      offset.set(0);
      hasMore.set(false);
    }
    const nextOffset = append ? offset() : 0;
    try {
      const res = await p.w.client.roomFiles(p.room, committedQuery, group(), nextOffset, 20);
      if (!alive || req !== seq) {
        return;
      }
      files.set(append ? [...files(), ...res.files] : res.files);
      offset.set(nextOffset + res.files.length);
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
    group();
    const roomId = p.room.id;
    if (roomId) {
      untracked(() => void load(false));
    }
  });

  async function download(file: RoomFileItem) {
    if (pending.has(file.id)) {
      return;
    }
    if (alive) {
      error.set(null);
    }
    const controller = new AbortController();
    const request = { controller, choosingPath: true };
    pending.set(file.id, request);
    try {
      const path = await downloadToFile(
        {
          name: file.name,
          workspace: p.w.client.base,
          account: p.w.key,
          size: file.size,
          mime: file.type,
          cancel: () => controller.abort(),
          retry: () => void download(file),
        },
        controller.signal,
        (progress, path) => {
          request.choosingPath = false;
          return p.w.client.saveFile(file.url, path, controller.signal, progress, file.size);
        },
      );
      if (path && alive) {
        saved.set({ ...saved(), [file.id]: path });
      }
    } catch (e) {
      if (alive && !controller.signal.aborted) {
        error.set(reason(e));
      }
    } finally {
      pending.delete(file.id);
    }
  }

  const groups = ["all", "image", "audio", "video", "document"] as const;

  const enter = panelMotion();
  return (
    <View
      testID="files-panel"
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
        <Icon name="clip" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("files.title")}
        </Text>
        <Tool id="files-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>
      <View
        style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: c().border }}
      >
        <View style={row}>
          <Input
            testID="files-search"
            accessibilityLabel={t("files.search")}
            placeholder={t("files.search")}
            value={query()}
            onChange={({ value }) => query.set(value)}
            onSubmit={() => void load(false)}
            style={{ ...field(), flex: 1, minWidth: 0 }}
          />
          <Action
            id="files-search-go"
            primary
            label={t("room.searchAction")}
            action={() => void load(false)}
          />
        </View>
        <View style={{ ...row, flexWrap: "wrap" }}>
          <Each of={groups}>
            {(g) => (
              <Action
                primary={group() === g()}
                label={t(
                  g() === "all"
                    ? "downloads.statusAll"
                    : g() === "image"
                      ? "files.typeImage"
                      : g() === "audio"
                        ? "files.typeAudio"
                        : g() === "video"
                          ? "files.typeVideo"
                          : "files.typeDoc",
                )}
                action={() => group.set(g())}
              />
            )}
          </Each>
        </View>
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={loading() && !files().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>
        <If when={!loading() && !files().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("files.empty")}</Text>
        </If>
        <Each of={files()} key={(f) => f.id}>
          {(file) => (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                backgroundColor: c().panel,
                gap: 5,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink, numberOfLines: 1 }}>
                {file().name}
              </Text>
              <Text style={{ fontSize: 11, color: c().muted }}>
                {[
                  formatBytes(file().size),
                  file().username ? "@" + file().username : "",
                  file().uploadedAt ? localStamp(file().uploadedAt) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <Action label={t("file.download")} action={() => void download(file())} />
                <If when={saved()[file().id]}>
                  <Action
                    label={t("file.open")}
                    action={() => void openPath(saved()[file().id]).catch(() => {})}
                  />
                  <Action
                    label={t("file.reveal")}
                    action={() => void revealPath(saved()[file().id]).catch(() => {})}
                  />
                </If>
              </View>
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
    </View>
  );
}

export function MentionsPanel(p: {
  w: Workspace;
  room: Room;
  jump: (id: string) => void;
  close: () => void;
}) {
  const messages = signal<Message[]>([]);
  const loading = signal(false);
  const error = signal<Notice | null>(null);
  const offset = signal(0);
  const hasMore = signal(false);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  async function load(append = false) {
    loading.set(true);
    error.set(null);
    const nextOffset = append ? offset() : 0;
    try {
      const res = await p.w.client.mentionedMessages(p.room.id, nextOffset, 20);
      if (!alive) {
        return;
      }
      messages.set(append ? [...messages(), ...res.messages] : res.messages);
      offset.set(nextOffset + res.messages.length);
      hasMore.set(res.hasMore);
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        loading.set(false);
      }
    }
  }

  void load(false);

  const enter = panelMotion();
  return (
    <View
      testID="mentions-panel"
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
        <Icon name="user" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("mentions.title")}
        </Text>
        <Tool id="mentions-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={loading() && !messages().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>
        <If when={!loading() && !messages().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("mentions.empty")}</Text>
        </If>
        <Each of={messages()} key={(m) => m.id}>
          {(m) => (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                backgroundColor: c().panel,
                gap: 5,
              }}
            >
              <View style={row}>
                <Avatar
                  name={m().author}
                  src={m().uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(m().username)}
                  size={24}
                  square
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    style={{ fontSize: 13, fontWeight: 600, color: c().ink, numberOfLines: 1 }}
                  >
                    {m().author}
                  </Text>
                  <If when={m().time}>
                    <Text style={{ fontSize: 11, color: c().muted }}>
                      {localStamp(m().time)}
                    </Text>
                  </If>
                </View>
                <Action label={t("room.jump")} action={() => p.jump(m().id)} />
              </View>
              <Text style={{ fontSize: 13, color: c().text, numberOfLines: 3 }}>
                {m().text}
              </Text>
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
    </View>
  );
}

export function DiscussionsPanel(p: { w: Workspace; room: Room; close: () => void }) {
  const query = signal("");
  const items = signal<DiscussionItem[]>([]);
  const loading = signal(false);
  const error = signal<Notice | null>(null);
  const creating = signal(false);
  const name = signal("");
  const reply = signal("");
  let alive = true;
  let seq = 0;
  cleanup(() => {
    alive = false;
  });

  async function load() {
    const req = ++seq;
    loading.set(true);
    error.set(null);
    try {
      const res = await p.w.client.roomDiscussions(p.room.id, query(), 0, 30);
      if (alive && req === seq) {
        items.set(res.items);
      }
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

  void load();

  async function submitCreate() {
    if (!name().trim() || creating()) {
      return;
    }
    creating.set(true);
    error.set(null);
    try {
      await p.w.createDiscussion(p.room.id, name(), undefined, reply());
      if (alive) {
        name.set("");
        reply.set("");
        p.close();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        creating.set(false);
      }
    }
  }

  const enter = panelMotion();
  return (
    <View
      testID="discussions-panel"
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
        <Icon name="chat" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("discussions.title")}
        </Text>
        <Tool
          id="discussions-close"
          icon="close"
          label={t("message.cancel")}
          action={p.close}
        />
      </View>
      <View
        style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: c().border }}
      >
        <Input
          testID="discussion-name"
          accessibilityLabel={t("discussions.name")}
          placeholder={t("discussions.name")}
          value={name()}
          onChange={({ value }) => name.set(value)}
          style={field()}
        />
        <Input
          testID="discussion-reply"
          accessibilityLabel={t("discussions.message")}
          placeholder={t("discussions.message")}
          value={reply()}
          onChange={({ value }) => reply.set(value)}
          style={field()}
        />
        <Action
          id="discussion-create"
          primary
          disabled={!name().trim() || creating()}
          label={t("discussions.create")}
          action={() => void submitCreate()}
        />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
        <View style={row}>
          <Input
            placeholder={t("discussions.search")}
            value={query()}
            onChange={({ value }) => query.set(value)}
            onSubmit={() => void load()}
            style={{ ...field(), flex: 1, minWidth: 0 }}
          />
          <Action label={t("room.searchAction")} action={() => void load()} />
        </View>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={loading() && !items().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>
        <If when={!loading() && !items().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("discussions.empty")}</Text>
        </If>
        <Each of={items()} key={(d) => d.id}>
          {(d) => (
            <View
              role="button"
              onPress={() => {
                p.w.select(d().id);
                p.close();
              }}
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                backgroundColor: c().panel,
                gap: 3,
                cursor: "pointer",
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: 600, color: c().ink }}>{d().name}</Text>
              <Text style={{ fontSize: 12, color: c().muted }}>
                {t("discussions.count", { count: d().msgs })}
              </Text>
            </View>
          )}
        </Each>
      </Scroll>
    </View>
  );
}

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

export function VideoConfPanel(p: { w: Workspace; room: Room; close: () => void }) {
  const calls = signal<VideoConferenceItem[]>([]);
  const providerName = signal("");
  const canSetTitle = signal(false);
  const title = signal("");
  const mic = signal(true);
  const cam = signal(false);
  const loading = signal(false);
  const starting = signal(false);
  const error = signal<Notice | null>(null);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  const showStart = signal(false);

  async function load() {
    loading.set(true);
    error.set(null);
    try {
      const list = await p.w.client.listVideoConferences(p.room.id);
      if (alive) {
        calls.set(list);
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        loading.set(false);
      }
    }
  }

  async function loadCapabilities() {
    const meta = await inspectConferenceWorkspace(p.w);
    if (!alive) {
      return;
    }
    providerName.set(meta.capabilities.providerName || meta.providers[0]?.key || "");
    canSetTitle.set(!!meta.capabilities.capabilities.title);
  }

  async function startCall() {
    if (starting()) {
      return;
    }
    starting.set(true);
    error.set(null);
    try {
      const callId = await conference.startAndJoin(p.w, p.room.id, {
        title: title().trim() || undefined,
        mic: mic(),
        cam: cam(),
        peerUid: p.room.section === "direct" ? p.room.peerId : undefined,
        allowRinging: p.room.section === "direct",
      });
      if (!alive) {
        return;
      }
      title.set("");
      showStart.set(false);
      openMeeting(p.w, callId, p.room.id);
      void load();
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        starting.set(false);
      }
    }
  }

  void load();

  const enter = panelMotion();
  return (
    <View
      testID="videoconf-panel"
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
        <Icon name="chat" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("call.title")}
        </Text>
        <Action
          id="videoconf-new"
          primary={showStart()}
          label={t("call.start")}
          action={() => {
            const next = !showStart();
            showStart.set(next);
            if (next) {
              void loadCapabilities();
            }
          }}
        />
        <Tool id="call-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 10 }}>
        <If when={showStart()}>
          <View
            testID="videoconf-start-card"
            style={{
              padding: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: c().border,
              backgroundColor: c().panel,
              gap: 8,
            }}
          >
            <If when={providerName()}>
              <Text style={{ fontSize: 12, color: c().muted }}>
                {t("call.provider", { name: providerName() })}
              </Text>
            </If>
            <If when={canSetTitle()}>
              <Input
                testID="videoconf-title"
                accessibilityLabel={t("call.titlePlaceholder")}
                placeholder={t("call.titlePlaceholder")}
                value={title()}
                onChange={({ value }) => title.set(value)}
                style={field()}
              />
            </If>
            <View style={{ ...row, flexWrap: "wrap" }}>
              <Action
                id="videoconf-mic"
                primary={mic()}
                label={t(mic() ? "call.micOn" : "call.micOff")}
                action={() => mic.set(!mic())}
              />
              <Action
                id="videoconf-cam"
                primary={cam()}
                label={t(cam() ? "call.cameraOn" : "call.cameraOff")}
                action={() => cam.set(!cam())}
              />
              <Action
                id="videoconf-start"
                primary
                loading={starting()}
                label={t("call.start")}
                action={() => void startCall()}
              />
            </View>
          </View>
        </If>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={loading() && !calls().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>
        <If when={!loading() && !calls().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("call.empty")}</Text>
        </If>
        <Each of={calls()} key={(item) => item.id}>
          {(call) => (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                backgroundColor: c().panel,
                gap: 6,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                {call().title || call().providerName}
              </Text>
              <If when={call().rid === p.room.id && call().status < 2}>
                <View style={row}>
                  <Action
                    id={"join-" + call().id}
                    primary
                    label={t("call.join")}
                    action={() =>
                      openMeeting(p.w, call().id, p.room.id, {
                        autoJoin: true,
                        mic: mic(),
                        cam: cam(),
                      })
                    }
                  />
                  <Action
                    id={"prepare-" + call().id}
                    label={t("desk.ready")}
                    action={() => openMeeting(p.w, call().id, p.room.id)}
                  />
                </View>
              </If>
              <If when={call().createdAt}>
                <Text style={{ fontSize: 11, color: c().muted }}>
                  {localStamp(call().createdAt)}
                </Text>
              </If>
            </View>
          )}
        </Each>
      </Scroll>
    </View>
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

export function TeamChannelsPanel(p: {
  w: Workspace;
  room: Room;
  openRoom: (rid: string) => void;
  close: () => void;
}) {
  const items = signal<
    { id: string; name: string; private: boolean; topic: string; automatic: boolean }[]
  >([]);
  const filter = signal("");
  const loading = signal(false);
  const mutating = signal(false);
  const confirmLeave = signal(false);
  const error = signal<Notice | null>(null);
  const addRoomId = signal("");
  let alive = true;
  let seq = 0;
  let lastTeamId = "";
  cleanup(() => {
    alive = false;
  });

  const filteredItems = () => {
    const q = filter().trim().toLowerCase();
    return q
      ? items().filter(
          (r) => r.name.toLowerCase().includes(q) || r.topic.toLowerCase().includes(q),
        )
      : items();
  };

  async function load() {
    if (!p.room.teamId) {
      return;
    }
    const req = ++seq;
    loading.set(true);
    error.set(null);
    try {
      const list = await p.w.client.teamRooms(p.room.teamId);
      if (alive && req === seq) {
        items.set(list);
      }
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
    const teamId = p.room.teamId ?? "";
    if (teamId && teamId !== lastTeamId) {
      lastTeamId = teamId;
      untracked(() => void load());
    }
  });

  const joinableCandidates = () =>
    p.w
      .rooms()
      .filter((r) => r.section === "channels" && !items().some((tRoom) => tRoom.id === r.id));

  const enter = panelMotion();
  return (
    <View
      testID="team-channels-panel"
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
        <Icon name="team" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
          {t("extra.teamChannels")}
        </Text>
        <Tool
          id="team-channels-close"
          icon="close"
          label={t("message.cancel")}
          action={p.close}
        />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 10 }}>
        <Input
          testID="team-channels-search"
          value={filter()}
          onChange={({ value }) => filter.set(value)}
          placeholder={t("nav.search")}
          style={field()}
        />
        <If when={p.w.canEditRoom(p.room) && joinableCandidates().length > 0}>
          <View style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
            <Text style={{ fontSize: 12, fontWeight: 600, color: c().ink }}>
              {t("extra.teamAddChannel")}
            </Text>
            <View style={{ ...row, flexWrap: "wrap" }}>
              <Each of={joinableCandidates().slice(0, 24)} key={(r) => r.id}>
                {(cand) => (
                  <Action
                    id={"team-add-" + cand().id}
                    primary={addRoomId() === cand().id}
                    disabled={mutating()}
                    label={"#" + cand().name}
                    action={() => {
                      if (!p.room.teamId || mutating()) {
                        return;
                      }
                      mutating.set(true);
                      addRoomId.set(cand().id);
                      error.set(null);
                      void p.w.client
                        .addRoomsToTeam(p.room.teamId, [cand().id])
                        .then(() => (alive ? load() : undefined))
                        .catch((e: unknown) => {
                          if (alive) {
                            error.set(reason(e));
                          }
                        })
                        .finally(() => {
                          if (alive) {
                            addRoomId.set("");
                            mutating.set(false);
                          }
                        });
                    }}
                  />
                )}
              </Each>
            </View>
          </View>
        </If>
        <If when={error()}>
          <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={loading() && !items().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>
        <If when={!loading() && !filteredItems().length && !error()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("extra.teamEmpty")}</Text>
        </If>
        <Each of={filteredItems()} key={(r) => r.id}>
          {(r) => (
            <View
              testID={"team-room-" + r().id}
              style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
            >
              <View style={row}>
                <Icon name={r().private ? "hashLock" : "hash"} size={15} color={c().muted} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    style={{ fontSize: 13, fontWeight: 600, color: c().ink, numberOfLines: 1 }}
                  >
                    {r().name}
                  </Text>
                  <If when={r().topic}>
                    <Text style={{ fontSize: 11, color: c().muted, numberOfLines: 1 }}>
                      {r().topic}
                    </Text>
                  </If>
                </View>
              </View>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <Action label={t("rooms.open")} action={() => p.openRoom(r().id)} />
                <If when={p.w.allowed("edit-team-channel", p.room) && r().id !== p.room.id}>
                  <Action
                    id={"team-default-" + r().id}
                    disabled={mutating()}
                    primary={r().automatic}
                    label={t(r().automatic ? "rooms.stopAutomatic" : "rooms.automatic")}
                    action={() => {
                      if (mutating()) {
                        return;
                      }
                      mutating.set(true);
                      error.set(null);
                      void p.w.client
                        .setDefaultTeamRoom(r().id, !r().automatic)
                        .then(() => {
                          if (alive) {
                            return load();
                          }
                          return undefined;
                        })
                        .catch((e: unknown) => {
                          if (alive) {
                            error.set(reason(e));
                          }
                        })
                        .finally(() => {
                          if (alive) {
                            mutating.set(false);
                          }
                        });
                    }}
                  />
                </If>
                <If when={p.w.canEditRoom(p.room)}>
                  <Action
                    id={"team-remove-" + r().id}
                    disabled={mutating()}
                    label={t("extra.teamRemoveChannel")}
                    action={() => {
                      if (!p.room.teamId || mutating()) {
                        return;
                      }
                      mutating.set(true);
                      error.set(null);
                      void p.w.client
                        .removeRoomFromTeam(p.room.teamId, r().id)
                        .then(() => (alive ? load() : undefined))
                        .catch((e: unknown) => {
                          if (alive) {
                            error.set(reason(e));
                          }
                        })
                        .finally(() => {
                          if (alive) {
                            mutating.set(false);
                          }
                        });
                    }}
                  />
                </If>
              </View>
            </View>
          )}
        </Each>
        <If when={p.room.teamId}>
          <If
            when={confirmLeave()}
            else={
              <Action
                id="team-leave"
                disabled={mutating()}
                label={t("extra.teamLeave")}
                action={() => confirmLeave.set(true)}
              />
            }
          >
            <View
              style={{
                ...row,
                flexWrap: "wrap",
                padding: 10,
                borderRadius: 8,
                backgroundColor: c().tint,
              }}
            >
              <Text style={{ flex: 1, fontSize: 12, color: c().ink }}>
                {t("rooms.confirmLeave", { name: p.room.name })}
              </Text>
              <Action label={t("message.cancel")} action={() => confirmLeave.set(false)} />
              <Action
                id="team-leave-confirm"
                primary
                disabled={mutating()}
                label={t("extra.teamLeave")}
                action={() => {
                  if (!p.room.teamId || mutating()) {
                    return;
                  }
                  mutating.set(true);
                  error.set(null);
                  void p.w.client
                    .leaveTeam(p.room.teamId)
                    .then(() => p.w.refreshRooms())
                    .then(() => {
                      if (alive) {
                        p.close();
                      }
                    })
                    .catch((e: unknown) => {
                      if (alive) {
                        error.set(reason(e));
                        confirmLeave.set(false);
                      }
                    })
                    .finally(() => {
                      if (alive) {
                        mutating.set(false);
                      }
                    });
                }}
              />
            </View>
          </If>
        </If>
      </Scroll>
    </View>
  );
}

export function AdminConsoleDialog(p: { w: Workspace; close: () => void }) {
  type Tab =
    | "overview"
    | "users"
    | "rooms"
    | "settings"
    | "invites"
    | "moderation"
    | "omnichannel";
  const license = signal<SubscriptionInfo | null>(null);
  const allowed = (key: Tab) => {
    if (key === "omnichannel") {
      return p.w.isLivechatAgent();
    }
    if (key === "overview") {
      return p.w.canOpenConsole();
    }
    return p.w.sitePermission(
      {
        users: "view-user-administration",
        rooms: "view-room-administration",
        settings: "view-privileged-setting",
        invites: "create-invite-links",
        moderation: "view-moderation-console",
      }[key],
    );
  };
  const tab = signal<Tab>(p.w.isLivechatAgent() && !p.w.isAdmin() ? "omnichannel" : "overview");
  const controller = new AbortController();
  cleanup(() => controller.abort());
  void p.w.client.management
    .license(controller.signal)
    .then((info) => {
      if (!controller.signal.aborted) {
        license.set(info);
      }
    })
    .catch(() => {});
  void p.w.refreshAccess().catch(() => {});
  const stats = signal<AdminStatsSummary | null>(null);
  const users = signal<AdminUserItem[]>([]);
  const rooms = signal<AdminRoomItem[]>([]);
  const settings = signal<AdminSettingItem[]>([]);
  const invites = signal<InviteItem[]>([]);
  const reports = signal<ModerationReportItem[]>([]);
  const inquiries = signal<LivechatInquiry[]>([]);
  const canned = signal<CannedResponseItem[]>([]);
  const agentStatus = signal<"available" | "not-available" | null>(null);
  const forwardTarget = signal("");
  const filter = signal("");
  const loading = signal(false);
  const busyAction = signal(false);
  const error = signal<Notice | null>(null);
  let alive = true;
  let seq = 0;
  useMountDismiss(p.close, 20);
  cleanup(() => {
    alive = false;
  });

  function switchTab(next: Tab) {
    if (tab() === next || !allowed(next) || busyAction()) {
      return;
    }
    filter.set("");
    error.set(null);
    tab.set(next);
  }

  async function runAction(fn: () => Promise<unknown>, reload = true) {
    if (busyAction()) {
      return;
    }
    busyAction.set(true);
    error.set(null);
    try {
      await fn();
      if (alive && reload) {
        await loadTab();
      }
    } catch (e) {
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      if (alive) {
        busyAction.set(false);
      }
    }
  }

  async function loadTab() {
    const req = ++seq;
    const activeTab = tab();
    if (!allowed(activeTab)) {
      return;
    }
    loading.set(true);
    error.set(null);
    try {
      if (activeTab === "overview") {
        if (!p.w.sitePermission("view-statistics")) {
          return;
        }
        const res = await p.w.client.adminStats();
        if (alive && req === seq) {
          stats.set(res);
        }
      } else if (activeTab === "users") {
        const res = await p.w.client.adminUsers(filter());
        if (alive && req === seq) {
          users.set(res);
        }
      } else if (activeTab === "rooms") {
        const res = await p.w.client.adminRooms(filter());
        if (alive && req === seq) {
          rooms.set(res);
        }
      } else if (activeTab === "settings") {
        const res = await p.w.client.adminSettings(filter());
        if (alive && req === seq) {
          settings.set(res);
        }
      } else if (activeTab === "invites") {
        const res = await p.w.client.listInvites();
        if (alive && req === seq) {
          invites.set(res);
        }
      } else if (activeTab === "moderation") {
        const res = await p.w.client.moderationReports();
        if (alive && req === seq) {
          reports.set(res);
        }
      } else {
        const [qList, cList] = await Promise.all([
          p.w.client.queuedInquiries(),
          p.w.client.cannedResponses().catch(() => []),
        ]);
        if (alive && req === seq) {
          inquiries.set(qList);
          canned.set(cList);
        }
      }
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
    const key = tab();
    if (!p.w.canOpenConsole() || !allowed(key)) {
      ++seq;
      p.close();
      return;
    }
    untracked(() => void loadTab());
  });
  effect(() => {
    p.w.selected();
    forwardTarget.set("");
  });

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="admin-dialog"
      animation="none"
      accessibilityLabel={t("admin.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(720, windowSize().width - 36),
        height: Math.min(580, windowSize().height - 36),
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
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 16,
            fontWeight: 700,
            color: c().ink,
            numberOfLines: 1,
          }}
        >
          {t("admin.title")}
        </Text>
        <Tool id="admin-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>
      <View
        style={{
          ...row,
          flexWrap: "wrap",
          paddingHorizontal: 14,
          paddingVertical: 8,
          backgroundColor: c().panel,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <If when={allowed("overview")}>
          <Action
            id="admin-tab-overview"
            primary={tab() === "overview"}
            label={t("admin.overview")}
            action={() => switchTab("overview")}
          />
        </If>
        <If when={allowed("users")}>
          <Action
            id="admin-tab-users"
            primary={tab() === "users"}
            label={t("directory.users")}
            action={() => switchTab("users")}
          />
        </If>
        <If when={allowed("rooms")}>
          <Action
            id="admin-tab-rooms"
            primary={tab() === "rooms"}
            label={t("nav.channels")}
            action={() => switchTab("rooms")}
          />
        </If>
        <If when={allowed("settings")}>
          <Action
            id="admin-tab-settings"
            primary={tab() === "settings"}
            label={t("admin.settings")}
            action={() => switchTab("settings")}
          />
        </If>
        <If when={allowed("invites")}>
          <Action
            id="admin-tab-invites"
            primary={tab() === "invites"}
            label={t("admin.invites")}
            action={() => switchTab("invites")}
          />
        </If>
        <If when={allowed("moderation")}>
          <Action
            id="admin-tab-moderation"
            primary={tab() === "moderation"}
            label={t("admin.moderation")}
            action={() => switchTab("moderation")}
          />
        </If>
        <If when={p.w.isLivechatAgent()}>
          <Action
            id="admin-tab-omnichannel"
            primary={tab() === "omnichannel"}
            label={t("admin.omnichannel")}
            action={() => switchTab("omnichannel")}
          />
        </If>
      </View>
      <If when={tab() === "users" || tab() === "rooms" || tab() === "settings"}>
        <View
          style={{ ...row, padding: 12, borderBottomWidth: 1, borderBottomColor: c().border }}
        >
          <Input
            placeholder={t("directory.search")}
            value={filter()}
            onChange={({ value }) => filter.set(value)}
            onSubmit={() => void loadTab()}
            style={{ ...field(), flex: 1, minWidth: 0 }}
          />
          <Action primary label={t("room.searchAction")} action={() => void loadTab()} />
        </View>
      </If>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 10 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>
        <If when={loading()}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("room.loading")}</Text>
        </If>
        <If when={tab() === "overview"}>
          <ManagementPanel w={p.w} license={license()} />
        </If>
        <If
          when={tab() === "overview" && p.w.sitePermission("view-statistics") ? stats() : null}
        >
          {(s) => (
            <View style={{ gap: 8, padding: 12, borderRadius: 8, backgroundColor: c().panel }}>
              <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>
                Rocket.Chat {s().version}
              </Text>
              <Text style={{ fontSize: 13, color: c().text }}>
                {t("admin.statsSummary", {
                  users: s().totalUsers,
                  online: s().onlineUsers,
                  rooms: s().totalRooms,
                  messages: s().totalMessages,
                })}
              </Text>
            </View>
          )}
        </If>
        <If when={tab() === "users"}>
          <Each of={users()} key={(u) => u.id}>
            {(u) => (
              <View
                style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                    {u().name} (@{u().username})
                  </Text>
                  <Text style={{ fontSize: 11, color: c().muted }}>{u().roles.join(", ")}</Text>
                </View>
                <Action
                  disabled={
                    busyAction() ||
                    !p.w.sitePermission("edit-other-user-active-status") ||
                    u().id === p.w.me.id
                  }
                  label={t(u().active ? "admin.deactivate" : "admin.activate")}
                  action={() =>
                    void runAction(() => p.w.client.adminSetUserActive(u().id, !u().active))
                  }
                />
              </View>
            )}
          </Each>
        </If>
        <If when={tab() === "rooms"}>
          <Each of={rooms()} key={(r) => r.id}>
            {(r) => (
              <View
                style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                    {r().name} ({r().t})
                  </Text>
                  <Text style={{ fontSize: 11, color: c().muted }}>
                    {r().usersCount} · {r().msgs}
                  </Text>
                </View>
                <If when={r().t === "c" || r().t === "p"}>
                  <Action
                    disabled={
                      busyAction() ||
                      !p.w.sitePermission(r().archived ? "unarchive-room" : "archive-room")
                    }
                    label={t(r().archived ? "admin.unarchive" : "admin.archive")}
                    action={() =>
                      void runAction(() =>
                        p.w.client.archiveRoom(
                          { id: r().id, private: r().t === "p" },
                          !r().archived,
                        ),
                      )
                    }
                  />
                </If>
              </View>
            )}
          </Each>
        </If>
        <If when={tab() === "settings"}>
          <Each of={settings()} key={(s) => s.id}>
            {(s) => (
              <View style={{ padding: 8, borderRadius: 6, backgroundColor: c().panel, gap: 2 }}>
                <Text style={{ fontSize: 12, fontWeight: 600, color: c().ink }}>{s().id}</Text>
                <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 2 }}>
                  {s().value}
                </Text>
              </View>
            )}
          </Each>
        </If>
        <If when={tab() === "invites"}>
          <If when={!invites().length && !loading()}>
            <Text style={{ fontSize: 13, color: c().muted }}>{t("admin.noInvites")}</Text>
          </If>
          <Each of={invites()} key={(inv) => inv.id}>
            {(inv) => (
              <View
                style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                    {inv().url}
                  </Text>
                  <Text style={{ fontSize: 11, color: c().muted }}>
                    {inv().uses}/{inv().maxUses || "∞"} · {inv().rid}
                  </Text>
                </View>
                <Action
                  id={"revoke-invite-" + inv().id}
                  disabled={busyAction()}
                  label={t("admin.revokeInvite")}
                  action={() => void runAction(() => p.w.client.removeInvite(inv().id))}
                />
              </View>
            )}
          </Each>
        </If>
        <If when={tab() === "moderation"}>
          <If when={!reports().length && !loading()}>
            <Text style={{ fontSize: 13, color: c().muted }}>{t("admin.noReports")}</Text>
          </If>
          <Each of={reports()} key={(rep) => rep.userId}>
            {(rep) => (
              <View
                style={{ ...row, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                    {rep().name} (@{rep().username}) · {rep().count}
                  </Text>
                  <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 2 }}>
                    {rep().lastMessage}
                  </Text>
                </View>
                <Action
                  id={"dismiss-report-" + rep().userId}
                  disabled={busyAction() || !p.w.sitePermission("manage-moderation-actions")}
                  label={t("admin.dismissReports")}
                  action={() =>
                    void runAction(() => p.w.client.dismissModerationReports(rep().userId))
                  }
                />
              </View>
            )}
          </Each>
        </If>
        <If when={tab() === "omnichannel" && p.w.isLivechatAgent()}>
          <VisitorPanel
            w={p.w}
            close={p.close}
            licensed={!!license()?.activeModules.includes("livechat-enterprise")}
          />
          <View style={row}>
            <Action
              primary={agentStatus() === "available"}
              disabled={busyAction()}
              label={t("admin.agentAvailable")}
              action={() =>
                void runAction(async () => {
                  await p.w.client.setLivechatAgentStatus("available");
                  if (alive) {
                    agentStatus.set("available");
                  }
                }, false)
              }
            />
            <Action
              primary={agentStatus() === "not-available"}
              disabled={busyAction()}
              label={t("admin.agentUnavailable")}
              action={() =>
                void runAction(async () => {
                  await p.w.client.setLivechatAgentStatus("not-available");
                  if (alive) {
                    agentStatus.set("not-available");
                  }
                }, false)
              }
            />
          </View>
          <If when={!inquiries().length && !loading()}>
            <Text style={{ fontSize: 13, color: c().muted }}>{t("admin.noInquiries")}</Text>
          </If>
          <Each of={inquiries()} key={(q) => q.id}>
            {(q) => (
              <View
                style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: c().panel }}
              >
                <View style={{ ...row, flexWrap: "wrap" }}>
                  <View style={{ flex: 1, minWidth: 120 }}>
                    <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                      {q().name}
                    </Text>
                    <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 2 }}>
                      {q().message}
                    </Text>
                  </View>
                  <Action
                    primary
                    disabled={busyAction()}
                    label={t("admin.takeInquiry")}
                    action={() =>
                      void runAction(async () => {
                        await p.w.client.takeInquiry(q().id);
                        await p.w.refreshRooms();
                      })
                    }
                  />
                  <Action
                    id={"return-inquiry-" + q().id}
                    disabled={busyAction()}
                    label={t("admin.returnQueue")}
                    action={() =>
                      void runAction(() => p.w.client.returnInquiryToQueue(q().rid))
                    }
                  />
                </View>
                <If
                  when={!!q().rid && license()?.activeModules.includes("livechat-enterprise")}
                >
                  <QueuePolicy w={p.w} item={q()} updated={loadTab} />
                </If>
              </View>
            )}
          </Each>
          <If when={p.w.room()?.livechat}>
            <View style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
              <View style={row}>
                <Input
                  testID="livechat-forward-user"
                  placeholder={t("admin.forwardUser")}
                  value={forwardTarget()}
                  onChange={({ value }) => forwardTarget.set(value)}
                  style={{ ...field(), flex: 1, minWidth: 0 }}
                />
                <Action
                  id="livechat-forward-go"
                  label={t("admin.forwardChat")}
                  disabled={busyAction() || !forwardTarget().trim()}
                  action={() => {
                    const active = p.w.room();
                    if (!active) {
                      return;
                    }
                    void runAction(async () => {
                      await p.w.client.forwardLivechatRoom(active.id, forwardTarget().trim());
                      if (alive) {
                        forwardTarget.set("");
                      }
                    }, false);
                  }}
                />
              </View>
              <Each
                of={
                  p.w.room()?.livechat && p.w.sitePermission("close-livechat-room")
                    ? [p.w.room()!]
                    : []
                }
                key={(room) =>
                  JSON.stringify([
                    room.id,
                    room.department,
                    !!license()?.activeModules.includes("livechat-enterprise"),
                  ])
                }
              >
                {(room) => (
                  <CloseConversation
                    w={p.w}
                    rid={room().id}
                    department={room().department}
                    busy={busyAction()}
                    licensed={!!license()?.activeModules.includes("livechat-enterprise")}
                    close={(comment, tags) =>
                      runAction(async () => {
                        if (
                          !p.w.sitePermission("close-livechat-room") ||
                          room().id !== p.w.selected()
                        ) {
                          return;
                        }
                        await p.w.client.closeLivechatRoom(room().id, comment, tags);
                        await p.w.refreshRooms();
                      }, false)
                    }
                  />
                )}
              </Each>
            </View>
          </If>
          <If when={canned().length > 0}>
            <View style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: c().panel }}>
              <Text style={{ fontSize: 12, fontWeight: 700, color: c().ink }}>
                {t("admin.cannedResponses")}
              </Text>
              <Each of={canned()} key={(item) => item.id}>
                {(item) => (
                  <View style={row}>
                    <Text style={{ flex: 1, fontSize: 12, color: c().text, numberOfLines: 2 }}>
                      !{item().shortcut} — {item().text}
                    </Text>
                    <Action
                      label={t("export.copy")}
                      action={() => void Clipboard.writeText(item().text)}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
        </If>
      </Scroll>
    </Dialog>
  );
}
