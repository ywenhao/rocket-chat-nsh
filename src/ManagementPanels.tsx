import { effect, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import {
  type AssetKind,
  type ManagementApi,
  type AuditMode,
  type SubscriptionInfo,
  type Consultation,
} from "./management";
import { RequestError } from "./protocol";
import { Action } from "./ui";
import type { Workspace } from "./workspace";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { HooksPanel, InboxPanel, managesHooks } from "./IntegrationPanels";
import { ReportPanel, ServiceAdmin, serviceAccess } from "./ServiceAdmin";
import { AccessAdmin } from "./AccessPanel";
import { SetupPanel } from "./SetupPanel";
import { SiteOptions } from "./SiteOptions";
import { OAuthPanel, TranscriptPanel } from "./SiteTools";
import { AssetPanel, RolePanel, SnippetPanel } from "./AdminCatalogPanels";
import {
  AuditPanel,
  DevicePanel,
  ImportPanel,
  MailPanel,
  ServerLogs,
  StatusPanel,
} from "./AdminOpsPanels";

export function ManagementPanel(p: { w: Workspace; license: SubscriptionInfo | null }) {
  const api = p.w.client.management;
  const task = useTask();
  const registration = signal<{ id: string; registered: boolean } | null>(null);
  const view = signal<
    | "imports"
    | "devices"
    | "roles"
    | "statuses"
    | "mailer"
    | "snippets"
    | AssetKind
    | "access"
    | "deployment"
    | "privacy"
    | "features"
    | "ai"
    | "logs"
    | "usage"
    | "service"
    | "oauth"
    | "inboxes"
    | "outgoing"
    | "incoming"
    | AuditMode
    | null
  >(null);
  const snippets = () =>
    p.w.sitePermission("view-canned-responses") &&
    !!p.license?.activeModules.includes("canned-responses");
  const canImport = () =>
    p.w.sitePermission("run-import") || p.w.sitePermission("view-import-operations");
  const canAudit = () =>
    !!p.license?.activeModules.includes("auditing") && p.w.sitePermission("can-audit");
  const canCheck = () =>
    !!p.license?.activeModules.includes("auditing") && p.w.sitePermission("can-audit-log");
  const canManageDevices = () =>
    !!p.license?.activeModules.includes("device-management") &&
    p.w.sitePermission("view-device-management");
  const canRegister = () => p.w.sitePermission("manage-cloud");
  const canAccess = () =>
    !!p.license?.activeModules.includes("abac") &&
    (p.w.accessAdmin("definitions") || p.w.accessAdmin("rooms"));
  const canDeploy = () =>
    p.w.setupPending() && p.w.isAdmin() && p.w.sitePermission("edit-privileged-setting");
  if (canDeploy()) {
    view.set("deployment");
  }

  effect(() => {
    if (view() === "deployment" && !canDeploy()) {
      view.set(null);
    }
  });

  const canPrivacy = () =>
    p.w.sitePermission("view-privileged-setting") &&
    !!p.license?.activeModules.some(
      (x) => x === "contact-id-verification" || x === "livechat-enterprise",
    );
  effect(() => {
    if (canRegister()) {
      void task.run(
        (cancel) => api.registration(cancel),
        (info) => registration.set(info),
      );
    } else {
      task.clear();
      registration.set(null);
    }
  });

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <If when={canAccess()}>
          <Action
            id="admin-access"
            label={t("access.title")}
            primary={view() === "access"}
            action={() => view.set("access")}
          />
        </If>

        <If when={canDeploy()}>
          <Action
            primary
            id="admin-setup"
            label={t("deploy.title")}
            action={() => view.set("deployment")}
          />
        </If>

        <If when={canPrivacy()}>
          <Action
            id="admin-privacy"
            primary={view() === "privacy"}
            label={t("deploy.privacy")}
            action={() => view.set("privacy")}
          />
        </If>

        <If when={p.w.sitePermission("access-permissions")}>
          <Action
            id="admin-roles"
            label={t("admin.roles")}
            primary={view() === "roles"}
            action={() => view.set("roles")}
          />
        </If>

        <If when={p.w.sitePermission("view-privileged-setting")}>
          <If when={p.w.sitePermission("manage-feature-preview")}>
            <Action
              id="admin-features"
              label={t("admin.featureSettings")}
              primary={view() === "features"}
              action={() => view.set("features")}
            />
          </If>

          <Action
            id="admin-ai"
            label={t("admin.aiOptions")}
            primary={view() === "ai"}
            action={() => view.set("ai")}
          />
        </If>

        <If when={p.w.sitePermission("view-logs")}>
          <Action
            id="admin-logs"
            label={t("admin.serverLogs")}
            primary={view() === "logs"}
            action={() => view.set("logs")}
          />
        </If>

        <If when={p.w.sitePermission("view-statistics")}>
          <Action
            id="admin-usage"
            label={t("admin.usage")}
            primary={view() === "usage"}
            action={() => view.set("usage")}
          />
        </If>

        <If
          when={serviceAccess(p.w, !!p.license?.activeModules.includes("livechat-enterprise"))}
        >
          <Action
            id="admin-service"
            label={t("admin.serviceAdmin")}
            primary={view() === "service"}
            action={() => view.set("service")}
          />
        </If>

        <Each of={["incoming", "outgoing"] as const}>
          {(kind) => (
            <If when={managesHooks(p.w, kind())}>
              <Action
                id={"admin-" + kind()}
                label={t(`admin.${kind()}`)}
                primary={view() === kind()}
                action={() => view.set(kind())}
              />
            </If>
          )}
        </Each>

        <If when={p.w.sitePermission("manage-email-inbox")}>
          <Action
            id="admin-inboxes"
            label={t("admin.inboxes")}
            primary={view() === "inboxes"}
            action={() => view.set("inboxes")}
          />
        </If>

        <If when={p.w.sitePermission("manage-oauth-apps")}>
          <Action
            id="admin-oauth"
            label={t("admin.oauth")}
            primary={view() === "oauth"}
            action={() => view.set("oauth")}
          />
        </If>

        <If when={p.w.sitePermission("manage-emoji")}>
          <Action
            id="admin-emoji"
            label={t("admin.emoji")}
            primary={view() === "emoji"}
            action={() => view.set("emoji")}
          />
        </If>

        <If when={p.w.sitePermission("manage-sounds")}>
          <Action
            id="admin-sound"
            label={t("admin.sounds")}
            primary={view() === "sound"}
            action={() => view.set("sound")}
          />
        </If>

        <If when={p.w.sitePermission("manage-user-status")}>
          <Action
            id="admin-statuses"
            label={t("admin.siteStatuses")}
            primary={view() === "statuses"}
            action={() => view.set("statuses")}
          />
        </If>

        <If when={p.w.sitePermission("send-mail")}>
          <Action
            id="admin-mailer"
            label={t("admin.mailer")}
            primary={view() === "mailer"}
            action={() => view.set("mailer")}
          />
        </If>

        <If when={snippets()}>
          <Action
            id="admin-snippets"
            label={t("admin.cannedResponses")}
            primary={view() === "snippets"}
            action={() => view.set("snippets")}
          />
        </If>

        <If when={canImport()}>
          <Action
            id="admin-imports"
            primary={view() === "imports"}
            label={t("admin.imports")}
            action={() => view.set("imports")}
          />
        </If>

        <If when={canManageDevices()}>
          <Action
            id="admin-devices"
            primary={view() === "devices"}
            label={t("admin.devices")}
            action={() => view.set("devices")}
          />
        </If>

        <If when={canAudit()}>
          <Action
            id="admin-audit"
            primary={view() === "messages"}
            label={t("admin.audit")}
            action={() => view.set("messages")}
          />

          <Action
            id="admin-security"
            primary={view() === "settings"}
            label={t("admin.security")}
            action={() => view.set("settings")}
          />
        </If>

        <If when={canCheck()}>
          <Action
            id="admin-auditions"
            primary={view() === "auditions"}
            label={t("admin.auditions")}
            action={() => view.set("auditions")}
          />
        </If>

        <If when={view()}>
          <Action id="admin-tools-back" label={t("admin.back")} action={() => view.set(null)} />
        </If>
      </View>

      <If when={!view()}>
        <Feedback task={task} />

        <If when={canRegister() ? registration() : null}>
          {(s) => (
            <Text style={body()}>
              {t(s().registered ? "admin.registered" : "admin.unregistered")} · {s().id}
            </Text>
          )}
        </If>

        <If when={p.license}>
          {(license) => (
            <View style={card()}>
              <Text style={body()}>
                {[
                  t("admin.license"),
                  t(license().hasValidLicense ? "admin.valid" : "admin.noLicense"),
                  license().trial ? t("admin.trial") : "",
                  ...license().tags.map((tag) => tag.name),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>

              <Text style={note()}>{license().activeModules.join(" · ")}</Text>
            </View>
          )}
        </If>
      </If>

      <If when={canAccess() && view() === "access"}>
        <AccessAdmin w={p.w} />
      </If>

      <If when={canDeploy() && view() === "deployment"}>
        <SetupPanel w={p.w} />
      </If>

      <If when={canPrivacy() && view() === "privacy"}>
        <SiteOptions w={p.w} privacy />
      </If>

      <If when={view() === "roles" && p.w.sitePermission("access-permissions")}>
        <RolePanel w={p.w} />
      </If>

      <If
        when={
          view() === "features" &&
          p.w.sitePermission("manage-feature-preview") &&
          p.w.sitePermission("view-privileged-setting")
        }
      >
        <SiteOptions w={p.w} features />
      </If>

      <If when={view() === "ai" && p.w.sitePermission("view-privileged-setting")}>
        <SiteOptions w={p.w} />
      </If>

      <If when={view() === "logs" && p.w.sitePermission("view-logs")}>
        <ServerLogs w={p.w} />
      </If>

      <If when={view() === "usage" && p.w.sitePermission("view-statistics")}>
        <ReportPanel w={p.w} />
      </If>

      <If
        when={
          view() === "service" &&
          serviceAccess(p.w, !!p.license?.activeModules.includes("livechat-enterprise"))
        }
      >
        <ServiceAdmin
          w={p.w}
          licensed={!!p.license?.activeModules.includes("livechat-enterprise")}
        />
      </If>

      <Each of={["incoming", "outgoing"] as const}>
        {(kind) => (
          <If when={view() === kind() && managesHooks(p.w, kind())}>
            <HooksPanel w={p.w} kind={kind()} />
          </If>
        )}
      </Each>

      <If when={view() === "inboxes" && p.w.sitePermission("manage-email-inbox")}>
        <InboxPanel w={p.w} />
      </If>

      <If when={view() === "oauth" && p.w.sitePermission("manage-oauth-apps")}>
        <OAuthPanel w={p.w} />
      </If>

      <If when={view() === "emoji" && p.w.sitePermission("manage-emoji")}>
        <AssetPanel w={p.w} kind="emoji" />
      </If>

      <If when={view() === "sound" && p.w.sitePermission("manage-sounds")}>
        <AssetPanel w={p.w} kind="sound" />
      </If>

      <If when={view() === "statuses" && p.w.sitePermission("manage-user-status")}>
        <StatusPanel w={p.w} />
      </If>

      <If when={view() === "mailer" && p.w.sitePermission("send-mail")}>
        <MailPanel w={p.w} />
      </If>

      <If when={view() === "snippets" && snippets()}>
        <SnippetPanel w={p.w} />
      </If>

      <If when={view() === "imports" && canImport()}>
        <ImportPanel w={p.w} />
      </If>

      <If when={view() === "devices" && canManageDevices()}>
        <DevicePanel w={p.w} />
      </If>

      <If when={view() === "messages" && canAudit()}>
        <AuditPanel w={p.w} mode="messages" />
      </If>

      <If when={view() === "auditions" && canCheck()}>
        <AuditPanel w={p.w} mode="auditions" />
      </If>

      <If when={view() === "settings" && canAudit()}>
        <AuditPanel w={p.w} mode="settings" />
      </If>
    </View>
  );
}

export function VisitorPanel(p: { w: Workspace; licensed: boolean; close: () => void }) {
  const task = useTask();
  const profile = useTask();
  const change = useTask();
  const api = p.w.client.management;
  const tab = signal<"visitors" | "chats" | null>(null);
  const chats = signal<Consultation[]>([]);
  const visitors = signal<{ id: string; name: string }[]>([]);
  const visitor = signal<Awaited<ReturnType<ManagementApi["visitor"]>> | null>(null);
  const more = signal(false);
  const term = signal("");
  const agent = signal("");
  const department = signal("");
  const closed = signal(false);
  const held = signal(false);
  const manager = () => p.w.allowed("view-livechat-rooms", undefined, p.w.isAdmin());
  const current = () => {
    const room = p.w.room();
    return room?.livechat ? room : null;
  };

  let filters = { term: "", agent: "", department: "", held: false, closed: false };

  function clearContact() {
    profile.clear();
    visitor.set(null);
  }

  function load(append = false, repeat = false) {
    if (!tab()) {
      return;
    }

    if (!append) {
      if (!repeat) {
        filters = {
          term: term(),
          agent: agent(),
          department: department(),
          held: !closed() && held(),
          closed: closed(),
        };
      }

      clearContact();
      chats.set([]);
      visitors.set([]);
      more.set(false);
    }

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

    if (tab() === "chats") {
      const prev = chats();
      const filter = { ...filters, agent: manager() ? filters.agent : p.w.me.id };
      void task.run(
        (cancel) => api.chats(filter, prev.length, cancel),
        (result) => {
          chats.set(mergeById(prev, result.items));
          more.set(result.more);
        },
      );
    } else {
      const prev = visitors();
      void task.run(
        (cancel) => api.visitors(filters.term, prev.length, cancel),
        (result) => {
          visitors.set(mergeById(prev, result.items));
          more.set(result.more);
        },
      );
    }
  }

  function switchTo(next: "visitors" | "chats" | null) {
    if (change.busy()) {
      return;
    }

    tab.set(next);
    task.clear();
    clearContact();
    chats.set([]);
    visitors.set([]);
    more.set(false);
    if (next) {
      load();
    }
  }

  function inspect(id?: string) {
    clearContact();

    if (id) {
      void profile.run(
        (cancel) => api.visitor(id, cancel),
        (info) => visitor.set(info),
      );
    }
  }

  function open(id: string) {
    if (change.busy()) {
      return;
    }

    void change.run(
      async (cancel) => {
        await p.w.refreshRooms();
        if (cancel.aborted || !p.w.rooms().some((room) => room.livechat && room.id === id)) {
          throw new RequestError(403, "error.forbidden");
        }

        return id;
      },

      (rid) => {
        p.w.select(rid);
        p.close();
      },
    );
  }

  const canHold = (r: Consultation) =>
    p.licensed &&
    !r.closed &&
    (r.onHold ? p.w.isLivechatAgent() : p.w.sitePermission("on-hold-livechat-room")) &&
    (p.w.rooms().some((room) => room.livechat && room.id === r.id) ||
      p.w.allowed("on-hold-others-livechat-room"));

  function hold(r: Consultation) {
    if (change.busy() || !canHold(r)) {
      return;
    }

    void change.run(
      async (cancel) => {
        await api.hold(r.id, !r.onHold, cancel);
        if (!cancel.aborted) {
          await p.w.refreshRooms();
        }
      },

      () => load(false, true),
    );
  }

  function Card(q: { chat: Consultation; active?: boolean }) {
    return (
      <View style={card()}>
        <Text style={{ ...body(), fontWeight: 600 }}>
          {q.chat.name} ·{" "}
          {t(
            q.chat.closed
              ? "admin.closedChat"
              : q.chat.onHold
                ? "admin.held"
                : q.chat.agent
                  ? "admin.activeChat"
                  : "admin.waiting",
          )}
        </Text>

        <Text style={note()}>
          {t("admin.chatInfo", {
            department: q.chat.department || "—",
            agent: q.chat.agent || "—",
          })}
        </Text>

        <View style={row}>
          <If when={q.chat.visitorId}>
            <Action
              id={"visitor-details-" + q.chat.id}
              label={t("admin.visitorInfo")}
              action={() => inspect(q.chat.visitorId)}
            />
          </If>

          <If when={!q.active && !q.chat.closed}>
            <Action
              id={"chat-open-" + q.chat.id}
              disabled={change.busy()}
              label={t("admin.openChat")}
              action={() => open(q.chat.id)}
            />
          </If>

          <If when={canHold(q.chat)}>
            <Action
              id={"chat-hold-" + q.chat.id}
              disabled={change.busy()}
              label={t(q.chat.onHold ? "admin.resume" : "admin.hold")}
              action={() => hold(q.chat)}
            />
          </If>
        </View>

        <If when={!q.active}>
          <TranscriptPanel w={p.w} chat={q.chat} licensed={p.licensed} />
        </If>
      </View>
    );
  }

  let previous = "";

  effect(() => {
    const id = current()?.id || "";

    if (previous !== id) {
      previous = id;
      untracked(clearContact);
    }
  });

  return (
    <View style={{ gap: 6 }}>
      <View style={row}>
        <Action
          id="omni-visitors"
          primary={tab() === "visitors"}
          label={t("admin.visitors")}
          action={() => switchTo("visitors")}
        />

        <Action
          id="omni-chats"
          primary={tab() === "chats"}
          label={t("admin.chats")}
          action={() => switchTo("chats")}
        />

        <If when={tab()}>
          <Action id="omni-back" label={t("admin.back")} action={() => switchTo(null)} />
        </If>
      </View>

      <If when={!tab() ? current() : null}>
        {(r) => (
          <Card
            active
            chat={{
              id: r().id,
              name: r().name,
              agent: r().agent,
              department: r().department,
              visitorId: r().visitorId,
              onHold: !!r().onHold,
            }}
          />
        )}
      </If>

      <Feedback task={change} />

      <If when={tab()}>
        <View style={row}>
          <Field
            id="omni-term"
            label={t("directory.search")}
            value={term}
            submit={() => load()}
          />

          <If when={tab() === "chats"}>
            <If when={manager()}>
              <Field
                id="omni-agent"
                label={t("admin.agent")}
                value={agent}
                submit={() => load()}
              />
            </If>

            <Field
              id="omni-department"
              label={t("admin.department")}
              value={department}
              submit={() => load()}
            />

            <Action
              id="omni-closed"
              label={t("admin.closedChat")}
              primary={closed()}
              disabled={task.busy()}
              action={() => {
                const nextClosed = !closed();
                closed.set(nextClosed);
                if (nextClosed) {
                  held.set(false);
                }

                load();
              }}
            />

            <Action
              id="omni-held"
              disabled={closed() || task.busy()}
              primary={held()}
              label={t("admin.filterHeld")}
              action={() => {
                held.set(!held());
                load();
              }}
            />
          </If>

          <Action
            id="omni-search"
            disabled={change.busy()}
            primary
            label={t("room.searchAction")}
            action={() => load()}
          />
        </View>

        <Feedback task={task} empty={!visitors().length && !chats().length} />
      </If>

      <Feedback task={profile} />

      <If when={visitor()}>
        {(v) => (
          <View style={card()}>
            <Text style={body()}>{[v().name, ...v().emails, ...v().phones].join(" · ")}</Text>
            <View style={row}>
              <Action id="visitor-close" label={t("admin.back")} action={clearContact} />
            </View>
          </View>
        )}
      </If>

      <Each of={visitors()} key={(v) => v.id}>
        {(v) => (
          <View style={row}>
            <Text style={{ ...body(), flex: 1 }}>{v().name}</Text>
            <Action
              id={"visitor-info-" + v().id}
              label={t("admin.detail")}
              action={() => inspect(v().id)}
            />
          </View>
        )}
      </Each>

      <Each of={chats()} key={(r) => r.id}>
        {(r) => <Card chat={r()} />}
      </Each>

      <If when={more()}>
        <Action
          id="omni-next"
          disabled={task.busy()}
          label={t("room.loadMore")}
          action={() => load(true)}
        />
      </If>
    </View>
  );
}
