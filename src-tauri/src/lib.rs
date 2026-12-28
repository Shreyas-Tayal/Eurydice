mod auth;
mod config;
mod spotify_api;

use auth::AuthManager;
use config::{AppPaths, AppSettings};
use serde::Serialize;
use spotify_api::{PlaylistSummary, SearchResults, SpotifyApi, TrackItem, UserProfile};
use std::sync::Arc;
use tauri::State;
use tokio::sync::RwLock;

pub struct AppState {
    pub paths: AppPaths,
    pub settings: Arc<RwLock<AppSettings>>,
    pub auth: AuthManager,
    pub api: SpotifyApi,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapState {
    pub has_client_id: bool,
    pub client_id: String,
    pub redirect_uri: String,
    pub redirect_port: u16,
    pub device_name: String,
    pub volume_percent: u8,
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
async fn get_current_user(state: State<'_, AppState>) -> Result<UserProfile, String> {
    let settings = state.settings.read().await.clone();
    state.api.get_current_user(&settings.client_id).await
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
async fn start_playback(
    device_id: String,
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
            &device_id,
            track_uris,
            start_index,
            seek_to_ms.unwrap_or(0),
        )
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let paths = AppPaths::init().expect("Failed initializing Featherplay local app directory");
    let settings = paths.load_settings();
    let auth = AuthManager::new(paths.clone());
    let api = SpotifyApi::new(auth.clone(), paths.clone());

    let app_state = AppState {
        paths,
        settings: Arc::new(RwLock::new(settings)),
        auth,
        api,
    };

    tauri::Builder::default()
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            save_client_config,
            start_spotify_login,
            logout,
            get_access_token,
            get_current_user,
            get_playlists,
            get_playlist_tracks,
            get_liked_songs,
            search_spotify,
            start_playback,
            transfer_playback,
            save_volume,
            clear_cache,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Featherplay");
}
