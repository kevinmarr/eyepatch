//! Registering Agent Bridge as a native messaging host, so the extension can
//! start it with chrome.runtime.connectNative(). Each Chromium-based browser
//! looks for a small JSON manifest in its own folder (a registry key pointing
//! at one on Windows). It names the program to run and the only extension
//! allowed to run it.
//! https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging

use std::path::{Path, PathBuf};

use serde_json::json;

use crate::config::{home, self_exe, user_home, EXTENSION_ID, HOST_NAME};

/// Per-user config folders of Chromium-based browsers; manifests go in NativeMessagingHosts inside.
fn browser_dirs() -> Vec<PathBuf> {
    let home = user_home();
    if cfg!(target_os = "macos") {
        let base = home.join("Library").join("Application Support");
        return [
            "Google/Chrome",
            "Google/Chrome Beta",
            "Google/Chrome Dev",
            "Google/Chrome Canary",
            "Chromium",
            "BraveSoftware/Brave-Browser",
            "Microsoft Edge",
            "Microsoft Edge Beta",
            "Microsoft Edge Dev",
            "Microsoft Edge Canary",
            "Vivaldi",
            "Arc/User Data",
        ]
        .iter()
        .map(|d| base.join(d))
        .collect();
    }
    let base = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config"));
    [
        "google-chrome",
        "google-chrome-beta",
        "google-chrome-unstable",
        "chromium",
        "BraveSoftware/Brave-Browser",
        "microsoft-edge",
        "microsoft-edge-beta",
        "microsoft-edge-dev",
        "vivaldi",
    ]
    .iter()
    .map(|d| base.join(d))
    .collect()
}

/// Windows registry keys (under HKCU) whose NativeMessagingHosts subkey browsers read.
const WINDOWS_KEYS: &[&str] =
    &[r"Software\Google\Chrome", r"Software\Chromium", r"Software\BraveSoftware\Brave-Browser", r"Software\Microsoft\Edge", r"Software\Vivaldi"];

#[derive(Default)]
pub struct InstallOptions {
    /// Point Chrome at the dev shim, which connects to `cargo run -- dev`, instead of starting Agent Bridge itself.
    pub dev: bool,
    /// Only write the manifest into this NativeMessagingHosts folder (e.g. a test profile's).
    pub dir: Option<PathBuf>,
}

/// The program Chrome runs: this executable, or a small launcher script when
/// it needs arguments (the dev shim) or a custom EYEPATCH_HOME (Chrome doesn't
/// always pass our environment on), since a manifest can't give either.
fn host_program(opts: &InstallOptions) -> std::io::Result<PathBuf> {
    let custom_home = std::env::var("EYEPATCH_HOME").ok();
    if !opts.dev && custom_home.is_none() {
        return Ok(self_exe());
    }
    let mode = if opts.dev { "shim" } else { "host" };
    let where_ = opts.dir.clone().unwrap_or_else(|| home().join("hosts"));
    std::fs::create_dir_all(&where_)?;
    let exe = self_exe();
    let exe = exe.display();
    let (file, script) = if cfg!(windows) {
        let set = custom_home.map(|h| format!("set \"EYEPATCH_HOME={h}\"\r\n")).unwrap_or_default();
        (where_.join(format!("{HOST_NAME}-{mode}.cmd")), format!("@echo off\r\n{set}\"{exe}\" {mode} %*\r\n"))
    } else {
        let set = custom_home.map(|h| format!("export EYEPATCH_HOME='{}'\n", h.replace('\'', "'\\''"))).unwrap_or_default();
        (where_.join(format!("{HOST_NAME}-{mode}")), format!("#!/bin/sh\n{set}exec \"{exe}\" {mode} \"$@\"\n"))
    };
    std::fs::write(&file, script)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(file)
}

fn manifest(program: &Path) -> String {
    serde_json::to_string_pretty(&json!({
        "name": HOST_NAME,
        "description": "Eyepatch Agent Bridge: runs coding agents for the Eyepatch extension",
        "path": program,
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{EXTENSION_ID}/")],
    }))
    .unwrap()
}

fn manifest_file() -> String {
    format!("{HOST_NAME}.json")
}

fn windows_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| user_home().join("AppData").join("Local")).join("Eyepatch")
}

fn reg(args: &[&str]) -> bool {
    std::process::Command::new("reg")
        .args(args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Register with every installed browser (or just `dir`). Returns where manifests were written.
pub fn install(opts: InstallOptions) -> std::io::Result<Vec<String>> {
    let json = manifest(&host_program(&opts)?);
    let mut written = Vec::new();
    if let Some(dir) = &opts.dir {
        std::fs::create_dir_all(dir)?;
        std::fs::write(dir.join(manifest_file()), &json)?;
        written.push(dir.display().to_string());
    } else if cfg!(windows) {
        let dir = windows_dir();
        std::fs::create_dir_all(&dir)?;
        let file = dir.join(manifest_file());
        std::fs::write(&file, &json)?;
        let file = file.display().to_string();
        for key in WINDOWS_KEYS {
            let full = format!(r"HKCU\{key}\NativeMessagingHosts\{HOST_NAME}");
            if reg(&["add", &full, "/ve", "/t", "REG_SZ", "/d", &file, "/f"]) {
                written.push(full);
            }
        }
    } else {
        for dir in browser_dirs() {
            if !dir.exists() {
                continue; // that browser isn't installed
            }
            let hosts = dir.join("NativeMessagingHosts");
            std::fs::create_dir_all(&hosts)?;
            std::fs::write(hosts.join(manifest_file()), &json)?;
            written.push(hosts.display().to_string());
        }
    }
    if written.is_empty() {
        println!("No Chromium-based browser found to register with.");
    } else {
        println!("Registered {HOST_NAME} with:\n  {}", written.join("\n  "));
    }
    Ok(written)
}

/// Remove every registration (Agent Bridge's own files in ~/.eyepatch are left alone).
pub fn uninstall() {
    if cfg!(windows) {
        for key in WINDOWS_KEYS {
            reg(&["delete", &format!(r"HKCU\{key}\NativeMessagingHosts\{HOST_NAME}"), "/f"]);
        }
        let _ = std::fs::remove_file(windows_dir().join(manifest_file()));
    } else {
        for dir in browser_dirs() {
            let _ = std::fs::remove_file(dir.join("NativeMessagingHosts").join(manifest_file()));
        }
    }
    let _ = std::fs::remove_dir_all(home().join("hosts"));
    println!("Unregistered {HOST_NAME}.");
}
