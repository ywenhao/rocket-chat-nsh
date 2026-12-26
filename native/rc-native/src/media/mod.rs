mod peer;

mod stun_dtmf;

use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};

use crate::screen::DisplaySource;

pub use peer::spawn_peer;
#[cfg(test)]
pub use stun_dtmf::synthesize_dtmf_pcm;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IceServerSpec {
    #[serde(default)]
    pub urls: Vec<String>,
    #[allow(dead_code)]
    pub username: Option<String>,
    #[allow(dead_code)]
    pub credential: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RtcCreateParams {
    pub session_id: String,
    #[serde(default = "default_true")]
    #[allow(dead_code)]
    pub audio: bool,
    #[serde(default)]
    pub video: bool,
    #[serde(default)]
    #[allow(dead_code)]
    pub screen: bool,
    #[serde(default)]
    pub ice_servers: Vec<IceServerSpec>,
    #[serde(default)]
    pub mic_device: String,
    #[serde(default)]
    pub speaker_device: String,
    #[serde(default)]
    pub camera_device: String,
    #[serde(default)]
    pub synthetic_audio: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SdpResult {
    pub sdp: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub streams: Vec<StreamTag>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamTag {
    pub tag: String,
    pub id: String,
}

pub enum PeerCommand {
    CreateOffer {
        audio: bool,
        video: bool,
        screen: bool,
        reply: oneshot::Sender<Result<SdpResult, String>>,
    },

    AcceptOffer {
        sdp: String,
        reply: oneshot::Sender<Result<SdpResult, String>>,
    },

    AcceptAnswer {
        sdp: String,
        reply: oneshot::Sender<Result<(), String>>,
    },

    AddCandidate {
        candidate: String,
        reply: oneshot::Sender<Result<(), String>>,
    },

    IceRestart {
        reply: oneshot::Sender<Result<SdpResult, String>>,
    },

    SetMute {
        muted: bool,
        held: Option<bool>,
    },

    SetCamera {
        enabled: bool,
        device: Option<String>,
    },

    SetScreen {
        source: Option<DisplaySource>,
        fps: u32,
    },

    SetDevices {
        mic_device: Option<String>,
        speaker_device: Option<String>,
        camera_device: Option<String>,
    },

    SendDtmf {
        digit: String,
        duration_ms: u32,
        reply: oneshot::Sender<Result<(), String>>,
    },

    SendFrame {
        kind: String,
        data_url: String,
        source_name: Option<String>,
    },

    ScreenEnded,
    CameraEnded,
    Close,
}

pub(super) struct AbortOnDrop(pub(super) tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub struct PeerHandle {
    pub cmd_tx: mpsc::UnboundedSender<PeerCommand>,
    pub task: tokio::task::JoinHandle<()>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum ControlPacket {
    Frame {
        track: String,
        data_url: String,
        source_name: Option<String>,
    },

    Dtmf {
        digit: String,
        duration_ms: u32,
    },

    State {
        muted: bool,
        held: bool,
        camera: bool,
        screen: bool,
    },
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn synthesizes_valid_dtmf_pcm_and_rejects_invalid_digits() {
        let pcm = synthesize_dtmf_pcm('5', 120).unwrap();
        assert_eq!(pcm.len(), 960 * 2);
        assert!(synthesize_dtmf_pcm('#', 100).is_some());
        assert!(synthesize_dtmf_pcm('*', 100).is_some());
        assert!(synthesize_dtmf_pcm('Z', 100).is_none());
    }

    #[test]
    fn parses_stun_targets_and_validates_audio_devices() {
        assert_eq!(
            stun_dtmf::parse_stun_target("stun:stun.l.google.com:19302").as_deref(),
            Some("stun.l.google.com:19302")
        );
        assert_eq!(
            stun_dtmf::parse_stun_target("STUN://stun.example.org?transport=udp").as_deref(),
            Some("stun.example.org:3478")
        );
        assert_eq!(
            stun_dtmf::parse_stun_target("stun:[2001:db8::1]").as_deref(),
            Some("[2001:db8::1]:3478")
        );
        assert_eq!(
            stun_dtmf::parse_stun_target("stun:[2001:db8::1]:3479").as_deref(),
            Some("[2001:db8::1]:3479")
        );
        assert!(stun_dtmf::parse_stun_target("stuns:stun.example.org:5349").is_none());

        #[cfg(target_os = "linux")]
        {
            assert!(stun_dtmf::valid_audio_device_name("alsa_input.usb@1+2~3"));
            assert!(!stun_dtmf::valid_audio_device_name(
                "alsa_output.pci.monitor"
            ));
            assert!(!stun_dtmf::valid_audio_device_name("--device=bad"));
        }
    }

    #[tokio::test]
    async fn two_real_str0m_peers_connect_exchange_dtmf_screen_and_ice_restart() {
        let (tx_a, mut rx_a) = mpsc::unbounded_channel();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel();

        let peer_a = spawn_peer(
            RtcCreateParams {
                session_id: "peer-a".into(),
                audio: true,
                video: false,
                screen: true,
                ice_servers: vec![],
                mic_device: String::new(),
                speaker_device: String::new(),
                camera_device: String::new(),
                synthetic_audio: true,
            },
            tx_a,
        )
        .await
        .unwrap();

        let peer_b = spawn_peer(
            RtcCreateParams {
                session_id: "peer-b".into(),
                audio: true,
                video: false,
                screen: false,
                ice_servers: vec![],
                mic_device: String::new(),
                speaker_device: String::new(),
                camera_device: String::new(),
                synthetic_audio: true,
            },
            tx_b,
        )
        .await
        .unwrap();

        let (o_tx, o_rx) = oneshot::channel();
        peer_a
            .cmd_tx
            .send(PeerCommand::CreateOffer {
                audio: true,
                video: false,
                screen: true,
                reply: o_tx,
            })
            .unwrap();
        let offer = o_rx.await.unwrap().unwrap();
        assert!(offer.sdp.contains("m=audio"));

        let (a_tx, a_rx) = oneshot::channel();
        peer_b
            .cmd_tx
            .send(PeerCommand::AcceptOffer {
                sdp: offer.sdp,
                reply: a_tx,
            })
            .unwrap();
        let answer = a_rx.await.unwrap().unwrap();
        assert!(answer.sdp.contains("m=audio"));

        let (apply_tx, apply_rx) = oneshot::channel();
        peer_a
            .cmd_tx
            .send(PeerCommand::AcceptAnswer {
                sdp: answer.sdp,
                reply: apply_tx,
            })
            .unwrap();
        apply_rx.await.unwrap().unwrap();

        // Wait until both peers reach Connected.
        let mut a_connected = false;
        let mut b_connected = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);

        while (!a_connected || !b_connected) && tokio::time::Instant::now() < deadline {
            tokio::select! {
                Some(ev) = rx_a.recv() => {
                    if ev["event"] == "rtc-state" && ev["connected"] == true {
                        a_connected = true;
                    }
                }

                Some(ev) = rx_b.recv() => {
                    if ev["event"] == "rtc-state" && ev["connected"] == true {
                        b_connected = true;
                    }
                }

                _ = tokio::time::sleep(Duration::from_millis(50)) => {}
            }
        }

        assert!(
            a_connected && b_connected,
            "Both str0m peers must connect over real UDP ICE+DTLS"
        );

        // Wait briefly for SCTP DataChannel open then send DTMF + screen frame from A -> B.
        tokio::time::sleep(Duration::from_millis(250)).await;
        let (dtmf_tx, dtmf_rx) = oneshot::channel();
        peer_a
            .cmd_tx
            .send(PeerCommand::SendDtmf {
                digit: "5".into(),
                duration_ms: 120,
                reply: dtmf_tx,
            })
            .unwrap();
        dtmf_rx.await.unwrap().unwrap();

        peer_a
            .cmd_tx
            .send(PeerCommand::SendFrame {
                kind: "screen".into(),
                data_url: "data:image/jpeg;base64,/9j/TEST".into(),
                source_name: Some("Editor Window".into()),
            })
            .unwrap();

        let mut got_dtmf = false;
        let mut got_frame = false;
        let deadline2 = tokio::time::Instant::now() + Duration::from_secs(5);

        while (!got_dtmf || !got_frame) && tokio::time::Instant::now() < deadline2 {
            if let Ok(Some(ev)) =
                tokio::time::timeout(Duration::from_millis(200), rx_b.recv()).await
            {
                if ev["event"] == "rtc-dtmf" && ev["digit"] == "5" {
                    got_dtmf = true;
                }

                if ev["event"] == "rtc-remote-frame"
                    && ev["kind"] == "screen"
                    && ev["sourceName"] == "Editor Window"
                {
                    got_frame = true;
                }
            }
        }

        assert!(got_dtmf, "Peer B should receive DTMF digit 5");
        assert!(
            got_frame,
            "Peer B should receive screen frame with sourceName"
        );

        // Verify ICE restart renegotiation succeeds.
        let (r_tx, r_rx) = oneshot::channel();
        peer_a
            .cmd_tx
            .send(PeerCommand::IceRestart { reply: r_tx })
            .unwrap();
        let restart_offer = r_rx.await.unwrap().unwrap();
        let (ra_tx, ra_rx) = oneshot::channel();
        peer_b
            .cmd_tx
            .send(PeerCommand::AcceptOffer {
                sdp: restart_offer.sdp,
                reply: ra_tx,
            })
            .unwrap();
        let restart_answer = ra_rx.await.unwrap().unwrap();
        let (rf_tx, rf_rx) = oneshot::channel();
        peer_a
            .cmd_tx
            .send(PeerCommand::AcceptAnswer {
                sdp: restart_answer.sdp,
                reply: rf_tx,
            })
            .unwrap();
        rf_rx.await.unwrap().unwrap();

        let _ = peer_a.cmd_tx.send(PeerCommand::Close);
        let _ = peer_b.cmd_tx.send(PeerCommand::Close);
        let _ = tokio::time::timeout(Duration::from_secs(2), peer_a.task).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), peer_b.task).await;
    }
}
