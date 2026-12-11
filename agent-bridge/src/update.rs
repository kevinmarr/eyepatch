//! Agent Bridge replacing itself with the release the extension asks for. The
//! extension decides when (see BRIDGE_VERSION in extension/background.js), so
//! Agent Bridge only ever changes when a new extension version arrives.
//!
//! The new executable comes from the GitHub release for that exact version, is
//! checked against the release's SHA256SUMS, must be signed by the same Apple
//! team as this one (macOS, when this one is Developer ID signed), and must
//! say it's that version when run. It then replaces this executable in place;
//! the running process carries on until the extension restarts it.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::config::{self_exe, TARGET};
use crate::http;
use crate::proc;

pub const RELEASES: &str = "https://github.com/kevinmarr/eyepatch/releases/download";

#[derive(Default)]
pub struct UpdateOptions {
    /// Where releases are downloaded from (tests point this, or EYEPATCH_RELEASES_URL, at a local server).
    pub releases: Option<String>,
    /// The executable to replace (default: this one).
    pub exe: Option<PathBuf>,
    /// This build's platform, like darwin-arm64 or linux-x64 (default: TARGET).
    pub target: Option<String>,
}

fn is_version(v: &str) -> bool {
    let parts: Vec<&str> = v.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

pub async fn self_update(version: &str, opts: UpdateOptions) -> Result<(), String> {
    let target = match (&opts.target, TARGET) {
        (Some(t), _) => t.clone(),
        (None, Some(t)) => t.to_string(),
        (None, None) if opts.exe.is_none() => return Err("Agent Bridge is running from source; update it with git".into()),
        (None, None) => return Err("This build doesn't know its platform".into()),
    };
    let exe = opts.exe.clone().unwrap_or_else(self_exe);
    if !is_version(version) {
        return Err(format!("Not a version: {version}"));
    }

    let windows = target.starts_with("windows");
    let asset = format!("eyepatch-agent-bridge-{target}{}", if windows { ".zip" } else { ".tar.gz" });
    let releases = opts.releases.or_else(|| std::env::var("EYEPATCH_RELEASES_URL").ok()).unwrap_or_else(|| RELEASES.into());
    let base = format!("{releases}/v{version}");
    crate::info!("[update] downloading {base}/{asset}");

    // Next to the executable, so the final rename stays on one filesystem.
    let dir = exe.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
    let tmp = dir.join(format!(".update-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let result = install(&base, &asset, &exe, &tmp, version, windows).await;
    let _ = std::fs::remove_dir_all(&tmp);
    if result.is_ok() && windows && opts.exe.is_none() {
        crate::register::update_installed_apps_version(version);
    }
    result
}

async fn install(base: &str, asset: &str, exe: &Path, tmp: &Path, version: &str, windows: bool) -> Result<(), String> {
    let sums = download(&format!("{base}/SHA256SUMS")).await?;
    let expected = String::from_utf8_lossy(&sums)
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            let (sum, name) = (parts.next()?, parts.next()?);
            (name == asset || name == format!("*{asset}")).then(|| sum.to_lowercase())
        })
        .ok_or_else(|| format!("{asset} isn't listed in the release's SHA256SUMS"))?;

    let archive = download(&format!("{base}/{asset}")).await?;
    if http::sha256_hex(&archive) != expected {
        return Err("The download didn't match the release's checksum".into());
    }
    let file = tmp.join(asset);
    std::fs::write(&file, &archive).map_err(|e| e.to_string())?;
    // bsdtar (macOS, Windows) reads zip too.
    proc::run("tar", &["-xf", &file.to_string_lossy(), "-C", &tmp.to_string_lossy()]).await?;
    let fresh = tmp.join(if windows { "eyepatch-agent-bridge.exe" } else { "eyepatch-agent-bridge" });
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&fresh, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }

    if cfg!(target_os = "macos") {
        if let Some(team) = team_of(exe).await {
            check_signature(&team, &fresh).await?;
        }
        // When Chrome started Agent Bridge, macOS quarantines what it
        // downloads, and Gatekeeper then checks the new executable on its
        // first run. A bare executable can't carry its notarization ticket,
        // so that check needs Apple's servers: offline, or behind a firewall
        // that blocks them, Gatekeeper says it can't verify Agent Bridge and
        // the update fails. (A development build's download isn't notarized
        // at all, so Gatekeeper always kills it.) By now the download matches
        // the release's checksum and, for a signed build, is signed by the
        // same team, so the quarantine adds nothing.
        let _ = proc::run("xattr", &["-d", "com.apple.quarantine", &fresh.to_string_lossy()]).await;
    }
    let reported =
        proc::run(&fresh, &["version"]).await.map(|(out, _)| out.trim().to_string()).map_err(|e| format!("The download didn't run: {e}"))?;
    if reported != version {
        let shown = if reported.is_empty() { "(nothing)" } else { &reported };
        return Err(format!("The download says it's version {shown}, not {version}"));
    }

    if windows {
        // A running .exe can't be replaced, but it can be renamed out of the way.
        let old = old_exe(exe);
        let _ = std::fs::remove_file(&old);
        std::fs::rename(exe, &old).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&fresh, exe).map_err(|e| e.to_string())?;
    crate::info!("[update] installed {version}");
    Ok(())
}

fn old_exe(exe: &Path) -> PathBuf {
    let mut s = exe.as_os_str().to_owned();
    s.push(".old");
    PathBuf::from(s)
}

/// Remove what an update on Windows left behind (the previous executable).
pub fn clean_up_after_update() {
    if cfg!(windows) && TARGET.is_some() {
        let _ = std::fs::remove_file(old_exe(&self_exe()));
    }
}

async fn download(url: &str) -> Result<Vec<u8>, String> {
    if !url.starts_with("https://") && !url.starts_with("http://127.0.0.1") {
        return Err("Refusing to download over plain HTTP".into());
    }
    let res = http::get(url, Some(Duration::from_secs(300)), &[]).await?;
    if !res.ok() {
        return Err(format!("Couldn't download {url} (HTTP {})", res.status));
    }
    Ok(res.body)
}

/// The new executable has to be signed with a Developer ID from the same team
/// as this one. (An ad-hoc signed build accepts any build that passes the
/// checksum.)
async fn check_signature(team: &str, fresh: &Path) -> Result<(), String> {
    let requirement =
        format!("anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"{team}\"");
    let fresh = fresh.to_string_lossy();
    proc::run("codesign", &["--verify", "--strict", &format!("-R={requirement}"), &fresh])
        .await
        .map(|_| ())
        .map_err(|_| format!("The download isn't signed by this build's developer ({team})"))
}

async fn team_of(file: &Path) -> Option<String> {
    // codesign -d writes to stderr.
    let (_, err) = proc::run("codesign", &["-dv", "--verbose=2", &file.to_string_lossy()]).await.ok()?;
    let team = err.lines().find_map(|l| l.strip_prefix("TeamIdentifier="))?.trim().to_string();
    (!team.is_empty() && team != "not" && team.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then_some(team)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::testing::{serve, LocalTest};
    use std::collections::HashMap;

    const TARGET: &str = "linux-x64";
    const ASSET: &str = "eyepatch-agent-bridge-linux-x64.tar.gz";

    /// A fake release server: v0.2.0 has a "build" (a script that prints its
    /// version); v0.3.0's checksum is wrong; v0.4.0's build says it's 0.2.0.
    fn releases(dir: &Path) -> String {
        let mut files = HashMap::new();
        for (version, prints, bad_sum) in [("0.2.0", "0.2.0", false), ("0.3.0", "0.3.0", true), ("0.4.0", "0.2.0", false)] {
            let build = dir.join(format!("build-{version}"));
            std::fs::create_dir_all(&build).unwrap();
            write_script(&build.join("eyepatch-agent-bridge"), prints);
            let tarball = dir.join(format!("{version}.tar.gz"));
            let ok = std::process::Command::new("tar")
                .args(["-czf", &tarball.to_string_lossy(), "-C", &build.to_string_lossy(), "eyepatch-agent-bridge"])
                .status()
                .unwrap();
            assert!(ok.success());
            let bytes = std::fs::read(&tarball).unwrap();
            let sum = http::sha256_hex(if bad_sum { &[1, 2, 3] } else { &bytes });
            files.insert(format!("/v{version}/{ASSET}"), bytes);
            files.insert(format!("/v{version}/SHA256SUMS"), format!("{sum}  {ASSET}\n").into_bytes());
        }
        serve(move |path| files.get(path).cloned().map(|b| (200, b)).unwrap_or((404, b"not found".to_vec())))
    }

    fn write_script(file: &Path, prints: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(file, format!("#!/bin/sh\necho {prints}\n")).unwrap();
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn installed(dir: &Path, version: &str) -> PathBuf {
        let app = dir.join(format!("app-{}", rand_suffix()));
        std::fs::create_dir_all(&app).unwrap();
        let exe = app.join("eyepatch-agent-bridge");
        write_script(&exe, version);
        exe
    }

    fn rand_suffix() -> String {
        crate::tools::random_token()[..8].to_string()
    }

    fn version(exe: &Path) -> String {
        String::from_utf8(std::process::Command::new(exe).arg("version").output().unwrap().stdout).unwrap().trim().to_string()
    }

    fn files_in(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn self_update_cases() {
        LocalTest::run(async {
            let dir = std::env::temp_dir().join(format!("eyepatch-update-{}", rand_suffix()));
            std::fs::create_dir_all(&dir).unwrap();
            let base = releases(&dir);
            let opts = |exe: &Path| UpdateOptions { releases: Some(base.clone()), exe: Some(exe.to_path_buf()), target: Some(TARGET.into()) };

            // Replaces the executable with the release's, leaving nothing behind.
            let exe = installed(&dir, "0.1.0");
            self_update("0.2.0", opts(&exe)).await.unwrap();
            assert_eq!(version(&exe), "0.2.0");
            assert_eq!(files_in(exe.parent().unwrap()), vec!["eyepatch-agent-bridge"]);

            // Refuses a download that doesn't match SHA256SUMS.
            let exe = installed(&dir, "0.1.0");
            let e = self_update("0.3.0", opts(&exe)).await.unwrap_err();
            assert!(e.contains("checksum"), "{e}");
            assert_eq!(version(&exe), "0.1.0");

            // Refuses a build that says it's another version.
            let exe = installed(&dir, "0.1.0");
            let e = self_update("0.4.0", opts(&exe)).await.unwrap_err();
            assert!(e.contains("says it's version 0.2.0"), "{e}");
            assert_eq!(version(&exe), "0.1.0");

            // Fails cleanly when the release doesn't exist.
            let exe = installed(&dir, "0.1.0");
            let e = self_update("9.9.9", opts(&exe)).await.unwrap_err();
            assert!(e.contains("HTTP 404"), "{e}");
            assert_eq!(version(&exe), "0.1.0");
            assert_eq!(files_in(exe.parent().unwrap()), vec!["eyepatch-agent-bridge"]);

            // Refuses anything that isn't a plain version.
            let e = self_update("../../x", opts(&exe)).await.unwrap_err();
            assert!(e.contains("Not a version"), "{e}");
            let _ = std::fs::remove_dir_all(&dir);
        });
    }
}
