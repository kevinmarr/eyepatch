// Setup pieces shared by the welcome page and Settings: installing Agent
// Bridge, installing and authenticating an agent, and opening a site with
// the side panel. Both pages get the same state from the service worker.

import { icon } from "./icons.js";
import { esc } from "./markdown.js";

export const DEMO = new URLSearchParams(location.search).has("demo");

export const openTab = (url) => (DEMO ? console.log("open", url) : chrome.tabs.create({ url }));
/** Opens `url` in a new tab right after this one, so it's easy to come back (closing it returns here). */
export async function openTabBeside(url) {
  if (DEMO) return openTab(url);
  const me = await chrome.tabs.getCurrent().catch(() => null);
  return chrome.tabs.create({ url, ...(me ? { index: me.index + 1, openerTabId: me.id, windowId: me.windowId } : {}) });
}

// A spinner only while Eyepatch is busy, never while it's waiting for you to do something.
export const spinner = (text) => `<span class="working">${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}${text}</span>`;

export const tile = (a, cls = "tile") => `<span class="${cls}">${a.icon ? `<img src="${esc(a.icon)}" alt="" />` : esc(a.name?.[0] ?? "?")}</span>`;

// ---------- Agent Bridge ----------

// macOS: a signed .pkg from the release, opened from Chrome's downloads.
// Windows: the signed executable itself, which installs itself when opened
// (releases before 0.2.1 don't have it, so those get install.ps1).
// Linux: install.sh downloads a release and registers it.
// Either way it's the exact version this extension talks to; after that,
// Eyepatch updates Agent Bridge itself.
export const PLATFORM = DEMO
  ? (new URLSearchParams(location.search).get("os") ?? "mac")
  : (await chrome.runtime.getPlatformInfo()).os;
const SCRIPTS = "https://raw.githubusercontent.com/kevinmarr/eyepatch/main";
const RELEASES = "https://github.com/kevinmarr/eyepatch/releases/download";
/** Whether version `v` is `min` or later. */
const atLeast = (v, min) => {
  const [a, b] = [v, min].map((x) => x.split(".").map(Number));
  const i = a.findIndex((n, j) => n !== b[j]);
  return i < 0 || a[i] > b[i];
};
const installerUrl = (v) =>
  PLATFORM === "mac"
    ? `${RELEASES}/v${v}/eyepatch-agent-bridge-darwin.pkg` // one universal package for every Mac
    : PLATFORM === "win" && atLeast(v, "0.2.1")
      ? `${RELEASES}/v${v}/eyepatch-agent-bridge-windows-x64-setup.exe` // x64 runs on Windows on Arm too
      : null;
const installCommand = (v) =>
  ({
    linux: `curl -fsSL ${SCRIPTS}/install.sh | EYEPATCH_VERSION=${v} sh`,
    win: `$env:EYEPATCH_VERSION="${v}"; irm ${SCRIPTS}/install.ps1 | iex`,
  })[PLATFORM];
// Chrome reached the dev shim, but `cargo run -- dev` isn't running (see the README's Dev loop).
const START_COMMAND = "cd agent-bridge && cargo run -- dev";

export const commandBox = (command) =>
  `<div class="command"><code>${esc(command)}</code><button type="button" class="icon-btn" data-copy="${esc(command)}" aria-label="Copy command" title="Copy">${icon("copy", { size: 15 })}</button></div>`;

/** How to install, update or start Agent Bridge: { todo, body, tip? }. */
export function bridgeStep(s) {
  const pkg = installerUrl(s.bridgeWanted);
  const command = installCommand(s.bridgeWanted);
  const install = (label) =>
    pkg
      ? `<div><a class="btn primary" href="${esc(pkg)}">${label}</a></div>`
      : command
        ? commandBox(command)
        : `<span class="muted">Eyepatch Agent Bridge runs on macOS, Windows and Linux.</span>`;
  switch (s.bridgeProblem) {
    case "dev_down":
      return { todo: "Start Eyepatch Agent Bridge", body: commandBox(START_COMMAND) };
    case "updating":
      return { todo: "Update Eyepatch Agent Bridge", body: spinner(`Updating to ${esc(s.bridgeWanted)}…`) };
    case "updating_extension":
      return { todo: "Update Eyepatch", body: spinner("Updating…") };
    case "extension_outdated":
      return {
        todo: "Update Eyepatch",
        body: `<span class="error-text">Eyepatch Agent Bridge ${esc(s.bridgeVersion)} needs a newer Eyepatch, and no update is available yet. Mods keep running.</span>`,
      };
    case "too_old":
      return { todo: "Update Eyepatch Agent Bridge", body: install("Update") };
    case "update_failed":
      return { todo: "Update Eyepatch Agent Bridge", body: `<span class="error-text">Couldn’t update to ${esc(s.bridgeWanted)}: ${esc(s.bridgeDetail)}</span>` + install("Update") };
  }
  // Anything else Chrome reported (e.g. it crashed on start) is worth showing.
  const problem = s.bridgeProblem && s.bridgeProblem !== "missing" ? `<span class="error-text">${esc(s.bridgeProblem)}</span>` : "";
  return { todo: "Install Eyepatch Agent Bridge", tip: BRIDGE_TIP, body: install("Install") + problem };
}

export const BRIDGE_TIP = "Eyepatch Agent Bridge is the companion application needed to get the browser to talk to a local coding agent.";

/** Copy buttons in command boxes. */
export async function copyFrom(button) {
  await navigator.clipboard.writeText(button.dataset.copy).catch(() => {});
  button.innerHTML = icon("check", { size: 15 });
  setTimeout(() => (button.innerHTML = icon("copy", { size: 15 })), 1200);
}

export const openExtensionSettings = () => openTabBeside(`chrome://extensions/?id=${DEMO ? "" : chrome.runtime.id}`);

// ---------- agents ----------

export function installedAgents(s) {
  const agents = s.agents;
  if (!agents) return [];
  return agents.custom ? [{ id: "custom", name: s.auths.custom?.agent ?? "Custom agent", icon: null, custom: true }] : agents.list.filter((a) => a.installedVersion);
}

/** An installed agent that's ready to chat: authenticated, or with no way to authenticate here. */
export const readyAgent = (s) =>
  installedAgents(s).find((a) => {
    const auth = s.auths[a.id];
    return !(auth?.state === "unauthenticated" && auth.methods.length);
  });

/** Whatever the agent reports about the account, as it reports it. */
export const accountLine = (auth) =>
  (auth?.accounts ?? [])
    .map((x) => [x.label, x.email && x.email !== x.label ? x.email : null, x.organization].filter(Boolean).join(" · "))
    .join(", ");

/** Whether a sign-in command's output asks for a code to paste (URLs aside, which may say "code"). */
const asksForCode = (output) => /\b(code|paste)\b/i.test(output.replace(/https?:\/\/\S+/g, ""));

const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const ofTotal = (ins) => (ins.received ? ` (${fmtSize(ins.received)}${ins.total ? ` of ${fmtSize(ins.total)}` : ""})` : "");

/** What an install is doing, and its progress bar. */
export function installProgress(ins) {
  const what = {
    downloading: `Downloading ${esc(ins.name)}${ofTotal(ins)}…`,
    verifying: `Checking the download…`,
    extracting: `Unpacking ${esc(ins.name)}…`,
    node: `Downloading Node.js${ofTotal(ins)}…`,
    npm: `Installing ${esc(ins.name)}…`,
    waiting: `Waiting for another install to finish…`,
    checking: `Installing ${esc(ins.name)}…`,
  }[ins.phase] ?? `Installing ${esc(ins.name)}…`;
  const pct = ins.total && (ins.phase === "downloading" || ins.phase === "node") ? ((100 * ins.received) / ins.total).toFixed(1) : 100;
  return { what, bar: `<div class="progress"><span style="width: ${pct}%"></span></div>` };
}

/** Whether an agent matches a search: by name, maker or tag ("chatgpt" finds Codex), or its id. */
export const agentMatches = (a, q) => !q || [a.name, a.maker, a.id, ...(a.tags ?? [])].some((w) => w?.toLowerCase().includes(q));

/** Agents worth listing to install, filtered by `q`. */
export const agentChoices = (s, q = "") =>
  s.agents.list
    .filter((a) => !a.unavailable && agentMatches(a, q))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

/** One row of the agent list: its name, then at the right who makes it, or
 * that it's installed. Install takes the maker's place on hover or focus.
 * An agent being installed says so; one installed but not authenticated
 * offers Authenticate, so going Back from it can come back to it. */
export const agentOption = (a, s) => {
  const maker = a.maker ? `<span class="maker">${esc(a.maker)}</span>` : "";
  const auth = s?.auths?.[a.id];
  const row = (end) => `<div class="option agent-choice" role="listitem">${tile(a)}<span class="name">${esc(a.name)}</span><span class="end">${end}</span></div>`;
  if (!a.installedVersion && s?.agents?.installing?.id === a.id) return row(`<span class="status">Installing…</span>`);
  if (a.installedVersion && auth?.state === "unauthenticated" && auth.methods?.length) {
    return row(`<button type="button" class="btn shown" data-auth="${esc(a.id)}" aria-label="Authenticate ${esc(a.name)}">Authenticate</button>`);
  }
  return a.installedVersion
    ? `<button type="button" class="option agent-choice" role="listitem" disabled>${tile(a)}<span class="name">${esc(a.name)}</span><span class="end"><span class="pill installed">${icon("check", { size: 13, stroke: 2.25 })}Installed</span></span></button>`
    : `<div class="option agent-choice" role="listitem">${tile(a)}<span class="name">${esc(a.name)}</span><span class="end">${maker}<button type="button" class="btn primary" data-add="${esc(a.id)}" aria-label="Install ${esc(a.name)}${a.maker ? `, ${esc(a.maker)}` : ""}">Install</button></span></div>`;
};

/** An agent with a free tier, for people without an AI subscription, until it's installed (or installing). */
export const freeAgent = (s) =>
  s.agents && !s.agents.custom ? s.agents.list.find((a) => a.free && !a.unavailable && !a.installedVersion && s.agents.installing?.id !== a.id) : undefined;

/** Offering it, above the agent list: the link installs it and authenticates the way the free tier needs. */
export const freeLine = (a) =>
  `<p class="free-line">No AI subscription? ${esc(a.free.note)} <button type="button" class="link" data-free="${esc(a.id)}">Set up ${esc(a.name)}</button></p>`;

// After an install, the agent starts and is asked whether it's authenticated.
// A first start can be slow (on Windows, new programs are scanned first), so
// wait while Agent Bridge says it's checking or the agent hasn't started, up to
// START_LIMIT. An agent that answers "unknown" may never say, so that gets
// CHECK_TIMEOUT from its first answer (older Agent Bridges don't say they're checking).
const START_LIMIT = 90000;
const CHECK_TIMEOUT = 20000;

/**
 * Installing an agent, then authenticating it: the screens, and what their
 * buttons do. `flow` is null (no agent picked) or { screen: "install" |
 * "auth", id }, plus fromList (Back goes to the agent list) and for "auth":
 * started (a sign-in was asked for here), seen (it got going) and, after an
 * install, since (when the agent was first asked whether it's authenticated).
 * `onBack(id)` is called when Back leaves an agent's screens for the list.
 */
export class AgentFlow {
  constructor({ post, getState, rerender, onBack }) {
    Object.assign(this, { post, getState, rerender, onBack });
    this.flow = null;
    // How an agent authenticates without asking, by id (a free tier's method),
    // kept for when its screens are left and opened again mid-install.
    this.methods = {};
  }

  /** Install an agent; `methodId`, if it offers it, is how it then authenticates, without asking. */
  install(id, methodId = null) {
    const state = this.getState();
    if (methodId) this.methods[id] = methodId;
    this.flow = { screen: "install", id, fromList: true };
    // A failed attempt's error goes once the new one starts; don't show it meanwhile.
    if (state.agents.installError?.id === id) state.agents.installError = null;
    this.post({ type: "agent_install", id });
  }

  /** The Authenticate screen. `fromList`: opened from the agent list, so Back goes there. */
  openAuth(id, { fromList = false } = {}) {
    const st = this.getState().auths[id]?.state;
    this.flow = { screen: "auth", id, fromList, started: false, wasAuthenticated: st === "authenticated" || st === "not_required" };
  }

  startMethod(id, methodId) {
    Object.assign(this.flow, { started: true, seen: false, startedAt: Date.now() });
    this.post({ type: "auth_start", agentId: id, methodId });
  }

  /** Stop a sign-in in progress (an install carries on) and forget the flow. */
  cancel() {
    const flow = this.flow;
    if (flow?.screen === "auth" && this.getState()?.auths[flow.id]?.signIn) this.post({ type: "auth_cancel", agentId: flow.id });
    this.flow = null;
  }

  agent() {
    const state = this.getState();
    return state.agents.list.find((x) => x.id === this.flow.id) ?? installedAgents(state).find((x) => x.id === this.flow.id);
  }

  /** The Install or Authenticate screen: { title, body, actions, back, list }, or null when the flow is over. */
  screen() {
    const state = this.getState();
    const flow = this.flow;
    const a = this.agent();
    if (!a) return null;
    const auth = state.auths[a.id];
    const ins = state.agents.installing;
    const back = !!flow.fromList;

    if (flow.screen === "install") {
      const title = `Installing ${esc(a.name)}`;
      const failed = state.agents.installError?.id === a.id ? state.agents.installError : null;
      if (!a.installedVersion && !failed) {
        // Until Agent Bridge reports the install, it's starting.
        const { what, bar } = installProgress(ins?.id === a.id && !ins.update ? ins : { name: a.name, phase: "starting" });
        return { title, back, body: `<div class="install-progress"><span class="muted">${what}</span>${bar}</div>` };
      }
      if (failed) {
        return {
          title,
          back,
          body: `<span class="error-text">Couldn’t install: ${esc(failed.message)}</span>`,
          actions: `<button type="button" class="btn primary" data-flow="install">Try again</button>`,
        };
      }
      // Installed: authenticate next, if it needs it.
      this.flow = { screen: "auth", id: a.id, fromList: flow.fromList, started: false, since: Date.now() };
      return this.screen();
    }

    const title = `Authenticate ${esc(a.name)}`;
    if (auth?.signIn || auth?.restartPending) flow.seen = true;
    const done = !auth?.signIn && !auth?.error && !auth?.restartPending && !auth?.checking;
    // Just installed: wait for the agent to say whether it's authenticated.
    if (flow.since && !flow.started) {
      const now = Date.now();
      if (auth && !auth.checking) flow.answeredAt ??= now;
      const waiting = !auth || auth.checking || (auth.state === "unknown" && now - flow.answeredAt < CHECK_TIMEOUT);
      if (waiting && now - flow.since < START_LIMIT) {
        // Time runs out without a new state from Agent Bridge, so look again.
        this.tick ??= setTimeout(() => {
          this.tick = null;
          this.rerender();
        }, 1000);
        return { title: `Installing ${esc(a.name)}`, back, body: spinner("Checking authentication…") };
      }
      if (auth?.state !== "unauthenticated" || !auth.methods.length) return null;
    }
    if (!auth) return null;
    // Once a method has started, Back goes to the other methods, if there are any.
    const backStarted = back || auth.methods.length > 1;
    if (flow.seen && done && auth.state !== "unauthenticated" && auth.state !== "unknown") {
      // Reauthenticating finished at once: the agent just accepted the credentials
      // it already had. Say so, rather than flash the screen and close it.
      if (flow.wasAuthenticated && Date.now() - flow.startedAt < 3000) flow.already = true;
      if (!flow.already) return null;
      const account = accountLine(auth);
      return {
        title,
        body: `<p>${esc(a.name)} is already authenticated${account ? ` as ${esc(account)}` : ""}.</p>`,
        actions: `<button type="button" class="btn primary" data-flow="close">Done</button>`,
      };
    }
    // Signing out of the current account first, so another can be chosen.
    if (auth.signIn?.signingOut) return { title, back: backStarted, body: spinner(`Signing out of ${esc(a.name)}…`) };
    if (auth.signIn) {
      // Terminal methods run the agent's login command, which opens the browser
      // too; its output stays hidden, but a code it asks for can be pasted.
      const terminal = auth.methods.find((m) => m.id === auth.signIn.methodId)?.kind === "terminal";
      return {
        title,
        back: backStarted,
        body:
          `<div class="browser">${icon("square-arrow-out-up-right", { size: 15 })}<span>Finish authenticating in your browser</span></div>` +
          (terminal && asksForCode(auth.signIn.output)
            ? `<form class="code-form"><input class="field" name="text" autocomplete="off" placeholder="Paste the code" aria-label="Paste the code" />` +
              `<button type="submit" class="send" aria-label="Submit code">${icon("arrow-up", { stroke: 2.25 })}</button></form>`
            : ""),
      };
    }
    if (auth.restartPending) return { title, back: backStarted, body: spinner("Restarting after the current reply…") };
    if (flow.seen && (auth.checking || auth.state === "unknown")) return { title, back: backStarted, body: spinner("Checking authentication…") };
    // An error from before this screen opened is on the agent's row; starting again clears it.
    if (auth.error && flow.started) {
      return {
        title,
        back: backStarted,
        body: `<span class="error-text">Authentication failed: ${esc(auth.error)}</span>`,
        actions: `<button type="button" class="btn primary" data-flow="retry">Try again</button>`,
      };
    }
    // Only one way to authenticate, or one chosen already (a free tier's): start it.
    // Once only: Back from it, or Try again, goes to the list.
    // The remembered method is for right after an install, not Authenticate or
    // Reauthenticate later, which offer every method.
    const chosen = auth.methods.length === 1 ? auth.methods[0] : flow.since ? auth.methods.find((m) => m.id === this.methods[a.id]) : null;
    if (chosen && !flow.started && !flow.chose) {
      if (auth.methods.length > 1) flow.chose = true;
      this.startMethod(a.id, chosen.id);
    }
    if (flow.started) return { title, back: backStarted, body: spinner("Starting…") };
    return {
      title,
      back,
      list: true,
      body: auth.methods
        .map(
          (m) =>
            `<button type="button" class="option" data-method="${esc(m.id)}"><span class="main"><span class="name">${esc(m.name)}</span>${m.description ? `<span class="sub">${esc(m.description)}</span>` : ""}</span>${icon("chevron-right", { size: 15 })}</button>`,
        )
        .join(""),
    };
  }

  /** Body and actions of a screen, as HTML. */
  static html(screen) {
    const actions = (screen.back ? `<button type="button" class="btn quiet" data-flow="back">Back</button>` : "") + (screen.actions ?? "");
    return (screen.body ? `<div class="flow-body${screen.list ? " list" : ""}">${screen.body}</div>` : "") + (actions ? `<div class="flow-actions">${actions}</div>` : "");
  }

  /** A click inside the flow's screen. Returns "close" when the screen should go. */
  click(e) {
    const state = this.getState();
    const method = e.target.closest("[data-method]")?.dataset.method;
    if (method) this.startMethod(this.flow.id, method);
    const what = e.target.closest("[data-flow]")?.dataset.flow;
    if (what === "install") {
      state.agents.installError = null;
      this.post({ type: "agent_install", id: this.flow.id });
    }
    if (what === "close") return "close";
    if (what === "back") {
      const auth = state.auths[this.flow.id];
      if (this.flow.screen === "auth" && auth?.signIn) this.post({ type: "auth_cancel", agentId: this.flow.id });
      if (this.flow.screen === "auth" && this.flow.started && auth?.methods.length > 1) {
        // Back from a method to the list of methods.
        this.flow.started = this.flow.seen = false;
      } else {
        // Back to the agent list; an install carries on.
        const id = this.flow.id;
        this.flow = null;
        this.onBack?.(id);
      }
    }
    if (what === "retry") {
      const methods = state.auths[this.flow.id].methods;
      if (methods.length === 1) this.startMethod(this.flow.id, methods[0].id);
      else this.flow.started = this.flow.seen = false;
    }
  }

  /** A code pasted into a terminal sign-in. */
  submit(e) {
    if (!e.target.matches(".code-form")) return;
    e.preventDefault();
    const input = e.target.elements.text;
    if (!input.value.trim()) return;
    this.post({ type: "auth_input", agentId: this.flow.id, text: input.value.trim() });
    input.value = "";
  }
}

// ---------- the first mod ----------

/** Sites to start from: each opens with the side panel beside it and the request typed in. */
export const EXAMPLES = [
  { icon: "eye-off", label: "Hide Shorts on YouTube", url: "https://www.youtube.com/", draft: "Hide Shorts everywhere on YouTube" },
  { icon: "eye-off", label: "Hide promoted posts on Reddit", url: "https://www.reddit.com/", draft: "Hide promoted posts and ads in feeds and comments" },
  // An article with most of what Wikipedia styles: infobox, images, tables, charts, a gallery, quotes, notes, references, navboxes.
  { icon: "sparkles", label: "Restyle Wikipedia to look modern and beautiful", url: "https://en.wikipedia.org/wiki/Coffee", draft: "Restyle Wikipedia to look modern and beautiful" },
];

/**
 * Open a site in a new tab with the side panel open, `draft` typed in.
 * sidePanel.open needs the click's user gesture; Chrome carries it into
 * tabs.create's callback, so nothing else may be awaited first. If it's
 * refused, the site still opens.
 */
export async function openWithPanel({ url, draft = "" }) {
  if (DEMO) return openTab(url);
  const tab = await chrome.tabs.create({ url });
  const query = draft ? `&draft=${encodeURIComponent(draft)}` : "";
  chrome.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tab=${tab.id}${query}`, enabled: true });
  chrome.sidePanel.open({ tabId: tab.id }).catch((e) => console.warn("[eyepatch] open panel:", e));
}
