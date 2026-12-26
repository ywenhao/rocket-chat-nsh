use std::io::{BufReader, Cursor};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use p12_keystore::{KeyStore, KeyStoreEntry};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{
    ClientConfig, DigitallySignedStruct, Error as RustlsError, RootCertStore, SignatureScheme,
};

use sha2::{Digest, Sha256};
use tokio::sync::OnceCell;
use x509_parser::prelude::{FromDer, GeneralName, ParsedExtension, X509Certificate};

use super::{ClientIdentityConfig, InspectedCertificate, SiteTlsConfig};

pub fn sha256_fingerprint(der: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let digest = Sha256::digest(der);
    let mut out = String::with_capacity(95);

    for (i, &b) in digest.iter().enumerate() {
        if i > 0 {
            out.push(':');
        }

        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0F) as usize] as char);
    }

    out
}

pub(super) fn normalize_fingerprint(fp: &str) -> String {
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

pub(super) fn der_to_pem(der: &[u8]) -> String {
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

pub(super) fn sanitize_cert_text(input: String) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .take(1024)
        .collect::<String>()
}

pub(super) fn format_utc(ts: i64) -> String {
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

pub(super) fn parse_certificate_info(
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

fn shared_crypto_provider() -> Arc<rustls::crypto::CryptoProvider> {
    static PROVIDER: OnceLock<Arc<rustls::crypto::CryptoProvider>> = OnceLock::new();
    PROVIDER
        .get_or_init(|| {
            #[allow(deprecated)]
            Arc::new(rustls::crypto::ring::default_provider())
        })
        .clone()
}

fn load_system_roots() -> RootCertStore {
    let mut store = RootCertStore::empty();
    let result = rustls_native_certs::load_native_certs();

    for cert in result.certs {
        let _ = store.add(cert);
    }

    store
}

async fn shared_system_verifier() -> Result<Option<Arc<dyn ServerCertVerifier>>, String> {
    static SYSTEM_VERIFIER: OnceCell<Option<Arc<dyn ServerCertVerifier>>> = OnceCell::const_new();
    SYSTEM_VERIFIER
        .get_or_try_init(|| async {
            let provider = shared_crypto_provider();
            tokio::task::spawn_blocking(move || {
                let roots = load_system_roots();
                if roots.is_empty() {
                    return Ok(None);
                }

                let verifier = rustls::client::WebPkiServerVerifier::builder_with_provider(
                    Arc::new(roots),
                    provider,
                )
                .build()
                .map_err(|e| format!("System root verifier failed: {e}"))?;
                Ok(Some(verifier as Arc<dyn ServerCertVerifier>))
            })
            .await
            .map_err(|e| format!("System root task failed: {e}"))?
        })
        .await
        .cloned()
}

pub(super) fn load_pem_roots(pems: &[String]) -> Result<RootCertStore, String> {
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
pub(super) struct CaptureOutcome {
    pub(super) leaf_der: Option<Vec<u8>>,
    pub(super) trust_source: String,
    pub(super) verified: bool,
    pub(super) error: Option<String>,
}

#[derive(Debug)]
struct EnterpriseVerifier {
    system_verifier: Option<Arc<dyn ServerCertVerifier>>,
    site_verifier: Option<Arc<dyn ServerCertVerifier>>,
    trusted_fingerprints: Vec<String>,
    revoked_fingerprints: Vec<String>,
    inspect_only: bool,
    outcome: Option<Arc<Mutex<CaptureOutcome>>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl EnterpriseVerifier {
    fn new(
        config: &SiteTlsConfig,
        system_verifier: Option<Arc<dyn ServerCertVerifier>>,
        inspect_only: bool,
        outcome: Option<Arc<Mutex<CaptureOutcome>>>,
        provider: Arc<rustls::crypto::CryptoProvider>,
    ) -> Result<Self, String> {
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

    fn record_outcome(&self, verified: bool, trust_source: &str, error: Option<String>) {
        if let Some(outcome) = &self.outcome {
            if let Ok(mut guard) = outcome.lock() {
                guard.verified = verified;
                guard.trust_source = trust_source.to_string();
                guard.error = error;
            }
        }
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
        if let Some(outcome) = &self.outcome {
            if let Ok(mut guard) = outcome.lock() {
                guard.leaf_der = Some(end_entity.as_ref().to_vec());
            }
        }

        if !self.revoked_fingerprints.is_empty() {
            let leaf_fp = normalize_fingerprint(&sha256_fingerprint(end_entity.as_ref()));
            let any_revoked = std::iter::once(leaf_fp)
                .chain(
                    intermediates
                        .iter()
                        .map(|c| normalize_fingerprint(&sha256_fingerprint(c.as_ref()))),
                )
                .any(|fp| self.revoked_fingerprints.iter().any(|r| r == &fp));

            if any_revoked {
                self.record_outcome(false, "untrusted", Some("Certificate revoked".to_string()));

                if self.inspect_only {
                    return Ok(ServerCertVerified::assertion());
                }

                return Err(RustlsError::InvalidCertificate(
                    rustls::CertificateError::Revoked,
                ));
            }
        }

        if !self.trusted_fingerprints.is_empty() {
            match self.verify_pinned_leaf(end_entity, server_name, now) {
                Ok(()) => {
                    self.record_outcome(true, "site", None);
                    return Ok(ServerCertVerified::assertion());
                }

                Err(err) => {
                    self.record_outcome(false, "untrusted", Some(err.to_string()));
                    if self.inspect_only {
                        return Ok(ServerCertVerified::assertion());
                    }

                    return Err(err);
                }
            }
        }

        let mut last_err: Option<RustlsError> = None;

        if let Some(sys) = &self.system_verifier {
            match sys.verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now)
            {
                Ok(v) => {
                    self.record_outcome(true, "system", None);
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
                    self.record_outcome(true, "site", None);
                    return Ok(v);
                }

                Err(err) => last_err = Some(err),
            }
        }

        let err = last_err.unwrap_or_else(|| {
            RustlsError::InvalidCertificate(rustls::CertificateError::UnknownIssuer)
        });

        self.record_outcome(false, "untrusted", Some(err.to_string()));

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

fn tls_config_cache_key(tls: &SiteTlsConfig) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update([u8::from(tls.skip_system_roots)]);

    let feed_slice = |hasher: &mut Sha256, items: &[String]| {
        hasher.update((items.len() as u64).to_le_bytes());
        for s in items {
            hasher.update((s.len() as u64).to_le_bytes());
            hasher.update(s.as_bytes());
        }
    };

    feed_slice(&mut h, &tls.trusted_pems);
    feed_slice(&mut h, &tls.trusted_fingerprints);
    feed_slice(&mut h, &tls.revoked_fingerprints);

    match &tls.client_identity {
        Some(id) => {
            h.update([1u8]);
            for opt in [
                id.cert_pem.as_deref(),
                id.key_pem.as_deref(),
                id.p12_base64.as_deref(),
                id.p12_passphrase.as_deref(),
            ] {
                match opt {
                    Some(s) => {
                        h.update([1u8]);
                        h.update((s.len() as u64).to_le_bytes());
                        h.update(s.as_bytes());
                    }
                    None => h.update([0u8]),
                }
            }
        }
        None => h.update([0u8]),
    }

    h.finalize().into()
}

fn client_config_cache() -> &'static Mutex<Vec<([u8; 32], Arc<ClientConfig>)>> {
    static CACHE: OnceLock<Mutex<Vec<([u8; 32], Arc<ClientConfig>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::with_capacity(16)))
}

fn build_tls_config_sync(
    tls: &SiteTlsConfig,
    system_verifier: Option<Arc<dyn ServerCertVerifier>>,
    inspect_only: bool,
    outcome: Option<Arc<Mutex<CaptureOutcome>>>,
) -> Result<Arc<ClientConfig>, String> {
    let provider = shared_crypto_provider();
    let verifier = Arc::new(EnterpriseVerifier::new(
        tls,
        system_verifier,
        inspect_only,
        outcome,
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
    Ok(Arc::new(cfg))
}

pub(super) async fn build_tls_config(
    tls: &SiteTlsConfig,
    inspect_only: bool,
) -> Result<(Arc<ClientConfig>, Option<Arc<Mutex<CaptureOutcome>>>), String> {
    if !inspect_only {
        let key = tls_config_cache_key(tls);

        if let Ok(mut guard) = client_config_cache().lock() {
            if let Some(idx) = guard.iter().position(|(k, _)| *k == key) {
                let entry = guard.remove(idx);
                let cfg = entry.1.clone();
                guard.push(entry);
                return Ok((cfg, None));
            }
        }

        let sys_verifier = if tls.skip_system_roots {
            None
        } else {
            shared_system_verifier().await?
        };

        let needs_heavy_crypto = !tls.trusted_pems.is_empty() || tls.client_identity.is_some();
        let cfg = if needs_heavy_crypto {
            let owned_tls = tls.clone();
            tokio::task::spawn_blocking(move || {
                build_tls_config_sync(&owned_tls, sys_verifier, false, None)
            })
            .await
            .map_err(|e| format!("TLS config build task failed: {e}"))??
        } else {
            build_tls_config_sync(tls, sys_verifier, false, None)?
        };

        if let Ok(mut guard) = client_config_cache().lock() {
            if let Some(idx) = guard.iter().position(|(k, _)| *k == key) {
                guard.remove(idx);
            }

            if guard.len() >= 16 {
                guard.remove(0);
            }

            guard.push((key, cfg.clone()));
        }

        return Ok((cfg, None));
    }

    let sys_verifier = if tls.skip_system_roots {
        None
    } else {
        shared_system_verifier().await?
    };

    let outcome = Arc::new(Mutex::new(CaptureOutcome {
        leaf_der: None,
        trust_source: "untrusted".to_string(),
        verified: false,
        error: None,
    }));

    let cfg = if !tls.trusted_pems.is_empty() {
        let owned_tls = tls.clone();
        let outcome_clone = outcome.clone();
        tokio::task::spawn_blocking(move || {
            build_tls_config_sync(&owned_tls, sys_verifier, true, Some(outcome_clone))
        })
        .await
        .map_err(|e| format!("TLS inspect config task failed: {e}"))??
    } else {
        build_tls_config_sync(tls, sys_verifier, true, Some(outcome.clone()))?
    };

    Ok((cfg, Some(outcome)))
}
