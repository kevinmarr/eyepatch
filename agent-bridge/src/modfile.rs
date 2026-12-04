//! Parsing mod files. A mod is one file in the mods directory, in one of the
//! two formats userscript managers already use:
//!
//! - `<id>.user.js`: a userscript, as for Tampermonkey, Violentmonkey and
//!   Greasemonkey (a `// ==UserScript==` header of `@key value` lines).
//! - `<id>.user.css`: a UserCSS style, as for Stylus (a `/* ==UserStyle==`
//!   header, and `@-moz-document` blocks saying where each part applies).
//!
//! The file name is the mod's id.

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::matching::{ModFilter, ModRule};

/// A mod as the extension registers it (see extension/userscripts.js).
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Mod {
    /// The file name, e.g. `github-hide-sidebar.user.css`.
    pub id: String,
    /// "js" or "css".
    pub kind: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// For grouping in Settings: the sites it runs on, in the order its rules name them; empty for every site.
    pub sites: Vec<String>,
    pub enabled: bool,
    /// Set when the mod can't run; it is not registered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Things in the file Eyepatch doesn't support; the mod still runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<String>>,
    /// Chrome match patterns to register with. Broader than `filter` when there is one.
    pub matches: Vec<String>,
    pub exclude_matches: Vec<String>,
    /// The exact pages, when match patterns can't express them. Checked in the page.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filter: Option<ModFilter>,
    /// document_start, document_end or document_idle.
    pub run_at: String,
    /// "isolated" or "main".
    pub world: String,
    pub all_frames: bool,

    // .user.js
    #[serde(skip_serializing_if = "Option::is_none")]
    pub js: Option<String>,
    /// GM API functions the script may use, without the GM_/GM. prefix (e.g. "xmlhttpRequest").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grants: Option<Vec<String>>,
    /// Hosts GM_xmlhttpRequest may reach (`@connect`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connects: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub require_urls: Option<Vec<String>>,
    /// Name → URL, in the order they're declared.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource_urls: Option<Map<String, Value>>,
    /// Filled in by mods::load_mods: the code of each @require, in order.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires: Option<Vec<String>>,
    /// Filled in by mods::load_mods: each @resource as { url, mimeType, base64 }.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resources: Option<Map<String, Value>>,
    /// What GM_info reports.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<Value>,

    // .user.css
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sections: Option<Vec<Section>>,
    /// Its @var settings, for Settings to show.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vars: Option<Vec<ModVar>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Section {
    pub css: String,
    pub rules: Vec<ModRule>,
}

pub const JS_EXT: &str = ".user.js";
pub const CSS_EXT: &str = ".user.css";

pub fn is_mod_file(name: &str) -> bool {
    name.ends_with(JS_EXT) || name.ends_with(CSS_EXT)
}

macro_rules! re {
    ($s:expr) => {{
        static RE: OnceLock<Regex> = OnceLock::new();
        #[allow(clippy::regex_creation_in_loops)]
        RE.get_or_init(|| Regex::new($s).unwrap())
    }};
}

// ---------- metadata blocks ----------

#[derive(Debug, Clone)]
pub struct Meta {
    /// Every `@key value` line, in order. Keys keep their case.
    pub entries: Vec<(String, String)>,
    /// The header as written, for GM_info.scriptMetaStr.
    pub raw: String,
    /// Where the header ends in the source (a byte index).
    pub end: usize,
}

impl Meta {
    pub fn first(&self, key: &str) -> Option<&str> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    pub fn all(&self, key: &str) -> Vec<String> {
        self.entries.iter().filter(|(k, _)| k == key).map(|(_, v)| v.clone()).collect()
    }

    fn has(&self, key: &str) -> bool {
        self.entries.iter().any(|(k, _)| k == key)
    }
}

fn lines(s: &str) -> impl Iterator<Item = &str> {
    s.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

pub fn parse_user_script_meta(src: &str) -> Option<Meta> {
    let m = re!(r"(?mR)^[ \t]*//[ \t]*==UserScript==[ \t]*\r?\n([\s\S]*?)^[ \t]*//[ \t]*==/UserScript==[ \t]*$").captures(src)?;
    let line_re = re!(r"^\s*//\s*@([A-Za-z0-9_:.-]+)(?:\s+(.*?))?\s*$");
    let entries =
        lines(&m[1]).filter_map(|line| line_re.captures(line)).map(|e| (e[1].to_string(), e.get(2).map_or("", |v| v.as_str()).to_string())).collect();
    let all = m.get(0).unwrap();
    Some(Meta { entries, raw: all.as_str().to_string(), end: all.end() })
}

pub fn parse_user_css_meta(src: &str) -> Option<Meta> {
    let m = re!(r"/\*\s*==UserStyle==[ \t]*\r?\n([\s\S]*?)==/UserStyle==\s*\*/").captures(src)?;
    let line_re = re!(r"^\s*@([A-Za-z0-9_:.-]+)(?:\s+(.*?))?\s*$");
    // A value can span lines while its brackets are open (e.g. a @var select's options).
    let open = |s: &str| s.chars().filter(|c| matches!(c, '{' | '[')).count() as i64 - s.chars().filter(|c| matches!(c, '}' | ']')).count() as i64;
    let mut entries: Vec<(String, String)> = Vec::new();
    let mut pending = false;
    for line in lines(&m[1]) {
        if pending {
            let last = entries.last_mut().unwrap();
            last.1.push('\n');
            last.1.push_str(line);
            if open(&last.1) <= 0 {
                pending = false;
            }
            continue;
        }
        let Some(e) = line_re.captures(line) else { continue };
        let value = e.get(2).map_or("", |v| v.as_str()).to_string();
        pending = open(&value) > 0;
        entries.push((e[1].to_string(), value));
    }
    let all = m.get(0).unwrap();
    Some(Meta { entries, raw: all.as_str().to_string(), end: all.end() })
}

// ---------- shared helpers ----------

const BROAD: &str = "*://*/*";

/// Tampermonkey accepts a few patterns Chrome doesn't; fix the ones we can.
fn normalize_pattern(p: &str) -> String {
    let mut s = re!(r"^http\*://").replace(p.trim(), "*://").into_owned();
    if re!(r"^[^:/]+://[^/]+$").is_match(&s) {
        s.push_str("/*");
    }
    s
}

/// Escape like JS `s.replace(/[.+?^${}()|[\]\\/]/g, "\\$&")`.
fn escape_glob_char(c: char, out: &mut String) {
    if ".+?^${}()|[]\\/".contains(c) {
        out.push('\\');
    }
    out.push(c);
}

/// A Tampermonkey `@include` glob as a regex: `*` is anything, and `.tld`
/// stands for any top-level domain. Case-insensitive, matching the whole URL.
fn glob_rule(glob: &str) -> ModRule {
    if glob == "*" {
        return ModRule::All;
    }
    let mut src = String::new();
    let mut i = 0;
    while i < glob.len() {
        let rest = &glob[i..];
        if rest.starts_with(".tld") && (rest.len() == 4 || matches!(rest.as_bytes()[4], b'/' | b':')) {
            src.push_str(r"\.(?:[a-z]{2,}|(?:com?|org|net|gov|ac|edu)\.[a-z]{2})");
            i += 4;
            continue;
        }
        let c = rest.chars().next().unwrap();
        if c == '*' {
            src.push_str(".*");
        } else {
            escape_glob_char(c, &mut src);
        }
        i += c.len_utf8();
    }
    ModRule::Regex { source: format!("^{src}$"), flags: Some("i".into()) }
}

/// `@include` / `@exclude`: a `/regex/flags` or a glob.
fn include_rule(value: &str) -> ModRule {
    let v = value.trim();
    if let Some(m) = re!(r"^/(.*)/([a-z]*)$").captures(v) {
        return ModRule::Regex { source: m[1].to_string(), flags: Some(m[2].to_string()) };
    }
    glob_rule(v)
}

/// `@match` / `@exclude-match`: a Chrome pattern, or the closest glob when Chrome won't take it.
fn match_rule(value: &str) -> ModRule {
    let p = normalize_pattern(value);
    let tld = re!(r"^[^:]+://[^/]*\.tld(:\d+)?/").is_match(&p);
    let chrome = re!(r"^(\*|https?|file|ftp|wss?)://(\*|\*\.[^/*:]+|[^/*:]*)(:\d+)?/.*$");
    if p == "<all_urls>" || (chrome.is_match(&p) && !tld) {
        return ModRule::Match { value: p };
    }
    glob_rule(&p)
}

/// Match patterns that cover every page a rule can match.
fn patterns_for(rule: &ModRule) -> Vec<String> {
    match rule {
        ModRule::Match { value } => vec![value.clone()],
        ModRule::Domain { value } => {
            let d = value.to_lowercase();
            if re!(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$").is_match(&d) && !re!(r"^[\d.]+$").is_match(&d) {
                vec![format!("*://*.{d}/*")]
            } else {
                vec![format!("*://{d}/*")]
            }
        }
        ModRule::Url { value } | ModRule::Prefix { value } => {
            // scheme://host/ followed by a literal path prefix narrows it; anything less is broad.
            let is_prefix = matches!(rule, ModRule::Prefix { .. });
            let Some(m) = re!(r"^(https?|file)://([^/?#*]*)(/[^*#]*)?").captures(value) else {
                return vec![BROAD.into()];
            };
            if (&m[1] != "file" && m[2].is_empty()) || (is_prefix && m.get(3).is_none()) {
                return vec![BROAD.into()];
            }
            let host = re!(r":\d+$").replace(&m[2], "");
            let path = m.get(3).map_or("/", |p| p.as_str());
            let path = re!(r"\?.*$").replace(path, "");
            vec![format!("{}://{host}{path}*", &m[1])]
        }
        _ => vec![BROAD.into()],
    }
}

fn registration_patterns(rules: &[ModRule]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in rules.iter().flat_map(patterns_for) {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    if out.iter().any(|p| p == BROAD || p == "<all_urls>") {
        let narrow = re!(r"^(\*|https?)://");
        out.retain(|p| !(narrow.is_match(p) && p != BROAD));
    }
    out
}

/// The sites a mod runs on, for Settings; empty when it runs on every site.
pub fn sites_of(rules: &[ModRule]) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    for r in rules {
        let host: String = match r {
            ModRule::All => return vec![],
            ModRule::Domain { value } => value.clone(),
            ModRule::Match { value } => {
                if value == "<all_urls>" {
                    "*".into()
                } else {
                    re!(r"^[^:]+://([^/]*)").captures(value).map_or(String::new(), |m| m[1].to_string())
                }
            }
            ModRule::Url { value } | ModRule::Prefix { value } => {
                re!(r"^[^:]+://([^/?#]*)").captures(value).map_or(String::new(), |m| m[1].to_string())
            }
            ModRule::Regex { source, .. } => {
                // Best effort: the first thing that looks like a domain, after the scheme.
                let src = re!(r"\\([./])").replace_all(source, "$1");
                let after = match src.find("//") {
                    Some(i) => &src[i + 2..],
                    None => &src[..],
                };
                re!(r"(?i)([a-z0-9-]+(?:\.[a-z0-9-]+)+)").captures(after).map_or("*".into(), |m| m[1].to_string())
            }
        };
        let host = host.to_lowercase();
        let host = re!(r":\d+$").replace(&host, "");
        let host = host.strip_prefix("*.").unwrap_or(&host);
        let host = host.strip_prefix("www.").unwrap_or(host);
        if host.is_empty() || host.contains('*') {
            return vec![];
        }
        if !hosts.iter().any(|h| h == host) {
            hosts.push(host.to_string());
        }
    }
    // gist.github.com is part of github.com.
    hosts.iter().filter(|h| !hosts.iter().any(|o| h.ends_with(&format!(".{o}")))).cloned().collect()
}

fn base_name(id: &str) -> String {
    id.strip_suffix(JS_EXT).or_else(|| id.strip_suffix(CSS_EXT)).unwrap_or(id).to_string()
}

fn non_empty(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

// ---------- .user.js ----------

/// GM functions Eyepatch provides.
const GM_FUNCTIONS: &[&str] = &[
    "getValue",
    "setValue",
    "deleteValue",
    "listValues",
    "getValues",
    "setValues",
    "deleteValues",
    "addValueChangeListener",
    "removeValueChangeListener",
    "addStyle",
    "addElement",
    "getResourceText",
    "getResourceURL",
    "xmlhttpRequest",
    "openInTab",
    "notification",
    "setClipboard",
    "registerMenuCommand",
    "unregisterMenuCommand",
    "log",
    "info",
    "getTab",
    "saveTab",
    "getTabs",
    "download",
    "cookie",
];
/// Ones that work without the extension, so also in the page's world.
const LOCAL_FUNCTIONS: &[&str] = &["addStyle", "addElement", "getResourceText", "getResourceURL", "setClipboard", "log", "info"];
/// Grants that aren't GM functions and need nothing from us.
const PLAIN_GRANTS: &[&str] = &["none", "unsafewindow", "window.close", "window.focus", "window.onurlchange"];

fn base_mod(id: &str, kind: &str) -> Mod {
    let css = kind == "css";
    Mod {
        id: id.into(),
        kind: kind.into(),
        name: base_name(id),
        run_at: if css { "document_start" } else { "document_idle" }.into(),
        world: "isolated".into(),
        all_frames: css,
        ..Default::default()
    }
}

pub fn parse_user_script(id: &str, src: &str) -> Mod {
    let base = base_mod(id, "js");
    let Some(meta) = parse_user_script_meta(src) else {
        return Mod { error: Some("missing the // ==UserScript== header".into()), ..base };
    };

    let mut warnings: Vec<String> = Vec::new();
    let name = non_empty(meta.first("name")).unwrap_or_else(|| base.name.clone());

    // Which GM functions it may use.
    let mut grants: Vec<String> = Vec::new();
    let mut unsupported: Vec<String> = Vec::new();
    let granted: Vec<String> = meta.all("grant").iter().flat_map(|v| v.split_whitespace().map(String::from).collect::<Vec<_>>()).collect();
    let gm_prefix = re!(r"^GM[._]");
    for g in &granted {
        if PLAIN_GRANTS.contains(&g.to_lowercase().as_str()) {
            continue;
        }
        // Tampermonkey also takes GM_cookie.list and the like.
        let stripped = gm_prefix.replace(g, "");
        let key = re!(r"(?i)^cookie\.\w+$").replace(&stripped, "cookie").to_lowercase();
        let func = GM_FUNCTIONS.iter().find(|f| f.to_lowercase() == key);
        match func {
            Some(f) if gm_prefix.is_match(g) => {
                if !grants.iter().any(|x| x == f) {
                    grants.push(f.to_string());
                }
            }
            _ => unsupported.push(g.clone()),
        }
    }
    if !unsupported.is_empty() {
        warnings.push(format!("unsupported @grant: {}", unsupported.join(", ")));
    }

    // Which world: the page's (sees its JS) or an isolated one (sees only the DOM).
    // As in Tampermonkey, a script that grants nothing runs in the page.
    let inject_into = meta.first("inject-into").map(|s| s.trim().to_lowercase());
    let sandbox = meta.first("sandbox").map(|s| s.trim().to_lowercase());
    let mut world = if granted.iter().any(|g| g.to_lowercase() != "none") { "isolated" } else { "main" };
    match (inject_into.as_deref(), sandbox.as_deref()) {
        (Some("page"), _) => world = "main",
        (Some("content"), _) => world = "isolated",
        (_, Some("raw" | "javascript")) => world = "main",
        (_, Some("dom")) => world = "isolated",
        _ => {}
    }
    let needs_extension: Vec<&String> = grants.iter().filter(|g| !LOCAL_FUNCTIONS.contains(&g.as_str())).collect();
    if world == "main" && !needs_extension.is_empty() {
        let list: Vec<&str> = needs_extension.iter().map(|s| s.as_str()).collect();
        warnings.push(format!("GM_{} can't work in the page's world (@inject-into page)", list.join(", GM_")));
    }

    let run_at_raw = meta.first("run-at").map(|s| s.trim().to_lowercase());
    let run_at = match run_at_raw.as_deref() {
        Some("document-start") => "document_start",
        Some("document-end" | "document-body") => "document_end",
        _ => "document_idle",
    };
    if let Some(r) = &run_at_raw {
        if !["document-start", "document-end", "document-body", "document-idle"].contains(&r.as_str()) {
            warnings.push(format!("unsupported @run-at {r}"));
        }
    }

    // Where it runs.
    let any: Vec<ModRule> = meta.all("match").iter().map(|v| match_rule(v)).chain(meta.all("include").iter().map(|v| include_rule(v))).collect();
    let none: Vec<ModRule> =
        meta.all("exclude-match").iter().map(|v| match_rule(v)).chain(meta.all("exclude").iter().map(|v| include_rule(v))).collect();
    let filtered = any.iter().chain(none.iter()).any(|r| !matches!(r, ModRule::Match { .. }));
    let value_of = |r: &ModRule| match r {
        ModRule::Match { value } => value.clone(),
        _ => String::new(),
    };
    let (matches, exclude_matches, filter) = if filtered {
        (registration_patterns(&any), vec![], Some(ModFilter { any: any.clone(), none: none.clone() }))
    } else {
        (any.iter().map(value_of).collect(), none.iter().map(value_of).collect(), None)
    };

    let mut resource_urls = Map::new();
    for v in meta.all("resource") {
        if let Some(m) = re!(r"^(\S+)\s+(\S+)").captures(v.trim()) {
            resource_urls.insert(m[1].to_string(), Value::String(m[2].to_string()));
        }
    }
    let require_urls: Vec<String> = meta.all("require").iter().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).collect();
    let opt = |k: &str| meta.first(k).map_or(Value::Null, |v| Value::String(v.into()));
    let noframes = meta.has("noframes");

    let info = json!({
        "script": {
            "name": name,
            "namespace": opt("namespace"),
            "description": opt("description"),
            "version": opt("version"),
            "author": opt("author"),
            "matches": meta.all("match"),
            "includes": meta.all("include"),
            "excludes": meta.all("exclude"),
            "exclude-match": meta.all("exclude-match"),
            "grant": meta.all("grant"),
            "require": require_urls,
            "resources": resource_urls.iter().map(|(n, url)| json!({ "name": n, "url": url })).collect::<Vec<_>>(),
            "run-at": run_at_raw.clone().unwrap_or_else(|| "document-idle".into()),
            "noframes": noframes,
        },
        "scriptMetaStr": meta.raw,
        "scriptHandler": "Eyepatch",
        "injectInto": if world == "main" { "page" } else { "content" },
    });

    let error = if any.is_empty() { Some("needs at least one @match or @include".to_string()) } else { None };
    Mod {
        matches,
        exclude_matches,
        filter,
        name,
        description: non_empty(meta.first("description")),
        version: non_empty(meta.first("version")),
        sites: sites_of(&any),
        run_at: run_at.into(),
        world: world.into(),
        all_frames: !noframes,
        js: Some(src.to_string()),
        grants: Some(grants),
        connects: Some(meta.all("connect").iter().map(|v| v.trim().to_lowercase()).filter(|v| !v.is_empty()).collect()),
        require_urls: Some(require_urls),
        resource_urls: Some(resource_urls),
        info: Some(info),
        warnings: if warnings.is_empty() { None } else { Some(warnings) },
        error,
        ..base
    }
}

// ---------- .user.css ----------

/// CSS string contents, unescaped (`\\.` → `\.`, `\26` → `&`).
fn unescape_css(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '\\' || i + 1 >= chars.len() {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && j - i - 1 < 6 && chars[j].is_ascii_hexdigit() {
            j += 1;
        }
        if j > i + 1 {
            let hex: String = chars[i + 1..j].iter().collect();
            out.push(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32).unwrap_or('\u{FFFD}'));
            if j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            i = j;
        } else {
            out.push(chars[i + 1]);
            i += 2;
        }
    }
    out
}

/// If a comment or string starts at `i`, the index just past it; otherwise None.
fn skip_non_code(css: &[u8], i: usize) -> Option<usize> {
    if css[i] == b'/' && css.get(i + 1) == Some(&b'*') {
        return Some(match find(css, b"*/", i + 2) {
            Some(end) => end + 2,
            None => css.len(),
        });
    }
    if css[i] == b'"' || css[i] == b'\'' {
        let q = css[i];
        let mut j = i + 1;
        while j < css.len() && css[j] != q && css[j] != b'\n' {
            j += if css[j] == b'\\' { 2 } else { 1 };
        }
        return Some((j + 1).min(css.len()));
    }
    None
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from > hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|p| p + from)
}

/// Index of the next `ch` outside comments and strings, at bracket depth 0 relative to `from`.
fn find_at_depth0(css: &[u8], from: usize, ch: u8) -> Option<usize> {
    let mut depth = 0i64;
    let mut i = from;
    while i < css.len() {
        if let Some(skip) = skip_non_code(css, i) {
            i = skip;
            continue;
        }
        let c = css[i];
        if depth == 0 && c == ch {
            return Some(i);
        }
        if c == b'{' {
            depth += 1;
        } else if c == b'}' {
            depth -= 1;
        }
        i += 1;
    }
    None
}

fn document_rules(condition: &str) -> Vec<ModRule> {
    let re = re!(r#"(url-prefix|url|domain|regexp)\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)]*?))\s*\)"#);
    re.captures_iter(condition)
        .map(|m| {
            let value = match m.get(4) {
                Some(raw) => raw.as_str().trim().to_string(),
                None => unescape_css(m.get(2).or(m.get(3)).map_or("", |v| v.as_str())),
            };
            match &m[1] {
                "url-prefix" => ModRule::Prefix { value },
                "url" => ModRule::Url { value },
                "domain" => ModRule::Domain { value },
                _ => ModRule::Regex { source: format!("^(?:{value})$"), flags: None },
            }
        })
        .collect()
}

/// Split a stylesheet into its `@-moz-document` sections and the code around them (rules: []).
pub fn split_sections(css: &str) -> Vec<Section> {
    let bytes = css.as_bytes();
    let len = bytes.len();
    let mut out: Vec<Section> = Vec::new();
    let mut chunk = 0;
    let mut depth = 0i64;
    let mut i = 0;
    let doc_re = re!(r"(?i)^@(?:-moz-)?document\b");
    while i < len {
        if let Some(skip) = skip_non_code(bytes, i) {
            i = skip;
            continue;
        }
        let c = bytes[i];
        let doc = if depth == 0 && c == b'@' { doc_re.find(&css[i..]) } else { None };
        if let Some(doc) = doc {
            let Some(open) = find_at_depth0(bytes, i, b'{') else { break };
            let end = find_at_depth0(bytes, open + 1, b'}').unwrap_or(len);
            out.push(Section { css: css[chunk..i].to_string(), rules: vec![] });
            out.push(Section { css: css[open + 1..end].to_string(), rules: document_rules(&css[i + doc.end()..open]) });
            i = end + 1;
            chunk = i;
            continue;
        }
        if c == b'{' {
            depth += 1;
        } else if c == b'}' {
            depth -= 1;
        }
        i += 1;
    }
    out.push(Section { css: css[chunk.min(len)..].to_string(), rules: vec![] });
    // Code outside any section applies everywhere (as in Stylus), unless it's
    // only comments and @namespace/@charset.
    let meaningful = |s: &str| {
        let s = re!(r"/\*[\s\S]*?\*/").replace_all(s, "");
        let s = re!(r"(?i)@(namespace|charset)\b[^;]*;").replace_all(&s, "");
        !s.trim().is_empty()
    };
    out.into_iter().filter(|s| !s.rules.is_empty() || meaningful(&s.css)).map(|s| Section { css: s.css.trim().to_string(), rules: s.rules }).collect()
}

/// JSON, also with single quotes.
fn loose_json(s: &str) -> Option<Value> {
    serde_json::from_str(s).ok().or_else(|| serde_json::from_str(&s.replace('\'', "\"")).ok())
}

fn unquote(s: &str) -> String {
    let t = s.trim();
    let b = t.as_bytes();
    if b.len() >= 2 && (b[0] == b'"' || b[0] == b'\'') && b[b.len() - 1] == b[0] {
        return t[1..t.len() - 1].to_string();
    }
    t.to_string()
}

/// A number as JavaScript's String() writes it (12, not 12.0).
pub fn js_number(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

/// A JSON value as JavaScript's String() writes it.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map(js_number).unwrap_or_else(|| n.to_string()),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// A UserCSS `@var`, as Settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ModVar {
    pub name: String,
    /// text, color, checkbox, number, range or select.
    #[serde(rename = "type")]
    pub kind: String,
    pub label: String,
    pub default: String,
    /// The user's value, when they changed it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// For select: each choice's label and value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<VarOption>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VarOption {
    pub label: String,
    pub value: String,
}

/// A `@var` line (`type name "label" default`), or None if it can't be read.
pub fn parse_var(value: &str) -> Option<ModVar> {
    let m = re!(r#"^(\S+)\s+(\S+)\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+)\s+([\s\S]*)$"#).captures(value.trim())?;
    let (raw_type, name, raw) = (&m[1], m[2].to_string(), &m[4]);
    let label = unquote(&m[3]);
    let var = |kind: &str, default: String| ModVar {
        name: name.clone(),
        kind: kind.into(),
        label: label.clone(),
        default,
        value: None,
        options: None,
        min: None,
        max: None,
        step: None,
        unit: None,
    };
    match raw_type {
        "text" | "color" => Some(var(raw_type, unquote(raw))),
        "checkbox" => Some(var("checkbox", if unquote(raw) == "1" { "1" } else { "0" }.into())),
        "number" | "range" => {
            let parsed: Vec<Value> =
                if raw.trim().starts_with('[') { loose_json(raw)?.as_array()?.clone() } else { vec![Value::String(raw.trim().into())] };
            let unit_re = re!(r"^[\d.-]+$");
            let unit = parsed.iter().skip(1).find_map(|x| x.as_str().filter(|s| !unit_re.is_match(s))).unwrap_or("").to_string();
            let num_re = re!(r"^-?[\d.]+$");
            let nums: Vec<f64> = parsed
                .iter()
                .skip(1)
                .filter_map(|x| match x {
                    Value::Number(n) => n.as_f64(),
                    Value::String(s) if num_re.is_match(s) => s.parse().ok(),
                    _ => None,
                })
                .collect();
            let default = parsed.first().map_or("undefined".into(), js_string);
            Some(ModVar {
                unit: Some(unit),
                min: nums.first().copied(),
                max: nums.get(1).copied(),
                step: nums.get(2).copied(),
                ..var(raw_type, default)
            })
        }
        "select" | "dropdown" | "image" => {
            let opts = loose_json(raw)?;
            let colon = re!(r"^[^:]*:");
            let pairs: Vec<(String, String)> = match &opts {
                Value::Array(a) => a
                    .iter()
                    .map(|o| {
                        let s = js_string(o);
                        if s.contains('|') {
                            let mut parts = s.split('|');
                            let lbl = parts.next().unwrap_or("").to_string();
                            let val = parts.next().unwrap_or("");
                            (lbl, colon.replace(val, "").into_owned())
                        } else {
                            (s.clone(), s.strip_suffix('*').unwrap_or(&s).to_string())
                        }
                    })
                    .collect(),
                Value::Object(o) => o.iter().map(|(k, v)| (k.clone(), js_string(v))).collect(),
                _ => return None,
            };
            let chosen = pairs.iter().find(|(l, _)| l.ends_with('*')).or(pairs.first())?;
            let options = pairs
                .iter()
                .map(|(l, v)| VarOption { label: colon.replace(l.strip_suffix('*').unwrap_or(l), "").into_owned(), value: v.clone() })
                .collect();
            Some(ModVar { options: Some(options), ..var("select", chosen.1.clone()) })
        }
        _ => None,
    }
}

/// A `@var` as a CSS custom property, with the user's value if it's a valid one.
fn var_declaration(v: &ModVar, user: Option<&String>) -> String {
    let mut value = v.default.clone();
    if let Some(o) = user {
        let ok = match v.kind.as_str() {
            "select" => v.options.as_ref().is_some_and(|opts| opts.iter().any(|x| &x.value == o)),
            "checkbox" => o == "0" || o == "1",
            "number" | "range" => re!(r"^-?\d*\.?\d+$").is_match(o),
            _ => !o.contains([';', '{', '}']), // text and color can't end the declaration
        };
        if ok {
            value = o.clone();
        }
    }
    let unit = if v.kind == "number" || v.kind == "range" { v.unit.clone().unwrap_or_default() } else { String::new() };
    format!("--{}: {value}{unit};", v.name)
}

/// `values`: the user's @var values, by name (see mods::set_mod_vars).
pub fn parse_user_css(id: &str, src: &str, values: Option<&HashMap<String, String>>) -> Mod {
    let empty = HashMap::new();
    let values = values.unwrap_or(&empty);
    let base = base_mod(id, "css");
    let Some(meta) = parse_user_css_meta(src) else {
        return Mod { error: Some("missing the /* ==UserStyle== */ header".into()), ..base };
    };
    let name = non_empty(meta.first("name")).unwrap_or_else(|| base.name.clone());
    let pre = meta.first("preprocessor").map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let described = Mod { name, description: non_empty(meta.first("description")), version: non_empty(meta.first("version")), ..base };
    if let Some(pre) = pre.filter(|p| p != "default") {
        return Mod { error: Some(format!("the {pre} preprocessor isn't supported; only plain CSS")), ..described };
    }

    let mut warnings: Vec<String> = Vec::new();
    let mut decls: Vec<String> = Vec::new();
    let mut mod_vars: Vec<ModVar> = Vec::new();
    for line in meta.all("var") {
        let Some(v) = parse_var(&line) else {
            let what = line.split_whitespace().nth(1).unwrap_or(&line).to_string();
            warnings.push(format!("couldn't read @var {what}"));
            continue;
        };
        decls.push(var_declaration(&v, values.get(&v.name)));
        let user = values.get(&v.name).cloned();
        mod_vars.push(ModVar { value: user, ..v });
    }
    if meta.has("advanced") {
        warnings.push("@advanced isn't supported; use @var".into());
    }

    let body = format!("{}{}", &src[..meta.end - meta.raw.len()], &src[meta.end..]);
    let vars_css = if decls.is_empty() { String::new() } else { format!(":root {{\n  {}\n}}\n", decls.join("\n  ")) };
    let sections: Vec<Section> = split_sections(&body).into_iter().map(|s| Section { css: format!("{vars_css}{}", s.css), rules: s.rules }).collect();
    let any: Vec<ModRule> = sections.iter().flat_map(|s| if s.rules.is_empty() { vec![ModRule::All] } else { s.rules.clone() }).collect();

    let error = if sections.is_empty() { Some("has no CSS".to_string()) } else { None };
    Mod {
        sites: sites_of(&any),
        matches: registration_patterns(&any),
        exclude_matches: vec![],
        filter: Some(ModFilter { any, none: vec![] }),
        sections: Some(sections),
        vars: if mod_vars.is_empty() { None } else { Some(mod_vars) },
        warnings: if warnings.is_empty() { None } else { Some(warnings) },
        error,
        ..described
    }
}

pub fn parse_mod_file(id: &str, src: &str, vars: Option<&HashMap<String, String>>) -> Mod {
    if id.ends_with(CSS_EXT) {
        parse_user_css(id, src, vars)
    } else {
        parse_user_script(id, src)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matching::mod_applies;

    fn userscript(header: &str) -> String {
        let lines: Vec<String> = header.trim().split('\n').map(|l| format!("// {}", l.trim())).collect();
        format!("// ==UserScript==\n{}\n// ==/UserScript==\n\nconsole.log(1);\n", lines.join("\n"))
    }

    fn usercss(body: &str, header: &str) -> String {
        format!("/* ==UserStyle==\n{header}\n==/UserStyle== */\n{body}")
    }

    const DARK: &str = "@name Dark\n@version 1.0";

    fn js(header: &str) -> Mod {
        parse_user_script("a.user.js", &userscript(header))
    }

    // ---------- userscripts ----------

    #[test]
    fn plain_match_script() {
        let m = js("@name  Hide sidebar
            @description  Hides it
            @version 1.2
            @match https://github.com/*
            @exclude-match https://github.com/settings/*
            @grant GM_addStyle
            @noframes");
        assert_eq!(m.error, None);
        assert_eq!(m.name, "Hide sidebar");
        assert_eq!(m.description.as_deref(), Some("Hides it"));
        assert_eq!(m.version.as_deref(), Some("1.2"));
        assert_eq!(m.matches, ["https://github.com/*"]);
        assert_eq!(m.exclude_matches, ["https://github.com/settings/*"]);
        assert_eq!(m.filter, None);
        assert_eq!(m.grants.unwrap(), ["addStyle"]);
        assert_eq!(m.world, "isolated");
        assert!(!m.all_frames);
        assert_eq!(m.run_at, "document_idle");
        assert_eq!(m.sites, ["github.com"]);
    }

    #[test]
    fn no_grants_runs_in_the_page() {
        let m = js("@match https://x.com/*\n@grant none");
        assert_eq!(m.world, "main");
        assert!(m.all_frames);
        assert_eq!(js("@match https://x.com/*").world, "main");
    }

    #[test]
    fn inject_into_and_sandbox_pick_the_world() {
        assert_eq!(js("@match https://x.com/*\n@grant none\n@inject-into content").world, "isolated");
        assert_eq!(js("@match https://x.com/*\n@grant GM_addStyle\n@inject-into page").world, "main");
        assert_eq!(js("@match https://x.com/*\n@sandbox DOM").world, "isolated");
    }

    #[test]
    fn gm_grants_in_both_spellings_unknown_ones_warn() {
        let m = js("@match https://x.com/*
            @grant GM.getValue
            @grant GM_setValue
            @grant GM.xmlHttpRequest
            @grant GM_webRequest
            @grant GM_download
            @grant GM_addStyle
            @grant GM.getResourceUrl
            @grant unsafeWindow
            @grant window.close");
        let mut grants = m.grants.unwrap();
        grants.sort();
        assert_eq!(grants, ["addStyle", "download", "getResourceURL", "getValue", "setValue", "xmlhttpRequest"]);
        assert_eq!(m.warnings.unwrap(), ["unsupported @grant: GM_webRequest"]);
        assert_eq!(m.world, "isolated");
    }

    #[test]
    fn page_world_scripts_cant_use_extension_gm_functions() {
        let m = js("@match https://x.com/*\n@grant GM_setValue\n@grant GM_addStyle\n@inject-into page");
        assert!(m.warnings.unwrap().join(",").contains("GM_setValue can't work"));
    }

    #[test]
    fn any_grant_but_none_means_isolated() {
        assert_eq!(js("@match https://x.com/*\n@grant GM_download").world, "isolated");
        assert_eq!(js("@match https://x.com/*\n@grant none").world, "main");
    }

    #[test]
    fn run_at() {
        let at = |v: &str| js(&format!("@match https://x.com/*\n@run-at {v}")).run_at;
        assert_eq!(at("document-start"), "document_start");
        assert_eq!(at("document-end"), "document_end");
        assert_eq!(at("document-body"), "document_end");
        assert_eq!(at("document-idle"), "document_idle");
    }

    #[test]
    fn include_globs_and_regexes_become_a_filter() {
        let m = js(r"@include https://*.google.tld/search*
            @include /^https?://example\.org/\d+$/
            @exclude *://*/*?nope*");
        assert_eq!(m.error, None);
        assert_eq!(m.matches, ["*://*/*"]);
        assert!(m.filter.is_some());
        let ok = |u: &str| mod_applies(&m, u);
        assert!(ok("https://www.google.com/search?q=1"));
        assert!(ok("https://www.google.co.uk/search?q=1"));
        assert!(!ok("https://www.google.com/maps"));
        assert!(ok("http://example.org/42"));
        assert!(!ok("http://example.org/42x"));
        assert!(!ok("https://www.google.com/search?nope=1"));
        // Exactly what the TypeScript version sent to the extension.
        let f = m.filter.unwrap();
        assert_eq!(
            serde_json::to_value(&f.any[0]).unwrap(),
            json!({ "type": "regex", "source": r"^https:\/\/.*\.google\.(?:[a-z]{2,}|(?:com?|org|net|gov|ac|edu)\.[a-z]{2})\/search.*$", "flags": "i" })
        );
    }

    #[test]
    fn include_star_is_every_site() {
        let m = js("@include *");
        assert!(mod_applies(&m, "https://anything.example/"));
        assert!(m.sites.is_empty());
    }

    #[test]
    fn tampermonkey_only_patterns_are_fixed_or_filtered() {
        assert_eq!(js("@match http*://example.com/*").matches, ["*://example.com/*"]);
        assert_eq!(js("@match https://example.com").matches, ["https://example.com/*"]);
        let tld = js("@match https://www.amazon.tld/*");
        assert!(tld.filter.is_some());
        assert!(mod_applies(&tld, "https://www.amazon.de/dp/1"));
        assert!(!mod_applies(&tld, "https://www.amazon.evil.com/"));
    }

    #[test]
    fn errors_no_header_nowhere_to_run() {
        assert!(parse_user_script("a.user.js", "console.log(1)").error.unwrap().contains("header"));
        assert!(js("@name x").error.unwrap().contains("@match"));
    }

    #[test]
    fn crlf_headers() {
        let m = parse_user_script("a.user.js", "// ==UserScript==\r\n// @name CR\r\n// @match https://x.com/*\r\n// ==/UserScript==\r\nx\r\n");
        assert_eq!(m.error, None);
        assert_eq!(m.name, "CR");
        assert_eq!(m.matches, ["https://x.com/*"]);
    }

    #[test]
    fn require_resource_connect_and_gm_info() {
        let m = js("@name X
            @namespace me
            @match https://x.com/*
            @require https://cdn.example/jquery.js#sha256=abc
            @resource logo https://cdn.example/logo.png
            @connect api.example.com
            @grant GM_xmlhttpRequest");
        assert_eq!(m.require_urls.unwrap(), ["https://cdn.example/jquery.js#sha256=abc"]);
        assert_eq!(Value::Object(m.resource_urls.unwrap()), json!({ "logo": "https://cdn.example/logo.png" }));
        assert_eq!(m.connects.unwrap(), ["api.example.com"]);
        let info = m.info.unwrap();
        assert_eq!(info["script"]["namespace"], "me");
        assert_eq!(info["script"]["noframes"], false);
        assert!(info["scriptMetaStr"].as_str().unwrap().contains("==UserScript=="));
    }

    #[test]
    fn a_mod_on_several_sites_lists_each_once() {
        let m = js(
            "@match https://www.google.com/search*\n@match https://bing.com/*\n@match https://*.google.com/maps/*\n@include https://duckduckgo.com/*",
        );
        assert_eq!(m.sites, ["google.com", "bing.com", "duckduckgo.com"]);
    }

    #[test]
    fn site_names_from_regexes() {
        let site = |inc: &str| js(&format!("@include {inc}")).sites.join(",");
        assert_eq!(site(r"/^https?://www\.example\.org/\d+$/"), "example.org");
        assert_eq!(site(r"/127\.0\.0\.1:8123\/page/"), "127.0.0.1");
        let css = parse_user_css(
            "x.user.css",
            "/* ==UserStyle==\n@name X\n==/UserStyle== */\n@-moz-document regexp(\"http://127\\\\.0\\\\.0\\\\.1(:\\\\d+)?/.*\") { a {} }",
            None,
        );
        assert_eq!(css.sites, ["127.0.0.1"]);
    }

    // ---------- UserCSS ----------

    #[test]
    fn moz_document_sections() {
        let m = parse_user_css(
            "d.user.css",
            &usercss(
                r#"
@namespace url(http://www.w3.org/1999/xhtml);
/* a comment */
@-moz-document domain("github.com"), url-prefix("https://gist.github.com/") {
  body { color: red; }
  @media (min-width: 1px) { a { color: blue; } }
}
@-moz-document regexp("https?://example\\.com/\\d+") {
  p { margin: 0 }
}
"#,
                DARK,
            ),
            None,
        );
        assert_eq!(m.error, None);
        assert_eq!(m.name, "Dark");
        let sections = m.sections.clone().unwrap();
        assert_eq!(sections.len(), 2);
        assert!(sections[0].css.contains("@media"));
        assert_eq!(sections[0].rules, [ModRule::Domain { value: "github.com".into() }, ModRule::Prefix { value: "https://gist.github.com/".into() }]);
        assert_eq!(sections[1].rules, [ModRule::Regex { source: r"^(?:https?://example\.com/\d+)$".into(), flags: None }]);
        assert_eq!(serde_json::to_value(&sections[1].rules[0]).unwrap(), json!({ "type": "regex", "source": r"^(?:https?://example\.com/\d+)$" }));
        assert_eq!(m.matches, ["*://*/*"]);
        assert!(mod_applies(&m, "https://api.github.com/x"));
        assert!(mod_applies(&m, "https://example.com/12"));
        assert!(!mod_applies(&m, "https://example.com/12/x"));
        assert!(!mod_applies(&m, "https://gitlab.com/"));
        assert_eq!(m.sites, ["github.com", "example.com"]);
        assert_eq!(m.run_at, "document_start");
    }

    #[test]
    fn narrow_registration_when_every_rule_has_a_host() {
        let m =
            parse_user_css("d.user.css", &usercss(r#"@-moz-document domain("github.com"), url("https://example.com/a?b=1") { a{} }"#, DARK), None);
        let mut matches = m.matches;
        matches.sort();
        assert_eq!(matches, ["*://*.github.com/*", "https://example.com/a*"]);
    }

    #[test]
    fn code_outside_sections_applies_everywhere() {
        let only_global = parse_user_css("d.user.css", &usercss("body { color: red }", DARK), None);
        assert_eq!(only_global.sections.as_ref().unwrap().len(), 1);
        assert!(mod_applies(&only_global, "https://anything.example/"));
        let sections_only = parse_user_css("d.user.css", &usercss(r#"/* hi */ @namespace x; @-moz-document domain("a.com") { a{} }"#, DARK), None);
        assert_eq!(sections_only.sections.as_ref().unwrap().len(), 1);
        assert!(!mod_applies(&sections_only, "https://b.com/"));
    }

    #[test]
    fn strings_and_comments_dont_confuse_the_section_scanner() {
        let s = split_sections(r#"@-moz-document domain("a.com") { a::before { content: "}"; } /* } */ b { c: d } }"#);
        assert_eq!(s.len(), 1);
        assert!(s[0].css.ends_with("b { c: d }"));
    }

    #[test]
    fn var_defaults_become_custom_properties() {
        let m = parse_user_css(
            "d.user.css",
            &usercss(
                r#"@-moz-document domain("a.com") { a { color: var(--accent) } }"#,
                "@name V
@var color accent \"Accent color\" #ff0000
@var checkbox compact \"Compact\" 1
@var number size \"Size\" [12, 8, 20, 1, \"px\"]
@var select theme \"Theme\" {
  \"Light\": \"#fff\",
  \"Dark*\": \"#000\"
}",
            ),
            None,
        );
        assert_eq!(m.error, None);
        assert_eq!(m.warnings, None);
        let css = &m.sections.unwrap()[0].css;
        assert!(css.contains("--accent: #ff0000;"));
        assert!(css.contains("--compact: 1;"));
        assert!(css.contains("--size: 12px;"));
        assert!(css.contains("--theme: #000;"), "{css}");
    }

    #[test]
    fn var_values_the_user_set_replace_the_defaults_if_valid() {
        let src = usercss(
            "a { color: var(--accent) }",
            "@name V
@var color accent \"Accent color\" #ff0000
@var range size \"Size\" [12, 8, 20, 1, \"px\"]
@var select theme \"Theme\" [\"light:Light|#fff\", \"dark:Dark*|#000\"]
@var text font \"Font\" \"serif\"",
        );
        let values: HashMap<String, String> = [("accent", "#00ff00"), ("size", "14"), ("theme", "#fff"), ("font", "x; } body { display: none")]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let m = parse_user_css("d.user.css", &src, Some(&values));
        let css = &m.sections.as_ref().unwrap()[0].css;
        assert!(css.contains("--accent: #00ff00;"));
        assert!(css.contains("--size: 14px;"));
        assert!(css.contains("--theme: #fff;"));
        assert!(css.contains("--font: serif;")); // can't break out of the declaration
        let vars = m.vars.unwrap();
        let summary: Vec<(String, String, String, String, Option<String>)> =
            vars.iter().map(|v| (v.name.clone(), v.kind.clone(), v.label.clone(), v.default.clone(), v.value.clone())).collect();
        let s = |x: &str| x.to_string();
        assert_eq!(
            summary,
            [
                (s("accent"), s("color"), s("Accent color"), s("#ff0000"), Some(s("#00ff00"))),
                (s("size"), s("range"), s("Size"), s("12"), Some(s("14"))),
                (s("theme"), s("select"), s("Theme"), s("#000"), Some(s("#fff"))),
                (s("font"), s("text"), s("Font"), s("serif"), Some(s("x; } body { display: none"))),
            ]
        );
        assert_eq!((vars[1].min, vars[1].max, vars[1].step, vars[1].unit.as_deref()), (Some(8.0), Some(20.0), Some(1.0), Some("px")));
        assert_eq!(
            vars[2].options.clone().unwrap(),
            [VarOption { label: s("Light"), value: s("#fff") }, VarOption { label: s("Dark"), value: s("#000") }]
        );
        let bad: HashMap<String, String> = [(s("theme"), s("#123"))].into_iter().collect();
        let css = &parse_user_css("d.user.css", &src, Some(&bad)).sections.unwrap()[0].css;
        assert!(css.contains("--theme: #000;"));
    }

    #[test]
    fn preprocessors_arent_supported() {
        assert!(parse_user_css("d.user.css", &usercss("a{}", "@name P\n@preprocessor stylus"), None).error.unwrap().contains("stylus"));
        assert!(parse_user_css("d.user.css", "a{}", None).error.unwrap().contains("header"));
    }
}
