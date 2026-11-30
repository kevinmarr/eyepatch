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
`agent-bridge/src/agents.ts`).

Done (checked against the live registry and each agent's docs, Nov 2026):
commands, ACP args and setup links for a hand-installed copy are in
`HAND_INSTALLED`, with sources in comments; `HIDDEN` drops the retired
`github-copilot` entry and hides `opencode-v2` (a duplicate of OpenCode).
agentclientprotocol.com has no "start an agent in ACP mode" page, so the
link goes to each agent's own ACP page where there is one. Codex
(`CODEX_PATH`), Amp (`AMP_CLI_PATH`) and pi (`PI_ACP_PI_COMMAND`) became
adapters like Claude's, and adapters install the registry's version.
Downloaded agents' sizes are now read from the archive (zip central
directory, gzip trailer), within 4% of real installs. Gemini and OpenCode
installed by hand passed the ACP check as existing installations.

The agent view is two radio cards with an Install / Use button. There's no
way to edit the command any more: a wrong command is a bug in
`HAND_INSTALLED`. Older versions' ACP flags are tried in turn (`olderArgs`:
Gemini's `--experimental-acp`), and an agent that quits without answering
`initialize` now fails the check instead of passing it. For anything else
(wrappers, unusual flags), `EYEPATCH_AGENT` still takes any command.

Still to do:

- **Try the new adapters.** Codex, Amp and pi through their adapters, with
  the user's own CLI, were never run (only Claude's was). Check that each
  holds a conversation on Bun. Codex's adapter warns that a `codex` version
  other than the one it depends on may not work. pi-acp checks `pi
  --version` from the PATH whatever `PI_ACP_PI_COMMAND` says, so adapters
  get the login shell's PATH. Also confirm that Claude's adapter really uses
  the user's existing `claude` login.
- **Registry entries that disagree with their docs:** siGit's registry
  entry passes no args, but its docs say ACP needs `--acp`, so the managed
  copy may open the terminal UI (the existing installation passes `--acp`).
  Factory's docs say `droid exec --output-format acp`; the registry uses
  `acp-daemon` (kept). The `olderArgs` fallback is untested against a real
  pre-0.33 Gemini.
- **Test with real agents**, on macOS with Chrome starting Agent Bridge
  (the login-shell PATH lookup should find Homebrew and npm installs), the
  agents Eyepatch can't run (Nova, Qoder, MiniMax Code) through your own
  Node, and Windows (`.cmd` shims, `Bun.which`).
- **Exposure through `CLAUDE_CODE_EXECUTABLE`.** The adapter then passes MCP
  servers on the `claude` command line, so a conversation's browser-tools
  token (`EYEPATCH_TOOLS_TOKEN`, see `tools.ts`) shows in `ps`. The socket it
  opens is owner-only (0600) on macOS and Linux; check the named pipe's ACL
  on Windows. Check whether Codex's and Amp's adapters do the same.
- **GM notifications:** `bun run test:gm` fails "notification: remove calls
  ondone" (Eyepatch doesn't call `ondone` when a script removes its
  notification; Violentmonkey does).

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
