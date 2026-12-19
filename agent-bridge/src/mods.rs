//! The mods folder (see mods_folder.rs): loading mods (with their @require and @resource files),
//! their on/off state and @var values, importing, deleting, watching for
//! changes, and the guide that tells agents how to write mods.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use base64::Engine;
use md5::Md5;
use notify::{RecursiveMode, Watcher};
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256, Sha384, Sha512};
use tokio::sync::mpsc;

use crate::config::{home, mods_dir};
use crate::files::{locked, write_atomic};
use crate::http::{hex, sha256_hex};
pub use crate::modfile::Mod;
use crate::modfile::{parse_mod_file, parse_user_css_meta, parse_user_script_meta, CSS_EXT, JS_EXT};

fn state_file() -> PathBuf {
    home().join("mods-state.json")
}

fn cache_dir() -> PathBuf {
    home().join("cache")
}

fn trash_dir() -> PathBuf {
    home().join("trash")
}

/// A mod id: a file name directly in the mods dir.
fn id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^[a-z0-9][a-z0-9._-]*\.user\.(js|css)$").unwrap())
}

pub fn is_mod_id(id: &str) -> bool {
    id_re().is_match(id)
}

// ---------- on/off state ----------
// Kept outside the mod files so toggling never rewrites a script and doesn't
// travel with it when it's shared. UserCSS @var values the user changed live
// here too, so the file keeps its defaults.

#[derive(Default)]
struct State {
    disabled: Vec<String>,
    vars: Map<String, Value>,
}

impl State {
    fn vars_of(&self, id: &str) -> HashMap<String, String> {
        self.vars
            .get(id)
            .and_then(Value::as_object)
            .map(|o| o.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string()))).collect())
            .unwrap_or_default()
    }
}

fn read_state() -> State {
    let Ok(text) = std::fs::read_to_string(state_file()) else { return State::default() };
    let Ok(s) = serde_json::from_str::<Value>(&text) else { return State::default() };
    let disabled = s["disabled"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let mut vars = Map::new();
    if let Some(o) = s["vars"].as_object() {
        for (id, v) in o {
            let Some(v) = v.as_object() else { continue };
            let strings: Map<String, Value> = v.iter().filter(|(_, x)| x.is_string()).map(|(k, x)| (k.clone(), x.clone())).collect();
            vars.insert(id.clone(), Value::Object(strings));
        }
    }
    State { disabled, vars }
}

fn write_state(state: &State) -> Result<(), String> {
    let vars: Map<String, Value> =
        state.vars.iter().filter(|(_, v)| v.as_object().is_some_and(|o| !o.is_empty())).map(|(k, v)| (k.clone(), v.clone())).collect();
    let mut disabled = state.disabled.clone();
    disabled.sort();
    disabled.dedup();
    let mut out = json!({ "disabled": disabled });
    if !vars.is_empty() {
        out["vars"] = Value::Object(vars);
    }
    write_atomic(&state_file(), (serde_json::to_string_pretty(&out).unwrap() + "\n").as_bytes()).map_err(|e| e.to_string())
}

/// Change the state: `f` says whether it changed anything worth saving.
/// Other Agent Bridges sharing the file wait meanwhile (see files.rs).
fn change_state(f: impl FnOnce(&mut State) -> bool) -> Result<(), String> {
    locked(&state_file(), || {
        let mut state = read_state();
        if f(&mut state) {
            write_state(&state)?;
        }
        Ok(())
    })
}

/// Set a UserCSS mod's @var values (by name); None resets them all to the file's defaults.
pub fn set_mod_vars(id: &str, values: Option<HashMap<String, String>>) -> Result<(), String> {
    mod_path(id)?;
    change_state(|state| {
        match values {
            Some(values) => {
                let mut current = state.vars.get(id).and_then(Value::as_object).cloned().unwrap_or_default();
                for (k, v) in values {
                    current.insert(k, Value::String(v));
                }
                state.vars.insert(id.to_string(), Value::Object(current));
            }
            None => {
                state.vars.remove(id);
            }
        }
        true
    })
}

/// A mod's file was renamed (moving it into a folder that had one by its name):
/// its on/off state and @var values go with it.
pub fn rename_mod_state(from: &str, to: &str) -> Result<(), String> {
    change_state(|state| {
        let disabled = state.disabled.iter().any(|d| d == from);
        let vars = state.vars.remove(from);
        if !disabled && vars.is_none() {
            return false;
        }
        if disabled {
            state.disabled.retain(|d| d != from);
            state.disabled.push(to.to_string());
        }
        if let Some(v) = vars {
            state.vars.insert(to.to_string(), v);
        }
        true
    })
}

pub fn set_mod_enabled(id: &str, enabled: bool) -> Result<(), String> {
    mod_path(id)?;
    change_state(|state| {
        state.disabled.retain(|d| d != id);
        if !enabled {
            state.disabled.push(id.to_string());
        }
        true
    })
}

// ---------- loading ----------

fn mod_path(id: &str) -> Result<PathBuf, String> {
    if !is_mod_id(id) || Path::new(id).file_name().and_then(|n| n.to_str()) != Some(id) {
        return Err(format!("Bad mod id {id}"));
    }
    Ok(mods_dir().join(id))
}

/// The ids of the mods in `dir`, sorted.
pub fn mod_ids_in(dir: &Path) -> std::io::Result<Vec<String>> {
    let mut ids: Vec<String> = std::fs::read_dir(dir)?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_mod_id(n))
        .collect();
    ids.sort();
    Ok(ids)
}

/// Every mod in the mods dir. With `assets`, also downloads (or reads from the
/// cache) each script's @require and @resource files, which registering needs.
pub async fn load_mods(assets: bool) -> Result<Vec<Mod>, String> {
    // A chosen folder that isn't there (a disk that isn't plugged in): no mods until it's back.
    if !mods_dir().exists() {
        return Ok(vec![]);
    }
    let ids = mod_ids_in(&mods_dir()).map_err(|e| e.to_string())?;
    let state = read_state();
    let mut mods = Vec::new();
    for id in ids {
        let parsed =
            std::fs::read_to_string(mods_dir().join(&id)).map_err(|e| e.to_string()).map(|src| parse_mod_file(&id, &src, Some(&state.vars_of(&id))));
        let mut m = match parsed {
            Ok(m) => Mod { enabled: !state.disabled.contains(&id), ..m },
            Err(e) => {
                let css = id.ends_with(CSS_EXT);
                Mod {
                    kind: if css { "css" } else { "js" }.into(),
                    name: id.clone(),
                    run_at: "document_idle".into(),
                    world: "isolated".into(),
                    error: Some(e),
                    id: id.clone(),
                    ..Default::default()
                }
            }
        };
        if assets && m.error.is_none() && m.enabled {
            resolve_assets(&mut m).await;
        }
        mods.push(m);
    }
    Ok(mods)
}

// ---------- @require and @resource ----------

/// Fetch a URL once and keep it; versioned script URLs don't change.
async fn cached_fetch(url: &str) -> Result<(Vec<u8>, String), String> {
    let file = cache_dir().join(sha256_hex(url.as_bytes()));
    let info = file.with_extension("json");
    if let (Ok(body), Ok(meta)) = (std::fs::read(&file), std::fs::read_to_string(&info)) {
        if let Some(mime) = serde_json::from_str::<Value>(&meta).ok().and_then(|v| v["mimeType"].as_str().map(String::from)) {
            return Ok((body, mime));
        }
    }
    let lower = url.to_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("only http and https URLs are supported".into());
    }
    let res = crate::http::get(url, Some(Duration::from_secs(20)), &[]).await?;
    if !res.ok() {
        return Err(format!("HTTP {}", res.status));
    }
    let mime = res.content_type.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| "application/octet-stream".into());
    let _ = std::fs::create_dir_all(cache_dir());
    let _ = std::fs::write(&file, &res.body);
    let _ = std::fs::write(&info, json!({ "url": url, "mimeType": mime }).to_string());
    Ok((res.body, mime))
}

/// Check a `#sha256=…` (or md5/sha384/sha512, hex or base64) suffix, as Tampermonkey does.
fn check_integrity(url: &str, body: &[u8]) -> Result<(), String> {
    let Some((_, hash)) = url.split_once('#') else { return Ok(()) };
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)^(md5|sha256|sha384|sha512)[=-](.+)$").unwrap());
    for part in hash.split([',', ';']) {
        let Some(m) = re.captures(part.trim()) else { continue };
        let algo = m[1].to_lowercase();
        let digest: Vec<u8> = match algo.as_str() {
            "md5" => Md5::digest(body).to_vec(),
            "sha256" => Sha256::digest(body).to_vec(),
            "sha384" => Sha384::digest(body).to_vec(),
            _ => Sha512::digest(body).to_vec(),
        };
        let want = &m[2];
        let got = if want.chars().all(|c| c.is_ascii_hexdigit()) { hex(&digest) } else { base64::engine::general_purpose::STANDARD.encode(&digest) };
        if got.to_lowercase() != want.to_lowercase() {
            return Err(format!("{} doesn't match", &m[1]));
        }
    }
    Ok(())
}

async fn resolve_assets(m: &mut Mod) {
    if let Err(e) = try_resolve_assets(m).await {
        m.error = Some(e);
    }
}

async fn try_resolve_assets(m: &mut Mod) -> Result<(), String> {
    let mut requires = Vec::new();
    for url in m.require_urls.clone().unwrap_or_default() {
        let (body, _) = cached_fetch(&url).await.map_err(|e| format!("couldn't download @require {url}: {e}"))?;
        check_integrity(&url, &body)?;
        requires.push(String::from_utf8_lossy(&body).into_owned());
    }
    m.requires = Some(requires);
    let mut resources = Map::new();
    for (name, url) in m.resource_urls.clone().unwrap_or_default() {
        let url = url.as_str().unwrap_or_default().to_string();
        let (body, mime) = cached_fetch(&url).await.map_err(|e| format!("couldn't download @resource {name}: {e}"))?;
        check_integrity(&url, &body)?;
        resources.insert(name, json!({ "url": url, "mimeType": mime, "base64": base64::engine::general_purpose::STANDARD.encode(&body) }));
    }
    m.resources = Some(resources);
    Ok(())
}

// ---------- managing mods ----------

/// Open a mod's file to change it: in the app the system opens its file
/// type with, unless that's a browser (which only shows it), nothing, or
/// on Windows a script host (which would run it). Then in the system's text
/// editor: the app set for plain text.
pub fn open_mod(id: &str) -> Result<(), String> {
    let file = mod_path(id)?;
    if !file.exists() {
        return Err(format!("{} doesn't exist", file.display()));
    }
    // Asking the system about apps can take a moment: not on the bridge's thread.
    std::thread::spawn(move || launch(open_command(&file), &file));
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_command(file: &Path) -> std::process::Command {
    let mut c = std::process::Command::new("open");
    if !mac_has_editor_for(file) {
        c.arg("-t"); // the text editor: TextEdit unless another app is set for plain text
    }
    c.arg(file);
    c
}

/// Which app macOS opens a file with, as "none", "browser" or "app". A
/// browser is any app that opens web links.
#[cfg(target_os = "macos")]
const MAC_APP_FOR_FILE: &str = r#"
ObjC.import("AppKit");
function run(argv) {
  const ws = $.NSWorkspace.sharedWorkspace;
  const app = ws.URLForApplicationToOpenURL($.NSURL.fileURLWithPath(argv[0]));
  if (app.isNil()) return "none";
  const web = $.NSURL.URLWithString("https://example.com");
  const browsers = [];
  try { ObjC.unwrap(ws.URLsForApplicationsToOpenURL(web)).forEach((u) => browsers.push(u.path.js)); } catch (e) {} // macOS 12+
  const browser = ws.URLForApplicationToOpenURL(web);
  if (!browser.isNil()) browsers.push(browser.path.js);
  return browsers.includes(app.path.js) ? "browser" : "app";
}
"#;

/// Whether the app macOS opens a file with is one to change it in. If we can't tell: no.
#[cfg(target_os = "macos")]
fn mac_has_editor_for(file: &Path) -> bool {
    let out = std::process::Command::new("osascript").args(["-l", "JavaScript", "-e", MAC_APP_FOR_FILE]).arg(file).output();
    matches!(out, Ok(o) if o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "app")
}

#[cfg(windows)]
fn open_command(file: &Path) -> std::process::Command {
    use windows_sys::Win32::UI::Shell::ASSOCF_IS_PROTOCOL;
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let app = windows_program_for(&ext, 0);
    let name = app.as_ref().and_then(|p| p.file_stem()).map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let browser = windows_program_for("https", ASSOCF_IS_PROTOCOL);
    let editor = app.is_some() && app != browser && !["wscript", "cscript"].contains(&name.as_str());
    let program = if editor {
        app.unwrap()
    } else {
        // Notepad if nothing else is set (or it's the packaged Notepad, which has no plain path).
        windows_program_for(".txt", 0).filter(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("notepad"))
    };
    let mut c = std::process::Command::new(program);
    c.arg(file);
    c
}

/// The program that opens a file type (".css") or protocol ("https"), as
/// the user chose it (Settings' default apps included); None if there's none.
#[cfg(windows)]
fn windows_program_for(what: &str, flags: u32) -> Option<PathBuf> {
    use windows_sys::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE};
    let what: Vec<u16> = what.encode_utf16().chain(Some(0)).collect();
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    // IGNOREUNKNOWN: no app is an error, not the "Open with" dialog.
    let hr = unsafe {
        AssocQueryStringW(flags | ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE, what.as_ptr(), std::ptr::null(), buf.as_mut_ptr(), &mut len)
    };
    if hr != 0 || len == 0 {
        return None;
    }
    // len counts the terminating NUL.
    Some(PathBuf::from(String::from_utf16_lossy(&buf[..len as usize - 1])))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn open_command(file: &Path) -> std::process::Command {
    let query = |args: &[&str]| -> String {
        std::process::Command::new(args[0])
            .args(&args[1..])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    };
    // Linux can't say which apps open web links: the default browser, and the usual names.
    let looks_like_browser = |app: &str| {
        let app = app.to_ascii_lowercase();
        ["firefox", "chrom", "brave", "vivaldi", "opera", "edge", "epiphany", "librewolf", "zen"].iter().any(|b| app.contains(b))
    };
    let mime = query(&["xdg-mime", "query", "filetype", &file.to_string_lossy()]);
    let app = if mime.is_empty() { String::new() } else { query(&["xdg-mime", "query", "default", &mime]) };
    let browser = query(&["xdg-settings", "get", "default-web-browser"]);
    if app.is_empty() || app == browser || looks_like_browser(&app) {
        let editor = query(&["xdg-mime", "query", "default", "text/plain"]);
        if !editor.is_empty() && !looks_like_browser(&editor) && !query(&["sh", "-c", "command -v gtk-launch"]).is_empty() {
            let mut c = std::process::Command::new("gtk-launch");
            c.arg(editor.trim_end_matches(".desktop")).arg(file);
            return c;
        }
    }
    let mut c = std::process::Command::new("xdg-open");
    c.arg(file);
    c
}

/// Open the mods folder in Finder (or the system's file manager).
pub fn open_mods_folder() -> Result<(), String> {
    let dir = mods_dir();
    if !dir.is_dir() {
        return Err(format!("{} doesn't exist", dir.display()));
    }
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    let mut cmd = std::process::Command::new(program);
    cmd.arg(&dir);
    launch(cmd, &dir);
    Ok(())
}

/// Start a program that opens something, without waiting for it.
fn launch(mut cmd: std::process::Command, what: &Path) {
    // Explorer exits with 1 even when it worked, so only a failure to start counts.
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    match cmd.spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || child.wait());
        }
        Err(e) => crate::error!("[mods] couldn't open {}: {e}", what.display()),
    }
}

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Move a file, also to another disk (where renaming fails): copy, then remove.
pub fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    std::fs::copy(from, to)?;
    std::fs::remove_file(from)
}

/// A mod id's name and extension: ("foo", ".user.js").
pub fn split_id(id: &str) -> (&str, &str) {
    let ext = if id.ends_with(CSS_EXT) { CSS_EXT } else { JS_EXT };
    (&id[..id.len() - ext.len()], ext)
}

/// Delete a mod. Its file moves to ~/.eyepatch/trash, in case it's wanted back.
pub fn delete_mod(id: &str) -> Result<(), String> {
    let file = mod_path(id)?;
    std::fs::create_dir_all(trash_dir()).map_err(|e| e.to_string())?;
    let (base, ext) = split_id(id);
    move_file(&file, &trash_dir().join(format!("{base}-{}{ext}", now_ms()))).map_err(|e| e.to_string())?;
    change_state(|state| {
        let had = state.disabled.iter().any(|d| d == id) || state.vars.contains_key(id);
        state.vars.remove(id);
        state.disabled.retain(|d| d != id);
        had
    })
}

fn slug(s: &str) -> String {
    static A: OnceLock<Regex> = OnceLock::new();
    static B: OnceLock<Regex> = OnceLock::new();
    let a = A.get_or_init(|| Regex::new(r"[^a-z0-9._-]+").unwrap());
    let b = B.get_or_init(|| Regex::new(r"^[^a-z0-9]+|[-.]+$").unwrap());
    let s = a.replace_all(&s.to_lowercase(), "-").into_owned();
    let s = b.replace_all(&s, "").into_owned();
    s.chars().take(80).collect()
}

/// A free file name in `dir` for `base` + `ext`.
pub fn free_name_in(dir: &Path, base: &str, ext: &str) -> String {
    let mut n = 1;
    loop {
        let name = if n > 1 { format!("{base}-{n}{ext}") } else { format!("{base}{ext}") };
        if !dir.join(&name).exists() {
            return name;
        }
        n += 1;
    }
}

/// Add a userscript or UserCSS file (from a file the user picked, or a
/// .user.js URL they opened). Returns its id. The mods watcher applies it.
pub fn import_mod(file_name: &str, content: &str) -> Result<String, String> {
    let (ext, meta) = if let Some(m) = parse_user_script_meta(content) {
        (JS_EXT, m)
    } else if let Some(m) = parse_user_css_meta(content) {
        (CSS_EXT, m)
    } else {
        return Err("This isn't a userscript (// ==UserScript==) or a UserCSS style (/* ==UserStyle== */).".into());
    };
    static EXT1: OnceLock<Regex> = OnceLock::new();
    static EXT2: OnceLock<Regex> = OnceLock::new();
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    let base = EXT1.get_or_init(|| Regex::new(r"(?i)\.user\.(js|css)$").unwrap()).replace(base, "");
    let base = EXT2.get_or_init(|| Regex::new(r"(?i)\.(js|css)$").unwrap()).replace(&base, "");
    let from_file = slug(&base);
    let from_name = slug(meta.first("name").unwrap_or(""));
    let stem = [from_file, from_name].into_iter().find(|s| !s.is_empty()).unwrap_or_else(|| "imported".into());
    let id = free_name_in(&mods_dir(), &stem, ext);
    std::fs::write(mods_dir().join(&id), content).map_err(|e| e.to_string())?;
    Ok(id)
}

/// Forward file system events for `dir` to a channel of changed file names,
/// until the returned watcher is dropped.
fn watch(dir: &Path, recursive: bool) -> Option<(notify::RecommendedWatcher, mpsc::UnboundedReceiver<String>)> {
    let (tx, rx) = mpsc::unbounded_channel();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            // Reading a file is an event too (inotify), and mods are read on every change.
            if event.kind.is_access() {
                return;
            }
            for p in event.paths {
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
                let _ = tx.send(name);
            }
        }
    })
    .map_err(|e| crate::warn!("[mods] can't watch {}: {e}", dir.display()))
    .ok()?;
    let mode = if recursive { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive };
    if let Err(e) = watcher.watch(dir, mode) {
        crate::warn!("[mods] can't watch {}: {e}", dir.display());
        return None;
    }
    Some((watcher, rx))
}

/// Collect names from `rx` until it's quiet for `quiet`, then call back.
fn debounce(mut rx: mpsc::UnboundedReceiver<String>, quiet: Duration, keep: fn(&str) -> bool, on_change: impl Fn(Vec<String>) + 'static) {
    tokio::task::spawn_local(async move {
        while let Some(first) = rx.recv().await {
            let mut changed: Vec<String> = Vec::new();
            let mut add = |n: String| {
                if keep(&n) && !changed.contains(&n) {
                    changed.push(n);
                }
            };
            add(first);
            loop {
                match tokio::time::timeout(quiet, rx.recv()).await {
                    Ok(Some(n)) => add(n),
                    Ok(None) => return,
                    Err(_) => break,
                }
            }
            if !changed.is_empty() {
                on_change(changed);
            }
        }
    });
}

/// Watches a mods folder until dropped.
pub struct ModsWatcher(#[allow(dead_code)] notify::RecommendedWatcher);

/// Calls back with the ids of mods whose files in `dir` changed (debounced),
/// until the returned watcher is dropped.
pub fn watch_mods(dir: &Path, on_change: impl Fn(Vec<String>) + 'static) -> Option<ModsWatcher> {
    let (watcher, rx) = watch(dir, false)?;
    debounce(rx, Duration::from_millis(150), is_mod_id, on_change);
    Some(ModsWatcher(watcher))
}

/// Calls back (debounced) when the file `name` in `dir` changes (agents.json),
/// for as long as the process runs. Editors and agents often write a
/// temporary file and rename it over the old one; that's a change too.
pub fn watch_file(dir: &Path, name: &'static str, on_change: impl Fn() + 'static) {
    let Some((watcher, rx)) = watch(dir, false) else { return };
    Box::leak(Box::new(watcher));
    let (tx, filtered) = mpsc::unbounded_channel();
    tokio::task::spawn_local(async move {
        let mut rx = rx;
        while let Some(n) = rx.recv().await {
            if n == name && tx.send(n).is_err() {
                return;
            }
        }
    });
    debounce(filtered, Duration::from_millis(200), |_| true, move |_| on_change());
}

/// Open a file to change it, as `open_mod` does.
pub fn open_file(file: PathBuf) -> Result<(), String> {
    if !file.exists() {
        return Err(format!("{} doesn't exist", file.display()));
    }
    std::thread::spawn(move || launch(open_command(&file), &file));
    Ok(())
}

/// Calls back (debounced) when any file in `dir` changes.
pub fn watch_dir(dir: PathBuf, on_change: impl Fn() + 'static) {
    if !dir.exists() {
        return;
    }
    if let Some((watcher, rx)) = watch(&dir, true) {
        Box::leak(Box::new(watcher)); // for as long as the process runs
        debounce(rx, Duration::from_millis(200), |_| true, move |_| on_change());
    }
}

// ---------- the agent's guide ----------

/// Given to the agent as its system prompt (see `Chats::create_session`), so
/// CLAUDE.md and AGENTS.md in the mods folder are the user's own.
pub const AGENT_GUIDE: &str = include_str!("agent-guide.md");

/// SHA-256 of every guide earlier versions wrote to CLAUDE.md and AGENTS.md.
/// A copy that still matches one wasn't edited, so it's removed. Frozen: the
/// guide isn't written to disk anymore.
const WRITTEN_GUIDES: &[&str] = &[
    "cb6cbe6ec8c351af0fd19ca135c87551aa768090540eba15c7596edfd0605344",
    "51fada364d7deab7119ff67624836dd1e6944a197e391784500f515d100ee3b6",
    "580b340cb73a89959b39ec0001d5bb6ffdd8c0a8eb81d6a13fbd2762e3b00925",
    "d2d2b6e9fb1f5fde4645ded08c1db9db6b244174eadb6fd6d6ebf05f7c306538",
    "2d5b3a8ffc7b6832cde60670b56c7d4b21532d020d07d9042eb464cbf6976042",
    "819703b122469737ff147ff263c8edefabcdf042f9a17dab97867db43d022d34",
    "19d78dfd49d04b64c6091a5cabd46afe6d178d339ef1ba49b526dd51254ceaa7",
    "ccc3d6f47f51d489971c6f65091137078b625b22ca80cc4b392863e36925b413",
    "f7f01c09861da634f7c7b9908e4ff8af837e68902cb5daffc648d47ed08af868",
    "91c4d7b3fa2cf9d8309df09cb789beeddc0f024101662234ca0660e5c02debaa",
    "0b1f7712f24c94c0a07da6194e604bbf04f8eb8e4af26fa40ec32410a1ebf038",
    "6aca93baa8190da457494af950798fc923a0a37773b6171bbc5d94006832447d",
    "e01d88c2cfd7356d08866a288e564bd67318f4e339f9fc3e1cb679878159a0ae",
];

/// Create the mods folder if it's missing (and tidy it, as `tidy_mods_dir`).
#[cfg(test)]
pub fn ensure_mods_dir() -> std::io::Result<()> {
    let dir = mods_dir();
    std::fs::create_dir_all(&dir)?;
    tidy_mods_dir(&dir)
}

/// Remove the agent guides earlier versions wrote into the mods folder.
pub fn tidy_mods_dir(dir: &Path) -> std::io::Result<()> {
    for name in ["CLAUDE.md", "AGENTS.md"] {
        let path = dir.join(name);
        if std::fs::read(&path).is_ok_and(|body| WRITTEN_GUIDES.contains(&sha256_hex(&body).as_str())) {
            // Another tidy (a second bridge, or a parallel test) may have removed it first.
            match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integrity() {
        let body = b"hello";
        let sha = sha256_hex(body);
        assert!(check_integrity(&format!("https://x/a.js#sha256={sha}"), body).is_ok());
        assert!(check_integrity("https://x/a.js#sha256=abc", body).unwrap_err().contains("doesn't match"));
        let b64 = base64::engine::general_purpose::STANDARD.encode(Md5::digest(body));
        assert!(check_integrity(&format!("https://x/a.js#md5-{b64}"), body).is_ok());
        assert!(check_integrity("https://x/a.js", body).is_ok());
    }

    #[test]
    fn removes_only_unedited_guides() {
        let dir = mods_dir();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("CLAUDE.md"), "# My own notes\n").unwrap();
        std::fs::write(dir.join("AGENTS.md"), AGENT_GUIDE).unwrap();
        let shipped = WRITTEN_GUIDES.contains(&sha256_hex(AGENT_GUIDE.as_bytes()).as_str());
        ensure_mods_dir().unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(), "# My own notes\n");
        assert_eq!(dir.join("AGENTS.md").exists(), !shipped);
        let _ = std::fs::remove_file(dir.join("CLAUDE.md"));
        let _ = std::fs::remove_file(dir.join("AGENTS.md"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn load_toggle_vars_import_delete() {
        ensure_mods_dir().unwrap();
        let src = "/* ==UserStyle==\n@name Loader\n@var color accent \"Accent\" #ff0000\n==/UserStyle== */\na { color: var(--accent) }\n";
        let id = import_mod("Loader Test.user.css", src).unwrap();
        assert_eq!(id, "loader-test.user.css");
        set_mod_enabled(&id, false).unwrap();
        set_mod_vars(&id, Some([("accent".to_string(), "#00ff00".to_string())].into_iter().collect())).unwrap();
        let mods = load_mods(true).await.unwrap();
        let m = mods.iter().find(|m| m.id == id).unwrap();
        assert!(!m.enabled);
        assert!(m.sections.as_ref().unwrap()[0].css.contains("--accent: #00ff00;"));
        set_mod_enabled(&id, true).unwrap();
        set_mod_vars(&id, None).unwrap();
        let mods = load_mods(false).await.unwrap();
        let m = mods.iter().find(|m| m.id == id).unwrap();
        assert!(m.enabled);
        assert!(m.sections.as_ref().unwrap()[0].css.contains("--accent: #ff0000;"));
        assert!(import_mod("x.txt", "hello").is_err());
        delete_mod(&id).unwrap();
        assert!(!mods_dir().join(&id).exists());
        assert!(set_mod_enabled("../x.user.js", true).is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn watch_reports_changed_mods() {
        ensure_mods_dir().unwrap();
        let local = tokio::task::LocalSet::new();
        local
            .run_until(async {
                let (tx, mut rx) = mpsc::unbounded_channel();
                let _watcher = watch_mods(&mods_dir(), move |ids| {
                    let _ = tx.send(ids);
                });
                tokio::time::sleep(Duration::from_millis(100)).await;
                std::fs::write(mods_dir().join("watched.user.js"), "x").unwrap();
                std::fs::write(mods_dir().join("not-a-mod.txt"), "x").unwrap();
                let ids = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
                assert!(ids.contains(&"watched.user.js".to_string()), "{ids:?}");
                assert!(!ids.iter().any(|i| i == "not-a-mod.txt"));
                // Reading a mod (as loading mods does after every change) isn't a change.
                std::fs::read(mods_dir().join("watched.user.js")).unwrap();
                let deadline = tokio::time::Instant::now() + Duration::from_millis(600);
                while let Ok(Some(ids)) = tokio::time::timeout_at(deadline, rx.recv()).await {
                    assert!(!ids.contains(&"watched.user.js".to_string()), "a read was reported: {ids:?}");
                }
                std::fs::remove_file(mods_dir().join("watched.user.js")).unwrap();
                std::fs::remove_file(mods_dir().join("not-a-mod.txt")).unwrap();
            })
            .await;
    }

    #[test]
    fn slugs_and_ids() {
        assert_eq!(slug("My Cool Script!"), "my-cool-script");
        assert_eq!(slug("--x.."), "x");
        assert!(is_mod_id("a-b.user.js"));
        assert!(!is_mod_id("../a.user.js"));
        assert!(mod_path("../x.user.js").is_err());
    }
}
