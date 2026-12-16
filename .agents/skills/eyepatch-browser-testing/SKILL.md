---
name: eyepatch-browser-testing
description: Run Eyepatch in a real Chromium, headless or in a window on a virtual display, call its browser tools directly, and record the screen to see what users see (Chrome's own UI, infobars, the side panel, the page moving). Use to check an extension change in the browser, beyond unit tests, and whenever something only shows in a real window.
---

# Testing Eyepatch in a real browser

Use this to see a change working in Chromium, not just in unit tests. It works
in a cloud session too: Chromium, Playwright, Xvfb and ffmpeg are already
installed there. Don't run `playwright install`; it would fetch a browser the
installed Playwright can't find. If the repository's Playwright wants another
Chromium than the preinstalled one ("Executable doesn't exist"), point the
test at it: `CHROMIUM_PATH=/opt/pw-browsers/chromium` (the cloud environment
sets this).

## The end-to-end test

```bash
npm run test:e2e
```

`scripts/test-e2e.mjs` builds Agent Bridge (debug), registers it as the test
profile's native messaging host on a temporary `EYEPATCH_HOME`, loads the
extension in Playwright's Chromium and serves test pages on `127.0.0.1:8123`.
It prints `ok`/`FAIL` per check. Add checks there for anything a user would
notice.

- **Browser tools.** It loads a copy of `extension/` whose service worker
  also sets `globalThis.__eyepatchTest = { tools, pageLayout }`. From the test,
  call a tool directly:
  `worker().evaluate((t) => __eyepatchTest.tools.screenshot({ tabId: t, widths: [390] }), tabId)`.
  To expose more for a test, add to that line in the script. Never to the
  extension itself.
- **Tools act on the agent's workspace tab** (a background tab per chat,
  made on first use; see "the agent's workspace tab" in `background.js`), or
  the user's with `tab: "user"`. The test drives turns by setting
  `__eyepatchTest.chats` busy and calling `workspaceTurnEnded(tabId)`.
- **Chats use a scripted fake agent** (`agent-bridge/tests/fake-agent.mjs`,
  through `EYEPATCH_AGENT`): each message in the side panel is its script,
  e.g. `call get_tab; say done`; its header lists the steps. Wait for and
  read the agent's replies (`.md` in `#thread`), not the whole thread: the
  user's message quotes the script, so it matches too.
- **The real agent** (Claude Code over ACP) works in a cloud session with no
  API key: `LIVE_AGENT=1 npm run test:live` runs two checked turns without
  Chrome, and `FAKE_AGENT=claude-acp npm run fake-extension "<message>"`
  tries any message.
- **The test's mods match `127.0.0.1`.** Serve pages that shouldn't run them
  (or bump their GM storage counts) from `localhost:8123`.
- **The welcome tab opens on install** and can be the active tab. To test
  something with the tab in front (a plain `screenshot` captures it without
  the debugger), call `chrome.tabs.update(tabId, { active: true })` from the
  worker.
- **Playwright attaches its own debugger session to every page.**
  `chrome.debugger.getTargets()` shows them all as attached. To check the
  extension detached, attach again from the worker and expect no error. It
  stays attached for 5 seconds after a screenshot (`DEBUGGER_LINGER_MS`).

## In a window: HEADED and RECORD

Headless Chromium draws no browser UI: no infobars (such as "Eyepatch started
debugging this browser"), no side panel chrome, no tab strip. To see those, run
headed on a virtual display, and record it:

```bash
HEADED=1 RECORD=/path/to/run.mp4 xvfb-run -a -s "-screen 0 1400x900x24" npm run test:e2e
```

Headed, pages get the window's real size (no fixed Playwright viewport), as
for users. RECORD captures the whole 1400x900 screen at 10 fps.

Then look at it. Images are what you can read, so pull frames out of the
video:

```bash
# A contact sheet: one frame every ~1.7 s, 3x3
ffmpeg -loglevel error -i run.mp4 -vf "fps=0.6,scale=560:-1,tile=3x3" -frames:v 1 grid.png
# Every frame at 4 fps, for a short stretch
ffmpeg -loglevel error -ss 8 -t 3 -i run.mp4 -vf fps=4 frame%02d.png
# One strip of the screen at a moment, while a script runs (here the
# infobar's row)
import -window root -crop 1400x60+0+80 bar.png
```

Write these to the scratchpad, not the repository.

For a one-off check outside the suite, copy what the test does into a scratch
script: copy `extension/` with the `__eyepatchTest` line appended, then
`chromium.launchPersistentContext(profileDir, { channel: "chromium", headless: false, viewport: null, args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext] })`
under `xvfb-run`. Without Agent Bridge registered the panel can't chat, but
the browser tools still work.

## Agent Bridge on its own

`cd agent-bridge && cargo test` runs the unit tests and `tests/host.rs`,
which drives Agent Bridge as the extension would with a fake ACP agent
(`tests/fake-agent.mjs`) that calls the browser tools.

## What this can't show

It's Linux Chromium at 1x scale: not macOS or Windows, not Retina, no OS
notifications and no Chrome Web Store. Say so when a change depends on them.

Nor how Chrome treats background tabs: Playwright starts Chromium with
`--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`
and `--disable-background-timer-throttling`, and attaches to every page, so
hidden tabs are never frozen or throttled the way they are for users (Chrome
freezes a tab in a collapsed group within seconds, and on macOS one in a
covered or minimized window). To see that, start Chrome for Testing yourself,
without those flags (add `--use-mock-keychain` on macOS, or it asks for the
keychain), with `--remote-debugging-port`, and drive only the extension's
service worker over CDP (`Runtime.evaluate` on its target), never its pages.
`chrome.tabs.get(id).frozen` says whether Chrome froze a tab.
