import { cleanup, effect, signal, Scroll, View, Text, windowSize, type Signal } from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { Action, Tool } from "./ui";
import { row, note, card, body } from "./ManagementControls";
import { palette as c } from "./theme";
import { openWeb } from "./ExternalLinks";
import { useDismiss, useMountDismiss } from "./overlay";
import {
  appId,
  safeKey,
  plain,
  blockButtons,
  supportLink,
  safeComponentUrl,
  type Form,
  type Control,
  type ComponentLink,
  type AppButton,
} from "./appActions";
import type { Workspace } from "./workspace";
import type { Room, Message } from "./protocol";

const modal = () => ({
  width: Math.min(windowSize().width - 36, 480),
  maxHeight: windowSize().height - 50,
  padding: 16,
  backgroundColor: c().paper,
  borderRadius: 12,
  margin: "auto" as const,
});

const backdrop = { backgroundColor: "#0b122080" };

function buttonId(b: AppButton) {
  return b.appId + "/" + b.actionId;
}

export function AppComposer(p: {
  w: Workspace;
  room: Room;
  value?: string;
  getValue?: () => string;
  thread?: string;
  disabled: boolean;
}) {
  const choose = signal(false);
  const items = () => p.w.apps.available("messageBoxAction", p.room, !!p.thread);
  const currentValue = () => (p.getValue ? p.getValue() : (p.value ?? ""));
  useDismissIfOpen(choose);

  return (
    <If when={items().length > 0}>
      <Tool
        icon="moreVertical"
        id={p.thread ? "thread-apps" : "composer-apps"}
        label={t("integrated.app")}
        disabled={p.disabled || p.w.apps.busy()}
        action={() => choose.set(true)}
      />

      <If when={choose()}>
        <Dialog
          animation="none"
          testID="composer-action-list"
          accessibilityLabel={t("integrated.app")}
          onOpenChange={({ open }) => choose.set(open)}
          style={modal()}
          backdropStyle={backdrop}
        >
          <Scroll contentStyle={{ gap: 8 }}>
            <Text style={body()}>{t("integrated.app")}</Text>

            <If when={!!currentValue()}>
              <Text style={note()}>{t("integrated.share")}</Text>
              <Text style={{ ...body(), numberOfLines: 3 }}>{currentValue()}</Text>
            </If>

            <Each of={items()} key={buttonId}>
              {(item) => (
                <Action
                  label={item().labelI18n}
                  id={"run-" + buttonId(item())}
                  disabled={p.disabled || p.w.apps.busy()}
                  action={() => {
                    const action = item();
                    const value = currentValue();
                    choose.set(false);
                    void p.w.apps.start(action, p.room.id, undefined, value, p.thread);
                  }}
                />
              )}
            </Each>

            <Action label={t("message.cancel")} action={() => choose.set(false)} />
          </Scroll>
        </Dialog>
      </If>
    </If>
  );
}

function useDismissIfOpen(visible: Signal<boolean>) {
  useDismiss(visible, () => visible.set(false), 35);
}

export function ExternalTools(p: {
  w: Workspace;
  room: Room;
  support: boolean;
  close: () => void;
}) {
  const w = p.w;
  const rid = p.room.id;
  const selected = signal<ComponentLink | null>(null);
  const busy = signal(false);
  const failed = signal(false);
  let alive = true;
  const allowed = () =>
    alive &&
    !w.accessChanging() &&
    !w.cachedOffline() &&
    w.status() !== "expired" &&
    w.room()?.id === rid &&
    !w.room()?.encrypted;
  const target = () => {
    if (!allowed()) {
      return;
    }

    if (p.support) {
      return w.room()?.livechat && w.isLivechatAgent()
        ? supportLink(w.apps.support(), w.client.base, w.me.id, rid)
        : undefined;
    }

    const link = selected();
    if (link && w.apps.links().includes(link)) {
      return safeComponentUrl(link.url, w.client.base);
    }

    return;
  };

  function back() {
    if (selected() && !p.support) {
      selected.set(null);
      failed.set(false);
    } else {
      p.close();
    }
  }

  useMountDismiss(back, 35);

  cleanup(() => {
    alive = false;
    selected.set(null);
  });

  effect(() => {
    if (!allowed() || (p.support && !target())) {
      p.close();
    }
  });

  async function open() {
    const url = target();
    if (!url || busy()) {
      return;
    }

    busy.set(true);
    failed.set(false);

    try {
      if (p.support) {
        const pub = await w.client.publicSettings();
        if (!allowed()) {
          return;
        }

        w.apps.support.set(pub.supportTool ?? "");
        const [rooms, access] = await Promise.all([w.refreshRooms(), w.refreshAccess()]);
        if (!rooms || !access) {
          throw Error("membership");
        }
      } else {
        const link = selected();
        const current = await w.client.externalComponents();

        if (
          !current.some(
            (c) => c.appId === link?.appId && c.name === link.name && c.url === link.url,
          )
        ) {
          throw Error("disabled");
        }
      }

      if (!alive || url !== target()) {
        return;
      }

      if (!(await openWeb(url)).opened) {
        throw Error("open");
      }

      if (alive) {
        p.close();
      }
    } catch {
      if (alive) {
        failed.set(true);
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  return (
    <Dialog
      animation="none"
      testID="external-tools"
      accessibilityLabel={t("integrated.component")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      style={modal()}
      backdropStyle={backdrop}
    >
      <Scroll contentStyle={{ gap: 9 }}>
        <Text style={{ ...body(), fontSize: 17, fontWeight: 600 }}>
          {p.support
            ? t("integrated.support")
            : (selected()?.name ?? t("integrated.component"))}
        </Text>

        <Text style={note()}>{w.displayName() + " · " + p.room.name}</Text>

        <If
          when={p.support || selected()}
          else={
            <Each of={w.apps.links()}>
              {(link) => (
                <Action
                  label={link().name}
                  id={"component-" + link().appId}
                  action={() => selected.set(link())}
                />
              )}
            </Each>
          }
        >
          <Text style={body()}>{plain(selected()?.description)}</Text>
          <Text style={note()}>{t(p.support ? "integrated.customer" : "integrated.url")}</Text>
          <Text style={body()}>{target() ?? t("integrated.restricted")}</Text>
          <If when={failed()}>
            <Text style={{ ...body(), color: c().accent }}>{t("error.openLink")}</Text>
          </If>

          <View style={row}>
            <If when={!p.support}>
              <Action id="tools-back" label={t("integrated.back")} action={back} />
            </If>

            <Action
              primary
              id="tools-open"
              label={t("integrated.open")}
              disabled={!target() || busy()}
              action={open}
            />
          </View>
        </If>

        <Action id="tools-close" label={t("message.cancel")} action={p.close} />
      </Scroll>
    </Dialog>
  );
}

type State = NonNullable<Form["state"]>;

function input(block: Control) {
  const e = block.element;

  if (
    !safeKey(block.blockId) ||
    !safeKey(e?.actionId) ||
    !e ||
    !["plain_text_input", "static_select", "datepicker", "number_input", "timepicker"].includes(
      e.type,
    )
  ) {
    return;
  }

  return { key: block.blockId, name: e.actionId, element: e };
}

export function AppForm(p: { w: Workspace; view: Form }) {
  const { w, view } = p;
  const apps = w.apps;
  const values = signal<State>({});
  const initial: State = {};

  for (const block of view.blocks) {
    const item = input(block);
    if (!item) {
      continue;
    }

    const { key, name, element } = item;
    initial[key] = {
      ...initial[key],
      [name]: plain(view.state?.[key]?.[name] ?? element.initialValue ?? element.initial_value),
    };
  }

  values.set(initial);
  const valid = () =>
    view.blocks.every((b) => {
      if (b.type !== "input") {
        return true;
      }

      const field = input(b);
      if (!field) {
        return false;
      }

      const value = values()[field.key]?.[field.name] ?? "";
      if (!value.trim()) {
        return !!b.optional;
      }

      if (field.element.type === "static_select") {
        return (
          Array.isArray(field.element.options) &&
          field.element.options.some((o) => o?.value === value)
        );
      }

      return true;
    });

  function close() {
    if (apps.busy()) {
      apps.cancel();
      return;
    }

    void apps.submit(view, values(), true);
  }

  useMountDismiss(close, 35);

  return (
    <Dialog
      animation="none"
      testID="app-form"
      accessibilityLabel={plain(view.title) || t("integrated.app")}
      style={modal()}
      backdropStyle={backdrop}
      onOpenChange={({ open }) => {
        if (!open) {
          close();
        }
      }}
    >
      <Scroll contentStyle={{ gap: 10 }}>
        <Text style={{ ...body(), fontWeight: 600, fontSize: 17 }}>
          {plain(view.title) || view.appId}
        </Text>

        <Text style={note()}>{view.appId + " · " + w.room()?.name}</Text>

        <Each of={view.blocks}>
          {(b) => {
            const field = () => input(b());

            return (
              <View style={{ gap: 5 }}>
                <If when={b().type === "divider"}>
                  <View style={{ height: 1, backgroundColor: c().line }} />
                </If>

                <If when={plain(b().text) || plain(b().label)}>
                  <Text style={body()}>{plain(b().label) || plain(b().text)}</Text>
                </If>

                <If when={field()}>
                  {(f) => {
                    const value = () => values()[f().key]?.[f().name] ?? "";
                    const change = (v: string) =>
                      values.update((state) => ({
                        ...state,
                        [f().key]: { ...state[f().key], [f().name]: v },
                      }));
                    return (
                      <If
                        when={f().element.type === "static_select"}
                        else={
                          <Input
                            testID={"app-input-" + f().name}
                            autoCorrect={false}
                            value={value()}
                            readonly={apps.busy()}
                            accessibilityLabel={plain(b().label) || f().name}
                            placeholder={plain(f().element.placeholder)}
                            onChange={(e) => change(e.value)}
                            style={{
                              height: 38,
                              paddingHorizontal: 8,
                              borderColor: c().line,
                              borderWidth: 1,
                              borderRadius: 7,
                              color: c().ink,
                            }}
                          />
                        }
                      >
                        <View style={row}>
                          <Each
                            of={
                              Array.isArray(f().element.options)
                                ? f().element.options!.filter(
                                    (o) => typeof o?.value === "string",
                                  )
                                : []
                            }
                          >
                            {(o) => (
                              <Action
                                disabled={apps.busy()}
                                primary={o().value === value()}
                                label={plain(o().text) || o().value}
                                action={() => change(o().value)}
                              />
                            )}
                          </Each>
                        </View>
                      </If>
                    );
                  }}
                </If>

                <View style={row}>
                  <Each of={blockButtons(b())}>
                    {(button) => (
                      <Action
                        disabled={apps.busy()}
                        label={plain(button().text)}
                        action={() => {
                          const source = apps.surface()?.source;
                          if (source) {
                            void apps.block(source, b(), button(), view.id);
                          }
                        }}
                      />
                    )}
                  </Each>
                </View>
              </View>
            );
          }}
        </Each>

        <If when={!valid() || apps.error()}>
          <Text style={{ ...body(), color: c().accent }}>
            {apps.error() && apps.error() !== "invalid"
              ? apps.error()
              : t("integrated.invalid")}
          </Text>
        </If>

        <View style={row}>
          <Action
            id="app-close"
            label={plain(view.close?.text) || t("message.cancel")}
            action={close}
          />

          <If when={view.submit}>
            <Action
              id="app-submit"
              primary
              label={plain(view.submit?.text) || t("integrated.submit")}
              disabled={!valid() || !!view.submit_disabled || apps.busy()}
              action={() => void apps.submit(view, values())}
            />
          </If>
        </View>
      </Scroll>
    </Dialog>
  );
}

export function MessageBlocks(p: { w: Workspace; message: Message }) {
  return (
    <Each of={p.message.blocks ?? []}>
      {(block) => (
        <View style={card()}>
          <If when={plain(block().text)}>
            <Text style={body()}>{plain(block().text)}</Text>
          </If>

          <View style={row}>
            <Each of={blockButtons(block())}>
              {(button) => {
                const app = () => button().appId ?? block().appId;

                return (
                  <If when={appId(app()) && p.w.apps.showBlock(app()!, button().actionId!)}>
                    <Action
                      id={"app-vote-" + button().actionId}
                      label={plain(button().text)}
                      disabled={p.w.apps.busy() || !p.w.canPost()}
                      action={() =>
                        void p.w.apps.block(
                          {
                            appId: app()!,
                            rid: p.message.rid,
                            mid: p.message.id,
                            tmid: p.message.tmid,
                          },

                          block(),
                          button(),
                        )
                      }
                    />
                  </If>
                );
              }}
            </Each>
          </View>
        </View>
      )}
    </Each>
  );
}
