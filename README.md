# Swoopcast

A desktop screen recorder that zooms in on your clicks by itself, in any app on any screen.

## Download

**[Download Swoopcast for Windows](https://github.com/AmrutRaote/swoopcast/releases/latest)** (Windows 10 or 11, 64-bit)

- `Swoopcast-…-setup.exe` installs it like any other app.
- `Swoopcast-…-portable.zip` needs no installing: unzip it and run `Swoopcast.exe`.

The app isn't code-signed yet, so Windows shows a warning the first time. Choose **More info**, then **Run anyway**.

## What's in this repository

| Folder | What it is |
| --- | --- |
| `desktop` | The app: Electron, React, TypeScript, Tailwind CSS |
| `share-server` | Optional. A small Next.js app that hosts share links in your own storage bucket |

"Swoopcast" is a working name. To rename the app, search for it in `desktop` and replace `desktop/build/icon.*`.

## Run it

You need Node.js 22 or later.

```bash
cd desktop
npm install       # also downloads the Windows capture engine, about 165 MB, once
npm run dev       # run with live reload
npm test          # unit tests
npm run dist:win  # installer and portable zip, in desktop/release
```

The installer isn't code-signed, so Windows SmartScreen will warn the first time. Choose **More info**, then **Run anyway**. Sign it with your own certificate before giving it to other people.

## Versions and releases

Add a line under **Unreleased** in `CHANGELOG.md` with each change. When you're ready to release:

```bash
node scripts/release.mjs patch   # fixes. Use minor for features, major for breaking changes
git push --follow-tags
```

The script updates the version everywhere, commits it and tags it. Pushing the tag makes GitHub build the Windows installer and the portable zip and publish them on the Releases page. Every push to `main` also runs the tests and both builds.

## How it works

1. **Capture.** FFmpeg records the screen or window through Windows Graphics Capture, with the system cursor left out. Chromium can't leave it out, which is why the app doesn't use it for this. If FFmpeg can't start, the app falls back to Chromium by itself and turns off cursor styling for that recording.
2. **Input.** A system-wide hook logs clicks, movement, scrolling and shortcuts. Times are lined up with the first video frame.
3. **Zooms.** `engine/autozoom.ts` groups clicks into zooms. `engine/element.ts` finds the button or field that was clicked by looking at the pixels around it.
4. **Drawing.** `engine/compositor.ts` draws every frame for both the preview and the export, so they always match.
5. **Export.** A worker encodes MP4 with WebCodecs, or GIF.

Recordings are stored in `%APPDATA%\Swoopcast\projects` on Windows. Nothing leaves the computer unless you create a share link.

## Editor shortcuts

| Key | Action |
| --- | --- |
| Space | Play or pause |
| S | Split at the playhead |
| Z | Add a zoom at the playhead |
| [ and ] | Cut everything before or after the playhead |
| Delete | Remove the selected clip or zoom |
| Left and Right | Step one frame, or one second with Shift |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Ctrl+scroll | Zoom the timeline |

**Ctrl+Alt+S** stops a recording from any app. You can change it in Settings.

## What typing is recorded

Shortcuts such as Ctrl+K are always recorded. Ordinary typing is stored as timing only, never as text, unless you turn on **Record what I type** first. With that on, every letter is saved, passwords included, so turn it off again afterwards.

**Normal recording** doesn't listen to the mouse or keyboard at all. It records the screen with its ordinary cursor, and opens in the editor with no zooms, background or effects.

## Platform support

| | Zoom on clicks in any app | Custom cursor | Computer sound |
| --- | --- | --- | --- |
| Windows 10 and 11 | Yes | Yes | Yes |
| Linux, X11 | Yes | Yes | No |
| Linux, Wayland | No, add zooms by hand | No | No |
| macOS 13 or later | Yes, needs Accessibility permission | No | Yes |

Recording a single window on Linux needs the `x11-utils` package. Key labels assume a US keyboard layout for symbols.

If recordings look wrong on a particular graphics card, start the app with the environment variable `SWOOPCAST_ENGINE=chromium` to use the fallback engine.

## Licences to know about

FFmpeg is the LGPL build and ships unmodified as a separate program with its licence beside it. The builds and their source come from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) and [ffmpeg.org](https://ffmpeg.org/download.html). Mediabunny, which reads and writes the video files, is MPL-2.0. Both allow commercial use. The other libraries are MIT, ISC, OFL or Apache-2.0.
