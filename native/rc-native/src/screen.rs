use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ColorType, RgbImage};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySource {
    pub kind: String,
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[i32; 4]>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedFrame {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub jpeg_bytes: usize,
    pub source_name: Option<String>,
}

#[derive(Debug)]
pub enum CaptureError {
    Cancelled,
    Denied(String),
    SourceGone,
    Failed(String),
}

impl std::fmt::Display for CaptureError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CaptureError::Cancelled => write!(f, "cancelled"),
            CaptureError::Denied(msg) => write!(f, "denied: {msg}"),
            CaptureError::SourceGone => write!(f, "source-gone"),
            CaptureError::Failed(msg) => write!(f, "{msg}"),
        }
    }
}

pub fn encode_rgb_jpeg(
    img: RgbImage,
    max_width: u32,
    quality: u8,
    source_name: Option<String>,
) -> Result<CapturedFrame, CaptureError> {
    let resized = if img.width() > max_width && max_width >= 64 {
        let new_h =
            ((img.height() as u64 * max_width as u64) / img.width().max(1) as u64).max(1) as u32;
        image::imageops::resize(&img, max_width, new_h, FilterType::Triangle)
    } else {
        img
    };
    let width = resized.width();
    let height = resized.height();
    let mut jpeg = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut jpeg, quality.clamp(30, 95));
    enc.encode(resized.as_raw(), width, height, ColorType::Rgb8.into())
        .map_err(|e| CaptureError::Failed(format!("JPEG encode failed: {e}")))?;
    if jpeg.len() > 1_048_576 {
        return Err(CaptureError::Failed(
            "Encoded preview frame too large".to_string(),
        ));
    }
    let jpeg_bytes = jpeg.len();
    let data_url = format!("data:image/jpeg;base64,{}", BASE64.encode(&jpeg));
    Ok(CapturedFrame {
        data_url,
        width,
        height,
        jpeg_bytes,
        source_name,
    })
}

pub fn encode_raw_jpeg_bytes(
    jpeg: &[u8],
    source_name: Option<String>,
) -> Result<CapturedFrame, CaptureError> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return Err(CaptureError::Failed("Invalid JPEG output".to_string()));
    }
    if jpeg.len() > 1_048_576 {
        return Err(CaptureError::Failed("JPEG frame too large".to_string()));
    }
    let (width, height) = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)
        .map(|i| (i.width(), i.height()))
        .unwrap_or((480, 270));
    Ok(CapturedFrame {
        data_url: format!("data:image/jpeg;base64,{}", BASE64.encode(jpeg)),
        width,
        height,
        jpeg_bytes: jpeg.len(),
        source_name,
    })
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::collections::HashSet;
    use std::os::fd::AsRawFd;
    use std::process::Stdio;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use x11rb::connection::Connection;
    use x11rb::protocol::randr::ConnectionExt as RandrExt;
    use x11rb::protocol::xproto::{
        AtomEnum, ConnectionExt as XprotoExt, ImageFormat, ImageOrder, MapState, Visualtype, Window,
    };
    use x11rb::rust_connection::RustConnection;
    use zbus::{OwnedFd, OwnedObjectPath, OwnedVariant, Variant};

    fn is_x11_session() -> bool {
        let session = std::env::var("XDG_SESSION_TYPE")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let wayland = std::env::var("WAYLAND_DISPLAY").unwrap_or_default();
        let display = std::env::var("DISPLAY").unwrap_or_default();
        session == "x11" && wayland.is_empty() && !display.is_empty()
    }

    fn intern(conn: &RustConnection, name: &str) -> Result<u32, CaptureError> {
        conn.intern_atom(false, name.as_bytes())
            .map_err(|e| CaptureError::Failed(format!("X11 intern failed: {e}")))?
            .reply()
            .map(|r| r.atom)
            .map_err(|e| CaptureError::Failed(format!("X11 intern reply failed: {e}")))
    }

    fn get_u32_list(conn: &RustConnection, win: Window, atom: u32) -> Vec<u32> {
        conn.get_property(false, win, atom, AtomEnum::ANY, 0, 1024)
            .ok()
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect::<Vec<_>>()))
            .unwrap_or_default()
    }

    fn get_window_name(
        conn: &RustConnection,
        win: Window,
        net_wm_name: u32,
        utf8_string: u32,
    ) -> Option<String> {
        for (prop, ty) in [
            (net_wm_name, utf8_string),
            (AtomEnum::WM_NAME.into(), AtomEnum::STRING.into()),
        ] {
            if let Ok(cookie) = conn.get_property(false, win, prop, ty, 0, 256) {
                if let Ok(reply) = cookie.reply() {
                    if !reply.value.is_empty() {
                        let text = String::from_utf8_lossy(&reply.value)
                            .trim_matches('\0')
                            .trim()
                            .chars()
                            .filter(|c| !c.is_control())
                            .take(150)
                            .collect::<String>();
                        if !text.is_empty() {
                            return Some(text);
                        }
                    }
                }
            }
        }
        None
    }

    fn extract_channel(pixel: u32, mask: u32) -> u8 {
        if mask == 0 {
            return 0;
        }
        let shift = mask.trailing_zeros();
        let max_val = mask >> shift;
        let raw = (pixel & mask) >> shift;
        ((raw as u64 * 255 + (max_val as u64 / 2)) / max_val.max(1) as u64) as u8
    }

    fn find_visual(conn: &RustConnection, screen_num: usize, visual_id: u32) -> Option<Visualtype> {
        let screen = &conn.setup().roots[screen_num];
        for depth in &screen.allowed_depths {
            for vis in &depth.visuals {
                if vis.visual_id == visual_id {
                    return Some(*vis);
                }
            }
        }
        None
    }

    pub fn list_sources(kind: &str) -> Result<Vec<DisplaySource>, CaptureError> {
        if !is_x11_session() {
            return Ok(Vec::new());
        }
        let (conn, screen_num) = RustConnection::connect(None)
            .map_err(|e| CaptureError::Failed(format!("X11 connect failed: {e}")))?;
        let screen = &conn.setup().roots[screen_num];
        let root = screen.root;

        if kind == "screen" {
            let mut out = Vec::new();
            if let Ok(cookie) = conn.randr_get_monitors(root, true) {
                if let Ok(reply) = cookie.reply() {
                    for (idx, m) in reply.monitors.iter().enumerate() {
                        if m.width < 2 || m.height < 2 {
                            continue;
                        }
                        let name = conn
                            .get_atom_name(m.name)
                            .ok()
                            .and_then(|c| c.reply().ok())
                            .map(|r| String::from_utf8_lossy(&r.name).into_owned())
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| format!("Display-{}", idx + 1));
                        let x = m.x as i32;
                        let y = m.y as i32;
                        let w = m.width as i32;
                        let h = m.height as i32;
                        out.push(DisplaySource {
                            kind: "screen".to_string(),
                            id: name.clone(),
                            name,
                            bounds: Some([x, y, x + w - 1, y + h - 1]),
                        });
                    }
                }
            }
            if out.is_empty() {
                let w = screen.width_in_pixels as i32;
                let h = screen.height_in_pixels as i32;
                if w >= 2 && h >= 2 {
                    out.push(DisplaySource {
                        kind: "screen".to_string(),
                        id: "screen-0".to_string(),
                        name: "Screen 1".to_string(),
                        bounds: Some([0, 0, w - 1, h - 1]),
                    });
                }
            }
            return Ok(out);
        }

        let net_client_stack = intern(&conn, "_NET_CLIENT_LIST_STACKING")?;
        let net_client_list = intern(&conn, "_NET_CLIENT_LIST")?;
        let net_wm_name = intern(&conn, "_NET_WM_NAME")?;
        let utf8_string = intern(&conn, "UTF8_STRING")?;
        let net_wm_type = intern(&conn, "_NET_WM_WINDOW_TYPE")?;
        let net_wm_state = intern(&conn, "_NET_WM_STATE")?;
        let type_dock = intern(&conn, "_NET_WM_WINDOW_TYPE_DOCK")?;
        let type_desktop = intern(&conn, "_NET_WM_WINDOW_TYPE_DESKTOP")?;
        let state_hidden = intern(&conn, "_NET_WM_STATE_HIDDEN")?;

        let mut ids = get_u32_list(&conn, root, net_client_stack);
        if ids.is_empty() {
            ids = get_u32_list(&conn, root, net_client_list);
        }
        ids.reverse();

        let mut seen = HashSet::new();
        let mut windows = Vec::new();
        for win in ids.into_iter().take(120) {
            if win == 0 || !seen.insert(win) {
                continue;
            }
            let attrs = match conn
                .get_window_attributes(win)
                .ok()
                .and_then(|c| c.reply().ok())
            {
                Some(a) => a,
                None => continue,
            };
            if attrs.map_state != MapState::VIEWABLE {
                continue;
            }
            let types = get_u32_list(&conn, win, net_wm_type);
            if types.contains(&type_dock) || types.contains(&type_desktop) {
                continue;
            }
            let states = get_u32_list(&conn, win, net_wm_state);
            if states.contains(&state_hidden) {
                continue;
            }
            let geom = match conn.get_geometry(win).ok().and_then(|c| c.reply().ok()) {
                Some(g) => g,
                None => continue,
            };
            if geom.width < 2 || geom.height < 2 {
                continue;
            }
            if let Some(name) = get_window_name(&conn, win, net_wm_name, utf8_string) {
                windows.push(DisplaySource {
                    kind: "window".to_string(),
                    id: format!("0x{win:x}"),
                    name,
                    bounds: None,
                });
            }
        }
        windows.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(windows)
    }

    pub fn capture_x11_frame(
        source: &DisplaySource,
        max_width: u32,
        quality: u8,
    ) -> Result<CapturedFrame, CaptureError> {
        let (conn, screen_num) = RustConnection::connect(None)
            .map_err(|e| CaptureError::Failed(format!("X11 connect failed: {e}")))?;
        let screen = &conn.setup().roots[screen_num];
        let root = screen.root;
        let root_w = screen.width_in_pixels as i32;
        let root_h = screen.height_in_pixels as i32;

        let (drawable, x, y, width, height) = if source.kind == "screen" {
            let b = source.bounds.ok_or(CaptureError::SourceGone)?;
            let x0 = b[0].max(0);
            let y0 = b[1].max(0);
            let x1 = b[2].min(root_w.saturating_sub(1));
            let y1 = b[3].min(root_h.saturating_sub(1));
            let w_i32 = x1
                .checked_sub(x0)
                .and_then(|d| d.checked_add(1))
                .ok_or(CaptureError::SourceGone)?;
            let h_i32 = y1
                .checked_sub(y0)
                .and_then(|d| d.checked_add(1))
                .ok_or(CaptureError::SourceGone)?;
            if w_i32 < 2 || h_i32 < 2 {
                return Err(CaptureError::SourceGone);
            }
            let x_i16 = i16::try_from(x0).map_err(|_| CaptureError::SourceGone)?;
            let y_i16 = i16::try_from(y0).map_err(|_| CaptureError::SourceGone)?;
            let w_u16 = u16::try_from(w_i32).map_err(|_| CaptureError::SourceGone)?;
            let h_u16 = u16::try_from(h_i32).map_err(|_| CaptureError::SourceGone)?;
            (root, x_i16, y_i16, w_u16, h_u16)
        } else {
            let trimmed = source.id.trim();
            let win_id = if let Some(hex) = trimmed
                .strip_prefix("0x")
                .or_else(|| trimmed.strip_prefix("0X"))
            {
                u32::from_str_radix(hex, 16)
            } else {
                trimmed.parse::<u32>()
            }
            .map_err(|_| CaptureError::SourceGone)?;
            if win_id == 0 {
                return Err(CaptureError::SourceGone);
            }
            let attrs = conn
                .get_window_attributes(win_id)
                .map_err(|_| CaptureError::SourceGone)?
                .reply()
                .map_err(|_| CaptureError::SourceGone)?;
            if attrs.map_state != MapState::VIEWABLE {
                return Err(CaptureError::SourceGone);
            }
            let geom = conn
                .get_geometry(win_id)
                .map_err(|_| CaptureError::SourceGone)?
                .reply()
                .map_err(|_| CaptureError::SourceGone)?;
            if geom.width < 2 || geom.height < 2 {
                return Err(CaptureError::SourceGone);
            }
            // Intersect window bounds with root screen so partially off-screen windows never BadMatch.
            let trans = conn
                .translate_coordinates(win_id, root, 0, 0)
                .map_err(|_| CaptureError::SourceGone)?
                .reply()
                .map_err(|_| CaptureError::SourceGone)?;
            let wx = trans.dst_x as i32;
            let wy = trans.dst_y as i32;
            let clip_x0 = wx.max(0);
            let clip_y0 = wy.max(0);
            let clip_x1 = (wx + geom.width as i32).min(root_w);
            let clip_y1 = (wy + geom.height as i32).min(root_h);
            let cw = clip_x1 - clip_x0;
            let ch = clip_y1 - clip_y0;
            if cw < 2 || ch < 2 {
                return Err(CaptureError::SourceGone);
            }
            let rel_x = i16::try_from(clip_x0 - wx).map_err(|_| CaptureError::SourceGone)?;
            let rel_y = i16::try_from(clip_y0 - wy).map_err(|_| CaptureError::SourceGone)?;
            let w_u16 = u16::try_from(cw).map_err(|_| CaptureError::SourceGone)?;
            let h_u16 = u16::try_from(ch).map_err(|_| CaptureError::SourceGone)?;
            (win_id, rel_x, rel_y, w_u16, h_u16)
        };

        let reply = conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                drawable,
                x,
                y,
                width,
                height,
                u32::MAX,
            )
            .map_err(|_| CaptureError::SourceGone)?
            .reply()
            .map_err(|_| CaptureError::SourceGone)?;

        let w = width as usize;
        let h = height as usize;
        let fmt = conn
            .setup()
            .pixmap_formats
            .iter()
            .find(|f| f.depth == reply.depth);
        let bpp_bits = fmt.map(|f| f.bits_per_pixel as usize).unwrap_or(32);
        let pad_bits = fmt
            .map(|f| f.scanline_pad as usize)
            .unwrap_or(conn.setup().bitmap_format_scanline_pad as usize)
            .max(8);
        if bpp_bits < 16 || bpp_bits % 8 != 0 || bpp_bits > 32 {
            return Err(CaptureError::Failed(format!(
                "Unsupported X11 pixel depth={} bpp={bpp_bits}",
                reply.depth
            )));
        }
        let bpp = bpp_bits / 8;
        let row_bits = w * bpp_bits;
        let stride = ((row_bits + pad_bits - 1) / pad_bits) * (pad_bits / 8);
        if reply.data.len() < stride * h {
            return Err(CaptureError::Failed(
                "Truncated X11 image buffer".to_string(),
            ));
        }

        let msb_first = conn.setup().image_byte_order == ImageOrder::MSB_FIRST;
        let visual = find_visual(&conn, screen_num, reply.visual);
        let (r_mask, g_mask, b_mask) = visual
            .map(|v| (v.red_mask, v.green_mask, v.blue_mask))
            .unwrap_or((0x00FF_0000, 0x0000_FF00, 0x0000_00FF));

        let mut rgb = Vec::with_capacity(w * h * 3);
        for row_idx in 0..h {
            let row_slice = &reply.data[row_idx * stride..row_idx * stride + w * bpp];
            for px in row_slice.chunks_exact(bpp) {
                let pixel = match (bpp, msb_first) {
                    (4, false) => u32::from_le_bytes([px[0], px[1], px[2], px[3]]),
                    (4, true) => u32::from_be_bytes([px[0], px[1], px[2], px[3]]),
                    (3, false) => u32::from_le_bytes([px[0], px[1], px[2], 0]),
                    (3, true) => u32::from_be_bytes([0, px[0], px[1], px[2]]),
                    (2, false) => u16::from_le_bytes([px[0], px[1]]) as u32,
                    (2, true) => u16::from_be_bytes([px[0], px[1]]) as u32,
                    _ => 0,
                };
                rgb.push(extract_channel(pixel, r_mask));
                rgb.push(extract_channel(pixel, g_mask));
                rgb.push(extract_channel(pixel, b_mask));
            }
        }
        let img = RgbImage::from_raw(width as u32, height as u32, rgb).ok_or_else(|| {
            CaptureError::Failed("Failed to construct captured image".to_string())
        })?;
        encode_rgb_jpeg(img, max_width, quality, Some(source.name.clone()))
    }

    fn random_token(prefix: &str) -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        format!("{prefix}_{}_{nanos}", std::process::id())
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
        let mut opts1: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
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
            portal_call(&conn, "SelectSources", &(&session_path, opts2), &req2).await?;

            let (tok3, req3) = make_req("start");
            let mut opts3: std::collections::HashMap<&str, Variant<'_>> =
                std::collections::HashMap::new();
            opts3.insert("handle_token", Variant::from(tok3.as_str()));
            let res3 = portal_call(&conn, "Start", &(&session_path, "", opts3), &req3).await?;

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
        let mut opts1: std::collections::HashMap<&str, Variant<'_>> =
            std::collections::HashMap::new();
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
            let mut opts2: std::collections::HashMap<&str, Variant<'_>> =
                std::collections::HashMap::new();
            opts2.insert("handle_token", Variant::from(tok2.as_str()));
            opts2.insert("types", Variant::from(3u32));
            opts2.insert("multiple", Variant::from(false));
            portal_call(&conn, "SelectSources", &(&session_path, opts2), &req2).await?;

            let (tok3, req3) = make_req("s_start");
            let mut opts3: std::collections::HashMap<&str, Variant<'_>> =
                std::collections::HashMap::new();
            opts3.insert("handle_token", Variant::from(tok3.as_str()));
            let res3 = portal_call(&conn, "Start", &(&session_path, "", opts3), &req3).await?;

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
            let source_label = Some(format!("Portal Stream #{node_id}"));
            loop {
                let n = stdout.read(&mut chunk).await.map_err(|e| {
                    CaptureError::Failed(format!("PipeWire stream read error: {e}"))
                })?;
                if n == 0 {
                    return Err(CaptureError::SourceGone);
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 2 * 1024 * 1024 {
                    buf.clear();
                    continue;
                }
                while let Some(soi) = buf.windows(2).position(|w| w == [0xFF, 0xD8]) {
                    if soi > 0 {
                        buf.drain(..soi);
                    }
                    if let Some(eoi_rel) = buf[2..].windows(2).position(|w| w == [0xFF, 0xD9]) {
                        let end = 2 + eoi_rel + 2;
                        let jpeg = buf[..end].to_vec();
                        buf.drain(..end);
                        if let Ok(frame) = encode_raw_jpeg_bytes(&jpeg, source_label.clone()) {
                            if !on_frame(frame) {
                                return Ok(());
                            }
                        }
                    } else {
                        break;
                    }
                }
            }
        }
        .await;

        guard.close().await;
        result
    }

    pub async fn capture_frame(
        source: Option<&DisplaySource>,
        max_width: u32,
        quality: u8,
    ) -> Result<CapturedFrame, CaptureError> {
        if let Some(src) = source.filter(|s| s.id != "portal-stream") {
            let owned = src.clone();
            tokio::task::spawn_blocking(move || capture_x11_frame(&owned, max_width, quality))
                .await
                .map_err(|e| CaptureError::Failed(e.to_string()))?
        } else {
            capture_wayland_portal_frame(max_width, quality).await
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::path::PathBuf;
    use std::process::Stdio;
    use std::time::Duration;

    struct TempFileGuard(PathBuf);
    impl Drop for TempFileGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    pub fn list_sources(kind: &str) -> Result<Vec<DisplaySource>, CaptureError> {
        if kind == "screen" {
            Ok(vec![DisplaySource {
                kind: "screen".to_string(),
                id: "display-1".to_string(),
                name: "Main Display".to_string(),
                bounds: None,
            }])
        } else {
            Ok(Vec::new())
        }
    }

    pub async fn capture_frame(
        source: Option<&DisplaySource>,
        max_width: u32,
        quality: u8,
    ) -> Result<CapturedFrame, CaptureError> {
        let tmp = std::env::temp_dir().join(format!(
            "rc-native-shot-{}-{}.jpg",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _cleanup = TempFileGuard(tmp.clone());
        let path_str = tmp.to_string_lossy().into_owned();
        let mut cmd = tokio::process::Command::new("/usr/sbin/screencapture");
        cmd.args(["-x", "-t", "jpg", &path_str])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let status = tokio::time::timeout(Duration::from_secs(15), cmd.status())
            .await
            .map_err(|_| CaptureError::Failed("screencapture timed out".to_string()))?
            .map_err(|e| CaptureError::Failed(format!("screencapture failed: {e}")))?;
        if !status.success() {
            return Err(CaptureError::Denied(
                "Screen recording permission required".to_string(),
            ));
        }
        let raw = tokio::fs::read(&tmp)
            .await
            .map_err(|e| CaptureError::Failed(format!("Read capture failed: {e}")))?;
        let name = source
            .map(|s| s.name.clone())
            .or_else(|| Some("Main Display".to_string()));
        tokio::task::spawn_blocking(move || {
            let img = image::load_from_memory(&raw)
                .map_err(|e| CaptureError::Failed(format!("Decode capture failed: {e}")))?
                .to_rgb8();
            encode_rgb_jpeg(img, max_width, quality, name)
        })
        .await
        .map_err(|e| CaptureError::Failed(e.to_string()))?
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    use std::time::Duration;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub fn list_sources(kind: &str) -> Result<Vec<DisplaySource>, CaptureError> {
        if kind == "screen" {
            Ok(vec![DisplaySource {
                kind: "screen".to_string(),
                id: "display-1".to_string(),
                name: "Primary Display".to_string(),
                bounds: None,
            }])
        } else {
            Ok(Vec::new())
        }
    }

    pub async fn capture_frame(
        source: Option<&DisplaySource>,
        max_width: u32,
        quality: u8,
    ) -> Result<CapturedFrame, CaptureError> {
        let script = r#"
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class DpiHelper { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[DpiHelper]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()
[Convert]::ToBase64String($ms.ToArray())
"#;
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let ps_exe = format!(r"{sys_root}\System32\WindowsPowerShell\v1.0\powershell.exe");
        let mut cmd = tokio::process::Command::new(ps_exe);
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .kill_on_drop(true);
        let out = tokio::time::timeout(Duration::from_secs(15), cmd.output())
            .await
            .map_err(|_| CaptureError::Failed("Windows screen capture timed out".to_string()))?
            .map_err(|e| CaptureError::Failed(format!("PowerShell capture failed: {e}")))?;
        if !out.status.success() {
            return Err(CaptureError::Failed(
                "Windows screen capture failed".to_string(),
            ));
        }
        let b64 = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let name = source
            .map(|s| s.name.clone())
            .or_else(|| Some("Primary Display".to_string()));
        tokio::task::spawn_blocking(move || {
            let raw = BASE64
                .decode(&b64)
                .map_err(|e| CaptureError::Failed(format!("Decode base64 failed: {e}")))?;
            let img = image::load_from_memory(&raw)
                .map_err(|e| CaptureError::Failed(format!("Decode capture failed: {e}")))?
                .to_rgb8();
            encode_rgb_jpeg(img, max_width, quality, name)
        })
        .await
        .map_err(|e| CaptureError::Failed(e.to_string()))?
    }
}

pub fn list_sources(kind: &str) -> Result<Vec<DisplaySource>, CaptureError> {
    platform::list_sources(kind)
}

pub async fn capture_frame(
    source: Option<&DisplaySource>,
    max_width: u32,
    quality: u8,
) -> Result<CapturedFrame, CaptureError> {
    platform::capture_frame(source, max_width, quality).await
}

#[cfg(target_os = "linux")]
pub async fn stream_wayland_portal<F>(
    max_width: u32,
    quality: u8,
    fps: u32,
    on_frame: F,
) -> Result<(), CaptureError>
where
    F: FnMut(CapturedFrame) -> bool,
{
    platform::stream_wayland_portal(max_width, quality, fps, on_frame).await
}

#[cfg(not(target_os = "linux"))]
pub async fn stream_wayland_portal<F>(
    _max_width: u32,
    _quality: u8,
    _fps: u32,
    _on_frame: F,
) -> Result<(), CaptureError>
where
    F: FnMut(CapturedFrame) -> bool,
{
    Err(CaptureError::Failed(
        "Wayland portal is Linux-only".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_scales_synthetic_frame_to_jpeg() {
        let mut img = RgbImage::new(800, 600);
        for (x, y, p) in img.enumerate_pixels_mut() {
            *p = image::Rgb([(x % 256) as u8, (y % 256) as u8, 128]);
        }
        let frame = encode_rgb_jpeg(img, 480, 75, Some("Test Window".into())).unwrap();
        assert_eq!(frame.width, 480);
        assert_eq!(frame.height, 360);
        assert!(frame.data_url.starts_with("data:image/jpeg;base64,"));
        assert!(frame.jpeg_bytes > 100);
        assert_eq!(frame.source_name.as_deref(), Some("Test Window"));
    }
}
