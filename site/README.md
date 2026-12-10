# eyepatch.dev

The Cloudflare Worker behind `eyepatch.dev/feedback`, where the extension's
"Send feedback" menu item goes. It serves a one-field form and emails each
message to us. Only `/feedback*` is routed here; nothing else on the domain
changes.

- `src/index.js`: serves the page, checks Turnstile, rate-limits (5 messages
  per IP per minute) and sends the email with the Email Routing binding.
- `public/`: the page, its script and styles, and the Geist font.

Each email has the message, the Eyepatch version (`?v=` on the link), the
browser's user agent, and a Reply-To when the sender gave an email address.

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

1. In the Cloudflare dashboard, add a Turnstile widget for `eyepatch.dev`
   (Managed mode). Put its site key in `wrangler.jsonc` as
   `TURNSTILE_SITE_KEY`; it's public.
2. Set the secrets:
   ```sh
   npx wrangler secret put TURNSTILE_SECRET   # the widget's secret key
   npx wrangler secret put FEEDBACK_TO        # where messages go: an address verified in Email Routing
   ```
3. `npm run deploy`

`FEEDBACK_TO` is a secret so the inbox isn't in this public repository. It
must be a verified destination address in the zone's Email Routing, or the
send fails and the form says so.
