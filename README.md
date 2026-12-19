# Eyepatch

Modify any website by chatting with a coding agent from Chrome's side panel.
The agent (Claude Code, Codex, Antigravity or Grok Build) runs on your
machine and talks to the extension through **Eyepatch Agent Bridge**, Eyepatch's
companion app, using the
[Agent Client Protocol](https://agentclientprotocol.com). In anything
people read (the extension, installers, this README's Install section),
call it "Eyepatch Agent Bridge", never just "Agent Bridge", so it's clearly
part of Eyepatch and not third-party software. Code and developer notes may
shorten it.

```
side panel ⇄ service worker ⇄ native messaging ⇄ Agent Bridge ⇄ ACP (stdio) ⇄ agent
                    │                          │
            runs browser tools ◀── MCP (stdio) ┘
            registers mods as user scripts ◀── watches the mods folder
```

## Install

Chrome starts Eyepatch Agent Bridge itself when the extension needs it (native
messaging), and stops it when Chrome quits. Nothing listens on a port.

1. Install the extension from the
   [Chrome Web Store](https://chromewebstore.google.com/detail/eyepatch/ilbbppjdddgjalodmdcmgdigaakgblpe)
   (unlisted for now, so it's only found through that link). To run it from
   source instead: download this repo
   ([zip](https://github.com/kevinmarr/eyepatch/archive/refs/heads/main.zip)),
   open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and pick the `extension/` folder.
2. Chrome opens Eyepatch's welcome page, which lists the setup steps and
   then walks through them. Its first step is installing Eyepatch Agent
   Bridge, and you don't need to download anything yourself. On macOS and
   Windows it's an **Install** button: it downloads a signed installer from
   the [release](https://github.com/kevinmarr/eyepatch/releases) (a
   notarized package on macOS, a setup `.exe` on Windows); open it from
   Chrome's downloads. It installs for you only (no password). On Windows it
   opens no console window, and adds Eyepatch Agent Bridge to Settings →
   Apps → Installed apps, with an uninstaller. On Linux the page shows a
   command to copy into a terminal.

   Either way, the page installs the exact version of Eyepatch Agent Bridge
   that the extension talks to. It goes in
   `~/Library/Application Support/Eyepatch` (macOS),
   `~/.local/share/eyepatch` (Linux) or `%LOCALAPPDATA%\Eyepatch` (Windows)
   and is registered with every Chromium-based browser. After that, Eyepatch
   updates Eyepatch Agent Bridge itself (see [Updates](#updates)).
3. The welcome page then links to **Allow User Scripts** (mods need it) and
   installs a coding agent.
4. Click the toolbar icon to open the side panel and ask for a change.
   Settings has the same steps, for anything left unfinished.

Eyepatch Agent Bridge shows up as `eyepatch-agent-bridge` in Activity Monitor or Task
Manager while Chrome runs it. Each Chrome profile (or browser) with Eyepatch
runs its own Eyepatch Agent Bridge, and they all share one set of mods, chats,
installed agents and agent authentication, in `~/.eyepatch`.

### Installing Eyepatch Agent Bridge by hand

You normally don't need this: the welcome page and Settings install it for
you. If you want to install or repair it from a terminal anyway, these
scripts download a release, check it against the release's checksums and
register it. On macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/kevinmarr/eyepatch/main/install.sh | sh
```

On Windows, in PowerShell (not Command Prompt):

```powershell
irm https://raw.githubusercontent.com/kevinmarr/eyepatch/main/install.ps1 | iex
```

They install the latest release; set `EYEPATCH_VERSION` (for example
`EYEPATCH_VERSION=0.2.0`) to pick a version.

### Uninstall

Removing the extension leaves Eyepatch Agent Bridge behind, since other
browsers and profiles may use it. It does nothing without Eyepatch: it only
runs while a browser with Eyepatch starts it. Chrome opens
[eyepatch.dev/uninstalled](https://eyepatch.dev/uninstalled) after Eyepatch is
removed, which asks why and says how to uninstall Eyepatch Agent Bridge too.

On Windows, uninstall **Eyepatch Agent Bridge** in Settings → Apps → Installed
apps. Otherwise run `eyepatch-agent-bridge uninstall` in its folder:

```bash
~/Library/Application\ Support/Eyepatch/eyepatch-agent-bridge uninstall   # macOS
~/.local/share/eyepatch/eyepatch-agent-bridge uninstall                    # Linux
```

(On Windows without an Installed apps entry, which means it came from
`install.ps1`, run `%LOCALAPPDATA%\Eyepatch\eyepatch-agent-bridge.exe uninstall`.)
It removes itself, its registrations with the browsers, and what it can
download or make again in `~/.eyepatch` (agents, Node, logs, caches, deleted
mods). Your mods, their settings and your chats stay in `~/.eyepatch` (and
your mods in the folder you chose, if you chose one); delete it to remove them
too. Run from source, `uninstall` only removes the registrations.

Reinstalling Eyepatch picks up the same mods and chats, and the welcome page
doesn't open when Eyepatch Agent Bridge is already running.

### From source

Agent Bridge is written in Rust. With [Rust](https://rustup.rs) installed,
register the dev host once, then run Agent Bridge in a terminal:

```bash
cd agent-bridge && cargo run -- install --dev
```

```bash
cargo run -- dev
```

`install --dev` points the browsers at a small shim that connects to the Agent
Bridge `cargo run -- dev` runs (see [Dev loop](#dev-loop)). To have Chrome run
a standalone build instead, `cargo build --release`, then run
`target/release/eyepatch-agent-bridge install`. Load the extension unpacked as above.

## Tabs and chats

Each tab has its own side panel and its own chat. Switching tabs hides the
panel, and switching back shows it again with the conversation intact.
Several tabs can have chats going at once, each with its own agent and model,
and each agent's browser tools act only on its own tab (and its workspace,
below). A chat continues if
the tab navigates to another page. Closing the tab ends the chat; it's saved
in `~/.eyepatch/sessions/`.

Tabs using the same agent share one copy of it running in Agent Bridge. An
agent that no open tab uses is stopped.

The ⋮ menu in the side panel lists the mods for the page you're on (with an
on/off switch each), your recent chats, and Settings. Clicking a past chat
restores it into the tab. Agents that can reopen a conversation over ACP
(Claude Agent and Codex do) carry on where it left off; others show the old
chat and start a new conversation with your next message.

## Agents

Agents are installed and removed on the Options page (right-click the toolbar
icon → **Options**). New tabs start with the agent you installed or picked
most recently.

Eyepatch offers a few agents, each tried with it: Claude Code, Codex,
Antigravity and xAI's Grok Build, listed in `SUPPORTED` in
`agent-bridge/src/agents.rs`. Eyepatch names them by the AI subscription
they sign in with (Claude, ChatGPT, Gemini, Grok), which stays put
while the agents behind them change; the agent list adds "via Antigravity". The [ACP registry](https://agentclientprotocol.com/get-started/registry)
has many more, but each agent needs its own adjustments to work well. Any
other ACP agent you've installed can be added as a custom agent (below).

Their versions and downloads come from the ACP registry, the same one Zed
uses. Like Zed, Eyepatch installs its own copy of the agent you pick in
`~/.eyepatch/agents/<id>/<version>`, so it always has a version that works
with ACP:

- Agents published as downloads (Claude Code, Antigravity, Grok Build) are
  downloaded and checked against the registry's checksum.
- Agents published as npm packages (Codex, Grok Build) are
  installed with npm and run on Node.js. Your own Node is used if it's version
  22 or newer (on your `PATH`, or Homebrew's); otherwise the first npm agent
  you install downloads Node 24 from nodejs.org into `~/.eyepatch/runtime`,
  checked against its published checksums. `EYEPATCH_SYSTEM_NODE=0` always
  uses that copy.
- When the registry lists a newer version, it's installed in the background and
  used once the agent is idle. The old copy is then removed.

Copies can be large: Claude Agent is about 200 MB to download and 425 MB on
disk, since it includes Claude Code. Agents usually share sign-in with their
regular install, so if you already use one you're probably signed in.

On a Mac without the Command Line Developer Tools, `git` is a stub that shows
an "install the tools" dialog each time it runs, and agents like Codex run it
during every turn. Agent Bridge then starts agents with `~/.eyepatch/shims`
ahead of their `PATH`, holding a `git` that just fails, so no dialog appears.
Once the tools are installed, agents use the real `git` again.

To start a new chat with a different agent, click the agent's name at the top
of the side panel and pick one of your installed agents; **Add more agents**
opens the Options page. The model
menu under the message box is per tab too; the model you pick last for an
agent is what its new chats start with.

The browser tools reach every agent as an ordinary stdio MCP server named
`eyepatch`, which ACP requires all agents to support. The agent starts
`eyepatch-agent-bridge mcp` (Agent Bridge's own executable) for each chat; it's only a
pipe to Agent Bridge over a local socket (`~/.eyepatch/tools-<pid>.sock`,
owner-only),
with a per-chat token that ties its tool calls to that chat's tab.

While it works, the agent uses a **workspace**: a tab of its own, opened in
the background at the page your message was about, in a collapsed "Eyepatch"
tab group right after your tab, and laid out at your tab's viewport size. It
reloads, navigates and resizes the workspace, so you can keep using your tab; it can also read your tab, as you
see it, but never reloads, navigates or resizes it. Its CSS changes reach
your tab live; its script changes reload your tab once, when its turn ends.
The workspace closes then too. Where Eyepatch can't run mods (chrome://
pages, the Web Store) there's no workspace, and the tools read your tab.

The agent can screenshot either tab whether or not you're looking at it, and
its workspace at other viewport widths, to see layouts the page only has at
those widths. A screenshot of the tab you're looking at is an ordinary
capture. The others go through Chrome's `debugger` API: Eyepatch attaches to
that one tab, resizes its viewport the way DevTools' device toolbar does if
asked, captures, and puts the width back. While it's attached, Chrome shows
"Eyepatch started debugging this browser" (in every tab; it doesn't mean
Eyepatch can see them), and it stays attached for 5 seconds after a
screenshot so a run of them shows the bar once. Eyepatch also attaches to
the workspace to wake it if Chrome froze it in the background, and, if you
resize the window or side panel mid-turn so your tab's width no longer
matches it, to hold it at your size until the turn ends (with the bar up).
The agent only chooses the widths; it can't send debugger commands of its
own.

### Custom agents

**Add a custom agent** (in Settings and on the welcome page) connects
Eyepatch to an ACP agent already installed on your computer. It gives you a
prompt to paste into that agent, which adds itself to `~/.eyepatch/agents.json`
in Zed's [`agent_servers`](https://zed.dev/docs/ai/external-agents) format:

```json
{
  "agent_servers": {
    "Pi": { "type": "custom", "command": "pi-acp", "args": [], "env": {} }
  }
}
```

Entries Zed installs itself (with no `command`) are skipped, so Zed's own
`settings.json` section can be copied as is. Agent Bridge watches the file:
each agent is started once to check it answers ACP's `initialize`, at startup
and whenever its entry changes, and shows in Settings with its command or why
it couldn't start. A broken file keeps the agents it last read and shows the
line of the error. An agent's ⋮ menu has **Edit in agents.json**, which opens
the file, and **Remove**, which takes it out.

The prompt has the agent test its entry before writing it:

```bash
eyepatch-agent-bridge check-agent '{"command": "pi-acp", "args": []}'
```

`check-agent` takes an entry, `{"Name": {...}}` or a whole file, or with no
argument checks every agent in `agents.json`; it exits 1 if one fails.

Custom agents start with your login shell's environment (`$SHELL -l -i -c`,
captured once, so `PATH` and keys set in `~/.zshrc` reach them, as from a
terminal), with the entry's `env` on top. The values in `env` stay in Agent
Bridge; Settings only shows their names. Eyepatch doesn't adjust custom agents
the way it does the agents it offers: they get every sign-in method they
report, except ones that run in a terminal (pi's and OpenCode's open a
full-screen login, which Eyepatch can't host). For those, Settings and the side
panel say to sign in from a terminal, with **Check again** for when you have.

## Signing in

Eyepatch uses your agent's existing sign-in; it doesn't manage credentials.
If you're already signed in to Claude Code or Codex, there's nothing to do.

The Options page lists each installed agent with whatever account it reports
(Claude Agent reports one; Codex doesn't) and **Reauthenticate** in its ⋮ menu.
Each agent has one way to sign in: with your own account, in the browser (a
subscription, a ChatGPT, Google or GitHub account). API keys and cloud
accounts aren't offered; add the agent you've installed yourself as a
custom agent for those. Agent Bridge picks
that method from the ones the agent reports over ACP (`SUPPORTED` again).
Some the agent runs itself. Others are commands Agent Bridge runs, relaying a
box to paste a code back if the command asks for one. While the
Options page is open, Agent Bridge keeps every installed agent running so they
can report their status.

If an agent reports it's signed out, the side panel shows an **Authenticate**
button that opens the Options page at that agent. There, **Check again**
restarts the agent so it re-reads its credentials, for when you signed in
somewhere else (e.g. in a terminal). Signing in through a command also
restarts the agent; if a tab is mid-reply with it, the restart waits for the
reply to finish.

## Working in the background

Agents keep working when the side panel is closed or you switch tabs. When
you're not watching a tab's panel, Chrome notifications (naming the tab) tell
you when its agent:

- finishes a turn, or
- needs permission or has a question.

Clicking a notification brings up that tab with its side panel open.

Each tab's toolbar badge shows the same thing at a glance: a red `!` when it
needs you, a blue `•••` while its agent is working, and a green `✓` when it has
finished and you haven't looked yet. Otherwise it shows how many mods are
running on the page, in gray.
On macOS, Chrome itself needs notification permission (System Settings →
Notifications → Google Chrome).

## Mods

Each mod is one file in the mods folder, in a format that userscript
managers already use, so mods move between Eyepatch and those managers
unchanged:

- `<id>.user.css` is a [UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS)
  style, as Stylus uses: a `/* ==UserStyle== */` header, then CSS in
  `@-moz-document` blocks that say where it applies.
- `<id>.user.js` is a userscript, as Tampermonkey, Violentmonkey and
  Greasemonkey use: a `// ==UserScript==` header (`@match`, `@grant`, …),
  then the script.

The mods folder is `~/.eyepatch/mods` unless you choose another in Settings
(**Change…** under the mods; Eyepatch Agent Bridge shows the system's folder
dialog), for example one in a git repository or a synced folder. The mods move
into the folder you choose (and back, with **Use default**). Every browser and
profile with Eyepatch uses the same mods folder, and follows within a few
seconds when another changes it. A chosen folder that isn't there (a disk
that isn't plugged in) shows as not found, and is used again once it's back;
Eyepatch never creates it.

The agent's working directory is the mods folder. Eyepatch's guide to the
formats ([agent-guide.md](agent-bridge/src/agent-guide.md)) is the agent's system
prompt, or the start of a chat's first message for agents that don't take one, so
`CLAUDE.md`/`AGENTS.md` there are yours for extra instructions. Whether each mod is on is kept in
`~/.eyepatch/mods-state.json`, not in the file.

The Options page lists every mod by site (mods for several sites or every
site under **Other mods**), with an on/off switch, show-in-folder and delete (deleted mods move to `~/.eyepatch/trash/`).
Opening a `.user.js` or `.user.css` URL, for example Greasy Fork's Install
button, opens Settings and offers to install it. To add a file you already
have, drop it into the folder.

Files apply live. Styles hot-swap in every open tab, including when they're
turned on or off. A script change reloads the tab
whose agent made it, not other tabs on the same site (they pick it up when they
next load). Edits you make by hand, or with Claude Code in a terminal, reload
every matching tab.

### Userscript support

Scripts run the way userscript managers run them: inside a function, after
their `@require` files (downloaded once into `~/.eyepatch/cache/`, checked
against any `#sha256=…`). Supported:

- **Where:** `@match`, `@exclude-match`, `@include` and `@exclude` (globs, `.tld`
  and `/regexes/`), `@run-at`, `@noframes`.
- **World:** as in Tampermonkey, a script that grants nothing runs in the page's
  own JS world, and one with grants runs in an isolated world that sees only the
  DOM. Each script gets its own isolated world, so scripts can't see each
  other's globals. `@inject-into page|content` (Violentmonkey) and `@sandbox`
  (Tampermonkey) choose explicitly.
- **GM API** (`GM_*` and `GM.*`): `addStyle`, `addElement`, `getValue`,
  `setValue`, `deleteValue`, `listValues`, `getValues`, `setValues`,
  `deleteValues`, `addValueChangeListener` and `removeValueChangeListener`
  (stored in the extension, synced across tabs, ready at `document-start`),
  `xmlhttpRequest` (made by the extension, so cross-origin, limited to the
  page's host and `@connect` hosts, including after redirects),
  `registerMenuCommand` and `unregisterMenuCommand` (listed under the mod in the
  side panel's menu), `openInTab` (http and https), `notification` (with
  `onclick` and `ondone`), `getTab`, `saveTab` and `getTabs` (an object per
  tab, kept until the tab closes), `setClipboard`, `getResourceText`,
  `getResourceURL`, `info` and `log`. `download` and `cookie` work on the
  page's host and `@connect` hosts, and need a permission Eyepatch asks for
  only when a mod uses them: the mod's row in Settings offers **Allow
  downloads** or **Allow cookies**.
  `npm run test:gm` checks them against Violentmonkey.
- **`unsafeWindow`:** in an isolated world it's the page's own `window`,
  reached through a bridge (each access crosses worlds, and values are
  copied as JSON, except DOM nodes and functions). As in any userscript
  manager, the page can see and tamper with it.
- **Not supported:** other `GM_` functions throw an error saying so, and
  Settings shows the grant as unsupported. In the page's own world (`@grant
  none` or `@inject-into page`) only the functions that need nothing from the
  extension work. `GM_xmlhttpRequest` can't set forbidden headers (`Cookie`,
  `User-Agent`, …), and a redirect to a host not in `@connect` is made but its
  response withheld.

Mods from the web are checked for updates once a day, and when Settings opens
if the last check is over an hour old, using `@updateURL`, `@downloadURL` or the URL they
were installed from. Settings offers each newer version. A mod that was
changed since it was installed or last updated stops getting offers, since
updating it would throw the changes away.

UserCSS styles must be plain CSS: `@var` defaults become CSS custom properties,
and preprocessors (`@preprocessor stylus`/`less`) aren't supported.

## Dev loop

- **Coding agents:** [AGENTS.md](AGENTS.md) describes the shared project skills.
  Claude Code uses the same files through relative symlinks.
- **Agent Bridge:** `cargo run -- dev` (in `agent-bridge/`) runs it in your
  terminal with its log on screen; rerun it after changing its source. Chrome
  reaches it through the shim `cargo run -- install --dev` registered, so the
  extension reloading doesn't restart it or your agents. If it isn't running, Settings and the side panel
  say so. Without dev mode (a build Chrome starts itself), the log is in
  `~/.eyepatch/logs/agent-bridge.log`.
- **Extension:** while `cargo run -- dev` runs, saving any file in `extension/`
  calls `chrome.runtime.reload()`, so you never have to visit
  `chrome://extensions`. Reopen the side panel after a reload.
- **Build:** `cargo build --release` makes a standalone executable (about
  5 MB) in `target/release/`. Its modes are `install`, `uninstall`, `dev`,
  `mcp`, and the native messaging host Chrome starts. Builds made this way
  count as running from source: the extension accepts any version of them and
  they never update themselves. The release workflow sets `EYEPATCH_TARGET`
  (like `linux-x64`) at build time to make a release build.
- **UI without Chrome:** serve `extension/` over HTTP (e.g.
  `python3 -m http.server -d extension`) and open `sidepanel.html?demo` for a
  canned chat with every Markdown element, tool calls and a permission request
  (send a message to watch a reply stream in; include "slow" to stream word by
  word), `options.html?demo` (or `?demo=setup`, `?demo=updating`,
  `?demo=update_failed`, `?demo=extension_outdated`, plus `&os=win`) for
  Settings, and
  `design.html` for every component. The design rules are in
  [eyepatch-ui](.agents/skills/eyepatch-ui/SKILL.md).
- **Without Chrome:** `npm run fake-extension "make the h1 red"` starts an
  Agent Bridge and drives it with canned page data. Add `FAKE_AGENT=claude-acp` (any supported
  agent's id) to pick and install that agent first.
- **Tests:** `cargo test` checks match patterns, mod parsing, the native
  messaging format, and Agent Bridge end to end as Chrome runs it (with a fake
  agent, `tests/fake-agent.mjs`, using the browser tools; it needs `node`).
  The fake agent plays each prompt as a script of steps (tool calls, plans,
  permission requests, `ask_user`, mod edits, waiting to be cancelled,
  errors), or a named scenario (`scenario tools`, `mod`, `ask`, `guard`); its
  header lists them. It also works with the fake extension:
  `EYEPATCH_AGENT="node agent-bridge/tests/fake-agent.mjs" npm run fake-extension "scenario mod"`.
  `LIVE_AGENT=1 npm run test:live` runs two turns with the real Claude Code
  agent (installed from the ACP registry on a temporary home); it's opt-in,
  since it uses a real model. In Claude Code cloud sessions the agent works
  with no key; elsewhere set `ANTHROPIC_API_KEY` (it unsets
  `ANTHROPIC_BASE_URL` and keeps your own Claude Code sign-in out).
  The scripts below are in the `package.json` at the repository's root: run
  `npm install` there once. `npm run test:e2e` loads the extension
  in Playwright's Chromium, which starts a real Agent Bridge (registered as
  the test profile's native messaging host), and checks that mods run: styles,
  hot swap, userscripts and their GM functions, menu commands, install from a
  URL, import, the browser tools, and a chat in the side panel with the fake
  agent (tools, a permission, a question, the mod it writes, stopping);
  `CHROMIUM_PATH` runs another Chromium than Playwright's. CI runs it on Linux
  (`.github/workflows/e2e.yml`). `HEADED=1` runs it in a window (under
  `xvfb-run` where there's no display) and `RECORD=out.mp4` records the
  screen. `npm run screenshots -- --against main` loads the extension the
  same way and captures the welcome page, Settings and the side panel in
  light and dark, next to `main`'s. See [eyepatch-browser-testing](.agents/skills/eyepatch-browser-testing/SKILL.md).
  `npm run test:gm` runs `scripts/gm/suite.user.js` and
  compares every result with `scripts/gm/reference.json`, recorded from
  Violentmonkey (`npm run test:gm -- --reference <unpacked Violentmonkey MV3>`
  records it again). Differences on purpose are in
  `scripts/gm/expected-differences.json`. `npm run test:update` builds an
  older, the current and a newer Agent Bridge, serves the current one as a
  fake release (`EYEPATCH_RELEASES_URL`), and checks in Chromium that the
  older one updates itself and the newer one is refused. All three use
  Playwright (a dev dependency); run `npx playwright install chromium` once
  at the root for its Chromium.

## Updates

The extension updates from the Chrome Web Store. It talks to exactly one
Agent Bridge version, `BRIDGE_VERSION` in `extension/background.js`, so the
two never need to understand each other's older or newer messages. Agent
Bridge's first message says its version (that message never changes), and the
extension checks it before sending or reading anything else:

- **Older:** the extension asks Agent Bridge to update itself to exactly
  `BRIDGE_VERSION`. It downloads that GitHub release, checks it against the
  release's `SHA256SUMS`, on macOS checks it's signed by the same Apple team
  as itself, checks it reports that version, and replaces its own executable.
  The extension then restarts it.
- **Same:** carry on.
- **Newer** (another browser's newer Eyepatch updated it): the extension asks
  the Web Store for its own update and reloads into it. If there isn't one
  yet, chat stops working and Settings and the side panel say so; mods that
  were already installed keep running. It tries again later.

Agent Bridge running from source is always accepted. Since all browsers share
one Agent Bridge, someone with Eyepatch in two browsers may see the newer case
for a moment after one of them updates.

Chrome doesn't apply an extension update while the service worker is busy,
and the port to Agent Bridge keeps it busy, so the extension reloads into an
update itself once no side panel is open and no agent is working.

## Releasing

Agent Bridge releases are built by `.github/workflows/release.yml`. To release
one, bump `version` in `agent-bridge/Cargo.toml` (and run `cargo build` so
`Cargo.lock` follows), commit, then push a
matching tag:

```bash
git tag v0.2.3 && git push origin v0.2.3
```

It builds every platform, signs and notarizes the macOS builds, signs the
Windows build with Azure Artifact Signing, and publishes a GitHub release with
`SHA256SUMS`. On Windows, Settings' Install button downloads a setup program
(`agent-bridge/setup`) that carries the signed Agent Bridge inside it, so the
workflow builds it after signing Agent Bridge and then signs it too: approve
the `release` environment twice for Windows. Running the workflow by hand only
builds and signs.

The Apple secrets and Azure variables the workflow lists live in a GitHub
environment named `release` (Settings → Environments), set to require your
approval and to allow only `v*` tags and `main`, so each run that signs waits
for you to approve it. Signing happens in its own jobs, which run nothing but
Apple's tools and Microsoft's signing actions on the built executables.
Actions are pinned to commits; update them by hand when a run warns about
them. The repository only allows listed third-party actions (Settings →
Actions → General), and lists the Azure ones by commit, so update that list
along with their pins.

An extension release that needs the new Agent Bridge sets `BRIDGE_VERSION` to
it. **Publish the Agent Bridge release before uploading that extension
version**, or its users' updates will fail until it's there. Extension
releases that don't change `BRIDGE_VERSION` leave Agent Bridge alone.

## Chrome Web Store

The listing is
[Eyepatch](https://chromewebstore.google.com/detail/eyepatch/ilbbppjdddgjalodmdcmgdigaakgblpe),
ID `ilbbppjdddgjalodmdcmgdigaakgblpe`. `PRIVACY.md` is the privacy policy it
links to.

- `npm run package:extension` zips `extension/` into `dist/` without the demo
  files and the manifest's `key` (the store rejects it). It refuses if
  `BRIDGE_VERSION` has no GitHub release yet. Upload the zip as a new version
  of the listing.
- The first upload was done, so `-- --key /path/to/key.pem` (which put the
  private key in the zip so the store kept the extension ID) isn't needed
  again.

## Config (env vars)

| Var | Default | |
| --- | --- | --- |
| `EYEPATCH_HOME` | `~/.eyepatch` | The mods live in `$EYEPATCH_HOME/mods`, unless you chose another folder |
| `EYEPATCH_AGENT` | the agent picked in the side panel | Run this ACP agent command instead, e.g. `gemini --acp` |
| `EYEPATCH_SHELL_ENV` | `1` | `0` starts custom agents with Agent Bridge's own environment instead of your login shell's |

## Security notes

- Page content is untrusted input to an agent that runs on your machine. File
  edits in the mods dir are auto-accepted. Read-only browser tools and
  `reload_tab` run without asking. `run_js`, `navigate`, shell commands and
  anything else follow the agent's own approval mode: they ask in the side
  panel when the agent asks, and run without asking when the agent approves
  them itself (e.g. Claude's Auto or Bypass permissions modes, or Codex).
- Only Eyepatch can start Agent Bridge: its native messaging manifest allows
  one extension ID (`ilbbppjdddgjalodmdcmgdigaakgblpe`, fixed by the `key` in
  `extension/manifest.json`). It talks to Chrome over stdin and stdout, and
  nothing listens on a network port. The browser tools' socket and the dev
  socket are owner-only.

## License

MIT. See [LICENSE](LICENSE).
