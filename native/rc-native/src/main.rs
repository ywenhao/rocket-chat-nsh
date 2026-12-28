mod livekit;

#[cfg(test)]
mod lifecycle_tests;

mod media;

mod screen;

mod tls;

use std::collections::HashMap;
use std::io::{BufWriter, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::join_all;
use serde::Deserialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{mpsc, oneshot};
use tokio::task::{AbortHandle, JoinSet};
use tokio_tungstenite::tungstenite::Message as WsMessage;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX_RPC_LINE_BYTES: usize = 64 * 1024 * 1024;
const GRACEFUL_CLOSE_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcRequest {
    id: Option<String>,
    cmd: String,
    #[serde(default)]
    params: serde_json::Value,
}

include!(concat!(env!("OUT_DIR"), "/commands.rs"));

#[derive(Debug, Clone, Copy)]
enum Command {
    Reply(Reply),
    Start(Start),
    Close(Close),
    Control(Control),
}

// The reader owns every asynchronous request, even a write waiting for socket
// capacity or a request without an ID. Aborting a job does not finish it yet.
#[derive(Default)]
struct Requests {
    tasks: JoinSet<Option<String>>,
    by_id: HashMap<String, AbortHandle>,
}

impl Requests {
    fn spawn(&mut self, id: Option<String>, work: impl Future<Output = ()> + Send + 'static) {
        let key = id.clone();
        let task = self.tasks.spawn(async move {
            work.await;
            key
        });
        if let Some(id) = id {
            self.by_id.insert(id, task);
        }
    }

    fn cancel(&mut self, id: &str) {
        if let Some(handle) = self.by_id.remove(id) {
            handle.abort();
        }
    }

    fn reap(&mut self) {
        while let Some(result) = self.tasks.try_join_next_with_id() {
            match result {
                Ok((task_id, Some(id))) => {
                    // A client may reuse an ID before the previous task is reaped.
                    if self.by_id.get(&id).is_some_and(|task| task.id() == task_id) {
                        self.by_id.remove(&id);
                    }
                }
                Ok((_, None)) => {}
                Err(error) => self.by_id.retain(|_, task| task.id() != error.id()),
            }
        }
    }
}

#[derive(Default)]
struct DaemonState {
    websockets: Mutex<HashMap<String, tls::WsHandle>>,
    peers: Mutex<HashMap<String, media::PeerHandle>>,
    livekits: Mutex<HashMap<String, livekit::LiveKitHandle>>,
}

async fn close_ws_gracefully(ws: tls::WsHandle) {
    let tls::WsHandle { tx, mut task } = ws;
    let _ = tx.try_send(WsMessage::Close(None));
    drop(tx);

    if tokio::time::timeout(GRACEFUL_CLOSE_TIMEOUT, &mut task)
        .await
        .is_err()
    {
        task.abort();
    }
}

async fn close_peer_gracefully(peer: media::PeerHandle) {
    let media::PeerHandle { cmd_tx, mut task } = peer;
    let _ = cmd_tx.send(media::PeerCommand::Close);
    drop(cmd_tx);

    if tokio::time::timeout(GRACEFUL_CLOSE_TIMEOUT, &mut task)
        .await
        .is_err()
    {
        task.abort();
    }
}

async fn close_livekit_gracefully(lk: livekit::LiveKitHandle) {
    let livekit::LiveKitHandle { cmd_tx, mut task } = lk;
    let _ = cmd_tx.send(livekit::LiveKitCommand::Leave);
    drop(cmd_tx);

    if tokio::time::timeout(GRACEFUL_CLOSE_TIMEOUT, &mut task)
        .await
        .is_err()
    {
        task.abort();
    }
}

impl DaemonState {
    async fn shutdown_all(&self) {
        let Self {
            websockets,
            peers,
            livekits,
        } = self;
        let ws_list: Vec<_> = websockets
            .lock()
            .map(|mut g| g.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        let peer_list: Vec<_> = peers
            .lock()
            .map(|mut g| g.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        let lk_list: Vec<_> = livekits
            .lock()
            .map(|mut g| g.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();

        let ws_futs = join_all(ws_list.into_iter().map(close_ws_gracefully));
        let peer_futs = join_all(peer_list.into_iter().map(close_peer_gracefully));
        let lk_futs = join_all(lk_list.into_iter().map(close_livekit_gracefully));
        tokio::join!(ws_futs, peer_futs, lk_futs);
    }

    fn is_idle(&self, requests: &mut Requests) -> bool {
        requests.reap();
        // The reader cannot accept a new request while this synchronous check runs.
        requests.tasks.is_empty() && self.prune_finished()
    }

    // New resource tables and session kinds must both participate in the idle check.
    fn prune_finished(&self) -> bool {
        let Self {
            websockets,
            peers,
            livekits,
        } = self;
        let mut idle = true;
        for start in Start::ALL {
            idle &= match start {
                Start::WsOpen => prune(websockets, |ws| ws.task.is_finished()),
                Start::RtcCreate => prune(peers, |peer| peer.task.is_finished()),
                Start::LivekitJoin => prune(livekits, |room| room.task.is_finished()),
            };
        }
        idle
    }
}

fn prune<T>(table: &Mutex<HashMap<String, T>>, finished: impl Fn(&T) -> bool) -> bool {
    let Ok(mut entries) = table.lock() else {
        return false;
    };
    entries.retain(|_, item| !finished(item));
    entries.is_empty()
}

fn frame_to_value(frame: screen::CapturedFrame) -> serde_json::Value {
    let mut map = serde_json::Map::with_capacity(5);
    map.insert(
        "dataUrl".to_string(),
        serde_json::Value::String(frame.data_url),
    );
    map.insert("width".to_string(), serde_json::Value::from(frame.width));
    map.insert("height".to_string(), serde_json::Value::from(frame.height));
    map.insert(
        "jpegBytes".to_string(),
        serde_json::Value::from(frame.jpeg_bytes),
    );
    map.insert(
        "sourceName".to_string(),
        match frame.source_name {
            Some(s) => serde_json::Value::String(s),
            None => serde_json::Value::Null,
        },
    );
    serde_json::Value::Object(map)
}

fn raw_headers_to_value(raw_headers: Vec<(String, String)>) -> serde_json::Value {
    serde_json::Value::Array(
        raw_headers
            .into_iter()
            .map(|(k, v)| {
                serde_json::Value::Array(vec![
                    serde_json::Value::String(k),
                    serde_json::Value::String(v),
                ])
            })
            .collect(),
    )
}

fn http_response_to_value(resp: tls::HttpResponsePayload) -> serde_json::Value {
    let mut hdrs = serde_json::Map::with_capacity(resp.headers.len());
    for (k, v) in resp.headers {
        hdrs.insert(k, serde_json::Value::String(v));
    }

    let mut map = serde_json::Map::with_capacity(6);
    map.insert("status".to_string(), serde_json::Value::from(resp.status));
    map.insert("headers".to_string(), serde_json::Value::Object(hdrs));
    map.insert(
        "rawHeaders".to_string(),
        raw_headers_to_value(resp.raw_headers),
    );
    map.insert("body".to_string(), serde_json::Value::String(resp.body));
    map.insert(
        "bodyBase64".to_string(),
        serde_json::Value::Bool(resp.body_base64),
    );
    map.insert(
        "peerFingerprint".to_string(),
        match resp.peer_fingerprint {
            Some(fp) => serde_json::Value::String(fp),
            None => serde_json::Value::Null,
        },
    );
    serde_json::Value::Object(map)
}

fn http_download_to_value(resp: tls::HttpDownloadPayload) -> serde_json::Value {
    let mut hdrs = serde_json::Map::with_capacity(resp.headers.len());
    for (k, v) in resp.headers {
        hdrs.insert(k, serde_json::Value::String(v));
    }

    let mut map = serde_json::Map::with_capacity(5);
    map.insert("status".to_string(), serde_json::Value::from(resp.status));
    map.insert("headers".to_string(), serde_json::Value::Object(hdrs));
    map.insert(
        "rawHeaders".to_string(),
        raw_headers_to_value(resp.raw_headers),
    );
    map.insert(
        "bytesWritten".to_string(),
        serde_json::Value::from(resp.bytes_written),
    );
    map.insert(
        "peerFingerprint".to_string(),
        match resp.peer_fingerprint {
            Some(fp) => serde_json::Value::String(fp),
            None => serde_json::Value::Null,
        },
    );
    serde_json::Value::Object(map)
}

fn ok_response(id: Option<String>, result: serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "id": id,
        "ok": true,
        "result": result,
    })
}

fn err_response(id: Option<String>, error: impl Into<String>) -> serde_json::Value {
    serde_json::json!({
        "id": id,
        "ok": false,
        "error": error.into(),
    })
}

fn parse_optional_source(
    params: &serde_json::Value,
) -> Result<Option<screen::DisplaySource>, String> {
    match params.get("source") {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(v) => serde_json::from_value(v.clone())
            .map(Some)
            .map_err(|e| format!("Invalid display source: {e}")),
    }
}

fn parse_optional_tls(params: &serde_json::Value) -> Result<tls::SiteTlsConfig, String> {
    match params.get("tls") {
        None | Some(serde_json::Value::Null) => Ok(tls::SiteTlsConfig::default()),
        Some(v) => {
            serde_json::from_value(v.clone()).map_err(|e| format!("Invalid tls config: {e}"))
        }
    }
}

async fn handle_command(
    command: Command,
    req: RpcRequest,
    state: Arc<DaemonState>,
    out_tx: mpsc::UnboundedSender<serde_json::Value>,
) {
    let id = req.id.clone();

    match command {
        Command::Reply(Reply::Ping) => {
            state.prune_finished();
            let _ = out_tx.send(ok_response(
                id,
                serde_json::json!({ "version": VERSION, "platform": std::env::consts::OS }),
            ));
        }

        Command::Reply(Reply::ScreenList) => {
            let kind = req.params["kind"].as_str().unwrap_or("screen").to_string();
            let res = tokio::task::spawn_blocking(move || screen::list_sources(&kind)).await;

            match res {
                Ok(Ok(items)) => {
                    let _ = out_tx.send(ok_response(
                        id,
                        serde_json::to_value(items).unwrap_or_default(),
                    ));
                }

                Ok(Err(e)) => {
                    let _ = out_tx.send(err_response(id, e.to_string()));
                }

                Err(e) => {
                    let _ = out_tx.send(err_response(id, e.to_string()));
                }
            }
        }

        Command::Reply(Reply::ScreenFrame) => {
            let source = match parse_optional_source(&req.params) {
                Ok(s) => s,

                Err(e) => {
                    let _ = out_tx.send(err_response(id, e));
                    return;
                }
            };

            let max_width = req.params["maxWidth"].as_u64().unwrap_or(480) as u32;
            let quality = req.params["quality"].as_u64().unwrap_or(78) as u8;

            match screen::capture_frame(source.as_ref(), max_width, quality).await {
                Ok(frame) => {
                    let _ = out_tx.send(ok_response(id, frame_to_value(frame)));
                }

                Err(screen::CaptureError::Cancelled) => {
                    let _ = out_tx.send(ok_response(id, serde_json::json!({ "cancelled": true })));
                }

                Err(e) => {
                    let _ = out_tx.send(err_response(id, e.to_string()));
                }
            }
        }

        Command::Reply(Reply::TlsInspect) => {
            let url = req.params["url"].as_str().unwrap_or("").to_string();
            let tls_cfg = match parse_optional_tls(&req.params) {
                Ok(cfg) => cfg,

                Err(e) => {
                    let _ = out_tx.send(err_response(id, e));
                    return;
                }
            };

            match tls::inspect_certificate(&url, &tls_cfg).await {
                Ok(info) => {
                    let _ = out_tx.send(ok_response(
                        id,
                        serde_json::to_value(info).unwrap_or_default(),
                    ));
                }

                Err(e) => {
                    let _ = out_tx.send(err_response(id, e));
                }
            }
        }

        Command::Reply(Reply::HttpRequest) => {
            match serde_json::from_value::<tls::HttpRequestParams>(req.params) {
                Ok(params) => match tls::http_request(params).await {
                    Ok(resp) => {
                        let _ = out_tx.send(ok_response(id, http_response_to_value(resp)));
                    }

                    Err(e) => {
                        let _ = out_tx.send(err_response(id, e));
                    }
                },

                Err(e) => {
                    let _ = out_tx.send(err_response(
                        id,
                        format!("Invalid http-request params: {e}"),
                    ));
                }
            }
        }

        Command::Reply(Reply::HttpDownload) => {
            match serde_json::from_value::<tls::HttpDownloadParams>(req.params) {
                Ok(params) => match tls::http_download(params, out_tx.clone()).await {
                    Ok(resp) => {
                        let _ = out_tx.send(ok_response(id, http_download_to_value(resp)));
                    }

                    Err(e) => {
                        let _ = out_tx.send(err_response(id, e));
                    }
                },

                Err(e) => {
                    let _ = out_tx.send(err_response(
                        id,
                        format!("Invalid http-download params: {e}"),
                    ));
                }
            }
        }

        Command::Start(Start::WsOpen) => {
            match serde_json::from_value::<tls::WsOpenParams>(req.params) {
                Ok(params) => {
                    let ws_id = params.id.clone();

                    match tls::open_websocket(params, out_tx.clone()).await {
                        Ok(handle) => {
                            let old = state
                                .websockets
                                .lock()
                                .ok()
                                .and_then(|mut g| g.insert(ws_id, handle));

                            if let Some(old) = old {
                                close_ws_gracefully(old).await;
                            }

                            let _ =
                                out_tx.send(ok_response(id, serde_json::json!({ "opened": true })));
                        }

                        Err(e) => {
                            let _ = out_tx.send(err_response(id, e));
                        }
                    }
                }

                Err(e) => {
                    let _ = out_tx.send(err_response(id, format!("Invalid ws-open params: {e}")));
                }
            }
        }

        Command::Close(Close::WsClose) => {
            let ws_id = req.params["id"].as_str().unwrap_or("");
            let old = state
                .websockets
                .lock()
                .ok()
                .and_then(|mut g| g.remove(ws_id));

            if let Some(ws) = old {
                close_ws_gracefully(ws).await;
            }

            let _ = out_tx.send(ok_response(id, serde_json::json!({ "closed": true })));
        }

        Command::Start(Start::RtcCreate) => {
            match serde_json::from_value::<media::RtcCreateParams>(req.params) {
                Ok(params) => {
                    let sid = params.session_id.clone();

                    match media::spawn_peer(params, out_tx.clone()).await {
                        Ok(handle) => {
                            let old = state
                                .peers
                                .lock()
                                .ok()
                                .and_then(|mut g| g.insert(sid, handle));

                            if let Some(old) = old {
                                close_peer_gracefully(old).await;
                            }

                            let _ = out_tx
                                .send(ok_response(id, serde_json::json!({ "created": true })));
                        }

                        Err(e) => {
                            let _ = out_tx.send(err_response(id, e));
                        }
                    }
                }

                Err(e) => {
                    let _ =
                        out_tx.send(err_response(id, format!("Invalid rtc-create params: {e}")));
                }
            }
        }

        Command::Reply(Reply::RtcCreateOffer) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("").to_string();
            let audio = req.params["audio"].as_bool().unwrap_or(true);
            let video = req.params["video"].as_bool().unwrap_or(false);
            let screen = req.params["screen"].as_bool().unwrap_or(false);
            let tx = state
                .peers
                .lock()
                .ok()
                .and_then(|g| g.get(&sid).map(|p| p.cmd_tx.clone()));

            match tx {
                Some(cmd_tx) => {
                    let (rtx, rrx) = oneshot::channel();
                    let _ = cmd_tx.send(media::PeerCommand::CreateOffer {
                        audio,
                        video,
                        screen,
                        reply: rtx,
                    });

                    match rrx.await {
                        Ok(Ok(res)) => {
                            let _ = out_tx.send(ok_response(
                                id,
                                serde_json::to_value(res).unwrap_or_default(),
                            ));
                        }

                        Ok(Err(e)) => {
                            let _ = out_tx.send(err_response(id, e));
                        }

                        Err(_) => {
                            let _ = out_tx.send(err_response(id, "RTC session closed"));
                        }
                    }
                }

                None => {
                    let _ = out_tx.send(err_response(id, "Unknown RTC session"));
                }
            }
        }

        Command::Reply(Reply::RtcAcceptOffer) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("").to_string();
            let sdp = req.params["sdp"].as_str().unwrap_or("").to_string();
            let tx = state
                .peers
                .lock()
                .ok()
                .and_then(|g| g.get(&sid).map(|p| p.cmd_tx.clone()));

            match tx {
                Some(cmd_tx) => {
                    let (rtx, rrx) = oneshot::channel();
                    let _ = cmd_tx.send(media::PeerCommand::AcceptOffer { sdp, reply: rtx });

                    match rrx.await {
                        Ok(Ok(res)) => {
                            let _ = out_tx.send(ok_response(
                                id,
                                serde_json::to_value(res).unwrap_or_default(),
                            ));
                        }

                        Ok(Err(e)) => {
                            let _ = out_tx.send(err_response(id, e));
                        }

                        Err(_) => {
                            let _ = out_tx.send(err_response(id, "RTC session closed"));
                        }
                    }
                }

                None => {
                    let _ = out_tx.send(err_response(id, "Unknown RTC session"));
                }
            }
        }

        Command::Reply(Reply::RtcAcceptAnswer) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("").to_string();
            let sdp = req.params["sdp"].as_str().unwrap_or("").to_string();
            let tx = state
                .peers
                .lock()
                .ok()
                .and_then(|g| g.get(&sid).map(|p| p.cmd_tx.clone()));

            match tx {
                Some(cmd_tx) => {
                    let (rtx, rrx) = oneshot::channel();
                    let _ = cmd_tx.send(media::PeerCommand::AcceptAnswer { sdp, reply: rtx });

                    match rrx.await {
                        Ok(Ok(())) => {
                            let _ = out_tx.send(ok_response(id, serde_json::json!({ "ok": true })));
                        }

                        Ok(Err(e)) => {
                            let _ = out_tx.send(err_response(id, e));
                        }

                        Err(_) => {
                            let _ = out_tx.send(err_response(id, "RTC session closed"));
                        }
                    }
                }

                None => {
                    let _ = out_tx.send(err_response(id, "Unknown RTC session"));
                }
            }
        }

        Command::Reply(Reply::RtcAddCandidate) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("").to_string();
            let candidate = req.params["candidate"].as_str().unwrap_or("").to_string();
            let tx = state
                .peers
                .lock()
                .ok()
                .and_then(|g| g.get(&sid).map(|p| p.cmd_tx.clone()));

            if let Some(cmd_tx) = tx {
                let (rtx, rrx) = oneshot::channel();
                let _ = cmd_tx.send(media::PeerCommand::AddCandidate {
                    candidate,
                    reply: rtx,
                });

                match rrx.await {
                    Ok(Ok(())) => {
                        let _ = out_tx.send(ok_response(id, serde_json::json!({ "ok": true })));
                    }

                    Ok(Err(e)) => {
                        let _ = out_tx.send(err_response(id, e));
                    }

                    Err(_) => {
                        let _ = out_tx.send(err_response(id, "RTC session closed"));
                    }
                }
            } else {
                let _ = out_tx.send(err_response(id, "Unknown RTC session"));
            }
        }

        Command::Reply(Reply::RtcIceRestart) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("").to_string();
            let tx = state
                .peers
                .lock()
                .ok()
                .and_then(|g| g.get(&sid).map(|p| p.cmd_tx.clone()));

            if let Some(cmd_tx) = tx {
                let (rtx, rrx) = oneshot::channel();
                let _ = cmd_tx.send(media::PeerCommand::IceRestart { reply: rtx });

                match rrx.await {
                    Ok(Ok(res)) => {
                        let _ = out_tx.send(ok_response(
                            id,
                            serde_json::to_value(res).unwrap_or_default(),
                        ));
                    }

                    Ok(Err(e)) => {
                        let _ = out_tx.send(err_response(id, e));
                    }

                    Err(_) => {
                        let _ = out_tx.send(err_response(id, "RTC session closed"));
                    }
                }
            } else {
                let _ = out_tx.send(err_response(id, "Unknown RTC session"));
            }
        }

        Command::Reply(Reply::RtcSetMute) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("");
            let muted = req.params["muted"].as_bool().unwrap_or(false);
            let held = req.params["held"].as_bool();

            if let Ok(g) = state.peers.lock() {
                if let Some(p) = g.get(sid) {
                    let _ = p.cmd_tx.send(media::PeerCommand::SetMute { muted, held });
                }
            }

            if let Ok(g) = state.livekits.lock() {
                if let Some(lk) = g.get(sid) {
                    let _ = lk.cmd_tx.send(livekit::LiveKitCommand::SetMute { muted });
                }
            }

            let _ = out_tx.send(ok_response(id, serde_json::json!({ "muted": muted })));
        }

        Command::Reply(Reply::RtcSetCamera) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("");
            let enabled = req.params["enabled"].as_bool().unwrap_or(false);
            let device = req.params["device"].as_str().map(|s| s.to_string());

            if let Ok(g) = state.peers.lock() {
                if let Some(p) = g.get(sid) {
                    let _ = p.cmd_tx.send(media::PeerCommand::SetCamera {
                        enabled,
                        device: device.clone(),
                    });
                }
            }

            if let Ok(g) = state.livekits.lock() {
                if let Some(lk) = g.get(sid) {
                    let _ = lk
                        .cmd_tx
                        .send(livekit::LiveKitCommand::SetCamera { enabled, device });
                }
            }

            let _ = out_tx.send(ok_response(id, serde_json::json!({ "enabled": enabled })));
        }

        Command::Reply(Reply::RtcSetScreen) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("");
            let source = match parse_optional_source(&req.params) {
                Ok(s) => s,

                Err(e) => {
                    let _ = out_tx.send(err_response(id, e));
                    return;
                }
            };

            let fps = req.params["fps"].as_u64().unwrap_or(2) as u32;

            if let Ok(g) = state.peers.lock() {
                if let Some(p) = g.get(sid) {
                    let _ = p.cmd_tx.send(media::PeerCommand::SetScreen {
                        source: source.clone(),
                        fps,
                    });
                }
            }

            if let Ok(g) = state.livekits.lock() {
                if let Some(lk) = g.get(sid) {
                    let _ = lk
                        .cmd_tx
                        .send(livekit::LiveKitCommand::SetScreen { source, fps });
                }
            }

            let _ = out_tx.send(ok_response(id, serde_json::json!({ "ok": true })));
        }

        Command::Reply(Reply::RtcSetDevices) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("");
            let mic = req.params["micDevice"].as_str().map(|s| s.to_string());
            let speaker = req.params["speakerDevice"].as_str().map(|s| s.to_string());
            let camera = req.params["cameraDevice"].as_str().map(|s| s.to_string());

            if let Ok(g) = state.peers.lock() {
                if let Some(p) = g.get(sid) {
                    let _ = p.cmd_tx.send(media::PeerCommand::SetDevices {
                        mic_device: mic.clone(),
                        speaker_device: speaker.clone(),
                        camera_device: camera.clone(),
                    });
                }
            }

            if let Ok(g) = state.livekits.lock() {
                if let Some(lk) = g.get(sid) {
                    let _ = lk.cmd_tx.send(livekit::LiveKitCommand::SetDevices {
                        mic,
                        speaker,
                        camera,
                    });
                }
            }

            let _ = out_tx.send(ok_response(id, serde_json::json!({ "ok": true })));
        }

        Command::Reply(Reply::RtcSendDtmf) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("").to_string();
            let digit = req.params["digit"].as_str().unwrap_or("").to_string();
            let duration_ms = req.params["durationMs"].as_u64().unwrap_or(140) as u32;
            let tx = state
                .peers
                .lock()
                .ok()
                .and_then(|g| g.get(&sid).map(|p| p.cmd_tx.clone()));

            if let Some(cmd_tx) = tx {
                let (rtx, rrx) = oneshot::channel();
                let _ = cmd_tx.send(media::PeerCommand::SendDtmf {
                    digit,
                    duration_ms,
                    reply: rtx,
                });

                match rrx.await {
                    Ok(Ok(())) => {
                        let _ = out_tx.send(ok_response(id, serde_json::json!({ "sent": true })));
                    }

                    Ok(Err(e)) => {
                        let _ = out_tx.send(err_response(id, e));
                    }

                    Err(_) => {
                        let _ = out_tx.send(err_response(id, "RTC session closed"));
                    }
                }
            } else {
                let _ = out_tx.send(err_response(id, "Unknown RTC session"));
            }
        }

        Command::Close(Close::RtcClose) => {
            let sid = req.params["sessionId"].as_str().unwrap_or("");
            let old_peer = state.peers.lock().ok().and_then(|mut g| g.remove(sid));

            if let Some(peer) = old_peer {
                close_peer_gracefully(peer).await;
            }

            let old_lk = state.livekits.lock().ok().and_then(|mut g| g.remove(sid));

            if let Some(lk) = old_lk {
                close_livekit_gracefully(lk).await;
            }

            let _ = out_tx.send(ok_response(id, serde_json::json!({ "closed": true })));
        }

        Command::Start(Start::LivekitJoin) => {
            match serde_json::from_value::<livekit::LiveKitJoinParams>(req.params) {
                Ok(params) => {
                    let sid = params.session_id.clone();

                    match livekit::join_livekit(params, out_tx.clone()).await {
                        Ok(handle) => {
                            let old = state
                                .livekits
                                .lock()
                                .ok()
                                .and_then(|mut g| g.insert(sid, handle));

                            if let Some(old) = old {
                                close_livekit_gracefully(old).await;
                            }

                            let _ =
                                out_tx.send(ok_response(id, serde_json::json!({ "joined": true })));
                        }

                        Err(e) => {
                            let _ = out_tx.send(err_response(id, e));
                        }
                    }
                }

                Err(e) => {
                    let _ = out_tx.send(err_response(
                        id,
                        format!("Invalid livekit-join params: {e}"),
                    ));
                }
            }
        }

        Command::Control(_) | Command::Reply(Reply::WsSend) => {
            unreachable!("handled synchronously on the RPC reader")
        }
    }
}

async fn read_rpc_line<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> Result<Option<Result<(), String>>, std::io::Error> {
    buf.clear();
    let mut oversized = false;

    loop {
        let available = reader.fill_buf().await?;

        if available.is_empty() {
            if buf.is_empty() && !oversized {
                return Ok(None);
            }

            break;
        }

        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;

            if !oversized {
                if buf.len().saturating_add(take) > MAX_RPC_LINE_BYTES {
                    oversized = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(&available[..take]);
                }
            }

            reader.consume(take);
            break;
        }

        let len = available.len();

        if !oversized {
            if buf.len().saturating_add(len) > MAX_RPC_LINE_BYTES {
                oversized = true;
                buf.clear();
            } else {
                buf.extend_from_slice(available);
            }
        }

        reader.consume(len);
    }

    if oversized {
        return Ok(Some(Err("RPC line exceeded 64 MiB limit".to_string())));
    }

    Ok(Some(Ok(())))
}

async fn run_daemon() {
    let state = Arc::new(DaemonState::default());
    let mut requests = Requests::default();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<serde_json::Value>();
    let (writer_done_tx, mut writer_done_rx) = oneshot::channel::<()>();

    let writer = tokio::task::spawn_blocking(move || {
        let stdout = std::io::stdout();
        let mut out = BufWriter::with_capacity(64 * 1024, stdout.lock());

        while let Some(first) = out_rx.blocking_recv() {
            let mut write_one = |val: serde_json::Value| -> bool {
                if serde_json::to_writer(&mut out, &val).is_err() {
                    return false;
                }

                out.write_all(b"\n").is_ok()
            };

            if !write_one(first) {
                break;
            }

            while let Ok(next) = out_rx.try_recv() {
                if !write_one(next) {
                    let _ = writer_done_tx.send(());
                    return;
                }
            }

            if out.flush().is_err() {
                break;
            }
        }

        let _ = writer_done_tx.send(());
    });

    let stdin = tokio::io::stdin();
    let mut reader = BufReader::with_capacity(64 * 1024, stdin);
    let mut line_buf = Vec::with_capacity(4096);
    let mut shutdown = None;

    loop {
        let next = tokio::select! {
            _ = &mut writer_done_rx => break,
            res = read_rpc_line(&mut reader, &mut line_buf) => res,
        };

        let line_result = match next {
            Ok(Some(res)) => res,

            Ok(None) | Err(_) => break,
        };

        if let Err(err) = line_result {
            let _ = out_tx.send(err_response(None, err));
            continue;
        }

        let line = match std::str::from_utf8(&line_buf) {
            Ok(s) => s,

            Err(_) => {
                let _ = out_tx.send(err_response(None, "RPC line is not valid UTF-8"));
                continue;
            }
        };

        let trimmed = line.trim();

        if trimmed.is_empty() {
            continue;
        }

        match serde_json::from_str::<RpcRequest>(trimmed) {
            Ok(req) => {
                let Some(command) = Command::parse(&req.cmd) else {
                    let _ = out_tx.send(err_response(
                        req.id,
                        format!("Unknown command: {}", req.cmd),
                    ));
                    continue;
                };
                if let Command::Control(control) = command {
                    let result = match control {
                        Control::IdleCheck => {
                            serde_json::json!({ "idle": state.is_idle(&mut requests) })
                        }
                        Control::Cancel => {
                            if let Some(id) = req.params["id"].as_str() {
                                requests.cancel(id);
                            }
                            serde_json::json!({ "cancelled": true })
                        }
                        Control::Shutdown => {
                            shutdown = Some(req.id);
                            break;
                        }
                    };
                    let _ = out_tx.send(ok_response(req.id, result));
                    continue;
                }

                requests.reap();
                if matches!(command, Command::Reply(Reply::WsSend)) {
                    // Dispatch WebSocket writes in strict FIFO order on the stdin reader loop.
                    let ws_id = req.params["id"].as_str().unwrap_or("");
                    let text = req.params["text"].as_str().unwrap_or("").to_string();
                    let tx = state
                        .websockets
                        .lock()
                        .ok()
                        .and_then(|g| g.get(ws_id).map(|ws| ws.tx.clone()));

                    match tx {
                        Some(ws_tx) => match ws_tx.try_send(WsMessage::Text(text.into())) {
                            Ok(()) => {
                                let _ = out_tx
                                    .send(ok_response(req.id, serde_json::json!({ "sent": true })));
                                continue;
                            }
                            Err(mpsc::error::TrySendError::Closed(_)) => {
                                let _ = out_tx.send(err_response(req.id, "WebSocket not open"));
                                continue;
                            }
                            Err(mpsc::error::TrySendError::Full(msg)) => {
                                let resp_id = req.id;
                                let out = out_tx.clone();
                                requests.spawn(resp_id.clone(), async move {
                                    match tokio::time::timeout(
                                        Duration::from_secs(10),
                                        ws_tx.send(msg),
                                    )
                                    .await
                                    {
                                        Ok(Ok(())) => {
                                            let _ = out.send(ok_response(
                                                resp_id,
                                                serde_json::json!({ "sent": true }),
                                            ));
                                        }
                                        Ok(Err(_)) => {
                                            let _ = out
                                                .send(err_response(resp_id, "WebSocket not open"));
                                        }
                                        Err(_) => {
                                            let _ = out.send(err_response(
                                                resp_id,
                                                "WebSocket send timed out",
                                            ));
                                        }
                                    }
                                });
                                continue;
                            }
                        },
                        None => {
                            let _ = out_tx.send(err_response(req.id, "WebSocket not open"));
                            continue;
                        }
                    }
                }

                requests.spawn(
                    req.id.clone(),
                    handle_command(command, req, state.clone(), out_tx.clone()),
                );
            }

            Err(e) => {
                let _ = out_tx.send(err_response(None, format!("Malformed JSON request: {e}")));
            }
        }
    }

    requests.tasks.shutdown().await;
    state.shutdown_all().await;
    if let Some(id) = shutdown {
        let _ = out_tx.send(ok_response(id, serde_json::json!({ "bye": true })));
    }
    drop(out_tx);
    let _ = writer.await;
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();

    match args.first().map(|s| s.as_str()) {
        Some("--version") => {
            println!("rc-native {VERSION}");
        }

        Some("--daemon") | None => {
            run_daemon().await;
        }

        Some("screen-list") => {
            let kind = args.get(1).map(|s| s.as_str()).unwrap_or("screen");

            match screen::list_sources(kind) {
                Ok(items) => {
                    println!(
                        "{}",
                        serde_json::to_string(&items).unwrap_or_else(|_| "[]".into())
                    );
                }

                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }

        Some("tls-inspect") => {
            let url = args.get(1).map(|s| s.as_str()).unwrap_or("");

            match tls::inspect_certificate(url, &tls::SiteTlsConfig::default()).await {
                Ok(info) => {
                    println!("{}", serde_json::to_string(&info).unwrap_or_default());
                }

                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }

        Some(other) => {
            eprintln!("Unknown argument: {other}");
            std::process::exit(2);
        }
    }
}
