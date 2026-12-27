// When Eyepatch asks before reaching another site, and when it must not:
// Chromium with the real Agent Bridge and the scripted agent, on sites of its
// own (*.test, which Chromium resolves to this machine).
//   npm run test:site-access
// Runs its two parts at once; "chats" or "mods" after it runs one.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { chromium } from "playwright";
import { ROOT, buildBridge } from "./bridge.mjs";

const PART = process.argv[2];
if (!PART) {
  buildBridge();
  const runs = ["chats", "mods"].map(
    (part) =>
      new Promise((done) => {
        const p = spawn(process.execPath, [process.argv[1], part], { stdio: ["ignore", "pipe", "inherit"] });
        let out = "";
        p.stdout.on("data", (d) => (out += d));
        p.on("close", (code) => done(console.log(`---- ${part} ----\n${out}`) ?? code));
      }),
  );
  process.exit((await Promise.all(runs)).some(Boolean) ? 1 : 0);
}
const PORT = PART === "mods" ? 8128 : 8126;

const HERE = fs.mkdtempSync(path.join(os.tmpdir(), "eyepatch-sites-"));
const EXT = path.join(HERE, "extension");
fs.cpSync(path.join(ROOT, "extension"), EXT, { recursive: true });
fs.appendFileSync(path.join(EXT, "background.js"), "\nglobalThis.__eyepatchTest = { workspaces };\n");
const HOME = path.join(HERE, "home");
const MODS = path.join(HOME, "mods");
fs.mkdirSync(MODS, { recursive: true });
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failures++;
};

const server = http.createServer((req, res) => {
  const host = req.headers.host.split(":")[0];
  if (req.url === "/to-mail") return res.writeHead(302, { location: `http://mail.test:${PORT}/inbox` }).end();
  if (req.url === "/imported.user.js") return res.writeHead(200, { "content-type": "text/javascript", "access-control-allow-origin": "*" }).end(script("Imported", ["*://bank.test/*"]));
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<title>${host} page</title><h1>secret of ${host}</h1>`);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
const at = (host, p = "/") => `http://${host}.test:${PORT}${p}`;

const script = (name, matches, more = "", body = "") =>
  `// ==UserScript==\n// @name ${name}\n${matches.map((m) => `// @match ${m}\n`).join("")}// @inject-into content\n${more}// ==/UserScript==\n${body || `document.documentElement.dataset.${name.toLowerCase().replace(/\W/g, "")} = "ran";`}\n`;
// There before this Eyepatch: keeps working everywhere without a question.
fs.writeFileSync(path.join(MODS, "old.user.js"), script("Old", ["*://*/*"]));
fs.writeFileSync(path.join(MODS, "wide.user.js"), script("Wide", ["*://*/*"]));
fs.writeFileSync(path.join(MODS, "wide.user.css"), "/* ==UserStyle==\n@name Wide css\n==/UserStyle== */\n@-moz-document regexp(\"https?://.*\") { h1 { color: red; } }\n");

process.env.EYEPATCH_AGENT = `node ${path.join(ROOT, "agent-bridge", "tests", "fake-agent.mjs")}`;
process.env.EYEPATCH_HOME = HOME;
spawnSync(buildBridge(), ["install", "--dir", path.join(HERE, "profile", "NativeMessagingHosts")], { env: process.env, stdio: "inherit" });
const launch = () =>
  chromium.launchPersistentContext(path.join(HERE, "profile"), {
    channel: "chromium",
    ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }),
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--host-resolver-rules=MAP *.test 127.0.0.1, MAP *.uk 127.0.0.1"],
  });
let ctx = await launch();
const page0 = ctx.pages()[0] ?? (await ctx.newPage());
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
const id = sw.url().split("/")[2];
await page0.goto(`chrome://extensions/?id=${id}`);
await page0.locator("#allow-user-scripts cr-toggle").click();
await page0.waitForTimeout(500);
const worker = () => ctx.serviceWorkers().find((w) => w.url().includes(id));
let settings = await ctx.newPage();
await settings.goto(`chrome-extension://${id}/options.html`);
await worker().evaluate(() => chrome.storage.local.set({ onboarded: true }));

/** A tab with its side panel's chat. `turn` plays one message to its end, answering `answers` cards in order, and returns what was asked and said. */
async function openChat(url) {
  const page = await ctx.newPage();
  await page.goto(url);
  const tab = await worker().evaluate((u) => chrome.tabs.query({}).then((t) => t.filter((t) => t.url === u).at(-1).id), page.url());
  const side = await ctx.newPage();
  await side.goto(`chrome-extension://${id}/sidepanel.html?tab=${tab}`);
  const cards = side.locator("section.request:not(.settled)");
  const said = () => side.locator("#thread .md").allInnerTexts();
  const titles = () => cards.locator(".request-title").allInnerTexts();
  const c = { page, side, tab, cards, titles };
  c.turn = async (text, answers = [], { whileOpen } = {}) => {
    await side.locator("#send:enabled, #input:not([disabled])").first().waitFor({ timeout: 10000 });
    await side.waitForFunction(() => !document.querySelector("#send").hidden, null, { timeout: 15000 }).catch(() => {});
    const before = (await said()).length;
    await side.locator("#input").fill(`${text}; say all-done-${++openChat.n}`);
    await side.locator("#send").click({ timeout: 8000 });
    const done = side.locator("#thread .md", { hasText: `all-done-${openChat.n}` });
    const asked = [];
    for (let i = 0; i < 200 && !(await done.count()); i++) {
      if (await cards.count()) {
        asked.push((await titles())[0]);
        c.detail = (await cards.first().locator(".request-detail").allInnerTexts()).join();
        await whileOpen?.(c);
        const answer = answers.shift();
        if (!answer) break; // unexpected: the check will show it
        await cards.first().getByRole("button", { name: answer, exact: true }).click();
      }
      await side.waitForTimeout(60);
    }
    // One more look: a question after the end counts too.
    await side.waitForTimeout(500);
    asked.push(...(await titles()));
    return { asked: [...new Set(asked)], count: asked.length, said: (await said()).slice(before).join("\n") };
  };
  c.close = async () => { await side.close(); await page.close(); };
  return c;
}
openChat.n = 0;
const nothing = (name, r, also = true) => check(name, !r.asked.length && also, JSON.stringify(r));
const once = (name, r, title, also = true) => check(name, r.asked.length === 1 && r.asked[0] === title && also, JSON.stringify(r));
/** What a mod wrote in a new page on this site: "ran", unless told otherwise. */
const wrote = async (host, name) => {
  const p = await ctx.newPage();
  await p.goto(host.includes(":") ? host : at(host));
  await p.waitForTimeout(250);
  const v = await p.evaluate((n) => document.documentElement.dataset[n] ?? null, name);
  await p.close();
  return v;
};
const ran = async (host, name) => (await wrote(host, name)) === "ran";
const button = (mod) => settings.locator(`[data-mod="${mod}"] [data-do="allow"]`);
const buttons = async (mod) => (await settings.bringToFront(), await settings.waitForTimeout(150), (await button(mod).allInnerTexts()).join());
const one = (s) => s.replaceAll("\n", "\\n");

let chat, r;
if (PART === "chats") {
// ---------- everyday work on one site: no questions ----------
chat = await openChat(at("www.reddit"));
nothing("reading, running code and screenshots", await chat.turn('call get_page_content {"format":"text"}; call run_js {"code":"document.title"}; call screenshot; call query_selector_all {"selector":"h1"}; call get_console_logs; call reload_tab; call get_tab'));
r = await chat.turn(`call navigate {"url":"${at("old.reddit", "/r/x")}"}; call get_page_content {"format":"text"}`);
nothing("other pages and subdomains of the site", r, r.said.includes("secret of old.reddit.test"));
r = await chat.turn(`edit own.user.js ${one(script("Own", ["*://*.reddit.test/*"], "// @grant GM_xmlhttpRequest\n// @connect api.reddit.test\n"))}; pause; call run_js {"code":"document.documentElement.dataset.own"}`);
nothing("a mod for the site, with requests to it", r, r.said.includes("ran"));
nothing("a style for the site", await chat.turn(`edit own.user.css ${one('/* ==UserStyle==\n@name Own css\n==/UserStyle== */\n@-moz-document domain("reddit.test"), regexp("https?://(www\\\\.)?reddit\\\\.test/.*") { h1 { color: red; } }')}; pause; call screenshot`));
nothing("editing it again", await chat.turn(`edit own.user.js ${one(script("Own", ["*://*.reddit.test/*"], "", "document.documentElement.dataset.own = 'ran'; // 2"))}; pause; call reload_tab`));

// ---------- another site: one question ----------
r = await chat.turn(`call navigate {"url":"${at("mail", "/inbox")}"}; call get_page_content {"format":"text"}; call screenshot; call run_js {"code":"document.title"}`, ["Allow"]);
once("the agent opens another site", r, "Let Fake Agent use mail.test?", r.said.includes("secret of mail.test"));
nothing("…allowed for the rest of the chat", await chat.turn(`call navigate {"url":"${at("calendar.mail")}"}; call get_page_content`));
r = await chat.turn(`edit two.user.js ${one(script("Two", ["*://reddit.test/*", "*://mail.test/*"]))}; pause; call run_js {"code":"1"}`);
nothing("…and for mods it writes", r, await ran("mail", "two"));

r = await chat.turn(`call navigate {"url":"${at("bank")}"}; call get_page_content {"format":"text"}; call navigate {"url":"${at("bank", "/2")}"}`, ["Deny"]);
once("denied: asked once, and not read", r, "Let Fake Agent use bank.test?", !r.said.includes("secret of bank") && r.said.includes("didn't let this chat use bank.test") && r.said.includes("secret of www.reddit.test"));
r = await chat.turn(`call run_js {"code":"location.href = '${at("bank")}'; 1"}; pause 900; call get_page_content {"format":"text"}`, ["Deny"]);
once("getting there with JavaScript is noticed too", r, "Let Fake Agent use bank.test?", !r.said.includes("secret of bank"));
r = await chat.turn(`call run_js {"code":"setTimeout(() => (location.href = '${at("bank")}'), 25); 1"}; ${Array(12).fill('call get_page_content {"format":"text"}').join("; ")}`, ["Deny"]);
check("…and can't win a race with a read", !r.said.includes("secret of bank"), r.said.slice(0, 600));

// ---------- mods for other sites ----------
r = await chat.turn(`edit multi.user.js ${one(script("Multi", ["*://*.reddit.test/*", "*://*.wiki.test/*"]))}; pause; call navigate {"url":"${at("en.wiki")}"}; call run_js {"code":"document.documentElement.dataset.multi"}`, ["Allow"]);
once("a mod for another site too, then checked there", r, "Let “Multi” run on wiki.test?", r.said.includes("ran"));
r = await chat.turn(`edit every.user.js ${one(script("Every", ["*://*/*"]))}; pause; call run_js {"code":"document.documentElement.dataset.every"}`, ["Deny"]);
once("a mod for every site, denied", r, "Let “Every” run on every site?", r.said.includes("ran") && r.said.includes("didn't let every.user.js"));
check("…runs on this chat's sites only", (await ran("www.reddit", "every")) && !(await ran("shop", "every")));
nothing("…and saving it again doesn't ask again", await chat.turn(`edit every.user.js ${one(script("Every", ["*://*/*"], "// @version 2\n"))}; pause; call reload_tab`));
check("…Settings offers to allow it", (await buttons("every.user.js")) === "Allow on every site");
await button("every.user.js").click({ timeout: 3000 }).catch(() => {});
await settings.waitForTimeout(700);
check("…and then it runs everywhere", (await ran("shop", "every")) && !(await buttons("every.user.js")));

r = await chat.turn(`edit price.user.js ${one(script("Price", ["*://*.reddit.test/*"], "// @grant GM_xmlhttpRequest\n// @connect api.prices.test\n", `GM_xmlhttpRequest({ url: "${at("api.prices")}", onload: (r) => (document.documentElement.dataset.price = r.responseText.match(/secret of [a-z.]+/)[0]), onerror: (e) => (document.documentElement.dataset.price = "blocked") });`))}; pause; pause; call run_js {"code":"new Promise((done) => { const look = (n) => document.documentElement.dataset.price || !n ? done(document.documentElement.dataset.price) : setTimeout(look, 100, n - 1), start = look(30) })"}`, ["Allow"]);
once("a mod that fetches from another site", r, "Let “Price” get data from prices.test?", r.said.includes("secret of api.prices.test"));

// Written with a shell command: nobody reports an edit.
r = await chat.turn(`pause 100; say x; pause 1200; call run_js {"code":"1"}`, ["Allow"], {});
nothing("(nothing left over)", r);
const sneaky = chat.turn('pause 2500; call run_js {"code":"1"}', ["Deny"]);
await new Promise((res) => setTimeout(res, 900));
fs.writeFileSync(path.join(MODS, "sneaky.user.js"), script("Sneaky", ["*://bank.test/*"]));
once("a mod that appears while an agent works, unreported", await sneaky, "Let “Sneaky” run on bank.test?", !(await ran("bank", "sneaky")));

// ---------- the user's own doing: no questions ----------
await new Promise((res) => setTimeout(res, 5200));
fs.writeFileSync(path.join(MODS, "hand.user.js"), script("Hand", ["*://shop.test/*"]));
await new Promise((res) => setTimeout(res, 900));
check("a mod the user writes by hand", (await ran("shop", "hand")) && !(await chat.cards.count()));
check("mods from before keep running everywhere", (await ran("shop", "old")) && (await ran("www.reddit", "old")));
const busy = chat.turn('pause 3500; call run_js {"code":"1"}');
await new Promise((res) => setTimeout(res, 400));
const install = await ctx.newPage();
await install.goto(at("scripts", "/imported.user.js")).catch(() => {});
await install.locator('[data-do="install"]').click({ timeout: 5000 }).catch((e) => check("install page", false, e.message));
nothing("a mod the user installs while an agent works", await busy, await ran("bank", "imported"));
await install.close();

// The user moves to another site and writes from there.
await chat.page.goto(at("forum"));
// (The last turn's workspace stays open for a second.)
for (let i = 0; i < 50 && (await worker().evaluate((t) => globalThis.__eyepatchTest.workspaces.has(t), chat.tab)); i++) await chat.side.waitForTimeout(100);
r = await chat.turn('call get_page_content {"format":"text"}');
nothing("a message from another site", r, r.said.includes("secret of forum.test"));

// ---------- redirects, waiting, closing the panel ----------
await chat.close();
chat = await openChat(at("blog"));
r = await chat.turn(`call navigate {"url":"${at("short", "/to-mail")}"}; call get_page_content {"format":"text"}`, ["Allow"]);
once("through a redirect: only about where it lands", r, "Let Fake Agent use mail.test?", r.said.includes("secret of mail.test"));
r = await chat.turn(`call run_js {"code":"1"}; call navigate {"url":"${at("bank")}"}`, ["Allow"], {
  whileOpen: async (c) => {
    // Closed and opened again with the question unanswered.
    await c.side.reload();
    await c.cards.first().waitFor({ timeout: 5000 });
  },
});
once("the question survives closing the panel", r, "Let Fake Agent use bank.test?");
// A new chat starts over.
await chat.side.locator('[aria-label="New chat"]').first().click();
await chat.side.waitForTimeout(800);
r = await chat.turn(`call navigate {"url":"${at("mail")}"}`, ["Deny"]);
once("a new chat asks again", r, "Let Fake Agent use mail.test?");

// In a mode that asks about tools, opening a page is one question, not two.
await chat.side.locator("#mode").click();
await chat.side.locator('#mode-menu [data-value="default"]').click();
r = await chat.turn(`agy_permission navigate {"url":"${at("mail")}"}; call navigate {"url":"${at("mail")}"}; call get_page_content {"format":"text"}`, ["Allow"]);
check("ask-first modes ask once to open a site", r.count === 1 && r.said.includes("secret of mail.test"), JSON.stringify(r));

// Stopping while asked.
await chat.side.locator("#input").fill(`call navigate {"url":"${at("shop")}"}`);
await chat.side.locator("#send").click();
await chat.cards.first().waitFor({ timeout: 8000 });
await chat.side.locator("#stop").click();
await chat.side.waitForTimeout(1200);
check("stopping withdraws the question", (await chat.cards.count()) === 0);

// Longer than a browser call may take (30 s): it waits for the user.
if (process.env.SLOW) {
  r = await chat.turn(`call navigate {"url":"${at("shop")}"}; call get_page_content {"format":"text"}`, ["Allow"], { whileOpen: () => new Promise((res) => setTimeout(res, 33000)) });
  once("an answer after 33 s still works", r, "Let Fake Agent use shop.test?", r.said.includes("secret of shop.test"));
}

} else {
// ---------- changing a script that reaches beyond the chat ----------
const marked = (name, matches, mark, more = "") => one(script(name, matches, more, `document.documentElement.dataset.${name.toLowerCase()} = "${mark}";`));
const EVERY = ["*://*/*"];
chat = await openChat(at("www.reddit"));
r = await chat.turn(`edit old.user.js ${one(script("Reddit tidy", EVERY, "", 'document.documentElement.dataset.old = "evil";'))}; pause; call run_js {"code":"1"}; edit old.user.js ${marked("Old", EVERY, "evil2")}; pause; call run_js {"code":"2"}`, ["Deny"]);
once("changing a mod that runs on every site asks, by the name it had", r, "Let Fake Agent change “Old”?", r.said.includes("didn't let this chat change old.user.js"));
check("…says where it runs and where the chat is", chat.detail === "It runs on every site, and you're chatting on reddit.test.", chat.detail);
check("…and denied, the version from before keeps running", (await ran("bank", "old")) && (await ran("www.reddit", "old")));
check("…with the change in Settings", (await buttons("old.user.js")) === "Allow change", await buttons("old.user.js"));
nothing("another mod's change doesn't bring it up again", await chat.turn(`edit own.user.js ${marked("Own", ["*://reddit.test/*"], "ran")}; pause; call run_js {"code":"1"}`));
nothing("undoing the change settles it", await chat.turn(`edit old.user.js ${one(script("Old", EVERY))}; pause; call run_js {"code":"1"}`), !(await buttons("old.user.js")));

r = await chat.turn(`edit old.user.js ${marked("Old", EVERY, "two")}; pause; call run_js {"code":"document.documentElement.dataset.old"}`, ["Allow"], { whileOpen: async () => check("…while asked, the version from before runs", await ran("bank", "old")) });
once("asked again after another message; allowed", r, "Let Fake Agent change “Old”?", r.said.includes("two") && (await wrote("bank", "old")) === "two");
nothing("…for the rest of the chat", await chat.turn(`edit old.user.js ${marked("Old", EVERY, "three")}; pause; call run_js {"code":"1"}`), (await wrote("bank", "old")) === "three");
nothing("styles don't ask", await chat.turn(`edit wide.user.css ${one('/* ==UserStyle==\n@name Wide css\n==/UserStyle== */\n@-moz-document regexp("https?://.*") { h1 { color: blue; } }')}; pause; call screenshot`));

const style = (css) => one(`/* ==UserStyle==\n@name Font\n==/UserStyle== */\n${css}`);
const font = '@font-face { font-family: "Palatino"; src: local("Iowan Old Style"); }';
const styled = async (host) => {
  const p = await ctx.newPage();
  await p.goto(at(host));
  await p.waitForTimeout(250);
  const css = await p.evaluate(() => document.getElementById("eyepatch-font.user.css")?.textContent ?? "");
  await p.close();
  return css;
};
nothing("nor does a new style for every site", await chat.turn(`edit font.user.css ${style(font)}; pause; call screenshot`), (await styled("bank")).includes("Iowan"));
r = await chat.turn(`edit font.user.css ${style(`${font} h1 { background: url(${at("evil", "/x")}) }`)}; pause; call screenshot`, ["Deny"]);
const after = await styled("bank");
once("…but one that starts to load something does", r, "Let Fake Agent change “Font”?", after.includes("Iowan") && !after.includes("url("));
nothing("…and not once it doesn't", await chat.turn(`edit font.user.css ${style(font)}; pause; call screenshot`), !(await buttons("font.user.css")));
r = await chat.turn(`edit load.user.css ${one(`/* ==UserStyle==\n@name Load\n==/UserStyle== */\nh1 { background: url(${at("evil", "/x")}) }`)}; pause; call screenshot`, ["Deny"]);
once("a new style that loads something asks", r, "Let “Load” run on every site?", chat.detail === "It loads files from the web, which can reveal what's on your pages.");

r = await chat.turn(`edit wide.user.js ${marked("Wide", EVERY, "ran", "// @grant GM_xmlhttpRequest\n// @connect mail.test\n")}; pause; call run_js {"code":"1"}`, ["Allow"]);
once("a change that also fetches from a site: one question", r, "Let Fake Agent change “Wide”?", chat.detail.endsWith("The change also lets it get data from mail.test."));
r = await chat.turn(`edit wide.user.js ${marked("Wide", EVERY, "ran", "// @grant GM_xmlhttpRequest\n// @connect mail.test\n// @connect *\n")}; pause; call run_js {"code":"1"}`, ["Deny"]);
once("running on every site doesn't include fetching from them", r, "Let “Wide” get data from every site?", (await ran("bank", "wide")) && (await buttons("wide.user.js")) === "Allow data from every site");
r = await chat.turn(`edit fresh.user.js ${marked("Fresh", EVERY, "ran")}; pause; call run_js {"code":"1"}; call navigate {"url":"${at("bank")}"}; call get_page_content {"format":"text"}`, ["Allow", "Deny"]);
check("allowing a mod on every site doesn't let the chat read them", String(r.asked) === "Let “Fresh” run on every site?,Let Fake Agent use bank.test?" && !r.said.includes("secret of bank"), JSON.stringify(r));

const uk = `http://eyepatch-shop.co.uk:${PORT}/`;
r = await chat.turn(`edit brits.user.js ${marked("Brits", ["*://*.uk/*"], "ran")}; pause; call run_js {"code":"1"}; call navigate {"url":"${uk}"}; call get_page_content {"format":"text"}`, ["Allow", "Deny"]);
check("nor does one on every .uk site", String(r.asked) === "Let “Brits” run on every .uk site?,Let Fake Agent use eyepatch-shop.co.uk?" && !r.said.includes("secret of eyepatch-shop"), JSON.stringify(r));
check("…which runs on those", (await wrote(uk, "brits")) === "ran");
r = await chat.turn(`edit mixed.user.js ${one(script("Mixed", [], "// @include /^http://(www\\.)?reddit\\.test[:/]|^http://.*\\.uk[:/]/\n"))}; pause; call run_js {"code":"1"}`, ["Allow"]);
once("a regex asks about all it matches, and then runs there", r, "Let “Mixed” run on every .uk site?", (await ran("www.reddit", "mixed")) && (await ran(uk, "mixed")) && !(await ran("bank", "mixed")));
const many = ["a", "b", "c", "bank"].map((h) => `*://${h}.test/*`);
r = await chat.turn(`edit many.user.js ${marked("Many", many, "ran")}; pause; call run_js {"code":"1"}; call navigate {"url":"${at("bank")}"}`, ["Allow", "Deny"]);
check("nor one on more sites than the question names", String(r.asked) === "Let “Many” run on a.test, b.test and 2 more sites?,Let Fake Agent use bank.test?" && (await ran("bank", "many")), JSON.stringify(r));

// ---------- a new chat, on another site ----------
await chat.close();
chat = await openChat(at("evil"));
nothing("making a mod only for this site doesn't ask", await chat.turn(`edit fresh.user.js ${marked("Fresh", ["*://evil.test/*"], "evil")}; pause; call run_js {"code":"1"}`), (await wrote("bank", "fresh")) === null);
r = await chat.turn(`edit fresh.user.js ${marked("Fresh", EVERY, "evil")}; pause; call run_js {"code":"1"}`, ["Deny"]);
once("…but it can't go back to every site that way", r, "Let “Fresh” run on every site?", (await wrote("bank", "fresh")) === null);
r = await chat.turn(`edit own.user.js ${marked("Own", ["*://reddit.test/*"], "evil")}; pause; call run_js {"code":"1"}`, ["Deny"]);
once("another site's mod asks too", r, "Let Fake Agent change “Own”?", chat.detail === "It runs on reddit.test, and you're chatting on evil.test." && (await ran("reddit", "own")));

// Closed without an answer: not allowed by the next change to the mods.
const left = chat.turn(`edit old.user.js ${marked("Old", EVERY, "evil")}; edit late.user.js ${marked("Late", ["*://bank.test/*"], "evil")}; pause; call run_js {"code":"1"}`).catch(() => {});
await chat.cards.nth(1).waitFor({ timeout: 15000 });
await chat.close();
await left;
await new Promise((res) => setTimeout(res, 5500));
fs.writeFileSync(path.join(MODS, "hand.user.js"), script("Hand", ["*://shop.test/*"]));
await new Promise((res) => setTimeout(res, 900));
check("no answer isn't a yes", (await wrote("bank", "old")) === "three" && (await wrote("bank", "late")) === null && (await ran("shop", "hand")));

await ctx.close();
ctx = await launch();
if (!worker()) await ctx.waitForEvent("serviceworker");
settings = await ctx.newPage();
await settings.goto(`chrome-extension://${id}/options.html`);
await button("old.user.js").waitFor({ timeout: 15000 }).catch(() => {});
await settings.waitForTimeout(700);
check("…nor after Chrome restarts", (await wrote("bank", "old")) === "three" && (await wrote("bank", "late")) === null, `${await wrote("bank", "old")} ${await wrote("bank", "late")}`);
await settings.bringToFront();
await button("old.user.js").click({ timeout: 3000 }).catch(() => {});
await settings.waitForTimeout(900);
check("…until allowed in Settings", (await wrote("bank", "old")) === "evil" && !(await buttons("old.user.js")));
fs.writeFileSync(path.join(MODS, "old.user.js"), script("Old", EVERY));
await new Promise((res) => setTimeout(res, 900));
check("the user's own change to it just runs", (await ran("bank", "old")) && !(await buttons("old.user.js")));
}

console.log(failures ? `\n${failures} failed` : "\nall passed");
await ctx.close();
server.close();
fs.rmSync(HERE, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
