//! One chat per browser tab. Each chat has its own agent (tabs can use
//! different agents) and its own ACP session; tabs using the same agent share
//! one agent process. Chats are saved in ~/.eyepatch/sessions, which every
//! browser and profile shares, so they can be restored later.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde_json::{json, Value};
use tokio::sync::{oneshot, OnceCell};

use crate::agent_process::{AgentProcess, Reopen};
use crate::agents::{AgentManager, SelectKind};
use crate::auth::AUTH_REQUIRED;
use crate::config::{home, mods_dir};
use crate::extension::{CallResult, Extension};
use crate::files::write_atomic;
use crate::matching::mod_applies;
use crate::modfile::is_mod_file;
use crate::mods::{agent_guide, load_mods};
use crate::rpc::{RpcConn, RpcError};
use crate::tools::{BrowserCall, ToolRoute, ToolServer};

fn sessions_dir() -> PathBuf {
    home().join("sessions")
}
const MAX_EVENTS: usize = 2000;
/// The mode a chat starts in until the user picks one: the first of these the
/// agent offers. Auto reviews risky actions itself, and is Claude Code's and
/// Antigravity's own default; Antigravity offers it only where its sandbox
/// works. Otherwise accept edits (Claude's id, then Antigravity's): mods live in
/// their own folder and apply live, so don't ask about every edit. Codex offers
/// none of these and starts in its own "Auto review".
const DEFAULT_MODES: &[&str] = &["auto", "acceptEdits", "accept-edits"];
/// How long after an agent edits a mod its tab counts as the one that changed it.
const EDIT_ATTRIBUTION: Duration = Duration::from_secs(120);

/// Eyepatch tools that run without asking: they only read, reload the agent's
/// own tab, or show the user something to answer.
const UNPROMPTED_TOOLS: &[&str] = &[
    "eyepatch_help",
    "get_tab",
    "get_page_content",
    "query_selector_all",
    "screenshot",
    "get_console_logs",
    "reload_tab",
    "ask_user",
    "draft_feedback",
];
/// The other Eyepatch tools, which ask only in ASK_MODES. Elsewhere a prompt
/// would protect little: the agent can save a mod that runs the same code. They
/// go together, since run_js can open another page too.
const PROMPTED_TOOLS: &[&str] = &["run_js", "navigate"];

/// The modes to pick for being asked first: Claude's Manual, Antigravity's
/// Default and Grok's Ask share an id; the other is Codex's Read-only.
const ASK_MODES: &[&str] = &["default", "read-only"];

/// Whether an agent asks because its own safety review keeps blocking what it
/// tries: Claude's Auto, after 3 blocks in a row or 20 in all. Allowing any
/// call, even one that only reads, turns the review back on, so a yes has to
/// come from the user. (Codex's and Grok's reviews refuse and never ask;
/// Antigravity asks about MCP tools whatever they do.)
///
/// Where that review can't run, as behind some gateways, Claude asks about
/// every call instead, offering No first and nothing lasting. That's no verdict
/// on the call. As of its adapter's 0.119.2, only the options tell the two apart.
fn blocked_by_review(agent_id: Option<&str>, mode: Option<&str>, options: &Value) -> bool {
    let kinds: Vec<_> = options.as_array().into_iter().flatten().map(|o| o["kind"].as_str().unwrap_or_default()).collect();
    let cannot_check = kinds.first().is_some_and(|k| k.starts_with("reject")) && !kinds.contains(&"allow_always");
    agent_id == Some("claude-acp") && mode == Some("auto") && !cannot_check
}

/// Whether to allow an Eyepatch tool without asking the user.
fn allows_unasked(mode: Option<&str>, tool: &str, allowed_for_chat: bool) -> bool {
    // With no mode to go by, ask.
    let asks = mode.is_none_or(|m| ASK_MODES.contains(&m));
    !asks || UNPROMPTED_TOOLS.contains(&tool) || allowed_for_chat
}

/// Our answer to a permission request that allows the tool for the rest of the chat.
const ALLOW_FOR_CHAT: &str = "eyepatch-allow-for-chat";

/// The modes we offer for Grok, in ACP's shape (see AgentProcess::auto_mode_meta).
/// The descriptions are Claude's. In auto, Grok blocks what its review doesn't
/// allow; as of 1.0.119 it never asks us instead.
fn grok_modes(current: &str) -> Value {
    json!({
        "currentModeId": current,
        "availableModes": [
            { "id": "default", "name": "Ask", "description": "Always ask before making changes" },
            { "id": "auto", "name": "Auto", "description": "Grok handles permission decisions" },
        ],
    })
}

/// The Eyepatch tool a call is for, from how agents title it:
/// "mcp__eyepatch__get_tab" (Claude), "eyepatch.get_tab", …
fn browser_tool(call: &Value) -> Option<&'static str> {
    static RE: OnceLock<Regex> = OnceLock::new();
    // A shell command can mention our tools in its title without being one.
    if !call["rawInput"]["command"].is_null() || !call["rawInput"]["cmd"].is_null() {
        return None;
    }
    let re = RE.get_or_init(|| Regex::new(r"(?i)eyepatch[^a-z0-9]{1,3}([a-z_]+)($|[^a-z0-9_])").unwrap());
    let title = call["title"].as_str()?;
    let name = re.captures(title)?.get(1)?.as_str().to_ascii_lowercase();
    UNPROMPTED_TOOLS.iter().chain(PROMPTED_TOOLS).find(|t| **t == name).copied()
}

/// Some agents run MCP tools through one generic tool. Antigravity's is titled
/// "MCP Tool run_js", with { ServerName, ToolName, Arguments } as its input;
/// Grok's "use_tool", with { tool_name: "eyepatch__run_js", tool_input }. Give
/// calls to our server the title and input other agents report.
fn unwrap_mcp_call(call: &mut Value) {
    let raw = &call["rawInput"];
    // The generic tool is named outside the input, which the model writes.
    let (tool, input) = if call["name"] == "call_mcp_tool" && raw["ServerName"] == "eyepatch" {
        (raw["ToolName"].as_str(), &raw["Arguments"])
    } else if call["_meta"]["x.ai/tool"]["name"] == "use_tool" {
        (raw["tool_name"].as_str().and_then(|t| t.strip_prefix("eyepatch__")), &raw["tool_input"])
    } else {
        return;
    };
    let Some(tool) = tool else { return };
    let title = format!("eyepatch.{tool}");
    let input = input.clone();
    call["title"] = json!(title);
    call["rawInput"] = input;
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn iso(ms: u64) -> String {
    humantime::format_rfc3339_millis(UNIX_EPOCH + Duration::from_millis(ms)).to_string()
}

fn parse_iso(s: &str) -> Option<u64> {
    humantime::parse_rfc3339_weak(s).ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

/// Why something failed, with the agent's error code when it gave one.
#[derive(Clone, Debug)]
pub struct Failure {
    pub code: Option<i64>,
    pub message: String,
}

impl From<RpcError> for Failure {
    fn from(e: RpcError) -> Failure {
        Failure { code: Some(e.code), message: e.message }
    }
}

impl From<&str> for Failure {
    fn from(s: &str) -> Failure {
        Failure { code: None, message: s.into() }
    }
}

type SessionStart = Rc<OnceCell<Result<String, Failure>>>;

struct Chat {
    tab_id: i64,
    agent_id: Option<String>,
    session_id: Option<String>,
    session_starting: Option<SessionStart>,
    busy: bool,
    config_options: Vec<Value>,
    /// The agent's modes, for agents that report them only the older way (not as a config option).
    modes: Option<Value>,
    /// This conversation's route to the browser tools.
    browser_tools: Option<ToolRoute>,
    /// Shown in the tab's chat, replayed when its side panel opens.
    events: Vec<Value>,
    /// Eyepatch tools the user allowed for the rest of this chat.
    allowed_tools: HashSet<&'static str>,
    /// Mods this chat's agent edited, and when (for deciding which tabs to reload).
    edits: HashMap<String, Instant>,
    created_at: u64,
    url: Option<String>,
    /// Bumped when the tab starts a new conversation, so a turn from the old one ends quietly.
    conversation: u64,
    /// How many events were last saved, so an unchanged chat isn't saved again.
    saved: usize,
    /// A saved chat to reopen when this chat's session starts: (session id, agent id).
    reopen: Option<(String, Option<String>)>,
    /// The saved chat this one was restored from; replaced if it continues under a new session.
    restored_from: Option<String>,
    /// The session is new and its agent takes no system prompt, so the guide goes
    /// at the start of the first message instead.
    guide_pending: bool,
}

type ChatRef = Rc<RefCell<Chat>>;

struct PendingPermission {
    tab_id: i64,
    /// The Eyepatch tool it's for, if it's one of ours.
    tool: Option<&'static str>,
    options: Value,
    tx: oneshot::Sender<Option<String>>,
}

/// Questions the agent asked with ask_user, waiting for the user's answers.
struct PendingQuestion {
    tab_id: i64,
    tx: oneshot::Sender<Option<Value>>,
}

/// The answers to ask_user for the agent, one line per question. `answers`
/// holds { selected: [label…], other: text } per question; None means skipped.
fn answer_text(questions: &Value, answers: Option<&Value>) -> String {
    let Some(answers) = answers.and_then(Value::as_array) else {
        return "The user skipped the question without answering.".into();
    };
    let qs = questions.as_array().cloned().unwrap_or_default();
    qs.iter()
        .zip(answers.iter().chain(std::iter::repeat(&Value::Null)))
        .map(|(q, a)| {
            let mut parts: Vec<String> = a["selected"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
            if let Some(other) = a["other"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
                parts.push(format!("their own answer: \"{other}\""));
            }
            let answer = if parts.is_empty() { "(skipped)".to_string() } else { parts.join(", ") };
            format!("{} → {answer}", q["question"].as_str().unwrap_or(""))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn attr(s: &str) -> String {
    s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;")
}

/// Session params plus the agent guide as the system prompt, for agents that take one.
/// For Grok, plus the mode.
fn session_params(agent: &AgentProcess, mode: &str, mut params: Value) -> Value {
    if agent.auto_mode_meta() {
        params["_meta"] = json!({ "autoMode": mode == "auto" });
    }
    if agent.system_prompt() {
        params["systemPrompt"] = json!({ "mode": "append", "content": [{ "type": "text", "text": agent_guide(agent.images()) }] });
    }
    params
}

/// The `<active-tab>` tag: the tab's URL and title, and, when the extension
/// could read them, the width the user sees it at and the widths where its
/// stylesheets change layout.
fn active_tab_tag(url: &str, page: &Value) -> String {
    let mut tag = format!(r#"<active-tab url="{}" title="{}""#, attr(url), attr(page["title"].as_str().unwrap_or("")));
    if let Some(w) = page["viewportWidth"].as_u64() {
        tag += &format!(r#" viewport-width="{w}""#);
    }
    if let Some(widths) = page["breakpoints"].as_array().filter(|b| !b.is_empty()) {
        let widths: Vec<String> = widths.iter().filter_map(Value::as_u64).map(|w| w.to_string()).collect();
        tag += &format!(r#" layout-breakpoints="{}""#, widths.join(" "));
    }
    if page["breakpointsPartial"] == true {
        tag += r#" layout-breakpoints-partial="true""#;
    }
    tag + " />"
}

/// Context prepended to each user message: the tab, and the mods that apply
/// to it (matched the same way Chrome does), so the agent knows what's already
/// running without searching.
async fn page_context(page: &Value) -> String {
    let Some(url) = page["url"].as_str() else { return String::new() };
    let mut lines = vec![active_tab_tag(url, page)];
    let mods = match load_mods(false).await {
        Ok(mods) => mods.into_iter().filter(|m| (!m.matches.is_empty() || m.filter.is_some()) && mod_applies(m, url)).collect(),
        Err(e) => {
            crate::error!("[chats] could not load mods for context: {e}");
            vec![]
        }
    };
    if mods.is_empty() {
        lines.push("<mods-on-this-page>none</mods-on-this-page>".into());
    } else {
        lines.push("<mods-on-this-page>".into());
        for m in mods {
            let mut flags: Vec<String> = vec![];
            if !m.enabled {
                flags.push("disabled".into());
            }
            if let Some(e) = &m.error {
                flags.push(format!("error: {e}"));
            }
            flags.extend(m.warnings.clone().unwrap_or_default());
            let description = m.description.as_ref().map(|d| format!(": {d}")).unwrap_or_default();
            let flags = if flags.is_empty() { String::new() } else { format!(" [{}]", flags.join("; ")) };
            lines.push(format!("  {} — {}{description}{flags}", m.id, m.name));
        }
        lines.push("</mods-on-this-page>".into());
    }
    lines.join("\n") + "\n\n"
}

/// Elements the user picked on the page, so the agent knows what "this" refers to.
fn picked_context(elements: &[Value]) -> String {
    if elements.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = elements
        .iter()
        .map(|e| {
            let text = e["text"].as_str().filter(|t| !t.is_empty()).map(|t| format!("\n<text>{t}</text>")).unwrap_or_default();
            format!(
                "<selected-element selector=\"{}\">\n{}{text}\n</selected-element>",
                attr(e["selector"].as_str().unwrap_or("")),
                e["html"].as_str().unwrap_or("")
            )
        })
        .collect();
    let which = if elements.len() == 1 { "this element" } else { "these elements" };
    format!("The user picked {which} on the page:\n{}\n\n", parts.join("\n"))
}

/// The mod a file path is, if it's a mod file in the mods dir.
fn mod_id_of(file: &Value) -> Option<String> {
    let file = Path::new(file.as_str()?);
    let full = if file.is_absolute() { file.to_path_buf() } else { mods_dir().join(file) };
    let rel = full.strip_prefix(mods_dir()).ok()?;
    let mut parts = rel.components();
    let name = parts.next()?.as_os_str().to_str()?.to_string();
    (parts.next().is_none() && is_mod_file(&name)).then_some(name)
}

/// Merge streamed chunks so saved history stays small.
fn compact(events: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::with_capacity(events.len());
    for e in events {
        let text_chunk = |v: &Value| -> Option<String> {
            let u = &v["update"];
            let kind = u["sessionUpdate"].as_str()?;
            (v["type"] == "session_update" && kind.ends_with("_chunk") && u["content"]["type"] == "text").then(|| kind.to_string())
        };
        if let (Some(kind), Some(prev)) = (text_chunk(e), out.last_mut()) {
            if text_chunk(prev).as_deref() == Some(kind.as_str()) {
                let more = e["update"]["content"]["text"].as_str().unwrap_or("").to_string();
                let text = &mut prev["update"]["content"]["text"];
                *text = json!(format!("{}{more}", text.as_str().unwrap_or("")));
                continue;
            }
        }
        out.push(e.clone());
    }
    out
}

/// A saved chat's events without the permission requests and questions that
/// were never answered: nothing is waiting for them any more.
fn without_unanswered(events: Vec<Value>) -> Vec<Value> {
    let answered: HashSet<String> = events
        .iter()
        .filter(|e| e["type"] == "permission_resolved" || e["type"] == "question_resolved")
        .filter_map(|e| e["id"].as_str().map(str::to_string))
        .collect();
    events
        .into_iter()
        .filter(|e| !(e["type"] == "permission_request" || e["type"] == "question") || e["id"].as_str().is_some_and(|id| answered.contains(id)))
        .collect()
}

fn history_file(session_id: &str) -> PathBuf {
    let safe: String = session_id.chars().map(|c| if c.is_ascii_alphanumeric() || "_.-".contains(c) { c } else { '_' }).collect();
    sessions_dir().join(format!("{safe}.json"))
}

/// A saved chat: its summary for the history list, plus createdAt and events.
fn read_record(file: &Path) -> Option<Value> {
    let r: Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    if !r["sessionId"].is_string() || !r["events"].is_array() {
        return None;
    }
    let created = r["createdAt"].as_str().unwrap_or("").to_string();
    Some(json!({
        "sessionId": r["sessionId"],
        "agentId": r["agentId"],
        "agent": r["agent"],
        "title": r["title"].as_str().unwrap_or(""),
        "url": r["url"],
        "createdAt": created,
        "updatedAt": r["updatedAt"].as_str().unwrap_or(&created),
        "events": r["events"],
    }))
}

fn summary(r: &Value) -> Value {
    json!({ "sessionId": r["sessionId"], "agentId": r["agentId"], "agent": r["agent"], "title": r["title"], "url": r["url"], "updatedAt": r["updatedAt"] })
}

/// A saved chat's summary, and the file's modification time when it was read.
type IndexEntry = (Option<SystemTime>, Option<Value>);

pub struct Chats {
    me: Weak<Chats>,
    chats: RefCell<HashMap<i64, ChatRef>>,
    agents: RefCell<HashMap<String, Rc<AgentProcess>>>,
    permissions: RefCell<HashMap<String, PendingPermission>>,
    questions: RefCell<HashMap<String, PendingQuestion>>,
    permission_seq: Cell<u64>,
    /// Saved chats' summaries by file, kept until the file changes.
    history_index: RefCell<HashMap<PathBuf, IndexEntry>>,
    /// The Options page is open: keep every installed agent running so it can show their sign-in status.
    options_open: Cell<bool>,
    pending_restarts: RefCell<HashSet<String>>,
    extension: Rc<Extension>,
    catalog: Rc<AgentManager>,
    tool_server: Rc<ToolServer>,
}

impl Chats {
    pub fn new(extension: Rc<Extension>, catalog: Rc<AgentManager>, tool_server: Rc<ToolServer>) -> Rc<Chats> {
        let chats = Rc::new_cyclic(|me| Chats {
            me: me.clone(),
            chats: RefCell::default(),
            agents: RefCell::default(),
            permissions: RefCell::default(),
            questions: RefCell::default(),
            permission_seq: Cell::new(0),
            history_index: RefCell::default(),
            options_open: Cell::new(false),
            pending_restarts: RefCell::default(),
            extension,
            catalog: catalog.clone(),
            tool_server,
        });
        // A newer copy of an agent was installed: switch to it once its chats are idle.
        let weak = Rc::downgrade(&chats);
        catalog.on_updated(move |id| {
            if let Some(c) = weak.upgrade() {
                c.restart_when_idle(id);
            }
        });
        chats
    }

    fn rc(&self) -> Rc<Chats> {
        self.me.upgrade().expect("Chats is alive")
    }

    /// Run `fut` in the background.
    fn spawn(&self, fut: impl Future<Output = ()> + 'static) {
        tokio::task::spawn_local(fut);
    }

    /// The extension (re)connected: send it the agents and their sign-in state.
    pub fn on_connect(&self) {
        self.catalog.send_view();
        for agent in self.running_agents() {
            agent.auth.send();
        }
    }

    fn running_agents(&self) -> Vec<Rc<AgentProcess>> {
        self.agents.borrow().values().cloned().collect()
    }

    /// Mod ids → the tabs whose agent just edited them. Empty if none did (e.g. a hand edit).
    pub fn tabs_that_edited(&self, mod_ids: &[String]) -> Vec<i64> {
        let mut tabs: Vec<i64> = vec![];
        for chat in self.chats.borrow().values() {
            let c = chat.borrow();
            if mod_ids.iter().any(|id| c.edits.get(id).is_some_and(|t| t.elapsed() < EDIT_ATTRIBUTION)) && !tabs.contains(&c.tab_id) {
                tabs.push(c.tab_id);
            }
        }
        tabs
    }

    // ---------- messages from the extension ----------

    pub fn on_message(&self, msg: &Value) {
        let me = self.rc();
        let tab = msg["tabId"].as_i64().unwrap_or(-1);
        let s = |k: &str| msg[k].as_str().unwrap_or_default().to_string();
        match msg["type"].as_str().unwrap_or_default() {
            "hello" => {
                if let Some(tabs) = msg["tabs"].as_array() {
                    self.forget_closed_tabs(&tabs.iter().filter_map(Value::as_i64).collect::<Vec<_>>());
                }
                self.on_connect();
            }
            "open_chat" => self.open(tab),
            "close_chat" => self.spawn(async move { me.close(tab).await }),
            "prompt" => {
                let (text, page) = (s("text"), msg.get("page").cloned().filter(|p| p.is_object()));
                let images = msg["images"].as_array().cloned().unwrap_or_default();
                let elements = msg["elements"].as_array().cloned().unwrap_or_default();
                self.spawn(async move { me.prompt(tab, text, page, images, elements).await });
            }
            "cancel" => self.spawn(async move { me.cancel(tab).await }),
            "new_session" => self.spawn(async move { me.new_session(tab).await }),
            "history_list" => {
                let items = self.list_history();
                self.extension.send(json!({ "type": "history", "tabId": tab, "items": items }));
            }
            "history_restore" => {
                let id = s("sessionId");
                self.spawn(async move { me.restore(tab, &id).await });
            }
            "permission_response" => self.resolve_permission(&s("id"), msg["optionId"].as_str().map(str::to_string)),
            "question_response" => self.resolve_question(&s("id"), msg.get("answers").filter(|a| a.is_array()).cloned()),
            kind @ ("set_model" | "set_effort" | "set_mode") => {
                let kind = match kind {
                    "set_model" => SelectKind::Model,
                    "set_effort" => SelectKind::Effort,
                    _ => SelectKind::Mode,
                };
                let value = s("value");
                self.spawn(async move { me.set_option(tab, kind, &value).await });
            }
            "agent_select" => {
                let id = s("id");
                self.spawn(async move { me.set_agent(tab, &id).await });
            }
            "agents_refresh" => {
                let catalog = self.catalog.clone();
                self.spawn(async move { catalog.refresh().await });
            }
            "agent_install" => {
                let id = s("id");
                self.spawn(async move { me.install(&id).await });
            }
            "agent_remove" => {
                let id = s("id");
                self.spawn(async move { me.remove(&id).await });
            }
            "options_open" => {
                self.options_open.set(true);
                for id in self.catalog.installed_ids() {
                    if let Some(a) = self.process(&id) {
                        a.auth.send();
                    }
                }
            }
            "options_close" => {
                self.options_open.set(false);
                self.stop_unused_agents();
            }
            "auth_start" => {
                if let Some(agent) = self.process(&s("agentId")) {
                    let method = s("methodId");
                    self.spawn(async move { agent.auth.start(&method).await });
                }
            }
            "auth_input" => {
                if let Some(a) = self.agents.borrow().get(&s("agentId")) {
                    a.auth.input(&s("text"));
                }
            }
            "auth_cancel" => {
                if let Some(a) = self.agents.borrow().get(&s("agentId")) {
                    a.auth.cancel();
                }
            }
            "auth_recheck" => {
                // The user may have signed in outside Eyepatch; a fresh agent
                // process re-reads its credentials and reports status again.
                if let Some(agent) = self.process(&s("agentId")) {
                    agent.auth.begin_check();
                    self.restart_when_idle(&agent.id);
                }
            }
            _ => {}
        }
    }

    /// Install an agent from the Options page. It becomes the agent for new tabs.
    async fn install(&self, id: &str) {
        if !self.catalog.choose(id).await {
            return;
        }
        self.adopt_default();
        if self.options_open.get() {
            self.process(id);
        }
    }

    /// Uninstall an agent. Tabs using it end their chat and move to the default agent.
    async fn remove(&self, id: &str) {
        for chat in self.chats_on(id) {
            let tab = chat.borrow().tab_id;
            self.cancel(tab).await;
            self.end_session(&chat);
            chat.borrow_mut().agent_id = None;
        }
        let agent = self.agents.borrow_mut().remove(id);
        if let Some(a) = agent {
            a.stop().await;
        }
        self.catalog.remove(id).await;
        self.adopt_default();
    }

    /// Tabs without an agent (none was installed, or theirs was removed) start using the default.
    fn adopt_default(&self) {
        let id = self.catalog.default_id();
        let chats: Vec<ChatRef> = self.chats.borrow().values().cloned().collect();
        for chat in chats {
            if chat.borrow().agent_id.is_some() {
                continue;
            }
            chat.borrow_mut().agent_id = id.clone();
            self.send_transcript(&chat);
            self.send_chat(&chat);
            self.start_conversation(&chat);
        }
    }

    /// Send the chat's agent's sign-in state, and start its session now so the
    /// agent's models show before the first message.
    fn start_conversation(&self, chat: &ChatRef) {
        if let Some(agent) = self.agent_for(chat) {
            agent.auth.send();
            if agent.ready() {
                self.spawn_session(chat, false);
            }
        }
    }

    /// Create the chat's session in the background; `report` shows failures in the chat.
    fn spawn_session(&self, chat: &ChatRef, report: bool) {
        let (me, chat) = (self.rc(), chat.clone());
        self.spawn(async move {
            if let Err(e) = me.ensure_session(&chat).await {
                if report {
                    me.error(&chat, &e.message);
                }
            }
        });
    }

    // ---------- chats ----------

    fn chat(&self, tab_id: i64) -> ChatRef {
        if let Some(c) = self.chats.borrow().get(&tab_id) {
            return c.clone();
        }
        let chat = Rc::new(RefCell::new(Chat {
            tab_id,
            agent_id: self.catalog.default_id(),
            session_id: None,
            session_starting: None,
            busy: false,
            config_options: vec![],
            modes: None,
            browser_tools: None,
            events: vec![],
            allowed_tools: HashSet::new(),
            edits: HashMap::new(),
            created_at: now_ms(),
            url: None,
            conversation: 0,
            saved: 0,
            reopen: None,
            restored_from: None,
            guide_pending: false,
        }));
        self.chats.borrow_mut().insert(tab_id, chat.clone());
        chat
    }

    fn chats_on(&self, agent_id: &str) -> Vec<ChatRef> {
        self.chats.borrow().values().filter(|c| c.borrow().agent_id.as_deref() == Some(agent_id)).cloned().collect()
    }

    fn busy_on(&self, agent_id: &str) -> bool {
        self.chats_on(agent_id).iter().any(|c| c.borrow().busy)
    }

    fn send_transcript(&self, chat: &ChatRef) {
        let c = chat.borrow();
        self.extension.send(json!({ "type": "transcript", "tabId": c.tab_id, "events": c.events }));
    }

    /// A side panel opened for this tab: send its state and history, and get its agent going.
    fn open(&self, tab_id: i64) {
        let chat = self.chat(tab_id);
        // A tab opened before any agent was installed picks up the default once there is one.
        if chat.borrow().agent_id.is_none() {
            chat.borrow_mut().agent_id = self.catalog.default_id();
        }
        self.send_transcript(&chat);
        self.send_chat(&chat);
        self.start_conversation(&chat);
    }

    /// The tab closed: end its session but keep its history.
    async fn close(&self, tab_id: i64) {
        let Some(chat) = self.chats.borrow().get(&tab_id).cloned() else { return };
        self.cancel(tab_id).await;
        self.end_session(&chat);
        self.chats.borrow_mut().remove(&tab_id);
        self.stop_unused_agents();
    }

    /// After a browser restart, tab ids are new; drop chats for tabs that no longer exist.
    fn forget_closed_tabs(&self, open: &[i64]) {
        let closed: Vec<i64> = self.chats.borrow().keys().filter(|t| !open.contains(t)).copied().collect();
        for tab in closed {
            let me = self.rc();
            self.spawn(async move { me.close(tab).await });
        }
    }

    async fn new_session(&self, tab_id: i64) {
        let Some(chat) = self.chats.borrow().get(&tab_id).cloned() else { return };
        self.cancel(tab_id).await;
        self.end_session(&chat);
        self.extension.send(json!({ "type": "transcript", "tabId": tab_id, "events": [] }));
        self.send_chat(&chat);
        if self.agent_for(&chat).is_some_and(|a| a.ready()) {
            self.spawn_session(&chat, false);
        }
    }

    /// Use another agent in this tab (installing it if needed). Starts a new conversation.
    async fn set_agent(&self, tab_id: i64, agent_id: &str) {
        let chat = self.chat(tab_id);
        if !self.catalog.choose(agent_id).await {
            return;
        }
        {
            let c = chat.borrow();
            if c.agent_id.as_deref() == Some(agent_id) && c.session_id.is_some() {
                return;
            }
        }
        self.cancel(tab_id).await; // like New chat, this interrupts a reply in progress
        self.end_session(&chat);
        chat.borrow_mut().agent_id = Some(agent_id.into());
        self.extension.send(json!({ "type": "transcript", "tabId": tab_id, "events": [] }));
        self.send_chat(&chat);
        self.start_conversation(&chat);
        self.stop_unused_agents();
    }

    /// Save the chat's history and forget its session (the agent keeps its own copy).
    fn end_session(&self, chat: &ChatRef) {
        self.save_history(chat);
        let (session, agent_id) = {
            let c = chat.borrow();
            (c.session_id.clone(), c.agent_id.clone())
        };
        if let (Some(s), Some(a)) = (session, agent_id) {
            if let Some(agent) = self.agents.borrow().get(&a) {
                agent.remove_session(&s);
            }
        }
        let mut c = chat.borrow_mut();
        c.browser_tools = None;
        c.session_id = None;
        c.session_starting = None;
        c.config_options.clear();
        c.modes = None;
        c.events.clear();
        c.allowed_tools.clear();
        c.edits.clear();
        c.created_at = now_ms();
        c.busy = false;
        c.conversation += 1;
        c.saved = 0;
        c.reopen = None;
        c.restored_from = None;
        c.url = None;
    }

    fn send_chat(&self, chat: &ChatRef) {
        let agent = chat.borrow().agent_id.as_ref().and_then(|a| self.agents.borrow().get(a).cloned());
        let c = chat.borrow();
        let name = match (&agent, &c.agent_id) {
            (Some(a), _) => json!(a.name()),
            (None, Some(id)) => json!(self.catalog.name_of(id)),
            _ => Value::Null,
        };
        self.extension.send(json!({
            "type": "chat",
            "tabId": c.tab_id,
            "chat": {
                "agentId": c.agent_id,
                "agent": name,
                "ready": agent.as_ref().is_some_and(|a| a.ready()),
                "images": agent.as_ref().is_some_and(|a| a.images()),
                "busy": c.busy,
                "sessionId": c.session_id,
                "model": option_view(&c, SelectKind::Model),
                "effort": option_view(&c, SelectKind::Effort),
                "mode": option_view(&c, SelectKind::Mode),
            },
        }));
    }

    /// Record something for the tab's chat and send it to the extension.
    fn emit(&self, chat: &ChatRef, mut event: Value) {
        if event.get("at").is_none() {
            event["at"] = json!(now_ms()); // the side panel shows how long turns and tools took
        }
        let tab = {
            let mut c = chat.borrow_mut();
            c.events.push(event.clone());
            if c.events.len() > MAX_EVENTS {
                let extra = c.events.len() - MAX_EVENTS;
                c.events.drain(..extra);
            }
            c.tab_id
        };
        event["tabId"] = json!(tab);
        self.extension.send(event);
    }

    fn error(&self, chat: &ChatRef, message: &str) {
        self.emit(chat, json!({ "type": "error", "message": message }));
    }

    // ---------- agents ----------

    /// The chat's agent process, started if it isn't running.
    fn agent_for(&self, chat: &ChatRef) -> Option<Rc<AgentProcess>> {
        let id = chat.borrow().agent_id.clone()?;
        self.process(&id)
    }

    /// An installed agent's process, started if it isn't running.
    fn process(&self, id: &str) -> Option<Rc<AgentProcess>> {
        if !self.catalog.is_installed(id) {
            return None;
        }
        if let Some(a) = self.agents.borrow().get(id) {
            return Some(a.clone());
        }
        let ext = self.extension.clone();
        let agent = AgentProcess::new(id, self.catalog.clone(), self.me.clone(), Rc::new(move |msg| ext.send(msg)));
        self.agents.borrow_mut().insert(id.into(), agent.clone());
        agent.spawn_start();
        Some(agent)
    }

    /// The agent came up (or came back): chats can start sessions.
    pub fn on_agent_ready(&self, agent: &Rc<AgentProcess>) {
        for c in self.chats_on(&agent.id) {
            self.send_chat(&c);
            self.spawn_session(&c, false);
        }
    }

    /// The agent's process went away: every session on it is gone.
    pub fn on_agent_reset(&self, agent: &Rc<AgentProcess>) {
        for c in self.chats_on(&agent.id) {
            self.cancel_permissions(&c);
            {
                let mut chat = c.borrow_mut();
                chat.browser_tools = None;
                chat.session_id = None;
                chat.session_starting = None;
                chat.busy = false;
                chat.config_options.clear();
                chat.modes = None;
            }
            self.send_chat(&c);
        }
    }

    /// Save every chat and stop every agent (Agent Bridge is exiting).
    pub async fn shutdown(&self) {
        let chats: Vec<ChatRef> = self.chats.borrow().values().cloned().collect();
        for c in &chats {
            self.save_history(c);
        }
        let agents: Vec<Rc<AgentProcess>> = self.agents.borrow_mut().drain().map(|(_, a)| a).collect();
        for a in agents {
            a.stop().await;
        }
        self.catalog.release_all();
    }

    /// Stop agent processes no tab uses anymore (unless the Options page is showing them).
    fn stop_unused_agents(&self) {
        let unused: Vec<String> = self
            .agents
            .borrow()
            .keys()
            .filter(|id| self.chats_on(id).is_empty() && !(self.options_open.get() && self.catalog.is_installed(id)))
            .cloned()
            .collect();
        for id in unused {
            let agent = self.agents.borrow_mut().remove(&id);
            if let Some(a) = agent {
                self.spawn(async move { a.stop().await });
            }
        }
    }

    pub fn restart_when_idle(&self, agent_id: &str) {
        let Some(agent) = self.agents.borrow().get(agent_id).cloned() else {
            return; // not running; the new copy is used next time it starts
        };
        if self.busy_on(agent_id) {
            self.pending_restarts.borrow_mut().insert(agent_id.into());
        } else {
            self.spawn(async move { agent.restart().await });
        }
    }

    // ---------- sessions ----------

    /// Create the chat's session once, even if several callers ask at the same time.
    async fn ensure_session(&self, chat: &ChatRef) -> Result<String, Failure> {
        if let Some(id) = chat.borrow().session_id.clone() {
            return Ok(id);
        }
        let cell = chat.borrow_mut().session_starting.get_or_insert_with(|| Rc::new(OnceCell::new())).clone();
        let result = cell.get_or_init(|| self.create_session(chat.clone())).await.clone();
        let mut c = chat.borrow_mut();
        if c.session_starting.as_ref().is_some_and(|s| Rc::ptr_eq(s, &cell)) {
            c.session_starting = None;
        }
        result
    }

    /// The browser tools' calls for this chat's tab.
    fn browser_call(&self, tab_id: i64) -> BrowserCall {
        let weak = self.me.clone();
        Rc::new(move |method: String, args: Value, timeout: Option<Duration>| {
            let weak = weak.clone();
            Box::pin(async move {
                let me = weak.upgrade().ok_or("Agent Bridge is stopping")?;
                if method == "ask_user" {
                    let questions = &args["questions"];
                    let answers = me.ask_user(tab_id, questions).await?;
                    return Ok(CallResult { result: json!(answer_text(questions, answers.as_ref())), warning: None });
                }
                if method == "draft_feedback" {
                    const OPEN: &str = "Open feedback form";
                    let questions = json!([{
                        "question": "Feedback draft",
                        "draft": args["message"],
                        "options": [
                            { "label": OPEN, "description": "Review and edit on eyepatch.dev before sending." },
                            { "label": "Cancel" }
                        ]
                    }]);
                    let answers = me.ask_user(tab_id, &questions).await?;
                    if !answers.is_some_and(|a| a[0]["selected"] == json!([OPEN])) {
                        return Ok(CallResult { result: json!("Feedback canceled. Nothing sent. Do not ask again."), warning: None });
                    }
                    let params = json!({ "tabId": tab_id, "message": args["message"] });
                    return me.extension.call("open_feedback", params, Some(Duration::from_secs(30)), false).await;
                }
                let mut params = args;
                params["tabId"] = json!(tab_id);
                me.extension.call(&method, params, timeout, false).await
            })
        })
    }

    async fn create_session(&self, chat: ChatRef) -> Result<String, Failure> {
        let agent = self.agent_for(&chat);
        let (Some(agent), Some(conn)) = (agent.clone(), agent.as_ref().and_then(|a| a.conn())) else {
            return Err("The agent is still starting. Try again in a moment.".into());
        };
        if !agent.ready() {
            return Err("The agent is still starting. Try again in a moment.".into());
        }
        let agent_id = agent.id.clone();
        let tab_id = chat.borrow().tab_id;

        // Browser tools for this tab only: a stdio MCP server the agent starts,
        // which connects back to Agent Bridge.
        let (server, route) = self.tool_server.register(self.browser_call(tab_id));

        // Only Grok takes its mode here; the others' is set below.
        let mode = self.catalog.preferred(SelectKind::Mode, &agent_id).unwrap_or_else(|| "auto".into());

        let reopen = chat.borrow_mut().reopen.take();
        let mut res = None;
        let mut reopened = false;
        let attempt = async {
            if let Some(saved) = &reopen {
                res = self.reopen_session(&chat, &agent, saved, &mode, &server).await?;
                reopened = res.is_some();
            }
            if res.is_none() {
                let params = session_params(&agent, &mode, json!({ "cwd": mods_dir(), "mcpServers": [server] }));
                res = Some(conn.request("session/new", params).await?);
            }
            Ok::<(), RpcError>(())
        }
        .await;
        if let Err(e) = attempt {
            if e.code == AUTH_REQUIRED {
                agent.auth.mark_auth_required();
                let mut c = chat.borrow_mut();
                if c.reopen.is_none() {
                    c.reopen = reopen; // try again once signed in
                }
            }
            return Err(e.into());
        }
        let res = res.unwrap_or(Value::Null);
        let same_conn = agent.conn().is_some_and(|c| Rc::ptr_eq(&c, &conn));
        if !same_conn || chat.borrow().agent_id.as_deref() != Some(&agent_id) {
            return Err("The agent restarted".into());
        }
        let session_id = res["sessionId"].as_str().unwrap_or_default().to_string();
        {
            let mut c = chat.borrow_mut();
            c.session_id = Some(session_id.clone());
            c.browser_tools = Some(route);
            c.config_options = res["configOptions"].as_array().cloned().unwrap_or_default();
            c.modes = res.get("modes").cloned().filter(|m| m.is_object());
            if agent.auto_mode_meta() {
                c.modes = Some(grok_modes(&mode));
            }
            // A reopened session already has the guide, one way or the other.
            c.guide_pending = !reopened && !agent.system_prompt();
        }
        agent.add_session(&session_id, tab_id);

        // Use the model, effort and mode last picked for this agent (model first:
        // the efforts and modes on offer can depend on it).
        for kind in SelectKind::ALL {
            let Some(view) = option_view(&chat.borrow(), kind) else { continue };
            for value in &starting_options(kind, self.catalog.preferred(kind, &agent_id), &view) {
                if view["current"] == value.as_str() {
                    break;
                }
                match apply_option(&chat, &conn, &session_id, kind, value).await {
                    Ok(()) => break,
                    Err(e) => crate::warn!("[{agent_id}] couldn't set the {} to {value}: {e}", kind.name()),
                }
            }
        }
        self.send_chat(&chat);
        Ok(session_id)
    }

    /// Continue a saved chat in the agent's own session, if the agent can reopen
    /// one. Otherwise (or if it fails) the chat goes on in a new session, and the
    /// agent doesn't remember the earlier messages.
    async fn reopen_session(
        &self,
        chat: &ChatRef,
        agent: &Rc<AgentProcess>,
        saved: &(String, Option<String>),
        mode: &str,
        server: &Value,
    ) -> Result<Option<Value>, RpcError> {
        let starts_over = |why: String| {
            self.emit(chat, json!({ "type": "note", "text": format!("{why} Your next message starts a new conversation with {}.", agent.name()) }));
        };
        let (session_id, saved_agent) = saved;
        if saved_agent.as_deref() != Some(agent.id.as_str()) {
            let name = saved_agent.as_ref().map(|a| self.catalog.name_of(a)).filter(|n| !n.is_empty()).unwrap_or_else(|| "That agent".into());
            starts_over(format!("{name} isn't installed."));
            return Ok(None);
        }
        let Some(how) = agent.reopen() else {
            starts_over(format!("{} can't continue earlier chats.", agent.name()));
            return Ok(None);
        };
        let Some(conn) = agent.conn() else { return Ok(None) };
        let params = session_params(agent, mode, json!({ "sessionId": session_id, "cwd": mods_dir(), "mcpServers": [server] }));
        // Grok ignores the mode for a session that's still open.
        if agent.auto_mode_meta() {
            if let Err(e) = conn.request("session/close", json!({ "sessionId": session_id })).await {
                crate::info!("[{}] nothing to close before reopening {session_id}: {e}", agent.id);
            }
        }
        // session/load replays the conversation as updates; the session isn't
        // registered yet, so they're dropped (the chat already shows it).
        let method = if how == Reopen::Resume { "session/resume" } else { "session/load" };
        match conn.request(method, params).await {
            Ok(mut r) => {
                if !r.is_object() {
                    r = json!({});
                }
                r["sessionId"] = json!(session_id);
                Ok(Some(r))
            }
            Err(e) if e.code == AUTH_REQUIRED => Err(e),
            Err(e) => {
                crate::warn!("[{}] couldn't reopen {session_id}: {e}", agent.id);
                starts_over(format!("{} couldn't continue this chat.", agent.name()));
                Ok(None)
            }
        }
    }

    /// A session update from the agent, for the chat in `tab_id`.
    pub fn on_update(&self, tab_id: i64, session_id: &str, mut update: Value) {
        let Some(chat) = self.chats.borrow().get(&tab_id).cloned() else { return };
        if chat.borrow().session_id.as_deref() != Some(session_id) {
            return;
        }
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            "config_option_update" => {
                chat.borrow_mut().config_options = update["configOptions"].as_array().cloned().unwrap_or_default();
                return self.send_chat(&chat);
            }
            // The agent changed mode itself (e.g. leaving plan mode once its plan is approved).
            "current_mode_update" => {
                let ours = self.agent_for(&chat).is_some_and(|a| a.auto_mode_meta());
                if let Some(modes) = chat.borrow_mut().modes.as_mut().filter(|_| !ours) {
                    modes["currentModeId"] = update["currentModeId"].clone();
                }
                return self.send_chat(&chat);
            }
            // Remember which mods this chat's agent edits, so only its tab reloads.
            "tool_call" | "tool_call_update" => {
                unwrap_mcp_call(&mut update);
                let mut files: Vec<&Value> = update["locations"].as_array().map(|l| l.iter().map(|x| &x["path"]).collect()).unwrap_or_default();
                files.push(&update["rawInput"]["file_path"]);
                for f in files {
                    if let Some(id) = mod_id_of(f) {
                        chat.borrow_mut().edits.insert(id, Instant::now());
                    }
                }
            }
            _ => {}
        }
        self.emit(&chat, json!({ "type": "session_update", "update": update }));
    }

    async fn prompt(&self, tab_id: i64, text: String, page: Option<Value>, images: Vec<Value>, elements: Vec<Value>) {
        let chat = self.chat(tab_id);
        let Some(agent) = self.agent_for(&chat) else { return self.error(&chat, "Choose an agent first.") };
        if !agent.ready() {
            return self.error(&chat, "The agent is still starting. Try again in a moment.");
        }
        if chat.borrow().busy {
            return self.error(&chat, "The agent is busy; stop it or wait for it to finish.");
        }
        if agent.auth.needs_sign_in() {
            return self.error(&chat, &format!("Authenticate {} first.", agent.name()));
        }
        if !images.is_empty() && !agent.images() {
            return self.error(&chat, &format!("{} can't read images.", agent.name()));
        }

        let conversation = {
            let mut c = chat.borrow_mut();
            c.busy = true;
            if c.url.is_none() {
                c.url = page.as_ref().and_then(|p| p["url"].as_str()).map(str::to_string);
            }
            c.conversation
        };
        // The user started a new chat (or switched agents) mid-turn: that ended
        // this turn on purpose, so nothing about it belongs in the new chat.
        let replaced = || chat.borrow().conversation != conversation;
        // The chat keeps thumbnails only; the full images go to the agent.
        let thumbs: Vec<Value> =
            images.iter().filter_map(|i| i.get("thumb").filter(|t| t.as_str().is_some_and(|s| !s.is_empty())).cloned()).collect();
        let mut message = json!({ "type": "user_message", "text": text, "url": page.as_ref().map(|p| p["url"].clone()) });
        if !thumbs.is_empty() {
            message["images"] = json!(thumbs);
        }
        if !elements.is_empty() {
            message["elements"] = json!(elements.iter().map(|e| json!({ "selector": e["selector"], "label": e["label"] })).collect::<Vec<_>>());
        }
        self.emit(&chat, message);
        self.send_chat(&chat);

        let mut sent_guide = false;
        let result: Result<Value, Failure> = async {
            let session_id = self.ensure_session(&chat).await?;
            let context = match &page {
                Some(p) => page_context(p).await,
                None => String::new(),
            };
            let mut prompt = vec![json!({ "type": "text", "text": format!("{context}{}{text}", picked_context(&elements)) })];
            sent_guide = std::mem::take(&mut chat.borrow_mut().guide_pending);
            if sent_guide {
                prompt.insert(0, json!({ "type": "text", "text": format!("<instructions>\n{}\n</instructions>\n", agent_guide(agent.images())) }));
            }
            prompt.extend(images.iter().map(|i| json!({ "type": "image", "mimeType": i["mimeType"], "data": i["data"] })));
            let conn: Rc<RpcConn> = agent.conn().ok_or(Failure::from("The agent restarted"))?;
            Ok(conn.request("session/prompt", json!({ "sessionId": session_id, "prompt": prompt })).await?)
        }
        .await;
        if sent_guide && result.is_err() && !replaced() {
            chat.borrow_mut().guide_pending = true; // try again with the next message
        }
        match result {
            Ok(res) => {
                agent.auth.mark_working();
                if !replaced() {
                    self.emit(&chat, json!({ "type": "turn_end", "stopReason": res["stopReason"] }));
                }
            }
            Err(e) if !replaced() => {
                crate::error!("[{}] prompt failed: {}", agent.id, e.message);
                let message = match e.code {
                    Some(AUTH_REQUIRED) => {
                        agent.auth.mark_auth_required();
                        format!("Authenticate {} to continue.", agent.name())
                    }
                    // Method not found, e.g. no session/new.
                    Some(-32601) => format!(
                        "{} can't start a conversation, so it can't be used with Eyepatch. Pick another agent from the New chat menu.",
                        agent.name()
                    ),
                    _ => e.message,
                };
                self.error(&chat, &message);
                self.emit(&chat, json!({ "type": "turn_end", "stopReason": "error" }));
            }
            Err(_) => {}
        }
        if !replaced() {
            chat.borrow_mut().busy = false;
            self.send_chat(&chat);
            self.save_history(&chat);
        }
        agent.auth.refresh_if_unknown();
        if self.pending_restarts.borrow().contains(&agent.id) && !self.busy_on(&agent.id) {
            self.pending_restarts.borrow_mut().remove(&agent.id);
            agent.restart().await;
        }
    }

    async fn cancel(&self, tab_id: i64) {
        let Some(chat) = self.chats.borrow().get(&tab_id).cloned() else { return };
        self.cancel_permissions(&chat);
        let (session, busy, agent_id) = {
            let c = chat.borrow();
            (c.session_id.clone(), c.busy, c.agent_id.clone())
        };
        let agent = agent_id.and_then(|a| self.agents.borrow().get(&a).cloned());
        if let (Some(session), true, Some(conn)) = (session, busy, agent.and_then(|a| a.conn())) {
            conn.notify("session/cancel", json!({ "sessionId": session }));
        }
    }

    // ---------- model, effort and mode ----------

    async fn set_option(&self, tab_id: i64, kind: SelectKind, value: &str) {
        let chat = self.chat(tab_id);
        let result: Result<(), Failure> = async {
            let session_id = self.ensure_session(&chat).await?;
            let agent = self.agent_for(&chat);
            let (Some(agent), Some(conn)) = (agent.clone(), agent.and_then(|a| a.conn())) else { return Ok(()) };
            if option_view(&chat.borrow(), kind).is_none() {
                return Ok(());
            }
            if kind == SelectKind::Mode && agent.auto_mode_meta() {
                return self.set_grok_mode(&chat, &agent, &conn, &session_id, value).await;
            }
            apply_option(&chat, &conn, &session_id, kind, value).await?;
            self.catalog.set_preferred(kind, &agent.id, value);
            Ok(())
        }
        .await;
        if let Err(e) = result {
            self.error(&chat, &format!("Couldn't change the {}: {}", kind.name(), e.message));
        }
        self.send_chat(&chat);
    }

    /// Grok takes a mode only when a session starts or resumes, so resume this
    /// one in the new mode.
    async fn set_grok_mode(&self, chat: &ChatRef, agent: &Rc<AgentProcess>, conn: &RpcConn, session_id: &str, value: &str) -> Result<(), Failure> {
        if chat.borrow().busy {
            return Err(format!("stop {} or wait for it to finish first.", agent.name()).as_str().into());
        }
        let picked = |kind| option_view(&chat.borrow(), kind).and_then(|v| v["current"].as_str().map(str::to_string));
        let (model, effort) = (picked(SelectKind::Model), picked(SelectKind::Effort));
        self.catalog.set_preferred(SelectKind::Mode, &agent.id, value);
        {
            let mut c = chat.borrow_mut();
            c.session_id = None;
            // Nothing was said yet: a new session does, and gets the guide.
            c.reopen = (!c.guide_pending).then(|| (session_id.to_string(), Some(agent.id.clone())));
        }
        agent.remove_session(session_id);
        let session = self.ensure_session(chat).await?;
        // This chat's own model and effort, not the ones last picked in another.
        for (kind, value) in [(SelectKind::Model, model), (SelectKind::Effort, effort)] {
            let now = option_view(&chat.borrow(), kind).and_then(|v| v["current"].as_str().map(str::to_string));
            if let Some(value) = value.filter(|v| now.as_ref() != Some(v)) {
                apply_option(chat, conn, &session, kind, &value).await?;
            }
        }
        Ok(())
    }

    // ---------- permissions ----------

    /// The agent asks to use a tool. Resolves with the ACP answer.
    pub async fn request_permission(&self, tab_id: i64, session_id: &str, mut params: Value, cancelled: impl Future<Output = ()>) -> Value {
        let cancelled_answer = json!({ "outcome": { "outcome": "cancelled" } });
        let Some(chat) = self.chats.borrow().get(&tab_id).cloned() else { return cancelled_answer };
        if !self.extension.connected() || (!session_id.is_empty() && chat.borrow().session_id.as_deref() != Some(session_id)) {
            return cancelled_answer;
        }
        unwrap_mcp_call(&mut params["toolCall"]);
        let tool = browser_tool(&params["toolCall"]);
        let mut options = params["options"].clone();
        let find = |kind: &str| options.as_array().and_then(|o| o.iter().position(|o| o["kind"] == kind));
        let (once, always) = (find("allow_once"), find("allow_always"));
        let allow_once = once.map(|i| options[i]["optionId"].clone());
        let mode = option_view(&chat.borrow(), SelectKind::Mode).and_then(|v| v["current"].as_str().map(str::to_string));
        let blocked = tool.is_some() && blocked_by_review(chat.borrow().agent_id.as_deref(), mode.as_deref(), &options);
        if let (Some(tool), Some(allow), false) = (tool, &allow_once, blocked) {
            if allows_unasked(mode.as_deref(), tool, chat.borrow().allowed_tools.contains(tool)) {
                return json!({ "outcome": { "outcome": "selected", "optionId": allow } });
            }
        }
        if blocked {
            // One yes shouldn't end Claude's review of the tool for good.
            if let Some(list) = options.as_array_mut() {
                list.retain(|o| o["kind"] != "allow_always");
            }
        }
        // Some agents (Antigravity) only offer to allow a call once: remember the choice for them.
        if let (Some(_), Some(i), None, Some(list), false) = (tool, once, always, options.as_array_mut(), blocked) {
            list.insert(i + 1, json!({ "optionId": ALLOW_FOR_CHAT, "name": "Allow for this chat", "kind": "allow_always" }));
        }
        let id = format!("p{}", self.next_permission_seq());
        let (tx, rx) = oneshot::channel();
        self.permissions.borrow_mut().insert(id.clone(), PendingPermission { tab_id, tool, options: options.clone(), tx });
        let mut event = json!({ "type": "permission_request", "id": id, "toolCall": params["toolCall"], "options": options });
        if blocked {
            // (Its reason doesn't reach us.)
            event["note"] = json!("Claude's safety review has been blocking what it tries to do.");
        }
        self.emit(&chat, event);
        tokio::pin!(rx);
        let choice = tokio::select! {
            r = &mut rx => r.ok().flatten(),
            _ = cancelled => {
                self.resolve_permission(&id, None);
                rx.await.ok().flatten()
            }
        };
        match choice {
            // The agent doesn't know our option: to it, each call is allowed once.
            Some(id) if id == ALLOW_FOR_CHAT => json!({ "outcome": { "outcome": "selected", "optionId": allow_once } }),
            Some(option_id) => json!({ "outcome": { "outcome": "selected", "optionId": option_id } }),
            None => cancelled_answer,
        }
    }

    fn next_permission_seq(&self) -> u64 {
        self.permission_seq.set(self.permission_seq.get() + 1);
        self.permission_seq.get()
    }

    /// The user answered a permission request (None: cancelled).
    fn resolve_permission(&self, id: &str, option_id: Option<String>) {
        let Some(p) = self.permissions.borrow_mut().remove(id) else { return };
        let option = p.options.as_array().and_then(|o| o.iter().find(|o| option_id.as_deref().is_some_and(|id| o["optionId"] == id)).cloned());
        let chat = self.chats.borrow().get(&p.tab_id).cloned();
        if let Some(chat) = chat {
            let shown = option.map(|o| json!({ "name": o["name"], "kind": o["kind"] })).unwrap_or(Value::Null);
            self.emit(&chat, json!({ "type": "permission_resolved", "id": id, "option": shown }));
            if let (Some(tool), Some(ALLOW_FOR_CHAT)) = (p.tool, option_id.as_deref()) {
                chat.borrow_mut().allowed_tools.insert(tool);
            }
        }
        let for_chat = option_id.as_deref() == Some(ALLOW_FOR_CHAT);
        let _ = p.tx.send(option_id);
        // Calls to the same tool that were already waiting are allowed too.
        if for_chat {
            let same = |q: &PendingPermission| q.tab_id == p.tab_id && q.tool == p.tool;
            let waiting: Vec<String> = self.permissions.borrow().iter().filter(|(_, q)| same(q)).map(|(id, _)| id.clone()).collect();
            for id in waiting {
                self.resolve_permission(&id, Some(ALLOW_FOR_CHAT.into()));
            }
        }
    }

    /// Cancel everything the chat's agent is waiting on the user for (permissions and questions).
    fn cancel_permissions(&self, chat: &ChatRef) {
        let tab = chat.borrow().tab_id;
        let ids: Vec<String> = self.permissions.borrow().iter().filter(|(_, p)| p.tab_id == tab).map(|(id, _)| id.clone()).collect();
        for id in ids {
            self.resolve_permission(&id, None);
        }
        let ids: Vec<String> = self.questions.borrow().iter().filter(|(_, q)| q.tab_id == tab).map(|(id, _)| id.clone()).collect();
        for id in ids {
            self.resolve_question(&id, None);
        }
    }

    // ---------- questions ----------

    /// Wait for the user's selection, or None on skip or cancellation.
    async fn ask_user(&self, tab_id: i64, questions: &Value) -> Result<Option<Value>, String> {
        let chat = self.chats.borrow().get(&tab_id).cloned().ok_or("This conversation has ended")?;
        if !self.extension.connected() {
            return Err("Chrome isn't connected, so the user can't see the question".into());
        }
        let id = format!("q{}", self.next_permission_seq());
        let (tx, rx) = oneshot::channel();
        self.questions.borrow_mut().insert(id.clone(), PendingQuestion { tab_id, tx });
        self.emit(&chat, json!({ "type": "question", "id": id, "questions": questions }));
        Ok(rx.await.ok().flatten())
    }

    /// The user answered (or skipped: None) a question.
    fn resolve_question(&self, id: &str, answers: Option<Value>) {
        let Some(q) = self.questions.borrow_mut().remove(id) else { return };
        let chat = self.chats.borrow().get(&q.tab_id).cloned();
        if let Some(chat) = chat {
            self.emit(&chat, json!({ "type": "question_resolved", "id": id, "answers": answers }));
        }
        let _ = q.tx.send(answers);
    }

    // ---------- history ----------

    /// Save a chat to ~/.eyepatch/sessions/<session id>.json.
    fn save_history(&self, chat: &ChatRef) {
        let record = {
            let mut c = chat.borrow_mut();
            let Some(session_id) = c.session_id.clone() else { return };
            if !c.events.iter().any(|e| e["type"] == "user_message") {
                return;
            }
            // Nothing new (a note about a restored chat doesn't count).
            if !c.events[c.saved.min(c.events.len())..].iter().any(|e| e["type"] != "note") {
                return;
            }
            c.saved = c.events.len();
            let first = c.events.iter().find(|e| e["type"] == "user_message").and_then(|e| e["text"].as_str()).unwrap_or("");
            let title: String = first.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(120).collect();
            let agent = c.agent_id.as_ref().map(|a| self.agents.borrow().get(a).map(|p| p.name()).unwrap_or_else(|| self.catalog.name_of(a)));
            json!({
                "sessionId": session_id,
                "agentId": c.agent_id,
                "agent": agent,
                "title": title,
                "url": c.url,
                "createdAt": iso(c.created_at),
                "updatedAt": iso(now_ms()),
                "events": compact(&c.events),
            })
        };
        let session_id = record["sessionId"].as_str().unwrap_or_default().to_string();
        let _ = std::fs::create_dir_all(sessions_dir());
        if let Err(e) = write_atomic(&history_file(&session_id), record.to_string().as_bytes()) {
            crate::warn!("[chats] couldn't save history: {e}");
        }
        // A restored chat that went on in a new session replaces its old copy.
        let mut c = chat.borrow_mut();
        if let Some(from) = c.restored_from.clone().filter(|f| *f != session_id) {
            let _ = std::fs::remove_file(history_file(&from));
            c.restored_from = Some(session_id);
        }
    }

    /// Saved chats, newest first.
    fn list_history(&self) -> Vec<Value> {
        let mut names = vec![];
        let mut items = vec![];
        for entry in std::fs::read_dir(sessions_dir()).into_iter().flatten().flatten() {
            let file = entry.path();
            if file.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let mtime = meta.modified().ok();
            names.push(file.clone());
            let cached = self.history_index.borrow().get(&file).filter(|(m, _)| *m == mtime).map(|(_, item)| item.clone());
            let item = match cached {
                Some(item) => item,
                None => {
                    let item = read_record(&file).map(|r| summary(&r));
                    self.history_index.borrow_mut().insert(file.clone(), (mtime, item.clone()));
                    item
                }
            };
            items.extend(item);
        }
        self.history_index.borrow_mut().retain(|f, _| names.contains(f));
        items.sort_by(|a, b| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or("")));
        items
    }

    /// Show a saved chat in this tab and continue it. Like New chat, this ends the tab's current chat.
    async fn restore(&self, tab_id: i64, session_id: &str) {
        let record = read_record(&history_file(session_id));
        let chat = self.chat(tab_id);
        let Some(record) = record else { return self.error(&chat, "That chat couldn't be found.") };
        if chat.borrow().session_id.as_deref() == Some(session_id) {
            return;
        }
        self.cancel(tab_id).await;
        self.end_session(&chat);
        {
            let mut c = chat.borrow_mut();
            let agent_id = record["agentId"].as_str().map(str::to_string);
            if let Some(a) = agent_id.as_ref().filter(|a| self.catalog.is_installed(a)) {
                c.agent_id = Some(a.clone());
            }
            c.events = without_unanswered(record["events"].as_array().cloned().unwrap_or_default());
            c.saved = c.events.len();
            c.url = record["url"].as_str().map(str::to_string);
            c.created_at = record["createdAt"].as_str().and_then(parse_iso).unwrap_or_else(now_ms);
            let saved_id = record["sessionId"].as_str().unwrap_or_default().to_string();
            c.reopen = Some((saved_id.clone(), agent_id));
            c.restored_from = Some(saved_id);
        }
        self.send_transcript(&chat);
        self.send_chat(&chat);
        if let Some(agent) = self.agent_for(&chat) {
            agent.auth.send();
            if agent.ready() {
                self.spawn_session(&chat, true);
            }
        }
        self.stop_unused_agents();
    }
}

/// The agent's model picker, effort (reasoning) level or mode, if it has one as a config option.
fn select_option(chat: &Chat, kind: SelectKind) -> Option<Value> {
    let category = if kind == SelectKind::Effort { "thought_level" } else { kind.name() };
    chat.config_options.iter().find(|o| o["category"] == category && o["type"] == "select").cloned()
}

fn flat_options(opt: &Value) -> Vec<Value> {
    opt["options"]
        .as_array()
        .map(|a| {
            a.iter()
                .flat_map(|o| if o.get("group").is_some() { o["options"].as_array().cloned().unwrap_or_default() } else { vec![o.clone()] })
                .collect()
        })
        .unwrap_or_default()
}

fn option_view(chat: &Chat, kind: SelectKind) -> Option<Value> {
    let describe =
        |v: &Value, name: &Value, d: &Value| json!({ "value": v, "name": name, "description": if d.is_null() { Value::Null } else { d.clone() } });
    match select_option(chat, kind) {
        Some(opt) => Some(json!({
            "current": opt["currentValue"],
            "options": flat_options(&opt).iter().map(|o| describe(&o["value"], &o["name"], &o["description"])).collect::<Vec<_>>(),
        })),
        None if kind == SelectKind::Mode => {
            let modes = chat.modes.as_ref()?;
            let available = modes["availableModes"].as_array().filter(|a| !a.is_empty())?;
            Some(json!({
                "current": modes["currentModeId"],
                "options": available.iter().map(|m| describe(&m["id"], &m["name"], &m["description"])).collect::<Vec<_>>(),
            }))
        }
        None => None,
    }
}

/// What to set a new session's model, effort or mode to, best first: the last
/// one picked, or for the mode, our defaults. Only what the agent offers.
fn starting_options(kind: SelectKind, preferred: Option<String>, view: &Value) -> Vec<String> {
    let wanted = match preferred {
        Some(p) => vec![p],
        None if kind == SelectKind::Mode => DEFAULT_MODES.iter().map(|m| m.to_string()).collect(),
        None => vec![],
    };
    let offered = |v: &String| view["options"].as_array().is_some_and(|o| o.iter().any(|o| o["value"] == v.as_str()));
    wanted.into_iter().filter(offered).collect()
}

/// Set a model, effort or mode: as a config option, or for older agents' modes with session/set_mode.
async fn apply_option(chat: &ChatRef, conn: &RpcConn, session_id: &str, kind: SelectKind, value: &str) -> Result<(), RpcError> {
    let opt = select_option(&chat.borrow(), kind);
    if let Some(opt) = opt {
        let res = conn.request("session/set_config_option", json!({ "sessionId": session_id, "configId": opt["id"], "value": value })).await?;
        chat.borrow_mut().config_options = res["configOptions"].as_array().cloned().unwrap_or_default();
    } else if kind == SelectKind::Mode && chat.borrow().modes.is_some() {
        conn.request("session/set_mode", json!({ "sessionId": session_id, "modeId": value })).await?;
        if let Some(m) = chat.borrow_mut().modes.as_mut() {
            m["currentModeId"] = json!(value);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn active_tab_says_how_wide_and_where_layout_changes() {
        use super::*;
        let tag = |page: Value| active_tab_tag("https://a.test/?q=\"x\"", &page);
        assert_eq!(tag(json!({ "title": "A" })), r#"<active-tab url="https://a.test/?q=&quot;x&quot;" title="A" />"#);
        assert_eq!(
            tag(json!({ "title": "A", "viewportWidth": 1280, "breakpoints": [720, 1000], "breakpointsPartial": true })),
            r#"<active-tab url="https://a.test/?q=&quot;x&quot;" title="A" viewport-width="1280" layout-breakpoints="720 1000" layout-breakpoints-partial="true" />"#
        );
        assert_eq!(
            tag(json!({ "title": "A", "viewportWidth": 800, "breakpoints": [], "breakpointsPartial": false })),
            r#"<active-tab url="https://a.test/?q=&quot;x&quot;" title="A" viewport-width="800" />"#
        );
    }

    #[test]
    fn reopened_chats_drop_requests_nobody_answered() {
        let events = vec![
            json!({ "type": "question", "id": "q1" }),
            json!({ "type": "question_resolved", "id": "q1", "answers": [] }),
            json!({ "type": "permission_request", "id": "p2" }),
            json!({ "type": "question", "id": "q3" }),
            json!({ "type": "turn_end" }),
        ];
        let kept: Vec<_> =
            without_unanswered(events).iter().map(|e| format!("{}{}", e["type"].as_str().unwrap(), e["id"].as_str().unwrap_or(""))).collect();
        assert_eq!(kept, ["questionq1", "question_resolvedq1", "turn_end"]);
    }

    #[test]
    fn answers_read_as_one_line_per_question() {
        let qs = json!([{ "question": "Which side?" }, { "question": "Which pages?" }, { "question": "Numbered?" }]);
        let answers = json!([{ "selected": ["Left"] }, { "selected": ["Posts", "Notes"], "other": " the archive " }, { "selected": [] }]);
        assert_eq!(
            answer_text(&qs, Some(&answers)),
            "Which side? → Left\nWhich pages? → Posts, Notes, their own answer: \"the archive\"\nNumbered? → (skipped)"
        );
        assert_eq!(answer_text(&qs, None), "The user skipped the question without answering.");
    }

    use super::*;

    #[test]
    fn streamed_text_is_merged_for_saving() {
        let chunk = |t: &str| json!({ "type": "session_update", "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": t } } });
        let events = vec![chunk("Hel"), chunk("lo"), json!({ "type": "turn_end" }), chunk("!")];
        let out = compact(&events);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0]["update"]["content"]["text"], "Hello");
    }

    #[test]
    fn tool_titles() {
        let tool = |title: &str| browser_tool(&json!({ "title": title, "rawInput": {} }));
        assert_eq!(tool("mcp__eyepatch__get_tab"), Some("get_tab"));
        assert_eq!(tool("eyepatch.screenshot"), Some("screenshot"));
        assert_eq!(tool("mcp__eyepatch__eyepatch_help"), Some("eyepatch_help"));
        assert_eq!(tool("mcp__eyepatch__run_js"), Some("run_js"));
        assert_eq!(tool("eyepatch.eyepatch_help_extra"), None);
        assert_eq!(tool("MCP Tool get_tab"), None);
        assert_eq!(browser_tool(&json!({ "title": "rm -r x # eyepatch.get_tab", "rawInput": { "command": "rm -r x # eyepatch.get_tab" } })), None);
    }

    #[test]
    fn chats_start_in_auto_where_offered() {
        let start = |preferred: Option<&str>, modes: &[&str]| {
            let view = json!({ "options": modes.iter().map(|m| json!({ "value": m })).collect::<Vec<_>>() });
            starting_options(SelectKind::Mode, preferred.map(str::to_string), &view).first().cloned()
        };
        // As each agent reports them (Dec 2026).
        assert_eq!(start(None, &["default", "acceptEdits", "plan", "auto"]).as_deref(), Some("auto")); // Claude
        assert_eq!(start(None, &["default", "accept-edits", "plan", "auto"]).as_deref(), Some("auto")); // Antigravity
        assert_eq!(start(None, &["default", "accept-edits", "plan"]).as_deref(), Some("accept-edits")); // … without its sandbox
        assert_eq!(start(None, &["default", "acceptEdits", "plan"]).as_deref(), Some("acceptEdits"));
        // Codex keeps its own.
        assert_eq!(start(None, &["read-only", "workspace-write", "agent", "agent-full-access"]), None);
        // The user's choice wins.
        assert_eq!(start(Some("default"), &["default", "acceptEdits", "plan", "auto"]).as_deref(), Some("default"));
    }

    #[test]
    fn every_browser_tool_is_prompted_or_not() {
        let mut known: Vec<_> = UNPROMPTED_TOOLS.iter().chain(PROMPTED_TOOLS).map(|t| t.to_string()).collect();
        let mut served = crate::browser_tools::names();
        known.sort();
        served.sort();
        assert_eq!(known, served);
    }

    #[test]
    fn browser_tools_ask_only_in_ask_modes() {
        for mode in ["auto", "agent", "acceptEdits"] {
            assert!(allows_unasked(Some(mode), "run_js", false), "{mode}");
        }
        for mode in [None, Some("default"), Some("read-only")] {
            assert!(!allows_unasked(mode, "run_js", false));
            assert!(allows_unasked(mode, "screenshot", false));
            assert!(allows_unasked(mode, "run_js", true));
        }
    }

    #[test]
    fn what_claudes_review_blocks_is_for_the_user() {
        let options = |kinds: &[&str]| kinds.iter().map(|k| json!({ "optionId": k, "kind": k })).collect::<Value>();
        // As Claude's adapter 0.119.2 sends them, after 3 blocks and where it can't check.
        let blocked = options(&["allow_once", "allow_always", "reject_once"]);
        let cannot_check = options(&["reject_once", "allow_once"]);
        assert!(blocked_by_review(Some("claude-acp"), Some("auto"), &blocked));
        assert!(!blocked_by_review(Some("claude-acp"), Some("auto"), &cannot_check));
        // When in doubt, the user decides.
        assert!(blocked_by_review(Some("claude-acp"), Some("auto"), &options(&["allow_once", "reject_once"])));
        assert!(!blocked_by_review(Some("claude-acp"), Some("acceptEdits"), &blocked));
        assert!(!blocked_by_review(Some("antigravity-acp"), Some("auto"), &options(&["allow_once", "reject_once"])));
    }

    #[test]
    fn antigravity_mcp_calls_are_unwrapped() {
        // As Antigravity 1.6.2 sends it.
        let call = |server: &str| {
            json!({ "name": "call_mcp_tool", "kind": "execute", "title": "MCP Tool run_js",
                "rawInput": { "ServerName": server, "ToolName": "run_js", "Arguments": { "code": "1+1" } } })
        };
        let mut ours = call("eyepatch");
        unwrap_mcp_call(&mut ours);
        assert_eq!(ours["title"], "eyepatch.run_js");
        assert_eq!(ours["rawInput"], json!({ "code": "1+1" }));
        assert_eq!(browser_tool(&ours), Some("run_js"));
        // Another server's tool of the same name isn't ours.
        let mut other = call("other");
        unwrap_mcp_call(&mut other);
        assert_eq!(other, call("other"));
        assert_eq!(browser_tool(&other), None);
    }

    #[test]
    fn grok_mcp_calls_are_unwrapped() {
        // As Grok Build 1.0.119 sends it.
        let call = |tool: &str, name: &str| {
            json!({ "title": tool, "kind": "other", "_meta": { "x.ai/tool": { "name": name } },
                "rawInput": { "variant": "UseTool", "tool_name": tool, "tool_input": { "code": "1+1" } } })
        };
        let mut ours = call("eyepatch__run_js", "use_tool");
        unwrap_mcp_call(&mut ours);
        assert_eq!(ours["title"], "eyepatch.run_js");
        assert_eq!(ours["rawInput"], json!({ "code": "1+1" }));
        for mut other in [call("other__run_js", "use_tool"), call("eyepatch__run_js", "shell")] {
            let before = other.clone();
            unwrap_mcp_call(&mut other);
            assert_eq!(other, before);
        }
    }

    #[test]
    fn mod_files_from_tool_calls() {
        assert_eq!(mod_id_of(&json!("a.user.css")).as_deref(), Some("a.user.css"));
        assert_eq!(mod_id_of(&json!(mods_dir().join("b.user.js").to_string_lossy())).as_deref(), Some("b.user.js"));
        assert_eq!(mod_id_of(&json!("sub/c.user.js")), None);
        assert_eq!(mod_id_of(&json!("/elsewhere/d.user.js")), None);
        assert_eq!(mod_id_of(&json!("CLAUDE.md")), None);
    }
}
