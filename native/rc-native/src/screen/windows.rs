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
