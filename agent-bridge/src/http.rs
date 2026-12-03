//! HTTP(S) downloads, on a blocking thread so the event loop keeps going.
//! Uses the operating system's trusted certificates and the usual proxy
//! variables (HTTPS_PROXY, NO_PROXY…).

use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::sync::mpsc;
use ureq::tls::{RootCerts, TlsConfig};

pub struct Response {
    pub status: u16,
    /// The Content-Type header, without parameters.
    pub content_type: Option<String>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

fn agent(timeout: Option<Duration>) -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(timeout)
        .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
        .user_agent(format!("eyepatch-agent-bridge/{}", crate::config::VERSION))
        .build()
        .into()
}

/// GET a URL (following redirects). `headers` are extra request headers.
pub async fn get(url: &str, timeout: Option<Duration>, headers: &[(&str, &str)]) -> Result<Response, String> {
    let url = url.to_string();
    let headers: Vec<(String, String)> = headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    tokio::task::spawn_blocking(move || {
        let mut req = agent(timeout).get(&url);
        for (k, v) in &headers {
            req = req.header(k, v);
        }
        let mut res = req.call().map_err(describe)?;
        let status = res.status().as_u16();
        let content_type = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.split(';').next().unwrap_or("").trim().to_string());
        let body = res.body_mut().with_config().limit(u64::MAX).read_to_vec().map_err(describe)?;
        Ok(Response { status, content_type, body })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Progress of a download: bytes received, and the total if the server said.
pub type Progress = (u64, Option<u64>);

/// Download a URL into `dest`, reporting progress. Returns the sha256 (hex) of what was written.
pub async fn download(url: &str, dest: PathBuf, progress: mpsc::UnboundedSender<Progress>) -> Result<String, String> {
    let url = url.to_string();
    tokio::task::spawn_blocking(move || {
        let mut res = agent(None).get(&url).call().map_err(describe)?;
        let status = res.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(format!("Download failed (HTTP {status})"));
        }
        let total = res.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok());
        let mut reader = res.body_mut().with_config().limit(u64::MAX).reader();
        let mut file = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        let mut received = 0u64;
        let _ = progress.send((0, total));
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            received += n as u64;
            let _ = progress.send((received, total));
        }
        file.flush().map_err(|e| e.to_string())?;
        Ok(hex(&hash.finalize()))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn describe(e: ureq::Error) -> String {
    match e {
        ureq::Error::Timeout(_) => "timed out".into(),
        ureq::Error::Io(e) => e.to_string(),
        e => e.to_string(),
    }
}
