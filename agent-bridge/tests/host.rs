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
        let agent = format!("node {}", Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-agent.mjs").display());
        let mut child = Command::new(env!("CARGO_BIN_EXE_eyepatch-agent-bridge"))
            .arg(ORIGIN)
            .env("EYEPATCH_HOME", home)
            .env("EYEPATCH_AGENT", agent)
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

    // Pushes the profile's mods once it says which profile it is, chunked
    // when too big for one message. The mods from before profiles move to the
    // first profile that connects.
    host.send(json!({ "type": "hello", "tabs": [1], "profileId": "test-profile-1" }));
    let call = host.next(|m| m["type"] == "tool_call" && m["method"] == "apply_mods");
    let mods = call["params"]["mods"].as_array().unwrap();
    assert_eq!(mods.iter().map(|m| m["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["big.user.css"]);
    assert!(call["params"]["mods"].to_string().len() > 1024 * 1024);
    assert!(host.max_frame < 1024 * 1024);
    host.send(json!({ "type": "tool_result", "id": call["id"], "result": { "errors": {} } }));
    let profile = home.join("profiles/test-profile-1");
    assert!(profile.join("mods/big.user.css").exists());
    assert!(!home.join("mods").exists());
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
    assert!(!profile.join("mods/big.user.css").exists());
    assert!(std::fs::read_to_string(profile.join("profile.json")).unwrap().contains("elsewhere"));

    host.next(|m| m["type"] == "options_event" && m["event"]["type"] == "mods_folder_done" && m["event"]["error"].is_null());

    // Back to the default folder, mods and all.
    host.send(json!({ "type": "mods_folder_default" }));
    let folder = host.next(|m| m["type"] == "mods_folder");
    assert_eq!(folder["folder"]["custom"], false);
    let call = host.next(|m| m["type"] == "tool_call" && m["method"] == "apply_mods");
    assert_eq!(call["params"]["mods"].as_array().unwrap().len(), 2);
    host.send(json!({ "type": "tool_result", "id": call["id"], "result": { "errors": {} } }));
    assert!(!profile.join("profile.json").exists());
    assert!(profile.join("mods/big-2.user.css").exists() && profile.join("mods/big.user.css").exists());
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
    let reply = host.next(|m| m["type"] == "session_update");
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
    assert_eq!(std::fs::read_dir(profile.join("sessions")).unwrap().count(), 1); // the chat was saved
    assert_eq!(std::fs::read_dir(home.join("profiles")).unwrap().count(), 1); // nothing was written before the hello
    assert!(std::fs::read_to_string(home.join("logs/agent-bridge.log")).unwrap().contains("extension disconnected"));
    let _ = std::fs::remove_dir_all(&home);
}
