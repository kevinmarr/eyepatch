//! Uninstalling Agent Bridge: Settings' "Uninstall" button, the `uninstall`
//! command of an installed copy, and Windows' Installed apps (through the
//! setup program, which runs that command).
//!
//! It removes the browsers' registrations, Agent Bridge's own folder, and
//! everything it keeps in ~/.eyepatch (agents, Node, caches, logs, deleted
//! mods), except each profile's mods and chats. Those stay for a reinstall;
//! Settings' "Delete all mods" is how they go. A profile that has no mods
//! left has nothing worth keeping, so it goes too, and so does ~/.eyepatch
//! once it's empty.

use std::path::{Path, PathBuf};

use crate::config::{home, self_exe, user_home};
use crate::mods::mod_ids_in;

/// The macOS installer package's id (scripts/macos-pkg.sh).
const PKG_ID: &str = "eyepatch.agent-bridge";

/// Installed apps' entry, which the setup program adds on Windows.
const UNINSTALL_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\EyepatchAgentBridge";

/// Where the installers put Agent Bridge (install.sh, install.ps1, the macOS
/// package and the Windows setup program).
fn install_dir() -> PathBuf {
    if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| user_home().join("AppData").join("Local")).join("Eyepatch")
    } else if cfg!(target_os = "macos") {
        user_home().join("Library").join("Application Support").join("Eyepatch")
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| user_home().join(".local").join("share")).join("eyepatch")
    }
}

/// This executable's folder, if it's the one the installers use. A build run
/// from source (or from anywhere else) never deletes the folder it's in.
fn own_folder() -> Option<PathBuf> {
    let dir = self_exe().canonicalize().ok()?.parent()?.to_path_buf();
    (install_dir().canonicalize().ok()? == dir).then_some(dir)
}

/// Whether a profile folder holds mods: in its own mods folder, or the
/// folder it chose (profile.json).
fn has_mods(profile_dir: &Path) -> bool {
    let has = |dir: &Path| mod_ids_in(dir).is_ok_and(|ids| !ids.is_empty());
    let chosen = std::fs::read_to_string(profile_dir.join("profile.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v["modsFolder"].as_str().map(PathBuf::from));
    has(&profile_dir.join("mods")) || chosen.is_some_and(|d| has(&d))
}

/// What to delete from ~/.eyepatch: everything but the profiles that have mods.
fn leftovers(home: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(home) else { return vec![] };
    let mut out = Vec::new();
    for e in entries.flatten() {
        let path = e.path();
        if e.file_name() != "profiles" {
            out.push(path);
            continue;
        }
        for p in std::fs::read_dir(&path).into_iter().flatten().flatten() {
            if !has_mods(&p.path()) {
                out.push(p.path());
            }
        }
    }
    out.sort();
    out
}

fn remove(path: &Path) {
    let result = if path.is_dir() && !path.is_symlink() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
    if let Err(e) = result {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!("Couldn't delete {}: {e}", path.display());
        }
    }
}

/// Stop the other copies of Agent Bridge (other browsers' and profiles'),
/// so they don't write into ~/.eyepatch again after it's cleaned up. On
/// Windows this happens after we exit (see `finish_on_windows`).
#[cfg(unix)]
fn stop_other_copies() {
    let me = std::process::id().to_string();
    let Ok(out) = std::process::Command::new("pgrep").args(["-x", "eyepatch-agent-bridge"]).output() else { return };
    for pid in String::from_utf8_lossy(&out.stdout).split_whitespace().filter(|p| *p != me) {
        if let Ok(pid) = pid.parse::<i32>() {
            unsafe { libc::kill(pid, libc::SIGTERM) };
        }
    }
}

/// Uninstall. Returns once everything that can be deleted now is; on
/// Windows, files in use (this executable, logs) go once this process exits.
pub fn uninstall() {
    crate::register::uninstall();
    #[cfg(unix)]
    stop_other_copies();
    let mut paths = leftovers(home());
    paths.extend(own_folder());
    if cfg!(windows) {
        finish_on_windows(&paths);
        return;
    }
    for p in &paths {
        remove(p);
    }
    let _ = std::fs::remove_dir(home().join("profiles")); // only if empty
    let _ = std::fs::remove_dir(home());
    if cfg!(target_os = "macos") {
        // The package's receipt, so macOS doesn't think it's still installed.
        let _ = std::process::Command::new("pkgutil")
            .args(["--volume", &user_home().to_string_lossy(), "--forget", PKG_ID])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    println!("Uninstalled Eyepatch Agent Bridge.");
}

/// A running program's files can't be deleted on Windows, so a hidden
/// cmd.exe stops every copy of Agent Bridge and deletes them once this one
/// has exited. Also removes Installed apps' entry.
fn finish_on_windows(paths: &[PathBuf]) {
    let _ = std::process::Command::new("reg")
        .args(["delete", UNINSTALL_KEY, "/f"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    let quote = |p: &Path| format!("\"{}\"", p.display());
    let mut script = String::from("ping -n 3 127.0.0.1 >nul & taskkill /f /t /im eyepatch-agent-bridge.exe >nul 2>&1");
    for p in paths {
        if p.is_dir() {
            script.push_str(&format!(" & rd /s /q {}", quote(p)));
        } else {
            script.push_str(&format!(" & del /f /q {}", quote(p)));
        }
    }
    script.push_str(&format!(" & rd {} & rd {}", quote(&home().join("profiles")), quote(home())));
    spawn_hidden_cmd(&script);
    println!("Uninstalled Eyepatch Agent Bridge.");
}

#[cfg(windows)]
fn spawn_hidden_cmd(script: &str) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("cmd.exe")
        .raw_arg(format!("/d /c {script}"))
        .current_dir(std::env::temp_dir())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn();
}

#[cfg(not(windows))]
fn spawn_hidden_cmd(_script: &str) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_profiles_with_mods() {
        let root = std::env::temp_dir().join(format!("eyepatch-uninstall-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let chosen = root.join("chosen");
        for dir in ["agents/x", "logs", "trash", "profiles/withmods/mods", "profiles/empty/mods", "profiles/chose/sessions"] {
            std::fs::create_dir_all(root.join("home").join(dir)).unwrap();
        }
        std::fs::create_dir_all(&chosen).unwrap();
        let home = root.join("home");
        std::fs::write(home.join("settings.json"), "{}").unwrap();
        std::fs::write(home.join("profiles/withmods/mods/a.user.js"), "x").unwrap();
        std::fs::write(home.join("profiles/empty/mods/notes.txt"), "x").unwrap();
        std::fs::write(chosen.join("b.user.css"), "x").unwrap();
        std::fs::write(home.join("profiles/chose/profile.json"), serde_json::json!({ "modsFolder": chosen }).to_string()).unwrap();

        let names: Vec<String> = leftovers(&home).iter().map(|p| p.strip_prefix(&home).unwrap().to_string_lossy().replace('\\', "/")).collect();
        assert_eq!(names, ["agents", "logs", "profiles/empty", "settings.json", "trash"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
