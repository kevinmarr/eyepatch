---
title: Where does Eyepatch keep my mods and chats?
description: Find your files, recover a deleted mod and see what your browser profiles share.
---

Right-click the Eyepatch icon in Chrome's toolbar and choose **Options**.
That opens Eyepatch Settings without opening the side panel. If you're
already in the side panel, click the **three dots (⋯)** at the top right
and choose **Settings**.

Click the **folder icon** next to **Mods** to see the current path. Choose
**Open folder** to see the files. Each mod is one script (`.user.js`) or
style (`.user.css`).

You can edit a file in a text editor. Eyepatch watches for changes and applies
them when you save. Save any unfinished work in matching tabs first, since a
script edit can reload those pages.

## What's in my home folder?

Eyepatch stores its data in `~/.eyepatch` on macOS and Linux, or
`%USERPROFILE%\.eyepatch` on Windows. Inside you'll find:

- `mods/` holds your mods unless you [choose another folder](./backup-and-sync.md).
- `mods-state.json` remembers which mods are off and your control values.
- `sessions/` holds saved chats.
- `trash/` holds mod files deleted through Eyepatch.
- `logs/` holds diagnostic logs.

Browsers and profiles using Eyepatch under the same computer account share
the mods folder, mod settings, chats and installed agents. Values a script
saves through the extension live in the browser profile instead.

## Recover a deleted mod

Look in `trash/` for the filename with a number added before `.user.js` or
`.user.css`. Copy it back to your current mods folder, taking care to avoid
overwriting another file. Check **Settings → Mods** to confirm it appeared.
Deleting a mod clears its switch and control values, so check those too.

Recover anything you need before uninstalling Eyepatch Agent Bridge. Its
uninstaller clears the trash.
