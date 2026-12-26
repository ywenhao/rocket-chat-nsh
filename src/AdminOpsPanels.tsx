import { localStamp } from "./language";
import { cleanup, computed, Picker, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { emailAddresses } from "./export";
import { DateField } from "./ExportPanel";
import {
  finishedImport,
  importFileLimit,
  type ManagementApi,
  type AdminMail,
  type ImportRow,
  type ImportOperation,
  type AuditMode,
  type AuditResult,
  type AuditQuery,
} from "./management";
import { RequestError, presences, type Presence } from "./protocol";
import { Action } from "./ui";
import type { Workspace } from "./workspace";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";

export function timestamp(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) {
    return "";
  }

  return localStamp(value);
}

export function DevicePanel(p: { w: Workspace }) {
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
        const seen = new Set(prev.map((d) => d.id));
        const merged = prev.slice();

        for (const item of result.items) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }

        devices.set(merged);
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

export function AuditPanel(p: { w: Workspace; mode: AuditMode }) {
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
        const seen = new Set(prev.map((r) => r.id));
        const merged = prev.slice();

        for (const item of result.items) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }

        rows.set(merged);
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

export function ImportPanel(p: { w: Workspace }) {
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

export function MailPanel(p: { w: Workspace }) {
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

export function StatusPanel(p: { w: Workspace }) {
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

export function ServerLogs(p: { w: Workspace }) {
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
