use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::channel::ChannelId;
use str0m::media::{Direction, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

use crate::screen::{self, CaptureError, DisplaySource};

#[cfg(target_os = "linux")]
use super::stun_dtmf::valid_camera_node;
use super::stun_dtmf::{
    discover_local_ipv4, ice_state_label, play_dtmf_tone_linux, send_channel_packet,
    stun_reflexive_addr, synthesize_dtmf_pcm,
};

use super::{
    AbortOnDrop, ControlPacket, IceServerSpec, PeerCommand, PeerHandle, RtcCreateParams, SdpResult,
    StreamTag,
};

async fn gather_local_candidates(
    rtc: &mut Rtc,
    socket: &UdpSocket,
    local_dest: SocketAddr,
    ice_servers: &[IceServerSpec],
) -> SocketAddr {
    let lan_dest =
        discover_local_ipv4().map(|ip| SocketAddr::new(IpAddr::V4(ip), local_dest.port()));

    if let Some(lan_addr) = lan_dest {
        if let Ok(c) = Candidate::host(lan_addr, "udp") {
            rtc.add_local_candidate(c);
        }
    }

    let srflx_base = lan_dest.unwrap_or(local_dest);

    'ice: for ice in ice_servers {
        for url in &ice.urls {
            if let Some(srflx) = stun_reflexive_addr(socket, url).await {
                if let Ok(c) = Candidate::server_reflexive(srflx, srflx_base, "udp") {
                    rtc.add_local_candidate(c);
                    break 'ice;
                }
            }
        }
    }

    srflx_base
}

fn start_camera_task(
    session_id: String,
    device: String,
    emit: mpsc::UnboundedSender<serde_json::Value>,
    internal_tx: mpsc::UnboundedSender<PeerCommand>,
    channel_open: Arc<AtomicBool>,
) -> Option<AbortOnDrop> {
    #[cfg(target_os = "linux")]
    {
        Some(AbortOnDrop(tokio::spawn(async move {
            use tokio::io::AsyncReadExt;

            let Some(node) = valid_camera_node(&device) else {
                let _ = internal_tx.send(PeerCommand::CameraEnded);
                return;
            };

            let mut cmd = tokio::process::Command::new("/usr/bin/ffmpeg");
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "v4l2",
                "-i",
                &node,
                "-vf",
                "fps=2,scale=480:-2",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "pipe:1",
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);

            if let Ok(mut child) = cmd.spawn() {
                if let Some(mut stdout) = child.stdout.take() {
                    let mut buf = Vec::with_capacity(65_536);
                    let mut chunk = [0u8; 16_384];
                    let mut scan_pos = 0usize;

                    'cam: loop {
                        let n = match tokio::time::timeout(
                            Duration::from_secs(6),
                            stdout.read(&mut chunk),
                        )
                        .await
                        {
                            Ok(Ok(n)) if n > 0 => n,
                            _ => break,
                        };

                        buf.extend_from_slice(&chunk[..n]);

                        if buf.len() > 2 * 1024 * 1024 {
                            buf.clear();
                            scan_pos = 0;
                            continue;
                        }

                        loop {
                            if buf.len() < 4 {
                                break;
                            }

                            if !(buf[0] == 0xFF && buf[1] == 0xD8) {
                                if let Some(soi) = buf.windows(2).position(|w| w == [0xFF, 0xD8]) {
                                    buf.drain(..soi);
                                    scan_pos = 2;
                                } else {
                                    let keep = usize::from(buf.last() == Some(&0xFF));
                                    buf.drain(..buf.len() - keep);
                                    scan_pos = 0;
                                    break;
                                }
                            }

                            let start = scan_pos.max(2).min(buf.len());
                            if let Some(eoi_rel) =
                                buf[start..].windows(2).position(|w| w == [0xFF, 0xD9])
                            {
                                let end = start + eoi_rel + 2;
                                let framed = screen::encode_raw_jpeg_fast(
                                    &buf[..end],
                                    Some("Camera".to_string()),
                                );
                                buf.drain(..end);
                                scan_pos = 2;

                                if let Ok(frame) = framed {
                                    let data_url = frame.data_url;
                                    let send_remote = channel_open.load(Ordering::Relaxed);
                                    let _ = emit.send(serde_json::json!({
                                        "event": "rtc-local-frame",
                                        "sessionId": session_id,
                                        "kind": "video",
                                        "dataUrl": &data_url,
                                    }));

                                    if send_remote
                                        && internal_tx
                                            .send(PeerCommand::SendFrame {
                                                kind: "video".into(),
                                                data_url,
                                                source_name: Some("Camera".into()),
                                            })
                                            .is_err()
                                    {
                                        break 'cam;
                                    }
                                }
                            } else {
                                scan_pos = buf.len().saturating_sub(1).max(2);
                                break;
                            }
                        }
                    }
                }

                let _ = child.kill().await;
                let _ = child.wait().await;
            }

            let _ = internal_tx.send(PeerCommand::CameraEnded);
        })))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (session_id, device, emit, internal_tx, channel_open);
        None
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

    let ice_servers = params.ice_servers.clone();
    let mut srflx_base = gather_local_candidates(&mut rtc, &socket, local_dest, &ice_servers).await;

    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<PeerCommand>();
    let session_id = params.session_id.clone();

    let task = tokio::spawn(async move {
        let mut pending_offer: Option<SdpPendingOffer> = None;
        let mut audio_mid: Option<Mid> = None;
        let mut video_mid: Option<Mid> = None;
        let mut channel_id: Option<ChannelId> = None;
        let mut channel_open = false;
        let channel_open_flag = Arc::new(AtomicBool::new(false));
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
        let mut rx_media_packets: u64 = 0;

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
                            channel_open_flag.store(true, Ordering::Relaxed);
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
                                channel_open_flag.store(false, Ordering::Relaxed);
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
                                rx_media_packets = rx_media_packets.wrapping_add(1);
                                let _ = rx_media_packets;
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

                _ = audio_tick.tick(), if matches!(ice_state, IceConnectionState::Connected | IceConnectionState::Completed) && !muted && !held && audio_mid.is_some() => {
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
                            srflx_base = gather_local_candidates(
                                &mut rtc,
                                &socket,
                                local_dest,
                                &ice_servers,
                            )
                            .await;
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

                            stop_camera(&mut camera_task);

                            if enabled {
                                camera_task = start_camera_task(
                                    session_id.clone(),
                                    camera_device.clone(),
                                    emit.clone(),
                                    internal_tx.clone(),
                                    channel_open_flag.clone(),
                                );

                                if camera_task.is_some() {
                                    camera_enabled = true;
                                } else {
                                    camera_enabled = false;
                                    let _ = emit.send(serde_json::json!({
                                        "event": "rtc-camera-ended",
                                        "sessionId": session_id,
                                    }));
                                }
                            } else {
                                camera_enabled = false;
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

                            if source.is_none() {
                                screen::clear_wayland_restore_token();
                            }

                            if let Some(src) = source {
                                screen_source = Some(src.clone());
                                let sid = session_id.clone();
                                let emit_scr = emit.clone();
                                let tx_scr = internal_tx.clone();
                                let ch_open_scr = channel_open_flag.clone();
                                let interval_ms = (1000 / fps.clamp(1, 10) as u64).max(100);
                                screen_task = Some(AbortOnDrop(tokio::spawn(async move {
                                    if src.id == "portal-stream" {
                                        let res = screen::stream_wayland_portal(960, 72, fps, |frame| {
                                            let label = frame
                                                .source_name
                                                .clone()
                                                .unwrap_or_else(|| src.name.clone());
                                            let data_url = frame.data_url;
                                            let send_remote = ch_open_scr.load(Ordering::Relaxed);
                                            let _ = emit_scr.send(serde_json::json!({
                                                "event": "rtc-local-frame",
                                                "sessionId": sid,
                                                "kind": "screen",
                                                "dataUrl": &data_url,
                                                "sourceId": src.id,
                                                "sourceName": &label,
                                            }));

                                            if send_remote {
                                                tx_scr
                                                    .send(PeerCommand::SendFrame {
                                                        kind: "screen".into(),
                                                        data_url,
                                                        source_name: Some(label),
                                                    })
                                                    .is_ok()
                                            } else {
                                                !tx_scr.is_closed()
                                            }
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
                                                let data_url = frame.data_url;
                                                let send_remote =
                                                    ch_open_scr.load(Ordering::Relaxed);
                                                let _ = emit_scr.send(serde_json::json!({
                                                    "event": "rtc-local-frame",
                                                    "sessionId": sid,
                                                    "kind": "screen",
                                                    "dataUrl": &data_url,
                                                    "sourceId": src.id,
                                                    "sourceName": &src.name,
                                                }));

                                                if send_remote {
                                                    if tx_scr
                                                        .send(PeerCommand::SendFrame {
                                                            kind: "screen".into(),
                                                            data_url,
                                                            source_name: Some(src.name.clone()),
                                                        })
                                                        .is_err()
                                                    {
                                                        break;
                                                    }
                                                } else if tx_scr.is_closed() {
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

                            let mut camera_changed = false;

                            if let Some(c) = cam {
                                if c != camera_device {
                                    camera_device = c;
                                    camera_changed = true;
                                }
                            }

                            if camera_changed && camera_enabled {
                                stop_camera(&mut camera_task);
                                camera_task = start_camera_task(
                                    session_id.clone(),
                                    camera_device.clone(),
                                    emit.clone(),
                                    internal_tx.clone(),
                                    channel_open_flag.clone(),
                                );

                                if camera_task.is_none() {
                                    camera_enabled = false;
                                }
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

                            let _ = emit.send(serde_json::json!({
                                "event": "rtc-camera-ended",
                                "sessionId": session_id,
                            }));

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
