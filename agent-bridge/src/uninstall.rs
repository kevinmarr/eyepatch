//! Uninstalling Agent Bridge: the `uninstall` command of an installed copy,
//! which Windows' Installed apps runs too (through the setup program).
//!
//! It removes the browsers' registrations, Agent Bridge's own folder, and what
//! it can make again from ~/.eyepatch: agents, Node, caches, logs, deleted
//! mods. The mods, their settings and the chats stay, for a reinstall or to
//! keep (they're the user's); deleting ~/.eyepatch removes them too. Nothing
//! else in ~/.eyepatch is touched, so nothing the user put there is lost.

use std::path::{Path, PathBuf};

use crate::config::{home, mods_dir, self_exe, tilde, user_home};

/// The macOS installer package's id (scripts/macos-pkg.sh).
const PKG_ID: &str = "eyepatch.agent-bridge";

/// Installed apps' entry, which the setup program adds on Windows.
const UNINSTALL_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\EyepatchAgentBridge";

/// Where the installers put Agent Bridge (install.sh, the macOS package and
/// the Windows setup program; install.ps1 did too, before it was removed).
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

/// What Agent Bridge keeps in ~/.eyepatch that it can make again.
const DISPOSABLE: &[&str] = &["agents", "cache", "dev.sock", "hosts", "logs", "registry.json", "runtime", "settings.json", "shims", "trash"];

/// What to delete from ~/.eyepatch: the DISPOSABLE things, the browser
/// tools' sockets (tools-<id>.sock), and files.rs's locks and temporary files.
fn leftovers(home: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(home) else { return vec![] };
    let mut out: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            DISPOSABLE.contains(&name.as_str())
                || (name.starts_with("tools-") && name.ends_with(".sock"))
                || (name.starts_with('.') && (name.ends_with(".lock") || name.ends_with(".tmp")))
        })
        .map(|e| e.path())
        .collect();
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
    // By the whole command line: process names are cut to 15 or 16
    // characters, shorter than "eyepatch-agent-bridge".
    let uid = unsafe { libc::getuid() }.to_string();
    let Ok(out) = std::process::Command::new("ps").args(["-U", &uid, "-o", "pid=,args="]).output() else { return };
    for pid in copies_of(&self_exe(), &String::from_utf8_lossy(&out.stdout)) {
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
}

/// The processes in `ps` output (pid, then command line) running `exe`, but this one.
#[cfg(unix)]
fn copies_of(exe: &Path, ps: &str) -> Vec<i32> {
    let exe = exe.to_string_lossy();
    ps.lines()
        .filter_map(|line| {
            let (pid, args) = line.trim_start().split_once(' ')?;
            let rest = args.trim_start().strip_prefix(exe.as_ref())?;
            (rest.is_empty() || rest.starts_with(' ')).then(|| pid.parse().ok()).flatten()
        })
        .filter(|&pid| pid != std::process::id() as i32)
        .collect()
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
    let _ = std::fs::remove_dir(home().join("mods")); // only if empty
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
    say_what_was_kept();
}

/// Where the mods and chats still are, if they are.
fn say_what_was_kept() {
    let mods = mods_dir();
    let elsewhere = !mods.starts_with(home());
    if home().exists() {
        let what = if elsewhere { "chats and your mods' settings" } else { "mods and chats" };
        println!("Your {what} are still in {}. Delete that folder to remove them too.", tilde(home()));
    }
    if elsewhere && mods.is_dir() {
        println!("Your mods are in {}.", tilde(&mods));
    }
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
    script.push_str(&format!(" & rd {} & rd {}", quote(&home().join("mods")), quote(home())));
    spawn_hidden_cmd(&script);
    println!("Uninstalled Eyepatch Agent Bridge.");
    say_what_was_kept();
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

    #[cfg(unix)]
    #[test]
    fn finds_other_copies_by_their_command_line() {
        let exe = Path::new("/Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge");
        let ps = format!(
            "  101 /Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge chrome-extension://ilbbppjdddgjalodmdcmgdigaakgblpe/\n\
             \x20 102 /Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge mcp\n\
             \x20 103 /Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge\n\
             \x20 104 vim /Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge\n\
             \x20 105 /Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge-old host\n\
             \x20 {} /Users/me/Library/Application Support/Eyepatch/eyepatch-agent-bridge uninstall\n",
            std::process::id()
        );
        assert_eq!(copies_of(exe, &ps), [101, 102, 103]);
    }

    #[test]
    fn deletes_only_what_it_can_make_again() {
        let home = std::env::temp_dir().join(format!("eyepatch-uninstall-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        for dir in ["agents/x", "logs", "trash", "mods", "sessions", "profiles/old/mods", "notes"] {
            std::fs::create_dir_all(home.join(dir)).unwrap();
        }
        for file in [
            "settings.json",
            "registry.json",
            "tools-42.sock",
            ".mods-state.json.lock",
            "mods/a.user.js",
            "mods-state.json",
            "mod-updates.json",
            "sessions/s.json",
            "profiles/old/mods/b.user.js",
            "notes.txt",
        ] {
            std::fs::write(home.join(file), "x").unwrap();
        }
        let names: Vec<String> = leftovers(&home).iter().map(|p| p.strip_prefix(&home).unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, [".mods-state.json.lock", "agents", "logs", "registry.json", "settings.json", "tools-42.sock", "trash"]);
        let _ = std::fs::remove_dir_all(&home);
    }
}
