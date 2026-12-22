// Readable titles for Eyepatch's own browser tools. Agents title tool calls
// with the raw MCP name ("mcp__eyepatch__run_js" from Claude,
// "eyepatch.run_js" from others); other tools keep the agent's title.

const BROWSER_TOOLS = {
  draft_feedback: { title: "Draft feedback", icon: "file-text" },
  eyepatch_help: { title: "Check Eyepatch help", icon: "circle-help" },
  get_tab: { title: "Check the tab", icon: "globe" },
  get_page_content: { title: "Read the page", icon: "file-text" },
  query_selector_all: { title: "Find elements", icon: "search" },
  run_js: { title: "Run JavaScript in the page", icon: "code" },
  screenshot: { title: "Take a screenshot", icon: "camera" },
  get_console_logs: { title: "Read the console", icon: "square-terminal" },
  reload_tab: { title: "Reload the page", icon: "refresh-cw" },
  navigate: { title: "Open a page", icon: "square-arrow-out-up-right" },
  ask_user: { title: "Ask you a question", icon: "circle-help" },
};

/** The browser tool a call is for, if it's one of ours. */
export function browserTool(title) {
  const m = /eyepatch[^a-z0-9]{1,3}([a-z_]+)/i.exec(title ?? "");
  return m && BROWSER_TOOLS[m[1]] ? { name: m[1], ...BROWSER_TOOLS[m[1]] } : null;
}

/** A tool call's title as Markdown, e.g. "Find elements `.toc a`", "Open a page `https://…`". */
export function toolTitle(call) {
  const tool = browserTool(call?.title);
  if (!tool) return call?.title ?? call?.kind ?? "Tool";
  const arg = call.rawInput?.selector ?? call.rawInput?.url;
  return typeof arg === "string" && arg && !arg.includes("`") ? `${tool.title} \`${arg}\`` : tool.title;
}

// Option names that make a permission request a yes / no decision.
const PERMISSION_WORDS = /^(allow|always|approve|accept|yes|ok|proceed|continue|run|deny|reject|decline|no|cancel|don['’]?t|never|skip|stop)\b/i;

/**
 * Whether a permission request is really a question: some agents ask the user
 * to choose between answers ("Compact", "Spacious", …) through ACP's
 * permission request, since it's the only prompt ACP has.
 */
export function isQuestionRequest(e) {
  if (browserTool(e.toolCall?.title) || typeof e.toolCall?.rawInput?.plan === "string") return false;
  return (e.options ?? []).some((o) => !PERMISSION_WORDS.test(String(o.name ?? "").trim()));
}
