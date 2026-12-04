//! Helpers for tests.

use std::future::Future;

/// Run a future on a single-threaded runtime inside a LocalSet, as Agent Bridge itself runs.
pub struct LocalTest;

impl LocalTest {
    pub fn run<F: Future>(fut: F) -> F::Output {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        tokio::task::LocalSet::new().block_on(&rt, fut)
    }
}

/// A tiny HTTP server on 127.0.0.1 (on its own thread), answering GETs with
/// `handler(path)` → (status, body). Returns its base URL.
#[cfg(unix)] // only the update tests use it, which are Unix-only
pub fn serve(handler: impl Fn(&str) -> (u16, Vec<u8>) + Send + 'static) -> String {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            if reader.read_line(&mut first).is_err() {
                continue;
            }
            // Skip the headers.
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
            }
            let path = first.split_whitespace().nth(1).unwrap_or("/").to_string();
            let (status, body) = handler(&path);
            let head = format!("HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&body);
        }
    });
    base
}
