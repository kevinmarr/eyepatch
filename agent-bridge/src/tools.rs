//! Serves the browser tools to agents. Each conversation gets a token and an
//! MCP server declaration for session/new: the agent starts
//! `eyepatch-agent-bridge mcp`, which connects here and presents its token,
//! and its tool calls run against that conversation's tab. Works with any ACP
//! agent (stdio MCP servers are required by ACP).

use std::cell::RefCell;
use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::rc::{Rc, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

use crate::config::{home, self_exe, username};
use crate::extension::CallResult;
use crate::ipc;
use crate::rpc::RpcConn;

/// Calls the extension for one tab: (method, args, timeout; None = no limit).
pub type BrowserCall = Rc<dyn Fn(String, Value, Option<Duration>) -> Pin<Box<dyn Future<Output = Result<CallResult, String>>>>>;

/// 48 random hex characters.
pub fn random_token() -> String {
    let mut bytes = [0u8; 24];
    getrandom::getrandom(&mut bytes).expect("no randomness");
    crate::http::hex(&bytes)
}

/// One per Agent Bridge process: several can run at once (one per Chrome
/// profile). Unix sockets have a short path limit (~104 bytes on macOS).
fn socket_path() -> PathBuf {
    let id = std::process::id();
    if cfg!(windows) {
        return PathBuf::from(format!(r"\\.\pipe\eyepatch-tools-{}-{id}", username()));
    }
    let in_home = home().join(format!("tools-{id}.sock"));
    if in_home.as_os_str().len() < 100 {
        return in_home;
    }
    #[cfg(unix)]
    let uid = unsafe { libc::getuid() };
    #[cfg(not(unix))]
    let uid = 0;
    std::env::temp_dir().join(format!("eyepatch-{uid}-{id}.sock"))
}

pub struct ToolServer {
    pub path: PathBuf,
    routes: RefCell<HashMap<String, BrowserCall>>,
    listener: RefCell<Option<ipc::Listener>>,
}

/// A conversation's route to the browser tools; removed when dropped.
pub struct ToolRoute {
    token: String,
    server: Weak<ToolServer>,
}

impl Drop for ToolRoute {
    fn drop(&mut self) {
        if let Some(s) = self.server.upgrade() {
            s.routes.borrow_mut().remove(&self.token);
        }
    }
}

impl ToolServer {
    pub fn listen() -> std::io::Result<Rc<ToolServer>> {
        let path = socket_path();
        let listener = ipc::Listener::bind(&path)?;
        let server = Rc::new(ToolServer { path, routes: RefCell::default(), listener: RefCell::new(None) });
        let weak = Rc::downgrade(&server);
        tokio::task::spawn_local(async move {
            let mut listener = listener;
            loop {
                let Ok(stream) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                };
                let Some(server) = weak.upgrade() else { break };
                tokio::task::spawn_local(server.accept(stream));
            }
        });
        Ok(server)
    }

    /// Remove the socket (Agent Bridge is exiting).
    pub fn close(&self) {
        if cfg!(unix) {
            let _ = std::fs::remove_file(&self.path);
        }
        if let Some(l) = self.listener.borrow().as_ref() {
            l.remove();
        }
    }

    /// Tools for one conversation: the MCP server to give the agent, and the
    /// route to drop when the conversation ends.
    pub fn register(self: &Rc<Self>, call: BrowserCall) -> (Value, ToolRoute) {
        let token = random_token();
        self.routes.borrow_mut().insert(token.clone(), call);
        let server = json!({
            "name": "eyepatch", // not "browser": some agents have their own tool by that name
            "command": self_exe(),
            "args": ["mcp"],
            "env": [
                { "name": "EYEPATCH_TOOLS_SOCKET", "value": self.path },
                { "name": "EYEPATCH_TOOLS_TOKEN", "value": token },
            ],
        });
        (server, ToolRoute { token, server: Rc::downgrade(self) })
    }

    async fn accept(self: Rc<Self>, stream: ipc::BoxStream) {
        {
            // The first line is the token; everything after it is MCP.
            let (read, write) = tokio::io::split(stream);
            let mut reader = BufReader::new(read);
            let mut head = Vec::new();
            let got = tokio::time::timeout(Duration::from_secs(10), (&mut reader).take(200).read_until(b'\n', &mut head)).await;
            if !matches!(got, Ok(Ok(_))) || !head.ends_with(b"\n") {
                return;
            }
            let token = String::from_utf8_lossy(&head).trim().to_string();
            let Some(call) = self.routes.borrow().get(&token).cloned() else { return };
            let conn = RpcConn::new(reader, write, crate::browser_tools::handler(call));
            conn.closed().await;
        }
    }
}

/// `eyepatch-agent-bridge mcp`: the browser tools' MCP server as the agent sees
/// it, a stdio server it starts for each conversation. It's only a pipe to the
/// Agent Bridge that started the agent: it connects to its socket, presents
/// the conversation's token, and passes MCP messages through both ways.
pub async fn run_mcp_proxy() -> i32 {
    let (Ok(socket), Ok(token)) = (std::env::var("EYEPATCH_TOOLS_SOCKET"), std::env::var("EYEPATCH_TOOLS_TOKEN")) else {
        eprintln!("Eyepatch browser tools: missing EYEPATCH_TOOLS_SOCKET or EYEPATCH_TOOLS_TOKEN");
        return 1;
    };
    match ipc::connect(std::path::Path::new(&socket)).await {
        Ok(stream) => {
            let _ = ipc::pipe_stdio(stream, format!("{token}\n").as_bytes()).await;
            0
        }
        Err(e) => {
            eprintln!("Eyepatch browser tools: can't reach Agent Bridge ({e})");
            1
        }
    }
}
