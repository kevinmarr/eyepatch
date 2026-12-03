//! STUB: replaced by the port of modfile.ts.
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Mod {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub enabled: bool,
    pub error: Option<String>,
    pub warnings: Option<Vec<String>>,
    pub matches: Vec<String>,
    pub filter: Option<crate::matching::ModFilter>,
}

pub const JS_EXT: &str = ".user.js";
pub const CSS_EXT: &str = ".user.css";
pub fn is_mod_file(name: &str) -> bool { name.ends_with(JS_EXT) || name.ends_with(CSS_EXT) }
pub fn parse_mod_file(_id: &str, _src: &str, _vars: Option<&HashMap<String, String>>) -> Mod { todo!() }
