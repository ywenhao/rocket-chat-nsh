import {
  batch,
  computed,
  effect,
  type ListRef,
  type InputRef,
  type Signal,
  keymap,
  cleanup,
  createMotion,
  List,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import { Dialog, Input, Popover } from "nsh/base";
import { activityText } from "./activity";
import { ChatOverlays } from "./ChatOverlays";
import { panelWidth, useExportSelection } from "./ExportPanel";
import { selectable } from "./export";
import { maxAttachmentBytes } from "./images";
import type { RoomTool } from "./RoomPanels";
import { t } from "nsh/i18n";
import { focusedWindow } from "nsh/desktop";
import {
  bannerMotion,
  colorTransition,
  dialogBackdrop,
  playPop,
  pressTransition,
  TypingDots,
} from "./motion";
import { roomIcon } from "./Navigation";
import { useDismiss } from "./overlay";
import { palette as c } from "./theme";
import { Action, Avatar, Icon, PresenceDot, Tip, Tool, useMainPopup, type Glyph } from "./ui";
import { reason, type Message, type Room } from "./protocol";
import type { Workspace } from "./workspace";
import { Composer, readLocalFileUri } from "./ChatComposer";
import {
  InlineLinkText,
  Row,
  authorLabel,
  formatDateDivider,
  messageText,
} from "./ChatMessageRow";

const roomHeaderHeight = 47;

export function Chat(p: {
  w: Workspace;
  current: () => Workspace | null;
  room: Room;
  tool: Signal<RoomTool>;
  hide: () => void;
  blocked: boolean;
  canAutoRead: boolean;
  searchHit: Pick<Message, "rid" | "id" | "tmid"> | null;
  openSearchHit: (message: Message) => void;
  consumeSearchHit: () => void;
}) {
  const owner = p.w;
  const info = signal(false);
  const external = signal<"apps" | "support" | null>(null);
  const headerWidth = signal(0);
  const leaving = signal(false);
  const archiving = signal(false);
  const showAnnouncement = signal(false);
  const awayFromBottom = signal(false);
  const newBelowCount = signal(0);
  let lastMessageId = "";
  const search = signal(false);
  let searchSeed = "";
  let findInput: InputRef | undefined;
  let composerFocus: (() => void) | undefined;
  let threadFocus: (() => void) | undefined;
  let findAnchor: { id: string; offset: number } | undefined;
  let findSequence = 0;
  let previouslyBlocked = false;

  function refocusChat() {
    queueMicrotask(() => {
      if (!alive || p.blocked || p.tool() === "search") {
        return;
      }

      if (search()) {
        findInput?.focus();
      } else if (threading() && threadFocus) {
        threadFocus();
      } else {
        composerFocus?.();
      }
    });
  }

  effect(() => {
    const blocked = p.blocked;
    if (previouslyBlocked && !blocked) {
      refocusChat();
    }

    previouslyBlocked = blocked;
  });

  const query = signal("");
  const visibleMessages = signal<Set<string>>(new Set());
  const firstUnreadId = computed(() => p.w.firstUnreadId());
  const autoReadPending = signal(false);
  const deletion = signal<Message | null>(null);
  const forwarding = signal<Message | null>(null);
  const reporting = signal<Message | null>(null);
  const receiptsFor = signal<Message | null>(null);
  const showE2E = signal(false);
  const selectedUser = signal<string | null>(null);
  const dragging = signal(false);
  const highlighted = signal<string | null>(null);
  const quoteMissing = signal(false);
  const focusedReply = signal<string | null>(null);
  const findCursor = signal(0);
  const jumpDateText = signal("");
  let timeline: ListRef | undefined;
  const savedPosition = p.w.readingPosition(p.room.id);
  const restoreStage = signal<"waiting" | "positioning" | "done">(
    savedPosition ? "waiting" : "done",
  );

  let restoreTarget: { id: string; offset: number } | undefined;
  let fetchingAnchor = false;
  let scrollDistance: number | undefined;
  let readingRequest = 0;
  let jumpRequest = 0;
  let highlightTimer: number | undefined;
  let quoteTimer: number | undefined;
  let replyTimer: number | undefined;
  let alive = true;

  useDismiss(
    () => showAnnouncement(),
    () => showAnnouncement.set(false),
    20,
  );

  useDismiss(
    () => !!deletion(),
    () => deletion.set(null),
    10,
  );

  useDismiss(
    () => info(),
    () => info.set(false),
    10,
  );

  useDismiss(() => search(), closeSearch, 10);
  const selection = useExportSelection(p.w);
  const exporting = () => p.tool() === "export" && p.w.exportAccess().allowed;
  const threading = () => p.tool() === "threads";
  const isTeam = () => p.room.section === "teams";
  const teamInfoOpen = () => isTeam() && p.tool() === "teamInfo";
  const rightPanelOpen = () =>
    exporting() ||
    threading() ||
    p.tool() === "members" ||
    p.tool() === "pinned" ||
    p.tool() === "starred" ||
    p.tool() === "search" ||
    p.tool() === "files" ||
    p.tool() === "mentions" ||
    p.tool() === "discussions" ||
    p.tool() === "calendar" ||
    p.tool() === "videoconf" ||
    p.tool() === "settings" ||
    teamInfoOpen() ||
    p.tool() === "teamChannels";
  const selecting = () => exporting() && selection.method() !== "file";
  const closeExport = () => {
    p.tool.set(null);
    selection.reset();
  };

  const closeThreads = () => {
    p.w.closeThread();
    if (p.tool() === "threads") {
      p.tool.set(null);
    }
  };

  const openPanel = (next: RoomTool) => {
    deletion.set(null);
    info.set(false);
    if (next !== "threads") {
      p.w.closeThread();
    }

    p.tool.set(p.tool() === next ? null : next);
  };

  const toggleInfo = () => {
    if (isTeam()) {
      openPanel("teamInfo");
    } else {
      info.update((open) => !open);
    }
  };

  const openThreadsList = () => {
    deletion.set(null);
    info.set(false);
    p.w.closeThread();
    focusedReply.set(null);
    p.tool.set("threads");
    void p.w.loadThreadsList();
  };

  const openMessageThread = (message: Message, replyId?: string) => {
    deletion.set(null);
    info.set(false);
    focusedReply.set(replyId ?? null);
    p.tool.set("threads");
    return p.w.openThread(message, replyId);
  };

  effect(() => {
    if (p.tool() === "export" && !p.w.exportAccess().allowed) {
      closeExport();
    }
  });

  effect(() => {
    const message = receiptsFor();
    if (message && !p.w.canViewReadReceipts(message)) {
      receiptsFor.set(null);
    }
  });

  effect(() => {
    if (p.current() === owner && p.tool() !== "threads" && owner.activeThread()) {
      owner.closeThread();
    }
  });

  cleanup(() => {
    alive = false;
    clearTimeout(highlightTimer);
    clearTimeout(quoteTimer);
    clearTimeout(replyTimer);

    if (p.current() === owner) {
      owner.closeThread();
      p.tool.set(null);
    }
  });

  const messageLowerCache = new WeakMap<Message, string>();

  function lowerMessageText(m: Message): string {
    const cached = messageLowerCache.get(m);
    if (cached !== undefined) {
      return cached;
    }

    const lower = messageText(m).toLowerCase();
    messageLowerCache.set(m, lower);
    return lower;
  }

  const filtered = computed(() => {
    const q = query().trim().toLowerCase();
    return q
      ? p.w
          .items()
          .filter(
            (m) =>
              lowerMessageText(m).includes(q) || authorLabel(m, p.w).toLowerCase().includes(q),
          )
      : p.w.items();
  });

  const preparingPosition = () =>
    restoreStage() === "waiting" &&
    !p.w.cachedOffline() &&
    !p.w.error() &&
    (!p.room.encrypted || p.w.roomKeyReady());

  function preparePosition(id: string | undefined) {
    if (!alive || restoreStage() !== "waiting" || !savedPosition) {
      return;
    }

    if (id) {
      const currentList = preparingPosition() ? undefined : timeline;
      restoreTarget = { id, offset: id === savedPosition.messageId ? savedPosition.offset : 0 };
      restoreStage.set("positioning");
      if (currentList) {
        restorePosition(currentList);
      }
    } else {
      restoreStage.set("done");
    }
  }

  function restorePosition(ref: ListRef) {
    if (!restoreTarget) {
      return;
    }

    const { id, offset } = restoreTarget;
    restoreTarget = undefined;
    const index = filtered().findIndex((m) => m.id === id);
    if (index >= 0) {
      ref.scrollToIndex({ index, viewOffset: -offset, animated: false });
    }

    void ref
      .measureScrollPosition()
      .catch(() => null)
      .then(() => {
        if (alive && restoreStage() === "positioning") {
          restoreStage.set("done");
        }
      });
  }

  effect(() => {
    if (!savedPosition || restoreStage() !== "waiting" || p.searchHit?.rid === p.room.id) {
      return;
    }

    if (p.room.encrypted && !p.w.roomKeyReady()) {
      return;
    }

    if (p.w.cachedOffline()) {
      if (!p.w.historyReady() || p.w.loading()) {
        return;
      }

      preparePosition(
        p.w.items().some((m) => m.id === savedPosition.messageId)
          ? savedPosition.messageId
          : undefined,
      );

      return;
    }

    if (!p.w.historyReady() || p.w.loading() || fetchingAnchor) {
      return;
    }

    if (p.w.items().some((m) => m.id === savedPosition.messageId)) {
      preparePosition(savedPosition.messageId);
    } else {
      fetchingAnchor = true;
      void p.w
        .findReadingAnchor(savedPosition)
        .then(preparePosition)
        .catch(() => preparePosition(undefined));
    }
  });

  let scrollPositionTimer: number | undefined;

  cleanup(() => {
    clearTimeout(scrollPositionTimer);
  });

  function scheduleCaptureReadingPosition() {
    clearTimeout(scrollPositionTimer);
    scrollPositionTimer = setTimeout(() => {
      scrollPositionTimer = undefined;
      captureReadingPosition();
    }, 250);
  }

  function flushCaptureReadingPosition() {
    clearTimeout(scrollPositionTimer);
    scrollPositionTimer = undefined;
    captureReadingPosition();
  }

  function captureReadingPosition() {
    if (
      !timeline ||
      restoreStage() !== "done" ||
      query().trim() ||
      scrollDistance === undefined
    ) {
      return;
    }

    const request = ++readingRequest;

    if (scrollDistance <= 2) {
      p.w.rememberReadingPosition(p.room.id, null);
      return;
    }

    const ref = timeline;
    const messages = filtered();
    void ref
      .measureScrollPosition()
      .then((position) => {
        if (
          !alive ||
          request !== readingRequest ||
          timeline !== ref ||
          messages !== filtered() ||
          !position
        ) {
          return;
        }

        const anchor = messages[position.index];

        if (anchor && Number.isFinite(position.offset)) {
          p.w.rememberReadingPosition(p.room.id, {
            messageId: anchor.id,
            time: anchor.time,
            offset: Math.round(position.offset * 100) / 100,
          });
        }
      })
      .catch(() => {});
  }

  effect(() => {
    if (
      autoReadPending() ||
      !p.canAutoRead ||
      p.blocked ||
      restoreStage() !== "done" ||
      p.w.historicalJump() ||
      query().trim()
    ) {
      return;
    }

    const first = firstUnreadId() ?? p.w.items().at(-1)?.id;
    if (!first || !visibleMessages().has(first)) {
      return;
    }

    const read = p.w.markRead();
    if (!read) {
      return;
    }
    // Re-evaluate the current viewport if more unread messages arrived during this request.
    autoReadPending.set(true);
    void read.finally(() => {
      if (alive) {
        autoReadPending.set(false);
      }
    });
  });

  effect(() => {
    const messages = p.w.items();
    const previous = lastMessageId;
    lastMessageId = messages.at(-1)?.id ?? "";
    if (!awayFromBottom() || !previous || previous === lastMessageId || query().trim()) {
      return;
    }

    const index = messages.findIndex((m) => m.id === previous);
    if (index >= 0) {
      newBelowCount.update((n) => n + messages.length - index - 1);
    }
  });

  function jumpTo(id: string) {
    const request = ++jumpRequest;
    const scrollAndHighlight = () => {
      if (query().trim() && !filtered().some((m) => m.id === id)) {
        query.set("");
      }

      queueMicrotask(() => {
        if (!alive || request !== jumpRequest) {
          return;
        }

        const index = filtered().findIndex((m) => m.id === id);
        if (index >= 0) {
          timeline?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
        }
      });

      quoteMissing.set(false);
      highlighted.set(id);
      clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => highlighted.set(null), 2500);
    };

    const loaded = p.w.items().some((m) => m.id === id);
    const context = p.w.loadMessageContext(id);

    if (loaded) {
      scrollAndHighlight();
      return;
    }

    void context.then((found) => {
      if (!alive || request !== jumpRequest) {
        return;
      }

      if (found) {
        scrollAndHighlight();
      } else {
        showMissingMessage();
      }
    });
  }

  function showMissingMessage() {
    quoteMissing.set(true);
    clearTimeout(quoteTimer);
    quoteTimer = setTimeout(() => quoteMissing.set(false), 3000);
  }

  async function jumpToSearchHit(hit: Pick<Message, "id" | "tmid">) {
    if (!hit.tmid) {
      jumpTo(hit.id);
      return;
    }

    const request = ++jumpRequest;
    const found = await p.w.loadMessageContext(hit.tmid);
    if (!alive || request !== jumpRequest) {
      return;
    }

    const root = found ? p.w.items().find((m) => m.id === hit.tmid) : undefined;

    if (!root) {
      showMissingMessage();
      return;
    }

    await openMessageThread(root, hit.id);

    if (
      !alive ||
      request !== jumpRequest ||
      p.w.activeThread()?.id !== root.id ||
      focusedReply() !== hit.id
    ) {
      return;
    }

    if (!p.w.threadItems().some((m) => m.id === hit.id)) {
      showMissingMessage();
    }

    clearTimeout(replyTimer);
    replyTimer = setTimeout(() => focusedReply.set(null), 2500);
  }

  effect(() => {
    const hit = p.searchHit;

    if (
      !hit ||
      hit.rid !== p.room.id ||
      p.w.loading() ||
      (!p.w.historyReady() && !p.w.error())
    ) {
      return;
    }

    untracked(() => {
      restoreTarget = undefined;
      restoreStage.set("done");
      p.consumeSearchHit();
      void jumpToSearchHit(hit);
    });
  });

  function closeSearch() {
    const anchor = findAnchor;
    ++findSequence;
    findAnchor = undefined;
    const filteredBefore = !!query().trim();

    if (anchor && filteredBefore && p.w.items().some((m) => m.id === anchor.id)) {
      restoreStage.set("positioning");
      restoreTarget = anchor;
    }

    query.set("");
    search.set(false);
    queueMicrotask(() => {
      if (alive && !search() && timeline && restoreTarget) {
        restorePosition(timeline);
      }
    });

    refocusChat();
  }

  function toggleSearch() {
    const win = focusedWindow();
    if (p.blocked || (win && !win.main)) {
      return;
    }

    if (p.tool() === "search") {
      p.tool.set(null);
    }

    if (search()) {
      closeSearch();
      return;
    }

    const list = timeline;
    const items = p.w.items();
    const request = ++findSequence;

    if (list && restoreStage() === "done") {
      void list
        .measureScrollPosition()
        .then((pos) => {
          if (!pos || !alive || request !== findSequence || !search()) {
            return;
          }

          const first = items[pos.index];
          if (first) {
            findAnchor = { id: first.id, offset: pos.offset };
          }
        })
        .catch(() => {});
    }

    query.set("");
    search.set(true);
  }

  function openMessageSearch() {
    if (p.room.encrypted || exporting()) {
      toggleSearch();
      return;
    }

    searchSeed = query().trim();
    if (search()) {
      closeSearch();
    }

    openPanel("search");
  }

  async function handleFileDrop(e: {
    uris: string[];
    mimeTypes: string[];
    files: {
      file: File | null;
      name: string;
      type: string;
      size: number;
      status: "read" | "tooLarge";
    }[];
  }) {
    dragging.set(false);
    if (!alive || !p.w.canPost() || p.w.sending() || p.w.editing() || !p.w.uploadsEnabled()) {
      return;
    }

    if (e.files.length) {
      let tooLarge = false;

      for (const dropped of e.files) {
        if (dropped.status === "tooLarge" || dropped.size > maxAttachmentBytes) {
          tooLarge = true;
        } else if (dropped.file) {
          p.w.stageFile(dropped.file);
        }
      }

      if (tooLarge) {
        p.w.error.set({ key: "error.tooLarge" });
      }

      return;
    }

    if (!e.uris.length) {
      return;
    }

    let tooLarge = false;
    let readFailed = false;

    for (let i = 0; i < e.uris.length; i++) {
      try {
        const file = await readLocalFileUri(e.uris[i], e.mimeTypes[i]);
        if (!alive || p.w.selected() !== p.room.id || p.w.sending() || p.w.editing()) {
          return;
        }

        if (file === "tooLarge") {
          tooLarge = true;
        } else if (file) {
          p.w.stageFile(file);
        } else {
          readFailed = true;
        }
      } catch {
        readFailed = true;
      }
    }

    if (!alive) {
      return;
    }

    if (tooLarge) {
      p.w.error.set({ key: "error.tooLarge" });
    } else if (readFailed) {
      p.w.error.set({ key: "error.fileRead" });
    }
  }

  interface HeaderToolboxItem {
    id: string;
    label: string;
    icon: Glyph;
    group: string;
    active: boolean;
    action: () => void;
  }

  const openExport = () => {
    deletion.set(null);
    info.set(false);
    p.w.activity.stopTyping();
    selection.reset();
    p.tool.set("export");
  };

  const headerActions = computed(() => {
    const room = p.w.roomAccessContext() ?? p.room;
    const isDirect = room.section === "direct";
    const isSingleDm = isDirect && !!room.username;
    const list: HeaderToolboxItem[] = [
      {
        id: "info",
        label: isSingleDm ? t("room.userInfo") : isTeam() ? t("room.teamInfo") : t("room.info"),
        icon: isSingleDm ? "user" : "info",
        group: "info",
        active: isTeam() ? teamInfoOpen() : info(),
        action: toggleInfo,
      },
    ];

    if (!room.encrypted) {
      list.push({
        id: "room-threads",
        label: t("thread.list"),
        icon: "thread",
        group: "chat",
        active: threading(),
        action: () => (threading() ? closeThreads() : openThreadsList()),
      });
    }

    if (room.teamMain && room.teamId) {
      list.push({
        id: "room-team-channels",
        label: t("extra.teamChannels"),
        icon: "hash",
        group: "team",
        active: p.tool() === "teamChannels",
        action: () => openPanel("teamChannels"),
      });
    }

    if (!room.encrypted) {
      list.push({
        id: "room-discussions",
        label: t("discussions.title"),
        icon: "discussion",
        group: "chat",
        active: p.tool() === "discussions",
        action: () => openPanel("discussions"),
      });
    }

    list.push({
      id: "find",
      label: t("room.find"),
      icon: "search",
      group: "search",
      active: search() || p.tool() === "search",
      action: openMessageSearch,
    });

    if (!room.encrypted && !isDirect) {
      list.push({
        id: "room-mentions",
        label: t("mentions.title"),
        icon: "at",
        group: "chat",
        active: p.tool() === "mentions",
        action: () => openPanel("mentions"),
      });
    }

    if (!isSingleDm) {
      list.push({
        id: "room-members",
        label: room.teamMain ? t("room.teamMembers") : t("room.members"),
        icon: "users",
        group: "members",
        active: p.tool() === "members",
        action: () => openPanel("members"),
      });
    }

    list.push({
      id: "room-files",
      label: t("files.title"),
      icon: "clip",
      group: "attachments",
      active: p.tool() === "files",
      action: () => openPanel("files"),
    });

    if (!room.encrypted) {
      list.push(
        {
          id: "room-pinned",
          label: t("room.pinnedList"),
          icon: "pin",
          group: "attachments",
          active: p.tool() === "pinned",
          action: () => openPanel("pinned"),
        },

        {
          id: "room-starred",
          label: t("room.starredList"),
          icon: "star",
          group: "attachments",
          active: p.tool() === "starred",
          action: () => openPanel("starred"),
        },
      );
    }

    list.push({
      id: "room-calendar",
      label: t("calendar.title"),
      icon: "calendar",
      group: "preferences",
      active: p.tool() === "calendar",
      action: () => openPanel("calendar"),
    });

    list.push({
      id: "room-settings",
      label: t("room.notificationPrefs"),
      icon: "bell",
      group: "preferences",
      active: p.tool() === "settings",
      action: () => openPanel("settings"),
    });

    if (p.w.exportAccess().allowed) {
      list.push({
        id: "export-messages",
        label: t("export.title"),
        icon: "mail",
        group: "preferences",
        active: p.tool() === "export",
        action: openExport,
      });
    }

    if (p.w.canPrune(room)) {
      list.push({
        id: "room-prune-action",
        label: t("room.pruneMessages"),
        icon: "eraser",
        group: "preferences",
        active: false,
        action: () => openPanel("settings"),
      });
    }

    if (!room.encrypted && !p.w.cachedOffline()) {
      if (p.w.apps.links().length) {
        list.push({
          id: "workspace-tools",
          label: t("integrated.component"),
          icon: "link",
          group: "apps",
          active: false,
          action: () => external.set("apps"),
        });
      }

      if (room.livechat && p.w.isLivechatAgent() && p.w.apps.support()) {
        list.push({
          id: "customer-tool",
          label: t("integrated.support"),
          icon: "link",
          group: "apps",
          active: false,
          action: () => external.set("support"),
        });
      }

      for (const a of p.w.apps.available("roomAction", room)) {
        list.push({
          id: "room-app-" + a.appId + "/" + a.actionId,
          label: a.labelI18n,
          icon: "more",
          group: "apps",
          active: false,
          action: () => void p.w.apps.start(a, room.id),
        });
      }
    }

    return list;
  });

  const headerVisibleCount = computed(() => {
    // Leave space for the name, video call, and More. Extra actions use the existing menu.
    const width = headerWidth();
    return width ? Math.max(0, Math.min(6, Math.floor((width - 245) / 34))) : 6;
  });

  const visibleHeaderActions = computed(() => {
    const actions = headerActions();
    const visible = actions.slice(0, headerVisibleCount());
    const find = actions.find((item) => item.id === "find");
    // Keep search reachable while a drawer takes up part of a narrow chat.
    if (visible.length >= 2 && find && !visible.includes(find)) {
      visible[visible.length - 1] = find;
    }

    return visible;
  });

  useMainPopup(
    () => p.tool() === "more",
    () => {
      if (p.tool() === "more") {
        p.tool.set(null);
      }
    },
  );

  useDismiss(
    () => p.tool() === "more",
    () => {
      if (p.tool() === "more") {
        p.tool.set(null);
      }
    },

    18,
  );

  const favMotion = createMotion();
  const overflowHeaderSections = computed(() => {
    const rest = headerActions().filter((item) => !visibleHeaderActions().includes(item));
    const sections: HeaderToolboxItem[][] = [];
    const byGroup = new Map<string, HeaderToolboxItem[]>();

    for (const item of rest) {
      let bucket = byGroup.get(item.group);

      if (!bucket) {
        bucket = [];
        byGroup.set(item.group, bucket);
        sections.push(bucket);
      }

      bucket.push(item);
    }

    return sections;
  });

  cleanup(keymap.bind("mod+f", toggleSearch, { when: "always", overFocused: true }));

  return (
    <View
      testID="chat-drop-zone"
      onFileDragEnter={() => {
        if (p.w.canPost() && !p.w.editing() && p.w.uploadsEnabled()) {
          dragging.set(true);
        }
      }}
      onFileDragLeave={() => dragging.set(false)}
      onFileDrop={(e) => void handleFileDrop(e)}
      style={{
        flex: 1,
        minWidth: 0,
        backgroundColor: c().paper,
        paddingRight: rightPanelOpen() ? panelWidth() : 0,
      }}
    >
      <View
        testID="room-header"
        onLayout={({ bounds }) => headerWidth.set(bounds.size.width)}
        style={{
          height: roomHeaderHeight,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 10,
          paddingVertical: 4,
          marginRight: teamInfoOpen() ? -panelWidth() : 0,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          <View style={favMotion.style}>
            <Tool
              id="favorite"
              label={p.room.favorite ? t("room.unfavorite") : t("room.favorite")}
              icon="star"
              filled={p.room.favorite}
              color={p.room.favorite ? "#e2951a" : c().text}
              action={() => {
                if (!p.room.favorite) {
                  playPop(favMotion);
                }

                void p.w.favorite();
              }}
            />
          </View>

          {(() => {
            const isSingleDm = p.room.section === "direct" && !!p.room.username;
            const peer = computed(() => (isSingleDm ? p.w.peerStatusOf(p.room) : undefined), {
              equals: (a, b) => a?.status === b?.status && a?.statusText === b?.statusText,
            });

            return (
              <>
                <View
                  testID="room-header-identity"
                  role={isSingleDm || isTeam() ? "button" : undefined}
                  accessibilityLabel={p.room.name}
                  tooltip={<Tip text={p.room.name} placement="bottom" maxWidth={420} />}
                  onPress={
                    isSingleDm
                      ? () => selectedUser.set(p.room.username!)
                      : isTeam()
                        ? toggleInfo
                        : undefined
                  }
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    cursor: isSingleDm || isTeam() ? "pointer" : "default",
                    flexShrink: 1,
                    minWidth: 0,
                    maxWidth: !isSingleDm && p.room.topic ? "58%" : "100%",
                  }}
                >
                  <Avatar name={p.room.name} src={p.w.roomAvatarOf(p.room)} size={26} square />

                  <If when={isSingleDm} else={<Icon name={roomIcon(p.room)} color={c().ink} />}>
                    <PresenceDot
                      status={peer()?.status ?? "offline"}
                      label={
                        t(`presence.${peer()?.status ?? "offline"}`) +
                        (peer()?.statusText ? ` · ${peer()?.statusText}` : "")
                      }
                    />
                  </If>

                  <Text
                    testID="room-header-name"
                    style={{
                      fontSize: 16,
                      fontWeight: 700,
                      color: c().ink,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                      flexShrink: 1,
                      minWidth: 0,
                    }}
                  >
                    {p.room.name}
                  </Text>
                </View>

                <If when={p.room.encrypted}>
                  <View tooltip={<Tip text={t("room.encryptedBadge")} placement="bottom" />}>
                    <Icon name="lock" size={14} color={c().muted} />
                  </View>
                </If>

                <If when={p.room.readonly}>
                  <View
                    tooltip={<Tip text={t("room.readonly")} placement="bottom" />}
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: c().panel,
                      borderWidth: 1,
                      borderColor: c().border,
                    }}
                  >
                    <Text style={{ fontSize: 10, fontWeight: 600, color: c().muted }}>
                      {t("room.readonlyShort")}
                    </Text>
                  </View>
                </If>

                <If when={p.room.muted}>
                  <View tooltip={<Tip text={t("room.muted")} placement="bottom" />}>
                    <Icon name="bellOff" size={14} color={c().muted} />
                  </View>
                </If>

                <If when={isSingleDm && peer()?.statusText}>
                  <Text
                    style={{
                      fontSize: 12,
                      color: c().muted,
                      flex: 1,
                      minWidth: 0,
                      marginLeft: 5,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                    tooltip={
                      <Tip text={peer()?.statusText ?? ""} placement="bottom" maxWidth={360} />
                    }
                  >
                    {peer()?.statusText}
                  </Text>
                </If>

                <If when={!isSingleDm && p.room.topic}>
                  <View
                    testID="room-header-topic"
                    tooltip={<Tip text={p.room.topic} placement="bottom" maxWidth={420} />}
                    style={{ flex: 1, minWidth: 0, marginLeft: 7, overflow: "hidden" }}
                  >
                    <InlineLinkText
                      text={p.room.topic}
                      color={c().muted}
                      fontSize={13}
                      singleLine
                      onError={() => p.w.error.set({ key: "error.openLink" })}
                    />
                  </View>
                </If>
              </>
            );
          })()}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <Tool
            label={t("call.title")}
            id="room-videoconf"
            icon="video"
            active={p.tool() === "videoconf"}
            tooltipPlacement="bottom"
            action={() => openPanel("videoconf")}
          />

          <View
            style={{ width: 1, height: 18, backgroundColor: c().line, marginHorizontal: 3 }}
          />

          <Each of={visibleHeaderActions()} key={(item) => item.id}>
            {(item) => (
              <Tool
                label={item().label}
                id={item().id}
                icon={item().icon}
                active={item().active}
                tooltipPlacement="bottom"
                action={item().action}
              />
            )}
          </Each>

          <If when={overflowHeaderSections().length > 0}>
            <Popover
              open={p.tool() === "more"}
              onOpenChange={({ open }) => {
                if (open) {
                  p.tool.set("more");
                } else if (p.tool() === "more") {
                  p.tool.set(null);
                }
              }}
              placement="bottom"
              align="end"
              offset={4}
              popupStyle={{
                backgroundColor: c().paper,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                padding: 4,
                boxShadow: "0 4px 18px #11182724",
              }}
              trigger={
                <View
                  testID="room-more"
                  role="button"
                  accessibilityLabel={t("export.more")}
                  accessibilityState={{ expanded: p.tool() === "more" }}
                  tooltip={<Tip text={t("export.more")} placement="bottom" />}
                  style={{
                    width: 32,
                    height: 32,
                    flexShrink: 0,
                    borderRadius: 7,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    backgroundColor: p.tool() === "more" ? c().tint : "transparent",
                    ...pressTransition(),
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                  activeStyle={{ opacity: 0.78, scale: 0.94 }}
                >
                  <Icon
                    name="moreVertical"
                    fill
                    color={p.tool() === "more" ? c().accent : c().text}
                  />
                </View>
              }
            >
              <View testID="room-more-menu" style={{ minWidth: 186, paddingVertical: 2 }}>
                <Each of={overflowHeaderSections()} key={(section) => section[0]?.group ?? ""}>
                  {(section, sIdx) => (
                    <View>
                      <If when={sIdx() > 0}>
                        <View
                          style={{ height: 1, backgroundColor: c().border, marginVertical: 4 }}
                        />
                      </If>

                      <Each of={section()} key={(item) => item.id}>
                        {(item) => (
                          <View
                            testID={item().id}
                            role="button"
                            accessibilityLabel={item().label}
                            onPress={() => {
                              if (p.tool() === "more") {
                                p.tool.set(null);
                              }

                              item().action();
                            }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 10,
                              height: 34,
                              paddingHorizontal: 10,
                              borderRadius: 6,
                              cursor: "pointer",
                              backgroundColor: item().active ? c().tint : "transparent",
                              ...colorTransition(100),
                            }}
                            hoverStyle={{ backgroundColor: c().hover }}
                          >
                            <Icon
                              name={item().icon}
                              size={16}
                              color={item().active ? c().accent : c().text}
                            />

                            <Text
                              style={{
                                fontSize: 13,
                                color: item().active ? c().accent : c().ink,
                                fontWeight: item().active ? 600 : 400,
                              }}
                            >
                              {item().label}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Popover>
          </If>
        </View>
      </View>

      <If when={p.room.prid}>
        {(parentId) => (
          <View
            testID="discussion-parent-bar"
            style={{
              paddingHorizontal: 14,
              paddingVertical: 6,
              backgroundColor: c().panel,
              borderBottomWidth: 1,
              borderBottomColor: c().border,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Action
              id="discussion-back-parent"
              label={t("discussions.backToParent")}
              action={() => p.w.select(parentId())}
            />
          </View>
        )}
      </If>

      <If when={p.room.announcement}>
        <View
          testID="room-announcement-bar"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            backgroundColor: c().info,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
        >
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <InlineLinkText
              text={p.room.announcement}
              color={c().infoText}
              fontSize={13}
              onError={() => p.w.error.set({ key: "error.openLink" })}
            />
          </View>

          <If when={p.room.announcement.length > 90 || p.room.announcement.includes("\n")}>
            <Action
              id="announcement-expand"
              label={t("preview.expand")}
              action={() => showAnnouncement.set(true)}
            />
          </If>
        </View>
      </If>

      <If when={showAnnouncement()}>
        <Dialog
          open
          animation="none"
          backdropStyle={dialogBackdrop()}
          onOpenChange={({ open }) => {
            if (!open) {
              showAnnouncement.set(false);
            }
          }}
          style={{
            margin: "auto",
            backgroundColor: c().paper,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c().border,
            padding: 18,
            width: 500,
            maxWidth: "92%",
            gap: 12,
          }}
        >
          <View testID="announcement-dialog" style={{ gap: 10 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={{ fontSize: 16, fontWeight: 700, color: c().ink }}>
                {t("extra.roomAnnouncement")}
              </Text>

              <Tool
                label={t("message.cancel")}
                icon="close"
                action={() => showAnnouncement.set(false)}
              />
            </View>

            <Scroll style={{ maxHeight: 320 }}>
              <InlineLinkText
                text={p.room.announcement}
                color={c().text}
                fontSize={14}
                maxLines={0}
                onError={() => p.w.error.set({ key: "error.openLink" })}
              />
            </Scroll>
          </View>
        </Dialog>
      </If>

      <If when={info() && !isTeam()}>
        {() => {
          const m = bannerMotion();
          const isSingleDm = p.room.section === "direct" && !!p.room.username;
          const peer = computed(() => (isSingleDm ? p.w.peerStatusOf(p.room) : undefined), {
            equals: (a, b) => a?.status === b?.status && a?.statusText === b?.statusText,
          });

          return (
            <View
              testID="room-info-panel"
              style={{ padding: 12, gap: 6, backgroundColor: c().panel, ...m.style }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Avatar name={p.room.name} src={p.w.roomAvatarOf(p.room)} size={32} square />

                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <If when={isSingleDm}>
                      <PresenceDot status={peer()?.status ?? "offline"} />
                    </If>

                    <Text style={{ fontWeight: 700, color: c().ink, numberOfLines: 1 }}>
                      {p.room.name + "  ·  " + t(`section.${p.room.section}`)}
                    </Text>
                  </View>

                  <If when={isSingleDm}>
                    <Text style={{ fontSize: 12, color: c().muted }}>
                      {"@" +
                        p.room.username +
                        (peer()?.statusText ? ` · ${peer()?.statusText}` : "")}
                    </Text>
                  </If>
                </View>

                <If when={!leaving()}>
                  <Action
                    id="room-leave"
                    label={t(p.room.section === "direct" ? "rooms.closeDm" : "rooms.leave")}
                    action={() => leaving.set(true)}
                  />
                </If>
              </View>

              <If when={!isSingleDm}>
                <If when={p.room.description}>
                  <Text style={{ fontSize: 13, color: c().text }}>{p.room.description}</Text>
                </If>

                <Text style={{ fontSize: 13, color: c().muted }}>
                  {p.room.topic || t("room.noTopic")}
                </Text>
              </If>

              <Text style={{ fontSize: 12, color: c().muted }}>
                {p.w.client.base} · {t(`status.${p.w.status()}`)}
              </Text>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                <If when={isSingleDm}>
                  <Action
                    id="room-user-card"
                    primary
                    label={t("room.userInfo")}
                    action={() => {
                      info.set(false);
                      selectedUser.set(p.room.username!);
                    }}
                  />
                </If>

                <If when={!isSingleDm && p.w.canEditRoom(p.room)}>
                  <Action
                    id="room-info-edit"
                    label={t("extra.roomEditTitle")}
                    action={() => openPanel("settings")}
                  />

                  <If when={!archiving()}>
                    <Action
                      id="room-archive"
                      label={t("room.archive")}
                      action={() => archiving.set(true)}
                    />
                  </If>
                </If>

                <Action
                  id="room-hide"
                  label={t("rooms.hide")}
                  action={() => {
                    info.set(false);
                    void p.w.hideRoom(p.room);
                  }}
                />
              </View>

              <If when={archiving()}>
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}
                >
                  <Text style={{ flex: 1, fontSize: 13, color: c().text }}>
                    {t("room.confirmArchive", { name: p.room.name })}
                  </Text>

                  <Action label={t("message.cancel")} action={() => archiving.set(false)} />
                  <Action
                    id="confirm-archive"
                    primary
                    label={t("room.archive")}
                    action={() => {
                      archiving.set(false);
                      info.set(false);
                      void p.w.archiveRoom(p.room, true);
                    }}
                  />
                </View>
              </If>

              <If when={leaving()}>
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}
                >
                  <Text style={{ flex: 1, fontSize: 13, color: c().text }}>
                    {t(
                      p.room.section === "direct"
                        ? "rooms.confirmCloseDm"
                        : "rooms.confirmLeave",
                      {
                        name: p.room.name,
                      },
                    )}
                  </Text>

                  <Action label={t("message.cancel")} action={() => leaving.set(false)} />
                  <Action
                    id="confirm-leave"
                    primary
                    label={t(p.room.section === "direct" ? "rooms.closeDm" : "rooms.leave")}
                    action={() => {
                      leaving.set(false);
                      void p.w.leaveRoom(p.room);
                    }}
                  />
                </View>
              </If>
            </View>
          );
        }}
      </If>

      <If when={search()}>
        {() => {
          const m = bannerMotion();

          return (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                paddingHorizontal: 12,
                paddingVertical: 6,
                alignItems: "center",
                backgroundColor: c().panel,
                gap: 6,
                ...m.style,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flexGrow: 1,
                  flexBasis: 210,
                  minWidth: 0,
                }}
              >
                <Icon name="search" size={16} />
                <Input
                  autoFocus
                  ref={(ref) => {
                    findInput = ref;
                  }}
                  testID="find-input"
                  accessibilityLabel={t("room.search")}
                  placeholder={t("room.search")}
                  value={query()}
                  onChange={(e) => {
                    query.set(e.value);
                    findCursor.set(0);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 80,
                    height: 32,
                    fontSize: 14,
                    color: c().text,
                    placeholderColor: c().muted,
                  }}
                />

                <Text style={{ color: c().muted, fontSize: 13 }}>
                  {t(filtered().length === 1 ? "room.match" : "room.matches", {
                    count: filtered().length,
                  })}
                </Text>

                <If when={query().trim() && filtered().length > 1}>
                  <Text testID="find-cursor" style={{ color: c().muted, fontSize: 12 }}>
                    {`${Math.min(findCursor(), filtered().length - 1) + 1}/${filtered().length}`}
                  </Text>

                  <Tool
                    id="find-prev"
                    icon="up"
                    label={t("extra.findPrev")}
                    action={() => {
                      const len = filtered().length;
                      const next = (findCursor() - 1 + len) % len;
                      findCursor.set(next);
                      const target = filtered()[next];
                      if (target) {
                        jumpTo(target.id);
                      }
                    }}
                  />

                  <Tool
                    id="find-next"
                    icon="down"
                    label={t("extra.findNext")}
                    action={() => {
                      const len = filtered().length;
                      const next = (findCursor() + 1) % len;
                      findCursor.set(next);
                      const target = filtered()[next];
                      if (target) {
                        jumpTo(target.id);
                      }
                    }}
                  />
                </If>

                <Tool label={t("room.closeSearch")} icon="close" action={toggleSearch} />
              </View>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flexShrink: 0,
                  flexWrap: "wrap",
                }}
              >
                <Input
                  testID="find-date"
                  accessibilityLabel={t("extra.jumpDate")}
                  placeholder={t("extra.jumpDate")}
                  value={jumpDateText()}
                  onChange={(e) => jumpDateText.set(e.value)}
                  onSubmit={() => {
                    void p.w.jumpToDate(jumpDateText()).then((id) => {
                      if (id && alive) {
                        jumpTo(id);
                      }
                    });
                  }}
                  style={{
                    width: 136,
                    height: 30,
                    fontSize: 12,
                    color: c().text,
                    placeholderColor: c().muted,
                    backgroundColor: c().paper,
                    borderWidth: 1,
                    borderColor: c().border,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                  }}
                />

                <If when={!p.room.encrypted && !exporting()}>
                  <Action
                    id="server-search-open"
                    label={t("room.find")}
                    action={openMessageSearch}
                  />
                </If>
              </View>
            </View>
          );
        }}
      </If>

      <If when={p.w.cachedOffline()}>
        <View
          testID="offline-banner"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 6,
            backgroundColor: c().info,
            alignItems: "center",
          }}
        >
          <Text style={{ fontSize: 12, color: c().infoText }}>{t("room.offlineBanner")}</Text>
        </View>
      </If>

      <If when={p.w.unreadMark()}>
        {(mark) => (
          <View
            testID="unread-banner"
            style={{
              paddingHorizontal: 14,
              paddingVertical: 6,
              backgroundColor: c().tint,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ flex: 1, fontSize: 12, fontWeight: 600, color: c().accent }}>
              {t("room.unreadBanner", { count: mark().count })}
            </Text>

            <If when={firstUnreadId()}>
              {(targetId) => (
                <Action
                  id="jump-unread"
                  label={t("room.jumpUnread")}
                  action={() => {
                    jumpTo(targetId());
                    void p.w.markRoomRead(p.room);
                  }}
                />
              )}
            </If>

            <Action
              id="dismiss-unread"
              label={t("room.markRead")}
              action={() => void p.w.markRoomRead(p.room)}
            />
          </View>
        )}
      </If>

      <If when={quoteMissing()}>
        <View
          testID="quote-missing"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 6,
            backgroundColor: c().tint,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: 12, color: c().accent }}>{t("quote.missing")}</Text>
        </View>
      </If>

      <If when={p.w.historicalJump()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 5,
            backgroundColor: c().panel,
            borderBottomWidth: 1,
            borderBottomColor: c().border,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Action
            id="jump-latest"
            primary
            label={t("extra.jumpLatest")}
            action={() => {
              void p.w.returnToLatest().then(() => {
                if (!alive) {
                  return;
                }

                p.w.rememberReadingPosition(p.room.id, null);
                const last = filtered().length - 1;
                if (last >= 0) {
                  timeline?.scrollToIndex({ index: last, viewPosition: 1, animated: false });
                }
              });
            }}
          />
        </View>
      </If>

      <If
        when={filtered().length > 0 && !preparingPosition()}
        else={
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
            <Icon name={p.room.encrypted ? "lock" : "chat"} color={c().muted} size={36} />
            <Text style={{ color: c().muted, fontSize: 14 }}>
              {p.w.loading() || preparingPosition()
                ? t("room.loading")
                : p.room.encrypted && !p.w.roomKeyReady()
                  ? t(p.w.e2e.state() === "ready" ? "e2e.waitingRoomKey" : "room.encrypted")
                  : query()
                    ? t("room.noMatches")
                    : t("room.noMessages")}
            </Text>

            <If when={p.room.encrypted && !p.w.roomKeyReady()}>
              <If
                when={p.w.e2e.state() === "ready"}
                else={
                  <Action
                    id="e2e-open-dialog"
                    primary
                    label={t(
                      p.w.e2e.state() === "uninitialized" ? "e2e.initialize" : "e2e.unlock",
                    )}
                    action={() => {
                      void p.w.syncE2EState().then((ok) => {
                        if (!alive) {
                          return;
                        }

                        if (ok) {
                          showE2E.set(true);
                        } else {
                          p.w.error.set({ key: "error.network" });
                        }
                      });
                    }}
                  />
                }
              >
                <Action
                  id="e2e-request-key"
                  primary
                  label={t("e2e.requestRoomKey")}
                  action={() => void p.w.ensureRoomE2EKey(p.room, true)}
                />
              </If>
            </If>
          </View>
        }
      >
        <View style={{ flex: 1, minHeight: 0 }}>
          <List
            ref={(ref) => {
              timeline = ref;
              restorePosition(ref);
            }}
            each={filtered()}
            testID="timeline"
            scrollbar={c().scrollbar}
            keyExtractor={(m) => m.id}
            smoothWheel
            style={{ flex: 1 }}
            estimatedItemSize={74}
            initialScrollAtEnd={restoreStage() !== "positioning"}
            contentStyle={{ paddingVertical: 8 }}
            maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 0, animated: false }}
            onViewableItemsChange={({ viewableItems }) => {
              visibleMessages.set(new Set(viewableItems.map(({ key }) => key)));
            }}
            scrollEventThrottle={80}
            onScroll={(e) => {
              const dist = e.contentSize.height - (e.offset.y + e.size.height);
              scrollDistance = dist;
              const away = dist > 220;
              batch(() => {
                awayFromBottom.set(away);
                if (!away) {
                  newBelowCount.set(0);
                }
              });

              scheduleCaptureReadingPosition();
            }}
            onScrollEnd={flushCaptureReadingPosition}
            onLoadMoreAtStart={() => {
              if (p.w.previous() && !p.w.loading() && !query().trim()) {
                void p.w.load(true);
              }
            }}
            header={
              <If when={p.w.previous() && !p.w.loading()}>
                <View style={{ alignItems: "center", paddingTop: 5, paddingBottom: 4 }}>
                  <Action
                    id="older"
                    label={t("room.loadEarlier")}
                    action={() => void p.w.load(true)}
                  />
                </View>
              </If>
            }
          >
            {(item, index) => {
              const prevTime = computed(() => filtered()[index() - 1]?.time ?? 0);
              const showDate = computed(() => {
                const cur = item().time;
                if (!cur) {
                  return undefined;
                }

                const pTime = prevTime();
                if (!pTime) {
                  return formatDateDivider(cur);
                }

                const curDate = new Date(cur);
                const prevDate = new Date(pTime);
                if (
                  curDate.getFullYear() !== prevDate.getFullYear() ||
                  curDate.getMonth() !== prevDate.getMonth() ||
                  curDate.getDate() !== prevDate.getDate()
                ) {
                  return formatDateDivider(cur);
                }

                return undefined;
              });

              return (
                <Row
                  message={item()}
                  room={p.room}
                  w={p.w}
                  remove={() => deletion.set(item())}
                  selecting={selecting() && selectable(item(), p.room.id)}
                  selected={selecting() && selection.ids().has(item().id)}
                  highlighted={highlighted() === item().id}
                  firstUnread={firstUnreadId() === item().id}
                  dateLabel={showDate()}
                  toggle={() => selection.toggle(item().id)}
                  jump={jumpTo}
                  openThread={openMessageThread}
                  openForward={(m) => forwarding.set(m)}
                  openUser={(u) => selectedUser.set(u)}
                  onReport={(m) => reporting.set(m)}
                  onReceipts={(m) => receiptsFor.set(m)}
                  onDiscuss={(m) => {
                    const title = (m.text || m.attachment || p.room.name).slice(0, 60);
                    void p.w.createDiscussion(p.room.id, title, m.id).catch((e: unknown) => {
                      if (alive) {
                        p.w.error.set(reason(e));
                      }
                    });
                  }}
                />
              );
            }}
          </List>

          <If when={awayFromBottom()}>
            <View
              role="button"
              testID="jump-bottom"
              onPress={() => {
                awayFromBottom.set(false);
                p.w.rememberReadingPosition(p.room.id, null);
                newBelowCount.set(0);
                const last = filtered().length - 1;
                if (last >= 0) {
                  timeline?.scrollToIndex({ index: last, viewPosition: 1, animated: true });
                }
              }}
              style={{
                position: "absolute",
                right: 18,
                bottom: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 18,
                borderWidth: 1,
                borderColor: newBelowCount() > 0 ? c().accent : c().border,
                backgroundColor: newBelowCount() > 0 ? c().accent : c().paper,
                boxShadow: "0 4px 14px #00000024",
                cursor: "pointer",
                ...pressTransition(),
              }}
              hoverStyle={{ opacity: 0.92 }}
              activeStyle={{ scale: 0.96 }}
            >
              <Icon
                name="arrowDown"
                size={14}
                color={newBelowCount() > 0 ? "#ffffff" : c().ink}
              />

              <Text
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: newBelowCount() > 0 ? "#ffffff" : c().ink,
                }}
              >
                {newBelowCount() > 0
                  ? t("room.newMessagesBelow", { count: newBelowCount() })
                  : t("extra.jumpLatest")}
              </Text>
            </View>
          </If>
        </View>
      </If>

      <If when={deletion()}>
        {(m) => (
          <View
            style={{
              flexDirection: "row",
              paddingHorizontal: 20,
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ color: c().text, flex: 1, numberOfLines: 1 }}>
              {t(m().tcount ? "message.confirmThread" : "message.confirm")} {messageText(m())}
            </Text>

            <Action label={t("message.cancel")} action={() => deletion.set(null)} />
            <Action
              id="confirm-delete"
              label={t("message.delete")}
              primary
              action={() => {
                void p.w.remove(m());
                deletion.set(null);
              }}
            />
          </View>
        )}
      </If>

      <View
        style={{
          display: selecting() ? "none" : "flex",
          flexDirection: "column",
          flexShrink: 0,
        }}
      >
        <Each of={[p.w.composerVersion()]} key={(version) => version}>
          {() => (
            <Composer
              w={p.w}
              room={p.room}
              hide={p.hide}
              focusTarget={(focus) => {
                composerFocus = focus;
              }}
            />
          )}
        </Each>

        <View
          style={{
            height: 20,
            marginHorizontal: 20,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
          }}
        >
          <If when={activityText(p.w.activity.participants())}>
            <TypingDots color={c().accent} />
          </If>

          <Text
            testID="room-activity"
            accessibilityLiveRegion="polite"
            style={{ color: c().muted, fontSize: 12, numberOfLines: 1, flex: 1 }}
          >
            {activityText(p.w.activity.participants())}
          </Text>
        </View>
      </View>

      <ChatOverlays
        w={p.w}
        room={p.room}
        roomHeaderHeight={roomHeaderHeight}
        tool={p.tool}
        dragging={dragging()}
        rightPanelOpen={rightPanelOpen()}
        exporting={exporting()}
        selection={selection}
        closeExport={closeExport}
        filtered={filtered()}
        query={query()}
        threading={threading()}
        closeThreads={closeThreads}
        jumpTo={jumpTo}
        canAutoRead={p.canAutoRead}
        blocked={p.blocked}
        selectedUser={selectedUser}
        forwarding={forwarding}
        reporting={reporting}
        receiptsFor={receiptsFor}
        deletion={deletion}
        showE2E={showE2E}
        external={external}
        teamInfoOpen={teamInfoOpen()}
        openPanel={openPanel}
        searchSeed={searchSeed}
        openSearchHit={p.openSearchHit}
        jumpToSearchHit={jumpToSearchHit}
        focusedReply={focusedReply()}
        onRestoreFocus={(focus) => {
          threadFocus = focus;
        }}
      />
    </View>
  );
}
