// Checks the built docs: every page has a title and description, and every
// link to another docs page points at a page that exists.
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
const pages = all.filter((f) => f.endsWith(".html") && !f.endsWith("404.html"));
const urls = new Set(all.map((f) => "/" + f.slice(root.length).replace(/index\.html$/, "")));
assert.ok(pages.length > 20, `expected the docs pages, found ${pages.length}`);

const broken = [];
for (const page of pages) {
  const html = await readFile(page, "utf8");
  const where = page.slice(root.length);
  assert.ok(/<h1 id="_top"[^>]*>[^<]+<\/h1>/.test(html), `${where}: no title`);
  assert.ok(/<meta name="description" content="[^"]+"/.test(html), `${where}: no description`);
  for (const [, href] of html.matchAll(/href="(\/docs\/[^"#?]*)/g)) {
    if (!urls.has(href) && !urls.has(href + "/")) broken.push(`${where} → ${href}`);
  }
}
assert.deepEqual(broken, [], "links to missing docs pages");

const headers = await readFile(join(root, "_headers"), "utf8");
assert.match(headers, /^\/docs\/\*$/m, "dist/_headers is missing the /docs/* rules");

console.log(`ok: ${pages.length} pages`);
