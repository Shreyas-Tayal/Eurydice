mod audio_devices;
mod auth;
mod config;
mod lyrics;
mod mem_trim;
mod mixes_bridge;
mod spotify_api;
mod taskbar_controls;

use audio_devices::AudioOutputDevice;
use auth::AuthManager;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use config::{AppPaths, AppSettings};
use lyrics::LyricsResult;
use mixes_bridge::{DiscoveredMix, MixesBridgeStatus, RefreshMixesResult};
use serde::Serialize;
use spotify_api::{
    AlbumDetail, ArtistDetail, PlaylistSummary, RemotePlaybackState, SearchResults, SpotifyApi,
    SpotifyDevice, TrackItem, UserProfile,
};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State};
use tokio::sync::RwLock;

#[derive(Debug, Clone)]
pub struct SavedWindowBounds {
    pub was_maximized: bool,
    pub position: Option<tauri::PhysicalPosition<i32>>,
    pub size: Option<tauri::PhysicalSize<u32>>,
}

pub struct AppState {
    pub paths: AppPaths,
    pub settings: Arc<RwLock<AppSettings>>,
    pub auth: AuthManager,
    pub api: SpotifyApi,
    pub pending_likes_count: Arc<AtomicUsize>,
    pub is_minimized: Arc<AtomicBool>,
    pub is_focused: Arc<AtomicBool>,
    pub is_mini_mode: Arc<AtomicBool>,
    pub allow_mini_minimize: Arc<AtomicBool>,
    pub pending_restore_bounds: Arc<AtomicBool>,
    pub keep_live_unfocused: Arc<AtomicBool>,
    pub trim_gen: Arc<AtomicUsize>,
    pub saved_window_bounds: Mutex<Option<SavedWindowBounds>>,
    pub last_mini_pos: Mutex<Option<tauri::PhysicalPosition<i32>>>,
    pub last_mini_size: Mutex<Option<tauri::PhysicalSize<u32>>>,
    pub mini_entered_at: Mutex<Option<Instant>>,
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
async fn get_available_devices(state: State<'_, AppState>) -> Result<Vec<SpotifyDevice>, String> {
    let client_id = state.settings.read().await.client_id.clone();
    state.api.get_available_devices(&client_id).await
}

#[tauri::command]
async fn get_audio_outputs() -> Result<Vec<AudioOutputDevice>, String> {
    tokio::task::spawn_blocking(audio_devices::list_audio_outputs)
        .await
        .map_err(|e| format!("Audio device task failed: {e}"))?
}

#[tauri::command]
async fn set_default_audio_output(device_id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || audio_devices::set_default_audio_output(&device_id))
        .await
        .map_err(|e| format!("Audio switch task failed: {e}"))?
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

/// If launched with `--wait-pid <pid>` by `restart_app`, wait for the previous `eurydice.exe`
/// instance to exit cleanly before initializing WebView2 so the new process spawns a fresh
/// WebView2 tree and stays grouped cleanly under `Eurydice` in Windows Task Manager.
pub fn wait_for_previous_instance_exit() {
    let mut args = std::env::args().skip(1);
    let mut wait_pid: Option<u32> = None;
    while let Some(arg) = args.next() {
        if arg == "--wait-pid" {
            if let Some(val) = args.next() {
                wait_pid = val.parse::<u32>().ok();
            }
            break;
        }
    }
    let Some(pid) = wait_pid else {
        return;
    };

    #[cfg(windows)]
    {
        const SYNCHRONIZE: u32 = 0x0010_0000;
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(
                dw_desired_access: u32,
                b_inherit_handle: i32,
                dw_process_id: u32,
            ) -> *mut std::ffi::c_void;
            fn WaitForSingleObject(
                h_handle: *mut std::ffi::c_void,
                dw_milliseconds: u32,
            ) -> u32;
            fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
        }

        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, pid);
            if !handle.is_null() {
                let _ = WaitForSingleObject(handle, 4000);
                let _ = CloseHandle(handle);
            }
        }
        // Brief pause for the previous WebView2 Manager child process to finish teardown
        std::thread::sleep(Duration::from_millis(250));
    }

    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle) -> &'static str {
    if cfg!(debug_assertions) {
        // Under `tauri dev`, app.restart() tears down the local dev server so the respawned
        // debug binary hits ERR_CONNECTION_REFUSED. Tell the UI to prompt a dev restart instead.
        return "dev_mode";
    }
    std::env::remove_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

        if let Ok(exe) = std::env::current_exe() {
            let pid_str = std::process::id().to_string();
            let try_spawn = |flags: u32| {
                std::process::Command::new(&exe)
                    .arg("--wait-pid")
                    .arg(&pid_str)
                    .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
                    .creation_flags(flags)
                    .spawn()
            };

            let spawned = try_spawn(
                DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
            )
            .or_else(|_| try_spawn(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP));

            if spawned.is_ok() {
                app.exit(0);
                return "restarting";
            }
        }
    }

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

fn image_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .build()
            .expect("failed to build image reqwest client")
    })
}

fn is_allowed_cover_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "scdn.co"
        || h.ends_with(".scdn.co")
        || h == "spotifycdn.com"
        || h.ends_with(".spotifycdn.com")
        || h == "spotify.com"
        || h.ends_with(".spotify.com")
}

/// Fetches a Spotify CDN cover image natively (bypassing browser CORS restrictions) and returns
/// a `data:` URL so `preblurCoverArt()` can pre-blur it once offscreen instead of running a live
/// full-screen CSS `filter: blur()` on every repaint.
#[tauri::command]
async fn fetch_image_data_url(url: String) -> Result<String, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|_| "Invalid image URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Only HTTPS cover URLs are allowed".into());
    }
    let host = parsed.host_str().ok_or("Missing image host")?;
    if !is_allowed_cover_host(host) {
        return Err("Disallowed image host".into());
    }
    let resp = image_http_client()
        .get(parsed)
        .send()
        .await
        .map_err(|e| format!("Cover fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Cover HTTP {}", resp.status().as_u16()));
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("image/jpeg").trim().to_string())
        .filter(|s| s.starts_with("image/"))
        .unwrap_or_else(|| "image/jpeg".to_string());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Cover read failed: {e}"))?;
    if bytes.is_empty() || bytes.len() > 2 * 1024 * 1024 {
        return Err("Cover image size out of bounds".into());
    }
    Ok(format!("data:{mime};base64,{}", BASE64_STANDARD.encode(&bytes)))
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

fn apply_default_windowed_bounds(window: &tauri::WebviewWindow) {
    if let Ok(Some(monitor)) = window.current_monitor() {
        let scale = monitor.scale_factor();
        let wa = monitor.work_area();
        // Spotify-style "almost fullscreen" windowed rect (~92% of monitor work area, centered)
        let pad_x = ((wa.size.width as f64) * 0.04).max(28.0 * scale).round() as i32;
        let pad_y = ((wa.size.height as f64) * 0.04).max(22.0 * scale).round() as i32;
        let min_w = (820.0 * scale).round() as i32;
        let min_h = (560.0 * scale).round() as i32;
        let w = (wa.size.width as i32 - pad_x * 2).max(min_w).min(wa.size.width as i32);
        let h = (wa.size.height as i32 - pad_y * 2).max(min_h).min(wa.size.height as i32);
        let x = wa.position.x + (wa.size.width as i32 - w) / 2;
        let y = wa.position.y + (wa.size.height as i32 - h) / 2;
        let _ = window.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    } else {
        let _ = window.set_size(tauri::LogicalSize::new(1280.0, 820.0));
        let _ = window.center();
    }
}

fn is_pos_on_any_monitor(window: &tauri::WebviewWindow, pos: tauri::PhysicalPosition<i32>) -> bool {
    if let Ok(monitors) = window.available_monitors() {
        for m in monitors {
            let wa = m.work_area();
            let in_x = pos.x >= wa.position.x - 40 && pos.x <= wa.position.x + wa.size.width as i32 - 40;
            let in_y = pos.y >= wa.position.y - 20 && pos.y <= wa.position.y + wa.size.height as i32 - 20;
            if in_x && in_y {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> bool {
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max {
        let _ = window.unmaximize();
        // If Windows's stored unmaximized rect was too small (after Pill Mode) or the tiny default
        // config size, snap cleanly to the Spotify-style almost-fullscreen windowed rect.
        let scale = window.scale_factor().unwrap_or(1.0);
        if let Ok(sz) = window.outer_size() {
            let log_w = sz.width as f64 / scale;
            let log_h = sz.height as f64 / scale;
            let is_tiny_or_default =
                log_w < 820.0 || log_h < 560.0 || ((log_w - 1160.0).abs() < 24.0 && (log_h - 760.0).abs() < 24.0);
            if is_tiny_or_default {
                apply_default_windowed_bounds(&window);
            }
        }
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

#[cfg(windows)]
fn is_cursor_on_taskbar() -> bool {
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(lp_point: *mut Point) -> i32;
        fn WindowFromPoint(point: Point) -> isize;
        fn GetAncestor(hwnd: isize, ga_flags: u32) -> isize;
        fn GetClassNameW(hwnd: isize, lp_class_name: *mut u16, n_max_count: i32) -> i32;
    }
    const GA_ROOT: u32 = 2;
    let mut pt = Point { x: 0, y: 0 };
    unsafe {
        if GetCursorPos(&mut pt) == 0 {
            return false;
        }
        let mut hwnd = WindowFromPoint(pt);
        if hwnd == 0 {
            return false;
        }
        let root = GetAncestor(hwnd, GA_ROOT);
        if root != 0 {
            hwnd = root;
        }
        let mut buf = [0u16; 64];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return false;
        }
        let class_name = String::from_utf16_lossy(&buf[..len as usize]);
        matches!(
            class_name.as_str(),
            "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "TaskListThumbnailWnd"
        )
    }
}

#[cfg(not(windows))]
fn is_cursor_on_taskbar() -> bool {
    false
}

#[cfg(windows)]
fn set_windows_corner_pref(window: &tauri::WebviewWindow, pref: u32) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd.0 as isize,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &pref as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn window_start_resize_dragging(direction: String, window: tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        const WM_NCLBUTTONDOWN: u32 = 0x00A1;
        let hit: usize = match direction.as_str() {
            "w" => 10,  // HTLEFT
            "e" => 11,  // HTRIGHT
            "n" => 12,  // HTTOP
            "nw" => 13, // HTTOPLEFT
            "ne" => 14, // HTTOPRIGHT
            "s" => 15,  // HTBOTTOM
            "sw" => 16, // HTBOTTOMLEFT
            "se" => 17, // HTBOTTOMRIGHT
            _ => return,
        };
        #[link(name = "user32")]
        extern "system" {
            fn ReleaseCapture() -> i32;
            fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
        }
        let win_clone = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(hwnd) = win_clone.hwnd() {
                unsafe {
                    ReleaseCapture();
                    let _ = PostMessageW(hwnd.0 as isize, WM_NCLBUTTONDOWN, hit, 0);
                }
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (direction, window);
    }
}

fn restore_saved_full_bounds(window: &tauri::WebviewWindow, state: &AppState) {
    let _ = window.set_always_on_top(false);
    let _ = window.set_maximizable(true);
    let _ = window.set_shadow(true);
    #[cfg(windows)]
    set_windows_corner_pref(window, 0);
    let _ = window.set_max_size(None::<tauri::LogicalSize<f64>>);
    let _ = window.set_resizable(true);
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(820.0, 560.0)));

    let saved = state
        .saved_window_bounds
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    let scale = window.scale_factor().unwrap_or(1.0);

    if let Some(bounds) = saved {
        if bounds.was_maximized {
            // Reset Windows's normal-restore rect to a Spotify-style almost-fullscreen window
            // before maximizing, so clicking Windowed later lands cleanly with slim screen margins.
            apply_default_windowed_bounds(window);
            let _ = window.maximize();
        } else {
            let valid_size = bounds.size.filter(|sz| {
                (sz.width as f64 / scale) >= 820.0 && (sz.height as f64 / scale) >= 560.0
            });
            if let Some(sz) = valid_size {
                let _ = window.set_size(sz);
                if let Some(pos) = bounds.position.filter(|p| is_pos_on_any_monitor(window, *p)) {
                    let _ = window.set_position(pos);
                } else {
                    let _ = window.center();
                }
            } else {
                apply_default_windowed_bounds(window);
            }
        }
    } else {
        apply_default_windowed_bounds(window);
    }
}

#[tauri::command]
fn window_minimize_from_mini_mode(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) {
    if let Ok(pos) = window.outer_position() {
        if let Ok(mut guard) = state.last_mini_pos.lock() {
            *guard = Some(pos);
        }
    }
    if let Ok(sz) = window.outer_size() {
        if let Ok(mut guard) = state.last_mini_size.lock() {
            *guard = Some(sz);
        }
    }

    state.allow_mini_minimize.store(true, Ordering::Relaxed);
    state.is_mini_mode.store(false, Ordering::Relaxed);
    state.pending_restore_bounds.store(true, Ordering::Relaxed);

    // Minimize FIRST while still at the clean 158x60 Pill surface so DWM freezes a crisp
    // Pill preview on the taskbar instead of a clamped/squished full-window frame.
    let _ = window.minimize();
    let _ = window.set_always_on_top(false);
    state.allow_mini_minimize.store(false, Ordering::Relaxed);
}

#[tauri::command]
fn window_set_mini_mode(
    enabled: bool,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> bool {
    const MINI_W: f64 = 158.0;
    const MINI_H: f64 = 60.0;

    let currently_mini = state.is_mini_mode.load(Ordering::Relaxed);
    if enabled == currently_mini {
        return enabled;
    }

    if enabled {
        let was_maximized = window.is_maximized().unwrap_or(false);
        let position = window.outer_position().ok();
        let size = window.outer_size().ok();
        if let Ok(mut guard) = state.saved_window_bounds.lock() {
            *guard = Some(SavedWindowBounds {
                was_maximized,
                position,
                size,
            });
        }

        state.is_mini_mode.store(true, Ordering::Relaxed);
        if let Ok(mut guard) = state.mini_entered_at.lock() {
            *guard = Some(Instant::now());
        }
        state.trim_gen.fetch_add(1, Ordering::Relaxed);

        if was_maximized {
            let _ = window.unmaximize();
        }
        let _ = window.set_shadow(false);
        let _ = window.set_maximizable(false);
        #[cfg(windows)]
        set_windows_corner_pref(&window, 1); // DWMWCP_DONOTROUND — let CSS render true anti-aliased pill corners
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(78.0, 54.0)));
        let _ = window.set_max_size(Some(tauri::LogicalSize::new(320.0, 152.0)));
        let _ = window.set_resizable(true);

        let restored_mini_size = state
            .last_mini_size
            .lock()
            .ok()
            .and_then(|g| *g);
        if let Some(sz) = restored_mini_size {
            let _ = window.set_size(sz);
        } else {
            let _ = window.set_size(tauri::LogicalSize::new(MINI_W, MINI_H));
        }
        let _ = window.set_always_on_top(true);

        let restored_mini_pos = state
            .last_mini_pos
            .lock()
            .ok()
            .and_then(|g| *g)
            .filter(|pos| is_pos_on_any_monitor(&window, *pos));

        if let Some(pos) = restored_mini_pos {
            let _ = window.set_position(pos);
        } else if let Ok(Some(monitor)) = window.current_monitor() {
            let scale = monitor.scale_factor();
            let wa = monitor.work_area();
            let pill_w = (MINI_W * scale).round() as i32;
            let pill_h = (MINI_H * scale).round() as i32;
            let margin = (14.0 * scale).round() as i32;
            let x = wa.position.x + wa.size.width as i32 - pill_w - margin;
            let y = wa.position.y + wa.size.height as i32 - pill_h - margin;
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }

        // Tell WebView2 to actively shrink V8/Blink/Skia caches while in Pill Mode,
        // and run the Win32 working-set trimmer (with 45s periodic maintenance so active
        // Study Timer ticks don't accumulate warm pages).
        set_webview_low_memory_mode(&window, true);
        let gen = state.trim_gen.fetch_add(1, Ordering::Relaxed) + 1;
        let trim_gen = state.trim_gen.clone();
        let mini_flag = state.is_mini_mode.clone();
        spawn_trim_loop(2, 12, 45, move || {
            trim_gen.load(Ordering::Relaxed) == gen && mini_flag.load(Ordering::Relaxed)
        });

        true
    } else {
        if let Ok(pos) = window.outer_position() {
            if let Ok(mut guard) = state.last_mini_pos.lock() {
                *guard = Some(pos);
            }
        }
        if let Ok(sz) = window.outer_size() {
            if let Ok(mut guard) = state.last_mini_size.lock() {
                *guard = Some(sz);
            }
        }

        state.is_mini_mode.store(false, Ordering::Relaxed);
        state.pending_restore_bounds.store(false, Ordering::Relaxed);
        set_webview_low_memory_mode(&window, false);
        let _ = window.set_always_on_top(false);
        let _ = window.set_maximizable(true);
        let _ = window.set_shadow(true);
        #[cfg(windows)]
        set_windows_corner_pref(&window, 0); // DWMWCP_DEFAULT
        let _ = window.set_max_size(None::<tauri::LogicalSize<f64>>);
        let _ = window.set_resizable(true);
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(820.0, 560.0)));

        restore_saved_full_bounds(&window, &state);
        let _ = window.set_focus();
        false
    }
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
        is_mini_mode: Arc::new(AtomicBool::new(false)),
        allow_mini_minimize: Arc::new(AtomicBool::new(false)),
        pending_restore_bounds: Arc::new(AtomicBool::new(false)),
        keep_live_unfocused: Arc::new(AtomicBool::new(false)),
        trim_gen: Arc::new(AtomicUsize::new(0)),
        saved_window_bounds: Mutex::new(None),
        last_mini_pos: Mutex::new(None),
        last_mini_size: Mutex::new(None),
        mini_entered_at: Mutex::new(None),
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
                    // Cancel background trim loop when focusing the full window (keep Pill Mode trimming active!)
                    if !state.is_mini_mode.load(Ordering::Relaxed) {
                        state.trim_gen.fetch_add(1, Ordering::Relaxed);
                        if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                            set_webview_low_memory_mode(&wv, false);
                        }
                    }

                    // Clicking the Windows taskbar icon (or its thumbnail preview) while in Pill Mode
                    // expands smoothly back to full mode, without false-triggering when Snipping Tool
                    // or another overlay closes and returns focus to the pill.
                    if !prev_focused && state.is_mini_mode.load(Ordering::Relaxed) {
                        let settled = state
                            .mini_entered_at
                            .lock()
                            .ok()
                            .and_then(|g| *g)
                            .map(|t| t.elapsed().as_millis() >= 450)
                            .unwrap_or(true);
                        if settled && is_cursor_on_taskbar() {
                            let _ = window.emit("eurydice-exit-mini", true);
                        }
                    }
                } else if prev_focused
                    && (!state.keep_live_unfocused.load(Ordering::Relaxed)
                        || state.is_mini_mode.load(Ordering::Relaxed))
                {
                    if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                        set_webview_low_memory_mode(&wv, true);
                    }
                    // Unfocused (either normal mode without keep-live, OR Pill Mode after clicking
                    // a pill button and returning to another window): trim quickly & maintain low RAM.
                    let gen = state.trim_gen.fetch_add(1, Ordering::Relaxed) + 1;
                    let trim_gen = state.trim_gen.clone();
                    let focused_flag = state.is_focused.clone();
                    let live_flag = state.keep_live_unfocused.clone();
                    let mini_flag = state.is_mini_mode.clone();
                    let periodic = if state.is_mini_mode.load(Ordering::Relaxed) { 45 } else { 180 };
                    spawn_trim_loop(4, 18, periodic, move || {
                        trim_gen.load(Ordering::Relaxed) == gen
                            && !focused_flag.load(Ordering::Relaxed)
                            && (!live_flag.load(Ordering::Relaxed)
                                || mini_flag.load(Ordering::Relaxed))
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
                        if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                            set_webview_low_memory_mode(&wv, true);
                        }
                        let gen = state.trim_gen.fetch_add(1, Ordering::Relaxed) + 1;
                        let trim_gen = state.trim_gen.clone();
                        let min_flag = state.is_minimized.clone();
                        spawn_trim_loop(3, 22, 180, move || {
                            trim_gen.load(Ordering::Relaxed) == gen
                                && min_flag.load(Ordering::Relaxed)
                        });
                    } else {
                        state.trim_gen.fetch_add(1, Ordering::Relaxed);
                        if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                            if !state.is_mini_mode.load(Ordering::Relaxed) {
                                set_webview_low_memory_mode(&wv, false);
                            }
                            if state.pending_restore_bounds.swap(false, Ordering::Relaxed) {
                                let wv_clone = wv.clone();
                                let _ = wv.run_on_main_thread(move || {
                                    let st = wv_clone.state::<AppState>();
                                    restore_saved_full_bounds(&wv_clone, &st);
                                });
                            }
                        }
                    }
                } else if matches!(event, tauri::WindowEvent::Resized(_))
                    && !minimized
                    && state.is_mini_mode.load(Ordering::Relaxed)
                {
                    // Reclaim transient Chromium GPU swap-chain & glyph atlas buffers 2s after resizing the Pill
                    if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                        set_webview_low_memory_mode(&wv, true);
                    }
                    let gen = state.trim_gen.fetch_add(1, Ordering::Relaxed) + 1;
                    let trim_gen = state.trim_gen.clone();
                    let mini_flag = state.is_mini_mode.clone();
                    spawn_trim_loop(2, 12, 45, move || {
                        trim_gen.load(Ordering::Relaxed) == gen
                            && mini_flag.load(Ordering::Relaxed)
                    });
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
            fetch_image_data_url,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_start_dragging,
            window_start_resize_dragging,
            window_set_mini_mode,
            window_minimize_from_mini_mode,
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
            get_available_devices,
            get_audio_outputs,
            set_default_audio_output,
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

fn set_webview_low_memory_mode(window: &tauri::WebviewWindow, low: bool) {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;

        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = window.with_webview(move |wv| unsafe {
            if let Ok(core) = wv.controller().CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19.SetMemoryUsageTargetLevel(level);
                }
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (window, low);
    }
}

fn spawn_trim_loop<F>(
    first_delay_secs: u64,
    second_delay_secs: u64,
    periodic_secs: u64,
    still_eligible: F,
) where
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
            tokio::time::sleep(std::time::Duration::from_secs(periodic_secs)).await;
            if !still_eligible() {
                break;
            }
            mem_trim::trim_background_memory();
        }
    });
}
