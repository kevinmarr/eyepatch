---
title: "Mods reference"
---

<!--
Notes for the writer (not rendered). Delete once written.
- Generated: scripts/mods-reference.mjs copies the sections named on the agent-guide line below from agent-bridge/src/agent-guide.md, the instructions Eyepatch gives the agent, so the two never drift apart. Edit those sections there, not in the generated page.
- Text above or below that line is written here, for what the agent guide doesn't cover.
- Merged from "Make a mod adjustable": UserCSS @var settings appear under the mod in Settings; userscript menu commands appear in the side panel's ⋮ menu (agent guide covers @var)
- Merged from "How mod updates work": checked daily, and when Settings opens if the last check was over an hour ago; uses @updateURL, @downloadURL or the install URL; a mod changed since install stops getting offers
- Agents link here when a user asks how mods work. Some agent-guide lines speak to the agent ("you"); reword them at the source if they read oddly here.
- Merged from "Userscript compatibility" (not in the agent guide; the README has it all):
  - Reference page: @match, @exclude-match, @include, @exclude, @run-at, @noframes, @require (#sha256)
  - Grants → isolated world, none → page world; @inject-into, @sandbox
  - GM_* and GM.* list from README; download and cookie need a permission asked per mod
  - Unsupported GM_ functions throw; forbidden headers; redirects outside @connect
  - No preprocessors; @var becomes custom properties
  Possible sections: Where scripts run / Which world a script runs in / Supported GM functions / unsafeWindow / Not supported / UserCSS
-->

{{agent-guide: UserCSS, Userscripts}}
