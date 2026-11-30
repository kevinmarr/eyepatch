// Settings: setup checklist, installed agents (authenticate, uninstall), the
// agent catalog and every mod. Talks to the service worker, which relays to
// Agent Bridge. ?demo shows canned states without Chrome (see demo-settings.js).

import { fillIcons, icon, mark } from "./icons.js";
import { esc } from "./markdown.js";

const DEMO = new URLSearchParams(location.search).has("demo");
const demo = DEMO ? await import("./demo-settings.js") : null;

fillIcons();
document.getElementById("mark").outerHTML = mark({ size: 36 });
// Focus rings are for keyboard use; Chrome also shows them after some clicks.
addEventListener("pointerdown", () => document.body.classList.add("pointer"), true);
addEventListener("keydown", (e) => e.key === "Tab" && document.body.classList.remove("pointer"), true);

const $ = (id) => document.getElementById(id);

let state = null;
let port;
let picking = null; // agent id whose authentication methods are showing
let menuFor = null; // agent id whose ⋮ menu is open
let confirming = null; // "agent:<id>" or "mod:<id>" awaiting confirmation
// From the side panel's Authenticate button: options.html#signin=<agent id>
let signinFromLink = null;
// From a mod named in a chat: options.html#mod=<mod id>
let modFromLink = null;
let currentMod = null; // the mod a link showed, highlighted until the next click or key
let modLinkTimer;

function readHash() {
  const hash = new URLSearchParams(location.hash.slice(1));
  signinFromLink = hash.get("signin") ?? signinFromLink;
  if (!hash.has("mod")) return;
  modFromLink = hash.get("mod");
  history.replaceState(null, "", location.pathname + location.search);
  // A mod that never shows up (deleted, or not picked up yet) is forgotten.
  clearTimeout(modLinkTimer);
  modLinkTimer = setTimeout(() => (modFromLink = null), 5000);
}
readHash();
// The side panel reuses an open Settings tab by changing its hash.
addEventListener("hashchange", () => {
  readHash();
  if (state) rerender();
});

function connectPort() {
  port = DEMO ? demo.connect() : chrome.runtime.connect({ name: "options" });
  port.onMessage.addListener((msg) => {
    if (msg.type === "state") render(msg.state);
    else if (msg.type === "mod_imported") imported(msg);
    else if (msg.type === "agent_details") {
      agentDetails.set(msg.details.id, msg.details);
      renderAddDialog();
    }
    else if (msg.type === "mod_update_failed") {
      updatingMod = null;
      showModsStatus([`Couldn’t update ${msg.id}: ${msg.error}`]);
      modsKey = "";
      if (state) rerender();
    }
  });
  port.postMessage({ type: "color_scheme", dark: matchMedia("(prefers-color-scheme: dark)").matches });
  // The service worker was suspended or reloaded; reconnect.
  port.onDisconnect.addListener(() => setTimeout(connectPort, 500));
}
connectPort();

const post = (msg) => port.postMessage(msg);
const openTab = (url) => (DEMO ? console.log("open", url) : chrome.tabs.create({ url }));
const rerender = () => render(state);

function render(s) {
  state = s;
  renderSetup(s);
  renderAgents(s);
  renderAddStatus(s);
  renderMods(s);
  renderAddDialog();
}

// ---------- setup ----------

// install.sh / install.ps1 download an Agent Bridge release and register it.
// They install the exact version this extension talks to; after that,
// Eyepatch updates Agent Bridge itself.
const PLATFORM = DEMO ? (new URLSearchParams(location.search).get("os") ?? "mac") : (await chrome.runtime.getPlatformInfo()).os;
const SCRIPTS = "https://raw.githubusercontent.com/kevinmarr/eyepatch/main";
const installCommand = (v) =>
  ({
    mac: `curl -fsSL ${SCRIPTS}/install.sh | EYEPATCH_VERSION=${v} sh`,
    linux: `curl -fsSL ${SCRIPTS}/install.sh | EYEPATCH_VERSION=${v} sh`,
    win: `$env:EYEPATCH_VERSION="${v}"; irm ${SCRIPTS}/install.ps1 | iex`,
  })[PLATFORM];
// Loaded unpacked (no store update URL): probably working on Eyepatch itself,
// with Agent Bridge running from source (see the README's Dev loop).
const UNPACKED = DEMO || !chrome.runtime.getManifest().update_url;
const DEV_INSTALL_COMMAND = "cd agent-bridge && bun install && bun run register:dev && bun run dev";
const START_COMMAND = "cd agent-bridge && bun run dev";

const commandBox = (command) =>
  `<div class="command"><code>${esc(command)}</code><button type="button" class="icon-btn" data-copy="${esc(command)}" aria-label="Copy command" title="Copy">${icon("copy", { size: 15 })}</button></div>`;

/** How to install, update or start Agent Bridge, for the first setup step. */
function bridgeStep(s) {
  // A spinner only while Eyepatch is busy, never while it's waiting for you to run a command.
  const spinner = (text) => `<span class="working">${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}${text}</span>`;
  const command = installCommand(s.bridgeWanted);
  const install = command ? commandBox(command) : `<span class="muted">Agent Bridge runs on macOS, Windows and Linux.</span>`;
  switch (s.bridgeProblem) {
    case "dev_down":
      return { todo: "Start Agent Bridge", body: commandBox(START_COMMAND) };
    case "updating":
      return { todo: "Update Agent Bridge", body: spinner(`Updating to ${esc(s.bridgeWanted)}…`) };
    case "updating_extension":
      return { todo: "Update Eyepatch", body: spinner("Updating…") };
    case "extension_outdated":
      return {
        todo: "Update Eyepatch",
        body: `<span class="error-text">Agent Bridge ${esc(s.bridgeVersion)} needs a newer Eyepatch, and no update is available yet. Mods keep running.</span>`,
      };
    case "too_old":
      return { todo: "Update Agent Bridge", body: install };
    case "update_failed":
      return { todo: "Update Agent Bridge", body: `<span class="error-text">Couldn’t update to ${esc(s.bridgeWanted)}: ${esc(s.bridgeDetail)}</span>` + install };
  }
  // Anything else Chrome reported (e.g. it crashed on start) is worth showing.
  const problem = s.bridgeProblem && s.bridgeProblem !== "missing" ? `<span class="error-text">${esc(s.bridgeProblem)}</span>` : "";
  const dev = UNPACKED ? `<div class="from-source"><span class="muted">From source</span>${commandBox(DEV_INSTALL_COMMAND)}</div>` : "";
  return { todo: "Install Agent Bridge", body: install + dev + problem };
}

function renderSetup(s) {
  const hasAgent = Boolean(s.agents?.custom || s.agents?.list.some((a) => a.installedVersion));
  const steps = [
    { done: s.connected, name: "Agent Bridge running", ...bridgeStep(s) },
    { done: s.userScripts, name: "User scripts allowed", todo: "Allow user scripts" },
    { done: hasAgent, name: "Agent installed", todo: "Install an agent" },
  ];
  const done = steps.filter((x) => x.done).length;
  const complete = done === steps.length;
  $("setup").hidden = complete;
  $("setup-done").hidden = !complete;
  if (complete) {
    $("setup-done").innerHTML = steps.map((x) => `<li>${icon("circle-check", { size: 16 })}<span>${x.name}</span></li>`).join("");
    return;
  }
  $("setup-count").textContent = `${done} of ${steps.length}`;
  const bodies = [
    steps[0].body,
    `<div><button type="button" class="btn primary" data-action="user-scripts">Open extension settings</button></div>`,
    s.connected ? `<div><button type="button" class="btn primary" data-action="add-agent">Choose an agent</button></div>` : "",
  ];
  const html = steps
    .map((x, i) =>
      x.done
        ? `<li class="done"><span class="step-done">${icon("circle-check", { size: 18 })}</span><div class="main"><span class="name">${x.name}</span></div></li>`
        : `<li><span class="step">${i + 1}</span><div class="main"><span class="name">${x.todo}</span>${bodies[i]}</div></li>`,
    )
    .join("");
  if ($("steps").dataset.html !== html) $("steps").innerHTML = $("steps").dataset.html = html;
}

document.addEventListener("click", async (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "user-scripts") openTab(`chrome://extensions/?id=${DEMO ? "" : chrome.runtime.id}`);
  if (action === "add-agent") openAddDialog();
  const copy = e.target.closest("[data-copy]");
  if (copy) {
    await navigator.clipboard.writeText(copy.dataset.copy).catch(() => {});
    copy.innerHTML = icon("check", { size: 15 });
    setTimeout(() => (copy.innerHTML = icon("copy", { size: 15 })), 1200);
  }
});

// ---------- installed agents ----------

const rowKeys = new Map(); // agent id -> what its row was last built from

const tile = (a, cls = "tile") => `<span class="${cls}">${a.icon ? `<img src="${esc(a.icon)}" alt="" />` : esc(a.name?.[0] ?? "?")}</span>`;

function installedAgents(s) {
  const agents = s.agents;
  if (!agents) return [];
  return agents.custom ? [{ id: "custom", name: s.auths.custom?.agent ?? "Custom agent", icon: null, custom: true }] : agents.list.filter((a) => a.installedVersion);
}

function renderAgents(s) {
  const el = $("agents");
  const agents = s.agents;
  $("agents-section").hidden = !s.connected || !agents;
  if ($("agents-section").hidden) return;
  $("add-btn").hidden = Boolean(agents.custom);
  $("add-btn").disabled = Boolean(agents.installing && !agents.installing.update);

  const installed = installedAgents(s);
  // Rebuild only rows whose content changed, so a code being typed isn't lost.
  const ids = installed.map((a) => a.id);
  if ([...el.children].map((d) => d.dataset.agent).join() !== ids.join()) {
    el.innerHTML = ids.map((id) => `<div class="agent" data-agent="${esc(id)}"></div>`).join("");
    rowKeys.clear();
  }
  for (const a of installed) {
    const box = el.querySelector(`[data-agent="${CSS.escape(a.id)}"]`);
    const auth = s.auths[a.id];
    if (signinFromLink === a.id && auth) {
      signinFromLink = null;
      startAuth(a, auth);
      requestAnimationFrame(() => box.scrollIntoView({ block: "center" }));
    }
    const key = JSON.stringify([a, agents.installing?.id === a.id && agents.installing, agents.adding?.id === a.id && agents.adding, agents.installError?.id === a.id && agents.installError, auth && { ...auth, signIn: auth.signIn && { ...auth.signIn, output: null } }, picking === a.id, menuFor === a.id, confirming === `agent:${a.id}`]);
    if (rowKeys.get(a.id) === key) {
      const out = box.querySelector(".terminal");
      if (out && auth?.signIn) setOutput(out, auth.signIn.output);
      continue;
    }
    rowKeys.set(a.id, key);
    box.innerHTML = agentRow(a, auth, agents);
    const out = box.querySelector(".terminal");
    if (out) setOutput(out, auth.signIn.output);
    box.querySelector(".code-form input")?.focus();
  }
}

function agentRow(a, auth, agents) {
  if (confirming === `agent:${a.id}`) {
    const others = installedAgents(state).filter((x) => x.id !== a.id);
    let consequence = others.length ? `Tabs using ${esc(a.name)} switch to ${esc(others[0].name)}.` : `Tabs using ${esc(a.name)} can’t chat until you install another agent.`;
    // An existing installation stays on the computer; Eyepatch just stops using it.
    const existing = a.mode === "existing";
    const verb = existing ? "Remove" : "Uninstall";
    if (existing) consequence += " It stays installed on your computer.";
    return `<div class="confirm"><div class="main"><span class="name">${verb} ${esc(a.name)}?</span><span class="sub">${consequence}</span></div>
      <div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="uninstall">${verb}</button></div></div>`;
  }
  // Whatever the agent reports about the account, as it reports it.
  const account = (auth?.accounts ?? [])
    .map((x) => [x.label, x.email && x.email !== x.label ? x.email : null, x.organization].filter(Boolean).join(" · "))
    .join(", ");
  const unauthenticated = auth?.state === "unauthenticated";
  const updating = agents.installing?.update && agents.installing.id === a.id;
  const inFlow = Boolean(auth?.signIn) || picking === a.id;
  const failed = Boolean(auth?.error) && !inFlow;

  const progress = installProgress(agents, a.id);
  const failure = progress || auth?.signIn || picking === a.id ? null : installFailure(agents, a.id);
  let sub = "";
  if (progress) sub = progress.sub;
  else if (failure) sub = failure.sub;
  else if (auth?.signIn) sub = `<span class="sub">Authenticating</span>`;
  else if (picking === a.id) sub = `<span class="sub">Choose how to authenticate</span>`;
  else if (auth?.restartPending) sub = `<span class="sub">${icon("loader-circle", { size: 13, stroke: 2.25, cls: "spin" })}Restarting after the current reply…</span>`;
  else if (auth?.checking) sub = `<span class="sub">${icon("loader-circle", { size: 13, stroke: 2.25, cls: "spin" })}Checking…</span>`;
  else if (failed) sub = `<span class="sub danger">Authentication failed: ${esc(auth.error)}</span>`;
  else if (unauthenticated) sub = `<span class="sub danger">Not authenticated</span>`;
  else if (updating) sub = `<span class="sub">${icon("loader-circle", { size: 13, stroke: 2.25, cls: "spin" })}Updating…</span>`;
  else if (account) sub = `<span class="sub">${esc(account)}</span>`;
  else if (a.mode === "existing" && a.command) sub = `<span class="sub mono" title="${esc(a.command)}">${esc(a.command)}</span>`;

  let actions = failure?.action ?? "";
  if (inFlow) {
    actions = `<button type="button" class="icon-btn lg" data-do="cancel" aria-label="Cancel authentication for ${esc(a.name)}" title="Cancel">${icon("x")}</button>`;
  } else {
    // Authenticated somewhere else (e.g. in a terminal): ask the agent again.
    if (unauthenticated && !auth.checking) actions += `<button type="button" class="btn quiet" data-do="recheck">Check again</button>`;
    if (failed && auth.methods.length) actions += `<button type="button" class="btn primary" data-do="auth">Try again</button>`;
    else if (unauthenticated && auth.methods.length) actions += `<button type="button" class="btn primary" data-do="auth">Authenticate</button>`;
    const items = [];
    if (auth?.methods.length && !unauthenticated) items.push(`<button type="button" class="menu-item" role="menuitem" data-do="auth">Reauthenticate</button>`);
    if (!a.custom) items.push(`<button type="button" class="menu-item" role="menuitem" data-do="change-way">Change installation</button>`);
    if (!a.custom) items.push(`<button type="button" class="menu-item danger" role="menuitem" data-do="ask-uninstall" ${agents.installing?.id === a.id ? "disabled" : ""}>${a.mode === "existing" ? "Remove" : "Uninstall"}</button>`);
    if (items.length) {
      actions +=
        `<div class="menu-anchor"><button type="button" class="icon-btn lg" data-do="menu" aria-label="More actions for ${esc(a.name)}" aria-haspopup="menu" aria-expanded="${menuFor === a.id}">${icon("ellipsis-vertical")}</button>` +
        (menuFor === a.id ? `<div class="menu row-menu" role="menu">${items.join("")}</div>` : "") +
        `</div>`;
    }
  }

  let flow = "";
  if (picking === a.id && !auth?.signIn) {
    flow =
      `<div class="inset-box list" role="list" aria-label="Authentication methods">` +
      auth.methods
        .map(
          (m) =>
            `<button type="button" class="option" role="listitem" data-method="${esc(m.id)}"><span class="main"><span class="name">${esc(m.name)}</span>${m.description ? `<span class="sub">${esc(m.description)}</span>` : ""}</span>${icon("chevron-right", { size: 15 })}</button>`,
        )
        .join("") +
      `</div>`;
  } else if (auth?.signIn) {
    const terminal = auth.methods.find((m) => m.id === auth.signIn.methodId)?.kind === "terminal";
    flow = terminal
      ? `<div class="inset-box"><pre class="terminal"></pre><form class="code-form"><input class="field" name="text" autocomplete="off" placeholder="Paste the code" aria-label="Paste the code" />` +
        `<button type="submit" class="send" aria-label="Submit code">${icon("arrow-up", { stroke: 2.25 })}</button></form></div>`
      : `<div class="inset-box"><div class="browser">${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}<span>Continue in your browser</span></div></div>`;
  }

  return `<div class="row agent">${tile(a)}<div class="main"><span class="name">${esc(a.name)}</span>${sub}</div><div class="actions">${actions}</div></div>${progress?.bar ?? flow}`;
}

function startAuth(a, auth) {
  menuFor = null;
  if (auth.methods.length === 1) post({ type: "auth_start", agentId: a.id, methodId: auth.methods[0].id });
  else picking = a.id;
  rerender();
}

$("agents").addEventListener("click", (e) => {
  const box = e.target.closest("[data-agent]");
  if (!box) return;
  const a = installedAgents(state).find((x) => x.id === box.dataset.agent);
  const auth = state.auths[a.id];
  // A switch to the other way of installing it that failed (see installFailure).
  const retry = e.target.closest("[data-install]")?.dataset.install;
  if (retry) return post({ type: "agent_install", id: retry });
  if (e.target.closest("[data-do=existing-dismiss]")) return post({ type: "agent_use_existing_clear" });
  const method = e.target.closest("[data-method]")?.dataset.method;
  if (method) {
    picking = null;
    post({ type: "auth_start", agentId: a.id, methodId: method });
    return rerender();
  }
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (!what) return;
  e.stopPropagation();
  if (what === "menu") menuFor = menuFor === a.id ? null : a.id;
  else if (what === "auth") return startAuth(a, auth);
  else if (what === "recheck") post({ type: "auth_recheck", agentId: a.id });
  else if (what === "cancel") {
    if (auth?.signIn) post({ type: "auth_cancel", agentId: a.id });
    picking = null;
  } else if (what === "change-way") {
    menuFor = null;
    openAddDialog(a.id);
  } else if (what === "ask-uninstall") {
    menuFor = null;
    confirming = `agent:${a.id}`;
  } else if (what === "confirm-cancel") confirming = null;
  else if (what === "uninstall") {
    confirming = null;
    post({ type: "agent_remove", id: a.id });
  }
  rerender();
});
$("agents").addEventListener("submit", (e) => {
  if (!e.target.matches(".code-form")) return;
  e.preventDefault();
  const id = e.target.closest("[data-agent]").dataset.agent;
  const input = e.target.elements.text;
  if (!input.value.trim()) return;
  post({ type: "auth_input", agentId: id, text: input.value.trim() });
  input.value = "";
});
document.addEventListener("click", (e) => {
  if (menuFor && !e.target.closest(".menu")) {
    menuFor = null;
    rerender();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (menuFor || confirming) {
    menuFor = confirming = null;
    rerender();
  }
});

/** Authentication command output, with URLs as links. */
function setOutput(pre, text) {
  const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 20;
  pre.innerHTML = esc(text.trim() || "Starting…").replace(
    /https?:\/\/[^\s<>"']+/g,
    (u) => `<a href="${u}" target="_blank" rel="noreferrer">${u.length > 60 ? u.slice(0, 57) + "…" : u}</a>`,
  );
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

// ---------- installing ----------

const fmtMB = (n) => `${Math.round(n / 1e6)} MB`;

/**
 * An install (not an update) or an existing installation's check under way
 * for agent `id`: the line saying so and its progress bar, or null.
 */
function installProgress(agents, id) {
  const ins = agents?.installing;
  if (ins && !ins.update && ins.id === id) {
    const pct = ins.total ? (100 * ins.received) / ins.total : null;
    const what = {
      downloading: `Downloading ${esc(ins.name)}${ins.received ? ` (${fmtMB(ins.received)}${ins.total ? ` of ${fmtMB(ins.total)}` : ""})` : ""}…`,
      verifying: `Checking the download…`,
      extracting: `Unpacking ${esc(ins.name)}…`,
      npm: `Installing ${esc(ins.name)}…`,
      waiting: `Waiting for another install to finish…`,
      checking: `Installing ${esc(ins.name)}…`,
    }[ins.phase] ?? `Installing ${esc(ins.name)}…`;
    return { sub: `<span class="sub">${what}</span>`, bar: `<div class="install-status"><div class="progress"><span style="width: ${pct == null || ins.phase !== "downloading" ? 100 : pct.toFixed(1)}%"></span></div></div>` };
  }
  // Using an existing installation: checking it (an adapter shows as an install above).
  if (agents?.adding?.busy && agents.adding.id === id) {
    return { sub: `<span class="sub">Checking your ${esc(agents.adding.name)}…</span>`, bar: `<div class="install-status"><div class="progress"><span style="width: 100%"></span></div></div>` };
  }
  return null;
}

/** Why installing agent `id`, or using its existing installation, failed (with what to do about it), or null. */
function installFailure(agents, id) {
  if (agents?.installError?.id === id) {
    return { sub: `<span class="sub danger">Couldn’t install: ${esc(agents.installError.message)}</span>`, action: `<button type="button" class="btn primary" data-install="${esc(id)}">Try again</button>` };
  }
  if (agents?.adding?.id === id && !agents.adding.busy && agents.adding.error) {
    return { sub: `<span class="sub danger">${esc(agents.adding.error)}</span>`, action: `<button type="button" class="icon-btn lg" data-do="existing-dismiss" aria-label="Dismiss" title="Dismiss">${icon("x")}</button>` };
  }
  return null;
}

// Installs and checks of agents not installed yet. An installed agent's (a
// switch to the other way of installing it) show in its own row instead.
function renderAddStatus(s) {
  const agents = s.agents;
  const parts = [];
  const installed = new Set(installedAgents(s).map((a) => a.id));
  const ids = [agents?.installing?.update ? null : agents?.installing?.id, agents?.installError?.id, agents?.adding?.id];
  for (const id of new Set(ids.filter((id) => s.connected && id && !installed.has(id)))) {
    const a = agents.list.find((x) => x.id === id) ?? (agents.installing?.id === id ? agents.installing : null) ?? { id, name: agents.adding?.id === id ? agents.adding.name : id };
    const progress = installProgress(agents, id);
    const failure = progress ? null : installFailure(agents, id);
    if (!progress && !failure) continue;
    parts.push(
      `<div class="row agent">${tile(a)}<div class="main"><span class="name">${esc(a.name)}</span>${(progress ?? failure).sub}</div>` +
        (failure ? `<div class="actions">${failure.action}</div>` : "") +
        `</div>${progress?.bar ?? ""}`,
    );
  }
  if (s.connected && agents?.registryError) {
    parts.push(`<div class="install-status"><span class="error-text">${esc(agents.registryError)}</span><div><button type="button" class="btn" data-do="refresh">Try again</button></div></div>`);
  }
  const html = parts.join("");
  if ($("add-status").dataset.html !== html) $("add-status").innerHTML = $("add-status").dataset.html = html;
}
$("add-status").addEventListener("click", (e) => {
  const id = e.target.closest("[data-install]")?.dataset.install;
  if (id) post({ type: "agent_install", id });
  if (e.target.closest("[data-do=refresh]")) post({ type: "agents_refresh" });
  if (e.target.closest("[data-do=existing-dismiss]")) post({ type: "agent_use_existing_clear" });
});

// ---------- add an agent ----------

// The list of agents, then one agent's two ways in: Eyepatch's managed copy,
// or an existing installation (which Agent Bridge looks for when it opens).

$("add-btn").addEventListener("click", () => openAddDialog());
$("add-close").addEventListener("click", () => $("add-dialog").close());
// Closing the dialog on an agent whose existing installation failed its check
// dismisses the error, so it can be tried again (after updating it, say).
$("add-dialog").addEventListener("close", () => {
  const adding = state?.agents?.adding;
  if (shownAgent && adding?.id === shownAgent && !adding.busy) post({ type: "agent_use_existing_clear" });
});
$("add-filter").addEventListener("input", renderAddDialog);
$("add-dialog").addEventListener("click", (e) => e.target === $("add-dialog") && $("add-dialog").close());

const agentDetails = new Map(); // agent id -> what Agent Bridge found for it (see inspect in agents.ts)
let shownAgent = null; // the agent open in the dialog, or null for the list
let chosenWay = null; // "managed" or "existing" as picked in its view; null: the default
let changing = false; // opened from an installed agent's menu to change how it's installed, not to add one

/** `id`: an installed agent, to change how it's installed; otherwise the list of agents to add. */
function openAddDialog(id = null) {
  changing = Boolean(id);
  $("add-filter").value = "";
  $("add-dialog").showModal();
  showAgent(id);
  if (!id) $("add-filter").focus();
}

function showAgent(id) {
  shownAgent = id;
  chosenWay = null;
  if (id) post({ type: "agent_inspect", id }); // fresh each time: it may have been installed meanwhile
  renderAddDialog();
  if (id) $("add-list").querySelector("input[name=way]:checked:not([disabled])")?.focus();
}

const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

function renderAddDialog() {
  if (!$("add-dialog").open || !state?.agents) return;
  const a = shownAgent && state.agents.list.find((x) => x.id === shownAgent);
  if (shownAgent && !a) shownAgent = null;
  $("add-h").textContent = a ? `Choose how to run ${a.name}` : "Add an agent";
  $("add-search").hidden = Boolean(a);
  const html = a ? agentWays(a, agentDetails.get(a.id)) : agentList();
  if ($("add-list").dataset.html !== html) $("add-list").innerHTML = $("add-list").dataset.html = html;
}

function agentList() {
  const q = $("add-filter").value.trim().toLowerCase();
  const list = state.agents.list
    .filter((a) => !a.installedVersion && (!q || a.name.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  return (
    list
      .map(
        (a) =>
          `<button type="button" class="option" role="listitem" data-agent-id="${esc(a.id)}">${tile(a)}<span class="main"><span class="name">${esc(a.name)}</span></span>` +
          `${icon("chevron-right", { size: 15 })}</button>`,
      )
      .join("") || `<p class="muted" style="padding: 8px 14px">No agents match.</p>`
  );
}

/**
 * One agent: a radio card each for "Eyepatch managed" and "Existing
 * installation", then Install / Use.
 */
function agentWays(a, d) {
  const name = esc(a.name);
  const ins = state.agents.installing;
  const adding = state.agents.adding;
  const busy = Boolean(ins && !ins.update) || Boolean(adding?.busy);
  const error = adding?.id === a.id && !adding.busy && adding.error ? adding.error : null;
  const managedOff = a.unavailable ?? (d && !d.managed.available ? d.managed.reason || "Not available" : null);
  const ex = d?.existing;
  const existingOff = d && !ex.found ? "Not found" : null;
  const inUse = a.installedVersion ? a.mode : null;
  const way = chosenWay ?? (error && ex?.found ? "existing" : inUse) ?? (ex?.found || managedOff ? "existing" : "managed");

  const card = ({ value, title, text, detail, off }) =>
    `<label class="way${off ? " off" : ""}">` +
    (off ? icon("ban", { size: 18, cls: "way-off" }) : `<input type="radio" name="way" value="${value}"${way === value ? " checked" : ""}${busy ? " disabled" : ""} />`) +
    `<span class="main"><span class="name">${title}</span><span class="sub">${text}</span>${detail}</span>` +
    (inUse === value ? `<span class="installed">${icon("check", { size: 14 })}In use</span>` : "") +
    `</label>`;

  const size = d?.managed.size ? ` Uses approximately ${fmtBytes(d.managed.size)} of disk space.` : "";
  const managed = card({
    value: "managed",
    title: "Eyepatch managed",
    text: `Eyepatch downloads and auto-updates its own installation of ${name}.${size}`,
    detail: managedOff ? `<span class="sub reason">${esc(managedOff)}</span>` : "",
    off: managedOff,
  });

  let detail;
  if (!d) detail = `<span class="sub reason">${icon("loader-circle", { size: 13, stroke: 2.25, cls: "spin" })}Looking on this computer…</span>`;
  else if (ex.found) detail = `<span class="sub mono">${esc(ex.found)}</span>`;
  else {
    const docs = ex.docs ? ` <a href="${esc(ex.docs)}" target="_blank" rel="noreferrer">How to set up ${name} for ACP</a>` : "";
    detail = `<span class="sub reason">Not found on this computer (looked for ${esc(ex.looksFor.join(", "))}).${docs}</span>`;
  }
  if (error) detail += `<span class="sub danger">${esc(error)}</span>`;
  const existing = card({
    value: "existing",
    title: "Existing installation",
    text: `Point Eyepatch at an existing installation of ${name}. Uses less disk space.`,
    detail,
    off: existingOff,
  });

  let status = "";
  if (ins && !ins.update) status = `Installing ${esc(ins.name)}…`;
  else if (adding?.busy) status = `Checking your ${esc(adding.name)}…`;
  // After a failed check, using it again would fail the same way (until the dialog is closed, see above).
  const off = way === "managed" ? managedOff : !ex?.found || Boolean(error);
  // Nothing to do for the way already in use.
  const label = inUse ? "Switch" : way === "managed" ? "Install" : "Use";
  const submit = way === inUse ? "" : `<button type="submit" class="btn primary"${busy || off ? " disabled" : ""}>${label}</button>`;
  const back = changing ? `<button type="button" class="link" data-do="close">Cancel</button>` : `<button type="button" class="link" data-do="back">Back</button>`;
  return (
    `<form id="way-form" class="ways"${busy ? ` aria-busy="true"` : ""}><div class="way-cards" role="radiogroup" aria-label="How to run ${name}">${managed}${existing}</div>` +
    `<div class="way-foot">${status ? `<span class="working">${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}${status}</span>` : ""}${back}${submit}</div>` +
    `</form>`
  );
}

$("add-list").addEventListener("click", (e) => {
  const open = e.target.closest("[data-agent-id]")?.dataset.agentId;
  if (open) showAgent(open);
  if (e.target.closest("[data-do=back]")) showAgent(null);
  if (e.target.closest("[data-do=close]")) $("add-dialog").close();
});
$("add-list").addEventListener("change", (e) => {
  if (e.target.name !== "way") return;
  chosenWay = e.target.value;
  renderAddDialog();
  $("add-list").querySelector("input[name=way]:checked")?.focus();
});
$("add-list").addEventListener("submit", (e) => {
  e.preventDefault();
  const way = new FormData(e.target).get("way");
  if (way === "managed") post({ type: "agent_install", id: shownAgent });
  else if (way === "existing") post({ type: "agent_use_existing", id: shownAgent });
  else return;
  $("add-dialog").close();
});

// ---------- mods ----------

const NOT_RUNNING = "Not running";
const OTHER_MODS = "Other mods";

/** The sites a mod runs on (empty: every site), as Agent Bridge worked them out. */
const sitesOf = (mod) => mod.sites ?? [];

/** The group a mod is listed under: its one site, or "Other mods" for every site or several. */
function groupOf(mod) {
  const sites = sitesOf(mod);
  if (mod.error) return NOT_RUNNING;
  return sites.length === 1 ? sites[0] : OTHER_MODS;
}

/** For a mod in "Other mods": an icon that shows where it runs on hover or focus. */
function sitesIcon(sites) {
  const label = sites.length ? `Runs on ${sites.join(", ")}` : "Runs on every site";
  const list = sites.length ? sites.map((h) => `<span>${esc(h)}</span>`).join("") : `<span>Every site</span>`;
  return (
    `<span class="sites-icon" tabindex="0" role="img" aria-label="${esc(label)}">${icon("globe", { size: 14 })}` +
    `<span class="tip" aria-hidden="true"><span class="tip-label">Runs on</span>${list}</span></span>`
  );
}

/** "google.com, bing.com and 14 more". */
const siteList = (sites, n = 2) => sites.slice(0, n).join(", ") + (sites.length > n ? ` and ${sites.length - n} more` : "");

let modsKey = "";
let editingVars = null; // the UserCSS mod whose @var settings are open
let updatingMod = null; // the mod whose update was asked for, until it arrives

// GM_download and GM_cookie need permissions Eyepatch asks for only when a
// mod uses them: the mod's row offers them (Chrome wants a click to ask).
const OPTIONAL = [
  { grant: "download", permission: "downloads", label: "Allow downloads" },
  { grant: "cookie", permission: "cookies", label: "Allow cookies" },
];
let permitted = new Set(DEMO ? [] : (chrome.runtime.getManifest().permissions ?? []));
async function readPermissions() {
  if (DEMO) return;
  permitted = new Set((await chrome.permissions.getAll()).permissions ?? []);
  if (state) rerender();
}
readPermissions();
if (!DEMO) {
  chrome.permissions.onAdded.addListener(readPermissions);
  chrome.permissions.onRemoved.addListener(readPermissions);
}
const missingPermissions = (mod) => (mod.error ? [] : OPTIONAL.filter((o) => mod.grants?.includes(o.grant) && !permitted.has(o.permission)));

function renderMods(s) {
  const mods = s.mods ?? [];
  $("mods-section").hidden = !s.connected && !mods.length;
  const arrived = Boolean(modFromLink && mods.some((m) => m.id === modFromLink));
  if (arrived) {
    currentMod = modFromLink;
    modFromLink = null;
    clearTimeout(modLinkTimer);
  }
  // While a mod's settings are open, its own values changing doesn't rebuild
  // the list (the controls already show them, and a slider keeps its drag).
  const keyed = mods.map((m) => (m.id === editingVars ? { ...m, vars: m.vars?.map(({ value, ...v }) => v) } : m));
  const updates = s.modUpdates?.mods ?? {};
  renderUpdatesLine(s);
  const key = JSON.stringify([keyed, confirming, currentMod, [...permitted], editingVars, updates, updatingMod]);
  if (key === modsKey) return arrived && showCurrentMod();
  modsKey = key;
  const bySite = new Map();
  for (const m of mods) {
    const group = groupOf(m);
    if (!bySite.has(group)) bySite.set(group, []);
    bySite.get(group).push(m);
  }
  // Broken mods first, then sites alphabetically, then other mods.
  const rank = (g) => (g === NOT_RUNNING ? 0 : g === OTHER_MODS ? 2 : 1);
  const sites = [...bySite.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  $("mods").innerHTML = sites
    .map((site) => {
      const broken = site === NOT_RUNNING;
      const title = broken ? `<h3 class="group-title danger">${icon("circle-alert", { size: 16 })}${site}</h3>` : `<h3 class="group-title">${icon("globe", { size: 16 })}${esc(site)}</h3>`;
      const rows = bySite
        .get(site)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) =>
          confirming === `mod:${m.id}`
            ? `<div class="confirm" data-mod="${esc(m.id)}"><div class="main"><span class="name">Delete “${esc(m.name)}”?</span><span class="sub">It stops running on ${sitesOf(m).length ? esc(siteList(sitesOf(m))) : "every site"}.</span></div>` +
              `<div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="delete">Delete</button></div></div>`
            : `<div class="row" data-mod="${esc(m.id)}"${m.id === currentMod ? ` aria-current="true" tabindex="-1"` : ""}><div class="main"><span class="name">${esc(m.name)}${site === OTHER_MODS ? sitesIcon(sitesOf(m)) : ""}</span>` +
              `<span class="sub${m.error ? " danger" : ""}" title="${esc([m.error ?? m.description, ...(m.warnings ?? []), m.id].filter(Boolean).join("\n"))}">${esc(m.error ?? m.description ?? m.id)}</span>` +
              `</div>` +
              (updates[m.id]?.version
                ? `<button type="button" class="btn" data-do="update"${updatingMod === m.id ? " disabled" : ""}>${updatingMod === m.id ? "Updating…" : `Update to ${esc(updates[m.id].version)}`}</button>`
                : "") +
              missingPermissions(m).map((o) => `<button type="button" class="btn" data-do="permit" data-permission="${o.permission}">${o.label}</button>`).join("") +
              (m.error ? "" : `<button type="button" class="switch lg" role="switch" aria-checked="${m.enabled}" aria-label="${esc(m.name)}" data-do="toggle"></button>`) +
              (m.vars?.length && !m.error
                ? `<button type="button" class="icon-btn lg" data-do="vars" aria-label="Settings for ${esc(m.name)}" aria-expanded="${editingVars === m.id}" title="Settings">${icon(editingVars === m.id ? "x" : "sliders-horizontal")}</button>`
                : "") +
              `<button type="button" class="icon-btn lg" data-do="reveal" aria-label="Show ${esc(m.name)} in its folder" title="Show in folder">${icon("folder-open")}</button>` +
              `<button type="button" class="icon-btn lg" data-do="ask-delete" aria-label="Delete ${esc(m.name)}" title="Delete">${icon("trash-2")}</button></div>` +
              (editingVars === m.id && m.vars?.length ? varsBox(m) : ""),
        )
        .join("");
      return `<div class="mod-group">${title}<div class="group-items">${rows}</div></div>`;
    })
    .join("");
  if (arrived) showCurrentMod();
}

/** "Check for updates", once any mod came from the web. */
function renderUpdatesLine(s) {
  const u = s.modUpdates;
  const box = $("mods-updates");
  box.hidden = !s.connected || !u || !Object.keys(u.mods).length;
  if (box.hidden) return;
  // A finished update: the version it offered is gone.
  if (updatingMod && !u.mods[updatingMod]?.version) updatingMod = null;
  const ago = (t) => {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };
  const errors = Object.entries(u.mods).filter(([, x]) => x.error).map(([id]) => s.mods?.find((m) => m.id === id)?.name ?? id);
  const html = u.checking
    ? `<span class="waiting">${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}Checking for updates…</span>`
    : `<button type="button" class="btn quiet" data-do="check-updates">Check for updates</button>` +
      (u.lastCheck ? `<span class="muted" title="${esc(new Date(u.lastCheck).toLocaleString())}">Checked ${ago(u.lastCheck)}</span>` : "") +
      (errors.length ? `<span class="error-text">Couldn’t check ${esc(siteList(errors))}</span>` : "");
  if (box.dataset.html !== html) box.innerHTML = box.dataset.html = html;
}
$("mods-updates").addEventListener("click", (e) => {
  if (e.target.closest("[data-do=check-updates]")) post({ type: "mods_check_updates" });
});

/** A UserCSS mod's @var settings, in an inset box under its row. */
function varsBox(m) {
  const fields = m.vars
    .map((v, i) => {
      const value = v.value ?? v.default;
      const id = `var-${i}`;
      const attrs = `id="${id}" data-var="${esc(v.name)}"`;
      let control;
      switch (v.type) {
        case "checkbox":
          control = `<button type="button" class="switch" role="switch" aria-checked="${value === "1"}" ${attrs} aria-label="${esc(v.label)}"></button>`;
          break;
        case "select":
          control = `<select class="field" ${attrs}>${v.options.map((o) => `<option value="${esc(o.value)}"${o.value === value ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
          break;
        case "range":
          control =
            `<span class="range"><input type="range" ${attrs} value="${esc(value)}"${v.min != null ? ` min="${v.min}"` : ""}${v.max != null ? ` max="${v.max}"` : ""}${v.step != null ? ` step="${v.step}"` : ""} />` +
            `<output for="${id}">${esc(value)}${esc(v.unit ?? "")}</output></span>`;
          break;
        case "number":
          control =
            `<span class="number"><input type="number" class="field" ${attrs} value="${esc(value)}"${v.min != null ? ` min="${v.min}"` : ""}${v.max != null ? ` max="${v.max}"` : ""}${v.step != null ? ` step="${v.step}"` : ""} />` +
            (v.unit ? `<span class="muted">${esc(v.unit)}</span>` : "") +
            `</span>`;
          break;
        case "color":
          // <input type=color> only takes #rrggbb; other colors are typed.
          control = /^#[0-9a-f]{6}$/i.test(value)
            ? `<span class="color"><input type="color" ${attrs} value="${esc(value)}" /><code>${esc(value)}</code></span>`
            : `<input class="field mono" ${attrs} value="${esc(value)}" spellcheck="false" />`;
          break;
        default:
          control = `<input class="field" ${attrs} value="${esc(value)}" spellcheck="false" />`;
      }
      return `<label class="var-label" for="${id}">${esc(v.label)}</label>${control}`;
    })
    .join("");
  // Always there: the box isn't rebuilt while you change values (see renderMods).
  return (
    `<div class="inset-box vars" data-mod="${esc(m.id)}"><div class="var-grid">${fields}</div>` +
    `<div class="var-actions"><button type="button" class="btn quiet" data-do="vars-reset">Reset to defaults</button></div>` +
    `</div>`
  );
}

let varTimer;
/** Send a changed @var value; typing and dragging are sent once they pause. */
function setVar(id, name, value, wait = 0) {
  clearTimeout(varTimer);
  varTimer = setTimeout(() => post({ type: "mod_set_vars", id, values: { [name]: value } }), wait);
}

$("mods").addEventListener("input", (e) => {
  const el = e.target.closest("[data-var]");
  const id = e.target.closest(".vars")?.dataset.mod;
  if (!el || !id) return;
  const v = state.mods.find((m) => m.id === id)?.vars?.find((x) => x.name === el.dataset.var);
  if (el.type === "range") el.nextElementSibling.textContent = el.value + (v?.unit ?? "");
  if (el.type === "color") el.nextElementSibling.textContent = el.value;
  if (el.type === "number" && el.value === "") return;
  setVar(id, el.dataset.var, el.value, el.tagName === "SELECT" ? 0 : 250);
});

/** Bring the linked mod into view and focus; it's let go on the next click or key. */
function showCurrentMod() {
  const row = $("mods").querySelector(".row[aria-current]");
  if (!row) return;
  row.scrollIntoView({ block: "center" });
  row.focus({ preventScroll: true });
  addEventListener("pointerdown", releaseCurrentMod, true);
  addEventListener("keydown", releaseCurrentMod, true);
}

function releaseCurrentMod() {
  removeEventListener("pointerdown", releaseCurrentMod, true);
  removeEventListener("keydown", releaseCurrentMod, true);
  currentMod = null;
  for (const r of $("mods").querySelectorAll(".row[aria-current]")) {
    r.removeAttribute("aria-current");
    r.removeAttribute("tabindex");
  }
  modsKey = "";
}

$("mods").addEventListener("click", (e) => {
  const what = e.target.closest("[data-do]")?.dataset.do;
  const id = e.target.closest("[data-mod]")?.dataset.mod;
  const sw = e.target.closest("[data-var][role=switch]");
  if (sw && id) {
    const on = sw.getAttribute("aria-checked") !== "true";
    sw.setAttribute("aria-checked", String(on));
    return setVar(id, sw.dataset.var, on ? "1" : "0");
  }
  if (!what || !id) return;
  if (what === "toggle") {
    const sw = e.target.closest("[data-do=toggle]");
    const enabled = sw.getAttribute("aria-checked") !== "true";
    sw.setAttribute("aria-checked", String(enabled));
    return post({ type: "mod_set_enabled", id, enabled });
  }
  if (what === "reveal") return post({ type: "mod_reveal", id });
  if (what === "update") {
    updatingMod = id;
    showModsStatus([]);
    post({ type: "mod_update", id });
    return rerender();
  }
  if (what === "vars") editingVars = editingVars === id ? null : id;
  else if (what === "vars-reset") {
    post({ type: "mod_set_vars", id, values: null });
    modsKey = ""; // show the defaults once they're back
    return;
  }

  if (what === "permit") {
    const permission = e.target.closest("[data-permission]").dataset.permission;
    if (DEMO) return console.log("request", permission);
    // Must be called right in the click.
    return chrome.permissions.request({ permissions: [permission] }).then(readPermissions, (err) => showModsStatus([err.message]));
  }
  if (what === "ask-delete") confirming = `mod:${id}`;
  else if (what === "confirm-cancel") confirming = null;
  else if (what === "delete") {
    confirming = null;
    post({ type: "mod_delete", id });
  }
  rerender();
});

// ---------- import and export ----------
// Mods are userscripts (.user.js) and UserCSS styles (.user.css), the files
// Tampermonkey, Violentmonkey and Stylus use, so they move both ways as is.

/** Save a mod's file (exporting it). */
let importSeq = 0;
const importing = new Map(); // request id -> { name, done(result) }

/** `url`: where it was installed from, which updates can come from. */
function importMod(fileName, content, done, url) {
  const requestId = `i${++importSeq}`;
  importing.set(requestId, { name: fileName, done });
  post({ type: "mod_import", requestId, fileName, content, ...(url ? { url } : {}) });
}

function imported(msg) {
  const req = importing.get(msg.requestId);
  importing.delete(msg.requestId);
  req?.done(msg);
}

function showModsStatus(lines) {
  $("mods-status").innerHTML = lines.map((l) => `<span class="error-text">${esc(l)}</span>`).join("");
}

$("import-btn").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  const errors = [];
  showModsStatus([]);
  for (const file of files) {
    importMod(file.name, await file.text(), (r) => {
      if (r.error) errors.push(`Couldn’t import ${file.name}: ${r.error}`);
      showModsStatus(errors);
    });
  }
});

// Opening a .user.js / .user.css URL brings you here (see interceptInstalls in
// background.js): options.html?install=<url>, the URL as it was, unencoded.
// Never inside a frame, where a site could trick you into installing.
const installUrl = window.top === window ? /[?&]install=(https?:\/\/.*)$/.exec(location.search)?.[1] : null;
$("install-close").addEventListener("click", () => $("install-dialog").close());

/** The header fields worth showing before installing (Agent Bridge does the real parsing). */
function previewOf(text) {
  const js = /==UserScript==([\s\S]*?)==\/UserScript==/.exec(text);
  const block = js ?? /==UserStyle==([\s\S]*?)==\/UserStyle==/.exec(text);
  if (!block) return null;
  const entries = [...block[1].matchAll(/^\s*(?:\/\/)?\s*@([\w:.-]+)(?:[ \t]+(.*?))?\s*$/gm)].map((m) => [m[1], m[2] ?? ""]);
  const get = (k) => entries.find((e) => e[0] === k)?.[1];
  const all = (k) => entries.filter((e) => e[0] === k).map((e) => e[1]);
  const sites = js
    ? [...all("match"), ...all("include")]
    : [...text.matchAll(/(?:domain|url-prefix|url|regexp)\(\s*["']?([^"')]*)/g)].map((m) => m[1]);
  return {
    name: get("name"),
    description: get("description"),
    version: get("version"),
    sites: [...new Set(sites)],
    grants: all("grant").flatMap((g) => g.split(/\s+/)).filter((g) => g && g !== "none"),
    connects: all("connect"),
  };
}

function renderInstall(html) {
  $("install-body").innerHTML = html;
}

async function offerInstall(url) {
  const fileName = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
  $("install-dialog").showModal();
  renderInstall(`<p class="muted">Loading ${esc(fileName)}…</p>`);
  let text;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch (e) {
    return renderInstall(`<span class="error-text">Couldn’t load ${esc(url)}: ${esc(e.message)}</span>`);
  }
  const p = previewOf(text);
  if (!p) return renderInstall(`<span class="error-text">${esc(fileName)} isn’t a userscript or a UserCSS style.</span>`);
  const list = (xs, n = 6) => esc(xs.slice(0, n).join(", ")) + (xs.length > n ? ` and ${xs.length - n} more` : "");
  const rows = [
    p.version && ["Version", esc(p.version)],
    ["Runs on", p.sites.length ? list(p.sites) : "Every site"],
    p.grants.length && ["Uses", list(p.grants, 10)],
    p.connects.length && ["Can reach", list(p.connects)],
    ["From", esc(new URL(url).host)],
  ].filter(Boolean);
  const show = (error = "") =>
    renderInstall(
      `<div><div class="name">${esc(p.name || fileName)}</div>${p.description ? `<p class="muted">${esc(p.description)}</p>` : ""}</div>` +
        `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>` +
        (error ? `<span class="error-text">${esc(error)}</span>` : "") +
        `<div class="actions"><button type="button" class="btn quiet" data-do="cancel">Cancel</button><button type="button" class="btn primary" data-do="install">Install</button></div>`,
    );
  show();
  $("install-body").onclick = (e) => {
    const what = e.target.closest("[data-do]")?.dataset.do;
    if (what === "cancel") $("install-dialog").close();
    if (what !== "install") return;
    if (!state?.connected) return show("Agent Bridge isn’t running.");
    e.target.disabled = true;
    importMod(fileName, text, (r) => {
      if (r.error) return show(r.error);
      $("install-dialog").close();
      history.replaceState(null, "", location.pathname);
      $("mods-section").scrollIntoView({ block: "start" });
    }, url);
  };
}
if (installUrl) offerInstall(installUrl);
