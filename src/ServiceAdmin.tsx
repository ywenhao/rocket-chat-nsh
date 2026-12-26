import { localStamp, formatLocalTime, localNumber } from "./language";
import { cleanup, computed, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { DateField } from "./ExportPanel";
import { validDates } from "./export";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { weekdays, scheduleStatus, type Schedule } from "./management";
import type { ServiceField, ManagementApi, AgentUser, SiteStatistics } from "./management";
import { Action } from "./ui";
import type { Workspace } from "./workspace";
import { ServiceSettings, RulePanel } from "./ServiceSettings";

import { Departments, departmentAccess } from "./Departments";

import { availableCatalogs, ServicePolicies } from "./ServicePolicies";
import type { Catalog } from "./support";

const catalogLabels = {
  tags: "catalogTags",
  sla: "catalogSla",
  priorities: "catalogPriorities",
  monitors: "catalogMonitors",
  units: "catalogUnits",
} as const;

type Mode =
  | Catalog
  | "departments"
  | "agents"
  | "managers"
  | "fields"
  | "rules"
  | "appearance"
  | "hooks"
  | "report"
  | "hours"
  | "monitor";

export function serviceAccess(w: Workspace, licensed = false) {
  return (
    (licensed && !!availableCatalogs(w).length) ||
    departmentAccess(w) ||
    w.sitePermission("view-livechat-business-hours") ||
    w.sitePermission("view-livechat-manager") ||
    (w.sitePermission("manage-livechat-agents") &&
      (w.sitePermission("transfer-livechat-guest") ||
        w.sitePermission("edit-omnichannel-contact")))
  );
}

export function ServiceAdmin(p: { w: Workspace; licensed: boolean }) {
  const view = signal<Mode | null>(null);
  const can = (grant: string) => p.w.sitePermission(grant);
  const manager = () => can("view-livechat-manager");
  const choices = () => {
    const items: { mode: Mode; label: string }[] = [];
    if (can("view-livechat-business-hours")) {
      items.push({ mode: "hours", label: t("admin.hours") });
    }

    if (departmentAccess(p.w)) {
      items.push({ mode: "departments", label: t("admin.departmentTitle") });
    }

    if (manager() && can("view-livechat-rooms")) {
      items.push(
        { mode: "monitor", label: t("admin.monitor") },
        { mode: "report", label: t("admin.serviceReport") },
      );
    }

    if (
      can("manage-livechat-agents") &&
      (can("transfer-livechat-guest") || can("edit-omnichannel-contact"))
    ) {
      items.push({ mode: "agents", label: t("admin.agents") });
    }

    if (can("manage-livechat-managers") && manager()) {
      items.push({ mode: "managers", label: t("admin.managers") });
    }

    if (manager() && can("view-l-room")) {
      items.push({ mode: "fields", label: t("admin.serviceFields") });
    }

    if (manager()) {
      items.push(
        { mode: "appearance", label: t("admin.serviceAppearance") },
        { mode: "rules", label: t("admin.serviceRules") },
        { mode: "hooks", label: t("admin.serviceHooks") },
      );
    }

    if (p.licensed) {
      for (const k of availableCatalogs(p.w)) {
        items.push({ mode: k, label: t(`admin.${catalogLabels[k]}`) });
      }
    }

    return items;
  };

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Each of={choices()} key={(item) => item.mode}>
          {(item) => (
            <Action
              id={"service-" + item().mode}
              label={item().label}
              primary={view() === item().mode}
              action={() => view.set(item().mode)}
            />
          )}
        </Each>
      </View>

      <If when={view() && choices().some((item) => item.mode === view())}>
        <Each
          of={p.licensed ? availableCatalogs(p.w).filter((k) => k === view()) : []}
          key={(k) => k}
        >
          {(kind) => <ServicePolicies w={p.w} kind={kind()} />}
        </Each>

        <If when={view() === "departments"}>
          <Departments w={p.w} />
        </If>

        <If when={view() === "hours"}>
          <BusinessHours w={p.w} />
        </If>

        <If when={view() === "monitor"}>
          <Monitor w={p.w} />
        </If>

        <If when={view() === "report"}>
          <ReportPanel w={p.w} service />
        </If>

        <If when={view() === "agents"}>
          <Operators w={p.w} role="agent" />
        </If>

        <If when={view() === "managers"}>
          <Operators w={p.w} role="manager" />
        </If>

        <If when={view() === "fields"}>
          <Fields w={p.w} />
        </If>

        <If when={view() === "rules"}>
          <RulePanel w={p.w} />
        </If>

        <If when={view() === "appearance"}>
          <ServiceSettings w={p.w} />
        </If>

        <If when={view() === "hooks"}>
          <ServiceSettings w={p.w} webhook />
        </If>
      </If>
    </View>
  );
}

function Monitor(p: { w: Workspace }) {
  const task = useTask();
  const counts = signal<Awaited<ReturnType<ManagementApi["liveTotals"]>> | null>(null);

  function refresh() {
    if (
      task.busy() ||
      !p.w.sitePermission("view-livechat-manager") ||
      !p.w.sitePermission("view-livechat-rooms")
    ) {
      return;
    }

    void task.run(
      (signal) => p.w.client.management.liveTotals(signal),
      (c) => counts.set(c),
    );
  }

  refresh();
  const timer = setInterval(refresh, 15000);

  cleanup(() => clearInterval(timer));

  return (
    <View style={card()}>
      <If when={counts()}>
        {(stats) => (
          <>
            <Text testID="service-totals" style={body()}>
              {t("admin.liveCounts", {
                queued: stats().queued,
                active: stats().active,
                closed: stats().closed,
              })}
            </Text>

            <Text style={note()}>
              {formatLocalTime(stats().time, true)} · {t("admin.monitorRefresh")}
            </Text>
          </>
        )}
      </If>

      <Feedback task={task} />
      <Action
        id="service-monitor-refresh"
        label={t("nav.refresh")}
        disabled={task.busy()}
        action={refresh}
      />
    </View>
  );
}

function localDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function ReportPanel(p: { w: Workspace; service?: boolean }) {
  const task = useTask();
  const month = new Date();
  month.setDate(month.getDate() - 29);
  const from = signal(localDay(month));
  const to = signal(localDay(new Date()));
  const department = signal("");
  const report = signal<Awaited<ReturnType<ManagementApi["serviceReports"]>> | null>(null);
  const samples = signal<SiteStatistics[] | null>(null);
  const valid = () => !!from() && !!to() && validDates(from(), to());

  function search() {
    if (task.busy() || !valid()) {
      return;
    }

    const api = p.w.client.management;
    report.set(null);
    samples.set(null);

    if (p.service) {
      void task.run(
        (cancel) => api.serviceReports(from(), to(), department().trim(), cancel),
        (r) => report.set(r),
      );
    } else {
      void task.run(
        (cancel) => api.statistics(from(), to(), cancel),
        (r) => samples.set(r),
      );
    }
  }

  search();
  const amount = (n: number) => (Number.isFinite(n) ? localNumber(n) : "—");

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <View style={{ flex: 1, minWidth: 190 }}>
          <DateField
            id="report-from"
            label={t("export.from")}
            placeholder="YYYY-MM-DD"
            value={from}
            disabled={task.busy()}
          />
        </View>

        <View style={{ flex: 1, minWidth: 190 }}>
          <DateField
            id="report-to"
            label={t("export.to")}
            placeholder="YYYY-MM-DD"
            value={to}
            disabled={task.busy()}
          />
        </View>
      </View>

      <View style={row}>
        <If when={p.service}>
          <Field
            id="report-department"
            label={t("admin.department")}
            value={department}
            disabled={task.busy()}
            submit={search}
          />
        </If>

        <Action
          primary
          id="report-search"
          label={t("room.searchAction")}
          disabled={task.busy() || !valid()}
          action={search}
        />
      </View>

      <Feedback task={task} empty={samples()?.length === 0 || report()?.matched === 0} />

      <If when={report()}>
        {(item) => (
          <View style={card()}>
            <Text style={note()}>
              {t("admin.reportScope", {
                from: item().from,
                to: item().to,
                department: item().department || t("admin.allUnits"),
              })}
            </Text>

            <Text style={body()}>
              {t("admin.reportTotals", {
                total: amount(item().counts.Total_conversations),
                open: amount(item().counts.Open_conversations),
                held: amount(item().counts.On_Hold_conversations),
                messages: amount(item().counts.Total_messages),
                visitors: amount(item().counts.Total_visitors),
              })}
            </Text>

            <Text testID="report-sample" style={note()}>
              {t("admin.reportSample", { rows: item().items.length, count: item().matched })}
            </Text>

            <If when={item().matched !== item().counts.Total_conversations}>
              <Text style={note()}>{t("admin.checkTotal")}</Text>
            </If>

            <Each of={item().items} key={(r) => r.id}>
              {(r) => (
                <Text style={body()}>
                  {[r().name, r().agent, r().created ? localStamp(r().created!) : ""]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              )}
            </Each>
          </View>
        )}
      </If>

      <Each of={samples() ?? []} key={(r) => r.createdAt}>
        {(r) => (
          <View style={card()}>
            <Text style={note()}>{localStamp(r().createdAt)}</Text>
            <Text testID="usage-counts" style={body()}>
              {t("admin.usageSummary", {
                users: amount(r().totalUsers),
                active: amount(r().activeUsers),
                online: amount(r().onlineUsers),
                rooms: amount(r().totalRooms),
                messages: amount(r().totalMessages),
              })}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}

function Operators(p: { w: Workspace; role: "agent" | "manager" }) {
  const task = useTask();
  const input = signal("");
  const filter = signal("");
  const only = signal(false);
  const users = signal<AgentUser[]>([]);
  const total = signal(0);
  const pending = signal<{ username: string; removeId?: string } | null>(null);
  const agent = p.role === "agent";
  const can = () =>
    p.w.sitePermission(agent ? "manage-livechat-agents" : "manage-livechat-managers");
  const api = p.w.client.management;
  let applied = "";

  function load(more = false) {
    if (!can()) {
      return;
    }

    if (!more) {
      applied = filter().trim();
      users.set([]);
      total.set(0);
    }

    void task.run(
      (cancel) => api.operators(p.role, applied, only(), users().length, cancel),
      (res) => {
        users.update((list) => {
          const seen = new Set(list.map((u) => u._id));
          const merged = list.slice();

          for (const u of res.users) {
            if (!seen.has(u._id)) {
              seen.add(u._id);
              merged.push(u);
            }
          }

          return merged;
        });
        total.set(res.total);
      },
    );
  }

  function submit() {
    const change = pending();
    if (!change || !can() || task.busy()) {
      return;
    }

    void task.run(
      (cancel) =>
        api.assignOperator(
          p.role,
          change.removeId || change.username,
          !!change.removeId,
          cancel,
        ),
      () => {
        input.set("");
        pending.set(null);
        load();
      },
    );
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Field
          id="operator-filter"
          label={t("admin.assetName")}
          value={filter}
          disabled={task.busy()}
          submit={() => {
            if (!task.busy()) {
              load();
            }
          }}
        />

        <If when={agent}>
          <Action
            id="operator-available"
            label={t("admin.availableOnly")}
            primary={only()}
            disabled={task.busy()}
            action={() => {
              only.set(!only());
              load();
            }}
          />
        </If>

        <Action
          id="operator-query"
          label={t("room.searchAction")}
          disabled={task.busy()}
          action={() => load()}
        />
      </View>

      <View style={row}>
        <Field
          id="operator-name"
          label={t("admin.actor")}
          value={input}
          disabled={task.busy()}
        />

        <Action
          id="operator-assign"
          label={t("admin.assign")}
          primary
          disabled={!input().trim() || task.busy()}
          action={() => pending.set({ username: input().trim() })}
        />
      </View>

      <If when={pending()}>
        {(change) => (
          <View style={card()}>
            <Text style={body()}>
              {t("admin.confirmAssignment", {
                action: t(change().removeId ? "admin.unassign" : "admin.assign"),
                name: change().username,
                role: t(agent ? "admin.agents" : "admin.managers"),
              })}
            </Text>

            <View style={row}>
              <Action
                id="operator-confirm"
                primary
                disabled={task.busy()}
                label={t("security.confirm")}
                action={submit}
              />

              <Action
                disabled={task.busy()}
                label={t("message.cancel")}
                action={() => pending.set(null)}
              />
            </View>
          </View>
        )}
      </If>

      <Feedback task={task} empty={!users().length} />

      <Each of={users()} key={(u) => u._id}>
        {(user) => (
          <View style={{ ...card(), ...row }}>
            <Text style={{ ...body(), flex: 1 }}>
              {[user().name, "@" + user().username, user().status, user().statusLivechat]
                .filter(Boolean)
                .join(" · ")}
            </Text>

            <Action
              id={"operator-remove-" + user().username}
              label={t("admin.unassign")}
              disabled={task.busy()}
              action={() => pending.set({ username: user().username, removeId: user()._id })}
            />
          </View>
        )}
      </Each>

      <If when={total() > users().length}>
        <Action label={t("room.loadMore")} disabled={task.busy()} action={() => load(true)} />
      </If>
    </View>
  );
}

function Fields(p: { w: Workspace }) {
  const api = p.w.client.management;
  const task = useTask();
  const fields = signal<ServiceField[]>([]);
  const total = signal(0);
  const editing = signal<ServiceField | null>(null);
  const deleting = signal<ServiceField | null>(null);
  const key = signal("");
  const label = signal("");
  const choices = signal("");
  const required = signal(false);
  const visible = signal(false);
  const searchable = signal(false);
  const shared = signal(false);
  const room = signal(false);
  const select = signal(false);
  const validId = () => /^[a-z0-9_-]+$/i.test(key().trim());
  const valid = () => validId() && !!label().trim() && (!select() || !!choices().trim());

  function load(more = false) {
    if (!more) {
      fields.set([]);
      total.set(0);
    }

    void task.run(
      (cancel) => api.serviceFields(fields().length, cancel),
      (r) => {
        fields.update((list) => [...list, ...r.customFields]);
        total.set(r.total);
      },
    );
  }

  function edit(f?: ServiceField) {
    deleting.set(null);
    editing.set(f ?? null);
    key.set(f?._id ?? "");
    label.set(f?.label ?? "");
    choices.set(f?.options ?? "");
    required.set(!!f?.required);
    visible.set(f?.visibility === "visible");
    searchable.set(!!f?.searchable);
    shared.set(!!f?.public);
    room.set(f?.scope === "room");
    select.set(f?.type === "select");
  }

  function apply(remove = false) {
    const target = deleting();

    if (
      task.busy() ||
      !p.w.sitePermission("view-livechat-manager") ||
      (remove ? !target : !valid())
    ) {
      return;
    }

    const field: ServiceField = {
      ...editing(),
      _id: key().trim(),
      label: label().trim(),
      type: select() ? "select" : "input",
      options: select() ? choices().trim() : "",
      scope: room() ? "room" : "visitor",
      visibility: visible() ? "visible" : "hidden",
      required: required(),
      searchable: searchable(),
      public: shared(),
    };

    void task.run(
      (cancel) =>
        remove
          ? api.removeField(target!._id, cancel)
          : api.storeField(field, !editing(), cancel),
      () => {
        edit();
        load();
      },
    );
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <View style={card()}>
        <View style={row}>
          <Field
            id="service-field-id"
            label={t("admin.fieldKey")}
            value={key}
            disabled={!!editing() || task.busy()}
          />

          <Field
            id="service-field-label"
            label={t("admin.fieldLabel")}
            value={label}
            disabled={task.busy()}
          />
        </View>

        <If when={key() && !validId()}>
          <Text style={note()}>{t("admin.invalidField")}</Text>
        </If>

        <View style={row}>
          <Action
            id="service-field-scope"
            label={t(room() ? "admin.fieldRoom" : "admin.fieldVisitor")}
            disabled={task.busy()}
            action={() => room.set(!room())}
          />

          <Action
            id="service-field-type"
            label={t(select() ? "admin.fieldSelect" : "admin.fieldInput")}
            disabled={task.busy()}
            action={() => select.set(!select())}
          />

          <Action
            id="service-field-required"
            label={t("admin.fieldRequired")}
            primary={required()}
            disabled={task.busy()}
            action={() => required.set(!required())}
          />

          <Action
            id="service-field-visibility"
            label={t("admin.fieldVisible")}
            primary={visible()}
            disabled={task.busy()}
            action={() => visible.set(!visible())}
          />

          <Action
            label={t("admin.fieldSearch")}
            primary={searchable()}
            disabled={task.busy()}
            action={() => searchable.set(!searchable())}
          />

          <Action
            label={t("admin.fieldPublic")}
            primary={shared()}
            disabled={task.busy()}
            action={() => shared.set(!shared())}
          />
        </View>

        <If when={select()}>
          <View style={row}>
            <Field
              id="service-field-options"
              label={t("admin.fieldChoices")}
              disabled={task.busy()}
              value={choices}
            />
          </View>
        </If>

        <View style={row}>
          <Action
            id="service-field-save"
            primary
            label={t("admin.save")}
            disabled={task.busy() || !valid()}
            action={() => apply()}
          />

          <Action label={t("message.cancel")} disabled={task.busy()} action={() => edit()} />
        </View>
      </View>

      <Feedback task={task} empty={!fields().length} />

      <Each of={fields()} key={(f) => f._id}>
        {(f) => (
          <View style={card()}>
            <Text style={body()}>
              {[
                f().label,
                f()._id,
                t(f().scope === "visitor" ? "admin.fieldVisitor" : "admin.fieldRoom"),
                f().required ? t("admin.fieldRequired") : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>

            <View style={row}>
              <Action
                id={"field-edit-" + f()._id}
                label={t("admin.edit")}
                disabled={task.busy() || !["input", "select"].includes(f().type || "input")}
                action={() => edit(f())}
              />

              <Action
                id={"field-remove-" + f()._id}
                label={t("admin.remove")}
                disabled={task.busy()}
                action={() => deleting.set(f())}
              />
            </View>

            <If when={deleting()?._id === f()._id}>
              <Text style={note()}>{t("admin.assetDelete", { name: f().label })}</Text>

              <View style={row}>
                <Action
                  id="service-field-remove"
                  primary
                  label={t("security.confirm")}
                  disabled={task.busy()}
                  action={() => apply(true)}
                />

                <Action
                  label={t("message.cancel")}
                  disabled={task.busy()}
                  action={() => deleting.set(null)}
                />
              </View>
            </If>
          </View>
        )}
      </Each>

      <If when={fields().length < total()}>
        <Action disabled={task.busy()} label={t("room.loadMore")} action={() => load(true)} />
      </If>
    </View>
  );
}

function BusinessHours(p: { w: Workspace }) {
  const task = useTask();
  const original = signal<Schedule | null>(null);
  const zone = signal("");
  const active = signal(false);
  const saved = signal(false);
  const now = signal(Date.now());
  const rows = weekdays.map((day) => ({
    day,
    open: signal(false),
    start: signal(""),
    finish: signal(""),
  }));

  const draft = (): Schedule => ({
    ...original()!,
    timezone: zone().trim(),
    active: active(),
    days: rows.map((d) => ({
      day: d.day,
      open: d.open(),
      start: d.start().trim(),
      finish: d.finish().trim(),
    })),
  });

  const status = computed(() => (original() ? scheduleStatus(draft(), new Date(now())) : null));
  const changed = () => JSON.stringify(draft()) !== JSON.stringify(original());
  const canEdit = () =>
    p.w.sitePermission("view-livechat-business-hours") &&
    p.w.sitePermission("view-livechat-manager");

  function run(save = false) {
    const old = original();

    if (
      task.busy() ||
      !p.w.sitePermission("view-livechat-business-hours") ||
      (save && (!old || !canEdit() || status() === null || !changed()))
    ) {
      return;
    }

    const api = p.w.client.management;
    saved.set(false);
    void task.run(
      (cancel) =>
        save && old ? api.saveBusinessHours(old, draft(), cancel) : api.businessHours(cancel),
      (data) => {
        zone.set(data.timezone);
        active.set(data.active);
        data.days.forEach((day, i) => {
          rows[i].open.set(day.open);
          rows[i].start.set(day.start);
          rows[i].finish.set(day.finish);
        });

        original.set(data);
        saved.set(save);
      },
    );
  }

  const locked = () => task.busy() || !canEdit();
  run();
  const timer = setInterval(() => now.set(Date.now()), 15000);

  cleanup(() => clearInterval(timer));

  return (
    <View style={card()}>
      <Text style={note()}>{t("admin.hoursHint")}</Text>

      <If when={original()}>
        <View style={row}>
          <Action
            id="hours-active"
            label={t(active() ? "admin.hoursActive" : "admin.hoursInactive")}
            primary={active()}
            disabled={locked()}
            action={() => active.set(!active())}
          />

          <Field
            id="hours-zone"
            label={t("admin.hoursZone")}
            value={zone}
            disabled={locked()}
          />
        </View>

        <Each of={rows} key={(d) => d.day}>
          {(d) => (
            <View style={row}>
              <Action
                id={"hours-" + d().day}
                label={
                  t(`admin.${d().day}`) +
                  " · " +
                  t(d().open() ? "admin.dayOpen" : "admin.dayClosed")
                }
                primary={d().open()}
                disabled={locked()}
                action={() => d().open.set(!d().open())}
              />

              <Field
                id={"start-" + d().day}
                label={t("admin.hoursStart")}
                value={d().start}
                disabled={locked()}
              />

              <Text style={note()}>–</Text>
              <Field
                id={"finish-" + d().day}
                label={t("admin.hoursEnd")}
                value={d().finish}
                disabled={locked()}
              />
            </View>
          )}
        </Each>

        <Text style={body()}>
          {t(
            status() === null
              ? "admin.hoursInvalid"
              : status()
                ? "admin.hoursPreview"
                : "admin.hoursAway",
          )}
        </Text>

        <If when={saved() && !changed()}>
          <Text style={note()}>{t("admin.hoursSaved")}</Text>
        </If>

        <If when={canEdit()}>
          <Action
            id="hours-save"
            label={t("admin.save")}
            primary
            disabled={task.busy() || status() === null || !changed()}
            action={() => run(true)}
          />
        </If>
      </If>

      <Feedback task={task} />
      <Action
        id="hours-refresh"
        label={t("nav.refresh")}
        disabled={task.busy()}
        action={() => run()}
      />
    </View>
  );
}
