---
name: eyepatch-ui
description: Eyepatch's design system (side panel, settings page, toolbar badge, notifications). Use before creating or changing any UI in extension/: markup, CSS, icons, copy, or states.
---

# Eyepatch UI

Eyepatch is black and white, minimal and quiet. The look was settled in a
design review; this skill is how to keep new UI consistent with it.

## Files

- `extension/ui/eyepatch.css`: every token and component. Pages link it and
  add only page-specific layout. Never hard-code a color, size or radius that
  has a token.
- `extension/icons.js`: `icon(name, { size, stroke, label, cls })` for Lucide
  icons, `fillIcons()` for `<svg data-icon="…" data-size="…">` placeholders,
  and `mark({ size })` for the Eyepatch logo.
- `extension/icons/eyepatch.svg`, `eyepatch-small.svg` (heavier cut for 24 px
  and below, e.g. the toolbar).
- `extension/design.html`: a gallery of every component in light and dark.
  Serve `extension/` over HTTP (modules don't load from `file://`) and check
  your change there and in the real pages: `npm run screenshots -- --against
  main` captures Settings, the welcome page and the side panel in light and
  dark next to `main` (see the eyepatch-browser-testing skill).

## Rules

- **Color:** text on background, grays for hierarchy. The only color is
  `--danger` (red), for errors and destructive actions. The toolbar badge is
  the one exception (below). Components use the role tokens (`--bg`,
  `--surface`, `--line`, `--text-muted`…), never the `--gray-N` scale
  directly; see "Color tokens" below.
- **Lines and boxes are for composition, not decoration.** Space and type do
  most of the grouping; reach for a hairline (`--line`) or a box when space
  alone can't make the structure clear: between settings in a run
  (`.setting + .setting`), between groups in a menu, around floating things (message box, menus, dialogs) and flows
  opened under a row (`.inset-box`). Don't wrap every group in a card, rule
  off every section, or add a line where a gap already reads.
- **No accent stripe** on one edge of a box. **No eyebrows** (small uppercase
  labels above headings); the one exception is "Set up Eyepatch" over the
  welcome page's progress bar, which says where you are across steps.
- **New kinds of setting get new components.** When a setting doesn't fit
  an existing row (agent, mod), add a component to `eyepatch.css` and the
  gallery in `design.html` rather than bending one that's for something
  else; keep the shared rhythm: name, muted sub line, controls on the right.
- **No explainer copy.** Never narrate how the UI works. Messages are short
  and plain.
- **Icons over text buttons** for generic actions (new chat, more, copy,
  cancel, delete), always with `aria-label`. Text buttons for decisions
  ("Allow", "Authenticate", "Try again").
- **Light and dark** follow Chrome via `prefers-color-scheme`; the tokens
  switch automatically. Check both.
- **Focus rings** only for keyboard use (`body.pointer` after a pointer press).
- **Motion** is minimal and stops under `prefers-reduced-motion`.
- **Spinners** mean Eyepatch is busy ("Updating…", "Checking…"). Never show
  one while waiting for the user to do something (run a command, flip a
  setting): the page updates by itself when they do.
- The side panel works at 320 px wide. The Settings page doesn't need narrow
  widths: it's a desktop browser tab, never opened on a phone.

## Color tokens

One warm neutral scale per mode, `--gray-0` to `--gray-8`, defined in
`eyepatch.css`: every gray has the same hue (OKLCH 95°, the warm paper of the
store art) and low chroma, light and dark, so nothing reads as blue-gray next
to something warm. Pure white is only the light page. Each step plays the same part in light and dark, so the role
tokens are written once and dark mode only swaps the scale:

| Step | Role tokens | For |
|---|---|---|
| 0 | `--bg`, `--on-inverse`, `--on-danger` | the page |
| 1 | `--popover` | menus, dialogs |
| 2 | `--surface` | bubbles, code, pills, chips, alerts, hover on a row |
| 3 | `--surface` when raised | |
| 4 | `--line`, `--surface-hover` | hairlines; hover on a `--surface` thing, or a `--surface` thing on a hovered row |
| 5 | `--surface-hover` when raised | |
| 6 | `--text-faint` | icons, meta, placeholders: on `--bg` only |
| 7 | `--text-muted` | secondary text, quiet buttons |
| 8 | `--text`, `--inverse` | text; primary button, send, switch on |

- **Raised:** `.menu` and `.dialog` set `--bg` to `--popover` and take the odd
  steps for `--surface` and `--surface-hover`, so surfaces on them stay
  visible in dark mode. Light mode has no elevation (odd steps repeat the
  step below). Something new that floats on `--popover` joins that rule.
- **Hover on a surface** is `--surface-hover`, never `--line` or `--bg`. Code
  is `--surface` (there's no separate code color).
- **Contrast:** `--text-faint` is under 4.5:1 on `--surface`; text there is
  `--text-muted`.
- **Switch knob** (`--knob`): white in light mode, `--gray-8` in dark (nothing
  in dark mode is brighter than text). On, it's `--on-inverse`.
- `site/public/feedback/style.css` copies the colors it needs: keep it in
  step when the scale changes.

## Space

Every gap, padding and margin is a `--sp-N` token, named by its size:
2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 56, 80. Pick the nearest step
rather than add one. 14 is the inset of a gray block's content (alerts, code,
confirmations, the terminal). Two indents line text up with a row's text:
`--tool-indent` (tool rows) and `--row-indent` (Settings rows with a tile).
1px nudges and negative margins that cancel a padding stay literal.

## Type and size

Geist / Geist Mono, bundled as variable fonts in `extension/ui/fonts/`
(SIL OFL) and declared in `eyepatch.css`; never load fonts from the network. Conversation text is
15 px / 1.6; menus, buttons and settings 14.5 px; tool rows 13.5 px; meta
(pills, timestamps, model, a tool row's time) 13 px; code 12 px; empty-chat
heading 26; a number or letter in a small circle or tile `--fs-badge` (12).
Line heights are tokens, one per kind of text: `--lh-none` (1, one-line
controls), `--lh-title` (1.2), `--lh-heading` (1.3), `--lh-ui` (1.4: menus,
names), `--lh-text` (1.5: sub lines, notes, short paragraphs), `--lh-body`
(1.6: conversation), `--lh-code` (1.7).
Weights 400 / 500 / 600 only. Icons use stroke 1.75: 18 px for actions,
15 px in tool rows, 14 px inline.

The Settings page and its dialogs have four levels, each a token; use one of
them rather than a new size:

| Level | Token | Size | For |
|---|---|---|---|
| Title | `--fs-title` | 34 / 600 | "Settings" |
| Section | `--fs-section` | 22 / 600 | a section (`h2`), a dialog's title, a setup step's title |
| Group | `--fs-group` | 16 / 600 | an empty state's heading, the mod in the install dialog |
| Item | `--fs-item` | 15 / 500 | one thing: an agent, a mod, a setting, an option |

The welcome page's heading uses the title size and each setup step's the
section size, with its lead text, steps and "Let’s go" at `--fs-body` (15) and the
"Set up Eyepatch" label at `--fs-meta` in Geist Mono (`--mono`), sentence case.
The 32 px mark sits at the top center of every welcome screen
(`.welcome-top`), 40 px above the content. The content starts on the
same line on every screen, so moving from the intro to the steps shifts
nothing.

Under those: body, buttons and fields at `--fs-ui` (14.5), sub lines and
meta at `--fs-meta` (13), and values in mono (paths, `@var` values, commands)
at `--fs-meta` too.

## Side panel

- **Header** (`.panel-header`): agent switcher button (logo, name, chevron),
  then New chat (`square-pen`) and More (`ellipsis`) icon buttons. Nothing
  else: Stop lives in the message box.
- **User message:** `.bubble`, gray, right-aligned.
- **Agent reply:** Markdown in `.md` (h1–h3, lists, tables, quotes, code,
  rules). Code blocks are `.code-block` with a language label and a copy
  button; no syntax colors, only `.k` for emphasis.
- **Tool calls** (`.tools` > `.tool`): quiet 28 px rows: icon, label (file
  names in `<code>`), status at the right. The running row is full-color with
  a spinning `loader-circle` and its elapsed time; its live output may stream
  faintly below (`.tool-live`). While working, earlier rows fold into "N
  earlier steps". A finished run collapses to "Used 9 tools · 41s". Details
  open in place in `.tool-detail`; errors in `.tool-error`.
- **Thinking:** a collapsed row like a tool ("Thought for 8s"), and a step
  in the run of tool calls: when the reply starts, thoughts fold into
  "Used 9 tools" with them (or one "Thought for 40s" if there were no tools).
- **Turn status** (`.turn-status`), last line of the turn: while working, the
  current agent's logo breathing plus elapsed time ("0:14"); when done,
  "Worked for 1m 12s · 2:14 PM" (full date on hover).
- **Permission request** (`.request`): title with icon, the code or command in
  a `.code-block`, then the agent's choices: first is `.btn.primary`, the rest
  `.btn`. Once answered it collapses to one tool row ending "✓ Allowed".
- **Question** (`.request.ask`): the agent's `ask_user` tool, or a
  permission request whose options are answers rather than allow / deny.
  A card (hairline, `--shadow-box`), unlike other requests: it's a small
  form. No icon. One question at a time: the question (15 px, 500), its
  choices with hairlines between, then a "Something else" field for a typed
  answer. One answer: numbered choices (`.key`; number keys pick them while
  the card has focus) that move on as soon as one is picked, and a round
  arrow in the field for a typed answer. Several: checkboxes (`.box`) and a
  footer with "2 selected" and the arrow. Several questions add a head:
  back chevron, "1 of 3", ×. Otherwise × sits by the question. × is Skip.
  The arrow is `arrow-right` before the last question, `arrow-up` on it,
  and always enabled: moving on with nothing picked skips that question.
  Once answered, a tool row per question (`circle-check`) with the answer
  at the right. The `ask_user` tool call itself never shows as a row.
- **Screenshots of a background tab:** no card. The screenshot row waits; a
  notification and the "!" badge bring the user back; then a faint line under
  the row says "Waited 12s for you to come back to this tab".
- **Notes** (`.note`): "Stopped.", "Codex couldn't continue this chat. Your
  next message starts a new conversation with Codex."
- **Asking for a review** (`.rate-prompt`): Eyepatch's own voice, so not a
  `.request` (that look means the agent is waiting on you). A gray block
  tucked under "Worked for…": star, "Enjoying Eyepatch? Leave a review" (the
  link opens the Chrome Web Store) and an × for "Not now". Only after a turn
  that went well; when, in `extension/rating.js`.
- **Errors** (`.turn-error`): red text plus an action when there is one.
- **Alerts** (`.alerts` > `.alert`) above the thread: gray block, red icon,
  text, action below. Actions that leave the panel are `.btn.outline` with
  `square-arrow-out-up-right`.
- **Message box** (`.composer`): textarea (Enter sends, Shift+Enter newline),
  then a bar: page pill (`.pill`, globe icon, about 24 characters then "…",
  page title on hover), spacer, model picker (`.model-btn`), and `.send`.
  While the agent works, Send becomes Stop (`.send` with `.stop-square`);
  once there's a draft, Send comes back beside a gray Stop (`.send.quiet`)
  and queues the message. Queued messages wait at the end of the thread,
  above the working line, as italic muted bubbles (`.user-message.queued`)
  with a quiet "Send now" (`.send-now`) that interrupts the agent. They go
  one per turn; Stop puts them back in the box.
- **Empty chat** (`.empty`): the mark (48 px) and "What do you want to
  modify?" centered above the message box. No idea chips: they distract.
- **More menu** (`.menu`): Settings first, then "Mods on this page" (with
  `.switch`es, an off mod greyed, and each mod's own menu commands as indented
  muted `.menu-item.command` rows under it) and "Recent chats" (title and time), ending
  with "All chats". Groups have a `.menu-label` and a hairline between them.
  Menus can be nearly as tall as the panel.
- **Agent switcher:** agents with logo tiles (`.tile.sm`) and a check on the
  current one; last item "Add more agents" opens Settings.
- **Model and effort:** one button ("Sonnet 5.5 High", effort in faint text)
  and one menu: the models (a filter field when there are more than ~10),
  then a hairline and an "Effort · High ›" row that swaps the menu to the
  effort levels in place, with a back row. No side submenus: the panel is too
  narrow.
- **Mode:** its own button left of the model, always with the `settings-2`
  icon so a mode called "Auto" doesn't read as a model. Its menu has a "Mode"
  label and each mode's own name and description. Use the agent's mode names
  as they are.
- **Tight message box:** things give way in this order: the page pill's text,
  the page pill, the effort label, then the mode's name (icon only).
- **All chats:** replaces the panel with a back arrow, "All chats" and a
  search field, grouped by site (current site first).
- **No agent:** the mark, "Install an agent to start", and an "Open Settings"
  button; the message box stays but is disabled.

## Settings page

- `.page` column (720 px) with the mark beside the "Settings" title (title
  case). Sections `.section` > `h2`, in order: Agents, Mods. Keep
  the depth at section > group > item; a setting that would need a heading
  of its own inside a section belongs in a new section instead.
- **Settings** (`.setting`): name (15 px, 500, like a row's name; never
  styled as a heading) with its current value as a muted sub line, and what changes it
  on the right (`.btn`, a switch, a dropdown). A value that's a path is mono
  (`.path`). Hairlines between settings in a run.
- **Mods folder:** no setting of its own. A `folder` icon button at the
  right of the Mods heading (`.section-head`) opens a menu: the folder's
  path as its mono label, "Open folder", "Change folder…" (the system's
  folder dialog, which Eyepatch Agent Bridge shows; the mods move into the
  folder chosen, without asking) and, for a chosen folder, "Use default
  folder". A missing folder replaces the list with a `.setting` "Mods
  folder not found" and its path, a quiet "Use default" for a chosen
  folder, and a primary "Change…". Shows once Eyepatch Agent Bridge runs.
  Every browser and profile on the computer shares the mods folder.
- **Setup:** first-run setup lives on the welcome page (`welcome.html`).
  Its first screen is "Let’s set up Eyepatch", "Setup takes about 2 minutes.",
  one card per step in a row (like the progress bar that follows: names
  only, their explanations wait for the step itself) and "Let’s go".
  Cards are hairline outlines on the page background, not gray fills, so
  they don't read as buttons. The last, "Make your first mod", has
  sparkles instead of a number and a scatter of outlined sparkles in
  `--line` gray, clear of its icon and name; no stronger border (it reads
  as selected).
  Short enough that the button stays above the fold. No demo: whoever sees
  it has already installed Eyepatch.
  Until it's finished once (`onboarded` in storage), Settings shows only
  "Finish setting up Eyepatch" and a "Continue setup" button back to it.
  After that, anything that breaks (Eyepatch Agent Bridge missing, outdated
  or unreachable; user scripts off) is an `.alert` under the title with its
  fix; when nothing is broken, nothing.
- **Agents:** every agent Agent Bridge supports, always listed in its
  order (no "Add an agent", no dialog to pick one: the list is short and
  fixed, and rows don't move when one is installed). Each is a
  `.row.agent`: tile (the AI's logo, from `ui/logos/` where the registry
  icon is the harness's), name, a sub line, and its controls on the right.
  The sub line says the one thing you need for each state:
  - Installed: a filled `.tile`; what you're signed in to, as the agent
    reports it ("Claude Max · person@example.com"), or just "Authenticated"
    for an agent that doesn't say (Gemini, Grok); a "✓ Installed" `.pill` when there's
    nothing to do (no Authenticate or Try again); and a ⋮ menu
    (`ellipsis-vertical`) labeled with the CLI and its own version ("Claude
    Code v2.1.347", "Grok Build v1.0.117": named, so it isn't mistaken for
    Eyepatch's version; Agent Bridge reads it from inside the install, since
    Claude Code and Codex come in ACP adapters versioned on their own), then "Reauthenticate" and "Uninstall" (red). Never a trash icon for agents. Not authenticated: a
    red "Not authenticated" line and a `.btn.primary` "Authenticate".
  - Not installed: an outlined tile (`.tile.outline`, an empty slot), "via
    Antigravity · Works with free tier" (for an agent whose sign-in works
    with the AI's free plan) as the sub line, and a `.btn.outline`
    "Install", quiet so these rows don't nag. Not greyed out: grey means
    can't.
  - Installing happens in the row, naming the CLI rather than the AI
    ("Installing Antigravity", never "Installing Gemini", which sounds like
    downloading the model): "Downloading Grok Build (84 MB of 176 MB)…"
    and a `.progress` bar under it, then "Checking authentication…", then
    the Authenticate dialog if the agent isn't authenticated. A failed install: a red "Couldn’t install: …" and "Try again".
  - Greyed out only when it can't run here (Agent Bridge's reason as the
    sub line, e.g. not built for this computer), with no Install.
  - Custom agents (from `agents.json`) follow the supported ones: the
    command in mono as the sub line, "Checking…", or a red "Couldn’t start:
    …"; ⋮ has Reauthenticate (if it reports a way), "Edit in agents.json"
    and Remove (with a confirm). Then a quiet "Add a custom agent"
    row (plus tile, an ⓘ with the tip) that opens a two-step dialog: copy
    the prompt, then the agent it found with Back and Finish.
- **Welcome page agent list** ("Choose your agent"), a one-time choice, so
  in Agent Bridge's fixed order: one line per agent (`.agent-choice`): logo,
  name, a small `.pill.free` ("Works with free tier") until it's installed,
  and at the right edge "via
  Antigravity" in faint meta text, or a "✓ Installed" `.pill`; "Install"
  takes its place on hover or keyboard focus. Installing and authenticating
  are screens in place of the list, each with a quiet "Back" to it (never a
  back arrow); an install carries on.
- **Authentication** is Settings' one agent `<dialog class="dialog">`,
  "Authenticate <agent>" (title text only, no logo), opened after an install
  and by Authenticate, Reauthenticate and the side panel's link. Each
  agent has one way to sign in (its own, in the browser), started at once:
  "Finish authenticating in your browser" (static, no spinner). An agent
  that signs out first says "Signing out of <agent>…". A
  login command's output stays hidden; a `.field` to paste a code appears
  only once the command asks for one. Failure: red reason (with the
  command's last lines) and "Try again". Closing cancels it; the dialog
  closes by itself once the agent is authenticated.
- **Mods:** grouped by site (`.site-group`): the site in a quiet 148 px
  gutter (`.site-label`: the site's favicon from Chrome's own cache,
  `/_favicon/`, or the globe when Chrome has none; 14.5 px, 400, muted, so
  it never outweighs the mods) that stays in view while its mods scroll
  past, and the mods beside it (`.site-items`); hairlines between sites.
  Sites go alphabetically; mods for several sites or every site go last
  under "Other mods", each with a globe after its name that lists its
  sites on hover or focus. From 6 mods, a `.search` "Filter" field sits by
  the heading and matches names, descriptions and sites ("No mods match").
  Each mod: name, description (up to two lines, then truncated; an off
  mod's name and description both faint),
  `.switch.lg`, then a ⋮ menu (`ellipsis-vertical`) with "Open file" (the
  app the system opens its file type with, or the text editor when that's a
  browser, nothing, or a script host) and "Delete" (red). A UserCSS mod's
  `@var` settings are only in the side panel's "Mods on this page", never
  here. Opening the folder is the folder menu's, not each mod's. Updates are per mod and need no button: Eyepatch
  Agent Bridge checks once a day and when Settings opens (if the last check
  is over an hour old); a mod with a newer version gets an "Update to 2.2.0"
  button under its description (`.mod-actions`, with "Allow downloads" and
  the like, so they never squeeze the text), and one whose check failed a muted "Couldn’t check for updates"
  line (the reason on hover). No export: mods are already files. A broken mod stays
  in its site, first, with its error as a red sub line and no switch. No import button:
  mods come from chats, and files can be dropped into the mods folder.
  The section shows once Eyepatch Agent Bridge runs, agent or not. No mods yet: a
  dashed panel where the mods will go, centered: a line drawing of a page
  with part of it struck out and "No mods yet" (group level). A missing
  mods folder: see Mods folder.
  With an agent installed, it adds "Start with one of these" and
  example `.chip`s that open their site with the side panel and the request
  typed in.
- **Install dialog** (opening a `.user.js`/`.user.css` URL): a `.dialog` with
  the mod's name, description, a `dl` of Version / Runs on / Uses / Can reach / From, then a quiet "Cancel" and a primary "Install".
- **Confirmations are inline:** the row becomes a `.confirm` band with the
  consequence, a quiet "Cancel" and a `.btn.danger`.

## Words

- "Authenticate" / "Reauthenticate" / "Not authenticated", never "sign in".
- "Uninstall" an agent; "Delete" a mod.
- "Mods on this page", "Recent chats", "All chats", "Add more agents",
  "Settings".
- Sentence case everywhere except the "Settings" title.
- "Eyepatch Agent Bridge", always in full, never "Agent Bridge" alone: it
  must read as part of Eyepatch, not third-party software. Describe it as
  Eyepatch's companion app.

## Toolbar badge and notifications

The badge is Chrome's own (`chrome.action.setBadgeText` /
`setBadgeBackgroundColor` / `setBadgeTextColor`), white text, one set of
colors for both themes, in priority order:

| State | Text | Background |
| --- | --- | --- |
| Needs you (permission or tab) | `!` | `#D93025` |
| Working | `•••` | `#1A73E8` |
| Done, unseen | `✓` | `#188038` |
| Mods running | count | `#5F6368` |

The toolbar icon is `eyepatch-small.svg`. Notifications use the mark as the
icon, the tab's title as the title, and one short line.
