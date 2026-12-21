# eyepatch.dev

The Cloudflare Worker behind three paths on eyepatch.dev. Only `/docs*`,
`/feedback*`, and `/uninstalled*` are routed here; the homepage and other
routes on the domain stay untouched.

- `/docs`, the Starlight documentation site built into `dist/docs/`.
  Source lives under `docs-src/` and static assets under `docs-public/`.
- `/feedback`, where the extension's "Send feedback" menu item goes. It
  serves a one-field form and emails each message to us.
- `/uninstalled`, which Chrome opens whenever Eyepatch is removed: asks why,
  then says how to uninstall Eyepatch Agent Bridge too. The link's `?os=`
  (`mac`, `win` or `linux`) keeps only that system's steps; without one, all
  three show. It borrows the feedback page's styles, script, fonts and icon.

- `src/index.js`: serves `/docs/*` (with redirect from `/docs`, 404 fallback,
  and a CSP allowing Pagefind WASM), checks Turnstile on `/feedback`,
  rate-limits (5 messages per IP per minute), and sends feedback emails with
  the Email Routing binding.
- `public/`: `/feedback` and `/uninstalled` pages, scripts, styles, Geist
  fonts, and icon.
- `docs-src/` + `docs-public/`: Starlight docs content, components, styles, and
  self-hosted assets.
- `scripts/build.mjs`: builds Starlight into `dist/docs/` and copies
  `public/` into `dist/`.

Each feedback email has the message, the Eyepatch version (`?v=` on either
page's link), the browser's user agent, and a Reply-To when the sender gave an
email address.

## Run it locally

```sh
npm install
cp .dev.vars.example .dev.vars
npm run build
npm run dev       # http://localhost:8787/docs/  and  /feedback
npm test
```

For fast docs iteration with hot reload:

```sh
npm run dev:docs  # http://localhost:4321/docs/
```

`.dev.vars` uses Turnstile's always-pass test keys. Locally, emails aren't
sent: Wrangler logs them and writes their text under `.wrangler/tmp/email/`.

## Deploy

Workers Builds deploys this Worker when a commit to `main` changes
`site/`. Its settings, in the Cloudflare dashboard under the
`eyepatch-site` Worker's **Settings** > **Build**:

| Setting | Value |
| --- | --- |
| Git repository | `kevinmarr/eyepatch`, branch `main` |
| Root directory | `site` |
| Build command | `npm run build && npm test` (a failing build or test stops the deploy) |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | include `site/*` |
| Preview builds | off |

If the `eyepatch.dev` zone has a Redirect Rule, ensure it skips `/docs`,
`/feedback`, and `/uninstalled` so requests reach this Worker.

The Worker's runtime secrets live under **Settings** > **Variables & Secrets**
(not the build variables), and deploys leave them alone:

- `TURNSTILE_SECRET`: the secret key of the "eyepatch.dev feedback" Turnstile
  widget. Its public site key is `TURNSTILE_SITE_KEY` in `wrangler.jsonc`.
- `FEEDBACK_TO`: where messages go, an address verified in the zone's Email
  Routing. It's a secret so the inbox isn't in this public repository.

If the form says it couldn't send, `FEEDBACK_TO` is usually missing or not
verified. `npx wrangler tail eyepatch-site` shows the error.
