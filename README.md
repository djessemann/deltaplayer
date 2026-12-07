# Deltarune Player

Play your own copy of DELTARUNE on iPhone, as a home-screen web app.

**Open it:** https://djessemann.github.io/deltaplayer/

- Runs the game's original code with [Butterscotch](https://github.com/ButterscotchRunner/Butterscotch), an open-source GameMaker runner (AGPL-3.0), compiled to WebAssembly.
- **No game files are in this repo or on the site.** You load your own copy once (a zip of the Mac app or the Windows/Steam folder). It's stored in the browser's private storage on your phone and never uploaded.
- Made for the 8BitDo FlipPad: the game sits above the controller, and you set where the controller's edge is once. Touch controls appear when no controller is plugged in.
- TV mode shows only the game, for screen mirroring to an Apple TV.

## Needs

- iPhone on **iOS 27 or newer** (Safari needs WebAssembly JSPI).
- About 1 GB free for the game files.

## Use

1. On your Mac, right-click the DELTARUNE app or folder and choose **Compress**.
2. AirDrop the zip to your phone (or put it in iCloud Drive).
3. Open this site in Safari, tap Share → **Add to Home Screen**, then open it from the home screen.
4. Tap **Choose DELTARUNE zip** and pick the zip. Copying takes a few minutes.
5. Tap **Play**.

## Controls

| FlipPad / controller | Game |
|---|---|
| D-pad | Move |
| Right face button (default) | Confirm (Z) |
| Bottom face button | Cancel (X), hold to run |
| X / Y, right back buttons | Menu (C) |
| Left back buttons | Cancel (X) |
| Start: tap / hold 1 s | Enter / this app's menu |

Swap confirm and cancel in Settings. The ☰ button (top right) opens the app menu. In TV mode, double-tap the screen.

## Known limits

- Chapter 3 and 5 intro videos are skipped (the web engine has no video playback yet).
- Screen mirroring with the FlipPad attached gives a small picture on the TV, because the phone stays upright. Full-size TV play needs a native iPhone app.
- Butterscotch is a re-implementation of GameMaker, so some rooms may glitch or run slowly.

## Files

- `index.html`, `app.css`, `app.js` — the app
- `import-worker.js` — unzips your game into browser storage and handles save export/import
- `engine/` — Butterscotch WebAssembly build (see `engine/BUILD.md`)
- `vendor/fflate.js` — zip library (MIT)
- `sw.js`, `manifest.webmanifest`, `icons/` — home-screen app support

DELTARUNE is © Toby Fox. This project is not affiliated with Toby Fox.
