import process from "process";
import { Clipboard, openUrl, signal, View, Text, Scroll, windowSize, type ViewRef } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { localStamp } from "./language";
import { UserCardDialog } from "./RoomPanels";
import type { CallRecord, CallFilter } from "./protocol";
import { row, body, card, note, Field, Feedback, useTask } from "./ManagementControls";
import { useDismiss, useMountDismiss } from "./overlay";
import {
  associations,
  describeAssociation,
  parsePhoneLink,
  phoneShortcut,
  type Association,
  type Phone,
} from "./phone";
import { palette as c } from "./theme";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

function account(w: Workspace) {
  return (w.me.profile.username || w.me.name) + " · " + w.client.base;
}

export function PhoneSettings(p: { phone: Phone }) {
  const phone = p.phone;
  const record = signal(false);
  const draft = signal(phone.shortcut());
  const invalid = signal(false);
  const results = signal<Association[]>([]);
  const timestamp = signal("");
  const checking = signal(false);
  const copied = signal(false);
  let recorder: ViewRef | undefined;

  function reset() {
    draft.set(phone.shortcut());
    record.set(false);
    invalid.set(false);
  }

  useDismiss(record, reset, 35);

  async function check() {
    if (checking()) {
      return;
    }

    checking.set(true);
    copied.set(false);

    try {
      results.set(await associations());
      timestamp.set(new Date().toISOString());
    } finally {
      checking.set(false);
    }
  }

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ ...body(), fontWeight: 600 }}>{t("phone.title")}</Text>

      <View style={row}>
        <Action
          id="phone-enable"
          primary={phone.enabled()}
          disabled={!phone.loaded()}
          label={t(phone.enabled() ? "phone.on" : "phone.off")}
          action={() => {
            reset();
            phone.toggle();
          }}
        />

        <If when={phone.enabled()}>
          <Action id="phone-open" label={t("phone.open")} action={() => phone.start()} />
          <Action
            id="phone-paste"
            label={t("phone.clipboard")}
            action={() => void phone.clipboard()}
          />
        </If>
      </View>

      <If when={phone.saveError()}>
        <Text style={note()}>{t("error.saveLocal")}</Text>
      </If>

      <If when={phone.registrationError()}>
        <Text style={note()}>{t("phone.needsInstall")}</Text>
      </If>

      <If when={phone.enabled()}>
        <Text style={note()}>
          {t(
            process.platform === "linux"
              ? "phone.defaultApp"
              : process.platform === "windows"
                ? "phone.defaultAppWindows"
                : process.platform === "macos"
                  ? "phone.defaultAppMac"
                  : "phone.limited",
          )}
        </Text>

        <If when={phone.available().length > 1}>
          <Text style={body()}>{t("phone.prefer")}</Text>

          <View style={row}>
            <Action
              id="phone-auto"
              primary={!phone.preferred()}
              label={t("phone.auto")}
              action={() => phone.setDefault("")}
            />

            <Each of={phone.available()} key={(w) => w.key}>
              {(w) => (
                <Action
                  label={account(w())}
                  primary={phone.preferred() === w().key}
                  action={() => phone.setDefault(w().key)}
                />
              )}
            </Each>
          </View>
        </If>

        <Text style={body()}>{t("phone.shortcut")}</Text>

        <View style={row}>
          <View
            testID="phone-record"
            role="button"
            focusable
            ref={(v) => {
              recorder = v;
            }}
            captureKeys={record() ? "all" : "none"}
            accessibilityLabel={t("phone.record")}
            onPress={() => {
              record.set(true);
              recorder?.focus();
            }}
            onKeyDown={(e) => {
              if (!record() || e.repeat || e.isComposing) {
                return;
              }

              if (e.key === "Escape") {
                reset();
                return;
              }

              if (["Control", "Alt", "Meta", "Shift"].includes(e.key)) {
                return;
              }

              const m = e.modifiers;
              const value = phoneShortcut(
                [
                  m.control || m.platform ? "mod" : "",
                  m.alt ? "alt" : "",
                  m.shift ? "shift" : "",
                  e.key === " " ? "space" : e.key,
                ]
                  .filter(Boolean)
                  .join("+"),
              );

              invalid.set(!value);

              if (value) {
                draft.set(value);
                record.set(false);
              }
            }}
            style={{
              ...card(),
              borderWidth: 1,
              borderColor: record() ? c().accent : c().line,
              cursor: "pointer",
            }}
          >
            <Text style={body()}>
              {record() ? t("phone.press") : draft() || t("phone.record")}
            </Text>
          </View>

          <Action
            id="phone-shortcut-save"
            label={t("phone.save")}
            disabled={record() || !draft()}
            action={() => phone.setShortcut(draft())}
          />

          <Action
            id="phone-shortcut-clear"
            label={t("phone.clear")}
            disabled={!draft() && !phone.shortcut()}
            action={() => {
              phone.setShortcut("");
              reset();
            }}
          />
        </View>

        <If when={invalid()}>
          <Text style={{ ...note(), color: c().accent }}>{t("phone.invalid")}</Text>
        </If>

        <If when={phone.registered() !== "off"}>
          <Text testID="phone-shortcut-state" style={note()}>
            {t(
              phone.registered() === "registered"
                ? "phone.registered"
                : phone.registered() === "pending"
                  ? "phone.pending"
                  : "phone.conflict",
            )}
          </Text>
        </If>

        <View style={row}>
          <Action
            id="phone-check"
            disabled={checking()}
            label={t("phone.check")}
            action={() => void check()}
          />

          <If when={results().length}>
            <Action
              id="phone-copy-status"
              disabled={checking()}
              label={t(copied() ? "phone.copied" : "phone.copyStatus")}
              action={() =>
                void Clipboard.writeText(describeAssociation(results(), timestamp()))
                  .then((status) => copied.set(status !== "failed"))
                  .catch(() => copied.set(false))
              }
            />
          </If>
        </View>

        <If when={results().length}>
          <Text style={note()}>{describeAssociation([], timestamp())}</Text>
        </If>

        <Each of={results()}>
          {(item) => (
            <Text style={note()}>
              {item().scheme +
                " · " +
                t(
                  item().status === "pass"
                    ? "phone.match"
                    : item().status === "fail"
                      ? "phone.mismatch"
                      : "phone.unknown",
                ) +
                " " +
                item().handler}
            </Text>
          )}
        </Each>
      </If>
    </View>
  );
}

export function PhoneDialog(p: { phone: Phone; hasPendingIncoming?: () => boolean }) {
  const phone = p.phone;

  useMountDismiss(phone.cancel, 35);
  const number = signal(phone.target()?.request.number ?? "");
  const remember = signal(false);
  const failed = signal("");
  const opening = signal(false);
  const parsed = () => parsePhoneLink("tel:" + number().trim().replaceAll("#", "%23"));

  async function dialInApp() {
    const request = parsed();
    const w = phone.target()?.workspace;
    if (!request || !w || !phone.available().includes(w) || opening() || !phone.enabled()) {
      return;
    }

    failed.set("");
    const result = w.mediaCall.dial(
      { type: "sip", id: request.number, displayName: request.number },
      p.hasPendingIncoming?.() ?? false,
    );

    if (!result.ok) {
      failed.set(
        t(
          result.reason === "pending-incoming-call"
            ? "voice.blockedByIncoming"
            : result.reason === "busy"
              ? "voice.busy"
              : "phone.failed",
        ),
      );

      return;
    }

    if (phone.target()?.workspace === w) {
      phone.cancel();
    }
  }

  async function confirm() {
    const request = parsed();
    const w = phone.target()?.workspace;
    if (!request || !w || !phone.available().includes(w) || opening() || !phone.enabled()) {
      return;
    }

    if (p.hasPendingIncoming?.() || w.mediaCall.hasPendingIncoming()) {
      failed.set(t("voice.blockedByIncoming"));
      return;
    }

    opening.set(true);
    failed.set("");

    try {
      const result = await openUrl("sip:" + request.number.replaceAll("#", "%23"));
      if (!result.opened) {
        failed.set(t("phone.failed"));
      } else if (phone.target()?.workspace === w) {
        phone.cancel();
      }
    } catch {
      failed.set(t("phone.failed"));
    } finally {
      opening.set(false);
    }
  }

  return (
    <Dialog
      testID="phone-dialog"
      animation="none"
      accessibilityLabel={t("phone.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          phone.cancel();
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
      <Scroll contentStyle={{ gap: 12, padding: 18 }}>
        <If
          when={phone.target()?.workspace}
          else={
            <>
              <Text style={{ ...body(), fontSize: 16, fontWeight: 600 }}>
                {t("phone.pick")}
              </Text>

              <Each of={phone.available()} key={(w) => w.key}>
                {(w, index) => (
                  <View
                    testID={"phone-account-" + index()}
                    role="button"
                    accessibilityLabel={account(w())}
                    onPress={() => phone.choose(w(), remember())}
                    style={{ ...card(), cursor: "pointer" }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <Text style={body()}>{account(w())}</Text>
                  </View>
                )}
              </Each>

              <Action
                id="phone-remember"
                primary={remember()}
                label={t("phone.remember")}
                action={() => remember.set(!remember())}
              />
            </>
          }
        >
          {(selected) => (
            <View style={{ gap: 12 }}>
              <Text testID="phone-account" style={body()}>
                {account(selected())}
              </Text>

              <Field id="phone-number" label={t("phone.number")} value={number} />
              <If when={number() && !parsed()}>
                <Text style={{ ...note(), color: c().accent }}>{t("phone.invalidNumber")}</Text>
              </If>

              <Text style={note()}>{t("phone.confirm")}</Text>

              <If when={failed()}>
                <Text testID="phone-error" style={{ ...note(), color: c().accent }}>
                  {failed()}
                </Text>
              </If>

              <View style={row}>
                <If when={selected().mediaCall.canDialSip()}>
                  <Action
                    id="phone-dial-sip"
                    disabled={!parsed() || opening()}
                    primary
                    label={t("voice.dialSip")}
                    action={() => void dialInApp()}
                  />
                </If>

                <Action
                  id="phone-confirm"
                  disabled={!parsed() || opening()}
                  primary={!selected().mediaCall.canDialSip()}
                  label={t("phone.transfer")}
                  action={() => void confirm()}
                />
              </View>
            </View>
          )}
        </If>

        <Action id="phone-cancel" label={t("message.cancel")} action={phone.cancel} />
      </Scroll>
    </Dialog>
  );
}

export function CallHistory(p: { w: Workspace; phone: Phone }) {
  const filter = signal<CallFilter>("all");
  const items = signal<CallRecord[]>([]);
  const selected = signal<CallRecord | null>(null);
  const visible = signal(false);
  const total = signal(0);
  const task = useTask();
  const contact = signal("");
  const name = (e: CallRecord) =>
    e.contactName ||
    e.contactUsername ||
    e.externalContactName ||
    e.contactExtension ||
    t("calls.unknown");

  function load(next: CallFilter, append = false) {
    selected.set(null);
    filter.set(next);

    if (!append) {
      items.set([]);
      total.set(0);
    }

    void task.run(
      (signal) => p.w.client.callHistory(next, items().length, signal),
      (result) => {
        total.set(result.items.length ? result.total : items().length);
        items.update((old) => {
          const seen = new Set(old.map((e) => e._id));
          return [...old, ...result.items.filter((e) => !seen.has(e._id))];
        });
      },
    );
  }

  function showContact(item: CallRecord) {
    if (item.contactUsername) {
      contact.set(item.contactUsername);
    } else if (item.contactId) {
      void task.run(
        () => p.w.client.userInfo(item.contactId!, true),
        (user) => {
          if (user.id === item.contactId) {
            contact.set(user.username);
          }
        },
      );
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <Action
          id="call-history"
          label={t("calls.title")}
          primary={visible()}
          action={() => {
            visible.set(!visible());
            if (visible()) {
              load("all");
            } else {
              task.clear();
              items.set([]);
              selected.set(null);
              contact.set("");
            }
          }}
        />
      </View>

      <If when={visible()}>
        <View style={row}>
          <Each of={["all", "inbound", "outbound", "missed"] as const}>
            {(kind) => (
              <Action
                id={"calls-" + kind()}
                primary={filter() === kind()}
                label={t(`calls.${kind()}`)}
                action={() => load(kind())}
              />
            )}
          </Each>
        </View>

        <Feedback task={task} empty={!items().length} />

        <If
          when={selected()}
          else={
            <>
              <Each of={items()} key={(e) => e._id}>
                {(item) => (
                  <View
                    testID={"call-" + item()._id}
                    style={{ ...card(), cursor: "pointer" }}
                    role="button"
                    onPress={() =>
                      void task.run(
                        (signal) => p.w.client.callRecord(item()._id, signal),
                        (value) => selected.set(value),
                      )
                    }
                  >
                    <Text style={body()}>
                      {name(item()) + " · " + t(`calls.${item().direction}`)}
                    </Text>

                    <Text style={note()}>
                      {localStamp(item().ts) + " · " + t(`calls.${item().state}`)}
                    </Text>
                  </View>
                )}
              </Each>

              <If when={items().length < total()}>
                <Action
                  id="calls-more"
                  label={t("room.loadMore")}
                  disabled={task.busy()}
                  action={() => load(filter(), true)}
                />
              </If>
            </>
          }
        >
          {(item) => (
            <View style={card()}>
              <Text style={body()}>{name(item()) + " · " + t(`calls.${item().state}`)}</Text>
              <Text style={note()}>
                {localStamp(item().ts) +
                  " · " +
                  t("calls.duration", { seconds: Math.max(0, item().duration || 0) })}
              </Text>

              <Text style={body()}>
                {item().contactExtension || item().contactUsername || ""}
              </Text>

              <View style={row}>
                <Action
                  id="call-back"
                  label={t("login.back")}
                  action={() => {
                    task.clear();
                    selected.set(null);
                  }}
                />

                <If when={item().contactUsername || item().contactId}>
                  <Action
                    id="call-contact"
                    label={t("calls.contact")}
                    action={() => showContact(item())}
                  />
                </If>

                <Action
                  id="call-dial"
                  disabled={!p.phone.enabled()}
                  label={t("phone.open")}
                  action={() => {
                    const ext = (item().contactExtension ?? "").replace(/#/g, "%23");
                    const number = parsePhoneLink("tel:" + ext)?.number ?? "";
                    p.phone.start({ number, rawUri: "" }, p.w);
                  }}
                />
              </View>
            </View>
          )}
        </If>

        <If when={contact()}>
          <UserCardDialog w={p.w} username={contact()} close={() => contact.set("")} />
        </If>
      </If>
    </View>
  );
}
