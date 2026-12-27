import { modApplies } from "./match.js";
import { fillIcons, icon, logoSrc, mark } from "./icons.js";
import { codeBlock, esc, inline, markdown } from "./markdown.js";
import { browserTool, isQuestionRequest, toolTitle } from "./tool-names.js";
import { varGrid, wireVars } from "./mod-vars.js";

const params = new URLSearchParams(location.search);
// ?demo opens a canned chat (every Markdown element, tools, permissions)
// without Chrome or Agent Bridge, e.g. served from extension/ over HTTP.
const DEMO = params.has("demo");
const demo = DEMO ? await import("./demo-chat.js") : null;

fillIcons();
// Focus rings are for keyboard use; Chrome also shows them after some clicks.
addEventListener("pointerdown", () => document.body.classList.add("pointer"), true);
addEventListener("keydown", (e) => e.key === "Tab" && document.body.classList.remove("pointer"), true);

const $ = (id) => document.getElementById(id);
// Each tab has its own side panel and chat; this is the tab this panel belongs to.
const TAB_ID = Number(params.get("tab"));
const thread = $("thread");
const input = $("input");

let state = null;
let port = null;
let history = null; // past chats, newest first; fetched when the menu opens
let hasMessages = false;
let openMenu = null; // "agent" | "more" | "model" | "mode"
let varsOpen = null; // id of the mod whose @var settings are showing in the More menu
let moreKey = ""; // what the More menu was last built from
const SWITCH_MS = 200; // .switch's transition (.15s) and a little more
let toggledAt = 0; // when a mod's switch was last flipped, so the menu isn't rebuilt mid-slide
let moreTimer = 0;
let attachments = []; // images for the next message: { mimeType, data, thumb }
let picked = []; // elements picked on the page for the next message: { selector, label, html, text }
let picking = false;

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

// ---------- connection to the service worker ----------

function connectPort() {
  port = DEMO ? demo.connect() : chrome.runtime.connect({ name: `sidepanel:${TAB_ID}` });
  port.onMessage.addListener((msg) => {
    if (msg.type === "init") {
      resetThread();
      for (const e of msg.transcript) render(e, { replay: true });
      setState(msg.state);
      syncModLinks();
    } else if (msg.type === "state") {
      setState(msg.state);
    } else if (msg.type === "event") {
      render(msg.event);
    } else if (msg.type === "queue_restore") {
      restoreQueued(msg.items);
    } else if (msg.type === "picked") {
      onPicked(msg.element);
    } else if (msg.type === "history") {
      history = msg.items;
      renderMoreMenu();
      renderAllChats();
    }
  });
  // The service worker can restart (e.g. extension reload); reconnect.
  port.onDisconnect.addListener(() => setTimeout(connectPort, 500));
  reportVisibility();
}

// Lets the background skip notifications while the user is watching the panel,
// and pick a toolbar icon that shows on Chrome's light or dark toolbar.
function reportVisibility() {
  port?.postMessage({ type: "visibility", visible: document.visibilityState === "visible" });
}
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const reportScheme = () => port?.postMessage({ type: "color_scheme", dark: darkQuery.matches });
document.addEventListener("visibilitychange", reportVisibility);
darkQuery.addEventListener("change", reportScheme);
connectPort();
reportScheme();

const openTab = (url) => (DEMO ? console.log("open", url) : chrome.tabs.create({ url }));
/** Opens `url` in a new tab right after the panel's tab, so closing it returns there. */
async function openTabBeside(url) {
  if (DEMO) return openTab(url);
  const me = await chrome.tabs.get(TAB_ID).catch(() => null);
  return chrome.tabs.create({ url, ...(me ? { index: me.index + 1, openerTabId: me.id, windowId: me.windowId } : {}) });
}
/** Agents are installed and authenticated in Settings. Reuses a Settings tab that's already open. */
async function openSettings(hash = "") {
  if (DEMO) return openTab(`options.html${hash}`);
  // Not chrome.runtime.getURL(): Settings is web accessible with a dynamic URL,
  // so that gives a per-session address that never matches an open Settings tab.
  const base = `chrome-extension://${chrome.runtime.id}/options.html`;
  const url = base + hash;
  // A tab that's still loading has only a pendingUrl.
  const [open] = (await chrome.tabs.query({})).filter((t) => (t.url || t.pendingUrl)?.startsWith(base));
  if (!open) return chrome.tabs.create({ url });
  await chrome.tabs.update(open.id, { url, active: true });
  await chrome.windows.update(open.windowId, { focused: true });
}

// ---------- state: header, alerts, message box ----------

const currentAgent = () => state?.agents?.list.find((a) => a.id === state.agents.selected) ?? null;
const needsAuth = (s) => s?.auth?.state === "unauthenticated";

function agentLogo(agent) {
  const src = agent && logoSrc(agent);
  return src ? `<img class="agent-logo" src="${esc(src)}" alt="" />` : icon("code");
}

function setState(s) {
  const modsChanged = JSON.stringify(s.mods) !== JSON.stringify(state?.mods);
  state = s;
  if (modsChanged) syncModLinks();
  const c = s.bridge;
  const agent = currentAgent();
  const hasAgent = c.connected && !c.needsAgent && Boolean(c.agent || agent);

  $("agent").hidden = !hasAgent;
  if (hasAgent) {
    $("agent").innerHTML = `${agentLogo(agent)}<span class="agent-name">${esc(c.agent ?? agent.name)}</span>${icon("chevron-down", { size: 14, cls: "chevron" })}`;
    $("agent").setAttribute("aria-label", `Agent: ${c.agent ?? agent.name}. Switch agent`);
  }
  $("new").hidden = !hasAgent;
  document.body.classList.toggle("no-agent", c.connected && c.needsAgent);

  $("stop").hidden = !c.busy;
  $("send").disabled = !hasAgent || !c.ready || needsAuth(s);
  renderSend();
  renderQueue();
  input.disabled = c.connected && c.needsAgent;
  $("attach").hidden = !c.images;
  renderTarget();

  renderAlerts();
  renderModel();
  renderMode();
  renderAgentMenu();
  renderMoreMenu();
  renderEmpty();
  renderStatus();
}

function renderAlerts() {
  const s = state;
  const c = s.bridge;
  const alerts = [];
  const alert = (text, action = "") =>
    `<div class="alert" role="alert">${icon("circle-alert")}<div class="body"><span>${text}</span>${action}</div></div>`;
  if (!c.connected) {
    const help = (label) => `<button type="button" class="btn outline" data-action="bridge-help">${label} ${icon("square-arrow-out-up-right", { size: 15 })}</button>`;
    if (c.problem === "updating") alerts.push(alert(`Updating Eyepatch Agent Bridge…`));
    else if (c.problem === "updating_extension") alerts.push(alert(`Updating Eyepatch…`));
    else if (c.problem === "extension_outdated") alerts.push(alert(`Eyepatch Agent Bridge ${esc(c.version)} needs a newer Eyepatch, and no update is available yet. Mods keep running.`));
    else if (c.problem === "too_old" || c.problem === "update_failed") alerts.push(alert(`Eyepatch Agent Bridge needs updating.`, help("How to update it")));
    else if (c.problem === "missing") alerts.push(alert(`Eyepatch Agent Bridge isn’t installed.`, help("How to install it")));
    else alerts.push(alert(`Can’t reach Eyepatch Agent Bridge.`, help("How to start it")));
  }
  if (c.connected && !c.needsAgent && needsAuth(s)) {
    alerts.push(alert(`${esc(s.auth.agent)} needs to authenticate.`, `<button type="button" class="btn primary" data-action="authenticate">Authenticate</button>`));
  }
  if (!s.userScripts) {
    alerts.push(
      alert(
        `Turn on <b>Allow User Scripts</b> so mods can run.`,
        `<button type="button" class="btn outline" data-action="user-scripts">Open extension settings ${icon("square-arrow-out-up-right", { size: 15 })}</button>`,
      ),
    );
  }
  for (const [id, err] of Object.entries(s.modErrors ?? {})) {
    const name = s.mods?.find((m) => m.id === id)?.name ?? id;
    alerts.push(alert(`<span><b>${esc(name)}</b> isn’t running: ${esc(err)}</span>`));
  }
  const html = alerts.join("");
  if ($("alerts").dataset.html !== html) $("alerts").innerHTML = $("alerts").dataset.html = html;
}

$("alerts").addEventListener("click", (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "user-scripts") openTabBeside(`chrome://extensions/?id=${DEMO ? "" : chrome.runtime.id}`);
  if (action === "authenticate") openSettings(`#signin=${encodeURIComponent(state.bridge.agentId)}`);
  if (action === "bridge-help") openSettings();
});

// The page the message is about.
let tab = { url: "", title: "" };
async function updatePage() {
  tab = DEMO ? demo.tab : ((await chrome.tabs.get(TAB_ID).catch(() => null)) ?? { url: "", title: "" });
  const host = hostOf(tab.url);
  const label = host.length > 24 ? host.slice(0, 23) + "…" : host;
  $("page").hidden = !host;
  $("page").querySelector("span").textContent = label;
  $("page").title = [tab.title, tab.url].filter(Boolean).join("\n");
  renderMoreMenu();
  renderTarget();
}
if (!DEMO) chrome.tabs.onUpdated.addListener((id, info) => id === TAB_ID && (info.url || info.title) && updatePage());
updatePage();

// ---------- message box ----------

function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, innerHeight * 0.4) + "px";
}
input.addEventListener("input", () => {
  autosize();
  renderSend();
});
// From an example in Settings: sidepanel.html?tab=…&draft=<request>, typed in, for you to send.
if (params.get("draft")) {
  input.value = params.get("draft");
  queueMicrotask(() => input.dispatchEvent(new Event("input")));
}

const hasDraft = () => Boolean(input.value.trim() || attachments.length || picked.length);

/** While the agent works, Send (which queues) shows beside Stop only once there's something to send. */
function renderSend() {
  $("send").hidden = Boolean(state?.bridge.busy) && !hasDraft();
  $("stop").classList.toggle("quiet", Boolean(state?.bridge.busy) && hasDraft());
  $("send").setAttribute("aria-label", state?.bridge.busy ? "Send when the agent finishes" : "Send");
  $("send").title = $("send").getAttribute("aria-label");
}

function submit(text = input.value.trim()) {
  const images = state?.bridge.images ? attachments : [];
  if ((!text && !images.length) || !state?.bridge.ready || needsAuth(state)) return;
  port.postMessage({ type: "prompt", text, images: images.length ? images : undefined, elements: picked.length ? picked : undefined });
  input.value = "";
  attachments = [];
  picked = [];
  renderAttachments();
  autosize();
  renderSend();
}
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  submit();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
});
$("stop").addEventListener("click", () => port.postMessage({ type: "cancel" }));

// ---------- messages waiting for the agent to finish ----------

// Queued messages sit at the end of the thread, above the working line, until they're sent.
const queueEl = el("div", "queue");
queueEl.setAttribute("aria-label", "Queued messages");

function renderQueue() {
  const q = state?.queue ?? [];
  const html = q
    .map((m) => {
      const imgs = (m.images ?? []).filter((src) => /^data:image\/(jpeg|png);base64,/.test(src));
      return (
        `<div class="user-message queued" data-id="${esc(m.id)}">` +
        (imgs.length ? `<div class="message-images">${imgs.map((src) => `<img src="${src}" alt="Attached image" />`).join("")}</div>` : "") +
        (m.elements?.length ? `<div class="message-elements">${m.elements.map((l) => `<span class="pill">${icon("square-dashed-mouse-pointer", { size: 14 })}<span>${esc(l)}</span></span>`).join("")}</div>` : "") +
        (m.text ? `<p class="bubble">${esc(m.text)}</p>` : "") +
        `<button type="button" class="send-now" data-send-now>Send now</button>` +
        `</div>`
      );
    })
    .join("");
  if (queueEl.dataset.html !== html) keepAtBottom(() => (queueEl.innerHTML = queueEl.dataset.html = html));
  if (!q.length) return queueEl.remove();
  if (!queueEl.isConnected) {
    const status = turn?.statusEl;
    keepAtBottom(() => (status?.isConnected ? thread.insertBefore(queueEl, status) : thread.appendChild(queueEl)));
  }
}
queueEl.addEventListener("click", (e) => {
  const id = e.target.closest("[data-send-now]")?.closest(".queued")?.dataset.id;
  if (id) port.postMessage({ type: "queue_send_now", id });
});

/** Queued messages back in the message box: the agent was stopped. */
function restoreQueued(items) {
  input.value = [...items.map((m) => m.text), input.value.trim()].filter(Boolean).join("\n\n");
  for (const m of items) {
    for (const img of m.images ?? []) if (attachments.length < MAX_IMAGES) attachments.push(img);
    for (const p of m.elements ?? []) if (!picked.some((x) => x.selector === p.selector)) picked.push(p);
  }
  renderAttachments();
  autosize();
  renderSend();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
$("new").addEventListener("click", () => port.postMessage({ type: "new_session" }));

// ---------- images ----------

const MAX_IMAGES = 6;
const MAX_EDGE = 1568; // the model API downscales anything larger
const THUMB_EDGE = 160;

/** Scale an image down to fit `edge` and encode it. JPEG on white for photos and thumbnails, PNG otherwise. */
function encode(bmp, edge, type) {
  const scale = Math.min(1, edge / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d");
  if (type === "image/jpeg") {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(type, 0.88);
}

async function addImages(files) {
  for (const file of files) {
    if (!file.type.startsWith("image/") || attachments.length >= MAX_IMAGES) continue;
    try {
      const bmp = await createImageBitmap(file);
      const mimeType = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
      const full = encode(bmp, MAX_EDGE, mimeType);
      attachments.push({ mimeType, data: full.slice(full.indexOf(",") + 1), thumb: encode(bmp, THUMB_EDGE, "image/jpeg") });
    } catch (e) {
      console.warn("[eyepatch] couldn't read image:", e);
    }
  }
  renderAttachments();
}

/** Images and picked elements waiting to go with the next message. */
function renderAttachments() {
  const el = $("attachments");
  el.hidden = !attachments.length && !picked.length;
  el.innerHTML =
    attachments
      .map((a, i) => `<div class="attachment"><img src="${a.thumb}" alt="Image ${i + 1}" /><button type="button" class="remove" data-remove="${i}" aria-label="Remove image ${i + 1}">${icon("x", { size: 12, stroke: 2.5 })}</button></div>`)
      .join("") +
    picked
      .map(
        (p, i) =>
          `<span class="pill" title="${esc(p.selector)}">${icon("square-dashed-mouse-pointer", { size: 14 })}<span>${esc(p.label)}</span>` +
          `<button type="button" class="icon-btn remove-el" data-remove-el="${i}" aria-label="Remove ${esc(p.label)}">${icon("x", { size: 13 })}</button></span>`,
      )
      .join("");
  renderSend();
}
$("attachments").addEventListener("click", (e) => {
  const b = e.target.closest("[data-remove], [data-remove-el]");
  if (!b) return;
  if (b.dataset.remove != null) attachments.splice(Number(b.dataset.remove), 1);
  else picked.splice(Number(b.dataset.removeEl), 1);
  renderAttachments();
  input.focus();
});

$("attach").addEventListener("click", () => $("files").click());

// ---------- picking an element on the page ----------

function pickable() {
  return /^(https?|file):/.test(tab.url ?? "") && Boolean(state?.bridge.connected);
}

function renderTarget() {
  $("target").hidden = !pickable();
  $("target").setAttribute("aria-pressed", String(picking));
}
$("target").addEventListener("click", () => {
  picking = !picking;
  port.postMessage({ type: picking ? "pick_element" : "pick_cancel" });
  renderTarget();
});
function onPicked(element) {
  picking = false;
  renderTarget();
  if (element?.selector && !picked.some((p) => p.selector === element.selector)) picked.push(element);
  renderAttachments();
  input.focus();
}
$("files").addEventListener("change", () => {
  void addImages([...$("files").files]);
  $("files").value = "";
  input.focus();
});
input.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length || !state?.bridge.images) return;
  e.preventDefault();
  void addImages(files);
});
// Drop images anywhere on the panel.
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
document.addEventListener("dragover", (e) => {
  if (!hasFiles(e) || !state?.bridge.images) return;
  e.preventDefault();
  $("composer").classList.add("dropping");
});
document.addEventListener("dragleave", (e) => !e.relatedTarget && $("composer").classList.remove("dropping"));
document.addEventListener("drop", (e) => {
  $("composer").classList.remove("dropping");
  if (!hasFiles(e) || !state?.bridge.images) return;
  e.preventDefault();
  void addImages([...e.dataTransfer.files]);
});

// ---------- menus (agent switcher, more, model) ----------

function setMenu(name) {
  if (name === "more" && openMenu !== "more") port.postMessage({ type: "history_list" });
  openMenu = name;
  renderAgentMenu();
  renderMoreMenu();
  renderModelMenu();
  renderModeMenu();
}
for (const [btn, name] of [["agent", "agent"], ["more", "more"], ["model", "model"], ["mode", "mode"]]) {
  $(btn).addEventListener("click", (e) => {
    e.stopPropagation();
    setMenu(openMenu === name ? null : name);
  });
}
document.addEventListener("click", (e) => openMenu && !e.target.closest(".menu") && setMenu(null));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (openMenu) setMenu(null);
  else if (!$("all-chats").hidden) showAllChats(false);
});

function renderAgentMenu() {
  const el = $("agent-menu");
  const agents = state?.agents;
  const open = openMenu === "agent" && Boolean(agents) && !$("agent").hidden;
  el.hidden = !open;
  $("agent").setAttribute("aria-expanded", String(open));
  if (!open) return;
  const installed = agents.list.filter((a) => a.installedVersion || a.id === agents.selected);
  const tile = (a, src = logoSrc(a)) => (src ? `<span class="tile sm"><img class="agent-logo" src="${esc(src)}" alt="" /></span>` : `<span class="tile sm">${esc(a.name[0] ?? "?")}</span>`);
  el.innerHTML =
    `<div class="menu-group">` +
    installed
      .map(
        (a) =>
          `<button type="button" class="menu-item" role="menuitem" data-agent="${esc(a.id)}">${tile(a)}<span class="grow">${esc(a.name)}</span>` +
          (a.id === agents.selected ? icon("check", { cls: "check", label: "Current agent" }) : "") +
          `</button>`,
      )
      .join("") +
    // Settings can add the rest; once every supported AI is installed there's nothing to add.
    (agents.list.some((a) => !a.unavailable && !installed.includes(a))
      ? `<button type="button" class="menu-item" role="menuitem" data-action="add"><span class="tile sm">${icon("plus", { size: 15 })}</span><span class="grow">Add more agents</span></button>`
      : "") +
    `</div>`;
}
$("agent-menu").addEventListener("click", (e) => {
  const t = e.target.closest("[data-agent], [data-action]");
  if (!t) return;
  setMenu(null);
  if (t.dataset.action === "add") return openSettings();
  const id = t.dataset.agent;
  port.postMessage(id === state.agents.selected ? { type: "new_session" } : { type: "agent_select", id });
});

const RECENT = 15;

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!(s >= 0)) return "";
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const otherChats = () => (history ?? []).filter((c) => c.sessionId !== state?.sessionId);
const chatItem = (c) =>
  `<button type="button" class="menu-item" role="menuitem" data-session="${esc(c.sessionId)}" title="${esc([c.agent, hostOf(c.url)].filter(Boolean).join(" · "))}">` +
  `<span class="grow">${esc(c.title || "Untitled")}</span><span class="meta">${esc(ago(c.updatedAt))}</span></button>`;

function renderMoreMenu() {
  const el = $("more-menu");
  const open = openMenu === "more";
  el.hidden = !open;
  $("more").setAttribute("aria-expanded", String(open));
  if (!open) return (moreKey = "");
  const mods = (state?.mods ?? []).filter((m) => !m.error && tab.url && modApplies(m, tab.url));
  // Not rebuilt for a changed @var value: the control that changed it may still be in use.
  const key = JSON.stringify([mods.map((m) => ({ ...m, vars: m.vars?.map(({ value, ...v }) => v) })), state?.menuCommands, history, varsOpen, tab.url]);
  if (key === moreKey) return;
  // Turning a mod on can add rows (its settings, its commands), but a rebuild
  // replaces the switch mid-slide: wait for the slide to finish.
  clearTimeout(moreTimer);
  const wait = toggledAt + SWITCH_MS - performance.now();
  if (wait > 0) return void (moreTimer = setTimeout(renderMoreMenu, wait));
  moreKey = key;
  let html = `<div class="menu-group"><button type="button" class="menu-item" role="menuitem" data-action="settings">${icon("settings")}<span class="grow">Settings</span></button></div>`;
  if (mods.length) {
    html +=
      `<div class="menu-group" role="group" aria-label="Mods on this page"><p class="menu-label">Mods on this page</p>` +
      mods
        .map(
          (m) =>
            `<div class="menu-item mod-row${m.enabled ? "" : " off"}" title="${esc(m.description ?? "")}"><span class="grow">${esc(m.name)}</span>` +
            (m.enabled && m.vars?.length
              ? `<button type="button" class="icon-btn vars-toggle" data-vars-toggle="${esc(m.id)}" aria-expanded="${varsOpen === m.id}" aria-label="Settings for ${esc(m.name)}" title="Settings">${icon(varsOpen === m.id ? "x" : "sliders-horizontal", { size: 16 })}</button>`
              : "") +
            `<button type="button" class="switch" role="switch" aria-checked="${m.enabled}" aria-label="${esc(m.name)}" data-mod="${esc(m.id)}"></button></div>` +
            (m.enabled && m.vars?.length && varsOpen === m.id ? varGrid(m, { compact: true }) : "") +
            // The mod's own commands (GM_registerMenuCommand).
            (m.enabled ? (state.menuCommands ?? []) : [])
              .filter((c) => c.modId === m.id)
              .map((c) => `<button type="button" class="menu-item command" role="menuitem" data-command="${esc(c.id)}" data-command-mod="${esc(m.id)}"><span class="grow">${esc(c.caption)}</span></button>`)
              .join(""),
        )
        .join("") +
      `</div>`;
  }
  const chats = otherChats();
  if (chats.length) {
    // This site's chats first, then the rest; newest first within each.
    const here = hostOf(tab.url);
    const recent = [...chats].sort((a, b) => (hostOf(b.url) === here) - (hostOf(a.url) === here)).slice(0, RECENT);
    html += `<div class="menu-group" role="group" aria-label="Recent chats"><p class="menu-label">Recent chats</p>${recent.map(chatItem).join("")}`;
    if (chats.length > recent.length) html += `<button type="button" class="menu-item" role="menuitem" data-action="all"><span class="grow">All chats</span>${icon("chevron-right", { size: 14 })}</button>`;
    html += `</div>`;
  }
  el.innerHTML = html;
}

wireVars($("more-menu"), {
  getVar: (id, name) => state?.mods?.find((m) => m.id === id)?.vars?.find((x) => x.name === name),
  send: (id, name, value) => port.postMessage({ type: "mod_set_vars", id, values: { [name]: value } }),
});

$("more-menu").addEventListener("click", (e) => {
  const toggle = e.target.closest("[data-vars-toggle]");
  if (toggle) {
    e.stopPropagation(); // the menu re-renders; keep the outside-click handler from closing it
    varsOpen = varsOpen === toggle.dataset.varsToggle ? null : toggle.dataset.varsToggle;
    renderMoreMenu();
    $("more-menu").querySelector(`[data-vars-toggle="${CSS.escape(toggle.dataset.varsToggle)}"]`)?.focus();
    return;
  }
  if (e.target.closest(".var-grid")) return;
  const sw = e.target.closest("[data-mod]");
  if (sw) {
    const enabled = sw.getAttribute("aria-checked") !== "true";
    sw.setAttribute("aria-checked", String(enabled));
    sw.closest(".menu-item").classList.toggle("off", !enabled);
    toggledAt = performance.now();
    port.postMessage({ type: "mod_set_enabled", id: sw.dataset.mod, enabled });
    return;
  }
  const cmd = e.target.closest("[data-command]");
  if (cmd) {
    setMenu(null);
    port.postMessage({ type: "menu_command", modId: cmd.dataset.commandMod, id: cmd.dataset.command });
    return;
  }
  const t = e.target.closest("[data-action], [data-session]");
  if (!t) return;
  setMenu(null);
  if (t.dataset.session) port.postMessage({ type: "history_restore", sessionId: t.dataset.session });
  else if (t.dataset.action === "all") showAllChats(true);
  else if (t.dataset.action === "settings") openSettings();
});

// ---------- all chats ----------

function showAllChats(show) {
  $("all-chats").hidden = !show;
  $("panel").inert = show;
  if (show) {
    $("all-filter").value = "";
    renderAllChats();
    $("all-filter").focus();
  }
}
$("all-back").addEventListener("click", () => showAllChats(false));
$("all-filter").addEventListener("input", renderAllChats);

function renderAllChats() {
  if ($("all-chats").hidden) return;
  const q = $("all-filter").value.trim().toLowerCase();
  const chats = otherChats().filter((c) => !q || `${c.title} ${c.url}`.toLowerCase().includes(q));
  // Grouped by site: this site first, then by most recent activity.
  const groups = new Map();
  const here = hostOf(tab.url);
  if (chats.some((c) => hostOf(c.url) === here)) groups.set(here, []);
  for (const c of chats) {
    const site = hostOf(c.url) || "Other";
    if (!groups.has(site)) groups.set(site, []);
    groups.get(site).push(c);
  }
  $("all-list").innerHTML = [...groups]
    .filter(([, list]) => list.length)
    .map(([site, list]) => `<div class="menu-group" role="group" aria-label="${esc(site)}"><p class="menu-label">${esc(site)}</p>${list.map(chatItem).join("")}</div>`)
    .join("");
}
$("all-list").addEventListener("click", (e) => {
  const t = e.target.closest("[data-session]");
  if (!t) return;
  showAllChats(false);
  port.postMessage({ type: "history_restore", sessionId: t.dataset.session });
});

// ---------- model and effort ----------
// One menu: the models, then an "Effort" row that opens the effort levels in
// place (the panel is too narrow for a submenu beside it).

// Agents name effort levels plainly ("Xhigh"); spell that one out.
const optionName = (o) => (o.name === "Xhigh" ? "Extra high" : o.name);
const currentOf = (pick) => pick?.options.find((o) => o.value === pick.current) ?? null;
let modelView = "models"; // or "effort"

function renderModel() {
  const el = $("model");
  const { model, effort } = state ?? {};
  el.hidden = !model?.options.length && !effort?.options.length;
  if (el.hidden) return;
  const m = currentOf(model);
  const e = currentOf(effort);
  const parts = [m && esc(m.name), e && `<span class="effort-label">${esc(optionName(e))}</span>`].filter(Boolean);
  el.innerHTML = `<span>${parts.join(" ") || "Model"}</span>${icon("chevron-down", { size: 13 })}`;
  el.title = m?.description ?? "";
  el.setAttribute("aria-label", [m && `Model: ${m.name}`, e && `Effort: ${optionName(e)}`].filter(Boolean).join(", "));
  renderModelMenu();
}

function renderModelMenu() {
  const el = $("model-menu");
  const { model, effort } = state ?? {};
  const open = openMenu === "model" && !$("model").hidden;
  el.hidden = !open;
  $("model").setAttribute("aria-expanded", String(open));
  if (!open) return;
  if (!model?.options.length) modelView = "effort";
  if (!effort?.options.length) modelView = "models";
  const view = modelView;
  if (el.dataset.view !== view) {
    el.dataset.view = view;
    const filterable = view === "models" && model.options.length > 10;
    el.innerHTML =
      view === "models"
        ? `<div class="menu-group">` +
          (filterable ? `<label class="search">${icon("search", { size: 16 })}<input type="search" placeholder="Filter models" aria-label="Filter models" /></label>` : "") +
          `<div class="model-list"></div></div>` +
          (effort?.options.length ? `<div class="menu-group"><button type="button" class="menu-item" role="menuitem" data-action="effort"><span class="grow">Effort</span><span class="meta effort-current"></span>${icon("chevron-right", { size: 14 })}</button></div>` : "")
        : (model?.options.length ? `<button type="button" class="menu-item back" role="menuitem" data-action="back">${icon("chevron-left", { size: 14 })}<span class="grow">Effort</span></button>` : `<p class="menu-label">Effort</p>`) +
          `<div class="model-list"></div>`;
    el.querySelector("input")?.addEventListener("input", renderModelList);
    queueMicrotask(() => (el.querySelector("input") ?? el.querySelector(".menu-item"))?.focus());
  }
  renderModelList();
}

function renderModelList() {
  const el = $("model-menu");
  const pick = modelView === "models" ? state.model : state.effort;
  const q = el.querySelector("input")?.value.trim().toLowerCase() ?? "";
  el.querySelector(".model-list").innerHTML = pick.options
    .filter((o) => !q || o.name.toLowerCase().includes(q))
    .map(
      (o) =>
        `<button type="button" class="menu-item" role="menuitemradio" aria-checked="${o.value === pick.current}" data-value="${esc(o.value)}" title="${esc(o.description ?? "")}">` +
        `<span class="grow">${esc(optionName(o))}</span>${o.value === pick.current ? icon("check", { cls: "check" }) : ""}</button>`,
    )
    .join("");
  const current = el.querySelector(".effort-current");
  if (current) current.textContent = optionName(currentOf(state.effort) ?? { name: "" });
}

$("model-menu").addEventListener("click", (e) => {
  e.stopPropagation(); // the menu re-renders; keep the outside-click handler from closing it
  const t = e.target.closest("[data-value], [data-action]");
  if (!t) return;
  if (t.dataset.action) {
    modelView = t.dataset.action === "effort" ? "effort" : "models";
    return renderModelMenu();
  }
  port.postMessage({ type: modelView === "effort" ? "set_effort" : "set_model", value: t.dataset.value });
  setMenu(null);
});
new MutationObserver(() => {
  if (!$("model-menu").hidden) return;
  delete $("model-menu").dataset.view;
  modelView = "models";
}).observe($("model-menu"), { attributes: true, attributeFilter: ["hidden"] });

// ---------- mode ----------
// How much the agent asks before acting (Claude: Manual, Accept edits, Plan,
// Auto…; Cursor: Agent, Plan, Ask). Its own button, with an icon so a mode
// named "Auto" doesn't read as a model.

function renderMode() {
  const el = $("mode");
  const mode = state?.mode;
  el.hidden = !mode?.options.length;
  if (el.hidden) return;
  const current = currentOf(mode);
  el.innerHTML = `${icon("settings-2", { size: 14 })}<span>${esc(current?.name ?? "Mode")}</span>`;
  el.title = current ? `Mode: ${current.name}` : "Mode";
  el.setAttribute("aria-label", el.title);
  renderModeMenu();
}

function renderModeMenu() {
  const el = $("mode-menu");
  const mode = state?.mode;
  const open = openMenu === "mode" && Boolean(mode?.options.length);
  el.hidden = !open;
  $("mode").setAttribute("aria-expanded", String(open));
  if (!open) return;
  el.innerHTML =
    `<p class="menu-label">Mode</p>` +
    mode.options
      .map(
        (o) =>
          `<button type="button" class="menu-item" role="menuitemradio" aria-checked="${o.value === mode.current}" data-value="${esc(o.value)}">` +
          `<span class="grow"><span>${esc(o.name)}</span>${o.description ? `<span class="desc">${esc(o.description)}</span>` : ""}</span>` +
          `${o.value === mode.current ? icon("check", { cls: "check" }) : ""}</button>`,
      )
      .join("");
}
$("mode-menu").addEventListener("click", (e) => {
  const t = e.target.closest("[data-value]");
  if (!t) return;
  port.postMessage({ type: "set_mode", value: t.dataset.value });
  setMenu(null);
});

// ---------- empty chat ----------

function renderEmpty() {
  const noAgent = state?.bridge.connected && state.bridge.needsAgent;
  const empty = !hasMessages;
  let el = thread.querySelector(".empty");
  if (!empty) return el?.remove();
  const html = noAgent
    ? `${mark({ size: 48 })}<h1>Install an agent to start</h1><button type="button" class="btn primary" data-action="settings">Open Settings</button>`
    : `${mark({ size: 48 })}<h1>What do you want to modify?</h1>`;
  if (!el) {
    el = thread.appendChild(document.createElement("div"));
    el.className = "empty";
  }
  if (el.dataset.kind !== String(noAgent)) {
    el.dataset.kind = String(noAgent);
    el.innerHTML = html;
  }
}
thread.addEventListener("click", (e) => {
  if (e.target.closest(".empty [data-action=settings]")) openSettings();
  const mod = e.target.closest(".mod-link[href]");
  if (mod && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
    e.preventDefault();
    openSettings(`#mod=${encodeURIComponent(mod.dataset.mod)}`);
  }
});

/**
 * Mod names in replies become pills linking to the mod in Settings, while it exists: a reply
 * can name a mod before Agent Bridge has picked it up, or after it's deleted.
 */
function syncModLinks(root = thread) {
  const mods = new Map((state?.mods ?? []).map((m) => [m.id, m]));
  for (const a of root.querySelectorAll(".mod-link")) {
    const mod = mods.get(a.dataset.mod);
    if (mod) {
      a.className = "mod-link mod-pill";
      a.href = `options.html#mod=${encodeURIComponent(mod.id)}`;
      a.title = mod.id;
      a.innerHTML = `${icon("file-code", { size: 14 })}<span>${esc(mod.name)}</span>`;
    } else if (a.href) {
      // Not installed (yet, or any more): the file name as the agent wrote it.
      a.className = "mod-link";
      a.removeAttribute("href");
      a.removeAttribute("title");
      a.innerHTML = `<code>${esc(a.dataset.text)}</code>`;
    }
  }
}

// ---------- thread rendering ----------

// The current turn.
let turn = null; // { start, statusEl }
let text = null; // { el, text } agent text being streamed
let thought = null; // { row, detail, text, start }
let run = null; // { el, tools: [] } current run of tool calls and thoughts
let planEl = null;
const tools = new Map(); // toolCallId -> tool
const requests = new Map(); // permission / question / rating prompt id -> element
let lastAt = 0;

function resetThread() {
  thread.innerHTML = "";
  stuck = true;
  queueEl.dataset.html = "";
  turn = text = thought = run = planEl = null;
  tools.clear();
  requests.clear();
  hasMessages = false;
  renderEmpty();
}

// Following the end of the thread. Whether the user is at the bottom is
// decided when they scroll, not when something is added: most things grow
// after they're added (text filled in, images loading, a card's questions),
// and the thread shrinks when the message box grows with a long draft.
let stuck = true;
const atBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
const toBottom = () => stuck && (thread.scrollTop = thread.scrollHeight);
thread.addEventListener("scroll", () => (stuck = atBottom()), { passive: true });
const growth = new ResizeObserver(toBottom);
growth.observe(thread);
new MutationObserver((changes) => {
  for (const c of changes) {
    for (const n of c.addedNodes) if (n.nodeType === 1) growth.observe(n);
    for (const n of c.removedNodes) if (n.nodeType === 1) growth.unobserve(n);
  }
  toBottom();
}).observe(thread, { childList: true });

/** Add to the thread, keeping the working line last and following along if at the bottom. */
function append(el) {
  if (!hasMessages) {
    hasMessages = true;
    renderEmpty();
  }
  const after = queueEl.isConnected ? queueEl : turn?.statusEl;
  if (after?.isConnected) thread.insertBefore(el, after);
  else thread.appendChild(el);
  toBottom();
  return el;
}
function keepAtBottom(fn) {
  fn();
  toBottom();
}

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

/** A new non-text item ends the current text run, so text and tools interleave. */
function breakText() {
  text = null;
  if (thought) finishThought();
}
/** Text or a request after tools ends the run of tool calls. */
function breakRun() {
  breakText();
  if (run) closeRun(run);
  run = null;
}

function render(e, { replay = false } = {}) {
  lastAt = e.at ?? (replay ? lastAt : Date.now());
  switch (e.type) {
    case "user_message":
      stuck = true; // a message the user just sent is always shown
      breakRun();
      planEl = null;
      hasMessages = true;
      renderEmpty();
      if (e.images?.length || e.elements?.length) {
        const wrap = append(el("div", "user-message"));
        if (e.images?.length) {
          const imgs = wrap.appendChild(el("div", "message-images"));
          for (const src of e.images) {
            if (!/^data:image\/(jpeg|png);base64,/.test(src)) continue;
            const img = imgs.appendChild(el("img"));
            img.src = src;
            img.alt = "Attached image";
          }
        }
        if (e.elements?.length) {
          wrap.appendChild(
            el("div", "message-elements", e.elements.map((p) => `<span class="pill" title="${esc(p.selector)}">${icon("square-dashed-mouse-pointer", { size: 14 })}<span>${esc(p.label)}</span></span>`).join("")),
          );
        }
        if (e.text) wrap.appendChild(el("p", "bubble")).textContent = e.text;
      } else {
        append(el("p", "bubble")).textContent = e.text;
      }
      startTurn(e.at ?? Date.now());
      break;
    case "session_update":
      // Not every update shows (e.g. available_commands_update right after a
      // new session); append() marks the chat as started when one does.
      renderUpdate(e.update);
      break;
    case "permission_request":
      if (isQuestionRequest(e)) renderPermissionQuestion(e);
      else renderPermission(e);
      break;
    case "permission_resolved":
      settlePermission(e.id, e.option);
      break;
    case "question":
      renderQuestion(e);
      break;
    case "question_resolved":
      settleQuestion(e.id, e.answers);
      break;
    case "error":
      breakRun();
      append(el("div", "turn-error")).textContent = e.message;
      break;
    case "turn_end":
      breakRun();
      if (e.stopReason === "cancelled") append(el("div", "note", `${icon("info", { size: 14 })}<span>Stopped.</span>`));
      endTurn(e.at, e.stopReason);
      break;
    case "turn_card":
      breakRun();
      renderTurnCard(e);
      break;
    case "turn_card_resolved":
      requests.get(e.id)?.remove();
      requests.delete(e.id);
      break;
    case "note":
      breakRun();
      hasMessages = true;
      renderEmpty();
      append(el("div", "note", `${icon("info", { size: 14 })}<span>${esc(e.text)}</span>`));
      break;
  }
}

function renderUpdate(u) {
  switch (u.sessionUpdate) {
    case "agent_message_chunk": {
      if (u.content?.type !== "text") return;
      if (!text) {
        breakRun();
        text = { el: append(el("div", "md")), text: "" };
      }
      text.text += u.content.text;
      keepAtBottom(() => {
        text.el.innerHTML = markdown(text.text);
        syncModLinks(text.el);
      });
      break;
    }
    case "agent_thought_chunk": {
      if (u.content?.type !== "text") return;
      text = null;
      if (!thought) startThought();
      thought.text += u.content.text;
      thought.detail.textContent = thought.text;
      break;
    }
    case "tool_call": {
      // These tools show their own cards while the user decides.
      if (["ask_user", "draft_feedback"].includes(browserTool(u.title)?.name)) return;
      breakText();
      addTool(u);
      break;
    }
    case "tool_call_update": {
      const t = tools.get(u.toolCallId);
      if (t) updateTool(t, stripNulls(u));
      break;
    }
    case "plan":
      breakRun();
      renderPlan(u.entries ?? []);
      break;
  }
}

const stripNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

// ---------- turn status: working / finished ----------

function startTurn(at) {
  turn = { start: at, statusEl: null };
  renderStatus();
}

function endTurn(at, stopReason) {
  if (!turn) return;
  const end = at ?? Date.now();
  turn.statusEl?.remove();
  if (stopReason !== "cancelled") {
    const when = new Date(end);
    const line = append(el("div", "turn-status"));
    line.textContent = `Worked for ${duration(end - turn.start)} · ${when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    line.title = when.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  }
  turn = null;
}

/** The breathing agent logo and elapsed time while the agent works. */
function renderStatus() {
  const busy = Boolean(state?.bridge.busy);
  if (busy && !turn) turn = { start: lastAt || Date.now(), statusEl: null };
  if (!turn) return;
  if (!busy) return turn.statusEl?.remove();
  if (!turn.statusEl?.isConnected) {
    turn.statusEl = el("div", "turn-status");
    turn.statusEl.setAttribute("role", "status");
    keepAtBottom(() => thread.appendChild(turn.statusEl));
  }
  // Build the logo once: replacing it every tick would restart its animation.
  const logo = agentLogo(currentAgent());
  if (turn.statusEl.dataset.logo !== logo) {
    turn.statusEl.dataset.logo = logo;
    turn.statusEl.innerHTML = `<span class="breathe">${logo}</span><span class="elapsed"></span>`;
  }
  const t = clock(Date.now() - turn.start);
  const elapsed = turn.statusEl.querySelector(".elapsed");
  if (elapsed.textContent !== t) {
    elapsed.textContent = t;
    turn.statusEl.setAttribute("aria-label", `Working, ${t}`);
  }
}
setInterval(() => {
  renderStatus();
  for (const t of tools.values()) if (t.status === "in_progress" || t.status === "pending") renderToolMeta(t);
  if (thought && !thought.done) thought.row.querySelector(".meta").textContent = clock(Date.now() - thought.start);
}, 1000);

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function duration(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

// ---------- thinking ----------

// A thought is a step in the run of tool calls, so a run of thoughts folds away like tools do.
function startThought() {
  const r = ensureRun();
  const wrap = el("div", "tool-item");
  const row = el("button", "tool running", `${icon("brain", { size: 15 })}<span class="label">Thinking</span><span class="meta"></span>${icon("chevron-right", { size: 14, cls: "chevron" })}`);
  row.type = "button";
  row.setAttribute("aria-expanded", "false");
  const detail = el("div", "tool-detail text");
  detail.hidden = true;
  wrap.append(row, detail);
  row.addEventListener("click", () => toggle(row, detail));
  thought = { kind: "thought", wrap, row, detail, text: "", start: lastAt || Date.now(), end: null, status: "pending", done: false, run: r };
  r.tools.push(thought);
  keepAtBottom(() => {
    r.el.append(wrap);
    layoutRun(r);
  });
}
function finishThought() {
  const t = thought;
  thought = null;
  t.done = true;
  t.status = "completed";
  t.end = lastAt || Date.now();
  t.row.classList.remove("running");
  t.row.querySelector(".label").textContent = `Thought for ${duration(t.end - t.start)}`;
  t.row.querySelector(".meta").textContent = "";
  keepAtBottom(() => layoutRun(t.run));
}

function toggle(row, detail) {
  const open = row.getAttribute("aria-expanded") !== "true";
  row.setAttribute("aria-expanded", String(open));
  keepAtBottom(() => (detail.hidden = !open));
}

// ---------- tool calls ----------

const LIVE_SHOWN = 3; // finished rows kept visible while a run is live

function ensureRun() {
  if (!run) {
    run = { el: append(el("div", "tools")), tools: [], start: lastAt || Date.now(), closed: false };
    run.fold = el("button", "tool", `${icon("list-checks", { size: 15 })}<span class="label"></span>${icon("chevron-right", { size: 14, cls: "chevron" })}`);
    run.fold.type = "button";
    run.fold.hidden = true;
    run.fold.setAttribute("aria-expanded", "false");
    run.el.append(run.fold);
    const r = run;
    run.fold.addEventListener("click", () => {
      const open = r.fold.getAttribute("aria-expanded") !== "true";
      r.fold.setAttribute("aria-expanded", String(open));
      keepAtBottom(() => layoutRun(r));
    });
  }
  return run;
}

function addTool(data) {
  ensureRun();
  const t = { id: data.toolCallId, data: {}, status: "pending", start: lastAt || Date.now(), end: null, run };
  t.wrap = el("div", "tool-item");
  t.row = el("button", "tool");
  t.row.type = "button";
  t.detail = el("div", "tool-detail");
  t.detail.hidden = true;
  t.wrap.append(t.row, t.detail);
  t.row.addEventListener("click", () => {
    if (!t.hasDetail) return;
    toggle(t.row, t.detail);
  });
  run.tools.push(t);
  tools.set(t.id, t);
  keepAtBottom(() => run.el.append(t.wrap));
  updateTool(t, data);
}

function updateTool(t, patch) {
  t.data = { ...t.data, ...patch };
  const status = t.data.status ?? "pending";
  if (status !== t.status && (status === "completed" || status === "failed")) t.end = lastAt || Date.now();
  t.status = status;
  keepAtBottom(() => {
    renderTool(t);
    layoutRun(t.run);
  });
}

const KIND_ICONS = { read: "file-text", edit: "file-pen", delete: "trash-2", move: "file-pen", search: "search", execute: "square-terminal", think: "brain", fetch: "globe" };
function toolIcon(d) {
  const ours = browserTool(d.title);
  if (ours) return ours.icon;
  if (d.kind === "site") return "globe";
  const title = (d.title ?? "").toLowerCase();
  if (title.includes("screenshot")) return "camera";
  if (title.includes("reload")) return "refresh-cw";
  if (/query_selector|find/.test(title)) return "search";
  if (/get_page_content|read/.test(title)) return "file-text";
  return KIND_ICONS[d.kind] ?? "code";
}

function renderTool(t) {
  const d = t.data;
  const running = t.status === "in_progress" || t.status === "pending";
  t.row.className = `tool${running ? " running" : ""}${t.status === "failed" ? " failed" : ""}`;
  const lead = running ? icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" }) : icon(toolIcon(d), { size: 15 });
  const detail = toolDetail(d);
  t.hasDetail = Boolean(detail);
  t.row.innerHTML = `${lead}<span class="label">${inline(toolTitle(d))}</span><span class="meta"></span>`;
  t.row.disabled = !t.hasDetail;
  t.row.style.cursor = t.hasDetail ? "" : "default";
  if (t.hasDetail) t.row.setAttribute("aria-expanded", String(!t.detail.hidden));
  else t.row.removeAttribute("aria-expanded");
  if (detail !== t.detailHtml) {
    t.detailHtml = detail;
    t.detail.innerHTML = detail ?? "";
    t.detail.className = `tool-detail${detail && !detail.startsWith("<pre") ? " text" : ""}`;
  }
  renderToolMeta(t);
}

function renderToolMeta(t) {
  const meta = t.row.querySelector(".meta");
  if (!meta) return;
  if (t.status === "in_progress" || t.status === "pending") meta.textContent = clock(Date.now() - t.start);
  else if (t.status === "failed") meta.innerHTML = `<span class="status">${icon("x", { size: 14, label: "Failed" })}</span>`;
  else meta.innerHTML = icon("check", { size: 14, label: "Done" });
}

/** Details worth opening: a diff, text output or an image. */
function toolDetail(d) {
  const parts = [];
  for (const c of d.content ?? []) {
    if (c.type === "diff") parts.push(diffHtml(c));
    else if (c.type === "content" && c.content?.type === "text" && c.content.text?.trim()) parts.push(`<pre>${esc(clip(c.content.text))}</pre>`);
    else if (c.type === "content" && c.content?.type === "image" && c.content.data) parts.push(`<img alt="Screenshot" src="data:${esc(c.content.mimeType ?? "image/png")};base64,${c.content.data}">`);
  }
  if (!parts.length && typeof d.rawOutput === "string" && d.rawOutput.trim()) parts.push(`<pre>${esc(clip(d.rawOutput))}</pre>`);
  if (!parts.length && d.rawOutput?.output && typeof d.rawOutput.output === "string") parts.push(`<pre>${esc(clip(d.rawOutput.output))}</pre>`);
  return parts.length ? parts.join("") : null;
}
const clip = (s, n = 6000) => (s.length > n ? s.slice(0, n) + "\n…" : s);

function diffHtml({ oldText, newText }) {
  const a = String(oldText ?? "").split("\n");
  const b = String(newText ?? "").split("\n");
  const out = [];
  if (a.length * b.length > 250000) {
    for (const l of a) out.push(["del", l]);
    for (const l of b) out.push(["add", l]);
  } else {
    // Longest common subsequence, then walk it to list removed and added lines.
    const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) out.push(["ctx", a[i++]]), j++;
      else if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) out.push(["add", b[j++]]);
      else out.push(["del", a[i++]]);
    }
  }
  // Only changed lines and one line of context around them.
  const keep = out.map((_, k) => out.slice(Math.max(0, k - 1), k + 2).some(([t]) => t !== "ctx"));
  let html = "";
  let skipped = false;
  out.forEach(([t, l], k) => {
    if (!keep[k]) return (skipped = true);
    if (skipped) html += `<span>…</span>\n`;
    skipped = false;
    html += `<span class="${t}">${t === "add" ? "+ " : t === "del" ? "- " : "  "}${esc(l)}</span>\n`;
  });
  return `<pre>${html.slice(0, 20000)}</pre>`;
}

/**
 * While a run is live, show the last few finished rows and the running ones;
 * fold the rest into "N earlier steps". A closed run is one "Used N tools" row.
 */
function layoutRun(r) {
  if (!r) return;
  const open = r.fold.getAttribute("aria-expanded") === "true";
  const label = r.fold.querySelector(".label");
  if (r.closed) {
    const used = r.tools.filter((t) => t.kind !== "thought");
    // A lone thought stays as it is.
    if (r.tools.length === 1 && !used.length) {
      r.fold.hidden = true;
      r.tools[0].wrap.hidden = false;
      return;
    }
    r.fold.hidden = false;
    const n = used.length;
    const failed = used.filter((t) => t.status === "failed").length;
    const thinking = r.tools.reduce((sum, t) => sum + (t.kind === "thought" ? (t.end ?? t.start) - t.start : 0), 0);
    r.fold.querySelector("svg").outerHTML = icon(n ? "list-checks" : "brain", { size: 15 });
    label.textContent = n ? `Used ${n} tool${n === 1 ? "" : "s"}${failed ? ` · ${failed} failed` : ""}` : `Thought for ${duration(thinking)}`;
    let meta = r.fold.querySelector(".meta");
    if (!meta) r.fold.insertBefore((meta = el("span", "meta")), r.fold.querySelector(".chevron"));
    meta.textContent = n ? duration((r.end ?? Date.now()) - r.start) : "";
    for (const t of r.tools) t.wrap.hidden = !open;
    return;
  }
  const finished = r.tools.filter((t) => t.status === "completed" || t.status === "failed");
  const hide = new Set(open ? [] : finished.slice(0, Math.max(0, finished.length - LIVE_SHOWN)));
  r.fold.hidden = hide.size === 0 && !open;
  label.textContent = open ? "Hide earlier steps" : `${hide.size} earlier step${hide.size === 1 ? "" : "s"}`;
  for (const t of r.tools) t.wrap.hidden = hide.has(t);
}

function closeRun(r) {
  if (r.closed) return;
  r.closed = true;
  r.end = Math.max(...r.tools.map((t) => t.end ?? lastAt ?? Date.now()));
  r.fold.setAttribute("aria-expanded", "false");
  keepAtBottom(() => layoutRun(r));
}

// ---------- plan ----------

function renderPlan(entries) {
  if (!planEl) planEl = append(el("div", "plan"));
  const done = entries.filter((p) => p.status === "completed").length;
  const mark = (s) =>
    s === "completed" ? icon("circle-check", { size: 15 }) : s === "in_progress" ? icon("loader-circle", { size: 15, stroke: 2.25, cls: "spin" }) : icon("circle", { size: 15 });
  keepAtBottom(
    () =>
      (planEl.innerHTML =
        `<div class="plan-head">Plan · ${done} of ${entries.length}</div>` +
        entries.map((p) => `<div class="plan-item ${esc(p.status)}">${mark(p.status)}<span>${esc(p.content)}</span></div>`).join("")),
  );
}

// ---------- permission requests ----------

/** The command or code a permission request is about, if the agent says. */
function requestCode(toolCall) {
  const raw = toolCall?.rawInput;
  if (!raw || typeof raw !== "object") return null;
  const cmd = raw.command ?? raw.cmd;
  if (cmd) return { lang: "shell", code: Array.isArray(cmd) ? cmd.join(" ") : String(cmd) };
  const code = raw.code ?? raw.script ?? raw.js;
  if (typeof code === "string") return { lang: "js", code };
  return null;
}

function actionRequest(id, label, title, kind, body, options, choose) {
  breakRun();
  const sec = append(el("section", "request"));
  sec.setAttribute("aria-label", label);
  requests.set(id, sec);
  sec.innerHTML = `<h2 class="request-title">${icon(kind, { size: 17 })}<span>${inline(title)}</span></h2>${body}`;
  const answers = el("div", "answers");
  options.forEach((opt, i) => {
    const b = el("button", `btn${i === 0 ? " primary" : ""}`);
    b.type = "button";
    b.textContent = opt.name;
    if (opt.description) b.setAttribute("aria-description", opt.description);
    b.addEventListener("click", () => choose(opt));
    answers.appendChild(b);
  });
  sec.append(answers);
  return sec;
}

function renderPermission(e) {
  const title = e.toolCall?.title ? toolTitle(e.toolCall) : "The agent wants to run a tool";
  const kind = toolIcon(e.toolCall ?? {});
  const code = requestCode(e.toolCall);
  // Leaving plan mode: the request carries the plan to approve.
  const plan = typeof e.toolCall?.rawInput?.plan === "string" ? e.toolCall.rawInput.plan : null;
  const detail = e.toolCall?.kind === "site" && e.toolCall.detail;
  const note = e.note ? `<p class="request-detail">${esc(e.note)}</p>` : "";
  const body = note + (detail ? `<p class="request-detail">${esc(detail)}</p>` : plan ? `<div class="md plan-text">${markdown(plan)}</div>` : code ? codeBlock(code.code, code.lang) : "");
  const sec = actionRequest(e.id, "Permission request", title, kind, body, e.options, (opt) => {
    port.postMessage({ type: "permission_response", id: e.id, optionId: opt.optionId });
    settlePermission(e.id, opt);
  });
  syncModLinks(sec);
  sec._title = title;
  sec._kind = kind;
}

/** An answered request collapses to one row that says what was chosen. */
function settlePermission(id, option) {
  const sec = requests.get(id);
  if (!sec || sec.classList.contains("settled")) return;
  if (sec._questions) return settleQuestion(id, option ? [{ selected: [option.name] }] : null);
  sec.classList.add("settled");
  const allowed = option?.kind?.startsWith("allow");
  const outcome = option ? `${icon(allowed ? "check" : "x", { size: 14 })}${esc(allowed ? (option.kind !== "allow_always" ? "Allowed" : option.name === "Allow for this chat" ? "Allowed for this chat" : "Always allowed") : "Denied")}` : "Cancelled";
  sec.innerHTML = `<div class="tools"><div class="tool">${icon(sec._kind, { size: 15 })}<span class="label">${inline(sec._title)}</span><span class="meta">${outcome}</span></div></div>`;
}

// ---------- questions ----------

/**
 * Questions the agent asked: with ask_user (one to four, each with options and
 * a typed answer of its own), or as a permission request whose options are
 * answers rather than allow / deny. A card shows one question at a time: a
 * single answer moves on as soon as it's picked; several are sent with the arrow.
 */
function renderQuestion(e) {
  const send = (answers) => port.postMessage({ type: "question_response", id: e.id, answers });
  const q = e.questions?.[0];
  if (q?.draft) {
    const body = `<div class="feedback-draft">${esc(q.draft)}</div>`;
    const options = q.options.map(({ label, description }) => ({ name: label, description }));
    const sec = actionRequest(e.id, q.question, q.question, "file-text", body, options, (opt) => {
      const answers = [{ selected: [opt.name] }];
      send(answers);
      settleQuestion(e.id, answers);
    });
    sec._questions = e.questions;
    return;
  }
  questionCard(e.id, e.questions ?? [], { other: true, send });
}

function renderPermissionQuestion(e) {
  const options = e.options ?? [];
  const text = (e.toolCall?.content ?? []).filter((c) => c.type === "content" && c.content?.type === "text").map((c) => c.content.text).join("\n\n");
  questionCard(e.id, [{ question: e.toolCall?.title ? toolTitle(e.toolCall) : "The agent has a question", text, options: options.map((o) => ({ label: o.name })) }], {
    send: (answers) => {
      const picked = answers && options.find((o) => o.name === answers[0].selected[0]);
      port.postMessage({ type: "permission_response", id: e.id, optionId: picked?.optionId ?? null });
    },
  });
}

function questionCard(id, questions, { other = false, send }) {
  breakRun();
  const sec = append(el("section", "request ask"));
  sec.setAttribute("aria-label", questions.length > 1 ? "Questions" : "Question");
  sec._questions = questions;
  requests.set(id, sec);
  const multi = questions.length > 1;
  // Each question's state: the options picked and the typed answer.
  const state = questions.map(() => ({ picked: new Set(), typed: "" }));
  const answersOf = () => state.map((s) => ({ selected: [...s.picked], ...(s.typed.trim() ? { other: s.typed.trim() } : {}) }));
  const answered = (s) => s.picked.size > 0 || s.typed.trim() !== "";
  let page = 0;
  const finish = (answers) => {
    send(answers);
    settleQuestion(id, answers);
  };
  const next = () => {
    if (page < questions.length - 1) show(page + 1);
    else finish(answersOf());
  };
  const iconBtn = (name, label, onClick) => {
    const b = el("button", "icon-btn", icon(name, { size: 16 }));
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.addEventListener("click", onClick);
    return b;
  };
  const skip = other ? iconBtn("x", "Skip", () => finish(null)) : null;

  function show(n) {
    page = n;
    const q = questions[n];
    const s = state[n];
    const isMulti = Boolean(q.multiSelect);
    const titleId = `${id}-q${n}`;
    sec.replaceChildren();
    if (multi) {
      const head = el("div", "ask-head");
      const back = iconBtn("chevron-left", "Previous question", () => show(page - 1));
      back.disabled = n === 0;
      head.append(back, el("span", "ask-count", `${n + 1} of ${questions.length}`), el("span", "spacer"));
      if (skip) head.append(skip);
      sec.append(head);
    }
    const title = el("div", "ask-title", `<h2 class="ask-question" id="${esc(titleId)}">${inline(q.question ?? "")}</h2>`);
    if (!multi && skip) title.append(skip);
    sec.append(title);
    if (q.text) sec.append(el("div", "md ask-text", markdown(q.text)));
    const choices = el("div", "choices");
    choices.setAttribute("role", isMulti ? "group" : "radiogroup");
    choices.setAttribute("aria-labelledby", titleId);
    const rows = (q.options ?? []).map((opt, i) => {
      const lead = isMulti ? `<span class="box">${icon("check", { size: 12, stroke: 3 })}</span>` : `<span class="key">${i + 1}</span>`;
      const row = el("button", "choice", `${lead}<span class="main"><span class="name">${esc(opt.label)}</span>${opt.description ? `<span class="sub">${esc(opt.description)}</span>` : ""}</span>`);
      row.type = "button";
      row.setAttribute("role", isMulti ? "checkbox" : "radio");
      row.setAttribute("aria-checked", String(s.picked.has(opt.label)));
      row.addEventListener("click", () => {
        if (isMulti) {
          s.picked.has(opt.label) ? s.picked.delete(opt.label) : s.picked.add(opt.label);
          row.setAttribute("aria-checked", String(s.picked.has(opt.label)));
          sync();
        } else {
          s.picked = new Set([opt.label]);
          s.typed = "";
          next();
        }
      });
      choices.append(row);
      return row;
    });
    let input = null;
    let go = null;
    if (other) {
      // A typed answer. In a multi-answer question it's ticked while it has text.
      const row = el("div", "choice other", isMulti ? `<span class="box">${icon("check", { size: 12, stroke: 3 })}</span>` : `<span class="key blank"></span>`);
      if (isMulti) row.setAttribute("role", "checkbox");
      input = el("input", "other-input");
      input.type = "text";
      input.placeholder = "Something else";
      input.setAttribute("aria-label", "Your own answer");
      input.value = s.typed;
      row.append(input);
      if (!isMulti) {
        // Also how to move on without answering this question.
        go = iconBtn(n < questions.length - 1 ? "arrow-right" : "arrow-up", n < questions.length - 1 ? "Next question" : "Send answer", () => {
          s.picked.clear();
          next();
        });
        go.classList.add("ask-send");
        row.append(go);
      }
      input.addEventListener("input", () => {
        s.typed = input.value;
        sync();
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" || ev.isComposing) return;
        ev.preventDefault();
        if (isMulti ? answered(s) : s.typed.trim()) {
          if (!isMulti) s.picked.clear();
          next();
        }
      });
      row.addEventListener("click", (ev) => ev.target !== input && !go?.contains(ev.target) && input.focus());
      choices.append(row);
    }
    sec.append(choices);
    let count = null;
    let submit = null;
    if (isMulti) {
      const foot = el("div", "ask-foot");
      count = el("span", "ask-selected");
      submit = iconBtn(n < questions.length - 1 ? "arrow-right" : "arrow-up", n < questions.length - 1 ? "Next question" : "Send answers", next);
      submit.classList.add("ask-send");
      foot.append(count, el("span", "spacer"), submit);
      sec.append(foot);
    }
    function sync() {
      if (isMulti) {
        const typed = s.typed.trim() !== "";
        input?.parentElement.setAttribute("aria-checked", String(typed));
        count.textContent = `${s.picked.size + (typed ? 1 : 0)} selected`;
      }
    }
    sync();
    // Number keys pick a single answer while the card has focus.
    sec.onkeydown = (ev) => {
      if (isMulti || ev.target === input || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const row = rows[Number(ev.key) - 1];
      if (row) {
        ev.preventDefault();
        row.click();
      }
    };
    syncModLinks(sec);
    if (n > 0) (rows[0] ?? input)?.focus({ preventScroll: true });
  }
  show(0);
}

/** Answered questions collapse to a row each: the question, then the answer. */
function settleQuestion(id, answers) {
  const sec = requests.get(id);
  if (!sec?._questions || sec.classList.contains("settled")) return;
  sec.classList.add("settled");
  sec.classList.remove("ask");
  sec.onkeydown = null;
  const qs = sec._questions;
  const row = (q, answer) =>
    `<div class="tool question-row">${icon(answer ? "circle-check" : "x", { size: 15 })}<span class="label">${inline(q.question ?? "")}</span><span class="meta" title="${esc(answer || "Skipped")}">${esc(answer || "Skipped")}</span></div>`;
  const rows = answers
    ? qs.map((q, i) => row(q, [...(answers[i]?.selected ?? []), ...(answers[i]?.other ? [`“${answers[i].other}”`] : [])].join(", ")))
    : [row(qs.length > 1 ? { question: `${qs.length} questions` } : qs[0], "")];
  sec.innerHTML = `<div class="tools">${rows.join("")}</div>`;
}

// ---------- asking for a rating ----------

/** After a turn that went well, now and then (see rating.js). Any answer removes it. */
function renderTurnCard(e) {
  const sec = append(el("section", "turn-card"));
  const backup = e.kind === "backup";
  const dismiss = backup ? "Dismiss" : "Not now";
  sec.setAttribute("aria-label", backup ? "Back up your mods" : "Rate Eyepatch");
  requests.set(e.id, sec);
  sec.innerHTML =
    `${icon(backup ? "folder" : "star", { size: 15 })}<span class="grow">${backup ? "Back up your mods." : "Enjoying Eyepatch?"} ` +
    `<button type="button" class="link" data-choice="open">${backup ? "See how" : "Leave a review"}</button></span>` +
    `<button type="button" class="icon-btn" data-choice="dismiss" aria-label="${dismiss}" title="${dismiss}">${icon("x", { size: 15 })}</button>`;
  sec.addEventListener("click", (ev) => {
    const choice = ev.target.closest("[data-choice]")?.dataset.choice;
    if (!choice) return;
    port.postMessage({ type: "card_response", id: e.id, choice });
    sec.remove();
    requests.delete(e.id);
  });
}

// ---------- copy buttons in code blocks ----------

thread.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  const code = b.closest(".code-block")?.querySelector("pre")?.textContent ?? "";
  await navigator.clipboard.writeText(code).catch(() => {});
  b.innerHTML = icon("check", { size: 14 });
  setTimeout(() => (b.innerHTML = icon("copy", { size: 14 })), 1200);
});
