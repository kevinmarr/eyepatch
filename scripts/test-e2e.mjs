// End-to-end check of mods in a real browser: loads the extension in
// Playwright's Chromium, which starts a real Agent Bridge (registered as the
// test profile's native messaging host) on a temporary EYEPATCH_HOME, and
// serves test pages on 127.0.0.1:8123.
// Run with: npm run test:e2e (needs Playwright and its Chromium, and port
// 8123 free). CHROMIUM_PATH=<executable> runs another Chromium than the one
// Playwright installs.
//
// HEADED=1 runs Chromium in a window instead of headless, which shows Chrome's
// own UI (infobars, the side panel, how the page moves). With no display, run
// it under a virtual one: HEADED=1 xvfb-run -a -s "-screen 0 1400x900x24" npm
// run test:e2e. RECORD=out.mp4 (with HEADED) also records the screen with
// ffmpeg, to look at frames afterwards.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { ROOT, buildBridge } from "./bridge.mjs";

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  console.error("Playwright isn't installed: run `npm install` at the repository's root.");
  process.exit(1);
}

const HERE = fs.mkdtempSync(path.join(os.tmpdir(), "eyepatch-e2e-"));
// A copy of the extension whose service worker also exposes its browser tools
// (module-scoped) on globalThis.__eyepatchTest, so the test can call them.
const EXT = path.join(HERE, "extension");
fs.cpSync(path.join(ROOT, "extension"), EXT, { recursive: true });
fs.appendFileSync(path.join(EXT, "background.js"), "\nglobalThis.__eyepatchTest = { tools, pageLayout, chats, syncMods, siteAccess, mods: () => [...lastMods.values()], workspaces, pendingReloads, workspaceTurnEnded };\n");
const HOME = path.join(HERE, "home");
const MODS = path.join(HOME, "mods");
fs.mkdirSync(MODS, { recursive: true });

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failures++;
};

const updScript = (v) =>
  `// ==UserScript==\n// @name Updatable\n// @version ${v}\n// @updateURL http://127.0.0.1:8123/upd.user.js\n// @match http://127.0.0.1/none\n// @grant none\n// ==/UserScript==\n// v${v}\n`;
// ---- test pages ----
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/page.html") {
    res.setHeader("content-type", "text/html");
    return res.end(`<!doctype html><title>t</title><script>window.appState = 7</script><h1 id="t">Hello</h1><div id="out">out</div>`);
  }
  if (u.pathname === "/layout.html") {
    // A sidebar only below 720px, breakpoints written several ways, and a
    // resize handler that records every width it sees.
    res.setHeader("content-type", "text/html");
    return res.end(`<!doctype html><style>
      @import url("/wide.css") screen and (min-width: 62.5em);
      #side { display: none } @media (max-width: 719px) { #side { display: block } }
      @supports (display: grid) { @media (width >= 1400px) { main { color: green } } }
    </style><main><div id="side">Sidebar</div></main>
    <script>document.documentElement.dataset.widths = innerWidth; addEventListener("resize", () => (document.documentElement.dataset.widths += " " + innerWidth));</script>`);
  }
  if (u.pathname === "/wide.css") {
    res.setHeader("content-type", "text/css");
    return res.end("main { color: blue }");
  }
  if (u.pathname === "/chat.html") {
    res.setHeader("content-type", "text/html");
    return res.end(`<!doctype html><title>Chat page</title><h2 id="chat-title">Chat here</h2>`);
  }
  if (u.pathname === "/lib.js") return res.end("var LIB = 42;");
  if (u.pathname === "/upd.user.js") return res.end(updScript("2.0"));
  if (u.pathname === "/note.txt") return res.end("a note");
  if (u.pathname === "/inst.user.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(`// ==UserScript==\n// @name Installed from web\n// @match http://127.0.0.1/*\n// @grant none\n// ==/UserScript==\ndocument.documentElement.dataset.installed = "yes";\n`);
  }
  res.statusCode = 404;
  res.end();
});
await new Promise((r) => server.listen(8123, "127.0.0.1", r));

// ---- Agent Bridge ----
// Its agent is the scripted fake one (agent-bridge/tests/fake-agent.mjs):
// Chromium passes this on to the Agent Bridge it starts.
// (Agent Bridge splits it on spaces, so the path must have none.)
process.env.EYEPATCH_AGENT = `node ${path.join(ROOT, "agent-bridge", "tests", "fake-agent.mjs")}`;
// Chromium looks for native messaging hosts in the profile folder too.
const HOSTS = path.join(HERE, "profile", "NativeMessagingHosts");
spawnSync(buildBridge(), ["install", "--dir", HOSTS], { env: { ...process.env, EYEPATCH_HOME: HOME }, stdio: "inherit" });
const bridgeLog = () => fs.readFileSync(path.join(HOME, "logs", "agent-bridge.log"), "utf8");

const write = (name, content) => fs.writeFileSync(path.join(MODS, name), content);
write("red.user.css", `/* ==UserStyle==\n@name Red heading\n@version 1\n==/UserStyle== */\n@-moz-document domain("127.0.0.1") {\n  h1 { color: rgb(255, 0, 0); }\n}\n`);
write("gm.user.js", `// ==UserScript==
// @name GM test
// @match http://127.0.0.1/*
// @require http://127.0.0.1:8123/lib.js
// @resource note http://127.0.0.1:8123/note.txt
// @grant GM_addStyle
// @grant GM_getResourceText
// @grant GM.getResourceUrl
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_registerMenuCommand
// @grant GM_webRequest
// @grant GM.webRequest
// @noframes
// ==/UserScript==
const d = document.documentElement.dataset;
d.lib = typeof LIB !== "undefined" ? LIB : "none";
d.info = GM_info.script.name;
d.page = typeof window.appState;
d.note = GM_getResourceText("note");
GM.getResourceUrl("note").then((u) => (d.noteUrl = u.slice(0, 5)));
try { GM_webRequest([]); } catch (e) { d.stub = e.message; }
GM.webRequest([]).catch((e) => (d.asyncStub = e.message));
d.count = GM_getValue("count", 0) + 1;
GM_setValue("count", Number(d.count));
GM_registerMenuCommand("Mark it", () => (d.menu = "clicked"));
GM_addStyle("#out { color: rgb(0, 128, 0); }");
globalThis.secret = "gm's";
`);
write("page.user.js", `// ==UserScript==\n// @name Page world\n// @match http://127.0.0.1/*\n// @grant none\n// ==/UserScript==\ndocument.documentElement.dataset.app = window.appState;\nwindow.fromMod = "hi";\n`);
// Another isolated script: it must not see gm.user.js's globals.
write("peek.user.js", `// ==UserScript==\n// @name Peek\n// @match http://127.0.0.1/*\n// @inject-into content\n// @run-at document-idle\n// ==/UserScript==\nsetTimeout(() => (document.documentElement.dataset.peek = typeof globalThis.secret), 200);\n`);
write("filtered.user.js", `// ==UserScript==\n// @name Filtered\n// @include /127\\.0\\.0\\.1:8123\\/page\\.html\\?yes/\n// @inject-into content\n// ==/UserScript==\ndocument.documentElement.dataset.filtered = "yes";\n`);

// ---- browser ----
const headed = Boolean(process.env.HEADED);
const ctx = await chromium.launchPersistentContext(path.join(HERE, "profile"), {
  channel: "chromium",
  // CHROMIUM_PATH: a Chromium other than the one this Playwright downloads
  // (e.g. one preinstalled for an older Playwright).
  ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }),
  headless: !headed,
  // Headed, pages get the window's real size, as for users: Playwright's own
  // fixed viewport is undone when screenshot puts a tab's width back.
  ...(headed && { viewport: null }),
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let recorder;
if (headed && process.env.RECORD) {
  const [w, h] = [1400, 900];
  recorder = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", `${w}x${h}`, "-framerate", "10", "-i", process.env.DISPLAY, path.resolve(process.env.RECORD)], {
    stdio: ["pipe", "inherit", "inherit"],
  });
}
const page0 = ctx.pages()[0] ?? (await ctx.newPage());
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent("serviceworker");
const id = sw.url().split("/")[2];
await page0.goto(`chrome://extensions/?id=${id}`);
await page0.locator("#allow-user-scripts cr-toggle").click();
await page0.waitForTimeout(500);
// The extension may reload itself; find the current worker.
const worker = () => ctx.serviceWorkers().find((w) => w.url().includes(id));
const userScripts = await worker().evaluate(() => { try { chrome.userScripts.getScripts(); return true; } catch { return false; } });
check("user scripts allowed", userScripts);
// Settings shows Agent Bridge's state as alerts once onboarding is done
// (before, it only links to the welcome page's setup).
await worker().evaluate(() => chrome.storage.local.set({ onboarded: true }));
// Chrome has no event for the toggle; Settings (where users turn it on) notices it.
const settings = await ctx.newPage();
await settings.goto(`chrome-extension://${id}/options.html`);

// Wait until the mods are registered.
const registered = async (n) => {
  for (let i = 0; i < 60; i++) {
    const ids = await worker().evaluate(() => chrome.userScripts.getScripts().then((s) => s.map((x) => x.id))).catch(() => []);
    if (ids.length >= n) return ids;
    await new Promise((r) => setTimeout(r, 250));
  }
  return [];
};
const ids = await registered(10);
// Agent Bridge reports its version, and it's new enough: Settings connects
// (Agents shows only then) and has no alert about it.
await settings.locator("#agents-section").waitFor({ timeout: 5000 }).catch(() => {});
// What Settings says about setup: the alerts, or the link back to it.
const setupShown = await settings.evaluate(() => ["alerts", "setup"].map((x) => document.getElementById(x)).filter((e) => !e.hidden).map((e) => e.innerText).join("\n"));
// (Alerts about Agent Bridge all name Eyepatch.)
check("Settings sees a current Agent Bridge", (await settings.locator("#agents-section").isVisible()) && !/Eyepatch/.test(setupShown), setupShown || "not connected");
await settings.locator('[data-do="folder-menu"]').click({ timeout: 5000 });
check("Settings links to help and offers backup instructions", await settings.locator('a[href="https://eyepatch.dev/docs"]').isVisible() && await settings.locator('[data-do="folder-help"]').isVisible());
await settings.close();
check("mods registered", ids.length === 10, JSON.stringify(ids));

const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.goto("http://127.0.0.1:8123/page.html");
const ds = (k) => page.evaluate((k) => document.documentElement.dataset[k], k);
const waitDs = async (k, ms = 5000) => {
  for (let t = 0; t < ms; t += 100) {
    const v = await ds(k).catch(() => undefined); // the page may be reloading
    if (v !== undefined) return v;
    await page.waitForTimeout(100);
  }
};
const color = (sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).color, sel);

check("UserCSS applies", (await color("h1")) === "rgb(255, 0, 0)", await color("h1"));
check("@require", (await waitDs("lib")) === "42", await ds("lib"));
check("GM_info", (await ds("info")) === "GM test");
check("isolated world can't see page globals", (await ds("page")) === "undefined", await ds("page"));
check("GM_getResourceText", (await ds("note")) === "a note", await ds("note"));
check("GM.getResourceUrl", (await waitDs("noteUrl")) === "data:", await ds("noteUrl"));
check("unsupported grant stub", /GM_webRequest isn't supported/.test((await ds("stub")) ?? ""), await ds("stub"));
check("unsupported GM.* stub rejects", /GM\.webRequest isn't supported/.test((await waitDs("asyncStub")) ?? ""), await ds("asyncStub"));
check("GM storage", (await ds("count")) === "1", await ds("count"));
check("GM_addStyle", (await color("#out")) === "rgb(0, 128, 0)", await color("#out"));
check("@grant none runs in the page", (await ds("app")) === "7" && (await page.evaluate(() => window.fromMod)) === "hi", await ds("app"));
check("isolated scripts can't see each other's globals", (await waitDs("peek")) === "undefined", await ds("peek"));
const gmWorld = await worker().evaluate(() => chrome.userScripts.getScripts({ ids: ["mod:gm.user.js:js"] }).then((s) => s[0]?.worldId));
check("each isolated script has its own world", gmWorld === "mod:gm.user.js", gmWorld);
check("@include regex filter excludes", (await ds("filtered")) === undefined);

await page.goto("http://127.0.0.1:8123/page.html?yes");
check("@include regex filter includes", (await waitDs("filtered")) === "yes");
await page.goto("http://127.0.0.1:8123/page.html");
check("GM storage persists across loads", (await waitDs("count")) === "3", await ds("count"));

// Toolbar badge counts the mods running here.
const tabId = await worker().evaluate(() => chrome.tabs.query({ url: "http://127.0.0.1/*" }).then((t) => t[0].id));
await page.waitForTimeout(500);
const badge = await worker().evaluate((t) => chrome.action.getBadgeText({ tabId: t }), tabId);
check("badge counts running mods", badge === "4", badge);

// Hot swap: edit the style; the page doesn't reload.
await page.evaluate(() => (window.marker = 1));
write("red.user.css", fs.readFileSync(path.join(MODS, "red.user.css"), "utf8").replace("rgb(255, 0, 0)", "rgb(0, 0, 255)"));
for (let i = 0; i < 40 && (await color("h1")) !== "rgb(0, 0, 255)"; i++) await page.waitForTimeout(100);
check("style hot-swaps", (await color("h1")) === "rgb(0, 0, 255)", await color("h1"));
check("…without a reload", (await page.evaluate(() => window.marker)) === 1);

// Side panel: opening it starts console capture, in each script's world too.
const panel = await ctx.newPage();
await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
await panel.waitForTimeout(800);
const captured = await worker().evaluate(async (t) => {
  const inGm = (code) => chrome.userScripts.execute({ target: { tabId: t }, js: [{ code }], world: "USER_SCRIPT", worldId: "mod:gm.user.js" }).then((r) => r[0]?.result);
  await inGm(`console.log("from gm")`);
  return inGm(`(globalThis.__eyepatchConsole ?? []).map((e) => e.mod + ": " + e.text).join()`);
}, tabId);
check("console capture in a script's world", captured === "gm.user.js: from gm", captured);
await panel.locator("#more").click();
const cmd = panel.locator("[data-command]", { hasText: "Mark it" });
check("menu command in side panel", (await cmd.count()) === 1, await panel.locator("#more-menu").innerText().catch(() => ""));
if (await cmd.count()) {
  await cmd.click();
  check("menu command runs", (await waitDs("menu")) === "clicked", await ds("menu"));
}
await panel.locator("#more").click();
await panel.locator('[data-mod="red.user.css"]').click();
for (let i = 0; i < 40 && (await color("h1")) === "rgb(0, 0, 255)"; i++) await page.waitForTimeout(100);
check("turning a style off removes it", (await color("h1")) === "rgb(0, 0, 0)", await color("h1"));
check("…without a reload", (await page.evaluate(() => window.marker)) === 1);
check("off state stored outside the file", JSON.parse(fs.readFileSync(path.join(HOME, "mods-state.json"), "utf8")).disabled.includes("red.user.css"));

// Installing from a .user.js URL: Chrome would download it; Eyepatch opens Settings instead.
const raw = await ctx.newPage();
await raw.goto("http://127.0.0.1:8123/inst.user.js?v=1&x=2").catch(() => {});
for (let i = 0; i < 30 && !raw.url().includes("options.html?install="); i++) await raw.waitForTimeout(100);
const opts = raw.url().includes("options.html?install=") ? raw : null;
check("opening a .user.js URL offers to install", Boolean(opts), raw.url());
if (opts) {
  await opts.locator('#install-body [data-do="install"]').waitFor({ timeout: 5000 });
  await opts.locator('#install-body [data-do="install"]').click({ timeout: 5000 });
  for (let i = 0; i < 30 && !fs.existsSync(path.join(MODS, "inst.user.js")); i++) await opts.waitForTimeout(100);
  check("installed into the mods dir", fs.existsSync(path.join(MODS, "inst.user.js")));
  await page.waitForTimeout(800);
  await page.reload();
  check("installed script runs", (await waitDs("installed")) === "yes");
  // Settings lists every mod, grouped by site.
  await opts.waitForTimeout(300);
  const listed = await opts.locator("#mods .row .name").allInnerTexts();
  check("Settings lists the mods", listed.length === 6, JSON.stringify(listed));
}

// A script change reloads the tab (by hand: every matching tab).
await page.evaluate(() => (window.marker = 2));
write("page.user.js", fs.readFileSync(path.join(MODS, "page.user.js"), "utf8").replace('window.fromMod = "hi"', 'window.fromMod = "changed"'));
let changedVal;
for (let i = 0; i < 50; i++) {
  changedVal = await page.evaluate(() => window.fromMod).catch(() => null);
  if (changedVal === "changed") break;
  await new Promise((r) => setTimeout(r, 100));
}
check("script change reloads the tab", changedVal === "changed" && (await page.evaluate(() => window.marker)) === undefined, changedVal);

// UserCSS @var: changed in "Mods on this page" in the side panel, which stays
// open while you change it; the style hot-swaps with the new value.
write("vars.user.css", `/* ==UserStyle==
@name Vars
@var select bg "Background" ["none:None*|transparent", "green:Green|rgb(0, 128, 0)"]
==/UserStyle== */
@-moz-document domain("127.0.0.1") {
  h1 { background-color: var(--bg); }
}
`);
const bg = () => page.evaluate(() => getComputedStyle(document.querySelector("h1")).backgroundColor);
for (let i = 0; i < 40 && (await bg()) !== "rgba(0, 0, 0, 0)"; i++) await page.waitForTimeout(100);
await panel.reload();
await panel.waitForTimeout(800);
await panel.locator("#more").click();
await panel.locator('[data-vars-toggle="vars.user.css"]').click({ timeout: 5000 }).catch(() => {});
await panel.locator('#more-menu .select[data-var="bg"]').click({ timeout: 5000 }).catch(() => {});
await panel.locator('#more-menu .menu.options [data-value="rgb(0, 128, 0)"]').click({ timeout: 5000 }).catch(() => {});
for (let i = 0; i < 40 && (await bg()) !== "rgb(0, 128, 0)"; i++) await page.waitForTimeout(100);
check("@var changed in the side panel applies", (await bg()) === "rgb(0, 128, 0)", await bg());
check("…with the menu still open", await panel.locator("#more-menu .var-grid").isVisible());
check("@var value stored outside the file", JSON.parse(fs.readFileSync(path.join(HOME, "mods-state.json"), "utf8")).vars?.["vars.user.css"]?.bg === "rgb(0, 128, 0)");

// Updates: a mod with an @updateURL is offered its newer version in Settings.
write("upd.user.js", updScript("1.0"));
const updPage = await ctx.newPage();
await updPage.goto(`chrome-extension://${id}/options.html`);
const updBtn = updPage.locator('#mods .row[data-mod="upd.user.js"] [data-do="update"]');
await updBtn.waitFor({ timeout: 8000 }).catch(() => {});
check("Settings offers a mod's update", (await updBtn.innerText().catch(() => "")) === "Update to 2.0", await updPage.locator('#mods .row[data-mod="upd.user.js"]').innerText().catch(() => ""));
await updBtn.click({ timeout: 2000 }).catch(() => {});
for (let i = 0; i < 40 && !fs.readFileSync(path.join(MODS, "upd.user.js"), "utf8").includes("v2.0"); i++) await updPage.waitForTimeout(100);
check("…and installs it", fs.readFileSync(path.join(MODS, "upd.user.js"), "utf8").includes("// v2.0"));
await updPage.close();

// Browser tools. They act on the agent's workspace: a background tab of its
// own, in a collapsed "Eyepatch" group, so the user's tab is left alone.
// (On localhost, where no mods run.)
const layoutPage = await ctx.newPage();
await layoutPage.goto("http://localhost:8123/layout.html");
const layoutTab = await worker().evaluate(() => chrome.tabs.query({ url: "http://localhost/layout.html" }).then((t) => t[0].id));
// (As a message from it does.)
await worker().evaluate((t) => __eyepatchTest.siteAccess.messageFrom(t, "http://localhost:8123/layout.html"), layoutTab);
// Another tab after it, so it isn't the last one (where a new tab goes anyway).
const afterLayout = await ctx.newPage();
await worker().evaluate((t) => chrome.tabs.update(t, { active: true }), layoutTab);
const layout = await worker().evaluate((t) => __eyepatchTest.pageLayout(t), layoutTab);
check("page layout: breakpoints from media queries", JSON.stringify(layout.breakpoints) === "[720,1000,1400]" && layout.breakpointsPartial === false, JSON.stringify(layout));
const widthBefore = await layoutPage.evaluate(() => innerWidth);
const tool = (name, args) => worker().evaluate(([n, a]) => __eyepatchTest.tools[n](a), [name, args]).catch((e) => ({ error: e.message }));
const userWidths = () => layoutPage.evaluate(() => document.documentElement.dataset.widths);

await layoutPage.evaluate(() => (window.marker = "user"));
const inWorkspace = await tool("run_js", { tabId: layoutTab, code: "location.href + ' ' + (typeof window.marker)", world: "main" });
const ws = await worker().evaluate(async (t) => {
  const id = __eyepatchTest.workspaces.get(t)?.tabId;
  const tab = id != null && (await chrome.tabs.get(id));
  const group = tab && tab.groupId >= 0 && (await chrome.tabGroups.get(tab.groupId));
  const user = await chrome.tabs.get(t);
  return { id, active: tab?.active, nextToUser: tab?.index === user.index + 1, group: group && { title: group.title, collapsed: group.collapsed } };
}, layoutTab);
check("tools act on a workspace tab", inWorkspace === "http://localhost:8123/layout.html undefined" && ws.id !== layoutTab && ws.active === false, JSON.stringify({ inWorkspace, ws }));
check("…in a collapsed Eyepatch group", ws.group?.title === "Eyepatch" && ws.group?.collapsed === true, JSON.stringify(ws.group));
check("…right after the user's tab", ws.nextToUser, JSON.stringify(ws));
await afterLayout.close();
const inUserTab = await tool("run_js", { tabId: layoutTab, tab: "user", code: "window.marker", world: "main" });
check("…and on the user's tab with tab: user", inUserTab === "user", JSON.stringify(inUserTab));

const shots = await tool("screenshot", { tabId: layoutTab, widths: [390, 2000] });
check(
  "screenshot at widths",
  shots.shots?.map((s) => `${s.viewportWidth}:${s.width}`).join() === "390:390,2000:1568" && shots.shots[1].cssPxPerImagePx > 1.27,
  JSON.stringify(shots.error ?? shots.shots?.map(({ base64, ...s }) => s)),
);
// (Hidden, it hears about its width coming back a little later.)
let wsSeen = [];
for (let i = 0; i < 30; i++) {
  wsSeen = String(await tool("run_js", { tabId: layoutTab, code: "document.documentElement.dataset.widths" })).split(" ").map(Number);
  if (wsSeen.length > 1 && wsSeen.at(-1) === wsSeen[0]) break;
  await layoutPage.waitForTimeout(100);
}
check("…the workspace sees each width, then its own again", wsSeen.includes(390) && wsSeen.includes(2000) && wsSeen.at(-1) === wsSeen[0], wsSeen.join());
// (Headed, Chrome's debugging bar makes every tab shorter, which the page
// hears as a resize; its width doesn't change.)
check("…and the user's tab isn't resized", (await userWidths()).split(" ").every((w) => w === String(widthBefore)), await userWidths());
check("…which can't be asked to", /workspace/.test((await tool("screenshot", { tabId: layoutTab, tab: "user", widths: [390] })).error ?? ""));
// The debugger stays attached for a few seconds, so a run of screenshots
// shows Chrome's bar once, then detaches. (Playwright has its own debugger
// session on every page, so check ours by attaching again.)
const reattach = () =>
  worker().evaluate((t) => chrome.debugger.attach({ tabId: t }, "1.3").then(() => chrome.debugger.detach({ tabId: t })).then(() => "ok", (e) => e.message), ws.id);
const lingering = await reattach();
check("…stays attached for a moment", /already attached/i.test(lingering), lingering);
await layoutPage.waitForTimeout(5500);
const detached = await reattach();
check("…then detaches", detached === "ok", detached);

// Chrome freezes a tab in a collapsed group (and on macOS, one in a covered
// window): its page runs nothing, so injected scripts and screenshots wait
// forever. The workspace holds a Web Lock, which Chrome doesn't freeze pages
// for. (Playwright's Chromium doesn't freeze tabs, so this can't check that.)
const locks = await tool("run_js", { tabId: layoutTab, code: "navigator.locks.query().then((q) => q.held.map((l) => l.name).join())", world: "main" });
check("the workspace holds a Web Lock against freezing", /^eyepatch-workspace-/.test(locks), JSON.stringify(locks));

// A background tab keeps the size it opened at, while the user's follows the
// window (and the side panel). The workspace is laid out at the user's size.
// (Headed only: headless, Playwright sets every page's viewport itself.)
if (headed) {
  const win = await worker().evaluate((t) => chrome.tabs.get(t).then((t) => chrome.windows.get(t.windowId)), layoutTab);
  await worker().evaluate(([id, w]) => chrome.windows.update(id, { width: w }), [win.id, win.width - 200]);
  await layoutPage.waitForTimeout(500);
  const userSize = await layoutPage.evaluate(() => `${innerWidth}x${innerHeight}`);
  const wsSize = await tool("run_js", { tabId: layoutTab, code: "`${innerWidth}x${innerHeight}`" });
  check("the workspace is laid out at the user's viewport size", wsSize === userSize, `${wsSize} vs the user's ${userSize}`);
  const shot = await tool("screenshot", { tabId: layoutTab });
  check("…and screenshotted at it", shot.shots?.[0]?.viewportWidth === Number(userSize.split("x")[0]), JSON.stringify(shot.error ?? shot.shots?.map(({ base64, ...s }) => s)));
  await worker().evaluate(([id, w]) => chrome.windows.update(id, { width: w }), [win.id, win.width]);
}

await tool("navigate", { tabId: layoutTab, url: "http://localhost:8123/layout.html?moved" });
await tool("reload_tab", { tabId: layoutTab });
check("navigate and reload_tab leave the user's tab alone", layoutPage.url() === "http://localhost:8123/layout.html" && (await layoutPage.evaluate(() => window.marker)) === "user", layoutPage.url());

// The user's tab, behind another one, can still be screenshotted.
await worker().evaluate((t) => chrome.tabs.update(t, { active: true }), tabId);
const behind = await tool("screenshot", { tabId: layoutTab, tab: "user" });
check("screenshot of the user's tab in the background", behind.shots?.[0]?.viewportWidth === widthBefore, JSON.stringify(behind.error ?? behind.shots?.map(({ base64, ...s }) => s)));
await worker().evaluate((t) => __eyepatchTest.workspaceTurnEnded(t), layoutTab);
const closed = await worker().evaluate((id) => chrome.tabs.get(id).then(() => false, () => true), ws.id);
check("the workspace closes when the turn ends", closed);
await layoutPage.close();

// While the agent works, its script changes reload its workspace, and reach
// the user's tab (reloading it) only when its turn ends.
await page.evaluate(() => (window.marker = 3));
const deferred = await worker().evaluate(async (t) => {
  const T = __eyepatchTest;
  T.chats.set(t, { busy: true });
  T.siteAccess.messageFrom(t, "http://127.0.0.1:8123/page.html");
  await T.tools.run_js({ tabId: t, code: "document.documentElement.dataset.mark = 'ws'" });
  const wsId = T.workspaces.get(t).tabId;
  await T.syncMods(T.mods(), ["page.user.js"], { reloadTabs: [t] });
  const [res] = await chrome.scripting.executeScript({ target: { tabId: wsId }, func: () => document.documentElement.dataset.mark ?? "reloaded" });
  return { workspace: res.result, pending: T.pendingReloads.has(t) };
}, tabId);
check("an agent's script change reloads its workspace", deferred.workspace === "reloaded", JSON.stringify(deferred));
check("…but not the user's tab yet", deferred.pending && (await page.evaluate(() => window.marker)) === 3);
await worker().evaluate(async (t) => {
  __eyepatchTest.chats.get(t).busy = false;
  await __eyepatchTest.workspaceTurnEnded(t);
  __eyepatchTest.chats.delete(t);
}, tabId);
check("…until the turn ends", (await page.evaluate(() => window.marker).catch(() => "reloading")) !== 3);

// A chat in the side panel, with the fake agent: each message is its script
// (see fake-agent.mjs). Tools, a permission, a question and the mod it
// writes, and stopping a turn.
{
  const chatPage = await ctx.newPage();
  await chatPage.goto("http://localhost:8123/chat.html"); // (where no other mods run)
  const chatTab = await worker().evaluate(() => chrome.tabs.query({ url: "http://localhost/chat.html" }).then((t) => t[0].id));
  await worker().evaluate((t) => chrome.tabs.update(t, { active: true }), chatTab);
  const side = await ctx.newPage();
  await side.goto(`chrome-extension://${id}/sidepanel.html?tab=${chatTab}`);
  const thread = side.locator("#thread");
  const say = async (text) => {
    await side.locator("#send:enabled").waitFor({ timeout: 15000 }).catch(() => {});
    await side.locator("#input").fill(text);
    await side.locator("#send").click({ timeout: 5000 }).catch((e) => check(`send "${text.slice(0, 40)}"`, false, e.message.split("\n")[0]));
  };
  // What the agent said (its replies; the user's messages quote the scripts,
  // so they'd match too), once `text` shows up in it.
  const replies = () => thread.locator(".md").allInnerTexts().then((t) => t.join("\n"));
  const shows = async (text, ms = 10000) => {
    await thread.locator(".md", { hasText: text }).first().waitFor({ timeout: ms }).catch(() => {});
    return replies();
  };
  // The agent starts when the panel opens.
  await side.locator("#agent").waitFor({ timeout: 10000 }).catch(() => {});
  check("side panel shows the agent", /Fake Agent/.test(await side.locator("#agent").innerText().catch(() => "")), await side.locator("#agent").innerText().catch(() => ""));

  await say('call eyepatch_help {"topic":"backup-and-sync"}');
  check("chat: local help reaches the agent", (await shows("Google Drive")).includes("Google Drive"));
  check("chat: help lookup has a readable label", (await thread.locator(".tool .label").allTextContents()).includes("Check Eyepatch help"));
  await side.locator("#send:not([hidden])").waitFor({ timeout: 5000 }).catch(() => {});

  // Intercept the feedback page and POST. Exercise the real form script
  // without sending a report or contacting Turnstile.
  const submissions = [];
  const visits = [];
  await ctx.route("https://eyepatch.dev/**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      submissions.push(req.postData());
      return route.fulfill({ json: { ok: true } });
    }
    if (req.url().endsWith("/feedback/form.js")) return route.fulfill({ path: path.join(ROOT, "site/public/feedback/form.js") });
    visits.push(req.url());
    return route.fulfill({ contentType: "text/html", body: `
      <form id="form"><textarea name="message" maxlength="5000"></textarea><input name="version" type="hidden">
      <div class="cf-turnstile"></div><p id="error"></p><button>Send</button></form><p id="done" hidden>Thanks for the feedback.</p><p id="alt"></p>
      <script>window.turnstile = { render: () => 1, getResponse: () => "test" }</script><script src="/feedback/form.js"></script>` });
  });
  const draft = "Steps: Open Settings.\nExpected: <Mods> & controls.\nObserved: Empty.";
  const preview = thread.locator(".feedback-draft");
  const requestDraft = async () => {
    await say("call draft_feedback " + JSON.stringify({ message: draft }));
    await preview.waitFor({ timeout: 10000 });
    check("feedback: preview is plain text", await preview.textContent() === draft && !await preview.locator("*").count());
  };
  await requestDraft();
  await thread.getByRole("button", { name: "Cancel", exact: true }).click();
  check("feedback: cancel opens nothing", (await shows("Feedback canceled")).includes("Feedback canceled") && !visits.length && !submissions.length);
  await requestDraft();
  const opened = ctx.waitForEvent("page", { timeout: 10000 });
  await thread.getByRole("button", { name: "Open feedback form", exact: true }).click();
  const feedback = await opened;
  await shows("Draft opened");
  const field = feedback.locator("textarea");
  check("feedback: only version in URL", visits.length === 1 && /^https:\/\/eyepatch\.dev\/feedback[?]v=[0-9.]+$/.test(feedback.url()), visits.join());
  check("feedback: editable draft, no submission", await field.inputValue() === draft && !submissions.length);
  await field.fill("Edited report");
  check("feedback: editing does not send", !submissions.length);
  await feedback.getByRole("button", { name: "Send" }).click();
  await feedback.locator("#done").waitFor({ timeout: 5000 });
  check("feedback: Send submits only the edited text", submissions.length === 1 && submissions[0].includes("Edited report") && !submissions[0].includes("Observed"));
  await feedback.close();
  await ctx.unroute("https://eyepatch.dev/**");
  await side.bringToFront();

  await say("call get_tab; say turn-one-done");
  let text = await shows("turn-one-done");
  check("chat: the agent's tool call reaches the page", /turn-one-done/.test(text) && /localhost:8123\/chat\.html/.test(text), text.slice(-500));
  await side.locator("#send:not([hidden])").waitFor({ timeout: 5000 }).catch(() => {});

  // Eyepatch's tools ask only in a mode that asks first.
  await side.locator("#mode").click();
  await side.locator('#mode-menu [data-value="default"]').click();
  await side.locator('#mode[title="Mode: Default"]').waitFor({ timeout: 5000 }).catch(() => {});
  await say('permission mcp__eyepatch__run_js; call run_js {"code":"document.title"}; say ran-it');
  const request = side.locator("section.request:not(.settled)");
  await request.waitFor({ timeout: 10000 }).catch(() => {});
  check("chat: a permission request shows", await request.isVisible().catch(() => false));
  await request.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 5000 }).catch(() => {});
  text = await shows("ran-it");
  check("chat: allowed, the tool runs", /ran-it/.test(text) && /Chat page/.test(text), text.slice(-500));
  await side.locator("#send:not([hidden])").waitFor({ timeout: 5000 }).catch(() => {});

  // (The fake agent reads \n in a step as a new line.)
  const css = '/* ==UserStyle==\\n@name Chat color\\n==/UserStyle== */\\n@-moz-document domain("localhost") {\\n  #chat-title { color: {answer}; }\\n}\\n';
  await worker().evaluate(() => chrome.storage.sync.set({ rating: { done: true } }));
  await say(`ask Which color? | Red | Blue; edit chat.user.css ${css}; say styled`);
  const blue = side.locator("section.request.ask button.choice", { hasText: "Blue" });
  await blue.waitFor({ timeout: 10000 }).catch(() => {});
  check("chat: the agent's question shows", await blue.isVisible().catch(() => false));
  await blue.click({ timeout: 5000 }).catch(() => {});
  text = await shows("styled");
  check("chat: the answer reaches the agent", /You chose: blue/.test(text), text.slice(-500));
  const titleColor = () => chatPage.evaluate(() => getComputedStyle(document.getElementById("chat-title")).color);
  for (let i = 0; i < 50 && (await titleColor()) !== "rgb(0, 0, 255)"; i++) await chatPage.waitForTimeout(100);
  check("chat: the mod the agent wrote applies", (await titleColor()) === "rgb(0, 0, 255)", await titleColor());
  await side.locator("#send:not([hidden])").waitFor({ timeout: 5000 }).catch(() => {});

  const card = thread.locator(".turn-card");
  await card.waitFor({ timeout: 5000 }).catch(() => {});
  check("chat: one backup tip after a successful edit", await card.count() === 1 && (await card.innerText()).includes("Back up your mods"));
  if (await card.count()) await card.getByRole("button", { name: "Dismiss" }).click({ timeout: 5000 });
  check("chat: dismissing removes the tip", await card.count() === 0);

  await say("wait");
  await shows("Waiting");
  await side.locator("#stop").click({ timeout: 5000 }).catch(() => {});
  const stopped = thread.locator(".note", { hasText: "Stopped." });
  await stopped.waitFor({ timeout: 10000 }).catch(() => {});
  check("chat: stopping ends the turn", await stopped.isVisible().catch(() => false), (await thread.innerText()).slice(-300));
  await side.close();
  await chatPage.close();
  fs.rmSync(path.join(MODS, "chat.user.css"), { force: true });
}

// Mods keep running with Agent Bridge stopped (and gone, so the extension
// can't start it again) and the service worker restarted.
fs.rmSync(HOSTS, { recursive: true, force: true });
const bridgePid = Number([...bridgeLog().matchAll(/started \(pid (\d+)\)/g)].pop()?.[1]);
check("Chromium started Agent Bridge", bridgePid > 0);
if (bridgePid) process.kill(bridgePid);
await new Promise((r) => setTimeout(r, 500));
const cdp = await ctx.newCDPSession(page);
await cdp.send("ServiceWorker.enable");
await cdp.send("ServiceWorker.stopAllWorkers");
await new Promise((r) => setTimeout(r, 500));
const before = Number(await ds("count"));
await page.reload();
check("scripts run without Agent Bridge, after a worker restart", (await waitDs("lib")) === "42" && (await waitDs("peek")) === "undefined", await ds("lib"));
check("…with their GM storage", Number(await waitDs("count")) === before + 1, `${before} -> ${await ds("count")}`);

check("backup tip stays dismissed across a worker restart", await worker().evaluate(async () => (await chrome.storage.local.get("cardSchedule")).cardSchedule?.backupShown));

check("no console errors from mods", !errors.some((e) => /\[mod /.test(e)), errors.join("\n"));
console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) console.log("--- bridge log ---\n" + bridgeLog().slice(-3000));
if (recorder) {
  recorder.stdin.end("q");
  await new Promise((r) => recorder.on("exit", r));
}
await ctx.close();
server.close();
fs.rmSync(HERE, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
