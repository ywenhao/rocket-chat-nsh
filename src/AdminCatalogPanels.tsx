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
import { validateAsset, type SiteAsset, type AssetKind, type Role } from "./management";
import { RequestError, type CannedResponseItem } from "./protocol";
import { Action } from "./ui";
import type { Workspace } from "./workspace";
import { row, body, note, card, Field, Feedback, useTask } from "./ManagementControls";

export function SnippetPanel(p: { w: Workspace }) {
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

export function RolePanel(p: { w: Workspace }) {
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

export function AssetPanel(p: { w: Workspace; kind: AssetKind }) {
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
