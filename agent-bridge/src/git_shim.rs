//! On a Mac without the Command Line Developer Tools, /usr/bin/git is a stub
//! that pops up an "install the tools" dialog every time it runs. Agents like
//! Codex run `git` in their folder (~/.eyepatch/mods, never a repo) during
//! each turn, so the dialog keeps coming back. Agents are started with a
//! folder ahead of the rest of PATH holding a `git` that just fails, so they
//! see "no git" and carry on without the dialog. Once the tools are installed,
//! the real git is used again.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::config::home;

const SCRIPT: &str = "#!/bin/sh\n# Eyepatch: the developer tools aren't installed, so git would show an install dialog.\nexit 1\n";

fn shim_dir() -> PathBuf {
    home().join("shims")
}

/// Whether the shim is needed: macOS without the developer tools. Checked
/// once per run, so installing the tools takes effect the next time Agent
/// Bridge starts.
fn needed() -> bool {
    static NEEDED: OnceLock<bool> = OnceLock::new();
    *NEEDED.get_or_init(|| {
        if !cfg!(target_os = "macos") {
            return false;
        }
        // Fails when the tools aren't installed (and, unlike git, shows no dialog).
        let missing = std::process::Command::new("xcode-select")
            .arg("-p")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| !s.success());
        if missing {
            crate::info!("[git] the developer tools aren't installed; agents get a git that fails quietly");
        }
        missing
    })
}

fn write_shim(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let file = dir.join("git");
    if std::fs::read_to_string(&file).ok().as_deref() != Some(SCRIPT) {
        std::fs::write(&file, SCRIPT)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(())
}

/// Put the git shim ahead of an agent's PATH (its own, or Agent Bridge's), when it's needed.
pub fn apply(env: &mut BTreeMap<String, String>) {
    if needed() {
        prepend(env, &shim_dir());
    }
}

fn prepend(env: &mut BTreeMap<String, String>, dir: &Path) {
    if let Err(e) = write_shim(dir) {
        crate::error!("[git] couldn't write the git shim: {e}");
        return;
    }
    let rest = env.get("PATH").map(Into::into).or_else(|| std::env::var_os("PATH"));
    let mut dirs = vec![dir.to_path_buf()];
    dirs.extend(rest.iter().flat_map(std::env::split_paths));
    if let Ok(path) = std::env::join_paths(dirs) {
        env.insert("PATH".into(), path.to_string_lossy().into_owned());
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn the_shim_goes_ahead_of_path_and_fails_quietly() {
        let dir = home().join("shims-test");
        let mut env = BTreeMap::from([("PATH".to_string(), "/usr/bin:/bin".to_string())]);
        prepend(&mut env, &dir);
        assert_eq!(env["PATH"], format!("{}:/usr/bin:/bin", dir.display()));
        let out = std::process::Command::new("git").arg("--version").env("PATH", &env["PATH"]).output().unwrap();
        assert_eq!(out.status.code(), Some(1));
        assert!(out.stdout.is_empty());
    }
}
