import { createGmHost } from "./gm.js";
import { modApplies } from "./match.js";
import * as rating from "./rating.js";
import { createSiteAccess } from "./site-access.js";
import { browserTool, isQuestionRequest, toolTitle } from "./tool-names.js";
import { cssCode, removeCssCode, reportCode, scriptsFor, usesStorage, worldIdOf } from "./userscripts.js";

// Eyepatch service worker: owns the connection to Agent Bridge (the local
// program that runs the agents, which Chrome starts for us over native
// messaging), runs browser tools for them, registers mods as user scripts,
// and relays each tab's chat between Agent Bridge and that tab's side panel.
// Every tab has its own side panel and its own chat.

const BRIDGE_HOST = "eyepatch.agent_bridge";
const MAX_TRANSCRIPT = 2000;
const MAX_SCREENSHOT_EDGE = 1568; // larger images get downscaled by the model API anyway
// The Agent Bridge release this extension talks to, and only that one. An
// older one is told to update itself to it; a newer one (another browser's
// newer Eyepatch updated it) means this extension needs updating. Publish the
// Agent Bridge release before the extension version that asks for it.
const BRIDGE_VERSION = "0.2.5";

let bridge = null; // the native messaging port
let connected = false; // Agent Bridge answered on `bridge`
// Why Agent Bridge isn't connected: "missing", "dev_down", "too_old" (can't
// update itself), "updating", "update_failed", "updating_extension",
// "extension_outdated", or what Chrome said.
let bridgeProblem = null;
let bridgeDetail = null; // the error, for "update_failed"
let bridgeVersion = null; // what Agent Bridge reported
let holdUntil = 0; // after refusing an Agent Bridge, don't start it again on our own before this
let updatedTo = null; // the version we last told Agent Bridge to update to
let agents = null; // agent catalog and install progress, from Agent Bridge
const auths = new Map(); // agent id -> sign-in state
const chats = new Map(); // tab id -> { agentId, agent, ready, busy, model, ... }
const queues = new Map(); // tab id -> messages sent while the agent worked: [{ id, text, images, elements }]
const sendingQueued = new Set(); // tabs whose queued message went to Agent Bridge, until it starts or fails
const transcripts = new Map(); // tab id -> chat events, replayed when its panel opens
const urlAtMessage = new Map(); // tab id -> the tab's URL when its latest message was sent
let modErrors = {}; // mod id -> registration error
let lastMods = new Map(); // mod id -> mod, to tell CSS-only changes apart
let sentMods = []; // the mods as Agent Bridge sent them, before site-access.js narrows them
let modList = []; // every mod, without its code (for the side panel and Options page)
let modsSynced = Promise.resolve(); // the latest apply_mods, done once its changes show in open tabs
const turnMods = new Map(); // tab id -> ids of mods its agent changed in the current turn
const turnOutcomes = new Map(); // tab id -> how its chat's last turns went, newest last ("good" | "failed")
// The CSP of the worlds userscripts run in. Chrome's default (the extension's
// own) blocks eval and new Function there, and inline <script> elements a
// script adds to the page, which many userscripts rely on; it only governs
// the user's own mods.
const WORLD_CSP = "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; object-src 'self'";
let modUpdates = null; // newer versions of mods from the web, from Agent Bridge (see agent-bridge/src/updates.rs)
let modsFolder = null; // { path, display, custom, missing }: where the mods are, from Agent Bridge
let tokenFor = () => undefined; // mod id -> its GM API token (see gm.js)
const gm = createGmHost({ onMenusChanged: (tabId) => broadcastState(tabId), onValuesChanged: updateModValues });
const activeCalls = new Map(); // tab id -> ids of the browser calls its agent is waiting for
const siteAccess = createSiteAccess({
  post: (tabId, event) => record(tabId, event),
  waiting: (tabId) => activeCalls.get(tabId)?.forEach((id) => send({ type: "tool_waiting", id })),
  agentName: (tabId) => chats.get(tabId)?.agent ?? "the agent",
  resync: (ids, tabId, sites) => applyMods(null, ids, { reloadTabs: tabId == null ? null : [tabId], sites }),
});
const panels = new Map(); // tab id -> Set of ports (that tab's side panel)
const optionsPages = new Set(); // ports of open Options pages (setup and agents)

// ---------- one side panel per tab ----------

// No panel by default; the toolbar button turns one on for the current tab.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});

chrome.action.onClicked.addListener((tab) => {
  // The button toggles: a tab whose panel is open (it holds a port) closes it.
  if (panels.has(tab.id) && chrome.sidePanel.close) {
    chrome.sidePanel.close({ tabId: tab.id }).catch((e) => console.warn("[eyepatch] close panel:", e));
    return;
  }
  // Both calls must happen synchronously in the click for open() to be allowed.
  chrome.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tab=${tab.id}`, enabled: true });
  chrome.sidePanel.open({ tabId: tab.id }).catch((e) => console.warn("[eyepatch] open panel:", e));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  closeWorkspace(tabId);
  forgetWorkspaceTab(tabId);
  debuggerRefused.delete(tabId);
  pendingReloads.delete(tabId);
  send({ type: "close_chat", tabId });
  forgetModsRan(tabId);
  gm.forgetTab(tabId);
  siteAccess.forget(tabId);
  activeCalls.delete(tabId);
  chats.delete(tabId);
  queues.delete(tabId);
  sendingQueued.delete(tabId);
  turnMods.delete(tabId);
  turnOutcomes.delete(tabId);
  if (activeCard?.tabId === tabId) activeCard = null;
  transcripts.delete(tabId);
  urlAtMessage.delete(tabId);
  attention.delete(tabId);
});

// Chrome clears a tab's badge when it navigates; put it back.
// Console capture is per page load, too: start it again on each new page.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete") {
    if (isWorkspace(tabId)) keepAwake(tabId);
    return checkPage(tabId);
  }
  if (info.status !== "loading") return;
  gm.navigationStarted(tabId);
  if (attention.has(tabId) || modsRan.has(tabId)) updateBadge(tabId);
  if (hasChat(tabId) || isWorkspace(tabId)) startCapture(tabId, tab.url);
});

// Antigravity 1.5.32's sign-in page, which the agent serves on 127.0.0.1 and
// opens in the default browser, stays blank: its WebSocket to Antigravity
// fails, and it no longer falls back to HTTP on a plain http page.
// useWebSocket=false makes it use HTTP. Remove once Antigravity's page works.
function antigravitySignInFix(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const page = u.protocol === "http:" && u.hostname === "127.0.0.1" && u.pathname === "/onboarding" && u.searchParams.get("acpOnboarding") === "1";
  if (!page || u.searchParams.has("useWebSocket")) return null;
  u.searchParams.set("useWebSocket", "false");
  return u.href;
}
chrome.tabs.onUpdated.addListener((tabId, info) => {
  const fixed = info.url && antigravitySignInFix(info.url);
  if (fixed) chrome.tabs.update(tabId, { url: fixed }).catch((e) => console.warn("[eyepatch] Antigravity sign-in page:", e));
});

/** Tabs with a chat (panel open, or a session from earlier). Only these are watched. */
const hasChat = (tabId) => chats.has(tabId) || panels.has(tabId);

// ---------- Agent Bridge connection ----------

let retry = null;

/**
 * Connect to Agent Bridge. Chrome starts it (or, in development, the shim that
 * reaches `cargo run -- dev`) and stops it when this port closes. An open port also
 * keeps this service worker alive, so agents keep working with no panel open.
 */
function connect({ force = false } = {}) {
  if (bridge || (!force && Date.now() < holdUntil)) return;
  clearTimeout(retry);
  const port = chrome.runtime.connectNative(BRIDGE_HOST);
  bridge = port;
  let checked = false; // Agent Bridge said it's the version we talk to
  const chunks = new Map(); // id -> parts of a message too big for one (see agent-bridge/src/native_messaging.rs)
  port.onMessage.addListener((msg) => {
    if (bridge !== port) return;
    if (msg.type === "chunk") {
      const parts = chunks.get(msg.id) ?? [];
      parts.push(msg.data);
      if (!msg.last) return chunks.set(msg.id, parts);
      chunks.delete(msg.id);
      msg = JSON.parse(parts.join(""));
    }
    if (msg.type === "dev_bridge_down") {
      bridgeProblem = "dev_down";
      return broadcastState();
    }
    if (!checked) return checkBridge(port, msg, () => (checked = true));
    onBridgeMessage(msg).catch((e) => console.error("[eyepatch]", e));
  });
  port.onDisconnect.addListener(() => {
    // Reading lastError also keeps Chrome from logging it as an uncaught error.
    const error = chrome.runtime.lastError?.message ?? "";
    if (bridge !== port) return;
    if (/not found/i.test(error)) bridgeProblem = "missing";
    else if (bridgeProblem !== "dev_down") bridgeProblem = error || "Eyepatch Agent Bridge stopped";
    if (connected) console.warn("[eyepatch] Agent Bridge disconnected:", error || "exited");
    bridgeGone();
    // Retry soon while someone's looking; otherwise the alarm retries.
    if (panels.size || optionsPages.size) retry = setTimeout(connect, 2000);
  });
}

/**
 * Agent Bridge's first message says its version, and nothing else is read or
 * sent until it's the one this extension talks to (BRIDGE_VERSION), so the
 * two never need to understand each other's older or newer messages. Running
 * from source is always accepted.
 */
function checkBridge(port, msg, accept) {
  if (msg.type === "bridge_info") {
    bridgeVersion = msg.version;
    if (msg.source || msg.version === BRIDGE_VERSION) return start(accept);
    if (!olderThan(msg.version, BRIDGE_VERSION)) return updateExtension();
    if (updatedTo === BRIDGE_VERSION) return refuse("update_failed", `Eyepatch Agent Bridge is still version ${msg.version} after updating`);
    console.log(`[eyepatch] updating Agent Bridge ${msg.version} to ${BRIDGE_VERSION}`);
    updatedTo = BRIDGE_VERSION;
    bridgeProblem = "updating";
    broadcastState();
    return port.postMessage({ type: "bridge_update", version: BRIDGE_VERSION });
  }
  if (msg.type === "bridge_update_done") return restartBridge();
  if (msg.type === "bridge_update_failed") return refuse("update_failed", msg.error);
  // From before Agent Bridge said its version, so it can't update itself either.
  if (bridgeVersion == null) refuse("too_old");
}

/** The right Agent Bridge: say hello and carry on where we were. */
function start(accept) {
  accept();
  const port = bridge;
  // The hello goes first: Agent Bridge sends the mods once it has it.
  chrome.tabs.query({}).then(
    (tabs) => {
      if (bridge !== port) return;
      connected = true;
      bridgeProblem = bridgeDetail = null;
      holdUntil = 0;
      updatedTo = null;
      broadcastState();
      send({ type: "hello", extensionVersion: chrome.runtime.getManifest().version, tabs: tabs.map((t) => t.id) });
      // Panels that are already open get their chat back.
      for (const tabId of panels.keys()) send({ type: "open_chat", tabId });
      if (optionsPages.size) {
        send({ type: "options_open" });
        send({ type: "mods_check_updates_if_due" });
      }
    },
    (e) => console.error("[eyepatch] hello:", e),
  );
}

/** Stop the Agent Bridge we won't talk to, and leave it stopped for a while. */
function refuse(problem, detail = null) {
  const port = bridge;
  const version = bridgeVersion;
  bridgeGone();
  port?.disconnect();
  bridgeProblem = problem;
  bridgeDetail = detail;
  bridgeVersion = version;
  console.warn(`[eyepatch] not using Agent Bridge ${version ?? "(no version)"}: ${problem}${detail ? `: ${detail}` : ""}`);
  // Try again later, or sooner while Settings is open (someone may be running the install command).
  holdUntil = Date.now() + 30 * 60_000;
  if (optionsPages.size) retry = setTimeout(() => connect({ force: true }), problem === "too_old" ? 5000 : 60_000);
  broadcastState();
}

/**
 * Agent Bridge is newer than this extension: another browser's Eyepatch got
 * an update first. Get the same update from the Web Store and reload into it.
 */
async function updateExtension() {
  bridgeProblem = "updating_extension";
  broadcastState();
  const ready = new Promise((resolve) => {
    updateReady ? resolve() : chrome.runtime.onUpdateAvailable.addListener(() => resolve());
    setTimeout(resolve, 60_000);
  });
  const { status } = await chrome.runtime.requestUpdateCheck().catch(() => ({ status: "error" }));
  if (status === "update_available") {
    await ready;
    if (updateReady) return chrome.runtime.reload();
  }
  refuse("extension_outdated");
}

/** Forget everything that came from the Agent Bridge that just went away. */
function bridgeGone() {
  for (const tabId of [...workspaces.keys()]) closeWorkspace(tabId);
  bridge = null;
  connected = false;
  bridgeVersion = null;
  agents = null;
  modsFolder = null;
  auths.clear();
  for (const c of chats.values()) Object.assign(c, { ready: false, busy: false });
  broadcastState();
}

// Removing Eyepatch leaves Eyepatch Agent Bridge installed, since other
// browsers and profiles may use it. So Chrome opens a page that asks why
// Eyepatch was removed and says how to uninstall Eyepatch Agent Bridge too.
// The link has the system (for the right steps) and Eyepatch's version.
const UNINSTALL_PAGE = "https://eyepatch.dev/uninstalled";
chrome.runtime.getPlatformInfo().then(({ os }) => {
  const url = `${UNINSTALL_PAGE}?os=${encodeURIComponent(os)}&v=${chrome.runtime.getManifest().version}`;
  return chrome.runtime.setUninstallURL(url);
}).catch((e) => console.warn("[eyepatch] uninstall page:", e));

/** Stop Agent Bridge and start it again, to run the version it just installed. */
function restartBridge() {
  const port = bridge;
  bridgeGone(); // disconnect() doesn't fire our own onDisconnect
  port?.disconnect();
  bridgeProblem = "updating";
  // Give the old one a moment to exit before Chrome starts the new one.
  retry = setTimeout(() => connect({ force: true }), 500);
}

/** Whether version a (like "0.10.2") is older than b. */
function olderThan(a, b) {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  return false;
}

// Chrome doesn't apply an extension update while the service worker is busy,
// and the open port to Agent Bridge keeps it busy. So apply it ourselves once
// nothing would be interrupted: no side panel open and no agent working.
let updateReady = false;
chrome.runtime.onUpdateAvailable.addListener(({ version }) => {
  console.log(`[eyepatch] update to ${version} ready`);
  updateReady = true;
  applyUpdateWhenIdle();
});
function applyUpdateWhenIdle() {
  if (updateReady && !panels.size && ![...chats.values()].some((c) => c.busy)) chrome.runtime.reload();
}

/** Send to Agent Bridge, once it's the version we talk to (start() catches it up). */
function send(msg) {
  if (!connected) return;
  try {
    bridge?.postMessage(msg);
  } catch {
    // Disconnected meanwhile; onDisconnect cleans up.
  }
}

// If Agent Bridge isn't running (not installed yet, or it crashed), an alarm
// brings this service worker back to try again.
chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => a.name === "reconnect" && connect());
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  connect();
  if (reason === "install") firstRun().catch((e) => console.error("[eyepatch] first run:", e));
  // The toolbar button's right-click menu.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "rate", title: "Rate Eyepatch", contexts: ["action"] });
    chrome.contextMenus.create({ id: "feedback", title: "Send feedback", contexts: ["action"] });
  });
});
/**
 * First run: the welcome page lists the setup steps, then walks through
 * them. Unless Eyepatch Agent Bridge is already installed (Eyepatch was
 * reinstalled, and it kept the mods): then there's nothing to set up, so
 * nothing opens, or Settings if user scripts need allowing again.
 */
async function firstRun() {
  const deadline = Date.now() + 60_000; // long enough to update an older Agent Bridge
  while (!connected && Date.now() < deadline && !/^(missing|dev_down|too_old|update_failed|extension_outdated)$/.test(bridgeProblem ?? "")) {
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!connected) return chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
  await chrome.storage.local.set({ onboarded: true });
  if (!userScriptsAvailable()) chrome.runtime.openOptionsPage();
  else checkUserScripts(); // allowed since the mods came, with no page open to notice
}

chrome.contextMenus.onClicked.addListener(({ menuItemId }) => {
  if (menuItemId === "rate") rateEyepatch();
  else if (menuItemId === "feedback") chrome.tabs.create({ url: feedbackUrl() });
});
connect();

async function onBridgeMessage(msg) {
  switch (msg.type) {
    case "chat": {
      const wasBusy = chats.get(msg.tabId)?.busy;
      chats.set(msg.tabId, msg.chat);
      siteAccess.setBusy(msg.tabId, Boolean(msg.chat.busy));
      if (wasBusy && !msg.chat.busy) workspaceTurnEnded(msg.tabId).catch((e) => console.error("[eyepatch] workspace:", e));
      if (msg.chat.busy) sendingQueued.delete(msg.tabId);
      updateBadge(msg.tabId);
      broadcastState(msg.tabId);
      if (!msg.chat.busy) applyUpdateWhenIdle();
      return sendQueued(msg.tabId);
    }
    case "transcript":
      // (Agent Bridge doesn't know about site requests.)
      transcripts.set(msg.tabId, [...msg.events, ...siteAccess.pending(msg.tabId)]);
      return initPanels(msg.tabId);
    case "session_update":
    case "turn_end":
    case "error":
    case "user_message":
    case "permission_request":
    case "permission_resolved":
    case "question":
    case "question_resolved": {
      const { tabId, ...event } = msg;
      if (msg.type === "error") sendingQueued.delete(tabId);
      return record(tabId, event);
    }
    case "tool_call":
      return runTool(msg);
    case "auth":
      auths.set(msg.agentId, msg.auth);
      return broadcastState();
    case "agents": {
      // An uninstalled agent's sign-in state goes with it. Kept, a reinstall
      // would act on it (start a sign-in) before the new agent has started.
      const was = (agents?.list ?? []).filter((a) => a.installedVersion).map((a) => a.id);
      agents = msg.agents;
      for (const id of was) if (!agents.list?.some((a) => a.id === id && a.installedVersion)) auths.delete(id);
      return broadcastState();
    }
    case "mod_updates":
      modUpdates = msg.updates;
      return broadcastState();
    case "mods_folder":
      modsFolder = msg.folder;
      if (activeCard?.kind === "backup" && !rating.defaultFolder(modsFolder)) closeCard();
      return broadcastState();
    case "history":
      for (const p of panels.get(msg.tabId) ?? []) p.postMessage({ type: "history", items: msg.items });
      return;
    case "options_event":
      for (const p of optionsPages) p.postMessage(msg.event);
      return;
    case "reload_extension":
      return chrome.runtime.reload();
  }
}

// ---------- side panels ----------

/** Add an event to a tab's chat and show it. */
function record(tabId, event) {
  if (tabId == null) return;
  event.at ??= Date.now();
  let t = transcripts.get(tabId);
  if (!t) transcripts.set(tabId, (t = []));
  t.push(event);
  if (t.length > MAX_TRANSCRIPT) transcripts.set(tabId, t.slice(-MAX_TRANSCRIPT));
  for (const p of panels.get(tabId) ?? []) p.postMessage({ type: "event", event });
  attend(tabId, event).catch((e) => console.error("[eyepatch] attention:", e));
  if (event.type === "user_message") turnMods.set(tabId, new Set());
  if (event.type === "turn_end") afterTurn(tabId, event.stopReason).catch((e) => console.error("[eyepatch] rating:", e));
}

/** `from`: the page a queued message was written on, if the tab may have moved since. */
async function sendPrompt(tabId, { text, images, elements, from }) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  siteAccess.messageFrom(tabId, from ?? tab?.url);
  urlAtMessage.set(tabId, tab?.url ?? null);
  const layout = tab && (await pageLayout(tabId));
  send({ type: "prompt", tabId, text, images, elements, page: tab && { tabId, url: tab.url, title: tab.title, ...layout } });
}

/**
 * The width the user sees the page at, and the widths where its stylesheets
 * change layout (from min-width/max-width media queries), so the agent knows
 * the page looks different at other widths. Stylesheets from another origin
 * without CORS can't be read: `breakpointsPartial` says some were skipped.
 * Nothing (rather than a delay) if the page can't be read in time.
 */
async function pageLayout(tabId) {
  const read = inPage(tabId, () => {
    const found = new Set();
    let partial = false;
    // Each breakpoint as the narrowest width of the wider layout: min-width:
    // 720px and max-width: 719px (or 719.98px, or 44.9375em) are all 720.
    const px = (n, unit) => (unit === "px" ? n : n * 16); // em/rem in media queries are 16px
    const note = (text) => {
      const re = /(min|max)-width\s*:\s*([\d.]+)(px|r?em)|width\s*([<>]=?)\s*([\d.]+)(px|r?em)|([\d.]+)(px|r?em)\s*([<>]=?)\s*width/g;
      for (const m of text.matchAll(re)) {
        // As "width <op> n": >= and min-width start the wider layout at n; >,
        // <= and max-width just above it.
        const flip = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
        const [op, n] = m[1] ? [m[1] === "min" ? ">=" : "<=", px(+m[2], m[3])] : m[4] ? [m[4], px(+m[5], m[6])] : [flip[m[9]], px(+m[7], m[8])];
        found.add(op === ">=" || op === "<" ? Math.ceil(n) : Math.floor(n) + 1);
      }
    };
    const walk = (rules, depth) => {
      if (depth > 8) return;
      for (const r of rules) {
        if (r.media && r.conditionText !== undefined) note(r.conditionText);
        if (r.styleSheet) sheet(r.styleSheet, depth + 1); // @import
        if (r.cssRules) walk(r.cssRules, depth + 1); // @media, @supports, @layer, nesting
      }
    };
    const sheet = (s, depth) => {
      if (s.media?.mediaText) note(s.media.mediaText);
      let rules;
      try {
        rules = s.cssRules;
      } catch {
        partial = true;
        return;
      }
      walk(rules, depth);
    };
    for (const s of document.styleSheets) sheet(s, 0);
    for (const s of document.adoptedStyleSheets ?? []) sheet(s, 0);
    // Near-duplicates (min-width: 768px next to max-width: 767.5px) are one.
    const breakpoints = [...found]
      .filter((w) => w >= 240 && w <= 3840)
      .sort((a, b) => a - b)
      .filter((w, i, all) => i === all.length - 1 || all[i + 1] - w > 2);
    return { viewportWidth: window.innerWidth, breakpoints, breakpointsPartial: partial };
  }).catch(() => null);
  const timeout = new Promise((r) => setTimeout(() => r(null), 300));
  return (await Promise.race([read, timeout])) ?? {};
}

/** Once the agent is free, send the next message queued while it worked. */
function sendQueued(tabId) {
  const chat = chats.get(tabId);
  const q = queues.get(tabId);
  if (!q?.length || !chat?.ready || chat.busy || !connected || sendingQueued.has(tabId)) return;
  const next = q.shift();
  if (!q.length) queues.delete(tabId);
  sendingQueued.add(tabId); // so another chat update before the turn starts can't send the next one too
  broadcastState(tabId);
  sendPrompt(tabId, next);
}

/** What a tab's side panel shows besides the chat itself. */
function state(tabId) {
  const chat = chats.get(tabId);
  return {
    bridge: {
      connected,
      problem: bridgeProblem,
      detail: bridgeDetail,
      version: bridgeVersion,
      agentId: chat?.agentId ?? null,
      agent: chat?.agent ?? null,
      ready: Boolean(chat?.ready),
      images: Boolean(chat?.images),
      busy: Boolean(chat?.busy),
      needsAgent: connected && Boolean(chat) && !chat.agentId,
    },
    auth: chat?.agentId ? (auths.get(chat.agentId) ?? null) : null,
    model: chat?.model ?? null,
    effort: chat?.effort ?? null,
    mode: chat?.mode ?? null,
    agents: agents && { ...agents, selected: chat?.agentId ?? null },
    userScripts: userScriptsAvailable(),
    modErrors,
    mods: modList,
    menuCommands: gm.menusFor(tabId),
    sessionId: chat?.sessionId ?? null,
    queue: (queues.get(tabId) ?? []).map((m) => ({ id: m.id, text: m.text, images: m.images?.map((i) => i.thumb), elements: m.elements?.map((e) => e.label) })),
  };
}

function initPanels(tabId) {
  for (const p of panels.get(tabId) ?? []) {
    p.postMessage({ type: "init", state: state(tabId), transcript: transcripts.get(tabId) ?? [] });
  }
}

/** Send fresh state to one tab's panel, or to every panel (and the Options page). */
function broadcastState(tabId) {
  const ids = tabId == null ? [...panels.keys()] : [tabId];
  for (const id of ids) for (const p of panels.get(id) ?? []) p.postMessage({ type: "state", state: state(id) });
  if (tabId == null) for (const p of optionsPages) p.postMessage({ type: "state", state: optionsState() });
}

/** What the Options page shows: setup steps and every installed agent's sign-in. */
function optionsState() {
  return {
    connected,
    bridgeProblem,
    bridgeVersion,
    bridgeDetail,
    bridgeWanted: BRIDGE_VERSION,
    agents,
    auths: Object.fromEntries(auths),
    userScripts: userScriptsAvailable(),
    mods: modList,
    modUpdates,
    modsFolder,
  };
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "options") return;
  optionsPages.add(port);
  connect({ force: true });
  port.postMessage({ type: "state", state: optionsState() });
  // Agent Bridge starts the installed agents so their sign-in status shows.
  if (optionsPages.size === 1) send({ type: "options_open" });
  // Each Settings page that opens shows up-to-date offers.
  send({ type: "mods_check_updates_if_due" });
  port.onDisconnect.addListener(() => {
    optionsPages.delete(port);
    if (!optionsPages.size) send({ type: "options_close" });
  });
  port.onMessage.addListener((msg) => {
    if (msg.type === "color_scheme") return setToolbarIcon(msg.dark);
    if (msg.type === "mod_delete") gm.forget(msg.id);
    if (msg.type === "mod_allow_sites") return siteAccess.allowMod(msg.id, msg.sites);
    if (["agent_install", "agent_remove", "agents_refresh", "auth_start", "auth_input", "auth_cancel", "auth_recheck", "mod_set_enabled", "mod_set_vars", "mod_delete", "mod_open", "mod_import", "mod_update", "mods_folder_choose", "mods_folder_default", "mods_folder_open"].includes(msg.type)) send(msg);
  });
});

chrome.runtime.onConnect.addListener((port) => {
  const m = /^sidepanel:(\d+)$/.exec(port.name);
  if (!m) return;
  const tabId = Number(m[1]);
  if (!panels.has(tabId)) panels.set(tabId, new Set());
  panels.get(tabId).add(port);
  startCapture(tabId);
  connect();
  port.postMessage({ type: "init", state: state(tabId), transcript: transcripts.get(tabId) ?? [] });
  // Agent Bridge sends the chat (and its history) back; it's the source of truth.
  send({ type: "open_chat", tabId });
  port.onDisconnect.addListener(() => {
    cancelPick(tabId); // the panel closed mid-pick
    panels.get(tabId)?.delete(port);
    if (!panels.get(tabId)?.size) panels.delete(tabId);
    panelVisible.delete(port);
    applyUpdateWhenIdle();
  });
  port.onMessage.addListener(async (msg) => {
    switch (msg.type) {
      case "prompt": {
        const { text, images, elements } = msg;
        if (!chats.get(tabId)?.busy) {
          sendPrompt(tabId, { text, images, elements });
          break;
        }
        // The agent is working: send it when the turn ends.
        const from = (await chrome.tabs.get(tabId).catch(() => null))?.url;
        if (!queues.has(tabId)) queues.set(tabId, []);
        queues.get(tabId).push({ id: crypto.randomUUID(), text, images, elements, from });
        broadcastState(tabId);
        break;
      }
      case "queue_send_now": {
        // Move it to the front and stop the agent; the turn's end sends it.
        const q = queues.get(tabId) ?? [];
        const i = q.findIndex((m) => m.id === msg.id);
        if (i < 0) break;
        q.unshift(...q.splice(i, 1));
        broadcastState(tabId);
        send({ type: "cancel", tabId });
        break;
      }
      case "cancel": {
        // Stopping the agent also keeps it from carrying on with queued messages: they go back to the message box.
        const q = queues.get(tabId);
        queues.delete(tabId);
        if (q?.length) {
          port.postMessage({ type: "queue_restore", items: q });
          broadcastState(tabId);
        }
        send({ type: "cancel", tabId });
        break;
      }
      case "new_session":
        queues.delete(tabId);
        turnOutcomes.delete(tabId);
        siteAccess.forget(tabId);
        send({ type: "new_session", tabId });
        break;
      case "set_model":
      case "set_effort":
      case "set_mode":
      case "history_list":
        send({ ...msg, tabId });
        break;
      case "agent_select":
        if (msg.id !== chats.get(tabId)?.agentId) siteAccess.forget(tabId);
        send({ ...msg, tabId });
        break;
      case "history_restore": {
        // Already open in another tab: go there instead.
        const other = [...chats].find(([id, c]) => id !== tabId && c.sessionId === msg.sessionId)?.[0];
        if (other != null) focusConversation(other);
        else {
          siteAccess.forget(tabId);
          send({ ...msg, tabId });
        }
        break;
      }
      case "mod_set_enabled":
      case "mod_set_vars":
        send(msg);
        break;
      case "menu_command":
        gm.runMenu(tabId, msg.modId, msg.id);
        break;
      case "pick_element": {
        // Resolves when the user clicks an element in the page, or with null (Escape, or cancelled).
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: pickElement }).catch(() => []);
        port.postMessage({ type: "picked", element: res?.result ?? null });
        break;
      }
      case "pick_cancel":
        cancelPick(tabId);
        break;
      case "permission_response": {
        if (msg.id.startsWith("site:")) {
          siteAccess.answer(msg.id, msg.optionId);
          break;
        }
        // Allowing the agent to open a page allows its site: don't ask twice.
        const asked = transcripts.get(tabId)?.find((e) => e.type === "permission_request" && e.id === msg.id);
        const url = browserTool(asked?.toolCall?.title)?.name === "navigate" && asked.toolCall.rawInput?.url;
        if (url && asked.options.find((o) => o.optionId === msg.optionId)?.kind.startsWith("allow")) siteAccess.opened(tabId, url);
        send({ type: "permission_response", id: msg.id, optionId: msg.optionId });
        break;
      }
      case "question_response":
        send({ type: "question_response", id: msg.id, answers: msg.answers });
        break;
      case "card_response":
        answerCard(tabId, msg);
        break;
      case "color_scheme":
        setToolbarIcon(msg.dark);
        break;
      case "visibility":
        panelVisible.set(port, msg.visible);
        if (msg.visible) {
          const a = attention.get(tabId);
          if (a) a.unseenTurnEnd = false;
          updateBadge(tabId);
        }
        break;
    }
  });
});

// ---------- picking an element for the message (runs in the page) ----------

function cancelPick(tabId) {
  chrome.scripting
    .executeScript({ target: { tabId }, func: () => window.__eyepatchPick?.(null) })
    .catch(() => {});
}

/**
 * Highlight the element under the pointer and resolve with the one clicked:
 * a selector that finds it, a short label, and snippets of its HTML and text.
 * Escape resolves with null. Clicks don't reach the page while picking.
 */
function pickElement() {
  window.__eyepatchPick?.(null); // one picker at a time
  return new Promise((resolve) => {
    const box = document.createElement("div");
    const tag = document.createElement("div");
    const base = "position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;";
    box.style.cssText = base + "border:2px solid #191919;background:rgba(25,25,25,.08);border-radius:3px;outline:1px solid #fff;display:none";
    tag.style.cssText =
      base + "padding:3px 7px;border-radius:5px;background:#191919;color:#fff;font:500 12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;max-width:60vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:none";
    // Covers the page while picking, so the pointer's events come to us even
    // over iframes, which would otherwise swallow them.
    const shield = document.createElement("div");
    shield.style.cssText = "position:fixed;inset:0;z-index:2147483646;cursor:crosshair;background:transparent";
    document.documentElement.append(shield, box, tag);
    let current = null;

    const elementAt = (x, y) => {
      shield.style.pointerEvents = "none";
      const el = document.elementFromPoint(x, y);
      shield.style.pointerEvents = "";
      return el;
    };
    // The shield would only ever scroll the page, so scroll what's under it.
    const scrollUnder = (e) => {
      for (let n = elementAt(e.clientX, e.clientY); n && n !== document.documentElement; n = n.parentElement) {
        const s = getComputedStyle(n);
        const y = /auto|scroll|overlay/.test(s.overflowY) && n.scrollHeight > n.clientHeight;
        const x = /auto|scroll|overlay/.test(s.overflowX) && n.scrollWidth > n.clientWidth;
        if ((e.deltaY && y) || (e.deltaX && x)) {
          e.preventDefault();
          n.scrollBy(e.deltaX, e.deltaY);
          return;
        }
      }
    };

    // "h1.title", "nav#toc", or for a bare tag its text: a “Second link”.
    const label = (el) => {
      let s = el.tagName.toLowerCase();
      if (el.id) return `${s}#${el.id}`;
      if (typeof el.className === "string" && el.className.trim()) return s + "." + el.className.trim().split(/\s+/).slice(0, 2).join(".");
      const text = (el.innerText || el.title || "").trim().replace(/\s+/g, " ");
      return text ? `${s} “${text.length > 24 ? text.slice(0, 23) + "…" : text}”` : s;
    };
    const unique = (sel) => {
      try {
        return document.querySelectorAll(sel).length === 1;
      } catch {
        return false;
      }
    };
    // Walk up from the element until the selector matches only it.
    const selectorFor = (el) => {
      if (el.id && unique(`#${CSS.escape(el.id)}`)) return `#${CSS.escape(el.id)}`;
      const parts = [];
      for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
        let part = n.tagName.toLowerCase();
        if (n.id && unique(`#${CSS.escape(n.id)}`)) {
          parts.unshift(`#${CSS.escape(n.id)}`);
          break;
        }
        const classes = [...n.classList].filter((c) => /^[a-z_-][\w-]*$/i.test(c) && c.length < 40).slice(0, 2);
        if (classes.length) part += classes.map((c) => `.${CSS.escape(c)}`).join("");
        const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(n) + 1})`;
        parts.unshift(part);
        if (unique(parts.join(" > "))) break;
      }
      return parts.join(" > ");
    };

    const show = (el) => {
      current = el;
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      tag.textContent = label(el);
      const above = r.top > 28;
      Object.assign(tag.style, { display: "block", left: `${Math.max(4, r.left)}px`, top: above ? `${r.top - 26}px` : `${Math.min(innerHeight - 26, r.bottom + 4)}px` });
    };
    const finish = (result) => {
      window.__eyepatchPick = undefined;
      shield.remove();
      box.remove();
      tag.remove();
      for (const [type, fn] of handlers) removeEventListener(type, fn, true);
      resolve(result);
    };
    const swallow = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const handlers = [
      ["mousemove", (e) => {
        const el = elementAt(e.clientX, e.clientY);
        if (el && el !== current) show(el);
      }],
      ["click", (e) => {
        swallow(e);
        const el = current ?? elementAt(e.clientX, e.clientY);
        if (!el) return;
        const clone = el.cloneNode(true);
        clone.querySelectorAll("script, style, svg").forEach((n) => (n.tagName === "svg" ? (n.innerHTML = "") : n.remove()));
        finish({
          selector: selectorFor(el),
          label: label(el),
          html: clone.outerHTML.slice(0, 3000),
          text: (el.innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 300),
        });
      }],
      ["keydown", (e) => {
        if (e.key !== "Escape") return;
        swallow(e);
        finish(null);
      }],
      ["scroll", () => current && show(current)],
      ["wheel", scrollUnder],
      ...["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick", "contextmenu"].map((t) => [t, swallow]),
    ];
    for (const [type, fn] of handlers) addEventListener(type, fn, { capture: true, passive: false }); // wheel is passive by default on window
    window.__eyepatchPick = finish;
  });
}

// ---------- browser tools (called by the agent) ----------

/** The tab a chat belongs to; its browser tools act on it. */
async function targetTab(tabId) {
  if (tabId == null) throw new Error("No tab given");
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new Error("This conversation's tab has been closed.");
  }
}

/** Origin + path, ignoring query and hash (tracking params, in-page anchors). */
function pageKey(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url ?? "";
  }
}

/** A note for the agent if its tab has navigated since the user's message. */
async function navigationWarning(tabId) {
  const before = urlAtMessage.get(tabId);
  if (tabId == null || !before) return undefined;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || pageKey(tab.url) === pageKey(before)) return undefined;
  return `Note: the user navigated this tab from ${before} to ${tab.url} since their message; this result is from the new page.`;
}

function userScriptsAvailable() {
  try {
    chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

// Chrome has no event for the "Allow User Scripts" toggle, so check while a
// side panel or the Options page is open (both ask for it).
let userScriptsOn = userScriptsAvailable();
function checkUserScripts() {
  const on = userScriptsAvailable();
  if (on === userScriptsOn) return;
  userScriptsOn = on;
  broadcastState();
  // Just turned on: have Agent Bridge send the mods again so they get registered.
  if (on) send({ type: "sync_mods" });
}
setInterval(() => (panels.size || optionsPages.size) && checkUserScripts(), 1000);

const USER_SCRIPTS_HELP =
  'User scripts are disabled. Open chrome://extensions, click "Details" on Eyepatch and turn on "Allow User Scripts".';

/** `target`: a tab id, or an injection target. */
async function inPage(target, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: typeof target === "number" ? { tabId: target } : target, func, args });
  return res?.result;
}

/** `promise`, or a rejection with `message` if it hasn't settled within `ms`. */
function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

/** The tab's viewport in CSS px, or null if it can't be read quickly. */
const viewportOf = (tabId) =>
  withTimeout(inPage(tabId, () => ({ width: window.innerWidth, height: window.innerHeight })), 3000, "timed out").catch(() => null);

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Scale a capture to CSS pixels (`cssWidth` wide), capped at the model's image
 * size: { base64, width, height, cssPxPerImagePx }.
 */
async function fitScreenshot(blob, cssWidth) {
  const bmp = await createImageBitmap(blob);
  const width = Math.min(bmp.width, cssWidth || bmp.width, MAX_SCREENSHOT_EDGE);
  const height = Math.round(bmp.height * (width / bmp.width));
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").drawImage(bmp, 0, 0, width, height);
  const out = await canvas.convertToBlob({ type: "image/png" });
  return { base64: await blobToBase64(out), width, height, cssPxPerImagePx: cssWidth ? cssWidth / width : null };
}

// The debugger, attached to a tab only while it's needed: for screenshots, to
// wake a frozen tab, and to hold a workspace at the user's viewport size (see
// matchViewport). Chrome shows "Eyepatch started debugging this browser" while
// any tab is attached, so it stays attached for a few seconds after a
// screenshot, letting a run of them share one bar instead of flashing it for
// each.
const DEBUGGER_LINGER_MS = 5000;
// A command Chrome doesn't answer in this long won't be answered: a capture of
// a tab Chrome isn't drawing waits forever.
const CDP_TIMEOUT_MS = 8000;
const debuggees = new Map(); // tab id -> { ready, timer, queue, pending }: see withDebugger
// Workspace tab id -> { width, height }: the user's viewport, which it's held at
// with the debugger attached until the turn ends. See matchViewport.
const heldViewports = new Map();
// Tabs whose debugger bar the user cancelled: don't attach again to hold their size.
const debuggerRefused = new Set();

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  // Closed, or the user clicked Cancel.
  debuggees.delete(tabId);
  heldViewports.delete(tabId);
  if (reason === "canceled_by_user") debuggerRefused.add(tabId);
});

/** Detach now, e.g. after a command that hung, so the next run starts clean. */
function detachDebugger(tabId) {
  const d = debuggees.get(tabId);
  if (d) clearTimeout(d.timer);
  debuggees.delete(tabId);
  heldViewports.delete(tabId);
  return chrome.debugger.detach({ tabId }).catch(() => {});
}

/** Run `fn(cdp)` with the debugger attached to the tab, one run per tab at a time. */
function withDebugger(tabId, fn) {
  let d = debuggees.get(tabId);
  if (!d) {
    const ready = chrome.debugger.attach({ tabId }, "1.3").catch((e) => {
      debuggees.delete(tabId);
      throw new Error(`Couldn't attach to the tab: ${String(e?.message ?? e).replace(/\.+$/, "")} (another extension may be debugging it).`);
    });
    debuggees.set(tabId, (d = { ready, timer: null, queue: Promise.resolve(), pending: 0 }));
  }
  clearTimeout(d.timer);
  d.pending++;
  const cdp = (method, params) =>
    withTimeout(chrome.debugger.sendCommand({ tabId }, method, params), CDP_TIMEOUT_MS, `Chrome didn't answer ${method} within ${CDP_TIMEOUT_MS / 1000} s`).catch((e) => {
      // Whatever it was stuck on would hold up every later run on this tab.
      if (/didn't answer/.test(e.message)) detachDebugger(tabId);
      throw e;
    });
  const run = d.queue.then(() => d.ready).then(() => fn(cdp));
  d.queue = run.catch(() => {});
  run
    .finally(() => {
      if (--d.pending || debuggees.get(tabId) !== d || heldViewports.has(tabId)) return;
      d.timer = setTimeout(() => detachDebugger(tabId), DEBUGGER_LINGER_MS);
    })
    .catch(() => {});
  return run;
}

/** The viewport override that holds a workspace at the user's size, or none. */
function restoreViewport(cdp, tabId) {
  const held = heldViewports.get(tabId);
  return held
    ? cdp("Emulation.setDeviceMetricsOverride", { ...held, deviceScaleFactor: 0, mobile: false })
    : cdp("Emulation.clearDeviceMetricsOverride");
}

/**
 * Screenshot the tab through the debugger, whether or not anyone is looking
 * at it: once per entry of `widths` (CSS px), with the viewport set to that
 * width the way DevTools' device toolbar does, so the page's media queries and
 * resize handlers see it; or, for a null entry, as it is. The viewport keeps
 * the tab's height, and gets its own width back right after.
 *
 * The agent never sends debugger commands of its own, only widths.
 */
async function debuggerScreenshots(tab, widths) {
  const size = heldViewports.get(tab.id) ?? (await viewportOf(tab.id));
  const ownWidth = size?.width ?? tab.width;
  const height = size?.height ?? tab.height ?? 800;
  // A hidden tab's timers run at most once a second, so give resize handlers
  // (often debounced with one) longer to lay the page out.
  const settle = tab.active ? 500 : 1100;
  try {
    return await withDebugger(tab.id, async (cdp) => {
      const shots = [];
      try {
        for (const width of widths) {
          if (width != null) {
            await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
            await new Promise((r) => setTimeout(r, settle));
          }
          const { data } = await cdp("Page.captureScreenshot", { format: "png" }).catch((e) => {
            throw new Error(/didn't answer/.test(e.message) ? `Chrome didn't draw the tab within ${CDP_TIMEOUT_MS / 1000} s.` : e.message);
          });
          const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
          const cssWidth = width ?? ownWidth;
          shots.push({ ...(await fitScreenshot(blob, cssWidth)), viewportWidth: cssWidth });
        }
      } finally {
        if (widths.some((w) => w != null)) await restoreViewport(cdp, tab.id).catch(() => {});
      }
      return shots;
    });
  } catch (e) {
    throw new Error(`Couldn't screenshot the tab: ${e?.message ?? e}`);
  }
}

// ---------- frozen tabs ----------
//
// Chrome freezes a tab it isn't showing: within seconds in a collapsed tab
// group, as a workspace is, and on macOS in a covered or minimized window. Its
// page then runs nothing, so every script Eyepatch injects waits until the tab
// is shown again, and so does a screenshot. A workspace is never shown, so from
// each page load on it holds a Web Lock, which Chrome doesn't freeze pages for.
// A tab that's frozen anyway (the user's, or a workspace between a load and its
// lock) is woken through the debugger.

/** Hold a Web Lock in the tab's page, so Chrome doesn't freeze it. */
function keepAwake(tabId) {
  const hold = () => {
    if (globalThis.__eyepatchAwake || !navigator.locks) return;
    globalThis.__eyepatchAwake = true;
    navigator.locks.request(`eyepatch-workspace-${crypto.randomUUID()}`, () => new Promise(() => {}));
  };
  return withTimeout(chrome.scripting.executeScript({ target: { tabId }, func: hold, injectImmediately: true }), 3000, "timed out").catch(() => {});
}

/** If Chrome froze the tab, wake it, so scripts can run there. */
async function wake(tab) {
  if (!tab.frozen) return;
  await withDebugger(tab.id, (cdp) => cdp("Page.setWebLifecycleState", { state: "active" })).catch((e) => {
    throw new Error(`The tab is frozen (Chrome froze it in the background) and couldn't be woken: ${e?.message ?? e}`);
  });
}

// ---------- the agent's workspace tab ----------
//
// While an agent works, its browser tools act on a workspace: a tab of its
// own, loaded from the page the user's message was about and kept in a
// collapsed "Eyepatch" tab group. It reloads, navigates and resizes there, so
// the user can keep using their tab; they can also read the user's tab
// ({ tab: "user" }), which only they navigate. The workspace closes when the
// turn ends, and the user's tab then reloads if the agent changed a script
// that runs on it.

const WORKSPACE_GROUP = "Eyepatch";
const workspaces = new Map(); // chat tab id -> { tabId, ready: Promise }
const pendingReloads = new Map(); // chat tab id -> page key of the page to reload when the turn ends

// Workspaces outlive a service worker restart only as orphans: close them.
chrome.storage.session.get("workspaceTabs").then(({ workspaceTabs }) => {
  for (const id of workspaceTabs ?? []) chrome.tabs.remove(id).catch(() => {});
  chrome.storage.session.set({ workspaceTabs: [] });
});
function saveWorkspaces() {
  const ids = [...workspaces.values()].map((w) => w.tabId).filter((id) => id != null);
  chrome.storage.session.set({ workspaceTabs: ids }).catch(() => {});
}

const isWorkspace = (tabId) => [...workspaces.values()].some((w) => w.tabId === tabId);

/** The user closed a workspace tab: the next tool call makes another. */
function forgetWorkspaceTab(tabId) {
  for (const [chatTab, w] of workspaces) if (w.tabId === tabId) workspaces.delete(chatTab);
  saveWorkspaces();
}

/**
 * The chat's workspace tab, made (and loaded) on first use. Pages Eyepatch
 * can't run mods on (chrome://, the Web Store) have none: there the tools act
 * on the user's tab, as they would read it anyway.
 */
async function workspaceTab(chatTabId) {
  const existing = workspaces.get(chatTabId);
  if (existing) {
    await existing.ready;
    if (await chrome.tabs.get(existing.tabId).catch(() => null)) return existing.tabId;
    workspaces.delete(chatTabId);
  }
  const chatTab = await targetTab(chatTabId);
  const url = urlAtMessage.get(chatTabId) ?? chatTab.url;
  if (!/^https?:/.test(url ?? "")) return chatTabId;
  const w = { tabId: null, ready: null };
  w.ready = (async () => {
    // Blank first, so it's known as a workspace before its page starts loading
    // (console capture starts with the load).
    // Right after the user's tab, unless its window can't take tabs (a popup).
    const create = (where) => chrome.tabs.create({ url: "about:blank", active: false, ...where });
    const tab = await create({ windowId: chatTab.windowId, index: chatTab.index + 1, openerTabId: chatTab.id }).catch(() => create({}));
    w.tabId = tab.id;
    saveWorkspaces();
    const load = () => loadAndWait(tab.id, () => chrome.tabs.update(tab.id, { url }));
    const loaded = load();
    await groupWorkspace(tab).catch((e) => console.warn("[eyepatch] workspace group:", e));
    await loaded;
    // Chrome can unload a blank tab it collapses into a group before its
    // page starts loading, dropping the navigation.
    if ((await chrome.tabs.get(tab.id)).url === "about:blank") await load();
  })();
  workspaces.set(chatTabId, w);
  try {
    await w.ready;
  } catch (e) {
    workspaces.delete(chatTabId);
    throw new Error(`Couldn't open a workspace tab: ${e?.message ?? e}`);
  }
  return w.tabId;
}

/**
 * Put a workspace in a collapsed "Eyepatch" group of its own, where tab groups
 * exist, so it stays beside the user's tab (one group for all would gather
 * every chat's workspace wherever the first one was).
 */
async function groupWorkspace(tab) {
  if (!chrome.tabGroups) return;
  const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(groupId, { title: WORKSPACE_GROUP, color: "grey", collapsed: true });
}

function closeWorkspace(chatTabId) {
  const w = workspaces.get(chatTabId);
  if (!w) return;
  workspaces.delete(chatTabId);
  saveWorkspaces();
  w.ready.finally(() => w.tabId != null && chrome.tabs.remove(w.tabId).catch(() => {}));
}

/**
 * The chat's turn ended: close its workspace, and reload the user's tab if the
 * agent changed scripts that run on it (and it's still on that page). Waits a
 * moment, as the agent's last edit can arrive just after the turn ends; if the
 * next turn has started by then (a queued message), it's left to that one.
 */
async function workspaceTurnEnded(chatTabId) {
  await new Promise((r) => setTimeout(r, 1000));
  await modsSynced.catch(() => {});
  if (chats.get(chatTabId)?.busy) return;
  closeWorkspace(chatTabId);
  const page = pendingReloads.get(chatTabId);
  pendingReloads.delete(chatTabId);
  const tab = page && (await chrome.tabs.get(chatTabId).catch(() => null));
  if (tab?.url && pageKey(tab.url) === page) await reloadAndWait(chatTabId);
}

/**
 * The tab a tool acts on: the workspace, or with `tab: "user"`, the user's.
 * Woken if Chrome froze it, and a workspace laid out at the user's size.
 * Asks the user first if it's on a site this chat may not use yet; then
 * `tab.target` is the document that was checked, so that nothing runs in one
 * the tab has moved on to since.
 */
async function toolTab(chatTabId, which) {
  return allowedTab(chatTabId, await rawToolTab(chatTabId, which));
}

async function allowedTab(chatTabId, tab) {
  for (let tries = 0; tries < 5; tries++) {
    await siteAccess.check(chatTabId, tab.url);
    tab = await targetTab(tab.id);
    if (!/^(https?|file|blob):/.test(tab.url)) return { ...tab, target: { tabId: tab.id } };
    let doc;
    try {
      [doc] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => location.href, injectImmediately: true });
    } catch (e) {
      // Pages no extension may run scripts in (the Web Store, an error page):
      // the tool can still take a screenshot, or says why it can't.
      if (/cannot be scripted|cannot access|error page/i.test(e.message)) return { ...tab, target: { tabId: tab.id } };
    }
    if (doc?.documentId && siteAccess.mayUse(chatTabId, doc.result)) return { ...tab, target: { tabId: tab.id, documentIds: [doc.documentId] } };
    tab = { ...tab, url: doc?.result ?? tab.url };
  }
  throw new Error("The page keeps moving to other sites.");
}

async function rawToolTab(chatTabId, which) {
  const tab = await targetTab(which === "user" ? chatTabId : await workspaceTab(chatTabId));
  if (tab.frozen) {
    await wake(tab);
    if (tab.id !== chatTabId) await keepAwake(tab.id);
  }
  if (tab.id !== chatTabId) await matchViewport(tab.id, chatTabId);
  return tab;
}

/**
 * Lay the workspace out at the user's viewport size, so what the agent reads
 * and sees there is what the user would. A background tab keeps the size it
 * was opened at, while the user's changes with the window or the side panel;
 * Chrome has no way to resize one tab, so when their widths differ the
 * workspace is held at the user's size through the debugger (with its bar)
 * until the turn ends, or the user's tab is its size again. (Heights alone
 * aren't worth that: they also change while Chrome shows a bar, the
 * debugger's own included, which only the tab in front makes room for.)
 */
async function matchViewport(workspaceId, chatTabId) {
  if (debuggerRefused.has(workspaceId)) return;
  const [ws, user] = await Promise.all([chrome.tabs.get(workspaceId), chrome.tabs.get(chatTabId)]).catch(() => []);
  if (!ws?.width || !user?.width) return;
  const want = ws.width === user.width ? null : { width: user.width, height: user.height };
  const held = heldViewports.get(workspaceId);
  if (!want && !held) return;
  if (want && held?.width === want.width && held.height === want.height) return;
  if (want) heldViewports.set(workspaceId, want);
  else heldViewports.delete(workspaceId);
  await withDebugger(workspaceId, (cdp) => restoreViewport(cdp, workspaceId)).catch((e) => {
    heldViewports.delete(workspaceId);
    console.warn("[eyepatch] workspace size:", e);
  });
}

async function capture(tab, { tab: which, widths }) {
  if (which === "user" && widths?.length) throw new Error("widths only work in the workspace: they'd resize the user's tab. Leave out tab.");
  // In front: capture what's on screen, with no debugger (and so no bar).
  // Otherwise, or at other widths, through the debugger, which can capture
  // a tab nobody is looking at.
  if (widths?.length || !tab.active) return { shots: await debuggerScreenshots(tab, widths?.length ? widths : [null]) };
  // (Chrome can refuse, e.g. for a minimized window.)
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(() => null);
  if (!dataUrl) return { shots: await debuggerScreenshots(tab, [null]) };
  // Capture is in device pixels (2x on Retina). Scale to CSS pixels so image
  // coordinates match getBoundingClientRect, capped at the model's image size.
  const cssWidth = (await inPage(tab.target, () => window.innerWidth).catch(() => null)) ?? tab.width;
  return { ...(await fitScreenshot(await (await fetch(dataUrl)).blob(), cssWidth)), viewportWidth: cssWidth };
}

const tools = {
  // Only Agent Bridge can request this after the user accepts the preview.
  // Keep the form separate from the agent's workspace and the original tab.
  async open_feedback({ tabId, message }) {
    const url = feedbackUrl();
    const tab = await openBeside(tabId, "about:blank");
    await loadAndWait(tab.id, () => chrome.tabs.update(tab.id, { url }));
    const filled = await inPage(tab.id, (expected, draft) => {
      if (location.href !== expected) return false;
      const field = document.querySelector("#form textarea[name=message]");
      if (!field || field.value || draft.length > field.maxLength) return false;
      field.value = draft;
      field.focus();
      return true;
    }, [url, message]);
    if (!filled) throw new Error("Couldn't fill the feedback form. Nothing sent. Don't retry automatically.");
    return "Draft opened for the user to edit. Nothing sent. Only the user should press Send.";
  },

  async get_tab({ tabId }) {
    const tab = await targetTab(tabId);
    const before = urlAtMessage.get(tabId) ?? null;
    const w = workspaces.get(tabId);
    const ws = w?.tabId != null && (await chrome.tabs.get(w.tabId).catch(() => null));
    // Of a page on a site this chat may not use, only the site.
    const shown = (t) => (siteAccess.mayUse(tabId, t.url) ? { url: t.url, title: t.title } : { url: `${new URL(t.url).origin}/…`, title: "(this chat hasn't been allowed to use this site)" });
    return {
      user: {
        ...shown(tab),
        status: tab.status,
        urlAtMessage: before,
        navigatedSinceMessage: before != null && pageKey(tab.url) !== pageKey(before),
        userIsViewingIt: tab.active,
      },
      workspace: ws ? { ...shown(ws), status: ws.status } : "not open yet: the first tool call that uses it opens it at urlAtMessage",
    };
  },

  async get_page_content({ tabId, tab: which, selector, format = "html", maxChars = 30000 }) {
    const tab = await toolTab(tabId, which);
    return inPage(
      tab.target,
      (selector, format, maxChars) => {
        const el = selector ? document.querySelector(selector) : document.body;
        if (!el) return { error: `No element matches ${selector}` };
        let content;
        if (format === "text") {
          content = el.innerText;
        } else {
          const clone = el.cloneNode(true);
          clone.querySelectorAll("script, style, noscript, link[rel=stylesheet]").forEach((n) => n.remove());
          clone.querySelectorAll("svg").forEach((n) => (n.innerHTML = ""));
          for (const n of [clone, ...clone.querySelectorAll("*")]) {
            for (const a of [...n.attributes]) {
              if (a.value.length > 200) n.setAttribute(a.name, a.value.slice(0, 200) + "…");
            }
          }
          content = clone.outerHTML;
        }
        return {
          length: content.length,
          truncated: content.length > maxChars,
          content: content.slice(0, maxChars),
        };
      },
      [selector ?? null, format, maxChars],
    );
  },

  async query_selector_all({ tabId, tab: which, selector, limit = 20 }) {
    const tab = await toolTab(tabId, which);
    return inPage(
      tab.target,
      (selector, limit) => {
        const all = [...document.querySelectorAll(selector)];
        return {
          total: all.length,
          elements: all.slice(0, limit).map((el) => {
            const r = el.getBoundingClientRect();
            return {
              tag: el.tagName.toLowerCase(),
              id: el.id || undefined,
              classes: [...el.classList],
              attributes: Object.fromEntries(
                [...el.attributes]
                  .filter((a) => a.name.startsWith("data-") || a.name.startsWith("aria-") || a.name === "role")
                  .map((a) => [a.name, a.value.slice(0, 100)]),
              ),
              text: (el.innerText ?? "").trim().slice(0, 150),
              visible: r.width > 0 && r.height > 0,
              html: el.outerHTML.slice(0, 300),
            };
          }),
        };
      },
      [selector, limit],
    );
  },

  async run_js({ tabId, tab: which, code, world = "isolated" }) {
    if (!userScriptsAvailable()) throw new Error(USER_SCRIPTS_HELP);
    const tab = await toolTab(tabId, which);
    const [res] = await chrome.userScripts.execute({
      target: tab.target,
      js: [{ code }],
      world: world === "main" ? "MAIN" : "USER_SCRIPT",
    });
    if (res?.error) throw new Error(res.error);
    return res?.result === undefined ? "undefined" : res.result;
  },

  async screenshot(params) {
    const tab = await toolTab(params.tabId, params.tab);
    const shot = await capture(tab, params);
    // The page may have changed before the capture.
    await siteAccess.check(params.tabId, (await targetTab(tab.id)).url);
    return shot;
  },

  async get_console_logs({ tabId, tab: which, limit = 50, levels }) {
    if (!userScriptsAvailable()) throw new Error(USER_SCRIPTS_HELP);
    const tab = await toolTab(tabId, which);
    const read = `(() => { const b = globalThis.__eyepatchConsole; return b ? b.slice() : null; })()`;
    const entries = [];
    let installed = false;
    for (const world of captureWorlds(tab.url)) {
      const [res] = await chrome.userScripts.execute({ target: tab.target, js: [{ code: read }], ...world });
      if (Array.isArray(res?.result)) entries.push(...res.result);
      else {
        await chrome.userScripts.execute({ target: tab.target, js: [{ code: captureCode(world) }], ...world, injectImmediately: true });
        installed = true;
      }
    }
    const wanted = levels?.length ? entries.filter((e) => levels.includes(e.level)) : entries;
    wanted.sort((a, b) => a.t - b.t);
    return {
      note: installed
        ? "Console capture was not active on this page and has been started now. Call reload_tab and then get_console_logs again to see messages from page load."
        : undefined,
      total: wanted.length,
      entries: wanted.slice(-limit).map((e) => ({ ...e, t: new Date(e.t).toISOString().slice(11, 23) })),
    };
  },

  async apply_mods({ mods, changed, byUser, reloadTabs }) {
    // The tabs whose agent made these changes; a hand edit has none.
    for (const tabId of reloadTabs ?? []) for (const id of changed ?? []) turnMods.get(tabId)?.add(id);
    await applyMods(mods, changed ?? [], { byUser: byUser ?? [], reloadTabs: reloadTabs ?? null });
    return { errors: modErrors };
  },

  async reload_tab({ tabId }) {
    const tab = await toolTab(tabId);
    await reloadAndWait(tab.id);
    return "reloaded";
  },

  async navigate({ tabId, url }) {
    let target;
    try {
      target = new URL(url);
    } catch {
      throw new Error(`Not a URL: ${url}`);
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("Only http and https pages can be opened.");
    // Asks about where it lands, once, rather than about each redirect on the
    // way. (Asking before it loads would protect nothing: a page the agent
    // may use can open the same address.)
    const tab = await rawToolTab(tabId);
    await loadAndWait(tab.id, () => chrome.tabs.update(tab.id, { url: target.href }));
    const now = await allowedTab(tabId, await targetTab(tab.id)).catch(async (e) => {
      // Not allowed: back to the page the chat is about.
      const back = urlAtMessage.get(tabId) ?? tab.url;
      if (tab.id !== tabId && siteAccess.mayUse(tabId, back)) await loadAndWait(tab.id, () => chrome.tabs.update(tab.id, { url: back }));
      throw e;
    });
    // On a page Eyepatch has no workspace for, the agent moved the user's tab
    // on purpose: later results shouldn't warn that it navigated.
    if (now.id === tabId) urlAtMessage.set(tab.id, now.url);
    return { url: now.url, title: now.title, status: now.status };
  },
};

/** Whether a tool's result is about the user's tab, so their navigating it matters. */
const aboutUserTab = (method, params) =>
  params?.tab === "user" || (params?.tabId != null && !workspaces.has(params.tabId) && !["apply_mods", "get_tab", "ask_user", "open_feedback"].includes(method));

async function runTool({ id, method, params }) {
  const tabId = params?.tabId;
  const forAgent = tabId != null && method !== "open_feedback";
  if (forAgent) {
    if (!activeCalls.has(tabId)) activeCalls.set(tabId, new Set());
    activeCalls.get(tabId).add(id);
  }
  try {
    const fn = tools[method];
    if (!fn) throw new Error(`Unknown browser method ${method}`);
    if (forAgent) {
      await siteAccess.modsAnswered(tabId);
    }
    const result = await fn(params ?? {});
    const moved = aboutUserTab(method, params) ? await navigationWarning(tabId) : undefined;
    const warning = [forAgent && siteAccess.takeNote(tabId), moved].filter(Boolean).join("\n") || undefined;
    send({ type: "tool_result", id, result, warning });
  } catch (e) {
    // Navigation often explains the failure (e.g. the tab is now on chrome://).
    const warning = aboutUserTab(method, params) ? await navigationWarning(params?.tabId).catch(() => undefined) : undefined;
    send({ type: "tool_result", id, error: [warning, String(e?.message ?? e)].filter(Boolean).join("\n") });
  } finally {
    activeCalls.get(tabId)?.delete(id);
  }
}

function reloadAndWait(tabId, timeoutMs) {
  return loadAndWait(tabId, () => chrome.tabs.reload(tabId), timeoutMs);
}

/** Start a load in the tab (reload or navigate) and resolve once it completes, or after the timeout. */
function loadAndWait(tabId, start, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    function listener(id, info, tab) {
      // (A tab opened blank finishes loading that first.)
      if (id === tabId && ((info.status === "complete" && tab.url !== "about:blank") || info.status === "unloaded")) done();
    }
    chrome.tabs.onUpdated.addListener(listener);
    Promise.resolve(start()).catch(done);
  });
}

// ---------- mods -> user scripts ----------

/**
 * The JS worlds to capture console output from in a page: the page's own, the
 * one run_js uses, and each userscript's (see worldIdOf). Each has its own
 * globals and console.
 */
function captureWorlds(url) {
  const worlds = [{ world: "MAIN" }, { world: "USER_SCRIPT" }];
  for (const mod of lastMods.values()) {
    if (mod.kind === "js" && mod.world !== "main" && mod.enabled && !mod.error && url && modApplies(mod, url)) {
      worlds.push({ world: "USER_SCRIPT", worldId: worldIdOf(mod.id) });
    }
  }
  return worlds;
}

/** Console capture for one JS world (from captureWorlds). Read back by get_console_logs. */
function captureCode({ world, worldId }) {
  const source = world === "MAIN" ? { world: "page" } : { world: "mods", ...(worldId && { mod: worldId.slice("mod:".length) }) };
  return `(() => {
  if (globalThis.__eyepatchConsole) return;
  const buf = (globalThis.__eyepatchConsole = []);
  const fmt = (a) => {
    try {
      if (a instanceof Error) return a.stack || String(a);
      if (a && typeof a === "object") return JSON.stringify(a);
    } catch {}
    return String(a);
  };
  const push = (level, args) => {
    buf.push({ t: Date.now(), ...${JSON.stringify(source)}, level, text: args.map(fmt).join(" ").slice(0, 2000) });
    if (buf.length > 300) buf.shift();
  };
  for (const level of ["error", "warn", "log", "info"]) {
    const orig = console[level];
    console[level] = function (...args) {
      push(level, args);
      return orig.apply(this, args);
    };
  }
  addEventListener("error", (e) => push("uncaught", [e.error || e.message]));
  addEventListener("unhandledrejection", (e) => push("unhandledrejection", [e.reason]));
})();`;
}

/**
 * Capture console output in a chat's tab (every world). Only chat tabs: the
 * wrapper puts our code on the stack of every console.error, so Chrome files
 * the page's own errors under Eyepatch.
 */
async function startCapture(tabId, url) {
  if (!userScriptsAvailable()) return;
  url ??= (await chrome.tabs.get(tabId).catch(() => null))?.url;
  for (const world of captureWorlds(url)) {
    chrome.userScripts
      .execute({ target: { tabId }, js: [{ code: captureCode(world) }], ...world, injectImmediately: true })
      .catch(() => {}); // e.g. chrome:// pages
  }
}

async function tabsMatching(mod) {
  try {
    return (await chrome.tabs.query({ url: mod.matches })).filter((t) => t.url && modApplies(mod, t.url));
  } catch {
    return [];
  }
}

/**
 * Register mods as user scripts and apply changes to open tabs: CSS hot-swaps
 * everywhere; other changes reload `reloadTabs` (the tabs whose agent made
 * them), or every matching tab when that's null. `byUser` are the changed
 * mods the user installed or updated. `sites`: only those were just allowed,
 * so only tabs on them need to change.
 */
function applyMods(mods, changed, options = {}) {
  // One at a time. No mods given: the latest, again.
  return (modsSynced = modsSynced.catch(() => {}).then(() => syncMods((sentMods = mods ?? sentMods), changed, options)));
}

async function syncMods(mods, changed, { byUser = [], reloadTabs = null, sites = null }) {
  mods = await siteAccess.gate(mods, { changed, byUser, reloadTabs });
  modList = mods.map(({ js, sections, requires, resources, info, ...m }) => m);
  // Registered here if they're on, so checkUserScripts needn't ask for the
  // mods again (that would reload every tab they run in).
  userScriptsOn = userScriptsAvailable();
  if (!userScriptsOn) {
    broadcastState();
    return;
  }
  // Lets mods' report scripts message the extension.
  await chrome.userScripts.configureWorld({ messaging: true, csp: WORLD_CSP }).catch((e) => console.warn("[eyepatch] configureWorld:", e));
  const existing = await chrome.userScripts.getScripts();
  const ours = existing.filter((s) => s.id.startsWith("mod:")).map((s) => s.id);
  if (ours.length) await chrome.userScripts.unregister({ ids: ours });

  tokenFor = await gm.setMods(mods);
  const version = chrome.runtime.getManifest().version;
  modErrors = {};
  for (const mod of mods) {
    if (mod.error) {
      modErrors[mod.id] = mod.error;
      continue;
    }
    // Register per mod so one bad match pattern doesn't block the rest.
    const scripts = scriptsFor(mod, version, tokenFor(mod.id), usesStorage(mod) ? await gm.readValues(mod.id) : undefined, gm.channelFor(mod.id));
    if (!scripts.length) continue;
    try {
      // The GM API messages the extension from the mod's own world.
      if (mod.kind === "js" && mod.world !== "main") await chrome.userScripts.configureWorld({ worldId: worldIdOf(mod.id), messaging: true, csp: WORLD_CSP });
      await chrome.userScripts.register(scripts);
    } catch (e) {
      modErrors[mod.id] = String(e?.message ?? e);
    }
  }

  // Apply changes to open tabs: styles hot-swap, scripts reload.
  const next = new Map(mods.map((m) => [m.id, m]));
  const live = (m) => m && !m.error && m.enabled;
  const toReload = new Set();
  const hotSwaps = [];
  for (const id of changed) {
    const before = lastMods.get(id);
    const after = next.get(id);
    const isStyle = (m) => !m || m.kind === "css";
    if (isStyle(before) && isStyle(after)) {
      // Update the styles wherever the mod applied or now applies; turning
      // one on or off needs no reload either.
      const tabs = new Map();
      for (const m of [before, after]) if (live(m)) for (const t of await tabsMatching(m)) tabs.set(t.id, t);
      if (live(before) && !live(after)) for (const t of tabs.values()) forgetModRan(t.id, id);
      const code = live(after) ? cssCode(after) : removeCssCode(id);
      for (const t of tabs.values()) {
        hotSwaps.push(chrome.userScripts.execute({ target: { tabId: t.id, allFrames: true }, js: [{ code }] }).catch(() => {}));
        if (live(after) && !live(before)) hotSwaps.push(chrome.userScripts.execute({ target: { tabId: t.id }, js: [{ code: reportCode(after) }] }).catch(() => {}));
      }
    } else {
      const targets = reloadTabs && [...reloadTabs, ...reloadTabs.map((t) => workspaces.get(t)?.tabId).filter((t) => t != null)];
      for (const m of [before, after]) {
        if (!m?.matches?.length) continue;
        for (const t of await tabsMatching(m)) {
          if (targets && !targets.includes(t.id)) continue;
          if (sites && before && modApplies(before, t.url) && String(before.connects) === String(after?.connects)) continue;
          toReload.add(t.id);
        }
      }
    }
  }
  if (!countedOpenTabs) {
    countedOpenTabs = true;
    await countModsInOpenTabs(mods);
  }

  // While an agent works, its own changes reach the user's tab when its turn
  // ends (workspaceTurnEnded), not in the middle of whatever they're doing;
  // the agent checks them in its workspace.
  for (const tabId of reloadTabs ?? []) {
    if (!toReload.has(tabId) || !chats.get(tabId)?.busy) continue;
    toReload.delete(tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url) pendingReloads.set(tabId, pageKey(tab.url));
  }

  // Resolve only once changes are visible, so the agent's next tool call
  // (which Agent Bridge holds until this returns) sees the new page.
  lastMods = next;
  await Promise.all([...hotSwaps, ...[...toReload].map((tabId) => reloadAndWait(tabId))]);
  broadcastState();
  for (const [id, error] of Object.entries(modErrors)) {
    if (!changed.includes(id)) continue;
    for (const tabId of reloadTabs ?? panels.keys()) record(tabId, { type: "error", message: `Mod "${id}": ${error}` });
  }
}


// ---------- attention: notifications + toolbar badge ----------
// Agents keep working with the side panel closed or another tab in front.
// When one finishes or needs the user, and the user isn't watching that
// tab's panel, notify them. Each tab's toolbar badge shows its own state.

const panelVisible = new Map(); // port -> whether that panel is visible
const attention = new Map(); // tab id -> { permissions: Set, unseenTurnEnd, finalText }
const notificationTabs = new Map(); // notification id -> tab id

function attentionFor(tabId) {
  let a = attention.get(tabId);
  if (!a) attention.set(tabId, (a = { permissions: new Set(), unseenTurnEnd: false, finalText: "" }));
  return a;
}

/** Whether the user is looking at this tab's side panel right now. */
async function userIsWatching(tabId) {
  if (![...(panels.get(tabId) ?? [])].some((p) => panelVisible.get(p))) return false;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.active) return false;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  return Boolean(win?.focused);
}

async function notify(tabId, id, { title, message, sticky = false }) {
  if (await userIsWatching(tabId)) return;
  notificationTabs.set(id, tabId);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  chrome.notifications.create(id, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message: message || " ",
    contextMessage: tab?.title ? clip(tab.title, 60) : undefined,
    requireInteraction: sticky,
    priority: sticky ? 2 : 0,
  });
}

function clearNotification(id) {
  notificationTabs.delete(id);
  chrome.notifications.clear(id).catch(() => {});
}

/** Bring a chat's tab forward with its side panel open. */
function focusConversation(tabId) {
  // sidePanel.open needs the click's user gesture, which ends at the first
  // await, so open the panel before anything else.
  chrome.sidePanel.setOptions({ tabId, path: `sidepanel.html?tab=${tabId}`, enabled: true });
  chrome.sidePanel.open({ tabId }).catch((e) => console.warn("[eyepatch] open panel:", e));
  chrome.tabs
    .update(tabId, { active: true })
    .then((tab) => chrome.windows.update(tab.windowId, { focused: true }))
    .catch(() => {});
}

chrome.notifications.onClicked.addListener((id) => {
  const tabId = notificationTabs.get(id);
  clearNotification(id);
  if (tabId != null) focusConversation(tabId);
});
chrome.notifications.onClosed.addListener((id) => notificationTabs.delete(id));

const clip = (s, n = 180) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

async function attend(tabId, event) {
  const a = attentionFor(tabId);
  switch (event.type) {
    case "user_message":
      a.finalText = "";
      a.unseenTurnEnd = false;
      break;
    case "session_update": {
      const u = event.update;
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") a.finalText += u.content.text;
      else if (u.sessionUpdate === "tool_call") a.finalText = "";
      return;
    }
    case "permission_request": {
      a.permissions.add(event.id);
      const title = event.toolCall?.title ? toolTitle(event.toolCall).replace(/`/g, "") : "";
      await notify(tabId, `perm:${event.id}`, isQuestionRequest(event)
        ? { title: "The agent has a question", message: clip(title), sticky: true }
        : { title: "Eyepatch needs your permission", message: clip(title || "The agent wants to run a tool"), sticky: true });
      break;
    }
    case "question":
      a.permissions.add(event.id);
      await notify(tabId, `perm:${event.id}`, { title: "The agent has a question", message: clip(event.questions?.[0]?.question), sticky: true });
      break;
    case "permission_resolved":
    case "question_resolved":
      a.permissions.delete(event.id);
      clearNotification(`perm:${event.id}`);
      break;
    case "turn_end": {
      if (event.stopReason === "cancelled") break; // the user stopped it; they know
      a.unseenTurnEnd = !(await userIsWatching(tabId));
      const failed = event.stopReason === "error" || event.stopReason === "refusal";
      await notify(tabId, `done:${tabId}:${Date.now()}`, {
        title: failed ? "Eyepatch stopped with an error" : "Eyepatch is done",
        message: clip(a.finalText) || (failed ? "Open the side panel for details." : "The agent finished its turn."),
      });
      break;
    }
    default:
      return;
  }
  updateBadge(tabId);
}

// Chrome draws the badge; one set of colors works on light and dark toolbars.
const BADGE = {
  needsYou: ["!", "#D93025"],
  working: ["•••", "#1A73E8"],
  done: ["✓", "#188038"],
  mods: [null, "#5F6368"],
};

function updateBadge(tabId) {
  const a = attention.get(tabId);
  const waiting = a?.permissions.size;
  let badge = ["", BADGE.mods[1]];
  if (waiting) badge = BADGE.needsYou;
  else if (chats.get(tabId)?.busy) badge = BADGE.working;
  else if (a?.unseenTurnEnd) badge = BADGE.done;
  else if (modsRan.get(tabId)?.ids.size) badge = [String(modsRan.get(tabId).ids.size), BADGE.mods[1]];
  const [text, color] = badge;
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  chrome.action.setBadgeTextColor({ tabId, color: "#FFFFFF" }).catch(() => {});
}

// The toolbar icon is black; on a dark toolbar use the white one. Pages report
// Chrome's color scheme (the service worker can't see it).
async function setToolbarIcon(dark) {
  if (dark == null) dark = (await chrome.storage.local.get("darkToolbar")).darkToolbar ?? false;
  else chrome.storage.local.set({ darkToolbar: dark });
  const suffix = dark ? "-dark" : "";
  chrome.action.setIcon({ path: { 16: `icons/icon16${suffix}.png`, 32: `icons/icon32${suffix}.png` } }).catch(() => {});
}
setToolbarIcon();

// ---------- mods running in each tab ----------
// Each enabled mod has a tiny script that reports when it runs in a page, so
// the toolbar badge can count them without the extension looking at tabs.

const modsRan = new Map(); // tab id -> { documentId, ids: Set of mod ids }

// The service worker can restart; keep the counts across that.
const modsRanLoaded = chrome.storage.session
  .get("modsRan")
  .then(({ modsRan: saved }) => {
    for (const [tabId, r] of Object.entries(saved ?? {})) {
      if (!modsRan.has(Number(tabId))) modsRan.set(Number(tabId), { documentId: r.documentId, ids: new Set(r.ids) });
    }
  })
  .catch(() => {});

function saveModsRan() {
  const out = {};
  for (const [tabId, r] of modsRan) out[tabId] = { documentId: r.documentId, ids: [...r.ids] };
  chrome.storage.session.set({ modsRan: out }).catch(() => {});
}

function forgetModsRan(tabId) {
  if (modsRan.delete(tabId)) saveModsRan();
}

/** A mod stopped running in a tab without a reload (a style turned off). */
function forgetModRan(tabId, modId) {
  if (!modsRan.get(tabId)?.ids.delete(modId)) return;
  saveModsRan();
  updateBadge(tabId);
}

// Where each mod last ran (an origin, e.g. https://en.wikipedia.org), so
// Settings can show the icon of a page it ran on: a mod's site is often a
// bare domain (wikipedia.org) that Chrome has no icon for.
const modPages = chrome.storage.local.get("modPages").then(({ modPages: saved }) => saved ?? {});
async function rememberModPage(modId, url) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return;
  }
  const pages = await modPages;
  if (pages[modId] === origin) return;
  pages[modId] = origin;
  chrome.storage.local.set({ modPages: pages }).catch(() => {});
}

chrome.runtime.onUserScriptMessage?.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "gm") return gm.onMessage(msg, sender, sendResponse);
  const tabId = sender.tab?.id;
  if (msg?.type !== "mod_ran" || typeof msg.id !== "string" || tabId == null || sender.frameId !== 0) return;
  void modsRanLoaded.then(() => {
    let r = modsRan.get(tabId);
    if (!r || r.documentId !== sender.documentId) modsRan.set(tabId, (r = { documentId: sender.documentId, ids: new Set() }));
    r.ids.add(msg.id);
    saveModsRan();
    rememberModPage(msg.id, sender.url ?? sender.tab?.url);
    updateBadge(tabId);
  });
});

chrome.runtime.onUserScriptConnect?.addListener((port) => gm.onConnect(port));

/** A mod's stored values changed: register its script with them, for new pages. */
async function updateModValues(modId, values) {
  const mod = lastMods.get(modId);
  if (!mod || mod.error || !mod.enabled || !userScriptsAvailable()) return;
  const js = scriptsFor(mod, chrome.runtime.getManifest().version, tokenFor(modId), values, gm.channelFor(modId)).find((s) => s.id.endsWith(":js"));
  if (js) await chrome.userScripts.update([js]).catch((e) => console.warn(`[eyepatch] ${modId}:`, e));
}

/**
 * A tab finished loading. If it's on a new page, the mods that reported from
 * the old one (and its menu commands) are stale.
 */
async function checkPage(tabId) {
  await modsRanLoaded;
  const r = modsRan.get(tabId);
  const commands = gm.menusFor(tabId).length;
  if (!r && !commands) return;
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: () => 0 }).catch(() => []);
  if (commands) gm.pruneMenus(tabId, res?.documentId);
  if (!r || res?.documentId === r.documentId) return;
  forgetModsRan(tabId);
  updateBadge(tabId);
}

let countedOpenTabs = false;

/**
 * Pages loaded before the extension (re)started have mods running but never
 * reported them. Have each running mod report from the tabs it applies to.
 */
async function countModsInOpenTabs(mods) {
  await modsRanLoaded;
  for (const mod of mods) {
    if (mod.error || !mod.enabled) continue;
    for (const tab of await tabsMatching(mod)) {
      if (!tab.url || !modApplies(mod, tab.url) || modsRan.get(tab.id)?.ids.has(mod.id)) continue;
      chrome.userScripts.execute({ target: { tabId: tab.id }, js: [{ code: reportCode(mod) }] }).catch(() => {});
    }
  }
}

// ---------- installing userscripts from the web ----------
// Chrome downloads .user.js / .user.css URLs instead of showing them, so
// opening one (e.g. Greasy Fork's Install button) is redirected to Settings,
// which offers to install it, as userscript managers do. Settings is only
// reachable this way through its dynamic URL (web_accessible_resources).

const INSTALL_RULE_ID = 1;

async function interceptInstalls() {
  const install = chrome.runtime.getURL("options.html?install=");
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [INSTALL_RULE_ID],
    addRules: [
      {
        id: INSTALL_RULE_ID,
        condition: { regexFilter: "^https?://[^?#]*\\.user\\.(js|css)(\\?.*)?$", resourceTypes: ["main_frame"] },
        action: { type: "redirect", redirect: { regexSubstitution: `${install}\\0` } },
      },
    ],
  });
}
interceptInstalls().catch((e) => console.warn("[eyepatch] install links:", e));

// ---------- post-turn cards (see rating.js) ----------

let activeCard = null;

const feedbackUrl = () => `${rating.FEEDBACK_URL}?v=${chrome.runtime.getManifest().version}`;

async function afterTurn(tabId, stopReason) {
  // Kept in turnMods until the next message: the agent's last edit can reach us just after the turn ends.
  const changed = turnMods.get(tabId) ?? new Set();
  await new Promise((r) => setTimeout(r, 1000));
  await modsSynced.catch(() => {});
  const outcome = rating.judgeTurn({ stopReason, changed, mods: modList, modErrors });
  if (outcome === "neutral") return;
  const before = turnOutcomes.get(tabId) ?? [];
  turnOutcomes.set(tabId, [...before, outcome].slice(-3));
  if (outcome !== "good") return;
  if (before.slice(-2).includes("failed")) return;
  // Two tabs can finish together. Decide and persist one card at a time.
  await navigator.locks.request("eyepatch-cards", async () => {
    const [{ cardSchedule = {} }, review] = await Promise.all([chrome.storage.local.get("cardSchedule"), rating.load()]);
    if (changed !== turnMods.get(tabId) || queues.get(tabId)?.length || chats.get(tabId)?.busy || !panels.has(tabId)) return;
    const now = Date.now();
    const { kind, schedule } = rating.nextCard(cardSchedule, review, now, rating.workingMods(modList, modErrors), modsFolder);
    if (kind) {
      closeCard();
      activeCard = { tabId, id: crypto.randomUUID(), kind };
      record(tabId, { type: "turn_card", id: activeCard.id, kind });
    }
    if (schedule) await chrome.storage.local.set({ cardSchedule: schedule });
    if (kind === "review") await rating.save(rating.asked(review, now));
  });
}

async function rateEyepatch(tabId) {
  await navigator.locks.request("eyepatch-cards", async () => rating.save(rating.rated(await rating.load())));
  openBeside(tabId, rating.RATE_URL);
}

function closeCard() {
  if (!activeCard) return;
  const { tabId, id } = activeCard;
  activeCard = null;
  if (transcripts.has(tabId)) record(tabId, { type: "turn_card_resolved", id });
}

function answerCard(tabId, { id, choice }) {
  if (activeCard?.tabId !== tabId || activeCard.id !== id) return;
  const { kind } = activeCard;
  closeCard();
  if (choice !== "open") return;
  if (kind === "backup") openBeside(tabId, rating.BACKUP_URL);
  else rateEyepatch(tabId);
}

async function openBeside(tabId, url) {
  const tab = tabId == null ? null : await chrome.tabs.get(tabId).catch(() => null);
  return chrome.tabs.create({ url, ...(tab ? { index: tab.index + 1, openerTabId: tab.id, windowId: tab.windowId } : {}) });
}
