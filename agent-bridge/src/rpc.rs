//! JSON-RPC 2.0 over newline-delimited JSON: how ACP agents (on their stdio)
//! and MCP clients (the browser tools' socket) talk. Messages are kept as
//! plain JSON, so whatever an agent sends reaches the side panel unchanged.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fmt;
use std::rc::{Rc, Weak};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, watch};

pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INTERNAL_ERROR: i64 = -32603;

#[derive(Debug, Clone)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> RpcError {
        RpcError { code, message: message.into() }
    }
}

impl fmt::Display for RpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// A request or notification from the other side.
pub enum Incoming {
    Notification { method: String, params: Value },
    Request { method: String, params: Value, reply: Reply },
}

/// Answers one incoming request. Dropping it unanswered answers with an error.
pub struct Reply {
    conn: Weak<RpcConn>,
    id: Option<Value>,
    cancelled: watch::Receiver<bool>,
}

impl Reply {
    pub fn ok(mut self, result: Value) {
        if let (Some(conn), Some(id)) = (self.conn.upgrade(), self.id.take()) {
            conn.finish_incoming(&id);
            conn.write(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
        }
    }

    pub fn err(mut self, code: i64, message: &str) {
        if let (Some(conn), Some(id)) = (self.conn.upgrade(), self.id.take()) {
            conn.finish_incoming(&id);
            conn.write(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }));
        }
    }

    /// Resolves if the other side cancels the request or the connection closes.
    pub fn cancelled(&self) -> impl std::future::Future<Output = ()> + 'static {
        let mut rx = self.cancelled.clone();
        async move {
            let _ = rx.wait_for(|c| *c).await;
        }
    }
}

impl Drop for Reply {
    fn drop(&mut self) {
        if let (Some(conn), Some(id)) = (self.conn.upgrade(), self.id.take()) {
            conn.finish_incoming(&id);
            conn.write(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": INTERNAL_ERROR, "message": "No answer" } }));
        }
    }
}

type Pending = oneshot::Sender<Result<Value, RpcError>>;

pub struct RpcConn {
    out: RefCell<Option<mpsc::UnboundedSender<String>>>,
    pending: RefCell<HashMap<u64, Pending>>,
    incoming: RefCell<HashMap<String, watch::Sender<bool>>>,
    seq: Cell<u64>,
    closed: watch::Sender<bool>,
}

impl RpcConn {
    /// Talk over `input`/`output`; `handler` gets the other side's requests and notifications.
    pub fn new(
        input: impl AsyncRead + Unpin + 'static,
        mut output: impl AsyncWrite + Unpin + 'static,
        handler: impl Fn(Incoming) + 'static,
    ) -> Rc<RpcConn> {
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
        let conn = Rc::new(RpcConn {
            out: RefCell::new(Some(out_tx)),
            pending: RefCell::default(),
            incoming: RefCell::default(),
            seq: Cell::new(0),
            closed: watch::channel(false).0,
        });
        tokio::task::spawn_local(async move {
            while let Some(line) = out_rx.recv().await {
                if output.write_all(line.as_bytes()).await.is_err() || output.flush().await.is_err() {
                    break;
                }
            }
            let _ = output.shutdown().await;
        });
        let weak = Rc::downgrade(&conn);
        tokio::task::spawn_local(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Some(conn) = weak.upgrade() else { break };
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(line) else { continue };
                conn.dispatch(msg, &handler);
            }
            if let Some(conn) = weak.upgrade() {
                conn.close();
            }
        });
        conn
    }

    fn dispatch(self: &Rc<Self>, mut msg: Value, handler: &impl Fn(Incoming)) {
        let method = msg.get("method").and_then(Value::as_str).map(str::to_string);
        let id = msg.get("id").cloned().filter(|id| !id.is_null());
        let params = msg.get_mut("params").map(Value::take).unwrap_or(Value::Null);
        match (method, id) {
            (Some(method), Some(id)) => {
                let (tx, cancelled) = watch::channel(false);
                self.incoming.borrow_mut().insert(id.to_string(), tx);
                let reply = Reply { conn: Rc::downgrade(self), id: Some(id), cancelled };
                handler(Incoming::Request { method, params, reply });
            }
            (Some(method), None) => {
                if method == "$/cancel_request" {
                    if let Some(tx) = self.incoming.borrow().get(&params["requestId"].to_string()) {
                        let _ = tx.send(true);
                    }
                    return;
                }
                handler(Incoming::Notification { method, params });
            }
            (None, Some(id)) => {
                let Some(n) = id.as_u64() else { return };
                let Some(tx) = self.pending.borrow_mut().remove(&n) else { return };
                let result = match msg.get("error") {
                    Some(e) if !e.is_null() => Err(RpcError { code: e["code"].as_i64().unwrap_or(INTERNAL_ERROR), message: error_message(e) }),
                    _ => Ok(msg.get_mut("result").map(Value::take).unwrap_or(Value::Null)),
                };
                let _ = tx.send(result);
            }
            (None, None) => {}
        }
    }

    fn finish_incoming(&self, id: &Value) {
        self.incoming.borrow_mut().remove(&id.to_string());
    }

    fn write(&self, msg: Value) {
        if let Some(out) = self.out.borrow().as_ref() {
            let _ = out.send(format!("{msg}\n"));
        }
    }

    pub fn is_closed(&self) -> bool {
        *self.closed.borrow()
    }

    /// Send a request and wait for its answer.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        if self.is_closed() {
            return Err(RpcError::new(INTERNAL_ERROR, "The connection is closed"));
        }
        let id = self.seq.get() + 1;
        self.seq.set(id);
        let (tx, rx) = oneshot::channel();
        self.pending.borrow_mut().insert(id, tx);
        self.write(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        rx.await.unwrap_or_else(|_| Err(RpcError::new(INTERNAL_ERROR, "The connection closed")))
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.write(json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    /// Stop: pending requests fail, incoming ones count as cancelled, and the output closes.
    pub fn close(&self) {
        if self.closed.send_replace(true) {
            return;
        }
        self.out.borrow_mut().take();
        for (_, tx) in self.pending.borrow_mut().drain() {
            let _ = tx.send(Err(RpcError::new(INTERNAL_ERROR, "The connection closed")));
        }
        for (_, tx) in self.incoming.borrow_mut().drain() {
            let _ = tx.send(true);
        }
    }

    /// Resolves once the connection is closed (by either side).
    pub async fn closed(&self) {
        let mut rx = self.closed.subscribe();
        let _ = rx.wait_for(|c| *c).await;
    }
}

/// An error's message, with its details when the agent gave some.
fn error_message(e: &Value) -> String {
    let message = e["message"].as_str().unwrap_or("Error").to_string();
    match &e["data"] {
        Value::String(s) if !s.is_empty() && !message.contains(s.as_str()) => format!("{message}: {s}"),
        Value::Object(o) => match o.get("details").or_else(|| o.get("message")).and_then(Value::as_str) {
            Some(d) if !message.contains(d) => format!("{message}: {d}"),
            _ => message,
        },
        _ => message,
    }
}
