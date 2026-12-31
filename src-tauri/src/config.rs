use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

pub const DEFAULT_REDIRECT_PORT: u16 = 43821;
pub const DEFAULT_DEVICE_NAME: &str = "Eurydice";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub client_id: String,
    #[serde(default = "default_port")]
    pub redirect_port: u16,
    #[serde(default = "default_device_name")]
    pub device_name: String,
    #[serde(default = "default_volume")]
    pub volume_percent: u8,
    #[serde(default = "default_gpu_enabled")]
    pub gpu_enabled: bool,
}

fn default_port() -> u16 {
    DEFAULT_REDIRECT_PORT
}

fn default_device_name() -> String {
    DEFAULT_DEVICE_NAME.to_string()
}

fn default_volume() -> u8 {
    80
}

fn default_gpu_enabled() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            client_id: String::new(),
            redirect_port: DEFAULT_REDIRECT_PORT,
            device_name: DEFAULT_DEVICE_NAME.to_string(),
            volume_percent: 80,
            gpu_enabled: true,
        }
    }
}

/// Reads `gpu_enabled` directly from `%LOCALAPPDATA%\Eurydice\settings.json` before WebView2
/// initializes so `main.rs` can set `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` prior to launch.
pub fn read_gpu_enabled_early() -> bool {
    let Some(base) = dirs::data_local_dir() else {
        return true;
    };
    let path = base.join("Eurydice").join("settings.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
        .map(|s| s.gpu_enabled)
        .unwrap_or(true)
}

impl AppSettings {
    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}/callback", self.redirect_port)
    }

    pub fn has_client_id(&self) -> bool {
        let trimmed = self.client_id.trim();
        !trimmed.is_empty() && trimmed != "your_spotify_client_id_here"
    }
}

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub root: PathBuf,
    pub settings_file: PathBuf,
    pub auth_file: PathBuf,
    pub cache_dir: PathBuf,
}

impl AppPaths {
    pub fn init() -> Result<Self, String> {
        let base = dirs::data_local_dir()
            .ok_or_else(|| "Could not resolve %LOCALAPPDATA% directory".to_string())?;
        let root = base.join("Eurydice");
        let cache_dir = root.join("cache");

        fs::create_dir_all(&root).map_err(|e| format!("Failed creating data dir: {e}"))?;
        fs::create_dir_all(&cache_dir).map_err(|e| format!("Failed creating cache dir: {e}"))?;

        // Seamless one-time migration from legacy %LOCALAPPDATA%\Featherplay
        let legacy_root = base.join("Featherplay");
        if legacy_root.exists() && !root.join("auth.json").exists() {
            for fname in [
                "auth.json",
                "settings.json",
                "mix_meta.json",
                "mix_covers.json",
                "mix_counts.json",
            ] {
                let src = legacy_root.join(fname);
                let dst = root.join(fname);
                if src.exists() && !dst.exists() {
                    let _ = fs::copy(&src, &dst);
                }
            }
            let legacy_cache = legacy_root.join("cache");
            if let Ok(entries) = fs::read_dir(&legacy_cache) {
                for entry in entries.flatten() {
                    let src = entry.path();
                    if src.is_file() {
                        if let Some(name) = src.file_name() {
                            let dst = cache_dir.join(name);
                            if !dst.exists() {
                                let _ = fs::copy(&src, &dst);
                            }
                        }
                    }
                }
            }
        }

        Ok(Self {
            settings_file: root.join("settings.json"),
            auth_file: root.join("auth.json"),
            root,
            cache_dir,
        })
    }

    pub fn load_settings(&self) -> AppSettings {
        // Load .env if present (safe no-op if missing)
        let _ = dotenvy::dotenv();

        let mut settings = fs::read_to_string(&self.settings_file)
            .ok()
            .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
            .unwrap_or_default();

        // Environment / .env values fill in if settings.json doesn't have a client_id yet
        if !settings.has_client_id() {
            if let Ok(env_id) = std::env::var("SPOTIFY_CLIENT_ID") {
                let trimmed = env_id.trim().to_string();
                if !trimmed.is_empty() && trimmed != "your_spotify_client_id_here" {
                    settings.client_id = trimmed;
                }
            }
        }

        if let Ok(env_port) = std::env::var("SPOTIFY_REDIRECT_PORT") {
            if let Ok(port) = env_port.trim().parse::<u16>() {
                if port >= 1024 {
                    settings.redirect_port = port;
                }
            }
        }

        if let Ok(env_name) = std::env::var("EURYDICE_DEVICE_NAME")
            .or_else(|_| std::env::var("FEATHERPLAY_DEVICE_NAME"))
        {
            let trimmed = env_name.trim();
            if !trimmed.is_empty() {
                settings.device_name = trimmed.to_string();
            }
        }

        // Automatically upgrade legacy default Spotify Connect device name
        if settings.device_name.eq_ignore_ascii_case("Featherplay") {
            settings.device_name = DEFAULT_DEVICE_NAME.to_string();
            let _ = self.save_settings(&settings);
        }

        settings
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        fs::write(&self.settings_file, json)
            .map_err(|e| format!("Failed to write settings.json: {e}"))
    }
}
