//! Minimal pure-Rust LiveKit RTC signaling client for Rocket.Chat 9.1's embedded
//! `livekit` video-conference provider (`GET /v1/video-conference.callConfig`).
//!
//! Uses a lightweight protobuf wire codec (no `protoc` build dependency) over our
//! enterprise TLS/proxy WebSocket transport, coupled with `media::spawn_peer`.

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message as WsMessage;
use url::Url;

use crate::media::{self, IceServerSpec, PeerCommand, RtcCreateParams};
use crate::screen::DisplaySource;
use crate::tls::{self, SiteTlsConfig, WsOpenParams};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveKitJoinParams {
    pub session_id: String,
    pub server_url: String,
    pub token: String,
    pub room_name: Option<String>,
    #[serde(default = "default_true")]
    pub audio: bool,
    #[serde(default)]
    pub video: bool,
    #[serde(default)]
    pub mic_device: String,
    #[serde(default)]
    pub speaker_device: String,
    #[serde(default)]
    pub camera_device: String,
    #[serde(default)]
    pub tls: SiteTlsConfig,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveKitParticipant {
    pub sid: String,
    pub identity: String,
    pub name: String,
}

pub enum LiveKitCommand {
    SetMute {
        muted: bool,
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
        mic: Option<String>,
        speaker: Option<String>,
        camera: Option<String>,
    },

    Leave,
}

pub struct LiveKitHandle {
    pub cmd_tx: mpsc::UnboundedSender<LiveKitCommand>,
    pub task: tokio::task::JoinHandle<()>,
}

// --- Minimal protobuf wire helpers (varint + length-delimited) ---

fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(((v as u8) & 0x7F) | 0x80);
        v >>= 7;
    }

    out.push(v as u8);
}

fn encode_len_delim(field_num: u32, bytes: &[u8], out: &mut Vec<u8>) {
    encode_varint(((field_num as u64) << 3) | 2, out);
    encode_varint(bytes.len() as u64, out);
    out.extend_from_slice(bytes);
}

fn encode_varint_field(field_num: u32, val: u64, out: &mut Vec<u8>) {
    encode_varint((field_num as u64) << 3, out);
    encode_varint(val, out);
}

fn decode_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut result = 0u64;
    let mut shift = 0u32;

    while *pos < buf.len() && shift < 64 {
        let byte = buf[*pos];

        if shift == 63 && byte > 1 {
            return None;
        }

        *pos += 1;
        result |= ((byte & 0x7F) as u64) << shift;

        if byte & 0x80 == 0 {
            return Some(result);
        }

        shift += 7;
    }

    None
}

fn decode_fields(buf: &[u8]) -> Vec<(u32, u8, Vec<u8>, u64)> {
    let mut fields = Vec::new();
    let mut pos = 0usize;

    while pos < buf.len() {
        let Some(tag) = decode_varint(buf, &mut pos) else {
            break;
        };

        let field_num = (tag >> 3) as u32;

        if field_num == 0 {
            break;
        }

        let wire_type = (tag & 7) as u8;

        match wire_type {
            0 => {
                let Some(v) = decode_varint(buf, &mut pos) else {
                    break;
                };

                fields.push((field_num, 0, Vec::new(), v));
            }

            2 => {
                let Some(len) = decode_varint(buf, &mut pos) else {
                    break;
                };

                let Ok(len) = usize::try_from(len) else {
                    break;
                };

                if pos.saturating_add(len) > buf.len() {
                    break;
                }

                fields.push((field_num, 2, buf[pos..pos + len].to_vec(), 0));
                pos += len;
            }

            1 => {
                if pos + 8 > buf.len() {
                    break;
                }

                pos += 8;
            }

            5 => {
                if pos + 4 > buf.len() {
                    break;
                }

                pos += 4;
            }

            _ => break,
        }
    }

    fields
}

/// SignalRequest { offer(1) | answer(2) | leave(8) | ping(14) }
pub fn encode_signal_sdp(field_num: u32, sdp_type: &str, sdp: &str) -> Vec<u8> {
    let mut inner = Vec::new();
    encode_len_delim(1, sdp_type.as_bytes(), &mut inner);
    encode_len_delim(2, sdp.as_bytes(), &mut inner);
    let mut outer = Vec::new();
    encode_len_delim(field_num, &inner, &mut outer);
    outer
}

pub fn encode_signal_leave() -> Vec<u8> {
    let mut inner = Vec::new();
    encode_varint_field(1, 0, &mut inner); // can_reconnect = false
    let mut outer = Vec::new();
    encode_len_delim(8, &inner, &mut outer);
    outer
}

pub fn encode_signal_ping(ts: u64) -> Vec<u8> {
    let mut outer = Vec::new();
    encode_varint_field(14, ts, &mut outer);
    outer
}

fn parse_sdp_message(bytes: &[u8]) -> Option<(String, String)> {
    let mut kind = String::new();
    let mut sdp = String::new();

    for (num, wire, data, _) in decode_fields(bytes) {
        if wire == 2 {
            if num == 1 {
                kind = String::from_utf8_lossy(&data).into_owned();
            } else if num == 2 {
                sdp = String::from_utf8_lossy(&data).into_owned();
            }
        }
    }

    if sdp.is_empty() {
        None
    } else {
        Some((kind, sdp))
    }
}

fn parse_participant(bytes: &[u8]) -> Option<(LiveKitParticipant, u64)> {
    let mut sid = String::new();
    let mut identity = String::new();
    let mut name = String::new();
    let mut state = 0u64;

    for (num, wire, data, val) in decode_fields(bytes) {
        if wire == 2 {
            match num {
                1 => sid = String::from_utf8_lossy(&data).into_owned(),
                2 => identity = String::from_utf8_lossy(&data).into_owned(),
                9 => name = String::from_utf8_lossy(&data).into_owned(),
                _ => {}
            }
        } else if wire == 0 && num == 3 {
            state = val;
        }
    }

    if sid.is_empty() && identity.is_empty() {
        return None;
    }

    if name.is_empty() {
        name = identity.clone();
    }

    Some((
        LiveKitParticipant {
            sid,
            identity,
            name,
        },
        state,
    ))
}

fn parse_ice_server(bytes: &[u8]) -> Option<IceServerSpec> {
    let mut urls = Vec::new();
    let mut username = None;
    let mut credential = None;

    for (num, wire, data, _) in decode_fields(bytes) {
        if wire == 2 {
            match num {
                1 => {
                    let u = String::from_utf8_lossy(&data).into_owned();
                    if !u.is_empty() {
                        urls.push(u);
                    }
                }
                2 => {
                    let u = String::from_utf8_lossy(&data).into_owned();
                    if !u.is_empty() {
                        username = Some(u);
                    }
                }
                3 => {
                    let c = String::from_utf8_lossy(&data).into_owned();
                    if !c.is_empty() {
                        credential = Some(c);
                    }
                }
                _ => {}
            }
        }
    }

    if urls.is_empty() {
        None
    } else {
        Some(IceServerSpec {
            urls,
            username,
            credential,
        })
    }
}

async fn send_ws_critical(tx: &mpsc::Sender<WsMessage>, msg: WsMessage) {
    let _ = tokio::time::timeout(Duration::from_secs(5), tx.send(msg)).await;
}

pub fn build_livekit_rtc_url(server_url: &str, token: &str) -> Result<String, String> {
    let mut parsed =
        Url::parse(server_url.trim()).map_err(|e| format!("Invalid LiveKit URL: {e}"))?;
    match parsed.scheme() {
        "https" => {
            let _ = parsed.set_scheme("wss");
        }

        "http" => {
            let _ = parsed.set_scheme("ws");
        }

        "wss" | "ws" => {}
        other => return Err(format!("Unsupported LiveKit scheme: {other}")),
    }

    let trimmed = parsed.path().trim_end_matches('/');
    let next_path = if trimmed.ends_with("/rtc") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/rtc")
    };

    parsed.set_path(&next_path);
    parsed
        .query_pairs_mut()
        .clear()
        .append_pair("access_token", token)
        .append_pair("auto_subscribe", "0")
        .append_pair("protocol", "12")
        .append_pair("sdk", "rust")
        .append_pair("version", "0.1.0");
    Ok(parsed.to_string())
}

pub async fn join_livekit(
    params: LiveKitJoinParams,
    emit: mpsc::UnboundedSender<serde_json::Value>,
) -> Result<LiveKitHandle, String> {
    let rtc_url = build_livekit_rtc_url(&params.server_url, &params.token)?;
    let session_id = params.session_id.clone();

    let (ws_emit_tx, mut ws_emit_rx) = mpsc::unbounded_channel::<serde_json::Value>();
    let ws = tls::open_websocket(
        WsOpenParams {
            id: format!("lk-{session_id}"),
            url: rtc_url,
            headers: HashMap::new(),
            tls: params.tls.clone(),
        },
        ws_emit_tx,
    )
    .await?;

    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<LiveKitCommand>();
    let room_name = params.room_name.clone().unwrap_or_default();

    let task = tokio::spawn(async move {
        let mut ping_interval = tokio::time::interval(Duration::from_secs(15));
        let mut participants: HashMap<String, LiveKitParticipant> = HashMap::new();
        let mut peer: Option<media::PeerHandle> = None;
        let mut pending_publisher_offer = false;
        let mut desired_muted = !params.audio;
        let mut desired_video = params.video;
        let mut desired_mic = params.mic_device.clone();
        let mut desired_speaker = params.speaker_device.clone();
        let mut desired_camera = params.camera_device.clone();
        let mut desired_screen: Option<(Option<DisplaySource>, u32)> = None;

        let _ = emit.send(serde_json::json!({
            "event": "livekit-state",
            "sessionId": session_id,
            "state": "connecting",
            "roomName": room_name,
        }));

        loop {
            tokio::select! {
                _ = ping_interval.tick() => {
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_secs();
                    let _ = ws.tx.try_send(WsMessage::Binary(encode_signal_ping(ts).into()));
                }

                ev = ws_emit_rx.recv() => {
                    let Some(ev) = ev else { break };

                    if ev["event"] == "ws-close" {
                        let _ = emit.send(serde_json::json!({
                            "event": "livekit-state",
                            "sessionId": session_id,
                            "state": "disconnected",
                            "reason": ev["reason"].as_str().unwrap_or(""),
                        }));
                        break;
                    }

                    if let Some(b64) = ev["base64"].as_str() {
                        use base64::Engine as _;

                        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                            let mut server_left = false;

                            for (field_num, wire, data, _) in decode_fields(&bytes) {
                                if wire != 2 {
                                    continue;
                                }

                                match field_num {
                                    1 => {
                                        // JoinResponse: extract other_participants (field 3) and ice_servers (field 5)
                                        let mut ice_servers = Vec::new();

                                        for (jf, jw, jdata, _) in decode_fields(&data) {
                                            if jw == 2 && jf == 3 {
                                                if let Some((p, state)) = parse_participant(&jdata) {
                                                    if state != 3 {
                                                        participants.insert(p.sid.clone(), p);
                                                    }
                                                }
                                            } else if jw == 2 && jf == 5 {
                                                if let Some(ice) = parse_ice_server(&jdata) {
                                                    ice_servers.push(ice);
                                                }
                                            }
                                        }

                                        let _ = emit.send(serde_json::json!({
                                            "event": "livekit-state",
                                            "sessionId": session_id,
                                            "state": "connected",
                                            "roomName": room_name,
                                            "participants": participants.values().cloned().collect::<Vec<_>>(),
                                        }));

                                        if peer.is_none() {
                                            match media::spawn_peer(
                                                RtcCreateParams {
                                                    session_id: session_id.clone(),
                                                    audio: true,
                                                    video: desired_video,
                                                    screen: false,
                                                    ice_servers,
                                                    mic_device: desired_mic.clone(),
                                                    speaker_device: desired_speaker.clone(),
                                                    camera_device: desired_camera.clone(),
                                                    synthetic_audio: false,
                                                },
                                                emit.clone(),
                                            )
                                            .await
                                            {
                                                Ok(p) => {
                                                    if desired_muted {
                                                        let _ = p.cmd_tx.send(PeerCommand::SetMute {
                                                            muted: true,
                                                            held: None,
                                                        });
                                                    }

                                                    if let Some((src, fps)) = desired_screen.take() {
                                                        let _ = p.cmd_tx.send(PeerCommand::SetScreen {
                                                            source: src,
                                                            fps,
                                                        });
                                                    }

                                                    peer = Some(p);
                                                }
                                                Err(err) => {
                                                    let _ = emit.send(serde_json::json!({
                                                        "event": "livekit-state",
                                                        "sessionId": session_id,
                                                        "state": "disconnected",
                                                        "reason": err,
                                                    }));
                                                    server_left = true;
                                                    break;
                                                }
                                            }
                                        }

                                        // Publish our str0m offer to LiveKit
                                        if let Some(ref p) = peer {
                                            let (otx, orx) = oneshot::channel();
                                            let _ = p.cmd_tx.send(PeerCommand::CreateOffer {
                                                audio: true,
                                                video: desired_video,
                                                screen: false,
                                                reply: otx,
                                            });

                                            if let Ok(Ok(offer)) = orx.await {
                                                pending_publisher_offer = true;
                                                let frame = encode_signal_sdp(1, "offer", &offer.sdp);
                                                send_ws_critical(&ws.tx, WsMessage::Binary(frame.into())).await;
                                            }
                                        }
                                    }

                                    2 => {
                                        // Answer from LiveKit SFU
                                        if let (Some(p), Some((_, sdp))) =
                                            (peer.as_ref(), parse_sdp_message(&data))
                                        {
                                            let (rtx, rrx) = oneshot::channel();
                                            let _ = p.cmd_tx.send(PeerCommand::AcceptAnswer { sdp, reply: rtx });
                                            if matches!(rrx.await, Ok(Ok(()))) {
                                                pending_publisher_offer = false;
                                            }
                                        }
                                    }

                                    3 => {
                                        // Offer from LiveKit SFU; avoid colliding with an uncommitted publisher offer.
                                        if !pending_publisher_offer {
                                            if let (Some(p), Some((_, sdp))) =
                                                (peer.as_ref(), parse_sdp_message(&data))
                                            {
                                                let (atx, arx) = oneshot::channel();
                                                let _ = p.cmd_tx.send(PeerCommand::AcceptOffer { sdp, reply: atx });

                                                if let Ok(Ok(answer)) = arx.await {
                                                    let frame = encode_signal_sdp(2, "answer", &answer.sdp);
                                                    send_ws_critical(&ws.tx, WsMessage::Binary(frame.into())).await;
                                                }
                                            }
                                        }
                                    }

                                    4 => {
                                        // TrickleResponse { candidate_init(1) JSON, target(2) enum: 0=PUBLISHER, 1=SUBSCRIBER }
                                        let mut target: u64 = 0;
                                        let mut cand_json: Option<Vec<u8>> = None;

                                        for (tf, tw, tdata, tval) in decode_fields(&data) {
                                            if tw == 2 && tf == 1 {
                                                cand_json = Some(tdata);
                                            } else if tw == 0 && tf == 2 {
                                                target = tval;
                                            }
                                        }

                                        if target == 0 {
                                            if let (Some(p), Some(tdata)) = (peer.as_ref(), cand_json) {
                                                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&tdata) {
                                                    if let Some(cand) = v["candidate"].as_str() {
                                                        let (ctx, _) = oneshot::channel();
                                                        let _ = p.cmd_tx.send(PeerCommand::AddCandidate {
                                                            candidate: cand.to_string(),
                                                            reply: ctx,
                                                        });
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    5 => {
                                        // ParticipantUpdate { participants(1) }, state 3 = DISCONNECTED
                                        for (pf, pw, pdata, _) in decode_fields(&data) {
                                            if pw == 2 && pf == 1 {
                                                if let Some((p, state)) = parse_participant(&pdata) {
                                                    if state == 3 {
                                                        participants.remove(&p.sid);
                                                    } else {
                                                        participants.insert(p.sid.clone(), p);
                                                    }
                                                }
                                            }
                                        }

                                        let _ = emit.send(serde_json::json!({
                                            "event": "livekit-participants",
                                            "sessionId": session_id,
                                            "participants": participants.values().cloned().collect::<Vec<_>>(),
                                        }));
                                    }

                                    8 => {
                                        // LeaveRequest from server
                                        let _ = emit.send(serde_json::json!({
                                            "event": "livekit-state",
                                            "sessionId": session_id,
                                            "state": "ended",
                                        }));
                                        server_left = true;
                                        break;
                                    }

                                    _ => {}
                                }
                            }

                            if server_left {
                                break;
                            }
                        }
                    }
                }

                cmd = cmd_rx.recv() => {
                    let Some(cmd) = cmd else { break };

                    match cmd {
                        LiveKitCommand::SetMute { muted } => {
                            desired_muted = muted;
                            if let Some(ref p) = peer {
                                let _ = p.cmd_tx.send(PeerCommand::SetMute { muted, held: None });
                            }
                        }

                        LiveKitCommand::SetCamera { enabled, device } => {
                            desired_video = enabled;
                            if let Some(ref d) = device {
                                desired_camera = d.clone();
                            }

                            if let Some(ref p) = peer {
                                let _ = p.cmd_tx.send(PeerCommand::SetCamera { enabled, device });
                            }
                        }

                        LiveKitCommand::SetScreen { source, fps } => {
                            if let Some(ref p) = peer {
                                let _ = p.cmd_tx.send(PeerCommand::SetScreen { source, fps });
                            } else {
                                desired_screen = Some((source, fps));
                            }
                        }

                        LiveKitCommand::SetDevices { mic, speaker, camera } => {
                            if let Some(ref m) = mic {
                                desired_mic = m.clone();
                            }

                            if let Some(ref s) = speaker {
                                desired_speaker = s.clone();
                            }

                            if let Some(ref c) = camera {
                                desired_camera = c.clone();
                            }

                            if let Some(ref p) = peer {
                                let _ = p.cmd_tx.send(PeerCommand::SetDevices {
                                    mic_device: mic,
                                    speaker_device: speaker,
                                    camera_device: camera,
                                });
                            }
                        }

                        LiveKitCommand::Leave => {
                            send_ws_critical(&ws.tx, WsMessage::Binary(encode_signal_leave().into())).await;
                            let _ = ws.tx.try_send(WsMessage::Close(None));
                            break;
                        }
                    }
                }
            }
        }

        let tls::WsHandle {
            tx: ws_tx,
            task: mut ws_task,
        } = ws;
        let _ = ws_tx.try_send(WsMessage::Close(None));
        drop(ws_tx);

        if tokio::time::timeout(Duration::from_millis(500), &mut ws_task)
            .await
            .is_err()
        {
            ws_task.abort();
        }

        if let Some(media::PeerHandle {
            cmd_tx: peer_tx,
            task: mut peer_task,
        }) = peer
        {
            let _ = peer_tx.send(PeerCommand::Close);
            drop(peer_tx);

            if tokio::time::timeout(Duration::from_millis(800), &mut peer_task)
                .await
                .is_err()
            {
                peer_task.abort();
            }
        }
    });

    Ok(LiveKitHandle { cmd_tx, task })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_livekit_rtc_url_and_roundtrips_signal_protobuf() {
        let url = build_livekit_rtc_url("https://lk.example.com/livekit/", "jwt-123").unwrap();
        assert!(url.starts_with("wss://lk.example.com/livekit/rtc?"));
        assert!(url.contains("access_token=jwt-123"));

        let bytes = encode_signal_sdp(1, "offer", "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n");
        let fields = decode_fields(&bytes);
        assert_eq!(fields.len(), 1);
        assert_eq!(fields[0].0, 1);
        let (kind, sdp) = parse_sdp_message(&fields[0].2).unwrap();
        assert_eq!(kind, "offer");
        assert!(sdp.starts_with("v=0"));
    }
}
