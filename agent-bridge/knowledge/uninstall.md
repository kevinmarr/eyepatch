---
title: How do I completely uninstall Eyepatch?
description: Remove the extension, uninstall Eyepatch Agent Bridge and decide which files to keep.
---

Removing the Chrome extension leaves the companion app and your mods on
your computer. If you still use Eyepatch in another profile or browser,
keep Eyepatch Agent Bridge and the shared data.

## 1. Save anything you want to keep

Before removing the extension, open **More (⋯) → Settings**. Click the
**folder icon** next to **Mods**, choose **Open folder** and copy any mods
you want to keep somewhere separate. Note the folder location if you changed
it. Removing the extension clears data that scripts saved in that browser
profile. Uninstalling the companion app clears Eyepatch's deleted mods.

## 2. Remove the extension

Open `chrome://extensions` in Chrome, find **Eyepatch**, click **Remove**
and confirm. Repeat for any other profiles where you want to remove it.

## 3. Uninstall Eyepatch Agent Bridge

**Windows** — Open **Settings → Apps → Installed apps**, find **Eyepatch
Agent Bridge** and choose **Uninstall**. For an older installation without
an entry, run this in Command Prompt:

```bat
"%LOCALAPPDATA%\Eyepatch\eyepatch-agent-bridge.exe" uninstall
```

**macOS** — Run this in Terminal:

```sh
~/Library/Application\ Support/Eyepatch/eyepatch-agent-bridge uninstall
```

**Linux** — Run this in a terminal:

```sh
~/.local/share/eyepatch/eyepatch-agent-bridge uninstall
```

## 4. Optional — remove your remaining data

The uninstaller leaves your mods, mod settings and saved chats. To erase
them, review the contents of `~/.eyepatch` on macOS or Linux, or
`%USERPROFILE%\.eyepatch` on Windows, then delete that folder only if
you no longer need anything in it.

Mods in a custom folder remain there. Remove only the mod files you want
to erase. If that folder syncs, deleting files can remove them from your
other computers too.
