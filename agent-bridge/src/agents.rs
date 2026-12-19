//! Which coding agents Eyepatch can run, and getting a copy of them.
//!
//! Like Zed, we use the ACP registry (https://agentclientprotocol.com) as the
//! catalog and install a managed copy of each chosen agent under
//! ~/.eyepatch/agents/<id>/<version>. Registry entries are either a
//! per-platform archive (downloaded and checked against its sha256) or an npm
//! package. npm packages are installed with npm and run with Node (see
//! node.rs: the person's own, or one downloaded the first time it's needed).
//! When the registry lists a newer version, it's installed in the background
//! and used the next time the agent starts.
//!
//! Several Agent Bridges can share ~/.eyepatch (one per Chrome profile), so
//! installs take a lock, and each process marks the copies it's running so
//! another one's update doesn't delete them.
//!
//! Only the agents in `SUPPORTED` are offered.
//!
//! Custom agents, from ~/.eyepatch/agents.json (see custom_agents.rs), are
//! listed after these and run as they are; Agent Bridge watches the file and
//! checks each agent in it starts.
//!
//! EYEPATCH_AGENT="cmd args..." overrides all of this with a custom command.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::rc::Rc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::config::{home, mods_dir, tilde};
use crate::custom_agents::{self, CustomAgent};
use crate::{http, node, proc};

fn registry_url() -> String {
    // EYEPATCH_REGISTRY_URL: for tests, which use their own registry.json.
    std::env::var("EYEPATCH_REGISTRY_URL").unwrap_or_else(|_| "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json".into())
}
fn agents_dir() -> PathBuf {
    home().join("agents")
}
fn registry_cache() -> PathBuf {
    home().join("registry.json")
}
fn settings_file() -> PathBuf {
    home().join("settings.json")
}
fn lock_file() -> PathBuf {
    agents_dir().join(".lock")
}
const INSTALL_INFO: &str = ".eyepatch-install.json";

/// The agents Eyepatch offers, in the order they're listed. Each has been
/// tried with Eyepatch; the registry has many more, but each agent needs its
/// own adjustments to work well, so only these are offered. Anything else
/// can be run as a custom agent (EYEPATCH_AGENT).
struct Supported {
    id: &'static str,
    /// What people know it by: the AI subscription it signs in with ("Gemini"),
    /// which stays put while the agent behind it changes. Used everywhere
    /// Eyepatch names the agent.
    name: &'static str,
    /// The agent itself ("Antigravity"), shown as "via Antigravity" in the
    /// agent list, since its own sign-in page uses that name. None when it's
    /// the same as the name.
    via: Option<&'static str>,
    /// The sign-in Eyepatch uses: the agent's own method that signs in with
    /// your account in the browser. Others (API keys, cloud accounts) aren't
    /// offered; the first of these the agent reports is used.
    sign_in: &'static [&'static str],
    /// Its sign-in works with the AI's free plan, for people without an AI
    /// subscription ("Works with free tier" in the list). Free tiers change:
    /// reviewed Dec 2026.
    free: bool,
    /// Where the version of its CLI comes from ("Grok Build v1.0.117" in its
    /// menu). Claude Code and Codex come inside ACP adapters versioned on
    /// their own, so the install's version isn't theirs.
    cli_version: CliVersion,
}

enum CliVersion {
    /// The install is the CLI itself.
    Install,
    /// An npm package the install includes.
    Npm(&'static str),
    /// `<file> --version` in the install's folder, whose first word is the version.
    Command(&'static str),
}

const SUPPORTED: &[Supported] = &[
    // claude-login replaces claude-ai-login when Claude thinks it's on a remote machine (SSH).
    Supported {
        id: "claude-acp",
        name: "Claude",
        via: Some("Claude Code"),
        sign_in: &["claude-ai-login", "claude-login"],
        free: false,
        // The release ships the claude CLI beside the adapter ("2.1.347 (Claude Code)").
        cli_version: CliVersion::Command("claude"),
    },
    // Free and Go plans include the Codex CLI, with smaller usage limits.
    Supported {
        id: "codex-acp",
        name: "ChatGPT",
        via: Some("Codex"),
        sign_in: &["chat-gpt"],
        free: true,
        cli_version: CliVersion::Npm("@openai/codex"),
    },
    // A usage limit that resets, not credits.
    Supported {
        id: "antigravity-acp",
        name: "Gemini",
        via: Some("Antigravity"),
        sign_in: &["oauth-personal"],
        free: true,
        cli_version: CliVersion::Install,
    },
    // xAI's own CLI, signing in with an xAI account. The registry also lists
    // Cursor's agent ("cursor"), which SpaceX renamed Grok Build (Nov 2026), but
    // that one signs in with, and bills, a Cursor account (Dec 2026).
    Supported { id: "grok-build", name: "Grok", via: Some("Grok Build"), sign_in: &["grok_cli_login"], free: true, cli_version: CliVersion::Install },
];

/// Our name for a supported agent, rather than the one it reports.
pub fn supported_name(id: &str) -> Option<&'static str> {
    supported(id).map(|a| a.name)
}

/// What an install is of: the CLI ("Installing Antigravity"), not the AI, which
/// would sound like downloading the model.
fn install_name(id: &str) -> Option<&'static str> {
    supported(id).map(|a| a.via.unwrap_or(a.name))
}

fn supported(id: &str) -> Option<&'static Supported> {
    SUPPORTED.iter().find(|a| a.id == id)
}

/// The one sign-in method Eyepatch offers for an agent, from those it reports
/// in `initialize`: ours, or its first if it has renamed it. Every one it
/// reports for an agent from agents.json, which you chose to run as it is.
/// None for EYEPATCH_AGENT's, which you sign in to yourself.
pub fn sign_in_method(id: &str, methods: Value) -> Value {
    // A custom agent: every way it offers but a terminal one. Those run a
    // full-screen program (e.g. pi's or OpenCode's login), which needs a
    // terminal rather than Eyepatch's relay; you sign in there yourself.
    if custom_agents::is_custom(id) {
        let list = methods.as_array().cloned().unwrap_or_default();
        return json!(list.into_iter().filter(|m| !crate::auth::is_terminal(m)).collect::<Vec<_>>());
    }
    let Some(agent) = supported(id) else { return json!([]) };
    let list = methods.as_array().cloned().unwrap_or_default();
    let chosen = agent.sign_in.iter().find_map(|w| list.iter().find(|m| m["id"] == *w)).or_else(|| {
        if !list.is_empty() {
            crate::warn!("[{id}] none of its sign-in methods is {}; using its first", agent.sign_in.join(" or "));
        }
        list.first()
    });
    json!(chosen.into_iter().cloned().collect::<Vec<_>>())
}

/// Sign-in methods used instead of the ones an agent offers over ACP, for
/// agents whose own can't sign you in, given the agent's own command
/// (`AgentManager::cli_command`). Grok Build's only method, `grok.com`, runs
/// the sign-in itself, which may fall back to a code to type in on another
/// device; `grok login --oauth` always signs in in the browser.
pub fn auth_methods_override(id: &str, cli: &LaunchSpec) -> Option<Value> {
    let command =
        |args: &[&str]| json!({ "command": cli.cmd, "args": cli.args.iter().map(String::as_str).chain(args.iter().copied()).collect::<Vec<_>>() });
    match id {
        "grok-build" => {
            let mut auth = command(&["login", "--oauth"]);
            auth["label"] = json!("Grok Login");
            Some(json!([{ "id": "grok_cli_login", "name": "Grok Login", "_meta": { "terminal-auth": auth } }]))
        }
        _ => None,
    }
}

/// Agents whose sign-in keeps the account they're already signed in with:
/// Antigravity's "Continue with Google" just accepts it, and `grok login`
/// says you're signed in. Signing in again runs this first (arguments to the
/// agent's own command, `AgentManager::cli_command`), so another account or
/// method can be chosen.
pub fn sign_out_args(id: &str) -> Option<&'static [&'static str]> {
    match id {
        "antigravity-acp" | "grok-build" => Some(&["logout"]),
        _ => None,
    }
}

/// Id used for the agent given by EYEPATCH_AGENT.
pub const CUSTOM: &str = "custom";

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct LaunchSpec {
    pub cmd: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Clone, Deserialize)]
struct BinaryTarget {
    archive: String,
    cmd: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    sha256: Option<String>,
}

#[derive(Clone, Deserialize)]
struct NpxDist {
    package: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

#[derive(Clone, Deserialize, Default)]
struct Distribution {
    binary: Option<HashMap<String, BinaryTarget>>,
    npx: Option<NpxDist>,
}

#[derive(Clone, Deserialize)]
struct RegistryAgent {
    id: String,
    name: String,
    version: String,
    icon: Option<String>,
    website: Option<String>,
    repository: Option<String>,
    #[serde(default)]
    distribution: Distribution,
}

#[derive(Clone, Serialize, Deserialize)]
struct InstallInfo {
    id: String,
    version: String,
    launch: LaunchSpec,
    /// Its CLI's version, where that isn't `version` (see `CliVersion`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cli_version: Option<String>,
}

#[derive(Clone, Serialize)]
struct InstallProgress {
    id: String,
    name: String,
    version: String,
    update: bool,
    /// waiting | downloading | verifying | extracting | node | npm | checking
    phase: &'static str,
    received: u64,
    total: Option<u64>,
    detail: String,
}

/// The registry's name for this OS/CPU, e.g. darwin-aarch64 or linux-x86_64.
fn platform() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => "windows",
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        "x86_64" => "x86_64",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

enum How {
    Binary(BinaryTarget),
    Npx(NpxDist),
    Unavailable(String),
}

fn how_to_install(agent: &RegistryAgent) -> How {
    let binary = platform().and_then(|p| agent.distribution.binary.as_ref()?.get(&p).cloned());
    if let Some(b) = binary {
        return How::Binary(b);
    }
    if let Some(n) = &agent.distribution.npx {
        return How::Npx(n.clone());
    }
    How::Unavailable("Not available for this OS/CPU".into())
}

/// Run a command to completion, passing each line it prints to `on_output`.
async fn run_streaming(
    cmd: &Path,
    args: &[String],
    cwd: &Path,
    env: &[(String, std::ffi::OsString)],
    on_output: impl Fn(&str),
) -> Result<(), String> {
    let mut command = Command::new(cmd);
    command.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in env {
        command.env(k, v);
    }
    let mut child = command.spawn().map_err(|e| format!("couldn't run {}: {e}", proc::name(cmd)))?;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    for stream in [child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin>), child.stderr.take().map(|s| Box::new(s) as _)]
        .into_iter()
        .flatten()
    {
        let tx = tx.clone();
        tokio::task::spawn_local(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = tx.send(line);
            }
        });
    }
    drop(tx);
    let mut tail = String::new();
    while let Some(line) = rx.recv().await {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            on_output(trimmed);
        }
        tail.push_str(&line);
        tail.push('\n');
        if tail.len() > 4000 {
            tail.drain(..tail.len() - 2000);
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("{} exited with {}: {}", proc::name(cmd), proc::code(&status), proc::last_lines(&tail, 3)));
    }
    Ok(())
}

/// The version of the CLI behind an install, where it isn't the install's own
/// (Claude Code's, not its ACP adapter's). None if it can't be found.
async fn read_cli_version(id: &str, dir: &Path) -> Option<String> {
    match SUPPORTED.iter().find(|s| s.id == id)?.cli_version {
        CliVersion::Install => None,
        CliVersion::Npm(name) => {
            // At the top of node_modules, or nested under the package that needs it.
            let top = dir.join("node_modules");
            let mut dirs = vec![top.clone()];
            for e in std::fs::read_dir(&top).into_iter().flatten().flatten() {
                let p = e.path();
                if e.file_name().to_string_lossy().starts_with('@') {
                    dirs.extend(std::fs::read_dir(&p).into_iter().flatten().flatten().map(|e| e.path().join("node_modules")));
                } else {
                    dirs.push(p.join("node_modules"));
                }
            }
            dirs.iter().find_map(|d| read_json(&d.join(name).join("package.json"))?["version"].as_str().map(str::to_string))
        }
        CliVersion::Command(file) => {
            let exe = [file.to_string(), format!("{file}.exe")].into_iter().map(|f| dir.join(f)).find(|p| p.is_file())?;
            let mut command = Command::new(&exe);
            command.arg("--version").current_dir(dir).stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
            #[cfg(windows)]
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            let out = tokio::time::timeout(Duration::from_secs(15), command.output()).await.ok()?.ok()?;
            let first = String::from_utf8_lossy(&out.stdout).split_whitespace().next()?.to_string();
            first.starts_with(|c: char| c.is_ascii_digit()).then_some(first)
        }
    }
}

fn version_dir(id: &str, version: &str) -> PathBuf {
    // Registry ids and versions are plain names, but don't trust them as paths.
    let safe = |s: &str| -> String { s.chars().map(|c| if c.is_ascii_alphanumeric() || "_.+-".contains(c) { c } else { '_' }).collect() };
    agents_dir().join(safe(id)).join(safe(version))
}

/// An npm package's "bin": the one named after it, or its only one.
fn npm_bin(dir: &Path, pkg_spec: &str) -> Result<PathBuf, String> {
    // "name@version" or "@scope/name@version".
    let name = match pkg_spec[1..].rfind('@') {
        Some(i) => &pkg_spec[..i + 1],
        None => pkg_spec,
    };
    let pkg_dir = dir.join("node_modules").join(name);
    let pkg: Value = serde_json::from_slice(&std::fs::read(pkg_dir.join("package.json")).map_err(|e| format!("{name}: {e}"))?)
        .map_err(|e| format!("{name}: {e}"))?;
    let unscoped = name.rsplit('/').next().unwrap_or(name);
    let bins: Vec<(String, String)> = match &pkg["bin"] {
        Value::String(s) => vec![(unscoped.to_string(), s.clone())],
        Value::Object(o) => o.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect(),
        _ => vec![],
    };
    let (_, rel) = bins.iter().find(|(k, _)| k == unscoped).or(bins.first()).ok_or_else(|| format!("{name} has no command to run"))?;
    let bin = normalize(&pkg_dir.join(rel));
    if !bin.starts_with(dir) {
        return Err(format!("{name}'s command points outside its folder"));
    }
    Ok(bin)
}

/// Resolve `.` and `..` without touching the filesystem.
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            c => out.push(c),
        }
    }
    out
}

/// Placeholders in a saved launch command, filled in at launch: Node (whose
/// path depends on the computer) and the agent's install folder (so
/// ~/.eyepatch can move).
const NODE: &str = "$NODE";
const DIR: &str = "$DIR";

fn runs_on_node(launch: &LaunchSpec) -> bool {
    launch.cmd == NODE
}

/// Run JS entry points with Node.
fn launch_for_script(file: &Path, args: Vec<String>, env: BTreeMap<String, String>) -> LaunchSpec {
    let mut head = [0u8; 200];
    let n = std::fs::File::open(file).and_then(|mut f| std::io::Read::read(&mut f, &mut head)).unwrap_or(0);
    let head = String::from_utf8_lossy(&head[..n]);
    let name = file.to_string_lossy();
    let is_js = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"].iter().any(|e| name.ends_with(e))
        || (head.starts_with("#!") && head.lines().next().is_some_and(|l| l.contains("node") || l.contains("bun")));
    if is_js {
        let mut all = vec![name.into_owned()];
        all.extend(args);
        LaunchSpec { cmd: NODE.into(), args: all, env }
    } else {
        LaunchSpec { cmd: name.into_owned(), args, env }
    }
}

/// A launch command with paths inside `tmp` written relative to the install folder.
fn relative_to(spec: LaunchSpec, tmp: &Path) -> LaunchSpec {
    let prefix = tmp.to_string_lossy().into_owned();
    let rel = |s: String| match s.strip_prefix(&prefix) {
        // Windows takes / as well as \.
        Some(rest) if rest.starts_with(['/', std::path::MAIN_SEPARATOR]) => format!("{DIR}{rest}"),
        _ => s,
    };
    LaunchSpec { cmd: rel(spec.cmd), args: spec.args.into_iter().map(rel).collect(), env: spec.env }
}

/// Fill in the placeholders of a stored launch command.
fn resolve_launch(launch: &LaunchSpec, dir: &Path) -> LaunchSpec {
    let node = node::current();
    let node_cmd = node.as_ref().map(|n| n.node.to_string_lossy().into_owned()).unwrap_or_else(|| "node".into());
    let fill = |s: &str| -> String {
        if s == NODE {
            node_cmd.clone()
        } else if let Some(rest) = s.strip_prefix(DIR) {
            format!("{}{rest}", dir.display())
        } else {
            s.to_string()
        }
    };
    let mut env = launch.env.clone();
    if runs_on_node(launch) {
        if let Some(n) = &node {
            env.insert("PATH".into(), n.path_env().to_string_lossy().into_owned());
        }
    }
    crate::git_shim::apply(&mut env);
    LaunchSpec { cmd: fill(&launch.cmd), args: launch.args.iter().map(|a| fill(a)).collect(), env }
}

/// Start the agent and ask it for a conversation (ACP initialize, then
/// session/new). Returns why it can't chat, or None if it can or the check was
/// inconclusive (e.g. it needs signing in first, or is slow to start).
async fn check_can_chat(spec: &LaunchSpec) -> Option<&'static str> {
    let mut command = Command::new(&spec.cmd);
    command
        .args(&spec.args)
        .current_dir(mods_dir())
        .envs(&spec.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;
    const NOT_FOUND: i64 = -32601;
    let send = |mut m: Value| {
        m["jsonrpc"] = json!("2.0");
        format!("{m}\n")
    };
    let answer = async {
        let init = json!({
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false } },
        });
        stdin.write_all(send(init).as_bytes()).await.ok()?;
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { continue };
            let code = msg["error"]["code"].as_i64();
            if msg["id"] == 1 {
                if code == Some(NOT_FOUND) {
                    return Some("doesn't speak ACP");
                }
                if !msg["error"].is_null() {
                    return None;
                }
                let new = json!({ "id": 2, "method": "session/new", "params": { "cwd": mods_dir(), "mcpServers": [] } });
                stdin.write_all(send(new).as_bytes()).await.ok()?;
            } else if msg["id"] == 2 {
                return (code == Some(NOT_FOUND)).then_some("can't start a conversation");
            }
        }
        None
    };
    let result = tokio::time::timeout(Duration::from_secs(60), answer).await.unwrap_or(None);
    let _ = child.start_kill();
    result
}

/// Holds the install lock (shared by every Agent Bridge using this ~/.eyepatch) until dropped.
struct InstallLock;

impl Drop for InstallLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(lock_file());
    }
}

/// Take the install lock. Returns None if another process holds it and `wait` is false.
async fn install_lock(wait: bool, on_wait: impl Fn()) -> Result<Option<InstallLock>, String> {
    let mut waited = false;
    loop {
        match std::fs::OpenOptions::new().write(true).create_new(true).open(lock_file()) {
            Ok(mut f) => {
                use std::io::Write;
                let _ = write!(f, "{}", std::process::id());
                return Ok(Some(InstallLock));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let holder: u32 = std::fs::read_to_string(lock_file()).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
                if holder == 0 || !proc::pid_alive(holder) {
                    let _ = std::fs::remove_file(lock_file()); // left by a process that died
                    continue;
                }
                if !wait {
                    return Ok(None);
                }
                if !waited {
                    on_wait();
                }
                waited = true;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Marks an installed copy as running in this process, so no other process prunes it.
fn in_use_file(dir: &Path) -> PathBuf {
    dir.join(format!(".in-use-{}", std::process::id()))
}

fn in_use_by_others(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(pid) = name.strip_prefix(".in-use-").and_then(|p| p.parse::<u32>().ok()) else { continue };
        if pid == std::process::id() {
            continue;
        }
        if proc::pid_alive(pid) {
            return true;
        }
        let _ = std::fs::remove_file(e.path());
    }
    false
}

/// The agent settings a chat can pick, remembered per agent.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SelectKind {
    Model,
    Effort,
    Mode,
}

impl SelectKind {
    pub const ALL: [SelectKind; 3] = [SelectKind::Model, SelectKind::Effort, SelectKind::Mode];

    pub fn name(self) -> &'static str {
        match self {
            SelectKind::Model => "model",
            SelectKind::Effort => "effort",
            SelectKind::Mode => "mode",
        }
    }

    fn settings_key(self) -> &'static str {
        match self {
            SelectKind::Model => "models",
            SelectKind::Effort => "efforts",
            SelectKind::Mode => "modes",
        }
    }
}

type Listener = Rc<dyn Fn(&str)>;

/// Whether an agent from agents.json started when Agent Bridge last checked it.
#[derive(Clone)]
enum Check {
    Checking,
    /// With the version it reported, if any.
    Started(Option<String>),
    Failed(String),
}

#[derive(Clone)]
struct Custom {
    agent: CustomAgent,
    check: Check,
}

pub struct AgentManager {
    registry: RefCell<Vec<RegistryAgent>>,
    registry_error: RefCell<Option<String>>,
    settings: RefCell<serde_json::Map<String, Value>>,
    /// id -> newest installed copy
    installed: RefCell<BTreeMap<String, InstallInfo>>,
    installing: RefCell<Option<InstallProgress>>,
    install_error: RefCell<Option<(String, String)>>,
    custom: Option<String>,
    /// The agents in agents.json, in its order, and why it couldn't be read.
    customs: RefCell<Vec<Custom>>,
    customs_error: RefCell<Option<String>>,
    on_updated: RefCell<Option<Listener>>,
    on_started: RefCell<Option<Listener>>,
    /// version dirs this process marked in use
    running: RefCell<HashSet<PathBuf>>,
    send: Box<dyn Fn(Value)>,
    last_progress: Cell<Option<Instant>>,
}

fn parse_registry(body: &Value) -> Vec<RegistryAgent> {
    body["agents"].as_array().map(|a| a.iter().filter_map(|x| serde_json::from_value(x.clone()).ok()).collect()).unwrap_or_default()
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

impl AgentManager {
    pub fn new(send: impl Fn(Value) + 'static) -> Rc<AgentManager> {
        Rc::new(AgentManager {
            registry: RefCell::default(),
            registry_error: RefCell::default(),
            settings: RefCell::default(),
            installed: RefCell::default(),
            installing: RefCell::default(),
            install_error: RefCell::default(),
            custom: std::env::var("EYEPATCH_AGENT").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            customs: RefCell::default(),
            customs_error: RefCell::default(),
            on_updated: RefCell::default(),
            on_started: RefCell::default(),
            running: RefCell::default(),
            send: Box::new(send),
            last_progress: Cell::new(None),
        })
    }

    pub fn init(self: &Rc<Self>) {
        let _ = std::fs::create_dir_all(agents_dir());
        if let Some(Value::Object(s)) = read_json(&settings_file()) {
            *self.settings.borrow_mut() = s;
        }
        if let Some(body) = read_json(&registry_cache()) {
            *self.registry.borrow_mut() = parse_registry(&body);
        }
        self.scan_installed();
        // Fetch a fresh catalog in the background; it may bring updates.
        let me = self.clone();
        tokio::task::spawn_local(async move { me.refresh().await });
        let me = self.clone();
        tokio::task::spawn_local(async move { me.find_cli_versions().await });
        if self.custom.is_none() {
            self.load_customs();
            let me = Rc::downgrade(self);
            crate::mods::watch_file(home(), "agents.json", move || {
                if let Some(me) = me.upgrade() {
                    me.load_customs();
                }
            });
        }
    }

    // ---------- custom agents (agents.json) ----------

    /// Read agents.json again: check the agents that are new or changed, and
    /// restart any of those running (a changed one runs its new entry, a removed one stops).
    fn load_customs(self: &Rc<Self>) {
        let (agents, error) = custom_agents::read();
        if let Some(e) = &error {
            crate::warn!("[agents] {}: {e}", custom_agents::file().display());
        }
        *self.customs_error.borrow_mut() = error.clone();
        // A file that can't be read (mid-edit, say) keeps the agents it had.
        if error.is_some() {
            return self.send_view();
        }
        let old = self.customs.take();
        let mut restart: Vec<String> = old.iter().filter(|o| !agents.iter().any(|a| a.id == o.agent.id)).map(|o| o.agent.id.clone()).collect();
        let mut check = Vec::new();
        let customs: Vec<Custom> = agents
            .into_iter()
            .map(|agent| match old.iter().find(|o| o.agent.id == agent.id) {
                Some(o) if o.agent == agent => o.clone(),
                found => {
                    if found.is_some() {
                        restart.push(agent.id.clone());
                    }
                    check.push(agent.clone());
                    Custom { agent, check: Check::Checking }
                }
            })
            .collect();
        *self.customs.borrow_mut() = customs;
        self.send_view();
        for agent in check {
            let me = self.clone();
            tokio::task::spawn_local(async move {
                let result = custom_agents::check(&agent).await;
                match &result {
                    Ok(v) => crate::info!("[{}] started as an ACP agent{}", agent.id, v.as_ref().map(|v| format!(" (v{v})")).unwrap_or_default()),
                    Err(e) => crate::warn!("[{}] couldn't start: {e}", agent.id),
                }
                {
                    let mut customs = me.customs.borrow_mut();
                    // Changed again meanwhile: that check is the one that counts.
                    let Some(c) = customs.iter_mut().find(|c| c.agent == agent) else { return };
                    c.check = match result {
                        Ok(v) => Check::Started(v),
                        Err(e) => Check::Failed(e),
                    };
                }
                let started = me.is_installed(&agent.id);
                // The first agent you have: new tabs start with it.
                if started && me.default_id().is_none() {
                    me.settings.borrow_mut().insert("agent".into(), json!(agent.id));
                    me.save_settings();
                }
                me.send_view();
                let listener = me.on_started.borrow().clone();
                if let (true, Some(listener)) = (started, listener) {
                    listener(&agent.id);
                }
            });
        }
        if let Some(listener) = self.on_updated.borrow().clone() {
            for id in restart {
                listener(&id);
            }
        }
    }

    fn custom_agent(&self, id: &str) -> Option<CustomAgent> {
        self.customs.borrow().iter().find(|c| c.agent.id == id).map(|c| c.agent.clone())
    }

    /// Open agents.json (Settings, when it can't be read).
    pub fn open_customs_file(&self) {
        if let Err(e) = crate::mods::open_file(custom_agents::file()) {
            crate::error!("[agents] {e}");
        }
    }

    /// Remove this process's in-use markers (it's exiting).
    pub fn release_all(&self) {
        for dir in self.running.borrow_mut().drain() {
            let _ = std::fs::remove_file(in_use_file(&dir));
        }
    }

    /// A newer copy of an installed agent is ready; it's used the next time that agent starts.
    pub fn on_updated(&self, listener: impl Fn(&str) + 'static) {
        *self.on_updated.borrow_mut() = Some(Rc::new(listener));
    }

    /// A custom agent passed its check, so chats can use it (like an agent just installed).
    pub fn on_started(&self, listener: impl Fn(&str) + 'static) {
        *self.on_started.borrow_mut() = Some(Rc::new(listener));
    }

    /// The agent new tabs start with: the one picked most recently.
    pub fn default_id(&self) -> Option<String> {
        if self.custom.is_some() {
            return Some(CUSTOM.into());
        }
        // A chosen agent whose copy is gone (e.g. its folder was deleted) has to be picked again.
        let id = self.settings.borrow().get("agent").and_then(Value::as_str).map(str::to_string)?;
        self.is_installed(&id).then_some(id)
    }

    /// Installed agents, and agents from agents.json that started.
    pub fn installed_ids(&self) -> Vec<String> {
        if self.custom.is_some() {
            return vec![CUSTOM.into()];
        }
        let mut ids: Vec<String> = self.installed.borrow().keys().cloned().collect();
        ids.extend(self.customs.borrow().iter().filter(|c| matches!(c.check, Check::Started(_))).map(|c| c.agent.id.clone()));
        ids
    }

    /// Delete an agent's copy, or take an agent out of agents.json. New tabs fall back to another installed agent.
    pub async fn remove(&self, id: &str) {
        if let Some(agent) = self.custom_agent(id) {
            if let Err(e) = custom_agents::remove(&agent.name) {
                crate::error!("[agents] removing {} from agents.json: {e}", agent.name);
            }
            self.customs.borrow_mut().retain(|c| c.agent.id != id);
            if self.settings.borrow().get("agent").and_then(Value::as_str) == Some(id) {
                self.settings.borrow_mut().remove("agent");
                if let Some(next) = self.installed_ids().into_iter().next() {
                    self.settings.borrow_mut().insert("agent".into(), json!(next));
                }
                self.save_settings();
            }
            return self.send_view();
        }
        let installing = self.installing.borrow().as_ref().is_some_and(|i| i.id == id);
        if self.custom.is_some() || installing || !self.installed.borrow().contains_key(id) {
            return;
        }
        self.installed.borrow_mut().remove(id);
        if self.install_error.borrow().as_ref().is_some_and(|(e, _)| e == id) {
            *self.install_error.borrow_mut() = None;
        }
        if self.settings.borrow().get("agent").and_then(Value::as_str) == Some(id) {
            let next = self.installed_ids().into_iter().next();
            match next {
                Some(n) => self.settings.borrow_mut().insert("agent".into(), json!(n)),
                None => self.settings.borrow_mut().remove("agent"),
            };
            self.save_settings();
        }
        self.send_view();
        if let Err(e) = std::fs::remove_dir_all(agents_dir().join(id)) {
            crate::warn!("[agents] removing {id}: {e}");
        }
    }

    pub fn is_installed(&self, id: &str) -> bool {
        if id == CUSTOM {
            self.custom.is_some()
        } else if custom_agents::is_custom(id) {
            self.customs.borrow().iter().any(|c| c.agent.id == id && matches!(c.check, Check::Started(_)))
        } else {
            self.installed.borrow().contains_key(id)
        }
    }

    /// Whether the agent runs on Node (so Node has to be found before it starts).
    pub fn needs_node(&self, id: &str) -> bool {
        self.custom.is_none() && self.installed.borrow().get(id).is_some_and(|i| runs_on_node(&i.launch))
    }

    /// The agent's own command, to run it as a CLI (`login`, `logout`): how it
    /// starts, without the arguments that start ACP. That's the bare command,
    /// or Node and the script for an agent that runs on Node.
    pub fn cli_command(&self, id: &str) -> Option<LaunchSpec> {
        if self.custom.is_some() {
            return None;
        }
        let installed = self.installed.borrow();
        let info = installed.get(id)?;
        let mut launch = info.launch.clone();
        launch.args.truncate(usize::from(runs_on_node(&launch)));
        Some(resolve_launch(&launch, &version_dir(id, &info.version)))
    }

    /// How to start an agent, or None if it isn't installed.
    pub fn launch_spec(&self, id: &str) -> Option<LaunchSpec> {
        if let Some(custom) = &self.custom {
            let mut parts = custom.split_whitespace().map(str::to_string);
            return Some(LaunchSpec { cmd: parts.next()?, args: parts.collect(), env: BTreeMap::new() });
        }
        if let Some(agent) = self.custom_agent(id) {
            return Some(custom_agents::launch_spec(&agent));
        }
        let installed = self.installed.borrow();
        let info = installed.get(id)?;
        Some(resolve_launch(&info.launch, &version_dir(id, &info.version)))
    }

    /// The agent is starting: mark its copy as in use by this process.
    pub fn mark_running(&self, id: &str) {
        let Some(info) = self.installed.borrow().get(id).cloned() else { return };
        let dir = version_dir(id, &info.version);
        let _ = std::fs::write(in_use_file(&dir), "");
        self.running.borrow_mut().insert(dir);
    }

    /// The agent stopped: its copy can be pruned by whoever updates it.
    pub fn mark_stopped(&self, id: &str) {
        let parent = version_dir(id, "x").parent().map(Path::to_path_buf);
        let mine: Vec<PathBuf> = self.running.borrow().iter().filter(|d| d.parent().map(Path::to_path_buf) == parent).cloned().collect();
        for dir in mine {
            self.running.borrow_mut().remove(&dir);
            let _ = std::fs::remove_file(in_use_file(&dir));
        }
    }

    /// Display name.
    pub fn name_of(&self, id: &str) -> String {
        if let Some(agent) = self.custom_agent(id) {
            return agent.name;
        }
        supported(id).map(|a| a.name.to_string()).unwrap_or_else(|| id.to_string())
    }

    /// Our name for an agent, used instead of the one it reports: the
    /// subscription for supported agents, its name in agents.json for custom ones.
    pub fn own_name(&self, id: &str) -> Option<String> {
        supported_name(id).map(str::to_string).or_else(|| self.custom_agent(id).map(|a| a.name))
    }

    /// The model, effort level or mode last picked for an agent.
    pub fn preferred(&self, kind: SelectKind, id: &str) -> Option<String> {
        self.settings.borrow().get(kind.settings_key())?.get(id)?.as_str().map(str::to_string)
    }

    pub fn set_preferred(&self, kind: SelectKind, id: &str, value: &str) {
        {
            let mut s = self.settings.borrow_mut();
            let entry = s.entry(kind.settings_key()).or_insert_with(|| json!({}));
            if !entry.is_object() {
                *entry = json!({});
            }
            entry[id] = json!(value);
        }
        self.save_settings();
    }

    fn save_settings(&self) {
        let text = serde_json::to_string_pretty(&*self.settings.borrow()).unwrap_or_default();
        if let Err(e) = std::fs::write(settings_file(), text) {
            crate::warn!("[agents] couldn't save settings: {e}");
        }
    }

    /// Delete copies of an agent other than the one we launch, unless another Agent Bridge is running them.
    pub fn prune_old_versions(&self, id: &str) {
        let Some(keep) = self.installed.borrow().get(id).cloned() else { return };
        if self.installing.borrow().as_ref().is_some_and(|i| i.id == id) {
            return; // don't delete an install in progress
        }
        let keep_dir = version_dir(id, &keep.version);
        let Some(dir) = keep_dir.parent() else { return };
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for e in entries.flatten() {
            let old = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            if old == keep_dir || name.ends_with(".partial") || !old.is_dir() || self.running.borrow().contains(&old) || in_use_by_others(&old) {
                continue;
            }
            let _ = std::fs::remove_dir_all(&old);
        }
    }

    pub async fn refresh(self: &Rc<Self>) {
        match self.fetch_registry().await {
            Ok(body) => {
                *self.registry.borrow_mut() = parse_registry(&body);
                *self.registry_error.borrow_mut() = None;
                let _ = std::fs::write(registry_cache(), body.to_string());
            }
            Err(e) => {
                let msg = format!("Couldn't load the agent list: {e}");
                crate::warn!("[agents] {msg}");
                *self.registry_error.borrow_mut() = Some(msg);
            }
        }
        // Another Agent Bridge may have installed or updated agents meanwhile.
        self.scan_installed();
        self.send_view();
        let me = self.clone();
        tokio::task::spawn_local(async move { me.update_installed().await });
    }

    async fn fetch_registry(&self) -> Result<Value, String> {
        let res = http::get(&registry_url(), Some(Duration::from_secs(20)), &[]).await?;
        if !res.ok() {
            return Err(format!("HTTP {}", res.status));
        }
        let body: Value = serde_json::from_slice(&res.body).map_err(|_| "unexpected format".to_string())?;
        if !body["agents"].is_array() {
            return Err("unexpected format".into());
        }
        Ok(body)
    }

    /// Install the registry's newer versions of installed agents, one at a time.
    async fn update_installed(self: &Rc<Self>) {
        if self.custom.is_some() {
            return;
        }
        let current: Vec<InstallInfo> = self.installed.borrow().values().cloned().collect();
        for info in current {
            let latest = self.registry.borrow().iter().find(|a| a.id == info.id).cloned();
            let Some(latest) = latest else { continue };
            if latest.version == info.version || self.installing.borrow().is_some() {
                continue;
            }
            crate::info!("[agents] updating {} {} → {}", info.id, info.version, latest.version);
            // If another Agent Bridge is installing, it'll do the update; we pick it up on the next scan.
            let lock = match install_lock(false, || {}).await {
                Ok(Some(l)) => l,
                Ok(None) => continue,
                Err(e) => {
                    crate::warn!("[agents] update of {} failed: {e}", info.id);
                    continue;
                }
            };
            let result = self.install(&latest, true).await;
            drop(lock);
            match result {
                Ok(()) => {
                    let listener = self.on_updated.borrow().clone();
                    if let Some(l) = listener {
                        l(&info.id);
                    }
                }
                Err(e) => crate::warn!("[agents] update of {} failed: {e}", info.id),
            }
        }
    }

    /// Make sure an agent is installed (installing it if needed) and make it the
    /// default for new tabs. Returns false if it couldn't be installed.
    pub async fn choose(self: &Rc<Self>, id: &str) -> bool {
        if self.custom.is_some() {
            return id == CUSTOM;
        }
        if self.installing.borrow().is_some() {
            return false;
        }
        *self.install_error.borrow_mut() = None;
        let agent = self.registry.borrow().iter().find(|a| a.id == id).cloned();
        if custom_agents::is_custom(id) {
            // Nothing to install: it can be chosen once it has started.
            if !self.is_installed(id) {
                self.send_view();
                return false;
            }
        } else if !self.installed.borrow().contains_key(id) {
            if supported(id).is_none() {
                let name = agent.as_ref().map(|a| a.name.clone()).unwrap_or_else(|| id.to_string());
                self.fail_install(id, &format!("Eyepatch doesn't support {name}"));
                return false;
            }
            let Some(agent) = agent else {
                self.fail_install(id, "That agent isn't in the registry");
                return false;
            };
            let result = async {
                let _lock = install_lock(true, || self.start_progress(&agent, false, "waiting")).await?;
                self.scan_installed(); // another Agent Bridge may have just installed it
                if !self.installed.borrow().contains_key(id) {
                    self.install(&agent, false).await?;
                }
                Ok::<(), String>(())
            }
            .await;
            if self.installing.borrow().as_ref().is_some_and(|i| i.phase == "waiting") {
                *self.installing.borrow_mut() = None;
            }
            if let Err(e) = result {
                self.fail_install(id, &e);
                return false;
            }
        }
        self.settings.borrow_mut().insert("agent".into(), json!(id));
        self.save_settings();
        self.send_view();
        true
    }

    fn fail_install(&self, id: &str, message: &str) {
        crate::warn!("[agents] install of {id} failed: {message}");
        *self.install_error.borrow_mut() = Some((id.into(), message.into()));
        self.send_view();
    }

    fn scan_installed(&self) {
        let mut found: BTreeMap<String, InstallInfo> = BTreeMap::new();
        let registry = self.registry.borrow();
        for id_entry in std::fs::read_dir(agents_dir()).into_iter().flatten().flatten() {
            let mut versions: Vec<PathBuf> = std::fs::read_dir(id_entry.path()).into_iter().flatten().flatten().map(|e| e.path()).collect();
            versions.sort();
            for v in versions {
                // Not a finished install (e.g. interrupted): ignore.
                let Some(info) = read_json(&v.join(INSTALL_INFO)).and_then(|j| serde_json::from_value::<InstallInfo>(j).ok()) else { continue };
                let matches_registry = registry.iter().any(|a| a.id == info.id && a.version == info.version);
                // Prefer the copy matching the registry, else whichever was found last.
                let keep_prev = found.get(&info.id).is_some_and(|prev| registry.iter().any(|a| a.id == prev.id && a.version == prev.version));
                if !keep_prev || matches_registry {
                    found.insert(info.id.clone(), info);
                }
            }
        }
        *self.installed.borrow_mut() = found;
    }

    /// Fill in the CLI version of installs from before Agent Bridge recorded it.
    async fn find_cli_versions(&self) {
        let missing: Vec<InstallInfo> = self
            .installed
            .borrow()
            .values()
            .filter(|i| i.cli_version.is_none() && SUPPORTED.iter().any(|s| s.id == i.id && !matches!(s.cli_version, CliVersion::Install)))
            .cloned()
            .collect();
        for mut info in missing {
            let dir = version_dir(&info.id, &info.version);
            let Some(v) = read_cli_version(&info.id, &dir).await else { continue };
            info.cli_version = Some(v);
            let _ = std::fs::write(dir.join(INSTALL_INFO), serde_json::to_string_pretty(&info).unwrap());
            if let Some(i) = self.installed.borrow_mut().get_mut(&info.id).filter(|i| i.version == info.version) {
                i.cli_version = info.cli_version.clone();
            }
            self.send_view();
        }
    }

    fn start_progress(&self, agent: &RegistryAgent, update: bool, phase: &'static str) {
        *self.installing.borrow_mut() = Some(InstallProgress {
            id: agent.id.clone(),
            name: install_name(&agent.id).map_or_else(|| agent.name.clone(), str::to_string),
            version: agent.version.clone(),
            update,
            phase,
            received: 0,
            total: None,
            detail: String::new(),
        });
        self.send_view();
    }

    /// Change the install progress; `throttle` limits how often it's sent.
    fn progress(&self, change: impl FnOnce(&mut InstallProgress), throttle: bool) {
        {
            let mut installing = self.installing.borrow_mut();
            let Some(p) = installing.as_mut() else { return };
            change(p);
        }
        let now = Instant::now();
        if throttle && self.last_progress.get().is_some_and(|t| now.duration_since(t) < Duration::from_millis(250)) {
            return;
        }
        self.last_progress.set(Some(now));
        self.send_view();
    }

    async fn install(self: &Rc<Self>, agent: &RegistryAgent, update: bool) -> Result<(), String> {
        let how = how_to_install(agent);
        if let How::Unavailable(reason) = how {
            return Err(reason);
        }
        let dest = version_dir(&agent.id, &agent.version);
        let tmp = PathBuf::from(format!("{}.partial", dest.display()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
        self.start_progress(agent, update, if matches!(how, How::Binary(_)) { "downloading" } else { "npm" });
        let result = async {
            let launch = match how {
                How::Binary(b) => self.install_binary(&b, &tmp).await?,
                How::Npx(n) => self.install_npm(&n, &tmp).await?,
                How::Unavailable(_) => unreachable!(),
            };
            let cli_version = read_cli_version(&agent.id, &tmp).await;
            let info = InstallInfo { id: agent.id.clone(), version: agent.version.clone(), launch, cli_version };
            if !update {
                // Some registry entries speak ACP but can't hold a conversation (e.g.
                // marketplaces or tool servers). Find out before calling it installed.
                self.progress(|p| p.phase = "checking", false);
                if let Some(problem) = check_can_chat(&resolve_launch(&info.launch, &tmp)).await {
                    crate::warn!("[agents] {} {problem}", agent.id);
                    return Err("ACP connect error.".to_string());
                }
            }
            let text = serde_json::to_string_pretty(&info).unwrap();
            std::fs::write(tmp.join(INSTALL_INFO), text).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_dir_all(&dest);
            std::fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
            self.installed.borrow_mut().insert(agent.id.clone(), info);
            crate::info!("[agents] installed {} {}", agent.id, agent.version);
            Ok(())
        }
        .await;
        if result.is_err() {
            let _ = std::fs::remove_dir_all(&tmp);
            if let Some(parent) = dest.parent() {
                let _ = std::fs::remove_dir(parent); // only if nothing else is installed there
            }
        }
        *self.installing.borrow_mut() = None;
        self.send_view();
        result
    }

    /// Run a download, passing its progress to the install progress.
    async fn track(
        &self,
        work: impl std::future::Future<Output = Result<String, String>>,
        mut rx: mpsc::UnboundedReceiver<http::Progress>,
    ) -> Result<String, String> {
        tokio::pin!(work);
        loop {
            tokio::select! {
                r = &mut work => return r,
                Some((received, total)) = rx.recv() => self.progress(|p| { p.received = received; p.total = total; }, true),
            }
        }
    }

    async fn install_binary(&self, target: &BinaryTarget, tmp: &Path) -> Result<LaunchSpec, String> {
        let url = url::Url::parse(&target.archive).map_err(|e| e.to_string())?;
        if url.scheme() != "https" {
            return Err("Refusing to download over plain HTTP".into());
        }
        let name = url.path().rsplit('/').next().unwrap_or("download").to_string();
        let lower = name.to_lowercase();
        let kind = if lower.ends_with(".zip") {
            "zip"
        } else if [".tar.gz", ".tgz", ".tar.xz", ".tar.bz2", ".tar"].iter().any(|e| lower.ends_with(e)) {
            "tar"
        } else {
            "raw" // a bare executable
        };
        let cmd_name = Path::new(&target.cmd).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let file = tmp.join(if kind == "raw" { cmd_name } else { format!("download-{name}") });
        let (tx, rx) = mpsc::unbounded_channel();
        let digest = self.track(http::download(url.as_str(), file.clone(), tx), rx).await?;
        self.progress(|p| p.phase = "verifying", false);
        if let Some(want) = &target.sha256 {
            if digest != want.to_lowercase() {
                return Err("The download didn't match the registry's checksum".into());
            }
        }
        if kind != "raw" {
            self.progress(|p| p.phase = "extracting", false);
            let (f, t) = (file.to_string_lossy().into_owned(), tmp.to_string_lossy().into_owned());
            // bsdtar (macOS, Windows) reads zip too; GNU tar on Linux doesn't.
            if kind == "zip" && cfg!(target_os = "linux") {
                proc::run("unzip", &["-q", "-o", &f, "-d", &t]).await?;
            } else {
                proc::run("tar", &["-xf", &f, "-C", &t]).await?;
            }
            let _ = std::fs::remove_file(&file);
        }
        let cmd = normalize(&tmp.join(&target.cmd));
        if !cmd.starts_with(tmp) {
            return Err("The agent's command points outside its folder".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&cmd, std::fs::Permissions::from_mode(0o755));
        }
        // Archives sometimes ship a JS entry point rather than a binary.
        let spec = launch_for_script(&cmd, target.args.clone(), target.env.clone());
        if runs_on_node(&spec) {
            self.ensure_node().await?;
        }
        Ok(relative_to(spec, tmp))
    }

    /// Find Node (downloading it if needed, shown as its own install step).
    async fn ensure_node(&self) -> Result<node::Node, String> {
        if let Some(n) = node::current() {
            return Ok(n);
        }
        let phase = self.installing.borrow().as_ref().map(|p| p.phase).unwrap_or("npm");
        let (tx, mut rx) = mpsc::unbounded_channel();
        let work = node::find_or_install(tx);
        tokio::pin!(work);
        let mut downloading = false;
        let result = loop {
            tokio::select! {
                r = &mut work => break r,
                Some((received, total)) = rx.recv() => {
                    downloading = true;
                    self.progress(|p| { p.phase = "node"; p.received = received; p.total = total; }, true);
                }
            }
        };
        if downloading {
            self.progress(
                |p| {
                    p.phase = phase;
                    p.received = 0;
                    p.total = None;
                },
                false,
            );
        }
        result
    }

    async fn install_npm(&self, npx: &NpxDist, tmp: &Path) -> Result<LaunchSpec, String> {
        let node = self.ensure_node().await?;
        std::fs::write(tmp.join("package.json"), r#"{ "private": true }"#).map_err(|e| e.to_string())?;
        let cache = home().join("cache").join("npm");
        let args: Vec<String> = [
            node.npm_cli.to_string_lossy().as_ref(),
            "install",
            // Lifecycle scripts don't run, as before with Bun: every npm agent
            // we offer works without them.
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-update-notifier",
            "--loglevel=http",
            "--cache",
            cache.to_string_lossy().as_ref(),
            &npx.package,
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let env = vec![("PATH".to_string(), node.path_env())];
        run_streaming(&node.node, &args, tmp, &env, |line| {
            let detail: String = line.chars().take(200).collect();
            self.progress(|p| p.detail = detail, true);
        })
        .await?;
        let bin = npm_bin(tmp, &npx.package)?;
        let spec = launch_for_script(&bin, npx.args.clone(), npx.env.clone());
        Ok(relative_to(spec, tmp))
    }

    pub fn view(&self) -> Value {
        let installed = self.installed.borrow();
        let registry = self.registry.borrow();
        let list: Vec<Value> = SUPPORTED
            .iter()
            .filter_map(|s| {
                let a = registry.iter().find(|a| a.id == s.id);
                let installed = installed.get(s.id);
                // Not in the registry (or it isn't loaded yet): listed only if installed.
                if a.is_none() && installed.is_none() {
                    return None;
                }
                let how = a.map(how_to_install);
                Some(json!({
                    "id": s.id,
                    "name": s.name,
                    "via": s.via,
                    "icon": a.and_then(|a| a.icon.clone()),
                    "website": a.and_then(|a| a.website.clone().or_else(|| a.repository.clone())),
                    "version": a.map(|a| a.version.clone()).or_else(|| installed.map(|i| i.version.clone())),
                    "installedVersion": installed.map(|i| i.version.clone()),
                    "kind": match how { Some(How::Binary(_)) => json!("download"), Some(How::Npx(_)) => json!("npm"), _ => Value::Null },
                    "unavailable": match how { Some(How::Unavailable(r)) => json!(r), _ => Value::Null },
                    "free": s.free,
                    // The CLI's own version, for "Grok Build v1.0.117"; null until it's known.
                    "cliVersion": installed.and_then(|i| match s.cli_version {
                        CliVersion::Install => Some(i.version.clone()),
                        _ => i.cli_version.clone(),
                    }),
                }))
            })
            .collect();
        drop(registry);
        // Then the agents from agents.json, with what was read (never env values) and how their check went.
        let mut list = list;
        for c in self.customs.borrow().iter() {
            let mut entry = custom_agents::describe(&c.agent);
            entry.insert("id".into(), json!(c.agent.id));
            entry.insert("name".into(), json!(c.agent.name));
            entry.insert("custom".into(), json!(true));
            match &c.check {
                Check::Checking => {
                    entry.insert("check".into(), json!("checking"));
                }
                Check::Started(version) => {
                    entry.insert("check".into(), json!("started"));
                    entry.insert("version".into(), json!(version));
                }
                Check::Failed(e) => {
                    entry.insert("check".into(), json!("failed"));
                    entry.insert("checkError".into(), json!(e));
                }
            }
            list.push(Value::Object(entry));
        }
        let registry_empty = self.registry.borrow().is_empty();
        json!({
            "defaultAgent": self.default_id(),
            "customFile": { "path": tilde(&custom_agents::file()), "error": *self.customs_error.borrow() },
            "bridgePath": std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()),
            "custom": self.custom,
            "agentsDir": tilde(&agents_dir()),
            "list": list,
            "installing": *self.installing.borrow(),
            "installError": self.install_error.borrow().as_ref().map(|(id, message)| json!({ "id": id, "message": message })),
            "registryError": if registry_empty { json!(*self.registry_error.borrow()) } else { Value::Null },
        })
    }

    pub fn send_view(&self) {
        (self.send)(json!({ "type": "agents", "agents": self.view() }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grok_signs_in_with_its_own_login_command_in_the_browser() {
        // Grok Build installed without npm's scripts runs on Node: the script comes first.
        let cli = LaunchSpec { cmd: "/x/node".into(), args: vec!["/x/bin/grok".into()], env: BTreeMap::new() };
        let methods = auth_methods_override("grok-build", &cli).unwrap();
        assert_eq!(methods[0]["id"], "grok_cli_login");
        let meta = &methods[0]["_meta"]["terminal-auth"];
        assert_eq!(meta["command"], "/x/node");
        assert_eq!(meta["args"], json!(["/x/bin/grok", "login", "--oauth"]));
        assert!(auth_methods_override("claude-acp", &cli).is_none());
    }

    #[tokio::test]
    async fn the_cli_version_is_read_from_inside_an_adapters_install() {
        let dir = std::env::temp_dir().join(format!("eyepatch-cli-version-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        // Codex: @openai/codex, nested under the adapter that needs it.
        let codex = dir.join("codex/node_modules/@agentclientprotocol/codex-acp/node_modules/@openai/codex");
        std::fs::create_dir_all(&codex).unwrap();
        std::fs::write(codex.join("package.json"), r#"{ "name": "@openai/codex", "version": "0.178.0" }"#).unwrap();
        assert_eq!(read_cli_version("codex-acp", &dir.join("codex")).await.as_deref(), Some("0.178.0"));
        // Claude: the claude CLI shipped beside the adapter.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let claude = dir.join("claude/claude");
            std::fs::create_dir_all(claude.parent().unwrap()).unwrap();
            std::fs::write(&claude, "#!/bin/sh\necho '2.1.347 (Claude Code)'\n").unwrap();
            std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert_eq!(read_cli_version("claude-acp", &dir.join("claude")).await.as_deref(), Some("2.1.347"));
        }
        // Grok Build is the CLI itself; nothing to read.
        assert_eq!(read_cli_version("grok-build", &dir).await, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_agents_cli_command_leaves_out_its_acp_arguments() {
        let m = AgentManager::new(|_| {});
        let info = |id: &str, cmd: &str, args: &[&str]| InstallInfo {
            id: id.into(),
            version: "1.0.0".into(),
            launch: LaunchSpec { cmd: cmd.into(), args: args.iter().map(|a| a.to_string()).collect(), env: BTreeMap::new() },
            cli_version: None,
        };
        m.installed.borrow_mut().insert("antigravity-acp".into(), info("antigravity-acp", "$DIR/antigravity", &["acp", "--process-per-session"]));
        m.installed.borrow_mut().insert("grok-build".into(), info("grok-build", NODE, &["$DIR/bin/grok", "agent", "stdio"]));
        let cli = m.cli_command("antigravity-acp").unwrap();
        assert!(cli.cmd.ends_with("/antigravity") && cli.args.is_empty(), "{cli:?}");
        let cli = m.cli_command("grok-build").unwrap();
        assert!(cli.cmd.contains("node") && cli.args.len() == 1 && cli.args[0].ends_with("/bin/grok"), "{cli:?}");
        assert!(m.cli_command("codex-acp").is_none());
    }

    #[test]
    fn only_supported_agents_are_listed_in_order_with_their_names_and_free_tiers() {
        crate::testing::LocalTest::run(async {
            std::env::set_var("EYEPATCH_REGISTRY_URL", "http://127.0.0.1:9/registry.json"); // nothing listens there
                                                                                            // The real registry isn't fetched in tests.
            let npx = |id: &str, name: &str| json!({ "id": id, "name": name, "version": "1.0.0", "distribution": { "npx": { "package": format!("{id}@1.0.0") } } });
            let agents = json!({ "agents": [
                npx("nova", "Nova"),
                npx("antigravity-acp", "Google Antigravity"),
                npx("claude-acp", "Claude Agent"),
                { "id": "grok-build", "name": "Grok Build", "version": "1.0.0", "distribution": { "binary": { "plan9-mips": { "archive": "https://example.com/a.zip", "cmd": "a" } } } },
            ]});
            std::fs::create_dir_all(home()).unwrap();
            std::fs::write(registry_cache(), agents.to_string()).unwrap();
            let m = AgentManager::new(|_| {});
            m.init();
            let view = m.view();
            let list = view["list"].as_array().unwrap();
            let ids: Vec<&str> = list.iter().map(|a| a["id"].as_str().unwrap()).collect();
            // Not nova (unsupported), nor Codex (not in this registry).
            assert_eq!(ids, ["claude-acp", "antigravity-acp", "grok-build"]);
            assert_eq!((list[0]["name"].as_str(), list[0]["via"].as_str()), (Some("Claude"), Some("Claude Code")));
            assert_eq!(list[0]["kind"], "npm");
            assert_eq!(list[2]["name"], "Grok");
            assert_eq!(list[2]["unavailable"], "Not available for this OS/CPU");
            assert_eq!(list[1]["free"], true);
            assert_eq!(list[0]["free"], false);
        });
    }

    #[test]
    fn supported_agents_offer_their_one_sign_in() {
        let m = |id: &str| json!({ "id": id, "name": id });
        // Antigravity: Google sign-in only, not its API key or Enterprise methods.
        let chosen = sign_in_method("antigravity-acp", json!([m("oauth-personal"), m("gemini-api-key"), m("agent-platform")]));
        assert_eq!(chosen, json!([m("oauth-personal")]));
        // Claude: whichever subscription login it offers, not the Console.
        assert_eq!(sign_in_method("claude-acp", json!([m("claude-login"), m("console-login")])), json!([m("claude-login")]));
        // Renamed: its first, rather than no way to sign in.
        assert_eq!(sign_in_method("codex-acp", json!([m("chatgpt-v2"), m("api-key")])), json!([m("chatgpt-v2")]));
        assert_eq!(sign_in_method("codex-acp", Value::Null), json!([]));
        // A custom agent: you sign in to it yourself.
        assert_eq!(sign_in_method(CUSTOM, json!([m("a"), m("b")])), json!([]));
        // From agents.json: what it offers, but not in a terminal.
        let terminal = json!({ "id": "login", "name": "Launch pi in the terminal", "type": "terminal", "args": ["--terminal-login"] });
        assert_eq!(sign_in_method("custom:pi", json!([terminal, m("oauth")])), json!([m("oauth")]));
        assert_eq!(sign_in_method("custom:pi", Value::Null), json!([]));
    }

    #[test]
    fn npm_bin_finds_the_command() {
        let dir = std::env::temp_dir().join(format!("eyepatch-npm-bin-{}", std::process::id()));
        let pkg = dir.join("node_modules/@scope/tool");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::write(pkg.join("package.json"), r#"{ "bin": { "other": "x.js", "tool": "./dist/cli.js" } }"#).unwrap();
        assert_eq!(npm_bin(&dir, "@scope/tool@1.2.3").unwrap(), dir.join("node_modules/@scope/tool/dist/cli.js"));
        std::fs::write(pkg.join("package.json"), r#"{ "bin": "../../../../evil.js" }"#).unwrap();
        assert!(npm_bin(&dir, "@scope/tool@1.2.3").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_launch_commands_fill_in_their_folder() {
        let tmp = PathBuf::from("/x/agents/a/1.0.0.partial");
        let spec = relative_to(
            LaunchSpec { cmd: NODE.into(), args: vec!["/x/agents/a/1.0.0.partial/bin/a.js".into(), "--acp".into()], env: BTreeMap::new() },
            &tmp,
        );
        assert_eq!(spec.args, vec!["$DIR/bin/a.js", "--acp"]);
        let resolved = resolve_launch(&spec, Path::new("/x/agents/a/1.0.0"));
        assert_eq!(resolved.args, vec!["/x/agents/a/1.0.0/bin/a.js", "--acp"]);
    }
}
