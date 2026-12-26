import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { Action } from "./ui";
import type { Department, DepartmentMember, DepartmentSettings } from "./management";
import type { Workspace } from "./workspace";

export function departmentAccess(w: Workspace) {
  return (
    (w.sitePermission("view-livechat-departments") || w.sitePermission("view-l-room")) &&
    (w.sitePermission("manage-livechat-departments") ||
      w.sitePermission("add-livechat-department-agents"))
  );
}

const flags = [
  ["enabled", "enabled"],
  ["showOnRegistration", "depRegistration"],
  ["showOnOfflineForm", "depOffline"],
  ["allowReceiveForwardOffline", "depForward"],
  ["requestTagBeforeClosingChat", "depRequireTags"],
] as const;

type Flag = (typeof flags)[number][0];
type Change =
  | { kind: "save"; data: DepartmentSettings }
  | { kind: "archive"; department: Department }
  | { kind: "member"; member: DepartmentMember; remove: boolean };

export function Departments(p: { w: Workspace }) {
  const api = p.w.client.management;
  const task = useTask();
  const manager = () => p.w.sitePermission("manage-livechat-departments");
  const list = signal<Department[]>([]);
  const total = signal(0);
  const archived = signal(false);
  const query = signal("");
  let search = "";
  const selected = signal<Department | null>(null);
  const editing = signal(false);
  const name = signal("");
  const email = signal("");
  const description = signal("");
  const tags = signal("");
  const settings = signal<Partial<Record<Flag, boolean>>>({});
  const members = signal<DepartmentMember[]>([]);
  const count = signal(0);
  const lookup = signal("");
  const candidates = signal<DepartmentMember[]>([]);
  const pending = signal<Change | null>(null);
  const stale = signal(false);
  const locked = () => task.busy() || !!pending();
  const parsedTags = () => [
    ...new Set(
      tags()
        .split(/[,，]/u)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];

  const valid = () =>
    !!name().trim() &&
    /^[^\s@]+@[^\s@]+$/.test(email().trim()) &&
    (!settings().requestTagBeforeClosingChat || parsedTags().length > 0);

  function load(more = false) {
    if (!more) {
      list.set([]);
      total.set(0);
      search = query().trim();
    }

    stale.set(false);
    pending.set(null);
    selected.set(null);
    editing.set(false);
    void task.run(
      (signal) => api.departments(search, archived(), list().length, signal),
      (page) => {
        list.update((old) => {
          const seen = new Set(old.map((d) => d._id));
          const merged = old.slice();

          for (const dept of page.departments) {
            if (!seen.has(dept._id)) {
              seen.add(dept._id);
              merged.push(dept);
            }
          }

          return merged;
        });
        total.set(page.total);
      },
    );
  }

  function populate(dept: Department | null) {
    selected.set(dept);
    editing.set(true);
    pending.set(null);
    stale.set(false);
    name.set(dept?.name ?? "");
    email.set(dept?.email ?? "");
    description.set(dept?.description ?? "");
    tags.set(dept?.chatClosingTags?.join(", ") ?? "");
    settings.set(Object.fromEntries(flags.map(([key]) => [key, !!dept?.[key]])));
    members.set([]);
    count.set(0);
    lookup.set("");
    candidates.set([]);
  }

  function loadMembers(dept: Department, more = false) {
    const offset = more ? members().length : 0;
    void task.run(
      (signal) => api.departmentMembers(dept._id, offset, signal),
      (page) => {
        const base = more ? members() : [];
        const seen = new Set(base.map((m) => m.agentId));
        const merged = base.slice();

        for (const m of page.agents) {
          if (!seen.has(m.agentId)) {
            seen.add(m.agentId);
            merged.push(m);
          }
        }

        members.set(merged);
        count.set(page.total);
      },
    );
  }

  function open(dept: Department) {
    void task.run(
      (cancel) => api.department(dept._id, cancel),
      (item) => {
        populate(item);
        loadMembers(item);
      },
    );
  }

  function find() {
    const term = lookup().trim();
    if (!term || !selected() || locked()) {
      return;
    }

    candidates.set([]);
    void task.run(
      (signal) => api.operators("agent", term, false, 0, signal),
      (page) => {
        candidates.set(
          page.users
            .filter(
              (user) =>
                user._id && user.username && !members().some((m) => m.agentId === user._id),
            )
            .map((u) => ({ agentId: u._id, username: u.username })),
        );
      },
    );
  }

  function save() {
    if (!manager() || !valid() || locked()) {
      return;
    }

    pending.set({
      kind: "save",
      data: {
        name: name().trim(),
        email: email().trim(),
        description: description().trim(),
        enabled: !!settings().enabled,
        showOnRegistration: !!settings().showOnRegistration,
        showOnOfflineForm: !!settings().showOnOfflineForm,
        allowReceiveForwardOffline: !!settings().allowReceiveForwardOffline,
        chatClosingTags: parsedTags(),
        requestTagBeforeClosingChat: !!settings().requestTagBeforeClosingChat,
      },
    });
  }

  function apply() {
    const change = pending();
    const dept = selected();
    if (!change || task.busy() || !departmentAccess(p.w)) {
      return;
    }

    pending.set(null);

    if (change.kind === "member") {
      if (!dept || dept.archived) {
        return;
      }

      void task.run(
        (signal) => api.changeDepartmentMember(dept._id, change.member, change.remove, signal),
        () => {
          lookup.set("");
          candidates.set([]);
          loadMembers(dept);
        },
      );
    } else if (manager()) {
      if (change.kind === "save") {
        void task.run(
          (signal) => api.saveDepartment(dept, change.data, signal),
          (ok) => {
            if (ok) {
              load();
            } else {
              stale.set(true);
            }
          },
        );
      } else {
        void task.run(
          (signal) => api.archiveDepartment(change.department._id, !archived(), signal),
          () => load(),
        );
      }
    }
  }

  load();

  return (
    <View style={{ gap: 8 }}>
      <If when={!editing()}>
        <View style={row}>
          <Field
            id="dep-filter"
            label={t("admin.departmentTitle")}
            value={query}
            disabled={locked()}
            submit={() => load()}
          />

          <Action
            id="dep-search"
            label={t("nav.refresh")}
            action={() => load()}
            disabled={locked()}
          />

          <Action
            id="dep-archived"
            label={t("admin.depArchived")}
            primary={archived()}
            disabled={locked()}
            action={() => {
              archived.set(!archived());
              load();
            }}
          />

          <If when={manager() && !archived()}>
            <Action
              id="dep-new"
              label={t("admin.add")}
              primary
              disabled={locked()}
              action={() => populate(null)}
            />
          </If>
        </View>

        <Each of={list()} key={(d) => d._id}>
          {(dept) => (
            <View style={card()}>
              <View style={row}>
                <Text style={{ ...body(), flex: 1 }}>
                  {dept().name} · {t(dept().enabled ? "admin.enabled" : "admin.disabled")}
                </Text>

                <If when={!archived()}>
                  <Action
                    id={"dep-open-" + dept().name}
                    label={t("admin.departmentTitle")}
                    disabled={locked()}
                    action={() => open(dept())}
                  />
                </If>

                <If when={manager()}>
                  <Action
                    id={"dep-archive-" + dept().name}
                    label={t(archived() ? "admin.depRestore" : "admin.depArchive")}
                    disabled={locked()}
                    action={() => pending.set({ kind: "archive", department: dept() })}
                  />
                </If>
              </View>

              <View selectable>
                <Text style={note()}>
                  {dept()._id} · {dept().email}
                </Text>
              </View>
            </View>
          )}
        </Each>

        <If when={list().length < total()}>
          <Action label={t("room.loadMore")} disabled={locked()} action={() => load(true)} />
        </If>
      </If>

      <If when={editing()}>
        <Action
          id="dep-back"
          label={t("admin.back")}
          action={() => load()}
          disabled={locked()}
        />

        <If when={manager()} else={<Text style={body()}>{selected()?.name}</Text>}>
          <View style={card()}>
            <View style={row}>
              <Field
                id="dep-name"
                value={name}
                label={t("admin.departmentTitle")}
                disabled={locked()}
              />

              <Field
                id="dep-email"
                value={email}
                label={t("admin.depEmail")}
                disabled={locked()}
              />
            </View>

            <View style={row}>
              <Field
                id="dep-description"
                value={description}
                label={t("admin.ruleDescription")}
                disabled={locked()}
              />

              <Field
                id="dep-tags"
                value={tags}
                label={t("admin.depTags")}
                disabled={locked()}
              />
            </View>

            <View style={row}>
              <Each of={flags}>
                {(item) => (
                  <Action
                    id={"dep-" + item()[0]}
                    label={t(`admin.${item()[1]}`)}
                    disabled={locked()}
                    primary={!!settings()[item()[0]]}
                    action={() =>
                      settings.update((prev) => ({ ...prev, [item()[0]]: !prev[item()[0]] }))
                    }
                  />
                )}
              </Each>
            </View>

            <Action
              id="dep-save"
              label={t("admin.save")}
              primary
              disabled={locked() || !valid() || stale()}
              action={save}
            />
          </View>
        </If>

        <If when={selected()}>
          {(dept) => (
            <View style={card()}>
              <Text style={body()}>
                {t("admin.agents")} · {count()}
              </Text>

              <View style={row}>
                <Field
                  id="dep-agent"
                  label={t("admin.actor")}
                  value={lookup}
                  submit={find}
                  disabled={locked()}
                />

                <Action
                  id="dep-find"
                  label={t("admin.depFind")}
                  disabled={locked() || !lookup().trim()}
                  action={find}
                />
              </View>

              <Each of={candidates()} key={(m) => m.agentId}>
                {(m) => (
                  <Action
                    id={"dep-add-" + m().username}
                    label={t("admin.add") + " @" + m().username}
                    disabled={locked()}
                    action={() => pending.set({ kind: "member", member: m(), remove: false })}
                  />
                )}
              </Each>

              <Each of={members()} key={(m) => m.agentId}>
                {(m) => (
                  <View style={row}>
                    <Text style={{ ...body(), flex: 1 }}>@{m().username}</Text>
                    <Action
                      id={"dep-remove-" + m().username}
                      label={t("admin.remove")}
                      disabled={locked()}
                      action={() => pending.set({ kind: "member", member: m(), remove: true })}
                    />
                  </View>
                )}
              </Each>

              <If when={members().length < count()}>
                <Action
                  label={t("room.loadMore")}
                  disabled={locked()}
                  action={() => loadMembers(dept(), true)}
                />
              </If>
            </View>
          )}
        </If>
      </If>

      <Feedback task={task} empty={!editing() && !list().length} />
      <If when={stale()}>
        <Text style={note()}>{t("admin.changedSettings")}</Text>
      </If>

      <If when={pending()}>
        {(change) => {
          const summary = () => {
            const action = change();

            if (action.kind === "member") {
              return [
                selected()?.name,
                t(action.remove ? "admin.remove" : "admin.add"),
                "@" + action.member.username,
              ].join(" · ");
            }

            if (action.kind === "archive") {
              return [
                action.department.name,
                t(archived() ? "admin.depRestore" : "admin.depArchive"),
              ].join(" · ");
            }

            return [
              action.data.name,
              action.data.email,
              t(action.data.enabled ? "admin.enabled" : "admin.disabled"),
            ].join(" · ");
          };

          return (
            <View style={card()}>
              <Text style={body()}>{summary()}</Text>

              <View style={row}>
                <Action id="dep-confirm" label={t("security.confirm")} primary action={apply} />
                <Action label={t("message.cancel")} action={() => pending.set(null)} />
              </View>
            </View>
          );
        }}
      </If>
    </View>
  );
}
