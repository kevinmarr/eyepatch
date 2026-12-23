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

Your AI can read the page, take screenshots and check Eyepatch's help
without asking. Depending on the agent and its mode, it may ask before it
runs JavaScript in the page or opens another page in its own tab.

If the agent offers a choice of modes, pick one from the mode menu below the
message box. Claude, Gemini and Grok start in **Auto** when it's available:
the agent decides which actions are safe. Claude and Gemini ask about the
rest. Grok blocks them instead, so choose **Ask** if you'd rather approve
each one. Wait for Grok to finish replying before you switch.

Gemini offers **Auto** only when Antigravity can use its sandbox on your
computer and your account allows it. Otherwise it starts in **Accept edits**.
To be asked more often, choose **Manual** in Claude, **Default** in Gemini or
**Ask** in Grok. New chats remember your last choice for that agent.

Choose **Allow** to approve one request. If you see **Allow for this chat**,
choose it to stop being asked about that tool until you start a new chat.
Other tools still ask. Some agents offer their own choices instead, such as
**Always allow**. JavaScript runs in pages where you may be signed in, so
check the code in the request if you're unsure.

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
