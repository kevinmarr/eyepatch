---
title: How do I back up or sync my mods?
description: Move your mods into Google Drive, Dropbox or another synced folder, or save a separate copy.
---

For a one-time backup, click the **three dots (⋯)** at the top right of
the side panel and choose **Settings**.
Click the **folder icon** next to **Mods**, choose **Open folder** and copy
the files somewhere safe. Keep a dated copy outside the folder you edit so
you can recover an older version even if you delete or overwrite a mod.

## Keep two computers in sync

1. In Google Drive, Dropbox, iCloud Drive or a similar service, create a
   dedicated folder for Eyepatch. Make sure the files are available locally
   on your computer. Anyone who can write to this folder can change the
   scripts that run in your browser.
2. In **Settings**, click the **folder icon** next to **Mods** and choose
   **Change folder…**. Select the new folder. Eyepatch **moves** your mod
   files into it. All your browser profiles on this computer follow the change.
3. Wait for the files to finish syncing. On the second computer, make a copy
   of any existing mods, then use **Change folder…** to select the same
   synced folder. Check **Settings → Mods** for duplicates.

If the second computer already has a file with the same name, Eyepatch keeps
both. For example, a local `calendar.user.css` may move into the synced folder
as `calendar-2.user.css`. Turn off any duplicate while you compare them.

Wait for sync to finish before editing the same mod on another computer.
If your sync service reports a conflict, copy both versions outside the synced
folder before choosing which to keep.

## What stays on each computer?

The files contain the scripts, styles and default values. On/off switches,
custom control values, chats and data saved by scripts stay local. Check
which mods are on when you set up the second computer.

## Missing files or unwanted changes

- **Mods folder not found** means the selected folder is unavailable. Reconnect
  the drive or restore the folder at its original location. Eyepatch will use
  it again when it returns.
- Deletions can sync too. Check [Eyepatch's trash](./files-and-storage.md)
  on the computer where you deleted the mod, restore a separate copy or use
  your storage service's version history if available.
- **Use default folder** moves the mods out of the synced folder. That can
  remove them from other computers too. Save a separate copy first.
