// What counts as a site, and what a mod may do on the ones it's allowed
// (extension/sites.js). test-site-access.mjs tests the asking, in Chromium.
//   npm run test:sites
import assert from "node:assert/strict";
import { modApplies } from "../extension/match.js";
import { covers, isOn, restrict, siteNames, siteOf, sitesConnected, sitesRunOn, sitesTrusted, stylesLoad } from "../extension/sites.js";

for (const [url, site] of [
  ["https://old.reddit.com/r/x", "reddit.com"],
  ["https://www.reddit.com:8443/", "reddit.com"],
  ["https://news.bbc.co.uk/", "bbc.co.uk"],
  ["https://someone.github.io/x", "someone.github.io"],
  ["https://deep.someone.github.io/x", "someone.github.io"],
  ["https://shop.myshopify.com/", "shop.myshopify.com"],
  ["https://a.b.ck/", "a.b.ck"], // *.ck
  ["https://www.ck/", "www.ck"], // !www.ck
  ["http://localhost:3000/", "localhost"],
  ["http://127.0.0.1:8123/", "localhost"],
  ["http://[::1]:80/", "localhost"],
  ["http://192.168.1.5/", "192.168.1.5"],
  ["https://mobile.twitter.com/x", "x.com"],
  ["https://www.google.co.uk/search", "google.com"],
  ["https://google.evil.com/", "evil.com"],
  ["https://google.xyz/", "google.xyz"],
  ["http://intranet/", "intranet"],
  ["blob:https://mail.google.com/uuid", "google.com"],
  ["file:///home/me/x.html", "file:"],
  ["chrome://newtab/", null],
  ["about:blank", null],
])
  assert.equal(siteOf(url), site, url);

const js = (matches, more = {}) => ({ id: "m", matches, excludeMatches: [], ...more });
const rules = (any) => js(["*://*/*"], { filter: { any, none: [] } });
const re = (source) => ({ type: "regex", source });
for (const [mod, sites] of [
  [js(["https://*.reddit.com/*", "*://old.reddit.com/r/*"]), ["reddit.com"]],
  [js(["https://a.com/*", "https://b.co.uk/*"]), ["a.com", "b.co.uk"]],
  [js(["*://*/*"]), ["*"]],
  [js(["<all_urls>"]), ["*"]],
  [js(["*://*.github.io/*"]), ["*.github.io"]],
  [js(["*://*.com/*"]), ["*.com"]],
  [js(["http://localhost/*"]), ["localhost"]],
  [js(["file:///*"]), ["file:"]],
  [rules([{ type: "domain", value: "intranet" }]), ["intranet"]],
  [rules([{ type: "domain", value: "www.a.com" }, { type: "prefix", value: "https://a.com/x" }]), ["a.com"]],
  [rules([{ type: "prefix", value: "https://a.co" }]), ["*"]], // also a.com
  [rules([{ type: "all" }]), ["*"]],
  [rules([re("^https?:\\/\\/(www\\.)?reddit\\.com\\/r\\/")]), ["reddit.com"]],
  [rules([re("https://a\\.com/.*|https://b\\.org/.*")]), ["a.com", "b.org"]],
  [rules([re("http://localhost:3000/.*")]), ["localhost"]],
  [rules([re("https://(a|b)/x")]), ["a", "b"]],
  [rules([re("^https?://([a-z0-9-]+\\.)*wikipedia\\.org/wiki/(?!Special:).*")]), ["wikipedia.org"]],
  [rules([re("^https?:\\/\\/(?:.+\\.)?github\\.com\\/[^/]+\\/pull\\/\\d+")]), ["github.com"]],
  [rules([re("youtube.com/(watch|shorts)")]), ["youtube.com"]],
  [rules([re("^https?://www\\.google\\.(com|co\\.uk|de)(:\\d+)?/search")]), ["google.com"]],
  [rules([re("^file:///.*\\.html$")]), ["file:"]],
  // More than the hosts it names: those too, or every site if they can't be told.
  [rules([re("example\\.com|.*\\.shop")]), ["example.com", "*.shop"]],
  [rules([re("^https?://.*\\.com/")]), ["*.com"]],
  [rules([re("^https://a\\.com/|^https://[^/]*shop[^/]*/")]), ["*"]],
  [rules([re("^https://a\\.com/|/wp-admin/")]), ["*"]],
  [rules([re("^https://reddit\\.co[a-z]*/")]), ["*"]],
  [rules([re("^https://(www|m)[.]a\\.com[:/]")]), ["a.com"]],
  [rules([re("^https://a\\.[a-c]om/")]), ["*"]],
  [rules([re("^https://a\\.com[.]evil\\.org/")]), ["evil.org"]],
  [rules([re("^https://(a\\.com|\\x62\\.org)/")]), ["*"]],
  [rules([re("^https://a\\.com/(" + "(a|b)".repeat(12) + ")")]), ["*"]],
  [rules([re("(")]), ["*"]],
  [rules([re("(".repeat(5000) + "a" + ")".repeat(5000))]), ["*"]],
])
  assert.deepEqual(sitesRunOn(mod), sites, JSON.stringify(mod));

const xhr = { grants: ["xmlhttpRequest"] };
assert.deepEqual(sitesConnected(js([], { ...xhr, connects: ["self", "api.a.com", "a.com", "localhost"] })), ["a.com", "localhost"]);
assert.deepEqual(sitesConnected(js([], { grants: [], connects: ["a.com"] })), [], "@connect without a grant that uses it");
assert.deepEqual(sitesTrusted(rules([re("https://a\\.com/")])), ["*"], "a trusted regex isn't narrowed to what it names");

assert.deepEqual(sitesConnected(js([], { ...xhr, connects: ["com", "*.co.uk", "*", "www.a.com"] })), ["*"]);
assert.deepEqual(sitesConnected(js([], { ...xhr, connects: ["com", "*.co.uk", "www.a.com", "127.0.0.1"] })), ["*.com", "*.co.uk", "a.com", "localhost"]);
assert.deepEqual(restrict(js([], { ...xhr, connects: ["com"] }), { run: [], connect: ["a.com"] }).connects, []);
// Under a broad suffix: also what's under a longer one, and a service's other domains.
assert(covers(["*.uk"], "a.co.uk") && covers(["*.uk"], "*.co.uk") && covers(["*.io"], "me.github.io") && !covers(["*.co.uk"], "a.uk") && !covers(["*.uk"], "uk.com"));
assert(isOn(["*.uk"], "https://www.google.co.uk/") && isOn(["google.com"], "https://www.google.co.uk/") && !isOn(["*.uk"], "https://www.google.com/") && !isOn(["*.uk"], "about:blank"));
assert(covers(["*.github.io"], "me.github.io") && !covers(["me.github.io"], "you.github.io") && !covers(["me.github.io"], "*.github.io") && !covers(["com"], "a.com"));

const both = (sites) => ({ run: sites, connect: sites });
// Every site asked for, two allowed.
let mod = restrict(js(["*://*/news/*"], { ...xhr, connects: ["*"] }), both(["a.com", "localhost"]));
assert.deepEqual(mod.matches, ["*://*.a.com/news/*", "*://localhost/news/*", "*://127.0.0.1/news/*", "*://[::1]/news/*"]);
assert.deepEqual(mod.connects, ["a.com", "localhost", "127.0.0.1", "[::1]"]);
// (All of a site's domains, whichever the chat was on.)
assert.deepEqual(restrict(js(["https://*/*"]), both(["x.com"])).matches, ["https://*.x.com/*", "https://*.twitter.com/*"]);
assert.deepEqual(mod.held, { run: ["*"], connect: ["*"] });
assert(!modApplies(mod, "https://b.com/news/1"));
// One of two.
mod = restrict(js(["https://a.com/*", "https://b.com/*"]), both(["a.com"]));
assert.deepEqual([mod.matches, mod.held], [["https://a.com/*"], { run: ["b.com"], connect: [] }]);
// All of them: nothing held, no other pattern touched.
mod = restrict(js(["https://a.com/x*"], { ...xhr, connects: ["api.a.com"] }), both(["a.com"]));
assert.deepEqual([mod.matches, mod.connects, mod.held], [["https://a.com/x*"], ["api.a.com"], undefined]);
// A regex that matches a named host in odd places stays on the allowed site.
mod = restrict(rules([re("a\\.com")]), both(["a.com"]));
assert(modApplies(mod, "https://a.com/") && !modApplies(mod, "https://evil.org/a.com"));
// Allowed all it asks for, it runs everywhere it matches.
const mixed = rules([re("example\\.com|.*\\.shop")]);
mod = restrict(mixed, { run: sitesRunOn(mixed), connect: [] });
assert(modApplies(mod, "https://example.com/") && modApplies(mod, "https://a.shop/") && !modApplies(mod, "https://b.com/") && !mod.held);
mod = restrict(rules([re("a\\.com")]), both(["a.com"]));
assert.deepEqual(mod.matches, ["*://*.a.com/*"]);
// None: it runs nowhere.
assert.deepEqual(restrict(js(["https://a.com/*"]), both([])).matches, []);
const all = js(["*://*/*"]);
assert.deepEqual(restrict(all, both(["*"])), all);
// Running everywhere doesn't mean fetching from everywhere.
mod = restrict(js(["*://*/*"], { ...xhr, connects: ["*"] }), { run: ["*"], connect: ["a.com"] });
assert.deepEqual([mod.matches, mod.connects, mod.held], [["*://*/*"], ["a.com"], { run: [], connect: ["*"] }]);

const loads = (css) => stylesLoad({ sections: [{ css: "h1 { color: red }" }, { css }] });
for (const css of [
  '@font-face { font-family: "Palatino"; src: local("Iowan Old Style"), local("IowanOldStyle-Roman") }',
  "a { background: url(data:image/png;base64,AA==); mask: url( 'data:image/svg+xml,x' ); filter: url(#blur) }",
  "@namespace url(http://www.w3.org/1999/xhtml); a::after { content: \"\\201C curl(\" }",
])
  assert(!loads(css), css);
for (const css of [
  "a { background: url(https://b.com/x) }",
  "a { background: URL( '//b.com/x' ) }",
  "a { background: \\75 rl(https://b.com/x) }",
  "a { background: u\\72l(https://b.com/x) }",
  "@\\69mport 'https://b.com/x';",
  '@import "https://b.com/x";',
  'a { background: -webkit-image-set("https://b.com/x" 1x) }',
  'a { content: "/*"; background: url(https://b.com/x); content: "*/" }',
  "a { background: url(data:,) , url(https://b.com/x) }",
  "@namespace url(http://www.w3.org/x); a { background: url(https://b.com/x) }",
  '@font-face { font-family: a; src: url("https://b.com/x") }',
])
  assert(loads(css), css);

assert.equal(siteNames(["a.com"]), "a.com");
assert.equal(siteNames(["a.com", "b.com", "c.com"]), "a.com, b.com and c.com");
assert.equal(siteNames(["a.com", "b.com", "c.com", "d.com"]), "a.com, b.com and 2 more sites");
assert.equal(siteNames(["a.com", "*"]), "every site");
assert.equal(siteNames(["*.com"]), "every .com site");
console.log("sites: ok");
