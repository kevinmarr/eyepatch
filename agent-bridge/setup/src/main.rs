//! Eyepatch Agent Bridge's Windows setup program (see Cargo.toml). A Windows
//! (not console) program, so opening it shows no console window: just a
//! dialog when it's done.
//!
//!   (no arguments)        install: put Agent Bridge in %LOCALAPPDATA%\Eyepatch,
//!                         register it with the browsers, add it to Installed apps
//!   /uninstall            what Installed apps runs to remove it
//!   /quiet                with either: no dialogs (the exit code says how it went)
//!
//! It installs for the current user only, like install.ps1, so it never asks
//! for administrator rights.

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod win;

#[cfg(windows)]
fn main() {
    std::process::exit(win::main());
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Eyepatch Agent Bridge's setup program only runs on Windows.");
    std::process::exit(1);
}
