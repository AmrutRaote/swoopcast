# Changelog

Versions follow [Semantic Versioning](https://semver.org): the first number changes when something breaks, such as old projects no longer opening, the second for new features, the third for fixes.

Add a line under Unreleased with each change. The release script turns that section into the next version.

## Unreleased

## 2.0.0 - 2027-01-01

- Rewritten in Rust. The installer is about 2 MB instead of 150 MB, and the app about 5 MB instead of 500 MB
- Recordings and settings from earlier versions carry over, except the share link token, which has to be entered once more
- Uninstall the old version before installing this one
- Windows only. Linux and macOS are no longer supported
- The portable version is a single file with nothing to unzip
- Fixed: cancelling a recording could delete the webcam or microphone file of the one before it
- Fixed: cancelling an export over an older video deleted the older video
- Fixed: computer sound was lost when headphones were plugged in or unplugged during a recording
- Fixed: clicks landed in the wrong place if the window was resized during the countdown
- Fixed: uploads for share links never finished on slow connections, or after a lost reply from storage
- Fixed: closing the app right after an edit dropped the edit
- Fixed: the stop shortcut could be set to a plain letter, so typing it stopped the recording
- Fixed: an error that happened twice in a row was only shown once
- Fixed: MP4 export was blocked after choosing a small GIF size
- The app only runs Windows' own tools and libraries, never ones left beside it in Downloads

## 1.2.1 - 2027-01-01

- Fixed the Windows installer build, so releases now come with a setup file as well as the portable version

## 1.2.0 - 2027-01-01

- Normal recording: just the screen with its ordinary cursor, and no clicks or keys recorded
- Dark and light mode, with a button at the top right. Follows the system until you choose
- The title bar shows the version that's running
- A message explains it if Windows won't let minimised windows be listed
- Screens are always listed first when choosing what to record
- Fixed the capture engine download failing when installing from Git Bash, which also broke the release build on GitHub

## 1.1.0 - 2027-01-01

- Minimised windows now show up under "What do you want to record?" on Windows, and reopen by themselves when recording starts
- Zooms can be resized by dragging the corners of the frame in the Zoom panel, as well as with the Magnification slider
- The frame in the Zoom panel now shows the real visible area when the recording is cropped to fill
- Windows without a preview picture are listed with their icon instead of being hidden
- Fixed the backup recorder saving nothing when the main capture engine failed after the countdown
- Recording now reports an error if a track can't start, instead of carrying on without it

## 1.0.0 - 2027-01-01

First version.

- Records any screen or window, with webcam, microphone and computer sound
- Zooms in on clicks automatically in any app, and frames the button or field that was clicked
- Custom smoothed cursor, click effects, drag trails and 3D key overlays
- Editor with trim, cut, split, speed, manual zooms and undo
- Seven aspect ratios, including a vertical mode that follows the cursor
- Exports MP4 up to 4K, and GIF, with no watermark
- Share links through a self-hosted Next.js server
