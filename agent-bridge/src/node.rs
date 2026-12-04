//! Node.js, for the agents published on npm (Codex, Gemini CLI, Copilot…).
//! Agent Bridge doesn't include a JavaScript runtime: it uses the person's own
//! Node when it's recent enough (and has npm beside it), and otherwise
//! downloads the current Node LTS from nodejs.org into ~/.eyepatch/runtime
//! the first time an npm agent is installed, checked against the release's
//! SHASUMS256.txt. Agents published as downloads never need it.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::json;
use tokio::sync::mpsc;

use crate::config::home;
use crate::http;
use crate::proc;

/// The Node release line downloaded when the person has no suitable Node.
const LTS_MAJOR: u32 = 24;
/// The oldest Node of the person's own that's used.
const MIN_MAJOR: u32 = 22;

#[derive(Clone, Debug)]
pub struct Node {
    pub node: PathBuf,
    /// npm's entry point, run with `node`.
    pub npm_cli: PathBuf,
}

impl Node {
    /// PATH with this Node's folder first, so what an agent starts with `node` is this one.
    pub fn path_env(&self) -> OsString {
        let mut dirs: Vec<PathBuf> = self.node.parent().map(Path::to_path_buf).into_iter().collect();
        if let Some(path) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path));
        }
        std::env::join_paths(dirs).unwrap_or_default()
    }
}

static FOUND: Mutex<Option<Node>> = Mutex::new(None);
static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The Node found or installed earlier in this process, if any.
pub fn current() -> Option<Node> {
    FOUND.lock().unwrap().clone()
}

fn runtime_dir() -> PathBuf {
    home().join("runtime")
}

fn record_file() -> PathBuf {
    runtime_dir().join("node.json")
}

/// Find a usable Node, downloading one if needed (reporting download progress).
pub async fn find_or_install(progress: mpsc::UnboundedSender<http::Progress>) -> Result<Node, String> {
    let _guard = INSTALLING.lock().await;
    if let Some(n) = current() {
        return Ok(n);
    }
    let node = match system().await {
        Some(n) => n,
        None => match downloaded() {
            Some(n) => n,
            None => install(progress).await?,
        },
    };
    crate::info!("[node] using {}", node.node.display());
    *FOUND.lock().unwrap() = Some(node.clone());
    Ok(node)
}

/// The person's own Node, if it's recent enough and has npm.
async fn system() -> Option<Node> {
    if std::env::var("EYEPATCH_SYSTEM_NODE").as_deref() == Ok("0") {
        return None;
    }
    let exe = if cfg!(windows) { "node.exe" } else { "node" };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    // Chrome on macOS starts us with a minimal PATH; Homebrew's Node is a common one.
    if cfg!(target_os = "macos") {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    for dir in dirs {
        let candidate = dir.join(exe);
        if !candidate.is_file() {
            continue;
        }
        let Ok(real) = std::fs::canonicalize(&candidate) else { continue };
        let Some(npm_cli) = npm_beside(&real) else { continue };
        let Ok((out, _)) = proc::run(&real, &["--version"]).await else { continue };
        let major = out.trim().trim_start_matches('v').split('.').next().and_then(|m| m.parse::<u32>().ok());
        if major.is_some_and(|m| m >= MIN_MAJOR) {
            return Some(Node { node: real, npm_cli });
        }
    }
    None
}

/// npm as Node's installers lay it out next to the node executable.
fn npm_beside(node: &Path) -> Option<PathBuf> {
    let dir = node.parent()?;
    let npm = if cfg!(windows) { dir.join("node_modules") } else { dir.parent()?.join("lib").join("node_modules") };
    let cli = npm.join("npm").join("bin").join("npm-cli.js");
    cli.is_file().then_some(cli)
}

/// The Node downloaded earlier, if it's still there.
fn downloaded() -> Option<Node> {
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(record_file()).ok()?).ok()?;
    let dir = runtime_dir().join(record["dir"].as_str()?);
    let node = dir.join(if cfg!(windows) { "node.exe" } else { "bin/node" });
    node.is_file().then_some(())?;
    Some(Node { npm_cli: npm_beside(&node)?, node })
}

fn platform() -> Result<(&'static str, &'static str, &'static str), String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => "win",
        other => return Err(format!("Node.js isn't available for {other}")),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => return Err(format!("Node.js isn't available for {other}")),
    };
    Ok((os, arch, if os == "win" { "zip" } else { "tar.gz" }))
}

/// Download the latest Node LTS into ~/.eyepatch/runtime.
async fn install(progress: mpsc::UnboundedSender<http::Progress>) -> Result<Node, String> {
    let (os, arch, ext) = platform()?;
    let dist = std::env::var("EYEPATCH_NODE_DIST").unwrap_or_else(|_| "https://nodejs.org/dist".into());
    let base = format!("{dist}/latest-v{LTS_MAJOR}.x");
    let sums = http::get(&format!("{base}/SHASUMS256.txt"), Some(std::time::Duration::from_secs(30)), &[])
        .await
        .map_err(|e| format!("Couldn't find Node.js to download: {e}"))?;
    if !sums.ok() {
        return Err(format!("Couldn't find Node.js to download (HTTP {})", sums.status));
    }
    let suffix = format!("-{os}-{arch}.{ext}");
    let (sum, file) = sums
        .text()
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            let (sum, file) = (parts.next()?, parts.next()?);
            (file.starts_with("node-v") && file.ends_with(&suffix)).then(|| (sum.to_lowercase(), file.to_string()))
        })
        .ok_or_else(|| format!("Node.js isn't available for {os}-{arch}"))?;
    let name = file.trim_end_matches(&format!(".{ext}")).to_string();
    if name.contains(['/', '\\']) || name.contains("..") {
        return Err("Unexpected Node.js file name".into());
    }

    let runtime = runtime_dir();
    std::fs::create_dir_all(&runtime).map_err(|e| e.to_string())?;
    let tmp = runtime.join(format!(".partial-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let result = async {
        crate::info!("[node] downloading {base}/{file}");
        let archive = tmp.join(&file);
        let actual = http::download(&format!("{base}/{file}"), archive.clone(), progress).await?;
        if actual != sum {
            return Err("The Node.js download didn't match its checksum".to_string());
        }
        proc::run("tar", &["-xf", &archive.to_string_lossy(), "-C", &tmp.to_string_lossy()]).await?;
        let dest = runtime.join(&name);
        if !dest.exists() {
            std::fs::rename(tmp.join(&name), &dest).map_err(|e| e.to_string())?;
        }
        std::fs::write(record_file(), json!({ "dir": name }).to_string()).map_err(|e| e.to_string())?;
        downloaded().ok_or_else(|| "The Node.js download is missing node or npm".to_string())
    }
    .await;
    let _ = std::fs::remove_dir_all(&tmp);
    result
}
