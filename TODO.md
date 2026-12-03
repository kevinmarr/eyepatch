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

- **macOS Install button:** Settings downloads
  `eyepatch-agent-bridge-darwin-<arch>.pkg` from the release for
  `BRIDGE_VERSION` (v0.1.1 is the first with one). Try the button on a Mac
  that never had the dev setup, and the first real update: an unpacked copy
  with `BRIDGE_VERSION` ahead of the installed one should update Agent Bridge
  (`npm run test:update` does this with a fake release, on Linux only so far).
- **Windows:** builds are unsigned (SmartScreen); `irm | iex` doesn't mark
  them. An Install button there needs code signing (e.g. Azure Trusted
  Signing) and a per-user installer that writes the HKCU keys.
- **Shorter install URL** (a domain): the raw.githubusercontent.com commands
  don't fit in the Setup step's box (Linux and Windows).

## 2. Test in real Chrome

Only tested with the fake extension (`npm run fake-extension`), a mock-up of
the side panel, or not at all:

- Agent Bridge on Windows: registry keys, zip handling, the browser tools'
  socket and the dev socket (named pipes on Windows), the dev shim's `.cmd`
  launcher, and the Node download (a .zip there). The Rust rewrite was only
  compiled for Windows (and checked with clippy), never run or tested there;
  the release workflow runs `cargo test` on Windows for the first time.
  Windows builds also lost their file details ("Eyepatch Agent Bridge" in
  Task Manager), which would need a resource compiled in.
- npm agents beyond starting a chat: the npm agents we offer were checked up
  to `session/new` (most stop at "authenticate first"), not through a real
  conversation. Since the Rust rewrite they run on Node (yours, or one
  downloaded into `~/.eyepatch/runtime`); Nova, Qoder, MiniMax Code and Codex
  were installed that way and started a chat (Linux). Claude Agent on Windows
  comes from npm too.
- Agent Bridge on macOS since the Rust rewrite: built and signed only by the
  release workflow, so first try a release build (self-update, the
  same-team codesign check, the .pkg) on a real Mac.
- Browser tools with agents other than Claude Agent, Cursor, and Codex (only 
  those three were tried), including whether screenshots reach the model.

## 3. Agents

- **Use an agent you already installed** instead of a managed copy, for
  people who want to control the version or save disk space (Claude's
  managed copy is ~470 MB; an adapter pointed at your own `claude` is ~50
  MB). Built and then parked, since nobody had asked for it yet: branch
  `parked/agents-use-existing-installations` (Settings → Add an agent offers
  "Eyepatch managed" or "Existing installation"; adapters for Claude, Codex,
  Amp and pi; per-agent commands, ACP args and setup links checked against
  each agent's docs, Nov 2026; download sizes read from archives). Its
  TODO.md lists what was left. It's ~1,000 lines and its per-agent tables
  need upkeep as agents change. Today only the `EYEPATCH_AGENT` env var
  does this, for one agent and outside the UI. It would also unlock pi ACP,
  in `not_offered` (`agent-bridge/src/agents.rs`).
## 4. Mods

- **Our own color picker for `@var color`.** In Chrome's side panel the
  native `<input type="color">` usually needs two clicks to open (fine in
  Settings); opening it from a button with `showPicker()` didn't help. Build
  a popover like Chrome's (saturation/brightness area, hue slider, eyedropper,
  R/G/B or hex fields) from `.menu`, as the dropdown is, in
  `extension/mod-vars.js`. Chrome's picker lets you enter RGB, HSL or hex,
  but the input's value is always `#rrggbb`: a `@var color` whose value is
  `rgb(…)`, a name or has alpha gets a text field instead today. Ours could
  take those too.
- **Updates for imported mods** (`agent-bridge/src/updates.rs`): checked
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
