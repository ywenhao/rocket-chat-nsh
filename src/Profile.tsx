import { batch, cleanup, computed, Picker, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { noticeText, type ErrorKey, type Notice } from "./language";
import {
  avatarData,
  maxAvatarSize,
  reason,
  RequestError,
  type Profile,
  type VerificationMethod,
} from "./protocol";
import { palette as c } from "./theme";
import { Action, Avatar, Tool } from "./ui";
import type { Workspace } from "./workspace";

const row = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
const hint = () => ({ color: c().muted, fontSize: 13 });
const fields = ["name", "username", "nickname", "email", "bio"] as const;

function Field(p: {
  id: string;
  label: string;
  value: string;
  change: (value: string) => void;
  locked?: boolean;
  secret?: boolean;
  multiline?: boolean;
  submit?: () => void;
}) {
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
      <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{p.label}</Text>
      <Input
        testID={p.id}
        accessibilityLabel={p.label}
        value={p.value}
        onChange={(e) => p.change(e.value)}
        onSubmit={p.submit}
        readonly={p.locked}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        masked={p.secret}
        multiline={p.multiline}
        style={{
          height: p.multiline ? 70 : 36,
          paddingHorizontal: 10,
          paddingVertical: p.multiline ? 8 : 0,
          backgroundColor: p.locked ? c().panel : c().paper,
          borderRadius: 7,
          borderColor: c().line,
          borderWidth: 1,
          fontSize: 14,
          color: p.locked ? c().muted : c().ink,
        }}
        focusStyle={{ borderColor: c().accent }}
      />
    </View>
  );
}

type AvatarDraft = { type: "file"; file: File; preview: string } | { type: "url" } | { type: "reset" };

function AvatarEditor(p: { w: Workspace; busy: boolean; setBusy: (value: boolean) => void }) {
  const w = p.w;
  const draft = signal<AvatarDraft | null>(null);
  const url = signal("");
  const error = signal<Notice | null>(null);
  const saved = signal(false);
  const locked = () => !w.client || w.policy().AllowUserAvatarChange === false || w.status() === "expired";
  const preview = () => {
    const next = draft();
    if (next?.type === "file") return next.preview;
    return next?.type === "reset" ? "" : w.avatar();
  };
  let active = true;
  cleanup(() => {
    active = false;
  });
  function stage(next: AvatarDraft | null) {
    draft.set(next);
    url.set("");
    saved.set(false);
    error.set(null);
  }
  async function pick() {
    if (locked() || p.busy) return;
    p.setBusy(true);
    error.set(null);
    saved.set(false);
    try {
      const [item] = await Picker.pickFiles({
        filters: [{ name: t("account.photo"), extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
        maxSize: maxAvatarSize,
      });
      if (!item || !active) return;
      if (!item.file) throw new RequestError(0, "error.avatarFile");
      const image = await avatarData(item.file);
      if (active) stage({ type: "file", file: item.file, preview: image });
    } catch (e) {
      if (active) error.set(e instanceof RequestError ? reason(e) : { key: "error.fileRead" });
    } finally {
      if (active) p.setBusy(false);
    }
  }
  async function apply() {
    const next = draft();
    if (!w.client || locked() || p.busy || !next) return;
    p.setBusy(true);
    error.set(null);
    try {
      await w.client.setAvatar(next.type === "file" ? next.file : next.type === "url" ? url().trim() : null);
      if (active) stage(null);
      try {
        await w.refreshProfile(true);
        if (active) saved.set(true);
      } catch {
        if (active) error.set({ key: "error.profileRefresh" });
      }
    } catch (e) {
      if (active) error.set(reason(e));
    } finally {
      if (active) p.setBusy(false);
    }
  }
  return (
    <View style={{ gap: 10 }}>
      <View style={{ ...row, gap: 15 }}>
        <Avatar name={w.me.name} size={64} src={preview()} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>{t("account.photo")}</Text>
          <View style={row}>
            <Action
              id="avatar-pick"
              label={t("account.choose")}
              action={pick}
              disabled={locked() || p.busy}
            />
            <Tool
              id="avatar-url"
              icon="link"
              label={t("account.url")}
              action={() => stage({ type: "url" })}
              disabled={locked() || p.busy}
            />
            <Tool
              id="avatar-reset"
              icon="refresh"
              label={t("account.reset")}
              action={() => stage({ type: "reset" })}
              disabled={locked() || p.busy}
            />
          </View>
        </View>
      </View>
      <If when={draft()?.type === "url"}>
        <Field
          id="avatar-address"
          label={t("account.url")}
          value={url()}
          change={(value) => url.set(value)}
          locked={p.busy}
        />
      </If>
      <If when={draft()?.type === "reset"}>
        <Text style={hint()}>{t("account.resetConfirm")}</Text>
      </If>
      <If when={draft()}>
        <View style={{ ...row, justifyContent: "flex-end" }}>
          <Action
            label={t("account.cancel")}
            id="avatar-cancel"
            action={() => stage(null)}
            disabled={p.busy}
          />
          <Action
            label={t("account.setAvatar")}
            id="avatar-apply"
            primary
            action={apply}
            disabled={p.busy || (draft()?.type === "url" && !url().trim())}
          />
        </View>
      </If>
      <If when={error()}>
        <Text accessibilityLiveRegion="polite" style={{ ...hint(), color: c().accent }}>
          {noticeText(error())}
        </Text>
      </If>
      <If when={saved()}>
        <Text accessibilityLiveRegion="polite" style={hint()}>
          {t("account.avatarSaved")}
        </Text>
      </If>
    </View>
  );
}

export function AccountForm(p: { w: Workspace; security: boolean }) {
  const w = p.w;
  // Untouched fields follow the server when an avatar change or reconnect
  // refreshes the profile while this form is open.
  const edits = signal<Partial<Profile>>({});
  const password = signal("");
  const confirm = signal("");
  const code = signal("");
  const method = signal<VerificationMethod | null>(null);
  const busy = signal(false);
  const saved = signal(false);
  const error = signal<Notice | null>(null);
  let active = true;
  cleanup(() => {
    active = false;
    password.set("");
    confirm.set("");
    code.set("");
  });

  const locked = () =>
    !w.client ||
    w.status() === "expired" ||
    w.policy().AllowUserProfileChange === false ||
    (p.security &&
      (w.policy().AllowPasswordChange === false ||
        (w.me.hasPassword === false && w.policy().AllowPasswordChangeForOAuthUsers !== true)));
  const readonly = (field: keyof Profile) =>
    locked() ||
    (field === "name" && w.policy().AllowRealNameChange === false) ||
    (field === "username" && w.policy().AllowUsernameChange === false) ||
    (field === "email" && w.policy().AllowEmailChange === false);
  const changes = computed(() => {
    const data: Partial<Profile> = {};
    for (const key of fields) {
      const value = edits()[key]?.trim();
      if (value !== undefined && !readonly(key) && value !== w.me.profile[key].trim()) data[key] = value;
    }
    return data;
  });
  const invalid = computed((): ErrorKey | null => {
    if (p.security) {
      if (password().length > 256) return "error.passwordLength";
      if (confirm() && confirm() !== password()) return "error.passwordMismatch";
      return null;
    }
    const data = changes();
    if (data.name === "" && w.policy().RequireNameForSignUp) return "error.name";
    if (data.username === "") return "error.username";
    if (data.email !== undefined && !/^[^\s@]+@[^\s@]+$/.test(data.email)) return "error.email";
    if ((data.nickname?.length ?? 0) > 120 || (data.bio?.length ?? 0) > 260) return "error.profileLength";
    return null;
  });
  const disabled = () =>
    locked() ||
    busy() ||
    !!invalid() ||
    (p.security ? !password() || password() !== confirm() : !Object.keys(changes()).length) ||
    (!!method() && !(method() === "password" ? code() : code().trim()));

  function edited() {
    saved.set(false);
    error.set(null);
  }
  function cancelVerification() {
    method.set(null);
    code.set("");
    edited();
  }
  async function save() {
    if (!w.client || disabled()) return;
    const verification = method();
    const data = p.security ? { newPassword: password() } : changes();
    busy.set(true);
    edited();
    try {
      await w.client.updateInfo(
        data,
        verification
          ? { method: verification, code: verification === "password" ? code() : code().trim() }
          : undefined,
      );
      if (active)
        batch(() => {
          password.set("");
          confirm.set("");
          cancelVerification();
        });
      if (!p.security) {
        try {
          await w.refreshProfile();
          if (active) edits.set({});
        } catch {
          if (active) error.set({ key: "error.profileRefresh" });
          return;
        }
      }
      if (active) saved.set(true);
    } catch (e) {
      if (!active) return;
      if (e instanceof RequestError && e.challenge) {
        method.set(e.challenge);
        if (e.key === "error.verification") error.set(reason(e));
      } else error.set(reason(e));
    } finally {
      if (active) {
        code.set("");
        busy.set(false);
      }
    }
  }

  const field = (key: keyof Profile) => (
    <Field
      id={"profile-" + key}
      label={t(`account.${key}`)}
      value={edits()[key] ?? w.me.profile[key]}
      change={(value) => {
        edited();
        edits.update((prev) => ({ ...prev, [key]: value }));
      }}
      locked={busy() || readonly(key)}
      multiline={key === "bio"}
    />
  );
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 22, gap: 16 }}>
        <If when={locked()}>
          <Text style={hint()}>{w.client ? t("account.locked") : t("account.local")}</Text>
        </If>
        <If when={!method() && !p.security}>
          <AvatarEditor w={w} busy={busy()} setBusy={(value) => busy.set(value)} />
          <View style={row}>
            {field("name")}
            {field("username")}
          </View>
          <View style={row}>
            {field("nickname")}
            {field("email")}
          </View>
          <View style={row}>{field("bio")}</View>
        </If>
        <If when={!method() && p.security}>
          <If when={!locked()}>
            <Text style={hint()}>{t("account.securityInfo")}</Text>
          </If>
          <View style={row}>
            <Field
              id="new-password"
              label={t("account.newPassword")}
              value={password()}
              secret
              locked={locked() || busy()}
              change={(value) => {
                edited();
                password.set(value);
              }}
            />
          </View>
          <View style={row}>
            <Field
              id="confirm-password"
              label={t("account.confirm")}
              value={confirm()}
              secret
              locked={locked() || busy()}
              change={(value) => {
                edited();
                confirm.set(value);
              }}
              submit={save}
            />
          </View>
        </If>
        <If when={method()}>
          <Text style={hint()}>{t("account.verifyInfo")}</Text>
          <View style={row}>
            <Field
              id="verification"
              label={
                method() === "password"
                  ? t("account.password")
                  : method() === "email"
                    ? t("account.emailCode")
                    : t("account.totp")
              }
              value={code()}
              change={(value) => {
                edited();
                code.set(value);
              }}
              secret
              locked={busy()}
              submit={save}
            />
          </View>
        </If>
      </Scroll>
      <View
        style={{
          gap: 10,
          borderTopWidth: 1,
          borderTopColor: c().border,
          paddingHorizontal: 22,
          paddingVertical: 14,
        }}
      >
        <If when={invalid() || error()}>
          <Text accessibilityLiveRegion="polite" style={{ ...hint(), color: c().accent }}>
            {invalid() ? t(invalid()!) : noticeText(error())}
          </Text>
        </If>
        <View style={{ ...row, justifyContent: "flex-end" }}>
          <If when={saved()}>
            <Text accessibilityLiveRegion="polite" style={hint()}>
              {p.security ? t("account.passwordSaved") : t("account.saved")}
            </Text>
          </If>
          <If when={method()}>
            <Action
              id="cancel-verification"
              action={cancelVerification}
              label={t("account.cancel")}
              disabled={busy()}
            />
          </If>
          <Action
            id={p.security ? "save-password" : "save-profile"}
            primary
            disabled={disabled()}
            action={save}
            label={
              busy()
                ? t("account.saving")
                : method()
                  ? t("account.verify")
                  : p.security
                    ? t("account.passwordSave")
                    : t("account.save")
            }
          />
        </View>
      </View>
    </View>
  );
}
