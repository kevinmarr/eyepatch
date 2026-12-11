// The feedback form's server side, with Turnstile, email and the rate limiter faked.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker, { submit, subjectLine, uninstallPage } from "./src/index.js";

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

// The uninstall page: the Windows line only on Windows.
const assets = { fetch: async (req) => new Response(await readFile(new URL(`./public${new URL(req.url).pathname}`, import.meta.url))) };
const page = async (query) => {
  const u = new URL(`https://eyepatch.dev/uninstall-agent-bridge${query}`);
  const res = await uninstallPage(new Request(u), { ASSETS: assets }, u);
  assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
  return res.text();
};
const win = await page("?os=win");
assert.match(win, /Installed apps/);
assert.doesNotMatch(win, /<!--\/?windows-->/);
for (const q of ["?os=mac", "?os=linux", ""]) {
  const html = await page(q);
  assert.doesNotMatch(html, /Installed apps|windows-->/);
  assert.match(html, /Delete all mods/);
  // Links open in new tabs, and Settings through the address Eyepatch redirects.
  for (const [, attrs] of html.matchAll(/<a ([^>]*href="(?:https|\/)[^"]*"[^>]*)>/g)) assert.match(attrs, /target="_blank" rel="noopener"/, attrs);
  assert.doesNotMatch(html, /chrome-extension:/);
  assert.match(html, /href="\/uninstall-agent-bridge\/settings"/);
}

// Its Settings link, reached only without Eyepatch (which redirects it).
const settings = await worker.fetch(new Request("https://eyepatch.dev/uninstall-agent-bridge/settings"), { ASSETS: assets });
assert.equal(settings.status, 200);
assert.match(await settings.text(), /Eyepatch isn’t installed/);

console.log("uninstall page: ok");
