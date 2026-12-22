---
title: How do I set up Eyepatch and choose an AI?
description: Install the extension, sign in with an existing account, switch agents or change models.
---

Install [Eyepatch from the Chrome Web Store](https://chromewebstore.google.com/detail/eyepatch/ilbbppjdddgjalodmdcmgdigaakgblpe).
On the welcome page, click **Let’s go**. If you closed the page, right-click
the Eyepatch icon in Chrome's toolbar and choose **Options**. In Settings,
click **Continue setup** if you see it.

1. Install [Eyepatch Agent Bridge](./troubleshooting-bridge.md), the companion
   app that connects Chrome to your AI. Chrome starts it when needed.
2. Follow the link to Chrome's extension settings and turn on **Allow User
   Scripts** so Eyepatch can run your mods.
3. Choose an agent. Eyepatch installs its own copy of the coding agent and
   can often reuse an existing sign-in. If prompted, click **Authenticate**
   and sign in with your account.

Open a website you want to change and click the Eyepatch toolbar icon.
Try asking “Make the article text a little bigger on this site.” You can
also [point to a specific element](./selecting-elements.md).

## Switch agents or models

Click the agent's name at the top left of the side panel to start a new
chat with another installed agent. **Add more agents** opens Settings if
there are others to install. Eyepatch lists agents by account. Claude
uses Claude Code, ChatGPT uses Codex, Gemini uses Antigravity and Grok
uses Grok Build. Eyepatch keeps its copies up to date automatically.

Use the model menu below the message box to change models when the agent
offers a choice. Different tabs can use different agents and models.
New chats remember your last model choice for that agent.

## Sign in again or change accounts

Right-click the Eyepatch toolbar icon and choose **Options**. Under
**Agents**, find your agent. Some agents show the account they're using.

- If you signed in elsewhere, click **Check again** when available. Eyepatch
  restarts the agent to check its sign-in once any active reply finishes.
- If you're signed out, click **Authenticate**. If a sign-in command asks
  for a code, paste it in the sign-in dialog.
- To start sign-in again, open the **three dots (⋮)** beside the agent
  and choose **Reauthenticate**. You can also uninstall the agent here.

The built-in setup uses account sign-in. You don't need to paste an API
key into chat.
