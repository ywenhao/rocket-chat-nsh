import { signal, View, Text } from "nsh";
import { t } from "nsh/i18n";
import {
  assignment,
  permitted,
  validAttribute,
  type Attribute,
  type Definition,
  type ControlledRoom,
  type MemberPreview,
} from "./access";
import { body, note, row, card, Field, Feedback, useTask } from "./ManagementControls";
import { RequestError } from "./protocol";
import type { Workspace } from "./workspace";
import { Action } from "./ui";

function same(a: Attribute[], b: Attribute[]) {
  return JSON.stringify(assignment(a)) === JSON.stringify(assignment(b));
}

export function RoomAccess(p: {
  w: Workspace;
  room: ControlledRoom;
  admin?: boolean;
  changed?: () => void;
}) {
  const task = useTask();
  const api = p.w.client.management.access;
  const rid = p.room._id;
  const options = signal<Attribute[]>([]);
  const required = signal<string[]>([]);
  const original = signal<Attribute[]>([]);
  const draft = signal<Attribute[]>([]);
  const preview = signal<MemberPreview | null>(null);
  const open = signal(false);
  const saved = signal(false);
  const allowed = () => {
    if (p.admin) {
      return p.w.accessAdmin("rooms");
    }

    const room = p.w.room();
    return !!room && room.id === rid && p.w.manageAccess(room);
  };

  const permittedDraft = () =>
    allowed() && permitted(draft(), options(), required()) && !same(original(), draft());
  const canSave = () =>
    permittedDraft() &&
    !task.busy() &&
    !!preview() &&
    !preview()?.next &&
    preview()?.editor !== "inconclusive";

  function load() {
    if (!allowed()) {
      return;
    }

    open.set(true);
    preview.set(null);
    options.set([]);
    draft.set([]);
    original.set([]);
    saved.set(false);
    void task.run(
      async (signal) => {
        const state = p.admin ? p.room : p.w.rooms().find((r) => r.id === rid);
        if (!state || state.abacAttributesRedacted || !assignment(state.abacAttributes ?? [])) {
          throw new RequestError(403, "error.forbidden");
        }

        const list = await api.choices(rid, signal);

        return { list, attrs: state.abacAttributes ?? [] };
      },

      ({ list, attrs }) => {
        options.set(list.attributes);
        required.set(list.requiredKeys);
        original.set(attrs);
        draft.set(attrs);
      },
    );
  }

  function toggle(key: string, v: string) {
    if (preview() || task.busy()) {
      return;
    }

    const next = draft().filter((a) => a.key !== key);
    const old = draft().find((a) => a.key === key)?.values ?? [];
    const values = old.includes(v) ? old.filter((item) => item !== v) : [...old, v];
    if (values.length) {
      next.push({ key, values });
    }

    draft.set(next);
    saved.set(false);
  }

  function review() {
    if (task.busy() || !permittedDraft()) {
      return;
    }

    const previous = preview();
    void task.run(
      (signal) => api.preview(rid, draft(), signal, previous?.next),
      (r) => {
        preview.set(
          !previous
            ? r
            : {
                ...r,
                editor: previous.editor ?? r.editor,
                members: [...previous.members, ...r.members],
              },
        );
      },
    );
  }

  function save() {
    if (!canSave()) {
      return;
    }

    const next = draft();
    void task.run(
      async (signal) => {
        const joined = p.w.rooms().find((r) => r.id === rid);

        if (
          !allowed() ||
          !(await p.w.refreshRooms()) ||
          signal.aborted ||
          !allowed() ||
          (joined &&
            !same(original(), p.w.rooms().find((r) => r.id === rid)?.abacAttributes ?? []))
        ) {
          throw new RequestError(409, "error.staleSetup");
        }

        await api.assign(rid, next, signal);
        if (preview()?.editor === "nonCompliant" && joined) {
          p.w.removeMembership(rid);
        }
        // Re-read the subscription even if the panel was closed in flight.
        const ok = await p.w.refreshRooms();
        const current = p.w.rooms().find((r) => r.id === rid);

        if (joined && !ok) {
          // A superseded or failed fetch is not a revocation. Block writes until
          // a fresh subscription snapshot confirms whether to purge the draft.
          p.w.invalidateAccess(rid);
          throw new RequestError(0, "error.network");
        }

        if (
          current &&
          (current.abacAttributesRedacted || !same(next, current.abacAttributes ?? []))
        ) {
          throw new RequestError(409, "error.staleSetup");
        }

        if ((current || p.admin) && !signal.aborted && allowed()) {
          const result = await api.preview(rid, next, signal);
          if (result.editor === "inconclusive") {
            throw new RequestError(409, "error.staleSetup");
          }
        }
      },

      () => {
        saved.set(true);
        preview.set(null);
        original.set(next);
        open.set(false);
        p.changed?.();
      },
    );
  }

  return (
    <View style={{ gap: 7 }}>
      <Action
        id={"access-room-" + rid}
        label={t("access.title")}
        primary={open()}
        action={() => {
          if (open()) {
            task.clear();
            open.set(false);
            preview.set(null);
          } else {
            load();
          }
        }}
      />

      <If when={saved()}>
        <Text style={note()}>{t("admin.sent")}</Text>
      </If>

      <If when={open() && allowed()}>
        <Feedback task={task} />

        <If
          when={preview()}
          else={
            <>
              <Each of={options()} key={(a) => a.key}>
                {(option) => (
                  <View style={card()}>
                    <Text style={body()}>
                      {option().key + (required().includes(option().key) ? " *" : "")}
                    </Text>

                    <View style={row}>
                      <Each of={option().values}>
                        {(v) => (
                          <Action
                            id={"access-value-" + option().key + "-" + v()}
                            label={v()}
                            primary={
                              !!draft()
                                .find((a) => a.key === option().key)
                                ?.values.includes(v())
                            }
                            disabled={task.busy()}
                            action={() => toggle(option().key, v())}
                          />
                        )}
                      </Each>
                    </View>
                  </View>
                )}
              </Each>

              <Text style={note()}>{t("access.rules")}</Text>
              <Action
                id="access-review"
                label={t("access.review")}
                primary
                disabled={!permittedDraft() || task.busy()}
                action={review}
              />
            </>
          }
        >
          {(info) => (
            <View style={card()}>
              <Text style={body()}>{t("access.review") + " · " + info().members.length}</Text>
              <If when={info().editor && info().editor !== "compliant"}>
                <Text style={body()}>{t("access.self")}</Text>
              </If>

              <Each of={info().members}>
                {(m) => (
                  <Text style={body()}>
                    {(m().name || m().username || m()._id) + " · " + t(`access.${m().verdict}`)}
                  </Text>
                )}
              </Each>

              <If when={info().next}>
                <Action
                  id="access-more"
                  disabled={task.busy()}
                  label={t("room.loadMore")}
                  action={review}
                />
              </If>

              <View style={row}>
                <Action
                  label={t("login.back")}
                  disabled={task.busy()}
                  action={() => preview.set(null)}
                />

                <Action
                  id="access-apply"
                  label={t("admin.save")}
                  disabled={!canSave()}
                  primary
                  action={save}
                />
              </View>
            </View>
          )}
        </If>
      </If>
    </View>
  );
}

export function AccessAdmin(p: { w: Workspace }) {
  const task = useTask();
  const api = p.w.client.management.access;
  const list = signal<Definition[]>([]);
  const rooms = signal<ControlledRoom[]>([]);
  const total = signal(0);
  const scope = signal<string | null>(p.w.accessAdmin("definitions") ? null : "");
  const editing = signal<Definition | undefined>(undefined);
  const key = signal("");
  const values = signal("");
  const confirm = signal<"remove" | "save" | null>(null);

  function clear() {
    editing.set(undefined);
    key.set("");
    values.set("");
    confirm.set(null);
  }

  function load(append = false) {
    if (!p.w.accessAdmin("definitions")) {
      return;
    }

    clear();
    scope.set(null);
    rooms.set([]);

    if (!append) {
      list.set([]);
      total.set(0);
    }

    void task.run(
      (signal) => api.definitions(list().length, signal),
      (r) => {
        list.update((prev) => [...prev, ...r.attributes]);
        total.set(r.total);
      },
    );
  }

  function assignments(name: string, append = false) {
    if (!p.w.accessAdmin("rooms")) {
      return;
    }

    scope.set(name);
    clear();

    if (!append) {
      rooms.set([]);
      total.set(0);
    }

    void task.run(
      (signal) => api.rooms(name, rooms().length, signal),
      (r) => {
        rooms.update((prev) => [...prev, ...r.rooms]);
        total.set(r.total);
      },
    );
  }

  const draft = () => ({
    key: key().trim(),
    values: values()
      .split(/[,，]/)
      .map((v) => v.trim()),
  });

  function save() {
    const mode = confirm();
    if (!mode || task.busy() || !p.w.accessAdmin("definitions") || !validAttribute(draft())) {
      return;
    }

    void task.run(
      (signal) => api.save(draft(), editing(), mode === "remove", signal),
      () => {
        load();
        void p.w.refreshRooms();
      },
    );
  }

  if (p.w.accessAdmin("definitions")) {
    load();
  } else {
    assignments("");
  }

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <If when={p.w.accessAdmin("definitions")}>
          <Action
            label={t("access.definitions")}
            primary={scope() === null}
            disabled={task.busy()}
            action={() => load()}
          />
        </If>

        <If when={p.w.accessAdmin("rooms")}>
          <Action
            label={t("access.rooms")}
            id="access-assignments"
            primary={scope() !== null}
            disabled={task.busy()}
            action={() => assignments("")}
          />
        </If>
      </View>

      <Feedback task={task} />

      <If when={scope() === null && p.w.accessAdmin("definitions")}>
        <View style={card()}>
          <View style={row}>
            <Field
              id="attribute-key"
              label={t("access.key")}
              value={key}
              disabled={!!confirm()}
            />

            <Field
              id="attribute-values"
              label={t("access.values")}
              value={values}
              disabled={!!confirm()}
            />
          </View>

          <View style={row}>
            <If
              when={confirm()}
              else={
                <>
                  <Action
                    id="attribute-save"
                    primary
                    label={t("admin.save")}
                    action={() => confirm.set("save")}
                    disabled={task.busy() || !validAttribute(draft())}
                  />

                  <If when={editing()}>
                    <Action
                      id="attribute-delete"
                      label={t("access.delete")}
                      disabled={task.busy()}
                      action={() => {
                        key.set(editing()!.key);
                        values.set(editing()!.values.join(","));
                        confirm.set("remove");
                      }}
                    />
                  </If>
                </>
              }
            >
              <Text style={note()}>
                {t(confirm() === "remove" ? "access.removeConfirm" : "admin.reviewSettings")}
              </Text>

              <Action
                primary
                id="attribute-confirm"
                label={t("security.confirm")}
                action={save}
                disabled={task.busy()}
              />
            </If>

            <Action label={t("message.cancel")} action={clear} disabled={task.busy()} />
          </View>
        </View>

        <Each of={list()} key={(a) => a._id}>
          {(a) => (
            <View style={card()}>
              <Text style={body()}>{a().key + " · " + a().values.join(", ")}</Text>

              <View style={row}>
                <Action
                  id={"attribute-edit-" + a()._id}
                  label={t("access.edit")}
                  disabled={task.busy()}
                  action={() => {
                    clear();
                    editing.set(a());
                    key.set(a().key);
                    values.set(a().values.join(","));
                  }}
                />

                <If when={p.w.accessAdmin("rooms")}>
                  <Action
                    id={"attribute-scope-" + a()._id}
                    label={t("access.rooms")}
                    disabled={task.busy()}
                    action={() => assignments(a().key)}
                  />
                </If>
              </View>
            </View>
          )}
        </Each>

        <If when={total() > list().length}>
          <Action label={t("room.loadMore")} disabled={task.busy()} action={() => load(true)} />
        </If>
      </If>

      <If when={scope() !== null && p.w.accessAdmin("rooms")}>
        <Text style={note()}>{(scope() || t("access.rooms")) + " · " + total()}</Text>

        <Each of={rooms()} key={(r) => r._id}>
          {(room) => (
            <View style={card()}>
              <Text style={body()}>{room().fname || room().name || room()._id}</Text>

              <If
                when={!room().abacAttributesRedacted}
                else={<Text style={note()}>{t("error.forbidden")}</Text>}
              >
                <Each of={room().abacAttributes ?? []}>
                  {(item) => (
                    <Text style={note()}>{item().key + " · " + item().values.join(", ")}</Text>
                  )}
                </Each>

                <RoomAccess
                  w={p.w}
                  room={room()}
                  admin
                  changed={() => assignments(scope() || "")}
                />
              </If>
            </View>
          )}
        </Each>

        <If when={total() > rooms().length}>
          <Action
            label={t("room.loadMore")}
            disabled={task.busy()}
            action={() => assignments(scope() || "", true)}
          />
        </If>
      </If>
    </View>
  );
}
