// A scripted ACP agent for tests. On session/new it starts the MCP servers it
// was given (Eyepatch's browser tools); each prompt is a script of steps,
// separated by ";", that it plays in order. The user's text is the last text
// block of the prompt (Agent Bridge's guide can come first).
//
// Steps:
//   call <tool> [json args]   call a browser tool (reported as a tool call) and
//                             say its result; `call get_tab` alone is the default
//   say <text>                send a message chunk (\n in it is a newline, since
//                             the prompt is read as one line)
//   think <text>              send a thought chunk
//   plan <a> | <b> | ...      send a plan, first entry in progress
//   permission <title>        ask to use a tool; if not allowed, say so and stop
//   agy_permission <tool> [json args]  the same for a browser tool, the way
//                             Antigravity asks: a generic title, no "always"
//   ask <question> | <a> | <b>  call ask_user and say the answer
//   edit <file> <text>        write a file in the session's folder (the mods
//                             folder), reported as an edit tool call with its location
//   mode <id>                 switch mode itself (as after a plan is approved)
//   wait                      wait to be cancelled (session/cancel)
//   recall                    say the previous prompt in this session
//   fail <message>            fail the prompt with a JSON-RPC error
//   exit                      the agent process exits (crash) mid-turn
// A cancel during any step ends the turn with stopReason "cancelled".
//
// With --grok it behaves like Grok Build: it reports no modes, takes one as
// _meta.autoMode when a session starts, or resumes after session/close, and
// "auto" says whether it's on.
//
// Named scenarios (the whole prompt is "scenario <name>"):
//   tools   plan, then get_tab, query_selector_all and get_page_content
//   mod     edits a mod and checks it in the workspace
//   ask     asks the user which color, then edits a mod to match
//   guard   asks permission for run_js, then runs it
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const SCENARIOS = {
  tools: [
    "plan Look at the tab | Find the heading | Read the page",
    "call get_tab",
    'call query_selector_all {"selector":"h1"}',
    'call get_page_content {"format":"text"}',
    "say Done looking.",
  ].join("; "),
  mod: [
    "think The heading should be red.",
    'edit red.user.css /* ==UserStyle==\n@name Red\n==/UserStyle== */\n@-moz-document domain("example.com") {\n  h1 { color: red; }\n}\n',
    'call run_js {"code":"getComputedStyle(document.querySelector(\'h1\')).color"}',
    "say Made the heading red.",
  ].join("; "),
  ask: [
    "ask Which color? | Red | Blue",
    'edit color.user.css /* ==UserStyle==\n@name Color\n==/UserStyle== */\n@-moz-document domain("example.com") {\n  h1 { color: {answer}; }\n}\n',
    "say Done.",
  ].join("; "),
  guard: ['permission mcp__eyepatch__run_js', 'call run_js {"code":"1 + 1"}', "say Ran it."].join("; "),
};

const MODES = [
  { id: "default", name: "Default" },
  { id: "acceptEdits", name: "Accept edits" },
  { id: "plan", name: "Plan" },
  { id: "auto", name: "Auto" },
];
const modelOption = (current) => ({
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: current,
  options: [
    { value: "fast", name: "Fast" },
    { value: "smart", name: "Smart", description: "Slower, better" },
  ],
});

const out = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

// Requests to the client (Agent Bridge), e.g. session/request_permission.
const waiting = new Map();
let seq = 0;
const request = (method, params) =>
  new Promise((resolve) => {
    const id = `a${++seq}`;
    waiting.set(id, resolve);
    out({ id, method, params });
  });

/** A stdio MCP client, just enough to call tools. */
function startMcp(server) {
  const env = { ...process.env, ...Object.fromEntries((server.env ?? []).map((e) => [e.name, e.value])) };
  const child = spawn(server.command, server.args, { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let seq = 0;
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
  });
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = ++seq;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  const ready = request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-agent", version: "1" } }).then(() =>
    send({ method: "notifications/initialized" }),
  );
  return { request: async (method, params) => (await ready, request(method, params)) };
}

/** sessionId → { mcp, cwd, model, mode, prompts, cancel } */
const sessions = new Map();

class Cancelled extends Error {}

const GROK = process.argv.includes("--grok");
const VERBS = "auto|call|say|think|plan|permission|agy_permission|ask|edit|mode|wait|pause|recall|fail|exit";
const VERB = new RegExp(`^(${VERBS})\\b`);
/** Where one step ends and the next starts (a ";" inside a step, as in CSS, doesn't count). */
const NEXT_STEP = new RegExp(`;\\s*(?=(?:${VERBS})\\b)`);

/** Resolves with `p`, or throws Cancelled once the session is cancelled. */
const orCancel = (s, p) => Promise.race([p, s.cancelled.then(() => Promise.reject(new Cancelled()))]);

function update(sessionId, u) {
  out({ method: "session/update", params: { sessionId, update: u } });
}
const say = (sessionId, text, kind = "agent_message_chunk") => update(sessionId, { sessionUpdate: kind, content: { type: "text", text } });

/** Split "name rest" and parse a trailing JSON object, if any. */
function parseArgs(rest) {
  rest = rest.trim();
  if (!rest) return {};
  try {
    return JSON.parse(rest);
  } catch {
    return { text: rest };
  }
}

const mcpText = (res) => res.result?.content?.map((c) => c.text ?? `[${c.type}]`).join("\n") ?? JSON.stringify(res.error);

let toolCalls = 0;
async function callTool(sessionId, s, name, args) {
  if (!s.mcp) throw new Error("no browser tools");
  const toolCallId = `t${++toolCalls}`;
  update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `mcp__eyepatch__${name}`, kind: "other", status: "in_progress", rawInput: args });
  const res = await orCancel(s, s.mcp.request("tools/call", { name, arguments: args }));
  const text = mcpText(res);
  const failed = Boolean(res.error || res.result?.isError);
  update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: failed ? "failed" : "completed",
    content: [{ type: "content", content: { type: "text", text } }],
  });
  return text;
}

/** Play one step. Returns false to end the turn early. */
async function step(sessionId, s, line, vars) {
  const [, verb, rest = ""] = /^(\w+)\s*([\s\S]*)$/.exec(line.trim()) ?? [];
  const text = rest.replace(/\\n/g, "\n").replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  switch (verb) {
    case "call": {
      const [, tool, args = ""] = /^(\w+)\s*([\s\S]*)$/.exec(rest.trim()) ?? [];
      say(sessionId, await callTool(sessionId, s, tool ?? "get_tab", parseArgs(args)));
      return true;
    }
    case "say":
      say(sessionId, text.replaceAll("\\n", "\n"));
      return true;
    case "think":
      say(sessionId, text, "agent_thought_chunk");
      return true;
    case "plan": {
      const entries = text.split("|").map((t, i) => ({ content: t.trim(), priority: "medium", status: i === 0 ? "in_progress" : "pending" }));
      update(sessionId, { sessionUpdate: "plan", entries });
      return true;
    }
    case "agy_permission":
    case "permission": {
      const agy = verb === "agy_permission";
      const toolCallId = `t${++toolCalls}`;
      const toolCall = { toolCallId, title: text, kind: "execute", status: "pending", rawInput: {} };
      if (agy) {
        const [, tool, args] = /^(\S+)\s*(.*)$/s.exec(text);
        Object.assign(toolCall, { name: "call_mcp_tool", title: `MCP Tool ${tool}`, rawInput: { ServerName: "eyepatch", ToolName: tool, Arguments: JSON.parse(args || "{}") } });
      }
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      const options = [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        ...(agy ? [] : [{ optionId: "always", name: "Always allow", kind: "allow_always" }]),
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ];
      const res = await orCancel(s, request("session/request_permission", { sessionId, toolCall, options }));
      const outcome = res.result?.outcome;
      if (outcome?.outcome === "cancelled") throw new Cancelled();
      const allowed = outcome?.outcome === "selected" && outcome.optionId !== "reject";
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
      vars.permission = allowed ? outcome.optionId : "rejected";
      if (!allowed) say(sessionId, "Permission denied.");
      return allowed;
    }
    case "ask": {
      const [question, ...labels] = text.split("|").map((t) => t.trim());
      const answer = await callTool(sessionId, s, "ask_user", { questions: [{ question, options: labels.map((label) => ({ label })) }] });
      // The answer text names the choice; remember the first option it mentions.
      vars.answer = labels.find((l) => answer.includes(l))?.toLowerCase() ?? "none";
      say(sessionId, `You chose: ${vars.answer}`);
      return true;
    }
    case "edit": {
      const [, file, content = ""] = /^(\S+)\s?([\s\S]*)$/.exec(text) ?? [];
      const full = path.join(s.cwd, file);
      const toolCallId = `t${++toolCalls}`;
      // Report the edit before the file changes, as real agents do, so Agent
      // Bridge knows whose edit it is when the mods folder changes.
      update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `Write ${file}`, kind: "edit", status: "in_progress", locations: [{ path: full }], rawInput: { file_path: full } });
      fs.writeFileSync(full, content);
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
      return true;
    }
    case "mode":
      s.mode = text;
      update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: text });
      return true;
    case "wait":
      say(sessionId, "Waiting…");
      await s.cancelled;
      throw new Cancelled();
    case "pause": // time for Agent Bridge to notice an edit, as a real agent's next step takes
      await new Promise((r) => setTimeout(r, Number(text) || 600));
      return true;
    case "auto":
      say(sessionId, `Auto is ${s.auto ? "on" : "off"}`);
      return true;
    case "recall":
      say(sessionId, `You said: ${s.prompts.at(-2) ?? "nothing yet"}`);
      return true;
    case "fail":
      throw Object.assign(new Error(text || "failed"), { code: -32603 });
    case "exit":
      process.exit(3);
    default:
      say(sessionId, `Unknown step: ${line}`);
      return false;
  }
}

function newSession(params) {
  const sessionId = `s${sessions.size + 1}`;
  const tools = params.mcpServers?.[0];
  const s = { mcp: tools ? startMcp(tools) : null, cwd: params.cwd ?? process.cwd(), model: "fast", mode: "default", prompts: [] };
  s.resetCancel = () => (s.cancelled = new Promise((r) => (s.cancel = r)));
  s.resetCancel();
  sessions.set(sessionId, s);
  return sessionId;
}

async function prompt(id, params) {
  const sessionId = params.sessionId;
  const s = sessions.get(sessionId);
  if (!s) return out({ id, error: { code: -32602, message: `no session ${sessionId}` } });
  s.resetCancel();
  const userText = params.prompt.filter((b) => b.type === "text").at(-1)?.text ?? "";
  // Agent Bridge puts the page's context before the user's words; use the last line.
  const text = userText.trim().split("\n").at(-1).trim();
  s.prompts.push(text);
  const named = /^scenario (\w+)$/.exec(text)?.[1];
  const script = named ? (SCENARIOS[named] ?? `say No scenario ${named}`) : VERB.test(text) ? text : "call get_tab";
  const vars = {};
  try {
    for (const line of script.split(NEXT_STEP)) {
      if (!(await step(sessionId, s, line, vars))) break;
    }
    out({ id, result: { stopReason: "end_turn" } });
  } catch (e) {
    if (e instanceof Cancelled) return out({ id, result: { stopReason: "cancelled" } });
    out({ id, error: { code: e.code ?? -32603, message: e.message } });
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (!method) return waiting.get(id)?.(msg); // a response to one of our requests
  if (method === "initialize") {
    return out({ id, result: { protocolVersion: 1, agentCapabilities: GROK ? { sessionCapabilities: { resume: {}, close: {} }, _meta: { "x.ai/capabilities": {} } } : {}, authMethods: [], agentInfo: { name: "fake", title: "Fake Agent" } } });
  }
  if (method === "session/new") {
    const sessionId = newSession(params);
    const s = sessions.get(sessionId);
    s.auto = params._meta?.autoMode === true;
    return out({ id, result: { sessionId, configOptions: [modelOption(s.model)], modes: GROK ? undefined : { currentModeId: s.mode, availableModes: MODES } } });
  }
  if (GROK && method === "session/close") {
    sessions.get(params.sessionId).closed = true;
    return out({ id, result: {} });
  }
  if (GROK && method === "session/resume") {
    const s = sessions.get(params.sessionId);
    if (s.closed) Object.assign(s, { auto: params._meta?.autoMode === true, closed: false });
    return out({ id, result: { configOptions: [modelOption(s.model)] } });
  }
  if (method === "session/set_config_option") {
    const s = sessions.get(params.sessionId);
    if (!s || params.configId !== "model") return out({ id, error: { code: -32602, message: "no such option" } });
    s.model = params.value;
    return out({ id, result: { configOptions: [modelOption(s.model)] } });
  }
  if (method === "session/set_mode") {
    const s = sessions.get(params.sessionId);
    if (s) s.mode = params.modeId;
    return out({ id, result: {} });
  }
  if (method === "session/cancel") return sessions.get(params.sessionId)?.cancel();
  if (method === "session/prompt") return prompt(id, params);
  if (id !== undefined) out({ id, error: { code: -32601, message: `no ${method}` } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim()) void handle(JSON.parse(line));
});
