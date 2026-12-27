//! Agent Bridge's link to the extension's service worker. Normally there's one
//! connection for the life of the process (Chrome started us over native
//! messaging). In dev mode, connections come and go as the extension reloads,
//! and a new one replaces the old.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot, watch};

use crate::config::{from_source, TARGET, VERSION};
use crate::native_messaging::Connection;

/// What the rest of Agent Bridge hears from the extension.
pub enum Event {
    /// A message (other than answers to our browser calls).
    Message(Value),
    /// A new connection: send it the current state.
    Connected,
}

/// A browser call's result, and any warning the extension attached (e.g. the tab navigated).
pub struct CallResult {
    pub result: Value,
    pub warning: Option<String>,
}

struct Pending {
    tx: oneshot::Sender<Result<CallResult, String>>,
    /// The extension is waiting for the user to answer something first, which has no time limit.
    waiting: bool,
}

pub struct Extension {
    conn: RefCell<Option<(u64, Rc<Connection>)>>,
    conn_seq: Cell<u64>,
    pending: RefCell<HashMap<String, Pending>>,
    seq: Cell<u64>,
    /// How many mod applications are in progress; browser calls wait for none.
    holds: watch::Sender<usize>,
    events: mpsc::UnboundedSender<Event>,
}

/// While alive, browser calls wait (see Extension::hold_calls).
pub struct Hold(Rc<Extension>);

impl Drop for Hold {
    fn drop(&mut self) {
        self.0.holds.send_modify(|n| *n -= 1);
    }
}

impl Extension {
    pub fn new() -> (Rc<Extension>, mpsc::UnboundedReceiver<Event>) {
        let (events, rx) = mpsc::unbounded_channel();
        let ext = Rc::new(Extension {
            conn: RefCell::new(None),
            conn_seq: Cell::new(0),
            pending: RefCell::default(),
            seq: Cell::new(0),
            holds: watch::channel(0).0,
            events,
        });
        (ext, rx)
    }

    /// Use a new connection over `input`/`output`, replacing any other.
    pub fn attach(self: &Rc<Self>, input: impl AsyncRead + Unpin + 'static, output: impl AsyncWrite + Unpin + 'static) -> Rc<Connection> {
        let id = self.conn_seq.get() + 1;
        self.conn_seq.set(id);
        let weak = Rc::downgrade(self);
        let conn = Rc::new(Connection::new(input, output, move |msg| {
            if let Some(ext) = weak.upgrade() {
                if ext.current() == Some(id) {
                    ext.handle(msg);
                }
            }
        }));
        self.detach();
        *self.conn.borrow_mut() = Some((id, conn.clone()));
        crate::info!("[extension] connected");
        // Always the first message, and its shape never changes: the extension
        // checks the version before anything else (see BRIDGE_VERSION in
        // extension/background.js) and talks to no other version.
        conn.send(&json!({ "type": "bridge_info", "version": VERSION, "source": from_source(), "target": TARGET }));
        let weak = Rc::downgrade(self);
        let watched = conn.clone();
        tokio::task::spawn_local(async move {
            watched.closed().await;
            if let Some(ext) = weak.upgrade() {
                if ext.current() == Some(id) {
                    crate::info!("[extension] disconnected");
                    ext.detach();
                }
            }
        });
        let _ = self.events.send(Event::Connected);
        conn
    }

    fn current(&self) -> Option<u64> {
        self.conn.borrow().as_ref().map(|(id, _)| *id)
    }

    fn detach(&self) {
        self.conn.borrow_mut().take();
        // Dropping the senders fails the calls ("Extension disconnected").
        self.pending.borrow_mut().clear();
    }

    pub fn connected(&self) -> bool {
        self.conn.borrow().is_some()
    }

    pub fn send(&self, msg: Value) {
        let conn = self.conn.borrow().as_ref().map(|(_, c)| c.clone());
        if let Some(c) = conn {
            c.send(&msg);
        }
    }

    /// Hold browser calls until the returned guard is dropped. Used while mods
    /// are being applied (and tabs reloaded) so the agent never inspects a stale page.
    pub fn hold_calls(self: &Rc<Self>) -> Hold {
        self.holds.send_modify(|n| *n += 1);
        Hold(self.clone())
    }

    /// Ask the extension to do something in the browser and await the result.
    /// No timeout means waiting as long as it takes (e.g. for the user to
    /// switch tabs); the call still fails if the extension disconnects.
    pub async fn call(&self, method: &str, params: Value, timeout: Option<Duration>, skip_hold: bool) -> Result<CallResult, String> {
        if !skip_hold {
            let mut rx = self.holds.subscribe();
            let _ = rx.wait_for(|n| *n == 0).await;
        }
        if !self.connected() {
            return Err("Extension is not connected".into());
        }
        let id = format!("c{}", self.seq.get() + 1);
        self.seq.set(self.seq.get() + 1);
        let (tx, rx) = oneshot::channel();
        self.pending.borrow_mut().insert(id.clone(), Pending { tx, waiting: false });
        self.send(json!({ "type": "tool_call", "id": id, "method": method, "params": params }));
        let mut answer = std::pin::pin!(async { rx.await.unwrap_or_else(|_| Err("Extension disconnected".into())) });
        match timeout {
            None => answer.await,
            Some(t) => match tokio::time::timeout(t, answer.as_mut()).await {
                Ok(r) => r,
                Err(_) if self.pending.borrow().get(&id).is_some_and(|p| p.waiting) => answer.await,
                Err(_) => {
                    self.pending.borrow_mut().remove(&id);
                    Err(format!("Browser call {method} timed out"))
                }
            },
        }
    }

    fn handle(&self, msg: Value) {
        if msg["type"] == "tool_result" {
            let id = msg["id"].as_str().unwrap_or_default();
            let Some(Pending { tx, .. }) = self.pending.borrow_mut().remove(id) else { return };
            let result = match msg.get("error").and_then(Value::as_str) {
                Some(e) if !e.is_empty() => Err(e.to_string()),
                _ => Ok(CallResult {
                    result: msg.get("result").cloned().unwrap_or(Value::Null),
                    warning: msg.get("warning").and_then(Value::as_str).map(str::to_string),
                }),
            };
            let _ = tx.send(result);
            return;
        }
        if msg["type"] == "tool_waiting" {
            if let Some(p) = self.pending.borrow_mut().get_mut(msg["id"].as_str().unwrap_or_default()) {
                p.waiting = true;
            }
            return;
        }
        let _ = self.events.send(Event::Message(msg));
    }
}
