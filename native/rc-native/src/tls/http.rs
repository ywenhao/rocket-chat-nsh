use std::collections::HashMap;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader as TokioBufReader};
use tokio::time::timeout;
use url::Url;

use super::proxy::{
    MAX_HEADER_BYTES, is_valid_header_name, open_target_stream, proxy_auth_header,
    read_line_limited, url_hosts,
};

use super::{HttpRequestParams, HttpResponsePayload, MAX_RESPONSE_BYTES};

async fn read_chunked_body<R: AsyncRead + Unpin>(
    reader: &mut TokioBufReader<R>,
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

        if body.len().saturating_add(chunk_len) > MAX_RESPONSE_BYTES {
            return Err("Response exceeded 32 MiB limit".to_string());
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
        let (status, headers, content_length, chunked) = loop {
            let status_line = read_line_limited(&mut reader, MAX_HEADER_BYTES)
                .await?
                .ok_or_else(|| "Empty HTTP response".to_string())?;
            let status = status_line
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse::<u16>().ok())
                .ok_or_else(|| format!("Malformed HTTP status line: {}", status_line.trim()))?;

            let mut headers = HashMap::new();
            let mut content_length: Option<usize> = None;
            let mut chunked = false;
            let mut total_hdr_bytes = status_line.len();

            loop {
                let Some(line) = read_line_limited(&mut reader, MAX_HEADER_BYTES).await? else {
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
                            .parse::<usize>()
                            .map_err(|_| "Invalid Content-Length header".to_string())?;
                        if let Some(prev) = content_length {
                            if prev != parsed_len {
                                return Err("Conflicting Content-Length headers".to_string());
                            }
                        }

                        content_length = Some(parsed_len);
                    } else if k == "transfer-encoding" && v.to_ascii_lowercase().contains("chunked")
                    {
                        chunked = true;
                    }

                    headers.insert(k, v);
                }
            }

            if (100..200).contains(&status) && status != 101 {
                continue;
            }

            break (status, headers, content_length, chunked);
        };

        if !use_tls && active_proxy.is_some() && status == 407 {
            return Err("PROXY_AUTH_REQUIRED".to_string());
        }

        let raw_body = if method == "HEAD" || status == 204 || status == 304 {
            Vec::new()
        } else if chunked {
            read_chunked_body(&mut reader).await?
        } else if let Some(len) = content_length {
            if len > MAX_RESPONSE_BYTES {
                return Err("Response exceeded 32 MiB limit".to_string());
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

                if buf.len().saturating_add(n) > MAX_RESPONSE_BYTES {
                    return Err("Response exceeded 32 MiB limit".to_string());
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
            body,
            body_base64,
            peer_fingerprint,
        })
    };

    timeout(req_timeout, fut)
        .await
        .map_err(|_| "HTTP request timed out".to_string())?
}
