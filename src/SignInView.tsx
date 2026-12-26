import {
  batch,
  cleanup,
  effect,
  network,
  signal,
  Scroll,
  Text,
  untracked,
  View,
  windowSize,
  type InputRef,
} from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { EnterpriseLogin } from "./EnterpriseLogin";
import { parseLoginLink } from "./accountLinks";
import { noticeText, type Language, type Notice } from "./language";
import {
  bannerMotion,
  cardEnterMotion,
  colorTransition,
  dialogBackdrop,
  dialogMotion,
  playShake,
} from "./motion";
import { useDismiss } from "./overlay";
import { palette as c, type Theme } from "./theme";
import { Action, Icon, LanguageSwitch, ThemeSwitch, Tool } from "./ui";
import {
  Client,
  type OAuthProvider,
  type PublicWorkspaceMeta,
  type VerificationMethod,
  WorkspaceDestination,
  RequestError,
  reason,
  workspaceURL,
} from "./protocol";
import { AccountSetupRequired, Workspace } from "./workspace";
import {
  parseWorkspaceAddresses,
  combineWorkspaceAddresses,
  saveWorkspaceAddresses,
  workspaceAddresses,
  type WorkspaceAddress,
} from "./workspaceAddresses";

export function SignIn(p: {
  theme: Theme;
  selectLanguage: (language: Language) => void;
  initial: string;
  initialUsername?: string;
  connected: (w: Workspace) => void;
  cancel?: () => void;
}) {
  const address = signal(p.initial);
  const usingLink = signal(false);
  const oneTime = signal("");
  const user = signal(p.initialUsername ?? "");
  const password = signal("");
  const twoFactor = signal<"totp" | "email" | null>(null);
  const code = signal("");
  const codeSent = signal(false);
  const resending = signal(false);
  const enterprise = signal<{ base: string; service: OAuthProvider } | null>(null);
  const settingsLoading = signal(false);
  let registeringAdmin = false;
  const ssoProviders = signal<OAuthProvider[]>([]);
  const authMode = signal<"login" | "register" | "forgot">("login");
  const regName = signal("");
  const regEmail = signal("");
  const invite = signal("");
  const regReason = signal("");
  const custom = signal<Record<string, string>>({});
  const destination = signal("");
  const addresses = signal<WorkspaceAddress[]>([]);
  const preview = signal<WorkspaceAddress[]>([]);
  let metadataClient: Client | undefined;
  const setup = signal<AccountSetupRequired | null>(null);
  const setupName = signal("");
  const newPassword = signal("");
  const confirmPassword = signal("");
  const proof = signal("");
  const method = signal<VerificationMethod | null>(null);
  const authInfo = signal("");
  const publicMeta = signal<PublicWorkspaceMeta | null>(null);
  const legalModal = signal<{ title: string; body: string } | null>(null);
  const pendingAction = signal<
    "login" | "addresses" | "setup" | "link" | "register" | "forgot" | null
  >(null);
  const busy = () => pendingAction() !== null;
  const signingIn = () => pendingAction() === "login";
  const error = signal<Notice | null>(null);
  const cardMotion = cardEnterMotion();

  effect(() => {
    if (error()) {
      playShake(cardMotion);
    }
  });

  let username: InputRef | undefined;
  let secret: InputRef | undefined;
  let cancelled = false;
  void workspaceAddresses().then((entries) => {
    if (!cancelled) {
      addresses.set(entries);
    }
  });

  function clearSetup() {
    const pending = setup();
    setup.set(null);
    newPassword.set("");
    confirmPassword.set("");
    setupName.set("");
    proof.set("");
    method.set(null);
    if (pending) {
      void pending.client.logout().catch(() => {});
    }
  }

  function changeAddress(value: string) {
    metadataClient?.dispose();
    metadataClient = undefined;
    oneTime.set("");
    usingLink.set(false);
    address.set(value);
    enterprise.set(null);
    registeringAdmin = false;
    ssoProviders.set([]);
    publicMeta.set(null);
    legalModal.set(null);
    settingsLoading.set(false);
    authInfo.set("");
    error.set(null);
    destination.set("");
    invite.set("");
    regReason.set("");
    custom.set({});
    password.set("");
    code.set("");
    twoFactor.set(null);
  }

  /* Workspace import is temporarily hidden on the sign-in page.
  async function importAddresses() {
    if (busy()) return;
    pendingAction.set("addresses");
    error.set(null);
    try {
      const [item] = await Picker.pickFiles({
        filters: [{ name: "JSON", extensions: ["json"] }],
        maxSize: 1024 * 1024,
      });
      if (cancelled || !item) return;
      if (!item.file) throw new RequestError(0, "error.fileRead");
      const entries = parseWorkspaceAddresses(await item.file.text());
      if (!entries.length) throw new RequestError(0, "error.addressImport");
      if (!cancelled) preview.set(entries);
    } catch (e) {
      if (!cancelled) error.set(reason(e));
    } finally {
      if (!cancelled) pendingAction.set(null);
    }
  }
  */

  async function saveAddresses(entries: WorkspaceAddress[]) {
    if (busy()) {
      return;
    }

    pendingAction.set("addresses");

    try {
      const clean = combineWorkspaceAddresses(
        parseWorkspaceAddresses(JSON.stringify(entries.filter((item) => !item.policy))),
      );

      await saveWorkspaceAddresses(clean);

      if (!cancelled) {
        addresses.set(clean);
        preview.set([]);
      }
    } catch {
      if (!cancelled) {
        error.set({ key: "error.saveLocal" });
      }
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }

  async function completeSetup() {
    const pending = setup();
    if (!pending || busy()) {
      return;
    }

    const changePassword = pending.identity.requirePasswordChange;
    if (changePassword && (!newPassword() || newPassword() !== confirmPassword())) {
      return error.set({ key: "error.passwordMismatch" });
    }

    if (!changePassword && !setupName().trim()) {
      return;
    }

    const verification = method();
    if (verification && !proof()) {
      return;
    }

    pendingAction.set("setup");
    error.set(null);

    try {
      await pending.client.updateInfo(
        changePassword ? { newPassword: newPassword() } : { username: setupName().trim() },
        verification ? { method: verification, code: proof() } : undefined,
      );

      if (cancelled) {
        return;
      }

      const workspace = await Workspace.finishSetup(pending.client);

      if (cancelled) {
        workspace.close();
        return;
      }

      setup.set(null);
      clearSetup();
      p.connected(workspace);
    } catch (e) {
      if (cancelled) {
        return;
      }

      if (e instanceof AccountSetupRequired) {
        setup.set(e);
        method.set(null);
        newPassword.set("");
        confirmPassword.set("");
      } else if (e instanceof RequestError && e.challenge) {
        method.set(e.challenge);
        if (verification) {
          error.set(reason(e));
        }
      } else {
        if (e instanceof RequestError && e.status === 401) {
          clearSetup();
        }

        error.set(reason(e));
      }

      proof.set("");
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }

  useDismiss(
    () => !!legalModal(),
    () => legalModal.set(null),
    25,
  );

  cleanup(() => {
    cancelled = true;
    metadataClient?.dispose();
    clearSetup();
    password.set("");
    code.set("");
    oneTime.set("");
  });

  function switchAuthMode(next: "login" | "register" | "forgot", firstAdmin = false) {
    registeringAdmin = firstAdmin;
    batch(() => {
      oneTime.set("");
      usingLink.set(false);
      authMode.set(next);
      password.set("");
      invite.set("");
      custom.set({});
      regReason.set("");
      destination.set("");
      error.set(null);
      authInfo.set("");
      if (next !== "forgot" && !publicMeta()) {
        loadSignInOptions();
      }
    });
  }

  const disabled = () =>
    busy() ||
    !!destination() ||
    !!setup() ||
    !address().trim() ||
    !user().trim() ||
    !password() ||
    (twoFactor() !== null && !code().trim());
  const registerDisabled = () =>
    busy() ||
    settingsLoading() ||
    !address().trim() ||
    !regName().trim() ||
    !user().trim() ||
    !regEmail().trim() ||
    !password() ||
    publicMeta()?.registrationForm === "Disabled" ||
    (publicMeta()?.registrationForm === "Secret URL" && !invite().trim()) ||
    !!publicMeta()?.customFields.some((field) => {
      const value = custom()[field.key]?.trim() || "";

      return (
        (!value && field.required) ||
        (!!value && (value.length < field.min || (!!field.max && value.length > field.max))) ||
        (!!value && !!field.options.length && !field.options.includes(value))
      );
    });
  const forgotDisabled = () => busy() || !address().trim() || !regEmail().trim();

  function cancelTwoFactor() {
    batch(() => {
      twoFactor.set(null);
      code.set("");
      codeSent.set(false);
      password.set("");
      error.set(null);
    });
  }

  async function submitLink() {
    if (busy() || !usingLink() || !address().trim()) {
      return;
    }

    const link = parseLoginLink(oneTime(), address());

    if (!link) {
      error.set({ key: "error.invalidLoginLink" });
      return;
    }

    error.set(null);
    pendingAction.set("link");
    oneTime.set("");

    try {
      const workspace = await Workspace.signInWithLink(address(), link);

      if (cancelled) {
        workspace.close();
        await workspace.client.logout();
        return;
      }

      p.connected(workspace);
    } catch (e) {
      if (cancelled) {
        if (e instanceof AccountSetupRequired) {
          void e.client
            .logout()
            .catch(() => {})
            .finally(() => e.client.dispose());
        }
      } else {
        if (e instanceof AccountSetupRequired) {
          usingLink.set(false);
          setup.set(e);
        } else {
          error.set(
            e instanceof WorkspaceDestination ? { key: "error.invalidLoginLink" } : reason(e),
          );
        }
      }
    } finally {
      pendingAction.set(null);
    }
  }

  async function login() {
    if (disabled() || usingLink()) {
      return;
    }

    pendingAction.set("login");
    error.set(null);
    let keepSecretFor2FA = false;

    try {
      const workspace = await Workspace.open(
        address(),
        user(),
        password(),
        twoFactor() ? code().trim() : undefined,
        undefined,
        publicMeta()?.ldap ? "ldap" : publicMeta()?.crowd ? "crowd" : undefined,
      );

      if (cancelled) {
        workspace.close();
        await workspace.client.logout();
      } else {
        batch(() => {
          password.set("");
          code.set("");
          twoFactor.set(null);
        });

        p.connected(workspace);
      }
    } catch (e) {
      if (cancelled) {
        if (e instanceof AccountSetupRequired) {
          void e.client
            .logout()
            .catch(() => {})
            .finally(() => e.client.dispose());
        }
      } else {
        if (e instanceof WorkspaceDestination) {
          destination.set(e.base);
        } else if (e instanceof AccountSetupRequired) {
          setup.set(e);
        } else if (
          e instanceof RequestError &&
          (e.challenge === "totp" || e.challenge === "email")
        ) {
          keepSecretFor2FA = true;
          const prevChallenge = twoFactor();
          const alreadyPrompted = prevChallenge !== null;
          batch(() => {
            twoFactor.set(
              e.challenge === "email"
                ? "email"
                : prevChallenge === "email" && e.key === "error.verification"
                  ? "email"
                  : "totp",
            );
            code.set("");
            error.set(alreadyPrompted ? reason(e) : null);
          });
        } else {
          error.set(reason(e));
        }
      }
    } finally {
      batch(() => {
        pendingAction.set(null);

        if (!keepSecretFor2FA) {
          password.set("");
          code.set("");
          twoFactor.set(null);
        }
      });
    }
  }

  async function resendEmailCode() {
    if (resending() || !address().trim() || !user().trim()) {
      return;
    }

    resending.set(true);
    error.set(null);
    codeSent.set(false);

    try {
      const client = new Client(workspaceURL(address()));
      await client.sendLoginEmailCode(user());
      if (!cancelled) {
        codeSent.set(true);
      }
    } catch (e) {
      if (!cancelled) {
        error.set(reason(e));
      }
    } finally {
      if (!cancelled) {
        resending.set(false);
      }
    }
  }

  // Fetch only after the user confirms an address, never for partially typed hosts.
  function loadSignInOptions() {
    if (cancelled || metadataClient || !address().trim() || authMode() === "forgot") {
      return;
    }

    let base: string;
    try {
      base = workspaceURL(address());
    } catch (e) {
      if (authMode() === "register") {
        error.set(reason(e));
      }

      return;
    }

    const client = new Client(base);
    metadataClient = client;
    const current = () => !cancelled && metadataClient === client;
    settingsLoading.set(true);
    // A slow or unavailable provider list must not hold up password login or registration.
    const providers = client.oauthProviders().then((list) => {
      if (current()) {
        ssoProviders.set(list.filter(({ name }) => name !== "ldap" && name !== "crowd"));
      }
    });

    const settings = client
      .publicSettings()
      .then((meta) => {
        if (current()) {
          publicMeta.set(meta);
        }
      })
      .finally(() => {
        if (current()) {
          settingsLoading.set(false);
        }
      });
    void Promise.allSettled([providers, settings]).then((results) => {
      if (current() && results.some((result) => result.status === "rejected")) {
        metadataClient = undefined;
      }
    });
  }

  function selectAddress(value: string) {
    changeAddress(value);
    loadSignInOptions();
  }

  effect(() => {
    const initial = p.initial;
    if (initial) {
      untracked(() => selectAddress(initial));
    }
  });

  async function submitRegister() {
    if (registerDisabled()) {
      return;
    }

    pendingAction.set("register");
    error.set(null);
    authInfo.set("");

    try {
      const client = new Client(workspaceURL(address()));
      const meta = publicMeta();

      if (registeringAdmin) {
        const status = await client.publicSettings();
        if (cancelled) {
          return;
        }

        if (status.setupWizard !== "pending") {
          publicMeta.set(status);
          switchAuthMode("login");
          throw new RequestError(409, "error.staleSetup");
        }
      }

      const result = await client.registerUser({
        name: regName().trim(),
        username: user().trim(),
        email: regEmail().trim(),
        pass: password(),
        ...(invite().trim() ? { secret: invite().trim() } : {}),
        ...(regReason().trim() ? { reason: regReason().trim() } : {}),
        ...(meta?.customFields.length
          ? {
              customFields: Object.fromEntries(
                meta.customFields.map((f) => [f.key, custom()[f.key]?.trim() || ""]),
              ),
            }
          : {}),
      });

      if (!cancelled) {
        if (meta?.setupWizard === "pending") {
          publicMeta.set({ ...meta, setupWizard: "in_progress" });
        }

        const approve = result.user?.active === false || meta?.approval;
        const verify =
          meta?.verification && !result.user?.emails?.some((mail) => mail.verified);
        authInfo.set(
          [approve ? t("login.approve") : "", verify ? t("login.verify") : ""]
            .filter(Boolean)
            .join(" ") || t("login.registered"),
        );

        invite.set("");
        password.set("");
        custom.set({});
        regReason.set("");
        regName.set("");
        regEmail.set("");
        authMode.set("login");
      }
    } catch (e) {
      if (!cancelled) {
        error.set(reason(e));
      }
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }

  async function submitForgot() {
    if (busy() || !address().trim() || !regEmail().trim()) {
      return;
    }

    pendingAction.set("forgot");
    error.set(null);
    authInfo.set("");

    try {
      const client = new Client(workspaceURL(address()));
      await client.forgotPassword(regEmail());

      if (!cancelled) {
        authInfo.set(t("login.resetSent"));
        regEmail.set("");
        authMode.set("login");
        if (!publicMeta()) {
          loadSignInOptions();
        }
      }
    } catch (e) {
      if (!cancelled) {
        error.set(reason(e));
      }
    } finally {
      if (!cancelled) {
        pendingAction.set(null);
      }
    }
  }

  const field = () => ({
    height: 40,
    fontSize: 14,
    borderWidth: 1,
    borderColor: c().line,
    color: c().ink,
    placeholderColor: c().muted,
    borderRadius: 7,
    backgroundColor: c().paper,
    paddingHorizontal: 12,
    ...colorTransition(130),
  });

  return (
    <View style={{ flex: 1, backgroundColor: c().panel }}>
      <View
        style={{
          height: 46,
          paddingHorizontal: 14,
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: c().bar,
          justifyContent: "space-between",
        }}
      >
        <If when={p.cancel} else={<View />}>
          {(cancel) => (
            <Tool
              label={t("login.back")}
              rail
              icon="left"
              action={() => {
                cancelled = true;
                cancel()();
              }}
            />
          )}
        </If>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <LanguageSwitch select={p.selectLanguage} rail />
          <ThemeSwitch theme={p.theme} rail />
        </View>
      </View>

      <Scroll
        smoothWheel
        style={{ flex: 1 }}
        contentStyle={{
          alignItems: "center",
          paddingVertical:
            windowSize().height > (authMode() === "register" ? 820 : 650) ? 64 : 14,
        }}
      >
        <View
          style={{
            width: 410,
            padding: 24,
            backgroundColor: c().paper,
            borderWidth: 1,
            borderColor: c().border,
            borderRadius: 14,
            gap: authMode() === "register" ? 8 : 11,
            ...cardMotion.style,
          }}
        >
          <Icon name="chat" size={32} color={c().accent} />
          <Text style={{ fontWeight: 700, fontSize: 22, color: c().ink }}>
            {t("login.connect")}
          </Text>

          <Text style={{ fontSize: 13, color: c().muted }}>{t("login.description")}</Text>

          <If when={network().kind === "none"}>
            {() => {
              const m = bannerMotion();

              return (
                <View
                  testID="offline-login-banner"
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    backgroundColor: c().tint,
                    ...m.style,
                  }}
                >
                  <Text style={{ fontSize: 12, color: c().accent }}>
                    {t("extra.offlineNotice")}
                  </Text>
                </View>
              );
            }}
          </If>

          <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
            {t("login.address")}
          </Text>

          <Input
            value={address()}
            onChange={(e) => changeAddress(e.value)}
            testID="server"
            accessibilityLabel={t("login.address")}
            placeholder="https://chat.example.com"
            autoFocus
            readonly={busy() || twoFactor() !== null || !!setup()}
            autoCapitalize="none"
            autoCorrect={false}
            onBlur={loadSignInOptions}
            onSubmit={() => {
              if (authMode() === "forgot") {
                void submitForgot();
              } else {
                loadSignInOptions();
                username?.focus();
              }
            }}
            style={field()}
            focusStyle={{ borderColor: c().accent }}
          />

          <If when={!usingLink() && !setup() && twoFactor() === null && authMode() === "login"}>
            <If when={ssoProviders().length > 0}>
              <View
                testID="sso-providers"
                style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
              >
                <Each of={ssoProviders()} key={(item) => item.name}>
                  {(item) => (
                    <Action
                      id={"sso-" + item().name}
                      label={item().label}
                      disabled={busy()}
                      action={() =>
                        enterprise.set({ base: workspaceURL(address()), service: item() })
                      }
                    />
                  )}
                </Each>
              </View>
            </If>

            <If when={publicMeta()?.setupWizard}>
              <Text testID="setup-intro" style={{ fontSize: 13, color: c().infoText }}>
                {t(publicMeta()?.setupWizard === "pending" ? "deploy.first" : "deploy.resume")}
              </Text>

              <If when={publicMeta()?.setupWizard === "pending"}>
                <Action
                  id="setup-first"
                  label={t("deploy.register")}
                  disabled={busy()}
                  action={() => switchAuthMode("register", true)}
                />
              </If>
            </If>

            <If when={publicMeta()?.ldap}>
              <Text style={{ color: c().muted, fontSize: 13 }}>{t("login.ldap")}</Text>
            </If>

            <If when={preview().length}>
              <Each of={preview()} key={(entry) => entry.url}>
                {(entry) => (
                  <Text style={{ fontSize: 12, color: c().ink }}>
                    {entry().title} · {entry().url}
                  </Text>
                )}
              </Each>

              <View style={{ flexDirection: "row", gap: 6 }}>
                <Action
                  id="addresses-save"
                  primary
                  label={t("login.saveSites")}
                  disabled={busy()}
                  action={() => void saveAddresses([...addresses(), ...preview()])}
                />

                <Action
                  label={t("message.cancel")}
                  disabled={busy()}
                  action={() => preview.set([])}
                />
              </View>
            </If>

            <Each of={addresses()} key={(entry) => entry.url}>
              {(entry, index) => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    role="button"
                    testID={"address-select-" + index()}
                    onPress={() => {
                      if (!busy()) {
                        selectAddress(entry().url);
                      }
                    }}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      cursor: "pointer",
                      padding: 6,
                      borderRadius: 6,
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: c().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {entry().title}
                    </Text>

                    <Text style={{ fontSize: 12, color: c().muted }}>{entry().url}</Text>
                  </View>

                  <If
                    when={entry().policy}
                    else={
                      <Action
                        id={"address-remove-" + index()}
                        label={t("login.forgetSite")}
                        disabled={busy()}
                        action={() =>
                          void saveAddresses(
                            addresses().filter((site) => site.url !== entry().url),
                          )
                        }
                      />
                    }
                  >
                    <Text style={{ fontSize: 12, color: c().muted }}>
                      {t(entry().policy === "installed" ? "prefs.installed" : "prefs.managed")}
                    </Text>
                  </If>
                </View>
              )}
            </Each>

            {/*
            <View style={{ flexDirection: "row" }}>
              <Action
                id="addresses-import"
                label={t("login.importSites")}
                disabled={busy()}
                action={() => void importAddresses()}
              />
            </View>
            */}
          </If>

          <If when={destination()}>
            <Text style={{ fontSize: 13, color: c().ink }}>{t("login.siteChanged")}</Text>
            <Text
              testID="destination-url"
              style={{ fontSize: 14, fontWeight: 600, color: c().ink }}
            >
              {destination()}
            </Text>

            <View style={{ flexDirection: "row", gap: 8 }}>
              <Action
                id="destination-confirm"
                primary
                label={t("login.confirmSite")}
                action={() => selectAddress(destination())}
              />

              <Action label={t("message.cancel")} action={() => destination.set("")} />
            </View>
          </If>

          <If when={setup()}>
            {(pending) => (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 14, color: c().ink }}>
                  {t(
                    pending().identity.requirePasswordChange
                      ? "login.changeRequired"
                      : "login.userSetup",
                  )}
                </Text>

                <If
                  when={pending().identity.requirePasswordChange}
                  else={
                    <Input
                      testID="setup-name"
                      accessibilityLabel={t("login.user")}
                      placeholder={t("login.user")}
                      value={setupName()}
                      onChange={({ value }) => setupName.set(value)}
                      readonly={busy()}
                      style={field()}
                    />
                  }
                >
                  <Input
                    testID="setup-password"
                    accessibilityLabel={t("account.newPassword")}
                    masked
                    autoComplete="off"
                    placeholder={t("account.newPassword")}
                    value={newPassword()}
                    onChange={({ value }) => newPassword.set(value)}
                    readonly={busy()}
                    style={field()}
                  />

                  <Input
                    testID="setup-confirm"
                    accessibilityLabel={t("account.confirm")}
                    masked
                    autoComplete="off"
                    placeholder={t("account.confirm")}
                    value={confirmPassword()}
                    onChange={({ value }) => confirmPassword.set(value)}
                    readonly={busy()}
                    style={field()}
                  />
                </If>

                <If when={method()}>
                  <Input
                    testID="setup-proof"
                    accessibilityLabel={t(
                      method() === "password" ? "login.password" : "login.twoFactorCode",
                    )}
                    masked
                    autoComplete="off"
                    placeholder={t(
                      method() === "password" ? "login.password" : "login.twoFactorCode",
                    )}
                    value={proof()}
                    onChange={({ value }) => proof.set(value)}
                    readonly={busy()}
                    style={field()}
                  />
                </If>

                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Action
                    id="setup-finish"
                    primary
                    label={t("security.confirm")}
                    disabled={busy()}
                    action={() => void completeSetup()}
                  />

                  <Action
                    id="setup-cancel"
                    label={t("message.cancel")}
                    disabled={busy()}
                    action={() => {
                      clearSetup();
                      error.set(null);
                    }}
                  />
                </View>
              </View>
            )}
          </If>

          <If when={twoFactor() === null && authMode() === "register"}>
            <If when={publicMeta()?.registrationForm === "Disabled"}>
              <Text style={{ color: c().muted, fontSize: 13 }}>
                {t("login.registrationDisabled")}
              </Text>
            </If>

            <If
              when={
                publicMeta()?.registrationForm === "Secret URL" ||
                !publicMeta()?.registrationForm
              }
            >
              <Input
                testID="register-invite"
                accessibilityLabel={t("login.secret")}
                masked
                autoComplete="off"
                placeholder={t("login.secret")}
                value={invite()}
                onChange={({ value }) => invite.set(value)}
                readonly={busy()}
                style={field()}
              />
            </If>

            <If when={publicMeta()?.approval}>
              <Input
                testID="register-reason"
                accessibilityLabel={t("login.reason")}
                placeholder={t("login.reason")}
                value={regReason()}
                onChange={({ value }) => regReason.set(value)}
                readonly={busy()}
                style={field()}
              />
            </If>

            <Each of={publicMeta()?.customFields || []} key={(f) => f.key}>
              {(f) => (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: c().text, fontSize: 13 }}>
                    {f().label}
                    {f().required ? " *" : ""}
                  </Text>

                  <If
                    when={f().options.length}
                    else={
                      <Input
                        testID={"register-custom-" + f().key}
                        accessibilityLabel={f().label}
                        readonly={busy()}
                        value={custom()[f().key] || ""}
                        onChange={({ value }) => custom.set({ ...custom(), [f().key]: value })}
                        style={field()}
                      />
                    }
                  >
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={f().options} key={(option) => option}>
                        {(option) => (
                          <Action
                            id={"register-option-" + f().key + "-" + option()}
                            disabled={busy()}
                            primary={custom()[f().key] === option()}
                            label={option()}
                            action={() => custom.set({ ...custom(), [f().key]: option() })}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </Each>

            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("account.name")}
            </Text>

            <Input
              testID="register-name"
              accessibilityLabel={t("account.name")}
              value={regName()}
              onChange={(e) => regName.set(e.value)}
              readonly={busy()}
              style={field()}
            />

            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("account.email")}
            </Text>

            <Input
              testID="register-email"
              accessibilityLabel={t("account.email")}
              value={regEmail()}
              onChange={(e) => regEmail.set(e.value)}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              style={field()}
            />
          </If>

          <If when={twoFactor() === null && authMode() === "forgot"}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("account.email")}
            </Text>

            <Input
              testID="forgot-email"
              accessibilityLabel={t("account.email")}
              value={regEmail()}
              onChange={(e) => regEmail.set(e.value)}
              onSubmit={() => void submitForgot()}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              style={field()}
            />
          </If>

          <If when={usingLink()}>
            <Text style={{ fontSize: 13, color: c().text }}>{t("login.linkPrompt")}</Text>
            <Input
              testID="login-link-input"
              masked
              value={oneTime()}
              onChange={(e) => oneTime.set(e.value)}
              readonly={busy()}
              autoCorrect={false}
              autoCapitalize="none"
              accessibilityLabel={t("login.loginLink")}
              style={field()}
            />

            <Text style={{ fontSize: 13, color: c().text }}>
              {t("login.linkSite", { site: address() })}
            </Text>

            <View style={{ flexDirection: "row", gap: 6 }}>
              <Action
                id="login-link-confirm"
                primary
                label={t("security.confirm")}
                action={() => void submitLink()}
                disabled={busy() || !oneTime().trim()}
              />

              <Action
                id="login-link-cancel"
                label={t("message.cancel")}
                disabled={busy()}
                action={() => switchAuthMode("login")}
              />
            </View>
          </If>

          <If
            when={!usingLink() && !setup() && twoFactor() === null && authMode() !== "forgot"}
          >
            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("login.user")}
            </Text>

            <Input
              ref={(node) => {
                username = node;
              }}
              value={user()}
              onChange={(e) => user.set(e.value)}
              testID="username"
              accessibilityLabel={t("login.user")}
              autoCapitalize="none"
              autoCorrect={false}
              readonly={busy()}
              onSubmit={() => secret?.focus()}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />

            <Text style={{ fontSize: 13, fontWeight: 600, color: c().text }}>
              {t("login.password")}
            </Text>

            <Input
              ref={(node) => {
                secret = node;
              }}
              masked
              value={password()}
              onChange={(e) => password.set(e.value)}
              testID="password"
              accessibilityLabel={t("login.password")}
              autoComplete="off"
              readonly={busy()}
              onSubmit={() => void (authMode() === "register" ? submitRegister() : login())}
              style={field()}
              focusStyle={{ borderColor: c().accent }}
            />
          </If>

          <If
            when={
              authMode() === "register" &&
              (publicMeta()?.terms || publicMeta()?.privacy || publicMeta()?.legal)
            }
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <If when={publicMeta()?.terms}>
                <Action
                  id="legal-terms"
                  label={t("login.terms")}
                  action={() =>
                    legalModal.set({ title: t("login.terms"), body: publicMeta()!.terms })
                  }
                />
              </If>

              <If when={publicMeta()?.privacy}>
                <Action
                  id="legal-privacy"
                  label={t("login.privacy")}
                  action={() =>
                    legalModal.set({ title: t("login.privacy"), body: publicMeta()!.privacy })
                  }
                />
              </If>

              <If when={publicMeta()?.legal}>
                <Action
                  id="legal-notice"
                  label={t("login.legal")}
                  action={() =>
                    legalModal.set({ title: t("login.legal"), body: publicMeta()!.legal })
                  }
                />
              </If>
            </View>
          </If>

          <If when={twoFactor() !== null}>
            <View
              testID="login-2fa-panel"
              style={{
                padding: 12,
                borderRadius: 8,
                backgroundColor: c().panel,
                borderWidth: 1,
                borderColor: c().border,
                gap: 8,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>
                {t("login.twoFactorTitle")}
              </Text>

              <Text style={{ fontSize: 13, color: c().muted }}>
                {t(twoFactor() === "email" ? "login.twoFactorEmail" : "login.twoFactorTotp")}
              </Text>

              <Input
                testID="login-2fa-code"
                autoFocus
                value={code()}
                onChange={(e) => code.set(e.value)}
                onSubmit={() => void (authMode() === "register" ? submitRegister() : login())}
                autoComplete="off"
                autoCorrect={false}
                readonly={busy()}
                placeholder={t("login.twoFactorCode")}
                accessibilityLabel={t("login.twoFactorCode")}
                style={field()}
                focusStyle={{ borderColor: c().accent }}
              />

              <If when={codeSent()}>
                <Text style={{ fontSize: 12, color: c().accent }}>{t("login.codeSent")}</Text>
              </If>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Action
                  id="cancel-2fa"
                  label={t("login.back")}
                  disabled={busy()}
                  action={cancelTwoFactor}
                />

                <If when={twoFactor() === "email"}>
                  <Action
                    id="resend-2fa"
                    label={t("login.resendCode")}
                    disabled={resending() || busy()}
                    action={() => void resendEmailCode()}
                  />
                </If>
              </View>
            </View>
          </If>

          <If when={authInfo()}>
            <Text testID="auth-info" style={{ color: c().infoText, fontSize: 13 }}>
              {authInfo()}
            </Text>
          </If>

          <If when={error()}>
            <Text accessibilityLiveRegion="polite" style={{ color: c().accent, fontSize: 13 }}>
              {noticeText(error())}
            </Text>
          </If>

          <If when={!setup() && !usingLink()}>
            <If
              when={authMode() === "login"}
              else={
                <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                  <Action
                    label={t("login.back")}
                    disabled={busy()}
                    action={() => switchAuthMode("login")}
                  />

                  <Action
                    id={authMode() === "register" ? "register-submit" : "forgot-submit"}
                    primary
                    disabled={authMode() === "register" ? registerDisabled() : forgotDisabled()}
                    label={t(authMode() === "register" ? "login.register" : "login.sendReset")}
                    action={() =>
                      void (authMode() === "register" ? submitRegister() : submitForgot())
                    }
                  />
                </View>
              }
            >
              <Action
                id="connect"
                primary
                loading={signingIn()}
                label={
                  signingIn()
                    ? t("login.submitting")
                    : twoFactor() !== null
                      ? t("login.verifyLogin")
                      : t("login.signIn")
                }
                disabled={disabled()}
                action={login}
              />
            </If>
          </If>

          <If
            when={
              !usingLink() &&
              !setup() &&
              twoFactor() === null &&
              authMode() === "login" &&
              address().trim()
            }
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 }}>
              {/*
                <Action
                  id="open-login-link"
                  label={t("login.loginLink")}
                  disabled={busy() || settingsLoading()}
                  action={() => {
                    switchAuthMode("login");
                    usingLink.set(true);
                  }}
                />
                <Action
                  id="check-sso"
                  label={t("login.checkSso")}
                  disabled={settingsLoading() || busy()}
                  action={loadSignInOptions}
                />
                */}
              <Action
                id="open-register"
                label={t("login.register")}
                disabled={busy()}
                action={() => switchAuthMode("register")}
              />

              <Action
                id="open-forgot"
                label={t("login.forgotPassword")}
                disabled={busy()}
                action={() => switchAuthMode("forgot")}
              />
            </View>
          </If>
        </View>
      </Scroll>

      <If when={enterprise()}>
        {(request) => (
          <EnterpriseLogin
            base={request().base}
            service={request().service}
            connected={p.connected}
            setup={(value) => setup.set(value)}
            close={() => enterprise.set(null)}
          />
        )}
      </If>

      <If when={legalModal()}>
        {(doc) => {
          const dlg = dialogMotion();
          const backdrop = dialogBackdrop("#0b122090");

          return (
            <Dialog
              testID="legal-dialog"
              animation="none"
              accessibilityLabel={doc().title}
              onOpenChange={({ open }) => {
                if (!open) {
                  legalModal.set(null);
                }
              }}
              backdropStyle={backdrop}
              style={{
                margin: "auto",
                width: Math.min(540, windowSize().width - 36),
                height: Math.min(460, windowSize().height - 36),
                backgroundColor: c().paper,
                borderRadius: 12,
                overflow: "hidden",
                ...dlg.style,
              }}
            >
              <View
                style={{
                  height: 48,
                  paddingHorizontal: 14,
                  flexDirection: "row",
                  alignItems: "center",
                  borderBottomWidth: 1,
                  borderBottomColor: c().border,
                }}
              >
                <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink }}>
                  {doc().title}
                </Text>

                <Tool
                  id="legal-close"
                  icon="close"
                  label={t("message.cancel")}
                  action={() => legalModal.set(null)}
                />
              </View>

              <Scroll smoothWheel style={{ flex: 1 }} contentStyle={{ padding: 16 }}>
                <View selectable>
                  <Text style={{ fontSize: 13, lineHeight: 20, color: c().text }}>
                    {doc().body}
                  </Text>
                </View>
              </Scroll>
            </Dialog>
          );
        }}
      </If>
    </View>
  );
}
