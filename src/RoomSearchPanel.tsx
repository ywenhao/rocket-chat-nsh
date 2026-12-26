import {
  cleanup,
  computed,
  effect,
  List,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type ListRef,
} from "nsh";
import { Input, Switch } from "nsh/base";
import { t } from "nsh/i18n";
import { DateField } from "./ExportPanel";
import { validDates } from "./export";
import { noticeText, type Notice } from "./language";
import {
  reason,
  RequestError,
  type Message,
  type MessageDeletion,
  type MessageSearchProvider,
  withoutAttachments,
  type Room,
} from "./protocol";
import { palette as c } from "./theme";
import { Action, authorName, Avatar, Tool } from "./ui";
import type { Workspace } from "./workspace";
import { PanelShell } from "./RoomPanels";

function MessageCard(p: {
  w: Workspace;
  message: Message;
  testIDPrefix: string;
  onJump: (message: Message) => void;
  roomName?: string;
  actionLabel?: string;
  actionId?: string;
  onAction?: () => void;
}) {
  const author = () => authorName(p.message, p.w.me);

  return (
    <View
      testID={p.testIDPrefix + "-" + p.message.id}
      style={{
        padding: 10,
        gap: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: c().border,
        backgroundColor: c().panel,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Avatar
          name={author()}
          src={p.message.uid === p.w.me.id ? p.w.avatar() : p.w.avatarOf(p.message.username)}
          size={24}
          square
        />

        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 13,
            fontWeight: 600,
            color: c().ink,
            numberOfLines: 1,
          }}
        >
          {author()}
        </Text>
      </View>

      <If when={p.roomName}>
        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>{p.roomName}</Text>
      </If>

      <Text style={{ fontSize: 13, color: c().text, numberOfLines: 4 }}>
        {p.message.placeholder
          ? t(p.message.placeholder)
          : p.message.text || p.message.attachment || ""}
      </Text>

      <View
        style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}
      >
        <Action
          id={p.testIDPrefix + "-jump-" + p.message.id}
          label={t("room.jump")}
          action={() => p.onJump(p.message)}
        />

        <If when={p.actionLabel && p.onAction}>
          <Action id={p.actionId} label={p.actionLabel!} action={() => p.onAction!()} />
        </If>
      </View>
    </View>
  );
}

export function PinnedPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  onJump: (message: Message) => void;
}) {
  const list = signal<Message[]>([]);
  const loading = signal(true);
  const error = signal<Notice | null>(null);
  let alive = true;

  async function load() {
    loading.set(true);
    error.set(null);

    try {
      const items = await p.w.client.pinnedMessages(p.room.id);
      if (alive) {
        list.set(items);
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

  void load();

  cleanup(() => {
    alive = false;
  });

  async function unpin(message: Message) {
    if ((await p.w.togglePin({ ...message, pinned: true })) && alive) {
      list.update((items) => items.filter((item) => item.id !== message.id));
    }
  }

  return (
    <PanelShell testID="pinned-panel" title={t("room.pinnedList")} close={p.close}>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 10, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <Each of={list()} key={(m) => m.id}>
          {(m) => (
            <MessageCard
              w={p.w}
              message={m()}
              testIDPrefix="pinned"
              onJump={p.onJump}
              actionLabel={p.w.canPin(m()) ? t("message.unpin") : undefined}
              actionId={"unpin-" + m().id}
              onAction={() => void unpin(m())}
            />
          )}
        </Each>

        <If when={!loading() && list().length === 0 && !error()}>
          <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
            {t("room.noPinned")}
          </Text>
        </If>

        <If when={loading()}>
          <Text style={{ fontSize: 12, color: c().muted, padding: 8 }}>
            {t("room.loading")}
          </Text>
        </If>
      </Scroll>
    </PanelShell>
  );
}

export function StarredPanel(p: {
  w: Workspace;
  room: Room;
  close: () => void;
  onJump: (message: Message) => void;
}) {
  const list = signal<Message[]>([]);
  const loading = signal(true);
  const error = signal<Notice | null>(null);
  let alive = true;

  async function load() {
    loading.set(true);
    error.set(null);

    try {
      const items = await p.w.client.starredMessages(p.room.id);
      if (alive) {
        list.set(items);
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

  void load();

  cleanup(() => {
    alive = false;
  });

  async function unstar(message: Message) {
    const starred: Message = {
      ...message,
      starredIds: [...new Set([...(message.starredIds ?? []), p.w.me.id])],
    };

    if ((await p.w.toggleStar(starred)) && alive) {
      list.update((items) => items.filter((item) => item.id !== message.id));
    }
  }

  return (
    <PanelShell testID="starred-panel" title={t("room.starredList")} close={p.close}>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 10, gap: 8 }}>
        <If when={error()}>
          <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
        </If>

        <Each of={list()} key={(m) => m.id}>
          {(m) => (
            <MessageCard
              w={p.w}
              message={m()}
              testIDPrefix="starred"
              onJump={p.onJump}
              actionLabel={t("message.unstar")}
              actionId={"unstar-" + m().id}
              onAction={() => void unstar(m())}
            />
          )}
        </Each>

        <If when={!loading() && list().length === 0 && !error()}>
          <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
            {t("room.noStarred")}
          </Text>
        </If>

        <If when={loading()}>
          <Text style={{ fontSize: 12, color: c().muted, padding: 8 }}>
            {t("room.loading")}
          </Text>
        </If>
      </Scroll>
    </PanelShell>
  );
}

export function ServerSearchPanel(p: {
  w: Workspace;
  room: Room;
  initialQuery: string;
  close: () => void;
  onJump: (message: Message) => void;
}) {
  const query = signal(p.initialQuery);
  const showFilters = signal(false);
  const author = signal("");
  const date = signal("");
  const filename = signal("");
  const kinds = ["link", "pinned", "starred"] as const;
  const kind = signal<(typeof kinds)[number] | null>(null);
  const filteredQuery = computed(() => {
    const terms = [query().trim()];
    const username = author().trim().replace(/^@/, "");
    if (username) {
      terms.push("from:" + username);
    }

    if (date()) {
      terms.push("on:" + date().split("-").reverse().join("/"));
    }

    const file = filename().trim();
    if (file) {
      terms.push('file-title:"' + file + '"');
    }

    if (kind() === "link") {
      terms.push("has:link");
    }

    if (kind() === "pinned") {
      terms.push("is:pinned");
    }

    if (kind() === "starred") {
      terms.push("has:star");
    }

    return terms.join(" ").trim();
  });

  const invalidFilter = computed(
    () =>
      !validDates(date(), "") ||
      (!!author().trim() && !/^@?[a-z0-9._-]+$/i.test(author().trim())) ||
      /["\r\n]/.test(filename()),
  );

  const filterStyle = () => ({
    flex: 1,
    minWidth: 0,
    height: 32,
    fontSize: 13,
    borderWidth: 1,
    borderColor: c().line,
    borderRadius: 7,
    paddingHorizontal: 8,
    color: c().ink,
    placeholderColor: c().muted,
    backgroundColor: c().paper,
  });

  const results = signal<Message[]>([]);
  let deletions: MessageDeletion[] = [];

  function applyRemoval(list: Message[], deletion: MessageDeletion) {
    return list.flatMap((message) => {
      if (!deletion.matches(message)) {
        return [message];
      }

      if (!deletion.filesOnly || filename().trim() || !message.text.trim()) {
        return [];
      }

      return [withoutAttachments(message)];
    });
  }

  effect(() => {
    const deletion = p.w.lastDeletion();
    if (!deletion) {
      return;
    }

    deletions.push(deletion);
    if (deletions.length > 128) {
      deletions.shift();
    }

    untracked(() => results.update((list) => applyRemoval(list, deletion)));
  });

  const loading = signal(false);
  const hasMore = signal(false);
  const searched = signal(false);
  const error = signal<Notice | null>(null);
  const provider = signal<MessageSearchProvider | null>(null);
  const global = signal(false);
  const useGlobal = () => !!provider()?.global && global() && !p.w.cachedOffline();
  const rooms = computed(
    () =>
      new Map(
        p.w.status() === "expired"
          ? []
          : p.w
              .rooms()
              .filter((room) => !room.encrypted && (useGlobal() || room.id === p.room.id))
              .map((room) => [room.id, room]),
      ),
  );

  const hits = computed(() => results().filter((message) => rooms().has(message.rid)));
  const panelId = "server-search-panel";
  const title = () => (p.w.cachedOffline() ? "composeTools.offline" : "room.find");
  const unavailable = () => !rooms().has(p.room.id);
  let offset = 0;
  let debounce: number | undefined;
  let request: AbortController | undefined;
  let resultList: ListRef | undefined;
  let discovery: Promise<void> | undefined;
  let alive = true;

  effect(() => {
    const connection = p.w.messageSearch;
    const controller = new AbortController();
    provider.set(null);
    global.set(false);
    discovery = connection
      ?.messageSearchProvider(controller.signal)
      .then((settings) => {
        if (!controller.signal.aborted) {
          provider.set(settings);
        }
      })
      .catch(() => {
        // Older deployments may only expose the room-scoped REST endpoint.
      });
    cleanup(() => controller.abort());
  });

  function invalidate() {
    clearTimeout(debounce);
    request?.abort();
    request = undefined;
    offset = 0;
    deletions = [];
    loading.set(false);
    results.set([]);
    error.set(null);
    hasMore.set(false);
    searched.set(false);
  }

  effect(() => {
    const text = filteredQuery();
    const invalid = invalidFilter();
    const offline = p.w.cachedOffline();
    const all = global();
    const expired = p.w.status() === "expired";
    untracked(() => {
      invalidate();
      if (text && !invalid && !expired && (!all || !offline)) {
        debounce = setTimeout(() => void run(true), 300);
      }
    });
  });

  cleanup(() => {
    alive = false;
    clearTimeout(debounce);
    request?.abort();
  });

  async function run(reset: boolean) {
    clearTimeout(debounce);
    const q = filteredQuery();
    if (!alive || !q || invalidFilter() || unavailable() || loading()) {
      return;
    }

    if (reset) {
      invalidate();
      resultList?.scrollToOffset({ offset: 0, animated: false });
    }

    const controller = new AbortController();
    request = controller;
    const signal = controller.signal;
    const rid = p.room.id;
    const local = p.w.cachedOffline();
    const current = () =>
      alive && !signal.aborted && local === p.w.cachedOffline() && !unavailable();
    loading.set(true);
    error.set(null);

    try {
      if (discovery) {
        await discovery;
      }

      if (!current()) {
        return;
      }

      const settings = provider();
      const all = useGlobal();
      const limit = offset + (settings?.pageSize ?? 25);
      const connection = p.w.messageSearch;
      if ((all || settings) && !connection) {
        throw new RequestError(0, "error.network");
      }
      // DDP takes a growing limit. REST and the offline archive take a page offset.
      const page = local
        ? await p.w.searchOffline(rid, {
            query: query().trim(),
            author: author().trim(),
            date: date(),
            kind: kind(),
            filename: filename().trim(),
            offset,
          })
        : settings && connection
          ? await connection.searchMessages(rid, q, limit, all, signal)
          : await p.w.client.searchMessages(rid, q, offset, 25, signal);
      if (!current() || all !== useGlobal() || settings !== provider()) {
        return;
      }

      const merged = new Map((settings ? [] : hits()).map((m) => [m.id, m]));

      for (const message of page.messages) {
        if (
          message.id &&
          rooms().has(message.rid) &&
          message.systemType !== "rm" &&
          message.placeholder !== "message.encrypted"
        ) {
          merged.set(message.id, message);
        }
      }

      const next = settings ? page.messages.length : offset + page.messages.length;
      hasMore.set(
        page.hasMore &&
          next > offset &&
          (settings !== null || !offset || merged.size > hits().length),
      );

      offset = next;
      results.set(deletions.reduce(applyRemoval, [...merged.values()]));
      searched.set(true);
    } catch (e) {
      if (!current()) {
        return;
      }

      if (e instanceof RequestError && (e.key === "error.forbidden" || e.status === 404)) {
        results.set([]);
        hasMore.set(false);
      }

      error.set(reason(e));
    } finally {
      if (request === controller && alive) {
        request = undefined;
        loading.set(false);
      }
    }
  }

  return (
    <PanelShell testID={panelId} title={t(title())} close={p.close}>
      <View
        style={{
          padding: 10,
          flexDirection: "row",
          gap: 6,
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Input
          testID="server-search-input"
          value={query()}
          onChange={(e) => query.set(e.value)}
          onSubmit={() => void run(true)}
          autoFocus
          placeholder={t(title())}
          accessibilityLabel={t(title())}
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
            backgroundColor: c().paper,
          }}
        />

        <Tool
          id={panelId + "-filters"}
          label={t("room.filters")}
          icon="sort"
          active={showFilters() || filteredQuery() !== query().trim()}
          action={() => showFilters.update((value) => !value)}
        />

        <Action
          id="server-search-go"
          primary
          label={t("room.searchAction")}
          disabled={!filteredQuery() || invalidFilter() || loading() || unavailable()}
          action={() => void run(true)}
        />
      </View>

      <If when={provider()?.global && !p.w.cachedOffline()}>
        <Switch
          testID="global-search"
          checked={useGlobal()}
          onChange={({ checked }) => global.set(checked)}
          accessibilityLabel={t("room.globalSearch")}
          style={{
            flexDirection: "row-reverse",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 12,
            height: 42,
            cursor: "pointer",
            borderBottomWidth: 1,
            borderBottomColor: c().border,
          }}
          trackStyle={{
            width: 34,
            height: 20,
            borderRadius: 10,
            padding: 3,
            backgroundColor: useGlobal() ? c().solid : c().line,
          }}
          thumbStyle={{
            width: 14,
            height: 14,
            borderRadius: 7,
            backgroundColor: "#fff",
            translate: [useGlobal() ? 14 : 0, 0],
          }}
        >
          <Text style={{ fontSize: 14, color: c().ink }}>{t("room.globalSearch")}</Text>
        </Switch>
      </If>

      <If when={showFilters()}>
        <View
          style={{ padding: 10, gap: 8, borderBottomColor: c().border, borderBottomWidth: 1 }}
        >
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Input
              testID={panelId + "-author"}
              value={author()}
              placeholder={t("room.searchAuthor")}
              accessibilityLabel={t("room.searchAuthor")}
              style={filterStyle()}
              onChange={(e) => author.set(e.value)}
              onSubmit={() => void run(true)}
            />

            <Input
              testID={panelId + "-filename"}
              value={filename()}
              placeholder={t("composer.fileName")}
              accessibilityLabel={t("composer.fileName")}
              style={filterStyle()}
              onChange={(e) => filename.set(e.value)}
              onSubmit={() => void run(true)}
            />
          </View>

          <DateField
            id={panelId + "-date"}
            label={t("room.searchDate")}
            value={date}
            placeholder="YYYY-MM-DD"
            disabled={false}
          />

          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            <Each of={kinds}>
              {(value) => (
                <Action
                  id={panelId + "-" + value()}
                  primary={kind() === value()}
                  label={
                    value() === "link"
                      ? t("format.link")
                      : value() === "starred"
                        ? t("message.starred")
                        : t("message.pinned")
                  }
                  action={() => kind.set(kind() === value() ? null : value())}
                />
              )}
            </Each>

            <Action
              id={panelId + "-reset"}
              label={t("room.clearFilters")}
              action={() => {
                author.set("");
                date.set("");
                filename.set("");
                kind.set(null);
              }}
            />
          </View>

          <If when={invalidFilter()}>
            <Text style={{ color: c().accent, fontSize: 12 }}>{t("room.invalidFilter")}</Text>
          </If>
        </View>
      </If>

      <List
        testID={panelId + "-results"}
        each={hits()}
        keyExtractor={(m) => m.id}
        estimatedItemSize={116}
        style={{ flex: 1 }}
        contentStyle={{ padding: 10, gap: 8 }}
        maintainVisibleContentPosition={{}}
        ref={(ref) => {
          resultList = ref;
        }}
        footer={
          <View style={{ gap: 6 }}>
            <If when={error()}>
              <Text style={{ fontSize: 13, color: c().accent }}>{noticeText(error())}</Text>
            </If>

            <If when={searched() && !loading() && hits().length === 0 && !error()}>
              <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
                {t("room.noMatches")}
              </Text>
            </If>

            <If when={hasMore() && !loading()}>
              <Action
                id="server-search-more"
                label={t("room.loadMore")}
                disabled={unavailable()}
                action={() => void run(false)}
              />
            </If>

            <If when={loading()}>
              <Text style={{ fontSize: 12, color: c().muted, padding: 8 }}>
                {t("export.searching")}
              </Text>
            </If>
          </View>
        }
      >
        {(m) => (
          <MessageCard
            w={p.w}
            message={m()}
            roomName={useGlobal() ? rooms().get(m().rid)?.name : undefined}
            testIDPrefix="search-hit"
            onJump={(m) => {
              if (rooms().has(m.rid)) {
                p.onJump(m);
              }
            }}
          />
        )}
      </List>
    </PanelShell>
  );
}
