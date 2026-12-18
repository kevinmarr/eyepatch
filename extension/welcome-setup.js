// The welcome page's setup: one step at a time, each moving on by itself
// once Chrome or Agent Bridge reports it done. Install Agent Bridge, allow
// user scripts, install and authenticate an agent, then how to make a mod
// from the toolbar. ?demo=<variant> shows canned states (demo-settings.js).

import { icon, mark } from "./icons.js";
import { esc } from "./markdown.js";
import {
  AgentFlow, DEMO, EXAMPLES, PLATFORM, agentChoices, agentOption, bridgeStep, copyFrom, customAgents, customProblems, existingAgentHelp, installedAgents,
  openExtensionSettings, openWithPanel, readyAgent, spinner, tile,
} from "./setup-ui.js";

const demo = DEMO ? await import("./demo-settings.js") : null;
const $ = (id) => document.getElementById(id);

// SmartScreen warns about a new publisher's download until it builds a reputation.
const INSTALLER_HINT =
  PLATFORM === "win"
    ? "Open the downloaded installer to finish. If Windows warns you, choose More info, then Run anyway."
    : "Open the downloaded installer to finish";

let state = null;
let port;
let started = false;
let step = null;
let bodyKey = "";
let downloaded = false; // the installer (macOS .pkg, Windows .exe) was downloaded
let pinned = false;
let existing = false; // "Use an agent you already have" is open

const post = (msg) => port.postMessage(msg);
const rerender = () => render();
// Agents whose screens were left with Back: the list stays, even while they
// install or wait to be authenticated (their row has Authenticate).
const leftAgents = new Set();
const agentFlow = new AgentFlow({ post, getState: () => state, rerender, onBack: (id) => leftAgents.add(id) });
if (demo?.dialogFlow) agentFlow.flow = { ...demo.dialogFlow };

function connectPort() {
  port = DEMO ? demo.connect() : chrome.runtime.connect({ name: "options" });
  port.onMessage.addListener((msg) => {
    if (msg.type !== "state") return;
    state = msg.state;
    render();
  });
  port.onDisconnect.addListener(() => setTimeout(connectPort, 500));
}
connectPort();

if (!DEMO) {
  pinned = (await chrome.action.getUserSettings()).isOnToolbar;
  chrome.action.onUserSettingsChanged?.addListener((s) => {
    pinned = s.isOnToolbar;
    render();
  });
}

/** Leaves the demo for the steps. Settings links straight to them with ?setup. */
export function start() {
  started = true;
  sessionStorage.setItem("welcomeStarted", "1");
  $("intro").hidden = true;
  $("setup").hidden = false;
  render();
}
if (new URLSearchParams(location.search).has("setup") || (!DEMO && sessionStorage.getItem("welcomeStarted"))) start();

const STEPS = ["bridge", "scripts", "agent", "try"];

function currentStep(s) {
  if (!s.connected) return "bridge";
  if (!s.userScripts) return "scripts";
  if (agentFlow.flow || !readyAgent(s)) return "agent";
  return "try";
}

function render() {
  if (!started || !state) return;
  const s = state;
  // An agent's install and authentication ended (or it was cancelled): on to what's next.
  if (agentFlow.flow && !agentFlow.screen()) agentFlow.flow = null;
  const was = step;
  step = currentStep(s);
  if (step === "try" && was !== "try" && !DEMO) chrome.storage.local.set({ onboarded: true });

  const n = STEPS.indexOf(step);
  const progress = STEPS.map((_, i) => `<li class="${i < n ? "done" : i === n ? "now" : ""}"></li>`).join("");
  if ($("progress").innerHTML !== progress) $("progress").innerHTML = progress;

  const { title, sub = "", body } = SCREENS[step](s);
  $("step-title").innerHTML = title;
  $("step-sub").innerHTML = sub;
  $("step-sub").hidden = !sub;
  const key = step + body;
  if (bodyKey !== key) {
    bodyKey = key;
    $("step-body").innerHTML = body;
  }
}

/** An agent you already have, in agents.json. The step moves on by itself once one
 * starts as an ACP agent (and is authenticated): Agent Bridge watches the file. */
function existingScreen(s) {
  const found = customAgents(s)
    .map((a) => {
      const end =
        a.check === "failed"
          ? `<span class="status danger">Couldn’t start</span>`
          : a.installedVersion
            ? `<span class="pill installed">${icon("check", { size: 13, stroke: 2.25 })}Ready</span>`
            : `<span class="status">Checking…</span>`;
      return `<div class="option agent-choice" role="listitem">${tile(a)}<span class="name">${esc(a.name)}</span><span class="end">${end}</span></div>`;
    })
    .join("");
  const problems = customProblems(s).map((p) => `<p class="error-text">${esc(p)}</p>`).join("");
  return {
    title: "Use an agent you already have",
    body:
      existingAgentHelp(s) +
      (found ? `<div class="add-list" role="list">${found}</div>` : "") +
      problems +
      `<div class="center"><button type="button" class="btn quiet" data-do="existing-back">Back</button></div>`,
  };
}

const SCREENS = {
  bridge(s) {
    const { todo, body } = bridgeStep(s);
    const fresh = !s.bridgeProblem || s.bridgeProblem === "missing";
    return {
      title: esc(todo),
      sub: fresh ? "Eyepatch is free because it uses your own AI account (even if it’s a free tier). To make this possible, you must install Eyepatch’s companion app that connects Chrome to your agent." : "",
      body: `<div class="center">${body}</div>` + (downloaded && fresh ? `<p class="hint">${INSTALLER_HINT}</p>` : ""),
    };
  },

  scripts() {
    return {
      title: "Allow user scripts",
      sub: "Mods run as user scripts. Turn on <b>Allow User Scripts</b> in Eyepatch’s details.",
      body: `<div class="center"><button type="button" class="btn primary" data-do="scripts">Open extension settings ${icon("square-arrow-out-up-right", { size: 15 })}</button></div>`,
    };
  },

  agent(s) {
    // An install going on (say, the page was reloaded part way): show it.
    const ins = s.agents?.installing;
    if (!agentFlow.flow && ins && !ins.update && !leftAgents.has(ins.id)) agentFlow.flow = { screen: "install", id: ins.id, fromList: true };
    if (agentFlow.flow) {
      const screen = agentFlow.screen();
      return { title: screen.title, body: `<div class="agent-flow">${AgentFlow.html(screen)}</div>` };
    }
    // Installed but not authenticated (say, the page was reloaded part way).
    const waiting = installedAgents(s).find((a) => s.auths[a.id]?.state === "unauthenticated" && !leftAgents.has(a.id));
    if (waiting) {
      return {
        title: `Authenticate ${esc(waiting.name)}`,
        body:
          `<div class="center"><div class="flow-actions"><button type="button" class="btn quiet" data-leave="${esc(waiting.id)}">Back</button>` +
          `<button type="button" class="btn primary" data-auth="${esc(waiting.id)}">Authenticate</button></div></div>`,
      };
    }
    if (existing) return existingScreen(s);
    const title = "Choose your agent";
    const sub = "Eyepatch will fetch and install your AI provider’s coding agent for you.";
    if (s.agents?.registryError) {
      return { title, sub, body: `<p class="error-text">${esc(s.agents.registryError)}</p><div class="center"><button type="button" class="btn" data-do="refresh">Try again</button></div>` };
    }
    if (!s.agents) return { title, sub, body: `<div class="center">${spinner("Loading agents…")}</div>` };
    const list = agentChoices(s).map((a) => agentOption(a, s)).join("");
    return {
      title,
      sub,
      body: `<div class="add-list" role="list">${list}</div><div class="center"><button type="button" class="btn quiet" data-do="existing">Use an agent you already have</button></div>`,
    };
  },

  // Teaches the way back: next time there's no welcome page, only the toolbar.
  try() {
    const logo = mark({ size: 17, cls: "inline-mark", label: "Eyepatch" });
    const pin = pinned
      ? ""
      : `<span class="muted">Don’t see it? Click ${icon("puzzle", { size: 15, label: "the puzzle piece" })}, then ${icon("pin", { size: 15, label: "the pin" })} beside Eyepatch</span>`;
    const steps = [
      "Go to a site you’d like to modify",
      `<span>Click ${logo} in the toolbar to open the Eyepatch chat</span>${pin}`,
      "Describe the change you want",
    ];
    return {
      title: "Make your first mod",
      body:
        `<ol class="numbered">${steps.map((x, i) => `<li><span class="step">${i + 1}</span><div class="text">${x}</div></li>`).join("")}</ol>` +
        `<div class="ideas"><p>Need inspiration? Try these</p>` +
        `<div class="chips" role="list">${EXAMPLES.map((x, i) => `<button type="button" class="chip" role="listitem" data-example="${i}">${icon(x.icon, { size: 15 })}<span>${esc(x.label)}</span></button>`).join("")}</div></div>`,
    };
  },
};

$("step-body").addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("a.btn[href$='.pkg'], a.btn[href$='.exe']")) {
    downloaded = true;
    setTimeout(render);
    // The demo stands in for the installer.
    if (DEMO) {
      e.preventDefault();
      post({ type: "demo_bridge" });
    }
  }
  const copy = t.closest("[data-copy]");
  if (copy) {
    copyFrom(copy);
    if (DEMO && step === "bridge") post({ type: "demo_bridge" });
  }
  const what = t.closest("[data-do]")?.dataset.do;
  if (what === "scripts") {
    openExtensionSettings();
    if (DEMO) post({ type: "demo_scripts" });
  }
  if (what === "refresh") post({ type: "agents_refresh" });
  if (what === "agents-file") post({ type: "agents_file_open" });
  if (what === "existing" || what === "existing-back") {
    existing = what === "existing";
    render();
  }
  const add = t.closest("[data-add]")?.dataset.add;
  if (add) agentFlow.install(add);
  const auth = t.closest("[data-auth]")?.dataset.auth;
  if (auth) agentFlow.openAuth(auth, { fromList: true });
  const leave = t.closest("[data-leave]")?.dataset.leave;
  if (leave) leftAgents.add(leave);
  const example = t.closest("[data-example]")?.dataset.example;
  if (example) openWithPanel(EXAMPLES[example]);
  if (agentFlow.flow && t.closest(".agent-flow") && agentFlow.click(e) === "close") agentFlow.flow = null;
  if (add || auth || leave || t.closest(".agent-flow")) render();
});

$("step-body").addEventListener("submit", (e) => {
  if (e.target.matches(".code-form")) agentFlow.submit(e);
});
