import {
  cleanup,
  computed,
  effect,
  Picker,
  signal,
  Text,
  View,
  Video,
  Scroll,
  windowSize,
} from "nsh";
import { currentWindow } from "nsh/desktop";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import {
  clearRevokedCertificate,
  getWorkspaceNetworkConfig,
  inspectSiteCertificate,
  listTrustedCertificates,
  markCertificateRevoked,
  networkConfigRevision,
  removeTrustedCertificate,
  setWorkspaceClientIdentity,
  setWorkspaceProxy,
  trustSiteCertificate,
  validProxyUrl,
  type InspectedCertificate,
} from "./certificates";
import {
  Recorder,
  listDevices,
  selected,
  chooseDevice,
  coordinates,
  supportsCapture,
  type CaptureKind,
  type Devices,
} from "./devices";
import { useMountDismiss } from "./overlay";
import { Action, Tool } from "./ui";
import { Field, note, body, row, card } from "./ManagementControls";
import { palette as c } from "./theme";
import type { Workspace } from "./workspace";
import { reason } from "./protocol";

function DeviceList(p: { auto?: boolean }) {
  const deviceList = signal<{ [K in keyof Devices]: string[] } | null>(null);
  const failed = signal(false);

  function scan() {
    void listDevices().then((value) => deviceList.set(value));
  }

  if (p.auto) {
    scan();
  }

  return (
    <View style={{ gap: 6 }}>
      <Each of={["microphone", "speaker", "camera"] as const}>
        {(kind) => (
          <View style={{ gap: 4 }}>
            <Text style={body()}>{t(`capture.${kind()}`)}</Text>

            <View style={row}>
              <Each of={["", ...(deviceList()?.[kind()] ?? [])]}>
                {(name) => (
                  <Action
                    id={"device-" + kind() + "-" + (name() || "default")}
                    label={name() || t("links.default")}
                    primary={selected()[kind()] === name()}
                    action={() =>
                      void chooseDevice(kind(), name()).catch(() => failed.set(true))
                    }
                  />
                )}
              </Each>
            </View>

            <If
              when={
                selected()[kind()] &&
                deviceList() &&
                !deviceList()![kind()].includes(selected()[kind()])
              }
            >
              <Text style={note()}>{t("capture.missing")}</Text>
            </If>
          </View>
        )}
      </Each>

      <If when={failed()}>
        <Text style={note()}>{t("error.saveLocal")}</Text>
      </If>

      <View style={row}>
        <Action id="scan-devices" label={t("capture.scan")} action={scan} />
      </View>
    </View>
  );
}

export function DeviceSettings(p: { w: Workspace; meeting?: string }) {
  const test = signal<CaptureKind | null>(null);
  const details = signal<InspectedCertificate | null>(null);
  const result = signal("");
  const checking = signal(false);
  const certFilter = signal("");
  const confirmRemoveId = signal("");
  const proxyUrl = signal("");
  const proxyUser = signal("");
  const proxyPass = signal("");
  const p12Pass = signal("");
  const mtlsStatus = signal("");
  const proxyStatus = signal("");

  let alive = true;
  let previous: InspectedCertificate | undefined;
  let controller: AbortController | undefined;
  let base = p.w.client.base;
  let workspaceKey = p.w.key;

  cleanup(() => {
    alive = false;
    controller?.abort();
  });

  const filteredTrusted = computed(() => {
    networkConfigRevision();
    return listTrustedCertificates(certFilter());
  });

  const activeNet = computed(() => {
    networkConfigRevision();
    return getWorkspaceNetworkConfig(p.w.client.base, p.w.key);
  });

  effect(() => {
    // Restart certificate comparison and reload workspace-scoped proxy/mTLS inputs on workspace change.
    base = p.w.client.base;
    workspaceKey = p.w.key;
    controller = undefined;
    previous = undefined;
    test.set(null);
    details.set(null);
    result.set("");
    checking.set(false);
    confirmRemoveId.set("");
    const cfg = getWorkspaceNetworkConfig(base, workspaceKey);
    proxyUrl.set(cfg.proxy?.url ?? "");
    proxyUser.set(cfg.proxy?.username ?? "");
    proxyPass.set("");
    p12Pass.set("");
    mtlsStatus.set("");
    proxyStatus.set("");

    cleanup(() => controller?.abort());
  });

  async function check(preserveStatus?: string) {
    if (checking()) {
      return;
    }

    const reqBase = base;
    const reqKey = workspaceKey;
    const request = new AbortController();
    controller = request;
    checking.set(true);
    details.set(null);
    result.set(preserveStatus ?? "");

    try {
      const value = await inspectSiteCertificate(reqBase, request.signal, reqKey);
      if (!alive || request.signal.aborted || workspaceKey !== reqKey) {
        return;
      }

      if (!value) {
        return result.set(t("capture.http"));
      }

      if (previous?.host === value.host && previous.fingerprint !== value.fingerprint) {
        result.set(t("capture.changed"));
      } else if (value.revoked) {
        result.set(t("capture.revoked"));
      } else if (value.expired) {
        result.set(t("capture.expired"));
      } else if (value.notYetValid) {
        result.set(t("capture.notYetValid"));
      } else if (!value.verified) {
        result.set(t("capture.untrusted"));
      }

      previous = value;
      details.set(value);
    } catch (e) {
      if (alive && !request.signal.aborted && workspaceKey === reqKey) {
        const msg = e instanceof Error ? e.message : "";
        if (msg.includes("PROXY_AUTH_REQUIRED")) {
          result.set(t("capture.proxyAuthRequired"));
        } else if (msg === "Untrusted certificate") {
          result.set(t("capture.untrusted"));
        } else {
          result.set(t("capture.tlsFailed"));
        }
      }
    } finally {
      if (alive && !request.signal.aborted && workspaceKey === reqKey) {
        checking.set(false);
      }
    }
  }

  async function trustCurrent(mode: "pin" | "ca") {
    const info = details();
    if (!info) {
      return;
    }

    const reqKey = workspaceKey;
    const targetWorkspace = p.w;

    try {
      await trustSiteCertificate(info, mode);
      if (!alive || workspaceKey !== reqKey) {
        return;
      }

      targetWorkspace.reconnect();
      void check(t("capture.trustSaved"));
    } catch {
      if (alive && workspaceKey === reqKey) {
        result.set(t("capture.trustRejected"));
      }
    }
  }

  async function toggleRevokeCurrent() {
    const info = details();
    if (!info) {
      return;
    }

    const reqKey = workspaceKey;
    const targetWorkspace = p.w;

    try {
      if (info.revoked) {
        await clearRevokedCertificate(info.fingerprint, base);
        if (!alive || workspaceKey !== reqKey) {
          return;
        }

        targetWorkspace.reconnect();
        void check(t("capture.revocationCleared"));
      } else {
        await markCertificateRevoked(info.fingerprint, base);
        if (!alive || workspaceKey !== reqKey) {
          return;
        }

        targetWorkspace.reconnect();
        void check();
      }
    } catch {
      if (alive && workspaceKey === reqKey) {
        result.set(t("capture.tlsFailed"));
      }
    }
  }

  async function pickClientCert() {
    const reqBase = base;
    const reqKey = workspaceKey;
    const targetWorkspace = p.w;
    const pass = p12Pass();
    mtlsStatus.set("");

    try {
      const [item] = await Picker.pickFiles({ multiple: false, maxSize: 256 * 1024 });
      if (!alive || workspaceKey !== reqKey) {
        return;
      }

      const file = item?.file;
      if (!file) {
        return;
      }

      const lower = file.name.toLowerCase();
      const buf = Buffer.from(await file.arrayBuffer());
      if (!alive || workspaceKey !== reqKey) {
        return;
      }

      if (lower.endsWith(".p12") || lower.endsWith(".pfx")) {
        await setWorkspaceClientIdentity(
          reqBase,
          {
            label: file.name,
            p12Base64: buf.toString("base64"),
            p12Passphrase: pass,
          },

          reqKey,
        );

        if (!alive || workspaceKey !== reqKey) {
          return;
        }

        p12Pass.set("");
        mtlsStatus.set(t("capture.mtlsLoaded", { name: file.name }));
        targetWorkspace.reconnect();
        return;
      }

      const text = buf.toString("utf8");
      const hasCert = text.includes("-----BEGIN CERTIFICATE-----");
      const hasKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text);

      if (!hasCert || !hasKey) {
        mtlsStatus.set(t("capture.mtlsNeedBundle"));
        return;
      }

      await setWorkspaceClientIdentity(
        reqBase,
        {
          label: file.name,
          certPem: text,
          keyPem: text,
        },

        reqKey,
      );

      if (!alive || workspaceKey !== reqKey) {
        return;
      }

      mtlsStatus.set(t("capture.mtlsLoaded", { name: file.name }));
      targetWorkspace.reconnect();
    } catch {
      if (alive && workspaceKey === reqKey) {
        mtlsStatus.set(t("capture.mtlsFailed"));
      }
    }
  }

  async function clearClientCert() {
    const reqBase = base;
    const reqKey = workspaceKey;
    const targetWorkspace = p.w;

    try {
      await setWorkspaceClientIdentity(reqBase, null, reqKey);
      if (!alive || workspaceKey !== reqKey) {
        return;
      }

      p12Pass.set("");
      mtlsStatus.set(t("capture.mtlsCleared"));
      targetWorkspace.reconnect();
    } catch {
      if (alive && workspaceKey === reqKey) {
        mtlsStatus.set(t("capture.mtlsFailed"));
      }
    }
  }

  async function saveProxy() {
    const reqBase = base;
    const reqKey = workspaceKey;
    const targetWorkspace = p.w;
    proxyStatus.set("");
    const raw = proxyUrl().trim();

    try {
      if (!raw) {
        await setWorkspaceProxy(reqBase, null, reqKey);
        if (!alive || workspaceKey !== reqKey) {
          return;
        }

        proxyUser.set("");
        proxyPass.set("");
        proxyStatus.set(t("capture.proxyCleared"));
        targetWorkspace.reconnect();
        return;
      }

      if (!validProxyUrl(raw)) {
        proxyStatus.set(t("capture.proxyInvalid"));
        return;
      }

      const existingProxy = activeNet().proxy;
      const nextUser = proxyUser().trim() || undefined;
      const preservedPass =
        !proxyPass() &&
        existingProxy &&
        existingProxy.url === raw &&
        existingProxy.username === nextUser
          ? existingProxy.password
          : undefined;

      await setWorkspaceProxy(
        reqBase,
        {
          url: raw,
          username: nextUser,
          password: proxyPass() || preservedPass,
        },

        reqKey,
      );

      if (!alive || workspaceKey !== reqKey) {
        return;
      }

      proxyPass.set("");
      proxyStatus.set(t("capture.proxySaved"));
      targetWorkspace.reconnect();
    } catch {
      if (alive && workspaceKey === reqKey) {
        proxyStatus.set(t("error.saveLocal"));
      }
    }
  }

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ ...body(), fontWeight: 600 }}>{t("capture.devices")}</Text>

      <If when={supportsCapture} else={<Text style={note()}>{t("capture.platform")}</Text>}>
        <DeviceList />

        <View style={row}>
          <Action
            id="test-mic"
            label={t("capture.testAudio")}
            action={() => test.set("audio")}
          />

          <Action
            id="test-camera"
            label={t("capture.testVideo")}
            action={() => test.set("video")}
          />
        </View>

        <If when={test()}>
          {(kind) => (
            <CaptureDialog
              w={p.w}
              meeting={p.meeting}
              test={kind()}
              close={() => test.set(null)}
            />
          )}
        </If>
      </If>

      <View style={row}>
        <Text style={note()}>{p.w.client.base}</Text>
        <Action
          id="test-certificate"
          loading={checking()}
          label={t("capture.tls")}
          action={check}
        />

        <If when={checking()}>
          <Action
            id="cancel-certificate"
            label={t("message.cancel")}
            action={() => {
              controller?.abort();
              controller = undefined;
              checking.set(false);
            }}
          />
        </If>
      </View>

      <If when={result()}>
        <Text testID="tls-result" accessibilityLiveRegion="polite" style={note()}>
          {result()}
        </Text>
      </If>

      <If when={details()}>
        {(info) => (
          <View testID="tls-details" selectable style={{ ...card(), gap: 6 }}>
            <Text style={{ ...body(), fontWeight: 600 }}>
              {info().host} ·{" "}
              {t(
                info().trustSource === "system"
                  ? "capture.trustSystem"
                  : info().trustSource === "site"
                    ? "capture.trustSite"
                    : "capture.trustUntrusted",
              )}
            </Text>

            <Text style={body()}>{t("capture.subject", { value: info().subject })}</Text>
            <Text style={body()}>{t("capture.issuer", { value: info().issuer })}</Text>
            <Text style={body()}>{t("capture.validFrom", { value: info().validFrom })}</Text>
            <Text style={body()}>{t("capture.validUntil", { value: info().validUntil })}</Text>
            <Text style={note()}>SHA-256</Text>
            <Text style={body()}>{info().fingerprint}</Text>

            <View style={row}>
              <If
                when={
                  !info().expired &&
                  !info().notYetValid &&
                  !info().revoked &&
                  info().trustSource !== "site"
                }
              >
                <Action
                  id="trust-site-cert"
                  primary={!info().verified}
                  label={t("capture.trustPin")}
                  action={() => void trustCurrent("pin")}
                />
              </If>

              <Action
                id="revoke-site-cert"
                label={t(info().revoked ? "capture.unrevoke" : "capture.markRevoked")}
                action={() => void toggleRevokeCurrent()}
              />
            </View>
          </View>
        )}
      </If>

      <View testID="tls-trust-store" style={{ ...card(), gap: 8 }}>
        <Text style={{ ...body(), fontWeight: 600 }}>{t("capture.trustedTitle")}</Text>
        <Field id="cert-host-filter" label={t("capture.hostFilter")} value={certFilter} />

        <If
          when={filteredTrusted().length > 0}
          else={<Text style={note()}>{t("capture.trustedEmpty")}</Text>}
        >
          <Each of={filteredTrusted()} key={(item) => item.id}>
            {(entry) => (
              <View
                testID={"trusted-cert-" + entry().id}
                style={{
                  gap: 4,
                  padding: 8,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: c().paper,
                }}
              >
                <Text style={{ ...body(), fontWeight: 600 }}>
                  {entry().origin} · {entry().trustMode.toUpperCase()}
                </Text>

                <Text style={note()}>{t("capture.subject", { value: entry().subject })}</Text>
                <Text style={note()}>
                  {t("capture.validUntil", { value: entry().validUntil })}
                </Text>

                <Text style={note()}>{entry().fingerprint}</Text>

                <If
                  when={confirmRemoveId() === entry().id}
                  else={
                    <View style={row}>
                      <Action
                        id={"remove-cert-" + entry().id}
                        label={t("capture.removeTrust")}
                        action={() => confirmRemoveId.set(entry().id)}
                      />
                    </View>
                  }
                >
                  <View style={row}>
                    <Action
                      id={"confirm-remove-cert-" + entry().id}
                      primary
                      label={t("capture.confirmRemoveTrust")}
                      action={() => {
                        const targetWorkspace = p.w;
                        confirmRemoveId.set("");
                        void removeTrustedCertificate(entry().id)
                          .then(() => {
                            if (alive) {
                              targetWorkspace.reconnect();
                            }
                          })
                          .catch(() => {
                            if (alive) {
                              result.set(t("error.saveLocal"));
                            }
                          });
                      }}
                    />

                    <Action
                      id={"cancel-remove-cert-" + entry().id}
                      label={t("message.cancel")}
                      action={() => confirmRemoveId.set("")}
                    />
                  </View>
                </If>
              </View>
            )}
          </Each>
        </If>
      </View>

      <View testID="workspace-enterprise-network" style={{ ...card(), gap: 8 }}>
        <Text style={{ ...body(), fontWeight: 600 }}>{t("capture.networkTitle")}</Text>
        <Text style={note()}>{t("capture.networkScope", { site: p.w.displayName() })}</Text>

        <View style={{ gap: 6 }}>
          <Text style={body()}>{t("capture.mtlsTitle")}</Text>

          <If when={activeNet().clientIdentity}>
            {(id) => (
              <Text testID="mtls-active-label" style={note()}>
                {t("capture.mtlsActive", { name: id().label })}
              </Text>
            )}
          </If>

          <View style={row}>
            <Field
              id="mtls-passphrase"
              label={t("capture.mtlsPassphrase")}
              value={p12Pass}
              masked
            />

            <Action
              id="mtls-pick"
              label={t("capture.mtlsSelect")}
              action={() => void pickClientCert()}
            />

            <If when={activeNet().clientIdentity}>
              <Action
                id="mtls-clear"
                label={t("capture.mtlsClear")}
                action={() => void clearClientCert()}
              />
            </If>
          </View>

          <If when={mtlsStatus()}>
            <Text style={note()}>{mtlsStatus()}</Text>
          </If>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={body()}>{t("capture.proxyTitle")}</Text>
          <Field id="proxy-url" label={t("capture.proxyUrl")} value={proxyUrl} />

          <View style={row}>
            <Field id="proxy-username" label={t("capture.proxyUsername")} value={proxyUser} />
            <Field
              id="proxy-password"
              label={t("capture.proxyPassword")}
              value={proxyPass}
              masked
            />
          </View>

          <View style={row}>
            <Action
              id="proxy-save"
              primary
              label={t("capture.proxySave")}
              action={() => void saveProxy()}
            />

            <If when={activeNet().proxy || proxyUrl().trim()}>
              <Action
                id="proxy-clear"
                label={t("capture.proxyClear")}
                action={() => {
                  proxyUrl.set("");
                  proxyUser.set("");
                  proxyPass.set("");
                  void saveProxy();
                }}
              />
            </If>
          </View>

          <If when={proxyStatus()}>
            <Text style={note()}>{proxyStatus()}</Text>
          </If>
        </View>
      </View>
    </View>
  );
}

export function CaptureAction(p: { w: Workspace; disabled: boolean }) {
  const dialog = signal(false);

  return (
    <>
      <Tool
        id="capture-options"
        label={t("capture.title")}
        icon="more"
        disabled={p.disabled}
        action={() => dialog.set(true)}
      />

      <If when={dialog()}>
        <CaptureDialog w={p.w} close={() => dialog.set(false)} />
      </If>
    </>
  );
}

function CaptureDialog(p: {
  w: Workspace;
  meeting?: string;
  test?: CaptureKind;
  close: () => void;
}) {
  const w = p.w;
  const rid = w.selected();
  const test = p.test;
  const kind = signal<CaptureKind | "location" | null>(test || null);
  const stage = signal<"ready" | "starting" | "recording" | "stopping" | "preview">("ready");
  const failed = signal(false);
  const busy = signal(false);
  const seconds = signal(0);
  const lat = signal("");
  const lon = signal("");
  const point = () => coordinates(lat(), lon());
  const playing = signal(false);
  let alive = true;
  let recorder: Recorder | undefined;
  let timer: number | undefined;
  let release: (() => void) | undefined;
  const unusable = () =>
    !test && (w.selected() !== rid || !w.canPost() || w.room()?.encrypted || w.sending());
  effect(() => {
    if (w.status() === "expired" || unusable()) {
      p.close();
    }
  });

  function stopActivity() {
    clearInterval(timer);

    if (release) {
      release();
      release = undefined;
      if (!test) {
        w.activity.finishRecording(rid);
      }
    }
  }

  function reset() {
    stopActivity();
    const old = recorder;
    recorder = undefined;
    stage.set("ready");
    seconds.set(0);
    failed.set(false);
    playing.set(false);
    void old?.close();
  }

  useMountDismiss(p.close, 40);
  const win = currentWindow();

  cleanup(win.on("closePress", p.close));

  effect(() => {
    if (win.state()?.visible === false || win.state()?.minimized) {
      p.close();
    }
  });

  cleanup(() => {
    alive = false;
    reset();
  });

  async function begin() {
    const mode = kind();

    if (
      stage() !== "ready" ||
      unusable() ||
      !mode ||
      mode === "location" ||
      (!test && !w.uploadsEnabled())
    ) {
      return;
    }

    stage.set("starting");
    failed.set(false);
    const take = new Recorder(mode);
    recorder = take;

    try {
      await take.start(() => {
        if (!alive || recorder !== take) {
          return;
        }

        release = w.mediaUse.begin(
          mode === "video" ? ["microphone", "camera"] : ["microphone"],
          p.meeting,
        );

        if (!test) {
          w.activity.startRecording(rid);
        }

        stage.set("recording");
        timer = setInterval(() => seconds.update((n) => n + 1), 1000);
      });

      if (alive && recorder === take) {
        stage.set("preview");
      }
    } catch {
      if (alive && recorder === take) {
        reset();
        failed.set(true);
      }
    } finally {
      if (recorder === take) {
        stopActivity();
      }
    }
  }

  async function attach() {
    const take = recorder;
    if (!take || test || stage() !== "preview" || busy() || unusable()) {
      return;
    }

    busy.set(true);

    try {
      const file = await take.file();
      if (!alive || take !== recorder || unusable() || !w.uploadsEnabled()) {
        return;
      }

      w.stageFile(file);
      if (w.file() === file || w.extraFiles().some((f) => f.file === file)) {
        p.close();
      } else {
        failed.set(true);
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

  async function sendPoint() {
    const value = point();
    if (!value || busy() || unusable() || test || kind() !== "location") {
      return;
    }

    busy.set(true);

    try {
      await w.shareLocation(rid, value);
      if (alive) {
        p.close();
      }
    } catch (e) {
      if (alive) {
        w.error.set(reason(e));
        failed.set(true);
      }
    } finally {
      if (alive) {
        busy.set(false);
      }
    }
  }

  async function play() {
    const take = recorder;
    if (!take || playing()) {
      return;
    }

    playing.set(true);
    try {
      await take.play();
    } catch {
      if (alive && take === recorder) {
        failed.set(true);
      }
    } finally {
      if (alive && take === recorder) {
        playing.set(false);
      }
    }
  }

  return (
    <Dialog
      testID="capture-dialog"
      animation="none"
      accessibilityLabel={t("capture.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={{ backgroundColor: "#0b122080" }}
      style={{
        width: Math.min(480, windowSize().width - 32),
        maxHeight: windowSize().height - 40,
        margin: "auto",
        borderRadius: 12,
        backgroundColor: c().paper,
      }}
    >
      <Scroll contentStyle={{ gap: 12, padding: 18 }}>
        <Text style={{ ...body(), fontSize: 17, fontWeight: 600 }}>
          {t(test ? "capture.testing" : "capture.title")}
        </Text>

        <If when={!test}>
          <Text style={note()}>{w.displayName() + " · " + (w.room()?.name || "")}</Text>
        </If>

        <If when={!test && stage() === "ready"}>
          <View style={row}>
            <If when={supportsCapture && w.uploadsEnabled()}>
              <Action
                id="capture-audio"
                primary={kind() === "audio"}
                label={t("capture.audio")}
                action={() => {
                  reset();
                  kind.set("audio");
                }}
              />

              <Action
                id="capture-video"
                primary={kind() === "video"}
                label={t("capture.video")}
                action={() => {
                  reset();
                  kind.set("video");
                }}
              />
            </If>

            <If when={!w.room()?.federated}>
              <Action
                id="capture-location"
                primary={kind() === "location"}
                label={t("capture.location")}
                action={() => {
                  reset();
                  kind.set("location");
                }}
              />
            </If>
          </View>
        </If>

        <If when={kind() === "location"}>
          <View style={card()}>
            <Text style={note()}>{t("capture.consent")}</Text>

            <View style={row}>
              <Field id="location-lat" label={t("capture.lat")} value={lat} />
              <Field id="location-lon" label={t("capture.lon")} value={lon} />
            </View>

            <Text style={body()}>
              {point() ? lat().trim() + ", " + lon().trim() : t("capture.range")}
            </Text>

            <Action
              primary
              id="location-send"
              label={t("capture.share")}
              disabled={!point() || busy()}
              action={sendPoint}
            />
          </View>
        </If>

        <If when={kind() && kind() !== "location"}>
          <If when={stage() === "ready"}>
            <Text style={note()}>
              {t(kind() === "audio" ? "capture.audioNotice" : "capture.videoNotice")}
            </Text>

            <If when={test}>
              <Text style={note()}>{t("capture.localOnly")}</Text>
            </If>

            <DeviceList auto />
            <Action primary id="capture-start" label={t("capture.start")} action={begin} />
          </If>

          <If
            when={stage() === "recording" || stage() === "starting" || stage() === "stopping"}
          >
            <Text style={body()}>{t("capture.duration", { seconds: seconds() })}</Text>
            <Action
              id="capture-stop"
              primary
              label={t("capture.stop")}
              disabled={stage() !== "recording"}
              action={() => {
                stage.set("stopping");
                recorder?.stop();
              }}
            />
          </If>

          <If when={stage() === "preview"}>
            <If
              when={kind() === "video"}
              else={
                <Action
                  id="capture-play"
                  disabled={playing()}
                  label={t("capture.play")}
                  action={play}
                />
              }
            >
              <Video
                src={"file://" + recorder?.path.split("/").map(encodeURIComponent).join("/")}
                controls
                onError={() => failed.set(true)}
                style={{ height: 218, width: "100%", backgroundColor: "#000000" }}
              />
            </If>

            <View style={row}>
              <Action
                id="capture-redo"
                disabled={busy()}
                label={t("capture.redo")}
                action={reset}
              />

              <If when={!test}>
                <Action
                  id="capture-attach"
                  primary
                  disabled={busy()}
                  label={t("capture.attach")}
                  action={attach}
                />
              </If>
            </View>
          </If>
        </If>

        <If when={failed()}>
          <Text style={{ ...note(), color: c().accent }}>
            {kind() === "location"
              ? t("capture.sendFailed")
              : t("capture.failed") + " " + t("share.deviceDenied")}
          </Text>
        </If>

        <Action id="capture-cancel" label={t("message.cancel")} action={p.close} />
      </Scroll>
    </Dialog>
  );
}
