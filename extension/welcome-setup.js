// The welcome page's setup: one step at a time, each moving on by itself
// once Chrome or Agent Bridge reports it done. Install Agent Bridge, allow
// user scripts, install and authenticate an agent, then open a site with the
// side panel beside it. ?demo=<variant> shows canned states (demo-settings.js).

import { icon, mark } from "./icons.js";
import { esc } from "./markdown.js";
import {
  AgentFlow, DEMO, EXAMPLES, agentChoices, agentOption, bridgeStep, copyFrom, installedAgents, openExtensionSettings, openWithPanel,
  readyAgent, spinner,
} from "./setup-ui.js";

const demo = DEMO ? await import("./demo-settings.js") : null;
const $ = (id) => document.getElementById(id);

let state = null;
let port;
let started = false;
let step = null;
let bodyKey = "";
let filter = "";
let downloaded = false; // the macOS installer was downloaded
let pinned = false;

const post = (msg) => port.postMessage(msg);
const rerender = () => render();
const agentFlow = new AgentFlow({ post, getState: () => state, rerender });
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
    // Keep the search field (and what's typed in it) while the list under it changes.
    const focused = document.activeElement?.id;
    bodyKey = key;
    $("step-body").innerHTML = body;
    if (focused === "agent-filter") {
      const input = $("agent-filter");
      input?.focus();
      input?.setSelectionRange(filter.length, filter.length);
    }
  }
}

const SCREENS = {
  bridge(s) {
    const { todo, body } = bridgeStep(s);
    const fresh = !s.bridgeProblem || s.bridgeProblem === "missing";
    return {
      title: esc(todo.replace("Eyepatch ", "")),
      sub: fresh ? "A small app that lets Eyepatch use the coding agents on your computer" : "",
      body: `<div class="center">${body}</div>` + (downloaded && fresh ? `<p class="hint">Open the downloaded installer to finish</p>` : ""),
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
    if (agentFlow.flow) {
      const screen = agentFlow.screen();
      return { title: screen.title, body: `<div class="agent-flow">${AgentFlow.html(screen)}</div>` };
    }
    // Installed but not authenticated (say, the page was reloaded part way).
    const waiting = installedAgents(s).find((a) => s.auths[a.id]?.state === "unauthenticated");
    if (waiting) {
      return {
        title: `Authenticate ${esc(waiting.name)}`,
        body: `<div class="center"><button type="button" class="btn primary" data-auth="${esc(waiting.id)}">Authenticate</button></div>`,
      };
    }
    const title = "Choose your agent";
    const sub = "Eyepatch works through the agent and subscription you already have";
    if (s.agents?.registryError) {
      return { title, sub, body: `<p class="error-text">${esc(s.agents.registryError)}</p><div class="center"><button type="button" class="btn" data-do="refresh">Try again</button></div>` };
    }
    if (!s.agents) return { title, sub, body: `<div class="center">${spinner("Loading agents…")}</div>` };
    const list = agentChoices(s, filter.toLowerCase()).map(agentOption).join("") || `<p class="muted none">No agents match</p>`;
    return {
      title,
      sub,
      body:
        `<label class="search">${icon("search", { size: 16 })}<input id="agent-filter" type="search" placeholder="Search agents" aria-label="Search agents" value="${esc(filter)}" /></label>` +
        `<div class="add-list" role="list">${list}</div>`,
    };
  },

  try() {
    const pin = pinned
      ? `<p class="hint">Later, click ${mark({ size: 15, cls: "inline-mark" })} in the toolbar on any page</p>`
      : `<p class="hint">To find Eyepatch later, pin it: click ${icon("puzzle", { size: 15, label: "the puzzle piece" })} in the toolbar, then ${icon("pin", { size: 15, label: "the pin" })}</p>`;
    return {
      title: "Make your first mod",
      sub: "Open a site you want to change. Eyepatch opens beside it.",
      body:
        `<form class="site-form"><input class="field" name="site" placeholder="Website address" aria-label="Website address" autocomplete="url" />` +
        `<button type="submit" class="send" aria-label="Open with Eyepatch">${icon("arrow-up", { stroke: 2.25 })}</button></form>` +
        `<div class="chips" role="list">${EXAMPLES.map((x, i) => `<button type="button" class="chip" role="listitem" data-example="${i}">${icon(x.icon, { size: 15 })}<span>${esc(x.label)}</span></button>`).join("")}</div>` +
        pin,
    };
  },
};

$("step-body").addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("a.btn[href$='.pkg']")) {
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
    if (DEMO) post({ type: "demo_bridge" });
  }
  const what = t.closest("[data-do]")?.dataset.do;
  if (what === "scripts") {
    openExtensionSettings();
    if (DEMO) post({ type: "demo_scripts" });
  }
  if (what === "refresh") post({ type: "agents_refresh" });
  const add = t.closest("[data-add]")?.dataset.add;
  if (add) agentFlow.install(add);
  const auth = t.closest("[data-auth]")?.dataset.auth;
  if (auth) agentFlow.openAuth(auth);
  const example = t.closest("[data-example]")?.dataset.example;
  if (example) openWithPanel(EXAMPLES[example]);
  if (agentFlow.flow && t.closest(".agent-flow") && agentFlow.click(e) === "close") agentFlow.flow = null;
  if (add || auth || t.closest(".agent-flow")) render();
});

$("step-body").addEventListener("input", (e) => {
  if (e.target.id !== "agent-filter") return;
  filter = e.target.value.trim();
  render();
});

$("step-body").addEventListener("submit", (e) => {
  if (e.target.matches(".code-form")) return agentFlow.submit(e);
  if (!e.target.matches(".site-form")) return;
  e.preventDefault();
  const site = e.target.elements.site.value.trim();
  if (!site) return;
  openWithPanel({ url: /^https?:\/\//i.test(site) ? site : `https://${site}` });
});
