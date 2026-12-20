# eyepatch.dev/docs

The docs are a [Starlight](https://starlight.astro.build) site, styled like
eyepatch.dev. They cover what the app doesn't explain itself: picking an AI,
keeping mods safe, privacy, and fixes. Setup and chatting are left to the
app.

## Writing a page

Pages are Markdown files in `src/content/docs/`. The sidebar order is set in
`astro.config.mjs`, so add new pages there too.

- **One question per page**, titled the way someone would ask it.
- **`description` is required.** It appears under the title, in search
  results and in link previews. Write it as a one-line answer.
- **`sidebar.label`** sets a shorter name for the sidebar when the title is
  long.
- Prefer plain Markdown to components (`.mdx`), so a page reads well as
  plain text too. Asides (`:::note`, `:::caution`) are fine.
- Each stub has an HTML comment listing what to cover. Delete it once the page
  is written.

## Run it locally

```sh
cd docs
npm ci
npm run dev        # http://localhost:4321/docs/, reloads as you edit
npm run preview    # the built site through Wrangler, as Cloudflare serves it
```

`npm test` builds the site and checks that every page has a title and
description, and that links between pages resolve.

## Deploy

The docs are their own Worker, `eyepatch-docs`, with static files only. Its
route, `eyepatch.dev/docs*`, is more specific than the homepage Worker's
`eyepatch.dev/*`, so Cloudflare sends `/docs` here and everything else to
`site/`. Astro builds into `dist/docs` so that files sit at their URLs, and
`_headers` (copied to `dist/`) sets the security headers.

To set up deploys, create a Worker from this repository in Cloudflare Workers
Builds:

| Setting | Value |
| --- | --- |
| Git repository | `kevinmarr/eyepatch`, branch `main` |
| Root directory | `docs` |
| Build command | `npm test` (a failing test stops the deploy) |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | `docs/*` |
| Preview builds | off |

GitHub Actions runs the same tests on pull requests (`.github/workflows/docs.yml`).
