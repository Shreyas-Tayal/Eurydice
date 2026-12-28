# Featherplay

A lightweight native Windows desktop Spotify client built with **Tauri v2 (Rust + Windows WebView2)** and **Spotify's official Web Playback SDK**, designed to run alongside the official Spotify Desktop app at a fraction of the RAM (~130–180 MB vs ~790 MB) with zero bloat (no Canvas videos, podcasts, audiobooks, Jam/Blend, or AI DJ).

## Features (Milestone 1 — MVP)
- **Single OAuth 2.0 PKCE Login:** Uses your personal Spotify Developer App, a temporary local `127.0.0.1` callback server, and persistent refresh tokens stored in `%LOCALAPPDATA%\Featherplay\auth.json` (outside the git repo).
- **Official Spotify Web Playback SDK + Spotify Connect:** Runs natively via Windows Edge WebView2's built-in Widevine DRM (**256 kbps AAC**). Counts toward Spotify Wrapped, Recently Played, and stats.fm, supports casting from your phone, and leaves zero zombie audio processes on exit.
- **Local Disk Cache + Rate-Limit Safety:** Caches playlists and track metadata locally for instant startup, respects HTTP `429 Retry-After` headers, and strictly streams to speakers (never writes audio files to disk).
- **Local True-Random Fisher-Yates Shuffle:** Randomises playlist order in memory (<1 ms, zero playlist write API calls) without interrupting the currently playing song, preserves every `Date Added` timestamp, and offers a **1-click Restore Original Order** button.
- **Instant Local Fuzzy Search:** `<1 ms` filtering across loaded playlists and tracks (`Ctrl+F`) with zero API calls, plus paginated `/v1/search` catalog lookup (10 items/page to stay within Spotify's Personal tier limits).

## Quick Setup

1. **Create a personal Spotify Developer App**
   - Go to [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) (requires Spotify Premium, including Student plan).
   - Create an app and enable **Web API** and **Web Playback SDK**.
   - Add this exact **Redirect URI** (Spotify requires `127.0.0.1`, not `localhost`):
     ```
     http://127.0.0.1:43821/callback
     ```
   - Copy your **Client ID**.

2. **Configure your Client ID** (choose either option)
   - Paste your Client ID directly into Featherplay's onboarding screen on first launch (saved to `%LOCALAPPDATA%\Featherplay\settings.json`), **or**
   - Copy `.env.example` to `.env` and set `SPOTIFY_CLIENT_ID=...` (`.env` is gitignored).

3. **Run in Development**
   ```powershell
   npm install
   npm run dev
   ```

4. **Build Standalone Windows Installer (`.exe`)**
   ```powershell
   npm run build
   ```

## Roadmap
- **Milestone 2:** 1-click **Refresh Mixes** Spicetify mirror bridge for Daylist / Daily Mixes / Discover Weekly + Artist discography pages.
- **v2:** Synced Lyrics (LRCLIB), DIY Artist Radio (Last.fm `getSimilar`), smooth volume fade transitions, system tray icon, and Windows hardware media keys.
