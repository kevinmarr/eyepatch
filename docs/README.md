# eyepatch.dev/docs

The docs are a [Starlight](https://starlight.astro.build) site, styled like
eyepatch.dev.

## Writing a page

Pages are Markdown files in `src/content/docs/`. The sidebar order is set in
`astro.config.mjs`, so add new pages there too.

- **One question per page**, titled the way someone would ask it.
- **`description`** (optional) appears under the title, in search results
  and in link previews.
- **`sidebar.label`** sets a shorter name for the sidebar when the title is
  long.
- Prefer plain Markdown to components (`.mdx`), so a page reads well as
  plain text too. Asides (`:::note`, `:::caution`) are fine.
- **The mods reference is generated.** `scripts/mods-reference.mjs` copies
  sections of `agent-bridge/src/agent-guide.md` (the agent's instructions)
  into `mods/reference.md` before every build, so they can't drift apart. Edit
  `src/templates/mods-reference.md` for the page's own text and which sections
  it includes.
- `/docs/` has no page of its own: it redirects to the first article
  (`_redirects`, and `redirects` in `astro.config.mjs` for the dev server).
- HTML comments (`<!-- -->`) are notes for writers. The build strips them,
  so they never reach the site. Each stub starts with one listing what the
  page could cover.

## Run it locally

```sh
cd docs
npm ci
npm run dev        # http://localhost:4321/docs/, reloads as you edit
npm run preview    # the built site through Wrangler, as Cloudflare serves it
```

`npm test` builds the site and checks that every page has a title, that no
writer notes reach the HTML, that links between pages resolve, and that the
mods reference picked up the agent guide.

## Deploy

The docs are their own Worker, `eyepatch-docs`, with static files only. Its
route, `eyepatch.dev/docs*`, is more specific than the homepage Worker's
`eyepatch.dev/*`, so Cloudflare sends `/docs` here and everything else to
`site/`. Astro builds into `dist/docs` so that files sit at their URLs, and
`_headers` and `_redirects` (copied to `dist/`) set the security headers
and the redirect from `/docs/`.

To set up deploys, create a Worker from this repository in Cloudflare Workers
Builds:

| Setting | Value |
| --- | --- |
| Git repository | `kevinmarr/eyepatch`, branch `main` |
| Root directory | `docs` |
| Build command | `npm test` (a failing test stops the deploy) |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | `docs/*`, `agent-bridge/src/agent-guide.md` |
| Preview builds | off |

GitHub Actions runs the same tests on pull requests (`.github/workflows/docs.yml`).
