// End-to-end check of mods in a real browser: loads the extension in
// Playwright's Chromium, which starts a real Agent Bridge (registered as the
// test profile's native messaging host) on a temporary EYEPATCH_HOME, and
// serves test pages on 127.0.0.1:8123.
// Run with: npm run test:e2e (needs Playwright and its Chromium, and port
// 8123 free).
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
fs.appendFileSync(path.join(EXT, "background.js"), "\nglobalThis.__eyepatchTest = { tools, pageLayout };\n");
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

// Browser tools. screenshot at other widths resizes the tab's viewport
// through the debugger, then puts it back. (On localhost, where no mods run.)
const layoutPage = await ctx.newPage();
await layoutPage.goto("http://localhost:8123/layout.html");
const layoutTab = await worker().evaluate(() => chrome.tabs.query({ url: "http://localhost/layout.html" }).then((t) => t[0].id));
await worker().evaluate((t) => chrome.tabs.update(t, { active: true }), layoutTab);
const layout = await worker().evaluate((t) => __eyepatchTest.pageLayout(t), layoutTab);
check("page layout: breakpoints from media queries", JSON.stringify(layout.breakpoints) === "[720,1000,1400]" && layout.breakpointsPartial === false, JSON.stringify(layout));
const widthBefore = await layoutPage.evaluate(() => innerWidth);
const shots = await worker()
  .evaluate((t) => __eyepatchTest.tools.screenshot({ tabId: t, widths: [390, 2000] }), layoutTab)
  .catch((e) => ({ error: e.message }));
check(
  "screenshot at widths",
  shots.shots?.map((s) => `${s.viewportWidth}:${s.width}`).join() === "390:390,2000:1568" && shots.shots[1].cssPxPerImagePx > 1.27,
  JSON.stringify(shots.error ?? shots.shots?.map(({ base64, ...s }) => s)),
);
const seen = (await layoutPage.evaluate(() => document.documentElement.dataset.widths)).split(" ").map(Number);
check("…the page sees each width", seen.includes(390) && seen.includes(2000), seen.join());
for (let i = 0; i < 20 && (await layoutPage.evaluate(() => document.documentElement.dataset.widths)).split(" ").at(-1) !== String(widthBefore); i++) await layoutPage.waitForTimeout(100);
const after = await layoutPage.evaluate(() => [innerWidth, document.documentElement.dataset.widths]);
check("…and gets its width back", after[0] === widthBefore && after[1].endsWith(` ${widthBefore}`), after.join(" / "));
// The debugger stays attached for a few seconds, so a run of screenshots
// shows Chrome's bar once, then detaches. (Playwright has its own debugger
// session on every page, so check ours by attaching again.)
const reattach = () =>
  worker().evaluate((t) => chrome.debugger.attach({ tabId: t }, "1.3").then(() => chrome.debugger.detach({ tabId: t })).then(() => "ok", (e) => e.message), layoutTab);
const lingering = await reattach();
check("…stays attached for a moment", /already attached/i.test(lingering), lingering);
await layoutPage.waitForTimeout(5500);
const detached = await reattach();
check("…then detaches", detached === "ok", detached);

// The tab doesn't need to be in front: the user is on another tab.
await worker().evaluate((t) => chrome.tabs.update(t, { active: true }), tabId);
const behind = await worker()
  .evaluate(async (t) => {
    const plain = await __eyepatchTest.tools.screenshot({ tabId: t });
    const narrow = await __eyepatchTest.tools.screenshot({ tabId: t, widths: [390] });
    const { active } = await chrome.tabs.get(t);
    return { active, plain: plain.shots?.map((s) => s.viewportWidth), narrow: narrow.shots?.map((s) => s.viewportWidth) };
  }, layoutTab)
  .catch((e) => ({ error: e.message }));
check("screenshot of a background tab", behind.active === false && behind.plain?.[0] === widthBefore && behind.narrow?.[0] === 390, JSON.stringify(behind));
await layoutPage.close();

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
