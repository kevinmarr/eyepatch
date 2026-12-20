// Checks the built docs: every page has a title, no writer notes reach the
// HTML, every link to another docs page points at a page that exists, and the
// mods reference carries the agent guide's sections.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("./dist/", import.meta.url).pathname;

async function files(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await files(path)));
    else out.push(path);
  }
  return out;
}

const all = await files(root);
const html = await Promise.all(all.map((f) => (f.endsWith(".html") ? readFile(f, "utf8") : "")));
// Skip the 404 page and redirect pages (Astro writes those as meta refreshes).
const pages = all.filter((f, i) => f.endsWith(".html") && !f.endsWith("404.html") && !html[i].includes('http-equiv="refresh"'));
const urls = new Set(all.map((f) => "/" + f.slice(root.length).replace(/index\.html$/, "")));
assert.ok(pages.length > 15, `expected the docs pages, found ${pages.length}`);

const broken = [];
for (const page of pages) {
  const html = await readFile(page, "utf8");
  const where = page.slice(root.length);
  assert.ok(/<h1 id="_top"[^>]*>[^<]+<\/h1>/.test(html), `${where}: no title`);
  assert.ok(!html.includes("<!--"), `${where}: an HTML comment reached the page`);
  for (const [, href] of html.matchAll(/href="(\/docs\/[^"#?]*)/g)) {
    if (!urls.has(href) && !urls.has(href + "/")) broken.push(`${where} → ${href}`);
  }
}
assert.deepEqual(broken, [], "links to missing docs pages");

const reference = await readFile(join(root, "docs/mods/reference/index.html"), "utf8");
for (const heading of ["UserCSS", "Userscripts"]) {
  assert.match(reference, new RegExp(`<h2[^>]*>${heading}`), `the mods reference is missing the agent guide's ${heading} section`);
}

const redirects = await readFile(join(root, "_redirects"), "utf8");
assert.match(redirects, /^\/docs\/ \/docs\/\S+ 302$/m, "dist/_redirects doesn't send /docs/ to an article");
for (const [, target] of redirects.matchAll(/^\/docs\/ (\S+)/gm)) assert.ok(urls.has(target), `_redirects points at a missing page: ${target}`);

const headers = await readFile(join(root, "_headers"), "utf8");
assert.match(headers, /^\/docs\/\*$/m, "dist/_headers is missing the /docs/* rules");

console.log(`ok: ${pages.length} pages`);
