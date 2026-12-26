#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "linux")]
mod linux_wayland;

#[cfg(target_os = "linux")]
mod linux_x11;

#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "windows")]
use windows as platform;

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
    ConnectionLost(String),
    Failed(String),
}

impl std::fmt::Display for CaptureError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CaptureError::Cancelled => write!(f, "cancelled"),
            CaptureError::Denied(msg) => write!(f, "denied: {msg}"),
            CaptureError::SourceGone => write!(f, "source-gone"),
            CaptureError::ConnectionLost(msg) => write!(f, "{msg}"),
            CaptureError::Failed(msg) => write!(f, "{msg}"),
        }
    }
}

fn jpeg_data_url(jpeg: &[u8]) -> String {
    const PREFIX: &str = "data:image/jpeg;base64,";
    let b64_len = jpeg.len().div_ceil(3) * 4;
    let mut out = String::with_capacity(PREFIX.len() + b64_len);
    out.push_str(PREFIX);
    BASE64.encode_string(jpeg, &mut out);
    out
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
    let mut jpeg = Vec::with_capacity(((width as usize * height as usize) / 6).max(8192));
    let mut enc = JpegEncoder::new_with_quality(&mut jpeg, quality.clamp(30, 95));
    enc.encode(resized.as_raw(), width, height, ColorType::Rgb8.into())
        .map_err(|e| CaptureError::Failed(format!("JPEG encode failed: {e}")))?;
    if jpeg.len() > 1_048_576 {
        return Err(CaptureError::Failed(
            "Encoded preview frame too large".to_string(),
        ));
    }

    let jpeg_bytes = jpeg.len();
    let data_url = jpeg_data_url(&jpeg);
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

    let (width, height) =
        image::ImageReader::with_format(std::io::Cursor::new(jpeg), image::ImageFormat::Jpeg)
            .into_dimensions()
            .unwrap_or((480, 270));
    Ok(CapturedFrame {
        data_url: jpeg_data_url(jpeg),
        width,
        height,
        jpeg_bytes: jpeg.len(),
        source_name,
    })
}

pub fn encode_raw_jpeg_fast(
    jpeg: &[u8],
    source_name: Option<String>,
) -> Result<CapturedFrame, CaptureError> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return Err(CaptureError::Failed("Invalid JPEG output".to_string()));
    }

    if jpeg.len() > 1_048_576 {
        return Err(CaptureError::Failed("JPEG frame too large".to_string()));
    }

    Ok(CapturedFrame {
        data_url: jpeg_data_url(jpeg),
        width: 0,
        height: 0,
        jpeg_bytes: jpeg.len(),
        source_name,
    })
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
pub fn clear_wayland_restore_token() {
    platform::clear_wayland_restore_token();
}

#[cfg(not(target_os = "linux"))]
pub fn clear_wayland_restore_token() {}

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
