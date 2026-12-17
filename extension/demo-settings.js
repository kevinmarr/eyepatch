// Canned Settings states for checking the page without Chrome or Agent Bridge.
// options.html?demo shows every agent state; ?demo=setup shows first run,
// ?demo=partial a checklist with one step left, ?demo=scripts with user
// scripts off; ?demo=updating, update_failed,
// too_old or extension_outdated for Agent Bridge versions that don't match.
// ?demo=walk plays out first run on the welcome page, step by step.
// Add &os=win (or linux, cros) for other install commands.
// ?demo=folder_missing: a chosen mods folder that isn't there.
// ?demo=folder_custom, folder_default_missing, folder_error (Change… fails): the folder setting's other states.
// ?demo=dialog&screen=<name> opens the Add an agent dialog at one of its
// screens (see SCREENS below); ?demo=dialog lists them.

const variant = new URLSearchParams(location.search).get("demo");

const agent = (id, name, maker, installedVersion = null, tags = []) => ({ id, name, maker, tags, installedVersion });
const list = [
  agent("claude-acp", "Claude Code", "Anthropic", "0.9.1", ["Claude Agent"]),
  agent("codex", "Codex", "OpenAI", "0.5.0", ["ChatGPT", "GPT"]),
  agent("gemini", "Gemini CLI", "Google", "0.21.0"),
  agent("cursor", "Cursor", "SpaceXSI", "1.2.0", ["Grok", "SpaceXAI", "xAI", "Anysphere"]),
  agent("opencode", "OpenCode", "Anomaly", "0.15.0", ["SST"]),
  { ...agent("antigravity-acp", "Antigravity", "Google", null, ["Gemini", "Google Antigravity"]), free: { note: "Google accounts include free usage.", methodId: "oauth-personal" } },
  agent("cline", "Cline", null),
  agent("goose", "goose", "Block"),
  agent("github-copilot", "Copilot CLI", "GitHub", null, ["Microsoft", "GitHub Copilot"]),
  agent("qwen", "Qwen Code", "Alibaba"),
  agent("augment", "Auggie", "Augment Code"),
  agent("kimi", "Kimi Code", "Moonshot AI"),
];
const methods = [
  { id: "claude", name: "Claude subscription", description: "Pro, Max, Team or Enterprise" },
  { id: "console", name: "Anthropic Console", description: "API usage billing" },
];
// Antigravity's own, so ?demo=walk shows its free tier choosing "Continue with Google".
const googleMethods = [
  { id: "oauth-personal", name: "Continue with Google", description: "Log in with your Google account" },
  { id: "gemini-api-key", name: "Gemini API key", description: "Use an API key with Gemini Developer API" },
];

const full = {
  connected: true,
  userScripts: true,
  agents: { list, installing: { id: "opencode", name: "OpenCode", phase: "downloading", received: 84e6, total: 199e6, update: true }, installError: { id: "goose", message: "the download's checksum didn't match" } },
  auths: {
    "claude-acp": { agent: "Claude Code", state: "authenticated", accounts: [{ label: "Claude Max", email: "person@example.com" }], methods },
    codex: { agent: "Codex", state: "authenticated", accounts: [], methods: [{ id: "chatgpt", name: "ChatGPT account" }, { id: "apikey", name: "API key" }], signIn: { methodId: "chatgpt", name: "ChatGPT account", output: "" } },
    gemini: {
      agent: "Gemini CLI",
      state: "unauthenticated",
      accounts: [],
      methods: [{ id: "google", name: "Google account", kind: "terminal" }],
      signIn: { methodId: "google", name: "Google account", output: "$ gemini auth login\nCode Assist login required.\nOpen this URL in your browser to authenticate:\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=681255809395&scope=openid\n\nEnter the authorization code:" },
    },
    cursor: { agent: "Cursor", state: "unauthenticated", accounts: [], methods: [{ id: "cursor", name: "Cursor account" }], error: "the link expired" },
    opencode: { agent: "OpenCode", state: "authenticated", accounts: [{ label: "OpenRouter API key" }], methods: [], restartPending: true },
  },
  modsFolder: { path: "/Users/person/.eyepatch/mods", display: "~/.eyepatch/mods", custom: false, missing: false },
  modUpdates: { mods: { "kl-wine-searcher.user.js": { version: "2.1.0" }, "dark-mode.user.css": { edited: true }, "search-hide-ai.user.js": { error: "HTTP 404" } } },
  mods: [
    { id: "substack-readable-toc.user.css", sites: ["substack.com"], name: "Substack: legible table of contents", description: "Moves the contents into the margin and highlights the current section", enabled: true, vars: [
      { name: "accent", type: "color", label: "Highlight color", default: "#1a73e8", value: "#d93025" },
      { name: "width", type: "range", label: "Margin width", default: "240", min: 160, max: 360, step: 10, unit: "px" },
      { name: "side", type: "select", label: "Side", default: "left", options: [{ label: "Left", value: "left" }, { label: "Right", value: "right" }] },
      { name: "numbers", type: "checkbox", label: "Number sections", default: "1" },
      { name: "font", type: "text", label: "Font", default: "inherit" },
    ], matches: ["*://*.substack.com/*"] },
    { id: "substack-hide-subscribe.user.css", sites: ["substack.com"], name: "Hide in-article subscribe prompts", description: "Removes the subscribe boxes between paragraphs", enabled: false, matches: ["*://*.substack.com/*"] },
    { id: "kl-wine-searcher.user.js", sites: ["klwines.com"], name: "K&L: Wine-Searcher links", description: "Adds a Wine-Searcher link after each bottle", enabled: true, grants: ["xmlhttpRequest", "download"], matches: ["*://www.klwines.com/*"] },
    { id: "dark-mode.user.css", sites: ["news.ycombinator.com", "wikipedia.org", "craigslist.org", "old.reddit.com", "lobste.rs"], name: "Dark mode", description: "Dark colors on sites that don't have their own", enabled: true, matches: ["*://news.ycombinator.com/*"] },
    { id: "search-hide-ai.user.js", sites: ["google.com", "bing.com"], name: "Hide AI answers in search", description: "Removes the AI overview above results", enabled: true, matches: ["*://www.google.com/search*", "*://www.bing.com/search*"] },
    { id: "readable-width.user.css", sites: [], name: "Readable line length", description: "Caps paragraphs at 70 characters wide", enabled: false, matches: ["*://*/*"] },
    { id: "github-collapse-sidebar.user.js", sites: ["github.com"], name: "GitHub: collapse PR sidebar", description: "Hides the sidebar on pull requests until you hover", enabled: true, matches: ["https://github.com/*/pull/*"] },
    { id: "hn-hide-sidebar.user.js", name: "Hacker News: hide sidebar", error: "needs at least one @match or @include", enabled: true, matches: [] },
  ],
};

const setup = { connected: false, bridgeWanted: "0.2.3", userScripts: false, agents: null, auths: {}, mods: [] };
const mismatch = (bridgeProblem, more = {}) => ({ connected: false, bridgeProblem, bridgeWanted: "0.2.3", userScripts: true, agents: null, auths: {}, mods: [], ...more });
const updating = mismatch("updating", { bridgeVersion: "0.1.0" });
const update_failed = mismatch("update_failed", { bridgeVersion: "0.1.0", bridgeDetail: "Couldn’t download eyepatch-agent-bridge-darwin-arm64.tar.gz (HTTP 404)" });
const too_old = mismatch("too_old");
const extension_outdated = mismatch("extension_outdated", { bridgeVersion: "0.3.0" });
// Set up, no mods yet: what comes after the checklist.
const fresh = { ...structuredClone(full), mods: [], modUpdates: { mods: {} } };
const folder_missing = { ...structuredClone(full), mods: [], modUpdates: { mods: {} }, modsFolder: { path: "/Volumes/Backup/mods", display: "/Volumes/Backup/mods", custom: true, missing: true } };
const folder_default_missing = { ...folder_missing, modsFolder: { ...full.modsFolder, missing: true } };
const folder_custom = { ...structuredClone(full), modsFolder: { path: "/Users/person/code/browser-mods", display: "~/code/browser-mods", custom: true, missing: false } };
const folder_error = structuredClone(full);
// Right after setup: one agent, authenticated.
fresh.agents.installing = fresh.agents.installError = null;
fresh.agents.list = list.map((a) => ({ ...a, installedVersion: a.id === "claude-acp" ? a.installedVersion : null }));
fresh.auths = { "claude-acp": full.auths["claude-acp"] };
const partial = { connected: true, userScripts: true, agents: { list: list.map((a) => ({ ...a, installedVersion: null })) }, auths: {}, mods: [] };
const scripts = { ...partial, userScripts: false };

// The Add an agent dialog's screens: state changes, and where the dialog is.
const more = {
  cursor: { installedVersion: null },
};
const catalog = list.map((a) => ({ ...a, ...more[a.id] }));
const installing = (phase, more = {}) => ({ agents: { installing: { id: "cursor", name: "Cursor", phase, received: 0, total: null, update: false, ...more } } });
const cursorAuth = (more = {}) => ({ auths: { cursor: { agent: "Cursor", state: "unauthenticated", accounts: [], methods: [{ id: "cursor_cli_login", name: "Cursor Login", kind: "terminal" }], ...more } } });
const claudeAuth = (more = {}) => ({ auths: { "claude-acp": { agent: "Claude Code", state: "unauthenticated", accounts: [], methods, ...more } } });
const installed = { agents: { list: catalog.map((a) => (a.id === "cursor" ? { ...a, installedVersion: "2026.12.02" } : a)) } };
const loginOutput =
  "Starting login process...\nAuthenticating with Cursor...\nWaiting for browser authentication...\nOpen a browser and navigate to this link: https://cursor.com/loginDeepControl?challenge=p1Yzq7_lVpxPZ6JZ&uuid=075f69be-44de-4ce8&mode=login&redirectTarget=cli";
export const SCREENS = {
  pick: { flow: null },
  "pick-hover": { flow: null, focus: "cursor" }, // Install shows on hover; focus stands in for it
  "install-starting": { flow: { screen: "install", id: "cursor" } },
  downloading: { flow: { screen: "install", id: "cursor" }, ...installing("downloading", { received: 84e6, total: 175.7e6 }) },
  "downloading-node": { flow: { screen: "install", id: "cursor" }, ...installing("node", { received: 12e6, total: 48e6 }) },
  unpacking: { flow: { screen: "install", id: "cursor" }, ...installing("extracting") },
  "waiting-for-other-install": { flow: { screen: "install", id: "cursor" }, ...installing("waiting") },
  "install-failed": { flow: { screen: "install", id: "cursor" }, agents: { installError: { id: "cursor", message: "the download's checksum didn't match" } } },
  "checking-after-install": { flow: { screen: "auth", id: "cursor", started: false, since: Infinity }, ...installed, ...cursorAuth({ state: "unknown" }) },
  "choose-method": { flow: { screen: "auth", id: "claude-acp", started: false }, ...claudeAuth() },
  starting: { flow: { screen: "auth", id: "cursor", started: true }, ...installed, ...cursorAuth() },
  terminal: { flow: { screen: "auth", id: "cursor", started: true, seen: true }, ...installed, ...cursorAuth({ signIn: { methodId: "cursor_cli_login", name: "Cursor Login", output: loginOutput } }) },
  "terminal-with-code": {
    flow: { screen: "auth", id: "claude-acp", started: true, seen: true },
    ...claudeAuth({ methods: methods.map((m) => ({ ...m, kind: "terminal" })), signIn: { methodId: "claude", name: "Claude subscription", output: "Browser didn't open? Use the url below to sign in:\n\nhttps://claude.ai/oauth/authorize?code=true&client_id=9d1c250a&response_type=code\n\nPaste code here if prompted >" } }),
  },
  browser: { flow: { screen: "auth", id: "claude-acp", started: true, seen: true }, ...claudeAuth({ signIn: { methodId: "claude", name: "Claude subscription", output: "" } }) },
  restarting: { flow: { screen: "auth", id: "cursor", started: true, seen: true }, ...installed, ...cursorAuth({ state: "authenticated", restartPending: true }) },
  "checking-after-auth": { flow: { screen: "auth", id: "cursor", started: true, seen: true }, ...installed, ...cursorAuth({ state: "unknown" }) },
  // The dialog closed: on the page.
  "closed-during-install": { flow: undefined, ...installing("downloading", { received: 84e6, total: 175.7e6 }) },
  "closed-not-authenticated": { flow: undefined, ...installed, ...cursorAuth() },
  "already-authenticated": { flow: { screen: "auth", id: "cursor", started: true, seen: true, already: true }, ...installed, ...cursorAuth({ state: "authenticated", accounts: [{ label: "person@example.com" }] }) },
  "auth-failed": { flow: { screen: "auth", id: "cursor", started: true, seen: true }, ...installed, ...cursorAuth({ error: "it didn't finish (exit 1). Login timed out" }) },
};
const screen = variant === "dialog" ? (SCREENS[new URLSearchParams(location.search).get("screen")] ?? SCREENS.pick) : null;
/** Where the dialog opens, for ?demo=dialog. */
export const dialogFlow = screen && screen.flow;
export const dialogFocus = screen?.focus;

function dialogState() {
  const s = structuredClone(full);
  Object.assign(s.agents, { list: catalog, installing: null, installError: null }, screen.agents);
  for (const a of Object.values(s.auths)) delete a.signIn; // only while the dialog is open
  Object.assign(s.auths, screen.auths);
  return s;
}

// ?demo=walk: first run, where each step finishes a moment after you act on it.
const walk = { ...setup };

// Sign-ins under way in ?demo=walk, by agent, so Back (auth_cancel) can stop them.
const signIns = {};

/** Plays out what Agent Bridge and Chrome would do, for ?demo=walk. */
function simulate(state, msg, emit) {
  const later = (ms, fn) => setTimeout(() => (fn(), emit()), ms);
  if (msg.type === "auth_cancel") {
    (signIns[msg.agentId] ?? []).forEach(clearTimeout);
    emit();
  }
  if (msg.type === "demo_bridge") {
    later(2000, () => Object.assign(state, { connected: true, agents: { list: list.map((a) => ({ ...a, installedVersion: null })) } }));
  }
  if (msg.type === "demo_scripts") later(1500, () => (state.userScripts = true));
  if (msg.type === "agent_install") {
    const a = state.agents.list.find((x) => x.id === msg.id);
    const total = 120e6;
    for (let i = 0; i <= 10; i++) later(300 + i * 250, () => (state.agents.installing = { id: a.id, name: a.name, phase: "downloading", received: (total * i) / 10, total }));
    later(3200, () => (state.agents.installing = { id: a.id, name: a.name, phase: "extracting" }));
    later(4000, () => {
      state.agents.installing = null;
      a.installedVersion = "1.0.0";
      state.auths[a.id] = { agent: a.name, state: "unknown", accounts: [], methods: a.free ? googleMethods : methods, checking: true };
    });
    later(5000, () => Object.assign(state.auths[a.id], { state: "unauthenticated", checking: false }));
  }
  if (msg.type === "auth_start") {
    const auth = state.auths[msg.agentId];
    const account = msg.methodId === "oauth-personal" ? { label: "person@gmail.com" } : { label: "Claude Max", email: "person@example.com" };
    // Antigravity signs out first when it's signed in (agents::sign_out_args).
    const out = auth.state === "authenticated" && state.agents.list.find((a) => a.id === msg.agentId)?.free ? 1500 : 0;
    signIns[msg.agentId] = [
      ...(out ? [later(100, () => (auth.signIn = { methodId: msg.methodId, name: msg.methodId, output: "", signingOut: true }))] : []),
      later(out + 400, () => (auth.signIn = { methodId: msg.methodId, name: msg.methodId, output: "" })),
      later(out + 3500, () => {
        delete auth.signIn;
        Object.assign(auth, { state: "authenticated", accounts: [account] });
      }),
    ];
  }
}

export function connect() {
  const listeners = [];
  const state = structuredClone(screen ? dialogState() : ({ setup, walk, partial, scripts, fresh, folder_missing, folder_default_missing, folder_custom, folder_error, updating, update_failed, too_old, extension_outdated }[variant] ?? full));
  const emit = () => setTimeout(() => listeners.forEach((l) => l({ type: "state", state: structuredClone(state) })), 0);
  return {
    onMessage: {
      addListener(l) {
        listeners.push(l);
        emit();
      },
    },
    onDisconnect: { addListener() {} },
    postMessage(msg) {
      if (msg.type === "mod_set_enabled") state.mods.find((m) => m.id === msg.id).enabled = msg.enabled;
      if (msg.type === "mod_delete") state.mods = state.mods.filter((m) => m.id !== msg.id);
      if (msg.type === "auth_cancel") delete state.auths[msg.agentId].signIn;
      if (screen) return; // the dialog's screens stay put
      if (variant === "walk") return simulate(state, msg, emit);
      if (msg.type === "agent_remove") state.agents.list.find((a) => a.id === msg.id).installedVersion = null;
      // The folder dialog "picks" ~/code/browser-mods; the mods move along.
      if (msg.type === "mods_folder_choose" || msg.type === "mods_folder_default") {
        const path = msg.type === "mods_folder_choose" ? "/Users/person/code/browser-mods" : full.modsFolder.path;
        setTimeout(() => {
          if (variant === "folder_error") return listeners.forEach((l) => l({ type: "mods_folder_done", error: "Couldn’t move Dark mode: Permission denied" }));
          state.modsFolder = { path, display: path.replace("/Users/person", "~"), custom: msg.type === "mods_folder_choose", missing: false };
          emit();
          listeners.forEach((l) => l({ type: "mods_folder_done" }));
        }, 600);
      }
      emit();
    },
  };
}
