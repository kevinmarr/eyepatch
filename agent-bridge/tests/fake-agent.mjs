// A minimal ACP agent for tests. On session/new it starts the MCP servers it
// was given (Eyepatch's browser tools); on each prompt it calls the browser
// tool named in the prompt (default get_tab) and replies with the result.
import { spawn } from "node:child_process";
import readline from "node:readline";

const out = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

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

const sessions = new Map();

async function handle({ id, method, params }) {
  if (method === "initialize") {
    return out({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [], agentInfo: { name: "fake", title: "Fake Agent" } } });
  }
  if (method === "session/new") {
    const sessionId = `s${sessions.size + 1}`;
    const tools = params.mcpServers?.[0];
    if (tools) sessions.set(sessionId, startMcp(tools));
    return out({ id, result: { sessionId } });
  }
  if (method === "session/prompt") {
    const mcp = sessions.get(params.sessionId);
    // The user's text is the last text block (the guide can come first).
    const prompt = params.prompt.filter((b) => b.type === "text").at(-1)?.text ?? "";
    const tool = /call (\w+)/.exec(prompt)?.[1] ?? "get_tab";
    const res = mcp ? await mcp.request("tools/call", { name: tool, arguments: {} }) : { error: "no tools" };
    const text = res.result?.content?.map((c) => c.text ?? `[${c.type}]`).join("\n") ?? JSON.stringify(res.error);
    out({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    return out({ id, result: { stopReason: "end_turn" } });
  }
  if (id !== undefined && method) out({ id, error: { code: -32601, message: `no ${method}` } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim()) void handle(JSON.parse(line));
});
