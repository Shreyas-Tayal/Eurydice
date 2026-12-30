mod auth;
mod config;
mod lyrics;
mod mem_trim;
mod mixes_bridge;
mod spotify_api;
mod taskbar_controls;

use auth::AuthManager;
use config::{AppPaths, AppSettings};
use lyrics::LyricsResult;
use mixes_bridge::{DiscoveredMix, MixesBridgeStatus, RefreshMixesResult};
use serde::Serialize;
use spotify_api::{
    AlbumDetail, ArtistDetail, PlaylistSummary, RemotePlaybackState, SearchResults, SpotifyApi,
    TrackItem, UserProfile,
};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Manager, State};
use tokio::sync::RwLock;

pub struct AppState {
    pub paths: AppPaths,
    pub settings: Arc<RwLock<AppSettings>>,
    pub auth: AuthManager,
    pub api: SpotifyApi,
    pub pending_likes_count: Arc<AtomicUsize>,
    pub is_minimized: Arc<AtomicBool>,
    pub is_focused: Arc<AtomicBool>,
    pub keep_live_unfocused: Arc<AtomicBool>,
    pub trim_gen: Arc<AtomicUsize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapState {
    pub has_client_id: bool,
    pub client_id: String,
    pub redirect_uri: String,
    pub redirect_port: u16,
    pub device_name: String,
    pub volume_percent: u8,
    pub gpu_enabled: bool,
    pub is_authenticated: bool,
    pub user: Option<UserProfile>,
}

#[tauri::command]
async fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapState, String> {
    let settings = state.settings.read().await.clone();
    let is_authenticated = state.auth.is_authenticated().await;
    let user = if is_authenticated {
        match state.api.get_cached_user() {
            Some(u) => Some(u),
            None => state.api.get_current_user(&settings.client_id).await.ok(),
        }
    } else {
        None
    };

    Ok(BootstrapState {
        has_client_id: settings.has_client_id(),
        client_id: settings.client_id.clone(),
        redirect_uri: settings.redirect_uri(),
        redirect_port: settings.redirect_port,
        device_name: settings.device_name.clone(),
        volume_percent: settings.volume_percent,
        gpu_enabled: settings.gpu_enabled,
        is_authenticated,
        user,
    })
}

#[tauri::command]
async fn save_client_config(
    client_id: String,
    redirect_port: Option<u16>,
    device_name: Option<String>,
    state: State<'_, AppState>,
) -> Result<BootstrapState, String> {
    let trimmed = client_id.trim().to_string();
    if trimmed.is_empty() {
        return Err("Spotify Client ID cannot be empty.".to_string());
    }

    {
        let mut settings = state.settings.write().await;
        settings.client_id = trimmed;
        if let Some(port) = redirect_port {
            if port >= 1024 {
                settings.redirect_port = port;
            }
        }
        if let Some(name) = device_name {
            let n = name.trim();
            if !n.is_empty() {
                settings.device_name = n.to_string();
            }
        }
        state.paths.save_settings(&settings)?;
    }

    get_bootstrap_state(state).await
}

#[tauri::command]
async fn start_spotify_login(state: State<'_, AppState>) -> Result<UserProfile, String> {
    let settings = state.settings.read().await.clone();
    let _tokens = state.auth.start_pkce_login(&settings).await?;
    state.api.get_current_user(&settings.client_id).await
}

#[tauri::command]
async fn logout(state: State<'_, AppState>) -> Result<(), String> {
    state.auth.clear_tokens().await?;
    state.api.clear_cache()?;
    Ok(())
}

/// Returns a guaranteed-fresh Spotify OAuth access token for the Web Playback SDK.
#[tauri::command]
async fn get_access_token(state: State<'_, AppState>) -> Result<String, String> {
    let settings = state.settings.read().await.clone();
    state.auth.get_valid_access_token(&settings.client_id).await
}

#[tauri::command]
async fn get_playlists(
    force_refresh: bool,
    state: State<'_, AppState>,
) -> Result<Vec<PlaylistSummary>, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .get_playlists(&settings.client_id, force_refresh)
        .await
}

#[tauri::command]
async fn get_playlist_tracks(
    playlist_id: String,
    force_refresh: bool,
    state: State<'_, AppState>,
) -> Result<Vec<TrackItem>, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .get_playlist_tracks(&settings.client_id, &playlist_id, force_refresh)
        .await
}

#[tauri::command]
async fn get_liked_songs(
    force_refresh: bool,
    state: State<'_, AppState>,
) -> Result<Vec<TrackItem>, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .get_liked_songs(&settings.client_id, force_refresh)
        .await
}

#[tauri::command]
async fn get_liked_uris(
    force_refresh: bool,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .get_liked_uris(&settings.client_id, force_refresh)
        .await
}

#[tauri::command]
async fn push_liked_changes(
    add_uris: Vec<String>,
    remove_uris: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<TrackItem>, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .push_liked_changes(&settings.client_id, add_uris, remove_uris)
        .await
}

#[tauri::command]
async fn search_spotify(
    query: String,
    offset: Option<u32>,
    state: State<'_, AppState>,
) -> Result<SearchResults, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .search(&settings.client_id, &query, offset.unwrap_or(0))
        .await
}

#[tauri::command]
async fn get_artist_detail(
    artist_id: String,
    state: State<'_, AppState>,
) -> Result<ArtistDetail, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .get_artist_detail(&settings.client_id, &artist_id)
        .await
}

#[tauri::command]
async fn get_album_detail(
    album_id: String,
    state: State<'_, AppState>,
) -> Result<AlbumDetail, String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .get_album_detail(&settings.client_id, &album_id)
        .await
}

#[tauri::command]
fn check_mixes_bridge_status() -> MixesBridgeStatus {
    mixes_bridge::check_status()
}

#[tauri::command]
fn install_spicetify_extension() -> Result<String, String> {
    mixes_bridge::install_extension()
}

#[tauri::command]
async fn refresh_mixes(
    target_mix: Option<String>,
    target_uri: Option<String>,
    target_uris: Option<Vec<String>>,
    target_mixes: Option<Vec<String>>,
) -> Result<RefreshMixesResult, String> {
    mixes_bridge::run_refresh_mixes(target_mix, target_uri, target_uris, target_mixes).await
}

#[tauri::command]
async fn discover_spotify_mixes(keep_open: Option<bool>) -> Result<Vec<DiscoveredMix>, String> {
    mixes_bridge::discover_spotify_mixes(keep_open.unwrap_or(false)).await
}

#[tauri::command]
async fn search_spotify_mixes(
    query: String,
    keep_open: Option<bool>,
) -> Result<Vec<DiscoveredMix>, String> {
    mixes_bridge::search_spotify_mixes(query, keep_open.unwrap_or(true)).await
}

#[tauri::command]
async fn close_bridge_spotify() -> bool {
    mixes_bridge::close_bridge_spotify_if_launched().await
}

#[tauri::command]
async fn load_artist_radio(
    artist_id: String,
    artist_name: String,
) -> Result<RefreshMixesResult, String> {
    mixes_bridge::load_artist_radio(artist_id, artist_name).await
}

#[tauri::command]
async fn start_playback(
    device_id: Option<String>,
    track_uris: Vec<String>,
    start_index: usize,
    seek_to_ms: Option<u32>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .start_playback(
            &settings.client_id,
            device_id.as_deref(),
            track_uris,
            start_index,
            seek_to_ms.unwrap_or(0),
        )
        .await
}

#[tauri::command]
async fn get_remote_playback_state(
    state: State<'_, AppState>,
) -> Result<Option<RemotePlaybackState>, String> {
    let settings = state.settings.read().await.clone();
    state.api.get_remote_playback_state(&settings.client_id).await
}

#[tauri::command]
async fn remote_player_command(
    action: String,
    value: Option<u64>,
    device_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .remote_player_command(&settings.client_id, &action, value, device_id.as_deref())
        .await
}

#[tauri::command]
async fn transfer_playback(
    device_id: String,
    play: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let settings = state.settings.read().await.clone();
    state
        .api
        .transfer_playback(&settings.client_id, &device_id, play.unwrap_or(false))
        .await
}

#[tauri::command]
async fn add_to_queue(
    track_uri: String,
    device_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client_id = state.settings.read().await.client_id.clone();
    state
        .api
        .add_to_queue(&client_id, &track_uri, device_id.as_deref())
        .await
}

#[tauri::command]
async fn create_playlist(
    name: String,
    description: Option<String>,
    is_public: Option<bool>,
    state: State<'_, AppState>,
) -> Result<PlaylistSummary, String> {
    let client_id = state.settings.read().await.client_id.clone();
    state
        .api
        .create_playlist(
            &client_id,
            &name,
            description.as_deref(),
            is_public.unwrap_or(false),
        )
        .await
}

#[tauri::command]
async fn rename_playlist(
    playlist_id: String,
    name: String,
    description: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client_id = state.settings.read().await.client_id.clone();
    state
        .api
        .rename_playlist(&client_id, &playlist_id, &name, description.as_deref())
        .await
}

#[tauri::command]
async fn delete_playlist(playlist_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let client_id = state.settings.read().await.client_id.clone();
    state.api.delete_playlist(&client_id, &playlist_id).await
}

#[tauri::command]
async fn add_tracks_to_playlist(
    playlist_id: String,
    uris: Vec<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client_id = state.settings.read().await.client_id.clone();
    state
        .api
        .add_tracks_to_playlist(&client_id, &playlist_id, &uris)
        .await
}

#[tauri::command]
async fn remove_tracks_from_playlist(
    playlist_id: String,
    uris: Vec<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client_id = state.settings.read().await.client_id.clone();
    state
        .api
        .remove_tracks_from_playlist(&client_id, &playlist_id, &uris)
        .await
}

#[tauri::command]
async fn save_volume(percent: u8, state: State<'_, AppState>) -> Result<(), String> {
    let clamped = percent.min(100);
    let mut settings = state.settings.write().await;
    settings.volume_percent = clamped;
    state.paths.save_settings(&settings)
}

#[tauri::command]
async fn clear_cache(state: State<'_, AppState>) -> Result<(), String> {
    state.api.clear_cache()
}

#[tauri::command]
fn set_pending_likes_count(count: usize, state: State<'_, AppState>) {
    state.pending_likes_count.store(count, Ordering::Relaxed);
}

#[tauri::command]
fn set_live_when_unfocused(enabled: bool, state: State<'_, AppState>) {
    state.keep_live_unfocused.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
async fn set_gpu_enabled(enabled: bool, state: State<'_, AppState>) -> Result<bool, String> {
    let mut settings = state.settings.write().await;
    settings.gpu_enabled = enabled;
    state.paths.save_settings(&settings)?;
    Ok(enabled)
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle) -> &'static str {
    if cfg!(debug_assertions) {
        // Under `tauri dev`, app.restart() tears down the local dev server so the respawned
        // debug binary hits ERR_CONNECTION_REFUSED. Tell the UI to prompt a dev restart instead.
        return "dev_mode";
    }
    std::env::remove_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
    app.restart();
}

pub fn read_gpu_enabled_early() -> bool {
    config::read_gpu_enabled_early()
}

#[tauri::command]
fn force_close_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn trim_background_memory() -> usize {
    mem_trim::trim_background_memory()
}

#[tauri::command]
fn set_taskbar_playing(is_playing: bool, window: tauri::WebviewWindow) {
    taskbar_controls::set_taskbar_playing(window, is_playing);
}

#[tauri::command]
fn set_window_title(title: String, window: tauri::WebviewWindow) {
    let _ = window.set_title(&title);
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> bool {
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max {
        let _ = window.unmaximize();
        false
    } else {
        let _ = window.maximize();
        true
    }
}

#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
async fn get_lyrics(
    track_name: String,
    artist_name: String,
    album_name: Option<String>,
    duration_ms: Option<u64>,
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<LyricsResult, String> {
    lyrics::fetch_lyrics(
        &state.paths.cache_dir,
        &track_name,
        &artist_name,
        album_name.as_deref(),
        duration_ms,
        force_refresh.unwrap_or(false),
    )
    .await
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Only HTTPS URLs are permitted.".to_string());
    }
    open::that(&url).map_err(|e| format!("Failed to open browser: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let paths = AppPaths::init().expect("Failed initializing Eurydice local app directory");
    let settings = paths.load_settings();
    let auth = AuthManager::new(paths.clone());
    let api = SpotifyApi::new(auth.clone(), paths.clone());

    let app_state = AppState {
        paths,
        settings: Arc::new(RwLock::new(settings)),
        auth,
        api,
        pending_likes_count: Arc::new(AtomicUsize::new(0)),
        is_minimized: Arc::new(AtomicBool::new(false)),
        is_focused: Arc::new(AtomicBool::new(true)),
        keep_live_unfocused: Arc::new(AtomicBool::new(false)),
        trim_gen: Arc::new(AtomicUsize::new(0)),
    };

    tauri::Builder::default()
        .manage(app_state)
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                taskbar_controls::init_taskbar_controls(window);
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<AppState>();
                let count = state.pending_likes_count.load(Ordering::Relaxed);
                if count > 0 {
                    api.prevent_close();
                    let _ = window.emit("eurydice-confirm-close", count);
                } else {
                    tauri::async_runtime::spawn(async {
                        mixes_bridge::close_bridge_spotify_if_launched().await;
                    });
                }
            }
            tauri::WindowEvent::Focused(focused) => {
                let state = window.state::<AppState>();
                let prev_focused = state.is_focused.swap(*focused, Ordering::Relaxed);
                let minimized = window.is_minimized().unwrap_or(false);
                let prev_min = state.is_minimized.swap(minimized, Ordering::Relaxed);

                if minimized != prev_min {
                    let _ = window.emit("eurydice-minimized", minimized);
                }
                if *focused != prev_focused {
                    let _ = window.emit("eurydice-focused", *focused);
                }

                if *focused {
                    // Cancel any active background trim loop immediately on focus
                    state.trim_gen.fetch_add(1, Ordering::Relaxed);
                } else if prev_focused && !state.keep_live_unfocused.load(Ordering::Relaxed) {
                    // Unfocused (and user didn't opt into keeping unfocused UI live):
                    // trim at 5s, +25s, then periodically every 3 min while still unfocused.
                    let gen = state.trim_gen.fetch_add(1, Ordering::Relaxed) + 1;
                    let trim_gen = state.trim_gen.clone();
                    let focused_flag = state.is_focused.clone();
                    let live_flag = state.keep_live_unfocused.clone();
                    spawn_trim_loop(5, 25, move || {
                        trim_gen.load(Ordering::Relaxed) == gen
                            && !focused_flag.load(Ordering::Relaxed)
                            && !live_flag.load(Ordering::Relaxed)
                    });
                }
            }
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
                let state = window.state::<AppState>();
                let minimized = window.is_minimized().unwrap_or(false);
                let prev = state.is_minimized.swap(minimized, Ordering::Relaxed);
                if minimized != prev {
                    let _ = window.emit("eurydice-minimized", minimized);
                    if minimized {
                        state.is_focused.store(false, Ordering::Relaxed);
                        let _ = window.emit("eurydice-focused", false);
                        let gen = state.trim_gen.fetch_add(1, Ordering::Relaxed) + 1;
                        let trim_gen = state.trim_gen.clone();
                        let min_flag = state.is_minimized.clone();
                        spawn_trim_loop(3, 22, move || {
                            trim_gen.load(Ordering::Relaxed) == gen
                                && min_flag.load(Ordering::Relaxed)
                        });
                    } else {
                        state.trim_gen.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            save_client_config,
            start_spotify_login,
            logout,
            get_access_token,
            get_playlists,
            get_playlist_tracks,
            get_liked_songs,
            get_liked_uris,
            push_liked_changes,
            set_pending_likes_count,
            set_live_when_unfocused,
            set_gpu_enabled,
            restart_app,
            force_close_app,
            trim_background_memory,
            set_taskbar_playing,
            set_window_title,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_start_dragging,
            open_external_url,
            get_lyrics,
            search_spotify,
            get_artist_detail,
            get_album_detail,
            check_mixes_bridge_status,
            install_spicetify_extension,
            refresh_mixes,
            discover_spotify_mixes,
            search_spotify_mixes,
            close_bridge_spotify,
            load_artist_radio,
            start_playback,
            get_remote_playback_state,
            remote_player_command,
            transfer_playback,
            add_to_queue,
            create_playlist,
            rename_playlist,
            delete_playlist,
            add_tracks_to_playlist,
            remove_tracks_from_playlist,
            save_volume,
            clear_cache,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Eurydice");
}

fn spawn_trim_loop<F>(first_delay_secs: u64, second_delay_secs: u64, still_eligible: F)
where
    F: Fn() -> bool + Send + 'static,
{
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(first_delay_secs)).await;
        if !still_eligible() {
            return;
        }
        mem_trim::trim_background_memory();

        tokio::time::sleep(std::time::Duration::from_secs(second_delay_secs)).await;
        if !still_eligible() {
            return;
        }
        mem_trim::trim_background_memory();

        loop {
            tokio::time::sleep(std::time::Duration::from_secs(180)).await;
            if !still_eligible() {
                break;
            }
            mem_trim::trim_background_memory();
        }
    });
}
