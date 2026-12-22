// Embeds the help articles on every platform and the icon and version on Windows.
include!("windows/resources.rs");

fn main() {
    embed_help();
    embed_windows_resources("Eyepatch Agent Bridge", "eyepatch-agent-bridge.exe", env!("CARGO_PKG_VERSION"), None);
}

/// The filenames are the MCP topics. Package just the body of each article,
/// replacing links to sibling Markdown files with their readable labels.
/// The agent's working directory is the user's mods folder.
fn embed_help() {
    use std::fs;
    use std::path::PathBuf;

    println!("cargo:rerun-if-changed=knowledge");
    let slug = regex::Regex::new(r"^[a-z0-9]+(-[a-z0-9]+)*$").unwrap();
    let link = regex::Regex::new(r"\[([^\]]+)\]\(\./([^)]+)\.md\)").unwrap();
    let mut articles = std::collections::BTreeMap::new();
    for entry in fs::read_dir("knowledge").expect("read knowledge directory") {
        let path = entry.unwrap().path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("md") {
            continue;
        }
        let topic = path.file_stem().unwrap().to_str().unwrap().to_owned();
        assert!(slug.is_match(&topic), "invalid help topic: {topic}");
        let source = fs::read_to_string(&path).unwrap().replace("\r\n", "\n");
        let (_, body) = source.strip_prefix("---\n").and_then(|s| s.split_once("\n---\n")).unwrap_or_else(|| panic!("missing front matter: {topic}"));
        assert!(!body.trim().is_empty(), "empty help article: {topic}");
        assert!(articles.insert(topic.clone(), body.trim().to_owned()).is_none(), "duplicate help topic: {topic}");
    }
    assert!(!articles.is_empty(), "no help articles found");
    let mut table = String::from("&[\n");
    for (topic, body) in &articles {
        for captures in link.captures_iter(body) {
            assert!(articles.contains_key(&captures[2]), "{topic} links to missing topic {}", &captures[2]);
        }
        let text = link.replace_all(body, "$1");
        table.push_str(&format!("({topic:?}, {text:?}),\n"));
    }
    table.push(']');
    fs::write(PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("help.rs"), table).unwrap();
}
