# Swoopcast

A desktop screen recorder that zooms in on your clicks by itself, in any app on any screen.

## Download

**[Download Swoopcast for Windows](https://github.com/AmrutRaote/swoopcast/releases/latest)** (Windows 10 or 11, 64-bit)

- `Swoopcast-…-setup.exe` installs it like any other app.
- `Swoopcast-…-portable.exe` needs no installing. Just run it.

Coming from 1.x? Uninstall it first. Your recordings stay.

The app isn't code-signed yet, so Windows shows a warning the first time. Choose **More info**, then **Run anyway**.

## What's in this repository

| Folder | What it is |
| --- | --- |
| `desktop/src-tauri` | The app itself, in Rust: recording, files, sharing |
| `desktop/src` | Its screens and the video editor: React, TypeScript, Tailwind CSS |
| `share-server` | Optional. A small Next.js app that hosts share links in your own storage bucket |

"Swoopcast" is a working name. To rename the app, search for it in `desktop` and replace `desktop/src-tauri/icons`.

## Run it

You need Windows, Node.js 22 or later, and [Rust](https://rustup.rs).

```bash
cd desktop
npm install
npm run dev    # run with live reload
npm test       # editor tests
npm run dist   # installer, in desktop/src-tauri/target/release/bundle
```

The installer isn't code-signed, so Windows SmartScreen will warn the first time. Choose **More info**, then **Run anyway**. Sign it with your own certificate before giving it to other people.

## Versions and releases

Add a line under **Unreleased** in `CHANGELOG.md` with each change. When you're ready to release:

```bash
node scripts/release.mjs patch   # fixes. Use minor for features, major for breaking changes
git push --follow-tags
```

The script updates the version everywhere, commits it and tags it. Pushing the tag makes GitHub build the Windows installer and the portable version and publish them on the Releases page. Every push to `main` also runs the tests and both builds.

## How it works

1. **Capture.** `record.rs` films the screen or window with Windows Graphics Capture, without the system cursor, and encodes it with Media Foundation on the graphics card. Nothing is bundled for this: both are part of Windows. So is WebView2, which shows the editor.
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

## Limits

- Windows 10 draws a yellow border around whatever is being recorded. It isn't in the video.
- Most graphics cards can't encode H.264 wider than 4096 pixels, so a 5K screen can't be recorded whole.
- Key labels assume a US keyboard layout for symbols.

## Licences to know about

Mediabunny, which reads and writes the video files, is MPL-2.0. It allows commercial use. The other libraries are MIT, ISC, OFL, BSD, Zlib, Unicode or Apache-2.0.
