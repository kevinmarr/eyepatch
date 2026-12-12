//! Updates for mods that came from the web. Userscripts and UserCSS styles
//! name where newer versions are (`@updateURL`, `@downloadURL`); a mod
//! installed from a URL also remembers that URL. Agent Bridge checks them
//! once a day and when Settings opens (see `check_is_due`), and Settings
//! offers each newer version.
//!
//! A mod someone changed (the agent or the user) stops getting offers: we
//! keep a hash of the file as it was installed or last updated, and an
//! update would throw their changes away.

use std::cell::Cell;
use std::cmp::Ordering;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde_json::{json, Map, Value};
use tokio::sync::Mutex;

use crate::config::{home, mods_dir};
use crate::files::{locked, write_atomic};
use crate::http::sha256_hex;
use crate::modfile::{parse_user_css_meta, parse_user_script_meta, Meta, CSS_EXT};

const DAY_MS: f64 = 24.0 * 60.0 * 60.0 * 1000.0;

fn state_file() -> PathBuf {
    home().join("mod-updates.json")
}

/// mod-updates.json: { installed: {id: {sha256, source?}}, available: {id: {version, url}}, errors: {id: message}, checked: [id], lastCheck }.
struct State {
    installed: Map<String, Value>,
    /// The mods the last check looked at.
    checked: Vec<Value>,
    available: Map<String, Value>,
    errors: Map<String, Value>,
    last_check: f64,
}

impl State {
    fn sha_of(&self, id: &str) -> Option<&str> {
        self.installed.get(id).and_then(|i| i["sha256"].as_str())
    }

    fn source_of(&self, id: &str) -> Option<String> {
        self.installed.get(id).and_then(|i| i["source"].as_str()).map(String::from)
    }
}

fn read_state() -> State {
    let s: Value = std::fs::read_to_string(state_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let obj = |k: &str| s[k].as_object().cloned().unwrap_or_default();
    State {
        installed: obj("installed"),
        checked: s["checked"].as_array().cloned().unwrap_or_default(),
        available: obj("available"),
        errors: obj("errors"),
        last_check: s["lastCheck"].as_f64().unwrap_or(0.0),
    }
}

fn write_state(s: &State) -> Result<(), String> {
    let out = json!({ "installed": s.installed, "checked": s.checked, "available": s.available, "errors": s.errors, "lastCheck": s.last_check });
    write_atomic(&state_file(), (serde_json::to_string_pretty(&out).unwrap() + "\n").as_bytes()).map_err(|e| e.to_string())
}

/// Read-modify-write one at a time: in this Agent Bridge, then among all of
/// them (see files.rs).
static WRITING: Mutex<()> = Mutex::const_new(());

async fn update_state<T>(f: impl FnOnce(&mut State) -> T) -> Result<T, String> {
    let _guard = WRITING.lock().await;
    locked(&state_file(), || {
        let mut s = read_state();
        let out = f(&mut s);
        write_state(&s)?;
        Ok(out)
    })
}

/// A mod's file was renamed: what's known about where it came from goes with it.
pub async fn rename_installed(from: &str, to: &str) -> Result<(), String> {
    update_state(|s| {
        for map in [&mut s.installed, &mut s.available, &mut s.errors] {
            if let Some(v) = map.remove(from) {
                map.insert(to.to_string(), v);
            }
        }
        for id in &mut s.checked {
            if id == from {
                *id = json!(to);
            }
        }
    })
    .await
}

fn meta_of(id: &str, src: &str) -> Option<Meta> {
    if id.ends_with(CSS_EXT) {
        parse_user_css_meta(src)
    } else {
        parse_user_script_meta(src)
    }
}

fn first(meta: Option<&Meta>, key: &str) -> Option<String> {
    meta?.first(key).map(str::trim).filter(|v| !v.is_empty()).map(String::from)
}

/// Only https, and http to this computer (for testing).
fn allowed_url(u: Option<&str>) -> Option<String> {
    let url = url::Url::parse(u?).ok()?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() == "https" || (url.scheme() == "http" && local) {
        Some(url.to_string())
    } else {
        None
    }
}

/// Where to look for a newer version (the header, or the small .meta.js), and where to get it.
fn sources(meta: Option<&Meta>, source: Option<&str>) -> (Option<String>, Option<String>) {
    let update = allowed_url(first(meta, "updateURL").as_deref());
    let download = allowed_url(first(meta, "downloadURL").as_deref());
    let source = allowed_url(source);
    // Greasy Fork's @updateURL is the header only; the script is at .user.js.
    static META_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let meta_re = META_RE.get_or_init(|| Regex::new(r"\.meta\.(js|css)$").unwrap());
    let full = download
        .or_else(|| update.as_ref().map(|u| if meta_re.is_match(u) { meta_re.replace(u, ".user.$1").into_owned() } else { u.clone() }))
        .or(source);
    (update.or_else(|| full.clone()), full)
}

/// Ordering of dotted versions, part by part (numbers as numbers).
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let pa: Vec<&str> = a.split(['.', '+', '-']).collect();
    let pb: Vec<&str> = b.split(['.', '+', '-']).collect();
    for i in 0..pa.len().max(pb.len()) {
        let x = pa.get(i).copied().unwrap_or("0");
        let y = pb.get(i).copied().unwrap_or("0");
        let num = |s: &str| if !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()) { s.parse::<f64>().ok() } else { None };
        let c = match (num(x), num(y)) {
            (Some(nx), Some(ny)) => nx.partial_cmp(&ny).unwrap_or(Ordering::Equal),
            _ => x.cmp(y),
        };
        if c != Ordering::Equal {
            return c;
        }
    }
    Ordering::Equal
}

async fn fetch_text(url: &str) -> Result<String, String> {
    let res = crate::http::get(url, Some(Duration::from_secs(20)), &[("cache-control", "no-cache")]).await?;
    if !res.ok() {
        return Err(format!("HTTP {}", res.status));
    }
    Ok(res.text())
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// A mod was installed or updated from the web (or imported from a file): remember it as is.
pub async fn record_installed(id: &str, content: &str, source: Option<&str>) -> Result<(), String> {
    let mut entry = json!({ "sha256": sha256_hex(content.as_bytes()) });
    if allowed_url(source).is_some() {
        entry["source"] = json!(source);
    }
    update_state(|s| {
        s.installed.insert(id.to_string(), entry);
        s.available.remove(id);
        s.errors.remove(id);
    })
    .await
}

/// A mod was deleted.
pub async fn forget_installed(id: &str) -> Result<(), String> {
    update_state(|s| {
        s.installed.remove(id);
        s.available.remove(id);
        s.errors.remove(id);
    })
    .await
}

fn mod_files() -> Vec<(String, String)> {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\.user\.(js|css)$").unwrap());
    let mut out: Vec<(String, String)> = std::fs::read_dir(mods_dir())
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| re.is_match(n))
                .map(|n| {
                    let content = std::fs::read_to_string(mods_dir().join(&n)).unwrap_or_default();
                    (n, content)
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

thread_local! {
    static CHECKING: Cell<bool> = const { Cell::new(false) };
}

/// What Settings shows: each updatable mod's state, as `{ mods, checking, lastCheck }`.
pub async fn updates_view() -> Result<Value, String> {
    let files = mod_files();
    update_state(|s| {
        let mut mods = Map::new();
        for (id, content) in &files {
            let meta = meta_of(id, content);
            if sources(meta.as_ref(), s.source_of(id).as_deref()).0.is_none() {
                continue;
            }
            let sha = sha256_hex(content.as_bytes());
            // A mod from before Eyepatch kept hashes: take it as it is now.
            if !s.installed.contains_key(id) {
                s.installed.insert(id.clone(), json!({ "sha256": sha }));
            }
            if s.sha_of(id) != Some(sha.as_str()) {
                mods.insert(id.clone(), json!({ "edited": true }));
                continue;
            }
            let current = first(meta.as_ref(), "version").unwrap_or_else(|| "0".into());
            let mut entry = Map::new();
            if let Some(v) = s.available.get(id).and_then(|a| a["version"].as_str()) {
                if compare_versions(v, &current) == Ordering::Greater {
                    entry.insert("version".into(), json!(v));
                }
            }
            if let Some(e) = s.errors.get(id) {
                entry.insert("error".into(), e.clone());
            }
            mods.insert(id.clone(), Value::Object(entry));
        }
        s.installed.retain(|id, _| files.iter().any(|(f, _)| f == id));
        let last = if s.last_check > 0.0 { json!(s.last_check) } else { Value::Null };
        json!({ "mods": mods, "checking": CHECKING.with(Cell::get), "lastCheck": last })
    })
    .await
}

/// Look for newer versions of every updatable mod nobody has edited.
pub async fn check_for_updates(on_change: Rc<dyn Fn()>) {
    if CHECKING.with(Cell::get) {
        return;
    }
    CHECKING.with(|c| c.set(true));
    on_change();
    let files = mod_files();
    let state = read_state();
    let mut found = Map::new();
    let mut errors = Map::new();
    let mut checked = Vec::new();
    for (id, content) in &files {
        let meta = meta_of(id, content);
        let (check, download) = sources(meta.as_ref(), state.source_of(id).as_deref());
        let (Some(check), Some(download)) = (check, download) else { continue };
        checked.push(json!(id));
        if state.sha_of(id).is_some_and(|sha| sha != sha256_hex(content.as_bytes())) {
            continue;
        }
        match fetch_text(&check).await {
            Ok(text) => {
                let latest = meta_of(id, &text);
                let Some(version) = first(latest.as_ref(), "version") else { continue }; // nothing to compare
                let current = first(meta.as_ref(), "version").unwrap_or_else(|| "0".into());
                if compare_versions(&version, &current) == Ordering::Greater {
                    found.insert(id.clone(), json!({ "version": version, "url": download }));
                }
            }
            Err(e) => {
                errors.insert(id.clone(), json!(e));
            }
        }
    }
    let saved = update_state(|s| {
        s.available = found;
        s.errors = errors;
        s.checked = checked;
        s.last_check = now_ms();
    })
    .await;
    if let Err(e) = saved {
        crate::warn!("[updates] {e}");
    }
    CHECKING.with(|c| c.set(false));
    on_change();
}

/// Install the newer version found for a mod. The mods watcher applies it.
pub async fn apply_update(id: &str) -> Result<(), String> {
    if !crate::mods::is_mod_id(id) {
        return Err(format!("Bad mod id {id}"));
    }
    let file = mods_dir().join(id);
    let content = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
    let s = read_state();
    let Some(url) = s.available.get(id).and_then(|a| a["url"].as_str()).map(String::from) else {
        return Err("No update for this mod".into());
    };
    if s.sha_of(id).is_some_and(|sha| sha != sha256_hex(content.as_bytes())) {
        return Err("It was changed since it was installed, so it isn't updated".into());
    }
    let next = fetch_text(&url).await?;
    let Some(meta) = meta_of(id, &next) else {
        return Err(format!("The update isn't a {}", if id.ends_with(CSS_EXT) { "UserCSS style" } else { "userscript" }));
    };
    // Same script: same @namespace if it had one, else the same @name.
    let old = meta_of(id, &content);
    let same = match first(old.as_ref(), "namespace") {
        Some(ns) => Some(ns) == first(Some(&meta), "namespace"),
        None => first(old.as_ref(), "name") == first(Some(&meta), "name"),
    };
    if !same {
        return Err("The update is a different script (its @name or @namespace changed)".into());
    }
    std::fs::write(&file, &next).map_err(|e| e.to_string())?;
    record_installed(id, &next, s.source_of(id).as_deref()).await
}

/// Check once a day, from when Agent Bridge starts.
/// Whether the last check is older than `max_age_ms` (Settings opening checks again then).
/// Whether to check when Settings opens: the last check is older than
/// `max_age_ms`, or a mod that can be updated has come since.
pub fn check_is_due(max_age_ms: f64) -> bool {
    let state = read_state();
    now_ms() - state.last_check > max_age_ms
        || mod_files().iter().any(|(id, content)| {
            let (check, download) = sources(meta_of(id, content).as_ref(), state.source_of(id).as_deref());
            check.is_some() && download.is_some() && !state.checked.iter().any(|c| c == id)
        })
}

pub fn schedule_update_checks(on_change: Rc<dyn Fn()>) {
    tokio::task::spawn_local(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            // Every Agent Bridge on the computer runs this; the first one due checks for all.
            if now_ms() - read_state().last_check > DAY_MS {
                check_for_updates(on_change.clone()).await;
            }
            tokio::time::sleep(Duration::from_secs(60 * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::sync::{Arc, Mutex as StdMutex};

    #[test]
    fn compare() {
        assert_eq!(compare_versions("1.2.10", "1.2.9"), Ordering::Greater);
        assert_eq!(compare_versions("1.2", "1.2.0"), Ordering::Equal);
        assert_eq!(compare_versions("2", "10"), Ordering::Less);
        assert_eq!(compare_versions("1.0.0-beta", "1.0.0-alpha"), Ordering::Greater);
    }

    fn script(version: &str, extra: &str) -> String {
        format!("// ==UserScript==\n// @name Updatable\n// @namespace test\n// @version {version}\n// @match https://x.com/*\n{extra}// ==/UserScript==\nconsole.log({version:?});\n")
    }

    /// A tiny HTTP server: serves s.meta.js, s.user.js (version `latest`) and other.user.js.
    fn serve(latest: Arc<StdMutex<String>>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                loop {
                    let mut h = String::new();
                    if reader.read_line(&mut h).unwrap() == 0 || h == "\r\n" {
                        break;
                    }
                }
                let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                let v = latest.lock().unwrap().clone();
                let (status, body) = match path.as_str() {
                    "/s.meta.js" => ("200 OK", script(&v, "").split("// ==/UserScript==").next().unwrap().to_string() + "// ==/UserScript==\n"),
                    "/s.user.js" => ("200 OK", script(&v, "")),
                    "/other.user.js" => {
                        ("200 OK", script("9", "").replace("@name Updatable", "@name Other").replace("@namespace test", "@namespace other"))
                    }
                    _ => ("404 Not Found", "nope".to_string()),
                };
                let mut s = stream;
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        format!("http://127.0.0.1:{}", addr.port())
    }

    // One test, run in order: the steps share mod-updates.json.
    #[tokio::test(flavor = "current_thread")]
    async fn updates() {
        let latest = Arc::new(StdMutex::new("1.1".to_string()));
        let base = serve(latest.clone());
        std::fs::create_dir_all(mods_dir()).unwrap();
        let noop: Rc<dyn Fn()> = Rc::new(|| {});
        let view = || async { updates_view().await.unwrap()["mods"].clone() };

        // An update is found, applied, and not offered once the file is edited.
        let id = "updatable.user.js";
        let file = mods_dir().join(id);
        let v1 = script("1.0", &format!("// @updateURL {base}/s.meta.js\n"));
        std::fs::write(&file, &v1).unwrap();
        record_installed(id, &v1, None).await.unwrap();
        check_for_updates(noop.clone()).await;
        assert_eq!(view().await[id], json!({ "version": "1.1" }));
        apply_update(id).await.unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), script("1.1", ""));
        assert!(view().await.get(id).is_none()); // the new file has no @updateURL…
                                                 // …but it was installed from a URL, so updates come from there.
        record_installed(id, &script("1.1", ""), Some(&format!("{base}/s.user.js"))).await.unwrap();
        *latest.lock().unwrap() = "1.2".into();
        check_for_updates(noop.clone()).await;
        assert_eq!(view().await[id], json!({ "version": "1.2" }));
        std::fs::write(&file, script("1.1", "") + "// my change\n").unwrap();
        assert_eq!(view().await[id], json!({ "edited": true }));
        assert!(apply_update(id).await.unwrap_err().contains("changed"));
        std::fs::remove_file(&file).unwrap();

        // An update that's a different script isn't installed.
        let id = "swap.user.js";
        let v1 = script("1.0", &format!("// @downloadURL {base}/other.user.js\n"));
        std::fs::write(mods_dir().join(id), &v1).unwrap();
        record_installed(id, &v1, None).await.unwrap();
        check_for_updates(noop.clone()).await;
        assert_eq!(view().await[id]["version"], "9");
        assert!(apply_update(id).await.unwrap_err().contains("different script"));
        std::fs::remove_file(mods_dir().join(id)).unwrap();

        // Plain http update URLs (other than this computer) are ignored.
        let id = "insecure.user.js";
        std::fs::write(mods_dir().join(id), script("1.0", "// @updateURL http://example.com/s.meta.js\n")).unwrap();
        assert!(view().await.get(id).is_none());
        std::fs::remove_file(mods_dir().join(id)).unwrap();
    }
}
