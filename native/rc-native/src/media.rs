use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::channel::ChannelId;
use str0m::media::{Direction, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::{mpsc, oneshot};

use crate::screen::{self, CaptureError, DisplaySource};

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

struct AbortOnDrop(tokio::task::JoinHandle<()>);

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
enum ControlPacket {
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

fn discover_local_ipv4() -> Option<Ipv4Addr> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_unspecified() && !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

async fn stun_reflexive_addr(socket: &UdpSocket, stun_url: &str) -> Option<SocketAddr> {
    let stripped = stun_url
        .trim()
        .strip_prefix("stun:")
        .or_else(|| stun_url.trim().strip_prefix("stuns:"))?
        .split('?')
        .next()?;
    let target = if stripped.contains(':') {
        stripped.to_string()
    } else {
        format!("{stripped}:3478")
    };
    let remote = tokio::time::timeout(Duration::from_millis(800), tokio::net::lookup_host(&target))
        .await
        .ok()?
        .ok()?
        .find(|a| a.is_ipv4())?;

    // RFC 5389 STUN Binding Request (20 bytes)
    let mut req = [0u8; 20];
    req[0] = 0x00;
    req[1] = 0x01; // Binding Request
    req[4] = 0x21;
    req[5] = 0x12;
    req[6] = 0xA4;
    req[7] = 0x42; // Magic cookie
    let seed = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_le_bytes();
    req[8..20].copy_from_slice(&seed[..12]);

    socket.send_to(&req, remote).await.ok()?;
    let mut buf = [0u8; 512];
    let (len, _) = tokio::time::timeout(Duration::from_millis(900), socket.recv_from(&mut buf))
        .await
        .ok()?
        .ok()?;
    if len < 20 || buf[0] != 0x01 || buf[1] != 0x01 || buf[8..20] != req[8..20] {
        return None;
    }
    let mut offset = 20usize;
    while offset + 4 <= len {
        let attr_type = u16::from_be_bytes([buf[offset], buf[offset + 1]]);
        let attr_len = u16::from_be_bytes([buf[offset + 2], buf[offset + 3]]) as usize;
        offset += 4;
        if offset + attr_len > len {
            break;
        }
        if attr_type == 0x0020 && attr_len >= 8 && buf[offset + 1] == 0x01 {
            // XOR-MAPPED-ADDRESS IPv4
            let xport = u16::from_be_bytes([buf[offset + 2], buf[offset + 3]]) ^ 0x2112;
            let ip = Ipv4Addr::new(
                buf[offset + 4] ^ 0x21,
                buf[offset + 5] ^ 0x12,
                buf[offset + 6] ^ 0xA4,
                buf[offset + 7] ^ 0x42,
            );
            return Some(SocketAddr::new(IpAddr::V4(ip), xport));
        }
        offset += (attr_len + 3) & !3;
    }
    None
}

/// Pure-Rust dual-tone multi-frequency (DTMF) PCM16 mono 8kHz waveform generator.
pub fn synthesize_dtmf_pcm(digit: char, duration_ms: u32) -> Option<Vec<u8>> {
    let (f_low, f_high) = match digit.to_ascii_uppercase() {
        '1' => (697.0_f64, 1209.0_f64),
        '2' => (697.0, 1336.0),
        '3' => (697.0, 1477.0),
        'A' => (697.0, 1633.0),
        '4' => (770.0, 1209.0),
        '5' => (770.0, 1336.0),
        '6' => (770.0, 1477.0),
        'B' => (770.0, 1633.0),
        '7' => (852.0, 1209.0),
        '8' => (852.0, 1336.0),
        '9' => (852.0, 1477.0),
        'C' => (852.0, 1633.0),
        '*' => (941.0, 1209.0),
        '0' => (941.0, 1336.0),
        '#' => (941.0, 1477.0),
        'D' => (941.0, 1633.0),
        _ => return None,
    };
    let sample_rate = 8000.0_f64;
    let samples = ((duration_ms.clamp(50, 600) as f64 / 1000.0) * sample_rate) as usize;
    let mut pcm = Vec::with_capacity(samples * 2);
    for i in 0..samples {
        let t = i as f64 / sample_rate;
        let v = 0.25
            * ((2.0 * std::f64::consts::PI * f_low * t).sin()
                + (2.0 * std::f64::consts::PI * f_high * t).sin());
        let sample = (v * 32767.0).clamp(-32768.0, 32767.0) as i16;
        pcm.extend_from_slice(&sample.to_le_bytes());
    }
    Some(pcm)
}

#[cfg(target_os = "linux")]
fn valid_audio_device_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'@' | b'-'))
}

#[cfg(target_os = "linux")]
fn valid_camera_node(dev: &str) -> Option<String> {
    let trimmed = dev.trim();
    if trimmed.is_empty() {
        return Some("/dev/video0".to_string());
    }
    let short = trimmed.strip_prefix("/dev/").unwrap_or(trimmed);
    let digits = short.strip_prefix("video")?;
    if !digits.is_empty() && digits.len() <= 3 && digits.bytes().all(|b| b.is_ascii_digit()) {
        return Some(format!("/dev/{short}"));
    }
    None
}

#[cfg(target_os = "linux")]
fn play_dtmf_tone_linux(pcm: Vec<u8>, speaker_device: String) {
    tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        let mut cmd = tokio::process::Command::new("/usr/bin/paplay");
        cmd.args(["--raw", "--format=s16le", "--rate=8000", "--channels=1"]);
        let trimmed = speaker_device.trim();
        if valid_audio_device_name(trimmed) {
            cmd.arg(format!("--device={trimmed}"));
        }
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        if let Ok(mut child) = cmd.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = tokio::time::timeout(Duration::from_secs(2), stdin.write_all(&pcm)).await;
                let _ = tokio::time::timeout(Duration::from_secs(1), stdin.shutdown()).await;
            }
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        }
    });
}

#[cfg(not(target_os = "linux"))]
fn play_dtmf_tone_linux(_pcm: Vec<u8>, _speaker_device: String) {}

fn ice_state_label(state: IceConnectionState) -> &'static str {
    match state {
        IceConnectionState::New => "new",
        IceConnectionState::Checking => "checking",
        IceConnectionState::Connected => "connected",
        IceConnectionState::Completed => "completed",
        IceConnectionState::Disconnected => "disconnected",
    }
}

fn send_channel_packet(rtc: &mut Rtc, channel_id: Option<ChannelId>, pkt: &ControlPacket) {
    let Some(cid) = channel_id else {
        return;
    };
    let Ok(json) = serde_json::to_string(pkt) else {
        return;
    };
    if let Some(mut ch) = rtc.channel(cid) {
        let _ = ch.write(false, json.as_bytes());
    }
}

pub async fn spawn_peer(
    params: RtcCreateParams,
    emit: mpsc::UnboundedSender<serde_json::Value>,
) -> Result<PeerHandle, String> {
    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("UDP bind failed: {e}"))?;
    let local_port = socket
        .local_addr()
        .map_err(|e| format!("UDP local_addr failed: {e}"))?
        .port();

    let mut rtc = Rtc::new(Instant::now());
    let local_dest = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), local_port);
    if let Ok(c) = Candidate::host(local_dest, "udp") {
        rtc.add_local_candidate(c);
    }
    let lan_ip = discover_local_ipv4();
    let lan_dest = lan_ip.map(|ip| SocketAddr::new(IpAddr::V4(ip), local_port));
    if let Some(lan_addr) = lan_dest {
        if let Ok(c) = Candidate::host(lan_addr, "udp") {
            rtc.add_local_candidate(c);
        }
    }
    let srflx_base = lan_dest.unwrap_or(local_dest);
    for ice in &params.ice_servers {
        for url in &ice.urls {
            if url.starts_with("stun:") {
                if let Some(srflx) = stun_reflexive_addr(&socket, url).await {
                    if let Ok(c) = Candidate::server_reflexive(srflx, srflx_base, "udp") {
                        rtc.add_local_candidate(c);
                        break;
                    }
                }
            }
        }
    }

    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<PeerCommand>();
    let session_id = params.session_id.clone();

    let task = tokio::spawn(async move {
        let mut pending_offer: Option<SdpPendingOffer> = None;
        let mut audio_mid: Option<Mid> = None;
        let mut video_mid: Option<Mid> = None;
        let mut channel_id: Option<ChannelId> = None;
        let mut channel_open = false;
        let mut muted = false;
        let mut held = false;
        let mut camera_enabled = params.video;
        let mut mic_device = params.mic_device.clone();
        let mut speaker_device = params.speaker_device.clone();
        let mut camera_device = params.camera_device.clone();
        let mut screen_task: Option<AbortOnDrop> = None;
        let mut screen_source: Option<DisplaySource> = None;
        let mut camera_task: Option<AbortOnDrop> = None;
        let mut ice_state = IceConnectionState::New;
        let mut recv_buf = vec![0u8; 65_536];
        let mut audio_tick = tokio::time::interval(Duration::from_millis(20));
        audio_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut rtp_ts: u64 = 0;

        let (internal_tx, mut internal_rx) = mpsc::unbounded_channel::<PeerCommand>();

        let stop_screen = |task_slot: &mut Option<AbortOnDrop>,
                           src_slot: &mut Option<DisplaySource>| {
            *task_slot = None;
            *src_slot = None;
        };

        let stop_camera = |task_slot: &mut Option<AbortOnDrop>| {
            *task_slot = None;
        };

        let emit_state = |emit: &mpsc::UnboundedSender<serde_json::Value>,
                          sid: &str,
                          st: IceConnectionState,
                          m: bool,
                          h: bool,
                          cam: bool,
                          scr: &Option<DisplaySource>| {
            let _ = emit.send(serde_json::json!({
                "event": "rtc-state",
                "sessionId": sid,
                "iceState": ice_state_label(st),
                "connected": matches!(st, IceConnectionState::Connected | IceConnectionState::Completed),
                "muted": m,
                "held": h,
                "cameraEnabled": cam,
                "screenSource": scr,
            }));
        };

        loop {
            if !rtc.is_alive() {
                break;
            }
            // Drain str0m outputs until Output::Timeout (str0m single-mutation invariant).
            let next_timeout = loop {
                match rtc.poll_output() {
                    Ok(Output::Timeout(t)) => break t,
                    Ok(Output::Transmit(tx)) => {
                        let _ = socket.send_to(&tx.contents, tx.destination).await;
                    }
                    Ok(Output::Event(ev)) => match ev {
                        Event::IceConnectionStateChange(st) => {
                            ice_state = st;
                            emit_state(
                                &emit,
                                &session_id,
                                ice_state,
                                muted,
                                held,
                                camera_enabled,
                                &screen_source,
                            );
                        }
                        Event::MediaAdded(ma) => {
                            if ma.kind == MediaKind::Audio && audio_mid.is_none() {
                                audio_mid = Some(ma.mid);
                            } else if ma.kind == MediaKind::Video && video_mid.is_none() {
                                video_mid = Some(ma.mid);
                            }
                        }
                        Event::ChannelOpen(cid, _label) => {
                            channel_id = Some(cid);
                            channel_open = true;
                            send_channel_packet(
                                &mut rtc,
                                channel_id,
                                &ControlPacket::State {
                                    muted,
                                    held,
                                    camera: camera_enabled,
                                    screen: screen_source.is_some(),
                                },
                            );
                        }
                        Event::ChannelClose(cid) => {
                            if channel_id == Some(cid) {
                                channel_open = false;
                            }
                        }
                        Event::ChannelData(cd) => {
                            if !cd.binary {
                                if let Ok(text) = std::str::from_utf8(&cd.data) {
                                    if let Ok(pkt) = serde_json::from_str::<ControlPacket>(text) {
                                        match pkt {
                                            ControlPacket::Frame {
                                                track,
                                                data_url,
                                                source_name,
                                            } => {
                                                let _ = emit.send(serde_json::json!({
                                                    "event": "rtc-remote-frame",
                                                    "sessionId": session_id,
                                                    "kind": track,
                                                    "dataUrl": data_url,
                                                    "sourceName": source_name,
                                                }));
                                            }
                                            ControlPacket::Dtmf { digit, duration_ms } => {
                                                let _ = emit.send(serde_json::json!({
                                                    "event": "rtc-dtmf",
                                                    "sessionId": session_id,
                                                    "digit": digit,
                                                    "durationMs": duration_ms,
                                                }));
                                            }
                                            ControlPacket::State {
                                                muted: rm,
                                                held: rh,
                                                camera: rc,
                                                screen: rs,
                                            } => {
                                                let _ = emit.send(serde_json::json!({
                                                    "event": "rtc-remote-state",
                                                    "sessionId": session_id,
                                                    "muted": rm,
                                                    "held": rh,
                                                    "camera": rc,
                                                    "screen": rs,
                                                }));
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        Event::MediaData(md) => {
                            if !md.data.is_empty() {
                                let _ = emit.send(serde_json::json!({
                                    "event": "rtc-media-packet",
                                    "sessionId": session_id,
                                    "mid": md.mid.to_string(),
                                    "bytes": md.data.len(),
                                }));
                            }
                        }
                        _ => {}
                    },
                    Err(_) => {
                        break Instant::now() + Duration::from_millis(50);
                    }
                }
            };

            let wait = next_timeout
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(1));

            tokio::select! {
                _ = tokio::time::sleep(wait) => {
                    let _ = rtc.handle_input(Input::Timeout(Instant::now()));
                }
                recv = socket.recv_from(&mut recv_buf) => {
                    if let Ok((n, src)) = recv {
                        let dest = if src.is_ipv4() && src.ip().is_loopback() {
                            local_dest
                        } else {
                            srflx_base
                        };
                        if let Ok(contents) = recv_buf[..n].try_into() {
                            let _ = rtc.handle_input(Input::Receive(
                                Instant::now(),
                                Receive {
                                    proto: Protocol::Udp,
                                    source: src,
                                    destination: dest,
                                    contents,
                                },
                            ));
                        }
                    }
                }
                _ = audio_tick.tick() => {
                    if matches!(ice_state, IceConnectionState::Connected | IceConnectionState::Completed)
                        && !muted
                        && !held
                    {
                        if let Some(mid) = audio_mid {
                            if let Some(writer) = rtc.writer(mid) {
                                let chosen = writer
                                    .payload_params()
                                    .next()
                                    .map(|pp| (pp.pt(), pp.spec().clock_rate));
                                if let Some((pt, clock)) = chosen {
                                    // Send valid Opus DTX/silence packet (0xF8,0xFF,0xFE) or PCMU silence (0xFF*160)
                                    let payload: &[u8] = if clock.get() == 8000 {
                                        &[0xFFu8; 160]
                                    } else {
                                        &[0xF8u8, 0xFF, 0xFE]
                                    };
                                    let step = (clock.get() as u64) / 50;
                                    rtp_ts = rtp_ts.wrapping_add(step);
                                    let mtime = str0m::media::MediaTime::new(rtp_ts, clock);
                                    let _ = writer.write(pt, Instant::now(), mtime, payload);
                                }
                            }
                        }
                    }
                }
                cmd = async {
                    tokio::select! {
                        biased;
                        c = cmd_rx.recv() => c,
                        c = internal_rx.recv() => c,
                    }
                } => {
                    let Some(cmd) = cmd else {
                        break;
                    };
                    match cmd {
                        PeerCommand::CreateOffer { audio, video, screen, reply } => {
                            let mut change = rtc.sdp_api();
                            let mut streams = Vec::new();
                            let had_media = audio_mid.is_some() || video_mid.is_some() || channel_id.is_some();
                            if audio && audio_mid.is_none() {
                                let mid = change.add_media(MediaKind::Audio, Direction::SendRecv, None, None, None);
                                audio_mid = Some(mid);
                                streams.push(StreamTag { tag: "main".into(), id: mid.to_string() });
                            }
                            if (video || screen) && video_mid.is_none() {
                                let mid = change.add_media(MediaKind::Video, Direction::SendRecv, None, None, None);
                                video_mid = Some(mid);
                                streams.push(StreamTag {
                                    tag: if screen { "screen-share".into() } else { "video".into() },
                                    id: mid.to_string(),
                                });
                            }
                            if channel_id.is_none() {
                                channel_id = Some(change.add_channel("rc-media".to_string()));
                            }
                            if had_media && streams.is_empty() {
                                // Renegotiation on an existing peer requires an ICE restart to produce an offer.
                                change.ice_restart(true);
                            }
                            match change.apply() {
                                Some((offer, pending)) => {
                                    pending_offer = Some(pending);
                                    let _ = reply.send(Ok(SdpResult {
                                        sdp: offer.to_sdp_string(),
                                        kind: "offer".to_string(),
                                        streams,
                                    }));
                                }
                                None => {
                                    let _ = reply.send(Err("No SDP changes to offer".to_string()));
                                }
                            }
                        }
                        PeerCommand::AcceptOffer { sdp, reply } => {
                            let parsed = SdpOffer::from_sdp_string(&sdp)
                                .map_err(|e| format!("Invalid remote SDP offer: {e}"));
                            match parsed.and_then(|offer| {
                                rtc.sdp_api()
                                    .accept_offer(offer)
                                    .map_err(|e| format!("Failed to accept SDP offer: {e}"))
                            }) {
                                Ok(answer) => {
                                    let mut streams = Vec::new();
                                    if let Some(mid) = audio_mid {
                                        streams.push(StreamTag { tag: "main".into(), id: mid.to_string() });
                                    }
                                    let _ = reply.send(Ok(SdpResult {
                                        sdp: answer.to_sdp_string(),
                                        kind: "answer".to_string(),
                                        streams,
                                    }));
                                }
                                Err(err) => {
                                    let _ = reply.send(Err(err));
                                }
                            }
                        }
                        PeerCommand::AcceptAnswer { sdp, reply } => {
                            let res = match pending_offer.take() {
                                Some(pending) => SdpAnswer::from_sdp_string(&sdp)
                                    .map_err(|e| format!("Invalid remote SDP answer: {e}"))
                                    .and_then(|answer| {
                                        rtc.sdp_api()
                                            .accept_answer(pending, answer)
                                            .map_err(|e| format!("Failed to apply SDP answer: {e}"))
                                    }),
                                None => Err("No pending local SDP offer".to_string()),
                            };
                            let _ = reply.send(res);
                        }
                        PeerCommand::AddCandidate { candidate, reply } => {
                            let res = Candidate::from_sdp_string(&candidate)
                                .map_err(|e| format!("Invalid ICE candidate: {e}"))
                                .map(|c| {
                                    rtc.add_remote_candidate(c);
                                });
                            let _ = reply.send(res);
                        }
                        PeerCommand::IceRestart { reply } => {
                            let mut change = rtc.sdp_api();
                            change.ice_restart(true);
                            match change.apply() {
                                Some((offer, pending)) => {
                                    pending_offer = Some(pending);
                                    let _ = reply.send(Ok(SdpResult {
                                        sdp: offer.to_sdp_string(),
                                        kind: "offer".to_string(),
                                        streams: Vec::new(),
                                    }));
                                }
                                None => {
                                    let _ = reply.send(Err("ICE restart produced no offer".to_string()));
                                }
                            }
                        }
                        PeerCommand::SetMute { muted: m, held: h } => {
                            muted = m;
                            if let Some(next_held) = h {
                                held = next_held;
                            }
                            if channel_open {
                                send_channel_packet(
                                    &mut rtc,
                                    channel_id,
                                    &ControlPacket::State {
                                        muted,
                                        held,
                                        camera: camera_enabled,
                                        screen: screen_source.is_some(),
                                    },
                                );
                            }
                            emit_state(
                                &emit,
                                &session_id,
                                ice_state,
                                muted,
                                held,
                                camera_enabled,
                                &screen_source,
                            );
                        }
                        PeerCommand::SetCamera { enabled, device } => {
                            if let Some(d) = device {
                                camera_device = d;
                            }
                            camera_enabled = enabled;
                            stop_camera(&mut camera_task);
                            if camera_enabled {
                                let sid = session_id.clone();
                                let dev = camera_device.clone();
                                let emit_cam = emit.clone();
                                let tx_cam = internal_tx.clone();
                                camera_task = Some(AbortOnDrop(tokio::spawn(async move {
                                    #[cfg(target_os = "linux")]
                                    {
                                        let Some(node) = valid_camera_node(&dev) else {
                                            let _ = tx_cam.send(PeerCommand::CameraEnded);
                                            return;
                                        };
                                        let mut ticker =
                                            tokio::time::interval(Duration::from_millis(500));
                                        ticker.set_missed_tick_behavior(
                                            tokio::time::MissedTickBehavior::Skip,
                                        );
                                        loop {
                                            ticker.tick().await;
                                            let mut cmd =
                                                tokio::process::Command::new("/usr/bin/ffmpeg");
                                            cmd.args([
                                                "-hide_banner",
                                                "-loglevel",
                                                "error",
                                                "-f",
                                                "v4l2",
                                                "-i",
                                                &node,
                                                "-frames:v",
                                                "1",
                                                "-vf",
                                                "scale=480:-2",
                                                "-f",
                                                "image2pipe",
                                                "-vcodec",
                                                "mjpeg",
                                                "pipe:1",
                                            ])
                                            .stdin(std::process::Stdio::null())
                                            .stderr(std::process::Stdio::null())
                                            .kill_on_drop(true);
                                            let out = tokio::time::timeout(
                                                Duration::from_secs(5),
                                                cmd.output(),
                                            )
                                            .await;
                                            match out {
                                                Ok(Ok(o))
                                                    if o.status.success()
                                                        && !o.stdout.is_empty() =>
                                                {
                                                    if let Ok(frame) =
                                                        screen::encode_raw_jpeg_bytes(
                                                            &o.stdout,
                                                            Some("Camera".to_string()),
                                                        )
                                                    {
                                                        let _ = emit_cam.send(serde_json::json!({
                                                            "event": "rtc-local-frame",
                                                            "sessionId": sid,
                                                            "kind": "video",
                                                            "dataUrl": frame.data_url,
                                                        }));
                                                        if tx_cam
                                                            .send(PeerCommand::SendFrame {
                                                                kind: "video".into(),
                                                                data_url: frame.data_url,
                                                                source_name: Some("Camera".into()),
                                                            })
                                                            .is_err()
                                                        {
                                                            break;
                                                        }
                                                    }
                                                }
                                                _ => break,
                                            }
                                        }
                                        let _ = tx_cam.send(PeerCommand::CameraEnded);
                                    }
                                    #[cfg(not(target_os = "linux"))]
                                    {
                                        let _ = (sid, dev, emit_cam, tx_cam);
                                    }
                                })));
                            }
                            if channel_open {
                                send_channel_packet(
                                    &mut rtc,
                                    channel_id,
                                    &ControlPacket::State {
                                        muted,
                                        held,
                                        camera: camera_enabled,
                                        screen: screen_source.is_some(),
                                    },
                                );
                            }
                            emit_state(
                                &emit,
                                &session_id,
                                ice_state,
                                muted,
                                held,
                                camera_enabled,
                                &screen_source,
                            );
                        }
                        PeerCommand::SetScreen { source, fps } => {
                            stop_screen(&mut screen_task, &mut screen_source);
                            if let Some(src) = source {
                                screen_source = Some(src.clone());
                                let sid = session_id.clone();
                                let emit_scr = emit.clone();
                                let tx_scr = internal_tx.clone();
                                let interval_ms = (1000 / fps.clamp(1, 10) as u64).max(100);
                                screen_task = Some(AbortOnDrop(tokio::spawn(async move {
                                    if src.id == "portal-stream" {
                                        let res = screen::stream_wayland_portal(960, 72, fps, |frame| {
                                            let label = frame
                                                .source_name
                                                .clone()
                                                .unwrap_or_else(|| src.name.clone());
                                            let _ = emit_scr.send(serde_json::json!({
                                                "event": "rtc-local-frame",
                                                "sessionId": sid,
                                                "kind": "screen",
                                                "dataUrl": frame.data_url,
                                                "sourceId": src.id,
                                                "sourceName": label,
                                            }));
                                            tx_scr
                                                .send(PeerCommand::SendFrame {
                                                    kind: "screen".into(),
                                                    data_url: frame.data_url,
                                                    source_name: Some(label),
                                                })
                                                .is_ok()
                                        })
                                        .await;
                                        if let Err(err) = res {
                                            let reason = match err {
                                                CaptureError::SourceGone => "source-gone".to_string(),
                                                CaptureError::Cancelled => "cancelled".to_string(),
                                                other => other.to_string(),
                                            };
                                            let _ = emit_scr.send(serde_json::json!({
                                                "event": "rtc-screen-ended",
                                                "sessionId": sid,
                                                "reason": reason,
                                            }));
                                            let _ = tx_scr.send(PeerCommand::ScreenEnded);
                                        }
                                        return;
                                    }
                                    let mut ticker =
                                        tokio::time::interval(Duration::from_millis(interval_ms));
                                    ticker.set_missed_tick_behavior(
                                        tokio::time::MissedTickBehavior::Skip,
                                    );
                                    loop {
                                        ticker.tick().await;
                                        match screen::capture_frame(Some(&src), 960, 72).await {
                                            Ok(frame) => {
                                                let _ = emit_scr.send(serde_json::json!({
                                                    "event": "rtc-local-frame",
                                                    "sessionId": sid,
                                                    "kind": "screen",
                                                    "dataUrl": frame.data_url,
                                                    "sourceId": src.id,
                                                    "sourceName": src.name,
                                                }));
                                                if tx_scr
                                                    .send(PeerCommand::SendFrame {
                                                        kind: "screen".into(),
                                                        data_url: frame.data_url,
                                                        source_name: Some(src.name.clone()),
                                                    })
                                                    .is_err()
                                                {
                                                    break;
                                                }
                                            }
                                            Err(CaptureError::SourceGone) => {
                                                let _ = emit_scr.send(serde_json::json!({
                                                    "event": "rtc-screen-ended",
                                                    "sessionId": sid,
                                                    "reason": "source-gone",
                                                }));
                                                let _ = tx_scr.send(PeerCommand::ScreenEnded);
                                                break;
                                            }
                                            Err(CaptureError::Cancelled) => {
                                                let _ = emit_scr.send(serde_json::json!({
                                                    "event": "rtc-screen-ended",
                                                    "sessionId": sid,
                                                    "reason": "cancelled",
                                                }));
                                                let _ = tx_scr.send(PeerCommand::ScreenEnded);
                                                break;
                                            }
                                            Err(err) => {
                                                let _ = emit_scr.send(serde_json::json!({
                                                    "event": "rtc-screen-ended",
                                                    "sessionId": sid,
                                                    "reason": err.to_string(),
                                                }));
                                                let _ = tx_scr.send(PeerCommand::ScreenEnded);
                                                break;
                                            }
                                        }
                                    }
                                })));
                            }
                            if channel_open {
                                send_channel_packet(
                                    &mut rtc,
                                    channel_id,
                                    &ControlPacket::State {
                                        muted,
                                        held,
                                        camera: camera_enabled,
                                        screen: screen_source.is_some(),
                                    },
                                );
                            }
                            emit_state(
                                &emit,
                                &session_id,
                                ice_state,
                                muted,
                                held,
                                camera_enabled,
                                &screen_source,
                            );
                        }
                        PeerCommand::SetDevices {
                            mic_device: mic,
                            speaker_device: spk,
                            camera_device: cam,
                        } => {
                            if let Some(m) = mic {
                                mic_device = m;
                            }
                            if let Some(s) = spk {
                                speaker_device = s;
                            }
                            if let Some(c) = cam {
                                camera_device = c;
                            }
                            let _ = emit.send(serde_json::json!({
                                "event": "rtc-devices",
                                "sessionId": session_id,
                                "micDevice": mic_device,
                                "speakerDevice": speaker_device,
                                "cameraDevice": camera_device,
                            }));
                        }
                        PeerCommand::SendDtmf { digit, duration_ms, reply } => {
                            let trimmed = digit.trim();
                            let ch = if trimmed.chars().count() == 1 {
                                trimmed.chars().next()
                            } else {
                                None
                            };
                            let valid = ch.and_then(|c| synthesize_dtmf_pcm(c, duration_ms));
                            match (ch, valid) {
                                (Some(c), Some(pcm)) => {
                                    if !params.synthetic_audio {
                                        play_dtmf_tone_linux(pcm, speaker_device.clone());
                                    }
                                    if channel_open {
                                        send_channel_packet(
                                            &mut rtc,
                                            channel_id,
                                            &ControlPacket::Dtmf {
                                                digit: c.to_string(),
                                                duration_ms,
                                            },
                                        );
                                    }
                                    let _ = reply.send(Ok(()));
                                }
                                _ => {
                                    let _ = reply.send(Err("Invalid DTMF digit".to_string()));
                                }
                            }
                        }
                        PeerCommand::SendFrame {
                            kind,
                            data_url,
                            source_name,
                        } => {
                            if channel_open {
                                send_channel_packet(
                                    &mut rtc,
                                    channel_id,
                                    &ControlPacket::Frame {
                                        track: kind,
                                        data_url,
                                        source_name,
                                    },
                                );
                            }
                        }
                        PeerCommand::ScreenEnded => {
                            stop_screen(&mut screen_task, &mut screen_source);
                            if channel_open {
                                send_channel_packet(
                                    &mut rtc,
                                    channel_id,
                                    &ControlPacket::State {
                                        muted,
                                        held,
                                        camera: camera_enabled,
                                        screen: false,
                                    },
                                );
                            }
                            emit_state(
                                &emit,
                                &session_id,
                                ice_state,
                                muted,
                                held,
                                camera_enabled,
                                &screen_source,
                            );
                        }
                        PeerCommand::CameraEnded => {
                            stop_camera(&mut camera_task);
                            camera_enabled = false;
                            if channel_open {
                                send_channel_packet(
                                    &mut rtc,
                                    channel_id,
                                    &ControlPacket::State {
                                        muted,
                                        held,
                                        camera: false,
                                        screen: screen_source.is_some(),
                                    },
                                );
                            }
                            emit_state(
                                &emit,
                                &session_id,
                                ice_state,
                                muted,
                                held,
                                camera_enabled,
                                &screen_source,
                            );
                        }
                        PeerCommand::Close => {
                            break;
                        }
                    }
                }
            }
        }

        stop_screen(&mut screen_task, &mut screen_source);
        stop_camera(&mut camera_task);
        rtc.disconnect();
        let _ = emit.send(serde_json::json!({
            "event": "rtc-closed",
            "sessionId": session_id,
            "reason": "closed",
        }));
    });

    Ok(PeerHandle { cmd_tx, task })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthesizes_valid_dtmf_pcm_and_rejects_invalid_digits() {
        let pcm = synthesize_dtmf_pcm('5', 120).unwrap();
        assert_eq!(pcm.len(), 960 * 2);
        assert!(synthesize_dtmf_pcm('#', 100).is_some());
        assert!(synthesize_dtmf_pcm('*', 100).is_some());
        assert!(synthesize_dtmf_pcm('Z', 100).is_none());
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
