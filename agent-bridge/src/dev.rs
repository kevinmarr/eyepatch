//! Development: Agent Bridge runs in a terminal (`cargo run -- dev`) instead of
//! being started by Chrome, so its logs are on screen and the extension
//! reloading itself doesn't stop it (or the agents). `install --dev` points
//! Chrome at the shim below, which pipes Chrome's native messaging to this
//! process over a local socket.

use std::io::Write;

use crate::config::{dev_socket, extension_dir, home};
use crate::ipc;
use crate::native_messaging::encode;

pub async fn run_dev_server() -> i32 {
    let bridge = match crate::bridge::start(true) {
        Ok(b) => b,
        Err(e) => {
            crate::error!("[dev] couldn't start: {e}");
            return 1;
        }
    };
    let socket = dev_socket();
    let mut listener = match ipc::Listener::bind(&socket) {
        Ok(l) => l,
        Err(e) => {
            crate::error!("[dev] couldn't listen at {}: {e}", socket.display());
            return 1;
        }
    };
    println!(
        "Eyepatch Agent Bridge (dev)
  socket     {}
  home       {}
  mods       {}
  extension  {} (reloads on change)
Chrome reaches this through the dev host (eyepatch-agent-bridge install --dev, once).",
        socket.display(),
        home().display(),
        crate::config::mods_dir().display(),
        extension_dir().display()
    );
    let extension = bridge.extension.clone();
    let serve = async move {
        loop {
            match listener.accept().await {
                // A newer shim (the extension reloaded) replaces the old one.
                Ok(stream) => {
                    let (r, w) = tokio::io::split(stream);
                    extension.attach(r, w);
                }
                Err(e) => crate::warn!("[dev] accept failed: {e}"),
            }
        }
    };
    tokio::select! {
        _ = serve => {}
        why = crate::stop_signal() => crate::info!("[dev] {why}; stopping"),
    }
    if cfg!(unix) {
        let _ = std::fs::remove_file(&socket);
    }
    bridge.shutdown().await;
    0
}

/// `eyepatch-agent-bridge shim`: what Chrome starts in dev mode. Passes native
/// messages through to the dev server. If it isn't running, tells the
/// extension so (it shows how to start it) and exits.
pub async fn run_shim() -> i32 {
    match ipc::connect(&dev_socket()).await {
        Ok(stream) => {
            let _ = ipc::pipe_stdio(stream, b"").await;
            0
        }
        Err(_) => {
            let mut out = std::io::stdout();
            let _ = out.write_all(&encode(&serde_json::json!({ "type": "dev_bridge_down" })));
            let _ = out.flush();
            1
        }
    }
}
