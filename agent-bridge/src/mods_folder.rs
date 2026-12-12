//! The mods folder: the default one (~/.eyepatch/mods) or one the user chose
//! in Settings, which every browser and profile with Eyepatch shares; changing
//! it, and the system's folder dialog for choosing one.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::config::{chosen_mods_dir, default_mods_dir, mods_dir, mods_folder_file, tilde};
use crate::files::write_atomic;
use crate::modfile::{parse_user_css_meta, parse_user_script_meta};
use crate::mods::{free_name_in, mod_ids_in, move_file, rename_mod_state, split_id, tidy_mods_dir};
use crate::updates::rename_installed;

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// Get the mods folder ready: the default one is created if it's missing; a
/// chosen one never is (it may be on a disk that isn't there right now).
pub fn prepare() -> PathBuf {
    let dir = mods_dir();
    if chosen_mods_dir().is_none() {
        if let Err(e) = std::fs::create_dir_all(&dir) {
            crate::error!("[mods] can't create {}: {e}", dir.display());
        }
    }
    if dir.is_dir() {
        let _ = tidy_mods_dir(&dir);
    }
    dir
}

/// What Settings shows about the mods folder.
pub fn folder_view() -> Value {
    let dir = mods_dir();
    json!({ "path": dir, "display": tilde(&dir), "custom": chosen_mods_dir().is_some(), "missing": !dir.is_dir() })
}

/// Use `to` for the mods (None: the default folder), moving the current
/// folder's mods into it: they're the user's mods wherever they are. A mod
/// whose name is taken there gets a free one. Every browser's Agent Bridge
/// follows (see watch_folder in bridge.rs). Returns the ids of the mods in
/// both folders, which all changed as far as the browser is concerned.
pub async fn change_folder(to: Option<PathBuf>) -> Result<Vec<String>, String> {
    let current = mods_dir();
    let default = default_mods_dir();
    let target = match to {
        Some(dir) if !dir.is_absolute() || !dir.is_dir() => return Err(format!("{} isn’t a folder.", tilde(&dir))),
        Some(dir) => dir,
        None => {
            std::fs::create_dir_all(&default).map_err(|e| e.to_string())?;
            default.clone()
        }
    };
    let mut changed = mod_ids_in(&current).unwrap_or_default();
    if !same_dir(&current, &target) {
        move_mods_into(&current, &target, &changed).await?;
    }
    let file = mods_folder_file();
    if same_dir(&target, &default) {
        if file.exists() {
            std::fs::remove_file(&file).map_err(|e| e.to_string())?;
        }
    } else {
        let text = serde_json::to_string_pretty(&json!({ "modsFolder": target })).unwrap() + "\n";
        write_atomic(&file, text.as_bytes()).map_err(|e| e.to_string())?;
    }
    let _ = tidy_mods_dir(&target);
    crate::info!("[mods] mods now in {}", target.display());
    for id in mod_ids_in(&mods_dir()).unwrap_or_default() {
        if !changed.contains(&id) {
            changed.push(id);
        }
    }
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
