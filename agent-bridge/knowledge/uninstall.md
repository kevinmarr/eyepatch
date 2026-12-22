---
title: How do I completely uninstall Eyepatch?
description: Remove the extension, uninstall Eyepatch Agent Bridge and decide which files to keep.
---

Your mods stay in their current folder, whether you use the default or a
custom folder. You can remove both the extension and Eyepatch Agent Bridge
without moving your mods.

## 1. Remove the extension

Removing the extension clears data that scripts saved in that browser
profile. It leaves the companion app installed.

Open `chrome://extensions` in Chrome, find **Eyepatch**, click **Remove**
and confirm. Repeat for any other profiles where you want to remove it.

## 2. Uninstall Eyepatch Agent Bridge

If you still use Eyepatch in another browser or profile, stop after step 1.
Those installations share the companion app and your data.

Uninstalling Eyepatch Agent Bridge removes its browser registrations,
managed agents, downloaded runtime, caches and logs. It also empties
[Eyepatch's trash](./files-and-storage.md), so recover any deleted mods
you want first. If you reinstall later, Eyepatch can use the mods and
chats you kept.

### Windows

Open **Settings → Apps → Installed apps**, find **Eyepatch
Agent Bridge** and choose **Uninstall**. For an older installation without
an entry, run this in Command Prompt:

```bat
"%LOCALAPPDATA%\Eyepatch\eyepatch-agent-bridge.exe" uninstall
```

### macOS

Run this in Terminal:

```sh
~/Library/Application\ Support/Eyepatch/eyepatch-agent-bridge uninstall
```

### Linux

Run this in a terminal:

```sh
~/.local/share/eyepatch/eyepatch-agent-bridge uninstall
```

## 3. Optional — remove your remaining data

The uninstaller leaves your mods, mod settings and saved chats. To erase
them, review the contents of `~/.eyepatch` on macOS or Linux, or
`%USERPROFILE%\.eyepatch` on Windows, then delete that folder only if
you no longer need anything in it.

Mods in a custom folder remain there. Remove only the mod files you want
to erase. If that folder syncs, deleting files can remove them from your
other computers too.
