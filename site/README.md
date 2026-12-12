# eyepatch.dev

The Cloudflare Worker behind two pages on eyepatch.dev. Only `/feedback*` and
`/uninstalled*` are routed here; nothing else on the domain changes.

- `/feedback`, where the extension's "Send feedback" menu item goes. It
  serves a one-field form and emails each message to us.
- `/uninstalled`, which Chrome opens whenever Eyepatch is removed: asks why,
  with a few choices and "Other" (its emails' subject starts "Uninstall
  feedback"), then says how to uninstall Eyepatch Agent Bridge too. The link's `?os=` (`mac`, `win` or
  `linux`) keeps only that system's steps; without one, all three show. It
  borrows the feedback page's styles, script, fonts and icon.

- `src/index.js`: serves the page, checks Turnstile, rate-limits (5 messages
  per IP per minute) and sends the email with the Email Routing binding.
- `public/`: the pages, their scripts and styles, and the Geist font.

Each email has the message, the Eyepatch version (`?v=` on either page's
link), the browser's user agent, and a Reply-To when the sender gave an
email address.

## Run it locally

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev   # http://localhost:8787/feedback
npm test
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
| Build command | `npm test` (a failing test stops the deploy) |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | include `site/*` |
| Preview builds | off |

A redirect rule on the `eyepatch.dev` zone (**Rules** > **Redirect Rules**)
sends every other path to the GitHub repository. Redirect rules run before
Workers, so it has to skip `/feedback` and `/uninstalled`: a path routed
here that it doesn't skip goes to GitHub, and one it skips that isn't routed
here times out.

The Worker's runtime secrets live under **Settings** > **Variables & Secrets**
(not the build variables), and deploys leave them alone:

- `TURNSTILE_SECRET`: the secret key of the "eyepatch.dev feedback" Turnstile
  widget. Its public site key is `TURNSTILE_SITE_KEY` in `wrangler.jsonc`.
- `FEEDBACK_TO`: where messages go, an address verified in the zone's Email
  Routing. It's a secret so the inbox isn't in this public repository.

If the form says it couldn't send, `FEEDBACK_TO` is usually missing or not
verified. `npx wrangler tail eyepatch-site` shows the error.
