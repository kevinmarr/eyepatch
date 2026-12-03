//! Chrome's native messaging wire format: each message is a 32-bit length in
//! native byte order (little-endian on every platform we run on) followed by
//! that many bytes of UTF-8 JSON.
//!
//! Chrome refuses messages over 1 MB from the host, so larger ones are sent as
//! a series of `{ type: "chunk", id, last, data }` messages, each carrying a
//! slice of the JSON text, which the extension joins and parses
//! (extension/background.js). Messages the other way can be up to 64 MB.

use std::cell::Cell;
use std::rc::Rc;

use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, watch};

/// Bytes of JSON per chunk: even with every character escaped again inside the
/// chunk message, it stays well under 1 MB.
pub const CHUNK_BYTES: usize = 250_000;

/// Frame one message.
pub fn encode(msg: &Value) -> Vec<u8> {
    frame(serde_json::to_string(msg).unwrap_or_default().as_bytes())
}

fn frame(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + body.len());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(body);
    out
}

thread_local! {
    static CHUNK_SEQ: Cell<u64> = const { Cell::new(0) };
}

/// Frame a message to Chrome, split into chunks if it's too big for one.
pub fn encode_for_chrome(msg: &Value) -> Vec<Vec<u8>> {
    let json = serde_json::to_string(msg).unwrap_or_default();
    if json.len() <= CHUNK_BYTES {
        return vec![frame(json.as_bytes())];
    }
    let id = format!(
        "k{}",
        CHUNK_SEQ.with(|s| {
            s.set(s.get() + 1);
            s.get()
        })
    );
    let mut frames = Vec::new();
    let mut start = 0;
    while start < json.len() {
        let mut end = (start + CHUNK_BYTES).min(json.len());
        while !json.is_char_boundary(end) {
            end -= 1;
        }
        let chunk = json!({ "type": "chunk", "id": id, "last": end == json.len(), "data": &json[start..end] });
        frames.push(encode(&chunk));
        start = end;
    }
    frames
}

/// Turns a byte stream back into messages.
#[derive(Default)]
pub struct Decoder {
    buf: Vec<u8>,
}

impl Decoder {
    /// Add bytes; returns the messages completed by them.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Value> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        let mut at = 0;
        while self.buf.len() - at >= 4 {
            let len = u32::from_le_bytes(self.buf[at..at + 4].try_into().unwrap()) as usize;
            if self.buf.len() - at - 4 < len {
                break;
            }
            // Not JSON: skip it.
            if let Ok(v) = serde_json::from_slice(&self.buf[at + 4..at + 4 + len]) {
                out.push(v);
            }
            at += 4 + len;
        }
        self.buf.drain(..at);
        out
    }
}

/// A connection to the extension: messages in (to a channel), messages out.
/// Over stdio when Chrome started us, or over a local socket in dev mode
/// (where Chrome starts a shim that pipes its stdio to the socket).
pub struct Connection {
    out: mpsc::UnboundedSender<Vec<u8>>,
    open: Rc<Cell<bool>>,
    closed: watch::Receiver<bool>,
}

impl Connection {
    /// Read messages from `input` (each passed to `on_message`) and write to `output`.
    pub fn new(
        input: impl AsyncRead + Unpin + 'static,
        mut output: impl AsyncWrite + Unpin + 'static,
        on_message: impl Fn(Value) + 'static,
    ) -> Connection {
        let (out, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let open = Rc::new(Cell::new(true));
        let (closed_tx, closed) = watch::channel(false);
        tokio::task::spawn_local(async move {
            while let Some(bytes) = out_rx.recv().await {
                if output.write_all(&bytes).await.is_err() || output.flush().await.is_err() {
                    break;
                }
            }
        });
        let reading = open.clone();
        tokio::task::spawn_local(async move {
            let mut input = input;
            let mut decoder = Decoder::default();
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match input.read(&mut buf).await {
                    Ok(0) | Err(_) => break, // a broken pipe is the same as closing
                    Ok(n) => {
                        for msg in decoder.push(&buf[..n]) {
                            on_message(msg);
                        }
                    }
                }
            }
            reading.set(false);
            let _ = closed_tx.send(true);
        });
        Connection { out, open, closed }
    }

    pub fn send(&self, msg: &Value) {
        if !self.open.get() {
            return;
        }
        for f in encode_for_chrome(msg) {
            if self.out.send(f).is_err() {
                self.open.set(false);
                return;
            }
        }
    }

    /// Resolves when the other end goes away.
    pub async fn closed(&self) {
        let mut rx = self.closed.clone();
        let _ = rx.wait_for(|c| *c).await;
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Joins chunked messages (the counterpart of encode_for_chrome).
    #[derive(Default)]
    pub struct Unchunker {
        parts: std::collections::HashMap<String, String>,
    }

    impl Unchunker {
        pub fn take(&mut self, msg: Value) -> Option<Value> {
            if msg["type"] != "chunk" {
                return Some(msg);
            }
            let id = msg["id"].as_str().unwrap_or_default().to_string();
            let part = self.parts.entry(id.clone()).or_default();
            part.push_str(msg["data"].as_str().unwrap_or_default());
            if msg["last"] != true {
                return None;
            }
            let all = self.parts.remove(&id).unwrap();
            serde_json::from_str(&all).ok()
        }
    }

    #[test]
    fn a_message_survives_being_split_at_any_byte() {
        let msg = json!({ "type": "hi", "text": "héllo ✓ 👋", "n": [1, 2, 3] });
        let bytes = encode(&msg);
        assert_eq!(u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize, bytes.len() - 4);
        for cut in 0..=bytes.len() {
            let mut d = Decoder::default();
            let mut got = d.push(&bytes[..cut]);
            got.extend(d.push(&bytes[cut..]));
            assert_eq!(got, vec![msg.clone()]);
        }
    }

    #[test]
    fn several_messages_in_one_read() {
        let mut d = Decoder::default();
        let mut both = encode(&json!({ "a": 1 }));
        both.extend(encode(&json!({ "b": 2 })));
        assert_eq!(d.push(&both), vec![json!({ "a": 1 }), json!({ "b": 2 })]);
    }

    #[test]
    fn big_messages_are_chunked_under_chromes_limit_and_rejoined() {
        // Worst case for size: multi-byte characters and characters JSON escapes.
        let msg = json!({ "type": "apply_mods", "body": "é\"✓👋\u{1}".repeat(300_000), "more": "x".repeat(CHUNK_BYTES) });
        let frames = encode_for_chrome(&msg);
        assert!(frames.len() > 1);
        for f in &frames {
            assert!(f.len() < 1024 * 1024, "{}", f.len());
        }
        let mut d = Decoder::default();
        let mut u = Unchunker::default();
        let got: Vec<Value> = frames.iter().flat_map(|f| d.push(f)).filter_map(|m| u.take(m)).collect();
        assert_eq!(got, vec![msg]);
    }

    #[test]
    fn small_messages_arent_chunked() {
        assert_eq!(encode_for_chrome(&json!({ "type": "ping" })).len(), 1);
    }
}
