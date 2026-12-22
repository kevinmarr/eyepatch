// The feedback form's server side, with Turnstile, email and the rate limiter faked.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import worker, { submit, subjectLine, uninstalledPage } from "./src/index.js";

const url = new URL("https://eyepatch.dev/feedback");
let sent, humans, allowed;
globalThis.fetch = async () => Response.json({ success: humans });
const env = {
  FEEDBACK_TO: "inbox@example.com",
  FEEDBACK_FROM: "feedback@eyepatch.dev",
  TURNSTILE_SECRET: "secret",
  EMAIL: { send: async (m) => void (sent = m) },
  FEEDBACK_LIMIT: { limit: async () => ({ success: allowed }) },
};
async function post(fields, headers = {}) {
  sent = undefined;
  const body = new FormData();
  for (const [k, v] of Object.entries({ "cf-turnstile-response": "token", ...fields })) body.set(k, v);
  const res = await submit(new Request(url, { method: "POST", body, headers: { "User-Agent": "TestBrowser/1", ...headers } }), env, url);
  return { status: res.status, ...(await res.json()) };
}

humans = true;
allowed = true;
let r = await post({ message: "Love it\nmore", email: "me@example.com", version: "0.2.1" });
assert.equal(r.status, 200);
assert.equal(sent.to, "inbox@example.com");
assert.equal(sent.replyTo, "me@example.com");
assert.equal(sent.subject, "Feedback: Love it");
assert.match(sent.text, /^Love it\nmore\n\n--\nEyepatch: 0\.2\.1\nBrowser: TestBrowser\/1\nReply to: me@example\.com\n$/);

// From the page Chrome opens after Eyepatch is removed.
r = await post({ message: "Too slow", from: "uninstalled" });
assert.equal(r.status, 200);
assert.equal(sent.subject, "Uninstall feedback: Too slow");
r = await post({ reason: "no-bridge", from: "uninstalled" });
assert.equal(r.status, 200);
assert.equal(sent.subject, "Uninstall feedback: I didn't want to install Eyepatch Agent Bridge");
r = await post({ reason: "other", message: "Too slow", from: "uninstalled" });
assert.equal(sent.subject, "Uninstall feedback: Other: Too slow");
assert.equal((await post({ reason: "other", message: " ", from: "uninstalled" })).status, 400);
assert.equal((await post({ reason: "toString", from: "uninstalled" })).status, 400);

r = await post({ message: "no reply wanted", version: "<script>" });
assert.equal(r.status, 200);
assert.equal(sent.replyTo, undefined);
assert.match(sent.text, /Eyepatch: unknown/);

assert.equal((await post({ message: "  " })).status, 400);
assert.equal((await post({ message: "x".repeat(5001) })).status, 400);
assert.equal((await post({ message: "hi", email: "a@b" })).status, 400);
assert.equal((await post({ message: "hi", email: "x\r\nBcc: y@z.com" })).status, 400);
assert.equal((await post({ message: "hi" }, { Origin: "https://evil.example" })).status, 403);
humans = false;
assert.equal((await post({ message: "hi" })).status, 403);
assert.equal(sent, undefined);
humans = true;
allowed = false;
assert.equal((await post({ message: "hi" })).status, 429);

assert.equal(subjectLine("\n\n  first  \nsecond"), "first");
assert.equal(subjectLine("a".repeat(80)).length, 60);

console.log("feedback: ok");

// The uninstalled page: the form, with Turnstile's key, then the steps for
// the system in the link, or for every system without one.
const assets = { fetch: async (req) => new Response(await readFile(new URL(`./dist${new URL(req.url).pathname}`, import.meta.url))) };
const page = async (query) => {
  const u = new URL(`https://eyepatch.dev/uninstalled${query}`);
  const res = await uninstalledPage(new Request(u), { ASSETS: assets, TURNSTILE_SITE_KEY: "site-key" }, u);
  assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
  return res.text();
};
const steps = { mac: /Library\/Application\\ Support\/Eyepatch/, win: /Installed apps/, linux: /\.local\/share\/eyepatch/ };
for (const os of ["mac", "win", "linux", "cros", ""]) {
  const html = await page(os ? `?os=${os}&v=0.2.2` : "");
  assert.match(html, /data-sitekey="site-key"/);
  assert.match(html, /name="from" value="uninstalled"/);
  assert.equal(html.match(/name="reason"/g).length, 5);
  assert.doesNotMatch(html, /<!--\/?os:/);
  for (const [system, re] of Object.entries(steps)) {
    if (!(os in steps) || system === os) assert.match(html, re, `${os || "no os"}: ${system}`);
    else assert.doesNotMatch(html, re, `${os}: ${system}`);
  }
  // The system's name is only a heading when there's more than one.
  assert.equal(html.includes('<body class="one-os">'), os in steps);
}

console.log("uninstalled page: ok");

// Exercise the public URLs against exactly the HTML and assets Wrangler deploys.
const get = (path, method = "GET") => worker.fetch(new Request(new URL(path, url), { method }), {
  ASSETS: assets, TURNSTILE_SITE_KEY: "site-key",
});
const home = await get("/");
assert.match(home.headers.get("Content-Security-Policy"), /media-src 'self'/);
const markup = await home.text();
assert.match(markup, /<h1>[^<]+<\/h1>/);
assert.match(markup, /chromewebstore\.google\.com\/detail\/ilbbppjdddgjalodmdcmgdigaakgblpe\?utm_source=eyepatch\.dev&amp;utm_medium=referral&amp;utm_campaign=homepage/);
assert.match(markup, /<video [^>]*playsinline[^>]*controls/);
assert.match(markup, /class="watch" href="[^"]+" aria-haspopup="dialog"/);
assert.doesNotMatch(markup, /role="switch"|<video[^>]*\b(?:autoplay|muted)\b/);
assert.equal(markup.match(/class="demo"/g).length, 3);
assert.doesNotMatch(markup, /<style[ >]|<script(?![^>]* src=)|googletagmanager|google-analytics|turnstile/i);
for (const [, path] of markup.matchAll(/(?:src|href|poster)="(\/[^"]*)"/g)) {
  const response = await get(path);
  assert.equal(response.status, 200, path);
}
assert.match(await (await get("/privacy/")).text(), /Eyepatch privacy policy/);
assert.match(await (await get("/feedback?v=1.0")).text(), /data-sitekey="site-key"/);
assert.equal((await get("/feedback.html")).status, 404);
assert.equal((await get("/uninstalled", "HEAD")).body, null);
console.log("Astro pages and linked assets: ok");

// The Bridge takes its MCP topics from the same directory. List each one once.
assert.match(markup, /href="\/docs">Help</);
const topics = (await readdir("../agent-bridge/knowledge")).filter(f => f.endsWith(".md")).map(f => f.slice(0, -3)).sort();
const index = await (await get("/docs")).text();
assert.deepEqual([...index.matchAll(/href="\/docs\/([^"]+)"/g)].map(m => m[1]).sort(), topics);
assert.equal(await (await get("/docs/")).text(), index);
for (const topic of topics) {
  const path = `/docs/${topic}`;
  const html = await (await get(path)).text();
  assert.equal(await (await get(path + "/")).text(), html);
  assert.equal((await get(path + ".html")).status, 404);
  assert.ok(html.includes(`rel="canonical" href="https://eyepatch.dev${path}"`), topic);
  assert.match(html, /<h1>[^<]+\?<\/h1>/);
  assert.match(html, /<meta name="description" content="[^"]+"/);
  assert.doesNotMatch(html, /href="[^"]*\.md"|<style[ >]| style="/);
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    if (href.startsWith("#")) assert.ok(html.includes(`id="${href.slice(1)}"`), href);
    if (href.startsWith("/")) assert.equal((await get(href)).status, 200, href);
  }
}
const removal = await (await get("/docs/uninstall")).text();
for (const [, command] of removal.matchAll(/<pre><code[^>]*>([^<]+)<\/code><\/pre>/g)) {
  assert.ok((await page("")).includes(command), command);
}
console.log("Help topics, links and shared removal instructions: ok");

// Simulate ASSETS returning 200 even when the browser requests a byte range.
const film = (range, headers = {}) => worker.fetch(new Request(new URL("/film.mp4", url), {
  headers: { Range: range, ...headers },
}), {
  ASSETS: { fetch: async () => new Response("0123456789", {
    headers: { "Content-Type": "video/mp4", "Content-Length": "10", ETag: '"current"' },
  }) },
});
for (const [range, bytes, contentRange] of [
  ["0-", "0123456789", "0-9"],
  ["0-1", "01", "0-1"],
  ["4-6", "456", "4-6"],
  ["7-", "789", "7-9"],
  ["7-99", "789", "7-9"],
  ["-2", "89", "8-9"],
]) {
  const response = await film(`bytes=${range}`);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
  assert.equal(response.headers.get("Content-Range"), `bytes ${contentRange}/10`);
  assert.equal(response.headers.get("Content-Length"), String(bytes.length));
  assert.equal(response.headers.get("Content-Type"), "video/mp4");
  assert.equal(await response.text(), bytes);
}
const beyond = await film("bytes=10-");
assert.equal(beyond.status, 416);
assert.equal(beyond.headers.get("Content-Range"), "bytes */10");
assert.equal((await film("bytes=2-", { "If-Range": '"old"' })).status, 200);
console.log("Film seeking: ok");
