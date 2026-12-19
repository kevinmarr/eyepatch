// Setup pieces shared by the welcome page and Settings: installing Agent
// Bridge, installing and authenticating an agent, and opening a site with
// the side panel. Both pages get the same state from the service worker.

import { icon, logoSrc } from "./icons.js";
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

export const tile = (a, cls = "tile") => {
  const src = logoSrc(a);
  return `<span class="${cls}">${src ? `<img src="${esc(src)}" alt="" />` : esc(a.name?.[0] ?? "?")}</span>`;
};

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
  const was = button.innerHTML;
  // A text button keeps saying what it copies; an icon button turns into a check.
  button.innerHTML = button.classList.contains("btn") ? `${icon("check", { size: 15 })}Copied` : icon("check", { size: 15 });
  setTimeout(() => (button.innerHTML = was), 1200);
}

export const openExtensionSettings = () => openTabBeside(`chrome://extensions/?id=${DEMO ? "" : chrome.runtime.id}`);

// ---------- agents ----------

export function installedAgents(s) {
  const agents = s.agents;
  if (!agents) return [];
  return agents.custom ? [{ id: "custom", name: s.auths.custom?.agent ?? "Custom agent", icon: null, custom: true }] : agents.list.filter(isUsable);
}

/** An agent a chat can start with: a supported one that's installed, or a custom one that started. */
export const isUsable = (a) => Boolean(a.installedVersion || a.check === "started");

// ---------- custom agents (agents.json) ----------
// Agent Bridge lists the agents in ~/.eyepatch/agents.json after the supported
// ones, each with `custom: true` and what it read from the file: `command`,
// `args` and `envNames` (the names of its `env`, never their values), and how
// starting it went: `check` is "checking", "started" (it answered ACP's
// `initialize`, with the `version` it reports, if any), or "failed" with
// `checkError`. `agents.customFile` is { path, error }: where the file is, and
// why it couldn't be read. Agent Bridge watches the file, so all of this
// follows it within a moment. `agents.bridgePath` is Agent Bridge's own
// executable, whose `check-agent` command the prompts give your agent.

export const customAgents = (s) => (s.agents?.list ?? []).filter((a) => a.custom);
export const customFilePath = (s) => s.agents?.customFile?.path ?? "~/.eyepatch/agents.json";

const ACP_AGENTS = "https://agentclientprotocol.com/get-started/registry";
export const CUSTOM_AGENT_TIP = "Connect Eyepatch to a coding agent you’ve already installed on your computer, using Agent Client Protocol";

/** "Add a custom agent", then an ⓘ that says what it is on hover or focus. `cls`: the button's classes; `inner`: its content. */
export const addCustomAgentButton = (cls, inner) =>
  `<span class="add-custom"><button type="button" class="${cls}" data-do="existing">${inner}</button>` +
  `<span class="info-tip" tabindex="0" role="img" aria-label="${CUSTOM_AGENT_TIP}">${icon("info", { size: 15 })}<span class="tip" aria-hidden="true">${CUSTOM_AGENT_TIP}</span></span></span>`;
const ZED_FORMAT = "https://zed.dev/docs/ai/external-agents";

// How your agent tests an entry before it goes in the file: Agent Bridge starts
// it the way Eyepatch will (with the environment it uses) and says whether that
// worked, changing nothing. So agents.json only ever gets an entry that works.
const checkStep = (s) =>
  `Test it first, without changing anything: run "${s.agents?.bridgePath ?? "eyepatch-agent-bridge"}" check-agent '{"command": "...", "args": [], "env": {}}' ` +
  `with your entry. It starts you the way Eyepatch will and says whether that worked. Fix the entry until it passes.`;

// Given to the agent you want to use, which knows how it starts as an ACP agent.
const prompt = (s) =>
  `Eyepatch, a Chrome extension, can run you as an ACP agent. Work out the command that starts you as one ` +
  `(with its full path if it's not on the standard PATH), its arguments, and any environment variables it needs. ` +
  `${checkStep(s)} Then add yourself to ${customFilePath(s)}, creating it if needed, in the same format as Zed’s agent_servers setting: ` +
  `{"agent_servers": {"<Name>": {"type": "custom", "command": "...", "args": [], "env": {}}}}. Keep any agents already in the file.`;

/**
 * Adding a custom agent, in two steps: copy a prompt for your agent,
 * which adds itself to agents.json; once Agent Bridge finds a new agent there,
 * what it read and whether the agent started, with Finish. Shared by the
 * welcome page and Settings' dialog. `active` while it's open.
 */
export class ExistingFlow {
  active = false;
  known = new Set(); // agents in the file when it opened

  open(s) {
    this.active = true;
    this.known = new Set(customAgents(s).map((a) => a.id));
  }

  close() {
    this.active = false;
  }

  /** From the agent it found back to the prompt, for another agent. */
  back(s) {
    this.known = new Set(customAgents(s).map((a) => a.id));
  }

  /** Agents added since it opened. */
  added(s) {
    return customAgents(s).filter((a) => !this.known.has(a.id));
  }

  /** { step: "prompt" | "found", title, html, ready }: ready when Finish can be pressed. */
  screen(s) {
    const added = this.added(s);
    const fileError = s.agents?.customFile?.error;
    if (!added.length) {
      return {
        step: "prompt",
        title: "Add a custom agent",
        html:
          `<div class="existing-step">` +
          `<p>Give this prompt to the coding agent you want to use. It will add itself to <code>${esc(customFilePath(s))}</code>.</p>` +
          `<div class="existing-copy"><button type="button" class="btn primary" data-copy="${esc(prompt(s))}">${icon("copy", { size: 15 })}Copy prompt</button></div>` +
          (fileError ? `<p class="error-text">agents.json: ${esc(fileError)}</p>` : "") +
          `<p class="existing-foot">Works with any <a href="${ACP_AGENTS}" target="_blank" rel="noopener">ACP agent</a>, in the same format as <a href="${ZED_FORMAT}" target="_blank" rel="noopener">Zed’s agent_servers</a>.</p>` +
          `</div>`,
        ready: false,
      };
    }
    const error = fileError ? `<p class="error-text">agents.json: ${esc(fileError)}</p>` : "";
    // One agent (the usual case): its name in the title, what was read, then
    // whether it started. Several: a line each, with how each went.
    const one = added.length === 1 && added[0];
    return {
      step: "found",
      title: one ? `New custom agent: ${esc(one.name)}` : `${added.length} new custom agents`,
      html: one
        ? `<div class="existing-step">${foundDetails(one)}<p class="started found-status">${startedLine(one)}</p>${one.check === "failed" ? fixButton(one, s) : ""}${error}</div>`
        : `<div class="existing-step"><div class="add-list" role="list">${added
            .map((a) => `<div class="option agent-choice" role="listitem">${tile(a)}<span class="name">${esc(a.name)}</span><span class="end"><span class="status started">${startedLine(a)}</span></span></div>`)
            .join("")}</div>${added.filter((a) => a.check === "failed").map((a) => fixButton(a, s)).join("")}${error}</div>`,
      ready: added.some(isUsable) && !added.some((a) => a.check === "checking"),
    };
  }
}

// Given to the same agent when its entry didn't start.
const fixPrompt = (a, s) =>
  `Eyepatch couldn't start the "${a.name}" agent you added to ${customFilePath(s)}: ${a.checkError}. ` +
  `Work out an entry that starts you as an ACP agent. ${checkStep(s)} Then replace the entry in the file.`;

/** Whether an agent started: under what was read for one agent, or the end of its line for several. */
function startedLine(a) {
  if (a.check === "failed") return `<span class="danger">Couldn’t start: ${esc(a.checkError)}</span>`;
  if (a.check === "started") return `${icon("check", { size: 15, stroke: 2.25 })}Ready to use${a.version ? ` · v${esc(a.version)}` : ""}`;
  return `${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}Checking…`;
}

/** What Agent Bridge read for an agent: a run of label and value, across the column. */
function foundDetails(a) {
  const rows = [
    ["Command", a.command],
    a.args?.length && ["Arguments", a.args.join(" ")],
    a.envNames?.length && ["Environment", a.envNames.join(", ")],
  ].filter(Boolean);
  return `<dl class="found">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
}

const fixButton = (a, s) =>
  `<div class="found-fix"><button type="button" class="btn" data-copy="${esc(fixPrompt(a, s))}">${icon("copy", { size: 15 })}Copy a prompt to fix it</button></div>`;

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

/** What installing an agent installs: its CLI ("Antigravity"), not the AI. */
export const installName = (a) => a.via ?? a.name;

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

/** Agents to list for installing, in Agent Bridge's order. */
export const agentChoices = (s) => s.agents.list.filter((a) => !a.unavailable && !a.custom);

/** One row of the agent list: its name (the AI subscription), then at the
 * right the agent behind it ("via Antigravity"), or that it's installed.
 * Install takes that place on hover or focus.
 * An agent being installed says so; one installed but not authenticated
 * offers Authenticate, so going Back from it can come back to it. */
export const agentOption = (a, s) => {
  const via = a.via ? `<span class="via">via ${esc(a.via)}</span>` : "";
  // A free tier, for people without an AI subscription, until it's installed.
  const free = a.free && !a.installedVersion ? `<span class="pill free">Works with free tier</span>` : "";
  const auth = s?.auths?.[a.id];
  const row = (end) => `<div class="option agent-choice" role="listitem">${tile(a)}<span class="name">${esc(a.name)}</span><span class="end">${end}</span></div>`;
  if (!a.installedVersion && s?.agents?.installing?.id === a.id) return row(`<span class="status">Installing…</span>`);
  if (a.installedVersion && auth?.state === "unauthenticated" && auth.methods?.length) {
    return row(`<button type="button" class="btn shown" data-auth="${esc(a.id)}" aria-label="Authenticate ${esc(a.name)}">Authenticate</button>`);
  }
  return a.installedVersion
    ? `<button type="button" class="option agent-choice" role="listitem" disabled>${tile(a)}<span class="name">${esc(a.name)}</span><span class="end"><span class="pill installed">${icon("check", { size: 13, stroke: 2.25 })}Installed</span></span></button>`
    : `<div class="option agent-choice" role="listitem">${tile(a)}<span class="name">${esc(a.name)}</span>${free}<span class="end">${via}<button type="button" class="btn primary" data-add="${esc(a.id)}" aria-label="Install ${esc(a.name)}${a.via ? `, via ${esc(a.via)}` : ""}">Install</button></span></div>`;
};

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
  }

  /** Install an agent. `fromList`: picked from the agent list, so Back goes there. */
  install(id, { fromList = true } = {}) {
    const state = this.getState();
    this.flow = { screen: "install", id, fromList };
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

  /** The Install or Authenticate screen: { title, body, actions, back, step }, or null when the flow is over.
   * `step` is "install" until the agent is installed and has said whether it's authenticated
   * (Settings shows that in the agent's row; `failed` when the install failed). */
  screen() {
    const state = this.getState();
    const flow = this.flow;
    const a = this.agent();
    if (!a) return null;
    const auth = state.auths[a.id];
    const ins = state.agents.installing;
    const back = !!flow.fromList;

    if (flow.screen === "install") {
      // The CLI, not the AI: "Installing Gemini" sounds like downloading the model.
      const title = `Installing ${esc(installName(a))}`;
      const failed = state.agents.installError?.id === a.id ? state.agents.installError : null;
      if (!a.installedVersion && !failed) {
        // Until Agent Bridge reports the install, it's starting.
        const { what, bar } = installProgress(ins?.id === a.id && !ins.update ? ins : { name: installName(a), phase: "starting" });
        return { title, back, step: "install", body: `<div class="install-progress"><span class="muted">${what}</span>${bar}</div>` };
      }
      if (failed) {
        return {
          title,
          back,
          step: "install",
          failed: true,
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
        return { title: `Installing ${esc(installName(a))}`, back, step: "install", body: spinner("Checking authentication…") };
      }
      if (auth?.state !== "unauthenticated" || !auth.methods.length) return null;
    }
    if (!auth) return null;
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
    if (auth.signIn?.signingOut) return { title, back, body: spinner(`Signing out of ${esc(a.name)}…`) };
    if (auth.signIn) {
      // Terminal methods run the agent's login command, which opens the browser
      // too; its output stays hidden, but a code it asks for can be pasted.
      const terminal = auth.methods.find((m) => m.id === auth.signIn.methodId)?.kind === "terminal";
      return {
        title,
        back,
        body:
          `<div class="browser">${icon("square-arrow-out-up-right", { size: 15 })}<span>Finish authenticating in your browser</span></div>` +
          (terminal && asksForCode(auth.signIn.output)
            ? `<form class="code-form"><input class="field" name="text" autocomplete="off" placeholder="Paste the code" aria-label="Paste the code" />` +
              `<button type="submit" class="send" aria-label="Submit code">${icon("arrow-up", { stroke: 2.25 })}</button></form>`
            : ""),
      };
    }
    if (auth.restartPending) return { title, back, body: spinner("Restarting after the current reply…") };
    if (flow.seen && (auth.checking || auth.state === "unknown")) return { title, back, body: spinner("Checking authentication…") };
    // An error from before this screen opened is on the agent's row; starting again clears it.
    if (auth.error && flow.started) {
      return {
        title,
        back,
        body: `<span class="error-text">Authentication failed: ${esc(auth.error)}</span>`,
        actions: `<button type="button" class="btn primary" data-flow="retry">Try again</button>`,
      };
    }
    // Start the agent's sign-in (Agent Bridge offers one), once: Back from it,
    // or Try again, goes to the list.
    const method = auth.methods[0];
    if (!method) return null;
    if (!flow.started) this.startMethod(a.id, method.id);
    return { title, back, body: spinner("Starting…") };
  }

  /** Body and actions of a screen, as HTML. */
  static html(screen) {
    const actions = (screen.back ? `<button type="button" class="btn quiet" data-flow="back">Back</button>` : "") + (screen.actions ?? "");
    return (screen.body ? `<div class="flow-body">${screen.body}</div>` : "") + (actions ? `<div class="flow-actions">${actions}</div>` : "");
  }

  /** A click inside the flow's screen. Returns "close" when the screen should go. */
  click(e) {
    const state = this.getState();
    const what = e.target.closest("[data-flow]")?.dataset.flow;
    if (what === "install") {
      state.agents.installError = null;
      this.post({ type: "agent_install", id: this.flow.id });
    }
    if (what === "close") return "close";
    if (what === "back") {
      const auth = state.auths[this.flow.id];
      if (this.flow.screen === "auth" && auth?.signIn) this.post({ type: "auth_cancel", agentId: this.flow.id });
      // Back to the agent list; an install carries on.
      const id = this.flow.id;
      this.flow = null;
      this.onBack?.(id);
    }
    if (what === "retry") {
      const method = state.auths[this.flow.id].methods[0];
      if (method) this.startMethod(this.flow.id, method.id);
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
