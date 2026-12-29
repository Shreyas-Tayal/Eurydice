use crate::auth::AuthManager;
use crate::config::AppPaths;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

const API_BASE: &str = "https://api.spotify.com/v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserProfile {
    pub id: String,
    pub display_name: String,
    pub product: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub owner_name: String,
    pub track_count: u32,
    pub image_url: Option<String>,
    #[serde(default)]
    pub thumb_url: Option<String>,
    pub uri: String,
    pub snapshot_id: String,
    #[serde(default)]
    pub is_mirrored_mix: bool,
    #[serde(default)]
    pub source_uri: Option<String>,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackItem {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub artists: Vec<String>,
    pub artist_ids: Vec<String>,
    pub album_name: String,
    pub album_id: Option<String>,
    pub album_art_url: Option<String>,
    #[serde(default)]
    pub album_thumb_url: Option<String>,
    #[serde(default)]
    pub release_date: Option<String>,
    pub duration_ms: u64,
    pub added_at: Option<String>,
    pub explicit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtistSummary {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub image_url: Option<String>,
    pub genres: Vec<String>,
    pub followers: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumSummary {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub album_type: String,
    pub release_date: Option<String>,
    pub total_tracks: u32,
    pub image_url: Option<String>,
    pub artists: Vec<String>,
    pub artist_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtistDetail {
    pub artist: ArtistSummary,
    #[serde(default)]
    pub top_tracks: Vec<TrackItem>,
    #[serde(default)]
    pub liked_tracks: Vec<TrackItem>,
    pub albums: Vec<AlbumSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumDetail {
    pub album: AlbumSummary,
    pub tracks: Vec<TrackItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResults {
    pub tracks: Vec<TrackItem>,
    pub albums: Vec<AlbumSummary>,
    pub artists: Vec<ArtistSummary>,
    pub playlists: Vec<PlaylistSummary>,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemotePlaybackState {
    pub is_playing: bool,
    pub progress_ms: u64,
    pub device_id: Option<String>,
    pub device_name: String,
    pub device_type: String,
    pub volume_percent: Option<u8>,
    pub track: Option<TrackItem>,
}

#[derive(Debug, Clone)]
pub struct SpotifyApi {
    http: reqwest::Client,
    auth: AuthManager,
    paths: AppPaths,
}

impl SpotifyApi {
    pub fn new(auth: AuthManager, paths: AppPaths) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .expect("Failed building Spotify API HTTP client");

        Self { http, auth, paths }
    }

    /// Executes a GET request with automatic 401 refresh and HTTP 429 Retry-After handling.
    async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        url: &str,
        client_id: &str,
    ) -> Result<T, String> {
        let mut refreshed_once = false;
        let mut retries_429 = 0u8;

        loop {
            let token = self.auth.get_valid_access_token(client_id).await?;
            let resp = self
                .http
                .get(url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(|e| format!("Network error calling Spotify API: {e}"))?;

            match resp.status() {
                StatusCode::OK => {
                    return resp
                        .json::<T>()
                        .await
                        .map_err(|e| format!("Failed decoding Spotify response: {e}"));
                }
                StatusCode::UNAUTHORIZED if !refreshed_once => {
                    refreshed_once = true;
                    self.auth.refresh_access_token(client_id).await?;
                    continue;
                }
                StatusCode::TOO_MANY_REQUESTS if retries_429 < 3 => {
                    retries_429 += 1;
                    let wait_secs = parse_retry_after(resp.headers())
                        .unwrap_or(2u64.pow(retries_429 as u32))
                        .min(30);
                    log::warn!("Spotify API 429 rate limit — respecting Retry-After: {wait_secs}s");
                    tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                    continue;
                }
                status => {
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("Spotify API error {status}: {body}"));
                }
            }
        }
    }

    /// Executes a PUT request with JSON body, automatic 401 refresh, and HTTP 429 Retry-After handling.
    async fn put_json<B: Serialize>(
        &self,
        url: &str,
        body: &B,
        client_id: &str,
    ) -> Result<(), String> {
        let mut refreshed_once = false;
        let mut retries_429 = 0u8;

        loop {
            let token = self.auth.get_valid_access_token(client_id).await?;
            let resp = self
                .http
                .put(url)
                .bearer_auth(&token)
                .json(body)
                .send()
                .await
                .map_err(|e| format!("Network error calling Spotify API: {e}"))?;

            match resp.status() {
                StatusCode::OK | StatusCode::ACCEPTED | StatusCode::NO_CONTENT => return Ok(()),
                StatusCode::UNAUTHORIZED if !refreshed_once => {
                    refreshed_once = true;
                    self.auth.refresh_access_token(client_id).await?;
                    continue;
                }
                StatusCode::TOO_MANY_REQUESTS if retries_429 < 3 => {
                    retries_429 += 1;
                    let wait_secs = parse_retry_after(resp.headers())
                        .unwrap_or(2u64.pow(retries_429 as u32))
                        .min(30);
                    log::warn!("Spotify API 429 rate limit — respecting Retry-After: {wait_secs}s");
                    tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                    continue;
                }
                status => {
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("Spotify playback API error {status}: {body}"));
                }
            }
        }
    }

    /// Executes a PUT or DELETE request without a JSON body (used by Spotify 2026 `/v1/me/library?uris=...`),
    /// with automatic 401 refresh and HTTP 429 Retry-After handling.
    async fn send_empty_request(
        &self,
        method: reqwest::Method,
        url: &str,
        client_id: &str,
    ) -> Result<(), String> {
        let mut refreshed_once = false;
        let mut retries_429 = 0u8;

        loop {
            let token = self.auth.get_valid_access_token(client_id).await?;
            let resp = self
                .http
                .request(method.clone(), url)
                .bearer_auth(&token)
                .header(reqwest::header::CONTENT_LENGTH, "0")
                .send()
                .await
                .map_err(|e| format!("Network error calling Spotify API: {e}"))?;

            match resp.status() {
                StatusCode::OK | StatusCode::ACCEPTED | StatusCode::NO_CONTENT => return Ok(()),
                StatusCode::UNAUTHORIZED if !refreshed_once => {
                    refreshed_once = true;
                    self.auth.refresh_access_token(client_id).await?;
                    continue;
                }
                StatusCode::FORBIDDEN => {
                    let body = resp.text().await.unwrap_or_default();
                    if body.to_lowercase().contains("scope") {
                        return Err(
                            "Missing Spotify 'user-library-modify' permission — click Sign Out and Sign In once to enable pushing Liked Songs."
                                .to_string(),
                        );
                    }
                    return Err(format!("Spotify API error 403 Forbidden: {body}"));
                }
                StatusCode::TOO_MANY_REQUESTS if retries_429 < 3 => {
                    retries_429 += 1;
                    let wait_secs = parse_retry_after(resp.headers())
                        .unwrap_or(2u64.pow(retries_429 as u32))
                        .min(30);
                    log::warn!("Spotify API 429 rate limit — respecting Retry-After: {wait_secs}s");
                    tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                    continue;
                }
                status => {
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("Spotify library API error {status}: {body}"));
                }
            }
        }
    }

    /// Pushes batched local Liked Songs additions (`add_uris`) and removals (`remove_uris`)
    /// using Spotify's 2026 `/v1/me/library?uris=...` endpoint (max 40 URIs per request),
    /// then refreshes the local `liked_songs.json` cache from Spotify.
    pub async fn push_liked_changes(
        &self,
        client_id: &str,
        add_uris: Vec<String>,
        remove_uris: Vec<String>,
    ) -> Result<Vec<TrackItem>, String> {
        let valid_adds: Vec<String> = add_uris
            .into_iter()
            .filter(|u| u.starts_with("spotify:track:"))
            .collect();
        let valid_removes: Vec<String> = remove_uris
            .into_iter()
            .filter(|u| u.starts_with("spotify:track:"))
            .collect();

        for chunk in valid_adds.chunks(40) {
            let joined = chunk.join(",");
            let mut url = url::Url::parse(&format!("{API_BASE}/me/library"))
                .map_err(|e| format!("Invalid library URL: {e}"))?;
            url.query_pairs_mut().append_pair("uris", &joined);
            self.send_empty_request(reqwest::Method::PUT, url.as_str(), client_id)
                .await?;
        }

        for chunk in valid_removes.chunks(40) {
            let joined = chunk.join(",");
            let mut url = url::Url::parse(&format!("{API_BASE}/me/library"))
                .map_err(|e| format!("Invalid library URL: {e}"))?;
            url.query_pairs_mut().append_pair("uris", &joined);
            self.send_empty_request(reqwest::Method::DELETE, url.as_str(), client_id)
                .await?;
        }

        // Pull fresh Liked Songs from Spotify so local cache reflects server truth
        self.get_liked_songs(client_id, true).await
    }

    /// Starts playback of an explicit ordered/shuffled list of track URIs on the target device
    /// (either Eurydice's Web Playback SDK device OR a remote Spotify Connect device like your phone).
    pub async fn start_playback(
        &self,
        client_id: &str,
        device_id: Option<&str>,
        track_uris: Vec<String>,
        start_index: usize,
        position_ms: u32,
    ) -> Result<(), String> {
        let valid_uris: Vec<String> = track_uris
            .into_iter()
            .filter(|u| u.starts_with("spotify:track:"))
            .collect();
        if valid_uris.is_empty() {
            return Err("No playable Spotify track URIs provided.".to_string());
        }

        let clamped_idx = start_index.min(valid_uris.len() - 1);
        // Window around the selected track (max 100 URIs) to stay well within Spotify's payload limits
        let window_start = clamped_idx.saturating_sub(15);
        let window_end = (window_start + 100).min(valid_uris.len());
        let windowed = valid_uris[window_start..window_end].to_vec();
        let relative_idx = clamped_idx - window_start;

        let mut url = url::Url::parse(&format!("{API_BASE}/me/player/play"))
            .map_err(|e| format!("Invalid play URL: {e}"))?;
        if let Some(dev) = device_id.filter(|d| !d.trim().is_empty()) {
            url.query_pairs_mut().append_pair("device_id", dev);
        }

        let payload = serde_json::json!({
            "uris": windowed,
            "offset": { "position": relative_idx },
            "position_ms": position_ms,
        });

        self.put_json(url.as_str(), &payload, client_id).await
    }

    /// Reads the current Spotify Connect playback state (used when audio is playing on another device like your phone).
    pub async fn get_remote_playback_state(
        &self,
        client_id: &str,
    ) -> Result<Option<RemotePlaybackState>, String> {
        let mut refreshed_once = false;
        let mut retries_429 = 0u8;

        loop {
            let token = self.auth.get_valid_access_token(client_id).await?;
            let resp = self
                .http
                .get(format!("{API_BASE}/me/player"))
                .bearer_auth(&token)
                .send()
                .await
                .map_err(|e| format!("Network error calling Spotify API: {e}"))?;

            match resp.status() {
                StatusCode::NO_CONTENT => return Ok(None),
                StatusCode::OK => {
                    let raw = resp
                        .json::<RawPlaybackState>()
                        .await
                        .map_err(|e| format!("Failed decoding playback state: {e}"))?;
                    let device = raw.device;
                    let track = raw.item.and_then(|t| t.into_track_item(None));
                    return Ok(Some(RemotePlaybackState {
                        is_playing: raw.is_playing.unwrap_or(false),
                        progress_ms: raw.progress_ms.unwrap_or(0),
                        device_id: device.as_ref().and_then(|d| d.id.clone()),
                        device_name: device
                            .as_ref()
                            .and_then(|d| d.name.clone())
                            .unwrap_or_else(|| "Another Device".to_string()),
                        device_type: device
                            .as_ref()
                            .and_then(|d| d.device_type.clone())
                            .unwrap_or_else(|| "Device".to_string()),
                        volume_percent: device.and_then(|d| d.volume_percent),
                        track,
                    }));
                }
                StatusCode::UNAUTHORIZED if !refreshed_once => {
                    refreshed_once = true;
                    self.auth.refresh_access_token(client_id).await?;
                    continue;
                }
                StatusCode::TOO_MANY_REQUESTS if retries_429 < 2 => {
                    retries_429 += 1;
                    let wait_secs = parse_retry_after(resp.headers()).unwrap_or(3).min(15);
                    tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                    continue;
                }
                status => {
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("Spotify player state error {status}: {body}"));
                }
            }
        }
    }

    /// Sends a Spotify Connect remote playback command (`play`, `pause`, `next`, `previous`, `seek`, `volume`)
    /// to the active device (or a specific `device_id`).
    pub async fn remote_player_command(
        &self,
        client_id: &str,
        action: &str,
        value: Option<u64>,
        device_id: Option<&str>,
    ) -> Result<(), String> {
        let (method, path, extra_param): (reqwest::Method, &str, Option<(&str, String)>) =
            match action {
                "play" => (reqwest::Method::PUT, "me/player/play", None),
                "pause" => (reqwest::Method::PUT, "me/player/pause", None),
                "next" => (reqwest::Method::POST, "me/player/next", None),
                "previous" => (reqwest::Method::POST, "me/player/previous", None),
                "seek" => (
                    reqwest::Method::PUT,
                    "me/player/seek",
                    Some(("position_ms", value.unwrap_or(0).to_string())),
                ),
                "volume" => (
                    reqwest::Method::PUT,
                    "me/player/volume",
                    Some(("volume_percent", value.unwrap_or(80).min(100).to_string())),
                ),
                "repeat_off" => (
                    reqwest::Method::PUT,
                    "me/player/repeat",
                    Some(("state", "off".to_string())),
                ),
                "repeat_context" => (
                    reqwest::Method::PUT,
                    "me/player/repeat",
                    Some(("state", "context".to_string())),
                ),
                "repeat_track" => (
                    reqwest::Method::PUT,
                    "me/player/repeat",
                    Some(("state", "track".to_string())),
                ),
                _ => return Err(format!("Unknown remote playback action: {action}")),
            };

        let mut url = url::Url::parse(&format!("{API_BASE}/{path}"))
            .map_err(|e| format!("Invalid player URL: {e}"))?;
        if let Some((k, v)) = extra_param {
            url.query_pairs_mut().append_pair(k, &v);
        }
        if let Some(dev) = device_id.filter(|d| !d.trim().is_empty()) {
            url.query_pairs_mut().append_pair("device_id", dev);
        }

        self.send_empty_request(method, url.as_str(), client_id)
            .await
    }

    /// Transfers active Spotify Connect playback to this Eurydice device.
    pub async fn transfer_playback(
        &self,
        client_id: &str,
        device_id: &str,
        play: bool,
    ) -> Result<(), String> {
        let payload = serde_json::json!({
            "device_ids": [device_id],
            "play": play,
        });
        self.put_json(&format!("{API_BASE}/me/player"), &payload, client_id)
            .await
    }

    pub async fn get_current_user(&self, client_id: &str) -> Result<UserProfile, String> {
        let raw: RawUserProfile = self.get_json(&format!("{API_BASE}/me"), client_id).await?;
        let profile = UserProfile {
            id: raw.id.clone(),
            display_name: raw.display_name.unwrap_or(raw.id),
            product: raw.product,
            avatar_url: raw.images.and_then(|imgs| imgs.into_iter().next()).map(|i| i.url),
        };
        let _ = self.write_cache("user_profile.json", &profile);
        Ok(profile)
    }

    pub fn get_cached_user(&self) -> Option<UserProfile> {
        self.read_cache("user_profile.json")
    }

    pub async fn get_playlists(
        &self,
        client_id: &str,
        force_refresh: bool,
    ) -> Result<Vec<PlaylistSummary>, String> {
        let mix_meta = crate::mixes_bridge::load_mix_meta();

        let mut playlists = if !force_refresh {
            if let Some(cached) = self.read_cache::<Vec<PlaylistSummary>>("playlists.json") {
                cached
            } else {
                self.fetch_playlists_remote(client_id).await?
            }
        } else {
            self.fetch_playlists_remote(client_id).await?
        };

        // Build fast lookup by exact mirror_id (so mirrors without "(Mirror)" suffix are always identified safely)
        let mut meta_by_id = std::collections::HashMap::new();
        for meta in mix_meta.values() {
            if let Some(ref mid) = meta.mirror_id {
                meta_by_id.insert(mid.as_str(), meta);
            }
        }

        // Apply official Spotify mix covers, source URIs, last_synced_at & track counts
        for pl in &mut playlists {
            let raw_lower = pl.name.trim().to_lowercase();
            let ends_mirror = raw_lower.ends_with("(mirror)");
            let clean_key = crate::mixes_bridge::normalize_mix_key(&pl.name);

            let matched_meta = meta_by_id
                .get(pl.id.as_str())
                .copied()
                .or_else(|| {
                    // Only match by name if it ends with "(Mirror)" OR if mix_meta has an entry
                    // without a conflicting mirror_id (prevents ever colliding with personal playlists)
                    mix_meta.get(&clean_key).filter(|m| {
                        ends_mirror || m.mirror_id.as_deref().map_or(true, |id| id == pl.id)
                    })
                });

            if let Some(meta) = matched_meta {
                pl.is_mirrored_mix = true;
                pl.source_uri = meta.source_uri.clone();
                pl.last_synced_at = meta.last_synced_at;
                if let Some(ref display) = meta.display_name {
                    pl.name = display.clone();
                }
                if let Some(ref cover) = meta.cover_url {
                    pl.image_url = Some(cover.clone());
                    pl.thumb_url = Some(cover.clone());
                }
                if pl.track_count == 0 {
                    if let Some(count) = meta.track_count {
                        pl.track_count = count;
                    }
                }
            } else if ends_mirror {
                pl.is_mirrored_mix = true;
            }

            // Never display "(Mirror)" in playlist titles inside Eurydice
            if pl.is_mirrored_mix {
                pl.name = crate::mixes_bridge::strip_mirror_suffix(&pl.name);
            }

            if pl.track_count == 0 {
                let cache_name = format!("playlist_{}.json", sanitize_filename(&pl.id));
                if let Some(tracks) = self.read_cache::<Vec<TrackItem>>(&cache_name) {
                    if !tracks.is_empty() {
                        pl.track_count = tracks.len() as u32;
                    }
                }
            }
        }

        Ok(playlists)
    }

    async fn fetch_playlists_remote(&self, client_id: &str) -> Result<Vec<PlaylistSummary>, String> {
        let mut playlists = Vec::new();
        let mut next_url = Some(format!("{API_BASE}/me/playlists?limit=50"));

        while let Some(url) = next_url {
            let page: RawPage<RawPlaylist> = self.get_json(&url, client_id).await?;
            for item in page.items.into_iter().flatten() {
                playlists.push(item.into_summary());
            }
            next_url = page.next;
        }

        let _ = self.write_cache("playlists.json", &playlists);
        Ok(playlists)
    }

    pub async fn get_playlist_tracks(
        &self,
        client_id: &str,
        playlist_id: &str,
        force_refresh: bool,
    ) -> Result<Vec<TrackItem>, String> {
        let cache_name = format!("playlist_{}.json", sanitize_filename(playlist_id));
        if !force_refresh {
            if let Some(cached) = self.read_cache::<Vec<TrackItem>>(&cache_name) {
                // Never get stuck on a stale empty cached playlist — re-fetch if 0 tracks
                if !cached.is_empty() {
                    return Ok(cached);
                }
            }
        }

        // Spotify Web API 2026 uses /items; gracefully fall back to /tracks if needed.
        let primary_url = format!("{API_BASE}/playlists/{playlist_id}/items?limit=100");
        let fallback_url = format!("{API_BASE}/playlists/{playlist_id}/tracks?limit=100");

        let first_page: RawPage<RawPlaylistTrackEntry> =
            match self.get_json(&primary_url, client_id).await {
                Ok(page) => page,
                Err(err) if err.contains("404") => self.get_json(&fallback_url, client_id).await?,
                Err(err) => return Err(err),
            };

        let mut tracks = Vec::new();
        collect_playlist_entries(first_page.items, &mut tracks);

        let mut next_url = first_page.next;
        while let Some(url) = next_url {
            let page: RawPage<RawPlaylistTrackEntry> = self.get_json(&url, client_id).await?;
            collect_playlist_entries(page.items, &mut tracks);
            next_url = page.next;
        }

        let _ = self.write_cache(&cache_name, &tracks);
        Ok(tracks)
    }

    pub async fn get_liked_songs(
        &self,
        client_id: &str,
        force_refresh: bool,
    ) -> Result<Vec<TrackItem>, String> {
        if !force_refresh {
            if let Some(cached) = self.read_cache::<Vec<TrackItem>>("liked_songs.json") {
                return Ok(cached);
            }
        }

        let mut tracks = Vec::new();
        let mut next_url = Some(format!("{API_BASE}/me/tracks?limit=50"));
        let mut pages = 0u32;

        while let Some(url) = next_url {
            let page: RawPage<RawSavedTrackEntry> = self.get_json(&url, client_id).await?;
            for entry in page.items.into_iter().flatten() {
                if let Some(track) = entry.track.into_track_item(entry.added_at) {
                    tracks.push(track);
                }
            }
            next_url = page.next;
            pages += 1;
            // Generous cap (200 pages = 10,000 tracks) to pull full Liked Songs safely
            if pages >= 200 {
                break;
            }
        }

        let _ = self.write_cache("liked_songs.json", &tracks);
        Ok(tracks)
    }

    /// Lightweight URI-only lookup for Liked Songs (avoids sending full TrackItem objects over IPC at startup).
    pub async fn get_liked_uris(
        &self,
        client_id: &str,
        force_refresh: bool,
    ) -> Result<Vec<String>, String> {
        let tracks = self.get_liked_songs(client_id, force_refresh).await?;
        Ok(tracks.into_iter().map(|t| t.uri).collect())
    }

    /// Respects Spotify Personal-tier limit: max 10 results per type per request, with offset pagination.
    pub async fn search(
        &self,
        client_id: &str,
        query: &str,
        offset: u32,
    ) -> Result<SearchResults, String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(SearchResults {
                tracks: vec![],
                albums: vec![],
                artists: vec![],
                playlists: vec![],
                offset: 0,
                limit: 10,
            });
        }

        let mut url = url::Url::parse(&format!("{API_BASE}/search"))
            .map_err(|e| format!("Invalid search URL: {e}"))?;
        url.query_pairs_mut()
            .append_pair("q", trimmed)
            .append_pair("type", "track,album,artist,playlist")
            .append_pair("limit", "10")
            .append_pair("offset", &offset.to_string());

        let raw: RawSearchResponse = self.get_json(url.as_str(), client_id).await?;

        let tracks = raw
            .tracks
            .map(|p| {
                p.items
                    .into_iter()
                    .flatten()
                    .filter_map(|t| t.into_track_item(None))
                    .collect()
            })
            .unwrap_or_default();

        let albums = raw
            .albums
            .map(|p| {
                p.items
                    .into_iter()
                    .flatten()
                    .filter_map(|a| a.into_summary())
                    .collect()
            })
            .unwrap_or_default();

        let artists = raw
            .artists
            .map(|p| {
                p.items
                    .into_iter()
                    .flatten()
                    .filter_map(|a| a.into_summary())
                    .collect()
            })
            .unwrap_or_default();

        let playlists = raw
            .playlists
            .map(|p| {
                p.items
                    .into_iter()
                    .flatten()
                    .map(|pl| pl.into_summary())
                    .collect()
            })
            .unwrap_or_default();

        Ok(SearchResults {
            tracks,
            albums,
            artists,
            playlists,
            offset,
            limit: 10,
        })
    }

    fn get_cached_liked_by_artist(&self, artist_id: &str, artist_name: &str) -> Vec<TrackItem> {
        let Some(all_liked) = self.read_cache::<Vec<TrackItem>>("liked_songs.json") else {
            return Vec::new();
        };
        let target_name = artist_name.trim().to_lowercase();
        all_liked
            .into_iter()
            .filter(|t| {
                t.artist_ids.iter().any(|id| id == artist_id)
                    || (!target_name.is_empty()
                        && t.artists.iter().any(|a| a.trim().to_lowercase() == target_name))
            })
            .collect()
    }

    async fn search_tracks_for_artist(
        &self,
        client_id: &str,
        query: &str,
        artist_id: &str,
        artist_name_low: &str,
        offset: u32,
    ) -> Vec<TrackItem> {
        let offset_str = offset.to_string();
        let Ok(url) = reqwest::Url::parse_with_params(
            &format!("{API_BASE}/search"),
            &[
                ("q", query),
                ("type", "track"),
                ("limit", "10"),
                ("offset", offset_str.as_str()),
            ],
        ) else {
            return Vec::new();
        };

        let Ok(raw) = self
            .get_json::<RawSearchResponse>(url.as_str(), client_id)
            .await
        else {
            return Vec::new();
        };

        raw.tracks
            .map(|p| p.items)
            .unwrap_or_default()
            .into_iter()
            .flatten()
            .filter_map(|t| t.into_track_item(None))
            .filter(|t| {
                t.artist_ids.iter().any(|id| id == artist_id)
                    || (!artist_name_low.is_empty()
                        && t.artists
                            .iter()
                            .any(|a| a.trim().to_lowercase() == artist_name_low))
            })
            .collect()
    }

    async fn fetch_artist_top_tracks(
        &self,
        client_id: &str,
        artist_id: &str,
        artist_name: &str,
    ) -> Vec<TrackItem> {
        // 1. Try Spotify's native /artists/{id}/top-tracks?market=from_token first
        for endpoint in [
            format!("{API_BASE}/artists/{artist_id}/top-tracks?market=from_token"),
            format!("{API_BASE}/artists/{artist_id}/top-tracks"),
        ] {
            if let Ok(raw) = self.get_json::<RawTopTracksResponse>(&endpoint, client_id).await {
                let mut seen = std::collections::HashSet::new();
                let tracks: Vec<TrackItem> = raw
                    .tracks
                    .into_iter()
                    .filter_map(|t| t.into_track_item(None))
                    .filter(|t| seen.insert(t.uri.clone()))
                    .take(10)
                    .collect();
                if !tracks.is_empty() {
                    return tracks;
                }
            }
        }

        // 2. Fallback via /v1/search (always allowed on 2026 personal-tier API, sorted by Spotify popularity).
        //    Plain artist name (no quotes) is far more reliable than `artist:"..."` for single-word names like "Muse".
        let cleaned = artist_name.replace('"', "").trim().to_string();
        if cleaned.is_empty() {
            return Vec::new();
        }
        let target_low = cleaned.to_lowercase();
        let mut results: Vec<TrackItem> = Vec::new();
        let mut seen_names = std::collections::HashSet::new();

        fn push_unique(
            results: &mut Vec<TrackItem>,
            seen_names: &mut std::collections::HashSet<String>,
            batch: Vec<TrackItem>,
        ) {
            for t in batch {
                if results.len() >= 10 {
                    break;
                }
                let key = t.name.trim().to_lowercase();
                if seen_names.insert(key) {
                    results.push(t);
                }
            }
        }

        // Pass A: plain artist name query (page 1 & page 2 if needed)
        let batch1 = self
            .search_tracks_for_artist(client_id, &cleaned, artist_id, &target_low, 0)
            .await;
        push_unique(&mut results, &mut seen_names, batch1);

        if results.len() < 8 {
            let batch2 = self
                .search_tracks_for_artist(client_id, &cleaned, artist_id, &target_low, 10)
                .await;
            push_unique(&mut results, &mut seen_names, batch2);
        }

        // Pass B: unquoted `artist:<name>` filter if plain search still returned < 6 matches
        if results.len() < 6 {
            let field_q = format!("artist:{cleaned}");
            let batch3 = self
                .search_tracks_for_artist(client_id, &field_q, artist_id, &target_low, 0)
                .await;
            push_unique(&mut results, &mut seen_names, batch3);
        }

        results
    }

    /// Fetches artist profile, popular tracks, liked songs by this artist, and discography.
    pub async fn get_artist_detail(
        &self,
        client_id: &str,
        artist_id: &str,
    ) -> Result<ArtistDetail, String> {
        let cache_name = format!("artist_v2_{}.json", sanitize_filename(artist_id));
        if let Some(mut cached) = self.read_cache::<ArtistDetail>(&cache_name) {
            // Self-heal if an older cache entry saved empty top_tracks
            if cached.top_tracks.is_empty() && !cached.albums.is_empty() {
                let fresh_top = self
                    .fetch_artist_top_tracks(client_id, &cached.artist.id, &cached.artist.name)
                    .await;
                if !fresh_top.is_empty() {
                    cached.top_tracks = fresh_top;
                    let mut to_save = cached.clone();
                    to_save.liked_tracks = Vec::new();
                    let _ = self.write_cache(&cache_name, &to_save);
                }
            }
            cached.liked_tracks =
                self.get_cached_liked_by_artist(&cached.artist.id, &cached.artist.name);
            return Ok(cached);
        }

        let raw_artist: RawArtistFull = self
            .get_json(&format!("{API_BASE}/artists/{artist_id}"), client_id)
            .await?;
        let artist = raw_artist
            .into_summary()
            .ok_or_else(|| "Invalid artist payload from Spotify.".to_string())?;

        let top_tracks = self
            .fetch_artist_top_tracks(client_id, &artist.id, &artist.name)
            .await;

        // Spotify Personal-tier caps /artists/{id}/albums at limit=10 per request; paginate cleanly.
        let mut seen = std::collections::HashSet::new();
        let mut albums = Vec::new();
        let mut next_url = Some(format!(
            "{API_BASE}/artists/{artist_id}/albums?include_groups=album,single&limit=10"
        ));
        let mut pages = 0u32;

        while let Some(url) = next_url {
            let raw_albums: RawPage<RawAlbum> = self.get_json(&url, client_id).await?;
            for raw_alb in raw_albums.items.into_iter().flatten() {
                if let Some(summary) = raw_alb.into_summary() {
                    let dedup_key = format!(
                        "{}|{}",
                        summary.name.to_lowercase(),
                        summary.release_date.as_deref().unwrap_or("")
                    );
                    if seen.insert(dedup_key) {
                        albums.push(summary);
                    }
                }
            }
            next_url = raw_albums.next;
            pages += 1;
            if pages >= 5 {
                break;
            }
        }

        // Sort newest release first
        albums.sort_by(|a, b| b.release_date.cmp(&a.release_date));

        let cacheable = ArtistDetail {
            artist: artist.clone(),
            top_tracks: top_tracks.clone(),
            liked_tracks: Vec::new(),
            albums: albums.clone(),
        };
        let _ = self.write_cache(&cache_name, &cacheable);

        let liked_tracks = self.get_cached_liked_by_artist(&artist.id, &artist.name);
        Ok(ArtistDetail {
            artist,
            top_tracks,
            liked_tracks,
            albums,
        })
    }

    /// Fetches full album metadata and its complete tracklist.
    pub async fn get_album_detail(
        &self,
        client_id: &str,
        album_id: &str,
    ) -> Result<AlbumDetail, String> {
        let cache_name = format!("album_{}.json", sanitize_filename(album_id));
        if let Some(cached) = self.read_cache::<AlbumDetail>(&cache_name) {
            return Ok(cached);
        }

        let raw: RawAlbumFull = self
            .get_json(&format!("{API_BASE}/albums/{album_id}"), client_id)
            .await?;

        let album_art = raw
            .images
            .as_ref()
            .and_then(|imgs| imgs.first())
            .map(|i| i.url.clone());
        let album_thumb = raw
            .images
            .as_ref()
            .and_then(|imgs| imgs.last())
            .map(|i| i.url.clone());
        let album_artists_vec = raw.artists.clone().unwrap_or_default();
        let album = AlbumSummary {
            id: raw.id.clone(),
            uri: raw.uri.clone(),
            name: raw.name.clone(),
            album_type: raw.album_type.unwrap_or_else(|| "album".to_string()),
            release_date: raw.release_date.clone(),
            total_tracks: raw.total_tracks.unwrap_or(0),
            image_url: album_art.clone(),
            artists: album_artists_vec.iter().map(|a| a.name.clone()).collect(),
            artist_ids: album_artists_vec.into_iter().filter_map(|a| a.id).collect(),
        };

        let mut tracks = Vec::new();
        if let Some(page) = raw.tracks {
            for t in page.items.into_iter().flatten() {
                if let Some(mut item) = t.into_track_item(None) {
                    item.album_name = album.name.clone();
                    item.album_id = Some(album.id.clone());
                    item.album_art_url = album_art.clone();
                    item.album_thumb_url = album_thumb.clone();
                    item.release_date = album.release_date.clone();
                    tracks.push(item);
                }
            }
        }

        let detail = AlbumDetail { album, tracks };
        let _ = self.write_cache(&cache_name, &detail);
        Ok(detail)
    }

    fn cache_path(&self, name: &str) -> PathBuf {
        self.paths.cache_dir.join(name)
    }

    fn read_cache<T: for<'de> Deserialize<'de>>(&self, name: &str) -> Option<T> {
        let content = fs::read_to_string(self.cache_path(name)).ok()?;
        serde_json::from_str(&content).ok()
    }

    fn write_cache<T: Serialize>(&self, name: &str, value: &T) -> Result<(), String> {
        let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
        fs::write(self.cache_path(name), json).map_err(|e| e.to_string())
    }

    pub fn clear_cache(&self) -> Result<(), String> {
        if let Ok(entries) = fs::read_dir(&self.paths.cache_dir) {
            for entry in entries.flatten() {
                let _ = fs::remove_file(entry.path());
            }
        }
        Ok(())
    }
}

fn parse_retry_after(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
}

fn sanitize_filename(input: &str) -> String {
    input
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

fn collect_playlist_entries(items: Vec<Option<RawPlaylistTrackEntry>>, out: &mut Vec<TrackItem>) {
    for entry in items.into_iter().flatten() {
        if entry.is_local.unwrap_or(false) {
            continue;
        }
        if let Some(raw_track) = entry.track {
            if let Some(item) = raw_track.into_track_item(entry.added_at) {
                out.push(item);
            }
        }
    }
}

// --- Raw Spotify Web API Deserialization Models ---

#[derive(Debug, Deserialize)]
struct RawPlaybackDevice {
    id: Option<String>,
    name: Option<String>,
    #[serde(rename = "type")]
    device_type: Option<String>,
    volume_percent: Option<u8>,
}

#[derive(Debug, Deserialize)]
struct RawPlaybackState {
    is_playing: Option<bool>,
    progress_ms: Option<u64>,
    device: Option<RawPlaybackDevice>,
    item: Option<RawTrack>,
}

#[derive(Debug, Deserialize)]
struct RawImage {
    url: String,
}

#[derive(Debug, Deserialize)]
struct RawUserProfile {
    id: String,
    display_name: Option<String>,
    product: Option<String>,
    images: Option<Vec<RawImage>>,
}

#[derive(Debug, Deserialize)]
struct RawPage<T> {
    items: Vec<Option<T>>,
    next: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawOwner {
    display_name: Option<String>,
    id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawTrackCount {
    total: u32,
}

#[derive(Debug, Deserialize)]
struct RawPlaylist {
    id: String,
    name: String,
    description: Option<String>,
    owner: Option<RawOwner>,
    #[serde(alias = "items")]
    tracks: Option<RawTrackCount>,
    images: Option<Vec<RawImage>>,
    uri: String,
    snapshot_id: Option<String>,
}

impl RawPlaylist {
    fn into_summary(self) -> PlaylistSummary {
        let owner_name = self
            .owner
            .and_then(|o| o.display_name.or(o.id))
            .unwrap_or_else(|| "Spotify".to_string());
        let (image_url, thumb_url) = match self.images {
            Some(imgs) if !imgs.is_empty() => {
                let first = imgs.first().map(|i| i.url.clone());
                let last = imgs.last().map(|i| i.url.clone());
                (first, last)
            }
            _ => (None, None),
        };
        PlaylistSummary {
            id: self.id,
            name: self.name,
            description: self.description.unwrap_or_default(),
            owner_name,
            track_count: self.tracks.map(|t| t.total).unwrap_or(0),
            image_url,
            thumb_url,
            uri: self.uri,
            snapshot_id: self.snapshot_id.unwrap_or_default(),
            is_mirrored_mix: false,
            source_uri: None,
            last_synced_at: None,
        }
    }
}

#[derive(Debug, Deserialize)]
struct RawPlaylistTrackEntry {
    added_at: Option<String>,
    is_local: Option<bool>,
    #[serde(alias = "item")]
    track: Option<RawTrack>,
}

#[derive(Debug, Deserialize)]
struct RawSavedTrackEntry {
    added_at: Option<String>,
    track: RawTrack,
}

#[derive(Debug, Clone, Deserialize)]
struct RawArtist {
    id: Option<String>,
    name: String,
}

#[derive(Debug, Deserialize)]
struct RawFollowers {
    total: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct RawArtistFull {
    id: Option<String>,
    uri: Option<String>,
    name: Option<String>,
    images: Option<Vec<RawImage>>,
    genres: Option<Vec<String>>,
    followers: Option<RawFollowers>,
}

impl RawArtistFull {
    fn into_summary(self) -> Option<ArtistSummary> {
        let id = self.id?;
        let uri = self.uri.unwrap_or_else(|| format!("spotify:artist:{id}"));
        Some(ArtistSummary {
            id,
            uri,
            name: self.name.unwrap_or_else(|| "Unknown Artist".to_string()),
            image_url: self.images.and_then(|imgs| imgs.into_iter().next()).map(|i| i.url),
            genres: self.genres.unwrap_or_default(),
            followers: self.followers.and_then(|f| f.total).unwrap_or(0),
        })
    }
}

#[derive(Debug, Deserialize)]
struct RawAlbum {
    id: Option<String>,
    uri: Option<String>,
    name: String,
    album_type: Option<String>,
    total_tracks: Option<u32>,
    images: Option<Vec<RawImage>>,
    release_date: Option<String>,
    artists: Option<Vec<RawArtist>>,
}

impl RawAlbum {
    fn into_summary(self) -> Option<AlbumSummary> {
        let id = self.id?;
        let uri = self.uri.unwrap_or_else(|| format!("spotify:album:{id}"));
        let artists_vec = self.artists.unwrap_or_default();
        Some(AlbumSummary {
            id,
            uri,
            name: self.name,
            album_type: self.album_type.unwrap_or_else(|| "album".to_string()),
            release_date: self.release_date,
            total_tracks: self.total_tracks.unwrap_or(0),
            image_url: self.images.and_then(|imgs| imgs.into_iter().next()).map(|i| i.url),
            artists: artists_vec.iter().map(|a| a.name.clone()).collect(),
            artist_ids: artists_vec.into_iter().filter_map(|a| a.id).collect(),
        })
    }
}

#[derive(Debug, Deserialize)]
struct RawAlbumFull {
    id: String,
    uri: String,
    name: String,
    album_type: Option<String>,
    release_date: Option<String>,
    total_tracks: Option<u32>,
    images: Option<Vec<RawImage>>,
    artists: Option<Vec<RawArtist>>,
    tracks: Option<RawPage<RawTrack>>,
}

#[derive(Debug, Deserialize)]
struct RawTrack {
    id: Option<String>,
    uri: Option<String>,
    name: Option<String>,
    artists: Option<Vec<RawArtist>>,
    album: Option<RawAlbum>,
    duration_ms: Option<u64>,
    explicit: Option<bool>,
    #[serde(rename = "type")]
    item_type: Option<String>,
}

impl RawTrack {
    fn into_track_item(self, added_at: Option<String>) -> Option<TrackItem> {
        // Skip podcast episodes / audiobooks — zero bloat!
        if let Some(ref t) = self.item_type {
            if t != "track" {
                return None;
            }
        }
        let id = self.id?;
        let uri = self.uri?;
        if !uri.starts_with("spotify:track:") {
            return None;
        }
        let artists_vec = self.artists.unwrap_or_default();
        let artists = artists_vec.iter().map(|a| a.name.clone()).collect();
        let artist_ids = artists_vec.into_iter().filter_map(|a| a.id).collect();
        let (album_name, album_id, album_art_url, album_thumb_url, release_date) = match self.album {
            Some(alb) => {
                // Spotify returns widest (640px) first and smallest (64px) last.
                // Use 64px thumbnails in track rows (100x less decoded RAM than 640px).
                let art = alb.images.as_ref().and_then(|imgs| imgs.first()).map(|i| i.url.clone());
                let thumb = alb.images.as_ref().and_then(|imgs| imgs.last()).map(|i| i.url.clone());
                (alb.name, alb.id, art, thumb, alb.release_date)
            }
            None => (String::new(), None, None, None, None),
        };

        Some(TrackItem {
            id,
            uri,
            name: self.name.unwrap_or_else(|| "Unknown Track".to_string()),
            artists,
            artist_ids,
            album_name,
            album_id,
            album_art_url,
            album_thumb_url,
            release_date,
            duration_ms: self.duration_ms.unwrap_or_default(),
            added_at,
            explicit: self.explicit.unwrap_or(false),
        })
    }
}

#[derive(Debug, Deserialize)]
struct RawTopTracksResponse {
    #[serde(default)]
    tracks: Vec<RawTrack>,
}

#[derive(Debug, Deserialize)]
struct RawSearchResponse {
    tracks: Option<RawPage<RawTrack>>,
    albums: Option<RawPage<RawAlbum>>,
    artists: Option<RawPage<RawArtistFull>>,
    playlists: Option<RawPage<RawPlaylist>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderMap, HeaderValue, RETRY_AFTER};

    #[test]
    fn parses_retry_after_header() {
        let mut headers = HeaderMap::new();
        headers.insert(RETRY_AFTER, HeaderValue::from_static("7"));
        assert_eq!(parse_retry_after(&headers), Some(7));
    }

    #[test]
    fn decodes_both_track_and_item_playlist_entries() {
        let json_item = r#"{
            "added_at": "2026-03-01T12:00:00Z",
            "is_local": false,
            "item": {
                "id": "abc",
                "uri": "spotify:track:abc",
                "name": "Test Song",
                "type": "track",
                "duration_ms": 180000,
                "artists": [{"id": "a1", "name": "Artist One"}],
                "album": {"id": "al1", "name": "Album One", "images": [{"url": "https://i.scdn.co/test"}]}
            }
        }"#;
        let parsed: RawPlaylistTrackEntry = serde_json::from_str(json_item).unwrap();
        let track = parsed.track.unwrap().into_track_item(parsed.added_at).unwrap();
        assert_eq!(track.name, "Test Song");
        assert_eq!(track.added_at.as_deref(), Some("2026-03-01T12:00:00Z"));
        assert_eq!(track.album_art_url.as_deref(), Some("https://i.scdn.co/test"));
    }
}
