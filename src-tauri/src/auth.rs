use crate::config::{AppPaths, AppSettings};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock};
use url::Url;

const SPOTIFY_AUTHORIZE_URL: &str = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL: &str = "https://accounts.spotify.com/api/token";

/// Scopes needed for Eurydice:
/// - `streaming` enables official Spotify Web Playback SDK & Spotify Connect
/// - `user-library-read` + `user-library-modify` enable pulling Liked Songs & pushing local like/unlike changes
pub const SPOTIFY_SCOPES: &[&str] = &[
    "streaming",
    "user-read-private",
    "user-read-email",
    "playlist-read-private",
    "playlist-read-collaborative",
    "playlist-modify-public",
    "playlist-modify-private",
    "user-library-read",
    "user-library-modify",
    "user-read-playback-state",
    "user-modify-playback-state",
    "user-read-currently-playing",
    "user-read-recently-played",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TokenSet {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: u64,
    pub scope: Option<String>,
}

impl TokenSet {
    pub fn is_expiring_soon(&self) -> bool {
        now_unix().saturating_add(120) >= self.expires_at
    }
}

#[derive(Debug, Deserialize)]
struct SpotifyTokenResponse {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
    scope: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AuthManager {
    paths: AppPaths,
    http: reqwest::Client,
    tokens: Arc<RwLock<Option<TokenSet>>>,
    refresh_lock: Arc<Mutex<()>>,
}

impl AuthManager {
    pub fn new(paths: AppPaths) -> Self {
        let initial = fs::read_to_string(&paths.auth_file)
            .ok()
            .and_then(|s| serde_json::from_str::<TokenSet>(&s).ok());

        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .expect("Failed to build HTTP client");

        Self {
            paths,
            http,
            tokens: Arc::new(RwLock::new(initial)),
            refresh_lock: Arc::new(Mutex::new(())),
        }
    }

    pub async fn is_authenticated(&self) -> bool {
        self.tokens.read().await.is_some()
    }

    pub async fn clear_tokens(&self) -> Result<(), String> {
        *self.tokens.write().await = None;
        if self.paths.auth_file.exists() {
            fs::remove_file(&self.paths.auth_file)
                .map_err(|e| format!("Failed to remove auth file: {e}"))?;
        }
        Ok(())
    }

    async fn persist_tokens(&self, set: &TokenSet) -> Result<(), String> {
        let json = serde_json::to_string_pretty(set)
            .map_err(|e| format!("Failed serializing tokens: {e}"))?;
        fs::write(&self.paths.auth_file, json)
            .map_err(|e| format!("Failed writing auth.json: {e}"))?;
        *self.tokens.write().await = Some(set.clone());
        Ok(())
    }

    /// Runs the full OAuth 2.0 PKCE flow using a temporary local 127.0.0.1 callback server.
    pub async fn start_pkce_login(&self, settings: &AppSettings) -> Result<TokenSet, String> {
        if !settings.has_client_id() {
            return Err("Spotify Client ID is not configured yet.".to_string());
        }

        let verifier = generate_code_verifier();
        let challenge = generate_code_challenge(&verifier);
        let state = generate_random_token(24);
        let redirect_uri = settings.redirect_uri();

        let bind_addr = format!("127.0.0.1:{}", settings.redirect_port);
        let listener = TcpListener::bind(&bind_addr).await.map_err(|e| {
            format!("Could not bind local OAuth callback server on {bind_addr}: {e}")
        })?;

        let mut auth_url = Url::parse(SPOTIFY_AUTHORIZE_URL)
            .map_err(|e| format!("Invalid authorize URL: {e}"))?;
        auth_url
            .query_pairs_mut()
            .append_pair("client_id", settings.client_id.trim())
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", &challenge)
            .append_pair("state", &state)
            .append_pair("scope", &SPOTIFY_SCOPES.join(" "));

        open::that(auth_url.as_str())
            .map_err(|e| format!("Failed to open browser for Spotify login: {e}"))?;

        let code = tokio::time::timeout(
            Duration::from_secs(180),
            wait_for_oauth_callback(listener, "/callback", &state),
        )
        .await
        .map_err(|_| "Spotify login timed out after 3 minutes. Please try again.".to_string())??;

        let token_set = self
            .exchange_code_for_token(settings.client_id.trim(), &code, &redirect_uri, &verifier)
            .await?;

        self.persist_tokens(&token_set).await?;
        Ok(token_set)
    }

    async fn exchange_code_for_token(
        &self,
        client_id: &str,
        code: &str,
        redirect_uri: &str,
        code_verifier: &str,
    ) -> Result<TokenSet, String> {
        let params = [
            ("client_id", client_id),
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("code_verifier", code_verifier),
        ];

        let resp = self
            .http
            .post(SPOTIFY_TOKEN_URL)
            .form(&params)
            .send()
            .await
            .map_err(|e| format!("Network error during token exchange: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("Spotify token exchange failed ({status}): {body}"));
        }

        let parsed: SpotifyTokenResponse = resp
            .json()
            .await
            .map_err(|e| format!("Invalid token response from Spotify: {e}"))?;

        Ok(TokenSet {
            access_token: parsed.access_token,
            refresh_token: parsed.refresh_token,
            expires_at: now_unix().saturating_add(parsed.expires_in),
            scope: parsed.scope,
        })
    }

    pub async fn refresh_access_token(&self, client_id: &str) -> Result<TokenSet, String> {
        let before_access = {
            let guard = self.tokens.read().await;
            guard.as_ref().map(|t| t.access_token.clone())
        };

        // Single-flight lock so concurrent callers (startup / parallel 401s) share one refresh.
        let _refresh_guard = self.refresh_lock.lock().await;

        let existing_refresh = {
            let guard = self.tokens.read().await;
            if let Some(current) = guard.as_ref() {
                if before_access.as_deref() != Some(current.access_token.as_str())
                    && !current.is_expiring_soon()
                {
                    return Ok(current.clone());
                }
            }
            guard
                .as_ref()
                .and_then(|t| t.refresh_token.clone())
                .ok_or_else(|| "No refresh token available; please sign in again.".to_string())?
        };

        let params = [
            ("client_id", client_id.trim()),
            ("grant_type", "refresh_token"),
            ("refresh_token", existing_refresh.as_str()),
        ];

        let resp = self
            .http
            .post(SPOTIFY_TOKEN_URL)
            .form(&params)
            .send()
            .await
            .map_err(|e| format!("Network error refreshing token: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("Spotify token refresh failed ({status}): {body}"));
        }

        let parsed: SpotifyTokenResponse = resp
            .json()
            .await
            .map_err(|e| format!("Invalid refresh response from Spotify: {e}"))?;

        let updated = TokenSet {
            access_token: parsed.access_token,
            refresh_token: parsed.refresh_token.or(Some(existing_refresh)),
            expires_at: now_unix().saturating_add(parsed.expires_in),
            scope: parsed.scope,
        };

        self.persist_tokens(&updated).await?;
        Ok(updated)
    }

    /// Returns a guaranteed-fresh access token, refreshing automatically if near expiry.
    pub async fn get_valid_access_token(&self, client_id: &str) -> Result<String, String> {
        {
            let guard = self.tokens.read().await;
            match guard.as_ref() {
                None => return Err("Not signed in to Spotify.".to_string()),
                Some(t) if !t.is_expiring_soon() => return Ok(t.access_token.clone()),
                Some(_) => {}
            }
        }

        let refreshed = self.refresh_access_token(client_id).await?;
        Ok(refreshed.access_token)
    }
}

async fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_path: &str,
    expected_state: &str,
) -> Result<String, String> {
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|e| format!("OAuth callback accept error: {e}"))?;

        let mut buf = [0u8; 4096];
        let n = stream
            .read(&mut buf)
            .await
            .map_err(|e| format!("Failed reading OAuth callback request: {e}"))?;
        if n == 0 {
            continue;
        }

        let req_str = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_str.lines().next().unwrap_or("");
        let path_part = first_line.split_whitespace().nth(1).unwrap_or("");

        // Ignore favicon or unrelated browser probes
        if !path_part.starts_with(expected_path) {
            let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(resp.as_bytes()).await;
            continue;
        }

        match parse_callback_code(path_part, expected_state) {
            Ok(code) => {
                let html = success_html();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html.len(),
                    html
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
                return Ok(code);
            }
            Err(err_msg) => {
                let html = error_html(&err_msg);
                let resp = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html.len(),
                    html
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
                return Err(err_msg);
            }
        }
    }
}

pub fn parse_callback_code(path_and_query: &str, expected_state: &str) -> Result<String, String> {
    let full = format!("http://127.0.0.1{path_and_query}");
    let parsed = Url::parse(&full).map_err(|e| format!("Malformed callback URL: {e}"))?;

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;

    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            _ => {}
        }
    }

    if let Some(err) = error {
        return Err(format!("Spotify authorization denied: {err}"));
    }

    if state.as_deref() != Some(expected_state) {
        return Err("OAuth state mismatch (CSRF protection triggered).".to_string());
    }

    code.ok_or_else(|| "Missing authorization code in Spotify callback.".to_string())
}

pub fn generate_code_verifier() -> String {
    generate_random_token(64)
}

pub fn generate_code_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let digest = hasher.finalize();
    URL_SAFE_NO_PAD.encode(digest)
}

fn generate_random_token(num_bytes: usize) -> String {
    let mut bytes = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn success_html() -> String {
    r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Eurydice — Signed In</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0f0f12; color:#f4f4f6; font-family:system-ui,-apple-system,sans-serif; }
  .card { background:#181920; border:1px solid #2a2c38; border-radius:16px; padding:32px 40px; text-align:center; max-width:420px; }
  .badge { display:inline-block; background:#1db95422; color:#1db954; border:1px solid #1db95455; padding:4px 12px; border-radius:999px; font-size:12px; font-weight:600; margin-bottom:14px; }
  h1 { margin:0 0 8px; font-size:22px; }
  p { margin:0; color:#a1a5b7; font-size:14px; line-height:1.5; }
</style></head>
<body><div class="card">
  <div class="badge">Connected</div>
  <h1>Signed in to Eurydice</h1>
  <p>You can close this browser tab and return to Eurydice.</p>
</div></body></html>"#.to_string()
}

fn error_html(msg: &str) -> String {
    let safe = msg
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Eurydice — Login Error</title>
<style>
  body {{ margin:0; min-height:100vh; display:grid; place-items:center; background:#0f0f12; color:#f4f4f6; font-family:system-ui,-apple-system,sans-serif; }}
  .card {{ background:#181920; border:1px solid #4a2328; border-radius:16px; padding:32px 40px; text-align:center; max-width:460px; }}
  h1 {{ margin:0 0 8px; font-size:20px; color:#ff6b7a; }}
  p {{ margin:0; color:#a1a5b7; font-size:14px; }}
</style></head>
<body><div class="card">
  <h1>Could not sign in</h1>
  <p>{safe}</p>
</div></body></html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_matches_rfc7636_vector() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(generate_code_challenge(verifier), expected);
    }

    #[test]
    fn callback_parser_validates_state_and_extracts_code() {
        let code = parse_callback_code("/callback?code=abc123&state=xyz789", "xyz789").unwrap();
        assert_eq!(code, "abc123");

        let bad_state = parse_callback_code("/callback?code=abc123&state=wrong", "xyz789");
        assert!(bad_state.is_err());

        let denied = parse_callback_code("/callback?error=access_denied&state=xyz789", "xyz789");
        assert!(denied.is_err());
    }
}
