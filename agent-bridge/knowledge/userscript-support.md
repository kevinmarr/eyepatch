---
title: Which userscript features does Eyepatch support?
description: Check metadata, GM functions, permissions and common differences when moving a script from another manager.
---

If an [imported script](./importing-mods.md) doesn't work, click the
**three dots (⋯)** at the top right of the side panel and choose
**Settings**. Under **Mods**, look for unsupported grants or missing
permissions. You can ask your AI to check the script's header against
the features below.

## Where and when a script runs

Eyepatch supports `@match`, `@exclude-match`, `@include`, `@exclude`,
`@run-at` and `@noframes`. Includes and excludes can use wildcards,
`.tld` or regular expressions enclosed in slashes.

Eyepatch caches files listed in `@require` and `@resource` and checks
a supplied `#sha256=…` hash. Required files run before the script.

## Why a function might be unavailable

A script with no grants normally runs alongside the page's own JavaScript.
A script with grants normally runs in its own isolated environment.
It can still change the page, but it doesn't share JavaScript variables
with the site or other scripts. Check `@inject-into` and `@sandbox` for
explicit overrides.

If a script needs extension features like storage or network requests,
use `@inject-into content` and add a `@grant` for each function it uses.
With `@inject-into page`, only the local helpers below work. An isolated
script can use `unsafeWindow` to reach the page's JavaScript. The page
can interfere with those calls, and most values are copied as JSON.

## Supported GM functions

Eyepatch accepts both the `GM_` and `GM.` forms. For example, a script
can use `GM_getValue` or `await GM.getValue`. Unsupported calls throw
an error.

- **Local helpers** — `addStyle`, `addElement`, `getResourceText`,
  `getResourceURL`, `setClipboard`, `info` and `log`.
- **Storage** — `getValue`, `setValue`, `deleteValue`, `listValues`,
  `getValues`, `setValues`, `deleteValues`, `addValueChangeListener`
  and `removeValueChangeListener`. Values are available at
  `document-start` and shared across tabs in the same profile.
- **Menus** — `registerMenuCommand` and `unregisterMenuCommand`.
  Find commands under the mod in the side panel's three-dot menu.
- **Tabs** — `openInTab` for HTTP or HTTPS links, plus `getTab`,
  `saveTab` and `getTabs` for data that lasts until a tab closes.
- **Notifications** — `notification`, including `onclick` and `ondone`.
- **Network and files** — `xmlhttpRequest`, `download` and `cookie`.

## Requests, downloads and cookies

The page's host is allowed. List other hosts with `@connect`, including
redirect destinations. A redirect can reach an unlisted host, but the
script can't read its response. Requests can't set restricted headers
such as `Cookie` or `User-Agent`.

If the mod needs downloads or cookies, review its source before choosing
**Allow downloads** or **Allow cookies** beside the mod in Settings.
