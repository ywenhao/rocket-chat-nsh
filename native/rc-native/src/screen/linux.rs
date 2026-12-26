pub use super::linux_wayland::{clear_wayland_restore_token, stream_wayland_portal};
pub use super::linux_x11::list_sources;

use super::linux_wayland::capture_wayland_portal_frame;
use super::linux_x11::capture_x11_frame;
use super::{CaptureError, CapturedFrame, DisplaySource};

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
