# Eurydice

A lightweight, frameless native Windows desktop Spotify client built with **Rust + Tauri v2 + Windows WebView2** and **Spotify's official Web Playback SDK**.

Designed to run alongside official Spotify Desktop at **3×–12× lower active RAM** (**212.9 MB GPU / 51.9 MB Low-RAM** vs **631.0 MB** Spotify), **95.2 MB** in Floating Mini-Player Pill Mode, and **23.1 MB** minimized Working Set (**−96%**) with **0.00% idle CPU** and zero bloat (no Canvas videos, podcasts, audiobooks, Jam/Blend, or AI DJ).

> **✦ [Launch Eurydice Web (Mac / Linux / Windows)](https://shreyas-tayal.github.io/Eurydice/)** — sign in with Spotify Premium (PKCE in Chrome/Firefox/Edge) **or** [**jump straight into the 1-Click Built-in Synth Demo**](https://shreyas-tayal.github.io/Eurydice/?demo=1) (zero login, zero download).

---

## Memory & Performance Benchmarks

Measured side-by-side on Windows 11 (12 logical cores, settled idle) summing each app's full process tree (`eurydice.exe` + all child WebView2 processes vs. all `Spotify.exe` processes):

| Mode / Metric | Official Spotify Desktop *(settled)* | **Eurydice (GPU ON)** | **Eurydice (GPU OFF)** | Savings vs. Spotify |
| :--- | :---: | :---: | :---: | :---: |
| **Full Window — Task Mgr RAM (Private WS)** | 631.0 MB | **212.9 MB** | **51.9 MB** | **−66% (GPU) / −92% (Low-RAM)** |
| **Full Window — Total Working Set** | 1,047.7 MB | **335.3 MB** | **109.8 MB** | **−68% (GPU) / −90% (Low-RAM)** |
| **Full Window — Private Commit** | 778.1 MB | **493.2 MB** | **271.3 MB** | **−37% (GPU) / −65% (Low-RAM)** |
| **Floating Mini-Player Pill — Task Mgr RAM / CPU** | *(none)* | **95.2 MB · 0.00% CPU** | — | **−85% RAM · 0% CPU** |
| **Minimized — Task Mgr RAM (Private WS)** | 616.4 MB | **23.1 MB** | **30.8 MB** | **−96% (~27× less RAM)** |
| **Minimized — Settled Idle CPU** | 0.36% open / 0.05% min | **0.00%** | **0.00%** | **Zero idle CPU** |
| **Standalone Release Binary** | ~250+ MB installed | **~10.2 MB** | **~10.2 MB** | Native Rust binary |
| **Shuffle / Filter / Stage Likes** | Server round-trips | **< 1 ms** | **< 1 ms** | Zero write API calls |

---

## Try It in 60 Seconds (Windows 10 / 11)

> **Prerequisites:** Windows 10/11 (Edge WebView2 is pre-installed on Windows 11) and a **Spotify Premium** account (including Student).

### 1. Download
Grab the latest **`Eurydice_*_x64-setup.exe`** installer (or **`Eurydice-portable-x64.exe`**) from the [**Releases**](../../releases) page — no Rust, Node.js, or build tools required.

### 2. Try Immediately (No Spotify Account Needed)
Click **✦ Try Demo** on the launch screen to explore the full UI offline with curated sample playlists, Dark & Light modes across all 7 themes, `<1 ms` Fisher-Yates shuffle, sorting, synced lyrics, right-click playlist editing, and a **built-in procedural Web Audio API synthesizer** that plays distinct ambient/lo-fi chord loops per track.

### 3. Connect Your Free Spotify Developer App (Real 256 kbps AAC Streaming)
Because Spotify's 2026 Developer Policy limits personal apps in Development Mode to 5 allowlisted accounts, Eurydice uses a quick **Bring-Your-Own Client ID** onboarding screen (saved locally in `%LOCALAPPDATA%\Eurydice\settings.json`, never uploaded anywhere):

1. Launch **Eurydice** and click **Open Spotify Dashboard ↗** to open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Click **Create app**, enter any name & description, and paste the exact **Redirect URI** using Eurydice's 1-click **Copy** button:
   ```
   http://127.0.0.1:43821/callback
   ```
   *(Spotify requires `127.0.0.1`, not `localhost`.)*
3. Open your new app, paste its **Client ID** into Eurydice, and click **Sign in with Spotify**.

---

## Key Features

- **Native 256 kbps AAC Streaming + 1-Click Connect & PC Audio Output Switcher:** Uses Windows Edge WebView2's built-in Widevine L3 DRM via the official Spotify Web Playback SDK — counts toward Spotify Wrapped, Recently Played, and stats.fm. Click the device pill in the player bar to switch between Spotify Connect devices (`Devices` tab: PC, phone, speakers) **or** switch your Windows audio output (`Audio Output` tab: Headphones ↔ Speakers via zero-dependency Windows Core Audio COM, auto-refreshing live while open), plus perceptual `^1.8` volume scaling with mouse-wheel fine-tuning and **Repeat Song (`1×` once / `∞` forever)**.
- **Floating Always-On-Top Mini-Player Pill & Study Timer (`P`):** Collapses Eurydice into a compact, neutral, resizable (`78×54` to `320×152`) always-on-top desktop capsule with edge-to-edge album artwork, centered track title, Prev / Play-Pause / Next controls, a seekable hairline progress bar, effortless curved-corner diagonal resizing, click-background-to-expand, visible top-right `×` minimize-to-taskbar, taskbar-only focus expand (never triggered by Snipping Tool screenshots), WebView2 `SetMemoryUsageTargetLevel(LOW)` + Win32 working-set trimming, Windows 11 Snap Layout suppression, and **0.00% idle CPU**. Toggle **Study timer in Mini Pill** in Settings to turn the pill into a wall-clock study timer (`Stopwatch`, `25m`, `45m`, `50m`, `60m`, or custom `1–360m` with a gentle completion chime) over your album art that progressively reveals reset, bold Fredoka bubble-text clock, song title, artist, and music controls as you resize.
- **Aggressive Background Hibernate + GPU Acceleration (Default ON):** Zero-dependency Win32 FFI (`CreateToolhelp32Snapshot` + `SetProcessWorkingSetSize`) paired with native Tauri focus/minimize events unmounts off-screen UI DOM bitmaps and trims physical RAM down to **23.1 MB** whenever minimized — without interrupting audio. Hardware acceleration defaults to **ON** for silky compositing (~200 MB active) with a Settings toggle to switch to ultra-low **51.9 MB** software mode.
- **Dark, Light & Minimal Matte Modes + Unified Hologram Lighting & Movable Drawers:**
  - **7 Accent Themes** (*Nocturnal Violet*, *Airy Teal*, *Hi-Fi Amber*, *Sky Blue*, *Coral Sunset*, *Monochrome Silver*, *Classic Emerald*) in **Dark Mode**, frosted matte **Light Mode**, and distraction-free **Minimal Mode** (toggle off *Ambient lighting & projections* in Settings for crisp theme-matched matte editorial palettes).
  - **Draggable, resizable, light-reactive drawers** for Settings, Sync Checklist, and Add Mood Playlists — move or resize them anywhere across Eurydice and watch their surfaces dynamically catch the live lamps (double-click header to re-dock).
  - Zero-dependency **Win32 COM `ITaskbarList3`** thumbnail hover controls (**Previous / Play-Pause / Next**) and live `<Song> — <Artist>` taskbar hover title even while minimized.
- **Split Now-Playing Focus Stage, Synced Live Lyrics & Sleep Timer:** Press `L` for a 2-column Focus Stage (clickable cover art, synced heart, artist/album links + lyrics-only toggle) with LRCLIB + `lyrics.ovh` synced lyrics, crisp multilingual/Devanagari rendering, an animated SVG musical staff + 1-click sheet music lookup for instrumentals, per-track timing offset (`[` / `]`, persisted via LRU), and a built-in **Sleep Timer** (`15m`, `30m`, `45m`, `60m`, or *End of current track*).
- **Playlist CRUD, Right-Click Context Menus & Queue History:** Create, edit, and delete playlists, right-click any track anywhere for **Play Next**, **Add to Queue**, **Add to Playlist**, **Remove**, **Like/Unlike**, **Go to Artist / Album**, and **Copy Spotify Link**, plus a tabbed **Up Next | History** queue popover (persisting your last 50 played tracks with 1-click replay).
- **Unified Search Tabs, Full Discography View & Power-User Navigation:** Instant switch-on-type live search with `All | Songs | Albums | Artists` tabs and smart best-match ordering; Artist pages with Popular tracks, Liked Songs by artist, New Release spotlight, horizontal Discography shelf + dedicated Spotify-style full **Discography** page (`Songs` / `Grid` + compact Singles list), quick-play hover buttons on album cards (with played albums appearing in **Recently Played**), 1-click Artist Radio, unified Back/Forward history (**Mouse4/Mouse5** & `Alt+←/→`), and full keyboard shortcuts (`Space`, `Ctrl+K`, `Ctrl+F`, `P`, `L`, `Q`, `M`, `S`, `R`, `←/→`, `[ / ]`).
- **Zero-Glitch Local Fisher-Yates Randomiser & Staged Liked Songs:** Randomises playlist order in memory (<1 ms, zero write API calls) with **lazy playback queue syncing** so randomising mid-song never stutters audio, 1-click **Restore Original Order**, DOM row pooling with Fast-Scroll Morph HUD, and staged Liked Songs with batched 2026 `/v1/me/library` pushes and a native **Push & Close** window guard.
- **1-Click Algorithmic & Mood Mix Bridge *(Optional, requires Spicetify)*:** Companion Spicetify extension (`spicetify/eurydice-mirror.js`) over a nonce-authenticated `127.0.0.1:43822` bridge using 100% native `PlaylistAPI`/`RootlistAPI` calls (zero `429` rate limits) to mirror `Daylist`, `Discover Weekly`, `Daily Mix 1–6`, and interactive Mood searches with official cover art, organized folders, a Sync Checklist, and schedule-aware out-of-sync indicators.

---

## Why Windows-Only?

Spotify's official **Web Playback SDK** requires **Widevine DRM**. On Windows, Tauri uses **Edge WebView2**, which ships Widevine L3 natively — enabling direct 256 kbps AAC speaker playback without bundling a ~200 MB Chromium binary. macOS (`WKWebView`) and Linux (`WebKitGTK`) system webviews do not ship Widevine DRM, so Eurydice intentionally focuses on being a rock-solid native Windows client.

---

## Run or Build from Source

Requires **Node.js 20+**, **Rust 1.77+**, and **Visual Studio Build Tools (MSVC C++ workload)**.

```powershell
# 1. Install Tauri CLI
npm install

# 2. (Optional) Pre-configure Client ID via .env instead of the onboarding screen
Copy-Item .env.example .env

# 3. Run in development mode (hot-reloading)
npm run dev

# 4. Run Rust unit tests
cd src-tauri && cargo test

# 5. Build standalone Windows installer (.exe)
npm run build
```

### Publishing a GitHub Release (Maintainers)
Tag a version and push — `.github/workflows/release.yml` automatically runs `cargo test`, builds both the NSIS installer and portable `.exe`, and publishes them to GitHub Releases:

```powershell
git tag v0.2.3
git push origin v0.2.3
```
