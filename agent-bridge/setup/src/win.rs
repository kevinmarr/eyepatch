use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use windows_sys::core::PCWSTR;
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_DWORD, REG_OPTION_NON_VOLATILE, REG_SZ,
};
use windows_sys::Win32::UI::Controls::{TaskDialog, TDCBF_CLOSE_BUTTON, TD_ERROR_ICON};
use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_ICONINFORMATION, MB_OK};

/// The signed Agent Bridge this program installs (see build.rs).
const BRIDGE: &[u8] = include_bytes!(env!("EYEPATCH_BRIDGE_EXE_PATH"));
const VERSION: &str = env!("EYEPATCH_VERSION");
const PUBLISHER: &str = env!("EYEPATCH_PUBLISHER");

const NAME: &str = "Eyepatch Agent Bridge";
const EXE: &str = "eyepatch-agent-bridge.exe";
/// A copy of this program, kept in the install folder for Installed apps to run.
const UNINSTALLER: &str = "eyepatch-agent-bridge-uninstall.exe";
/// Installed apps' entry (under HKCU). Agent Bridge updates its DisplayVersion
/// when it updates itself (register::update_installed_apps_version).
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\EyepatchAgentBridge";
const HOMEPAGE: &str = "https://github.com/kevinmarr/eyepatch";

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn main() -> i32 {
    let args: Vec<String> = std::env::args().skip(1).map(|a| a.to_ascii_lowercase()).collect();
    let quiet = args.iter().any(|a| a == "/quiet");
    if args.iter().any(|a| a == "/uninstall") {
        uninstall(quiet)
    } else {
        install(quiet)
    }
}

/// %LOCALAPPDATA%\Eyepatch, where Agent Bridge puts itself when opened
/// directly too.
fn install_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| user_home().join("AppData").join("Local")).join("Eyepatch")
}

fn user_home() -> PathBuf {
    std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\"))
}

fn install(quiet: bool) -> i32 {
    match set_up() {
        Ok(()) => {
            if !quiet {
                done(&format!("{NAME} is installed"), "Go back to your browser to finish setting up Eyepatch.");
            }
            0
        }
        Err(e) => {
            if !quiet {
                failed(
                    &format!("Couldn't install {NAME}"),
                    &format!("{e}\n\nTry opening the installer again. If it still doesn't work, see {HOMEPAGE}."),
                );
            }
            1
        }
    }
}

fn set_up() -> Result<(), String> {
    let dir = install_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let exe = dir.join(EXE);
    if exe.exists() {
        // A running copy (the browser may be using it) can't be overwritten,
        // but it can be renamed out of the way; Agent Bridge deletes the .old
        // copy next time it starts.
        let old = with_suffix(&exe, ".old");
        let _ = std::fs::remove_file(&old);
        let _ = std::fs::rename(&exe, &old);
    }
    std::fs::write(&exe, BRIDGE).map_err(|e| format!("Couldn't write {}: {e}", exe.display()))?;

    // Register the installed copy with the browsers.
    match hidden(&exe, &["install"]) {
        Ok(true) => {}
        Ok(false) => return Err("Couldn't register it with your browsers.".into()),
        Err(e) => return Err(format!("Couldn't run {}: {e}", exe.display())),
    }

    let uninstaller = dir.join(UNINSTALLER);
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    if !same_file(&me, &uninstaller) {
        std::fs::copy(&me, &uninstaller).map_err(|e| format!("Couldn't write {}: {e}", uninstaller.display()))?;
        // The copy keeps the download's mark of the web, which would have
        // Windows warn when Installed apps runs it; it's the same signed file.
        let _ = std::fs::remove_file(with_suffix(&uninstaller, ":Zone.Identifier"));
    }

    let size_kb = [&exe, &uninstaller].iter().filter_map(|f| f.metadata().ok()).map(|m| m.len()).sum::<u64>() / 1024;
    let quoted = format!("\"{}\"", uninstaller.display());
    write_uninstall_entry(&[
        ("DisplayName", Value::Str(NAME)),
        ("DisplayVersion", Value::Str(VERSION)),
        ("Publisher", Value::Str(PUBLISHER)),
        ("DisplayIcon", Value::Str(&exe.display().to_string())),
        ("InstallLocation", Value::Str(&dir.display().to_string())),
        ("UninstallString", Value::Str(&format!("{quoted} /uninstall"))),
        ("QuietUninstallString", Value::Str(&format!("{quoted} /uninstall /quiet"))),
        ("URLInfoAbout", Value::Str(HOMEPAGE)),
        ("HelpLink", Value::Str(HOMEPAGE)),
        ("NoModify", Value::Dword(1)),
        ("NoRepair", Value::Dword(1)),
        ("EstimatedSize", Value::Dword(size_kb.try_into().unwrap_or(u32::MAX))),
    ])
    .map_err(|code| format!("Couldn't add it to Installed apps (error {code})."))
}

/// What Installed apps runs. Windows has already asked "are you sure?".
fn uninstall(quiet: bool) -> i32 {
    let dir = install_dir();
    let exe = dir.join(EXE);
    // Remove the browsers' registrations, then stop any copy that's running
    // (and the agents it started) so its files can be deleted.
    // It also cleans up ~/.eyepatch, all but the mods and chats.
    if exe.exists() {
        let _ = hidden(&exe, &["uninstall"]);
    }
    let _ = hidden(Path::new("taskkill.exe"), &["/f", "/t", "/im", EXE]);
    let _ = delete_uninstall_entry();

    if !quiet {
        let data = user_home().join(".eyepatch");
        let kept = if data.exists() {
            format!("Your mods and chats are still in {}. Delete that folder to remove them too.", data.display())
        } else {
            String::new()
        };
        done(&format!("{NAME} was uninstalled"), &kept);
    }

    // This program runs from the folder it removes, so a hidden cmd.exe
    // removes the folder once it has exited.
    let mut cmd = Command::new("cmd.exe");
    cmd.raw_arg(format!("/d /c ping -n 3 127.0.0.1 >nul & rd /s /q \"{}\"", dir.display()))
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    let _ = cmd.spawn();
    0
}

/// Run a console program without a console window; whether it succeeded.
fn hidden(program: &Path, args: &[&str]) -> std::io::Result<bool> {
    let status = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status()?;
    Ok(status.success())
}

fn with_suffix(p: &Path, suffix: &str) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn same_file(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

// ---------- the registry ----------

enum Value<'a> {
    Str(&'a str),
    Dword(u32),
}

fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
}

/// Create Installed apps' entry (or replace its values). Err is a Win32 error code.
fn write_uninstall_entry(values: &[(&str, Value)]) -> Result<(), u32> {
    let key = wide(UNINSTALL_KEY);
    let mut hkey: HKEY = std::ptr::null_mut();
    // SAFETY: valid NUL-terminated strings and out-pointer; hkey is closed below.
    let err = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        )
    };
    if err != ERROR_SUCCESS {
        return Err(err);
    }
    let mut result = Ok(());
    for (name, value) in values {
        let name = wide(name);
        let (kind, bytes): (_, Vec<u8>) = match value {
            Value::Str(s) => (REG_SZ, wide(s).iter().flat_map(|c| c.to_le_bytes()).collect()),
            Value::Dword(n) => (REG_DWORD, n.to_le_bytes().to_vec()),
        };
        // SAFETY: hkey is open; name and bytes outlive the call.
        let err = unsafe { RegSetValueExW(hkey, name.as_ptr(), 0, kind, bytes.as_ptr(), bytes.len() as u32) };
        if err != ERROR_SUCCESS {
            result = Err(err);
            break;
        }
    }
    // SAFETY: hkey came from RegCreateKeyExW.
    unsafe { RegCloseKey(hkey) };
    result
}

fn delete_uninstall_entry() -> Result<(), u32> {
    let key = wide(UNINSTALL_KEY);
    // SAFETY: valid NUL-terminated string.
    match unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr()) } {
        ERROR_SUCCESS | ERROR_FILE_NOT_FOUND => Ok(()),
        err => Err(err),
    }
}

// ---------- dialogs ----------

/// Make a resource id into the pointer Windows APIs take (MAKEINTRESOURCEW).
fn int_resource(id: u16) -> PCWSTR {
    id as usize as PCWSTR
}

/// Tell how it went, with the Eyepatch icon (resource 1, see windows/resources.rs).
fn done(heading: &str, details: &str) {
    // SAFETY: a null name gets this program's own module.
    let module = unsafe { GetModuleHandleW(std::ptr::null()) };
    if !task_dialog(module, int_resource(1), heading, details) {
        message_box(heading, details, MB_OK | MB_ICONINFORMATION);
    }
}

fn failed(heading: &str, details: &str) {
    if !task_dialog(std::ptr::null_mut(), TD_ERROR_ICON, heading, details) {
        message_box(heading, details, MB_OK | MB_ICONERROR);
    }
}

/// A task dialog (Common Controls 6, which the manifest asks for); false if it couldn't be shown.
fn task_dialog(module: windows_sys::Win32::Foundation::HINSTANCE, icon: PCWSTR, heading: &str, details: &str) -> bool {
    let (title, heading, details) = (wide(NAME), wide(heading), wide(details));
    let mut button = 0;
    // SAFETY: valid NUL-terminated strings; icon is a resource id (in module, or a TD_*_ICON with none).
    let hr = unsafe {
        TaskDialog(std::ptr::null_mut(), module, title.as_ptr(), heading.as_ptr(), details.as_ptr(), TDCBF_CLOSE_BUTTON, icon, &mut button)
    };
    hr >= 0
}

fn message_box(heading: &str, details: &str, style: u32) {
    let text = if details.is_empty() { heading.to_string() } else { format!("{heading}\n\n{details}") };
    let (text, title) = (wide(text), wide(NAME));
    // SAFETY: valid NUL-terminated strings.
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), style) };
}
