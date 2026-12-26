import { cleanup, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { listDevices, selected as selectedDevices, type Devices } from "./devices";
import { body, card, note, row } from "./ManagementControls";
import type { VoiceCallSession } from "./mediaCall";
import { palette as c } from "./theme";
import { Action } from "./ui";
import type { Workspace } from "./workspace";

const DTMF_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"] as const;

export function VoiceCallBar(p: { w: Workspace; session: VoiceCallSession }) {
  const showKeypad = signal(false);
  const showDevices = signal(false);
  const devices = signal<{ [K in keyof Devices]: string[] } | null>(null);
  const now = signal(Date.now());
  const timer = setInterval(() => now.set(Date.now()), 1000);

  cleanup(() => clearInterval(timer));

  const elapsed = () => {
    const start = p.session.connectedAt;
    if (!start) {
      return "";
    }

    const secs = Math.max(0, Math.floor((now() - start) / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, "0");
    const ss = String(secs % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  };

  function toggleDevices() {
    const next = !showDevices();
    showDevices.set(next);
    if (next) {
      void listDevices().then((found) => devices.set(found));
    }
  }

  return (
    <View
      testID="voice-call-bar"
      style={{
        padding: 10,
        backgroundColor: c().tint,
        borderBottomWidth: 1,
        borderBottomColor: c().border,
        gap: 8,
      }}
    >
      <View style={row}>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Text style={{ ...body(), fontWeight: 700, numberOfLines: 1 }}>
            {p.w.displayName()} · {p.session.peer.displayName}
            {p.session.peer.type === "sip" ? " (SIP)" : ""}
          </Text>

          <Text testID="voice-call-state" style={note()}>
            {t(`voice.state_${p.session.state}`)}
            {elapsed() ? " · " + elapsed() : ""}
            {p.session.held ? " · " + t("voice.held") : ""}
            {p.session.dtmfHistory ? " · DTMF " + p.session.dtmfHistory : ""}
          </Text>
        </View>

        <If when={p.session.state === "ringing-in"}>
          <Action
            id="voice-accept"
            primary
            label={t("voice.accept")}
            action={() => void p.w.mediaCall.accept()}
          />

          <Action
            id="voice-reject"
            label={t("voice.reject")}
            action={() => p.w.mediaCall.reject()}
          />
        </If>

        <If when={p.session.state !== "ringing-in"}>
          <Action
            id="voice-mute"
            primary={p.session.muted}
            label={t(p.session.muted ? "call.unmute" : "call.mute")}
            action={() => void p.w.mediaCall.setMuted(!p.session.muted)}
          />

          <Action
            id="voice-hold"
            primary={p.session.held}
            label={t(p.session.held ? "voice.resume" : "voice.hold")}
            action={() => void p.w.mediaCall.setHeld(!p.session.held)}
          />

          <Action
            id="voice-keypad-toggle"
            primary={showKeypad()}
            label={t("voice.keypad")}
            action={() => showKeypad.set(!showKeypad())}
          />

          <Action
            id="voice-devices-toggle"
            primary={showDevices()}
            label={t("voice.audioDevices")}
            action={toggleDevices}
          />

          <Action
            id="voice-hangup"
            primary
            label={t("voice.hangup")}
            action={() => p.w.mediaCall.hangup()}
          />
        </If>
      </View>

      <If when={showKeypad() && p.session.state !== "ringing-in"}>
        <View
          testID="voice-dtmf-keypad"
          style={{ ...card(), flexDirection: "row", flexWrap: "wrap", gap: 6 }}
        >
          <Each of={DTMF_KEYS}>
            {(digit) => (
              <Action
                id={"dtmf-" + digit()}
                label={digit()}
                action={() => void p.w.mediaCall.sendDtmf(digit())}
              />
            )}
          </Each>
        </View>
      </If>

      <If when={showDevices() && p.session.state !== "ringing-in"}>
        <View testID="voice-device-switcher" style={card()}>
          <Each of={["microphone", "speaker"] as const}>
            {(kind) => (
              <View style={{ gap: 4 }}>
                <Text style={note()}>{t(`capture.${kind()}`)}</Text>

                <View style={row}>
                  <Each of={["", ...(devices()?.[kind()] ?? [])]}>
                    {(name) => (
                      <Action
                        id={"voice-dev-" + kind() + "-" + (name() || "default")}
                        label={name() || t("links.default")}
                        primary={selectedDevices()[kind()] === name()}
                        action={() =>
                          void p.w.mediaCall.switchAudioDevices(
                            kind() === "microphone"
                              ? { microphone: name() }
                              : { speaker: name() },
                          )
                        }
                      />
                    )}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
