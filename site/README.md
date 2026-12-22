# eyepatch.dev

Astro builds static HTML and assets in `dist/`. The Cloudflare Worker in
`src/index.js` serves them, sets security headers and handles the forms.

- `/` has the launch film, three interactive examples, FAQ and credits.
  The Chrome Web Store link carries the campaign `homepage` from
  `eyepatch.dev` for store-side attribution. The site loads no analytics script.
- `/docs` lists the help articles. Each `/docs/<topic>` renders the same Markdown
  that Eyepatch Agent Bridge embeds for the `eyepatch_help` tool.
- `/privacy` renders [the extension privacy policy](../PRIVACY.md).
- `/feedback` is the extension's "Send feedback" form.
- `/uninstalled` asks why someone removed the extension, then shows how to
  uninstall Eyepatch Agent Bridge. The Worker uses `?os=mac`, `win` or `linux`
  to keep only the relevant steps. It shows all three for other requests.

Both forms post to `/feedback`. The Worker verifies Turnstile, limits messages
to five per IP per minute, and uses Email Routing to send the message,
extension version (`?v=`), user agent and optional Reply-To address.

## Help articles

Edit [the shared Markdown files](../agent-bridge/knowledge/) and rebuild.
Use the filename without `.md` as the permanent URL slug and MCP topic.
Include a question as `title` and a short `description` in the front matter.
For new articles, add the topic to a group in [src/help.js](src/help.js).
Link to another article with a relative path like `./backup-and-sync.md`.
The build rewrites it to a public route. Headings become links to sections.

The Windows, macOS and Linux level-three headings in
[uninstall.md](../agent-bridge/knowledge/uninstall.md) also supply the steps
on `/uninstalled`. Keep each system's instructions under its own heading.

## Run it locally

Use Node 24 and Git LFS. From the repository root, run

```sh
cd site
npm ci
cp -n .dev.vars.example .dev.vars
npm run dev
```

Open [localhost:8787](http://localhost:8787/). Wrangler serves the built site.
After editing Astro files, run `npm run build` in another terminal and refresh.
The sample Turnstile keys always pass. Wrangler writes local emails under
`.wrangler/tmp/email/`.

`npm test` builds and checks the pages, routes, and form handling. For the
interactive checks, install the repo root's dependencies with `npm ci` there,
start the local Worker, and run `npm run test:browser` in `site/`. The test uses
installed Chrome for H.264 playback and stubs Turnstile and clipboard writes.

## Film

The local [1080p30 copy](../store-assets/video/Eyepatch-Preview-1080p30.mp4)
fits the Workers static asset limit. If the checkout contains a Git LFS pointer,
the build pulls just this file. To serve the film from Cloudflare Stream, upload the
[web export](../store-assets/video/Eyepatch-Web-1080p60.mp4), enable
[MP4 downloads](https://developers.cloudflare.com/stream/viewing-videos/download-videos/)
and set `PUBLIC_FILM_URL` to the ready HTTPS MP4 URL on the customer
`cloudflarestream.com` subdomain. Use a build variable in Workers Builds or
`site/.env` locally. This keeps the native player and skips copying the local
film. If Git LFS cannot fetch the file and no Stream URL is set, the build fails before deployment.

## Deploy

Cloudflare Workers Builds deploys `eyepatch-site` when changes to the site
land on `main`. GitHub Actions runs the site tests separately. The build
settings live under **Settings** > **Build** in Cloudflare.

| Setting | Value |
| --- | --- |
| Git repository | `kevinmarr/eyepatch`, branch `main` |
| Root directory | `site` |
| Build command | `npm test` (a failing test stops the deploy) |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | include `site/*`, `agent-bridge/knowledge/*`, `PRIVACY.md` and the preview MP4 |
| Preview builds | off |

For the first launch, confirm the Worker deployed with the
`eyepatch.dev/*` route, then disable the old
GitHub redirect under **Rules** > **Redirect Rules**. That rule takes priority
over the Worker. Check the homepage, media, privacy and both form pages after
the switch. To revert the homepage, restore the old redirect with its
`/feedback` and `/uninstalled` exceptions.

The Worker's runtime secrets live under **Settings** > **Variables & Secrets**
(not the build variables), and deploys leave them alone:

- `TURNSTILE_SECRET`: the secret key of the "eyepatch.dev feedback" Turnstile
  widget. Its public site key is `TURNSTILE_SITE_KEY` in `wrangler.jsonc`.
- `FEEDBACK_TO`: where messages go, an address verified in the zone's Email
  Routing. It's a secret so the inbox isn't in this public repository.

If the form says it couldn't send, `FEEDBACK_TO` is usually missing or not
verified. `npx wrangler tail eyepatch-site` shows the error.
