import { signal } from "nsh";
import { hiddenAppActions } from "./preferences";
import type { Room, Message } from "./protocol";
import type { Workspace } from "./workspace";

export type Context = "messageAction" | "messageBoxAction" | "roomAction";

export type AppButton = {
  appId: string;
  context: Context;
  actionId: string;
  labelI18n: string;
  category?: string;
  when?: Partial<
    Record<
      | "roomTypes"
      | "messageActionContext"
      | "hasOneRole"
      | "hasAllRoles"
      | "hasOnePermission"
      | "hasAllPermissions",
      string[]
    >
  >;
};

export type ComponentLink = { appId: string; name: string; description?: string; url: string };
export const appId = (id: unknown): id is string =>
  typeof id === "string" && /^[\w-]{1,160}$/.test(id);
export const safeKey = (key: unknown): key is string =>
  typeof key === "string" &&
  !!key &&
  key.length <= 200 &&
  !["constructor", "__proto__", "prototype"].includes(key) &&
  !/[\p{Cc}]/u.test(key);

export function plain(value: unknown): string {
  return (
    typeof value === "string"
      ? value
      : value && typeof value === "object" && "text" in value && typeof value.text === "string"
        ? value.text
        : ""
  ).slice(0, 4000);
}

export function safeComponentUrl(input: unknown, base: string) {
  if (
    typeof input !== "string" ||
    !input ||
    input.length > 2048 ||
    /[\s\\\p{Cc}]/u.test(input)
  ) {
    return;
  }

  try {
    const url = new URL(input, base + "/");

    if (
      url.username ||
      url.password ||
      url.hash ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" && url.origin === new URL(base).origin)
      )
    ) {
      return;
    }

    if (
      [...url.searchParams.keys()].some((k) =>
        /^(?:t|rc_token|token|authToken|access_token|password|authorization)$/i.test(k),
      )
    ) {
      return;
    }

    return url.href;
  } catch {
    return;
  }
}

export function supportLink(url: string, base: string, uid: string, rid: string) {
  const link = safeComponentUrl(url, base);

  if (!link || !uid || !rid) {
    return;
  }

  const target = new URL(link);
  target.searchParams.set("uid", uid);
  target.searchParams.set("rid", rid);
  return target.href;
}

export function filterButton(
  action: AppButton,
  context: Context,
  room: Room,
  roles: string[],
  permission: (id: string) => boolean,
  hidden: string[],
  thread = false,
) {
  if (
    !appId(action?.appId) ||
    !safeKey(action.actionId) ||
    action.context !== context ||
    typeof action.labelI18n !== "string" ||
    !action.labelI18n.trim() ||
    room.encrypted ||
    (action.category && action.category !== "default")
  ) {
    return false;
  }

  if (
    hidden.includes(action.actionId) ||
    hidden.includes(action.appId + "/" + action.actionId)
  ) {
    return false;
  }

  const when = action.when ?? {};
  const kinds = room.livechat
    ? ["livechat"]
    : room.section === "direct"
      ? [room.username ? "direct" : "direct_multiple"]
      : [
          (room.private ? "private" : "public") + "_channel",
          ...(room.prid
            ? [(room.private ? "private" : "public") + "_discussion"]
            : room.teamMain
              ? [(room.private ? "private" : "public") + "_team"]
              : []),
        ];
  const has = (id: string) => roles.includes(id);

  if (
    typeof when !== "object" ||
    Object.values(when).some((arr) => !Array.isArray(arr) || !arr.every(safeKey))
  ) {
    return false;
  }

  return (
    (!when.roomTypes || when.roomTypes.some((k) => kinds.includes(k))) &&
    (!when.messageActionContext ||
      context !== "messageAction" ||
      when.messageActionContext.includes(thread ? "threads" : "message")) &&
    (!when.hasOneRole || when.hasOneRole.some(has)) &&
    (!when.hasAllRoles || when.hasAllRoles.every(has)) &&
    (!when.hasAllPermissions || when.hasAllPermissions.every(permission)) &&
    (!when.hasOnePermission || when.hasOnePermission.some(permission))
  );
}

export interface Control {
  type: string;
  appId?: string;
  actionId?: string;
  blockId?: string;
  text?: unknown;
  value?: string;
  label?: unknown;
  placeholder?: unknown;
  initialValue?: string;
  initial_value?: string;
  optional?: boolean;
  options?: { text?: unknown; value: string }[];
  element?: Control;
  elements?: Control[];
  accessory?: Control;
  url?: string;
}

export type Form = {
  id: string;
  appId: string;
  blocks: Control[];
  title?: unknown;
  submit?: Control;
  close?: Control;
  submit_disabled?: boolean;
  notifyOnClose?: boolean;
  clearOnClose?: boolean;
  state?: Record<string, Record<string, string>>;
};

export type ActionSource = { rid: string; appId: string; mid?: string; tmid?: string };

type Pending = { source: ActionSource; timer: number; complete: (value: unknown) => void };
type Surface = { view: Form; source: ActionSource; version: number };

export function validForm(view: Form, app: string) {
  return (
    !!view &&
    safeKey(view.id) &&
    view.appId === app &&
    Array.isArray(view.blocks) &&
    view.blocks.length <= 100 &&
    view.blocks.every(
      (b) =>
        b &&
        typeof b.type === "string" &&
        (!b.appId || b.appId === app) &&
        (!b.blockId || safeKey(b.blockId)) &&
        (!b.elements ||
          (Array.isArray(b.elements) &&
            b.elements.length <= 60 &&
            b.elements.every((e) => e && typeof e.type === "string"))),
    )
  );
}

export function blockButtons(block: Control) {
  const els =
    block.type === "actions" ? block.elements : block.accessory ? [block.accessory] : [];
  return Array.isArray(els)
    ? els.filter((e) => e?.type === "button" && safeKey(e.actionId) && plain(e.text) && !e.url)
    : [];
}

// Windows in a native app share the JS session. A vote is scoped to the
// account, message, app and action, regardless of which window submitted it.
const submitted = new Map<string, number>();

export class AppActions {
  readonly actions = signal<AppButton[]>([]);
  readonly links = signal<ComponentLink[]>([]);
  readonly support = signal("");
  readonly surface = signal<Surface | null>(null);
  readonly busy = signal(false);
  readonly error = signal("");
  private stack: Surface[] = [];
  private seq = 0;
  private generation = 0;
  private viewVersion = 0;
  private pending = new Map<string, Pending>();
  private controller?: AbortController;

  constructor(private w: Workspace) {}

  async refresh() {
    const seq = ++this.seq;
    if (this.w.cachedOffline() || this.w.status() === "expired") {
      return;
    }

    const [buttons, links] = await Promise.all([
      this.w.client.appButtons().catch(() => []),
      this.w.client.externalComponents().catch(() => []),
    ]);

    if (this.seq !== seq || this.w.status() === "expired") {
      return;
    }

    const seen = new Set<string>();
    this.actions.set(
      Array.isArray(buttons)
        ? buttons.slice(0, 250).filter((button) => {
            if (
              !appId(button?.appId) ||
              !safeKey(button.actionId) ||
              !safeKey(button.context)
            ) {
              return false;
            }

            const key = JSON.stringify([button.context, button.appId, button.actionId]);
            if (seen.has(key)) {
              return false;
            }

            seen.add(key);
            return true;
          })
        : [],
    );

    this.links.set(
      Array.isArray(links)
        ? links
            .filter(
              (l) =>
                appId(l?.appId) &&
                typeof l.name === "string" &&
                l.name.trim() &&
                safeComponentUrl(l.url, this.w.client.base),
            )
            .slice(0, 80)
        : [],
    );
  }

  available(context: Context, room: Room, thread = false) {
    if (
      this.w.cachedOffline() ||
      this.w.accessChanging() ||
      this.w.status() === "expired" ||
      room.encrypted
    ) {
      return [];
    }

    const roles = [...(this.w.me.roles ?? []), ...(room.roles ?? [])];
    const hidden = hiddenAppActions(context);
    return this.actions().filter((a) =>
      filterButton(a, context, room, roles, (key) => this.w.allowed(key, room), hidden, thread),
    );
  }

  start(action: AppButton, rid: string, m?: Message, draft?: string, tmid?: string) {
    const room = this.w.room();

    if (
      !room ||
      room.id !== rid ||
      !this.available(action.context, room, !!(tmid || m?.tmid)).includes(action)
    ) {
      return;
    }

    if (action.context === "messageAction" && (!m || m.rid !== rid || m.systemType === "rm")) {
      return;
    }

    if (action.context === "messageBoxAction" && (!this.w.canPost() || this.w.editing())) {
      return;
    }

    const source = { appId: action.appId, rid, mid: m?.id, tmid: tmid || m?.tmid };
    return this.send(source, {
      type: "actionButton",
      actionId: action.actionId,
      payload: {
        context: action.context,
        ...(action.context === "messageBoxAction" ? { message: draft ?? "" } : {}),
      },
    });
  }

  showBlock(app: string, id: string) {
    return !hiddenAppActions("messageAction").some((k) => k === app + "/" + id || k === id);
  }

  block(source: ActionSource, block: Control, button: Control, viewId?: string) {
    if (
      !safeKey(button.actionId) ||
      !safeKey(block.blockId) ||
      !blockButtons(block).includes(button) ||
      !appId(source.appId)
    ) {
      return;
    }

    if (
      (block.appId && block.appId !== source.appId) ||
      (button.appId && button.appId !== source.appId)
    ) {
      return;
    }

    if (!viewId && (!this.w.canPost() || !source.mid)) {
      return;
    }

    const key = source.appId + "/" + button.actionId;
    if (hiddenAppActions("messageAction").some((k) => k === key || k === button.actionId)) {
      return;
    }

    const id = viewId ?? source.mid;

    if (
      !id ||
      (viewId && (this.surface()?.view.id !== viewId || this.surface()?.source !== source))
    ) {
      return;
    }

    return this.send(source, {
      type: "blockAction",
      actionId: button.actionId,
      container: { type: viewId ? "view" : "message", id },
      payload: { blockId: block.blockId, value: button.value },
    });
  }

  submit(view: Form, state: Form["state"], cancel = false) {
    const front = this.surface();
    if (front?.view !== view || this.busy() || (!cancel && view.submit_disabled)) {
      return;
    }

    if (cancel && view.notifyOnClose === false) {
      this.pop(view.clearOnClose);
      return;
    }

    const payload = {
      view: { ...view, state },
      ...(cancel ? { viewId: view.id, isCleared: true } : {}),
    };

    return this.send(front.source, {
      type: cancel ? "viewClosed" : "viewSubmit",
      viewId: view.id,
      payload,
    });
  }

  private pop(all = false) {
    if (all) {
      this.stack = [];
    }

    this.surface.set(this.stack.pop() ?? null);
    this.error.set("");
  }

  private valid(s: ActionSource) {
    const room = this.w.room();

    return (
      !!room &&
      !room.encrypted &&
      this.w.status() !== "expired" &&
      !this.w.cachedOffline() &&
      !this.w.accessChanging() &&
      room.id === s.rid &&
      appId(s.appId)
    );
  }

  accept(data: unknown) {
    const r = data as { triggerId?: string; appId?: string; view?: Form };
    const job = r?.triggerId && this.pending.get(r.triggerId);

    if (
      !job ||
      !this.valid(job.source) ||
      r.appId !== job.source.appId ||
      (r.view?.appId && r.view.appId !== job.source.appId)
    ) {
      return false;
    }

    job.complete(data);
    return true;
  }

  private async send(
    source: ActionSource,
    action: {
      type: string;
      actionId?: string;
      payload: object;
      viewId?: string;
      container?: object;
    },
  ) {
    if (!this.valid(source) || this.busy()) {
      return;
    }

    const { appId: app, rid, mid, tmid } = source;
    const key = JSON.stringify([
      this.w.key,
      rid,
      mid,
      tmid,
      app,
      action.type,
      action.actionId,
      action.viewId,
    ]);

    const now = Date.now();

    for (const [k, time] of submitted) {
      if (time < now) {
        submitted.delete(k);
      }
    }

    if (submitted.has(key)) {
      return;
    }

    submitted.set(key, now + 5500);
    // A new user action supersedes any deferred DDP result from an empty response.
    for (const job of this.pending.values()) {
      job.complete(null);
    }

    const triggerId = crypto.randomUUID().replace(/-/g, "").slice(0, 17);
    const generation = ++this.generation;
    this.busy.set(true);
    this.error.set("");
    const controller = (this.controller = new AbortController());
    let answered = false;
    let deferred = false;
    const forget = () => {
      const job = this.pending.get(triggerId);
      if (job) {
        clearTimeout(job.timer);
      }

      this.pending.delete(triggerId);
    };

    const fail = () => {
      if (this.generation !== generation || !this.valid(source)) {
        return;
      }

      if (action.type === "viewClosed") {
        this.pop();
      } else if (this.surface()) {
        this.error.set("invalid");
      } else {
        this.w.error.set({ key: "error.appAction" });
      }
    };

    const apply = (value: unknown) => {
      if (generation !== this.generation || !this.valid(source) || !value) {
        return;
      }

      const response = value as {
        type?: string;
        view?: Form;
        viewId?: string;
        errors?: Record<string, string>[] | Record<string, string>;
      };

      const { type, view } = response;

      if (type === "errors") {
        if (response.viewId && response.viewId !== this.surface()?.view.id) {
          return;
        }

        const errors = Array.isArray(response.errors) ? response.errors : [response.errors];
        const reason = errors
          .flatMap((e) => Object.values(e ?? {}))
          .map(plain)
          .filter(Boolean)
          .join(" · ");
        if (this.surface()) {
          this.error.set(reason || "invalid");
        } else {
          fail();
        }

        return;
      }

      if (
        [
          "modal.open",
          "modal.push",
          "modal.update",
          "contextual_bar.open",
          "contextual_bar.update",
        ].includes(type ?? "")
      ) {
        if (!view || !validForm(view, app)) {
          fail();
          return;
        }

        const current = this.surface();
        if (type?.endsWith("update") && (!current || current.view.id !== view.id)) {
          return;
        }

        if (current && type === "modal.push" && this.stack.length < 2) {
          this.stack.push(current);
        }

        this.surface.set({ view, source, version: ++this.viewVersion });
      } else if (type === "modal.clear") {
        this.pop(true);
      } else if (
        (!response.viewId || response.viewId === this.surface()?.view.id) &&
        (type === "modal.close" ||
          type === "contextual_bar.close" ||
          action.type === "viewClosed" ||
          action.type === "viewSubmit")
      ) {
        this.pop(action.type === "viewClosed" && this.surface()?.view.clearOnClose);
      }

      answered = true;
    };

    try {
      const response = await new Promise<unknown>((resolve, reject) => {
        const complete = (value: unknown) => {
          if (!this.pending.has(triggerId)) {
            return;
          }

          forget();
          resolve(value);
        };

        const timer = setTimeout(() => {
          controller.abort();
          reject(Error("timeout"));
        }, 5000);
        this.pending.set(triggerId, { timer, source, complete });
        void this.w.client
          .interact(app, { ...action, triggerId, rid, mid, tmid }, controller.signal)
          .then((value) => {
            const current = this.pending.get(triggerId);
            if (!current) {
              return;
            }

            if (!value || !Object.keys(value).length) {
              if (action.type === "viewClosed" || action.type === "viewSubmit") {
                complete({});
                return;
              }
              // Release the button immediately. Keep only this trigger until the
              // original deadline for apps that deliver a view over DDP.
              deferred = true;
              answered = true;
              current.complete = (event) => {
                forget();
                apply(event);
              };

              clearTimeout(current.timer);
              current.timer = setTimeout(forget, Math.max(0, now + 5000 - Date.now()));
              resolve(null);
            } else if (value.triggerId === triggerId && value.appId === app) {
              if (!this.accept(value)) {
                reject(Error("unexpected interaction"));
              }
            } else {
              reject(Error("unexpected interaction"));
            }
          }, reject);
      });

      apply(response);
    } catch {
      fail();
    } finally {
      if (!deferred) {
        forget();
      }

      if (answered && mid && action.type === "blockAction") {
        submitted.set(key, Date.now() + 1300);
      } else {
        submitted.delete(key);
      }

      if (this.generation === generation) {
        this.busy.set(false);
      }
    }
  }

  cancel() {
    ++this.generation;
    this.controller?.abort();
    this.controller = undefined;
    for (const item of this.pending.values()) {
      item.complete(null);
    }

    this.busy.set(false);
    this.pop(true);
  }

  close() {
    ++this.seq;
    this.cancel();
    this.actions.set([]);
    this.links.set([]);
    this.support.set("");
  }
}
