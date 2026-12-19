//! Sign-in for whichever ACP agent is running, driven from the side panel.
//! Eyepatch doesn't manage credentials: the user's agent is expected to be
//! set up already. This only covers the case where the agent reports it's
//! signed out, using the agent's own sign-in methods.
//!
//! Everything agent-specific comes from the agent over ACP (except sign-in
//! methods for the few agents in `agents::auth_methods_override`, and signing
//! out first for those in `agents::sign_out_args`; agents that offer ACP's
//! `logout` and run the sign-in themselves are signed out with it first):
//! - `authMethods` from `initialize` lists how it can sign in. "terminal"
//!   methods are a command we run (its output and a line of input are relayed
//!   to the panel, e.g. to paste an OAuth code); other methods are handed to
//!   the agent with `authenticate`.
//! - `auth/status` and `auth/status_update` say whether it's signed in and as
//!   whom. Agents without these still work: we learn they need sign-in when a
//!   prompt fails with ACP's auth-required error.

use std::cell::RefCell;
use std::future::Future;
use std::pin::Pin;
use std::process::Stdio;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::agents::LaunchSpec;
use crate::config::mods_dir;
use crate::proc::Running;
use crate::rpc::RpcConn;

/// ACP's "authentication required" error code.
pub const AUTH_REQUIRED: i64 = -32000;

/// Remove terminal escape sequences, and treat a lone carriage return as a new line.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\x1b' if chars.peek() == Some(&']') => {
                // OSC: up to BEL or ESC \
                chars.next();
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.peek() == Some(&'\\') && chars.next().is_some()) {
                        break;
                    }
                }
            }
            '\x1b' if chars.peek() == Some(&'[') => {
                // CSI: parameters, intermediates, then a final byte.
                chars.next();
                while chars.peek().is_some_and(|c| c.is_ascii_digit() || *c == ';' || *c == '?') {
                    chars.next();
                }
                while chars.peek().is_some_and(|c| (' '..='/').contains(c)) {
                    chars.next();
                }
                if chars.peek().is_some_and(|c| ('@'..='~').contains(c)) {
                    chars.next();
                }
            }
            '\r' if chars.peek() != Some(&'\n') => out.push('\n'),
            c => out.push(c),
        }
    }
    out
}

fn terminal_meta(m: &Value) -> Option<&Value> {
    m["_meta"].get("terminal-auth").filter(|v| v.is_object())
}

pub fn is_terminal(m: &Value) -> bool {
    m["type"] == "terminal" || terminal_meta(m).is_some_and(|t| t["command"].is_string())
}

/// The last `n` characters of `s`.
fn tail(s: &str, n: usize) -> String {
    let count = s.chars().count();
    s.chars().skip(count.saturating_sub(n)).collect()
}

pub struct AuthDeps {
    pub send: Box<dyn Fn(Value)>,
    pub conn: Box<dyn Fn() -> Option<Rc<RpcConn>>>,
    pub launch_spec: Box<dyn Fn() -> Option<LaunchSpec>>,
    /// Restart the agent process so it picks up new credentials, once no chat is mid-reply.
    pub restart_agent: Box<dyn Fn()>,
    /// The command that signs the agent out, for those that need it
    /// (`agents::sign_out_args` on the agent's own command).
    pub sign_out: Box<dyn Fn() -> Option<LaunchSpec>>,
    /// Restart the agent process now, resolving once it has started.
    pub restart_now: Box<dyn Fn() -> Pin<Box<dyn Future<Output = ()>>>>,
}

struct SignIn {
    id: u64,
    method_id: String,
    name: String,
    output: String,
    child: Option<Running>,
    stdin: Option<mpsc::UnboundedSender<String>>,
    cancelled: bool,
    /// Signing out of the current account first; the method starts after.
    signing_out: bool,
}

#[derive(Default)]
struct State {
    agent_name: String,
    methods: Vec<Value>,
    caps: Value,
    state: String,
    accounts: Vec<Value>,
    sign_in: Option<SignIn>,
    sign_in_seq: u64,
    error: Option<String>,
    /// Finding out whether it's signed in: from each start until its first answer,
    /// and after "Check again" (a restart and a fresh status).
    checking: bool,
    /// Which start or "Check again" the current `checking` belongs to.
    check_seq: u64,
    /// Signed in; waiting to restart the agent until its replies in progress finish.
    restart_pending: bool,
}

pub struct Auth {
    deps: AuthDeps,
    st: RefCell<State>,
}

impl Auth {
    pub fn new(deps: AuthDeps) -> Rc<Auth> {
        Rc::new(Auth { deps, st: RefCell::new(State { agent_name: "agent".into(), state: "unknown".into(), ..Default::default() }) })
    }

    /// Call after each `initialize` (including after a restart).
    pub fn on_initialized(self: &Rc<Self>, init: &Value) {
        {
            let mut st = self.st.borrow_mut();
            st.restart_pending = false;
            st.agent_name = agent_title(init).unwrap_or_else(|| "agent".into());
            // Skip malformed entries (no id to sign in with, or no name to show).
            st.methods = init["authMethods"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter(|m| m["id"].as_str().is_some_and(|s| !s.is_empty()) && m["name"].as_str().is_some_and(|s| !s.is_empty()))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            st.caps = init["agentCapabilities"]["auth"].clone();
            st.state = "unknown".into();
            st.accounts.clear();
        }
        // Until the first answer, say it's still being checked: an agent's first
        // start can be slow (on Windows, new programs are scanned first), and
        // "unknown" alone reads the same as an agent that never says.
        self.checking_for(Duration::from_secs(60));
        let me = self.clone();
        tokio::task::spawn_local(async move {
            me.refresh().await;
            tokio::time::sleep(Duration::from_secs(10)).await;
            me.refresh_if_unknown();
        });
    }

    pub fn on_status_update(&self, params: &Value) {
        self.apply_status(params);
        self.send();
    }

    /// A prompt failed with auth-required: the agent needs signing in.
    pub fn mark_auth_required(&self) {
        self.st.borrow_mut().state = "unauthenticated".into();
        self.send();
    }

    /// A prompt went through, so the agent is signed in. Agents that don't report
    /// their status (e.g. Codex) only show as signed in once this happens.
    pub fn mark_working(&self) {
        if self.st.borrow().state != "unknown" {
            return;
        }
        self.st.borrow_mut().state = "authenticated".into();
        self.send();
    }

    fn has_status(&self) -> bool {
        let caps = &self.st.borrow().caps;
        !caps["status"].is_null() && caps["status"] != false
    }

    /// Claude's status check can time out while it starts; ask again later.
    pub fn refresh_if_unknown(self: &Rc<Self>) {
        if self.st.borrow().state == "unknown" && self.has_status() {
            let me = self.clone();
            tokio::task::spawn_local(async move { me.refresh().await });
        }
    }

    pub fn needs_sign_in(&self) -> bool {
        self.st.borrow().state == "unauthenticated"
    }

    pub async fn refresh(&self) {
        if let Some(conn) = (self.deps.conn)() {
            if self.has_status() {
                match conn.request("auth/status", json!({})).await {
                    Ok(r) => self.apply_status(&r),
                    Err(e) => crate::warn!("[auth] status failed: {e}"),
                }
            } else {
                self.probe(&conn).await;
            }
        }
        self.st.borrow_mut().checking = false;
        self.send();
    }

    /// "Check again": the caller restarts the agent, and its status comes in after.
    pub fn begin_check(self: &Rc<Self>) {
        self.checking_for(Duration::from_secs(30));
    }

    /// Show `checking` until the answer's in, or `limit` passes without one
    /// (requests to the agent don't time out).
    fn checking_for(self: &Rc<Self>, limit: Duration) {
        let seq = {
            let mut st = self.st.borrow_mut();
            st.checking = true;
            st.check_seq += 1;
            st.check_seq
        };
        self.send();
        let me = self.clone();
        tokio::task::spawn_local(async move {
            tokio::time::sleep(limit).await;
            let stale = {
                let st = me.st.borrow();
                !st.checking || st.check_seq != seq
            };
            if stale {
                return;
            }
            me.st.borrow_mut().checking = false;
            me.send();
        });
    }

    /// For agents that can't report whether they're signed in (e.g. Cursor,
    /// Codex): ask for a conversation. Signed-out agents refuse with ACP's
    /// auth-required error. The conversation itself is never used.
    async fn probe(&self, conn: &RpcConn) {
        match conn.request("session/new", json!({ "cwd": mods_dir(), "mcpServers": [] })).await {
            Ok(_) => self.apply_status(&json!({ "state": "authenticated" })),
            Err(e) if e.code == AUTH_REQUIRED => self.apply_status(&json!({ "state": "unauthenticated" })),
            // Still unknown: a prompt that fails for want of sign-in says so later.
            Err(e) => crate::warn!("[auth] sign-in check failed: {e}"),
        }
    }

    fn apply_status(&self, s: &Value) {
        let mut st = self.st.borrow_mut();
        st.state = s["state"].as_str().unwrap_or("unknown").to_string();
        st.accounts = s["accounts"].as_array().cloned().unwrap_or_default();
        if st.state == "authenticated" || st.state == "not_required" {
            st.error = None;
        }
    }

    pub fn view(&self) -> Value {
        let st = self.st.borrow();
        let field = |a: &Value, k: &str| a.get(k).cloned().unwrap_or(Value::Null);
        json!({
            "agent": st.agent_name,
            "state": st.state,
            "accounts": st.accounts.iter().map(|a| json!({
                "label": field(a, "label"),
                "name": field(a, "name"),
                "email": field(a, "email"),
                "organization": field(a, "organization"),
                "description": field(a, "description"),
                "active": field(a, "active"),
            })).collect::<Vec<_>>(),
            "methods": st.methods.iter().map(|m| json!({
                "id": m["id"],
                "name": m["name"],
                "description": field(m, "description"),
                "kind": if is_terminal(m) { "terminal" } else { "agent" },
            })).collect::<Vec<_>>(),
            "signIn": st.sign_in.as_ref().map(|s| json!({ "methodId": s.method_id, "name": s.name, "output": s.output, "signingOut": s.signing_out })),
            "error": st.error,
            "checking": st.checking,
            "restartPending": st.restart_pending,
        })
    }

    pub fn send(&self) {
        (self.deps.send)(json!({ "type": "auth", "auth": self.view() }));
    }

    pub async fn start(self: &Rc<Self>, method_id: &str) {
        let find = || self.st.borrow().methods.iter().find(|m| m["id"] == method_id).cloned();
        let Some(method) = find() else {
            return self.fail(&format!("unknown method {method_id}"));
        };
        if self.st.borrow().sign_in.is_some() {
            self.cancel();
        }
        self.st.borrow_mut().error = None;
        if self.st.borrow().state == "authenticated" && !self.sign_out_first(&method).await {
            return;
        }
        // The agent may have restarted, with methods of its own.
        let Some(method) = find() else {
            return self.fail(&format!("unknown method {method_id}"));
        };
        if is_terminal(&method) {
            self.run_terminal(&method);
        } else {
            self.run_agent(&method).await;
        }
    }

    /// Signing in again, for agents that would just keep the account they have
    /// (Codex's ChatGPT sign-in, Antigravity's Google one): sign out first. With
    /// its own command and a restart so it forgets that account
    /// (`agents::sign_out_args`), else with ACP's `logout` where the agent offers
    /// it and runs the sign-in itself. (A terminal sign-in, like Claude's `auth
    /// login`, always asks, so signing out would only risk leaving you signed
    /// out.) False if that failed or was cancelled.
    async fn sign_out_first(&self, method: &Value) -> bool {
        let logout = !is_terminal(method) && {
            let caps = &self.st.borrow().caps;
            !caps["logout"].is_null() && caps["logout"] != false
        };
        let command = (self.deps.sign_out)();
        let conn = if command.is_none() && logout { (self.deps.conn)() } else { None };
        if command.is_none() && conn.is_none() {
            return true;
        }
        let id = self.next_id();
        self.st.borrow_mut().sign_in = Some(SignIn {
            id,
            method_id: method["id"].as_str().unwrap_or_default().into(),
            name: method["name"].as_str().unwrap_or_default().into(),
            output: String::new(),
            child: None,
            stdin: None,
            cancelled: false,
            signing_out: true,
        });
        self.send();
        let name = self.st.borrow().agent_name.clone();
        let Some(spec) = command else {
            crate::info!("[auth] signing out first: logout");
            let conn = conn.expect("checked above");
            let result = tokio::time::timeout(Duration::from_secs(30), conn.request("logout", json!({}))).await;
            if self.current_sign_in() != Some(id) {
                return false; // cancelled
            }
            self.st.borrow_mut().sign_in = None;
            let failure = match result {
                Ok(Ok(_)) => return true,
                Ok(Err(e)) => e.message,
                Err(_) => "it didn't finish".into(),
            };
            self.fail(&format!("couldn't sign out of {name} first ({failure})"));
            return false;
        };
        crate::info!("[auth] signing out first: {} {}", proc_name(&spec.cmd), spec.args.join(" "));
        let run = Command::new(&spec.cmd).args(&spec.args).current_dir(mods_dir()).envs(&spec.env).stdin(Stdio::null()).kill_on_drop(true).output();
        let result = tokio::time::timeout(Duration::from_secs(30), run).await;
        if self.current_sign_in() != Some(id) {
            return false; // cancelled
        }
        let failure = match result {
            Ok(Ok(out)) if out.status.success() => None,
            Ok(Ok(out)) => {
                let printed = String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr);
                let last = crate::proc::last_lines(&printed, 3);
                Some(format!("exit {}{}", crate::proc::code(&out.status), if last.is_empty() { String::new() } else { format!(": {last}") }))
            }
            Ok(Err(e)) => Some(e.to_string()),
            Err(_) => Some("it didn't finish".into()),
        };
        if let Some(f) = failure {
            self.st.borrow_mut().sign_in = None;
            self.fail(&format!("couldn't sign out of {name} first ({f})"));
            return false;
        }
        (self.deps.restart_now)().await;
        if self.current_sign_in() != Some(id) {
            return false;
        }
        self.st.borrow_mut().sign_in = None;
        true
    }

    fn next_id(&self) -> u64 {
        let mut st = self.st.borrow_mut();
        st.sign_in_seq += 1;
        st.sign_in_seq
    }

    fn current_sign_in(&self) -> Option<u64> {
        self.st.borrow().sign_in.as_ref().map(|s| s.id)
    }

    /// Run a "terminal" method's command, relaying its output to the panel.
    fn run_terminal(self: &Rc<Self>, method: &Value) {
        let meta = terminal_meta(method).cloned().unwrap_or(Value::Null);
        let Some(spec) = (self.deps.launch_spec)() else {
            return self.fail("No agent is selected");
        };
        let strings = |v: &Value| -> Vec<String> {
            v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
        };
        let (cmd, args) = match meta["command"].as_str() {
            Some(c) => (c.to_string(), strings(&meta["args"])),
            None => (spec.cmd.clone(), spec.args.iter().cloned().chain(strings(&method["args"])).collect()),
        };
        let method_id = method["id"].as_str().unwrap_or_default().to_string();
        let shown: Vec<&str> = args.iter().rev().take(4).rev().map(String::as_str).collect();
        crate::info!("[auth] {method_id}: {} {}", proc_name(&cmd), shown.join(" "));
        let mut command = Command::new(&cmd);
        command.args(&args).current_dir(mods_dir()).envs(&spec.env).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        for env in [&method["env"], &meta["env"]] {
            if let Some(o) = env.as_object() {
                for (k, v) in o {
                    if let Some(v) = v.as_str() {
                        command.env(k, v);
                    }
                }
            }
        }
        let mut child = match command.spawn() {
            Ok(c) => c,
            Err(e) => return self.fail(&format!("couldn't start: {e}")),
        };
        let id = self.next_id();
        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        if let Some(mut stdin) = child.stdin.take() {
            tokio::task::spawn_local(async move {
                while let Some(text) = stdin_rx.recv().await {
                    if stdin.write_all(text.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                        break;
                    }
                }
            });
        }
        let streams: Vec<Box<dyn tokio::io::AsyncRead + Unpin>> = [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin>),
            child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin>),
        ]
        .into_iter()
        .flatten()
        .collect();
        let running = Running::new(child);
        let exited = running.exited();
        self.st.borrow_mut().sign_in = Some(SignIn {
            id,
            method_id: method_id.clone(),
            name: method["name"].as_str().unwrap_or_default().to_string(),
            output: String::new(),
            child: Some(running),
            stdin: Some(stdin_tx),
            cancelled: false,
            signing_out: false,
        });
        let mut relays = Vec::new();
        for mut stream in streams {
            let me = self.clone();
            relays.push(tokio::task::spawn_local(async move {
                let mut buf = vec![0u8; 8192];
                let mut pending = Vec::new();
                while let Ok(n) = stream.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    pending.extend_from_slice(&buf[..n]);
                    // Keep an incomplete UTF-8 sequence for the next read.
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => pending.len(),
                    };
                    let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
                    pending.drain(..valid);
                    let is_current = {
                        let mut st = me.st.borrow_mut();
                        match st.sign_in.as_mut().filter(|s| s.id == id) {
                            Some(s) => {
                                s.output = tail(&(s.output.clone() + &strip_ansi(&text)), 6000);
                                true
                            }
                            None => false,
                        }
                    };
                    if is_current {
                        me.send();
                    }
                }
            }));
        }
        let me = self.clone();
        tokio::task::spawn_local(async move {
            let code = exited.await;
            for r in relays {
                let _ = r.await;
            }
            let run = {
                let mut st = me.st.borrow_mut();
                if st.sign_in.as_ref().map(|s| s.id) != Some(id) {
                    return;
                }
                st.sign_in.take().unwrap()
            };
            if run.cancelled {
                return me.send();
            }
            if code == "0" {
                crate::info!("[auth] {method_id} finished; restarting agent");
                me.st.borrow_mut().restart_pending = true;
                me.send();
                (me.deps.restart_agent)();
            } else {
                let last = crate::proc::last_lines(&run.output, 3);
                me.fail(&format!("it didn't finish (exit {code}).{}", if last.is_empty() { String::new() } else { format!(" {last}") }));
            }
        });
        self.send();
    }

    /// Other methods: the agent runs the sign-in itself.
    async fn run_agent(&self, method: &Value) {
        let Some(conn) = (self.deps.conn)() else {
            return self.fail("The agent isn't running");
        };
        let id = self.next_id();
        self.st.borrow_mut().sign_in = Some(SignIn {
            id,
            method_id: method["id"].as_str().unwrap_or_default().into(),
            name: method["name"].as_str().unwrap_or_default().into(),
            output: String::new(),
            child: None,
            stdin: None,
            cancelled: false,
            signing_out: false,
        });
        self.send();
        let result = conn.request("authenticate", json!({ "methodId": method["id"] })).await;
        if self.current_sign_in() != Some(id) {
            return; // cancelled
        }
        self.st.borrow_mut().sign_in = None;
        match result {
            Ok(_) => {
                self.refresh().await;
                // It said yes, but it still refuses to work.
                if self.needs_sign_in() {
                    let name = self.st.borrow().agent_name.clone();
                    self.fail(&format!("{name} still isn't signed in."));
                }
            }
            Err(e) => self.fail(&e.message),
        }
    }

    /// A line of input for a running terminal sign-in (e.g. a pasted code).
    pub fn input(&self, text: &str) {
        {
            let mut st = self.st.borrow_mut();
            let Some(s) = st.sign_in.as_mut() else { return };
            if s.child.as_ref().is_none_or(|c| c.has_exited()) {
                return;
            }
            if let Some(tx) = &s.stdin {
                let _ = tx.send(format!("{text}\n"));
            }
            s.output.push('\n');
        }
        self.send();
    }

    pub fn cancel(&self) {
        let run = self.st.borrow_mut().sign_in.take();
        let Some(mut run) = run else { return };
        run.cancelled = true;
        if let Some(c) = run.child.as_mut() {
            c.kill();
        }
        self.send();
    }

    fn fail(&self, message: &str) {
        crate::warn!("[auth] {message}");
        self.st.borrow_mut().error = Some(message.into());
        self.send();
    }
}

fn proc_name(cmd: &str) -> String {
    crate::proc::name(std::path::Path::new(cmd))
}

/// The agent's display name from its `initialize` answer.
pub fn agent_title(init: &Value) -> Option<String> {
    let info = &init["agentInfo"];
    info["title"].as_str().or(info["name"].as_str()).map(str::to_string)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::testing::LocalTest;
    use std::cell::Cell;

    struct Fixture {
        auth: Rc<Auth>,
        sent: Rc<RefCell<Vec<Value>>>,
        restarts: Rc<Cell<u32>>,
        restarted_now: Rc<Cell<u32>>,
        init: Value,
    }

    /// An Auth for an agent with no running connection and one terminal sign-in method.
    fn manager(script: &str) -> Fixture {
        manager_signing_out(script, None)
    }

    /// The same, for an agent that signs out with `sh <sign_out>` first.
    fn manager_signing_out(script: &str, sign_out: Option<&'static [&'static str]>) -> Fixture {
        let sign_out =
            sign_out.map(|args| LaunchSpec { cmd: "sh".into(), args: args.iter().map(|a| a.to_string()).collect(), env: Default::default() });
        let sent = Rc::new(RefCell::new(Vec::new()));
        let restarts = Rc::new(Cell::new(0));
        let restarted_now = Rc::new(Cell::new(0));
        let (s, r, rn) = (sent.clone(), restarts.clone(), restarted_now.clone());
        let script = script.to_string();
        let auth = Auth::new(AuthDeps {
            send: Box::new(move |msg| s.borrow_mut().push(msg["auth"].clone())),
            conn: Box::new(|| None),
            launch_spec: Box::new(move || Some(LaunchSpec { cmd: "sh".into(), args: vec!["-c".into(), script.clone()], env: Default::default() })),
            restart_agent: Box::new(move || r.set(r.get() + 1)),
            sign_out: Box::new(move || sign_out.clone()),
            restart_now: Box::new(move || {
                rn.set(rn.get() + 1);
                Box::pin(async {})
            }),
        });
        let init = json!({ "protocolVersion": 1, "authMethods": [{ "id": "login", "name": "Log in", "type": "terminal" }], "agentInfo": { "name": "fake", "title": "Fake" } });
        auth.on_initialized(&init);
        Fixture { auth, sent, restarts, restarted_now, init }
    }

    impl Fixture {
        fn last(&self) -> Value {
            self.sent.borrow().last().cloned().unwrap_or(Value::Null)
        }
    }

    async fn until(ok: impl Fn() -> bool) {
        for _ in 0..200 {
            if ok() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(ok());
    }

    #[test]
    fn a_finished_terminal_sign_in_asks_for_a_restart_and_waits_for_it() {
        LocalTest::run(async {
            crate::mods::ensure_mods_dir().unwrap(); // sign-in commands run there
            let m = manager("echo signed in");
            m.auth.start("login").await;
            until(|| m.restarts.get() == 1).await;
            // Not restarted yet (chats mid-reply): the row says so.
            assert_eq!(m.last()["restartPending"], true);
            assert_eq!(m.last()["signIn"], Value::Null);
            // The restart happened: a fresh initialize clears it.
            m.auth.on_initialized(&m.init);
            until(|| m.last()["restartPending"] == false).await;
        });
    }

    #[test]
    fn a_failed_terminal_sign_in_doesnt_restart_the_agent() {
        LocalTest::run(async {
            crate::mods::ensure_mods_dir().unwrap();
            let m = manager("echo nope; exit 3");
            m.auth.start("login").await;
            until(|| m.last()["error"].is_string()).await;
            assert_eq!(m.restarts.get(), 0);
            let error = m.last()["error"].as_str().unwrap().to_string();
            assert!(error.contains("exit 3") && error.contains("nope"), "{error}");
        });
    }

    #[test]
    fn signing_in_again_signs_out_and_restarts_first_for_agents_that_need_it() {
        LocalTest::run(async {
            crate::mods::ensure_mods_dir().unwrap();
            // Signed in: sign out, restart, then the method runs.
            let m = manager_signing_out("echo signed in", Some(&["-c", "exit 0"]));
            m.auth.apply_status(&json!({ "state": "authenticated" }));
            m.auth.start("login").await;
            assert_eq!(m.restarted_now.get(), 1);
            assert!(m.sent.borrow().iter().any(|a| a["signIn"]["signingOut"] == true));
            until(|| m.restarts.get() == 1).await; // the method ran and finished
                                                   // Signed out already: straight to the method.
            let m = manager_signing_out("echo signed in", Some(&["-c", "exit 0"]));
            m.auth.apply_status(&json!({ "state": "unauthenticated" }));
            m.auth.start("login").await;
            assert_eq!(m.restarted_now.get(), 0);
            // Signing out failed: say so, and don't start the method.
            let m = manager_signing_out("echo signed in", Some(&["-c", "echo locked; exit 4"]));
            m.auth.apply_status(&json!({ "state": "authenticated" }));
            m.auth.start("login").await;
            assert_eq!(m.restarted_now.get(), 0);
            let error = m.last()["error"].as_str().unwrap_or_default().to_string();
            assert!(error.contains("sign out") && error.contains("exit 4") && error.contains("locked"), "{error}");
            assert_eq!(m.last()["signIn"], Value::Null);
        });
    }

    /// An Auth connected to a fake agent that offers ACP's `logout` and answers
    /// `logout` (or fails it, with `logout_error`) and `authenticate`. Returns the
    /// methods it was asked for, in order.
    type Shared<T> = Rc<RefCell<Vec<T>>>;

    fn manager_with_logout(logout_error: Option<&'static str>) -> (Rc<Auth>, Shared<String>, Shared<Value>) {
        use crate::rpc::{Incoming, RpcConn};
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let ((our_read, our_write), (their_read, their_write)) = (tokio::io::split(ours), tokio::io::split(theirs));
        let asked = Rc::new(RefCell::new(Vec::new()));
        let a = asked.clone();
        let agent = RpcConn::new(their_read, their_write, move |msg| {
            if let Incoming::Request { method, reply, .. } = msg {
                if method != "session/new" {
                    a.borrow_mut().push(method.clone()); // not the sign-in checks
                }
                match (method.as_str(), logout_error) {
                    ("logout", Some(e)) => reply.err(-32603, e),
                    _ => reply.ok(json!({})),
                }
            }
        });
        let conn = RpcConn::new(our_read, our_write, |_| {});
        let sent = Rc::new(RefCell::new(Vec::new()));
        let s = sent.clone();
        let auth = Auth::new(AuthDeps {
            send: Box::new(move |msg| s.borrow_mut().push(msg["auth"].clone())),
            conn: Box::new(move || {
                let _keep = &agent;
                Some(conn.clone())
            }),
            launch_spec: Box::new(|| None),
            restart_agent: Box::new(|| {}),
            sign_out: Box::new(|| None),
            restart_now: Box::new(|| Box::pin(async {})),
        });
        auth.on_initialized(&json!({
            "protocolVersion": 1,
            "authMethods": [{ "id": "chat-gpt", "name": "ChatGPT" }],
            "agentCapabilities": { "auth": { "logout": {} } },
            "agentInfo": { "name": "fake", "title": "Fake" },
        }));
        (auth, asked, sent)
    }

    #[test]
    fn signing_in_again_logs_out_over_acp_for_agents_that_offer_it() {
        LocalTest::run(async {
            // Signed in: logout, then authenticate, with no restart.
            let (auth, asked, sent) = manager_with_logout(None);
            auth.apply_status(&json!({ "state": "authenticated" }));
            auth.start("chat-gpt").await;
            assert_eq!(*asked.borrow(), ["logout", "authenticate"]);
            assert!(sent.borrow().iter().any(|a| a["signIn"]["signingOut"] == true));
            // Signed out already: straight to authenticate.
            let (auth, asked, _) = manager_with_logout(None);
            auth.apply_status(&json!({ "state": "unauthenticated" }));
            auth.start("chat-gpt").await;
            assert_eq!(*asked.borrow(), ["authenticate"]);
            // Logout failed: say so, and don't authenticate.
            let (auth, asked, sent) = manager_with_logout(Some("locked"));
            auth.apply_status(&json!({ "state": "authenticated" }));
            auth.start("chat-gpt").await;
            assert_eq!(*asked.borrow(), ["logout"]);
            let last = sent.borrow().last().cloned().unwrap();
            let error = last["error"].as_str().unwrap_or_default();
            assert!(error.contains("sign out of Fake") && error.contains("locked"), "{error}");
            assert_eq!(last["signIn"], Value::Null);
        });
    }

    #[test]
    fn a_terminal_sign_in_again_doesnt_log_out_first() {
        LocalTest::run(async {
            crate::mods::ensure_mods_dir().unwrap();
            let m = manager("echo signed in");
            let mut init = m.init.clone();
            init["agentCapabilities"] = json!({ "auth": { "logout": {} } });
            m.auth.on_initialized(&init);
            m.auth.apply_status(&json!({ "state": "authenticated" }));
            m.auth.start("login").await;
            assert!(!m.sent.borrow().iter().any(|a| a["signIn"]["signingOut"] == true));
            until(|| m.restarts.get() == 1).await; // the login command ran
        });
    }

    #[test]
    fn check_again_shows_checking_until_the_agents_status_comes_back() {
        LocalTest::run(async {
            let m = manager("true");
            m.auth.begin_check();
            assert_eq!(m.last()["checking"], true);
            m.auth.refresh().await; // what happens after the restart
            assert_eq!(m.last()["checking"], false);
        });
    }

    #[test]
    fn a_start_shows_checking_until_the_first_answer() {
        LocalTest::run(async {
            let m = manager("true");
            assert_eq!(m.last()["checking"], true);
            assert_eq!(m.last()["state"], "unknown");
            until(|| m.last()["checking"] == false).await;
        });
    }

    #[test]
    fn strips_terminal_escapes() {
        assert_eq!(strip_ansi("\x1b[1;32mok\x1b[0m\r50%\r\n\x1b]8;;http://x\x07link\x1b]8;;\x1b\\"), "ok\n50%\r\nlink");
    }
}
