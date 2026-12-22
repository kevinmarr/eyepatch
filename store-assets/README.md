# Chrome Web Store carousel

Use [the description](listing.txt) for the listing’s long description. The extension manifest supplies the short summary. Upload the five 1280 × 800 PNGs in numeric order. The [launch video](video/README.md) and [promo tile](small-promo-tile.png) are separate listing assets.

| Screenshot | Editable source |
| --- | --- |
| [Hide sponsored results](screenshot-1.png) | [Google Search and side panel](screenshot-1.html) |
| [Copy availability](screenshot-2.png) | [Calendar and email](screenshot-2.html) |
| [Restyle Wikipedia](screenshot-3.png) | [Desktop comparison](screenshot-3.html) |
| [Manage saved mods](screenshot-4.png) | [Mods settings](screenshot-4.html) |
| [Bring your own AI](screenshot-5.png) | [Agent picker](screenshot-5.html) |

## Rebuild

Run these commands from the repo root. The two PNGs shared with the film use Git LFS.

```sh
git lfs pull --include="store-assets/video/source/assets/room.png,store-assets/video/source/assets/globe.png"
npm ci
npx playwright install chromium
node store-assets/render.mjs
```

Review the files in `store-assets/build/` at full size. Also check the screenshots at 640 × 400 and the [440 × 280 tile](small-promo-tile.html) at 218 × 139. Copy approved PNGs over their counterparts in this directory. The originals were rendered on macOS. System fonts such as Charter and browser rasterization can affect the result.

The [renderer](render.mjs) loads the extension’s real demo pages with [sample conversations, mods, and agents](source/demo.js). It resolves requests locally without opening a port or connecting an AI account. The surrounding websites are illustrations. Edit [slide.css](slide.css) for shared typography and layout. The [cursor](../site/public/art/mutiny.webp) is shared with the homepage. The [flag](video/source/flag.js) and several images and fonts come from the film. See [credits](Credits.txt) and the [brand guide](BRAND.md).
