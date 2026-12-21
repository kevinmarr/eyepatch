---
title: Can I adjust a mod without asking my AI each time?
description: Find a mod's controls or ask for a slider, color picker or switch.
---

Yes. On a page where the mod runs, click the **three dots (⋯)** at the
top right of the side panel. Under **Mods on this page**, click the
**sliders icon** beside the mod. Adjust the value and watch the page change.

The switch beside the mod turns the whole mod on or off. The sliders icon
appears only when the mod is on and has adjustable controls.

## Add a control to an existing mod

If you're still deciding how wide a sidebar should be, try asking:

> Add a width slider to my sidebar mod. Let me choose between 180 and
> 400 pixels, starting at 240.

These controls use a UserCSS setting called `@var`. Eyepatch supports it
in styles (`.user.css`) only. You can ask for a color picker, a text or
number field, a checkbox, a slider or a menu of choices. If your mod is a
userscript (`.user.js`), ask your AI whether it can add a menu command instead.

Eyepatch remembers your choices on this computer. If you [sync your mod
files](./backup-and-sync.md), the other computer gets the controls and their
defaults. You can choose different values there.
