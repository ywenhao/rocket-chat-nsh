use std::collections::HashMap;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use tokio::fs::OpenOptions;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader as TokioBufReader};
use tokio::sync::mpsc;
use tokio::time::timeout;
use url::Url;

use super::proxy::{
    MAX_HEADER_BYTES, is_valid_header_name, open_target_stream, proxy_auth_header,
    read_line_limited, url_hosts,
};

use super::{
    HttpDownloadParams, HttpDownloadPayload, HttpRequestParams, HttpResponsePayload,
    MAX_INLINE_BASE64_BYTES, MAX_RESPONSE_BYTES,
};

struct ParsedResponseHead {
    status: u16,
    headers: HashMap<String, String>,
    raw_headers: Vec<(String, String)>,
    content_length: Option<u64>,
    chunked: bool,
}

async fn read_response_head<R: AsyncRead + Unpin>(
    reader: &mut TokioBufReader<R>,
) -> Result<ParsedResponseHead, String> {
    loop {
        let status_line = read_line_limited(reader, MAX_HEADER_BYTES)
            .await?
            .ok_or_else(|| "Empty HTTP response".to_string())?;
        let status = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .ok_or_else(|| format!("Malformed HTTP status line: {}", status_line.trim()))?;

        let mut headers = HashMap::<String, String>::new();
        let mut raw_headers = Vec::<(String, String)>::new();
        let mut content_length: Option<u64> = None;
        let mut chunked = false;
        let mut total_hdr_bytes = status_line.len();

        loop {
            let Some(line) = read_line_limited(reader, MAX_HEADER_BYTES).await? else {
                break;
            };

            total_hdr_bytes = total_hdr_bytes.saturating_add(line.len());

            if total_hdr_bytes > MAX_HEADER_BYTES {
                return Err("HTTP response headers exceeded 64 KiB limit".to_string());
            }

            if line == "\r\n" || line == "\n" {
                break;
            }

            if let Some((name, value)) = line.split_once(':') {
                let k = name.trim().to_ascii_lowercase();
                let v = value.trim().to_string();

                if k == "content-length" {
                    let parsed_len = v
                        .parse::<u64>()
                        .map_err(|_| "Invalid Content-Length header".to_string())?;
                    if let Some(prev) = content_length {
                        if prev != parsed_len {
                            return Err("Conflicting Content-Length headers".to_string());
                        }
                    }

                    content_length = Some(parsed_len);
                } else if k == "transfer-encoding" && v.to_ascii_lowercase().contains("chunked") {
                    chunked = true;
                }

                raw_headers.push((k.clone(), v.clone()));

                if k == "set-cookie" {
                    headers.insert(k, v);
                } else if let Some(existing) = headers.get_mut(&k) {
                    existing.push_str(", ");
                    existing.push_str(&v);
                } else {
                    headers.insert(k, v);
                }
            }
        }

        if (100..200).contains(&status) && status != 101 {
            continue;
        }

        return Ok(ParsedResponseHead {
            status,
            headers,
            raw_headers,
            content_length,
            chunked,
        });
    }
}

async fn read_chunked_body<R: AsyncRead + Unpin>(
    reader: &mut TokioBufReader<R>,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();

    loop {
        let Some(size_line) = read_line_limited(reader, MAX_HEADER_BYTES).await? else {
            return Err("Unexpected EOF in chunked body".to_string());
        };

        let hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len =
            usize::from_str_radix(hex, 16).map_err(|_| format!("Invalid chunk length: {hex}"))?;
        if chunk_len == 0 {
            let mut trailer_bytes = 0usize;

            loop {
                let Some(trailer) = read_line_limited(reader, MAX_HEADER_BYTES).await? else {
                    break;
                };

                trailer_bytes = trailer_bytes.saturating_add(trailer.len());

                if trailer_bytes > MAX_HEADER_BYTES {
                    return Err("Chunk trailers too large".to_string());
                }

                if trailer == "\r\n" || trailer == "\n" {
                    break;
                }
            }

            break;
        }

        if body.len().saturating_add(chunk_len) > max_bytes {
            return Err(format!("Response exceeded {max_bytes} byte limit"));
        }

        let start = body.len();
        body.resize(start + chunk_len, 0);
        reader
            .read_exact(&mut body[start..])
            .await
            .map_err(|e| format!("Chunk body read failed: {e}"))?;
        let mut crlf = [0u8; 2];
        reader
            .read_exact(&mut crlf)
            .await
            .map_err(|e| format!("Chunk delimiter read failed: {e}"))?;
        if crlf != *b"\r\n" {
            return Err("Malformed chunk delimiter".to_string());
        }
    }

    Ok(body)
}

async fn stream_chunked_to_writer<R, W, F>(
    reader: &mut TokioBufReader<R>,
    writer: &mut W,
    base_offset: u64,
    max_bytes: u64,
    mut on_chunk: F,
) -> Result<u64, String>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
    F: FnMut(u64),
{
    let mut written = 0u64;
    let mut buf = [0u8; 32 * 1024];

    loop {
        let Some(size_line) = read_line_limited(reader, MAX_HEADER_BYTES).await? else {
            return Err("Unexpected EOF in chunked body".to_string());
        };

        let hex = size_line.split(';').next().unwrap_or("").trim();
        let mut remaining =
            u64::from_str_radix(hex, 16).map_err(|_| format!("Invalid chunk length: {hex}"))?;

        if remaining == 0 {
            let mut trailer_bytes = 0usize;

            loop {
                let Some(trailer) = read_line_limited(reader, MAX_HEADER_BYTES).await? else {
                    break;
                };

                trailer_bytes = trailer_bytes.saturating_add(trailer.len());

                if trailer_bytes > MAX_HEADER_BYTES {
                    return Err("Chunk trailers too large".to_string());
                }

                if trailer == "\r\n" || trailer == "\n" {
                    break;
                }
            }

            break;
        }

        while remaining > 0 {
            let want = (remaining as usize).min(buf.len());
            let n = reader
                .read(&mut buf[..want])
                .await
                .map_err(|e| format!("Chunk body read failed: {e}"))?;
            if n == 0 {
                return Err("Unexpected EOF in chunked body".to_string());
            }

            written = written.saturating_add(n as u64);

            if max_bytes > 0 && base_offset.saturating_add(written) > max_bytes {
                return Err("Download exceeded size limit".to_string());
            }

            writer
                .write_all(&buf[..n])
                .await
                .map_err(|e| format!("Download file write failed: {e}"))?;
            remaining -= n as u64;
            on_chunk(written);
        }

        let mut crlf = [0u8; 2];
        reader
            .read_exact(&mut crlf)
            .await
            .map_err(|e| format!("Chunk delimiter read failed: {e}"))?;
        if crlf != *b"\r\n" {
            return Err("Malformed chunk delimiter".to_string());
        }
    }

    Ok(written)
}

pub async fn http_request(params: HttpRequestParams) -> Result<HttpResponsePayload, String> {
    let parsed = Url::parse(&params.url).map_err(|e| format!("Invalid URL: {e}"))?;
    let scheme = parsed.scheme().to_string();

    if scheme != "http" && scheme != "https" {
        return Err(format!("Unsupported scheme: {scheme}"));
    }

    let (connect_host, header_host) = url_hosts(&parsed)?;
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if scheme == "https" { 443 } else { 80 });
    let use_tls = scheme == "https";
    let method = params.method.trim().to_ascii_uppercase();

    if method.is_empty() || !method.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err("Invalid HTTP method".to_string());
    }

    let req_timeout =
        Duration::from_millis(params.timeout_ms.unwrap_or(30_000).clamp(500, 120_000));
    let fut = async move {
        let active_proxy = params
            .tls
            .proxy
            .as_ref()
            .filter(|p| !p.url.trim().is_empty());
        let (mut stream, _) = open_target_stream(
            &connect_host,
            &header_host,
            port,
            use_tls,
            use_tls,
            &params.tls,
            false,
        )
        .await?;

        let body_bytes = match params.body {
            Some(b) if params.body_base64 => {
                if b.len() >= 65_536 {
                    tokio::task::spawn_blocking(move || BASE64.decode(b))
                        .await
                        .map_err(|e| format!("Base64 decode task failed: {e}"))?
                        .map_err(|e| format!("Invalid base64 request body: {e}"))?
                } else {
                    BASE64
                        .decode(&b)
                        .map_err(|e| format!("Invalid base64 request body: {e}"))?
                }
            }
            Some(b) => b.into_bytes(),
            None => Vec::new(),
        };

        let host_header = match parsed.port() {
            Some(p) => format!("{header_host}:{p}"),
            None => header_host.clone(),
        };

        let mut path_and_query = parsed.path().to_string();

        if path_and_query.is_empty() {
            path_and_query.push('/');
        }

        if let Some(q) = parsed.query() {
            path_and_query.push('?');
            path_and_query.push_str(q);
        }

        let request_target = if !use_tls && active_proxy.is_some() {
            format!("{scheme}://{host_header}{path_and_query}")
        } else {
            path_and_query
        };

        let mut req = format!("{method} {request_target} HTTP/1.1\r\n");
        let mut has_host = false;
        let mut has_conn = false;

        for (k, v) in &params.headers {
            if !is_valid_header_name(k) || v.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
                return Err("Invalid HTTP header name or value".to_string());
            }

            let lower = k.to_ascii_lowercase();

            if lower == "content-length" || lower == "transfer-encoding" {
                continue;
            }

            if lower == "host" {
                has_host = true;
            } else if lower == "connection" {
                has_conn = true;
            }

            req.push_str(&format!("{k}: {v}\r\n"));
        }

        if !has_host {
            req.push_str(&format!("Host: {host_header}\r\n"));
        }

        if !has_conn {
            req.push_str("Connection: close\r\n");
        }

        if !use_tls {
            if let Some(proxy) = active_proxy {
                if let Some(auth) = proxy_auth_header(proxy) {
                    req.push_str(&format!("Proxy-Authorization: {auth}\r\n"));
                }
            }
        }

        if !body_bytes.is_empty() || matches!(method.as_str(), "POST" | "PUT" | "PATCH") {
            req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
        }

        req.push_str("\r\n");

        if !body_bytes.is_empty() && body_bytes.len() <= 16_384 {
            let mut combined = req.into_bytes();
            combined.extend_from_slice(&body_bytes);
            stream
                .write_all(&combined)
                .await
                .map_err(|e| format!("HTTP write failed: {e}"))?;
        } else {
            stream
                .write_all(req.as_bytes())
                .await
                .map_err(|e| format!("HTTP write failed: {e}"))?;

            if !body_bytes.is_empty() {
                stream
                    .write_all(&body_bytes)
                    .await
                    .map_err(|e| format!("HTTP body write failed: {e}"))?;
            }
        }

        stream
            .flush()
            .await
            .map_err(|e| format!("HTTP flush failed: {e}"))?;

        let mut reader = TokioBufReader::new(stream);
        let head = read_response_head(&mut reader).await?;
        let status = head.status;
        let headers = head.headers;
        let raw_headers = head.raw_headers;
        let content_length = head.content_length;
        let chunked = head.chunked;

        if !use_tls && active_proxy.is_some() && status == 407 {
            return Err("PROXY_AUTH_REQUIRED".to_string());
        }

        let max_body = if params.response_base64 {
            MAX_INLINE_BASE64_BYTES
        } else {
            MAX_RESPONSE_BYTES
        };

        let raw_body = if method == "HEAD" || status == 204 || status == 304 {
            Vec::new()
        } else if chunked {
            read_chunked_body(&mut reader, max_body).await?
        } else if let Some(len) = content_length {
            let len = usize::try_from(len)
                .map_err(|_| format!("Response exceeded {max_body} byte limit"))?;
            if len > max_body {
                return Err(format!("Response exceeded {max_body} byte limit"));
            }

            let mut buf = vec![0u8; len];
            reader
                .read_exact(&mut buf)
                .await
                .map_err(|e| format!("HTTP body read failed: {e}"))?;
            buf
        } else {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 8192];

            loop {
                let n = reader
                    .read(&mut chunk)
                    .await
                    .map_err(|e| format!("HTTP body read failed: {e}"))?;
                if n == 0 {
                    break;
                }

                if buf.len().saturating_add(n) > max_body {
                    return Err(format!("Response exceeded {max_body} byte limit"));
                }

                buf.extend_from_slice(&chunk[..n]);
            }

            buf
        };

        let peer_fingerprint = reader.get_ref().peer_leaf_fingerprint();

        let (body, body_base64) = if params.response_base64 {
            let encoded = if raw_body.len() >= 65_536 {
                tokio::task::spawn_blocking(move || BASE64.encode(&raw_body))
                    .await
                    .map_err(|e| format!("Base64 encode task failed: {e}"))?
            } else {
                BASE64.encode(&raw_body)
            };

            (encoded, true)
        } else {
            let text = String::from_utf8(raw_body)
                .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
            (text, false)
        };

        Ok(HttpResponsePayload {
            status,
            headers,
            raw_headers,
            body,
            body_base64,
            peer_fingerprint,
        })
    };

    timeout(req_timeout, fut)
        .await
        .map_err(|_| "HTTP request timed out".to_string())?
}

pub async fn http_download(
    params: HttpDownloadParams,
    emit: mpsc::UnboundedSender<serde_json::Value>,
) -> Result<HttpDownloadPayload, String> {
    let parsed = Url::parse(&params.url).map_err(|e| format!("Invalid URL: {e}"))?;
    let scheme = parsed.scheme().to_string();

    if scheme != "http" && scheme != "https" {
        return Err(format!("Unsupported scheme: {scheme}"));
    }

    if params.output_path.trim().is_empty() {
        return Err("Missing output path".to_string());
    }

    let (connect_host, header_host) = url_hosts(&parsed)?;
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if scheme == "https" { 443 } else { 80 });
    let use_tls = scheme == "https";
    let method = params.method.trim().to_ascii_uppercase();

    if method != "GET" {
        return Err("Unsupported download HTTP method".to_string());
    }

    let req_timeout =
        Duration::from_millis(params.timeout_ms.unwrap_or(3_600_000).clamp(500, 7_200_000));
    let fut = async move {
        let active_proxy = params
            .tls
            .proxy
            .as_ref()
            .filter(|p| !p.url.trim().is_empty());
        let (mut stream, _) = open_target_stream(
            &connect_host,
            &header_host,
            port,
            use_tls,
            use_tls,
            &params.tls,
            false,
        )
        .await?;

        let host_header = match parsed.port() {
            Some(p) => format!("{header_host}:{p}"),
            None => header_host.clone(),
        };

        let mut path_and_query = parsed.path().to_string();

        if path_and_query.is_empty() {
            path_and_query.push('/');
        }

        if let Some(q) = parsed.query() {
            path_and_query.push('?');
            path_and_query.push_str(q);
        }

        let request_target = if !use_tls && active_proxy.is_some() {
            format!("{scheme}://{host_header}{path_and_query}")
        } else {
            path_and_query
        };

        let mut req = format!("{method} {request_target} HTTP/1.1\r\n");
        let mut has_host = false;
        let mut has_conn = false;

        for (k, v) in &params.headers {
            if !is_valid_header_name(k) || v.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
                return Err("Invalid HTTP header name or value".to_string());
            }

            let lower = k.to_ascii_lowercase();

            if lower == "content-length" || lower == "transfer-encoding" {
                continue;
            }

            if lower == "host" {
                has_host = true;
            } else if lower == "connection" {
                has_conn = true;
            }

            req.push_str(&format!("{k}: {v}\r\n"));
        }

        if !has_host {
            req.push_str(&format!("Host: {host_header}\r\n"));
        }

        if !has_conn {
            req.push_str("Connection: close\r\n");
        }

        if !use_tls {
            if let Some(proxy) = active_proxy {
                if let Some(auth) = proxy_auth_header(proxy) {
                    req.push_str(&format!("Proxy-Authorization: {auth}\r\n"));
                }
            }
        }

        req.push_str("\r\n");
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("HTTP write failed: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("HTTP flush failed: {e}"))?;

        let mut reader = TokioBufReader::with_capacity(64 * 1024, stream);
        let head = read_response_head(&mut reader).await?;
        let status = head.status;
        let headers = head.headers;
        let raw_headers = head.raw_headers;
        let content_length = head.content_length;
        let chunked = head.chunked;

        if !use_tls && active_proxy.is_some() && status == 407 {
            return Err("PROXY_AUTH_REQUIRED".to_string());
        }

        let peer_fingerprint = reader.get_ref().peer_leaf_fingerprint();
        let append = params.offset > 0 && status == 206;
        let write_body = status == 200 || append;

        if !write_body {
            return Ok(HttpDownloadPayload {
                status,
                headers,
                raw_headers,
                bytes_written: 0,
                peer_fingerprint,
            });
        }

        let base_offset = if append { params.offset } else { 0 };

        if let Some(len) = content_length {
            if params.max_bytes > 0 && base_offset.saturating_add(len) > params.max_bytes {
                return Err("Download exceeded size limit".to_string());
            }
        }

        let mut opts = OpenOptions::new();
        opts.create(true).write(true);

        if append {
            opts.append(true);
        } else {
            opts.truncate(true);
        }

        let file = opts
            .open(&params.output_path)
            .await
            .map_err(|e| format!("Failed to open download output: {e}"))?;
        let mut writer = tokio::io::BufWriter::with_capacity(64 * 1024, file);
        let total = content_length.map(|len| base_offset.saturating_add(len));
        let download_id = params.id.clone();
        let mut last_emit = Instant::now();
        let mut emit_progress = |written: u64, force: bool| {
            let Some(ref dl_id) = download_id else {
                return;
            };

            if force || last_emit.elapsed() >= Duration::from_millis(150) {
                last_emit = Instant::now();
                let _ = emit.send(serde_json::json!({
                    "event": "http-download-progress",
                    "id": dl_id,
                    "received": base_offset.saturating_add(written),
                    "total": total,
                }));
            }
        };

        let bytes_written = if chunked {
            stream_chunked_to_writer(
                &mut reader,
                &mut writer,
                base_offset,
                params.max_bytes,
                |w| emit_progress(w, false),
            )
            .await?
        } else if let Some(len) = content_length {
            let mut remaining = len;
            let mut written = 0u64;
            let mut buf = [0u8; 32 * 1024];

            while remaining > 0 {
                let want = (remaining as usize).min(buf.len());
                let n = reader
                    .read(&mut buf[..want])
                    .await
                    .map_err(|e| format!("HTTP body read failed: {e}"))?;
                if n == 0 {
                    return Err("Unexpected EOF in HTTP body".to_string());
                }

                written = written.saturating_add(n as u64);

                if params.max_bytes > 0 && base_offset.saturating_add(written) > params.max_bytes {
                    return Err("Download exceeded size limit".to_string());
                }

                writer
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| format!("Download file write failed: {e}"))?;
                remaining -= n as u64;
                emit_progress(written, false);
            }

            written
        } else {
            let mut written = 0u64;
            let mut buf = [0u8; 32 * 1024];

            loop {
                let n = reader
                    .read(&mut buf)
                    .await
                    .map_err(|e| format!("HTTP body read failed: {e}"))?;
                if n == 0 {
                    break;
                }

                written = written.saturating_add(n as u64);

                if params.max_bytes > 0 && base_offset.saturating_add(written) > params.max_bytes {
                    return Err("Download exceeded size limit".to_string());
                }

                writer
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| format!("Download file write failed: {e}"))?;
                emit_progress(written, false);
            }

            written
        };

        writer
            .flush()
            .await
            .map_err(|e| format!("Download file flush failed: {e}"))?;
        emit_progress(bytes_written, true);

        Ok(HttpDownloadPayload {
            status,
            headers,
            raw_headers,
            bytes_written,
            peer_fingerprint,
        })
    };

    timeout(req_timeout, fut)
        .await
        .map_err(|_| "HTTP download timed out".to_string())?
}
