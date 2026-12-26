import { localStamp } from "./language";
import {
  AudioPlayer,
  Image,
  cleanup,
  computed,
  effect,
  Picker,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import { t } from "nsh/i18n";
import { emailAddresses } from "./export";
import { DateField } from "./ExportPanel";
import {
  finishedImport,
  validateAsset,
  type SiteAsset,
  type AssetKind,
  importFileLimit,
  type ManagementApi,
  type Role,
  type AdminMail,
  type ImportRow,
  type ImportOperation,
  type AuditMode,
  type AuditResult,
  type AuditQuery,
  type SubscriptionInfo,
  type Consultation,
} from "./management";
import { RequestError, presences, type Presence, type CannedResponseItem } from "./protocol";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { HooksPanel, InboxPanel, managesHooks } from "./IntegrationPanels";
import { ReportPanel, ServiceAdmin, serviceAccess } from "./ServiceAdmin";
import { AccessAdmin } from "./AccessPanel";
import { SetupPanel } from "./SetupPanel";
import { SiteOptions } from "./SiteOptions";
import { OAuthPanel, TranscriptPanel } from "./SiteTools";

function timestamp(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) {
    return "";
  }
  return localStamp(value);
}

function DevicePanel(p: { w: Workspace }) {
  const task = useTask();
  const api = p.w.client.management;
  const filter = signal("");
  const confirm = signal("");
  const devices = signal<Awaited<ReturnType<ManagementApi["sessions"]>>["items"]>([]);
  const more = signal(false);
  let query = "";
  function search(append = false) {
    if (!append) {
      query = filter();
      devices.set([]);
      more.set(false);
    }
    const prev = devices();
    confirm.set("");
    void task.run(
      (cancel) => api.sessions(query, prev.length, cancel),
      (result) => {
        devices.set([...prev, ...result.items]);
        more.set(result.more);
      },
    );
  }
  const canRevoke = () => p.w.sitePermission("logout-device-management");
  function revoke(id: string) {
    if (task.busy() || !canRevoke() || confirm() !== id) {
      return;
    }
    void task.run(
      (cancel) => api.revokeSession(id, cancel),
      () => search(),
    );
  }
  search();
  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Field
          id="device-filter"
          label={t("directory.search")}
          value={filter}
          disabled={task.busy()}
          submit={() => search()}
        />
        <Action
          id="device-search"
          label={t("room.searchAction")}
          disabled={task.busy()}
          action={() => search()}
        />
      </View>
      <Feedback task={task} empty={!devices().length} />
      <Each of={devices()} key={(d) => d.id}>
        {(device) => (
          <View style={card()}>
            <Text style={body()}>
              {[device().username, device().device, timestamp(device().login)]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <If when={canRevoke() && !device().current}>
              <View style={row}>
                <Action
                  id={"device-revoke-" + device().id}
                  label={t("admin.revoke")}
                  disabled={task.busy()}
                  action={() => confirm.set(device().id)}
                />
                <If when={confirm() === device().id}>
                  <Text style={note()}>{t("admin.revokeConfirm")}</Text>
                  <Action
                    id="device-confirm"
                    primary
                    disabled={task.busy()}
                    label={t("security.confirm")}
                    action={() => revoke(device().id)}
                  />
                  <Action
                    disabled={task.busy()}
                    label={t("message.cancel")}
                    action={() => confirm.set("")}
                  />
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={more()}>
        <Action label={t("room.loadMore")} disabled={task.busy()} action={() => search(true)} />
      </If>
    </View>
  );
}

function today() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

function AuditPanel(p: { w: Workspace; mode: AuditMode }) {
  const task = useTask();
  const from = signal(today());
  const to = signal(today());
  const user = signal("");
  const room = signal("");
  const term = signal("");
  const rows = signal<AuditResult[]>([]);
  const more = signal(false);
  const expanded = signal("");
  const searched = signal(false);
  const limit = signal(50);
  let query: AuditQuery;
  function reset() {
    task.clear();
    from.set(today());
    to.set(today());
    user.set("");
    room.set("");
    term.set("");
    rows.set([]);
    more.set(false);
    expanded.set("");
    searched.set(false);
    limit.set(50);
  }

  function search(append = false) {
    if (!append) {
      rows.set([]);
      more.set(false);
      expanded.set("");
      searched.set(true);
      limit.set(50);
      query = {
        mode: p.mode,
        from: from(),
        to: to(),
        room: room(),
        user: user(),
        term: term(),
      };
    }
    const prev = rows();
    void task.run(
      (cancel) => p.w.client.management.audit(query, prev.length, cancel),
      (result) => {
        rows.set([...prev, ...result.items]);
        more.set(result.more);
      },
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <View style={{ flex: 1, minWidth: 200 }}>
          <DateField
            id="audit-from"
            label={t("export.from")}
            placeholder="YYYY-MM-DD"
            value={from}
            disabled={task.busy()}
          />
        </View>
        <View style={{ flex: 1, minWidth: 200 }}>
          <DateField
            id="audit-to"
            label={t("export.to")}
            placeholder="YYYY-MM-DD"
            value={to}
            disabled={task.busy()}
          />
        </View>
      </View>
      <View style={row}>
        <If when={p.mode !== "settings"}>
          <Field id="audit-user" value={user} label={t("admin.actor")} />
        </If>
        <If when={p.mode === "messages"}>
          <Field id="audit-room" value={room} label={t("admin.targetRoom")} />
        </If>
        <If when={p.mode !== "auditions"}>
          <Field
            id="audit-term"
            value={term}
            label={t(p.mode === "settings" ? "admin.settingId" : "admin.keyword")}
          />
        </If>
        <Action
          id="audit-go"
          primary
          label={t("room.searchAction")}
          disabled={task.busy()}
          action={() => search()}
        />
        <Action id="audit-reset" label={t("export.reset")} action={reset} />
      </View>
      <Feedback task={task} empty={searched() && !rows().length} />
      <Each of={rows().slice(0, limit())} key={(item) => item.id}>
        {(item) => (
          <View style={card()}>
            <View style={row}>
              <Text style={{ ...body(), flex: 1, minWidth: 120 }}>
                {[timestamp(item().date), item().actor, item().title]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <Action
                id={"audit-expand-" + item().id}
                label={t("admin.detail")}
                action={() => expanded.set(expanded() === item().id ? "" : item().id)}
              />
            </View>
            <If when={expanded() === item().id || p.mode === "messages"}>
              <Text style={note()}>{item().detail}</Text>
            </If>
          </View>
        )}
      </Each>
      <If when={limit() < rows().length || more()}>
        <Action
          label={t("room.loadMore")}
          disabled={task.busy()}
          action={() => {
            if (limit() >= rows().length) {
              search(true);
            }
            limit.set(limit() + 50);
          }}
        />
      </If>
    </View>
  );
}

function ImportPanel(p: { w: Workspace }) {
  const api = p.w.client.management;
  const history = signal<ImportOperation[]>([]);
  const op = signal<ImportOperation | null>(null);
  const importers = signal<{ key: string; name: string }[]>([]);
  const key = signal("");
  const staged = signal<File | null>(null);
  const choices = signal<ImportRow[]>([]);
  const messages = signal(0);
  const confirm = signal(false);
  const ready = signal(false);
  const progress = signal("");
  const limit = signal(40);
  const query = signal("");
  const task = useTask();
  const historyTask = useTask();
  const canRun = () => p.w.sitePermission("run-import");
  const canView = () => p.w.sitePermission("view-import-operations");
  const active = () => {
    const v = op();
    return !!v && !finishedImport(v);
  };
  const selected = computed(() => choices().filter((entry) => entry.selected).length);
  const visible = computed(() =>
    choices().filter((entry) =>
      entry.label.toLowerCase().includes(query().trim().toLowerCase()),
    ),
  );
  let timer: number | undefined;
  cleanup(() => clearTimeout(timer));
  function showHistory() {
    if (canView()) {
      void historyTask.run(
        (cancel) => api.history(cancel),
        (data) => history.set(data),
      );
    }
  }

  function refresh() {
    clearTimeout(timer);
    confirm.set(false);
    ready.set(false);
    choices.set([]);
    progress.set("");
    if (!canRun()) {
      return;
    }
    void task.run(
      async (cancel) => {
        const current = await api.currentImport(cancel);
        if (!current || finishedImport(current)) {
          return { current, tools: await api.importers(cancel) };
        }
        const preview = ["importer_file_loaded", "importer_user_selection"].includes(
          current.status,
        )
          ? await api.preview(cancel)
          : null;
        if (preview) {
          const check = await api.currentImport(cancel);
          if (current._id !== check?._id) {
            throw new RequestError(409, "error.importChanged");
          }
          return { current: check, preview };
        }
        return { current, progress: await api.importProgress(cancel) };
      },
      (data) => {
        op.set(data.current || null);
        if (data.tools) {
          importers.set(data.tools);
          showHistory();
          return;
        }
        if (data.preview) {
          choices.set(data.preview.rows);
          messages.set(data.preview.messages);
          limit.set(40);
          query.set("");
          ready.set(true);
        } else {
          const info = data.progress;
          if (info) {
            progress.set(
              info.step +
                " · " +
                (info.count?.completed ?? 0) +
                " / " +
                (info.count?.total ?? 0),
            );
          }
          timer = setTimeout(refresh, 3500);
        }
      },
    );
  }

  function upload() {
    const file = staged();
    const importer = key();
    if (!canRun() || !file || !importer || task.busy() || active()) {
      return;
    }
    void task.run(
      (cancel) => api.uploadImport(file, importer, cancel),
      () => {
        staged.set(null);
        refresh();
      },
    );
  }

  function start() {
    const current = op();
    if (!canRun() || !confirm() || !current || !active() || !selected() || task.busy()) {
      return;
    }
    confirm.set(false);
    void task.run((cancel) => api.startImport(current._id, choices(), cancel), refresh);
  }

  function chooseFile() {
    void task.run(
      async () => {
        const [item] = await Picker.pickFiles({ maxSize: importFileLimit });
        if (item && !item.file) {
          throw new RequestError(0, "error.fileRead");
        }
        return item?.file || null;
      },
      (file) => staged.set(file),
    );
  }
  if (canRun()) {
    refresh();
  } else {
    showHistory();
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Text style={{ ...body(), flex: 1 }}>
          {op()?.status || t("admin.noTask")} {progress()}
        </Text>
        <Action
          id="import-refresh"
          disabled={task.busy()}
          label={t("nav.refresh")}
          action={() => {
            refresh();
            showHistory();
          }}
        />
      </View>
      <Feedback task={task} />
      <If when={canRun() && !active() && importers().length > 0}>
        <View style={row}>
          <Each of={importers()} key={(item) => item.key}>
            {(item) => (
              <Action
                id={"import-kind-" + item().key}
                label={item().name}
                primary={key() === item().key}
                disabled={task.busy()}
                action={() => {
                  key.set(item().key);
                  staged.set(null);
                }}
              />
            )}
          </Each>
        </View>
        <View style={row}>
          <Action
            id="import-choose"
            disabled={!key() || task.busy()}
            label={t("admin.chooseFile")}
            action={chooseFile}
          />
          <Text style={{ ...body(), flex: 1, numberOfLines: 1 }}>{staged()?.name || ""}</Text>
          <Action
            id="import-upload"
            primary
            disabled={!staged() || !key() || task.busy()}
            label={t("admin.previewImport")}
            action={upload}
          />
        </View>
      </If>
      <If when={canRun() && ready() && active()}>
        <Text style={body()}>
          {t("admin.importSummary", {
            selected: selected(),
            total: choices().length,
            messages: messages(),
          })}
        </Text>
        <View style={row}>
          <Field id="import-filter" value={query} label={t("directory.search")} />
          <Action
            id="import-start"
            primary
            disabled={!selected() || task.busy()}
            label={t("admin.startImport")}
            action={() => confirm.set(true)}
          />
        </View>
        <If when={confirm()}>
          <View style={row}>
            <Text style={body()}>{t("admin.importConfirm")}</Text>
            <Action
              id="import-confirm"
              primary
              label={t("security.confirm")}
              disabled={task.busy()}
              action={start}
            />
            <Action label={t("message.cancel")} action={() => confirm.set(false)} />
          </View>
        </If>
        <Each of={visible().slice(0, limit())} key={(r) => r.kind + ":" + r.id}>
          {(item) => (
            <View style={row}>
              <Action
                id={"import-check-" + item().kind + "-" + item().id}
                primary={item().selected}
                disabled={task.busy()}
                label={item().selected ? "✓" : "○"}
                accessibilityLabel={item().label}
                action={() => {
                  const target = item();
                  confirm.set(false);
                  choices.set(
                    choices().map((entry) =>
                      entry === target ? { ...entry, selected: !entry.selected } : entry,
                    ),
                  );
                }}
              />
              <Text style={{ ...body(), flex: 1 }}>
                {[
                  t(
                    item().kind === "channels"
                      ? "nav.channels"
                      : item().kind === "users"
                        ? "directory.users"
                        : "admin.contacts",
                  ),
                  item().label,
                  item().id,
                  item().conflict ? t("admin.importConflict") : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          )}
        </Each>
        <If when={visible().length > limit()}>
          <Action label={t("room.loadMore")} action={() => limit.set(limit() + 40)} />
        </If>
      </If>
      <If when={canView()}>
        <Text style={{ ...body(), fontWeight: 700 }}>{t("admin.history")}</Text>
        <Feedback task={historyTask} empty={!history().length} />
        <Each of={history()} key={(r) => r._id}>
          {(item) => (
            <View style={card()}>
              <Text style={body()}>
                {[item().importerKey, timestamp(item().ts), item().status].join(" · ")}
              </Text>
              <Text style={note()}>
                {t("admin.progress", {
                  count: item().count?.completed ?? 0,
                  total: item().count?.total ?? 0,
                  errors: item().count?.error ?? 0,
                })}
              </Text>
            </View>
          )}
        </Each>
      </If>
    </View>
  );
}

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
    if (tab() === "chats") {
      const prev = chats();
      const filter = { ...filters, agent: manager() ? filters.agent : p.w.me.id };
      void task.run(
        (cancel) => api.chats(filter, prev.length, cancel),
        (result) => {
          chats.set([...prev, ...result.items]);
          more.set(result.more);
        },
      );
    } else {
      const prev = visitors();
      void task.run(
        (cancel) => api.visitors(filters.term, prev.length, cancel),
        (result) => {
          visitors.set([...prev, ...result.items]);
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
                closed.set(!closed());
                load();
              }}
            />
            <Action
              id="omni-held"
              disabled={closed()}
              primary={held()}
              label={t("admin.filterHeld")}
              action={() => held.set(!held())}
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

function MailPanel(p: { w: Workspace }) {
  const task = useTask();
  const sender = signal(p.w.me.profile.email);
  const to = signal("");
  const subject = signal("");
  const text = signal("");
  const preview = signal<AdminMail | null>(null);
  const sent = signal(false);
  const valid = computed(() => {
    const recipients = [
      ...new Set(
        to()
          .split(/[,，\s]+/)
          .map((name) => name.trim().replace(/^@/, ""))
          .filter(Boolean),
      ),
    ];
    const from = emailAddresses(sender());
    if (
      !recipients.length ||
      recipients.some((name) => !/^[-.\w]+$/.test(name)) ||
      from?.length !== 1 ||
      !subject().trim() ||
      !text().trim() ||
      /[\r\n]/.test(subject())
    ) {
      return null;
    }
    return {
      from: from[0],
      recipients,
      subject: subject().trim(),
      body: text().trim() + (text().includes("[unsubscribe]") ? "" : "\n\n[unsubscribe]"),
    };
  });
  function send() {
    const message = preview();
    if (task.busy() || !message || !p.w.sitePermission("send-mail")) {
      return;
    }
    void task.run(
      (cancel) => p.w.client.management.mail(message, cancel),
      () => {
        preview.set(null);
        to.set("");
        subject.set("");
        text.set("");
        sent.set(true);
      },
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <If when={!preview()}>
        <Field id="mail-from" label={t("admin.fromMail")} value={sender} />
        <Field id="mail-to" label={t("admin.toMail")} value={to} />
        <Field id="mail-subject" label={t("export.subject")} value={subject} />
        <Field id="mail-body" label={t("admin.messageMail")} value={text} />
        <Action
          id="mail-preview"
          label={t("admin.preview")}
          disabled={!valid()}
          action={() => {
            preview.set(valid());
            sent.set(false);
          }}
        />
      </If>
      <If when={preview()}>
        {(message) => (
          <View style={card()}>
            <Text style={note()}>
              {message().from} →{" "}
              {message()
                .recipients.map((u) => "@" + u)
                .join(", ")}
            </Text>
            <Text style={{ ...body(), fontWeight: 700 }}>{message().subject}</Text>
            <Text style={body()}>{message().body}</Text>
            <View style={row}>
              <Action
                id="mail-send"
                primary
                label={t("export.send")}
                disabled={task.busy()}
                action={send}
              />
              <Action
                label={t("admin.back")}
                disabled={task.busy()}
                action={() => preview.set(null)}
              />
            </View>
          </View>
        )}
      </If>
      <Feedback task={task} />
      <If when={sent()}>
        <Text style={note()}>{t("admin.sent")}</Text>
      </If>
    </View>
  );
}

function StatusPanel(p: { w: Workspace }) {
  const task = useTask();
  const id = signal("");
  const name = signal("");
  const status = signal<Presence>("online");
  const confirm = signal("");
  function refresh() {
    void task.run(
      () => p.w.client.customStatuses(),
      (list) => p.w.customStatuses.set(list),
    );
  }

  function reset() {
    id.set("");
    name.set("");
    status.set("online");
    confirm.set("");
  }

  function save(remove = false) {
    if (task.busy() || !p.w.sitePermission("manage-user-status")) {
      return;
    }
    const api = p.w.client.management;
    void task.run(
      (cancel) =>
        remove
          ? api.removeStatus(confirm(), cancel)
          : api.saveStatus(id(), name(), status(), cancel),
      () => {
        reset();
        refresh();
      },
    );
  }
  refresh();
  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Field
          id="status-admin-name"
          value={name}
          label={t("admin.applyStatus")}
          disabled={task.busy()}
        />
        <Each of={presences}>
          {(mode) => (
            <Action
              id={"status-admin-" + mode()}
              primary={status() === mode()}
              disabled={task.busy()}
              label={t(`presence.${mode()}`)}
              action={() => status.set(mode())}
            />
          )}
        </Each>
        <Action
          id="status-admin-save"
          primary
          label={t("admin.save")}
          disabled={task.busy() || !name().trim()}
          action={() => save()}
        />
        <If when={id()}>
          <Action label={t("message.cancel")} disabled={task.busy()} action={reset} />
        </If>
      </View>
      <Feedback task={task} empty={!p.w.customStatuses().length} />
      <Each of={p.w.customStatuses()} key={(item) => item.id}>
        {(item) => (
          <View style={card()}>
            <View style={row}>
              <Text style={{ ...body(), flex: 1 }}>
                {item().name} · {t(`presence.${item().statusType}`)}
              </Text>
              <Action
                id={"status-admin-edit-" + item().id}
                label={t("admin.edit")}
                disabled={task.busy()}
                action={() => {
                  reset();
                  id.set(item().id);
                  name.set(item().name);
                  status.set(item().statusType);
                }}
              />
              <Action
                id={"status-admin-remove-" + item().id}
                label={t("admin.remove")}
                disabled={task.busy()}
                action={() => confirm.set(item().id)}
              />
              <If when={confirm() === item().id}>
                <Action
                  id="status-admin-confirm"
                  primary
                  label={t("security.confirm")}
                  disabled={task.busy()}
                  action={() => save(true)}
                />
                <Action
                  label={t("message.cancel")}
                  disabled={task.busy()}
                  action={() => confirm.set("")}
                />
              </If>
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

function SnippetPanel(p: { w: Workspace }) {
  const task = useTask();
  const query = signal("");
  const shortcut = signal("");
  const text = signal("");
  const department = signal("");
  const scope = signal<NonNullable<CannedResponseItem["scope"]>>("user");
  const editing = signal<CannedResponseItem | null>(null);
  const results = signal<CannedResponseItem[]>([]);
  const remove = signal("");
  const canSave = () => p.w.sitePermission("save-canned-responses");
  const canDelete = () => p.w.sitePermission("remove-canned-responses");
  function load() {
    if (task.busy()) {
      return;
    }
    results.set([]);
    remove.set("");
    void task.run(
      (cancel) => p.w.client.cannedResponses(query(), "", cancel),
      (data) => results.set(data),
    );
  }

  function edit(item: CannedResponseItem | null) {
    editing.set(item);
    shortcut.set(item?.shortcut || "");
    text.set(item?.text || "");
    scope.set(item?.scope || "user");
    department.set(item?.departmentId || "");
    remove.set("");
  }

  function save(deleting = false) {
    if (task.busy() || (deleting ? !canDelete() : !canSave())) {
      return;
    }
    const api = p.w.client.management;
    const next = {
      id: editing()?.id || "",
      shortcut: shortcut().trim().replace(/^!/, ""),
      text: text(),
      scope: scope(),
      departmentId: department().trim(),
      tags: editing()?.tags,
    };
    void task.run(
      async (cancel) => {
        if (deleting) {
          await api.removeCanned(remove(), cancel);
        } else {
          await api.saveCanned(next, cancel);
        }
        return p.w.client.cannedResponses(query(), "", cancel);
      },
      (items) => {
        edit(null);
        results.set(items);
      },
    );
  }
  load();
  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Field
          id="snippet-query"
          value={query}
          label={t("directory.search")}
          submit={load}
          disabled={task.busy()}
        />
        <Action label={t("room.searchAction")} action={load} disabled={task.busy()} />
      </View>
      <Text style={note()}>{t("admin.snippetHint")}</Text>
      <If when={canSave()}>
        <View style={row}>
          <Field
            id="snippet-shortcut"
            label={t("admin.snippet")}
            value={shortcut}
            disabled={task.busy()}
          />
          <Field
            id="snippet-text"
            label={t("admin.snippetText")}
            value={text}
            disabled={task.busy()}
          />
        </View>
        <View style={row}>
          <Each of={["user", "department", "global"] as const}>
            {(type) => (
              <Action
                id={"snippet-scope-" + type()}
                primary={scope() === type()}
                label={t(`admin.${type()}Scope`)}
                disabled={task.busy()}
                action={() => scope.set(type())}
              />
            )}
          </Each>
          <If when={scope() === "department"}>
            <Field
              id="snippet-department"
              value={department}
              label={t("admin.department")}
              disabled={task.busy()}
            />
          </If>
          <Action
            id="snippet-save"
            primary
            label={t("admin.save")}
            disabled={
              task.busy() ||
              !/^!?[^!\s]+$/.test(shortcut().trim()) ||
              !text().trim() ||
              (scope() === "department" && !department().trim())
            }
            action={() => save()}
          />
          <If when={editing()}>
            <Action
              label={t("message.cancel")}
              disabled={task.busy()}
              action={() => edit(null)}
            />
          </If>
        </View>
      </If>
      <Feedback task={task} empty={!results().length} />
      <Each of={results()} key={(item) => item.id}>
        {(item) => (
          <View style={card()}>
            <Text style={body()}>
              !{item().shortcut} · {item().text}
            </Text>
            <View style={row}>
              <If when={canSave()}>
                <Action
                  label={t("admin.edit")}
                  disabled={task.busy()}
                  action={() => edit(item())}
                />
              </If>
              <If when={canDelete()}>
                <Action
                  id={"snippet-delete-" + item().id}
                  label={t("admin.remove")}
                  disabled={task.busy()}
                  action={() => remove.set(item().id)}
                />
                <If when={remove() === item().id}>
                  <Action
                    id="snippet-confirm"
                    primary
                    label={t("security.confirm")}
                    disabled={task.busy()}
                    action={() => save(true)}
                  />
                  <Action
                    label={t("message.cancel")}
                    disabled={task.busy()}
                    action={() => remove.set("")}
                  />
                </If>
              </If>
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

function RolePanel(p: { w: Workspace }) {
  const task = useTask();
  const api = p.w.client.management;
  const roles = signal<Role[]>([]);
  const selected = signal<Role | null>(null);
  const filter = signal("");
  const room = signal("");
  const username = signal("");
  const term = signal("");
  const showPermissions = signal(false);
  const users = signal<{ _id: string; username: string }[]>([]);
  const more = signal(false);
  const confirmation = signal<{
    kind: "role" | "permission";
    target: string;
    grant: boolean;
  } | null>(null);
  const grants = () => p.w.permissions()?.grants;
  const entries = computed(() =>
    [...(grants()?.keys() ?? [])]
      .filter((key) => key.includes(term().trim().toLowerCase()))
      .sort(),
  );
  const visibleRoles = computed(() =>
    roles().filter((role) =>
      (role.name + " " + role._id).toLowerCase().includes(filter().trim().toLowerCase()),
    ),
  );
  const scope = () => (selected()?.scope === "Subscriptions" ? room().trim() : "");
  const scopeMissing = () => selected()?.scope === "Subscriptions" && !scope();
  const limit = signal(25);
  function load(append = false) {
    const role = selected();
    confirmation.set(null);
    if (!role || scopeMissing()) {
      return;
    }
    const previous = append ? users() : [];
    if (!append) {
      more.set(false);
      users.set([]);
    }
    void task.run(
      (cancel) => api.roleMembers(role._id, scope(), previous.length, cancel),
      (result) => {
        users.set([...previous, ...result.users]);
        more.set(result.more);
      },
    );
  }

  function choose(role: Role | null) {
    task.clear();
    selected.set(role);
    users.set([]);
    more.set(false);
    showPermissions.set(false);
    confirmation.set(null);
    term.set("");
    username.set("");
    limit.set(25);
    room.set(role?.scope === "Subscriptions" ? p.w.selected() : "");
    if (role) {
      load();
    }
  }
  effect(() => {
    room();
    untracked(() => {
      confirmation.set(null);
      users.set([]);
      more.set(false);
    });
  });
  function confirm() {
    const action = confirmation();
    const role = selected();
    const rid = scope();
    if (!action || !role || task.busy() || !p.w.sitePermission("access-permissions")) {
      return;
    }
    confirmation.set(null);
    void task.run(
      async (cancel) => {
        if (action.kind === "permission") {
          await api.changePermission(action.target, role._id, action.grant, cancel);
        } else {
          await api.changeRole(role, action.target, rid, action.grant, cancel);
        }
        if (cancel.aborted) {
          return;
        }
        await p.w.refreshAccess();
        if (rid && !cancel.aborted) {
          await p.w.refreshMembership(rid);
        }
      },
      () => {
        username.set("");
        if (action.kind === "role" && p.w.sitePermission("access-permissions")) {
          load();
        }
      },
    );
  }
  void task.run(
    (cancel) => api.roles(cancel),
    (items) => roles.set(items),
  );
  return (
    <View style={{ gap: 8 }}>
      <Feedback task={task} />
      <If when={!selected()}>
        <View style={row}>
          <Field id="role-filter" value={filter} label={t("directory.search")} />
        </View>
        <View style={row}>
          <Each of={visibleRoles()} key={(role) => role._id}>
            {(role) => (
              <Action
                id={"role-select-" + role()._id}
                label={role().name || role()._id}
                tooltip={role().description}
                action={() => choose(role())}
              />
            )}
          </Each>
        </View>
      </If>
      <If when={selected()}>
        {(role) => (
          <View style={{ gap: 8 }}>
            <View style={row}>
              <Action
                label={t("admin.back")}
                disabled={task.busy()}
                action={() => choose(null)}
              />
              <Text style={{ ...body(), flex: 1 }}>
                {role().name} ·{" "}
                {role().scope === "Users"
                  ? t("admin.globalScope")
                  : t("message.roomRoles", { roles: role()._id })}
              </Text>
              <Action
                id="role-members"
                disabled={task.busy()}
                primary={!showPermissions()}
                label={t("admin.members")}
                action={() => {
                  showPermissions.set(false);
                  confirmation.set(null);
                  load();
                }}
              />
              <Action
                id="role-permissions"
                disabled={task.busy()}
                primary={showPermissions()}
                label={t("admin.permission")}
                action={() => {
                  showPermissions.set(true);
                  confirmation.set(null);
                }}
              />
            </View>
            <If when={confirmation()}>
              {(action) => (
                <View style={card()}>
                  <Text style={body()}>
                    {t("admin.permissionChange", {
                      action: t(action().grant ? "admin.grant" : "admin.deny"),
                      target: [
                        role()._id,
                        action().target,
                        action().kind === "role" ? scope() : "",
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    })}
                  </Text>
                  <View style={row}>
                    <Action
                      id="role-confirm"
                      primary
                      disabled={task.busy()}
                      label={t("security.confirm")}
                      action={confirm}
                    />
                    <Action label={t("message.cancel")} action={() => confirmation.set(null)} />
                  </View>
                </View>
              )}
            </If>
            <If when={!showPermissions()}>
              <View style={row}>
                <If when={role().scope === "Subscriptions"}>
                  <Field
                    id="role-room"
                    value={room}
                    label={t("admin.targetRoom")}
                    disabled={task.busy()}
                    submit={() => load()}
                  />
                  <Action
                    label={t("nav.refresh")}
                    disabled={task.busy() || scopeMissing()}
                    action={() => load()}
                  />
                </If>
                <Field
                  id="role-user"
                  value={username}
                  label={t("admin.actor")}
                  disabled={task.busy()}
                />
                <Action
                  id="role-grant"
                  primary
                  label={t("admin.grantRole")}
                  disabled={task.busy() || !username().trim() || scopeMissing()}
                  action={() =>
                    confirmation.set({ kind: "role", target: username().trim(), grant: true })
                  }
                />
              </View>
              <Each of={users()} key={(user) => user._id}>
                {(user) => (
                  <View style={row}>
                    <Text style={{ ...body(), flex: 1 }}>@{user().username}</Text>
                    <Action
                      id={"role-remove-" + user().username}
                      disabled={task.busy()}
                      label={t("admin.revokeRole")}
                      action={() =>
                        confirmation.set({
                          kind: "role",
                          target: user().username,
                          grant: false,
                        })
                      }
                    />
                  </View>
                )}
              </Each>
              <If when={more()}>
                <Action
                  label={t("room.loadMore")}
                  disabled={task.busy()}
                  action={() => load(true)}
                />
              </If>
            </If>
            <If when={showPermissions()}>
              <View style={row}>
                <Field id="role-permission-filter" value={term} label={t("admin.permission")} />
              </View>
              <Each of={entries().slice(0, limit())} key={(key) => key}>
                {(key) => {
                  const has = () => !!grants()?.get(key())?.includes(role()._id);
                  return (
                    <View style={row}>
                      <Text style={{ ...body(), flex: 1 }}>
                        {key()} · {grants()?.get(key())?.join(", ")}
                      </Text>
                      <Action
                        id={"permission-" + key()}
                        disabled={task.busy()}
                        label={t(has() ? "admin.deny" : "admin.grant")}
                        action={() =>
                          confirmation.set({ kind: "permission", target: key(), grant: !has() })
                        }
                      />
                    </View>
                  );
                }}
              </Each>
              <If when={entries().length > limit()}>
                <Action label={t("room.loadMore")} action={() => limit.set(limit() + 25)} />
              </If>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function AssetPanel(p: { w: Workspace; kind: AssetKind }) {
  const emoji = p.kind === "emoji";
  const task = useTask();
  const api = p.w.client.management;
  const name = signal("");
  const id = signal("");
  const aliases = signal("");
  const query = signal("");
  const filter = signal("");
  const file = signal<File | null>(null);
  const assets = signal<SiteAsset[]>([]);
  const total = signal(0);
  const confirm = signal<SiteAsset | null>(null);
  const shown = signal(30);
  const playing = signal("");
  const canChange = () => p.w.sitePermission(emoji ? "manage-emoji" : "manage-sounds");
  let player: AudioPlayer | undefined;
  function stop() {
    const live = player;
    player = undefined;
    playing.set("");
    live?.dispose();
  }
  cleanup(stop);
  function preview(sound: SiteAsset) {
    const playingSame = playing() === sound.id;
    stop();
    if (playingSame || !canChange()) {
      return;
    }
    task.error.set(null);
    try {
      if (!/^[a-zA-Z0-9_-]+$/.test(sound.id) || !/^(mp3|wav)$/i.test(sound.extension)) {
        throw new Error();
      }
      const path =
        "/custom-sounds/" +
        sound.id +
        "." +
        sound.extension +
        "?_dc=" +
        encodeURIComponent(sound.version ?? "0");
      const current = new AudioPlayer(p.w.client.base + path);
      player = current;
      playing.set(sound.id);
      const failed = () => {
        if (player !== current) {
          return;
        }
        stop();
        task.error.set({ key: "error.soundPreview" });
      };
      current.on("end", () => {
        if (player === current) {
          stop();
        }
      });
      current.on("error", failed);
      void current.play().catch(failed);
    } catch {
      stop();
      task.error.set({ key: "error.soundPreview" });
    }
  }

  function edit(item?: SiteAsset) {
    stop();
    confirm.set(null);
    name.set(item?.name ?? "");
    aliases.set(item?.aliases.join(", ") ?? "");
    id.set(item?.id ?? "");
    file.set(null);
  }

  function refresh(more = false) {
    if (!canChange()) {
      return;
    }
    if (!more) {
      filter.set(query().trim());
      shown.set(30);
      stop();
    }
    if (emoji) {
      if (more) {
        shown.update((n) => n + 30);
        return;
      }
      void task.run(
        (signal) => p.w.client.customEmojis(signal),
        (list) => {
          p.w.customEmojis.set(list);
          const needle = filter().toLowerCase();
          const found = list
            .filter(
              (a) =>
                a.id && [a.name, ...a.aliases].some((v) => v.toLowerCase().includes(needle)),
            )
            .map((a) => ({ ...a, id: a.id! }));
          assets.set(found);
          total.set(found.length);
        },
      );
    } else {
      void task.run(
        (signal) => api.sounds(more ? assets().length : 0, filter(), signal),
        (data) => {
          assets.set(more ? [...assets(), ...data.list] : data.list);
          total.set(data.total);
          shown.set(assets().length);
        },
      );
    }
  }

  function choose() {
    void task.run(
      async () => {
        const [entry] = await Picker.pickFiles({ maxSize: (emoji ? 16 : 5) * 1024 * 1024 });
        if (!entry) {
          return;
        }
        if (!entry.file) {
          throw new RequestError(0, "error.fileRead");
        }
        validateAsset(p.kind, entry.file);
        return entry.file;
      },
      (f) => {
        if (!f) {
          return;
        }
        file.set(f);
        if (!name().trim()) {
          name.set(f.name.replace(/\.[^.]+$/, ""));
        }
      },
    );
  }

  function save(remove = false) {
    if (!canChange() || task.busy()) {
      return;
    }
    const target = confirm();
    if (remove && !target) {
      return;
    }
    stop();
    void task.run(
      (cancel) =>
        remove
          ? api.deleteAsset(p.kind, target!.id, cancel)
          : api.saveAsset(p.kind, id(), name(), aliases(), file(), cancel),
      () => {
        edit();
        refresh();
      },
    );
  }
  refresh();
  return (
    <View style={{ gap: 8 }}>
      <View style={card()}>
        <Text style={note()}>{t(emoji ? "admin.emojiHint" : "admin.soundHint")}</Text>
        <View style={row}>
          <Field
            id="asset-name"
            value={name}
            disabled={task.busy()}
            label={t("admin.assetName")}
          />
          <If when={emoji}>
            <Field
              id="asset-aliases"
              value={aliases}
              disabled={task.busy()}
              label={t("admin.assetAliases")}
            />
          </If>
        </View>
        <View style={row}>
          <Action
            id="asset-file"
            label={t("admin.assetFile")}
            disabled={task.busy()}
            action={choose}
          />
          <If when={file()}>
            {(f) => <Text style={{ ...note(), flex: 1, numberOfLines: 1 }}>{f().name}</Text>}
          </If>
          <Action
            id="asset-save"
            label={t("admin.save")}
            disabled={task.busy() || !name().trim() || (!id() && !file())}
            primary
            action={() => save()}
          />
          <If when={id() || file()}>
            <Action
              id="asset-reset"
              label={t("message.cancel")}
              disabled={task.busy()}
              action={() => edit()}
            />
          </If>
        </View>
      </View>
      <View style={row}>
        <Field
          id="asset-query"
          label={t(emoji ? "admin.assetFilter" : "admin.assetName")}
          value={query}
          disabled={task.busy()}
          submit={() => {
            if (!task.busy()) {
              refresh();
            }
          }}
        />
        <Action
          id="asset-search"
          label={t("room.searchAction")}
          disabled={task.busy()}
          action={() => refresh()}
        />
      </View>
      <Feedback task={task} empty={!assets().length} />
      <Each of={assets().slice(0, shown())} key={(item) => item.id}>
        {(item) => (
          <View style={card()}>
            <View style={row}>
              <If when={emoji}>
                <Image
                  src={
                    p.w.client.base +
                    "/emoji-custom/" +
                    encodeURIComponent(item().name) +
                    "." +
                    encodeURIComponent(item().extension) +
                    "?_dc=" +
                    encodeURIComponent(item().version ?? "")
                  }
                  style={{ width: 24, height: 24, objectFit: "contain" }}
                />
              </If>
              <Text style={{ ...body(), flex: 1 }}>
                {[item().name, ...item().aliases].join(" · ")}
              </Text>
              <If when={!emoji}>
                <Action
                  id={"asset-play-" + item().name}
                  label={t(playing() === item().id ? "media.pause" : "media.play")}
                  action={() => preview(item())}
                />
              </If>
              <Action
                id={"asset-edit-" + item().name}
                label={t("admin.edit")}
                action={() => edit(item())}
                disabled={task.busy()}
              />
              <Action
                id={"asset-delete-" + item().name}
                label={t("admin.remove")}
                action={() => confirm.set(item())}
                disabled={task.busy()}
              />
            </View>
            <If when={confirm()?.id === item().id}>
              <Text style={body()}>{t("admin.assetDelete", { name: item().name })}</Text>
              <View style={row}>
                <Action
                  id="asset-confirm"
                  label={t("security.confirm")}
                  primary
                  disabled={task.busy()}
                  action={() => save(true)}
                />
                <Action
                  label={t("message.cancel")}
                  disabled={task.busy()}
                  action={() => confirm.set(null)}
                />
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={total() > shown()}>
        <Action
          id="asset-more"
          label={t("room.loadMore")}
          disabled={task.busy()}
          action={() => refresh(true)}
        />
      </If>
    </View>
  );
}

function ServerLogs(p: { w: Workspace }) {
  const task = useTask();
  const lines = signal<string[] | null>([]);
  const follow = signal(false);
  let timer: number | undefined;
  let closed = false;
  function stop() {
    clearTimeout(timer);
    follow.set(false);
  }

  async function refresh() {
    if (closed || task.busy() || !p.w.sitePermission("view-logs")) {
      return;
    }
    clearTimeout(timer);
    await task.run(
      (cancel) => p.w.client.management.serverLogs(cancel),
      (result) => lines.set(result),
    );
    if (closed) {
      return;
    }
    if (task.error()) {
      lines.set([]);
    }
    if (!lines() || task.error() || !p.w.sitePermission("view-logs")) {
      stop();
    } else if (follow()) {
      timer = setTimeout(() => void refresh(), 5000);
    }
  }
  cleanup(() => {
    closed = true;
    clearTimeout(timer);
  });
  void refresh();
  return (
    <View style={card()}>
      <View style={row}>
        <Action
          id="server-log-refresh"
          label={t("nav.refresh")}
          disabled={task.busy()}
          action={() => void refresh()}
        />
        <If when={lines() && !task.error()}>
          <Action
            id="server-log-follow"
            label={t(follow() ? "admin.logsPause" : "admin.logsFollow")}
            primary={follow()}
            disabled={task.busy() && !follow()}
            action={() => {
              if (follow()) {
                stop();
              } else {
                follow.set(true);
                void refresh();
              }
            }}
          />
        </If>
      </View>
      <Feedback task={task} empty={lines()?.length === 0} />
      <If when={!lines()}>
        <Text style={note()}>{t("admin.logsMissing")}</Text>
      </If>
      <Text style={note()}>{lines()?.join("\n") ?? ""}</Text>
    </View>
  );
}
