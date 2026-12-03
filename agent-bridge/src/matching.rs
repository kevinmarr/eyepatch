//! STUB: replaced by the port of match.ts.
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ModRule {
    All,
    Match { value: String },
    Regex { source: String, #[serde(skip_serializing_if = "Option::is_none")] flags: Option<String> },
    Domain { value: String },
    Url { value: String },
    Prefix { value: String },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ModFilter { pub any: Vec<ModRule>, pub none: Vec<ModRule> }

pub fn mod_applies(_m: &crate::modfile::Mod, _url: &str) -> bool { todo!() }
