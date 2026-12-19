//! Eyepatch Agent Bridge. One executable, several modes:
//!
//!   (started by Chrome)      the native messaging host; Chrome passes the
//!                            caller's origin, chrome-extension://<id>/
//!   install [--dev]          register with every installed Chromium browser
//!   uninstall                uninstall: the registrations, this copy's
//!                            folder and ~/.eyepatch but for mods and chats
//!                            (only the registrations when run from source)
//!   dev                      run in this terminal for development
//!   mcp                      the browser tools' MCP server (agents start it)
//!   shim                     dev mode's host: a pipe to `dev`
//!   host                     the native messaging host, started by hand
//!   check-agent [<entry>]    check a custom agent's entry (or agents.json) starts
//!   print-env                this process's environment as JSON (custom_agents)

mod agent_process;
mod agents;
mod auth;
mod bridge;
mod browser_tools;
mod chats;
mod config;
mod custom_agents;
mod dev;
mod extension;
mod files;
mod git_shim;
mod http;
mod ipc;
mod log;
mod matching;
mod modfile;
mod mods;
mod mods_folder;
mod native_messaging;
mod node;
mod proc;
mod register;
mod rpc;
#[cfg(test)]
mod testing;
mod tools;
mod uninstall;
mod update;
mod updates;

use std::future::Future;
use std::path::PathBuf;

use config::{home, VERSION};

/// Resolves when the process is asked to stop, with why.
pub async fn stop_signal() -> &'static str {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
            return std::future::pending().await;
        };
        tokio::select! {
            _ = term.recv() => "SIGTERM",
            _ = int.recv() => "SIGINT",
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
        "Ctrl-C"
    }
}

async fn run_host() -> i32 {
    log::set_up(true);
    info!("[host] Agent Bridge {VERSION} started (pid {})", std::process::id());
    let bridge = match bridge::start(false) {
        Ok(b) => b,
        Err(e) => {
            error!("[host] couldn't start: {e}");
            return 1;
        }
    };
    let conn = bridge.extension.attach(tokio::io::stdin(), tokio::io::stdout());
    // Chrome closes our stdin when the extension disconnects (or Chrome quits).
    let why = tokio::select! {
        _ = conn.closed() => "extension disconnected",
        why = stop_signal() => why,
    };
    info!("[host] {why}; stopping");
    bridge.shutdown().await;
    0
}

fn usage() -> String {
    format!(
        "Eyepatch Agent Bridge {VERSION}

Runs coding agents for the Eyepatch Chrome extension, which starts it on
demand. To set it up, run:

  eyepatch-agent-bridge install     register with your Chromium-based browsers
  eyepatch-agent-bridge uninstall   uninstall Eyepatch Agent Bridge (your mods are kept)

To check a custom agent (in {}) starts the way Eyepatch runs it:

  eyepatch-agent-bridge check-agent '{{\"command\": \"...\", \"args\": [], \"env\": {{}}}}'
  eyepatch-agent-bridge check-agent                    every agent in that file

Data lives in {}.",
        custom_agents::file().display(),
        home().display()
    )
}

/// Run `fut` on a single thread (everything in Agent Bridge is on one).
fn block_on(fut: impl Future<Output = i32>) -> i32 {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("tokio runtime");
    let code = tokio::task::LocalSet::new().block_on(&rt, fut);
    // Without waiting for blocking reads: a read of stdin only ends when the
    // browser closes it, so a stop signal would otherwise leave us running.
    rt.shutdown_background();
    code
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map(String::as_str).unwrap_or("");
    let rest = &args[args.len().min(1)..];
    let option = |name: &str| rest.iter().position(|a| a == name).and_then(|i| rest.get(i + 1)).cloned();
    let code = match command {
        c if c.starts_with("chrome-extension://") || c == "host" => block_on(run_host()),
        "mcp" => block_on(tools::run_mcp_proxy()),
        "shim" => block_on(dev::run_shim()),
        "dev" => {
            log::set_up(false);
            block_on(dev::run_dev_server())
        }
        "install" => {
            let opts = register::InstallOptions { dev: rest.iter().any(|a| a == "--dev"), dir: option("--dir").map(PathBuf::from) };
            match register::install(opts) {
                Ok(_) => 0,
                Err(e) => {
                    eprintln!("Couldn't register: {e}");
                    1
                }
            }
        }
        "uninstall" => {
            if config::from_source() {
                register::uninstall();
            } else {
                uninstall::uninstall();
            }
            0
        }
        // Double-clicked on Windows (browsers always pass the extension's origin).
        "" if cfg!(windows) => register::setup(),
        "check-agent" => {
            log::quiet();
            block_on(custom_agents::run_check_command(rest.first().map(String::as_str)))
        }
        "print-env" => custom_agents::print_env(),
        "version" | "--version" => {
            println!("{VERSION}");
            0
        }
        c => {
            println!("{}", usage());
            i32::from(!matches!(c, "" | "help" | "--help"))
        }
    };
    std::process::exit(code);
}
