# Eyepatch

Eyepatch is a Chrome extension for changing websites by chatting with a
coding agent. The agent writes scripts and styles called mods. Eyepatch
applies them when you visit matching pages.

[Website](https://eyepatch.dev/) ·
[Chrome Web Store](https://chromewebstore.google.com/detail/eyepatch/ilbbppjdddgjalodmdcmgdigaakgblpe) ·
[Help](https://eyepatch.dev/docs) ·
[Feedback](https://eyepatch.dev/feedback) ·
[Privacy](https://eyepatch.dev/privacy)

## Run from source

Install [Rust](https://rustup.rs/), Node.js with npm and Chrome. Run the
commands below from the repository root. The extension loads directly
from source.

```sh
npm ci
npm run register:dev
npm run dev
```

Registration points your Chromium browsers at a development shim for
Eyepatch Agent Bridge, the Rust companion app. This replaces any existing
registration for Eyepatch on your account. Run it once, then leave
`npm run dev` running in your terminal.

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select [extension/](extension/).
2. Open the extension's **Details** and enable **Allow User Scripts**.
3. Right-click the toolbar icon and choose **Options** to install an agent.
   Open a normal web page and click the icon to start a chat.

Development uses your usual Eyepatch data by default. To work with separate
mods and chats, set `EYEPATCH_HOME` before registration and startup. For
automated checks with a disposable profile, see [Testing](#testing).

## Dev loop

- **Extension** — Saving a file in `extension/` reloads the extension while
  the dev server runs. Reopen the side panel. The shim keeps the Rust
  process and its agents alive across extension reloads.
- **Agent Bridge** — Restart `npm run dev` after changing Rust, the agent
  guide or help articles. Logs go to the terminal in development and to
  `~/.eyepatch/logs/agent-bridge.log` in regular installations.
- **UI previews** — Run `python3 -m http.server -d extension`. Open
  [a sample chat](http://localhost:8000/sidepanel.html?demo),
  [Settings](http://localhost:8000/options.html?demo) or the
  [component gallery](http://localhost:8000/design.html).
  See the [UI guide](.agents/skills/eyepatch-ui/SKILL.md) for variants and design rules.
- **Standalone build** — `npm run build` builds a release-mode executable.
  Run `agent-bridge/target/release/eyepatch-agent-bridge install` to have
  Chrome launch it directly. Use `npm run unregister` to remove development
  registrations. Reinstall the distributed app to restore its registration.
- **Website** — Follow [site/README.md](site/README.md) for local setup,
  tests and deployment. The site uses its own npm dependencies.

## Architecture

```text
Chrome side panel → extension service worker ↔ Eyepatch Agent Bridge ↔ coding agent
                             ↑                         ↑                    │
                             └── browser tool calls ───┴──── MCP (stdio) ───┘
```

[The service worker](extension/background.js) connects to Agent Bridge
through Chrome native messaging over stdin and stdout. Each browser profile
starts its own host. The native messaging manifest allows the extension ID
fixed by the key in [manifest.json](extension/manifest.json). The host
doesn't listen on a network port.

### Chats and tools

[The chat manager](agent-bridge/src/chats.rs) associates each tab with a conversation.
Tabs using the same agent share a process. Agent Bridge talks to the agent
over the [Agent Client Protocol](https://agentclientprotocol.com/) on stdio.
The agent starts `eyepatch-agent-bridge mcp` for each chat. This forwards
calls over an owner-only local socket with a per-chat token.

[Browser tools](agent-bridge/src/browser_tools.rs) route through the host
to the service worker. The worker manages a temporary workspace tab for
navigation, reloads and layout checks. It uses Chrome's debugger API to
capture background tabs and emulate viewport widths. The agent can request
a width but can't issue arbitrary debugger commands.

Treat page contents as untrusted input. Eyepatch auto-accepts edits in the
mods directory, read-only Eyepatch tools and `reload_tab`. For `run_js`,
`navigate`, shell commands and other operations, the agent's approval mode
determines whether a prompt reaches the side panel.

### Agents and configuration

[agents.rs](agent-bridge/src/agents.rs) defines supported agents and sign-in
methods. It installs versioned copies from the [ACP registry](https://agentclientprotocol.com/get-started/registry)
under `~/.eyepatch/agents/`, checks archive downloads and stages updates
until agents are idle. [node.rs](agent-bridge/src/node.rs) selects a local
Node runtime or downloads a verified copy for npm agents.
[git_shim.rs](agent-bridge/src/git_shim.rs) suppresses repeated Git install
dialogs on macOS without Command Line Tools.

| Environment variable | Effect |
| --- | --- |
| `EYEPATCH_HOME` | Overrides the data directory, which defaults to `~/.eyepatch`. |
| `EYEPATCH_AGENT` | Replaces the built-in agent list with a custom ACP command. Handle its sign-in separately. |
| `EYEPATCH_SYSTEM_NODE=0` | Forces the managed Node runtime for npm agents. |

### Mods

The agent works in the mods directory. Project instructions there (such
as `CLAUDE.md` or `AGENTS.md`) belong to the user. [mods.rs](agent-bridge/src/mods.rs)
watches files, [modfile.rs](agent-bridge/src/modfile.rs) parses their
metadata and the service worker updates Chrome's user script registrations.
[gm.js](extension/gm.js) handles privileged userscript operations. See
[userscript support](agent-bridge/knowledge/userscript-support.md) for the
compatibility reference and [files and storage](agent-bridge/knowledge/files-and-storage.md)
for the on-disk layout.

### Product help

[agent-guide.md](agent-bridge/src/agent-guide.md) supplies the system prompt
or the beginning of the first message for agents that lack system prompts.
The [knowledge articles](agent-bridge/knowledge/) supply both the local
`eyepatch_help` tool and [the help site](https://eyepatch.dev/docs).
[build.rs](agent-bridge/build.rs) embeds them in each binary, so local
answers follow the installed version. See [AGENTS.md](AGENTS.md) for where
to make changes and [the article conventions](site/README.md#help-articles)
for how to add a topic.

## Testing

Run `npx playwright install chromium` once before the browser suites.

| Command | Coverage |
| --- | --- |
| `npm test` | Rust unit tests and native messaging with a fake agent. Requires Node. |
| `npm run test:e2e` | Chromium with a temporary profile, the real host and a scripted agent. Covers mods, browser tools and chat. |
| `npm run test:sites` | What counts as a site, and how a mod is narrowed to the sites it's allowed. |
| `npm run test:site-access` | When Eyepatch asks before reaching another site, and when it must not, in Chromium. |
| `npm run test:rating` | Review and backup prompt scheduling. |
| `npm run test:gm` | Userscript behavior against [recorded Violentmonkey results](scripts/gm/reference.json) and [intentional differences](scripts/gm/expected-differences.json). |
| `npm run test:update` | Older, current and newer hosts against a local release server. |
| `npm run screenshots -- --against main` | Light and dark screenshots compared with main. |
| `npm --prefix site test` | Site build, help routes, links and form handling. |

For a chat without Chrome or a model account, use the
[fake agent's scenarios](agent-bridge/tests/fake-agent.mjs).

```sh
EYEPATCH_HOME="$(mktemp -d)" EYEPATCH_AGENT="node $PWD/agent-bridge/tests/fake-agent.mjs" \
  npm run fake-extension "scenario mod"
```

The custom command splits on whitespace, so use a checkout path without
spaces. The fake extension auto-approves permission requests. Use a disposable
home if you substitute a managed agent with `FAKE_AGENT=<registry-id>`.
`LIVE_AGENT=1 npm run test:live` uses a real model and may incur charges.
See [the live test](scripts/test-live-agent.mjs) for credentials and isolation.

For browser debugging, see [eyepatch-browser-testing](.agents/skills/eyepatch-browser-testing/SKILL.md).
The end-to-end suite accepts `CHROMIUM_PATH`, `HEADED=1` and `RECORD=out.mp4`.
To refresh the GM reference, run
`npm run test:gm -- --reference <unpacked-Violentmonkey-MV3-directory>`.

## Site access

[site-access.js](extension/site-access.js) asks before a chat's agent, or a mod
it writes, reaches a site other than the one the user wrote from. It also
asks before a chat changes a script that reaches beyond that chat's sites, and
runs the last allowed version meanwhile. Styles are exempt unless they load
something. The answers are enforced and stored in
the extension, since agents can write to the mods folder.
[sites.js](extension/sites.js) defines a site, using the Public Suffix List.
Refresh the list with `npm run update:suffixes` before a release.

Not covered: requests a page or script makes itself (`fetch`, images,
navigation), the agent's shell, and what a script change does once the user
allows it.

## Updates

The service worker checks the host's first message against `BRIDGE_VERSION`
before exchanging any other messages. Source builds bypass the version
check and self-update. The release workflow sets `EYEPATCH_TARGET` to
produce distributed builds.

- **Older host** — The host downloads the required GitHub release, verifies
  `SHA256SUMS`, checks the signing team on macOS and checks the reported
  version before replacing itself. The extension restarts it.
- **Newer host** — Another browser may have updated the shared executable.
  The extension checks the Web Store for an update and retries later if
  necessary. Installed mods keep running while chat is unavailable.

The native messaging connection keeps the service worker busy. The extension
reloads into a pending update once all panels are closed and agents are idle.

## Releasing

[The release workflow](.github/workflows/release.yml) publishes each
component when a push to `main` introduces a version without a matching tag.

1. For a host release, bump [Cargo.toml](agent-bridge/Cargo.toml) and run
   `npm run build` to update the lockfile. Set `BRIDGE_VERSION` in
   [background.js](extension/background.js) to the required host version.
   Leave it unchanged for extension-only releases.
2. Bump [the extension version](extension/manifest.json) and merge to
   `main`. The workflow signs the host artifacts and publishes
   `v<version>` with checksums. A matching host tag pushed by hand also
   triggers a release. A manual workflow run only builds and signs.
3. The extension job waits for the required host release, then publishes
   the Web Store zip under `extension-v<version>` on GitHub. Upload the zip
   to the [Chrome Web Store](#chrome-web-store) manually.

Signing uses the protected `release` environment on `main` and version tags.
Approve the macOS signing and notarization job and both Windows signing
stages. Windows signs the host before packaging it in
[the installer](agent-bridge/setup/), then signs the installer. When updating
pinned signing actions, update the repository's allowed actions list too.

## Chrome Web Store

Upload the zip to the existing listing in the Developer Dashboard and
update the listing text there. See [store assets](store-assets/README.md)
and [the privacy policy](PRIVACY.md). To build the zip locally, run
`npm run package:extension`. It excludes demos and the development key
and checks that the required host release exists.

## License

[MIT](LICENSE)
