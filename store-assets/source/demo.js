// Served in place of the extension's demo modules during screenshot rendering.
// Keep their connection and state defaults, substituting only the listing examples.
const original = await import(import.meta.url + "?original");
export const tab = { url: "https://www.google.com/search?q=listening+room+ideas", title: "listening room ideas" };

// Supported agents, named as Eyepatch names them. Gemini and Grok use the
// extension's own logos (extension/ui/logos), so they need no icon here.
const agents = [
  ["claude-acp", "Claude", true],
  ["codex-acp", "ChatGPT", true],
  ["antigravity-acp", "Gemini"],
  ["github-copilot-cli", "Copilot", true],
  ["cursor", "Grok"],
].map(([id, name, icon]) => ({ id, name, ...(icon ? { icon: `/store-assets/source/agents/${id}.svg` } : {}), installedVersion: "1" }));

const mods = [
  ["calendar.google.com", "Copy availability", "Copy selected times as a list.", true],
  ["google.com", "Hide sponsored results", "Skip sponsored results in Google Search.", true],
  ["wikipedia.org", "Reading mode", "Restyle articles for easier reading.", false],
].map(([site, name, description, enabled]) => ({
  id: site + ".user.js",
  sites: [site],
  name,
  description,
  enabled,
  matches: [`*://${site}/*`],
}));

function searchChat() {
  const start = Date.now() - 6 * 60_000;
  const events = [{ type: "user_message", at: start, text: "Hide sponsored results whenever I search Google." }];
  for (const [i, title] of ["Read the search results", "Create mod", "Check the page"].entries()) {
    const at = start + 1500 + i * 4000;
    const tool = { toolCallId: "t" + i, title, kind: i === 1 ? "edit" : "other" };
    events.push(
      { type: "session_update", at, update: { ...tool, sessionUpdate: "tool_call", status: "in_progress" } },
      { type: "session_update", at: at + 2500, update: { ...tool, sessionUpdate: "tool_call_update", status: "completed" } },
    );
  }
  const content = { type: "text", text: "Done! Your new mod will hide sponsored results on every search." };
  events.push(
    { type: "session_update", at: start + 14400, update: { sessionUpdate: "agent_message_chunk", content } },
    { type: "turn_end", at: start + 17000, stopReason: "end_turn" },
  );
  return events;
}

export function connect() {
  const port = original.connect();
  const listen = port.onMessage.addListener;
  port.onMessage.addListener = (receive) =>
    listen((message) => {
      const { state } = message;
      if (message.type === "init") {
        state.agents.list = agents;
        state.mods = mods.filter((mod) => mod.sites.includes("google.com"));
        state.model = { current: "default", options: [{ value: "default", name: "Default" }] };
        state.effort = state.mode = null;
        message.transcript = location.search.includes("picker") ? [] : searchChat();
      } else if (message.type === "state") {
        state.mods = mods;
        state.modUpdates = { mods: {} };
      }
      receive(message);
    });
  return port;
}
