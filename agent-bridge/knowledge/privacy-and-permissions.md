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

## Why does my AI ask before using a tool?

Your AI can read the page, take screenshots, run JavaScript in the page and
open other pages in its own tab. It usually does this without asking, because
it needs these tools to make and test mods. It may still ask before running
commands on your computer or using other tools.

If the agent offers a choice of modes, pick one from the mode menu below the
message box. Claude, Gemini and Grok start in **Auto** when it's available:
the agent decides which actions are safe, and may block a risky one or ask
you about it. If you see **Claude's safety review would like your approval**,
the review has blocked several actions. Check that Claude is still doing what
you asked before you choose **Yes**. Gemini offers **Auto** only when Antigravity can use its sandbox
on your computer and your account allows it. Otherwise it starts in **Accept
edits**. New chats remember your last choice for that agent.

To be asked before your AI runs JavaScript or opens a page, choose **Manual**
in Claude, **Read-only** in ChatGPT, **Default** in Gemini or **Ask** in Grok.
Wait for Grok to finish replying before you change its mode. When it asks,
choose **Allow** to approve one request, or **Allow for this chat** if you see
it to stop being asked about that tool until you start a new chat. Some agents
offer their own choices instead, such as **Always allow**.

JavaScript and mods run in pages where you may be signed in, and a malicious
page could try to mislead your AI. On sensitive sites, consider choosing a mode
that asks first.

## Why does Eyepatch ask about another site?

Each chat starts with the site you're on when you send a message. Eyepatch
asks, in every mode, before the chat reaches another one:

- **Let Claude use example.com?** Your AI opened a page there. **Allow** lasts
  until you start a new chat.
- **Let “Mod name” run on example.com?** Your AI wrote a mod for that site.
  **Allow** lasts as long as the mod does, and also lets this chat use the site.
- **Let “Mod name” get data from example.com?** The mod requests data from that
  site, which can include your sign-in there. A mod that may run on every site
  still needs this to get data from others.
- **Let Claude change “Mod name”?** Your AI edited a script that also runs on,
  or gets data from, sites this chat isn't using. The version you had keeps
  running until you choose **Allow**, which lasts until you start a new chat.

Eyepatch doesn't ask the last three about styles, which can't run code, unless
the style loads files from the web. That can reveal what's on a page.

If you didn't ask for what the question describes, choose **Deny**. A page may
have misled your AI.

A mod for a broad group asks once for all of it, such as **every .com site** or
**a.com, b.com and 998 more sites**. That doesn't let the chat open those sites.

Subdomains count as the same site, as do some domains of one service, such as
x.com and twitter.com. On shared hosting such as github.io, each person's pages
are a separate site.

If you choose **Deny**, a mod still runs on the sites it's allowed on. To allow
it later, click the **three dots (⋯)** at the top right of the side panel,
choose **Settings**, find the mod under **Mods** and choose **Allow on**,
**Allow data from** or **Allow change**.
Eyepatch doesn't ask about mods you install or edit yourself, or the ones you
had before it started asking.

This limits which sites a misled AI can reach. It doesn't stop a page or mod
from sending out what it can already see, and it doesn't cover commands your AI
runs on your computer. If you allow a change to a script, it can do anything on
the sites that script already reaches.

## Why does Chrome say Eyepatch started debugging?

Eyepatch can open the page in a separate tab to test a change. It uses
Chrome's debugging tools to keep that tab active and take screenshots at
different screen widths without resizing the page you're using. Chrome
shows the banner in every tab even when Eyepatch is using the tools in
just one.

## Why does Eyepatch need access to websites?

Eyepatch applies mods on the sites they match. A mod can read or change
content on those pages, and scripts can make network requests. Review a
mod's source and where it runs before installing it.

To check for requests for extra access, click the **three dots (⋯)** at
the top right of the side panel and choose **Settings**. Under **Mods**,
look for **Allow cookies** or **Allow downloads** beside the mod.

## What happens if my AI drafts feedback?

You can ask your AI to draft a bug report or feature request. Review the
draft in chat. Choose **Cancel** to stop there, or **Open feedback form**
to edit it on eyepatch.dev. Remove any private details before choosing
**Send**. Closing the form without sending it discards your edits. The
original draft can still appear in your saved chat.

See the [Eyepatch privacy policy](https://eyepatch.dev/privacy) for details
about local storage, network requests and feedback.
