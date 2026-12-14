// Opt-in end-to-end test with a real agent: Agent Bridge installs Claude Code
// (claude-acp, from the ACP registry) on a temporary EYEPATCH_HOME and runs
// two turns, playing the extension's part (as scripts/fake-extension.mjs
// does) with canned browser tool results for https://example.com.
//   LIVE_AGENT=1 npm run test:live
// Without LIVE_AGENT it skips (and passes). It uses a real model, so it costs
// a little: the agent's cheapest model on offer (LIVE_MODEL=<value> picks
// another). LIVE_TIMEOUT=<seconds> limits the whole run (default 600).
// DEBUG=1 shows Agent Bridge's log.
//
// Signing in: ANTHROPIC_API_KEY, if set, is used. In Claude Code cloud
// sessions the agent works without one (they give it access some other way).
// ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN are removed before Agent Bridge
// starts, and Claude Code's own settings and sign-in (~/.claude) are kept out,
// so a run on your own machine needs ANTHROPIC_API_KEY.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildBridge, Decoder, encode } from "./bridge.mjs";

if (!process.env.LIVE_AGENT) {
  console.log("skip: set LIVE_AGENT=1 to run the live agent test (it uses a real model)");
  process.exit(0);
}

const AGENT = "claude-acp";
const TAB = 1;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "eyepatch-live-"));
const MODS = path.join(HOME, "mods");
fs.mkdirSync(MODS, { recursive: true });

const env = { ...process.env, EYEPATCH_HOME: HOME };
delete env.ANTHROPIC_BASE_URL;
delete env.ANTHROPIC_AUTH_TOKEN;
delete env.EYEPATCH_AGENT; // the real agent, not a custom command
// Claude Code's own settings and sign-in (~/.claude) stay out of it.
env.CLAUDE_CONFIG_DIR = path.join(HOME, "claude-config");

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failures++;
};
const log = (...a) => process.env.DEBUG && console.error(...a);

const bridge = spawn(buildBridge(), ["host"], { env, stdio: ["pipe", "pipe", process.env.DEBUG ? "inherit" : "ignore"] });
const send = (msg) => bridge.stdin.write(encode(msg));
let finished = false;
const finish = (code) => {
  finished = true;
  bridge.kill();
  if (code === 0) fs.rmSync(HOME, { recursive: true, force: true });
  else console.error(`Agent Bridge's home (with its log): ${HOME}`);
  process.exit(code);
};
bridge.on("exit", (code) => {
  if (finished) return;
  console.error(`Agent Bridge exited (${code})`);
  finish(1);
});
const timeout = Number(process.env.LIVE_TIMEOUT ?? 600) * 1000;
setTimeout(() => {
  console.error(`timed out after ${timeout / 1000}s`);
  finish(1);
}, timeout).unref();

// ---- the extension's side ----
const token = randomBytes(4).toString("hex");
const page = { url: `https://example.com/live-${token}`, title: "Example Domain" };
const html = "<body><div><h1>Example Domain</h1><p>This domain is for use in illustrative examples.</p></div></body>";
const calls = []; // browser tool calls, by method
const tools = {
  get_tab: () => ({ user: { ...page, userIsViewingIt: true }, workspace: { url: page.url, title: page.title, status: "complete" } }),
  get_page_content: (p) => ({ length: html.length, truncated: false, content: p.format === "text" ? "Example Domain\nThis domain is for use in illustrative examples." : html }),
  query_selector_all: (p) => ({ total: 1, elements: [{ tag: "h1", classes: [], text: "Example Domain", html: "<h1>Example Domain</h1>", selector: p.selector }] }),
  run_js: () => "rgb(255, 0, 0)",
  screenshot: () => ({ base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", width: 1, height: 1, viewportWidth: 1, cssPxPerImagePx: 1 }),
  get_console_logs: () => ({ total: 0, entries: [] }),
  navigate: (p) => ({ url: p.url, title: "Example Domain" }),
  reload_tab: () => "reloaded",
  apply_mods: () => ({ errors: {} }),
};

/** Each turn: what to send, and what to check once it ends. */
const turns = [
  {
    text: "Use the get_tab browser tool to find the full URL of my page, then reply with just that URL.",
    check: (t) => {
      check("the agent called get_tab", t.calls.includes("get_tab"), JSON.stringify(t.calls));
      check("it read the URL from the tool", t.text.includes(token), JSON.stringify(t.text.slice(-300)));
    },
  },
  {
    text: "Make the h1 heading red on example.com with a new UserCSS mod. Keep it to one small file; don't ask me anything.",
    check: (t) => {
      const css = fs.readdirSync(MODS).filter((f) => f.endsWith(".user.css"));
      const content = css.map((f) => fs.readFileSync(path.join(MODS, f), "utf8")).join("\n");
      check("it wrote a UserCSS mod", css.length > 0, JSON.stringify(fs.readdirSync(MODS)));
      check("the mod makes h1 red", /h1[\s\S]*\{[^}]*color\s*:\s*(red|#f00\b|#ff0000|rgb\(\s*255\s*,\s*0\s*,\s*0)/i.test(content), content.slice(0, 500));
      check("Agent Bridge pushed the mod to the browser", t.mods.some((m) => m.changed?.some((id) => css.includes(id))), JSON.stringify(t.mods.map((m) => m.changed)));
    },
  },
];
let current = -1;
let turn;
const startTurn = () => {
  current++;
  if (current >= turns.length) return finish(failures ? 1 : 0);
  turn = { text: "", calls: [], mods: [] };
  console.log(`> ${turns[current].text}`);
  send({ type: "prompt", tabId: TAB, text: turns[current].text, page: { ...page, tabId: TAB } });
};

let selecting = false;
let listed = false;
let chatAgent;
const selectAgent = () => {
  if (selecting || !listed || chatAgent === AGENT) return;
  selecting = true;
  console.log(`installing ${AGENT}…`);
  send({ type: "agent_select", tabId: TAB, id: AGENT });
};
let modelPicked = false;
let started = false;

const decoder = new Decoder();
bridge.stdout.on("data", (chunk) => decoder.push(chunk).forEach(onMessage));
send({ type: "hello", tabs: [TAB] });
send({ type: "open_chat", tabId: TAB });

function onMessage(msg) {
  switch (msg.type) {
    case "agents": {
      const ins = msg.agents.installing;
      if (ins) log(`[install] ${ins.phase} ${ins.id} ${ins.version ?? ""}`);
      if (msg.agents.installError) {
        check(`install ${AGENT}`, false, msg.agents.installError.message);
        finish(1);
      }
      if (msg.agents.registryError) {
        check("load the ACP registry", false, msg.agents.registryError);
        finish(1);
      }
      // Pick the agent once the registry has it.
      listed ||= msg.agents.list.some((a) => a.id === AGENT);
      selectAgent();
      break;
    }
    case "auth":
      log(`[auth] ${JSON.stringify(msg).slice(0, 300)}`);
      break;
    case "chat": {
      const c = msg.chat;
      if (msg.tabId !== TAB) break;
      chatAgent = c.agentId;
      if (c.agentId !== AGENT) {
        selectAgent();
        break;
      }
      if (!c.ready || !c.sessionId || started) break;
      // The cheapest model on offer, unless LIVE_MODEL says otherwise.
      const options = c.model?.options ?? [];
      const want = process.env.LIVE_MODEL ?? options.find((o) => /haiku/i.test(`${o.value} ${o.name}`))?.value;
      if (!modelPicked && want && c.model.current !== want && options.some((o) => o.value === want)) {
        modelPicked = true;
        send({ type: "set_model", tabId: TAB, value: want });
        break;
      }
      started = true;
      console.log(`${c.agent}, model ${c.model?.current ?? "(no model menu)"}, mode ${c.mode?.current ?? "-"}`);
      startTurn();
      break;
    }
    case "session_update": {
      const u = msg.update;
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") turn && (turn.text += u.content.text);
      else if (u.sessionUpdate === "tool_call") log(`[tool] ${u.title}`);
      break;
    }
    case "tool_call": {
      if (msg.method !== "apply_mods") turn?.calls.push(msg.method);
      else turn?.mods.push(msg.params);
      log(`[browser] ${msg.method} ${JSON.stringify(msg.params).slice(0, 200)}`);
      const fn = tools[msg.method];
      send(fn ? { type: "tool_result", id: msg.id, result: fn(msg.params ?? {}) } : { type: "tool_result", id: msg.id, error: `no ${msg.method} here` });
      break;
    }
    case "permission_request": {
      const allow = msg.options.find((o) => o.kind === "allow_once") ?? msg.options[0];
      log(`[permission] ${msg.toolCall?.title} -> ${allow.name}`);
      send({ type: "permission_response", id: msg.id, optionId: allow.optionId });
      break;
    }
    case "question": {
      // Shouldn't happen (the prompts say not to ask), but don't hang on one.
      send({ type: "question_response", id: msg.id, answers: msg.questions.map((q) => ({ selected: [q.options[0].label] })) });
      break;
    }
    case "error":
      console.error(`[error] ${msg.message}`);
      if (/authenticate/i.test(msg.message)) {
        check("the agent is signed in", false, `${msg.message} (set ANTHROPIC_API_KEY)`);
        finish(1);
      }
      break;
    case "turn_end": {
      if (msg.tabId !== TAB || !turn) break;
      console.log(turn.text.trim().split("\n").map((l) => `  ${l}`).join("\n"));
      check(`turn ${current + 1} ends normally`, msg.stopReason === "end_turn", msg.stopReason);
      turns[current].check(turn);
      startTurn();
      break;
    }
  }
}
