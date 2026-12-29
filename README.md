# Eurydice

A lightweight, frameless native Windows desktop Spotify client built with **Rust + Tauri v2 + Windows WebView2** and **Spotify's official Web Playback SDK**.

Designed to run alongside official Spotify Desktop at **~4× lower active RAM (~200 MB vs ~842 MB)** and **38.6 MB backgrounded Working Set** with **0% idle CPU** and zero bloat (no Canvas videos, podcasts, audiobooks, Jam/Blend, or AI DJ).

> **✦ [Launch Eurydice Web (Mac / Linux / Windows)](https://shreyas-tayal.github.io/Eurydice/)** — sign in with Spotify Premium (PKCE in Chrome/Firefox/Edge) **or** [**jump straight into the 1-Click Built-in Synth Demo**](https://shreyas-tayal.github.io/Eurydice/?demo=1) (zero login, zero download).

---

## Memory & Performance Benchmarks

Measured on Windows 11 across all processes (host + WebView2 / Chromium helpers) while signed in and streaming 256 kbps AAC:

| Metric | Official Spotify Desktop | **Eurydice** | Savings |
| :--- | :---: | :---: | :---: |
| **Active RAM (Private)** | ~842 MB (8+ Chromium processes) | **~200 MB** | **~76% less RAM** |
| **Backgrounded / Minimized Working Set** | ~790+ MB | **38.6 MB** (10 processes total) | **95% reduction** |
| **Idle CPU** | 1–4% | **0.00%** | Zero background polling |
| **Standalone Release Binary** | ~250+ MB installed | **~10.2 MB** | Native Rust binary |
| **Shuffle / Filter / Stage Likes** | Server round-trips | **< 1 ms** | Zero write API calls |

---

## Try It in 60 Seconds (Windows 10 / 11)

> **Prerequisites:** Windows 10/11 (Edge WebView2 is pre-installed on Windows 11) and a **Spotify Premium** account (including Student).

### 1. Download
Grab the latest **`Eurydice_*_x64-setup.exe`** installer (or **`Eurydice-portable-x64.exe`**) from the [**Releases**](../../releases) page — no Rust, Node.js, or build tools required.

### 2. Try Immediately (No Spotify Account Needed)
Click **✦ Preview Demo Mode (Built-in Synth Audio)** on the launch screen to explore the full UI offline with curated sample playlists, all 7 themes, `<1 ms` Fisher-Yates shuffle, sorting, collapsing banners, Liked Songs staging, taskbar hover controls, and a **built-in procedural Web Audio API synthesizer** that plays distinct ambient/lo-fi chord loops per track.

### 3. Connect Your Free Spotify Developer App (Real 256 kbps AAC Streaming)
Because Spotify's 2026 Developer Policy limits personal apps in Development Mode to 25 allowlisted accounts, Eurydice uses a quick **Bring-Your-Own Client ID** onboarding screen (saved locally in `%LOCALAPPDATA%\Eurydice\settings.json`, never uploaded anywhere):

1. Launch **Eurydice** and click **Open ↗** to open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Click **Create app**, enable **Web API** and **Web Playback SDK**, and paste the exact **Redirect URI** using Eurydice's 1-click **Copy** button:
   ```
   http://127.0.0.1:43821/callback
   ```
   *(Spotify requires `127.0.0.1`, not `localhost`.)*
3. Paste your **Client ID** into Eurydice and click **Sign in with Spotify (PKCE)**.

---

## Key Features

- **Native 256 kbps AAC Streaming + Phone Remote Control:** Uses Windows Edge WebView2's built-in Widevine L3 DRM via the official Spotify Web Playback SDK — counts toward Spotify Wrapped, Recently Played, and stats.fm. Automatically detects when playback moves to your phone or another Spotify Connect device and lets you control it seamlessly (or pull audio back to PC in 1 click).
- **Aggressive Background Hibernate (Win32 Working Set Trimmer):** Zero-dependency Win32 FFI (`CreateToolhelp32Snapshot` + `SetProcessWorkingSetSize`) paired with native Tauri focus/minimize events automatically unmounts off-screen UI DOM bitmaps and trims process working sets down to **~38.6 MB** whenever Eurydice is minimized or unfocused behind other apps — without interrupting audio.
- **Native Windows 11 Polish:**
  - Frameless window with floating translucent glass `— / □ / ×` controls, drag-to-snap, and double-click maximize.
  - Zero-dependency **Win32 COM `ITaskbarList3`** thumbnail hover controls (**Previous / Play-Pause / Next**) and live `<Song> — <Artist>` taskbar hover title even while minimized.
  - **7 Warm Dark Accent Themes** (*Nocturnal Violet*, *Airy Teal*, *Hi-Fi Amber*, *Sky Blue*, *Coral Sunset*, *Monochrome Silver*, *Classic Emerald*), floating rounded panels, custom scrollbars, horizontal scrollable Home shelves, and collapsing cover-art playlist banners.
- **Zero-Glitch Local Fisher-Yates Randomiser:** Randomises playlist order in memory (<1 ms, zero write API calls) with **lazy playback queue syncing** so randomising mid-song never stutters audio, plus 1-click **Restore Original Order**, separate non-destructive Playback Shuffle, multi-column sorting, and Compact/List views.
- **Staged Liked Songs + Batched 2026 API Push:** Pulls your full Spotify Liked Songs library, stages likes/unlikes locally in <1 ms (persisted across restarts), batch-pushes in chunks of 40 via Spotify's 2026 `/v1/me/library` endpoints, and guards window close with a native **Push & Close** prompt if changes are pending.
- **1-Click Algorithmic & Mood Mix Bridge *(Optional, requires Spicetify)*:** Spotify's personal-tier API blocks third-party apps from reading Spotify-owned mixes (`Daylist`, `Discover Weekly`, `Daily Mix 1–6`, Mood mixes). Eurydice includes a companion Spicetify extension (`spicetify/eurydice-mirror.js`) over a nonce-authenticated `127.0.0.1:43822` bridge using 100% native `PlaylistAPI`/`RootlistAPI` calls (zero `429` rate limits), complete with live dynamic Daylist titles, official cover art, organized Spotify folders, a Sync Checklist, and schedule-aware out-of-sync indicators.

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
git tag v0.1.0
git push origin v0.1.0
```
