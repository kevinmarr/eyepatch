//! Local sockets: Unix domain sockets, or named pipes on Windows. Used for the
//! browser tools (agents → Agent Bridge) and the dev host shim (Chrome → dev
//! mode's Agent Bridge).

use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;

use tokio::io::{AsyncRead, AsyncWrite};

pub trait Stream: AsyncRead + AsyncWrite + Unpin {}
impl<T: AsyncRead + AsyncWrite + Unpin> Stream for T {}

pub type BoxStream = Pin<Box<dyn Stream>>;

#[cfg(unix)]
pub struct Listener {
    inner: tokio::net::UnixListener,
    path: PathBuf,
}

#[cfg(unix)]
impl Listener {
    /// Listen at `path`, replacing a socket left there by a process that died.
    /// Only this user can connect.
    pub fn bind(path: &Path) -> io::Result<Listener> {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::remove_file(path);
        let inner = tokio::net::UnixListener::bind(path)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        Ok(Listener { inner, path: path.to_path_buf() })
    }

    pub async fn accept(&mut self) -> io::Result<BoxStream> {
        let (s, _) = self.inner.accept().await?;
        Ok(Box::pin(s))
    }

    /// Remove the socket file.
    pub fn remove(&self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(unix)]
pub async fn connect(path: &Path) -> io::Result<BoxStream> {
    Ok(Box::pin(tokio::net::UnixStream::connect(path).await?))
}

#[cfg(windows)]
pub struct Listener {
    next: tokio::net::windows::named_pipe::NamedPipeServer,
    path: PathBuf,
}

#[cfg(windows)]
impl Listener {
    pub fn bind(path: &Path) -> io::Result<Listener> {
        use tokio::net::windows::named_pipe::ServerOptions;
        let next = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(path)?;
        Ok(Listener { next, path: path.to_path_buf() })
    }

    pub async fn accept(&mut self) -> io::Result<BoxStream> {
        use tokio::net::windows::named_pipe::ServerOptions;
        self.next.connect().await?;
        let fresh = ServerOptions::new().reject_remote_clients(true).create(&self.path)?;
        let connected = std::mem::replace(&mut self.next, fresh);
        Ok(Box::pin(connected))
    }

    pub fn remove(&self) {}
}

#[cfg(windows)]
pub async fn connect(path: &Path) -> io::Result<BoxStream> {
    use tokio::net::windows::named_pipe::ClientOptions;
    // All instances busy: wait a little for one to free up.
    for _ in 0..50 {
        match ClientOptions::new().open(path) {
            Ok(c) => return Ok(Box::pin(c)),
            Err(e) if e.raw_os_error() == Some(231) => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::TimedOut, "the pipe stayed busy"))
}

/// Pipe our stdin and stdout through `stream`, until either side closes.
/// `head` is written first (e.g. a token).
pub async fn pipe_stdio(stream: BoxStream, head: &[u8]) -> io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let (mut r, mut w) = tokio::io::split(stream);
    w.write_all(head).await?;
    let up = async move {
        let _ = tokio::io::copy(&mut tokio::io::stdin(), &mut w).await;
        let _ = w.shutdown().await;
        // stdin ended: the other side finishes up and closes, which ends `down`.
        std::future::pending::<()>().await
    };
    let down = async move {
        let mut out = tokio::io::stdout();
        let _ = tokio::io::copy(&mut r, &mut out).await;
        let _ = out.flush().await;
    };
    tokio::select! {
        _ = up => {}
        _ = down => {}
    }
    Ok(())
}
