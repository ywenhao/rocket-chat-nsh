use std::io::{BufReader, Cursor};
use std::sync::{Arc, Mutex};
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
use x509_parser::prelude::{FromDer, GeneralName, ParsedExtension, X509Certificate};

use super::{ClientIdentityConfig, InspectedCertificate, SiteTlsConfig};

pub fn sha256_fingerprint(der: &[u8]) -> String {
    let digest = Sha256::digest(der);
    digest
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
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

fn load_system_roots() -> RootCertStore {
    let mut store = RootCertStore::empty();
    let result = rustls_native_certs::load_native_certs();

    for cert in result.certs {
        let _ = store.add(cert);
    }

    store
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

pub(super) fn build_tls_config(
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
