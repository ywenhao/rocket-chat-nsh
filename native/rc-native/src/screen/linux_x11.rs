use std::collections::HashSet;

use image::RgbImage;
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as RandrExt;
use x11rb::protocol::xproto::{
    AtomEnum, ConnectionExt as XprotoExt, ImageFormat, ImageOrder, MapState, Visualtype, Window,
};

use x11rb::rust_connection::RustConnection;

use super::{CaptureError, CapturedFrame, DisplaySource, encode_rgb_jpeg};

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

    let img = RgbImage::from_raw(width as u32, height as u32, rgb)
        .ok_or_else(|| CaptureError::Failed("Failed to construct captured image".to_string()))?;
    encode_rgb_jpeg(img, max_width, quality, Some(source.name.clone()))
}
