//! Custom agents: coding agents you already have, listed in
//! ~/.eyepatch/agents.json in the same format as Zed's `agent_servers`
//! setting, so the snippets agents publish for Zed work here unchanged:
//!
//! ```json
//! { "agent_servers": { "Pi": { "type": "custom", "command": "pi-acp", "args": [], "env": {} } } }
//! ```
//!
//! Your own agent usually writes its entry (Settings gives you a prompt for
//! it), after testing it with `eyepatch-agent-bridge check-agent`, which runs
//! the same check as Agent Bridge: start it the way Eyepatch will and ask it
//! to `initialize` over ACP.
//!
//! Chrome starts Agent Bridge with a bare environment (on macOS, a PATH of
//! /usr/bin:/bin:/usr/sbin:/sbin and none of your exported variables), so
//! custom agents run with the environment of your login shell, captured once
//! (`login_env`), then their entry's `env`. That's how `pi-acp` from Homebrew,
//! a Node script from nvm and an API key exported in ~/.zshrc work as they do
//! in a terminal.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::OnceCell;

use crate::agents::LaunchSpec;
use crate::config::{home, mods_dir, user_home};

/// Prefix of a custom agent's id ("custom:pi"), which keeps it apart from the registry's ids.
pub const ID_PREFIX: &str = "custom:";

/// How long an agent has to answer `initialize`. A first start can be slow
/// (npx fetching a package, Windows scanning a new program).
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// How long your shell has to start and print its environment.
const SHELL_TIMEOUT: Duration = Duration::from_secs(10);

pub fn file() -> PathBuf {
    home().join("agents.json")
}

pub fn is_custom(id: &str) -> bool {
    id.starts_with(ID_PREFIX)
}

/// One entry of agents.json, as written there.
#[derive(Clone, Debug, PartialEq)]
pub struct CustomAgent {
    pub id: String,
    /// Its key in agent_servers: what Eyepatch calls it.
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// Why the entry can't be run (no command, say), shown as its check's failure.
    pub problem: Option<String>,
}

impl CustomAgent {
    /// What runs, with ~ expanded. The environment is added by `launch_spec`.
    fn raw_spec(&self) -> LaunchSpec {
        LaunchSpec { cmd: expand_tilde(&self.command), args: self.args.clone(), env: self.env.clone() }
    }
}

fn expand_tilde(s: &str) -> String {
    match s.strip_prefix("~/").or_else(|| s.strip_prefix("~\\")) {
        Some(rest) => user_home().join(rest).to_string_lossy().into_owned(),
        None if s == "~" => user_home().to_string_lossy().into_owned(),
        None => s.to_string(),
    }
}

/// An id from a name: lowercase letters and digits with dashes ("custom:claude-code").
fn slug(name: &str) -> String {
    let mut s = String::new();
    for c in name.trim().chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    let s = s.trim_end_matches('-').to_string();
    if s.is_empty() {
        "agent".into()
    } else {
        s
    }
}

/// The agents in agents.json's text. Entries for something other than a
/// command (Zed's registry and extension agents) are left out; an entry that
/// is for a command but can't be run says why in `problem`.
pub fn parse(text: &str) -> Result<Vec<CustomAgent>, String> {
    let value: Value = serde_json::from_str(text).map_err(describe_json_error)?;
    let Some(servers) = value.get("agent_servers") else {
        return if value.is_object() { Ok(vec![]) } else { Err("it isn't a JSON object".into()) };
    };
    let servers = servers.as_object().ok_or("agent_servers isn't an object")?;
    let mut agents: Vec<CustomAgent> = Vec::new();
    for (name, entry) in servers {
        let kind = entry.get("type").and_then(Value::as_str);
        if kind.is_some_and(|k| k != "custom") && entry.get("command").is_none() {
            continue; // Zed's "registry" or "extension" agents
        }
        let base = slug(name);
        let mut id = format!("{ID_PREFIX}{base}");
        let mut n = 2;
        while agents.iter().any(|a| a.id == id) {
            id = format!("{ID_PREFIX}{base}-{n}");
            n += 1;
        }
        let strings = |v: Option<&Value>| -> Result<Vec<String>, String> {
            match v {
                None | Some(Value::Null) => Ok(vec![]),
                Some(Value::Array(a)) => {
                    a.iter().map(|x| x.as_str().map(str::to_string).ok_or_else(|| "its args must be strings".to_string())).collect()
                }
                Some(_) => Err("its args must be a list".into()),
            }
        };
        let env = || -> Result<BTreeMap<String, String>, String> {
            match entry.get("env") {
                None | Some(Value::Null) => Ok(BTreeMap::new()),
                Some(Value::Object(m)) => m
                    .iter()
                    .map(|(k, v)| match v {
                        Value::String(s) => Ok((k.clone(), s.clone())),
                        Value::Number(_) | Value::Bool(_) => Ok((k.clone(), v.to_string())),
                        _ => Err(format!("its env value for {k} must be a string")),
                    })
                    .collect(),
                Some(_) => Err("its env must be an object".into()),
            }
        };
        let command = entry.get("command").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let (args, env) = (strings(entry.get("args")), env());
        let problem = if !entry.is_object() {
            Some("its entry isn't an object".to_string())
        } else if command.is_empty() {
            Some("it has no command".to_string())
        } else {
            args.as_ref().err().or(env.as_ref().err()).cloned()
        };
        agents.push(CustomAgent { id, name: name.clone(), command, args: args.unwrap_or_default(), env: env.unwrap_or_default(), problem });
    }
    Ok(agents)
}

/// "Line 4: expected `,` or `}`", for a file people (and their agents) edit by hand.
fn describe_json_error(e: serde_json::Error) -> String {
    let message = e.to_string();
    let message = message.split(" at line ").next().unwrap_or(&message).to_string();
    if e.line() == 0 {
        message
    } else {
        format!("Line {}: {message}", e.line())
    }
}

/// The agents in agents.json, or why it couldn't be read. No file: none, and no error.
pub fn read() -> (Vec<CustomAgent>, Option<String>) {
    match std::fs::read_to_string(file()) {
        Ok(text) if text.trim().is_empty() => (vec![], None),
        Ok(text) => match parse(&text) {
            Ok(agents) => (agents, None),
            Err(e) => (vec![], Some(e)),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (vec![], None),
        Err(e) => (vec![], Some(e.to_string())),
    }
}

/// Take an agent out of agents.json (Settings' Remove). The agent itself stays installed.
pub fn remove(name: &str) -> Result<(), String> {
    let path = file();
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut value: Value = serde_json::from_str(&text).map_err(describe_json_error)?;
    let removed = value.get_mut("agent_servers").and_then(Value::as_object_mut).and_then(|m| m.shift_remove(name));
    if removed.is_none() {
        return Ok(());
    }
    let out = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())? + "\n";
    crate::files::write_atomic(&path, out.as_bytes()).map_err(|e| e.to_string())
}

// ---------- your shell's environment ----------

static LOGIN_ENV: OnceCell<HashMap<String, String>> = OnceCell::const_new();

/// The environment custom agents run with: your login shell's, captured the
/// first time it's needed, or Agent Bridge's own if that fails (and on
/// Windows, where programs already get your PATH and variables).
pub async fn login_env() -> &'static HashMap<String, String> {
    LOGIN_ENV.get_or_init(capture_login_env).await
}

/// `login_env` if it was captured already, without waiting for it.
fn login_env_now() -> HashMap<String, String> {
    LOGIN_ENV.get().cloned().unwrap_or_else(own_env)
}

fn own_env() -> HashMap<String, String> {
    std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect()
}

/// `print-env`: this process's environment as JSON, for `capture_login_env`.
pub fn print_env() -> i32 {
    println!("{}", json!(own_env()));
    0
}

const MARK: &str = "__EYEPATCH_ENV__";

/// Ask your shell, as a terminal starts it (a login, interactive shell, so it
/// reads ~/.zprofile and ~/.zshrc, or bash's and fish's equivalents), to run
/// `eyepatch-agent-bridge print-env`. What the shell itself prints (banners,
/// prompts) is skipped by looking between markers. EYEPATCH_SHELL_ENV=0 skips
/// this (tests).
async fn capture_login_env() -> HashMap<String, String> {
    if cfg!(windows) || std::env::var("EYEPATCH_SHELL_ENV").is_ok_and(|v| v == "0") {
        return own_env();
    }
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".into()
        } else {
            "/bin/sh".into()
        }
    });
    let Ok(exe) = std::env::current_exe() else { return own_env() };
    let quoted = format!("'{}'", exe.to_string_lossy().replace('\'', r"'\''"));
    let script = format!("printf '%s' {MARK}; {quoted} print-env; printf '%s' {MARK}");
    let mut command = Command::new(&shell);
    command.args(["-l", "-i", "-c", &script]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let run = async {
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let mut out = String::new();
        child.stdout.take().ok_or("no stdout")?.read_to_string(&mut out).await.map_err(|e| e.to_string())?;
        let body = out.split(MARK).nth(1).ok_or("it printed nothing")?;
        serde_json::from_str::<HashMap<String, String>>(body.trim()).map_err(|e| e.to_string())
    };
    match tokio::time::timeout(SHELL_TIMEOUT, run).await {
        Ok(Ok(env)) if env.contains_key("PATH") => {
            crate::info!("[agents] using {shell}'s environment for custom agents");
            env
        }
        Ok(Ok(_)) => fallback(&shell, "it had no PATH"),
        Ok(Err(e)) => fallback(&shell, &e),
        Err(_) => fallback(&shell, &format!("it didn't finish within {}s", SHELL_TIMEOUT.as_secs())),
    }
}

fn fallback(shell: &str, why: &str) -> HashMap<String, String> {
    crate::warn!("[agents] couldn't read {shell}'s environment ({why}); custom agents get Agent Bridge's own");
    own_env()
}

/// How to start a custom agent: its command, with your shell's environment and then its own `env`.
pub fn launch_spec(agent: &CustomAgent) -> LaunchSpec {
    let mut spec = agent.raw_spec();
    let mut env: BTreeMap<String, String> = login_env_now().into_iter().collect();
    env.append(&mut spec.env);
    crate::git_shim::apply(&mut env);
    spec.env = env;
    spec
}

// ---------- checking that it starts ----------

/// Start an agent the way Eyepatch will and ask it to `initialize` over ACP.
/// Ok with the version it reports (if any), or why it didn't work, in a
/// sentence that fits "Couldn't start: …".
pub async fn check(agent: &CustomAgent) -> Result<Option<String>, String> {
    if let Some(problem) = &agent.problem {
        return Err(problem.clone());
    }
    login_env().await;
    let spec = launch_spec(agent);
    let dir = mods_dir();
    let mut command = Command::new(&spec.cmd);
    command.args(&spec.args).envs(&spec.env).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if dir.is_dir() {
        command.current_dir(&dir);
    }
    let mut child = command.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("command not found: {}", agent.command),
        std::io::ErrorKind::PermissionDenied => format!("{} isn't executable", agent.command),
        _ => format!("{}: {e}", agent.command),
    })?;
    let (mut stdin, stdout, stderr) =
        (child.stdin.take().ok_or("no stdin")?, child.stdout.take().ok_or("no stdout")?, child.stderr.take().ok_or("no stderr")?);
    // Its last line of output on stderr, to say why it quit.
    let last_err = tokio::task::spawn_local(async move {
        let mut last = String::new();
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() {
                last = line.trim().to_string();
            }
        }
        last
    });
    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
            "clientInfo": { "name": "eyepatch", "version": crate::config::VERSION },
        },
    });
    let answer = async {
        if stdin.write_all(format!("{init}\n").as_bytes()).await.is_err() {
            return None;
        }
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { continue };
            if msg["id"] == 1 {
                return Some(msg);
            }
        }
        None
    };
    let result = match tokio::time::timeout(CHECK_TIMEOUT, answer).await {
        Err(_) => Err(format!("it didn't answer initialize within {}s", CHECK_TIMEOUT.as_secs())),
        Ok(Some(msg)) if !msg["error"].is_null() => Err(match msg["error"]["code"].as_i64() {
            Some(-32601) => "it doesn't speak ACP".to_string(),
            _ => format!("initialize failed: {}", msg["error"]["message"].as_str().unwrap_or("unknown error")),
        }),
        Ok(Some(msg)) => Ok(msg["result"]["agentInfo"]["version"].as_str().filter(|v| !v.is_empty()).map(str::to_string)),
        Ok(None) => {
            let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
            let code = match status {
                Ok(Ok(s)) => s.code().map(|c| format!("exit {c}")).unwrap_or_else(|| "killed".into()),
                _ => "still running".into(),
            };
            let _ = child.start_kill();
            let last = tokio::time::timeout(Duration::from_secs(2), last_err).await.ok().and_then(Result::ok).unwrap_or_default();
            return Err(if last.is_empty() {
                format!("it quit before answering initialize ({code})")
            } else {
                format!("it quit before answering initialize ({code}): {last}")
            });
        }
    };
    let _ = child.start_kill();
    result
}

// ---------- check-agent ----------

/// `check-agent [<entry>]`: check an entry before it goes in agents.json, or,
/// without one, every agent already there. The entry is one agent's JSON
/// (`{"command": …, "args": […], "env": {…}}`), optionally under its name or
/// in a whole `{"agent_servers": …}`. Prints how each went; exits 1 if any didn't start.
pub async fn run_check_command(arg: Option<&str>) -> i32 {
    let agents = match arg {
        Some(text) => match parse_entry(text) {
            Ok(a) => a,
            Err(e) => {
                eprintln!("Couldn't read that entry: {e}");
                return 2;
            }
        },
        None => {
            let (agents, error) = read();
            if let Some(e) = error {
                eprintln!("Couldn't read {}: {e}", file().display());
                return 1;
            }
            if agents.is_empty() {
                println!("{} lists no custom agents.", file().display());
                return 0;
            }
            agents
        }
    };
    let mut failed = false;
    for agent in &agents {
        match check(agent).await {
            Ok(version) => println!("✓ {}: started as an ACP agent{}", agent.name, version.map(|v| format!(" (v{v})")).unwrap_or_default()),
            Err(e) => {
                failed = true;
                println!("✗ {}: couldn't start: {e}", agent.name);
            }
        }
    }
    if failed {
        println!("\nEyepatch runs agents with your login shell's environment. Use a full path if the command isn't found.");
    }
    i32::from(failed)
}

/// An entry given to `check-agent`: a whole file, `{"Name": {…}}` or just `{"command": …}`.
fn parse_entry(text: &str) -> Result<Vec<CustomAgent>, String> {
    let value: Value = serde_json::from_str(text).map_err(describe_json_error)?;
    let wrapped = if value.get("agent_servers").is_some() {
        value
    } else if value.get("command").is_some() {
        json!({ "agent_servers": { "Agent": value } })
    } else if value.as_object().is_some_and(|m| m.values().all(Value::is_object) && !m.is_empty()) {
        json!({ "agent_servers": value })
    } else {
        return Err("expected {\"command\": \"...\", \"args\": [], \"env\": {}}".into());
    };
    let agents = parse(&wrapped.to_string())?;
    if agents.is_empty() {
        return Err("it has no command".into());
    }
    Ok(agents)
}

/// For Settings: what was read for an agent (never its env's values, which are often keys).
pub fn describe(agent: &CustomAgent) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("command".into(), json!(agent.command));
    m.insert("args".into(), json!(agent.args));
    m.insert("envNames".into(), json!(agent.env.keys().collect::<Vec<_>>()));
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_are_read_in_zeds_format() {
        let agents = parse(
            r#"{ "agent_servers": {
                "Pi": { "type": "custom", "command": "pi-acp", "args": [], "env": {} },
                "Claude Code": { "command": "~/bin/claude-acp", "args": ["--acp"], "env": { "ANTHROPIC_API_KEY": "k", "DEBUG": 1 } },
                "Gemini": { "type": "registry" },
                "Broken": { "type": "custom" }
            } }"#,
        )
        .unwrap();
        let ids: Vec<_> = agents.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["custom:pi", "custom:claude-code", "custom:broken"]);
        assert_eq!(agents[1].args, ["--acp"]);
        assert_eq!(agents[1].env["DEBUG"], "1");
        assert!(agents[1].raw_spec().cmd.ends_with("/bin/claude-acp") && !agents[1].raw_spec().cmd.starts_with('~'));
        assert_eq!(agents[2].problem.as_deref(), Some("it has no command"));
        assert_eq!(describe(&agents[1])["envNames"], json!(["ANTHROPIC_API_KEY", "DEBUG"]));
    }

    #[test]
    fn names_that_slug_alike_get_their_own_ids() {
        let agents = parse(r#"{ "agent_servers": { "My Agent": { "command": "a" }, "my-agent": { "command": "b" } } }"#).unwrap();
        assert_eq!(agents.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["custom:my-agent", "custom:my-agent-2"]);
    }

    #[test]
    fn a_broken_file_says_where() {
        let e = parse("{\n  \"agent_servers\": {\n    \"Pi\": { \"command\": \"pi\" }\n    \"X\": {}\n  }\n}").unwrap_err();
        assert!(e.starts_with("Line 4: expected `,` or `}`"), "{e}");
        assert_eq!(parse("[]").unwrap_err(), "it isn't a JSON object");
        assert!(parse("{}").unwrap().is_empty());
    }

    #[test]
    fn check_agent_takes_an_entry_a_named_entry_or_a_file() {
        assert_eq!(parse_entry(r#"{"command": "pi-acp"}"#).unwrap()[0].command, "pi-acp");
        assert_eq!(parse_entry(r#"{"Pi": {"command": "pi-acp"}}"#).unwrap()[0].name, "Pi");
        assert_eq!(parse_entry(r#"{"agent_servers": {"Pi": {"command": "pi-acp"}}}"#).unwrap()[0].id, "custom:pi");
        assert!(parse_entry(r#""pi""#).is_err());
    }

    #[test]
    fn removing_an_agent_keeps_the_rest() {
        // Tests share one temporary home; only this one writes agents.json.
        std::fs::write(file(), r#"{"agent_servers": {"Pi": {"command": "pi"}, "Goose": {"command": "goose", "args": ["acp"]}}, "other": 1}"#)
            .unwrap();
        remove("Pi").unwrap();
        let (agents, error) = read();
        assert!(error.is_none());
        assert_eq!(agents.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["Goose"]);
        let v: Value = serde_json::from_str(&std::fs::read_to_string(file()).unwrap()).unwrap();
        assert_eq!(v["other"], 1);
    }

    #[cfg(unix)]
    #[test]
    fn the_check_starts_the_agent_and_says_why_it_failed() {
        crate::testing::LocalTest::run(async {
            std::env::set_var("EYEPATCH_SHELL_ENV", "0");
            let agent = |command: &str, args: &[&str]| CustomAgent {
                id: "custom:t".into(),
                name: "T".into(),
                command: command.into(),
                args: args.iter().map(|s| s.to_string()).collect(),
                env: BTreeMap::new(),
                problem: None,
            };
            let answers =
                r#"read line; echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"t","version":"1.2.3"}}}'; sleep 5"#;
            assert_eq!(check(&agent("sh", &["-c", answers])).await, Ok(Some("1.2.3".into())));
            assert_eq!(check(&agent("no-such-agent-here", &[])).await, Err("command not found: no-such-agent-here".into()));
            let quits = "echo 'unknown provider' >&2; exit 3";
            assert_eq!(check(&agent("sh", &["-c", quits])).await, Err("it quit before answering initialize (exit 3): unknown provider".into()));
            let not_acp = r#"read line; echo '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"no"}}'; sleep 5"#;
            assert_eq!(check(&agent("sh", &["-c", not_acp])).await, Err("it doesn't speak ACP".into()));
        });
    }
}
