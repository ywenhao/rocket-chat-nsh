use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::{Duration, SystemTime};

use str0m::channel::ChannelId;
use str0m::{IceConnectionState, Rtc};
use tokio::net::UdpSocket;

use super::ControlPacket;

pub(super) fn discover_local_ipv4() -> Option<Ipv4Addr> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;

    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_unspecified() && !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

pub(super) fn parse_stun_target(stun_url: &str) -> Option<String> {
    let trimmed = stun_url.trim();
    let lower = trimmed.to_ascii_lowercase();

    // Only plain UDP `stun:` is supported here; `stuns:` requires TLS over TCP.
    if !lower.starts_with("stun:") {
        return None;
    }

    let after_scheme = &trimmed[5..];
    let authority = after_scheme
        .strip_prefix("//")
        .unwrap_or(after_scheme)
        .split(['?', '#'])
        .next()?
        .trim_end_matches('/');

    if authority.is_empty() {
        return None;
    }

    if authority.starts_with('[') {
        if authority.contains("]:") {
            Some(authority.to_string())
        } else if authority.ends_with(']') {
            Some(format!("{authority}:3478"))
        } else {
            None
        }
    } else if authority.contains(':') {
        Some(authority.to_string())
    } else {
        Some(format!("{authority}:3478"))
    }
}

pub(super) async fn stun_reflexive_addr(socket: &UdpSocket, stun_url: &str) -> Option<SocketAddr> {
    let target = parse_stun_target(stun_url)?;

    let remote = tokio::time::timeout(Duration::from_millis(800), tokio::net::lookup_host(&target))
        .await
        .ok()?
        .ok()?
        .find(|a| a.is_ipv4())?;

    // RFC 5389 STUN Binding Request (20 bytes)
    let mut req = [0u8; 20];
    req[0] = 0x00;
    req[1] = 0x01; // Binding Request
    req[4] = 0x21;
    req[5] = 0x12;
    req[6] = 0xA4;
    req[7] = 0x42; // Magic cookie
    let seed = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_le_bytes();
    req[8..20].copy_from_slice(&seed[..12]);

    socket.send_to(&req, remote).await.ok()?;
    let mut buf = [0u8; 512];
    let deadline = tokio::time::Instant::now() + Duration::from_millis(900);
    let len = loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return None;
        }

        let (n, _) = tokio::time::timeout(remaining, socket.recv_from(&mut buf))
            .await
            .ok()?
            .ok()?;

        if n >= 20 && buf[0] == 0x01 && buf[1] == 0x01 && buf[8..20] == req[8..20] {
            break n;
        }
    };

    let mut offset = 20usize;

    while offset + 4 <= len {
        let attr_type = u16::from_be_bytes([buf[offset], buf[offset + 1]]);
        let attr_len = u16::from_be_bytes([buf[offset + 2], buf[offset + 3]]) as usize;
        offset += 4;

        if offset + attr_len > len {
            break;
        }

        if attr_type == 0x0020 && attr_len >= 8 && buf[offset + 1] == 0x01 {
            // XOR-MAPPED-ADDRESS IPv4
            let xport = u16::from_be_bytes([buf[offset + 2], buf[offset + 3]]) ^ 0x2112;
            let ip = Ipv4Addr::new(
                buf[offset + 4] ^ 0x21,
                buf[offset + 5] ^ 0x12,
                buf[offset + 6] ^ 0xA4,
                buf[offset + 7] ^ 0x42,
            );

            return Some(SocketAddr::new(IpAddr::V4(ip), xport));
        }

        offset += (attr_len + 3) & !3;
    }

    None
}

/// Pure-Rust dual-tone multi-frequency (DTMF) PCM16 mono 8kHz waveform generator.
pub fn synthesize_dtmf_pcm(digit: char, duration_ms: u32) -> Option<Vec<u8>> {
    let (f_low, f_high) = match digit.to_ascii_uppercase() {
        '1' => (697.0_f64, 1209.0_f64),
        '2' => (697.0, 1336.0),
        '3' => (697.0, 1477.0),
        'A' => (697.0, 1633.0),
        '4' => (770.0, 1209.0),
        '5' => (770.0, 1336.0),
        '6' => (770.0, 1477.0),
        'B' => (770.0, 1633.0),
        '7' => (852.0, 1209.0),
        '8' => (852.0, 1336.0),
        '9' => (852.0, 1477.0),
        'C' => (852.0, 1633.0),
        '*' => (941.0, 1209.0),
        '0' => (941.0, 1336.0),
        '#' => (941.0, 1477.0),
        'D' => (941.0, 1633.0),
        _ => return None,
    };

    let sample_rate = 8000.0_f64;
    let samples = ((duration_ms.clamp(50, 600) as f64 / 1000.0) * sample_rate) as usize;
    let mut pcm = Vec::with_capacity(samples * 2);

    for i in 0..samples {
        let t = i as f64 / sample_rate;
        let v = 0.25
            * ((2.0 * std::f64::consts::PI * f_low * t).sin()
                + (2.0 * std::f64::consts::PI * f_high * t).sin());
        let sample = (v * 32767.0).clamp(-32768.0, 32767.0) as i16;
        pcm.extend_from_slice(&sample.to_le_bytes());
    }

    Some(pcm)
}

#[cfg(target_os = "linux")]
pub(super) fn valid_audio_device_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && !name.starts_with('-')
        && !name.ends_with(".monitor")
        && name.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'@' | b'+' | b'~' | b'-')
        })
}

#[cfg(target_os = "linux")]
pub(super) fn valid_camera_node(dev: &str) -> Option<String> {
    let trimmed = dev.trim();

    if trimmed.is_empty() {
        return Some("/dev/video0".to_string());
    }

    let short = trimmed.strip_prefix("/dev/").unwrap_or(trimmed);
    let digits = short.strip_prefix("video")?;

    if !digits.is_empty() && digits.len() <= 3 && digits.bytes().all(|b| b.is_ascii_digit()) {
        return Some(format!("/dev/{short}"));
    }

    None
}

#[cfg(target_os = "linux")]
pub(super) fn play_dtmf_tone_linux(pcm: Vec<u8>, speaker_device: String) {
    tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        let mut cmd = tokio::process::Command::new("/usr/bin/paplay");
        cmd.args(["--raw", "--format=s16le", "--rate=8000", "--channels=1"]);
        let trimmed = speaker_device.trim();

        if valid_audio_device_name(trimmed) {
            cmd.arg(format!("--device={trimmed}"));
        }

        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        if let Ok(mut child) = cmd.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = tokio::time::timeout(Duration::from_secs(2), stdin.write_all(&pcm)).await;
                let _ = tokio::time::timeout(Duration::from_secs(1), stdin.shutdown()).await;
            }

            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        }
    });
}

#[cfg(not(target_os = "linux"))]
pub(super) fn play_dtmf_tone_linux(_pcm: Vec<u8>, _speaker_device: String) {}

pub(super) fn ice_state_label(state: IceConnectionState) -> &'static str {
    match state {
        IceConnectionState::New => "new",
        IceConnectionState::Checking => "checking",
        IceConnectionState::Connected => "connected",
        IceConnectionState::Completed => "completed",
        IceConnectionState::Disconnected => "disconnected",
    }
}

pub(super) fn send_channel_packet(
    rtc: &mut Rtc,
    channel_id: Option<ChannelId>,
    pkt: &ControlPacket,
) {
    let Some(cid) = channel_id else {
        return;
    };

    let Ok(json) = serde_json::to_string(pkt) else {
        return;
    };

    if let Some(mut ch) = rtc.channel(cid) {
        let _ = ch.write(false, json.as_bytes());
    }
}
