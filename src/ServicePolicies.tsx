import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";
import { Action } from "./ui";
import {
  supportGrants,
  type Catalog,
  type Entry,
  type UnitMonitor,
  type RecordChange,
} from "./support";
import type { Workspace } from "./workspace";
import { localStamp } from "./language";
import type { LivechatInquiry } from "./protocol";

const catalogs = Object.keys(supportGrants) as Catalog[];

export function availableCatalogs(w: Workspace) {
  return catalogs.filter(
    (k) =>
      w.sitePermission(supportGrants[k]) &&
      (k !== "units" || w.sitePermission(supportGrants.monitors)),
  );
}

function caption(entry: Entry) {
  const name = entry.name || entry.i18n || entry.username || entry._id;

  if (entry.username) {
    return "@" + entry.username;
  }

  if (entry.dueTimeInMinutes) {
    return name + " · " + t("admin.slaMinutes", { minutes: String(entry.dueTimeInMinutes) });
  }

  if (entry.sortItem) {
    return String(entry.sortItem) + " · " + name;
  }

  return name;
}

export function ServicePolicies(p: { w: Workspace; kind: Catalog }) {
  const api = p.w.client.management.support;
  const task = useTask();
  const choiceTask = useTask();
  const kind = p.kind;
  const list = signal<Entry[]>([]);
  const total = signal(0);
  const id = signal("");
  const name = signal("");
  const description = signal("");
  const minutes = signal("");
  const departments = signal("");
  const visibility = signal<"public" | "private">("private");
  const monitors = signal<UnitMonitor[]>([]);
  const choices = signal<Entry[]>([]);
  const available = signal(0);
  const pending = signal<{ remove: Entry } | { save: RecordChange } | null>(null);
  const locked = () => !!pending() || task.busy();
  const scopes = () => [
    ...new Set(
      departments()
        .trim()
        .split(/[\s,，]+/u)
        .filter(Boolean),
    ),
  ];

  function clear() {
    id.set("");
    name.set("");
    description.set("");
    minutes.set("");
    departments.set("");
    visibility.set("private");
    monitors.set([]);
    pending.set(null);
  }

  function mergeEntries(old: Entry[], next: Entry[]) {
    const seen = new Set(old.map((item) => item._id));
    const merged = old.slice();

    for (const item of next) {
      if (!seen.has(item._id)) {
        seen.add(item._id);
        merged.push(item);
      }
    }

    return merged;
  }

  function load(more = false) {
    if (!more) {
      clear();
      list.set([]);
      total.set(0);
      choices.set([]);
      available.set(0);
    }

    void task.run(
      (cancel) => api.list(kind, list().length, cancel),
      (page) => {
        list.update((old) => mergeEntries(old, page.items));
        total.set(page.total);
      },
    );
  }

  function loadChoices() {
    void choiceTask.run(
      (cancel) => api.list("monitors", choices().length, cancel),
      (page) => {
        choices.update((old) => mergeEntries(old, page.items));
        available.set(page.total);
      },
    );
  }

  function edit(item: Entry) {
    clear();
    const setValues = () => {
      id.set(item._id);
      name.set(item.name ?? "");
      description.set(item.description ?? "");
      minutes.set(String(item.dueTimeInMinutes ?? ""));
      visibility.set(item.visibility ?? "private");
    };

    if (kind === "units") {
      void task.run(
        (cancel) => api.unitScope(item, cancel),
        (scope) => {
          setValues();
          monitors.set(scope.monitors);
          departments.set(scope.departments.join(", "));
        },
      );
    } else {
      setValues();
      departments.set(item.departments?.join(", ") ?? "");
    }
  }

  function valid() {
    if (!name().trim()) {
      return false;
    }

    if (kind === "priorities") {
      return !!id();
    }

    if (kind === "units" && (!monitors().length || !scopes().length)) {
      return false;
    }

    if (kind === "tags" || kind === "units") {
      return scopes().every((d) => /^[\w-]+$/.test(d));
    }

    return (
      kind !== "sla" ||
      (/^[1-9]\d*$/.test(minutes()) && Number.isSafeInteger(Number(minutes())))
    );
  }

  function prepare() {
    if (!valid() || locked()) {
      return;
    }

    pending.set({
      save: {
        id: id() || undefined,
        name: name().trim(),
        description: description().trim(),
        minutes: Number(minutes()),
        departments: scopes(),
        monitors: monitors(),
        visibility: visibility(),
      },
    });
  }

  function confirm() {
    const op = pending();
    if (!op || task.busy() || !availableCatalogs(p.w).includes(kind)) {
      return;
    }

    pending.set(null);
    void task.run(
      (cancel) =>
        "remove" in op ? api.remove(kind, op.remove, cancel) : api.save(kind, op.save, cancel),
      () => load(),
    );
  }

  const reset = () => t(kind === "priorities" ? "admin.resetPriority" : "admin.remove");
  load();

  return (
    <View style={{ gap: 7 }}>
      <If when={kind !== "priorities" || !!id()}>
        <View style={card()}>
          <View style={row}>
            <Field
              id="policy-name"
              label={t(kind === "monitors" ? "admin.actor" : "admin.assetName")}
              value={name}
              disabled={locked()}
            />

            <If when={kind === "sla" || kind === "tags"}>
              <Field
                id="policy-desc"
                label={t("admin.ruleDescription")}
                value={description}
                disabled={locked()}
              />
            </If>

            <If when={kind === "sla"}>
              <Field
                id="policy-minutes"
                label={t("admin.slaTime")}
                value={minutes}
                disabled={locked()}
              />
            </If>
          </View>

          <If when={kind === "units" || kind === "tags"}>
            <Text style={note()}>
              {t(kind === "units" ? "admin.unitScope" : "admin.tagScope")}
            </Text>

            <View style={row}>
              <Field
                id="policy-departments"
                label={t("admin.scopeIds")}
                value={departments}
                disabled={locked()}
              />
            </View>
          </If>

          <If when={kind === "units"}>
            <View style={row}>
              <Action
                id="policy-visibility"
                disabled={locked()}
                primary={visibility() === "private"}
                label={t(visibility() === "private" ? "admin.unitPrivate" : "admin.unitPublic")}
                action={() => visibility.set(visibility() === "private" ? "public" : "private")}
              />

              <Each of={monitors()} key={(m) => m.monitorId}>
                {(m) => (
                  <Action
                    id={"monitor-remove-" + m().username}
                    disabled={locked()}
                    label={"− @" + m().username}
                    action={() =>
                      monitors.update((old) => old.filter((x) => x.monitorId !== m().monitorId))
                    }
                  />
                )}
              </Each>
            </View>

            <View style={row}>
              <If when={!choices().length || choices().length < available()}>
                <Action
                  id="monitor-list"
                  disabled={locked() || choiceTask.busy()}
                  label={t("admin.catalogMonitors")}
                  action={loadChoices}
                />
              </If>

              <Each
                of={choices().filter(
                  (m) => !!m.username && !monitors().some((u) => u.monitorId === m._id),
                )}
                key={(m) => m._id}
              >
                {(m) => (
                  <Action
                    id={"monitor-add-" + m().username}
                    label={"+ @" + m().username}
                    disabled={locked()}
                    action={() =>
                      monitors.update((old) => [
                        ...old,
                        { monitorId: m()._id, username: m().username! },
                      ])
                    }
                  />
                )}
              </Each>
            </View>
          </If>

          <View style={row}>
            <Action
              id="policy-save"
              disabled={locked() || !valid()}
              primary
              label={t("admin.save")}
              action={prepare}
            />

            <Action label={t("message.cancel")} disabled={locked()} action={clear} />
          </View>
        </View>
      </If>

      <If when={pending()}>
        {(action) => {
          const summary = () => {
            const op = action();
            if ("remove" in op) {
              return [reset(), caption(op.remove)].join(" · ");
            }

            const data = op.save;
            return [
              t("admin.save"),
              data.name,
              kind === "sla" ? t("admin.slaMinutes", { minutes: String(data.minutes) }) : "",
              kind === "units" ? data.visibility : "",
              ...data.departments,
              ...data.monitors.map((m) => "@" + m.username),
            ]
              .filter(Boolean)
              .join(" · ");
          };

          return (
            <View style={card()}>
              <Text style={body()}>{summary()}</Text>

              <View style={row}>
                <Action
                  id="policy-confirm"
                  primary
                  label={t("security.confirm")}
                  action={confirm}
                />

                <Action label={t("message.cancel")} action={() => pending.set(null)} />
              </View>
            </View>
          );
        }}
      </If>

      <Feedback task={task} empty={!list().length} />

      <Each of={list()} key={(item) => item._id}>
        {(item) => (
          <View style={card()}>
            <View style={row}>
              <Text style={{ ...body(), flex: 1 }}>{caption(item())}</Text>

              <If when={kind !== "monitors"}>
                <Action
                  id={"policy-edit-" + item()._id}
                  label={t("admin.edit")}
                  action={() => edit(item())}
                  disabled={locked()}
                />
              </If>

              <Action
                id={"policy-remove-" + item()._id}
                label={reset()}
                action={() => pending.set({ remove: item() })}
                disabled={locked()}
              />
            </View>

            <Text style={note()}>
              {[item().description, item().visibility, ...(item().departments ?? [])]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
        )}
      </Each>

      <If when={list().length < total()}>
        <Action disabled={locked()} label={t("room.loadMore")} action={() => load(true)} />
      </If>
    </View>
  );
}

export function QueuePolicy(p: {
  w: Workspace;
  item: LivechatInquiry;
  updated: () => Promise<void>;
}) {
  const api = p.w.client.management.support;
  const task = useTask();
  const mode = signal<"priorities" | "sla" | null>(null);
  const rows = signal<Entry[]>([]);
  const total = signal(0);

  function open(kind: "sla" | "priorities", more = false) {
    if (!more) {
      rows.set([]);
      total.set(0);
      mode.set(kind);
    }

    void task.run(
      (cancel) => api.list(kind, rows().length, cancel),
      (page) => {
        rows.update((old) => [...old, ...page.items]);
        total.set(page.total);
      },
    );
  }

  function choose(id: string) {
    const kind = mode();
    if (!kind || task.busy() || !p.w.isLivechatAgent()) {
      return;
    }

    const rid = p.item.rid;
    void task.run(
      async (cancel) => {
        await api.setQueue(rid, kind, id, cancel);
        if (!cancel.aborted) {
          await p.updated();
        }
      },

      () => mode.set(null),
    );
  }

  return (
    <View style={{ gap: 5 }}>
      <View style={row}>
        <Action
          id={"queue-sla-" + p.item.id}
          primary={!!p.item.slaId}
          disabled={task.busy()}
          label={t("admin.catalogSla")}
          action={() => open("sla")}
        />

        <Action
          id={"queue-priority-" + p.item.id}
          primary={!!p.item.priorityId}
          disabled={task.busy()}
          label={t("admin.catalogPriorities")}
          action={() => open("priorities")}
        />

        <If when={p.item.due}>
          <Text style={note()}>
            {t("admin.slaDeadline")} · {localStamp(p.item.due!)}
          </Text>
        </If>
      </View>

      <If when={mode()}>
        <View style={row}>
          <Each of={rows()} key={(m) => m._id}>
            {(m) => (
              <Action
                id={"queue-choose-" + m()._id}
                label={caption(m())}
                primary={m()._id === (mode() === "sla" ? p.item.slaId : p.item.priorityId)}
                disabled={task.busy()}
                action={() => choose(m()._id)}
              />
            )}
          </Each>

          <If when={mode() === "priorities" && p.item.priorityId}>
            <Action
              label={t("admin.resetPriority")}
              disabled={task.busy()}
              action={() => choose("")}
            />
          </If>

          <If when={rows().length < total()}>
            <Action
              label={t("room.loadMore")}
              disabled={task.busy()}
              action={() => open(mode()!, true)}
            />
          </If>

          <Action
            label={t("message.cancel")}
            disabled={task.busy()}
            action={() => mode.set(null)}
          />
        </View>

        <Feedback task={task} empty={!rows().length} />
      </If>
    </View>
  );
}

export function CloseConversation(p: {
  w: Workspace;
  rid: string;
  department?: string;
  licensed: boolean;
  busy: boolean;
  close: (comment: string, tags: string[]) => Promise<void>;
}) {
  const api = p.w.client.management;
  const task = useTask();
  const comment = signal("");
  const selected = signal<string[]>([]);
  const suggestions = signal<string[]>([]);
  const required = signal(false);
  const custom = signal("");
  const offset = signal(0);
  const total = signal(0);
  const blocked = () => p.busy || task.busy() || (required() && !selected().length);

  function load() {
    const next = offset();
    void task.run(
      async (cancel) => {
        const dept = !next && p.department ? await api.department(p.department, cancel) : null;
        const page = p.licensed
          ? await api.support.list("tags", next, cancel, { department: p.department })
          : null;
        return { dept, page };
      },

      ({ dept, page }) => {
        if (dept) {
          required.set(!!dept.requestTagBeforeClosingChat);
        }

        const opts = page?.items.flatMap((item) => (item.name ? [item.name] : [])) ?? [];
        suggestions.update((old) => [
          ...new Set([...old, ...(dept?.chatClosingTags ?? []), ...opts]),
        ]);

        if (page) {
          offset.set(next + page.items.length);
          total.set(page.total);
        }
      },
    );
  }

  if (p.department || p.licensed) {
    load();
  }

  function toggle(value: string) {
    if (!value.trim()) {
      return;
    }

    selected.update((old) =>
      old.includes(value) ? old.filter((v) => v !== value) : [...old, value],
    );
  }

  async function send() {
    if (blocked() || p.rid !== p.w.selected()) {
      return;
    }

    await p.close(comment().trim(), selected());
  }

  return (
    <View style={{ gap: 5 }}>
      <If when={!!suggestions().length || required() || p.licensed}>
        <Text style={note()}>
          {t(required() ? "admin.depRequireTags" : "admin.catalogTags")}
        </Text>

        <View style={row}>
          <Each of={[...new Set([...suggestions(), ...selected()])]} key={(s) => s}>
            {(tag) => (
              <Action
                id={"close-tag-" + tag()}
                primary={selected().includes(tag())}
                label={tag()}
                disabled={p.busy}
                action={() => toggle(tag())}
              />
            )}
          </Each>

          <If when={offset() < total()}>
            <Action label={t("room.loadMore")} action={load} disabled={task.busy()} />
          </If>

          <Field
            id="close-custom"
            value={custom}
            label={t("admin.catalogTags")}
            disabled={p.busy}
          />

          <Action
            id="close-add"
            label={t("admin.add")}
            disabled={p.busy || !custom().trim() || selected().includes(custom().trim())}
            action={() => {
              toggle(custom().trim());
              custom.set("");
            }}
          />
        </View>
      </If>

      <If when={task.error()}>
        <Feedback task={task} />
        <Action label={t("nav.refresh")} action={load} />
      </If>

      <View style={row}>
        <Field
          id="livechat-close-comment"
          label={t("admin.closeComment")}
          value={comment}
          disabled={p.busy}
        />

        <Action
          id="livechat-close-go"
          disabled={blocked()}
          label={t("admin.closeChat")}
          action={() => void send()}
        />
      </View>
    </View>
  );
}
