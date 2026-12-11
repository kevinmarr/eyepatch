//! The profile Agent Bridge serves (see config.rs) and its mods folder: the
//! default one or one the user chose, changing it, and the folder dialog.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::config::{home, profile, profile_dir_of, set_profile, tilde, Profile};
use crate::modfile::{parse_user_css_meta, parse_user_script_meta};
use crate::mods::{free_name_in, mod_ids_in, move_file, rename_mod_state, split_id, tidy_mods_dir};
use crate::updates::rename_installed;

/// profile.json: { modsFolder? } (absent: the default folder).
fn settings_file(id: &str) -> PathBuf {
    profile_dir_of(id).join("profile.json")
}

fn default_mods_dir(id: &str) -> PathBuf {
    profile_dir_of(id).join("mods")
}

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// The profile `id`, as it was left: its folder is created if it's the
/// default one, and never if the user chose it (it may be on a disk that
/// isn't there right now). With `adopt`, a profile seen for the first time
/// takes over the mods of profiles whose Eyepatch was removed (see
/// `adopt_abandoned`).
pub fn open(id: &str, adopt: bool) -> Profile {
    if adopt && !profile_dir_of(id).exists() {
        adopt_abandoned(&home().join("profiles"), id);
    }
    migrate_from_before_profiles(&profile_dir_of(id));
    let _ = std::fs::create_dir_all(profile_dir_of(id));
    let chosen = std::fs::read_to_string(settings_file(id))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["modsFolder"].as_str().map(PathBuf::from))
        .filter(|p| p.is_absolute());
    let p = match chosen {
        Some(dir) => Profile { id: id.into(), mods_dir: dir, custom: true },
        None => Profile { id: id.into(), mods_dir: default_mods_dir(id), custom: false },
    };
    if !p.custom {
        if let Err(e) = std::fs::create_dir_all(&p.mods_dir) {
            crate::error!("[profile] can't create {}: {e}", p.mods_dir.display());
        }
    }
    if p.mods_dir.is_dir() {
        let _ = tidy_mods_dir(&p.mods_dir);
    }
    crate::info!("[profile] {id}: mods in {}", p.mods_dir.display());
    p
}

/// Eyepatch was reinstalled: removing it erased its profile id, so the new
/// install has a new one, and the old profile's mods would seem gone. The
/// caller has checked that no other browser profile has Eyepatch, so every
/// other profile here was abandoned. The one with mods used last becomes `id`
/// (its mods, chats, settings and chosen folder); the others' mods move into it,
/// renamed if their names are taken, and those profiles are deleted. One
/// whose mods are in a folder the user chose is left alone.
fn adopt_abandoned(profiles: &Path, id: &str) {
    // A chosen folder counts as having mods (it may be on a disk that isn't there).
    let has_mods = |p: &Path| p.join("profile.json").exists() || mod_ids_in(&p.join("mods")).is_ok_and(|ids| !ids.is_empty());
    let mut old: Vec<(bool, std::time::SystemTime, PathBuf)> = std::fs::read_dir(profiles)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()) && !e.file_name().to_string_lossy().starts_with('.') && e.file_name() != id)
        .map(|e| (has_mods(&e.path()), e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
        .collect();
    if old.is_empty() {
        return;
    }
    old.sort();
    let (_, _, last) = old.pop().unwrap();
    let to = profiles.join(id);
    if let Err(e) = std::fs::rename(&last, &to) {
        crate::error!("[profile] couldn't take over {}: {e}", last.display());
        return;
    }
    crate::info!("[profile] {id}: took over {} (Eyepatch was reinstalled)", last.display());
    if to.join("profile.json").exists() {
        return; // its mods are in a folder the user chose; leave the rest where they are
    }
    let mods = to.join("mods");
    for (_, _, other) in old {
        if other.join("profile.json").exists() {
            continue;
        }
        let from = other.join("mods");
        let ids = mod_ids_in(&from).unwrap_or_default();
        let _ = std::fs::create_dir_all(&mods);
        let moved = ids.iter().all(|m| {
            let name = if mods.join(m).exists() {
                let (base, ext) = split_id(m);
                free_name_in(&mods, base, ext)
            } else {
                m.clone()
            };
            move_file(&from.join(m), &mods.join(name)).is_ok()
        });
        if moved {
            crate::info!("[profile] {id}: took over the mods of {}", other.display());
            let _ = std::fs::remove_dir_all(&other);
        }
    }
}

/// TEMPORARY: delete once everyone has run it. Before profiles, every profile
/// shared ~/.eyepatch/mods, mods-state.json, mod-updates.json and sessions.
/// The first profile to connect afterwards takes them; others start empty.
fn migrate_from_before_profiles(to: &Path) {
    let old = home().join("mods");
    if to.exists() || !old.is_dir() {
        return;
    }
    if std::fs::create_dir_all(to).is_err() {
        return;
    }
    // Several Agent Bridges can start at once: whichever moves the mods takes the rest.
    if std::fs::rename(&old, to.join("mods")).is_err() {
        return;
    }
    for name in ["mods-state.json", "mod-updates.json", "sessions"] {
        let _ = std::fs::rename(home().join(name), to.join(name));
    }
    crate::info!("[profile] moved the mods from before profiles into {}", to.display());
}

/// What Settings shows about the mods folder.
pub fn folder_view() -> Value {
    match profile() {
        Some(p) => json!({ "path": p.mods_dir, "display": tilde(&p.mods_dir), "custom": p.custom, "missing": !p.mods_dir.is_dir() }),
        None => Value::Null,
    }
}

/// Use `to` for this profile's mods (None: the default folder), moving the
/// current folder's mods into it: they're the user's mods wherever they are.
/// A mod whose name is taken there gets a free one. Returns the ids of the
/// mods in both folders, which all changed as far as the browser is concerned.
pub async fn change_folder(to: Option<PathBuf>) -> Result<Vec<String>, String> {
    let p = profile().ok_or("No profile")?;
    let default = default_mods_dir(&p.id);
    let target = match to {
        Some(dir) if !dir.is_absolute() || !dir.is_dir() => return Err(format!("{} isn’t a folder.", tilde(&dir))),
        Some(dir) => dir,
        None => {
            std::fs::create_dir_all(&default).map_err(|e| e.to_string())?;
            default.clone()
        }
    };
    let mut changed = mod_ids_in(&p.mods_dir).unwrap_or_default();
    if !same_dir(&p.mods_dir, &target) {
        move_mods_into(&p.mods_dir, &target, &changed).await?;
    }
    let custom = !same_dir(&target, &default);
    let file = settings_file(&p.id);
    if custom {
        let text = serde_json::to_string_pretty(&json!({ "modsFolder": target })).unwrap() + "\n";
        std::fs::write(&file, text).map_err(|e| e.to_string())?;
    } else if file.exists() {
        std::fs::remove_file(&file).map_err(|e| e.to_string())?;
    }
    let _ = tidy_mods_dir(&target);
    crate::info!("[profile] {}: mods now in {}", p.id, target.display());
    let mods_dir = if custom { target } else { default };
    for id in mod_ids_in(&mods_dir).unwrap_or_default() {
        if !changed.contains(&id) {
            changed.push(id);
        }
    }
    set_profile(Profile { mods_dir, custom, ..p });
    Ok(changed)
}

/// Move the mods `ids` from `from` into `to`, renaming any whose name is
/// taken there (their state goes with them). All or nothing: if one can't be
/// moved, the ones already moved go back.
async fn move_mods_into(from: &Path, to: &Path, ids: &[String]) -> Result<(), String> {
    let mut moved: Vec<(String, String)> = Vec::new(); // (id, name in `to`)
    let mut failure = None;
    for id in ids {
        let name = if to.join(id).exists() {
            let (base, ext) = split_id(id);
            free_name_in(to, base, ext)
        } else {
            id.clone()
        };
        if let Err(e) = move_file(&from.join(id), &to.join(&name)) {
            failure = Some(format!("Couldn’t move {}: {e}", mod_name(from, id)));
            break;
        }
        moved.push((id.clone(), name));
    }
    if let Some(e) = failure {
        for (id, name) in moved.iter().rev() {
            let _ = move_file(&to.join(name), &from.join(id));
        }
        return Err(e);
    }
    for (id, name) in moved.iter().filter(|(id, name)| id != name) {
        rename_mod_state(id, name)?;
        rename_installed(id, name).await?;
    }
    Ok(())
}

/// A mod's @name, as Settings shows it, or its file name.
fn mod_name(dir: &Path, id: &str) -> String {
    let src = std::fs::read_to_string(dir.join(id)).unwrap_or_default();
    let meta = if id.ends_with(".user.css") { parse_user_css_meta(&src) } else { parse_user_script_meta(&src) };
    meta.and_then(|m| m.first("name").map(str::trim).filter(|n| !n.is_empty()).map(String::from)).unwrap_or_else(|| id.to_string())
}

// ---------- the folder dialog ----------
// The system's own, shown by Agent Bridge: the extension can't learn a real
// path from Chrome's folder picker.

const PROMPT: &str = "Choose a folder for your mods";

/// Ask for a folder, starting in `start`. None if the dialog was cancelled.
pub async fn pick_folder(start: &Path) -> Result<Option<PathBuf>, String> {
    // For tests, which can't click through a dialog: the folder "chosen".
    if let Some(dir) = std::env::var_os("EYEPATCH_TEST_PICK_FOLDER") {
        return Ok(Some(PathBuf::from(dir)));
    }
    let start = start.ancestors().find(|d| d.is_dir()).map(Path::to_path_buf).unwrap_or_else(crate::config::user_home);
    let out = if cfg!(target_os = "macos") {
        let script = format!(
            "on run argv\nactivate\nreturn POSIX path of (choose folder with prompt \"{PROMPT}\" default location (POSIX file (item 1 of argv)))\nend run"
        );
        let mut c = tokio::process::Command::new("osascript");
        c.arg("-e").arg(script).arg(&start);
        run_dialog(c).await?
    } else if cfg!(windows) {
        // A topmost owner so it doesn't open behind Chrome.
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms\n\
             [Console]::OutputEncoding = [Text.Encoding]::UTF8\n\
             $owner = New-Object System.Windows.Forms.Form -Property @{{ TopMost = $true; ShowInTaskbar = $false }}\n\
             $d = New-Object System.Windows.Forms.FolderBrowserDialog\n\
             $d.Description = '{PROMPT}'\n\
             $d.SelectedPath = $env:EYEPATCH_START\n\
             if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($d.SelectedPath) }}"
        );
        let mut c = tokio::process::Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script]).env("EYEPATCH_START", &start);
        #[cfg(windows)]
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        run_dialog(c).await?
    } else {
        let mut zenity = tokio::process::Command::new("zenity");
        zenity.args(["--file-selection", "--directory", &format!("--title={PROMPT}")]).arg(format!("--filename={}/", start.display()));
        match run_dialog(zenity).await {
            Err(e) if e == NOT_FOUND => {
                let mut kdialog = tokio::process::Command::new("kdialog");
                kdialog.arg("--getexistingdirectory").arg(&start).args(["--title", PROMPT]);
                run_dialog(kdialog).await.map_err(|e| {
                    if e == NOT_FOUND {
                        "Couldn’t open the folder dialog. Install zenity or kdialog.".into()
                    } else {
                        e
                    }
                })?
            }
            r => r?,
        }
    };
    let path = out.trim_end_matches(['\r', '\n']);
    let trimmed = path.trim_end_matches(['/', '\\']);
    Ok((!path.is_empty()).then(|| PathBuf::from(if trimmed.is_empty() { path } else { trimmed })))
}

const NOT_FOUND: &str = "not found";

/// The dialog's output: the chosen path, or "" if it was cancelled.
async fn run_dialog(mut c: tokio::process::Command) -> Result<String, String> {
    c.stdin(std::process::Stdio::null()).kill_on_drop(true);
    let out = match c.output().await {
        Ok(o) => o,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(NOT_FOUND.into()),
        Err(e) => return Err(format!("Couldn’t open the folder dialog: {e}")),
    };
    // Cancelled: osascript fails with error -128, zenity and kdialog exit with 1.
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        if if cfg!(target_os = "macos") { err.contains("-128") } else { out.status.code() == Some(1) } {
            return Ok(String::new());
        }
        return Err(format!("Couldn’t open the folder dialog: {}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reinstall_takes_over_abandoned_profiles() {
        let root = std::env::temp_dir().join(format!("eyepatch-adopt-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let write = |path: &str, body: &str| {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, body).unwrap();
        };
        write("older/mods/a.user.js", "older a");
        write("older/mods/b.user.js", "older b");
        write("chose/profile.json", "{}");
        write("chose/mods-state.json", "{}");
        write(".none/x", "");
        std::thread::sleep(std::time::Duration::from_millis(20));
        write("last/mods/a.user.js", "last a");
        write("last/sessions/s.json", "{}");
        // The folder's time is when its last entry changed.
        let touch = root.join("last/touch");
        std::fs::write(&touch, "").unwrap();
        std::fs::remove_file(&touch).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        write("empty/mods-state.json", "{}"); // used last, but has no mods

        adopt_abandoned(&root, "new");
        let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
        assert_eq!(read("new/mods/a.user.js"), "last a");
        assert_eq!(read("new/mods/a-2.user.js"), "older a");
        assert_eq!(read("new/mods/b.user.js"), "older b");
        assert!(root.join("new/sessions/s.json").exists());
        assert!(!root.join("last").exists() && !root.join("older").exists() && !root.join("empty").exists());
        assert!(root.join("chose").exists() && root.join(".none").exists());

        // Nothing to take over: nothing happens.
        adopt_abandoned(&root.join("missing"), "new");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn migrates_once_and_only_into_a_new_profile() {
        let root = std::env::temp_dir().join(format!("eyepatch-migrate-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        // migrate_from_before_profiles reads home(); test the moves it makes on a copy of that layout.
        let old = home().join("mods");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("a.user.js"), "x").unwrap();
        std::fs::write(home().join("mods-state.json"), "{}").unwrap();
        let first = root.join("first");
        migrate_from_before_profiles(&first);
        assert!(first.join("mods/a.user.js").exists());
        assert!(first.join("mods-state.json").exists());
        assert!(!old.exists());
        // A second profile finds nothing left to take.
        let second = root.join("second");
        migrate_from_before_profiles(&second);
        assert!(!second.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
