// Settings: setup checklist, installed agents (authenticate, uninstall), the
// agent catalog and every mod. Talks to the service worker, which relays to
// Agent Bridge. ?demo shows canned states without Chrome (see demo-settings.js).

import { fillIcons, icon, mark } from "./icons.js";
import { esc } from "./markdown.js";
import { varGrid, wireVars } from "./mod-vars.js";
import {
  AgentFlow, DEMO, EXAMPLES, accountLine, agentChoices, agentOption, bridgeStep, copyFrom, installProgress, installedAgents,
  openExtensionSettings, openWithPanel, tile,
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
let menuFor = null; // agent id whose ⋮ menu is open
let confirming = null; // "agent:<id>", "mod:<id>", "all-mods" or "bridge" awaiting confirmation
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
  renderAgents(s);
  renderAddStatus(s);
  renderMods(s);
  renderModsFolder(s);
  renderBridgeSetting(s);
  renderDeleteAll(s);
  renderAddDialog();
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
  const hasAgent = Boolean(s.agents?.custom || s.agents?.list.some((a) => a.installedVersion));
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

// ---------- installed agents ----------

const rowKeys = new Map(); // agent id -> what its row was last built from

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

const agentFlow = new AgentFlow({ post, getState: () => state, rerender });
let flowKey = "";

$("add-btn").addEventListener("click", openAddDialog);
$("add-close").addEventListener("click", () => $("add-dialog").close());
$("add-filter").addEventListener("input", renderAddDialog);
$("add-dialog").addEventListener("click", (e) => e.target === $("add-dialog") && $("add-dialog").close());
// Closing stops a sign-in in progress; an install carries on (under the list).
$("add-dialog").addEventListener("close", () => agentFlow.cancel());

// ?demo=dialog&screen=<name>: open the dialog at that screen.
if (demo?.dialogFlow !== undefined && new URLSearchParams(location.search).get("demo") === "dialog") {
  document.body.classList.add("pointer");
  setTimeout(() => {
    openAddDialog();
    agentFlow.flow = demo.dialogFlow && { ...demo.dialogFlow };
    renderAddDialog();
    if (demo.dialogFocus) document.querySelector(`[data-add="${demo.dialogFocus}"]`).focus();
  }, 50);
}

function openAddDialog() {
  const ins = state?.agents?.installing;
  agentFlow.flow = ins && !ins.update ? { screen: "install", id: ins.id } : null;
  $("add-filter").value = "";
  $("add-dialog").showModal();
  renderAddDialog();
  if (!agentFlow.flow) $("add-filter").focus();
}

function openAuth(id) {
  agentFlow.openAuth(id);
  if (!$("add-dialog").open) $("add-dialog").showModal();
  renderAddDialog();
}

function renderAddDialog() {
  if (!$("add-dialog").open || !state?.agents) return;
  if (agentFlow.flow) return renderFlow();
  flowKey = "";
  $("add-h").textContent = "Add an agent";
  $("add-pick").hidden = false;
  $("add-flow").hidden = true;
  const html = agentChoices(state, $("add-filter").value.trim().toLowerCase()).map(agentOption).join("") || `<p class="muted" style="padding: 8px 14px">No agents match.</p>`;
  if ($("add-list").dataset.html !== html) $("add-list").innerHTML = $("add-list").dataset.html = html;
}
$("add-list").addEventListener("click", (e) => {
  const id = e.target.closest("[data-add]")?.dataset.add;
  if (!id) return;
  agentFlow.install(id);
  renderAddDialog();
});

function renderFlow() {
  const screen = agentFlow.screen();
  if (!screen) return $("add-dialog").close();
  $("add-pick").hidden = true;
  $("add-flow").hidden = false;
  const html = AgentFlow.html(screen);
  const key = screen.title + html;
  if (flowKey !== key) {
    flowKey = key;
    $("add-h").innerHTML = `<span>${screen.title}</span>`;
    $("add-flow").innerHTML = html;
    $("add-flow").querySelector(".code-form input, .flow-actions .btn.primary")?.focus();
  }
}

$("add-flow").addEventListener("click", (e) => {
  if (agentFlow.click(e) === "close") return $("add-dialog").close();
  rerender();
});
$("add-flow").addEventListener("submit", (e) => agentFlow.submit(e));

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
  // A chosen folder that's missing has no mods to list, not "No mods yet".
  const missing = Boolean(s.modsFolder?.missing);
  $("mods-missing").hidden = !missing;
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
  // While a mod's settings are open, its own values changing doesn't rebuild
  // the list (the controls already show them, and a slider keeps its drag).
  const keyed = mods.map((m) => (m.id === editingVars ? { ...m, vars: m.vars?.map(({ value, ...v }) => v) } : m));
  const updates = s.modUpdates?.mods ?? {};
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
              (updates[m.id]?.error ? `<span class="sub" title="${esc(updates[m.id].error)}">Couldn’t check for updates</span>` : "") +
              `</div>` +
              (updates[m.id]?.version
                ? `<button type="button" class="btn" data-do="update"${updatingMod === m.id ? " disabled" : ""}>${updatingMod === m.id ? "Updating…" : `Update to ${esc(updates[m.id].version)}`}</button>`
                : "") +
              missingPermissions(m).map((o) => `<button type="button" class="btn" data-do="permit" data-permission="${o.permission}">${o.label}</button>`).join("") +
              (m.error ? "" : `<button type="button" class="switch lg" role="switch" aria-checked="${m.enabled}" aria-label="${esc(m.name)}" data-do="toggle"></button>`) +
              (m.vars?.length && !m.error
                ? `<button type="button" class="icon-btn lg" data-do="vars" aria-label="Settings for ${esc(m.name)}" aria-expanded="${editingVars === m.id}" title="Settings">${icon(editingVars === m.id ? "x" : "sliders-horizontal")}</button>`
                : "") +
              `<button type="button" class="icon-btn lg" data-do="open" aria-label="Open ${esc(m.name)}" title="Open file">${icon("file-code")}</button>` +
              `<button type="button" class="icon-btn lg" data-do="ask-delete" aria-label="Delete ${esc(m.name)}" title="Delete">${icon("trash-2")}</button></div>` +
              (editingVars === m.id && m.vars?.length ? varsBox(m) : ""),
        )
        .join("");
      return `<div class="mod-group">${title}<div class="group-items">${rows}</div></div>`;
    })
    .join("");
  if (arrived) showCurrentMod();
}

// ---------- the mods folder ----------
// This profile's own folder, or one the user chose with the system's folder
// dialog (Eyepatch Agent Bridge shows it). The mods always move along.

let folderBusy = false; // the folder dialog is open, or the mods are moving
let folderError = null;

function renderModsFolder(s) {
  const box = $("mods-folder");
  const f = s.modsFolder;
  $("general-section").hidden = !s.connected || !f;
  if (!s.connected || !f) return;
  const off = folderBusy ? " disabled" : "";
  const sub = f.missing
    ? `<span class="sub danger">Not found: <span class="path">${esc(f.display)}</span></span>`
    : `<span class="sub path" title="${esc(f.path)}">${esc(f.display)}</span>`;
  const html =
    `<div class="main"><span class="name">Mods folder</span>${sub}` +
    (folderError ? `<span class="sub danger">${esc(folderError)}</span>` : "") +
    `</div><div class="actions">` +
    (f.missing ? "" : `<button type="button" class="icon-btn lg" data-do="folder-open" aria-label="Open mods folder" title="Open folder"${off}>${icon("folder-open")}</button>`) +
    (f.custom ? `<button type="button" class="btn quiet" data-do="folder-default"${off}>Use default</button>` : "") +
    `<button type="button" class="btn${f.missing ? " primary" : ""}" data-do="folder-change"${off}>Change…</button></div>`;
  if (box.dataset.html !== html) box.innerHTML = box.dataset.html = html;
}

function folderEvent(msg) {
  folderBusy = false;
  folderError = msg.error ?? null;
  if (state) rerender();
}

$("mods-folder").addEventListener("click", (e) => {
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (!what) return;
  if (what === "folder-open") return post({ type: "mods_folder_open" });
  folderError = null;
  folderBusy = true;
  post({ type: what === "folder-change" ? "mods_folder_choose" : "mods_folder_default" });
  rerender();
});

// ---------- uninstalling Eyepatch Agent Bridge ----------
// It's shared by every browser and profile on the computer, and removing the
// extension leaves it behind; this is where it's uninstalled (the page Chrome
// opens after removing Eyepatch sends people here). Mods are kept.

let uninstalling = false;

function renderBridgeSetting(s) {
  const box = $("bridge-setting");
  if (s.connected) uninstalling = false;
  const html =
    confirming === "bridge"
      ? `<div class="confirm"><div class="main"><span class="name">Uninstall Eyepatch Agent Bridge?</span><span class="sub">Eyepatch stops working in every browser on this computer. Your mods are kept.</span></div>` +
        `<div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="bridge-uninstall">Uninstall</button></div></div>`
      : `<div class="main"><span class="name">Eyepatch Agent Bridge</span><span class="sub">${s.bridgeVersion ? `Version ${esc(s.bridgeVersion)}` : ""}</span></div>` +
        `<div class="actions"><button type="button" class="btn" data-do="ask-bridge-uninstall"${uninstalling ? " disabled" : ""}>${uninstalling ? "Uninstalling…" : "Uninstall"}</button></div>`;
  if (box.dataset.html !== html) box.innerHTML = box.dataset.html = html;
}

$("bridge-setting").addEventListener("click", (e) => {
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (what === "ask-bridge-uninstall") confirming = "bridge";
  else if (what === "confirm-cancel") confirming = null;
  else if (what === "bridge-uninstall") {
    confirming = null;
    uninstalling = true;
    post({ type: "bridge_uninstall" });
  } else return;
  rerender();
});

// ---------- deleting every mod ----------

function renderDeleteAll(s) {
  const box = $("mods-delete-all");
  const mods = s.mods ?? [];
  box.hidden = !s.connected || !mods.length || Boolean(s.modsFolder?.missing);
  if (box.hidden) {
    if (confirming === "all-mods") confirming = null;
    return;
  }
  const html =
    confirming === "all-mods"
      ? `<div class="confirm"><div class="main"><span class="name">Delete all ${mods.length === 1 ? "1 mod" : `${mods.length} mods`}?</span><span class="sub">They stop running on every site.</span></div>` +
        `<div class="actions"><button type="button" class="btn quiet" data-do="confirm-cancel">Cancel</button><button type="button" class="btn danger" data-do="delete-all">Delete</button></div></div>`
      : `<button type="button" class="btn" data-do="ask-delete-all">Delete all mods</button>`;
  if (box.dataset.html !== html) box.innerHTML = box.dataset.html = html;
}

$("mods-delete-all").addEventListener("click", (e) => {
  const what = e.target.closest("[data-do]")?.dataset.do;
  if (what === "ask-delete-all") confirming = "all-mods";
  else if (what === "confirm-cancel") confirming = null;
  else if (what === "delete-all") {
    confirming = null;
    post({ type: "mods_delete_all" });
  } else return;
  rerender();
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
  if (what === "open") return post({ type: "mod_open", id });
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
