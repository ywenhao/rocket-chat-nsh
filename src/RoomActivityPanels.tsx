import { conference, inspectConferenceWorkspace } from "./conference";
import { openMeeting } from "./Meeting";
import { localStamp } from "./language";
import { cleanup, effect, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import { downloadToFile } from "./downloads";
import { panelWidth } from "./ExportPanel";
import { formatBytes } from "./images";
import { noticeText, type Notice } from "./language";
import { colorTransition, panelMotion } from "./motion";
import {
  reason,
  type DiscussionItem,
  type Message,
  type Room,
  type RoomFileItem,
  type VideoConferenceItem,
} from "./protocol";
import { palette as c } from "./theme";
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
