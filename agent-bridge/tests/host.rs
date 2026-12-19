//! Runs Agent Bridge as Chrome would (native messaging over stdio) with a fake
//! agent (tests/fake-agent.mjs, run by Node), and plays the extension's part.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const ORIGIN: &str = "chrome-extension://ilbbppjdddgjalodmdcmgdigaakgblpe/";

struct Host {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<(Value, usize)>,
    inbox: Vec<Value>,
    max_frame: usize,
    home: PathBuf,
    /// Answer every apply_mods call the test isn't waiting for, as the extension does.
    answer_mods: bool,
}

impl Host {
    fn start(home: &Path) -> Host {
        Host::start_with(home, Some(format!("node {}", fake_agent().display())))
    }

    /// Without EYEPATCH_AGENT: the agents are the installed ones and those in agents.json.
    fn start_with(home: &Path, agent: Option<String>) -> Host {
        let mut command = Command::new(env!("CARGO_BIN_EXE_eyepatch-agent-bridge"));
        if let Some(agent) = agent {
            command.env("EYEPATCH_AGENT", agent);
        }
        let mut child = command
            .arg(ORIGIN)
            .env("EYEPATCH_HOME", home)
            .env("EYEPATCH_REGISTRY_URL", "http://127.0.0.1:9/registry.json") // nothing listens there
            .env("EYEPATCH_SHELL_ENV", "0") // this process's environment, not the shell's
            .env("EYEPATCH_TEST_PICK_FOLDER", home.join("elsewhere"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(if std::env::var_os("DEBUG").is_some() { Stdio::inherit() } else { Stdio::null() })
            .spawn()
            .expect("start Agent Bridge");
        let mut stdout = child.stdout.take().unwrap();
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let mut parts: HashMap<String, String> = HashMap::new();
            loop {
                let mut len = [0u8; 4];
                if stdout.read_exact(&mut len).is_err() {
                    return;
                }
                let mut body = vec![0u8; u32::from_le_bytes(len) as usize];
                if stdout.read_exact(&mut body).is_err() {
                    return;
                }
                let msg: Value = serde_json::from_slice(&body).unwrap();
                // Join chunked messages.
                let full = if msg["type"] == "chunk" {
                    let id = msg["id"].as_str().unwrap().to_string();
                    parts.entry(id.clone()).or_default().push_str(msg["data"].as_str().unwrap());
                    if msg["last"] != true {
                        let _ = tx.send((Value::Null, body.len()));
                        continue;
                    }
                    serde_json::from_str(&parts.remove(&id).unwrap()).unwrap()
                } else {
                    msg
                };
                if tx.send((full, body.len())).is_err() {
                    return;
                }
            }
        });
        let stdin = child.stdin.take();
        Host { child, stdin, rx, inbox: vec![], max_frame: 0, home: home.to_path_buf(), answer_mods: false }
    }

    fn send(&mut self, msg: Value) {
        let body = msg.to_string();
        let stdin = self.stdin.as_mut().unwrap();
        stdin.write_all(&(body.len() as u32).to_le_bytes()).unwrap();
        stdin.write_all(body.as_bytes()).unwrap();
        stdin.flush().unwrap();
    }

    /// The next message matching `pred` (earlier ones stay in the inbox).
    fn next(&mut self, pred: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(i) = self.inbox.iter().position(&pred) {
                return self.inbox.remove(i);
            }
            if self.answer_mods {
                // Browser calls wait for apply_mods to be answered.
                let (mods, rest): (Vec<Value>, Vec<Value>) =
                    std::mem::take(&mut self.inbox).into_iter().partition(|m| m["type"] == "tool_call" && m["method"] == "apply_mods");
                self.inbox = rest;
                for call in mods {
                    self.send(json!({ "type": "tool_result", "id": call["id"], "result": { "errors": {} } }));
                }
            }
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok((msg, size)) => {
                    self.max_frame = self.max_frame.max(size);
                    if !msg.is_null() {
                        self.inbox.push(msg);
                    }
                }
                Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => {
                    let types: Vec<&str> = self.inbox.iter().filter_map(|m| m["type"].as_str()).collect();
                    let log = std::fs::read_to_string(self.home.join("logs/agent-bridge.log")).unwrap_or_default();
                    panic!("timed out; got {}\n{}", types.join(", "), &log[log.len().saturating_sub(3000)..]);
                }
            }
        }
    }
}

fn fake_agent() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-agent.mjs")
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

#[test]
fn host_end_to_end() {
    let home = std::env::temp_dir().join(format!("eyepatch-host-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(home.join("mods")).unwrap();
    // Bigger than Chrome's 1 MB message limit, so apply_mods has to be chunked.
    let big = "/* filler */\n".repeat(100_000);
    std::fs::write(
        home.join("mods/big.user.css"),
        format!("/* ==UserStyle==\n@name Big\n==/UserStyle== */\n@-moz-document domain(\"example.com\") {{\n{big}}}\n"),
    )
    .unwrap();
    let mut host = Host::start(&home);

    // The version comes first.
    let info = host.next(|m| m["type"] == "bridge_info");
    assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));

    // Pushes the mods once it says hello, chunked when too big for one message.
    host.send(json!({ "type": "hello", "tabs": [1] }));
    let call = host.next(|m| m["type"] == "tool_call" && m["method"] == "apply_mods");
    let mods = call["params"]["mods"].as_array().unwrap();
    assert_eq!(mods.iter().map(|m| m["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["big.user.css"]);
    assert!(call["params"]["mods"].to_string().len() > 1024 * 1024);
    assert!(host.max_frame < 1024 * 1024);
    host.send(json!({ "type": "tool_result", "id": call["id"], "result": { "errors": {} } }));
    let folder = host.next(|m| m["type"] == "mods_folder");
    assert_eq!(folder["folder"]["custom"], false);
    assert_eq!(folder["folder"]["missing"], false);

    // Another folder (as if chosen in the folder dialog), with the mods moved
    // into it: one already there by the same name keeps its name, and the
    // moved one gets a free one.
    let other = home.join("elsewhere");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(other.join("big.user.css"), "/* ==UserStyle==\n@name Theirs\n==/UserStyle== */\n").unwrap();
    host.send(json!({ "type": "mods_folder_choose" }));
    let folder = host.next(|m| m["type"] == "mods_folder");
    assert_eq!(folder["folder"]["custom"], true);
    assert_eq!(folder["folder"]["path"], json!(other));
    let call = host.next(|m| m["type"] == "tool_call" && m["method"] == "apply_mods");
    let ids: Vec<&str> = call["params"]["mods"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["big-2.user.css", "big.user.css"]);
    host.send(json!({ "type": "tool_result", "id": call["id"], "result": { "errors": {} } }));
    assert!(!home.join("mods/big.user.css").exists());
    assert!(std::fs::read_to_string(home.join("mods-folder.json")).unwrap().contains("elsewhere"));

    host.next(|m| m["type"] == "options_event" && m["event"]["type"] == "mods_folder_done" && m["event"]["error"].is_null());

    // Back to the default folder, mods and all.
    host.send(json!({ "type": "mods_folder_default" }));
    let folder = host.next(|m| m["type"] == "mods_folder");
    assert_eq!(folder["folder"]["custom"], false);
    let call = host.next(|m| m["type"] == "tool_call" && m["method"] == "apply_mods");
    assert_eq!(call["params"]["mods"].as_array().unwrap().len(), 2);
    host.send(json!({ "type": "tool_result", "id": call["id"], "result": { "errors": {} } }));
    assert!(!home.join("mods-folder.json").exists());
    assert!(home.join("mods/big-2.user.css").exists() && home.join("mods/big.user.css").exists());
    assert!(!other.join("big-2.user.css").exists());

    // macOS reports the move a moment later as a change, which pushes the mods again.
    host.answer_mods = true;

    // A chat's agent reaches the browser tools through `eyepatch-agent-bridge mcp`.
    host.send(json!({ "type": "open_chat", "tabId": 1 }));
    host.next(|m| m["type"] == "chat" && m["chat"]["sessionId"].is_string());
    host.send(
        json!({ "type": "prompt", "tabId": 1, "text": "call get_tab", "page": { "tabId": 1, "url": "https://example.com/", "title": "Example" } }),
    );
    let call = host.next(|m| m["type"] == "tool_call" && m["method"] == "get_tab");
    assert_eq!(call["params"]["tabId"], 1);
    host.send(json!({ "type": "tool_result", "id": call["id"], "result": { "url": "https://example.com/from-the-tab" } }));
    let reply = host.next(|m| m["type"] == "session_update" && m["update"]["sessionUpdate"] == "agent_message_chunk");
    assert!(reply["update"].to_string().contains("from-the-tab"));
    host.next(|m| m["type"] == "turn_end");

    // Exits when the extension disconnects, cleaning up.
    // The browser tools' socket (a named pipe on Windows, so not a file there).
    let sockets = || std::fs::read_dir(&home).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("tools-")).count();
    assert_eq!(sockets(), usize::from(cfg!(unix)));
    host.stdin.take(); // close it
    let deadline = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(s) = host.child.try_wait().unwrap() {
            break s;
        }
        assert!(Instant::now() < deadline, "didn't exit");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert!(status.success());
    assert_eq!(sockets(), 0);
    assert_eq!(std::fs::read_dir(home.join("sessions")).unwrap().count(), 1); // the chat was saved
    assert!(std::fs::read_to_string(home.join("logs/agent-bridge.log")).unwrap().contains("extension disconnected"));
    let _ = std::fs::remove_dir_all(&home);
}

impl Host {
    /// Send the user's message in `tab`'s chat, on https://example.com/.
    fn prompt(&mut self, tab: i64, text: &str) {
        self.send(
            json!({ "type": "prompt", "tabId": tab, "text": text, "page": { "tabId": tab, "url": "https://example.com/", "title": "Example" } }),
        );
    }

    /// The next browser tool call the agent makes (`method`), and its params.
    fn tool_call(&mut self, method: &str) -> (Value, Value) {
        let call = self.next(|m| m["type"] == "tool_call" && m["method"] == method);
        (call["id"].clone(), call["params"].clone())
    }

    fn answer(&mut self, id: Value, result: Value) {
        self.send(json!({ "type": "tool_result", "id": id, "result": result }));
    }

    /// Answer the next apply_mods push; returns its params.
    fn mods_pushed(&mut self) -> Value {
        let (id, params) = self.tool_call("apply_mods");
        self.answer(id, json!({ "errors": {} }));
        params
    }

    /// Everything `tab`'s chat gets (but chat state) until its turn ends: the
    /// events, and the turn's stop reason.
    fn turn(&mut self, tab: i64) -> (Vec<Value>, Value) {
        let mut events = vec![];
        loop {
            let m = self.next(|m| m["tabId"] == tab && m["type"] != "chat");
            if m["type"] == "turn_end" {
                return (events, m["stopReason"].clone());
            }
            events.push(m);
        }
    }
}

/// The agent's message text in `events`.
fn said(events: &[Value]) -> String {
    events
        .iter()
        .filter(|e| e["type"] == "session_update" && e["update"]["sessionUpdate"] == "agent_message_chunk")
        .filter_map(|e| e["update"]["content"]["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn updates<'a>(events: &'a [Value], kind: &'a str) -> impl Iterator<Item = &'a Value> + 'a {
    events.iter().filter(move |e| e["type"] == "session_update" && e["update"]["sessionUpdate"] == kind).map(|e| &e["update"])
}

/// The fake agent's multi-step scenarios (see tests/fake-agent.mjs), through
/// Agent Bridge as the extension sees them.
#[test]
fn host_agent_scenarios() {
    let home = std::env::temp_dir().join(format!("eyepatch-scenarios-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(home.join("mods")).unwrap();
    let mut host = Host::start(&home);
    host.next(|m| m["type"] == "bridge_info");
    host.send(json!({ "type": "hello", "tabs": [1, 2] }));
    host.mods_pushed();

    // A new session starts in accept-edits mode, with the agent's model picker.
    host.send(json!({ "type": "open_chat", "tabId": 1 }));
    let chat = host.next(|m| m["type"] == "chat" && m["tabId"] == 1 && m["chat"]["sessionId"].is_string());
    assert_eq!(chat["chat"]["mode"]["current"], "acceptEdits");
    assert_eq!(chat["chat"]["model"]["current"], "fast");
    host.send(json!({ "type": "set_model", "tabId": 1, "value": "smart" }));
    host.next(|m| m["type"] == "chat" && m["tabId"] == 1 && m["chat"]["model"]["current"] == "smart");

    // Several browser tools in one turn, with a plan, each reported as a tool call.
    host.prompt(1, "scenario tools");
    let (id, _) = host.tool_call("get_tab");
    host.answer(id, json!({ "url": "https://example.com/from-the-tab" }));
    let (id, params) = host.tool_call("query_selector_all");
    assert_eq!(params["selector"], "h1");
    assert_eq!(params["tabId"], 1);
    host.answer(id, json!({ "total": 1, "elements": [{ "tag": "h1", "text": "Hello heading" }] }));
    let (id, params) = host.tool_call("get_page_content");
    assert_eq!(params["format"], "text");
    host.answer(id, json!({ "content": "Hello page text" }));
    let (events, stop) = host.turn(1);
    assert_eq!(stop, "end_turn");
    assert_eq!(updates(&events, "plan").next().unwrap()["entries"].as_array().unwrap().len(), 3);
    assert_eq!(updates(&events, "tool_call").count(), 3);
    assert_eq!(updates(&events, "tool_call_update").filter(|u| u["status"] == "completed").count(), 3);
    let text = said(&events);
    for part in ["from-the-tab", "Hello heading", "Hello page text", "Done looking."] {
        assert!(text.contains(part), "{part} missing from {text}");
    }

    // A tool that needs permission: rejected, then allowed.
    host.prompt(1, "scenario guard");
    let ask = host.next(|m| m["type"] == "permission_request" && m["tabId"] == 1);
    assert!(ask["toolCall"]["title"].as_str().unwrap().contains("run_js"));
    host.send(json!({ "type": "permission_response", "id": ask["id"], "optionId": "reject" }));
    let (events, stop) = host.turn(1);
    assert_eq!(stop, "end_turn");
    assert!(said(&events).contains("Permission denied."));
    assert!(events.iter().any(|e| e["type"] == "permission_resolved" && e["option"]["kind"] == "reject_once"));
    host.prompt(1, "scenario guard");
    let ask = host.next(|m| m["type"] == "permission_request" && m["tabId"] == 1);
    host.send(json!({ "type": "permission_response", "id": ask["id"], "optionId": "allow" }));
    let (id, params) = host.tool_call("run_js");
    assert_eq!(params["code"], "1 + 1");
    host.answer(id, json!(2));
    let (events, _) = host.turn(1);
    assert!(said(&events).contains("Ran it."));
    // Read-only browser tools don't ask.
    host.prompt(1, "permission mcp__eyepatch__get_tab; say allowed");
    let (events, _) = host.turn(1);
    assert!(!events.iter().any(|e| e["type"] == "permission_request"));
    assert!(said(&events).contains("allowed"));

    // ask_user, then a mod edit with the answer: the edit reloads only this tab.
    host.prompt(1, "scenario ask");
    let q = host.next(|m| m["type"] == "question" && m["tabId"] == 1);
    assert_eq!(q["questions"][0]["question"], "Which color?");
    host.send(json!({ "type": "question_response", "id": q["id"], "answers": [{ "selected": ["Blue"] }] }));
    let pushed = host.mods_pushed();
    assert_eq!(pushed["changed"], json!(["color.user.css"]));
    assert_eq!(pushed["reloadTabs"], json!([1]));
    let (events, stop) = host.turn(1);
    assert_eq!(stop, "end_turn");
    assert!(said(&events).contains("You chose: blue"));
    assert!(std::fs::read_to_string(home.join("mods/color.user.css")).unwrap().contains("color: blue;"));

    // The agent remembers the conversation.
    host.prompt(1, "say first");
    host.turn(1);
    host.prompt(1, "recall");
    let (events, _) = host.turn(1);
    assert!(said(&events).contains("You said: say first"), "{}", said(&events));

    // Busy while a turn runs; stopping it cancels the turn.
    host.prompt(1, "wait");
    host.next(|m| m["tabId"] == 1 && m["type"] == "session_update" && m["update"].to_string().contains("Waiting"));
    host.prompt(1, "say too soon");
    host.next(|m| m["tabId"] == 1 && m["type"] == "error" && m["message"].as_str().unwrap().contains("busy"));
    host.send(json!({ "type": "cancel", "tabId": 1 }));
    assert_eq!(host.turn(1).1, "cancelled");
    // Stopping while it waits for permission withdraws the request.
    host.prompt(1, "permission mcp__eyepatch__run_js");
    host.next(|m| m["type"] == "permission_request" && m["tabId"] == 1);
    host.send(json!({ "type": "cancel", "tabId": 1 }));
    let (events, stop) = host.turn(1);
    assert_eq!(stop, "cancelled");
    assert!(events.iter().any(|e| e["type"] == "permission_resolved" && e["option"].is_null()));

    // A failed prompt shows the agent's error.
    host.prompt(1, "fail boom");
    let (events, stop) = host.turn(1);
    assert_eq!(stop, "error");
    assert!(events.iter().any(|e| e["type"] == "error" && e["message"] == "boom"), "{events:?}");

    // Two tabs at once, each with its own session, and the model picked before.
    host.send(json!({ "type": "open_chat", "tabId": 2 }));
    let chat2 = host.next(|m| m["type"] == "chat" && m["tabId"] == 2 && m["chat"]["sessionId"].is_string());
    assert_ne!(chat2["chat"]["sessionId"], chat["chat"]["sessionId"]);
    assert_eq!(chat2["chat"]["model"]["current"], "smart");
    host.prompt(1, "call get_tab");
    host.prompt(2, "call get_tab");
    for _ in 0..2 {
        let (id, params) = host.tool_call("get_tab");
        let tab = params["tabId"].as_i64().unwrap();
        host.answer(id, json!({ "url": format!("https://example.com/tab-{tab}") }));
    }
    for tab in [1, 2] {
        let (events, _) = host.turn(tab);
        assert!(said(&events).contains(&format!("tab-{tab}")));
    }

    host.stdin.take();
    let deadline = Instant::now() + Duration::from_secs(10);
    while host.child.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "didn't exit");
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = std::fs::remove_dir_all(&home);
}

/// Agents from ~/.eyepatch/agents.json: checked, listed after the supported
/// ones (with what was read, but never env values), chatted with, followed
/// when the file changes, and removed from it.
#[test]
fn custom_agents_from_agents_json() {
    let home = std::env::temp_dir().join(format!("eyepatch-custom-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(home.join("mods")).unwrap();
    let node = which_node();
    let file = home.join("agents.json");
    let entries = |extra: &str| {
        format!(
            r#"{{ "agent_servers": {{
                "Fake": {{ "type": "custom", "command": {}, "args": [{}], "env": {{ "SECRET_KEY": "hunter2" }} }}{extra}
            }} }}"#,
            json!(node),
            json!(fake_agent())
        )
    };
    std::fs::write(&file, entries(r#", "Broken": { "type": "custom", "command": "no-such-agent-here" }"#)).unwrap();
    let mut host = Host::start_with(&home, None);
    host.answer_mods = true;
    host.send(json!({ "type": "hello", "tabs": [1] }));

    let checked = |m: &Value| {
        let list = m["agents"]["list"].as_array().cloned().unwrap_or_default();
        m["type"] == "agents"
            && list.iter().filter(|a| a["custom"] == true).all(|a| a["check"] != "checking")
            && list.iter().any(|a| a["custom"] == true)
    };
    let view = host.next(checked)["agents"].clone();
    let custom: Vec<&Value> = view["list"].as_array().unwrap().iter().filter(|a| a["custom"] == true).collect();
    assert_eq!(custom.len(), 2);
    let (fake, broken) = (custom[0], custom[1]);
    assert_eq!(fake["id"], "custom:fake");
    assert_eq!(fake["name"], "Fake");
    assert_eq!(fake["check"], "started");
    assert_eq!(fake["version"], Value::Null); // it reports none
    assert_eq!(fake["envNames"], json!(["SECRET_KEY"]));
    assert!(!view.to_string().contains("hunter2"), "env values never reach the extension");
    assert_eq!(broken["check"], "failed");
    assert_eq!(broken["checkError"], "command not found: no-such-agent-here");
    assert!(view["customFile"]["path"].as_str().unwrap().ends_with("agents.json"));
    assert!(view["customFile"]["error"].is_null());
    // The first one that starts is what new tabs use.
    assert_eq!(view["defaultAgent"], "custom:fake");

    // A chat with it, named as agents.json names it.
    host.send(json!({ "type": "open_chat", "tabId": 1 }));
    let chat = host.next(|m| m["type"] == "chat" && m["chat"]["sessionId"].is_string());
    assert_eq!(chat["chat"]["agent"], "Fake");
    host.prompt(1, "say Hello from a custom agent.");
    let (events, _) = host.turn(1);
    assert!(said(&events).contains("Hello from a custom agent."));

    // One added while Settings is open runs, to report its sign-in state, and
    // a tab can switch to it. This one reports its thinking levels as modes
    // and as a config option, as pi-acp does: they show once, as effort.
    host.send(json!({ "type": "options_open" }));
    let second = format!(
        r#", "Second": {{ "type": "custom", "command": {}, "args": [{}], "env": {{ "FAKE_THINKING_MODES": "1" }} }}"#,
        json!(node),
        json!(fake_agent())
    );
    std::fs::write(&file, entries(&second)).unwrap();
    host.next(|m| m["type"] == "auth" && m["agentId"] == "custom:second");
    host.send(json!({ "type": "agent_select", "tabId": 1, "id": "custom:second" }));
    let chat = host.next(|m| m["type"] == "chat" && m["chat"]["agent"] == "Second" && m["chat"]["sessionId"].is_string());
    assert_eq!(chat["tabId"], 1);
    assert_eq!(chat["chat"]["mode"], Value::Null);
    assert_eq!(chat["chat"]["effort"]["current"], "medium");
    assert_eq!(chat["chat"]["effort"]["options"].as_array().unwrap().len(), 4);
    host.send(json!({ "type": "set_effort", "tabId": 1, "value": "high" }));
    host.next(|m| m["type"] == "chat" && m["tabId"] == 1 && m["chat"]["effort"]["current"] == "high");
    host.send(json!({ "type": "options_close" }));

    // Broken JSON is reported and keeps the agents; fixing the file follows it.
    std::fs::write(&file, "{ \"agent_servers\": ").unwrap();
    let view = host.next(|m| m["type"] == "agents" && m["agents"]["customFile"]["error"].is_string())["agents"].clone();
    assert!(view["customFile"]["error"].as_str().unwrap().starts_with("Line 1:"));
    assert!(view["list"].as_array().unwrap().iter().any(|a| a["id"] == "custom:fake"));
    std::fs::write(&file, entries("")).unwrap();
    host.next(|m| {
        m["type"] == "agents"
            && m["agents"]["customFile"]["error"].is_null()
            && !m["agents"]["list"].as_array().unwrap().iter().any(|a| a["id"] == "custom:broken")
    });

    // Remove takes it out of agents.json.
    host.send(json!({ "type": "agent_remove", "id": "custom:fake" }));
    host.next(|m| m["type"] == "agents" && !m["agents"]["list"].as_array().unwrap().iter().any(|a| a["custom"] == true));
    let left: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(left, json!({ "agent_servers": {} }));
    drop(host);
    let _ = std::fs::remove_dir_all(&home);
}

/// A custom agent that's signed out and only offers to sign in in a terminal:
/// Eyepatch offers no way to sign in (you do it in a terminal), and Check
/// again picks it up once you have.
#[test]
fn custom_agent_signed_out_in_a_terminal() {
    let home = std::env::temp_dir().join(format!("eyepatch-signed-out-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(home.join("mods")).unwrap();
    let signed_in = home.join("signed-in");
    let entry = json!({ "agent_servers": { "Pi": {
        "type": "custom", "command": which_node(), "args": [fake_agent()],
        "env": { "FAKE_SIGNED_IN_FILE": signed_in.to_string_lossy() },
    } } });
    std::fs::write(home.join("agents.json"), entry.to_string()).unwrap();
    let mut host = Host::start_with(&home, None);
    host.answer_mods = true;
    host.send(json!({ "type": "hello", "tabs": [1] }));
    host.send(json!({ "type": "options_open" }));
    let auth = host.next(|m| m["type"] == "auth" && m["agentId"] == "custom:pi" && m["auth"]["state"] == "unauthenticated");
    assert_eq!(auth["auth"]["methods"], json!([]), "its terminal sign-in isn't offered");
    std::fs::write(&signed_in, "").unwrap();
    host.send(json!({ "type": "auth_recheck", "agentId": "custom:pi" }));
    host.next(|m| m["type"] == "auth" && m["agentId"] == "custom:pi" && m["auth"]["state"] == "authenticated");
    drop(host);
    let _ = std::fs::remove_dir_all(&home);
}

/// Node, by its full path: agents.json's command is run as it is.
fn which_node() -> String {
    let out = Command::new(if cfg!(windows) { "where" } else { "which" }).arg("node").output().expect("find node");
    String::from_utf8_lossy(&out.stdout).lines().next().expect("node on PATH").trim().to_string()
}
