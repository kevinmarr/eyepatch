---
title: Can I bring my existing userscripts and styles into Eyepatch?
description: Move individual files from Tampermonkey, Violentmonkey or Stylus, or install from a link.
---

Yes, if you have the individual userscript (`.user.js`) or UserCSS style
(`.user.css`). Try one mod first and keep the original until you've checked
that it works.

## From another manager

1. Save the script or style's source, including its header. If your export
   is a ZIP, extract it and look for individual files. A manager's JSON
   backup won't work as a mod just by changing its extension.
2. Give the file a simple name like `quiet-feed.user.js` or
   `larger-text.user.css`. Start with a letter or digit and use English
   letters, digits, periods, dashes or underscores. Leave out spaces.
3. Turn off the original in the other manager so it won't run twice.
4. Click the **three dots (⋯)** at the top right of the side panel and
   choose **Settings**. Click the **folder icon**
   next to **Mods** and choose **Open folder**. Copy the file directly
   into that folder, outside any subfolders.
5. Check **Settings → Mods** for errors, then visit a page the mod applies to.

## From a website

Open a direct `.user.js` or `.user.css` link in Chrome. Eyepatch opens
Settings and shows an installation prompt. Check the source and the sites
it can affect before clicking **Install**. Only install code you trust.

Eyepatch checks for updates daily and when you open Settings if the last
check was over an hour ago. It uses the mod's `@updateURL`, `@downloadURL`
or original installation link and offers new versions in Settings.
If you edit the mod, update offers stop to protect your changes.

## If it doesn't work

A userscript may rely on [an unsupported feature](./userscript-support.md). Settings flags
unsupported grants, which are requests for extra capabilities. For styles,
Eyepatch supports plain CSS with a UserCSS header. Styles that require a
preprocessor such as Stylus or Less need conversion.

Try asking “Can you check why Quiet Feed doesn't work in Eyepatch and tell
me what would need to change?” Include any error shown in Settings.
