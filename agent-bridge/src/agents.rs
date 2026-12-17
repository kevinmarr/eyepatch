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

/// Registry entries we don't list, and why (reviewed against the registry,
/// Nov 2026). Some aren't agents you can chat with, or are retired or
/// duplicates. Using an agent you installed yourself would make pi usable:
/// see the parked branch parked/agents-use-existing-installations.
fn not_offered(id: &str) -> Option<&'static str> {
    Some(match id {
        "agoragentic-acp" => "It's an agent marketplace, not a coding agent",
        "harn" => "It's a language for writing agent pipelines, not a coding agent",
        "kimi" => "Archived by Moonshot AI in favor of Kimi Code",
        "opencode-v2" => "Same as OpenCode, kept in the registry for older installs",
        "pi-acp" => "Needs pi installed separately",
        _ => return None,
    })
}

/// Sign-in methods used instead of the ones an agent offers over ACP, for
/// agents whose own can't sign you in. Cursor's only method, `cursor_login`,
/// just accepts credentials you already have ("Run 'agent login' first"):
/// it can't sign in someone new, and does nothing when you're signed in.
/// `cursor-agent login` starts a browser login either way.
pub fn auth_methods_override(id: &str, spec: &LaunchSpec) -> Option<Value> {
    match id {
        "cursor" => Some(json!([{
            "id": "cursor_cli_login",
            "name": "Cursor Login",
            "_meta": { "terminal-auth": { "command": spec.cmd, "args": ["login"], "label": "Cursor Login" } },
        }])),
        _ => None,
    }
}

/// Agents whose sign-in keeps the account they're already signed in with:
/// Antigravity's "Continue with Google" just accepts it. Signing in again
/// runs this first (arguments to the agent's own command), so another
/// account or method can be chosen.
pub fn sign_out_args(id: &str) -> Option<&'static [&'static str]> {
    match id {
        "antigravity-acp" => Some(&["logout"]),
        _ => None,
    }
}

/// How we present an agent: its product name, who makes it, and other words
/// people search for it by. The registry's own names are uneven ("Claude
/// Agent", "Google Antigravity", "pi ACP"), so these are curated (Dec 2026);
/// agents not listed here fall back to `branding_from_registry`.
struct Branding {
    name: &'static str,
    /// None when it would just repeat the name (Cline by Cline).
    maker: Option<&'static str>,
    tags: &'static [&'static str],
}

fn curated_branding(id: &str) -> Option<Branding> {
    let b = |name, maker, tags| Some(Branding { name, maker, tags });
    match id {
        "amp-acp" => b("Amp", None, &["Sourcegraph"]),
        "antigravity-acp" => b("Antigravity", Some("Google"), &["Gemini"]),
        "auggie" => b("Auggie", Some("Augment Code"), &[]),
        "autohand" => b("Autohand Code", Some("Autohand AI"), &[]),
        "bob" => b("Bob", Some("IBM"), &[]),
        "claude-acp" => b("Claude Code", Some("Anthropic"), &[]),
        "cline" => b("Cline", None, &[]),
        "codebuddy-code" => b("CodeBuddy Code", Some("Tencent"), &[]),
        "codex-acp" => b("Codex", Some("OpenAI"), &["ChatGPT", "GPT"]),
        "cortex-code" => b("Cortex Code", Some("Snowflake"), &[]),
        "corust-agent" => b("Corust Agent", Some("Corust AI"), &["Rust"]),
        // SpaceX bought Cursor (Anysphere) in 2026. xAI, which makes Grok, became
        // SpaceXAI, then SpaceXSI (SpaceX Super Intelligence) in Oct 2026.
        "cursor" => b("Cursor", Some("SpaceXSI"), &["Grok", "SpaceXAI", "xAI", "Anysphere"]),
        "deepagents" => b("Deep Agents", Some("LangChain"), &[]),
        "devin" => b("Devin", Some("Cognition"), &["Windsurf"]),
        "factory-droid" => b("Droid", Some("Factory"), &[]),
        "gemini" => b("Gemini CLI", Some("Google"), &[]),
        "github-copilot-cli" => b("Copilot CLI", Some("GitHub"), &["Microsoft"]),
        "gitlab-duo" => b("Duo CLI", Some("GitLab"), &[]),
        "glm-acp-agent" => b("GLM Agent", None, &["Zhipu", "Z.ai"]),
        "goose" => b("goose", Some("Block"), &[]),
        "grok-build" => b("Grok Build", Some("SpaceXSI"), &["SpaceXAI", "xAI"]),
        "junie" => b("Junie", Some("JetBrains"), &[]),
        "kilo" => b("Kilo Code", None, &[]),
        "kimi" => b("Kimi CLI", Some("Moonshot AI"), &[]),
        "kimi-code" => b("Kimi Code", Some("Moonshot AI"), &[]),
        "kiro" => b("Kiro CLI", Some("Amazon"), &["AWS"]),
        "minimax-code" => b("MiniMax Code", Some("MiniMax"), &[]),
        "mistral-vibe" => b("Vibe", Some("Mistral AI"), &[]),
        "muse-code" => b("Muse Code", Some("Meta"), &["Muse Spark"]),
        "nova" => b("Nova", Some("Compass AI"), &[]),
        "opencode" => b("OpenCode", Some("Anomaly"), &["SST"]),
        "poolside" => b("Poolside", None, &[]),
        "qoder" => b("Qoder CLI", Some("Alibaba"), &[]),
        "qwen-code" => b("Qwen Code", Some("Alibaba"), &[]),
        _ => None,
    }
}

/// Company suffixes left off a maker's name.
const COMPANY_SUFFIXES: &[&str] = &[", Inc.", " Inc.", " Inc", " LLC", " Ltd.", " Ltd", " s.r.o.", " s.r.o", " GmbH", " Team"];

/// A maker from the registry's first author: "Augment Code <support@…>" is
/// Augment Code, "Google LLC" is Google, a bare email address is no one.
fn maker_from_authors(authors: &[String]) -> Option<String> {
    let first = authors.first()?;
    let mut m = first.split('<').next().unwrap_or("").trim().to_string();
    for suffix in COMPANY_SUFFIXES {
        if let Some(rest) = m.strip_suffix(suffix) {
            m = rest.trim().to_string();
        }
    }
    (!m.is_empty() && !m.contains('@')).then_some(m)
}

/// Name and maker for an agent we haven't curated, from its registry entry.
fn branding_from_registry(a: &RegistryAgent) -> (String, Option<String>) {
    let mut name = a.name.trim().to_string();
    // Adapters are named after what they adapt: "pi ACP", "Foo (ACP)".
    for suffix in [" (ACP)", " ACP"] {
        if let Some(rest) = name.strip_suffix(suffix).filter(|r| !r.trim().is_empty()) {
            name = rest.trim().to_string();
        }
    }
    let mut maker = maker_from_authors(&a.authors);
    if let Some(m) = &maker {
        // "Google Antigravity" by Google is Antigravity.
        let prefix = format!("{m} ");
        if let Some(rest) = name.get(prefix.len()..).filter(|r| !r.trim().is_empty() && name[..prefix.len()].eq_ignore_ascii_case(&prefix)) {
            name = rest.trim().to_string();
        }
        if m.eq_ignore_ascii_case(&name) {
            maker = None;
        }
    }
    (name, maker)
}

/// Display name, maker and search tags. The registry's own name is a tag too,
/// so people who know it by that still find it.
fn branding(a: &RegistryAgent) -> (String, Option<String>, Vec<String>) {
    let (name, maker, mut tags) = match curated_branding(&a.id) {
        Some(b) => (b.name.to_string(), b.maker.map(str::to_string), b.tags.iter().map(|t| t.to_string()).collect::<Vec<_>>()),
        None => {
            let (name, maker) = branding_from_registry(a);
            (name, maker, Vec::new())
        }
    };
    if !a.name.eq_ignore_ascii_case(&name) {
        tags.push(a.name.clone());
    }
    (name, maker, tags)
}

/// Shown first in the picker; the rest are under "More agents".
const FEATURED: &[&str] = &["claude-acp", "codex-acp", "gemini", "github-copilot-cli", "cursor", "opencode"];

/// An agent with a free tier, offered to people without an AI subscription,
/// and the authentication method the free tier needs, so it's chosen for
/// them. Free tiers change: reviewed Dec 2026, and only ones tried with
/// Eyepatch.
struct FreeTier {
    /// Who gets it, after "No AI subscription?" and before "Set up <name>".
    note: &'static str,
    method: &'static str,
}

fn free_tier(id: &str) -> Option<FreeTier> {
    match id {
        // A usage limit that resets, not credits.
        "antigravity-acp" => Some(FreeTier { note: "Google accounts include free usage.", method: "oauth-personal" }),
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
    uvx: Option<Value>,
}

#[derive(Clone, Deserialize)]
struct RegistryAgent {
    id: String,
    name: String,
    version: String,
    description: Option<String>,
    icon: Option<String>,
    website: Option<String>,
    repository: Option<String>,
    #[serde(default)]
    authors: Vec<String>,
    #[serde(default)]
    distribution: Distribution,
}

#[derive(Clone, Serialize, Deserialize)]
struct InstallInfo {
    id: String,
    version: String,
    launch: LaunchSpec,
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
    if agent.distribution.uvx.is_some() {
        // Needs Python (uv), which Eyepatch doesn't install yet.
        return How::Unavailable(format!("Not supported for {}", agent.name));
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

pub struct AgentManager {
    registry: RefCell<Vec<RegistryAgent>>,
    registry_error: RefCell<Option<String>>,
    settings: RefCell<serde_json::Map<String, Value>>,
    /// id -> newest installed copy
    installed: RefCell<BTreeMap<String, InstallInfo>>,
    installing: RefCell<Option<InstallProgress>>,
    install_error: RefCell<Option<(String, String)>>,
    custom: Option<String>,
    on_updated: RefCell<Option<Listener>>,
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
            on_updated: RefCell::default(),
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

    /// The agent new tabs start with: the one picked most recently.
    pub fn default_id(&self) -> Option<String> {
        if self.custom.is_some() {
            return Some(CUSTOM.into());
        }
        // A chosen agent whose copy is gone (e.g. its folder was deleted) has to be picked again.
        let id = self.settings.borrow().get("agent").and_then(Value::as_str).map(str::to_string)?;
        self.installed.borrow().contains_key(&id).then_some(id)
    }

    pub fn installed_ids(&self) -> Vec<String> {
        if self.custom.is_some() {
            return vec![CUSTOM.into()];
        }
        self.installed.borrow().keys().cloned().collect()
    }

    /// Delete an agent's copy. New tabs fall back to another installed agent.
    pub async fn remove(&self, id: &str) {
        let installing = self.installing.borrow().as_ref().is_some_and(|i| i.id == id);
        if self.custom.is_some() || installing || !self.installed.borrow().contains_key(id) {
            return;
        }
        self.installed.borrow_mut().remove(id);
        if self.install_error.borrow().as_ref().is_some_and(|(e, _)| e == id) {
            *self.install_error.borrow_mut() = None;
        }
        if self.settings.borrow().get("agent").and_then(Value::as_str) == Some(id) {
            let next = self.installed.borrow().keys().next().cloned();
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
        } else {
            self.installed.borrow().contains_key(id)
        }
    }

    /// Whether the agent runs on Node (so Node has to be found before it starts).
    pub fn needs_node(&self, id: &str) -> bool {
        self.custom.is_none() && self.installed.borrow().get(id).is_some_and(|i| runs_on_node(&i.launch))
    }

    /// How to start an agent, or None if it isn't installed.
    pub fn launch_spec(&self, id: &str) -> Option<LaunchSpec> {
        if let Some(custom) = &self.custom {
            let mut parts = custom.split_whitespace().map(str::to_string);
            return Some(LaunchSpec { cmd: parts.next()?, args: parts.collect(), env: BTreeMap::new() });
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

    /// Display name from the registry.
    pub fn name_of(&self, id: &str) -> String {
        self.registry.borrow().iter().find(|a| a.id == id).map(|a| branding(a).0).unwrap_or_else(|| id.to_string())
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
        if !self.installed.borrow().contains_key(id) {
            if not_offered(id).is_some() {
                // not_offered's reasons are ours, not the user's.
                let name = agent.as_ref().map(|a| a.name.clone()).unwrap_or_else(|| id.to_string());
                self.fail_install(id, &format!("Not supported for {name}"));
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

    fn start_progress(&self, agent: &RegistryAgent, update: bool, phase: &'static str) {
        *self.installing.borrow_mut() = Some(InstallProgress {
            id: agent.id.clone(),
            name: agent.name.clone(),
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
            let info = InstallInfo { id: agent.id.clone(), version: agent.version.clone(), launch };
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
        let card = |a: &RegistryAgent| {
            let how = how_to_install(a);
            let (name, maker, tags) = branding(a);
            json!({
                "id": a.id,
                "name": name,
                "maker": maker,
                "tags": tags,
                "description": a.description,
                "icon": a.icon,
                "website": a.website.clone().or_else(|| a.repository.clone()),
                "version": a.version,
                "installedVersion": installed.get(&a.id).map(|i| i.version.clone()),
                "kind": match how { How::Binary(_) => json!("download"), How::Npx(_) => json!("npm"), How::Unavailable(_) => Value::Null },
                "unavailable": match how { How::Unavailable(r) => json!(r), _ => Value::Null },
                "featured": FEATURED.contains(&a.id.as_str()),
                "free": free_tier(&a.id).map(|f| json!({ "note": f.note, "methodId": f.method })),
            })
        };
        let featured_rank = |a: &RegistryAgent| FEATURED.iter().position(|f| *f == a.id).unwrap_or(FEATURED.len());
        let mut agents: Vec<RegistryAgent> =
            self.registry.borrow().iter().filter(|a| not_offered(&a.id).is_none() || installed.contains_key(&a.id)).cloned().collect();
        agents.sort_by_cached_key(|a| (featured_rank(a), branding(a).0.to_lowercase()));
        let mut list: Vec<Value> = agents.iter().map(card).collect();
        // Keep an installed agent pickable even if it left the registry.
        for (id, info) in installed.iter() {
            if !list.iter().any(|a| a["id"] == *id) {
                list.push(json!({
                    "id": id, "name": id, "maker": null, "tags": [], "description": null, "icon": null, "website": null,
                    "version": info.version, "installedVersion": info.version, "kind": null, "unavailable": null, "featured": false, "free": null,
                }));
            }
        }
        let registry_empty = self.registry.borrow().is_empty();
        json!({
            "defaultAgent": self.default_id(),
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
    fn cursor_authenticates_with_its_own_login_command() {
        let spec = LaunchSpec { cmd: "/x/cursor-agent".into(), args: vec!["acp".into()], env: BTreeMap::new() };
        let methods = auth_methods_override("cursor", &spec).unwrap();
        let meta = &methods[0]["_meta"]["terminal-auth"];
        assert_eq!(meta["command"], "/x/cursor-agent");
        assert_eq!(meta["args"], json!(["login"]));
        assert!(auth_methods_override("claude-acp", &spec).is_none());
    }

    #[test]
    fn agents_eyepatch_cant_run_are_hidden_others_say_why_theyre_unavailable_free_ones_say_so() {
        crate::testing::LocalTest::run(async {
            std::env::set_var("EYEPATCH_REGISTRY_URL", "http://127.0.0.1:9/registry.json"); // nothing listens there
                                                                                            // The real registry isn't fetched in tests.
            let agents = json!({ "agents": [
                { "id": "harn", "name": "Harn", "version": "1.0.0", "distribution": { "npx": { "package": "harn@1.0.0" } } },
                { "id": "nova", "name": "Nova", "version": "1.0.0", "distribution": { "npx": { "package": "nova@1.0.0" } } },
                { "id": "py", "name": "Py Agent", "version": "1.0.0", "distribution": { "uvx": { "package": "py-agent" } } },
                { "id": "elsewhere", "name": "Elsewhere", "version": "1.0.0", "distribution": { "binary": { "plan9-mips": { "archive": "https://example.com/a.zip", "cmd": "a" } } } },
                { "id": "antigravity-acp", "name": "Google Antigravity", "version": "1.0.0", "distribution": { "npx": { "package": "antigravity@1.0.0" } } },
            ]});
            std::fs::create_dir_all(home()).unwrap();
            std::fs::write(registry_cache(), agents.to_string()).unwrap();
            let m = AgentManager::new(|_| {});
            m.init();
            let view = m.view();
            let list = view["list"].as_array().unwrap();
            let find = |id: &str| list.iter().find(|a| a["id"] == id).cloned();
            assert!(find("harn").is_none());
            assert_eq!(find("nova").unwrap()["kind"], "npm"); // runs on Node now
            assert_eq!(find("py").unwrap()["unavailable"], "Not supported for Py Agent");
            assert_eq!(find("elsewhere").unwrap()["unavailable"], "Not available for this OS/CPU");
            // A free tier says who it's free for and how to authenticate for it.
            assert_eq!(
                find("antigravity-acp").unwrap()["free"],
                json!({ "note": "Google accounts include free usage.", "methodId": "oauth-personal" })
            );
            assert_eq!(find("nova").unwrap()["free"], Value::Null);
        });
    }

    fn registry_agent(id: &str, name: &str, authors: &[&str]) -> RegistryAgent {
        serde_json::from_value(json!({ "id": id, "name": name, "version": "1.0.0", "authors": authors })).unwrap()
    }

    #[test]
    fn curated_agents_get_their_product_name_maker_and_tags() {
        let (name, maker, tags) = branding(&registry_agent("codex-acp", "Codex", &["OpenAI", "Zed Industries"]));
        assert_eq!((name.as_str(), maker.as_deref()), ("Codex", Some("OpenAI")));
        assert!(tags.contains(&"ChatGPT".to_string()));
        // The registry's own name stays searchable.
        let (name, maker, tags) = branding(&registry_agent("claude-acp", "Claude Agent", &["Anthropic"]));
        assert_eq!((name.as_str(), maker.as_deref()), ("Claude Code", Some("Anthropic")));
        assert_eq!(tags, vec!["Claude Agent".to_string()]);
    }

    #[test]
    fn other_agents_are_named_from_the_registry() {
        let named = |id, name, authors: &[&str]| {
            let (n, m, _) = branding(&registry_agent(id, name, authors));
            (n, m)
        };
        assert_eq!(named("x1", "Acme Coder", &["Acme LLC"]), ("Coder".into(), Some("Acme".into())));
        assert_eq!(named("x2", "Widget", &["Widget Labs <hi@widget.dev>"]), ("Widget".into(), Some("Widget Labs".into())));
        assert_eq!(named("x3", "zap ACP", &["Zap, Inc."]), ("zap".into(), None));
        assert_eq!(named("x4", "fast", &["enquiries@fast.ai"]), ("fast".into(), None));
        assert_eq!(named("x5", "Acme", &["Acme"]), ("Acme".into(), None));
        assert_eq!(named("x6", "Solo", &[]), ("Solo".into(), None));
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
