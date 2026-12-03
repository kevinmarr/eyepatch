//! STUB: replaced by the port of mods.ts.
use std::collections::HashMap;
use std::path::PathBuf;
pub use crate::modfile::Mod;

pub fn ensure_mods_dir() -> std::io::Result<()> { todo!() }
pub async fn load_mods(_assets: bool) -> Result<Vec<Mod>, String> { todo!() }
pub fn set_mod_enabled(_id: &str, _enabled: bool) -> Result<(), String> { todo!() }
pub fn set_mod_vars(_id: &str, _values: Option<HashMap<String, String>>) -> Result<(), String> { todo!() }
pub fn delete_mod(_id: &str) -> Result<(), String> { todo!() }
pub fn import_mod(_file_name: &str, _content: &str) -> Result<String, String> { todo!() }
pub fn reveal_mod(_id: &str) -> Result<(), String> { todo!() }
pub fn watch_mods(_on_change: impl Fn(Vec<String>) + 'static) { todo!() }
pub fn watch_dir(_dir: PathBuf, _on_change: impl Fn() + 'static) { todo!() }
