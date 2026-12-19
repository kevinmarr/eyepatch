//! Logging. When Chrome runs Agent Bridge, stdout carries native messages, so
//! nothing else may be written there: logs go to stderr and to
//! ~/.eyepatch/logs/agent-bridge.log (rotated at 5 MB).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::SystemTime;

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

const MAX_BYTES: u64 = 5 * 1024 * 1024;

static FILE: Mutex<Option<(PathBuf, u64)>> = Mutex::new(None);
/// Commands run by people (and their agents) show warnings and errors only.
static QUIET: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn quiet() {
    QUIET.store(true, std::sync::atomic::Ordering::Relaxed);
}

pub fn set_up(to_file: bool) {
    if !to_file {
        return;
    }
    let dir = crate::config::log_dir();
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("agent-bridge.log");
    let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    *FILE.lock().unwrap() = Some((file, size));
}

pub fn log(level: &str, text: &str) {
    if level == "info" && QUIET.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let line = format!("{} {:<5} {}\n", humantime::format_rfc3339_millis(SystemTime::now()), level, text);
    let _ = std::io::stderr().write_all(line.as_bytes());
    let mut guard = FILE.lock().unwrap();
    let Some((file, size)) = guard.as_mut() else { return };
    // A full disk shouldn't take Agent Bridge down.
    if *size + line.len() as u64 > MAX_BYTES {
        let _ = std::fs::rename(&*file, file.with_extension("log.1"));
        *size = 0;
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&*file) {
        if f.write_all(line.as_bytes()).is_ok() {
            *size += line.len() as u64;
        }
    }
}

#[macro_export]
macro_rules! info {
    ($($t:tt)*) => { $crate::log::log("info", &format!($($t)*)) };
}

#[macro_export]
macro_rules! warn {
    ($($t:tt)*) => { $crate::log::log("warn", &format!($($t)*)) };
}

#[macro_export]
macro_rules! error {
    ($($t:tt)*) => { $crate::log::log("error", &format!($($t)*)) };
}

/// Log a child process's output line by line, prefixed with its name.
pub async fn log_stream(prefix: String, stream: impl AsyncRead + Unpin) {
    let mut lines = BufReader::new(stream).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim_end();
        if !line.is_empty() {
            log("info", &format!("[{prefix}] {line}"));
        }
    }
}
