// When Eyepatch asks before reaching another site, and when it must not:
// Chromium with the real Agent Bridge and the scripted agent, on sites of its
// own (*.test, which Chromium resolves to this machine).
//   npm run test:site-access
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import { ROOT, buildBridge } from "./bridge.mjs";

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
  if (req.url === "/to-mail") return res.writeHead(302, { location: "http://mail.test:8126/inbox" }).end();
  if (req.url === "/imported.user.js") return res.writeHead(200, { "content-type": "text/javascript", "access-control-allow-origin": "*" }).end(script("Imported", ["*://bank.test/*"]));
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<title>${host} page</title><h1>secret of ${host}</h1>`);
});
await new Promise((r) => server.listen(8126, "127.0.0.1", r));
const at = (host, p = "/") => `http://${host}.test:8126${p}`;

const script = (name, matches, more = "", body = "") =>
  `// ==UserScript==\n// @name ${name}\n${matches.map((m) => `// @match ${m}\n`).join("")}// @inject-into content\n${more}// ==/UserScript==\n${body || `document.documentElement.dataset.${name.toLowerCase().replace(/\W/g, "")} = "ran";`}\n`;
// There before this Eyepatch: keeps working everywhere without a question.
fs.writeFileSync(path.join(MODS, "old.user.js"), script("Old", ["*://*/*"]));

process.env.EYEPATCH_AGENT = `node ${path.join(ROOT, "agent-bridge", "tests", "fake-agent.mjs")}`;
process.env.EYEPATCH_HOME = HOME;
spawnSync(buildBridge(), ["install", "--dir", path.join(HERE, "profile", "NativeMessagingHosts")], { env: process.env, stdio: "inherit" });
const ctx = await chromium.launchPersistentContext(path.join(HERE, "profile"), {
  channel: "chromium",
  ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }),
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--host-resolver-rules=MAP *.test 127.0.0.1"],
});
const page0 = ctx.pages()[0] ?? (await ctx.newPage());
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
const id = sw.url().split("/")[2];
await page0.goto(`chrome://extensions/?id=${id}`);
await page0.locator("#allow-user-scripts cr-toggle").click();
await page0.waitForTimeout(500);
const worker = () => ctx.serviceWorkers().find((w) => w.url().includes(id));
const settings = await ctx.newPage();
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
const ran = async (host, name) => {
  const p = await ctx.newPage();
  await p.goto(at(host));
  await p.waitForTimeout(250);
  const v = await p.evaluate((n) => document.documentElement.dataset[n] ?? null, name);
  await p.close();
  return v === "ran";
};
const one = (s) => s.replaceAll("\n", "\\n");

// ---------- everyday work on one site: no questions ----------
let chat = await openChat(at("www.reddit"));
nothing("reading, running code and screenshots", await chat.turn('call get_page_content {"format":"text"}; call run_js {"code":"document.title"}; call screenshot; call query_selector_all {"selector":"h1"}; call get_console_logs; call reload_tab; call get_tab'));
let r = await chat.turn(`call navigate {"url":"${at("old.reddit", "/r/x")}"}; call get_page_content {"format":"text"}`);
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
await settings.bringToFront();
const allow = settings.locator('[data-mod="every.user.js"] [data-do="allow-sites"]');
check("…Settings offers to allow it", (await allow.innerText({ timeout: 3000 }).catch(() => "")) === "Allow on every site");
await allow.click({ timeout: 3000 }).catch(() => {});
await settings.waitForTimeout(700);
check("…and then it runs everywhere", (await ran("shop", "every")) && !(await allow.count()));

r = await chat.turn(`edit price.user.js ${one(script("Price", ["*://*.reddit.test/*"], "// @grant GM_xmlhttpRequest\n// @connect api.prices.test\n", `GM_xmlhttpRequest({ url: "${at("api.prices")}", onload: (r) => (document.documentElement.dataset.price = r.responseText.match(/secret of [a-z.]+/)[0]), onerror: (e) => (document.documentElement.dataset.price = "blocked") });`))}; pause; pause; call run_js {"code":"document.documentElement.dataset.price"}`, ["Allow"]);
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

console.log(failures ? `\n${failures} failed` : "\nall passed");
await ctx.close();
server.close();
fs.rmSync(HERE, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
