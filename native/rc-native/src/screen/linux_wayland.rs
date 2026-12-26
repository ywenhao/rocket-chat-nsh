use std::os::fd::AsRawFd;
use std::process::Stdio;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use zbus::{OwnedFd, OwnedObjectPath, OwnedVariant, Variant};

use super::{CaptureError, CapturedFrame, encode_raw_jpeg_bytes, encode_raw_jpeg_fast};

static TOKEN_SEQ: AtomicU64 = AtomicU64::new(1);
static WAYLAND_RESTORE_TOKEN: Mutex<Option<String>> = Mutex::new(None);

pub fn clear_wayland_restore_token() {
    if let Ok(mut guard) = WAYLAND_RESTORE_TOKEN.lock() {
        *guard = None;
    }
}

fn get_wayland_restore_token() -> Option<String> {
    WAYLAND_RESTORE_TOKEN
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
}

fn store_wayland_restore_token(results: &std::collections::HashMap<String, OwnedVariant>) {
    if let Some(tok) = results
        .get("restore_token")
        .and_then(|v| String::try_from(v.clone()).ok())
        .filter(|s| !s.is_empty())
    {
        if let Ok(mut guard) = WAYLAND_RESTORE_TOKEN.lock() {
            *guard = Some(tok);
        }
    }
}

fn random_token(prefix: &str) -> String {
    let seq = TOKEN_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{prefix}_{}_{seq}_{nanos}", std::process::id())
}

struct PortalSessionGuard {
    conn: zbus::Connection,
    session_path: OwnedObjectPath,
    closed: bool,
}

impl PortalSessionGuard {
    async fn close(mut self) {
        self.closed = true;
        let _ = self
            .conn
            .call_method(
                Some("org.freedesktop.portal.Desktop"),
                self.session_path.as_str(),
                Some("org.freedesktop.portal.Session"),
                "Close",
                &(),
            )
            .await;
    }
}

impl Drop for PortalSessionGuard {
    fn drop(&mut self) {
        if !self.closed {
            let conn = self.conn.clone();
            let path = self.session_path.clone();

            if let Ok(rt) = tokio::runtime::Handle::try_current() {
                rt.spawn(async move {
                    let _ = conn
                        .call_method(
                            Some("org.freedesktop.portal.Desktop"),
                            path.as_str(),
                            Some("org.freedesktop.portal.Session"),
                            "Close",
                            &(),
                        )
                        .await;
                });
            }
        }
    }
}

struct PortalRequestGuard {
    conn: zbus::Connection,
    request_path: String,
    completed: bool,
}

impl Drop for PortalRequestGuard {
    fn drop(&mut self) {
        if !self.completed {
            let conn = self.conn.clone();
            let path = self.request_path.clone();

            if let Ok(rt) = tokio::runtime::Handle::try_current() {
                rt.spawn(async move {
                    let _ = conn
                        .call_method(
                            Some("org.freedesktop.portal.Desktop"),
                            path.as_str(),
                            Some("org.freedesktop.portal.Request"),
                            "Close",
                            &(),
                        )
                        .await;
                });
            }
        }
    }
}

async fn portal_call(
    conn: &zbus::Connection,
    method: &str,
    body: &(impl serde::Serialize + zbus::Type),
    request_path: &str,
) -> Result<std::collections::HashMap<String, OwnedVariant>, CaptureError> {
    use futures_util::StreamExt;
    let rule = zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface("org.freedesktop.portal.Request")
        .member("Response")
        .path(request_path)
        .build()
        .map_err(|e| CaptureError::Failed(e.to_string()))?;
    let mut stream =
        zbus::MessageStream::for_match_rule(rule, conn, std::num::NonZeroUsize::new(4))
            .await
            .map_err(|e| CaptureError::Failed(format!("Portal watch failed: {e}")))?;

    conn.call_method(
        Some("org.freedesktop.portal.Desktop"),
        "/org/freedesktop/portal/desktop",
        Some("org.freedesktop.portal.ScreenCast"),
        method,
        body,
    )
    .await
    .map_err(|e| CaptureError::Failed(format!("Portal {method} failed: {e}")))?;

    let mut req_guard = PortalRequestGuard {
        conn: conn.clone(),
        request_path: request_path.to_string(),
        completed: false,
    };

    let msg = tokio::time::timeout(Duration::from_secs(55), stream.next())
        .await
        .map_err(|_| CaptureError::Cancelled)?
        .ok_or(CaptureError::Cancelled)?
        .map_err(|e| CaptureError::Failed(format!("Portal signal error: {e}")))?;
    req_guard.completed = true;

    let (code, results): (u32, std::collections::HashMap<String, OwnedVariant>) = msg
        .body()
        .deserialize()
        .map_err(|e| CaptureError::Failed(format!("Portal decode error: {e}")))?;
    if code == 1 {
        return Err(CaptureError::Cancelled);
    }

    if code != 0 {
        return Err(CaptureError::Denied(format!(
            "Portal denied with code {code}"
        )));
    }

    Ok(results)
}

pub async fn capture_wayland_portal_frame(
    max_width: u32,
    quality: u8,
) -> Result<CapturedFrame, CaptureError> {
    let conn = zbus::Connection::session()
        .await
        .map_err(|e| CaptureError::Failed(format!("Session D-Bus unavailable: {e}")))?;
    let unique = conn
        .unique_name()
        .ok_or_else(|| CaptureError::Failed("Missing D-Bus unique name".to_string()))?
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");

    let make_req = |tag: &str| {
        let token = random_token(tag);
        let path = format!("/org/freedesktop/portal/desktop/request/{unique}/{token}");
        (token, path)
    };

    let (tok1, req1) = make_req("create");
    let sess_tok = random_token("sess");
    let mut opts1: std::collections::HashMap<&str, Variant<'_>> = std::collections::HashMap::new();
    opts1.insert("handle_token", Variant::from(tok1.as_str()));
    opts1.insert("session_handle_token", Variant::from(sess_tok.as_str()));
    let res1 = portal_call(&conn, "CreateSession", &(opts1,), &req1).await?;

    let session_str: String = res1
        .get("session_handle")
        .and_then(|v| String::try_from(v.clone()).ok())
        .ok_or_else(|| CaptureError::Failed("Portal returned no session_handle".to_string()))?;
    let session_path = OwnedObjectPath::try_from(session_str)
        .map_err(|e| CaptureError::Failed(format!("Invalid session handle: {e}")))?;
    let guard = PortalSessionGuard {
        conn: conn.clone(),
        session_path: session_path.clone(),
        closed: false,
    };

    let result = async {
        let (tok2, req2) = make_req("select");
        let mut opts2: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
        opts2.insert("handle_token", Variant::from(tok2.as_str()));
        opts2.insert("types", Variant::from(3u32));
        opts2.insert("multiple", Variant::from(false));
        opts2.insert("persist_mode", Variant::from(1u32));
        portal_call(&conn, "SelectSources", &(&session_path, opts2), &req2).await?;

        let (tok3, req3) = make_req("start");
        let mut opts3: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
        opts3.insert("handle_token", Variant::from(tok3.as_str()));
        let res3 = portal_call(&conn, "Start", &(&session_path, "", opts3), &req3).await?;
        store_wayland_restore_token(&res3);

        let streams_val = res3
            .get("streams")
            .ok_or_else(|| CaptureError::Failed("No streams returned by portal".to_string()))?;
        let streams: Vec<(u32, std::collections::HashMap<String, OwnedVariant>)> = streams_val
            .clone()
            .try_into()
            .map_err(|_| CaptureError::Failed("Malformed portal streams".to_string()))?;
        let node_id = streams
            .first()
            .map(|(id, _)| *id)
            .ok_or_else(|| CaptureError::Failed("Empty portal stream list".to_string()))?;

        let empty_opts: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
        let reply = conn
            .call_method(
                Some("org.freedesktop.portal.Desktop"),
                "/org/freedesktop/portal/desktop",
                Some("org.freedesktop.portal.ScreenCast"),
                "OpenPipeWireRemote",
                &(&session_path, empty_opts),
            )
            .await
            .map_err(|e| CaptureError::Failed(format!("OpenPipeWireRemote failed: {e}")))?;
        let pw_fd: OwnedFd = reply
            .body()
            .deserialize()
            .map_err(|e| CaptureError::Failed(format!("PipeWire FD decode failed: {e}")))?;

        let raw_fd = pw_fd.as_raw_fd();
        let width = max_width.clamp(160, 1280);
        let q = quality.clamp(35, 92);

        let mut cmd = tokio::process::Command::new("/usr/bin/gst-launch-1.0");
        cmd.args([
            "-q",
            "pipewiresrc",
            &format!("fd={raw_fd}"),
            &format!("path={node_id}"),
            "num-buffers=1",
            "!",
            "videoconvert",
            "!",
            "videoscale",
            "!",
            &format!("video/x-raw,width={width},pixel-aspect-ratio=1/1"),
            "!",
            "jpegenc",
            &format!("quality={q}"),
            "!",
            "fdsink",
            "fd=1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
        unsafe {
            cmd.pre_exec(move || {
                let flags = libc::fcntl(raw_fd, libc::F_GETFD);

                if flags < 0 {
                    return Err(std::io::Error::last_os_error());
                }

                if libc::fcntl(raw_fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                    return Err(std::io::Error::last_os_error());
                }

                Ok(())
            });
        }

        let child = cmd
            .spawn()
            .map_err(|e| CaptureError::Failed(format!("gst-launch-1.0 spawn failed: {e}")))?;
        drop(pw_fd);

        let output = tokio::time::timeout(Duration::from_secs(10), child.wait_with_output())
            .await
            .map_err(|_| CaptureError::Failed("PipeWire capture timed out".to_string()))?
            .map_err(|e| CaptureError::Failed(format!("gst-launch-1.0 failed: {e}")))?;

        if !output.status.success() || output.stdout.is_empty() {
            return Err(CaptureError::Failed(
                "PipeWire frame capture returned no data".to_string(),
            ));
        }

        encode_raw_jpeg_bytes(&output.stdout, Some(format!("Portal Stream #{node_id}")))
    }
    .await;

    guard.close().await;
    result
}

pub async fn stream_wayland_portal<F>(
    max_width: u32,
    quality: u8,
    fps: u32,
    mut on_frame: F,
) -> Result<(), CaptureError>
where
    F: FnMut(CapturedFrame) -> bool,
{
    use tokio::io::AsyncReadExt;

    let conn = zbus::Connection::session()
        .await
        .map_err(|e| CaptureError::Failed(format!("Session D-Bus unavailable: {e}")))?;
    let unique = conn
        .unique_name()
        .ok_or_else(|| CaptureError::Failed("Missing D-Bus unique name".to_string()))?
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");

    let make_req = |tag: &str| {
        let token = random_token(tag);
        let path = format!("/org/freedesktop/portal/desktop/request/{unique}/{token}");
        (token, path)
    };

    let (tok1, req1) = make_req("s_create");
    let sess_tok = random_token("s_sess");
    let mut opts1: std::collections::HashMap<&str, Variant<'_>> = std::collections::HashMap::new();
    opts1.insert("handle_token", Variant::from(tok1.as_str()));
    opts1.insert("session_handle_token", Variant::from(sess_tok.as_str()));
    let res1 = portal_call(&conn, "CreateSession", &(opts1,), &req1).await?;

    let session_str: String = res1
        .get("session_handle")
        .and_then(|v| String::try_from(v.clone()).ok())
        .ok_or_else(|| CaptureError::Failed("Portal returned no session_handle".to_string()))?;
    let session_path = OwnedObjectPath::try_from(session_str)
        .map_err(|e| CaptureError::Failed(format!("Invalid session handle: {e}")))?;
    let guard = PortalSessionGuard {
        conn: conn.clone(),
        session_path: session_path.clone(),
        closed: false,
    };

    let result = async {
        let (tok2, req2) = make_req("s_select");
        let saved_token = get_wayland_restore_token();
        let mut opts2: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
        opts2.insert("handle_token", Variant::from(tok2.as_str()));
        opts2.insert("types", Variant::from(3u32));
        opts2.insert("multiple", Variant::from(false));
        opts2.insert("persist_mode", Variant::from(1u32));
        if let Some(ref tok) = saved_token {
            opts2.insert("restore_token", Variant::from(tok.as_str()));
        }

        if let Err(err) = portal_call(&conn, "SelectSources", &(&session_path, opts2), &req2).await
        {
            if saved_token.is_some() {
                clear_wayland_restore_token();
            }

            return Err(err);
        }

        let (tok3, req3) = make_req("s_start");
        let mut opts3: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
        opts3.insert("handle_token", Variant::from(tok3.as_str()));
        let res3 = match portal_call(&conn, "Start", &(&session_path, "", opts3), &req3).await {
            Ok(res) => {
                store_wayland_restore_token(&res);
                res
            }
            Err(err) => {
                if saved_token.is_some() {
                    clear_wayland_restore_token();
                }

                return Err(err);
            }
        };

        let streams_val = res3
            .get("streams")
            .ok_or_else(|| CaptureError::Failed("No streams returned by portal".to_string()))?;
        let streams: Vec<(u32, std::collections::HashMap<String, OwnedVariant>)> = streams_val
            .clone()
            .try_into()
            .map_err(|_| CaptureError::Failed("Malformed portal streams".to_string()))?;
        let node_id = streams
            .first()
            .map(|(id, _)| *id)
            .ok_or_else(|| CaptureError::Failed("Empty portal stream list".to_string()))?;

        let empty_opts: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
        let reply = conn
            .call_method(
                Some("org.freedesktop.portal.Desktop"),
                "/org/freedesktop/portal/desktop",
                Some("org.freedesktop.portal.ScreenCast"),
                "OpenPipeWireRemote",
                &(&session_path, empty_opts),
            )
            .await
            .map_err(|e| CaptureError::Failed(format!("OpenPipeWireRemote failed: {e}")))?;
        let pw_fd: OwnedFd = reply
            .body()
            .deserialize()
            .map_err(|e| CaptureError::Failed(format!("PipeWire FD decode failed: {e}")))?;

        let raw_fd = pw_fd.as_raw_fd();
        let width = max_width.clamp(160, 1280);
        let q = quality.clamp(35, 92);
        let rate = fps.clamp(1, 10);

        let mut cmd = tokio::process::Command::new("/usr/bin/gst-launch-1.0");
        cmd.args([
            "-q",
            "pipewiresrc",
            &format!("fd={raw_fd}"),
            &format!("path={node_id}"),
            "!",
            "videorate",
            "!",
            &format!("video/x-raw,framerate={rate}/1"),
            "!",
            "videoconvert",
            "!",
            "videoscale",
            "!",
            &format!("video/x-raw,width={width},pixel-aspect-ratio=1/1"),
            "!",
            "jpegenc",
            &format!("quality={q}"),
            "!",
            "fdsink",
            "fd=1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
        unsafe {
            cmd.pre_exec(move || {
                let flags = libc::fcntl(raw_fd, libc::F_GETFD);

                if flags < 0 {
                    return Err(std::io::Error::last_os_error());
                }

                if libc::fcntl(raw_fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                    return Err(std::io::Error::last_os_error());
                }

                Ok(())
            });
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| CaptureError::Failed(format!("gst-launch-1.0 spawn failed: {e}")))?;
        drop(pw_fd);

        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| CaptureError::Failed("Missing gst stdout".to_string()))?;
        let mut buf = Vec::with_capacity(65_536);
        let mut chunk = [0u8; 16_384];
        let mut scan_pos = 0usize;
        let source_label = Some(format!("Portal Stream #{node_id}"));

        let stream_res: Result<(), CaptureError> = loop {
            let n = match stdout.read(&mut chunk).await {
                Ok(0) => break Err(CaptureError::SourceGone),
                Ok(n) => n,
                Err(e) => {
                    break Err(CaptureError::Failed(format!(
                        "PipeWire stream read error: {e}"
                    )));
                }
            };

            buf.extend_from_slice(&chunk[..n]);

            if buf.len() > 2 * 1024 * 1024 {
                buf.clear();
                scan_pos = 0;
                continue;
            }

            let mut stop_requested = false;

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
                if let Some(eoi_rel) = buf[start..].windows(2).position(|w| w == [0xFF, 0xD9]) {
                    let end = start + eoi_rel + 2;
                    let framed = encode_raw_jpeg_fast(&buf[..end], source_label.clone());
                    buf.drain(..end);
                    scan_pos = 2;

                    if let Ok(frame) = framed {
                        if !on_frame(frame) {
                            stop_requested = true;
                            break;
                        }
                    }
                } else {
                    scan_pos = buf.len().saturating_sub(1).max(2);
                    break;
                }
            }

            if stop_requested {
                break Ok(());
            }
        };

        let _ = child.kill().await;
        let _ = child.wait().await;
        stream_res
    }
    .await;

    guard.close().await;
    result
}
