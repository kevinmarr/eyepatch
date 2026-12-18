// Screenshots of Eyepatch's pages as users see them: the real extension in
// Playwright's Chromium, with Agent Bridge running the scripted fake agent
// (agent-bridge/tests/fake-agent.mjs) and a few sample mods. Each page is
// captured in light and dark: the welcome page, Settings (and a mod's menu),
// and the side panel (empty, after a chat, with the More menu open).
//
//   npm run screenshots                    this checkout's extension/
//   npm run screenshots -- --against main  also another git ref, paired side by side
//   npm run screenshots -- --out <dir>     where the PNGs go (default: a temporary folder)
//
// CHROMIUM_PATH=<executable> runs another Chromium than Playwright's own.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { ROOT, buildBridge } from "./bridge.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { values: opts } = parseArgs({ options: { against: { type: "string" }, out: { type: "string" } } });
const OUT = path.resolve(opts.out ?? fs.mkdtempSync(path.join(os.tmpdir(), "eyepatch-screenshots-")));
fs.mkdirSync(OUT, { recursive: true });
const bridge = buildBridge();

const MODS = {
  "toc.user.css": `/* ==UserStyle==\n@name Substack: legible table of contents\n@description Moves the contents into the margin\n@version 1\n==/UserStyle== */\n@-moz-document domain("substack.com") { h1 { color: red } }\n`,
  "subscribe.user.js": `// ==UserScript==\n// @name Hide in-article subscribe prompts\n// @description Removes the subscribe boxes between paragraphs\n// @match https://*.substack.com/*\n// ==/UserScript==\n`,
  "wine.user.js": `// ==UserScript==\n// @name K&L: Wine-Searcher links\n// @description Adds a Wine-Searcher link next to each bottle\n// @match https://www.klwines.com/*\n// ==/UserScript==\n`,
  "page.user.js": `// ==UserScript==\n// @name Recipe page helper\n// @description Runs on the sample page\n// @match http://127.0.0.1/*\n// @grant none\n// ==/UserScript==\n`,
};
// The chat in the side panel: a plan and tool calls, then a reply in Markdown.
// (The fake agent reads one line, and a written \n in a say step is a newline.)
const CHAT = [
  "scenario tools",
  "say Here's what changed:\\n\\n- The **cooking times** are links\\n- Each starts a timer with `setTimeout`\\n\\n```css\\n.timer { font-weight: 600; }\\n```\\n\\n| Site | Mods |\\n|---|---|\\n| klwines.com | 1 |",
];

const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(`<!doctype html><title>A recipe page</title><h1>Weeknight pasta</h1><p>Cook for 25 minutes.</p>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PAGE = `http://127.0.0.1:${server.address().port}/`;

/** Load `extensionDir` and screenshot its pages to OUT/<tag>-<page>-<scheme>.png. */
async function capture(extensionDir, tag) {
  const here = fs.mkdtempSync(path.join(os.tmpdir(), "eyepatch-shots-"));
  const ext = path.join(here, "extension");
  fs.cpSync(extensionDir, ext, { recursive: true });
  const home = path.join(here, "home");
  fs.mkdirSync(path.join(home, "mods"), { recursive: true });
  for (const [name, text] of Object.entries(MODS)) fs.writeFileSync(path.join(home, "mods", name), text);
  const env = { ...process.env, EYEPATCH_HOME: home, EYEPATCH_AGENT: `node ${path.join(ROOT, "agent-bridge", "tests", "fake-agent.mjs")}` };
  spawnSync(bridge, ["install", "--dir", path.join(here, "profile", "NativeMessagingHosts")], { env, stdio: "ignore" });
  Object.assign(process.env, { EYEPATCH_HOME: env.EYEPATCH_HOME, EYEPATCH_AGENT: env.EYEPATCH_AGENT }); // Chromium passes them on to Agent Bridge

  const ctx = await chromium.launchPersistentContext(path.join(here, "profile"), {
    channel: "chromium",
    ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }),
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const shots = [];
  const shot = async (page, name) => {
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(250);
      const file = path.join(OUT, `${tag}-${name}-${scheme}.png`);
      await page.screenshot({ path: file, fullPage: true });
      shots.push(file);
    }
  };
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent("serviceworker");
    const id = sw.url().split("/")[2];
    const worker = () => ctx.serviceWorkers().find((w) => w.url().includes(id));
    const first = ctx.pages()[0] ?? (await ctx.newPage());
    await first.goto(`chrome://extensions/?id=${id}`);
    await first.locator("#allow-user-scripts cr-toggle").click();
    await first.waitForTimeout(800);

    const welcome = await ctx.newPage();
    await welcome.goto(`chrome-extension://${id}/welcome.html`);
    await welcome.waitForTimeout(1500);
    await shot(welcome, "welcome");
    await welcome.close();

    await worker().evaluate(() => chrome.storage.local.set({ onboarded: true }));
    const settings = await ctx.newPage();
    await settings.goto(`chrome-extension://${id}/options.html`);
    await settings.locator("#agents-section").waitFor({ timeout: 8000 }).catch(() => console.warn(`${tag}: Settings didn't connect to Agent Bridge`));
    await settings.waitForTimeout(1500);
    await shot(settings, "settings");
    const modMenu = settings.locator(".site-items .row .menu-anchor button").first();
    if (await modMenu.count()) {
      await modMenu.click();
      await shot(settings, "settings-menu");
    }

    const site = await ctx.newPage();
    await site.goto(PAGE);
    await site.waitForTimeout(800);
    const tabId = await worker().evaluate((u) => chrome.tabs.query({ url: u }).then((t) => t[0].id), PAGE);
    const panel = await ctx.newPage();
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
    await panel.locator("#agent").waitFor({ timeout: 10000 }).catch(() => {});
    await panel.waitForTimeout(800);
    await shot(panel, "panel-empty");
    for (const message of CHAT) {
      await panel.locator("#send:enabled").waitFor({ timeout: 15000 }).catch(() => {});
      await panel.locator("#input").fill(message);
      await panel.locator("#send").click();
      await panel.locator("#send:enabled").waitFor({ timeout: 15000 }).catch(() => {});
    }
    await panel.waitForTimeout(1500);
    await shot(panel, "panel-chat");
    await panel.locator("button[aria-label='More']").first().click().catch(() => {});
    await shot(panel, "panel-menu");
  } finally {
    await ctx.close();
  }
  return shots;
}

const shots = await capture(path.join(ROOT, "extension"), "this");
if (opts.against) {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "eyepatch-against-"));
  const add = spawnSync("git", ["worktree", "add", "--detach", tree, opts.against], { cwd: ROOT, stdio: "inherit" });
  if (add.status !== 0) process.exit(1);
  try {
    await capture(path.join(tree, "extension"), "against");
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: ROOT });
  }
  // Side by side, `--against` on the left, with a 16px gap.
  const page = await (await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})).newPage();
  for (const file of shots) {
    const name = path.basename(file).replace(/^this-/, "");
    const [a, b] = [path.join(OUT, `against-${name}`), file].map((f) => `data:image/png;base64,${fs.readFileSync(f).toString("base64")}`);
    await page.setContent(`<body style="margin:0"><div style="display:inline-flex;gap:16px;align-items:flex-start;background:#888"><img src="${a}"><img src="${b}"></div>`);
    await page.locator("body > div").screenshot({ path: path.join(OUT, `pair-${name}`) });
  }
  await page.context().browser().close();
}
server.close();
console.log(`Screenshots in ${OUT}${opts.against ? ` (pair-*.png: ${opts.against} on the left)` : ""}`);
