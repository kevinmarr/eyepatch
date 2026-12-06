// Settings: setup checklist, installed agents (authenticate, uninstall), the
// agent catalog and every mod. Talks to the service worker, which relays to
// Agent Bridge. ?demo shows canned states without Chrome (see demo-settings.js).

import { fillIcons, icon, mark } from "./icons.js";
import { esc } from "./markdown.js";
import { varGrid, wireVars } from "./mod-vars.js";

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
/** Opens `url` in a new tab right after this one, so it's easy to come back to Settings (closing it returns here). */
async function openTabBeside(url) {
  if (DEMO) return openTab(url);
  const me = await chrome.tabs.getCurrent().catch(() => null);
  return chrome.tabs.create({ url, ...(me ? { index: me.index + 1, openerTabId: me.id, windowId: me.windowId } : {}) });
}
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

// macOS: a signed .pkg from the release, opened from Chrome's downloads.
// Linux and Windows: install.sh / install.ps1 download a release and register
// it. Either way it's the exact version this extension talks to; after that,
// Eyepatch updates Agent Bridge itself.
const PLATFORM_INFO = DEMO
  ? { os: new URLSearchParams(location.search).get("os") ?? "mac", arch: "arm64" }
  : await chrome.runtime.getPlatformInfo();
const PLATFORM = PLATFORM_INFO.os;
const SCRIPTS = "https://raw.githubusercontent.com/kevinmarr/eyepatch/main";
const RELEASES = "https://github.com/kevinmarr/eyepatch/releases/download";
// x64 Chrome on Apple silicon gets the x64 build, which runs under Rosetta.
const installerUrl = (v) =>
  PLATFORM === "mac" ? `${RELEASES}/v${v}/eyepatch-agent-bridge-darwin-${PLATFORM_INFO.arch === "x86-64" ? "x64" : "arm64"}.pkg` : null;
// The Windows command starts PowerShell itself, so it works pasted into either
// Command Prompt or PowerShell. It has no `$` (PowerShell would expand it
// inside the double quotes), so the version goes to install.ps1 as an argument.
const installCommand = (v) =>
  ({
    linux: `curl -fsSL ${SCRIPTS}/install.sh | EYEPATCH_VERSION=${v} sh`,
    win: `powershell -c "& ([scriptblock]::Create((irm ${SCRIPTS}/install.ps1))) '${v}'"`,
  })[PLATFORM];
// Chrome reached the dev shim, but `cargo run -- dev` isn't running (see the README's Dev loop).
const START_COMMAND = "cd agent-bridge && cargo run -- dev";

const commandBox = (command) =>
  `<div class="command"><code>${esc(command)}</code><button type="button" class="icon-btn" data-copy="${esc(command)}" aria-label="Copy command" title="Copy">${icon("copy", { size: 15 })}</button></div>`;

/** How to install, update or start Agent Bridge, for the first setup step. */
function bridgeStep(s) {
  const pkg = installerUrl(s.bridgeWanted);
  const command = installCommand(s.bridgeWanted);
  const install = (label) =>
    pkg
      ? `<div><a class="btn primary" href="${esc(pkg)}">${label}</a></div>`
      : command
        ? commandBox(command)
        : `<span class="muted">Agent Bridge runs on macOS, Windows and Linux.</span>`;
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
      return { todo: "Update Agent Bridge", body: install("Update") };
    case "update_failed":
      return { todo: "Update Agent Bridge", body: `<span class="error-text">Couldn’t update to ${esc(s.bridgeWanted)}: ${esc(s.bridgeDetail)}</span>` + install("Update") };
  }
  // Anything else Chrome reported (e.g. it crashed on start) is worth showing.
  const problem = s.bridgeProblem && s.bridgeProblem !== "missing" ? `<span class="error-text">${esc(s.bridgeProblem)}</span>` : "";
  return { todo: "Install Eyepatch Agent Bridge", tip: BRIDGE_TIP, body: install("Install") + problem };
}

const BRIDGE_TIP = "Eyepatch Agent Bridge is the companion application needed to get the browser to talk to a local coding agent.";

/** An info icon that shows `text` on hover or focus. */
const infoIcon = (text) =>
  `<span class="info-icon" tabindex="0" role="img" aria-label="${esc(text)}">${icon("info", { size: 14 })}<span class="tip" aria-hidden="true">${esc(text)}</span></span>`;

// Pinned to the toolbar, or the step was dismissed. Chrome can't pin an
// extension for you, but says when you do.
let pinned = false;
let pinDismissed = false;
async function readPin() {
  if (DEMO) return;
  pinned = (await chrome.action.getUserSettings()).isOnToolbar;
  pinDismissed = Boolean((await chrome.storage.local.get("pinDismissed")).pinDismissed);
  if (state) rerender();
}
readPin();
if (!DEMO) chrome.action.onUserSettingsChanged?.addListener((s) => {
  pinned = s.isOnToolbar;
  if (state) rerender();
});

function renderSetup(s) {
  const hasAgent = Boolean(s.agents?.custom || s.agents?.list.some((a) => a.installedVersion));
  const steps = [
    { done: s.connected, name: "Agent Bridge running", ...bridgeStep(s) },
    { done: s.userScripts, name: "User scripts allowed", todo: "Allow user scripts" },
    { done: hasAgent, name: "Agent installed", todo: "Install an agent" },
    // Dismissed without pinning: done, but not listed as something that happened.
    { done: pinned || pinDismissed, name: pinned ? "Eyepatch pinned" : null, todo: `Pin Eyepatch <span class="optional">(Optional)</span>` },
  ];
  const done = steps.filter((x) => x.done).length;
  const complete = done === steps.length;
  $("setup").hidden = complete;
  $("setup-done").hidden = !complete;
  if (complete) {
    $("setup-done").innerHTML = steps.filter((x) => x.name).map((x) => `<li>${icon("circle-check", { size: 16 })}<span>${x.name}</span></li>`).join("");
    return;
  }
  $("setup-count").textContent = `${done} of ${steps.length}`;
  const bodies = [
    steps[0].body,
    `<div><button type="button" class="btn primary" data-action="user-scripts">Open extension settings</button></div>`,
    s.connected ? `<div><button type="button" class="btn primary" data-action="add-agent">Choose an agent</button></div>` : "",
    `<div class="pin-how">Click ${icon("puzzle", { size: 15, label: "the puzzle piece" })} in Chrome’s toolbar, then ${icon("pin", { size: 15, label: "the pin" })} next to Eyepatch</div>` +
      `<div><button type="button" class="btn" data-action="dismiss-pin">Dismiss</button></div>`,
  ];
  const html = steps
    .map((x, i) =>
      x.done
        ? `<li class="done"><span class="step-done">${icon("circle-check", { size: 18 })}</span><div class="main"><span class="name">${x.name ?? "Pinning skipped"}</span></div></li>`
        : `<li><span class="step">${i + 1}</span><div class="main"><span class="name">${x.todo}${x.tip ? infoIcon(x.tip) : ""}</span>${bodies[i]}</div></li>`,
    )
    .join("");
  if ($("steps").dataset.html !== html) $("steps").innerHTML = $("steps").dataset.html = html;
}

// ---------- first mod ----------

// The empty Mods section's examples: each opens its site with the side panel
// beside it and the request typed in, ready to send.
const EXAMPLES = [
  { icon: "eye-off", label: "Hide Shorts on YouTube", url: "https://www.youtube.com/", draft: "Hide Shorts everywhere on YouTube" },
  { icon: "eye-off", label: "Hide promoted posts on Reddit", url: "https://www.reddit.com/", draft: "Hide promoted posts and ads in feeds and comments" },
  // An article with most of what Wikipedia styles: infobox, images, tables, charts, a gallery, quotes, notes, references, navboxes.
  { icon: "sparkles", label: "Restyle Wikipedia to look modern and beautiful", url: "https://en.wikipedia.org/wiki/Coffee", draft: "Restyle Wikipedia to look modern and beautiful" },
];

// A page with part of it struck out.
const EMPTY_ART = `<svg class="art" width="176" height="124" viewBox="0 0 176 124" fill="none" aria-hidden="true">
  <rect x="1" y="1" width="174" height="122" rx="12" fill="var(--bg)" stroke="currentColor" stroke-opacity=".45"/>
  <path d="M1 22h174" stroke="currentColor" stroke-opacity=".45"/>
  <circle cx="14" cy="11.5" r="2.5" fill="currentColor" fill-opacity=".45"/><circle cx="23" cy="11.5" r="2.5" fill="currentColor" fill-opacity=".45"/><circle cx="32" cy="11.5" r="2.5" fill="currentColor" fill-opacity=".45"/>
  <rect x="18" y="36" width="64" height="7" rx="3.5" fill="currentColor" fill-opacity=".4"/>
  <rect x="18" y="52" width="140" height="5" rx="2.5" fill="currentColor" fill-opacity=".2"/>
  <rect x="18" y="63" width="128" height="5" rx="2.5" fill="currentColor" fill-opacity=".2"/>
  <rect x="18" y="74" width="134" height="5" rx="2.5" fill="currentColor" fill-opacity=".2"/>
  <rect x="18" y="92" width="140" height="18" rx="4" stroke="currentColor" stroke-dasharray="3.5 3"/>
  <path d="M80 95.5l16 11M96 95.5l-16 11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
</svg>`;

/**
 * Open a site in a new tab with the side panel open, `draft` typed in.
 * sidePanel.open needs the click's user gesture; Chrome carries it into
 * tabs.create's callback, so nothing else may be awaited first. If it's
 * refused, the site still opens.
 */
async function tryExample({ url, draft }) {
  if (DEMO) return openTab(url);
  const tab = await chrome.tabs.create({ url });
  chrome.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tab=${tab.id}&draft=${encodeURIComponent(draft)}`, enabled: true });
  chrome.sidePanel.open({ tabId: tab.id }).catch((e) => console.warn("[eyepatch] open panel:", e));
}

document.addEventListener("click", async (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "user-scripts") openTabBeside(`chrome://extensions/?id=${DEMO ? "" : chrome.runtime.id}`);
  if (action === "add-agent") openAddDialog();
  if (action === "dismiss-pin") {
    pinDismissed = true;
    if (!DEMO) chrome.storage.local.set({ pinDismissed: true });
    rerender();
  }
  const example = e.target.closest("[data-example]")?.dataset.example;
  if (example) tryExample(EXAMPLES[example]);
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
// A spinner only while Eyepatch is busy, never while it's waiting for you to do something.
const spinner = (text) => `<span class="working">${icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" })}${text}</span>`;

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

  const installed = installedAgents(s);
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
      openAuth(a.id);
    }
    // Rebuild only rows whose content changed, so an open ⋮ menu isn't lost.
    const key = JSON.stringify([a, agents.installing?.id === a.id && agents.installing, auth && { ...auth, signIn: Boolean(auth.signIn) }, menuFor === a.id, confirming === `agent:${a.id}`]);
    if (rowKeys.get(a.id) === key) continue;
    rowKeys.set(a.id, key);
    box.innerHTML = agentRow(a, auth, agents);
  }
}

/** Whatever the agent reports about the account, as it reports it. */
const accountLine = (auth) =>
  (auth?.accounts ?? [])
    .map((x) => [x.label, x.email && x.email !== x.label ? x.email : null, x.organization].filter(Boolean).join(" · "))
    .join(", ");

function agentRow(a, auth, agents) {
  if (confirming === `agent:${a.id}`) {
    const others = installedAgents(state).filter((x) => x.id !== a.id);
    const consequence = others.length ? `Tabs using ${esc(a.name)} switch to ${esc(others[0].name)}.` : `Tabs using ${esc(a.name)} can’t chat until you install another agent.`;
    return `<div class="confirm"><div class="main"><span class="name">Uninstall ${esc(a.name)}?</span><span class="sub">${consequence}</span></div>
      <div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="uninstall">Uninstall</button></div></div>`;
  }
  const account = accountLine(auth);
  const unauthenticated = auth?.state === "unauthenticated";
  const updating = agents.installing?.update && agents.installing.id === a.id;
  const failed = Boolean(auth?.error) && !auth?.signIn;
  const busy = (text) => `<span class="sub">${icon("loader-circle", { size: 13, stroke: 2.25, cls: "spin" })}${text}</span>`;

  let sub = "";
  if (auth?.signIn) sub = `<span class="sub">Authenticating</span>`;
  else if (auth?.restartPending) sub = busy("Restarting after the current reply…");
  else if (auth?.checking) sub = busy("Checking…");
  else if (failed) sub = `<span class="sub danger">Authentication failed: ${esc(auth.error)}</span>`;
  else if (unauthenticated) sub = `<span class="sub danger">Not authenticated</span>`;
  else if (updating) sub = busy("Updating…");
  else if (account) sub = `<span class="sub">${esc(account)}</span>`;

  let actions = "";
  // Authenticated somewhere else (e.g. in a terminal): ask the agent again.
  if (unauthenticated && !auth.checking && !auth.signIn) actions += `<button type="button" class="btn quiet" data-do="recheck">Check again</button>`;
  if (failed && auth.methods.length) actions += `<button type="button" class="btn primary" data-do="auth">Try again</button>`;
  else if (unauthenticated && auth.methods.length && !auth.signIn) actions += `<button type="button" class="btn primary" data-do="auth">Authenticate</button>`;
  const items = [];
  if (auth?.methods.length && !unauthenticated) items.push(`<button type="button" class="menu-item" role="menuitem" data-do="auth">Reauthenticate</button>`);
  if (!a.custom) items.push(`<button type="button" class="menu-item danger" role="menuitem" data-do="ask-uninstall" ${agents.installing?.id === a.id ? "disabled" : ""}>Uninstall</button>`);
  if (items.length) {
    actions +=
      `<div class="menu-anchor"><button type="button" class="icon-btn lg" data-do="menu" aria-label="More actions for ${esc(a.name)}" aria-haspopup="menu" aria-expanded="${menuFor === a.id}">${icon("ellipsis-vertical")}</button>` +
      (menuFor === a.id ? `<div class="menu row-menu" role="menu">${items.join("")}</div>` : "") +
      `</div>`;
  }
  return `<div class="row agent">${tile(a)}<div class="main"><span class="name">${esc(a.name)}</span>${sub}</div><div class="actions">${actions}</div></div>`;
}

$("agents").addEventListener("click", (e) => {
  const box = e.target.closest("[data-agent]");
  if (!box) return;
  const a = installedAgents(state).find((x) => x.id === box.dataset.agent);
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (!what) return;
  e.stopPropagation();
  if (what === "menu") menuFor = menuFor === a.id ? null : a.id;
  else if (what === "auth") {
    menuFor = null;
    return openAuth(a.id);
  } else if (what === "recheck") post({ type: "auth_recheck", agentId: a.id });
  else if (what === "ask-uninstall") {
    menuFor = null;
    confirming = `agent:${a.id}`;
  } else if (what === "confirm-cancel") confirming = null;
  else if (what === "uninstall") {
    confirming = null;
    post({ type: "agent_remove", id: a.id });
  }
  rerender();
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

/** Whether a sign-in command's output asks for a code to paste (URLs aside, which may say "code"). */
const asksForCode = (output) => /\b(code|paste)\b/i.test(output.replace(/https?:\/\/\S+/g, ""));

// ---------- installing ----------

const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const ofTotal = (ins) => (ins.received ? ` (${fmtSize(ins.received)}${ins.total ? ` of ${fmtSize(ins.total)}` : ""})` : "");

/** What an install is doing, and its progress bar. */
function installProgress(ins) {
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

// Under the list, for an install the Add an agent dialog was closed on.
function renderAddStatus(s) {
  const agents = s.agents;
  const parts = [];
  const ins = agents?.installing;
  if (s.connected && ins && !ins.update) {
    const { what, bar } = installProgress(ins);
    parts.push(
      `<div class="row agent">${tile(agents.list.find((a) => a.id === ins.id) ?? ins)}<div class="main"><span class="name">${esc(ins.name)}</span><span class="sub">${what}</span></div></div>` +
        `<div class="install-status">${bar}</div>`,
    );
  }
  if (s.connected && agents?.installError) {
    const a = agents.list.find((x) => x.id === agents.installError.id) ?? { id: agents.installError.id, name: agents.installError.id };
    parts.push(
      `<div class="row agent">${tile(a)}<div class="main"><span class="name">${esc(a.name)}</span><span class="sub danger">Couldn’t install: ${esc(agents.installError.message)}</span></div>` +
        `<div class="actions"><button type="button" class="btn primary" data-install="${esc(a.id)}">Try again</button></div></div>`,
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
});

// ---------- add an agent, install it, authenticate ----------
// One dialog: the agent list, then an agent's Install screen (progress
// included), then its Authenticate screen if it isn't authenticated.
// Reauthenticate and the side panel's link open the Authenticate screen.

// null: the list. { screen: "install" | "auth", id }, plus for "auth":
// started (a sign-in was asked for here), seen (it got going) and, after an
// install, since (when the agent was first asked whether it's authenticated).
let flow = null;
let flowKey = "";
const CHECK_TIMEOUT = 20000; // agents that never say whether they're authenticated

$("add-btn").addEventListener("click", openAddDialog);
$("add-close").addEventListener("click", () => $("add-dialog").close());
$("add-filter").addEventListener("input", renderAddDialog);
$("add-dialog").addEventListener("click", (e) => e.target === $("add-dialog") && $("add-dialog").close());
// Closing stops a sign-in in progress; an install carries on (under the list).
$("add-dialog").addEventListener("close", () => {
  if (flow?.screen === "auth" && state?.auths[flow.id]?.signIn) post({ type: "auth_cancel", agentId: flow.id });
  flow = null;
});

// ?demo=dialog&screen=<name>: open the dialog at that screen.
if (demo?.dialogFlow !== undefined && new URLSearchParams(location.search).get("demo") === "dialog") {
  document.body.classList.add("pointer");
  setTimeout(() => {
    openAddDialog();
    flow = demo.dialogFlow && { ...demo.dialogFlow };
    renderAddDialog();
    if (demo.dialogFocus) document.querySelector(`[data-add="${demo.dialogFocus}"]`).focus();
  }, 50);
}

function openAddDialog() {
  const ins = state?.agents?.installing;
  flow = ins && !ins.update ? { screen: "install", id: ins.id } : null;
  $("add-filter").value = "";
  $("add-dialog").showModal();
  renderAddDialog();
  if (!flow) $("add-filter").focus();
}

function openAuth(id) {
  const st = state.auths[id]?.state;
  flow = { screen: "auth", id, started: false, wasAuthenticated: st === "authenticated" || st === "not_required" };
  if (!$("add-dialog").open) $("add-dialog").showModal();
  renderAddDialog();
}

function startMethod(id, methodId) {
  flow.started = true;
  flow.seen = false;
  flow.startedAt = Date.now();
  post({ type: "auth_start", agentId: id, methodId });
}

function renderAddDialog() {
  if (!$("add-dialog").open || !state?.agents) return;
  if (flow) return renderFlow();
  flowKey = "";
  $("add-h").textContent = "Add an agent";
  $("add-pick").hidden = false;
  $("add-flow").hidden = true;
  const q = $("add-filter").value.trim().toLowerCase();
  // Agents that can't be installed on this computer aren't worth listing.
  const list = state.agents.list
    .filter((a) => !a.unavailable && (!q || a.name.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  const html =
    list
      .map((a) =>
        a.installedVersion
          ? `<button type="button" class="option" role="listitem" disabled>${tile(a)}<span class="main"><span class="name">${esc(a.name)}</span></span><span class="installed">${icon("check", { size: 14 })}Installed</span></button>`
          : `<div class="option" role="listitem">${tile(a)}<span class="main"><span class="name">${esc(a.name)}</span></span><button type="button" class="btn primary" data-add="${esc(a.id)}" aria-label="Install ${esc(a.name)}">Install</button></div>`,
      )
      .join("") || `<p class="muted" style="padding: 8px 14px">No agents match.</p>`;
  if ($("add-list").dataset.html !== html) $("add-list").innerHTML = $("add-list").dataset.html = html;
}
$("add-list").addEventListener("click", (e) => {
  const id = e.target.closest("[data-add]")?.dataset.add;
  if (!id) return;
  flow = { screen: "install", id };
  // A failed attempt's error goes once the new one starts; don't show it meanwhile.
  if (state.agents.installError?.id === id) state.agents.installError = null;
  post({ type: "agent_install", id });
  renderAddDialog();
});

/** The Install or Authenticate screen: { title, body, actions, back }, or null to close the dialog. */
function flowScreen() {
  const a = state.agents.list.find((x) => x.id === flow.id) ?? installedAgents(state).find((x) => x.id === flow.id);
  if (!a) return null;
  const auth = state.auths[a.id];
  const ins = state.agents.installing;

  if (flow.screen === "install") {
    const title = `Installing ${esc(a.name)}`;
    const failed = state.agents.installError?.id === a.id ? state.agents.installError : null;
    if (!a.installedVersion && !failed) {
      // Until Agent Bridge reports the install, it's starting.
      const { what, bar } = installProgress(ins?.id === a.id && !ins.update ? ins : { name: a.name, phase: "starting" });
      return { title, body: `<div class="install-progress"><span class="muted">${what}</span>${bar}</div>` };
    }
    if (failed) {
      return {
        title,
        body: `<span class="error-text">Couldn’t install: ${esc(failed.message)}</span>`,
        actions: `<button type="button" class="btn primary" data-flow="install">Try again</button>`,
      };
    }
    // Installed: authenticate next, if it needs it.
    flow = { screen: "auth", id: a.id, started: false, since: Date.now() };
    setTimeout(rerender, CHECK_TIMEOUT);
    return flowScreen();
  }

  const title = `Authenticate ${esc(a.name)}`;
  if (auth?.signIn || auth?.restartPending) flow.seen = true;
  const done = !auth?.signIn && !auth?.error && !auth?.restartPending && !auth?.checking;
  // Just installed: wait for the agent to say whether it's authenticated.
  if (flow.since && !flow.started) {
    const unknown = !auth || auth.state === "unknown";
    if (unknown && Date.now() - flow.since < CHECK_TIMEOUT) return { title: `Installing ${esc(a.name)}`, body: spinner("Checking authentication…") };
    if (auth?.state !== "unauthenticated" || !auth.methods.length) return null;
  }
  if (!auth) return null;
  if (flow.seen && done && auth.state !== "unauthenticated" && auth.state !== "unknown") {
    // Reauthenticating finished at once: the agent just accepted the credentials
    // it already had. Say so, rather than flash the dialog and close it.
    if (flow.wasAuthenticated && Date.now() - flow.startedAt < 3000) flow.already = true;
    if (!flow.already) return null;
    const account = accountLine(auth);
    return {
      title,
      body: `<p>${esc(a.name)} is already authenticated${account ? ` as ${esc(account)}` : ""}.</p>`,
      actions: `<button type="button" class="btn primary" data-flow="close">Done</button>`,
    };
  }
  if (auth.signIn) {
    const back = auth.methods.length > 1;
    // Terminal methods run the agent's login command, which opens the browser
    // too; its output stays hidden, but a code it asks for can be pasted.
    const terminal = auth.methods.find((m) => m.id === auth.signIn.methodId)?.kind === "terminal";
    return {
      title,
      back: auth.methods.length > 1,
      body:
        `<div class="browser">${icon("square-arrow-out-up-right", { size: 15 })}<span>Finish authenticating in your browser</span></div>` +
        (terminal && asksForCode(auth.signIn.output)
          ? `<form class="code-form"><input class="field" name="text" autocomplete="off" placeholder="Paste the code" aria-label="Paste the code" />` +
            `<button type="submit" class="send" aria-label="Submit code">${icon("arrow-up", { stroke: 2.25 })}</button></form>`
          : ""),
    };
  }
  if (auth.restartPending) return { title, body: spinner("Restarting after the current reply…") };
  if (flow.seen && (auth.checking || auth.state === "unknown")) return { title, body: spinner("Checking authentication…") };
  // An error from before this dialog opened is on the row; starting again clears it.
  if (auth.error && flow.started) {
    return {
      title,
      body: `<span class="error-text">Authentication failed: ${esc(auth.error)}</span>`,
      actions: `<button type="button" class="btn primary" data-flow="retry">Try again</button>`,
    };
  }
  // Only one way to authenticate: start it.
  if (auth.methods.length === 1 && !flow.started) startMethod(a.id, auth.methods[0].id);
  if (flow.started) return { title, body: spinner("Starting…") };
  return {
    title,
    list: true,
    body: auth.methods
      .map(
        (m) =>
          `<button type="button" class="option" data-method="${esc(m.id)}"><span class="main"><span class="name">${esc(m.name)}</span>${m.description ? `<span class="sub">${esc(m.description)}</span>` : ""}</span>${icon("chevron-right", { size: 15 })}</button>`,
      )
      .join(""),
  };
}

function renderFlow() {
  const screen = flowScreen();
  if (!screen) return $("add-dialog").close();
  const a = state.agents.list.find((x) => x.id === flow.id) ?? installedAgents(state).find((x) => x.id === flow.id);
  $("add-pick").hidden = true;
  $("add-flow").hidden = false;
  const actions = (screen.back ? `<button type="button" class="btn quiet" data-flow="back">Back</button>` : "") + (screen.actions ?? "");
  const html = (screen.body ? `<div class="flow-body${screen.list ? " list" : ""}">${screen.body}</div>` : "") + (actions ? `<div class="flow-actions">${actions}</div>` : "");
  const key = screen.title + html;
  if (flowKey !== key) {
    flowKey = key;
    $("add-h").innerHTML = `<span>${screen.title}</span>`;
    $("add-flow").innerHTML = html;
    $("add-flow").querySelector(".code-form input, .flow-actions .btn.primary")?.focus();
  }
}

$("add-flow").addEventListener("click", (e) => {
  const method = e.target.closest("[data-method]")?.dataset.method;
  if (method) startMethod(flow.id, method);
  const what = e.target.closest("[data-flow]")?.dataset.flow;
  if (what === "install") {
    state.agents.installError = null;
    post({ type: "agent_install", id: flow.id });
  }
  if (what === "close") return $("add-dialog").close();
  if (what === "back") {
    if (flow.screen === "auth" && state.auths[flow.id]?.signIn) {
      // Back from a method to the list of methods.
      post({ type: "auth_cancel", agentId: flow.id });
      flow.started = flow.seen = false;
    } else flow = null;
  }
  if (what === "retry") {
    const methods = state.auths[flow.id].methods;
    if (methods.length === 1) startMethod(flow.id, methods[0].id);
    else flow.started = flow.seen = false;
  }
  rerender();
});
$("add-flow").addEventListener("submit", (e) => {
  if (!e.target.matches(".code-form")) return;
  e.preventDefault();
  const input = e.target.elements.text;
  if (!input.value.trim()) return;
  post({ type: "auth_input", agentId: flow.id, text: input.value.trim() });
  input.value = "";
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
  $("mods-empty").hidden = Boolean(mods.length);
  // No mods yet: examples to start from, once there's an agent to make them.
  const examples = installedAgents(s).length > 0;
  if (!mods.length && $("mods-empty").dataset.examples !== String(examples)) {
    $("mods-empty").dataset.examples = String(examples);
    $("mods-empty").innerHTML =
      `${EMPTY_ART}<h3>No mods yet</h3>` +
      (examples
        ? `<p>Start with one of these</p><div class="chips" role="list">` +
          EXAMPLES.map((x, i) => `<button type="button" class="chip" role="listitem" data-example="${i}">${icon(x.icon, { size: 15 })}<span>${esc(x.label)}</span></button>`).join("") +
          `</div>`
        : "");
  }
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
  // Always there: the box isn't rebuilt while you change values (see renderMods).
  return (
    `<div class="inset-box vars" data-mod="${esc(m.id)}">${varGrid(m)}` +
    `<div class="var-actions"><button type="button" class="btn quiet" data-do="vars-reset">Reset to defaults</button></div>` +
    `</div>`
  );
}

wireVars($("mods"), {
  getVar: (id, name) => state.mods.find((m) => m.id === id)?.vars?.find((x) => x.name === name),
  send: (id, name, value) => post({ type: "mod_set_vars", id, values: { [name]: value } }),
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
