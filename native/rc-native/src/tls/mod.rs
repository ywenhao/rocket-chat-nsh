mod http;

mod proxy;

mod verify;

mod ws;

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

pub use http::{http_download, http_request};
pub use proxy::inspect_certificate;
#[cfg(test)]
pub use verify::sha256_fingerprint;
pub use ws::{WsHandle, open_websocket};

pub(super) const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
pub(super) const MAX_INLINE_BASE64_BYTES: usize = 5_500_000;
pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientIdentityConfig {
    pub cert_pem: Option<String>,
    pub key_pem: Option<String>,
    pub p12_base64: Option<String>,
    pub p12_passphrase: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub url: String,
    pub username: Option<String>,
    pub password: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteTlsConfig {
    #[serde(default)]
    pub trusted_pems: Vec<String>,
    #[serde(default)]
    pub trusted_fingerprints: Vec<String>,
    #[serde(default)]
    pub revoked_fingerprints: Vec<String>,
    #[serde(default)]
    pub skip_system_roots: bool,
    pub client_identity: Option<ClientIdentityConfig>,
    pub proxy: Option<ProxyConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedCertificate {
    pub host: String,
    pub port: u16,
    pub subject: String,
    pub issuer: String,
    pub serial: String,
    pub valid_from: String,
    pub valid_until: String,
    pub valid_from_ts: i64,
    pub valid_until_ts: i64,
    pub fingerprint: String,
    pub pem: String,
    pub san: Vec<String>,
    pub expired: bool,
    pub not_yet_valid: bool,
    pub revoked: bool,
    pub verified: bool,
    pub trust_source: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestParams {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: bool,
    #[serde(default)]
    pub response_base64: bool,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub tls: SiteTlsConfig,
}

fn default_method() -> String {
    "GET".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponsePayload {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub raw_headers: Vec<(String, String)>,
    pub body: String,
    pub body_base64: bool,
    pub peer_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpDownloadParams {
    pub id: Option<String>,
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub output_path: String,
    #[serde(default)]
    pub offset: u64,
    #[serde(default)]
    pub max_bytes: u64,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub tls: SiteTlsConfig,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpDownloadPayload {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub raw_headers: Vec<(String, String)>,
    pub bytes_written: u64,
    pub peer_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsOpenParams {
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub tls: SiteTlsConfig,
}

pub enum TransportStream {
    Plain(TcpStream),
    Tls(Box<tokio_rustls::client::TlsStream<TransportStream>>),
}

impl TransportStream {
    pub(super) fn peer_leaf_fingerprint(&self) -> Option<String> {
        match self {
            TransportStream::Plain(_) => None,
            TransportStream::Tls(s) => s
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|certs| certs.first())
                .map(|cert| verify::sha256_fingerprint(cert.as_ref())),
        }
    }
}

impl AsyncRead for TransportStream {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            TransportStream::Plain(s) => std::pin::Pin::new(s).poll_read(cx, buf),
            TransportStream::Tls(s) => std::pin::Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for TransportStream {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut() {
            TransportStream::Plain(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            TransportStream::Tls(s) => std::pin::Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            TransportStream::Plain(s) => std::pin::Pin::new(s).poll_flush(cx),
            TransportStream::Tls(s) => std::pin::Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            TransportStream::Plain(s) => std::pin::Pin::new(s).poll_shutdown(cx),
            TransportStream::Tls(s) => std::pin::Pin::new(s).poll_shutdown(cx),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufReader, Cursor};
    use std::sync::Arc;

    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as BASE64;
    use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair};
    use rustls::pki_types::pem::PemObject;
    use rustls::pki_types::{CertificateDer, PrivateKeyDer};
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader as TokioBufReader};
    use tokio::net::TcpListener;
    use tokio_rustls::TlsAcceptor;

    use super::verify::load_pem_roots;
    use super::*;

    fn make_ca_and_leaf(dns: &str, expired: bool) -> (String, Vec<u8>, String, String) {
        let mut ca_params = CertificateParams::default();
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca_params
            .distinguished_name
            .push(DnType::CommonName, "RocketChat Test Enterprise CA");
        let ca_key = KeyPair::generate().unwrap();
        let ca_cert = ca_params.self_signed(&ca_key).unwrap();
        let ca_issuer = Issuer::from_params(&ca_params, &ca_key);

        let mut leaf_params = CertificateParams::new(vec![dns.to_string()]).unwrap();
        leaf_params.distinguished_name.push(DnType::CommonName, dns);

        if expired {
            leaf_params.not_before = rcgen::date_time_ymd(2020, 1, 1);
            leaf_params.not_after = rcgen::date_time_ymd(2021, 1, 1);
        }

        let leaf_key = KeyPair::generate().unwrap();
        let leaf_cert = leaf_params.signed_by(&leaf_key, &ca_issuer).unwrap();
        (
            ca_cert.pem(),
            leaf_cert.der().to_vec(),
            leaf_cert.pem(),
            leaf_key.serialize_pem(),
        )
    }

    async fn spawn_tls_server(
        server_cert_pem: String,
        server_key_pem: String,
        client_ca_pem: Option<String>,
    ) -> (u16, tokio::task::JoinHandle<()>) {
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut cr = BufReader::new(Cursor::new(server_cert_pem.as_bytes()));
        let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_reader_iter(&mut cr)
            .map(|r| r.unwrap())
            .collect();
        let mut kr = BufReader::new(Cursor::new(server_key_pem.as_bytes()));
        let key = PrivateKeyDer::from_pem_reader(&mut kr).unwrap();

        let builder = rustls::ServerConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap();
        let server_cfg = if let Some(ca_pem) = client_ca_pem {
            let roots = load_pem_roots(&[ca_pem]).unwrap();
            let verifier = rustls::server::WebPkiClientVerifier::builder_with_provider(
                Arc::new(roots),
                provider,
            )
            .build()
            .unwrap();
            builder
                .with_client_cert_verifier(verifier)
                .with_single_cert(certs, key)
                .unwrap()
        } else {
            builder
                .with_no_client_auth()
                .with_single_cert(certs, key)
                .unwrap()
        };

        let acceptor = TlsAcceptor::from(Arc::new(server_cfg));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let acc = acceptor.clone();
                tokio::spawn(async move {
                    if let Ok(mut tls) = acc.accept(tcp).await {
                        let mut buf = [0u8; 2048];
                        let _ = tls.read(&mut buf).await;
                        let resp = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}";
                        let _ = tls.write_all(resp).await;
                        let _ = tls.shutdown().await;
                    }
                });
            }
        });

        (port, handle)
    }

    async fn spawn_connect_proxy(expected_auth: String) -> (u16, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let expected = expected_auth.clone();
                tokio::spawn(async move {
                    let mut reader = TokioBufReader::new(tcp);
                    let mut req_line = String::new();

                    if reader.read_line(&mut req_line).await.unwrap_or(0) == 0 {
                        return;
                    }

                    let target = req_line.split_whitespace().nth(1).unwrap_or("").to_string();
                    let mut auth = String::new();

                    loop {
                        let mut line = String::new();
                        let n = reader.read_line(&mut line).await.unwrap_or(0);

                        if n == 0 || line == "\r\n" || line == "\n" {
                            break;
                        }

                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("proxy-authorization") {
                                auth = v.trim().to_string();
                            }
                        }
                    }

                    let mut client = reader.into_inner();

                    if auth != expected {
                        let _ = client
                            .write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n")
                            .await;
                        return;
                    }

                    if let Ok(mut upstream) = TcpStream::connect(&target).await {
                        let _ = client
                            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                            .await;
                        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                    }
                });
            }
        });

        (port, handle)
    }

    #[tokio::test]
    async fn site_scoped_trust_expiry_revocation_mtls_and_proxy_auth() {
        let (ca_pem, leaf_der, leaf_pem, leaf_key) = make_ca_and_leaf("localhost", false);
        let fp = sha256_fingerprint(&leaf_der);
        let (port, srv) = spawn_tls_server(leaf_pem.clone(), leaf_key.clone(), None).await;
        let url = format!("https://localhost:{port}/api/info");

        // 1. Untrusted by default against system roots.
        let base_tls = SiteTlsConfig {
            skip_system_roots: true,
            ..Default::default()
        };

        let inspected = inspect_certificate(&url, &base_tls).await.unwrap();
        assert!(!inspected.verified);
        assert_eq!(inspected.fingerprint, fp);
        assert!(
            http_request(HttpRequestParams {
                url: url.clone(),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                body_base64: false,
                response_base64: false,
                timeout_ms: Some(5000),
                tls: base_tls.clone(),
            })
            .await
            .is_err()
        );

        // 2. Trusted with site-scoped CA PEM.
        let ca_tls = SiteTlsConfig {
            trusted_pems: vec![ca_pem.clone()],
            skip_system_roots: true,
            ..Default::default()
        };

        let ok_info = inspect_certificate(&url, &ca_tls).await.unwrap();
        assert!(ok_info.verified);
        assert_eq!(ok_info.trust_source, "site");
        let resp = http_request(HttpRequestParams {
            url: url.clone(),
            method: "GET".into(),
            headers: HashMap::new(),
            body: None,
            body_base64: false,
            response_base64: false,
            timeout_ms: Some(5000),
            tls: ca_tls.clone(),
        })
        .await
        .unwrap();
        assert_eq!(resp.status, 200);
        assert_eq!(resp.body, "{\"ok\":true}");

        // 3. Trusted with pinned leaf SHA-256, then rejected on revocation or wrong pin.
        let pin_tls = SiteTlsConfig {
            trusted_fingerprints: vec![fp.clone()],
            skip_system_roots: true,
            ..Default::default()
        };

        assert!(inspect_certificate(&url, &pin_tls).await.unwrap().verified);

        let wrong_pin_with_ca = SiteTlsConfig {
            trusted_pems: vec![ca_pem.clone()],
            trusted_fingerprints: vec![
                "00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF"
                    .to_string(),
            ],
            skip_system_roots: true,
            ..Default::default()
        };

        assert!(
            !inspect_certificate(&url, &wrong_pin_with_ca)
                .await
                .unwrap()
                .verified
        );
        assert!(
            http_request(HttpRequestParams {
                url: url.clone(),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                body_base64: false,
                response_base64: false,
                timeout_ms: Some(5000),
                tls: wrong_pin_with_ca,
            })
            .await
            .is_err()
        );

        let revoked_tls = SiteTlsConfig {
            trusted_pems: vec![ca_pem.clone()],
            revoked_fingerprints: vec![fp.clone()],
            skip_system_roots: true,
            ..Default::default()
        };

        let rev = inspect_certificate(&url, &revoked_tls).await.unwrap();
        assert!(!rev.verified);
        assert!(rev.revoked);
        assert!(
            http_request(HttpRequestParams {
                url: url.clone(),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                body_base64: false,
                response_base64: false,
                timeout_ms: Some(5000),
                tls: revoked_tls,
            })
            .await
            .is_err()
        );

        // 4. Proxy auth: wrong credentials -> PROXY_AUTH_REQUIRED; right credentials -> 200.
        let expected_auth = format!("Basic {}", BASE64.encode("alice:s3cr3t"));
        let (proxy_port, proxy_srv) = spawn_connect_proxy(expected_auth).await;
        let bad_proxy_tls = SiteTlsConfig {
            trusted_pems: vec![ca_pem.clone()],
            skip_system_roots: true,
            proxy: Some(ProxyConfig {
                url: format!("http://127.0.0.1:{proxy_port}"),
                username: Some("alice".into()),
                password: Some("wrong".into()),
            }),
            ..Default::default()
        };

        let err = http_request(HttpRequestParams {
            url: url.clone(),
            method: "GET".into(),
            headers: HashMap::new(),
            body: None,
            body_base64: false,
            response_base64: false,
            timeout_ms: Some(5000),
            tls: bad_proxy_tls,
        })
        .await
        .unwrap_err();
        assert!(err.contains("PROXY_AUTH_REQUIRED"), "got: {err}");

        let good_proxy_tls = SiteTlsConfig {
            trusted_pems: vec![ca_pem.clone()],
            skip_system_roots: true,
            proxy: Some(ProxyConfig {
                url: format!("http://127.0.0.1:{proxy_port}"),
                username: Some("alice".into()),
                password: Some("s3cr3t".into()),
            }),
            ..Default::default()
        };

        let proxy_resp = http_request(HttpRequestParams {
            url: url.clone(),
            method: "GET".into(),
            headers: HashMap::new(),
            body: None,
            body_base64: false,
            response_base64: false,
            timeout_ms: Some(5000),
            tls: good_proxy_tls,
        })
        .await
        .unwrap();
        assert_eq!(proxy_resp.status, 200);
        proxy_srv.abort();
        srv.abort();

        // 5. Expired certificate must fail even when leaf fingerprint is pinned.
        let (exp_ca, exp_der, exp_pem, exp_key) = make_ca_and_leaf("localhost", true);
        let (exp_port, exp_srv) = spawn_tls_server(exp_pem, exp_key, None).await;
        let exp_url = format!("https://localhost:{exp_port}/");
        let exp_tls = SiteTlsConfig {
            trusted_pems: vec![exp_ca],
            trusted_fingerprints: vec![sha256_fingerprint(&exp_der)],
            skip_system_roots: true,
            ..Default::default()
        };

        let exp_info = inspect_certificate(&exp_url, &exp_tls).await.unwrap();
        assert!(exp_info.expired);
        assert!(!exp_info.verified);
        exp_srv.abort();

        // 6. Client certificate mTLS: fails without cert, succeeds with matching PEM identity.
        let (client_ca, _, client_pem, client_key) = make_ca_and_leaf("client.local", false);
        let (mtls_port, mtls_srv) = spawn_tls_server(leaf_pem, leaf_key, Some(client_ca)).await;
        let mtls_url = format!("https://localhost:{mtls_port}/api/v1/me");
        assert!(
            http_request(HttpRequestParams {
                url: mtls_url.clone(),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                body_base64: false,
                response_base64: false,
                timeout_ms: Some(5000),
                tls: ca_tls.clone(),
            })
            .await
            .is_err()
        );

        let mut mtls_cfg = ca_tls;
        mtls_cfg.client_identity = Some(ClientIdentityConfig {
            cert_pem: Some(client_pem),
            key_pem: Some(client_key),
            ..Default::default()
        });

        let mtls_resp = http_request(HttpRequestParams {
            url: mtls_url,
            method: "GET".into(),
            headers: HashMap::new(),
            body: None,
            body_base64: false,
            response_base64: false,
            timeout_ms: Some(5000),
            tls: mtls_cfg,
        })
        .await
        .unwrap();
        assert_eq!(mtls_resp.status, 200);
        mtls_srv.abort();
    }

    #[tokio::test]
    async fn http_preserves_multi_headers_and_streams_downloads_with_resume() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let payload = b"0123456789abcdefghijklmnopqrstuvwxyz".to_vec();
        let payload_srv = payload.clone();

        let srv = tokio::spawn(async move {
            while let Ok((mut tcp, _)) = listener.accept().await {
                let data = payload_srv.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let n = tcp.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);

                    if req.starts_with("GET /cookies ") {
                        let resp = concat!(
                            "HTTP/1.1 200 OK\r\n",
                            "Set-Cookie: a=1; Path=/\r\n",
                            "Set-Cookie: b=2; Path=/\r\n",
                            "X-Multi: one\r\n",
                            "X-Multi: two\r\n",
                            "Content-Length: 2\r\n",
                            "Connection: close\r\n\r\n",
                            "ok"
                        );
                        let _ = tcp.write_all(resp.as_bytes()).await;
                    } else if req.contains("Range: bytes=10-") {
                        let part = &data[10..];
                        let head = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 10-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            data.len() - 1,
                            data.len(),
                            part.len()
                        );
                        let _ = tcp.write_all(head.as_bytes()).await;
                        let _ = tcp.write_all(part).await;
                    } else {
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            data.len()
                        );
                        let _ = tcp.write_all(head.as_bytes()).await;
                        let _ = tcp.write_all(&data).await;
                    }

                    let _ = tcp.shutdown().await;
                });
            }
        });

        let resp = http_request(HttpRequestParams {
            url: format!("http://127.0.0.1:{port}/cookies"),
            method: "GET".into(),
            headers: HashMap::new(),
            body: None,
            body_base64: false,
            response_base64: false,
            timeout_ms: Some(5000),
            tls: SiteTlsConfig::default(),
        })
        .await
        .unwrap();

        assert_eq!(resp.status, 200);
        assert_eq!(
            resp.headers.get("x-multi").map(String::as_str),
            Some("one, two")
        );
        let cookies: Vec<&str> = resp
            .raw_headers
            .iter()
            .filter(|(k, _)| k == "set-cookie")
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(cookies, vec!["a=1; Path=/", "b=2; Path=/"]);

        let tmp = std::env::temp_dir().join(format!("rc-native-dl-test-{port}.bin"));
        tokio::fs::write(&tmp, &payload[..10]).await.unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut range_hdr = HashMap::new();
        range_hdr.insert("Range".to_string(), "bytes=10-".to_string());

        let dl = http_download(
            HttpDownloadParams {
                id: Some("dl-resume".into()),
                url: format!("http://127.0.0.1:{port}/file"),
                method: "GET".into(),
                headers: range_hdr,
                output_path: tmp.to_string_lossy().into_owned(),
                offset: 10,
                max_bytes: payload.len() as u64,
                timeout_ms: Some(5000),
                tls: SiteTlsConfig::default(),
            },
            tx,
        )
        .await
        .unwrap();

        assert_eq!(dl.status, 206);
        assert_eq!(dl.bytes_written, (payload.len() - 10) as u64);
        let final_bytes = tokio::fs::read(&tmp).await.unwrap();
        assert_eq!(final_bytes, payload);
        let progress = rx.try_recv().unwrap();
        assert_eq!(progress["event"], "http-download-progress");
        assert_eq!(progress["received"], payload.len() as u64);

        let _ = tokio::fs::remove_file(&tmp).await;
        srv.abort();
    }
}
