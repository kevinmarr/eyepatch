//! Paths and constants shared by every part of Agent Bridge.

use std::path::PathBuf;
use std::sync::OnceLock;

/// Cargo.toml's version. A build can be stamped with another (EYEPATCH_VERSION
/// at build time), for testing updates.
pub const VERSION: &str = match option_env!("EYEPATCH_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

/// The platform a release build is for, like darwin-arm64 or linux-x64 (set
/// with EYEPATCH_TARGET at build time by the release workflow). Builds without
/// it count as running from source: the extension accepts any version of
/// them, and they don't update themselves.
pub const TARGET: Option<&str> = option_env!("EYEPATCH_TARGET");

/// Whether this build is a development build (see TARGET).
pub fn from_source() -> bool {
    TARGET.is_none()
}

/// The native messaging host's name, as the extension passes it to connectNative.
pub const HOST_NAME: &str = "eyepatch.agent_bridge";

/// The extension allowed to start Agent Bridge. Fixed by the `key` in
/// extension/manifest.json, so the unpacked copy and the store copy share it.
pub const EXTENSION_ID: &str = "ilbbppjdddgjalodmdcmgdigaakgblpe";

/// The user's home folder.
pub fn user_home() -> PathBuf {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

pub fn username() -> String {
    std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" }).unwrap_or_else(|_| "user".into())
}

/// ~/.eyepatch, or EYEPATCH_HOME. Tests get a temporary one.
pub fn home() -> &'static PathBuf {
    static HOME: OnceLock<PathBuf> = OnceLock::new();
    HOME.get_or_init(|| {
        if let Some(h) = std::env::var_os("EYEPATCH_HOME") {
            return PathBuf::from(h);
        }
        if cfg!(test) {
            let dir = std::env::temp_dir().join(format!("eyepatch-test-home-{}", std::process::id()));
            std::fs::create_dir_all(&dir).ok();
            return dir;
        }
        user_home().join(".eyepatch")
    })
}

// ---------- the mods ----------
// Every browser and profile with Eyepatch shares one Agent Bridge install and
// one set of mods: their on/off state and @var values, mod updates and chats
// all live in ~/.eyepatch. Each browser profile runs its own copy of Agent
// Bridge, so files they change go through files.rs.

/// The mods folder the user chose in Settings: mods-folder.json { modsFolder }.
pub fn mods_folder_file() -> PathBuf {
    home().join("mods-folder.json")
}

pub fn default_mods_dir() -> PathBuf {
    home().join("mods")
}

/// The folder the user chose for their mods, if they did. Read each time,
/// since another browser's Agent Bridge may have changed it.
pub fn chosen_mods_dir() -> Option<PathBuf> {
    let text = std::fs::read_to_string(mods_folder_file()).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v["modsFolder"].as_str().map(PathBuf::from).filter(|p| p.is_absolute())
}

/// Where the mods are: the folder the user chose, or ~/.eyepatch/mods.
pub fn mods_dir() -> PathBuf {
    chosen_mods_dir().unwrap_or_else(default_mods_dir)
}

pub fn log_dir() -> PathBuf {
    home().join("logs")
}

/// The unpacked extension. In dev mode it's watched so the extension reloads itself on change.
pub fn extension_dir() -> PathBuf {
    std::env::var_os("EYEPATCH_EXTENSION_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../extension")))
}

/// Where dev mode's Agent Bridge listens for the dev host shim Chrome starts.
pub fn dev_socket() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(format!(r"\\.\pipe\eyepatch-dev-{}", username()))
    } else {
        home().join("dev.sock")
    }
}

/// This executable.
pub fn self_exe() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("eyepatch-agent-bridge"))
}

/// `~/…` for paths in the home folder, for showing to people.
pub fn tilde(p: &std::path::Path) -> String {
    let home = user_home();
    match p.strip_prefix(&home) {
        Ok(rest) if home.as_os_str().len() > 1 => format!("~{}{}", std::path::MAIN_SEPARATOR, rest.display()),
        _ => p.display().to_string(),
    }
}
