# Canvas Video Pop-Out

A standalone Manifest V3 Chrome/Brave browser extension that lets you pop out Canvas lecture videos into a clean, regular, tileable window — without downloading videos — while preserving interactive in-video quiz questions, closed captions/subtitles, persistent playback speed controls, and playlist navigation.

## Features

- **Clean, Regular Tileable Pop-Out Window:** Opens a chromeless popup window (`960×600`, resizable, pure black letterbox background) at normal OS window level (not forced always-on-top) so you can tile it side-by-side with notes, slides, or an IDE.
- **Preserves In-Video Quizzes & Subtitles:** Hosts the full interactive lecture player iframe inside the pop-out window (rather than extracting raw video pixels), so in-video quiz prompts, answer submissions, checkpoints, and native VTT captions work seamlessly.
- **In-Player Floating Pill Overlay:** Automatically detects `<video>` elements and embedded Canvas video player iframes (including dynamically loaded SPA players) and injects an unobtrusive, auto-hiding Shadow DOM floating pill at the top-right corner:
  - `⧉ Pop Out` — opens the clean tileable pop-out window, pauses the source Canvas tab so audio never double-plays, and syncs playback position back when closed.
  - `⛶ Zen Fit` — fallback mode that hides Canvas navigation/sidebars and expands the video + quiz container to 100% of the tab viewport (`Esc` to exit) if a strict single-use LTI frame blocks cross-window loading.
  - Persistent playback speed controls (`−`, `1x`, `1.25x`, `1.5x`, `1.75x`, `2x`, `+`; `0.25x` steps from `0.5x` to `3.0x`) stored in `chrome.storage.local` and enforced across `loadedmetadata`, `play`, and `ratechange`.
  - `CC` caption toggle indicator when `<track>` subtitle/caption tracks are present.
- **Playlist Navigation in Pop-Out Window:** Auto-hiding top hover/focus toolbar with `⏮ Back`, a video selector dropdown (`1/N: Video Title`), `Next ⏭`, live playback speed controls, and caption toggle. Automatically discovers Canvas tab-based playlists (`.enhanceable_content.tabs`), sequential headings + iframes, multiple video iframes, and MediaPlus/Kaltura playlist items.

## Supported Hosts

- Canvas LMS (`https://*.instructure.com/*`, `https://canvas.asu.edu/*`)
- Embedded lecture players (`https://*.asu.edu/*`, `https://*.kaltura.com/*`, `https://*.instructuremedia.com/*`, `https://*.playposit.com/*`, `https://*.panopto.com/*`, `https://*.vimeo.com/*`, `https://*.youtube.com/*`, `https://*.youtube-nocookie.com/*`)

## Installation (Chrome / Brave Developer Mode)

1. Clone or download this repository.
2. Open `chrome://extensions` (in Chrome) or `brave://extensions` (in Brave).
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked** and select this repository folder (the folder containing `manifest.json`).
5. Navigate to any Canvas lecture page (for example, a Canvas lecture playlist on `canvas.asu.edu`).

## Usage

1. Hover over any Canvas lecture video player to reveal the top-right floating pill overlay.
2. Click **⧉ Pop Out** (or click the **Canvas Video Pop-Out** extension toolbar icon) to launch the clean, tileable pop-out window.
3. Use the auto-hiding top bar in the pop-out window to:
   - Switch videos with **⏮ Back**, the **playlist dropdown**, or **Next ⏭** (or `Alt+Left` / `Alt+Right`).
   - Adjust persistent playback speed with **−0.25**, **1x / 1.25x / 1.5x / 1.75x / 2x**, or **+0.25** (or `[` / `]`).
   - Toggle native closed captions with **CC**.
   - Click **⛶ Canvas Zen** (or **⛶ Zen Fit** on the Canvas page) if a strict LTI frame blocks cross-window display.
4. Close the pop-out window anytime — your timestamp and playback speed stay synced.

## Development & Testing

Requires Node.js 22+ (zero runtime or dev dependencies; uses Node's built-in `node:test` runner).

```bash
npm run lint   # Syntax check all JS files + MV3 manifest, icon, and CSP validation
npm test       # Run unit & integration test suites
```

## Project Structure

```text
├── manifest.json            # Manifest V3 extension definition
├── background.js            # MV3 service worker (ephemeral-safe session & window manager)
├── icons/                   # 16×16, 48×48, and 128×128 extension icons
├── scripts/lint.js          # Zero-dependency syntax + MV3 schema & CSP linter
├── src/
│   ├── lib/                 # Pure testable modules (constants, url, speed, playlist, session, messaging)
│   ├── content/             # Shadow DOM floating pill overlay, Zen Fit mode, and content orchestrator
│   └── popout/              # Tileable pop-out window UI (HTML, CSS, JS)
└── test/                    # Automated unit & DOM/messaging integration tests
```
