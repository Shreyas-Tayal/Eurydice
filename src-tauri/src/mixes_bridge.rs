use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

const BRIDGE_PORT: u16 = 43822;
const EXTENSION_FILENAME: &str = "eurydice-mirror.js";
const LEGACY_EXTENSION_FILENAME: &str = "featherplay-mirror.js";
// Embedded companion Spicetify extension (v14.0: live Spotify mood search + fast session polling)
const EXTENSION_SOURCE: &str = include_str!("../../spicetify/eurydice-mirror.js");

/// Tracks whether Eurydice itself launched official Spotify minimized during an interactive
/// modal session (so we keep it warm for fast follow-up searches and auto-close it cleanly
/// when the modal closes, while never killing Spotify if the user had it open beforehand).
static BRIDGE_LAUNCHED_SPOTIFY: AtomicBool = AtomicBool::new(false);

/// Serializes bridge sessions so concurrent Refresh Mixes / Artist Radio calls never collide
/// on port 43822 or race on `BRIDGE_LAUNCHED_SPOTIFY`.
static BRIDGE_SESSION_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[cfg(windows)]
fn hidden_command(program: &str) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = Command::new(program);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(windows))]
fn hidden_command(program: &str) -> Command {
    Command::new(program)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MixMeta {
    #[serde(default)]
    pub mirror_id: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    pub source_uri: Option<String>,
    pub cover_url: Option<String>,
    pub track_count: Option<u32>,
    pub last_synced_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredMix {
    pub uri: String,
    pub name: String,
    pub mirror_name: String,
    pub image_url: Option<String>,
    pub category: String,
}

#[derive(Debug, Clone)]
struct BridgeSyncParams {
    mode: String,
    query: Option<String>,
    target_mix: Option<String>,
    target_uri: Option<String>,
    target_uris: Vec<String>,
    target_mixes: Vec<String>,
    keep_open: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MixesBridgeStatus {
    pub spotify_exe_path: Option<String>,
    pub spicetify_extensions_dir: Option<String>,
    pub extension_installed: bool,
    pub bridge_port: u16,
}

#[derive(Debug, Clone, Serialize)]
pub struct RefreshMixesResult {
    pub mirrored: Vec<String>,
    pub errors: Vec<String>,
    pub duration_ms: u64,
    pub closed_spotify: bool,
}

#[derive(Debug, Deserialize)]
struct DonePayload {
    nonce: String,
    ok: bool,
    #[serde(default)]
    mirrored: Vec<String>,
    #[serde(default)]
    errors: Vec<String>,
    #[serde(default)]
    covers: HashMap<String, String>,
    #[serde(default)]
    track_counts: HashMap<String, u32>,
    #[serde(default)]
    source_uris: HashMap<String, String>,
    #[serde(default)]
    mirror_ids: HashMap<String, String>,
    #[serde(default)]
    display_names: HashMap<String, String>,
    #[serde(default)]
    synced_keys: Vec<String>,
    #[serde(default)]
    discovered: Vec<DiscoveredMix>,
    #[serde(default)]
    debug: Option<String>,
}

pub fn check_status() -> MixesBridgeStatus {
    let spotify_exe = find_spotify_exe();
    let ext_dir = find_spicetify_extensions_dir();
    let installed = ext_dir
        .as_ref()
        .map(|d| d.join(EXTENSION_FILENAME).exists())
        .unwrap_or(false);

    MixesBridgeStatus {
        spotify_exe_path: spotify_exe.map(|p| p.to_string_lossy().into_owned()),
        spicetify_extensions_dir: ext_dir.map(|p| p.to_string_lossy().into_owned()),
        extension_installed: installed,
        bridge_port: BRIDGE_PORT,
    }
}

/// Copies the companion `eurydice-mirror.js` into `%APPDATA%\spicetify\Extensions`,
/// cleans up any legacy `featherplay-mirror.js`, and registers it via `spicetify apply -n`.
pub fn install_extension() -> Result<String, String> {
    let ext_dir = find_spicetify_extensions_dir().ok_or_else(|| {
        "Spicetify Extensions directory (%APPDATA%\\spicetify\\Extensions) not found. Install Spicetify first from spicetify.app.".to_string()
    })?;

    fs::create_dir_all(&ext_dir)
        .map_err(|e| format!("Failed creating Spicetify Extensions dir: {e}"))?;

    // Clean up legacy featherplay-mirror.js if present so Spicetify doesn't run duplicates
    let legacy_dest = ext_dir.join(LEGACY_EXTENSION_FILENAME);
    if legacy_dest.exists() {
        let _ = fs::remove_file(&legacy_dest);
        let _ = hidden_command("spicetify")
            .args(["config", "extensions", &format!("{LEGACY_EXTENSION_FILENAME}-")])
            .output();
    }

    let dest = ext_dir.join(EXTENSION_FILENAME);
    fs::write(&dest, EXTENSION_SOURCE)
        .map_err(|e| format!("Failed writing {}: {e}", dest.display()))?;

    // Attempt to enable & apply via spicetify CLI if available on PATH
    let config_out = hidden_command("spicetify")
        .args(["config", "extensions", EXTENSION_FILENAME])
        .output();

    match config_out {
        Ok(out) if out.status.success() => {
            // `-n` (--no-restart) applies the extension WITHOUT launching Spotify maximized!
            let apply_out = hidden_command("spicetify").args(["apply", "-n"]).output();
            match apply_out {
                Ok(a) if a.status.success() => Ok(format!(
                    "Installed & enabled {} via Spicetify!",
                    EXTENSION_FILENAME
                )),
                Ok(a) => {
                    let stderr = String::from_utf8_lossy(&a.stderr);
                    log::warn!("`spicetify apply -n` exited non-zero: {}", stderr.trim());
                    Ok(format!(
                        "Copied extension to {}, but `spicetify apply -n` reported: {}.",
                        dest.display(),
                        stderr.trim()
                    ))
                }
                Err(_) => Ok(format!(
                    "Copied extension to {}. Run `spicetify apply -n` in PowerShell to activate.",
                    dest.display()
                )),
            }
        }
        _ => Ok(format!(
            "Copied extension to {}. Run `spicetify config extensions {} && spicetify apply -n` in PowerShell to activate.",
            dest.display(),
            EXTENSION_FILENAME
        )),
    }
}

/// Normalizes either a Spotify playlist URL (`https://open.spotify.com/playlist/<id>?...`)
/// or URI (`spotify:playlist:<id>`) into canonical `spotify:playlist:<id>` format.
pub fn normalize_playlist_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("spotify:playlist:") {
        let id: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        if !id.is_empty() {
            return Some(format!("spotify:playlist:{id}"));
        }
    }
    if let Some(pos) = trimmed.find("/playlist/") {
        let after = &trimmed[pos + "/playlist/".len()..];
        let id: String = after.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        if !id.is_empty() {
            return Some(format!("spotify:playlist:{id}"));
        }
    }
    None
}

/// Runs the 1-click Refresh Mixes bridge:
/// - Default (all None): refreshes Daylist, Discover Weekly & Daily Mix 1–6 (`mode = "core"`).
/// - `target_uri` / `target_mix`: refreshes a single playlist (`mode = "single"`).
/// - `target_uris` / `target_mixes`: mirrors/syncs a checklist batch (`mode = "batch"`).
pub async fn run_refresh_mixes(
    target_mix: Option<String>,
    target_uri: Option<String>,
    target_uris: Option<Vec<String>>,
    target_mixes: Option<Vec<String>>,
) -> Result<RefreshMixesResult, String> {
    let batch_uris: Vec<String> = target_uris
        .unwrap_or_default()
        .into_iter()
        .filter_map(|u| normalize_playlist_uri(&u))
        .collect();
    let batch_names: Vec<String> = target_mixes
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let norm_single_uri = target_uri.as_deref().and_then(normalize_playlist_uri);
    if target_uri.as_deref().is_some_and(|s| !s.trim().is_empty()) && norm_single_uri.is_none() {
        return Err(
            "Invalid Spotify playlist URL or URI. Paste a link like https://open.spotify.com/playlist/...".to_string()
        );
    }

    let mode = if !batch_uris.is_empty() || !batch_names.is_empty() {
        "batch".to_string()
    } else if norm_single_uri.is_some() || target_mix.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        "single".to_string()
    } else {
        "core".to_string()
    };

    let params = BridgeSyncParams {
        mode,
        query: None,
        target_mix,
        target_uri: norm_single_uri,
        target_uris: batch_uris,
        target_mixes: batch_names,
        keep_open: false,
    };

    let (payload, duration_ms, closed_spotify) = run_bridge_session(params).await?;

    save_mix_meta_from_payload(&payload);

    if !payload.ok {
        let joined = payload.errors.join("; ");
        return Err(format!("Mirror sync reported an error: {joined}"));
    }

    Ok(RefreshMixesResult {
        mirrored: payload.mirrored,
        errors: payload.errors,
        duration_ms,
        closed_spotify,
    })
}

/// Scans Spotify (Made For You, Mood hub, and user's saved Spotify playlists)
/// without mutating anything and returns candidate mood/mix playlists to pick from.
pub async fn discover_spotify_mixes(keep_open: bool) -> Result<Vec<DiscoveredMix>, String> {
    let params = BridgeSyncParams {
        mode: "discover".to_string(),
        query: None,
        target_mix: None,
        target_uri: None,
        target_uris: Vec::new(),
        target_mixes: Vec::new(),
        keep_open,
    };
    let (payload, _, _) = run_bridge_session(params).await?;
    if !payload.ok && payload.discovered.is_empty() {
        let joined = payload.errors.join("; ");
        return Err(format!("Mix discovery reported an error: {joined}"));
    }
    Ok(payload.discovered)
}

pub async fn search_spotify_mixes(
    query: String,
    keep_open: bool,
) -> Result<Vec<DiscoveredMix>, String> {
    let cleaned = query.trim().to_string();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    let params = BridgeSyncParams {
        mode: "search_mixes".to_string(),
        query: Some(cleaned),
        target_mix: None,
        target_uri: None,
        target_uris: Vec::new(),
        target_mixes: Vec::new(),
        keep_open,
    };
    let (payload, _, _) = run_bridge_session(params).await?;
    if !payload.ok && payload.discovered.is_empty() {
        let joined = payload.errors.join("; ");
        return Err(format!("Mood search reported an error: {joined}"));
    }
    Ok(payload.discovered)
}

/// Resolves and mirrors Spotify's official `<Artist> Radio` playlist for a given Spotify artist ID.
pub async fn load_artist_radio(
    artist_id: String,
    artist_name: String,
) -> Result<RefreshMixesResult, String> {
    let clean_id = artist_id.trim();
    if clean_id.is_empty() {
        return Err("Artist ID is empty.".to_string());
    }
    let artist_uri = if clean_id.starts_with("spotify:artist:") {
        clean_id.to_string()
    } else {
        format!("spotify:artist:{clean_id}")
    };
    let params = BridgeSyncParams {
        mode: "artist_radio".to_string(),
        query: None,
        target_mix: Some(artist_name.trim().to_string()),
        target_uri: Some(artist_uri),
        target_uris: Vec::new(),
        target_mixes: Vec::new(),
        keep_open: false,
    };

    let (payload, duration_ms, closed_spotify) = run_bridge_session(params).await?;

    save_mix_meta_from_payload(&payload);

    if !payload.ok && payload.mirrored.is_empty() {
        let joined = payload.errors.join("; ");
        return Err(if joined.is_empty() {
            "Could not load Artist Radio from Spotify.".to_string()
        } else {
            joined
        });
    }

    Ok(RefreshMixesResult {
        mirrored: payload.mirrored,
        errors: payload.errors,
        duration_ms,
        closed_spotify,
    })
}

/// Cleanly closes minimized Spotify.exe ONLY if Eurydice launched it during a `keep_open` session.
pub async fn close_bridge_spotify_if_launched() -> bool {
    if BRIDGE_LAUNCHED_SPOTIFY.swap(false, Ordering::SeqCst) {
        if is_spotify_running_async().await {
            close_spotify_cleanly().await;
            return true;
        }
    }
    false
}

async fn run_bridge_session(
    params: BridgeSyncParams,
) -> Result<(DonePayload, u64, bool), String> {
    let _bridge_guard = BRIDGE_SESSION_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .await;
    let started = Instant::now();
    let spotify_exe = find_spotify_exe().ok_or_else(|| {
        "Could not find official Spotify.exe (%APPDATA%\\Spotify\\Spotify.exe).".to_string()
    })?;

    let status = check_status();
    if !status.extension_installed {
        return Err(
            "Spicetify companion extension is not installed yet. Click 'Install Extension' first."
                .to_string(),
        );
    }

    // Check BEFORE updating extension whether the user already had Spotify open
    let was_already_running = is_spotify_running_async().await;

    // Auto-sync the installed Spicetify extension whenever Eurydice's bundled version is updated
    if let Some(ext_dir) = find_spicetify_extensions_dir() {
        let dest = ext_dir.join(EXTENSION_FILENAME);
        let needs_update = fs::read_to_string(&dest)
            .map(|existing| existing != EXTENSION_SOURCE)
            .unwrap_or(true);
        if needs_update {
            log::info!("Updating installed Spicetify extension to latest bundled version...");
            let _ = tokio::task::spawn_blocking(install_extension).await;
            // Ensure no stray Spotify window was spawned by spicetify if it wasn't running before
            if !was_already_running && is_spotify_running_async().await {
                close_spotify_cleanly().await;
            }
        }
    }

    let mut nonce_bytes = [0u8; 18];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = URL_SAFE_NO_PAD.encode(nonce_bytes);

    let bind_addr = format!("127.0.0.1:{BRIDGE_PORT}");
    let listener = TcpListener::bind(&bind_addr).await.map_err(|e| {
        format!("Could not bind Refresh Mixes listener on {bind_addr}: {e}")
    })?;

    if !was_already_running {
        let exe_clone = spotify_exe.clone();
        tokio::task::spawn_blocking(move || launch_spotify_minimized(&exe_clone))
            .await
            .map_err(|e| format!("Failed spawning Spotify launcher: {e}"))??;
        BRIDGE_LAUNCHED_SPOTIFY.store(true, Ordering::SeqCst);
    }

    let timeout_secs = if params.mode == "discover"
        || params.mode == "batch"
        || params.mode == "search_mixes"
    {
        60
    } else {
        45
    };
    let wait_result = tokio::time::timeout(
        Duration::from_secs(timeout_secs),
        serve_bridge(listener, &nonce, &params, was_already_running),
    )
    .await;

    let mut closed_spotify = false;
    if !params.keep_open && BRIDGE_LAUNCHED_SPOTIFY.swap(false, Ordering::SeqCst) {
        close_spotify_cleanly().await;
        closed_spotify = true;
    }

    let payload = match wait_result {
        Ok(Ok(done)) => done,
        Ok(Err(err)) => return Err(err),
        Err(_) => {
            return Err(
                "Timed out waiting for Spicetify mirror extension. Make sure `spicetify apply -n` was run and Spotify is signed in."
                    .to_string(),
            );
        }
    };

    if let Some(ref dbg) = payload.debug {
        log::info!("Refresh Mixes debug: {dbg}");
    }
    log::info!(
        "Refresh Mixes ({}) mirrored: {:?} | discovered: {} | errors: {:?}",
        params.mode,
        payload.mirrored,
        payload.discovered.len(),
        payload.errors
    );

    Ok((payload, started.elapsed().as_millis() as u64, closed_spotify))
}

fn mix_meta_path() -> Option<PathBuf> {
    Some(dirs::data_local_dir()?.join("Eurydice").join("mix_meta.json"))
}

fn normalize_image_url_rust(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Some(hash) = trimmed.strip_prefix("spotify:image:") {
        return Some(format!("https://i.scdn.co/image/{hash}"));
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return Some(trimmed.to_string());
    }
    None
}

pub fn normalize_mix_key(name: &str) -> String {
    let trimmed = name.trim();
    let lower = trimmed.to_lowercase();
    if let Some(stripped) = lower.strip_suffix("(mirror)") {
        stripped.trim().to_string()
    } else {
        lower
    }
}

pub fn strip_mirror_suffix(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.to_lowercase().ends_with("(mirror)") {
        trimmed[..trimmed.len() - "(mirror)".len()].trim().to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn strip_daylist_prefix(name: &str) -> String {
    let trimmed = name.trim();
    let lower = trimmed.to_lowercase();
    if lower.starts_with("daylist") && trimmed.len() > "daylist".len() {
        let rest = &trimmed["daylist".len()..];
        let stripped = rest.trim_start_matches(|c: char| {
            c.is_whitespace() || matches!(c, '•' | '·' | ':' | '-' | '–' | '—')
        });
        if !stripped.is_empty() {
            return stripped.to_string();
        }
    }
    trimmed.to_string()
}

pub fn load_mix_meta() -> HashMap<String, MixMeta> {
    let raw_map: HashMap<String, MixMeta> = mix_meta_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<HashMap<String, MixMeta>>(&s).ok())
        .unwrap_or_default();

    // Normalize all keys without legacy "(mirror)" suffix so old & new entries unify seamlessly
    let mut map: HashMap<String, MixMeta> = HashMap::new();
    for (k, v) in raw_map {
        let key = normalize_mix_key(&k);
        let entry = map.entry(key).or_default();
        if v.mirror_id.is_some() {
            entry.mirror_id = v.mirror_id;
        }
        if let Some(ref dname) = v.display_name {
            let cleaned = strip_daylist_prefix(dname);
            if !cleaned.is_empty() {
                entry.display_name = Some(cleaned);
            }
        }
        if v.source_uri.is_some() {
            entry.source_uri = v.source_uri;
        }
        if v.cover_url.is_some() {
            entry.cover_url = v.cover_url;
        }
        if v.track_count.is_some() {
            entry.track_count = v.track_count;
        }
        if v.last_synced_at.is_some() {
            entry.last_synced_at = match (entry.last_synced_at, v.last_synced_at) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            };
        }
    }

    map
}

fn save_mix_meta_from_payload(payload: &DonePayload) {
    let Some(path) = mix_meta_path() else {
        return;
    };
    let mut merged = load_mix_meta();
    let now_epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;

    let mut changed = false;

    for (k, v) in &payload.covers {
        if let Some(norm) = normalize_image_url_rust(v) {
            let entry = merged.entry(normalize_mix_key(k)).or_default();
            entry.cover_url = Some(norm);
            changed = true;
        }
    }
    for (k, &v) in &payload.track_counts {
        if v > 0 {
            let entry = merged.entry(normalize_mix_key(k)).or_default();
            entry.track_count = Some(v);
            entry.last_synced_at = Some(now_epoch);
            changed = true;
        }
    }
    for (k, v) in &payload.source_uris {
        if let Some(norm) = normalize_playlist_uri(v) {
            let entry = merged.entry(normalize_mix_key(k)).or_default();
            entry.source_uri = Some(norm);
            changed = true;
        }
    }
    for (k, v) in &payload.mirror_ids {
        let id = v.trim();
        if !id.is_empty() {
            let entry = merged.entry(normalize_mix_key(k)).or_default();
            entry.mirror_id = Some(id.to_string());
            changed = true;
        }
    }
    for (k, v) in &payload.display_names {
        let name = v.trim();
        if !name.is_empty() {
            let entry = merged.entry(normalize_mix_key(k)).or_default();
            entry.display_name = Some(name.to_string());
            changed = true;
        }
    }
    for k in &payload.synced_keys {
        let entry = merged.entry(normalize_mix_key(k)).or_default();
        entry.last_synced_at = Some(now_epoch);
        changed = true;
    }

    // Clean up any stray non-"daylist" entry that pointed to the universal Daylist URI
    let before_len = merged.len();
    merged.retain(|k, v| {
        if k != "daylist" && v.source_uri.as_deref() == Some("spotify:playlist:37i9dQZF1EP6YuccBxUcC1") {
            return false;
        }
        true
    });
    if merged.len() != before_len {
        changed = true;
    }

    if changed {
        if let Ok(json) = serde_json::to_string_pretty(&merged) {
            let _ = fs::write(path, json);
        }
    }
}

async fn serve_bridge(
    listener: TcpListener,
    nonce: &str,
    params: &BridgeSyncParams,
    was_already_running: bool,
) -> Result<DonePayload, String> {
    let mut got_sync_ping = false;

    loop {
        let accept_fut = listener.accept();
        let (mut stream, _) = if was_already_running && !got_sync_ping {
            // If Spotify was already open before our extension updated to polling,
            // fail fast in 6s with a clear message instead of hanging for 45s.
            match tokio::time::timeout(Duration::from_secs(6), accept_fut).await {
                Ok(Ok(conn)) => conn,
                Ok(Err(e)) => return Err(format!("Mixes bridge accept error: {e}")),
                Err(_) => {
                    return Err(
                        "Official Spotify is already open with an older extension loaded — close Spotify once and retry so the updated extension loads."
                            .to_string(),
                    );
                }
            }
        } else {
            accept_fut
                .await
                .map_err(|e| format!("Mixes bridge accept error: {e}"))?
        };

        let raw = read_http_request(&mut stream).await?;
        if raw.is_empty() {
            continue;
        }

        let (head, body) = match raw.split_once("\r\n\r\n") {
            Some((h, b)) => (h, b),
            None => (raw.as_str(), ""),
        };

        let first_line = head.lines().next().unwrap_or("");
        let mut parts = first_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("");

        // Handle CORS preflight from Spotify's Chromium renderer
        if method == "OPTIONS" {
            let resp = "HTTP/1.1 204 No Content\r\n\
                Access-Control-Allow-Origin: *\r\n\
                Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
                Access-Control-Allow-Headers: Content-Type\r\n\
                Content-Length: 0\r\n\
                Connection: close\r\n\r\n";
            let _ = stream.write_all(resp.as_bytes()).await;
            continue;
        }

        if method == "GET" && path.starts_with("/sync") {
            got_sync_ping = true;
            let json = serde_json::json!({
                "sync": true,
                "nonce": nonce,
                "mode": params.mode,
                "query": params.query,
                "target": params.target_mix,
                "target_uri": params.target_uri,
                "target_uris": params.target_uris,
                "target_mixes": params.target_mixes,
            })
            .to_string();
            send_json_response(&mut stream, "200 OK", &json).await;
            continue;
        }

        if method == "POST" && path.starts_with("/done") {
            match serde_json::from_str::<DonePayload>(body.trim()) {
                Ok(done) if done.nonce == nonce => {
                    send_json_response(&mut stream, "200 OK", r#"{"received":true}"#).await;
                    return Ok(done);
                }
                Ok(_) => {
                    send_json_response(&mut stream, "403 Forbidden", r#"{"error":"invalid nonce"}"#).await;
                    continue;
                }
                Err(e) => {
                    let err_json = serde_json::json!({ "error": e.to_string() }).to_string();
                    send_json_response(&mut stream, "400 Bad Request", &err_json).await;
                    continue;
                }
            }
        }

        send_json_response(&mut stream, "404 Not Found", r#"{"error":"not found"}"#).await;
    }
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> Result<String, String> {
    let mut data = Vec::with_capacity(2048);
    let mut buf = [0u8; 2048];

    loop {
        let n = match tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buf)).await {
            Ok(Ok(n)) => n,
            Ok(Err(e)) => return Err(format!("Bridge read error: {e}")),
            Err(_) => break,
        };
        if n == 0 {
            break;
        }
        data.extend_from_slice(&buf[..n]);

        if let Some(pos) = find_header_end(&data) {
            let headers = String::from_utf8_lossy(&data[..pos]);
            let content_len = parse_content_length(&headers).unwrap_or(0);
            let body_have = data.len().saturating_sub(pos + 4);
            if body_have >= content_len {
                break;
            }
        }
        if data.len() > 256 * 1024 {
            break;
        }
    }

    Ok(String::from_utf8_lossy(&data).into_owned())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_content_length(headers: &str) -> Option<usize> {
    for line in headers.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("content-length:") {
            if let Ok(len) = rest.trim().parse::<usize>() {
                return Some(len);
            }
        }
    }
    None
}

async fn send_json_response(stream: &mut tokio::net::TcpStream, status: &str, json: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
        Content-Type: application/json\r\n\
        Access-Control-Allow-Origin: *\r\n\
        Content-Length: {}\r\n\
        Connection: close\r\n\r\n{}",
        json.len(),
        json
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.flush().await;
}

fn find_spotify_exe() -> Option<PathBuf> {
    if let Some(roaming) = dirs::config_dir() {
        let standard = roaming.join("Spotify").join("Spotify.exe");
        if standard.exists() {
            return Some(standard);
        }
    }
    if let Some(local) = dirs::data_local_dir() {
        let store = local.join("Microsoft").join("WindowsApps").join("Spotify.exe");
        if store.exists() {
            return Some(store);
        }
    }
    None
}

fn find_spicetify_extensions_dir() -> Option<PathBuf> {
    let roaming = dirs::config_dir()?;
    let spicetify_root = roaming.join("spicetify");
    if spicetify_root.exists() {
        return Some(spicetify_root.join("Extensions"));
    }
    None
}

fn is_spotify_running() -> bool {
    hidden_command("tasklist")
        .args(["/FI", "IMAGENAME eq Spotify.exe", "/NH"])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).contains("Spotify.exe"))
        .unwrap_or(false)
}

async fn is_spotify_running_async() -> bool {
    tokio::task::spawn_blocking(is_spotify_running)
        .await
        .unwrap_or(false)
}

fn launch_spotify_minimized(exe: &PathBuf) -> Result<(), String> {
    let exe_str = exe.to_string_lossy().into_owned();
    // `/belownormal` keeps official Spotify's Chromium boot from starving Eurydice's UI thread
    hidden_command("cmd")
        .args(["/C", "start", "", "/min", "/belownormal", &exe_str, "--minimized"])
        .spawn()
        .map_err(|e| format!("Failed launching Spotify.exe minimized: {e}"))?;
    Ok(())
}

async fn close_spotify_cleanly() {
    // Graceful close first (WM_CLOSE)
    let _ = tokio::task::spawn_blocking(|| {
        let _ = hidden_command("taskkill")
            .args(["/IM", "Spotify.exe"])
            .output();
    })
    .await;
    tokio::time::sleep(Duration::from_millis(1200)).await;
    if is_spotify_running_async().await {
        let _ = tokio::task::spawn_blocking(|| {
            let _ = hidden_command("taskkill")
                .args(["/F", "/IM", "Spotify.exe"])
                .output();
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_content_length() {
        let headers = "POST /done HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 42";
        assert_eq!(parse_content_length(headers), Some(42));
        assert_eq!(find_header_end(b"GET /sync HTTP/1.1\r\n\r\n"), Some(18));
    }
}
