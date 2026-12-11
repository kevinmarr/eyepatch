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

/// Every Chromium-based browser's user data folder, which holds its profiles.
fn user_data_dirs() -> Vec<PathBuf> {
    if !cfg!(windows) {
        return browser_dirs();
    }
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| user_home().join("AppData").join("Local"));
    [
        r"Google\Chrome",
        r"Google\Chrome Beta",
        r"Google\Chrome Dev",
        r"Google\Chrome SxS",
        "Chromium",
        r"BraveSoftware\Brave-Browser",
        r"Microsoft\Edge",
        r"Microsoft\Edge Beta",
        r"Microsoft\Edge Dev",
        r"Microsoft\Edge SxS",
        "Vivaldi",
    ]
    .iter()
    .map(|d| local.join(d).join("User Data"))
    .collect()
}

/// How many browser profiles on this computer have Eyepatch installed from
/// the Chrome Web Store. Chrome keeps an installed extension's files in the
/// profile's Extensions/<id> and deletes them when it's removed. An unpacked
/// copy (development) isn't counted: its files are wherever it was loaded from.
pub fn profiles_with_eyepatch() -> usize {
    profiles_with_extension(&user_data_dirs())
}

fn profiles_with_extension(user_data: &[PathBuf]) -> usize {
    user_data
        .iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("Preferences").is_file() && p.join("Extensions").join(EXTENSION_ID).is_dir())
        .count()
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

/// Windows, when someone double-clicks the executable rather than a browser
/// starting it: copy it to %LOCALAPPDATA%\Eyepatch and register it from there,
/// as install.ps1 does, then wait for Enter so the console window doesn't
/// vanish unread. Settings' Install button downloads the setup program
/// (setup/) instead, which shows no console; this is for a copy taken from the
/// release's zip.
pub fn setup() -> i32 {
    let code = match set_up_from_download() {
        Ok(version) => {
            println!("\nInstalled Eyepatch Agent Bridge {version}.");
            println!("Go back to your browser to finish setting up Eyepatch.");
            0
        }
        Err(e) => {
            eprintln!("\nCouldn't install Eyepatch Agent Bridge: {e}");
            1
        }
    };
    println!("\nPress Enter to close this window.");
    let _ = std::io::stdin().read_line(&mut String::new());
    code
}

fn set_up_from_download() -> Result<String, String> {
    let me = self_exe();
    let dir = windows_dir();
    let exe = dir.join("eyepatch-agent-bridge.exe");
    let same = |a: &Path, b: &Path| matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b);
    if !same(&me, &exe) {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        if exe.exists() {
            // A running copy can't be overwritten, but it can be renamed out of the way.
            let mut old = exe.clone().into_os_string();
            old.push(".old");
            let _ = std::fs::remove_file(&old);
            let _ = std::fs::rename(&exe, &old);
        }
        std::fs::copy(&me, &exe).map_err(|e| format!("couldn't copy it to {}: {e}", dir.display()))?;
        // The copy keeps the download's mark of the web; it's the same signed file, so drop it.
        let mut mark = exe.clone().into_os_string();
        mark.push(":Zone.Identifier");
        let _ = std::fs::remove_file(&mark);
    }
    // Register from the installed copy, so the browsers run that one.
    let status = std::process::Command::new(&exe).arg("install").status().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("registering with the browsers failed".into());
    }
    let out = std::process::Command::new(&exe).arg("version").output().map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Installed apps' entry, which the setup program (setup/) adds.
const UNINSTALL_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\EyepatchAgentBridge";

/// After Agent Bridge updates itself: have Installed apps show the new
/// version, if the setup program added it there.
pub fn update_installed_apps_version(version: &str) {
    if cfg!(windows) && reg(&["query", UNINSTALL_KEY]) {
        reg(&["add", UNINSTALL_KEY, "/v", "DisplayVersion", "/t", "REG_SZ", "/d", version, "/f"]);
    }
}

/// Remove every registration (see uninstall.rs for the rest of uninstalling).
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_profiles_that_have_the_extension() {
        let root = std::env::temp_dir().join(format!("eyepatch-profiles-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let chrome = root.join("chrome");
        for (profile, has) in [("Default", true), ("Profile 1", false), ("Profile 2", true)] {
            let dir = chrome.join(profile);
            std::fs::create_dir_all(dir.join("Extensions").join(if has { EXTENSION_ID } else { "other" })).unwrap();
            std::fs::write(dir.join("Preferences"), "{}").unwrap();
        }
        // Not a profile: no Preferences.
        std::fs::create_dir_all(chrome.join("System Profile").join("Extensions").join(EXTENSION_ID)).unwrap();
        assert_eq!(profiles_with_extension(&[chrome, root.join("missing")]), 2);
        let _ = std::fs::remove_dir_all(&root);
    }
}
