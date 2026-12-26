use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use url::Url;

use super::proxy::{open_target_stream, url_hosts};
use super::{CONNECT_TIMEOUT, WsOpenParams};

pub struct WsHandle {
    pub tx: mpsc::Sender<WsMessage>,
    pub task: tokio::task::JoinHandle<()>,
}

pub async fn open_websocket(
    params: WsOpenParams,
    emit: mpsc::UnboundedSender<serde_json::Value>,
) -> Result<WsHandle, String> {
    let parsed = Url::parse(&params.url).map_err(|e| format!("Invalid WebSocket URL: {e}"))?;
    let scheme = parsed.scheme();

    if scheme != "ws" && scheme != "wss" {
        return Err(format!("Unsupported WebSocket scheme: {scheme}"));
    }

    let (connect_host, header_host) = url_hosts(&parsed)?;
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if scheme == "wss" { 443 } else { 80 });
    let use_tls = scheme == "wss";

    let (stream, _) = open_target_stream(
        &connect_host,
        &header_host,
        port,
        use_tls,
        true,
        &params.tls,
        false,
    )
    .await?;
    let mut request = params
        .url
        .as_str()
        .into_client_request()
        .map_err(|e| format!("Invalid WebSocket request: {e}"))?;
    for (k, v) in &params.headers {
        let name =
            tokio_tungstenite::tungstenite::http::header::HeaderName::from_bytes(k.as_bytes())
                .map_err(|e| format!("Invalid header name: {e}"))?;
        let val = HeaderValue::from_str(v).map_err(|e| format!("Invalid header value: {e}"))?;
        request.headers_mut().insert(name, val);
    }

    let (ws_stream, _) = timeout(
        CONNECT_TIMEOUT,
        tokio_tungstenite::client_async(request, stream),
    )
    .await
    .map_err(|_| "WebSocket handshake timed out".to_string())?
    .map_err(|e| format!("WebSocket handshake failed: {e}"))?;

    let (mut sink, mut source) = ws_stream.split();
    let (tx, mut rx) = mpsc::channel::<WsMessage>(1024);
    let id = params.id.clone();

    let task = tokio::spawn(async move {
        let mut close_code: u16 = 1000;
        let mut close_reason = String::new();

        loop {
            tokio::select! {
                outgoing = rx.recv() => {
                    match outgoing {
                        Some(msg) => {
                            let mut closing = matches!(msg, WsMessage::Close(_));

                            if sink.feed(msg).await.is_err() {
                                break;
                            }

                            let mut batched = 0usize;
                            while !closing && batched < 64 {
                                match rx.try_recv() {
                                    Ok(next) => {
                                        closing = matches!(next, WsMessage::Close(_));
                                        if sink.feed(next).await.is_err() {
                                            closing = true;
                                            break;
                                        }
                                        batched += 1;
                                    }
                                    Err(_) => break,
                                }
                            }

                            if sink.flush().await.is_err() || closing {
                                break;
                            }
                        }

                        None => {
                            let _ = sink.send(WsMessage::Close(None)).await;
                            break;
                        }
                    }
                }

                incoming = source.next() => {
                    match incoming {
                        Some(Ok(WsMessage::Text(text))) => {
                            let _ = emit.send(serde_json::json!({
                                "event": "ws-message",
                                "id": id,
                                "text": text.as_str(),
                            }));
                        }

                        Some(Ok(WsMessage::Binary(bin))) => {
                            let _ = emit.send(serde_json::json!({
                                "event": "ws-message",
                                "id": id,
                                "base64": BASE64.encode(bin),
                            }));
                        }

                        Some(Ok(WsMessage::Ping(p))) => {
                            let _ = sink.send(WsMessage::Pong(p)).await;
                        }

                        Some(Ok(WsMessage::Close(frame))) => {
                            let _ = sink.send(WsMessage::Close(frame.clone())).await;

                            if let Some(cf) = frame {
                                close_code = cf.code.into();
                                close_reason = cf.reason.to_string();
                            }

                            break;
                        }

                        Some(Ok(_)) => {}
                        Some(Err(err)) => {
                            close_code = 1006;
                            close_reason = err.to_string();
                            break;
                        }

                        None => {
                            close_code = 1006;
                            break;
                        }
                    }
                }
            }
        }

        let _ = sink.close().await;
        let _ = emit.send(serde_json::json!({
            "event": "ws-close",
            "id": id,
            "code": close_code,
            "reason": close_reason,
        }));
    });

    Ok(WsHandle { tx, task })
}
