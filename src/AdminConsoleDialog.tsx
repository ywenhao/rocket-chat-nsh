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
import { noticeText, type Notice } from "./language";
import { colorTransition, dialogBackdrop, dialogMotion } from "./motion";
import { QueuePolicy, CloseConversation } from "./ServicePolicies";
import { useMountDismiss } from "./overlay";
import {
  reason,
  type AdminRoomItem,
  type AdminSettingItem,
  type AdminStatsSummary,
  type AdminUserItem,
  type CannedResponseItem,
  type InviteItem,
  type LivechatInquiry,
  type ModerationReportItem,
} from "./protocol";
import { palette as c } from "./theme";
import { ManagementPanel, VisitorPanel } from "./ManagementPanels";
import type { SubscriptionInfo } from "./management";
import { Action, Tool } from "./ui";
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
  const hasMore = signal(false);
  const loading = signal(false);
  const busyAction = signal(false);
  const error = signal<Notice | null>(null);
  let alive = true;
  let seq = 0;

  function mergeById<T extends { id: string }>(prev: T[], next: T[]) {
    const seen = new Set(prev.map((item) => item.id));
    const merged = prev.slice();

    for (const item of next) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }

    return merged;
  }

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

  async function loadTab(append = false) {
    const req = ++seq;
    const activeTab = tab();
    if (!allowed(activeTab)) {
      return;
    }

    if (!append) {
      hasMore.set(false);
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
        const offset = append ? users().length : 0;
        const pageSize = 25;
        const res = await p.w.client.adminUsers(filter(), offset, pageSize);
        if (alive && req === seq) {
          users.set(append ? mergeById(users(), res) : res);
          hasMore.set(res.length >= pageSize);
        }
      } else if (activeTab === "rooms") {
        const offset = append ? rooms().length : 0;
        const pageSize = 25;
        const res = await p.w.client.adminRooms(filter(), offset, pageSize);
        if (alive && req === seq) {
          rooms.set(append ? mergeById(rooms(), res) : res);
          hasMore.set(res.length >= pageSize);
        }
      } else if (activeTab === "settings") {
        const offset = append ? settings().length : 0;
        const pageSize = 30;
        const res = await p.w.client.adminSettings(filter(), offset, pageSize);
        if (alive && req === seq) {
          settings.set(append ? mergeById(settings(), res) : res);
          hasMore.set(res.length >= pageSize);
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
        const offset = append ? inquiries().length : 0;
        const pageSize = 25;
        const [qList, cList] = await Promise.all([
          p.w.client.queuedInquiries(offset, pageSize),
          append ? Promise.resolve(canned()) : p.w.client.cannedResponses().catch(() => []),
        ]);

        if (alive && req === seq) {
          inquiries.set(append ? mergeById(inquiries(), qList) : qList);
          hasMore.set(qList.length >= pageSize);
          if (!append) {
            canned.set(cList);
          }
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

          <If when={hasMore() && !loading()}>
            <Action
              id="admin-users-more"
              label={t("room.loadMore")}
              action={() => void loadTab(true)}
            />
          </If>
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

          <If when={hasMore() && !loading()}>
            <Action
              id="admin-rooms-more"
              label={t("room.loadMore")}
              action={() => void loadTab(true)}
            />
          </If>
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

          <If when={hasMore() && !loading()}>
            <Action
              id="admin-settings-more"
              label={t("room.loadMore")}
              action={() => void loadTab(true)}
            />
          </If>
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

          <If when={hasMore() && !loading()}>
            <Action
              id="admin-inquiries-more"
              label={t("room.loadMore")}
              action={() => void loadTab(true)}
            />
          </If>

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
