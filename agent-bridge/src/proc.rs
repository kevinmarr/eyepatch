//! Child processes: running a command to completion, and keeping one running
//! (agents, sign-in commands) with a way to stop it.

use std::path::Path;
use std::process::Stdio;

use tokio::process::{Child, Command};
use tokio::sync::{oneshot, watch};

/// Whether a process with this id is running.
#[cfg(unix)]
pub fn pid_alive(pid: u32) -> bool {
    // Signal 0 checks without sending anything; EPERM means it exists but isn't ours.
    let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
    r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
pub fn pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(h, &mut code) != 0;
        CloseHandle(h);
        ok && code == STILL_ACTIVE as u32
    }
}

/// Run a command; what it printed, if it exited with 0.
pub async fn run(cmd: impl AsRef<Path>, args: &[&str]) -> Result<(String, String), String> {
    let cmd = cmd.as_ref();
    let out = Command::new(cmd).args(args).stdin(Stdio::null()).output().await.map_err(|e| format!("couldn't run {}: {e}", name(cmd)))?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    if !out.status.success() {
        return Err(format!("{} exited with {}: {}", name(cmd), code(&out.status), last_lines(&stderr, 3)));
    }
    Ok((stdout, stderr))
}

pub fn name(cmd: &Path) -> String {
    cmd.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| cmd.display().to_string())
}

/// An exit status as a number, or the signal that ended it.
pub fn code(status: &std::process::ExitStatus) -> String {
    if let Some(c) = status.code() {
        return c.to_string();
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(sig) = status.signal() {
            return signal_name(sig);
        }
    }
    "?".into()
}

#[cfg(unix)]
fn signal_name(sig: i32) -> String {
    match sig {
        libc::SIGTERM => "SIGTERM".into(),
        libc::SIGKILL => "SIGKILL".into(),
        libc::SIGINT => "SIGINT".into(),
        libc::SIGSEGV => "SIGSEGV".into(),
        libc::SIGABRT => "SIGABRT".into(),
        n => format!("signal {n}"),
    }
}

/// The last `n` non-empty lines, joined with spaces.
pub fn last_lines(s: &str, n: usize) -> String {
    let lines: Vec<&str> = s.trim().lines().collect();
    lines[lines.len().saturating_sub(n)..].join(" ")
}

/// A running child process that can be asked to stop (SIGTERM on Unix, as
/// `kill` does) and waited on from anywhere.
pub struct Running {
    stop: Option<oneshot::Sender<()>>,
    exited: watch::Receiver<Option<String>>,
}

impl Running {
    /// Take ownership of `child` (whose pipes the caller has already taken).
    pub fn new(mut child: Child) -> Running {
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
        let (exit_tx, exited) = watch::channel(None);
        tokio::task::spawn_local(async move {
            let status = tokio::select! {
                s = child.wait() => s,
                _ = &mut stop_rx => {
                    terminate(&mut child);
                    child.wait().await
                }
            };
            let what = status.map(|s| code(&s)).unwrap_or_else(|e| e.to_string());
            let _ = exit_tx.send(Some(what));
        });
        Running { stop: Some(stop_tx), exited }
    }

    /// Ask it to stop (it may take a moment to exit).
    pub fn kill(&mut self) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(());
        }
    }

    pub fn has_exited(&self) -> bool {
        self.exited.borrow().is_some()
    }

    /// Wait for it to exit: its exit code, or the signal that ended it.
    pub fn exited(&self) -> impl std::future::Future<Output = String> + 'static {
        let mut rx = self.exited.clone();
        async move {
            let _ = rx.wait_for(|e| e.is_some()).await;
            let v = rx.borrow().clone();
            v.unwrap_or_default()
        }
    }
}

#[cfg(unix)]
fn terminate(child: &mut Child) {
    if let Some(pid) = child.id() {
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    }
}

#[cfg(windows)]
fn terminate(child: &mut Child) {
    let _ = child.start_kill();
}
