use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

const LRCLIB_BASE: &str = "https://lrclib.net/api";
const LYRICS_OVH_BASE: &str = "https://api.lyrics.ovh/v1";
const USER_AGENT: &str = "Eurydice/0.1.0 (https://github.com/Shreyas-Tayal/Eurydice)";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricsResult {
    pub found: bool,
    pub instrumental: bool,
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
    pub matched_track: Option<String>,
    pub matched_artist: Option<String>,
    pub source: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibRecord {
    track_name: Option<String>,
    artist_name: Option<String>,
    album_name: Option<String>,
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LyricsOvhResponse {
    lyrics: Option<String>,
}

impl LyricsResult {
    pub fn not_found() -> Self {
        Self {
            found: false,
            instrumental: false,
            synced_lyrics: None,
            plain_lyrics: None,
            matched_track: None,
            matched_artist: None,
            source: "lrclib".to_string(),
        }
    }

    fn from_record(rec: LrcLibRecord) -> Self {
        let synced = rec
            .synced_lyrics
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let plain = rec
            .plain_lyrics
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let instrumental = rec.instrumental.unwrap_or(false);
        let found = instrumental || synced.is_some() || plain.is_some();
        Self {
            found,
            instrumental,
            synced_lyrics: synced,
            plain_lyrics: plain,
            matched_track: rec.track_name,
            matched_artist: rec.artist_name,
            source: "lrclib".to_string(),
        }
    }
}

/// Strips common Spotify suffixes like `(feat. ...)`, `(From "...")`, `(Remastered 2011)`,
/// `[Deluxe]`, and ` - 2011 Remaster` / ` - Radio Edit` so fallback lookups match cleanly.
pub fn clean_track_title(raw: &str) -> String {
    let mut s = raw
        .trim()
        .replace('\u{2018}', "'")
        .replace('\u{2019}', "'")
        .replace('\u{201C}', "\"")
        .replace('\u{201D}', "\"");

    // Remove trailing parenthetical or bracketed metadata tags
    loop {
        let trimmed = s.trim_end();
        let stripped = if trimmed.ends_with(')') {
            if let Some(open) = trimmed.rfind('(') {
                let inner = trimmed[open + 1..trimmed.len() - 1].to_lowercase();
                if inner.contains("feat")
                    || inner.contains("ft.")
                    || inner.contains("with ")
                    || inner.contains("from ")
                    || inner.contains("remaster")
                    || inner.contains("deluxe")
                    || inner.contains("bonus")
                    || inner.contains("version")
                    || inner.contains("edit")
                    || inner.contains("mono")
                    || inner.contains("stereo")
                    || inner.contains("anniversary")
                    || inner.contains("live")
                    || inner.contains("acoustic")
                    || inner.contains("unplugged")
                    || inner.contains("soundtrack")
                    || inner.contains("original")
                    || inner.contains("explicit")
                    || inner.contains("clean")
                    || inner.contains("slowed")
                    || inner.contains("sped up")
                {
                    Some(trimmed[..open].trim_end().to_string())
                } else {
                    None
                }
            } else {
                None
            }
        } else if trimmed.ends_with(']') {
            trimmed
                .rfind('[')
                .map(|open| trimmed[..open].trim_end().to_string())
        } else {
            None
        };

        match stripped {
            Some(next) if !next.is_empty() => s = next,
            _ => break,
        }
    }

    // Remove ` - Remastered ...` / ` - Radio Edit` / ` - Single Version` / ` - From ...`
    if let Some(idx) = s.find(" - ") {
        let tail = s[idx + 3..].to_lowercase();
        if tail.contains("remaster")
            || tail.contains("edit")
            || tail.contains("version")
            || tail.contains("mix")
            || tail.contains("live")
            || tail.contains("acoustic")
            || tail.contains("unplugged")
            || tail.contains("mono")
            || tail.contains("stereo")
            || tail.contains("deluxe")
            || tail.contains("from ")
            || tail.contains("feat")
            || tail.contains("soundtrack")
            || tail.contains("bonus")
        {
            let head = s[..idx].trim_end();
            if !head.is_empty() {
                s = head.to_string();
            }
        }
    }

    s
}

fn normalize_cmp(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c.is_whitespace() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn cache_key(track_name: &str, artist_name: &str, duration_sec: u64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(track_name.trim().to_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(artist_name.trim().to_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update((duration_sec / 4).to_string().as_bytes());
    let digest = hasher.finalize();
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

static LYRICS_CLIENT: OnceLock<Client> = OnceLock::new();

fn shared_client() -> &'static Client {
    LYRICS_CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| Client::new())
    })
}

async fn try_exact_get(
    client: &Client,
    track_name: &str,
    artist_name: &str,
    album_name: Option<&str>,
    duration_sec: Option<u64>,
) -> Option<LyricsResult> {
    let mut params: Vec<(&str, String)> = vec![
        ("track_name", track_name.to_string()),
        ("artist_name", artist_name.to_string()),
    ];
    if let Some(alb) = album_name.filter(|a| !a.trim().is_empty()) {
        params.push(("album_name", alb.trim().to_string()));
    }
    if let Some(dur) = duration_sec.filter(|&d| d > 0) {
        params.push(("duration", dur.to_string()));
    }

    let resp = client
        .get(format!("{LRCLIB_BASE}/get"))
        .query(&params)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let rec: LrcLibRecord = resp.json().await.ok()?;
    let result = LyricsResult::from_record(rec);
    if result.found {
        Some(result)
    } else {
        None
    }
}

fn pick_best_lrclib_candidate(
    records: Vec<LrcLibRecord>,
    clean_title: &str,
    all_artists: &[String],
    album_name: Option<&str>,
    duration_sec: Option<u64>,
    require_artist_or_album: bool,
) -> Option<LyricsResult> {
    let title_norm = normalize_cmp(clean_title);
    let artist_norms: Vec<String> = all_artists
        .iter()
        .map(|a| normalize_cmp(a))
        .filter(|a| !a.is_empty())
        .collect();
    let album_norm = album_name.map(normalize_cmp).filter(|a| !a.is_empty());

    let mut best: Option<(i32, LyricsResult)> = None;
    for rec in records {
        let cand_title_raw = rec.track_name.as_deref().unwrap_or("");
        let cand_title = normalize_cmp(&clean_track_title(cand_title_raw));
        let cand_artist = normalize_cmp(rec.artist_name.as_deref().unwrap_or(""));
        let cand_album = normalize_cmp(rec.album_name.as_deref().unwrap_or(""));
        let cand_dur = rec.duration;
        let res = LyricsResult::from_record(rec);
        if !res.found {
            continue;
        }

        let title_matches = !title_norm.is_empty()
            && !cand_title.is_empty()
            && (cand_title == title_norm
                || cand_title.contains(&title_norm)
                || title_norm.contains(&cand_title));
        if !title_matches {
            continue;
        }

        let artist_matches = !artist_norms.is_empty()
            && !cand_artist.is_empty()
            && artist_norms
                .iter()
                .any(|a| cand_artist == *a || cand_artist.contains(a) || a.contains(&cand_artist));

        let album_matches = album_norm
            .as_ref()
            .map(|alb| !cand_album.is_empty() && (cand_album == *alb || cand_album.contains(alb) || alb.contains(&cand_album)))
            .unwrap_or(false);

        if require_artist_or_album && !artist_matches && !album_matches {
            continue;
        }

        let mut score: i32 = 0;
        if res.synced_lyrics.is_some() {
            score += 100;
        } else if res.plain_lyrics.is_some() {
            score += 35;
        }

        if cand_title == title_norm {
            score += 75;
        } else {
            score += 40;
        }

        if artist_matches {
            score += 65;
        } else if album_matches {
            score += 45;
        } else {
            score -= 35;
        }

        if let (Some(target), Some(actual)) = (duration_sec, cand_dur) {
            let diff = (target as f64 - actual).abs();
            if diff <= 3.0 {
                score += 80;
            } else if diff <= 8.0 {
                score += 45;
            } else if diff <= 16.0 {
                score += 10;
            } else if diff > 28.0 {
                score -= 90;
            }
        }

        if score >= 55 && best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) {
            best = Some((score, res));
        }
    }

    best.map(|(_, res)| res)
}

async fn try_lrclib_search(
    client: &Client,
    params: &[(&str, String)],
    clean_title: &str,
    all_artists: &[String],
    album_name: Option<&str>,
    duration_sec: Option<u64>,
    require_artist_or_album: bool,
) -> Option<LyricsResult> {
    let resp = client
        .get(format!("{LRCLIB_BASE}/search"))
        .query(params)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let records: Vec<LrcLibRecord> = resp.json().await.ok()?;
    if records.is_empty() {
        return None;
    }
    pick_best_lrclib_candidate(
        records,
        clean_title,
        all_artists,
        album_name,
        duration_sec,
        require_artist_or_album,
    )
}

async fn try_lyrics_ovh_fallback(
    client: &Client,
    clean_title: &str,
    all_artists: &[String],
) -> Option<LyricsResult> {
    // Try up to the first 2 artists on lyrics.ovh (free plain-lyrics backup)
    for artist in all_artists.iter().take(2) {
        let a = artist.trim();
        if a.is_empty() {
            continue;
        }
        let mut url = reqwest::Url::parse(LYRICS_OVH_BASE).ok()?;
        {
            let mut segs = url.path_segments_mut().ok()?;
            segs.push(a);
            segs.push(clean_title);
        }
        let resp = client
            .get(url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok();
        let Some(r) = resp else { continue };
        if !r.status().is_success() {
            continue;
        }
        if let Ok(body) = r.json::<LyricsOvhResponse>().await {
            if let Some(raw) = body.lyrics {
                // lyrics.ovh occasionally prepends "Paroles de la chanson X par Y\r\n"
                let trimmed = raw.trim();
                let cleaned = trimmed
                    .strip_prefix("Paroles de la chanson ")
                    .and_then(|rest| rest.split_once('\n').map(|(_, after)| after.trim()))
                    .unwrap_or(trimmed);
                if !cleaned.is_empty() {
                    return Some(LyricsResult {
                        found: true,
                        instrumental: false,
                        synced_lyrics: None,
                        plain_lyrics: Some(cleaned.to_string()),
                        matched_track: Some(clean_title.to_string()),
                        matched_artist: Some(a.to_string()),
                        source: "lyrics.ovh".to_string(),
                    });
                }
            }
        }
    }
    None
}

pub async fn fetch_lyrics(
    cache_dir: &Path,
    track_name: &str,
    artist_name: &str,
    album_name: Option<&str>,
    duration_ms: Option<u64>,
    force_refresh: bool,
) -> Result<LyricsResult, String> {
    let title = track_name.trim();
    let artist = artist_name.trim();
    if title.is_empty() {
        return Ok(LyricsResult::not_found());
    }

    let duration_sec = duration_ms.map(|ms| (ms + 500) / 1000).filter(|&s| s > 0);
    let lyrics_dir = cache_dir.join("lyrics");
    let key = cache_key(title, artist, duration_sec.unwrap_or(0));
    let cache_path = lyrics_dir.join(format!("{key}.json"));

    if !force_refresh {
        if let Ok(raw) = fs::read_to_string(&cache_path) {
            if let Ok(cached) = serde_json::from_str::<LyricsResult>(&raw) {
                if cached.found {
                    return Ok(cached);
                }
            }
        }
    }

    let client = shared_client();
    let all_artists: Vec<String> = artist
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    let primary_artist = all_artists.first().map(String::as_str).unwrap_or("");
    let clean_title = clean_track_title(title);

    // 1. Exact LRCLIB match with full metadata
    let mut result = try_exact_get(client, title, primary_artist, album_name, duration_sec).await;

    // 2. Cleaned-title exact match without album constraint (handles Remastered / From "..." / feat.)
    if result.is_none() && (clean_title != title || album_name.is_some()) {
        result = try_exact_get(client, &clean_title, primary_artist, None, duration_sec).await;
    }

    // 3. LRCLIB search with cleaned title + primary artist (scores across ALL track artists & album)
    if result.is_none() {
        let q = if primary_artist.is_empty() {
            clean_title.clone()
        } else {
            format!("{clean_title} {primary_artist}")
        };
        result = try_lrclib_search(
            client,
            &[("q", q)],
            &clean_title,
            &all_artists,
            album_name,
            duration_sec,
            false,
        )
        .await;
    }

    // 4. Title-only LRCLIB search (rescues Bollywood / soundtrack / multi-artist tracks where
    //    LRCLIB lists a different featured artist or composer first, requiring strict artist/album match)
    if result.is_none() {
        result = try_lrclib_search(
            client,
            &[("track_name", clean_title.clone())],
            &clean_title,
            &all_artists,
            album_name,
            duration_sec,
            true,
        )
        .await;
    }

    // 5. Plain-lyrics backup via lyrics.ovh when LRCLIB doesn't have the song at all
    if result.is_none() {
        result = try_lyrics_ovh_fallback(client, &clean_title, &all_artists).await;
    }

    let final_res = result.unwrap_or_else(LyricsResult::not_found);
    if final_res.found {
        let _ = fs::create_dir_all(&lyrics_dir);
        if let Ok(json) = serde_json::to_string(&final_res) {
            let _ = fs::write(&cache_path, json);
        }
    }

    Ok(final_res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_remastered_and_feat_suffixes() {
        assert_eq!(
            clean_track_title("Bohemian Rhapsody - Remastered 2011"),
            "Bohemian Rhapsody"
        );
        assert_eq!(
            clean_track_title("Sicko Mode (feat. Drake)"),
            "Sicko Mode"
        );
        assert_eq!(
            clean_track_title("Dreams [2004 Remaster]"),
            "Dreams"
        );
        assert_eq!(
            clean_track_title("Chaar Kadam (From \"PK\")"),
            "Chaar Kadam"
        );
    }
}
