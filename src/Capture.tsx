import { cleanup, effect, signal, Text, View, Video, Scroll, windowSize } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Recorder,
  listDevices,
  selected,
  chooseDevice,
  coordinates,
  supportsCapture,
  certificate,
  type CertificateInfo,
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
  if (p.auto) scan();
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
                    action={() => void chooseDevice(kind(), name()).catch(() => failed.set(true))}
                  />
                )}
              </Each>
            </View>
            <If
              when={selected()[kind()] && deviceList() && !deviceList()![kind()].includes(selected()[kind()])}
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
  const test = signal<CaptureKind | null>(null),
    details = signal<CertificateInfo | null>(null),
    result = signal(""),
    checking = signal(false);
  let previous: CertificateInfo | undefined;
  let controller: AbortController | undefined;
  let base = p.w.client.base;
  effect(() => {
    // Restart the comparison when the selected workspace changes.
    base = p.w.client.base;
    controller = undefined;
    previous = undefined;
    details.set(null);
    result.set("");
    checking.set(false);
    cleanup(() => controller?.abort());
  });
  async function check() {
    if (checking()) return;
    const request = new AbortController();
    controller = request;
    checking.set(true);
    details.set(null);
    result.set("");
    try {
      const value = await certificate(base, request.signal);
      if (request.signal.aborted) return;
      if (!value) return result.set(t("capture.http"));
      if (previous?.host === value.host && previous.fingerprint !== value.fingerprint)
        result.set(t("capture.changed"));
      previous = value;
      details.set(value);
    } catch (e) {
      if (!request.signal.aborted)
        result.set(
          t(
            e instanceof Error && e.message === "Untrusted certificate"
              ? "capture.untrusted"
              : "capture.tlsFailed",
          ),
        );
    } finally {
      if (!request.signal.aborted) checking.set(false);
    }
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ ...body(), fontWeight: 600 }}>{t("capture.devices")}</Text>
      <If when={supportsCapture} else={<Text style={note()}>{t("capture.platform")}</Text>}>
        <DeviceList />
        <View style={row}>
          <Action id="test-mic" label={t("capture.testAudio")} action={() => test.set("audio")} />
          <Action id="test-camera" label={t("capture.testVideo")} action={() => test.set("video")} />
        </View>
        <If when={test()}>
          {(kind) => <CaptureDialog w={p.w} meeting={p.meeting} test={kind()} close={() => test.set(null)} />}
        </If>
      </If>
      <View style={row}>
        <Text style={note()}>{p.w.client.base}</Text>
        <Action id="test-certificate" loading={checking()} label={t("capture.tls")} action={check} />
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
        <Text accessibilityLiveRegion="polite" style={note()}>
          {result()}
        </Text>
      </If>
      <If when={details()}>
        {(info) => (
          <View testID="tls-details" selectable style={{ ...card(), gap: 6 }}>
            <Text style={{ ...body(), fontWeight: 600 }}>{info().host}</Text>
            <Text style={body()}>{t("capture.subject", { value: info().subject })}</Text>
            <Text style={body()}>{t("capture.issuer", { value: info().issuer })}</Text>
            <Text style={body()}>{t("capture.validFrom", { value: info().validFrom })}</Text>
            <Text style={body()}>{t("capture.validUntil", { value: info().validUntil })}</Text>
            <Text style={note()}>SHA-256</Text>
            <Text style={body()}>{info().fingerprint}</Text>
          </View>
        )}
      </If>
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

function CaptureDialog(p: { w: Workspace; meeting?: string; test?: CaptureKind; close: () => void }) {
  const w = p.w,
    rid = w.selected(),
    test = p.test;
  const kind = signal<CaptureKind | "location" | null>(test || null);
  const stage = signal<"ready" | "starting" | "recording" | "stopping" | "preview">("ready");
  const failed = signal(false),
    busy = signal(false),
    seconds = signal(0);
  const lat = signal(""),
    lon = signal(""),
    point = () => coordinates(lat(), lon());
  const playing = signal(false);
  let alive = true,
    recorder: Recorder | undefined,
    timer: number | undefined,
    release: (() => void) | undefined;
  const unusable = () =>
    !test && (w.selected() !== rid || !w.canPost() || w.room()?.encrypted || w.sending());
  effect(() => {
    if (w.status() === "expired" || unusable()) p.close();
  });
  function stopActivity() {
    clearInterval(timer);
    if (release) {
      release();
      release = undefined;
      if (!test) w.activity.finishRecording(rid);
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
    if (win.state()?.visible === false || win.state()?.minimized) p.close();
  });
  cleanup(() => {
    alive = false;
    reset();
  });
  async function begin() {
    const mode = kind();
    if (stage() !== "ready" || unusable() || !mode || mode === "location" || (!test && !w.uploadsEnabled()))
      return;
    stage.set("starting");
    failed.set(false);
    const take = new Recorder(mode);
    recorder = take;
    try {
      await take.start(() => {
        if (!alive || recorder !== take) return;
        release = w.mediaUse.begin(mode === "video" ? ["microphone", "camera"] : ["microphone"], p.meeting);
        if (!test) w.activity.startRecording(rid);
        stage.set("recording");
        timer = setInterval(() => seconds.update((n) => n + 1), 1000);
      });
      if (alive && recorder === take) stage.set("preview");
    } catch {
      if (alive && recorder === take) {
        reset();
        failed.set(true);
      }
    } finally {
      if (recorder === take) stopActivity();
    }
  }
  async function attach() {
    const take = recorder;
    if (!take || test || stage() !== "preview" || busy() || unusable()) return;
    busy.set(true);
    try {
      const file = await take.file();
      if (!alive || take !== recorder || unusable() || !w.uploadsEnabled()) return;
      w.stageFile(file);
      if (w.file() === file || w.extraFiles().some((f) => f.file === file)) p.close();
      else failed.set(true);
    } catch {
      if (alive) failed.set(true);
    } finally {
      if (alive) busy.set(false);
    }
  }
  async function sendPoint() {
    const value = point();
    if (!value || busy() || unusable() || test || kind() !== "location") return;
    busy.set(true);
    try {
      await w.shareLocation(rid, value);
      if (alive) p.close();
    } catch (e) {
      if (alive) {
        w.error.set(reason(e));
        failed.set(true);
      }
    } finally {
      if (alive) busy.set(false);
    }
  }
  async function play() {
    const take = recorder;
    if (!take || playing()) return;
    playing.set(true);
    try {
      await take.play();
    } catch {
      if (alive && take === recorder) failed.set(true);
    } finally {
      if (alive && take === recorder) playing.set(false);
    }
  }
  return (
    <Dialog
      testID="capture-dialog"
      animation="none"
      accessibilityLabel={t("capture.title")}
      onOpenChange={({ open }) => {
        if (!open) p.close();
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
            <Text style={body()}>{point() ? lat().trim() + ", " + lon().trim() : t("capture.range")}</Text>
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
          <If when={stage() === "recording" || stage() === "starting" || stage() === "stopping"}>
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
              else={<Action id="capture-play" disabled={playing()} label={t("capture.play")} action={play} />}
            >
              <Video
                src={"file://" + recorder?.path.split("/").map(encodeURIComponent).join("/")}
                controls
                onError={() => failed.set(true)}
                style={{ height: 218, width: "100%", backgroundColor: "#000000" }}
              />
            </If>
            <View style={row}>
              <Action id="capture-redo" disabled={busy()} label={t("capture.redo")} action={reset} />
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
