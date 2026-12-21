// The feedback form's server side, with Turnstile, email and the rate limiter faked.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
assert.equal(r.status, 200);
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
const assets = { fetch: async (req) => new Response(await readFile(new URL(`./public${new URL(req.url).pathname}`, import.meta.url))) };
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

// Docs routing, redirects, CSP, method guards, and 404 fallback.
const docsAssets = {
  fetch: async (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/feedback.html") return new Response(await readFile(new URL("./public/feedback.html", import.meta.url)));
    if (path === "/docs/") return new Response("<!doctype html><title>Docs</title>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (path === "/docs/404.html") return new Response("<!doctype html><title>Not found</title>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    return new Response("Not found", { status: 404 });
  },
};
const docsEnv = { ...env, ASSETS: docsAssets, TURNSTILE_SITE_KEY: "site-key" };

const redirectRes = await worker.fetch(new Request("https://eyepatch.dev/docs?q=mods"), docsEnv);
assert.equal(redirectRes.status, 301);
assert.equal(redirectRes.headers.get("Location"), "/docs/?q=mods");

const docsIndexRes = await worker.fetch(new Request("https://eyepatch.dev/docs/"), docsEnv);
assert.equal(docsIndexRes.status, 200);
assert.match(docsIndexRes.headers.get("Content-Security-Policy"), /'wasm-unsafe-eval'/);
assert.equal(docsIndexRes.headers.get("X-Content-Type-Options"), "nosniff");
assert.equal(docsIndexRes.headers.get("Referrer-Policy"), "no-referrer");

const docsNotFoundRes = await worker.fetch(new Request("https://eyepatch.dev/docs/does-not-exist"), docsEnv);
assert.equal(docsNotFoundRes.status, 404);
assert.match(await docsNotFoundRes.text(), /Not found/);
assert.match(docsNotFoundRes.headers.get("Content-Security-Policy"), /'wasm-unsafe-eval'/);

const docsPostRes = await worker.fetch(new Request("https://eyepatch.dev/docs/", { method: "POST" }), docsEnv);
assert.equal(docsPostRes.status, 405);

const feedbackGetRes = await worker.fetch(new Request("https://eyepatch.dev/feedback"), docsEnv);
assert.equal(feedbackGetRes.status, 200);
assert.doesNotMatch(feedbackGetRes.headers.get("Content-Security-Policy"), /'unsafe-inline'/);

console.log("docs routing: ok");
