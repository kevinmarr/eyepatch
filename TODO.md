# TODO

Work left before Eyepatch is a product other people can install. Roughly
in order.

## 1. Setup flow

The Options page is the setup page: Chrome opens it on install, and it has a
checklist (Agent Bridge running, Allow User Scripts, an agent installed), the
installed agents with sign-in, and the agent catalog. Still needed:

- **Go straight to sign-in after installing an agent.** Today a freshly
  installed agent that isn't signed in shows a red "Not authenticated", as if
  something went wrong, and you have to click Authenticate. Instead, once the
  install finishes and the agent reports it's signed out, open its
  authentication methods (or start the only one) right away, and don't show
  the red line during setup.
- **Say what to do once setup is done.** After the last step, Settings just
  shows the checks and leaves you wondering what's next. Tell people to open
  a website and click Eyepatch's toolbar icon (perhaps pin it to the toolbar
  first) to open the side panel and ask for a change. Maybe a button that
  opens an example page with the panel ready.

- **Signing secrets:** the release workflow signs and notarizes the macOS
  builds once the Apple secrets it lists are set; until then they're ad-hoc
  signed (fine with the `curl | sh` installer, which doesn't quarantine).
  Windows builds are unsigned (SmartScreen); `irm | iex` doesn't mark them
  either.
- **First release:** push `v0.1.0` and run the install command on a Mac and
  a Linux machine that never had the dev setup. Then the first real update:
  release `v0.1.1`, point `BRIDGE_VERSION` at it in an unpacked copy, and
  watch Eyepatch update Agent Bridge (`bun run test:update` does this with a
  fake release, on Linux only so far).
- **Shorter install URL** (a domain): the raw.githubusercontent.com command
  doesn't fit in the Setup step's box.

## 2. Test in real Chrome

Only tested with the fake extension (`npm run fake-extension`), a mock-up of
the side panel, or not at all:

- Agent Bridge on Windows: registry keys, zip handling, musl, the browser 
  tools' socket and the dev socket (named pipes on Windows), and the dev 
  shim's `.cmd` launcher.
- npm agents on Bun beyond starting a chat: the npm agents we offer were
  checked up to `session/new` (most stop at "authenticate first"), not
  through a real conversation. Claude Agent on Windows comes from npm too.
- Browser tools with agents other than Claude Agent, Cursor, and Codex (only 
  those three were tried), including whether screenshots reach the model.

## 3. Agents

Settings → Add an agent lists every registry agent; opening one offers
"Eyepatch managed" or "Existing installation" (`inspect` / `useExisting` in
`agent-bridge/src/agents.ts`). Before merging, finish what couldn't be done
from a sandbox that blocked agentclientprotocol.com and its registry CDN:

- **Check the guessed commands against the live registry.** For each agent
  in `registry.json` (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json),
  find the command a hand install puts on the PATH and the arguments that
  start it in ACP mode, from the agent's own docs. Today
  `localCommandNames` guesses: `KNOWN_COMMANDS` (written from memory:
  gemini, copilot, opencode, pi-acp), then the npm package's unscoped name,
  then the archive's command; and it reuses the registry's args, which may
  not match a hand-installed version (Gemini's flag has been renamed
  before). Fix `KNOWN_COMMANDS`, add per-agent ACP args where they differ,
  and say in a comment where each came from. Also review `HIDDEN` and
  `NO_MANAGED_COPY` against the current registry.
- **ACP documentation link.** The "How to set up <agent> for ACP" link goes
  to the agent's `website`/`repository` from the registry. Look for a page on
  https://agentclientprotocol.com that tells users how to start an agent in
  ACP mode (or a per-agent page) and link that instead, or as well, if it
  exists. Check where each featured agent's `website`/`repository` lands.
- **Other agents with an adapter.** Claude's existing installation is our
  copy of `@agentclientprotocol/claude-agent-acp` (npm, without its bundled
  Claude Code, ~50 MB vs ~450 MB) run with `CLAUDE_CODE_EXECUTABLE` set to
  the user's `claude` (`ADAPTERS` in agents.ts). Check whether other agents
  (e.g. Codex's `codex-acp`) are adapters that can use the user's CLI the
  same way. Also: the adapter installs npm's latest, not the registry's
  version; and confirm that it really uses the user's existing `claude`
  login.
- **Sizes.** "Uses approximately…" is npm's unpacked sizes summed over the
  dependency tree (close: 52 MB estimated vs 50 MB for Claude's adapter) or,
  for downloaded agents, the archive's compressed size, which understates
  what it unpacks to. Calibrate the archive case against real installs.
- **Test with real agents**, on macOS with Chrome starting Agent Bridge
  (the login-shell PATH lookup should find Homebrew and npm installs), the
  agents Eyepatch can't run (pi ACP, Nova, Qoder, MiniMax Code) through
  your own Node, and Windows (`.cmd` shims, `Bun.which`).
- **Exposure through `CLAUDE_CODE_EXECUTABLE`.** The adapter then passes MCP
  servers on the `claude` command line, so a conversation's browser-tools
  token (`EYEPATCH_TOOLS_TOKEN`, see `tools.ts`) shows in `ps`. The socket it
  opens is owner-only (0600) on macOS and Linux; check the named pipe's ACL
  on Windows.

## 4. Mods

- **Updates for imported mods** (`agent-bridge/src/updates.ts`): checked
  daily and from Settings' "Check for updates"; try it with a real Greasy
  Fork script. An edited mod stops getting offers for good; there's no way
  yet to drop your changes and take the update.
- **`unsafeWindow`** in isolated scripts is a bridge to the page's `window`
  (`extension/unsafe-window.js`). Untested with real-world scripts (e.g. ones
  that hook page functions heavily); each access is a synchronous round trip.
- **More of the GM API:** `GM_webRequest`. Forbidden headers in
  `GM_xmlhttpRequest` (Cookie, Referer, User-Agent...) are set with a
  declarativeNetRequest session rule; they aren't reapplied after a redirect.
  `GM_notification`'s `onclick` is untested (the GM
  suite can't click a notification); `ondone` is covered. `GM_download` and
  `GM_cookie` use optional permissions that Settings asks for on the mod's
  row; the GM suite runs with them pre-granted, so check the "Allow
  downloads" button and the not-yet-allowed error by hand.
- **UserCSS:** preprocessors (Stylus, Less) aren't supported. `@var` values
  are editable in Settings (kept in `mods-state.json`); `test:e2e` covers a
  select, the other controls were only checked with `options.html?demo`.

## 5. Chrome Web Store

The privacy policy is `PRIVACY.md` and `bun run package:extension` makes the
zip. Still:

- **Store images:** icon, promo tile and screenshots (the side panel over a
  real site, mid change, and the site after).
- **First upload:** `bun run package:extension --key key.pem`, and check the
  ID the dashboard shows is `ilbbppjdddgjalodmdcmgdigaakgblpe` before
  submitting. (Unverified: that the store still takes `key.pem` in the zip to
  keep the ID.)
