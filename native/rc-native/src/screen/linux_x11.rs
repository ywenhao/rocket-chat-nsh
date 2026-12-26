use std::collections::HashSet;
use std::sync::Mutex;

use image::RgbImage;
use x11rb::connection::Connection;
use x11rb::errors::{ConnectionError, ReplyError};
use x11rb::protocol::randr::ConnectionExt as RandrExt;
use x11rb::protocol::xproto::{
    AtomEnum, ConnectionExt as XprotoExt, ImageFormat, ImageOrder, MapState, Visualtype, Window,
};

use x11rb::rust_connection::RustConnection;

use super::{CaptureError, CapturedFrame, DisplaySource, encode_rgb_jpeg};

fn map_conn_err(e: ConnectionError) -> CaptureError {
    CaptureError::ConnectionLost(format!("X11 connection error: {e}"))
}

fn map_reply_err(e: ReplyError) -> CaptureError {
    match e {
        ReplyError::ConnectionError(ce) => map_conn_err(ce),
        ReplyError::X11Error(_) => CaptureError::SourceGone,
    }
}

#[derive(Clone, Copy)]
struct X11Atoms {
    net_client_stack: u32,
    net_client_list: u32,
    net_wm_name: u32,
    utf8_string: u32,
    net_wm_type: u32,
    net_wm_state: u32,
    type_dock: u32,
    type_desktop: u32,
    state_hidden: u32,
}

struct X11Session {
    display: String,
    conn: RustConnection,
    screen_num: usize,
    atoms: X11Atoms,
}

fn intern_x11_atoms(conn: &RustConnection) -> Result<X11Atoms, CaptureError> {
    let c_stack = conn
        .intern_atom(false, b"_NET_CLIENT_LIST_STACKING")
        .map_err(map_conn_err)?;
    let c_list = conn
        .intern_atom(false, b"_NET_CLIENT_LIST")
        .map_err(map_conn_err)?;
    let c_wm_name = conn
        .intern_atom(false, b"_NET_WM_NAME")
        .map_err(map_conn_err)?;
    let c_utf8 = conn
        .intern_atom(false, b"UTF8_STRING")
        .map_err(map_conn_err)?;
    let c_wm_type = conn
        .intern_atom(false, b"_NET_WM_WINDOW_TYPE")
        .map_err(map_conn_err)?;
    let c_wm_state = conn
        .intern_atom(false, b"_NET_WM_STATE")
        .map_err(map_conn_err)?;
    let c_dock = conn
        .intern_atom(false, b"_NET_WM_WINDOW_TYPE_DOCK")
        .map_err(map_conn_err)?;
    let c_desktop = conn
        .intern_atom(false, b"_NET_WM_WINDOW_TYPE_DESKTOP")
        .map_err(map_conn_err)?;
    let c_hidden = conn
        .intern_atom(false, b"_NET_WM_STATE_HIDDEN")
        .map_err(map_conn_err)?;

    Ok(X11Atoms {
        net_client_stack: c_stack.reply().map_err(map_reply_err)?.atom,
        net_client_list: c_list.reply().map_err(map_reply_err)?.atom,
        net_wm_name: c_wm_name.reply().map_err(map_reply_err)?.atom,
        utf8_string: c_utf8.reply().map_err(map_reply_err)?.atom,
        net_wm_type: c_wm_type.reply().map_err(map_reply_err)?.atom,
        net_wm_state: c_wm_state.reply().map_err(map_reply_err)?.atom,
        type_dock: c_dock.reply().map_err(map_reply_err)?.atom,
        type_desktop: c_desktop.reply().map_err(map_reply_err)?.atom,
        state_hidden: c_hidden.reply().map_err(map_reply_err)?.atom,
    })
}

fn connect_x11_session(display: String) -> Result<X11Session, CaptureError> {
    let (conn, screen_num) = RustConnection::connect(None)
        .map_err(|e| CaptureError::Failed(format!("X11 connect failed: {e}")))?;
    let atoms = intern_x11_atoms(&conn)?;
    Ok(X11Session {
        display,
        conn,
        screen_num,
        atoms,
    })
}

static X11_CONN: Mutex<Option<X11Session>> = Mutex::new(None);

fn with_x11_conn<T, F>(mut f: F) -> Result<T, CaptureError>
where
    F: FnMut(&X11Session) -> Result<T, CaptureError>,
{
    let display = std::env::var("DISPLAY").unwrap_or_default();
    let mut guard = X11_CONN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if guard
        .as_ref()
        .is_some_and(|session| session.display != display)
    {
        *guard = None;
    }

    if guard.is_none() {
        *guard = Some(connect_x11_session(display.clone())?);
    }

    match f(guard.as_ref().unwrap()) {
        Ok(val) => Ok(val),
        Err(CaptureError::ConnectionLost(_)) => {
            *guard = None;
            *guard = Some(connect_x11_session(display)?);
            f(guard.as_ref().unwrap())
        }
        Err(err) => Err(err),
    }
}

fn is_x11_session() -> bool {
    let session = std::env::var("XDG_SESSION_TYPE")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let wayland = std::env::var("WAYLAND_DISPLAY").unwrap_or_default();
    let display = std::env::var("DISPLAY").unwrap_or_default();
    !display.is_empty() && wayland.is_empty() && (session == "x11" || session.is_empty())
}

fn clean_window_name(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }

    let text = String::from_utf8_lossy(bytes)
        .trim_matches('\0')
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(150)
        .collect::<String>();
    if text.is_empty() { None } else { Some(text) }
}

fn get_u32_list(conn: &RustConnection, win: Window, atom: u32) -> Vec<u32> {
    conn.get_property(false, win, atom, AtomEnum::ANY, 0, 1024)
        .ok()
        .and_then(|c| c.reply().ok())
        .and_then(|r| r.value32().map(|it| it.collect::<Vec<_>>()))
        .unwrap_or_default()
}

struct ChannelSpec {
    mask: u32,
    shift: u32,
    max_val: u64,
}

impl ChannelSpec {
    fn from_mask(mask: u32) -> Self {
        if mask == 0 {
            return Self {
                mask: 0,
                shift: 0,
                max_val: 1,
            };
        }

        let shift = mask.trailing_zeros();
        let max_val = (mask >> shift).max(1) as u64;
        Self {
            mask,
            shift,
            max_val,
        }
    }

    #[inline]
    fn extract(&self, pixel: u32) -> u8 {
        if self.mask == 0 {
            return 0;
        }

        let raw = ((pixel & self.mask) >> self.shift) as u64;
        if self.max_val == 255 {
            raw as u8
        } else {
            ((raw * 255 + (self.max_val / 2)) / self.max_val) as u8
        }
    }
}

fn downscale_32bpp_to_rgb(
    data: &[u8],
    stride: usize,
    w: usize,
    h: usize,
    dst_w: usize,
    dst_h: usize,
    r_idx: usize,
    g_idx: usize,
    b_idx: usize,
) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(dst_w * dst_h * 3);

    for dy in 0..dst_h {
        let y0 = dy * h / dst_h;
        let y1 = ((dy + 1) * h / dst_h).max(y0 + 1).min(h);

        for dx in 0..dst_w {
            let x0 = dx * w / dst_w;
            let x1 = ((dx + 1) * w / dst_w).max(x0 + 1).min(w);
            let mut sr = 0u64;
            let mut sg = 0u64;
            let mut sb = 0u64;
            let count = ((y1 - y0) * (x1 - x0)) as u64;

            for sy in y0..y1 {
                let row = &data[sy * stride + x0 * 4..sy * stride + x1 * 4];
                for px in row.chunks_exact(4) {
                    sr += px[r_idx] as u64;
                    sg += px[g_idx] as u64;
                    sb += px[b_idx] as u64;
                }
            }

            let half = count / 2;
            rgb.push(((sr + half) / count) as u8);
            rgb.push(((sg + half) / count) as u8);
            rgb.push(((sb + half) / count) as u8);
        }
    }

    rgb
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

    with_x11_conn(|session| list_sources_on_conn(session, kind))
}

fn list_sources_on_conn(
    session: &X11Session,
    kind: &str,
) -> Result<Vec<DisplaySource>, CaptureError> {
    let conn = &session.conn;
    let screen_num = session.screen_num;
    let atoms = session.atoms;
    let screen = &conn.setup().roots[screen_num];
    let root = screen.root;

    if kind == "screen" {
        let mut out = Vec::new();

        match conn.randr_get_monitors(root, true) {
            Ok(cookie) => match cookie.reply() {
                Ok(reply) => {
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
                Err(ReplyError::ConnectionError(ce)) => return Err(map_conn_err(ce)),
                Err(ReplyError::X11Error(_)) => {}
            },
            Err(ConnectionError::UnsupportedExtension) => {}
            Err(ce) => return Err(map_conn_err(ce)),
        }

        if out.is_empty() {
            let geom = conn
                .get_geometry(root)
                .map_err(map_conn_err)?
                .reply()
                .map_err(map_reply_err)?;
            let w = geom.width as i32;
            let h = geom.height as i32;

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

    let mut ids = get_u32_list(conn, root, atoms.net_client_stack);

    if ids.is_empty() {
        ids = get_u32_list(conn, root, atoms.net_client_list);
    }

    ids.reverse();

    let mut seen = HashSet::new();
    let mut pending = Vec::new();

    // Pipeline all window queries in one flush before reading replies.
    for win in ids.into_iter().take(120) {
        if win == 0 || !seen.insert(win) {
            continue;
        }

        let attrs_c = conn.get_window_attributes(win).ok();
        let types_c = conn
            .get_property(false, win, atoms.net_wm_type, AtomEnum::ANY, 0, 1024)
            .ok();
        let states_c = conn
            .get_property(false, win, atoms.net_wm_state, AtomEnum::ANY, 0, 1024)
            .ok();
        let geom_c = conn.get_geometry(win).ok();
        let net_name_c = conn
            .get_property(false, win, atoms.net_wm_name, atoms.utf8_string, 0, 256)
            .ok();
        let wm_name_c = conn
            .get_property(false, win, AtomEnum::WM_NAME, AtomEnum::STRING, 0, 256)
            .ok();
        pending.push((
            win, attrs_c, types_c, states_c, geom_c, net_name_c, wm_name_c,
        ));
    }

    let mut windows = Vec::new();

    for (win, attrs_c, types_c, states_c, geom_c, net_name_c, wm_name_c) in pending {
        let Some(attrs) = attrs_c.and_then(|c| c.reply().ok()) else {
            continue;
        };

        if attrs.map_state != MapState::VIEWABLE {
            continue;
        }

        let types: Vec<u32> = types_c
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect()))
            .unwrap_or_default();

        if types.contains(&atoms.type_dock) || types.contains(&atoms.type_desktop) {
            continue;
        }

        let states: Vec<u32> = states_c
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect()))
            .unwrap_or_default();

        if states.contains(&atoms.state_hidden) {
            continue;
        }

        let Some(geom) = geom_c.and_then(|c| c.reply().ok()) else {
            continue;
        };

        if geom.width < 2 || geom.height < 2 {
            continue;
        }

        let name = net_name_c
            .and_then(|c| c.reply().ok())
            .and_then(|r| clean_window_name(&r.value))
            .or_else(|| {
                wm_name_c
                    .and_then(|c| c.reply().ok())
                    .and_then(|r| clean_window_name(&r.value))
            });

        if let Some(name) = name {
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

struct RawX11Capture {
    data: Vec<u8>,
    width: usize,
    height: usize,
    bpp: usize,
    stride: usize,
    msb_first: bool,
    r_mask: u32,
    g_mask: u32,
    b_mask: u32,
}

pub fn capture_x11_frame(
    source: &DisplaySource,
    max_width: u32,
    quality: u8,
) -> Result<CapturedFrame, CaptureError> {
    let raw = with_x11_conn(|session| fetch_x11_pixels_on_conn(session, source))?;
    encode_x11_capture(raw, source, max_width, quality)
}

fn fetch_x11_pixels_on_conn(
    session: &X11Session,
    source: &DisplaySource,
) -> Result<RawX11Capture, CaptureError> {
    let conn = &session.conn;
    let screen_num = session.screen_num;
    let screen = &conn.setup().roots[screen_num];
    let root = screen.root;
    let root_geom = conn
        .get_geometry(root)
        .map_err(map_conn_err)?
        .reply()
        .map_err(map_reply_err)?;
    let root_w = root_geom.width as i32;
    let root_h = root_geom.height as i32;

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

        let attrs_c = conn.get_window_attributes(win_id).map_err(map_conn_err)?;
        let geom_c = conn.get_geometry(win_id).map_err(map_conn_err)?;
        let trans_c = conn
            .translate_coordinates(win_id, root, 0, 0)
            .map_err(map_conn_err)?;

        let attrs = attrs_c.reply().map_err(map_reply_err)?;
        if attrs.map_state != MapState::VIEWABLE {
            return Err(CaptureError::SourceGone);
        }

        let geom = geom_c.reply().map_err(map_reply_err)?;
        if geom.width < 2 || geom.height < 2 {
            return Err(CaptureError::SourceGone);
        }

        // Intersect window bounds with root screen so partially off-screen windows never BadMatch.
        let trans = trans_c.reply().map_err(map_reply_err)?;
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
        .map_err(map_conn_err)?
        .reply()
        .map_err(map_reply_err)?;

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
    let visual = find_visual(conn, screen_num, reply.visual);
    let (r_mask, g_mask, b_mask) = visual
        .map(|v| (v.red_mask, v.green_mask, v.blue_mask))
        .unwrap_or((0x00FF_0000, 0x0000_FF00, 0x0000_00FF));

    Ok(RawX11Capture {
        data: reply.data,
        width: w,
        height: h,
        bpp,
        stride,
        msb_first,
        r_mask,
        g_mask,
        b_mask,
    })
}

fn encode_x11_capture(
    raw: RawX11Capture,
    source: &DisplaySource,
    max_width: u32,
    quality: u8,
) -> Result<CapturedFrame, CaptureError> {
    let w = raw.width;
    let h = raw.height;
    let width = w as u32;
    let height = h as u32;
    let stride = raw.stride;
    let bpp = raw.bpp;
    let msb_first = raw.msb_first;
    let (r_mask, g_mask, b_mask) = (raw.r_mask, raw.g_mask, raw.b_mask);

    let fast_32_order = if bpp == 4 && !msb_first {
        if (r_mask, g_mask, b_mask) == (0x00FF_0000, 0x0000_FF00, 0x0000_00FF) {
            Some((2usize, 1usize, 0usize))
        } else if (r_mask, g_mask, b_mask) == (0x0000_00FF, 0x0000_FF00, 0x00FF_0000) {
            Some((0usize, 1usize, 2usize))
        } else {
            None
        }
    } else {
        None
    };

    if let Some((ri, gi, bi)) = fast_32_order {
        if width > max_width && max_width >= 64 {
            let dst_w = max_width as usize;
            let dst_h = ((h as u64 * max_width as u64) / w.max(1) as u64).max(1) as usize;
            let rgb = downscale_32bpp_to_rgb(&raw.data, stride, w, h, dst_w, dst_h, ri, gi, bi);
            let img = RgbImage::from_raw(dst_w as u32, dst_h as u32, rgb).ok_or_else(|| {
                CaptureError::Failed("Failed to construct captured image".to_string())
            })?;
            return encode_rgb_jpeg(img, max_width, quality, Some(source.name.clone()));
        }

        let mut rgb = Vec::with_capacity(w * h * 3);
        for row_idx in 0..h {
            let row_slice = &raw.data[row_idx * stride..row_idx * stride + w * 4];
            for px in row_slice.chunks_exact(4) {
                rgb.push(px[ri]);
                rgb.push(px[gi]);
                rgb.push(px[bi]);
            }
        }

        let img = RgbImage::from_raw(width, height, rgb).ok_or_else(|| {
            CaptureError::Failed("Failed to construct captured image".to_string())
        })?;
        return encode_rgb_jpeg(img, max_width, quality, Some(source.name.clone()));
    }

    let r_spec = ChannelSpec::from_mask(r_mask);
    let g_spec = ChannelSpec::from_mask(g_mask);
    let b_spec = ChannelSpec::from_mask(b_mask);
    let mut rgb = Vec::with_capacity(w * h * 3);

    for row_idx in 0..h {
        let row_slice = &raw.data[row_idx * stride..row_idx * stride + w * bpp];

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

            rgb.push(r_spec.extract(pixel));
            rgb.push(g_spec.extract(pixel));
            rgb.push(b_spec.extract(pixel));
        }
    }

    let img = RgbImage::from_raw(width, height, rgb)
        .ok_or_else(|| CaptureError::Failed("Failed to construct captured image".to_string()))?;
    encode_rgb_jpeg(img, max_width, quality, Some(source.name.clone()))
}
