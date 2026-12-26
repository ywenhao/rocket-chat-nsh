import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type Signal,
} from "nsh";
import { DatePicker, Input, Select } from "nsh/base";
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  emailAddresses,
  exportJSON,
  saveDownload,
  writeExportParts,
  type ExportPart,
  selectable,
  validDates,
  type ExportFormat,
  type ExportMethod,
} from "./export";
import { noticeText, type Notice } from "./language";
import { panelMotion } from "./motion";
import { reason, RequestError, type Message } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

export const panelWidth = () => (windowSize().width < 800 ? 282 : 326);
const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const label = () => ({ fontSize: 13, fontWeight: 600, color: c().ink }) as const;
const hint = () => ({ fontSize: 12, lineHeight: 18, color: c().muted }) as const;
const box = () =>
  ({
    height: 36,
    borderWidth: 1,
    borderRadius: 7,
    borderColor: c().line,
    backgroundColor: c().paper,
    paddingHorizontal: 10,
  }) as const;
const field = () => ({ ...box(), color: c().text, placeholderColor: c().muted, fontSize: 14 });
const popup = () =>
  ({
    backgroundColor: c().paper,
    borderRadius: 8,
    borderColor: c().border,
    borderWidth: 1,
    padding: 5,
    boxShadow: "0 4px 18px #11182720",
  }) as const;

export function useExportSelection(w: Workspace) {
  const method = signal<ExportMethod>("email");
  const ids = signal<Set<string>>(new Set());
  const busy = signal(false);
  const chosen = computed(() =>
    w.items().filter((m) => selectable(m, w.selected()) && ids().has(m.id)),
  );

  function reset(next: ExportMethod = "email") {
    method.set(next);
    ids.set(new Set());
  }

  function toggle(id: string) {
    if (busy()) {
      return;
    }

    const next = new Set(ids());
    if (!next.delete(id)) {
      next.add(id);
    }

    ids.set(next);
  }

  return { method, ids, chosen, busy, reset, toggle };
}

function Choice(p: {
  id: string;
  label: string;
  value: string;
  options: { value: string; title: string }[];
  disabled: boolean;
  change: (value: string) => void;
}) {
  const title = () => p.options.find((item) => item.value === p.value)?.title ?? "";

  return (
    <View style={{ gap: 6 }}>
      <Text style={label()}>{p.label}</Text>
      <Select
        testID={p.id}
        accessibilityLabel={p.label}
        items={p.options}
        value={p.value}
        disabled={p.disabled || p.options.length === 1}
        onChange={({ value }) => {
          if (value) {
            p.change(value);
          }
        }}
        trigger={
          <View
            style={{
              ...row,
              ...box(),
              backgroundColor: p.options.length === 1 ? c().panel : c().paper,
              cursor: p.options.length === 1 ? "default" : "pointer",
            }}
          >
            <Text style={{ fontSize: 14, color: c().text, flex: 1, numberOfLines: 1 }}>
              {title()}
            </Text>

            <If when={p.options.length > 1}>
              <Icon name="down" size={15} />
            </If>
          </View>
        }
        popupStyle={popup()}
        itemStyle={{
          paddingHorizontal: 10,
          paddingVertical: 9,
          fontSize: 14,
          color: c().text,
          borderRadius: 5,
        }}
      />
    </View>
  );
}

export function DateField(p: {
  id: string;
  label: string;
  placeholder: string;
  value: Signal<string>;
  disabled: boolean;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={label()}>{p.label}</Text>

      <View style={{ ...row, gap: 4 }}>
        <Input
          testID={p.id}
          accessibilityLabel={p.label}
          placeholder={p.placeholder}
          value={p.value()}
          maxLength={10}
          onChange={({ value }) => p.value.set(value)}
          readonly={p.disabled}
          style={{ ...field(), flex: 1, minWidth: 0 }}
          focusStyle={{ borderColor: c().accent }}
        />

        <If when={p.value()}>
          <Tool
            id={p.id + "-clear"}
            label={t("export.clearDate")}
            icon="close"
            disabled={p.disabled}
            action={() => p.value.set("")}
          />
        </If>

        <DatePicker
          testID={p.id + "-calendar"}
          value={validDates(p.value(), "") && p.value() ? p.value() : null}
          accessibilityLabel={p.label}
          previousAccessibilityLabel={t("export.previousMonth")}
          nextAccessibilityLabel={t("export.nextMonth")}
          align="end"
          dateFormat="%Y-%m-%d"
          disabled={p.disabled}
          onChange={({ value }) => p.value.set(typeof value === "string" ? value : "")}
          trigger={
            <View
              style={{
                width: 32,
                height: 34,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Icon name="calendar" />
            </View>
          }
          popupStyle={popup()}
          calendarStyle={{ padding: 6 }}
          headerStyle={{ height: 34, alignItems: "center" }}
          renderItem={(item) => (
            <View
              style={{
                alignItems: "center",
                justifyContent: "center",
                height: 30,
                borderRadius: 6,
                width:
                  item.kind === "day" ||
                  item.kind === "weekday" ||
                  item.kind === "next" ||
                  item.kind === "previous"
                    ? 34
                    : 50,
                backgroundColor:
                  item.date && item.date === p.value() ? c().tint : "transparent",
                opacity: item.outside ? 0.46 : 1,
                cursor: item.kind === "weekday" ? "default" : "pointer",
              }}
              hoverStyle={{ backgroundColor: c().hover }}
            >
              <If
                when={item.kind === "next" || item.kind === "previous"}
                else={
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: item.today ? 700 : 400,
                      color:
                        item.today || (item.date && item.date === p.value())
                          ? c().accent
                          : item.kind === "weekday"
                            ? c().muted
                            : c().text,
                    }}
                  >
                    {item.kind === "weekday"
                      ? t("export.weekdays").split(",")[item.value]
                      : item.value}
                  </Text>
                }
              >
                <Icon name={item.kind === "next" ? "right" : "left"} size={16} />
              </If>
            </View>
          )}
        />
      </View>
    </View>
  );
}

function Recipients(p: {
  w: Workspace;
  users: Signal<string[]>;
  query: Signal<string>;
  disabled: boolean;
}) {
  const matches = signal<{ username: string; name?: string }[]>([]);
  const looking = signal(false);
  const error = signal<Notice | null>(null);

  effect(() => {
    const term = p.query().trim().replace(/^@/, "");
    const client = p.w.client;
    matches.set([]);
    error.set(null);
    looking.set(!!term);
    if (!term) {
      return;
    }

    let current = true;
    const timer = setTimeout(() => {
      void client
        .exportRecipients(term)
        .then((users) => {
          if (current) {
            matches.set(users);
          }
        })
        .catch((e: unknown) => {
          if (current) {
            error.set(reason(e));
          }
        })
        .finally(() => {
          if (current) {
            looking.set(false);
          }
        });
    }, 350);

    return () => {
      current = false;
      clearTimeout(timer);
    };
  });

  const suggestions = () => matches().filter((u) => !p.users().includes(u.username));

  return (
    <View style={{ gap: 6 }}>
      <Text style={label()}>{t("export.users")}</Text>

      <Each of={p.users()}>
        {(name) => (
          <View style={{ ...row, borderRadius: 6, paddingLeft: 9, backgroundColor: c().info }}>
            <Text style={{ flex: 1, fontSize: 13, color: c().infoText, numberOfLines: 1 }}>
              {"@" + name()}
            </Text>

            <Tool
              icon="close"
              disabled={p.disabled}
              label={t("export.remove", { name: name() })}
              action={() => p.users.set(p.users().filter((v) => v !== name()))}
            />
          </View>
        )}
      </Each>

      <Input
        testID="export-user"
        accessibilityLabel={t("export.users")}
        autoCapitalize="none"
        autoCorrect={false}
        value={p.query()}
        onChange={({ value }) => p.query.set(value)}
        placeholder={t("export.userHint")}
        readonly={p.disabled}
        style={field()}
        focusStyle={{ borderColor: c().accent }}
      />

      <If when={p.query().trim()}>
        <View style={{ gap: 2, padding: 4, backgroundColor: c().panel, borderRadius: 6 }}>
          <If when={!suggestions().length}>
            <Text style={hint()}>
              {looking() ? t("export.searching") : noticeText(error()) || t("export.noUsers")}
            </Text>
          </If>

          <Each of={suggestions()} key={(u) => u.username}>
            {(user) => (
              <View
                testID={"recipient-" + user().username}
                role="button"
                disabled={p.disabled}
                onPress={() => {
                  p.users.set([...p.users(), user().username]);
                  p.query.set("");
                }}
                style={{ padding: 6, borderRadius: 5, cursor: "pointer" }}
                hoverStyle={{ backgroundColor: c().hover }}
              >
                <Text style={{ color: c().ink, fontSize: 13, numberOfLines: 1 }}>
                  {(user().name ? user().name + "  " : "") + "@" + user().username}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function ExportPanel(p: {
  w: Workspace;
  selection: ReturnType<typeof useExportSelection>;
  close: () => void;
  visible: Message[];
  searching: boolean;
}) {
  const w = p.w;
  const initialRoom = w.room()!;
  const room = () => w.room() ?? initialRoom;
  const { chosen, method, ids, busy } = p.selection;
  const format = signal<ExportFormat>("html");
  const from = signal("");
  const to = signal("");
  const users = signal<string[]>([]);
  const query = signal("");
  const emails = signal("");
  const subject = signal<string | null>(null);
  const roomName = computed(() => room().name);
  const subjectText = () => subject() ?? t("export.defaultSubject", { room: roomName() });
  const notice = signal<Notice | null>(null);
  const saved = signal("");
  const parts = signal<ExportPart[]>([]);
  const copied = signal(false);
  const missing = signal<string[] | null>(null);
  const abort = new AbortController();

  cleanup(() => {
    abort.abort();
    busy.set(false);
  });

  const methods = () =>
    (["email", "file", "download"] as const).map((value) => ({
      value,
      title: t(`export.${value}`),
    }));
  const formats = () =>
    (method() === "email"
      ? ["html"]
      : method() === "file"
        ? ["html", "json"]
        : w.exportAccess().pdf
          ? ["json", "pdf"]
          : ["json"]
    ).map((value) => ({ value, title: value.toUpperCase() }));
  const output = () => (formats().some((item) => item.value === format()) ? format() : "json");
  const visible = () => p.visible.filter((m) => selectable(m, room().id));
  const state = () =>
    method() === "email" ? [users(), query(), emails(), subject()] : [from(), to()];
  effect(() => {
    // Clear status only on a form change, not on the next incoming message.
    method();
    format();
    ids();
    state();
    notice.set(null);
    saved.set("");
    parts.set([]);
    copied.set(false);
    missing.set(null);
  });

  function change(next: ExportMethod) {
    batch(() => {
      p.selection.reset(next);
      format.set(next === "download" ? "json" : "html");
    });
  }

  function reset() {
    batch(() => {
      change("email");
      from.set("");
      to.set("");
      users.set([]);
      query.set("");
      emails.set("");
      subject.set(null);
    });
  }

  async function submit() {
    const activeRoom = room();
    if (busy() || !w.exportAccess().allowed || w.selected() !== activeRoom.id) {
      return;
    }

    const rid = activeRoom.id;
    const type = method();
    const selected = chosen();
    const emailsList = emailAddresses(emails());
    const target = output();
    if (type !== "file" && !selected.length) {
      return notice.set({ key: "error.exportSelection" });
    }

    if (type === "file" && !validDates(from(), to())) {
      return notice.set({ key: "error.exportDates" });
    }

    if (type === "email") {
      if (query().trim()) {
        return notice.set({ key: "error.exportChooseUser" });
      }

      if (!emailsList) {
        return notice.set({ key: "error.exportEmail" });
      }

      if (!users().length && !emailsList.length) {
        return notice.set({ key: "error.exportRecipient" });
      }
    }

    notice.set(null);
    busy.set(true);
    const { signal } = abort;

    try {
      if (type === "download") {
        const kind = target === "pdf" ? "pdf" : "json";
        await w.authorizeDownload(rid, kind === "pdf");
        signal.throwIfAborted();
        const chosenIds = new Set(selected.map((m) => m.id));
        const current = chosen();
        if (current.length !== chosenIds.size || current.some((m) => !chosenIds.has(m.id))) {
          throw new RequestError(0, "error.exportSelection");
        }
        // Include a selected root's replies once, even when a batch boundary splits the thread.
        const records =
          kind === "pdf"
            ? current
            : w
                .items()
                .filter(
                  (m) =>
                    selectable(m, rid) &&
                    (chosenIds.has(m.id) || !!(m.tmid && chosenIds.has(m.tmid))),
                );
        parts.set([]);

        try {
          await writeExportParts(
            records,
            async (part) => {
              const data =
                kind === "pdf"
                  ? await (
                      await import("./exportPdf")
                    ).exportPDF(activeRoom.name, part, w.client, signal, w.me)
                  : exportJSON(
                      activeRoom,
                      w.me,
                      w.client.base,
                      part,
                      new Set(part.map((m) => m.id)),
                    );
              signal.throwIfAborted();
              return saveDownload(kind, data, signal, async () => {
                await w.authorizeDownload(rid, kind === "pdf");
                const latest = new Map(w.items().map((m) => [m.id, m]));

                if (
                  part.some(
                    (m) => latest.get(m.id)?.updated !== m.updated || !latest.has(m.id),
                  ) ||
                  w.selected() !== rid
                ) {
                  throw new RequestError(0, "error.exportSelection");
                }
              });
            },

            (part) => parts.update((list) => [...list, part]),
            signal,
          );
        } catch (error) {
          const from = (parts().at(-1)?.to ?? 0) + 1;
          if (!signal.aborted && from <= records.length) {
            parts.update((list) => [...list, { from, to: records.length, path: "" }]);
          }

          throw error;
        }

        if (!signal.aborted) {
          const done = parts().at(-1)?.to ?? 0;
          if (done > 0 && done < records.length) {
            parts.update((list) => [...list, { from: done + 1, to: records.length, path: "" }]);
          }

          const path = parts().find((part) => part.path)?.path;
          if (path && !parts().some((part) => !part.path)) {
            saved.set(path);
          }

          if (parts().some((part) => !part.path) && done === records.length) {
            notice.set({ key: "error.exportSize" });
          }
        }
      } else {
        const failed = await w.client.exportRoom(
          type === "file"
            ? {
                type,
                rid,
                format: target === "json" ? "json" : "html",
                dateFrom: from() || undefined,
                dateTo: to() || undefined,
              }
            : {
                type,
                rid,
                toUsers: users(),
                toEmails: emailsList ?? [],
                subject: subjectText().trim(),
                messages: selected.map((m) => m.id),
              },
        );

        if (!signal.aborted) {
          missing.set(failed);
        }
      }
    } catch (e) {
      if (signal.aborted) {
        return;
      }

      const error = reason(e);
      if (type === "download" && !(e instanceof RequestError)) {
        notice.set({ key: "error.exportSave" });
      } else if (
        type !== "download" &&
        (error.key === "error.network" || error.key === "error.invalidResponse")
      ) {
        notice.set({ key: "error.exportNetwork" });
      } else {
        notice.set(error);
      }
    } finally {
      if (!signal.aborted) {
        busy.set(false);
      }
    }
  }

  function openSaved(path: string, reveal: boolean) {
    notice.set(null);
    void (reveal ? revealPath(path) : openPath(path)).catch((e: unknown) => {
      if (!abort.signal.aborted) {
        notice.set(reason(e));
      }
    });
  }

  const enter = panelMotion();

  return (
    <View
      testID="export-panel"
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
        <Icon name="mail" color={c().ink} />
        <Text style={{ fontWeight: 700, fontSize: 16, color: c().ink, flex: 1 }}>
          {t("export.title")}
        </Text>

        <Tool id="export-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>

      <Scroll
        testID="export-fields"
        smoothWheel
        style={{ flex: 1 }}
        contentStyle={{ padding: 16, gap: 15 }}
      >
        <Choice
          id="export-method"
          label={t("export.method")}
          options={methods()}
          value={method()}
          disabled={busy()}
          change={(value) => change(value as ExportMethod)}
        />

        <Choice
          id="export-format"
          label={t("export.format")}
          options={formats()}
          value={output()}
          disabled={busy()}
          change={(value) => format.set(value as ExportFormat)}
        />

        <If when={method() !== "file"}>
          <View style={{ gap: 7, padding: 11, borderRadius: 8, backgroundColor: c().panel }}>
            <Text style={label()}>{t("export.count", { count: chosen().length })}</Text>
            <Text style={hint()}>{t("export.hint")}</Text>

            <View style={{ ...row, flexWrap: "wrap", justifyContent: "space-between" }}>
              <View
                testID="export-all"
                role="button"
                disabled={busy() || !visible().length}
                onPress={() => ids.set(new Set(visible().map((m) => m.id)))}
                style={{ cursor: "pointer", paddingVertical: 3 }}
                disabledStyle={{ opacity: 0.5 }}
              >
                <Text style={{ fontSize: 13, fontWeight: 600, color: c().infoText }}>
                  {t(p.searching ? "export.selectResults" : "export.selectAll")}
                </Text>
              </View>

              <View
                testID="export-clear"
                role="button"
                disabled={busy() || !chosen().length}
                onPress={() => ids.set(new Set())}
                style={{ cursor: "pointer", paddingVertical: 3 }}
                disabledStyle={{ opacity: 0.5 }}
              >
                <Text style={{ fontSize: 13, fontWeight: 600, color: c().infoText }}>
                  {t("export.clear")}
                </Text>
              </View>
            </View>
          </View>
        </If>

        <If when={method() === "email"}>
          <Recipients w={w} query={query} users={users} disabled={busy()} />

          <View style={{ gap: 6 }}>
            <Text style={label()}>{t("export.emails")}</Text>
            <Input
              testID="export-emails"
              accessibilityLabel={t("export.emails")}
              value={emails()}
              onChange={({ value }) => emails.set(value)}
              placeholder={t("export.emailHint")}
              autoCorrect={false}
              autoCapitalize="none"
              readonly={busy()}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={label()}>{t("export.subject")}</Text>
            <Input
              testID="export-subject"
              accessibilityLabel={t("export.subject")}
              value={subjectText()}
              onChange={({ value }) => subject.set(value)}
              readonly={busy()}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
          </View>
        </If>

        <If when={method() === "file"}>
          <DateField
            id="export-from"
            label={t("export.from")}
            value={from}
            placeholder={t("export.start")}
            disabled={busy()}
          />

          <DateField
            id="export-to"
            label={t("export.to")}
            value={to}
            placeholder={t("export.end")}
            disabled={busy()}
          />

          <Text style={hint()}>{t("export.dates")}</Text>
          <Text style={hint()}>{t("export.fileHint")}</Text>
        </If>

        <If when={method() === "download"}>
          <Text style={hint()}>
            {t("export.localHint")} {t("export.split")}
          </Text>

          <If when={parts().length > 1 || !!parts().some((part) => !part.path)}>
            <Each of={parts()} key={(part) => part.from}>
              {(part) => (
                <View style={{ gap: 4 }}>
                  <Text style={{ ...hint(), color: part().path ? c().ink : c().accent }}>
                    {t(part().path ? "export.range" : "export.unsaved", {
                      from: part().from,
                      to: part().to,
                    })}
                  </Text>

                  <If when={part().path}>
                    <Text style={hint()}>{part().path}</Text>

                    <View style={row}>
                      <Action
                        label={t("file.open")}
                        action={() => openSaved(part().path, false)}
                      />

                      <Action
                        label={t("file.reveal")}
                        action={() => openSaved(part().path, true)}
                      />
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </If>
        </If>
      </Scroll>

      <View style={{ padding: 14, gap: 9, borderTopWidth: 1, borderTopColor: c().border }}>
        <If when={notice()}>
          <Text
            testID="export-error"
            accessibilityLiveRegion="polite"
            style={{ fontSize: 13, color: c().accent }}
          >
            {noticeText(notice())}
          </Text>
        </If>

        <If when={missing() !== null}>
          <Text
            testID="export-queued"
            accessibilityLiveRegion="polite"
            style={{ fontSize: 13, color: c().infoText, numberOfLines: 4 }}
          >
            {missing()?.length
              ? t("export.missing", { names: missing()!.join(", ") })
              : t("export.queued")}
          </Text>
        </If>

        <If when={saved() && parts().length === 1 && !!parts()[0].path}>
          <View style={{ gap: 6, backgroundColor: c().info, padding: 8, borderRadius: 7 }}>
            <View style={row}>
              <View style={{ flex: 1, minWidth: 0, gap: 5 }} selectable>
                <Text style={{ fontSize: 13, fontWeight: 600, color: c().infoText }}>
                  {t(copied() ? "message.copied" : "export.saved")}
                </Text>

                <Text
                  testID="export-path"
                  style={{ fontSize: 12, color: c().infoText, numberOfLines: 4 }}
                >
                  {saved()}
                </Text>
              </View>

              <Tool
                id="export-copy"
                label={t("export.copy")}
                icon={copied() ? "check" : "copy"}
                action={async () => {
                  if (
                    (await Clipboard.writeText(saved())) !== "failed" &&
                    !abort.signal.aborted
                  ) {
                    copied.set(true);
                  }
                }}
              />
            </View>

            <View style={{ ...row, flexWrap: "wrap" }}>
              <Action
                id="export-open"
                label={t("file.open")}
                action={() => openSaved(saved(), false)}
              />

              <Action
                id="export-reveal"
                label={t("file.reveal")}
                action={() => openSaved(saved(), true)}
              />
            </View>
          </View>
        </If>

        <View style={{ ...row, justifyContent: "flex-end" }}>
          <Action
            id="export-reset"
            label={t("export.reset")}
            action={reset}
            disabled={busy()}
          />

          <Action
            id="export-submit"
            primary
            label={t(
              busy()
                ? "export.working"
                : method() === "download"
                  ? "export.save"
                  : "export.send",
            )}
            disabled={busy() || missing() !== null || !!saved()}
            action={() => void submit()}
          />
        </View>
      </View>
    </View>
  );
}
