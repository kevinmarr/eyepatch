// Settings: setup checklist, every supported agent (install, authenticate,
// uninstall) and every mod. Talks to the service worker, which relays to
// Agent Bridge. ?demo shows canned states without Chrome (see demo-settings.js).

import { fillIcons, icon, mark } from "./icons.js";
import { esc } from "./markdown.js";
import {
  AgentFlow, addCustomAgentButton, DEMO, EXAMPLES, accountLine, bridgeStep, copyFrom, ExistingFlow, installName, installProgress, installedAgents,
  isUsable, openExtensionSettings, openWithPanel, tile,
} from "./setup-ui.js";
const demo = DEMO ? await import("./demo-settings.js") : null;

fillIcons();
document.getElementById("mark").outerHTML = mark({ size: 36 });
// Focus rings are for keyboard use; Chrome also shows them after some clicks.
addEventListener("pointerdown", () => document.body.classList.add("pointer"), true);
addEventListener("keydown", (e) => e.key === "Tab" && document.body.classList.remove("pointer"), true);

const $ = (id) => document.getElementById(id);

let state = null;
let port;
let menuFor = null; // whose ⋮ menu is open: an agent id, or "mod:" and a mod id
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
    else if (msg.type === "mods_folder_done") folderEvent(msg);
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
const rerender = () => render(state);

function render(s) {
  state = s;
  renderSetup(s);
  followFlow();
  renderAgents(s);
  renderAgentsStatus(s);
  renderExisting(s);
  renderMods(s);
  renderModsFolder(s);
}

// ---------- setup ----------

// Finished setup once (on the welcome page or here). Until then, Settings
// sends you back to the welcome page; after, anything that breaks is an alert.
// ?demo=…&first shows the page before onboarding.
let onboarded = DEMO && !new URLSearchParams(location.search).has("first");
// Not awaited at the top level: the port's first state could then arrive
// mid-module and render before the rest of this file's variables exist.
let onboardedKnown = DEMO;
if (!DEMO) {
  chrome.storage.local.get("onboarded").then(({ onboarded: stored = false }) => {
    onboarded ||= stored;
    onboardedKnown = true;
    if (state) rerender(); // the port may have answered first
  });
}

const alertBox = (text, action = "") =>
  `<div class="alert" role="alert">${icon("circle-alert")}<div class="body"><span>${text}</span>${action}</div></div>`;

/** What's broken after setup, each with its fix. An agent isn't one: Agents is right below. */
function setupAlerts(s) {
  const alerts = [];
  if (!s.connected) {
    const text =
      {
        missing: "Eyepatch Agent Bridge isn’t installed.",
        dev_down: "Eyepatch Agent Bridge isn’t running.",
        updating: "Updating Eyepatch Agent Bridge…",
        updating_extension: "Updating Eyepatch…",
        too_old: "Eyepatch Agent Bridge needs updating.",
        update_failed: "Eyepatch Agent Bridge needs updating.",
        extension_outdated: "Eyepatch needs updating.",
      }[s.bridgeProblem ?? "missing"] ?? "Can’t reach Eyepatch Agent Bridge.";
    const { body } = bridgeStep(s);
    // The spinner already says "Updating…".
    alerts.push(alertBox(text, /^(updating|updating_extension)$/.test(s.bridgeProblem) ? "" : body));
  }
  if (!s.userScripts) {
    alerts.push(alertBox("User scripts are off, so mods aren’t running.", `<button type="button" class="btn outline" data-action="user-scripts">Open extension settings ${icon("square-arrow-out-up-right", { size: 15 })}</button>`));
  }
  return alerts;
}

function renderSetup(s) {
  if (!onboardedKnown) return; // #setup and #alerts start hidden
  const hasAgent = Boolean(s.agents?.custom || s.agents?.list.some(isUsable));
  if (!onboarded && s.connected && s.userScripts && hasAgent && !DEMO) {
    onboarded = true;
    chrome.storage.local.set({ onboarded: true });
  }
  $("setup").hidden = onboarded;
  const alerts = onboarded ? setupAlerts(s) : [];
  $("alerts").hidden = !alerts.length;
  if ($("alerts").dataset.html !== alerts.join("")) $("alerts").innerHTML = $("alerts").dataset.html = alerts.join("");
}

// ---------- first mod ----------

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

document.addEventListener("click", async (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "user-scripts") openExtensionSettings();
  const example = e.target.closest("[data-example]")?.dataset.example;
  if (example) openWithPanel(EXAMPLES[example]);
  const copy = e.target.closest("[data-copy]");
  if (copy) copyFrom(copy);
});

// ---------- agents ----------
// Every agent Agent Bridge supports, in its order: installed ones with their
// account and ⋮ menu, the rest with Install. Installing happens in the row;
// authenticating (after an install, Authenticate, Reauthenticate or the side
// panel's link) in a dialog.

const agentFlow = new AgentFlow({ post, getState: () => state, rerender });
let flowScreen = null; // agentFlow's current screen
let flowKey = "";

const rowKeys = new Map(); // agent id -> what its row was last built from

const isInstalled = (a) => Boolean(a.installedVersion || a.custom);

/** The agents listed: a custom agent alone, or every supported one in Agent Bridge's order (rows stay put). */
const listedAgents = (s) => (s.agents.custom ? installedAgents(s) : s.agents.list);

function renderAgents(s) {
  const el = $("agents");
  const agents = s.agents;
  $("agents-section").hidden = !s.connected || !agents;
  if ($("agents-section").hidden) return;
  const listed = listedAgents(s);
  const ids = listed.map((a) => a.id);
  if ([...el.children].map((d) => d.dataset.agent).join() !== ids.join()) {
    el.innerHTML = ids.map((id) => `<div class="agent" data-agent="${esc(id)}"></div>`).join("");
    rowKeys.clear();
  }
  const flowId = flowScreen?.step === "install" ? agentFlow.flow.id : null;
  for (const a of listed) {
    const box = el.querySelector(`[data-agent="${CSS.escape(a.id)}"]`);
    const auth = s.auths[a.id];
    if (signinFromLink === a.id && auth) {
      signinFromLink = null;
      openAuth(a.id);
    }
    // Rebuild only rows whose content changed, so an open ⋮ menu isn't lost.
    const key = JSON.stringify([
      a, agents.installing?.id === a.id && agents.installing, agents.installError?.id === a.id && agents.installError,
      auth && { ...auth, signIn: auth.signIn && (auth.signIn.signingOut ? "out" : true) },
      menuFor === a.id, confirming === `agent:${a.id}`, flowId === a.id,
    ]);
    if (rowKeys.get(a.id) === key) continue;
    rowKeys.set(a.id, key);
    box.innerHTML = isInstalled(a) ? agentRow(a, auth, agents, flowId === a.id) : availableRow(a, agents, flowId === a.id);
  }
}

const busy = (text) => `<span class="sub">${icon("loader-circle", { size: 13, stroke: 2.25, cls: "spin" })}${text}</span>`;

/** An agent that isn't installed: Install, its progress, or why it failed. */
function availableRow(a, agents, starting) {
  const ins = agents.installing?.id === a.id ? agents.installing : null;
  const failed = agents.installError?.id === a.id ? agents.installError : null;
  let sub = "";
  let actions = "";
  let below = "";
  if (a.unavailable) sub = `<span class="sub">${esc(a.unavailable)}</span>`;
  else if (ins || starting) {
    // Until Agent Bridge reports the install, it's starting.
    const { what, bar } = installProgress(ins ?? { name: installName(a), phase: "starting" });
    sub = `<span class="sub">${what}</span>`;
    below = `<div class="install-status">${bar}</div>`;
  } else if (failed) {
    sub = `<span class="sub danger">Couldn’t install: ${esc(failed.message)}</span>`;
    actions = `<button type="button" class="btn primary" data-do="install">Try again</button>`;
  } else {
    // A free tier, for people without an AI subscription.
    const line = [a.via && `via ${esc(a.via)}`, a.free && "Works with free tier"].filter(Boolean).join(" · ");
    if (line) sub = `<span class="sub">${line}</span>`;
    actions = `<button type="button" class="btn outline" data-do="install" aria-label="Install ${esc(a.name)}${a.via ? `, via ${esc(a.via)}` : ""}">Install</button>`;
  }
  return (
    `<div class="row agent${a.unavailable ? " off" : ""}">${tile(a, "tile outline")}<div class="main"><span class="name">${esc(a.name)}</span>${sub}</div>` +
    `<div class="actions">${actions}</div></div>${below}`
  );
}

function agentRow(a, auth, agents, checkingAfterInstall) {
  if (confirming === `agent:${a.id}` && a.command) {
    return `<div class="confirm"><div class="main"><span class="name">Remove ${esc(a.name)}?</span><span class="sub">It’s taken out of agents.json. ${esc(a.name)} itself stays on your computer.</span></div>
      <div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="remove">Remove</button></div></div>`;
  }
  if (confirming === `agent:${a.id}`) {
    const others = installedAgents(state).filter((x) => x.id !== a.id);
    const consequence = others.length ? `Tabs using ${esc(a.name)} switch to ${esc(others[0].name)}.` : `Tabs using ${esc(a.name)} can’t chat until you install another agent.`;
    return `<div class="confirm"><div class="main"><span class="name">Uninstall ${esc(a.name)}?</span><span class="sub">${consequence}</span></div>
      <div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="uninstall">Uninstall</button></div></div>`;
  }
  const account = accountLine(auth);
  const unauthenticated = auth?.state === "unauthenticated";
  const updating = agents.installing?.update && agents.installing.id === a.id;
  const updateFailed = agents.installError?.id === a.id ? agents.installError : null;
  const failed = Boolean(auth?.error) && !auth?.signIn;

  let sub = "";
  // An agent from agents.json: Agent Bridge starts it to check it's an ACP agent.
  if (a.check === "checking") sub = busy("Checking…");
  else if (a.check === "failed") sub = `<span class="sub danger">Couldn’t start: ${esc(a.checkError)}</span>`;
  else if (auth?.signIn) sub = `<span class="sub">${auth.signIn.signingOut ? "Signing out" : "Authenticating"}</span>`;
  else if (checkingAfterInstall) sub = busy("Checking authentication…");
  else if (auth?.restartPending) sub = busy("Restarting after the current reply…");
  else if (auth?.checking) sub = busy("Checking…");
  else if (failed) sub = `<span class="sub danger">Authentication failed: ${esc(auth.error)}</span>`;
  // No way to sign in here (a custom agent whose only way is in a terminal): say where.
  else if (unauthenticated && !auth.methods.length) sub = `<span class="sub danger">Not authenticated. Sign in from a terminal, then check again.</span>`;
  else if (unauthenticated) sub = `<span class="sub danger">Not authenticated</span>`;
  else if (updating) sub = busy("Updating…");
  else if (updateFailed) sub = `<span class="sub danger">Couldn’t update: ${esc(updateFailed.message)}</span>`;
  else if (account) sub = `<span class="sub">${esc(account)}</span>`;
  // Some agents (Gemini, Grok) don't say which account they're signed in to.
  // From agents.json: the command it runs says more than "Authenticated".
  else if (a.command) sub = `<span class="sub mono">${esc(a.command)}</span>`;
  else if (auth?.state === "authenticated") sub = `<span class="sub">Authenticated</span>`;

  let actions = "";
  if (!checkingAfterInstall) {
    // Authenticated somewhere else (e.g. in a terminal): ask the agent again.
    if (unauthenticated && !auth.checking && !auth.signIn) actions += `<button type="button" class="btn quiet" data-do="recheck">Check again</button>`;
    if (failed && auth.methods.length) actions += `<button type="button" class="btn primary" data-do="auth">Try again</button>`;
    else if (unauthenticated && auth.methods.length && !auth.signIn) actions += `<button type="button" class="btn primary" data-do="auth">Authenticate</button>`;
    else if (updateFailed && !updating) actions += `<button type="button" class="btn" data-do="install">Try again</button>`;
  }
  const items = [];
  // The CLI behind it and its version ("Grok Build v1.0.117"), named so it isn't
  // mistaken for Eyepatch's. Agent Bridge reads it from the install (null until then).
  if (a.cliVersion) items.push(`<p class="menu-label">${esc(a.via ?? a.name)} v${esc(a.cliVersion)}</p>`);
  // From agents.json: the command it runs, and the file to change it in.
  if (a.command) items.push(`<p class="menu-label mono">${esc(a.command)}</p>`);
  if (auth?.methods.length && !unauthenticated) items.push(`<button type="button" class="menu-item" role="menuitem" data-do="auth">Reauthenticate</button>`);
  if (a.command) items.push(`<button type="button" class="menu-item" role="menuitem" data-do="edit-file">Edit in agents.json</button>`);
  if (a.command) items.push(`<button type="button" class="menu-item danger" role="menuitem" data-do="ask-uninstall">Remove</button>`);
  if (!a.custom) items.push(`<button type="button" class="menu-item danger" role="menuitem" data-do="ask-uninstall" ${agents.installing?.id === a.id ? "disabled" : ""}>Uninstall</button>`);
  // Nothing to do here: say it's installed, beside its menu.
  if (!actions && !a.custom) actions += `<span class="pill installed">${icon("check", { size: 13, stroke: 2.25 })}Installed</span>`;
  if (items.some((x) => x.startsWith("<button"))) {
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
  const a = listedAgents(state).find((x) => x.id === box.dataset.agent);
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (!what || !a) return;
  e.stopPropagation();
  if (what === "menu") menuFor = menuFor === a.id ? null : a.id;
  else if (what === "install") agentFlow.install(a.id, { fromList: false });
  else if (what === "auth") {
    menuFor = null;
    return openAuth(a.id);
  } else if (what === "recheck") post({ type: "auth_recheck", agentId: a.id });
  else if (what === "edit-file") {
    menuFor = null;
    post({ type: "agents_file_open" });
  }
  else if (what === "remove") {
    confirming = null;
    post({ type: "agent_remove", id: a.id });
  }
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

// Under the list: the agent list couldn't be fetched; agents.json couldn't be
// read; and a row to add a custom agent, which opens its dialog.
function renderAgentsStatus(s) {
  const error = s.connected && s.agents?.registryError;
  const fileError = s.connected && s.agents?.customFile?.error;
  let html = error
    ? `<div class="install-status"><span class="error-text">${esc(error)}</span><div><button type="button" class="btn" data-do="refresh">Try again</button></div></div>`
    : "";
  if (fileError && !existing.active) {
    html +=
      `<div class="row agent"><span class="tile outline">${icon("file-code", { size: 18 })}</span><div class="main"><span class="name">agents.json</span><span class="sub danger">${esc(fileError)}</span></div>` +
      `<div class="actions"><button type="button" class="btn" data-do="agents-file">Open</button></div></div>`;
  }
  if (s.connected && s.agents && !s.agents.custom) {
    html += addCustomAgentButton("row agent add-agent", `<span class="tile outline">${icon("plus", { size: 18 })}</span><span class="main"><span class="name">Add a custom agent</span></span>`);
  }
  if ($("agents-status").dataset.html !== html) $("agents-status").innerHTML = $("agents-status").dataset.html = html;
}
$("agents-status").addEventListener("click", (e) => {
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (what === "refresh") post({ type: "agents_refresh" });
  if (what === "agents-file") post({ type: "agents_file_open" });
  if (what === "existing") {
    existing.open(state);
    rerender();
  }
});

// ---------- add a custom agent ----------
// The welcome page's two steps, in a dialog: copy the prompt, then Finish once
// the agent it adds to agents.json has started.

const existing = new ExistingFlow();
let existingKey = "";
function renderExisting(s) {
  const dialog = $("existing-dialog");
  if (!existing.active) {
    if (dialog.open) dialog.close();
    return;
  }
  if (!dialog.open) dialog.showModal();
  const screen = existing.screen(s);
  const finish =
    screen.step === "found"
      ? `<div class="flow-actions"><button type="button" class="btn quiet" data-do="back">Back</button><button type="button" class="btn primary" data-do="finish"${screen.ready ? "" : " disabled"}>Finish</button></div>`
      : "";
  const key = screen.title + screen.html + finish;
  if (existingKey === key) return;
  existingKey = key;
  $("existing-h").innerHTML = `<span>${screen.title}</span>`;
  $("existing-body").innerHTML = screen.html + finish;
}
$("existing-close").addEventListener("click", () => $("existing-dialog").close());
$("existing-dialog").addEventListener("click", (e) => e.target === $("existing-dialog") && $("existing-dialog").close());
$("existing-dialog").addEventListener("close", () => {
  existing.close();
  existingKey = "";
  rerender();
});
$("existing-body").addEventListener("click", (e) => {
  const copy = e.target.closest("[data-copy]");
  if (copy) copyFrom(copy);
  // The demo stands in for your agent, which adds itself to agents.json.
  if (copy && DEMO) post({ type: "demo_existing" });
  if (e.target.closest("[data-do=finish]")) $("existing-dialog").close();
  if (e.target.closest("[data-do=back]")) {
    existing.back(state);
    rerender();
  }
});

// ---------- authenticate ----------
// After an install started here (once the agent says it isn't authenticated),
// Authenticate, Reauthenticate and the side panel's link open the dialog's
// "Authenticate <agent>" screen. Until then the install shows in its row.

$("auth-close").addEventListener("click", () => $("auth-dialog").close());
$("auth-dialog").addEventListener("click", (e) => e.target === $("auth-dialog") && $("auth-dialog").close());
// Closing stops a sign-in in progress.
$("auth-dialog").addEventListener("close", () => {
  agentFlow.cancel();
  flowScreen = null;
  rerender();
});

// ?demo=dialog&screen=<name>: start the flow at that screen.
if (demo?.dialogFlow) {
  document.body.classList.add("pointer");
  agentFlow.flow = { ...demo.dialogFlow };
}

function openAuth(id) {
  agentFlow.openAuth(id);
  rerender();
}

/** Where agentFlow is: in a row (installing), in the dialog, or done. */
function followFlow() {
  flowScreen = agentFlow.flow && state.agents ? agentFlow.screen() : null;
  // A failed install shows in its row, with Try again.
  if (flowScreen?.failed) flowScreen = agentFlow.flow = null;
  if (!flowScreen || flowScreen.step === "install") {
    agentFlow.flow = flowScreen ? agentFlow.flow : null;
    flowKey = "";
    if ($("auth-dialog").open) $("auth-dialog").close();
    return;
  }
  if (!$("auth-dialog").open) $("auth-dialog").showModal();
  const html = AgentFlow.html(flowScreen);
  const key = flowScreen.title + html;
  if (flowKey !== key) {
    flowKey = key;
    $("auth-h").innerHTML = `<span>${flowScreen.title}</span>`;
    $("auth-flow").innerHTML = html;
    ($("auth-flow").querySelector(".code-form input, .flow-actions .btn.primary") ?? $("auth-flow").querySelector(".flow-actions .btn"))?.focus();
  }
}

$("auth-flow").addEventListener("click", (e) => {
  if (agentFlow.click(e) === "close") return $("auth-dialog").close();
  rerender();
});
$("auth-flow").addEventListener("submit", (e) => agentFlow.submit(e));

// ---------- mods ----------

const OTHER_MODS = "Other mods";

/** The sites a mod runs on (empty: every site), as Agent Bridge worked them out. */
const sitesOf = (mod) => mod.sites ?? [];

/** The group a mod is listed under: its one site, or "Other mods" for every site or several. */
function groupOf(mod) {
  const sites = sitesOf(mod);
  return sites.length === 1 ? sites[0] : OTHER_MODS;
}

// More mods than this: a filter field by the "Mods" heading.
const FILTER_FROM = 6;
let modsQuery = "";
const matches = (m, q) => [m.name, m.description, ...sitesOf(m)].some((x) => x?.toLowerCase().includes(q));

/** For a mod in "Other mods": an icon that shows where it runs on hover or focus. */
function sitesIcon(sites) {
  const label = sites.length ? `Runs on ${sites.join(", ")}` : "Runs on every site";
  const list = sites.length ? sites.map((h) => `<span>${esc(h)}</span>`).join("") : `<span>Every site</span>`;
  return (
    `<span class="sites-icon" tabindex="0" role="img" aria-label="${esc(label)}">${icon("globe", { size: 14 })}` +
    `<span class="tip" aria-hidden="true"><span class="tip-label">Runs on</span>${list}</span></span>`
  );
}

// A site's favicon, from Chrome's own cache of the sites you've visited (no
// network). First from a page its mods ran on (the background remembers one
// per mod: a site like wikipedia.org is visited as en.wikipedia.org), then the
// site itself. Chrome answers a page it has no icon for with its default icon,
// which we tell apart and replace with our globe.
const favicons = new Map(); // site -> object URL, or null for none (yet)
const faviconBytes = (pageUrl) =>
  fetch(chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`)).then((r) => (r.ok ? r.arrayBuffer() : null));
const sameBytes = (a, b) => a.byteLength === b.byteLength && new Uint8Array(a).every((x, i) => x === new Uint8Array(b)[i]);
let defaultFavicon = null;
let modPages = {}; // mod id -> origin it last ran on
if (!DEMO) {
  const pagesChanged = (pages) => {
    modPages = pages ?? {};
    // Try again for sites that had no icon.
    for (const [site, src] of favicons) if (!src) favicons.delete(site);
    if (state) rerender();
  };
  chrome.storage.local.get("modPages").then(({ modPages: p }) => pagesChanged(p));
  chrome.storage.onChanged.addListener((c, area) => area === "local" && c.modPages && pagesChanged(c.modPages.newValue));
}

async function loadFavicon(site, mods) {
  favicons.set(site, null);
  if (DEMO) return;
  try {
    defaultFavicon ??= faviconBytes("https://eyepatch.invalid/");
    const none = await defaultFavicon;
    const ran = mods.map((m) => modPages[m.id]).filter(Boolean).map((o) => `${o}/`);
    for (const url of new Set([...ran, `https://${site}/`, `https://www.${site}/`])) {
      const bytes = await faviconBytes(url);
      if (!bytes || (none && sameBytes(bytes, none))) continue;
      favicons.set(site, URL.createObjectURL(new Blob([bytes], { type: "image/png" })));
      return rerender();
    }
  } catch {} // no icon: the globe stays
}

function favicon(site, mods) {
  if (!favicons.has(site)) loadFavicon(site, mods);
  const src = favicons.get(site);
  return src ? `<img class="favicon" src="${src}" alt="" width="16" height="16">` : icon("globe", { size: 16 });
}

/** "google.com, bing.com and 14 more". */
const siteList = (sites, n = 2) => sites.slice(0, n).join(", ") + (sites.length > n ? ` and ${sites.length - n} more` : "");

let modsKey = "";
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

/** Each mod's switch and faded look, from its state, without rebuilding the list. */
function syncSwitches(mods) {
  for (const m of mods) {
    const row = $("mods").querySelector(`.row[data-mod="${CSS.escape(m.id)}"]`);
    if (!row || m.error) continue;
    row.classList.toggle("off", !m.enabled);
    row.querySelector("[data-do=toggle]")?.setAttribute("aria-checked", String(m.enabled));
  }
}

/** A mod's own actions (update, permissions), under its description so it keeps the row's width. */
function modButtons(m, update) {
  const buttons =
    (update?.version
      ? `<button type="button" class="btn" data-do="update"${updatingMod === m.id ? " disabled" : ""}>${updatingMod === m.id ? "Updating…" : `Update to ${esc(update.version)}`}</button>`
      : "") +
    missingPermissions(m).map((o) => `<button type="button" class="btn" data-do="permit" data-permission="${o.permission}">${o.label}</button>`).join("");
  return buttons && `<span class="mod-actions">${buttons}</span>`;
}

function renderMods(s) {
  const mods = s.mods ?? [];
  $("mods-section").hidden = !s.connected && !mods.length;
  // A chosen folder that's missing has no mods to list, not "No mods yet".
  const missing = Boolean(s.modsFolder?.missing);
  $("mods").hidden = missing;
  $("mods-empty").hidden = missing || Boolean(mods.length);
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
  // A mod's @var values are set in the side panel, not here; on/off is
  // synced in place (below), so a switch isn't swapped out mid-animation.
  const keyed = mods.map(({ vars, enabled, ...m }) => m);
  const updates = s.modUpdates?.mods ?? {};
  const filtering = mods.length >= FILTER_FROM;
  $("mods-filter").hidden = !filtering || missing;
  if (!filtering) modsQuery = $("mods-filter-input").value = "";
  const q = modsQuery.trim().toLowerCase();
  const shown = q ? mods.filter((m) => matches(m, q)) : mods;
  const key = JSON.stringify([keyed, confirming, currentMod, [...permitted], updates, updatingMod, menuFor, [...favicons], q]);
  if (key === modsKey) {
    syncSwitches(mods);
    return arrived && showCurrentMod();
  }
  modsKey = key;
  const bySite = new Map();
  for (const m of shown) {
    const group = groupOf(m);
    if (!bySite.has(group)) bySite.set(group, []);
    bySite.get(group).push(m);
  }
  // Sites alphabetically, then other mods; in each, broken mods first.
  const sites = [...bySite.keys()].sort((a, b) => (a === OTHER_MODS) - (b === OTHER_MODS) || a.localeCompare(b));
  // No mods at all has its own empty state (above); this is for a filter that matches none.
  if (!sites.length) $("mods").innerHTML = mods.length ? `<p class="mods-none">No mods match</p>` : "";
  else $("mods").innerHTML = sites
    .map((site) => {
      const title = `<h3 class="site-label" title="${esc(site)}">${site === OTHER_MODS ? icon("globe", { size: 16 }) : favicon(site, bySite.get(site))}<span>${esc(site)}</span></h3>`;
      const rows = bySite
        .get(site)
        .sort((a, b) => !a.error - !b.error || a.name.localeCompare(b.name))
        .map((m) =>
          confirming === `mod:${m.id}`
            ? `<div class="confirm" data-mod="${esc(m.id)}"><div class="main"><span class="name">Delete “${esc(m.name)}”?</span><span class="sub">It stops running on ${sitesOf(m).length ? esc(siteList(sitesOf(m))) : "every site"}.</span></div>` +
              `<div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="delete">Delete</button></div></div>`
            : `<div class="row${m.enabled || m.error ? "" : " off"}" data-mod="${esc(m.id)}"${m.id === currentMod ? ` aria-current="true" tabindex="-1"` : ""}><div class="main"><span class="name">${esc(m.name)}${site === OTHER_MODS ? sitesIcon(sitesOf(m)) : ""}</span>` +
              `<span class="sub${m.error ? " danger" : ""}" title="${esc([m.error ?? m.description, ...(m.warnings ?? []), m.id].filter(Boolean).join("\n"))}">${esc(m.error ?? m.description ?? m.id)}</span>` +
              (updates[m.id]?.error ? `<span class="sub" title="${esc(updates[m.id].error)}">Couldn’t check for updates</span>` : "") +
              modButtons(m, updates[m.id]) +
              `</div>` +
              (m.error ? "" : `<button type="button" class="switch lg" role="switch" aria-checked="${m.enabled}" aria-label="${esc(m.name)}" data-do="toggle"></button>`) +
              `<div class="menu-anchor"><button type="button" class="icon-btn lg" data-do="menu" aria-label="More actions for ${esc(m.name)}" aria-haspopup="menu" aria-expanded="${menuFor === `mod:${m.id}`}">${icon("ellipsis-vertical")}</button>` +
              (menuFor === `mod:${m.id}`
                ? `<div class="menu row-menu" role="menu"><button type="button" class="menu-item" role="menuitem" data-do="open">Open file</button>` +
                  `<button type="button" class="menu-item danger" role="menuitem" data-do="ask-delete">Delete</button></div>`
                : "") +
              `</div></div>`,
        )
        .join("");
      return `<div class="site-group">${title}<div class="site-items">${rows}</div></div>`;
    })
    .join("");
  if (arrived) showCurrentMod();
}

// ---------- the mods folder ----------
// ~/.eyepatch/mods, or one the user chose with the system's folder dialog
// (Eyepatch Agent Bridge shows it), for every browser and profile. The mods
// always move along.

let folderBusy = false; // the folder dialog is open, or the mods are moving
let folderError = null;

function renderModsFolder(s) {
  const f = s.modsFolder;
  const known = Boolean(s.connected && f);
  // The folder's menu, by the "Mods" heading: where the mods are, and how to move them.
  const off = folderBusy ? " disabled" : "";
  const open = menuFor === "folder";
  const button =
    known && !f.missing
      ? `<div class="menu-anchor"><button type="button" class="icon-btn lg" data-do="folder-menu" aria-label="Mods folder" title="Mods folder" aria-haspopup="menu" aria-expanded="${open}"${off}>${icon("folder")}</button>` +
        (open
          ? `<div class="menu row-menu folder-menu" role="menu"><p class="menu-label path" title="${esc(f.path)}">${esc(f.display)}</p>` +
            `<button type="button" class="menu-item" role="menuitem" data-do="folder-open">Open folder</button>` +
            `<button type="button" class="menu-item" role="menuitem" data-do="folder-change">Change folder…</button>` +
            (f.custom ? `<button type="button" class="menu-item" role="menuitem" data-do="folder-default">Use default folder</button>` : "") +
            `</div>`
          : "") +
        `</div>`
      : "";
  const box = $("mods-folder");
  if (box.dataset.html !== button) box.innerHTML = box.dataset.html = button;
  // A chosen folder that's gone: say so in place of the list, with what fixes it.
  const missing =
    (known && f.missing
      ? `<div class="setting"><div class="main"><span class="name">Mods folder not found</span><span class="sub path" title="${esc(f.path)}">${esc(f.display)}</span></div><div class="actions">` +
        (f.custom ? `<button type="button" class="btn quiet" data-do="folder-default"${off}>Use default</button>` : "") +
        `<button type="button" class="btn primary" data-do="folder-change"${off}>Change…</button></div></div>`
      : "") + (folderError ? `<p class="error-text">${esc(folderError)}</p>` : "");
  const note = $("mods-missing");
  note.hidden = !missing;
  if (note.dataset.html !== missing) note.innerHTML = note.dataset.html = missing;
}

function folderEvent(msg) {
  folderBusy = false;
  folderError = msg.error ?? null;
  if (state) rerender();
}

function folderClick(e) {
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (!what) return;
  e.stopPropagation(); // the document's click would close the menu
  if (what === "folder-menu") {
    menuFor = menuFor === "folder" ? null : "folder";
    return rerender();
  }
  menuFor = null;
  if (what === "folder-open") {
    post({ type: "mods_folder_open" });
    return rerender();
  }
  folderError = null;
  folderBusy = true;
  post({ type: what === "folder-change" ? "mods_folder_choose" : "mods_folder_default" });
  rerender();
}
$("mods-folder").addEventListener("click", folderClick);
$("mods-missing").addEventListener("click", folderClick);

$("mods-filter-input").addEventListener("input", (e) => {
  modsQuery = e.target.value;
  rerender();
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
  e.stopPropagation(); // the document's click would close the menu
  if (what === "menu") {
    menuFor = menuFor === `mod:${id}` ? null : `mod:${id}`;
    return rerender();
  }
  if (what === "toggle") {
    const sw = e.target.closest("[data-do=toggle]");
    const enabled = sw.getAttribute("aria-checked") !== "true";
    sw.setAttribute("aria-checked", String(enabled));
    sw.closest(".row").classList.toggle("off", !enabled);
    post({ type: "mod_set_enabled", id, enabled });
    if (menuFor) {
      menuFor = null;
      rerender();
    }
    return;
  }
  menuFor = null;
  if (what === "open") {
    post({ type: "mod_open", id });
    return rerender();
  }
  if (what === "update") {
    updatingMod = id;
    showModsStatus([]);
    post({ type: "mod_update", id });
    return rerender();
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
    if (!state?.connected) return show("Eyepatch Agent Bridge isn’t running.");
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
