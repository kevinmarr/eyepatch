---
title: What can Eyepatch and my AI see?
description: Understand page access, screenshots, the debugging banner and permissions for mods.
---

Your AI can read the page you're chatting about and pages it opens to test
a change. Eyepatch's browser tools don't give it access to your other tabs.
A page can include private information even if you haven't typed it in chat.

## What goes to my AI provider?

Eyepatch gives your agent the page address and title, a list of matching mods,
your messages and any images or elements you send. The agent can request
page text, HTML and screenshots. Picking one element helps identify it,
but doesn't limit what the agent can inspect on that page.

Eyepatch Agent Bridge runs the coding agent on your computer. The agent can
send information to your AI provider under that provider's terms. Its working
folder contains all your mods. Keep unrelated documents out of that folder.

## Why does Chrome say Eyepatch started debugging?

Eyepatch uses Chrome's debugging tools to take screenshots of background
tabs and test layouts at different widths. It can also use them to keep
the test page active and sized to match your tab. Chrome shows the banner
across the browser even when Eyepatch is attached to just one tab.

## Why does Eyepatch need access to websites?

Eyepatch applies mods on the sites they match. A mod can read or change
content on those pages, and scripts can make network requests. Review a
mod's source and where it runs before installing it. If it needs extra
access, you may see **Allow cookies** or **Allow downloads** beside it
in Settings.

See the [Eyepatch privacy policy](https://eyepatch.dev/privacy) for details
about local storage, network requests and feedback.
