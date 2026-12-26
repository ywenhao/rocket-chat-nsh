use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use rustls::pki_types::ServerName;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader as TokioBufReader};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use url::Url;

use super::verify::{CaptureOutcome, build_tls_config, parse_certificate_info};
use super::{CONNECT_TIMEOUT, InspectedCertificate, ProxyConfig, SiteTlsConfig, TransportStream};

pub(super) fn proxy_auth_header(proxy: &ProxyConfig) -> Option<String> {
    let user = proxy.username.as_deref().unwrap_or("");
    let pass = proxy.password.as_deref().unwrap_or("");

    if user.is_empty() && pass.is_empty() {
        return None;
    }

    let token = BASE64.encode(format!("{user}:{pass}"));
    Some(format!("Basic {token}"))
}

pub(super) const MAX_HEADER_BYTES: usize = 64 * 1024;

pub(super) fn url_hosts(parsed: &Url) -> Result<(String, String), String> {
    let header_host = parsed
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?
        .to_string();
    if header_host.bytes().any(|b| b <= 0x20 || b == 0x7F) {
        return Err("Invalid host characters".to_string());
    }

    let connect_host = match parsed.host() {
        Some(url::Host::Ipv6(ip)) => ip.to_string(),
        Some(url::Host::Ipv4(ip)) => ip.to_string(),
        Some(url::Host::Domain(d)) => d.to_string(),
        None => return Err("URL missing host".to_string()),
    };

    Ok((connect_host, header_host))
}

pub(super) fn server_name_from_host(connect_host: &str) -> Result<ServerName<'static>, String> {
    if let Ok(ip) = connect_host.parse::<std::net::IpAddr>() {
        return Ok(ServerName::IpAddress(ip.into()));
    }

    ServerName::try_from(connect_host.to_string())
        .map_err(|_| format!("Invalid TLS host name: {connect_host}"))
}

pub(super) fn is_valid_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            matches!(
                b,
                b'!' | b'#' | b'$' | b'%' | b'&' | b'\'' | b'*' | b'+' | b'-' | b'.' | b'^'
                    | b'_' | b'`' | b'|' | b'~' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z'
            )
        })
}

pub(super) async fn read_line_limited<R: AsyncRead + Unpin>(
    reader: &mut TokioBufReader<R>,
    max_len: usize,
) -> Result<Option<String>, String> {
    use tokio::io::AsyncBufReadExt;
    let mut buf = Vec::new();

    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|e| format!("HTTP read failed: {e}"))?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }

            return Ok(Some(String::from_utf8_lossy(&buf).into_owned()));
        }

        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;

            if buf.len().saturating_add(take) > max_len {
                return Err("HTTP header line exceeded limit".to_string());
            }

            buf.extend_from_slice(&available[..take]);
            reader.consume(take);

            return Ok(Some(String::from_utf8_lossy(&buf).into_owned()));
        }

        let len = available.len();

        if buf.len().saturating_add(len) > max_len {
            return Err("HTTP header line exceeded limit".to_string());
        }

        buf.extend_from_slice(available);
        reader.consume(len);
    }
}

async fn read_connect_headers(stream: &mut TransportStream) -> Result<u16, String> {
    let mut buf = Vec::with_capacity(256);
    let mut byte = [0u8; 1];

    loop {
        let n = stream
            .read(&mut byte)
            .await
            .map_err(|e| format!("Proxy CONNECT read failed: {e}"))?;
        if n == 0 {
            return Err("Proxy closed connection during CONNECT".to_string());
        }

        buf.push(byte[0]);

        if buf.len() > MAX_HEADER_BYTES {
            return Err("Proxy CONNECT response headers too large".to_string());
        }

        if buf.ends_with(b"\r\n\r\n") || buf.ends_with(b"\n\n") {
            break;
        }
    }

    let text = String::from_utf8_lossy(&buf);
    let first_line = text.lines().next().unwrap_or("");
    let status_code = first_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    Ok(status_code)
}

async fn connect_proxy_transport(
    proxy: &ProxyConfig,
    tls_for_proxy: &SiteTlsConfig,
) -> Result<TransportStream, String> {
    let parsed = Url::parse(proxy.url.trim()).map_err(|e| format!("Invalid proxy URL: {e}"))?;
    let scheme = parsed.scheme();

    if scheme != "http" && scheme != "https" {
        return Err(format!("Unsupported proxy scheme: {scheme}"));
    }

    let (proxy_connect_host, _) = url_hosts(&parsed)?;
    let proxy_port = parsed.port_or_known_default().unwrap_or(8080);

    let tcp = timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((proxy_connect_host.as_str(), proxy_port)),
    )
    .await
    .map_err(|_| "Proxy connection timed out".to_string())?
    .map_err(|e| format!("Proxy connection failed: {e}"))?;
    let _ = tcp.set_nodelay(true);

    if scheme == "https" {
        let mut proxy_tls = SiteTlsConfig::default();
        proxy_tls.trusted_pems = tls_for_proxy.trusted_pems.clone();
        proxy_tls.revoked_fingerprints = tls_for_proxy.revoked_fingerprints.clone();
        proxy_tls.skip_system_roots = tls_for_proxy.skip_system_roots;
        let (cfg, _) = build_tls_config(&proxy_tls, false).await?;
        let connector = TlsConnector::from(cfg);
        let server_name = server_name_from_host(&proxy_connect_host)?;
        let tls_stream = timeout(
            CONNECT_TIMEOUT,
            connector.connect(server_name, TransportStream::Plain(tcp)),
        )
        .await
        .map_err(|_| "Proxy TLS handshake timed out".to_string())?
        .map_err(|e| format!("Proxy TLS handshake failed: {e}"))?;

        Ok(TransportStream::Tls(Box::new(tls_stream)))
    } else {
        Ok(TransportStream::Plain(tcp))
    }
}

async fn connect_via_proxy(
    proxy: &ProxyConfig,
    target_header_host: &str,
    target_port: u16,
    tls_for_proxy: &SiteTlsConfig,
) -> Result<TransportStream, String> {
    if target_header_host.bytes().any(|b| b <= 0x20 || b == 0x7F) {
        return Err("Invalid proxy CONNECT target host".to_string());
    }

    let mut stream = connect_proxy_transport(proxy, tls_for_proxy).await?;

    let mut connect_req = format!(
        "CONNECT {target_header_host}:{target_port} HTTP/1.1\r\nHost: {target_header_host}:{target_port}\r\nProxy-Connection: Keep-Alive\r\n"
    );

    if let Some(auth) = proxy_auth_header(proxy) {
        connect_req.push_str(&format!("Proxy-Authorization: {auth}\r\n"));
    }

    connect_req.push_str("\r\n");

    timeout(CONNECT_TIMEOUT, async {
        stream
            .write_all(connect_req.as_bytes())
            .await
            .map_err(|e| format!("Proxy CONNECT write failed: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("Proxy CONNECT flush failed: {e}"))?;
        let status_code = read_connect_headers(&mut stream).await?;

        if status_code == 407 {
            return Err("PROXY_AUTH_REQUIRED".to_string());
        }

        if !(200..300).contains(&status_code) {
            return Err(format!("Proxy CONNECT refused with HTTP {status_code}"));
        }

        Ok::<(), String>(())
    })
    .await
    .map_err(|_| "Proxy CONNECT timed out".to_string())??;

    Ok(stream)
}

pub(super) async fn open_target_stream(
    connect_host: &str,
    header_host: &str,
    port: u16,
    use_tls: bool,
    use_connect: bool,
    tls: &SiteTlsConfig,
    inspect_only: bool,
) -> Result<(TransportStream, Option<Arc<Mutex<CaptureOutcome>>>), String> {
    let base = if let Some(proxy) = tls.proxy.as_ref().filter(|p| !p.url.trim().is_empty()) {
        if use_tls || use_connect {
            connect_via_proxy(proxy, header_host, port, tls).await?
        } else {
            connect_proxy_transport(proxy, tls).await?
        }
    } else {
        let tcp = timeout(CONNECT_TIMEOUT, TcpStream::connect((connect_host, port)))
            .await
            .map_err(|_| "Connection timed out".to_string())?
            .map_err(|e| format!("Connection failed: {e}"))?;
        let _ = tcp.set_nodelay(true);
        TransportStream::Plain(tcp)
    };

    if !use_tls {
        return Ok((base, None));
    }

    let (cfg, outcome) = build_tls_config(tls, inspect_only).await?;
    let connector = TlsConnector::from(cfg);
    let server_name = server_name_from_host(connect_host)?;
    let tls_stream = timeout(CONNECT_TIMEOUT, connector.connect(server_name, base))
        .await
        .map_err(|_| "TLS handshake timed out".to_string())?
        .map_err(|e| format!("TLS handshake failed: {e}"))?;
    Ok((TransportStream::Tls(Box::new(tls_stream)), outcome))
}

pub async fn inspect_certificate(
    url_str: &str,
    tls: &SiteTlsConfig,
) -> Result<InspectedCertificate, String> {
    let parsed = Url::parse(url_str).map_err(|e| format!("Invalid URL: {e}"))?;

    if parsed.scheme() != "https" && parsed.scheme() != "wss" {
        return Err("Only HTTPS/WSS URLs carry a TLS certificate".to_string());
    }

    let (connect_host, header_host) = url_hosts(&parsed)?;
    let port = parsed.port_or_known_default().unwrap_or(443);

    let (mut stream, outcome_opt) =
        open_target_stream(&connect_host, &header_host, port, true, true, tls, true).await?;
    let _ = stream.shutdown().await;
    let outcome = outcome_opt.ok_or_else(|| "Missing TLS verification outcome".to_string())?;
    let guard = outcome
        .lock()
        .map_err(|_| "TLS outcome lock poisoned".to_string())?;
    let der = guard
        .leaf_der
        .as_deref()
        .ok_or_else(|| "Peer did not present a TLS certificate".to_string())?;

    let mut info = parse_certificate_info(&connect_host, port, der, &tls.revoked_fingerprints)?;
    info.verified = guard.verified && !info.expired && !info.not_yet_valid && !info.revoked;
    info.trust_source = if info.verified {
        guard.trust_source.clone()
    } else {
        "untrusted".to_string()
    };

    info.error = if info.verified {
        None
    } else if info.revoked {
        Some("Certificate revoked".to_string())
    } else if info.expired {
        Some("Certificate expired".to_string())
    } else if info.not_yet_valid {
        Some("Certificate not yet valid".to_string())
    } else {
        guard
            .error
            .clone()
            .or_else(|| Some("Untrusted certificate".to_string()))
    };

    Ok(info)
}
