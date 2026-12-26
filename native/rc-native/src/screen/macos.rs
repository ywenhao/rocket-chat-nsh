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

    let name = source
        .map(|s| s.name.clone())
        .or_else(|| Some("Main Display".to_string()));
    let path_for_read = tmp.clone();
    tokio::task::spawn_blocking(move || {
        let raw = std::fs::read(&path_for_read)
            .map_err(|e| CaptureError::Failed(format!("Read capture failed: {e}")))?;
        let _ = std::fs::remove_file(&path_for_read);
        let img = image::load_from_memory_with_format(&raw, image::ImageFormat::Jpeg)
            .map_err(|e| CaptureError::Failed(format!("Decode capture failed: {e}")))?
            .to_rgb8();
        encode_rgb_jpeg(img, max_width, quality, name)
    })
    .await
    .map_err(|e| CaptureError::Failed(e.to_string()))?
}
