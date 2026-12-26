import { cleanup, effect, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { calendarDayList, calendarProblem } from "./calendar";
import type { CalendarEvent, CalendarIssue } from "./exchange";
import { formatLocalDate, formatLocalTime, localStamp } from "./language";
import { Field, body, note, card, row } from "./ManagementControls";
import { hasSecretService } from "./nativeTools";
import { useMountDismiss } from "./overlay";
import { PanelShell } from "./RoomPanels";
import { palette as c } from "./theme";
import { Action, Tool } from "./ui";
import type { Workspace } from "./workspace";

function Credentials(p: { w: Workspace; close: () => void }) {
  const calendar = p.w.calendar;
  const login = signal("");
  const password = signal("");
  const remember = signal(false);
  const endpoint = calendar.endpoint();

  useMountDismiss(p.close, 30);

  cleanup(() => {
    login.set("");
    password.set("");
  });

  function connect() {
    if (!login().trim() || !password().trim() || endpoint !== calendar.endpoint()) {
      return;
    }

    void calendar.connect({ login: login(), password: password() }, remember());
    p.close();
  }

  return (
    <Dialog
      testID="calendar-credentials"
      animation="none"
      accessibilityLabel={t("calendar.connect")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={{ backgroundColor: "#0b122090" }}
      style={{
        width: Math.min(440, windowSize().width - 32),
        maxHeight: windowSize().height - 38,
        margin: "auto",
        backgroundColor: c().paper,
        borderRadius: 12,
      }}
    >
      <Scroll contentStyle={{ padding: 18, gap: 12 }}>
        <Text style={{ color: c().ink, fontSize: 17, fontWeight: 600 }}>
          {t("calendar.connect")}
        </Text>

        <Text style={body()}>{p.w.me.name + " · " + p.w.client.base}</Text>
        <Text style={body()}>{endpoint}</Text>
        <If when={endpoint.startsWith("http:")}>
          <Text style={{ color: c().accent, fontSize: 13 }}>{t("calendar.http")}</Text>
        </If>

        <Text style={note()}>{t("calendar.consent")}</Text>
        <Field id="calendar-login" label={t("calendar.login")} value={login} />
        <Field
          id="calendar-password"
          label={t("calendar.password")}
          value={password}
          masked
          submit={connect}
        />

        <If
          when={hasSecretService()}
          else={<Text style={note()}>{t("calendar.session")}</Text>}
        >
          <Action
            id="calendar-remember"
            label={t("calendar.remember")}
            primary={remember()}
            action={() => remember.set(!remember())}
          />
        </If>

        <View style={row}>
          <Action id="calendar-cancel" label={t("message.cancel")} action={p.close} />
          <Action
            id="calendar-submit"
            label={t("calendar.sync")}
            disabled={!login().trim() || !password().trim() || calendar.endpoint() !== endpoint}
            primary
            action={connect}
          />
        </View>
      </Scroll>
    </Dialog>
  );
}

export function CalendarPanel(p: { w: Workspace; close: () => void }) {
  const w = p.w;
  const calendar = w.calendar;
  const date = signal(new Date());
  const events = signal<CalendarEvent[]>([]);
  const selected = signal<CalendarEvent | null>(null);
  const dialog = signal(false);
  const loading = signal(false);
  const issue = signal<CalendarIssue | null>(null);
  let cancel: AbortController | undefined;

  cleanup(() => cancel?.abort());
  void w.loadServerMeta();

  async function refresh(day: Date) {
    cancel?.abort();
    const current = new AbortController();
    cancel = current;
    loading.set(true);
    issue.set(null);
    selected.set(null);
    events.set([]);

    try {
      const list = await calendarDayList(
        w.client.calendarRequest.bind(w.client),
        day,
        current.signal,
      );

      if (!current.signal.aborted) {
        events.set(list);
      }
    } catch (e) {
      if (!current.signal.aborted) {
        issue.set(calendarProblem(e));
      }
    } finally {
      if (!current.signal.aborted) {
        loading.set(false);
      }
    }
  }

  effect(() => {
    calendar.updated();
    void refresh(date());
  });

  function shift(n: number) {
    const d = date();
    date.set(n ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12) : new Date());
  }

  return (
    <PanelShell
      title={t("calendar.title")}
      testID="calendar-panel"
      icon="calendar"
      close={p.close}
    >
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 12 }}>
        <View style={row}>
          <Tool
            id="calendar-prev"
            label={t("calendar.prev")}
            icon="left"
            action={() => shift(-1)}
          />

          <Text style={{ ...body(), flex: 1, fontWeight: 600 }}>{formatLocalDate(date())}</Text>
          <Tool
            id="calendar-next"
            label={t("calendar.next")}
            icon="right"
            action={() => shift(1)}
          />

          <Action id="calendar-today" label={t("calendar.today")} action={() => shift(0)} />
          <Tool
            id="calendar-refresh"
            icon="refresh"
            label={t("calendar.reload")}
            action={() => void refresh(date())}
          />
        </View>

        <If when={calendar.endpoint()}>
          <View style={card()}>
            <Text style={note()}>{calendar.endpoint()}</Text>

            <View style={row}>
              <Action
                id="calendar-sync"
                disabled={calendar.busy()}
                label={t(
                  calendar.busy()
                    ? "calendar.working"
                    : calendar.ready()
                      ? "calendar.sync"
                      : "calendar.connect",
                )}
                primary
                action={() => {
                  if (calendar.ready()) {
                    void calendar.sync();
                  } else {
                    dialog.set(true);
                  }
                }}
              />

              <If
                when={
                  calendar.ready() ||
                  calendar.remembered() ||
                  calendar.busy() ||
                  calendar.issue() === "keyring"
                }
              >
                <Action
                  id="calendar-disconnect"
                  label={t("calendar.disconnect")}
                  action={() => void calendar.clear()}
                />
              </If>
            </View>

            <If when={calendar.updated()}>
              <Text testID="calendar-synced" style={note()}>
                {t("calendar.last", {
                  time: localStamp(calendar.updated()),
                  count: calendar.changes(),
                })}
              </Text>
            </If>
          </View>
        </If>

        <If when={issue() || calendar.issue()}>
          {(problem) => (
            <Text testID="calendar-error" style={{ fontSize: 13, color: c().accent }}>
              {t(`calendar.${problem()}`)}
            </Text>
          )}
        </If>

        <If when={loading()}>
          <Text style={note()}>…</Text>
        </If>

        <If when={!loading() && !issue() && !events().length}>
          <Text style={note()}>{t("calendar.empty")}</Text>
        </If>

        <If
          when={selected()}
          else={
            <Each of={events()} key={(e) => e.id}>
              {(event) => (
                <View
                  testID={"calendar-event-" + event().id}
                  role="button"
                  accessibilityLabel={event().subject}
                  style={{ ...card(), cursor: "pointer" }}
                  hoverStyle={{ backgroundColor: c().hover }}
                  onPress={() => selected.set(event())}
                >
                  <Text style={note()}>
                    {formatLocalTime(event().startTime) +
                      (event().endTime ? " – " + formatLocalTime(event().endTime!) : "")}
                  </Text>

                  <Text style={{ ...body(), fontWeight: 600 }}>{event().subject}</Text>
                </View>
              )}
            </Each>
          }
        >
          {(event) => (
            <View style={card()}>
              <Action
                id="calendar-back"
                label={t("calendar.back")}
                action={() => selected.set(null)}
              />

              <Text style={{ ...body(), fontWeight: 600 }}>{event().subject}</Text>
              <Text style={note()}>
                {localStamp(event().startTime) +
                  (event().endTime ? " – " + localStamp(event().endTime!) : "")}
              </Text>

              <Text style={note()}>{t(event().busy ? "calendar.busy" : "calendar.free")}</Text>

              <View selectable>
                <Text testID="calendar-description" style={body()}>
                  {event().description}
                </Text>
              </View>
            </View>
          )}
        </If>
      </Scroll>

      <If when={dialog() && !!calendar.endpoint()}>
        <Credentials w={w} close={() => dialog.set(false)} />
      </If>
    </PanelShell>
  );
}
