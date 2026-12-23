//! MCP tools for one conversation. Help is local. Browser calls go to the
//! extension for this conversation's tab, even after the user switches tabs.

use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::rpc::{Incoming, METHOD_NOT_FOUND};
use crate::tools::BrowserCall;

/// MCP protocol versions we answer to, newest first.
const PROTOCOL_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];

/// How long a browser call may take, unless a tool says otherwise.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);

/// Sorted (topic, article) pairs from knowledge/, embedded by build.rs.
const HELP: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/help.rs"));

/// The tools' annotations are honest hints for the agent's own approval rules:
/// Antigravity's Auto mode, for one, runs readOnlyHint tools without asking.
fn tools() -> Value {
    let topics: Vec<_> = HELP.iter().map(|(topic, _)| *topic).collect();
    let empty = json!({ "type": "object", "properties": {} });
    json!([
        {
            "name": "eyepatch_help",
            "description": "Read a help article for this version of Eyepatch. Use for questions about features, settings, importing mods, storage, privacy or troubleshooting. Works locally without reading the page.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": { "topic": { "type": "string", "enum": topics } },
                "required": ["topic"],
            },
        },
        {
            "name": "draft_feedback",
            "description": "After the user agrees to draft Eyepatch feedback, preview a plain-text report in chat. The user can cancel or open the editable form. Never submits. Omit private details, URLs, credentials and transcripts.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "message": { "type": "string", "minLength": 1, "maxLength": 5000, "description": "Concise report with steps, expected and actual behavior, and fixes tried when known. Label hypotheses." }
                },
                "required": ["message"],
            },
        },
        {
            "name": "get_tab",
            "description": "Get both tabs: the user's (the one this conversation belongs to: its URL and title now, its URL when the user's message was sent, whether it has navigated since, whether the user is viewing it) and your workspace's (URL and title, if it's open).",
            "annotations": { "readOnlyHint": true },
            "inputSchema": empty,
        },
        {
            "name": "get_page_content",
            "description": "Read the tab's DOM. Returns visible text or outerHTML of the element matching `selector` (default: document.body). Long output is truncated to maxChars.",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string", "enum": ["workspace", "user"], "default": "workspace", "description": "workspace (default): your own tab, with your latest mod changes. user: the user's tab, as they see it" },
                    "selector": { "type": "string" },
                    "format": { "type": "string", "enum": ["text", "html"], "default": "html" },
                    "maxChars": { "type": "integer", "exclusiveMinimum": 0, "maximum": 200000, "default": 30000 },
                },
            },
        },
        {
            "name": "query_selector_all",
            "description": "List elements in the tab matching a CSS selector: tag, id, classes, a text snippet and an outerHTML snippet for each. Use it to find stable selectors before writing a mod.",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string", "enum": ["workspace", "user"], "default": "workspace", "description": "workspace (default): your own tab, with your latest mod changes. user: the user's tab, as they see it" },
                    "selector": { "type": "string" },
                    "limit": { "type": "integer", "exclusiveMinimum": 0, "maximum": 200, "default": 20 },
                },
                "required": ["selector"],
            },
        },
        {
            "name": "run_js",
            "description": "Run JavaScript in the tab and return the value of the last expression (JSON-serialized). world 'isolated' (default) sees the DOM only; 'main' also sees the page's own JS globals. Use for inspecting and for trying out a change before saving it as a mod. Effects are not persisted.",
            "annotations": { "readOnlyHint": false, "destructiveHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string", "enum": ["workspace", "user"], "default": "workspace", "description": "workspace (default): your own tab, with your latest mod changes. user: the user's tab, as they see it" },
                    "code": { "type": "string" },
                    "world": { "type": "string", "enum": ["isolated", "main"], "default": "isolated" },
                },
                "required": ["code"],
            },
        },
        {
            "name": "screenshot",
            "description": "Capture the tab's viewport as a PNG, scaled to CSS pixels (so image coordinates match getBoundingClientRect / elementFromPoint unless a scale factor is reported). With `widths` (1 to 8 of them, each 240-3840; workspace only), capture it once at each of those viewport widths instead, the way DevTools' device toolbar does: media queries and resize handlers see that width, so it shows the layouts the page has at other widths (another column, a sidebar that's hidden at the user's width, a mobile menu).",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string", "enum": ["workspace", "user"], "default": "workspace", "description": "workspace (default): your own tab, with your latest mod changes. user: the user's tab, as they see it" },
                    "widths": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 8,
                        "items": { "type": "integer", "exclusiveMinimum": 239, "maximum": 3840 },
                        "description": "1 to 8 viewport widths in CSS px, each 240-3840, e.g. [390, 768, 1280]. Omit to capture the tab at the user's width.",
                    },
                },
            },
        },
        {
            "name": "get_console_logs",
            "description": "Read console output and uncaught errors from the tab: messages from the page itself (world 'page') and from mods (world 'mods'). Capture starts when each page in this tab begins loading (messages logged in the first moments of a load can be missed).",
            "annotations": { "readOnlyHint": true },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string", "enum": ["workspace", "user"], "default": "workspace", "description": "workspace (default): your own tab, with your latest mod changes. user: the user's tab, as they see it" },
                    "limit": { "type": "integer", "exclusiveMinimum": 0, "maximum": 300, "default": 50 },
                    "levels": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["error", "warn", "log", "info", "uncaught", "unhandledrejection"] },
                        "description": "Only these levels (default: all)",
                    },
                },
            },
        },
        {
            "name": "navigate",
            "description": "Load another http(s) URL in your workspace and wait for it to finish loading; returns the final URL and title. Use it to check a mod on other sites or pages it applies to. The workspace stays on the new page. The user's tab doesn't move.",
            "annotations": { "readOnlyHint": false, "destructiveHint": false },
            "inputSchema": {
                "type": "object",
                "properties": { "url": { "type": "string", "description": "Absolute http(s) URL" } },
                "required": ["url"],
            },
        },
        {
            "name": "reload_tab",
            "description": "Reload your workspace (e.g. to see a JS mod run from a clean page). The user's tab isn't reloaded.",
            "annotations": { "readOnlyHint": false, "destructiveHint": false },
            "inputSchema": empty,
        },
        {
            "name": "ask_user",
            "description": "Ask the user one to four multiple-choice questions in the side panel and wait for the answers. Use it when you need a decision only the user can make (which of several approaches, which element they meant, what to do in a case they didn't mention) instead of asking in your reply. Each question has 2-6 options; the user can also type an answer of their own, or skip. Use this rather than any built-in tool for asking the user questions.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "questions": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 4,
                        "items": {
                            "type": "object",
                            "properties": {
                                "question": { "type": "string", "minLength": 1, "description": "The question, ending with a question mark" },
                                "options": {
                                    "type": "array",
                                    "minItems": 2,
                                    "maxItems": 6,
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "label": { "type": "string", "minLength": 1, "description": "The choice, in 1-5 words" },
                                            "description": { "type": "string", "description": "What choosing it means, if the label doesn't say" },
                                        },
                                        "required": ["label"],
                                    },
                                },
                                "multiSelect": { "type": "boolean", "default": false, "description": "Let the user pick more than one option" },
                            },
                            "required": ["question", "options"],
                        },
                    },
                },
                "required": ["questions"],
            },
        },
    ])
}

#[cfg(test)]
pub fn names() -> Vec<String> {
    tools().as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
}

/// Check arguments against a tool's input schema, filling in defaults. Only
/// the parts of JSON Schema the tools above use.
fn validate(schema: &Value, args: &Value) -> Result<Value, String> {
    let given = match args {
        Value::Null => Map::new(),
        Value::Object(o) => o.clone(),
        _ => return Err("expected an object".into()),
    };
    let mut out = Map::new();
    let props = schema["properties"].as_object().cloned().unwrap_or_default();
    for (key, prop) in &props {
        let value = match given.get(key) {
            Some(v) if !v.is_null() => v.clone(),
            _ => match prop.get("default") {
                Some(d) => d.clone(),
                None if schema["required"].as_array().is_some_and(|r| r.iter().any(|k| k == key)) => {
                    return Err(format!("{key}: required"));
                }
                None => continue,
            },
        };
        out.insert(key.clone(), check(key, prop, &value)?);
    }
    Ok(Value::Object(out))
}

/// Check one value, returning it with any defaults inside it filled in.
fn check(key: &str, prop: &Value, value: &Value) -> Result<Value, String> {
    match prop["type"].as_str() {
        Some("string") => {
            let s = value.as_str().ok_or_else(|| format!("{key}: expected a string"))?;
            if prop["minLength"].as_u64().is_some_and(|m| (s.trim().chars().count() as u64) < m) {
                return Err(format!("{key}: too short"));
            }
            // HTML textarea maxlength counts UTF-16 code units.
            if prop["maxLength"].as_u64().is_some_and(|m| s.encode_utf16().count() as u64 > m) {
                return Err(format!("{key}: too long"));
            }
            if let Some(options) = prop["enum"].as_array() {
                if !options.iter().any(|o| o == s) {
                    return Err(format!("{key}: expected one of {}", options.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")));
                }
            }
        }
        Some("integer") => {
            let n = value.as_f64().filter(|n| n.fract() == 0.0).ok_or_else(|| format!("{key}: expected an integer"))?;
            if prop["exclusiveMinimum"].as_f64().is_some_and(|m| n <= m) || prop["maximum"].as_f64().is_some_and(|m| n > m) {
                return Err(format!("{key}: out of range"));
            }
        }
        Some("boolean") => {
            value.as_bool().ok_or_else(|| format!("{key}: expected true or false"))?;
        }
        Some("array") => {
            let items = value.as_array().ok_or_else(|| format!("{key}: expected an array"))?;
            if prop["minItems"].as_u64().is_some_and(|m| (items.len() as u64) < m)
                || prop["maxItems"].as_u64().is_some_and(|m| items.len() as u64 > m)
            {
                let (min, max) = (prop["minItems"].as_u64().unwrap_or(0), prop["maxItems"].as_u64());
                return Err(format!("{key}: expected {}", max.map_or(format!("at least {min} items"), |max| format!("{min} to {max} items"))));
            }
            return items
                .iter()
                .enumerate()
                .map(|(i, item)| check(&format!("{key}[{i}]"), &prop["items"], item))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::Array);
        }
        Some("object") => return validate(prop, value).map_err(|e| format!("{key}.{e}")),
        _ => {}
    }
    Ok(value.clone())
}

fn text_content(value: &Value) -> Value {
    let text = match value {
        Value::String(s) => s.clone(),
        v => serde_json::to_string_pretty(v).unwrap_or_default(),
    };
    json!({ "type": "text", "text": text })
}

fn error_result(message: &str) -> Value {
    json!({ "isError": true, "content": [{ "type": "text", "text": message }] })
}

/// A screenshot, or one per width (`shots`), each followed by how to read it.
fn render_screenshot(result: &Value) -> Vec<Value> {
    let Some(shots) = result["shots"].as_array() else { return render_shot(result, "Screenshot") };
    shots.iter().flat_map(|shot| render_shot(shot, &format!("At a {}px-wide viewport: screenshot", shot["viewportWidth"]))).collect()
}

fn render_shot(shot: &Value, what: &str) -> Vec<Value> {
    let ratio = shot["cssPxPerImagePx"].as_f64().unwrap_or(1.0);
    let (w, h) = (&shot["width"], &shot["height"]);
    let note = if (ratio - 1.0).abs() < 0.01 {
        format!("{what} {w}x{h}; 1 image px = 1 CSS px.")
    } else {
        format!("{what} {w}x{h} of a {}px-wide viewport; multiply image coordinates by {ratio:.3} to get CSS px.", shot["viewportWidth"])
    };
    vec![json!({ "type": "image", "data": shot["base64"], "mimeType": "image/png" }), json!({ "type": "text", "text": note })]
}

/// Answer help locally. For browser tools, prefix the result with any warning
/// it attached (such as "the user navigated this tab") so the agent can't miss it.
async fn call_tool(call: &BrowserCall, name: &str, args: &Value) -> Value {
    let tools = tools();
    let Some(tool) = tools.as_array().unwrap().iter().find(|t| t["name"] == name) else {
        return error_result(&format!("Tool {name} not found"));
    };
    let args = match validate(&tool["inputSchema"], args) {
        Ok(a) => a,
        Err(e) => return error_result(&format!("Invalid arguments for tool {name}: {e}")),
    };
    if name == "eyepatch_help" {
        let Some((_, text)) = HELP.iter().find(|(topic, _)| args["topic"] == *topic) else {
            return error_result("Unknown help topic");
        };
        return json!({ "content": [{ "type": "text", "text": text }] });
    }
    // The guide also covers sensitive details that can't be recognized mechanically.
    if name == "draft_feedback" && args["message"].as_str().is_some_and(|s| s.contains("://")) {
        return error_result("Remove URLs from the draft. Describe the site or page in general terms.");
    }
    let timeout = match name {
        // Wait for the user to answer, which has no time limit.
        "ask_user" | "draft_feedback" => None,
        // Up to 8 widths, each given time to lay out.
        "screenshot" => Some(Duration::from_secs(60)),
        _ => Some(DEFAULT_TIMEOUT),
    };
    match call(name.to_string(), args, timeout).await {
        Err(e) => error_result(&e),
        Ok(r) => {
            let mut content = match name {
                "screenshot" => render_screenshot(&r.result),
                _ => vec![text_content(&r.result)],
            };
            if let Some(w) = r.warning {
                content.insert(0, json!({ "type": "text", "text": w }));
            }
            json!({ "content": content })
        }
    }
}

/// The MCP server's message handler for one conversation's tools.
pub fn handler(call: BrowserCall) -> impl Fn(Incoming) + 'static {
    move |msg| {
        let Incoming::Request { method, params, reply } = msg else { return };
        match method.as_str() {
            "initialize" => {
                let asked = params["protocolVersion"].as_str().unwrap_or_default();
                let version = PROTOCOL_VERSIONS.iter().find(|v| **v == asked).unwrap_or(&PROTOCOL_VERSIONS[0]);
                reply.ok(json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": { "name": "eyepatch", "version": "0.1.0" },
                }));
            }
            "ping" => reply.ok(json!({})),
            "tools/list" => reply.ok(json!({ "tools": tools() })),
            "tools/call" => {
                let call = call.clone();
                tokio::task::spawn_local(async move {
                    let name = params["name"].as_str().unwrap_or_default().to_string();
                    let result = call_tool(&call, &name, &params["arguments"]).await;
                    reply.ok(result);
                });
            }
            _ => reply.err(METHOD_NOT_FOUND, &format!("Method not found: {method}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn invalid_drafts_never_reach_the_browser() {
        let offline: BrowserCall = std::rc::Rc::new(|_, _, _| panic!("unexpected browser call"));
        for args in [
            json!({}),
            json!({"message": "  "}),
            json!({"message": 1}),
            json!({"message": "🦜".repeat(2501)}),
            json!({"message": "Visit https://example.com/private"}),
        ] {
            assert_eq!(call_tool(&offline, "draft_feedback", &args).await["isError"], true);
        }
        assert_eq!(call_tool(&offline, "open_feedback", &json!({})).await["isError"], true);
    }

    #[tokio::test]
    async fn help_topics_are_complete_and_never_call_the_browser() {
        let offline: BrowserCall = std::rc::Rc::new(|_, _, _| panic!("help must stay local"));
        let tools = tools();
        let help = tools.as_array().unwrap().iter().find(|t| t["name"] == "eyepatch_help").unwrap();
        let topics = help["inputSchema"]["properties"]["topic"]["enum"].as_array().unwrap();
        let mut files: Vec<_> = std::fs::read_dir("knowledge")
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|p| p.extension().is_some_and(|ext| ext == "md"))
            .map(|p| p.file_stem().unwrap().to_str().unwrap().to_owned())
            .collect();
        files.sort();
        assert!(!files.is_empty());
        assert_eq!(topics, &files);
        for topic in topics {
            let result = call_tool(&offline, "eyepatch_help", &json!({ "topic": topic })).await;
            let content = &result["content"][0];
            assert_eq!(content["type"], "text");
            let text = content["text"].as_str().unwrap();
            assert!(!text.is_empty() && !text.starts_with("---") && !text.contains("](./"), "{topic}");
        }
        for args in [json!({}), json!({"topic": 1}), json!({"topic": "../README"})] {
            let result = call_tool(&offline, "eyepatch_help", &args).await;
            assert_eq!(result["isError"], true);
            assert!(result["content"][0]["text"].as_str().unwrap().contains("topic"));
        }
    }

    #[test]
    fn arguments_get_defaults_and_are_checked() {
        let tools = tools();
        let schema = |name: &str| tools.as_array().unwrap().iter().find(|t| t["name"] == name).unwrap()["inputSchema"].clone();
        assert_eq!(validate(&schema("get_page_content"), &Value::Null).unwrap(), json!({ "tab": "workspace", "format": "html", "maxChars": 30000 }));
        assert!(validate(&schema("get_page_content"), &json!({ "tab": "other" })).is_err());
        assert!(validate(&schema("get_page_content"), &json!({ "format": "pdf" })).is_err());
        assert!(validate(&schema("get_page_content"), &json!({ "maxChars": 0 })).is_err());
        assert!(validate(&schema("query_selector_all"), &json!({})).unwrap_err().contains("selector"));
        assert_eq!(validate(&schema("run_js"), &json!({ "code": "1" })).unwrap(), json!({ "tab": "workspace", "code": "1", "world": "isolated" }));
        assert!(validate(&schema("get_console_logs"), &json!({ "levels": ["error", "nope"] })).is_err());
    }

    #[test]
    fn questions_are_checked_all_the_way_down() {
        let tools = tools();
        let schema = tools.as_array().unwrap().iter().find(|t| t["name"] == "ask_user").unwrap()["inputSchema"].clone();
        let q = |options: Value| json!({ "questions": [{ "question": "Which side?", "options": options }] });
        let ok = validate(&schema, &q(json!([{ "label": "Left" }, { "label": "Right", "description": "Next to the scroll bar" }]))).unwrap();
        assert_eq!(ok["questions"][0]["multiSelect"], json!(false));
        assert!(validate(&schema, &q(json!([{ "label": "Left" }]))).unwrap_err().contains("2 to 6 items"));
        assert!(validate(&schema, &q(json!([{ "label": "Left" }, { "label": " " }]))).unwrap_err().contains("label: too short"));
        assert!(validate(&schema, &q(json!([{ "label": "Left" }, { "name": "Right" }]))).unwrap_err().contains("label: required"));
        assert!(validate(&schema, &json!({ "questions": [] })).is_err());
        assert!(validate(
            &schema,
            &json!({ "questions": [{ "question": "Q?", "options": [{ "label": "a" }, { "label": "b" }], "multiSelect": "yes" }] })
        )
        .is_err());
    }

    #[test]
    fn screenshots_say_how_to_scale() {
        let one = render_screenshot(&json!({ "base64": "x", "width": 800, "height": 600, "viewportWidth": 800, "cssPxPerImagePx": 1 }));
        assert_eq!(one[1]["text"], "Screenshot 800x600; 1 image px = 1 CSS px.");
        let scaled = render_screenshot(&json!({ "base64": "x", "width": 800, "height": 600, "viewportWidth": 1600, "cssPxPerImagePx": 2 }));
        assert_eq!(scaled[1]["text"], "Screenshot 800x600 of a 1600px-wide viewport; multiply image coordinates by 2.000 to get CSS px.");
    }

    #[test]
    fn screenshots_at_widths() {
        let tools = tools();
        let schema = tools.as_array().unwrap().iter().find(|t| t["name"] == "screenshot").unwrap()["inputSchema"].clone();
        assert_eq!(validate(&schema, &Value::Null).unwrap(), json!({ "tab": "workspace" }));
        assert_eq!(validate(&schema, &json!({ "widths": [390, 1280] })).unwrap(), json!({ "tab": "workspace", "widths": [390, 1280] }));
        assert!(validate(&schema, &json!({ "widths": [] })).is_err());
        assert!(validate(&schema, &json!({ "widths": [100] })).is_err());
        assert!(validate(&schema, &json!({ "widths": [390, 768, 1024, 1280, 1920, 2000, 2400, 3000] })).is_ok());
        assert!(validate(&schema, &json!({ "widths": [390, 768, 1024, 1280, 1920, 2000, 2400, 3000, 3840] })).unwrap_err().contains("1 to 8 items"));

        let shot = |w: u32| json!({ "base64": "x", "width": w, "height": 600, "viewportWidth": w, "cssPxPerImagePx": 1 });
        let both = render_screenshot(&json!({ "shots": [shot(390), shot(1280)] }));
        assert_eq!(both.len(), 4);
        assert_eq!(both[0]["type"], "image");
        assert_eq!(both[1]["text"], "At a 390px-wide viewport: screenshot 390x600; 1 image px = 1 CSS px.");
        assert_eq!(both[3]["text"], "At a 1280px-wide viewport: screenshot 1280x600; 1 image px = 1 CSS px.");
    }
}
