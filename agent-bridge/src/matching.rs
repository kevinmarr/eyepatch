//! Which pages a mod applies to, decided exactly as the extension will.
//! Same logic as extension/match.js.
//!
//! Most mods use only Chrome match patterns
//! (https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns),
//! which Chrome checks itself. Userscript `@include` globs and regexes and
//! UserCSS `@-moz-document` rules can't be expressed as match patterns, so those
//! mods register broadly and carry a `filter` that's checked in the page too.

use serde::Serialize;
use url::Url;

use crate::modfile::Mod;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ModRule {
    All,
    /// A Chrome match pattern.
    Match {
        value: String,
    },
    Regex {
        source: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        flags: Option<String>,
    },
    /// UserCSS `domain()`: the host or any subdomain.
    Domain {
        value: String,
    },
    /// UserCSS `url()`: the exact URL.
    Url {
        value: String,
    },
    /// UserCSS `url-prefix()`.
    Prefix {
        value: String,
    },
}

/// Applies where any `any` rule matches and no `none` rule does.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ModFilter {
    pub any: Vec<ModRule>,
    pub none: Vec<ModRule>,
}

/// A JavaScript regex (source and flags) as a fancy_regex, or None if it can't be compiled.
pub fn js_regex(source: &str, flags: &str) -> Option<fancy_regex::Regex> {
    let mut prefix = String::new();
    for f in ['i', 'm', 's'] {
        if flags.contains(f) {
            prefix.push(f);
        }
    }
    let pattern = if prefix.is_empty() { source.to_string() } else { format!("(?{prefix}){source}") };
    fancy_regex::Regex::new(&pattern).ok()
}

/// Whether one rule matches a URL.
pub fn rule_matches(rule: &ModRule, href: &str) -> bool {
    let Ok(url) = Url::parse(href) else { return false };
    let scheme = url.scheme();
    let host = url.host_str().unwrap_or("").to_lowercase();
    match rule {
        ModRule::All => ["http", "https", "file", "ftp"].contains(&scheme),
        ModRule::Regex { source, flags } => js_regex(source, flags.as_deref().unwrap_or("")).is_some_and(|re| re.is_match(href).unwrap_or(false)),
        ModRule::Domain { value } => {
            let d = value.to_lowercase();
            host == d || host.ends_with(&format!(".{d}"))
        }
        ModRule::Url { value } => href == value || href.split('#').next() == Some(value.as_str()),
        ModRule::Prefix { value } => href.starts_with(value.as_str()),
        ModRule::Match { value: pattern } => {
            if pattern == "<all_urls>" {
                return ["http", "https", "file", "ftp", "ws", "wss"].contains(&scheme);
            }
            static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
            let re = RE.get_or_init(|| regex::Regex::new(r"^(\*|[a-z-]+)://([^/]*)(/.*)$").unwrap());
            let Some(m) = re.captures(pattern) else { return false };
            let (p_scheme, p_host, p_path) = (&m[1], &m[2], &m[3]);
            // `*` scheme means http or https only.
            if if p_scheme == "*" { scheme != "http" && scheme != "https" } else { p_scheme != scheme } {
                return false;
            }
            // Ports aren't part of the host match.
            static PORT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
            let port = PORT.get_or_init(|| regex::Regex::new(r":\d+$").unwrap());
            let want = port.replace(&p_host.to_lowercase(), "").into_owned();
            if scheme != "file" && want != "*" {
                if let Some(base) = want.strip_prefix("*.") {
                    if host != base && !host.ends_with(&format!(".{base}")) {
                        return false;
                    }
                } else if host != want {
                    return false;
                }
            }
            let glob = format!("^{}$", p_path.split('*').map(regex::escape).collect::<Vec<_>>().join(".*"));
            let mut target = url.path().to_string();
            if let Some(q) = url.query() {
                if !q.is_empty() {
                    target.push('?');
                    target.push_str(q);
                }
            }
            regex::Regex::new(&glob).is_ok_and(|g| g.is_match(&target))
        }
    }
}

pub fn matches_pattern(pattern: &str, url: &str) -> bool {
    rule_matches(&ModRule::Match { value: pattern.to_string() }, url)
}

pub fn filter_applies(filter: &ModFilter, url: &str) -> bool {
    filter.any.iter().any(|r| rule_matches(r, url)) && !filter.none.iter().any(|r| rule_matches(r, url))
}

pub fn mod_applies(m: &Mod, url: &str) -> bool {
    applies(&m.matches, &m.exclude_matches, m.filter.as_ref(), url)
}

pub fn applies(matches: &[String], exclude: &[String], filter: Option<&ModFilter>, url: &str) -> bool {
    if let Some(f) = filter {
        return filter_applies(f, url);
    }
    matches.iter().any(|p| matches_pattern(p, url)) && !exclude.iter().any(|p| matches_pattern(p, url))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn match_patterns() {
        let cases: &[(&str, &str, bool)] = &[
            ("https://substack.com/*", "https://substack.com/home/post/p-1", true),
            ("https://*.substack.com/*", "https://simplealpha.substack.com/p/x?utm=1", true),
            ("https://*.substack.com/*", "https://substack.com/", true),
            ("https://*.substack.com/*", "https://notsubstack.com/", false),
            ("https://*.substack.com/*", "https://substack.com.evil.io/", false),
            ("*://example.com/*", "http://example.com/a", true),
            ("*://example.com/*", "file:///example.com/a", false),
            ("https://example.com/foo*", "https://example.com/foobar", true),
            ("https://example.com/foo*", "https://example.com/bar", false),
            ("https://example.com/*bar", "https://example.com/x?y=bar", true),
            ("http://localhost/*", "http://localhost:3000/app", true),
            ("<all_urls>", "chrome://extensions", false),
            ("<all_urls>", "https://a.b/c", true),
            ("https://example.com/a.b", "https://example.com/aXb", false),
        ];
        for (pattern, url, want) in cases {
            assert_eq!(matches_pattern(pattern, url), *want, "{pattern} vs {url}");
        }
    }

    #[test]
    fn exclude_matches() {
        assert!(!applies(
            &["https://*.substack.com/*".into()],
            &["https://*.substack.com/account*".into()],
            None,
            "https://x.substack.com/account/settings"
        ));
    }
}
