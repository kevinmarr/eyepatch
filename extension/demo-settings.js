// Canned Settings states for checking the page without Chrome or Agent Bridge.
// options.html?demo shows every agent state; ?demo=setup shows first run,
// ?demo=partial a checklist with one step left, ?demo=scripts with user
// scripts off; ?demo=updating, update_failed,
// too_old or extension_outdated for Agent Bridge versions that don't match.
// ?demo=walk plays out first run on the welcome page, step by step.
// ?demo=fresh: right after setup, with installs and sign-ins that play out.
// Add &os=win (or linux, cros) for other install commands.
// Custom agents (agents.json) are in ?demo. "Add a custom agent"
// (Settings, and the welcome page's agent step: ?demo=partial&setup): copying
// the prompt stands in for your agent, which adds Pi a moment later. In ?demo
// it adds Goose, which doesn't start until you copy the prompt to fix it.
// ?demo=agents_file_error: agents.json
// isn't valid JSON.
// ?demo=folder_missing: a chosen mods folder that isn't there.
// ?demo=folder_custom, folder_default_missing, folder_error (Change… fails): the folder setting's other states.
// ?demo=dialog&screen=<name> shows installing an agent and authenticating it
// at one of its steps (see SCREENS below): installs in the agent's row,
// authentication in the dialog.

const variant = new URLSearchParams(location.search).get("demo");

const agent = (id, name, via, installedVersion = null) => ({ id, name, via, installedVersion });
// Agent Bridge's supported agents, in its order.
const list = [
  { ...agent("claude-acp", "Claude", "Claude Code", "0.118.1"), cliVersion: "2.1.347" },
  { ...agent("codex-acp", "ChatGPT", "Codex", "2.16.1"), free: true, cliVersion: "0.178.0" },
  { ...agent("antigravity-acp", "Gemini", "Antigravity"), free: true },
  { ...agent("grok-build", "Grok", "Grok Build", "1.2.0"), free: true, cliVersion: "1.2.0" },
];
// Each agent offers one sign-in (Agent Bridge picks it).
const methods = [{ id: "claude-ai-login", name: "Claude Subscription", description: "Use Claude subscription", kind: "terminal" }];
const googleMethods = [{ id: "oauth-personal", name: "Continue with Google", description: "Log in with your Google account" }];

// Agents from ~/.eyepatch/agents.json, after the supported ones.
const custom = (id, name, command, more = {}) => ({ id: `custom:${id}`, name, custom: true, command, ...more });
const customFile = { path: "~/.eyepatch/agents.json", error: null };
const bridgePath = "/Users/person/Library/Application Support/Eyepatch/eyepatch-agent-bridge";

const full = {
  connected: true,
  userScripts: true,
  agents: { customFile, bridgePath, list: [
    ...list,
    custom("pi", "Pi", "pi-acp", { check: "started", version: "0.4.2" }),
    custom("opencode", "OpenCode", "opencode", { args: ["acp"], check: "failed", checkError: "command not found: opencode" }),
  ], installing: { id: "grok-build", name: "Grok Build", phase: "downloading", received: 84e6, total: 199e6, update: true }, installError: { id: "antigravity-acp", message: "the download's checksum didn't match" } },
  auths: {
    "claude-acp": { agent: "Claude", state: "authenticated", accounts: [{ label: "Claude Max", email: "person@example.com" }], methods },
    "codex-acp": { agent: "ChatGPT", state: "authenticated", accounts: [], methods: [{ id: "chat-gpt", name: "Login with ChatGPT" }], restartPending: true },
    "grok-build": { agent: "Grok", state: "unauthenticated", accounts: [], methods: [{ id: "grok_cli_login", name: "Grok Login", kind: "terminal" }], error: "the link expired" },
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
const partial = { connected: true, userScripts: true, agents: { bridgePath, list: list.map((a) => ({ ...a, installedVersion: null })) }, auths: {}, mods: [] };
const scripts = { ...partial, userScripts: false };
const agents_file_error = structuredClone(fresh);
agents_file_error.agents.customFile = { ...customFile, error: "Line 4: expected ',' or '}' after a value" };

// Installing and authenticating, step by step: state changes, and where the flow is.
const more = {
  "grok-build": { installedVersion: null },
};
const catalog = list.map((a) => ({ ...a, ...more[a.id] }));
const installing = (phase, more = {}) => ({ agents: { installing: { id: "grok-build", name: "Grok Build", phase, received: 0, total: null, update: false, ...more } } });
const grokAuth = (more = {}) => ({ auths: { "grok-build": { agent: "Grok", state: "unauthenticated", accounts: [], methods: [{ id: "grok_cli_login", name: "Grok Login", kind: "terminal" }], ...more } } });
const claudeAuth = (more = {}) => ({ auths: { "claude-acp": { agent: "Claude", state: "unauthenticated", accounts: [], methods, ...more } } });
const installed = { agents: { list: catalog.map((a) => (a.id === "grok-build" ? { ...a, installedVersion: "1.0.116" } : a)) } };
const loginOutput =
  "Signing in with Grok...\n\nOpen this URL to sign in:\n  https://auth.x.ai/oauth2/authorize?response_type=code&client_id=b1a00492&redirect_uri=http%3A%2F%2F127.0.0.1%3A33587%2Fcallback&referrer=grok-build";
export const SCREENS = {
  "install-starting": { flow: { screen: "install", id: "grok-build" } },
  downloading: { flow: { screen: "install", id: "grok-build" }, ...installing("downloading", { received: 84e6, total: 175.7e6 }) },
  "downloading-node": { flow: { screen: "install", id: "grok-build" }, ...installing("node", { received: 12e6, total: 48e6 }) },
  unpacking: { flow: { screen: "install", id: "grok-build" }, ...installing("extracting") },
  "waiting-for-other-install": { flow: { screen: "install", id: "grok-build" }, ...installing("waiting") },
  "install-failed": { flow: { screen: "install", id: "grok-build" }, agents: { installError: { id: "grok-build", message: "the download's checksum didn't match" } } },
  "checking-after-install": { flow: { screen: "auth", id: "grok-build", started: false, since: Infinity }, ...installed, ...grokAuth({ state: "unknown" }) },
  starting: { flow: { screen: "auth", id: "grok-build", started: true }, ...installed, ...grokAuth() },
  terminal: { flow: { screen: "auth", id: "grok-build", started: true, seen: true }, ...installed, ...grokAuth({ signIn: { methodId: "grok_cli_login", name: "Grok Login", output: loginOutput } }) },
  "terminal-with-code": {
    flow: { screen: "auth", id: "claude-acp", started: true, seen: true },
    ...claudeAuth({ signIn: { methodId: "claude-ai-login", name: "Claude Subscription", output: "Browser didn't open? Use the url below to sign in:\n\nhttps://claude.ai/oauth/authorize?code=true&client_id=9d1c250a&response_type=code\n\nPaste code here if prompted >" } }),
  },
  browser: { flow: { screen: "auth", id: "claude-acp", started: true, seen: true }, ...claudeAuth({ signIn: { methodId: "claude-ai-login", name: "Claude Subscription", output: "" } }) },
  restarting: { flow: { screen: "auth", id: "grok-build", started: true, seen: true }, ...installed, ...grokAuth({ state: "authenticated", restartPending: true }) },
  "checking-after-auth": { flow: { screen: "auth", id: "grok-build", started: true, seen: true }, ...installed, ...grokAuth({ state: "unknown" }) },
  // No flow (the dialog closed): only the page.
  "closed-during-install": { flow: undefined, ...installing("downloading", { received: 84e6, total: 175.7e6 }) },
  "closed-not-authenticated": { flow: undefined, ...installed, ...grokAuth() },
  "already-authenticated": { flow: { screen: "auth", id: "grok-build", started: true, seen: true, already: true }, ...installed, ...grokAuth({ state: "authenticated", accounts: [{ label: "person@example.com" }] }) },
  "auth-failed": { flow: { screen: "auth", id: "grok-build", started: true, seen: true }, ...installed, ...grokAuth({ error: "it didn't finish (exit 1). Login timed out" }) },
};
const screen = variant === "dialog" ? (SCREENS[new URLSearchParams(location.search).get("screen")] ?? SCREENS["closed-not-authenticated"]) : null;
/** Where the flow starts, for ?demo=dialog. */
export const dialogFlow = screen && screen.flow;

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
    for (let i = 0; i <= 10; i++) later(300 + i * 250, () => (state.agents.installing = { id: a.id, name: a.via ?? a.name, phase: "downloading", received: (total * i) / 10, total }));
    later(3200, () => (state.agents.installing = { id: a.id, name: a.via ?? a.name, phase: "extracting" }));
    later(4000, () => {
      state.agents.installing = null;
      a.installedVersion = a.cliVersion = "1.0.0";
      state.auths[a.id] = { agent: a.name, state: "unknown", accounts: [], methods: a.id === "antigravity-acp" ? googleMethods : methods, checking: true };
    });
    later(5000, () => Object.assign(state.auths[a.id], { state: "unauthenticated", checking: false }));
  }
  if (msg.type === "auth_start") {
    const auth = state.auths[msg.agentId];
    // Gemini and Grok don't say which account they're signed in to.
    const account = ["antigravity-acp", "grok-build"].includes(msg.agentId) ? null : { label: "Claude Max", email: "person@example.com" };
    // Antigravity signs out first when it's signed in (agents::sign_out_args).
    const out = auth.state === "authenticated" && msg.agentId === "antigravity-acp" ? 1500 : 0;
    signIns[msg.agentId] = [
      ...(out ? [later(100, () => (auth.signIn = { methodId: msg.methodId, name: msg.methodId, output: "", signingOut: true }))] : []),
      later(out + 400, () => (auth.signIn = { methodId: msg.methodId, name: msg.methodId, output: "" })),
      later(out + 3500, () => {
        delete auth.signIn;
        Object.assign(auth, { state: "authenticated", accounts: account ? [account] : [] });
      }),
    ];
  }
}

export function connect() {
  const listeners = [];
  const state = structuredClone(screen ? dialogState() : ({ setup, walk, partial, scripts, fresh, agents_file_error, folder_missing, folder_default_missing, folder_custom, folder_error, updating, update_failed, too_old, extension_outdated }[variant] ?? full));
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
      // Your agent adds itself to agents.json: Agent Bridge sees the file change, starts it, and lists it.
      // Fixing Goose: your agent changes its entry, and it starts this time.
      const goose = state.agents.list.find((a) => a.id === "custom:goose");
      if (msg.type === "demo_existing" && goose?.check === "failed") {
        Object.assign(goose, { check: "checking", checkError: null, envNames: ["GOOSE_PROVIDER", "GOOSE_MODEL"] });
        setTimeout(() => (Object.assign(goose, { check: "started", version: "1.9.0" }), emit()), 2000);
      }
      if (msg.type === "demo_existing" && !goose) {
        const fails = state.agents.list.some((a) => a.id === "custom:pi");
        const added = fails
          ? custom("goose", "Goose", "/Users/person/.local/bin/goose", { args: ["acp"], envNames: ["GOOSE_PROVIDER"], check: "checking" })
          : custom("pi", "Pi", "/opt/homebrew/bin/pi-acp", { envNames: ["ANTHROPIC_API_KEY"], check: "checking" });
        setTimeout(() => (state.agents.list.push(added), emit()), 2000);
        const done = fails ? { check: "failed", checkError: "it quit before answering initialize (exit 1): unknown provider" } : { check: "started", version: "0.4.2" };
        setTimeout(() => (Object.assign(added, done), emit()), 4000);
      }
      if (msg.type === "agent_remove" && msg.id.startsWith("custom:")) {
        state.agents.list = state.agents.list.filter((a) => a.id !== msg.id);
        return emit();
      }
      if (variant === "walk") return simulate(state, msg, emit);
      if (variant === "fresh") simulate(state, msg, emit); // installs and sign-ins play out here too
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
