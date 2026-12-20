# Eyepatch · A tiny mutiny

The approved film is 51.5 seconds long. All exports are H.264 MP4s with stereo AAC audio. The film works muted.

[![Customize any website. A cursor flies a pirate flag and leaves a dashed trail.](Eyepatch-Poster-1080p.jpg)](Eyepatch-Master-4K60.mp4)

## Publishing

| Destination | File | How to use it |
| --- | --- | --- |
| Chrome Web Store | [4K60 master](Eyepatch-Master-4K60.mp4) | Upload to [YouTube](https://support.google.com/youtube/answer/1722171?hl=en) with embedding enabled. Paste the video URL into the [store listing](https://developer.chrome.com/docs/webstore/cws-dashboard-listing). |
| eyepatch.dev | [1080p60 web video](Eyepatch-Web-1080p60.mp4) | Upload this file to [Cloudflare Stream](https://developers.cloudflare.com/stream/uploading-videos/) and set the [site’s film URL](../../site/README.md#film). |
| X | [1080p30 social video](Eyepatch-X-1080p30.mp4) | Upload directly. The [web uploader](https://help.x.com/en/using-x/x-videos) lists a 40 fps limit. |

The [site preview](Eyepatch-Preview-1080p30.mp4) is a smaller copy of the web export, stored in Git LFS. To regenerate it from this directory, run

```sh
ffmpeg -i Eyepatch-Web-1080p60.mp4 -vf fps=30 -c:v libx264 -preset medium -crf 23 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart Eyepatch-Preview-1080p30.mp4
```

Use the [4K thumbnail](Eyepatch-Poster-4K.jpg) for YouTube and the Chrome Web Store. Use the [1080p poster](Eyepatch-Poster-1080p.jpg) for the website and social posts. Both JPEGs show the frame at 8.8 seconds.

Include the Wikimedia attributions from [Credits.txt](Credits.txt) in the YouTube description and on the site. For social posts, link to the published credits.

## Editing

The video assets use Git LFS. After installing Git LFS, run these commands from the repository root to fetch the film and set up the renderer.

```sh
git lfs install --local
git lfs pull --include="store-assets/video/**"
npm ci
npx playwright install chromium
cd store-assets/video
```

The renderer uses Node, Chromium and macOS fonts. Encoding and verification use Swift and AVFoundation from the Xcode command line tools. Only rebuilding the audio requires Python 3, NumPy and SciPy.

| Command | Output |
| --- | --- |
| `./build.sh verify` | Check the camera curves and decode all three exports to check frame counts, timestamps and audio. |
| `./build.sh posters` | Render both standalone JPEGs from source without encoding video. |
| `./build.sh preview` | Render the 1080p poster and review frames. |
| `./build.sh master` | Render the 3840 × 2160 master at 60 fps directly from source. |
| `./build.sh web` | Render the 1920 × 1080 website version at 60 fps. |
| `./build.sh x` | Render the 30 fps social version from source. |
| `./build.sh audio` | Rebuild the music, effects and final mix from the original recording and sound samples. |

Each run writes to a fresh ignored folder under `build/`. Review the result there before replacing the approved files. All three video builds produce `Eyepatch.mp4` and a silent picture track. They use [the approved mix](source/Mix-Backbeat.wav). To use a new mix, replace that WAV with the rebuilt one before rendering.

### Source guide

- [Cue sheet](source/Cue-sheet.csv) gives times in film seconds. [finish.js](source/finish.js) maps those times to the animation clocks.
- [opening.js](source/opening.js) and [flag.js](source/flag.js) animate the cursor, stitched route and flag.
- [pages.js](source/pages.js) and [scenes.js](source/scenes.js) draw the reconstructed websites and move the camera. The examples illustrate possible mods.
- [sound.cjs](source/sound.cjs) times the effects. [Arrange.py](source/Arrange.py) edits the background track generated in Gemini and assembles the four opening bars from its drum sounds. The drums start at 5.40 seconds. Four bars later the bass enters on E. It moves to A at the sidebar kick.
- [Credits](Credits.txt) cover the source media. Font licenses live alongside the fonts in [assets](source/assets/).
