//! One running ACP agent (e.g. Claude Agent). Several tabs can use the same
//! agent at once; each gets its own session on this one process.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::process::Stdio;
use std::rc::{Rc, Weak};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::agents::{auth_methods_override, sign_in_method, sign_out_args, supported_name, AgentManager};
use crate::auth::{agent_title, Auth, AuthDeps};
use crate::chats::Chats;
use crate::config::{mods_dir, VERSION};
use crate::proc::Running;
use crate::rpc::{Incoming, RpcConn, METHOD_NOT_FOUND};

/// How the agent can reopen an earlier conversation.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reopen {
    Resume,
    Load,
}

pub struct AgentProcess {
    pub id: String,
    name: RefCell<String>,
    ready: Cell<bool>,
    conn: RefCell<Option<Rc<RpcConn>>>,
    reopen: Cell<Option<Reopen>>,
    /// Whether prompts can include images.
    images: Cell<bool>,
    /// Whether sessions take a system prompt (ACP `sessionCapabilities.systemPrompt`).
    system_prompt: Cell<bool>,
    auto_mode_meta: Cell<bool>,
    pub auth: Rc<Auth>,
    child: RefCell<Option<Running>>,
    /// Bumped for each process started, so a stale one's exit is ignored.
    generation: Cell<u64>,
    /// Session id → the tab whose chat it is.
    sessions: RefCell<HashMap<String, i64>>,
    quick_exits: Cell<u32>,
    stopped: Cell<bool>,
    agents: Rc<AgentManager>,
    chats: Weak<Chats>,
}

impl AgentProcess {
    pub fn new(id: &str, agents: Rc<AgentManager>, chats: Weak<Chats>, send: Rc<dyn Fn(Value)>) -> Rc<AgentProcess> {
        Rc::new_cyclic(|me: &Weak<AgentProcess>| {
            let (m1, m2, m3, m4, m5) = (me.clone(), me.clone(), me.clone(), me.clone(), me.clone());
            let agent_id = id.to_string();
            let auth = Auth::new(AuthDeps {
                send: Box::new(move |mut msg| {
                    msg["agentId"] = json!(agent_id);
                    send(msg);
                }),
                conn: Box::new(move || m1.upgrade()?.conn()),
                launch_spec: Box::new(move || {
                    let me = m2.upgrade()?;
                    me.agents.launch_spec(&me.id)
                }),
                restart_agent: Box::new(move || {
                    if let Some(me) = m3.upgrade() {
                        if let Some(chats) = me.chats.upgrade() {
                            chats.restart_when_idle(&me.id);
                        }
                    }
                }),
                sign_out: Box::new(move || {
                    let me = m4.upgrade()?;
                    let mut cli = me.agents.cli_command(&me.id)?;
                    cli.args.extend(sign_out_args(&me.id)?.iter().map(|a| a.to_string()));
                    Some(cli)
                }),
                restart_now: Box::new(move || {
                    let me = m5.upgrade();
                    Box::pin(async move {
                        if let Some(me) = me {
                            me.restart().await;
                        }
                    })
                }),
            });
            AgentProcess {
                id: id.to_string(),
                name: RefCell::new(agents.name_of(id)),
                ready: Cell::new(false),
                conn: RefCell::new(None),
                reopen: Cell::new(None),
                images: Cell::new(false),
                system_prompt: Cell::new(false),
                auto_mode_meta: Cell::new(false),
                auth,
                child: RefCell::new(None),
                generation: Cell::new(0),
                sessions: RefCell::default(),
                quick_exits: Cell::new(0),
                stopped: Cell::new(false),
                agents,
                chats,
            }
        })
    }

    pub fn name(&self) -> String {
        self.name.borrow().clone()
    }

    pub fn ready(&self) -> bool {
        self.ready.get()
    }

    pub fn conn(&self) -> Option<Rc<RpcConn>> {
        self.conn.borrow().clone()
    }

    pub fn reopen(&self) -> Option<Reopen> {
        self.reopen.get()
    }

    pub fn images(&self) -> bool {
        self.images.get()
    }

    /// Grok Build: reports no modes, but takes one as `_meta.autoMode` when a
    /// session starts or resumes, so Eyepatch offers the choice itself.
    pub fn auto_mode_meta(&self) -> bool {
        self.auto_mode_meta.get()
    }

    pub fn system_prompt(&self) -> bool {
        self.system_prompt.get()
    }

    pub fn add_session(&self, session_id: &str, tab_id: i64) {
        self.sessions.borrow_mut().insert(session_id.into(), tab_id);
    }

    pub fn remove_session(&self, session_id: &str) {
        self.sessions.borrow_mut().remove(session_id);
    }

    pub fn tab_of(&self, session_id: &str) -> Option<i64> {
        self.sessions.borrow().get(session_id).copied()
    }

    /// Start the process (in the background).
    pub fn spawn_start(self: &Rc<Self>) {
        let me = self.clone();
        tokio::task::spawn_local(async move {
            if let Err(e) = me.start().await {
                crate::error!("[{}] failed to start: {e}", me.id);
            }
        });
    }

    /// Stop the process and start a fresh one (new credentials or a newer copy).
    pub async fn restart(self: &Rc<Self>) {
        let old = self.child.borrow_mut().take(); // so its exit doesn't schedule another restart
        self.reset();
        if let Some(mut c) = old {
            c.kill();
        }
        self.agents.mark_stopped(&self.id); // a newer copy may be what starts now
        if let Err(e) = self.start().await {
            crate::error!("[{}] restart failed: {e}", self.id);
        }
    }

    /// Stop the process; resolves once it has exited.
    pub async fn stop(self: &Rc<Self>) {
        self.stopped.set(true);
        let old = self.child.borrow_mut().take();
        self.reset();
        self.agents.mark_stopped(&self.id);
        if let Some(mut c) = old {
            c.kill();
            let _ = tokio::time::timeout(Duration::from_secs(5), c.exited()).await;
        }
    }

    pub async fn start(self: &Rc<Self>) -> Result<(), String> {
        if self.agents.needs_node(&self.id) {
            let (tx, _rx) = mpsc::unbounded_channel();
            crate::node::find_or_install(tx).await.map_err(|e| format!("Node.js isn't available: {e}"))?;
        }
        if self.stopped.get() {
            return Ok(());
        }
        let spec = self.agents.launch_spec(&self.id).ok_or_else(|| format!("{} isn't installed", self.name()))?;
        self.agents.prune_old_versions(&self.id);
        crate::info!("[{}] starting: {} {}", self.id, crate::proc::name(std::path::Path::new(&spec.cmd)), spec.args.join(" "));
        self.agents.mark_running(&self.id);
        let started_at = Instant::now();
        let mut command = Command::new(&spec.cmd);
        command.args(&spec.args).current_dir(mods_dir()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // Claude Code defers MCP tools behind a ToolSearch step by default; our
        // browser tools are used in nearly every turn, so load them upfront.
        if std::env::var_os("ENABLE_TOOL_SEARCH").is_none() {
            command.env("ENABLE_TOOL_SEARCH", "false");
        }
        command.envs(&spec.env);
        let mut child = command.spawn().map_err(|e| format!("couldn't start {}: {e}", spec.cmd))?;
        let (stdin, stdout, stderr) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let running = Running::new(child);
        let exited = running.exited();
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        *self.child.borrow_mut() = Some(running);
        tokio::task::spawn_local(crate::log::log_stream(self.id.clone(), stderr));

        let weak = Rc::downgrade(self);
        tokio::task::spawn_local(async move {
            let code = exited.await;
            let Some(me) = weak.upgrade() else { return };
            let ours = me.generation.get() == generation && me.child.borrow().is_some();
            if !ours {
                return;
            }
            // Back off if it keeps dying right away (broken install, bad config).
            me.quick_exits.set(if started_at.elapsed() < Duration::from_secs(15) { me.quick_exits.get() + 1 } else { 0 });
            let delay = Duration::from_millis((2000u64 << me.quick_exits.get().min(5)).min(60_000));
            crate::error!("[{}] exited ({code}); restarting in {}s", me.id, delay.as_secs());
            me.child.borrow_mut().take();
            me.reset();
            tokio::time::sleep(delay).await;
            if me.child.borrow().is_none() && !me.stopped.get() {
                if let Err(e) = me.start().await {
                    crate::error!("[{}] restart failed: {e}", me.id);
                }
            }
        });

        let weak = Rc::downgrade(self);
        let conn = RpcConn::new(stdout, stdin, move |msg| {
            if let Some(me) = weak.upgrade() {
                me.on_message(msg);
            }
        });
        *self.conn.borrow_mut() = Some(conn.clone());

        let mut init = conn
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false,
                        // We can run "terminal" sign-in methods (output and input relayed to
                        // the side panel). The _meta flag is the older form some agents use.
                        "auth": { "terminal": true },
                        "_meta": { "terminal-auth": true },
                    },
                    "clientInfo": { "name": "eyepatch", "version": VERSION },
                }),
            )
            .await
            .map_err(|e| format!("initialize failed: {e}"))?;
        if !self.conn().is_some_and(|c| Rc::ptr_eq(&c, &conn)) {
            return Ok(()); // restarted meanwhile
        }
        // Ours (the subscription, "Gemini") rather than its own ("Antigravity"),
        // wherever it's named, sign-in included.
        if let Some(name) = supported_name(&self.id) {
            init["agentInfo"]["title"] = json!(name);
        }
        if let Some(name) = agent_title(&init) {
            *self.name.borrow_mut() = name;
        }
        if let Some(methods) = self.agents.cli_command(&self.id).and_then(|cli| auth_methods_override(&self.id, &cli)) {
            init["authMethods"] = methods;
        }
        init["authMethods"] = sign_in_method(&self.id, init["authMethods"].take());
        self.auth.on_initialized(&init);
        let caps = &init["agentCapabilities"];
        let truthy = |v: &Value| !v.is_null() && *v != false;
        self.reopen.set(if truthy(&caps["sessionCapabilities"]["resume"]) {
            Some(Reopen::Resume)
        } else if truthy(&caps["loadSession"]) {
            Some(Reopen::Load)
        } else {
            None
        });
        self.images.set(caps["promptCapabilities"]["image"] == true);
        self.auto_mode_meta.set(truthy(&caps["_meta"]["x.ai/capabilities"]));
        self.system_prompt.set(truthy(&caps["sessionCapabilities"]["systemPrompt"]));
        self.ready.set(true);
        crate::info!("[{}] ready: {} (protocol v{})", self.id, self.name(), init["protocolVersion"]);
        if let Some(chats) = self.chats.upgrade() {
            chats.on_agent_ready(self);
        }
        Ok(())
    }

    /// A request or notification from the agent.
    fn on_message(self: &Rc<Self>, msg: Incoming) {
        let chats = self.chats.upgrade();
        match msg {
            Incoming::Notification { method, params } => match method.as_str() {
                "session/update" => {
                    let session = params["sessionId"].as_str().unwrap_or_default();
                    if let (Some(chats), Some(tab)) = (chats, self.tab_of(session)) {
                        chats.on_update(tab, session, params["update"].clone());
                    }
                }
                "auth/status_update" => self.auth.on_status_update(&params),
                _ => {}
            },
            Incoming::Request { method, params, reply } => match method.as_str() {
                "session/request_permission" => {
                    let session = params["sessionId"].as_str().unwrap_or_default().to_string();
                    let (Some(chats), Some(tab)) = (chats, self.tab_of(&session)) else {
                        return reply.ok(json!({ "outcome": { "outcome": "cancelled" } }));
                    };
                    tokio::task::spawn_local(async move {
                        let cancelled = reply.cancelled();
                        let answer = chats.request_permission(tab, &session, params, cancelled).await;
                        reply.ok(answer);
                    });
                }
                _ => reply.err(METHOD_NOT_FOUND, &format!("Method not found: {method}")),
            },
        }
    }

    fn reset(self: &Rc<Self>) {
        if let Some(c) = self.conn.borrow_mut().take() {
            c.close();
        }
        self.ready.set(false);
        self.sessions.borrow_mut().clear();
        if let Some(chats) = self.chats.upgrade() {
            chats.on_agent_reset(self);
        }
    }
}
