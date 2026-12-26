use std::collections::HashMap;
use std::io::{BufReader, Cursor};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use p12_keystore::{KeyStore, KeyStoreEntry};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{
    ClientConfig, DigitallySignedStruct, Error as RustlsError, RootCertStore, SignatureScheme,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader as TokioBufReader};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use url::Url;
use x509_parser::prelude::{FromDer, GeneralName, ParsedExtension, X509Certificate};

const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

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
    pub body: String,
    pub body_base64: bool,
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

pub fn sha256_fingerprint(der: &[u8]) -> String {
    let digest = Sha256::digest(der);
    digest
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn normalize_fingerprint(fp: &str) -> String {
    let trimmed = fp.trim();
    let lower = trimmed.to_ascii_lowercase();
    let body = if lower.starts_with("sha256:") {
        &trimmed[7..]
    } else if lower.starts_with("sha-256:") {
        &trimmed[8..]
    } else {
        trimmed
    };
    body.chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_uppercase()
}

fn der_to_pem(der: &[u8]) -> String {
    let encoded = BASE64.encode(der);
    let mut out = String::from("-----BEGIN CERTIFICATE-----\n");
    for chunk in encoded.as_bytes().chunks(64) {
        if let Ok(line) = std::str::from_utf8(chunk) {
            out.push_str(line);
            out.push('\n');
        }
    }
    out.push_str("-----END CERTIFICATE-----");
    out
}

fn sanitize_cert_text(input: String) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .take(1024)
        .collect::<String>()
}

fn format_utc(ts: i64) -> String {
    // Convert Unix timestamp (seconds) to ISO-like UTC YYYY-MM-DD HH:MM:SS UTC
    let days = ts.div_euclid(86_400);
    let secs = ts.rem_euclid(86_400);
    let h = secs / 3600;
    let m = (secs % 3600) / 60;
    let s = secs % 60;
    // Howard Hinnant's civil_from_days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if mo <= 2 { y + 1 } else { y };
    format!("{yr:04}-{mo:02}-{d:02} {h:02}:{m:02}:{s:02} UTC")
}

fn parse_certificate_info(
    host: &str,
    port: u16,
    der: &[u8],
    revoked_fingerprints: &[String],
) -> Result<InspectedCertificate, String> {
    let (_, cert) =
        X509Certificate::from_der(der).map_err(|e| format!("Invalid X.509 certificate: {e}"))?;
    let fingerprint = sha256_fingerprint(der);
    let norm_fp = normalize_fingerprint(&fingerprint);
    let revoked = revoked_fingerprints
        .iter()
        .any(|item| !item.trim().is_empty() && normalize_fingerprint(item) == norm_fp);

    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let valid_from_ts = cert.validity().not_before.timestamp();
    let valid_until_ts = cert.validity().not_after.timestamp();
    let expired = now_ts > valid_until_ts;
    let not_yet_valid = now_ts < valid_from_ts;

    let mut san = Vec::new();
    for ext in cert.extensions() {
        if let ParsedExtension::SubjectAlternativeName(names) = ext.parsed_extension() {
            for gn in &names.general_names {
                match gn {
                    GeneralName::DNSName(dns) => san.push(sanitize_cert_text((*dns).to_string())),
                    GeneralName::IPAddress(ip) => {
                        if ip.len() == 4 {
                            san.push(format!("{}.{}.{}.{}", ip[0], ip[1], ip[2], ip[3]));
                        } else if ip.len() == 16 {
                            let octets: [u8; 16] = (*ip).try_into().unwrap_or([0; 16]);
                            san.push(std::net::Ipv6Addr::from(octets).to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    Ok(InspectedCertificate {
        host: host.to_string(),
        port,
        subject: sanitize_cert_text(cert.subject().to_string()),
        issuer: sanitize_cert_text(cert.issuer().to_string()),
        serial: cert.raw_serial_as_string(),
        valid_from: format_utc(valid_from_ts),
        valid_until: format_utc(valid_until_ts),
        valid_from_ts,
        valid_until_ts,
        fingerprint,
        pem: der_to_pem(der),
        san,
        expired,
        not_yet_valid,
        revoked,
        verified: false,
        trust_source: "untrusted".to_string(),
        error: None,
    })
}

fn load_system_roots() -> RootCertStore {
    let mut store = RootCertStore::empty();
    let result = rustls_native_certs::load_native_certs();
    for cert in result.certs {
        let _ = store.add(cert);
    }
    store
}

fn load_pem_roots(pems: &[String]) -> Result<RootCertStore, String> {
    let mut store = RootCertStore::empty();
    for pem_str in pems {
        let mut cursor = BufReader::new(Cursor::new(pem_str.as_bytes()));
        let mut found = false;
        for item in CertificateDer::pem_reader_iter(&mut cursor) {
            let cert = item.map_err(|e| format!("Invalid trusted certificate PEM: {e}"))?;
            store
                .add(cert)
                .map_err(|e| format!("Rejected trusted certificate: {e}"))?;
            found = true;
        }
        if !found {
            return Err("No certificate found in PEM".to_string());
        }
    }
    Ok(store)
}

fn load_client_identity(
    identity: &ClientIdentityConfig,
) -> Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>), String> {
    if let Some(p12_b64) = identity
        .p12_base64
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        let raw = BASE64
            .decode(p12_b64.trim())
            .map_err(|e| format!("Invalid PKCS#12 base64: {e}"))?;
        let pass = identity.p12_passphrase.as_deref().unwrap_or("");
        let ks = KeyStore::from_pkcs12(&raw, pass, p12_keystore::Pkcs12ImportPolicy::default())
            .map_err(|e| format!("Unable to unlock PKCS#12 identity: {e}"))?;
        for (_, entry) in ks.entries() {
            if let KeyStoreEntry::PrivateKeyChain(chain) = entry {
                let certs = chain
                    .certs()
                    .iter()
                    .map(|c| CertificateDer::from(c.as_der().to_vec()))
                    .collect::<Vec<_>>();
                let key = PrivateKeyDer::try_from(chain.key().as_der().to_vec())
                    .map_err(|e| format!("Unsupported PKCS#12 private key: {e}"))?;
                if certs.is_empty() {
                    return Err("PKCS#12 archive contains no client certificate".to_string());
                }
                return Ok((certs, key));
            }
        }
        return Err("PKCS#12 archive contains no private key entry".to_string());
    }

    let cert_pem = identity
        .cert_pem
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Missing client certificate PEM".to_string())?;
    let key_pem = identity
        .key_pem
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Missing client private key PEM".to_string())?;

    let mut cert_reader = BufReader::new(Cursor::new(cert_pem.as_bytes()));
    let certs = CertificateDer::pem_reader_iter(&mut cert_reader)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Invalid client certificate PEM: {e}"))?;
    if certs.is_empty() {
        return Err("Client certificate PEM is empty".to_string());
    }
    let mut key_reader = BufReader::new(Cursor::new(key_pem.as_bytes()));
    let key = PrivateKeyDer::from_pem_reader(&mut key_reader)
        .map_err(|e| format!("Invalid client private key PEM: {e}"))?;
    Ok((certs, key))
}

#[derive(Debug)]
struct CaptureOutcome {
    leaf_der: Option<Vec<u8>>,
    trust_source: String,
    verified: bool,
    error: Option<String>,
}

#[derive(Debug)]
struct EnterpriseVerifier {
    system_verifier: Option<Arc<dyn ServerCertVerifier>>,
    site_verifier: Option<Arc<dyn ServerCertVerifier>>,
    trusted_fingerprints: Vec<String>,
    revoked_fingerprints: Vec<String>,
    inspect_only: bool,
    outcome: Arc<Mutex<CaptureOutcome>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl EnterpriseVerifier {
    fn new(
        config: &SiteTlsConfig,
        inspect_only: bool,
        outcome: Arc<Mutex<CaptureOutcome>>,
        provider: Arc<rustls::crypto::CryptoProvider>,
    ) -> Result<Self, String> {
        let system_verifier = if config.skip_system_roots {
            None
        } else {
            let roots = load_system_roots();
            if roots.is_empty() {
                None
            } else {
                Some(
                    rustls::client::WebPkiServerVerifier::builder_with_provider(
                        Arc::new(roots),
                        provider.clone(),
                    )
                    .build()
                    .map_err(|e| format!("System root verifier failed: {e}"))?
                        as Arc<dyn ServerCertVerifier>,
                )
            }
        };

        let site_verifier = if config.trusted_pems.is_empty() {
            None
        } else {
            let roots = load_pem_roots(&config.trusted_pems)?;
            if roots.is_empty() {
                None
            } else {
                Some(
                    rustls::client::WebPkiServerVerifier::builder_with_provider(
                        Arc::new(roots),
                        provider.clone(),
                    )
                    .build()
                    .map_err(|e| format!("Site root verifier failed: {e}"))?
                        as Arc<dyn ServerCertVerifier>,
                )
            }
        };

        Ok(Self {
            system_verifier,
            site_verifier,
            trusted_fingerprints: config
                .trusted_fingerprints
                .iter()
                .map(|s| normalize_fingerprint(s))
                .filter(|s| !s.is_empty())
                .collect(),
            revoked_fingerprints: config
                .revoked_fingerprints
                .iter()
                .map(|s| normalize_fingerprint(s))
                .filter(|s| !s.is_empty())
                .collect(),
            inspect_only,
            outcome,
            provider,
        })
    }

    fn verify_pinned_leaf(
        &self,
        end_entity: &CertificateDer<'_>,
        server_name: &ServerName<'_>,
        now: UnixTime,
    ) -> Result<(), RustlsError> {
        let fp = normalize_fingerprint(&sha256_fingerprint(end_entity.as_ref()));
        if !self.trusted_fingerprints.iter().any(|item| item == &fp) {
            return Err(RustlsError::InvalidCertificate(
                rustls::CertificateError::UnknownIssuer,
            ));
        }
        let (_, parsed) = X509Certificate::from_der(end_entity.as_ref())
            .map_err(|_| RustlsError::InvalidCertificate(rustls::CertificateError::BadEncoding))?;
        let now_secs = now.as_secs() as i64;
        if now_secs > parsed.validity().not_after.timestamp() {
            return Err(RustlsError::InvalidCertificate(
                rustls::CertificateError::Expired,
            ));
        }
        if now_secs < parsed.validity().not_before.timestamp() {
            return Err(RustlsError::InvalidCertificate(
                rustls::CertificateError::NotValidYet,
            ));
        }
        let end = webpki::EndEntityCert::try_from(end_entity)
            .map_err(|_| RustlsError::InvalidCertificate(rustls::CertificateError::BadEncoding))?;
        end.verify_is_valid_for_subject_name(server_name)
            .map_err(|_| {
                RustlsError::InvalidCertificate(rustls::CertificateError::NotValidForName)
            })?;
        Ok(())
    }
}

impl ServerCertVerifier for EnterpriseVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        let leaf_fp = normalize_fingerprint(&sha256_fingerprint(end_entity.as_ref()));
        if let Ok(mut guard) = self.outcome.lock() {
            guard.leaf_der = Some(end_entity.as_ref().to_vec());
        }

        let any_revoked = std::iter::once(leaf_fp)
            .chain(
                intermediates
                    .iter()
                    .map(|c| normalize_fingerprint(&sha256_fingerprint(c.as_ref()))),
            )
            .any(|fp| self.revoked_fingerprints.iter().any(|r| r == &fp));

        if any_revoked {
            if let Ok(mut guard) = self.outcome.lock() {
                guard.verified = false;
                guard.trust_source = "untrusted".to_string();
                guard.error = Some("Certificate revoked".to_string());
            }
            if self.inspect_only {
                return Ok(ServerCertVerified::assertion());
            }
            return Err(RustlsError::InvalidCertificate(
                rustls::CertificateError::Revoked,
            ));
        }

        let mut last_err: Option<RustlsError> = None;
        if let Some(sys) = &self.system_verifier {
            match sys.verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now)
            {
                Ok(v) => {
                    if let Ok(mut guard) = self.outcome.lock() {
                        guard.verified = true;
                        guard.trust_source = "system".to_string();
                        guard.error = None;
                    }
                    return Ok(v);
                }
                Err(err) => last_err = Some(err),
            }
        }

        if let Some(site) = &self.site_verifier {
            match site.verify_server_cert(
                end_entity,
                intermediates,
                server_name,
                ocsp_response,
                now,
            ) {
                Ok(v) => {
                    if let Ok(mut guard) = self.outcome.lock() {
                        guard.verified = true;
                        guard.trust_source = "site".to_string();
                        guard.error = None;
                    }
                    return Ok(v);
                }
                Err(err) => last_err = Some(err),
            }
        }

        if !self.trusted_fingerprints.is_empty() {
            match self.verify_pinned_leaf(end_entity, server_name, now) {
                Ok(()) => {
                    if let Ok(mut guard) = self.outcome.lock() {
                        guard.verified = true;
                        guard.trust_source = "site".to_string();
                        guard.error = None;
                    }
                    return Ok(ServerCertVerified::assertion());
                }
                Err(err) => last_err = Some(err),
            }
        }

        let err = last_err.unwrap_or_else(|| {
            RustlsError::InvalidCertificate(rustls::CertificateError::UnknownIssuer)
        });
        if let Ok(mut guard) = self.outcome.lock() {
            guard.verified = false;
            guard.trust_source = "untrusted".to_string();
            guard.error = Some(err.to_string());
        }
        if self.inspect_only {
            return Ok(ServerCertVerified::assertion());
        }
        Err(err)
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn build_tls_config(
    tls: &SiteTlsConfig,
    inspect_only: bool,
) -> Result<(Arc<ClientConfig>, Arc<Mutex<CaptureOutcome>>), String> {
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let outcome = Arc::new(Mutex::new(CaptureOutcome {
        leaf_der: None,
        trust_source: "untrusted".to_string(),
        verified: false,
        error: None,
    }));
    let verifier = Arc::new(EnterpriseVerifier::new(
        tls,
        inspect_only,
        outcome.clone(),
        provider.clone(),
    )?);

    let builder = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("TLS protocol config error: {e}"))?
        .dangerous()
        .with_custom_certificate_verifier(verifier);

    let mut cfg = if !inspect_only {
        if let Some(identity) = &tls.client_identity {
            let has_any = identity
                .p12_base64
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
                || identity
                    .cert_pem
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty());
            if has_any {
                let (certs, key) = load_client_identity(identity)?;
                builder
                    .with_client_auth_cert(certs, key)
                    .map_err(|e| format!("Invalid client certificate: {e}"))?
            } else {
                builder.with_no_client_auth()
            }
        } else {
            builder.with_no_client_auth()
        }
    } else {
        builder.with_no_client_auth()
    };
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok((Arc::new(cfg), outcome))
}

fn proxy_auth_header(proxy: &ProxyConfig) -> Option<String> {
    let user = proxy.username.as_deref().unwrap_or("");
    let pass = proxy.password.as_deref().unwrap_or("");
    if user.is_empty() && pass.is_empty() {
        return None;
    }
    let token = BASE64.encode(format!("{user}:{pass}"));
    Some(format!("Basic {token}"))
}

const MAX_HEADER_BYTES: usize = 64 * 1024;

fn url_hosts(parsed: &Url) -> Result<(String, String), String> {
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

fn server_name_from_host(connect_host: &str) -> Result<ServerName<'static>, String> {
    if let Ok(ip) = connect_host.parse::<std::net::IpAddr>() {
        return Ok(ServerName::IpAddress(ip.into()));
    }
    ServerName::try_from(connect_host.to_string())
        .map_err(|_| format!("Invalid TLS host name: {connect_host}"))
}

fn is_valid_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            matches!(
                b,
                b'!' | b'#' | b'$' | b'%' | b'&' | b'\'' | b'*' | b'+' | b'-' | b'.' | b'^'
                    | b'_' | b'`' | b'|' | b'~' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z'
            )
        })
}

async fn read_line_limited<R: AsyncRead + Unpin>(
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

    if scheme == "https" {
        let mut proxy_tls = SiteTlsConfig::default();
        proxy_tls.trusted_pems = tls_for_proxy.trusted_pems.clone();
        proxy_tls.revoked_fingerprints = tls_for_proxy.revoked_fingerprints.clone();
        proxy_tls.skip_system_roots = tls_for_proxy.skip_system_roots;
        let (cfg, _) = build_tls_config(&proxy_tls, false)?;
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

async fn open_target_stream(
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
        TransportStream::Plain(tcp)
    };

    if !use_tls {
        return Ok((base, None));
    }

    let (cfg, outcome) = build_tls_config(tls, inspect_only)?;
    let connector = TlsConnector::from(cfg);
    let server_name = server_name_from_host(connect_host)?;
    let tls_stream = timeout(CONNECT_TIMEOUT, connector.connect(server_name, base))
        .await
        .map_err(|_| "TLS handshake timed out".to_string())?
        .map_err(|e| format!("TLS handshake failed: {e}"))?;
    Ok((TransportStream::Tls(Box::new(tls_stream)), Some(outcome)))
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
        let (mut stream, outcome_opt) = open_target_stream(
            &connect_host,
            &header_host,
            port,
            use_tls,
            use_tls,
            &params.tls,
            false,
        )
        .await?;

        let body_bytes = match &params.body {
            Some(b) if params.body_base64 => BASE64
                .decode(b)
                .map_err(|e| format!("Invalid base64 request body: {e}"))?,
            Some(b) => b.as_bytes().to_vec(),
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

        let peer_fingerprint = outcome_opt.and_then(|o| {
            o.lock()
                .ok()
                .and_then(|g| g.leaf_der.as_deref().map(sha256_fingerprint))
        });

        let (body, body_base64) = if params.response_base64 {
            (BASE64.encode(&raw_body), true)
        } else {
            (String::from_utf8_lossy(&raw_body).into_owned(), false)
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

pub struct WsHandle {
    pub tx: mpsc::UnboundedSender<WsMessage>,
    pub task: tokio::task::JoinHandle<()>,
}

pub async fn open_websocket(
    params: WsOpenParams,
    emit: mpsc::UnboundedSender<serde_json::Value>,
) -> Result<WsHandle, String> {
    let parsed = Url::parse(&params.url).map_err(|e| format!("Invalid WebSocket URL: {e}"))?;
    let scheme = parsed.scheme();
    if scheme != "ws" && scheme != "wss" {
        return Err(format!("Unsupported WebSocket scheme: {scheme}"));
    }
    let (connect_host, header_host) = url_hosts(&parsed)?;
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if scheme == "wss" { 443 } else { 80 });
    let use_tls = scheme == "wss";

    let (stream, _) = open_target_stream(
        &connect_host,
        &header_host,
        port,
        use_tls,
        true,
        &params.tls,
        false,
    )
    .await?;
    let mut request = params
        .url
        .as_str()
        .into_client_request()
        .map_err(|e| format!("Invalid WebSocket request: {e}"))?;
    for (k, v) in &params.headers {
        let name =
            tokio_tungstenite::tungstenite::http::header::HeaderName::from_bytes(k.as_bytes())
                .map_err(|e| format!("Invalid header name: {e}"))?;
        let val = HeaderValue::from_str(v).map_err(|e| format!("Invalid header value: {e}"))?;
        request.headers_mut().insert(name, val);
    }

    let (ws_stream, _) = timeout(
        CONNECT_TIMEOUT,
        tokio_tungstenite::client_async(request, stream),
    )
    .await
    .map_err(|_| "WebSocket handshake timed out".to_string())?
    .map_err(|e| format!("WebSocket handshake failed: {e}"))?;

    let (mut sink, mut source) = ws_stream.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<WsMessage>();
    let id = params.id.clone();

    let task = tokio::spawn(async move {
        let mut close_code: u16 = 1000;
        let mut close_reason = String::new();
        loop {
            tokio::select! {
                outgoing = rx.recv() => {
                    match outgoing {
                        Some(msg) => {
                            let closing = matches!(msg, WsMessage::Close(_));
                            if sink.send(msg).await.is_err() || closing {
                                break;
                            }
                        }
                        None => {
                            let _ = sink.send(WsMessage::Close(None)).await;
                            break;
                        }
                    }
                }
                incoming = source.next() => {
                    match incoming {
                        Some(Ok(WsMessage::Text(text))) => {
                            let _ = emit.send(serde_json::json!({
                                "event": "ws-message",
                                "id": id,
                                "text": text.as_str(),
                            }));
                        }
                        Some(Ok(WsMessage::Binary(bin))) => {
                            let _ = emit.send(serde_json::json!({
                                "event": "ws-message",
                                "id": id,
                                "base64": BASE64.encode(bin),
                            }));
                        }
                        Some(Ok(WsMessage::Ping(p))) => {
                            let _ = sink.send(WsMessage::Pong(p)).await;
                        }
                        Some(Ok(WsMessage::Close(frame))) => {
                            let _ = sink.send(WsMessage::Close(frame.clone())).await;
                            if let Some(cf) = frame {
                                close_code = cf.code.into();
                                close_reason = cf.reason.to_string();
                            }
                            break;
                        }
                        Some(Ok(_)) => {}
                        Some(Err(err)) => {
                            close_code = 1006;
                            close_reason = err.to_string();
                            break;
                        }
                        None => {
                            close_code = 1006;
                            break;
                        }
                    }
                }
            }
        }
        let _ = sink.close().await;
        let _ = emit.send(serde_json::json!({
            "event": "ws-close",
            "id": id,
            "code": close_code,
            "reason": close_reason,
        }));
    });

    Ok(WsHandle { tx, task })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair};
    use tokio::io::AsyncBufReadExt;
    use tokio::net::TcpListener;
    use tokio_rustls::TlsAcceptor;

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
}
