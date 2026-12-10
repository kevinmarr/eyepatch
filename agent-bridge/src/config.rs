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

// ---------- the profile ----------
// Each Chrome profile (or browser) has its own mods, their on/off state and
// @var values, mod updates and chats, under ~/.eyepatch/profiles/<id>. The
// extension makes up the id and sends it in its hello; until then there's no
// profile, and nothing reads or writes mods. Agents, their sign-in, Node and
// the download cache stay shared.

/// The profile this Agent Bridge serves.
#[derive(Clone, Debug, PartialEq)]
pub struct Profile {
    pub id: String,
    /// Where its mods are: the folder the user chose, or `profile_dir/mods`.
    pub mods_dir: PathBuf,
    /// Whether the user chose `mods_dir` (it isn't the default).
    pub custom: bool,
}

static PROFILE: std::sync::Mutex<Option<Profile>> = std::sync::Mutex::new(None);

/// A profile id as the extension makes them (random letters, digits and dashes).
pub fn is_profile_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn profile_dir_of(id: &str) -> PathBuf {
    home().join("profiles").join(id)
}

pub fn profile() -> Option<Profile> {
    let p = PROFILE.lock().unwrap().clone();
    if p.is_none() && cfg!(test) {
        return Some(Profile { id: "test-profile".into(), mods_dir: profile_dir_of("test-profile").join("mods"), custom: false });
    }
    p
}

pub fn set_profile(p: Profile) {
    *PROFILE.lock().unwrap() = Some(p);
}

/// The profile's own folder. Before the extension says which profile it is,
/// a folder that's never created, so nothing lands anywhere by mistake.
pub fn profile_dir() -> PathBuf {
    match profile() {
        Some(p) => profile_dir_of(&p.id),
        None => home().join("profiles").join(".none"),
    }
}

pub fn mods_dir() -> PathBuf {
    match profile() {
        Some(p) => p.mods_dir,
        None => profile_dir().join("mods"),
    }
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
