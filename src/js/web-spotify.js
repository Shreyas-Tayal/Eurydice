/**
 * Pure-browser OAuth 2.0 PKCE + Spotify Web API adapter for Eurydice Web (GitHub Pages).
 *
 * - Zero backend server required: runs PKCE SHA-256 directly via Web Crypto API and talks
 *   to `accounts.spotify.com` & `api.spotify.com` with automatic 401 refresh and 429 backoff.
 * - Matches the exact Tauri Rust command contract used by `app.js`, so macOS, Linux, and
 *   Windows browsers (Chrome, Firefox, Edge, Brave) get real 256 kbps AAC Web Playback SDK
 *   streaming alongside the offline Built-in Synth Demo Mode.
 */

const AUTH_BASE = 'https://accounts.spotify.com';
const API_BASE = 'https://api.spotify.com/v1';

const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-read',
  'user-library-modify',
].join(' ');

const SETTINGS_KEY = 'eurydice_web_settings_v1';
const AUTH_KEY = 'eurydice_web_auth_v1';
const PKCE_VERIFIER_KEY = 'eurydice_web_pkce_verifier';
const PKCE_STATE_KEY = 'eurydice_web_pkce_state';

function getWebRedirectUri() {
  return `${window.location.origin}${window.location.pathname}`;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomUrlSafe(byteLength = 48) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function pkceChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        client_id: (parsed.client_id || '').trim(),
        device_name: (parsed.device_name || 'Eurydice Web').trim() || 'Eurydice Web',
        volume_percent:
          typeof parsed.volume_percent === 'number'
            ? Math.max(0, Math.min(100, Math.round(parsed.volume_percent)))
            : 80,
      };
    }
  } catch {
    // Ignore malformed settings
  }
  return { client_id: '', device_name: 'Eurydice Web', volume_percent: 80 };
}

function saveSettings(next) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota issues
  }
}

function loadAuth() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveAuth(auth) {
  try {
    if (!auth) localStorage.removeItem(AUTH_KEY);
    else localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
  } catch {
    // Ignore quota issues
  }
}

function pickBestImage(images) {
  if (!Array.isArray(images) || images.length === 0) return null;
  return images[0]?.url || null;
}

function pickThumbImage(images) {
  if (!Array.isArray(images) || images.length === 0) return null;
  const medium = images.find((img) => img?.width && img.width >= 60 && img.width <= 320);
  return medium?.url || images[images.length - 1]?.url || images[0]?.url || null;
}

function mapTrack(raw, addedAt = null) {
  if (!raw || !raw.uri || raw.is_local) return null;
  const artists = Array.isArray(raw.artists) ? raw.artists : [];
  const album = raw.album || null;
  return {
    id: raw.id || raw.uri.split(':').pop() || '',
    uri: raw.uri,
    name: raw.name || 'Untitled',
    artists: artists.map((a) => a?.name).filter(Boolean),
    artist_ids: artists.map((a) => a?.id).filter(Boolean),
    album_name: album?.name || '',
    album_id: album?.id || null,
    album_art_url: pickBestImage(album?.images),
    album_thumb_url: pickThumbImage(album?.images),
    release_date: album?.release_date || null,
    duration_ms: Number(raw.duration_ms || 0),
    added_at: addedAt || null,
    explicit: Boolean(raw.explicit),
  };
}

function mapArtist(raw) {
  return {
    id: raw.id,
    uri: raw.uri || `spotify:artist:${raw.id}`,
    name: raw.name || 'Unknown Artist',
    image_url: pickBestImage(raw.images),
    genres: Array.isArray(raw.genres) ? raw.genres : [],
    followers: Number(raw.followers?.total || 0),
  };
}

function mapAlbum(raw) {
  const artists = Array.isArray(raw.artists) ? raw.artists : [];
  return {
    id: raw.id,
    uri: raw.uri || `spotify:album:${raw.id}`,
    name: raw.name || 'Unknown Album',
    album_type: raw.album_type || 'album',
    release_date: raw.release_date || null,
    total_tracks: Number(raw.total_tracks || 0),
    image_url: pickBestImage(raw.images),
    artists: artists.map((a) => a?.name).filter(Boolean),
    artist_ids: artists.map((a) => a?.id).filter(Boolean),
  };
}

function mapPlaylist(raw) {
  const rawName = raw.name || 'Untitled Playlist';
  const endsMirror = /\(Mirror\)\s*$/i.test(rawName);
  const cleanName = endsMirror ? rawName.replace(/\s*\(Mirror\)\s*$/i, '').trim() : rawName;
  const desc = raw.description || '';
  const count = Number(raw.items?.total ?? raw.tracks?.total ?? 0);
  const isMirroredMix =
    endsMirror ||
    /\b(?:eurydice|featherplay)\b/i.test(desc) ||
    (count === 50 && /(?:\s+Mix|\s+Radio)$/i.test(cleanName));
  return {
    id: raw.id,
    name: cleanName,
    description: desc,
    owner_name: raw.owner?.display_name || raw.owner?.id || 'Spotify',
    owner_id: raw.owner?.id || null,
    track_count: count,
    image_url: pickBestImage(raw.images),
    thumb_url: pickThumbImage(raw.images),
    uri: raw.uri || `spotify:playlist:${raw.id}`,
    snapshot_id: raw.snapshot_id || '',
    is_mirrored_mix: isMirroredMix,
    source_uri: null,
    last_synced_at: null,
  };
}

function sleep(ms) {
  return new Promise((r) => window.setTimeout(r, ms));
}

export function createWebSpotifyBackend() {
  const memCache = new Map();
  let cachedUser = null;

  async function exchangeCodeForToken(code) {
    const settings = loadSettings();
    const verifier = sessionStorage.getItem(PKCE_VERIFIER_KEY);
    if (!settings.client_id || !verifier) {
      throw new Error('Missing Spotify Client ID or PKCE verifier. Please try signing in again.');
    }

    const body = new URLSearchParams({
      client_id: settings.client_id,
      grant_type: 'authorization_code',
      code,
      redirect_uri: getWebRedirectUri(),
      code_verifier: verifier,
    });

    const resp = await fetch(`${AUTH_BASE}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) {
      throw new Error(data.error_description || data.error || `Token exchange failed (${resp.status})`);
    }

    const auth = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || null,
      expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    };
    saveAuth(auth);
    sessionStorage.removeItem(PKCE_VERIFIER_KEY);
    sessionStorage.removeItem(PKCE_STATE_KEY);
    return auth;
  }

  async function refreshAccessToken() {
    const settings = loadSettings();
    const current = loadAuth();
    if (!settings.client_id || !current?.refresh_token) {
      saveAuth(null);
      throw new Error('Session expired — please sign in with Spotify again.');
    }

    const body = new URLSearchParams({
      client_id: settings.client_id,
      grant_type: 'refresh_token',
      refresh_token: current.refresh_token,
    });

    const resp = await fetch(`${AUTH_BASE}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) {
      saveAuth(null);
      throw new Error(data.error_description || data.error || 'Could not refresh Spotify session.');
    }

    const updated = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || current.refresh_token,
      expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    };
    saveAuth(updated);
    return updated.access_token;
  }

  async function getValidToken(forceRefresh = false) {
    const auth = loadAuth();
    if (!auth?.access_token) {
      throw new Error('Not signed in to Spotify.');
    }
    if (forceRefresh || Date.now() >= (auth.expires_at || 0) - 60_000) {
      return refreshAccessToken();
    }
    return auth.access_token;
  }

  async function apiRequest(method, url, { body = null, allowEmpty = false } = {}) {
    let refreshedOnce = false;
    let retries429 = 0;

    while (true) {
      const token = await getValidToken(false);
      const headers = { Authorization: `Bearer ${token}` };
      if (body !== null) headers['Content-Type'] = 'application/json';

      const resp = await fetch(url, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
      });

      if (resp.status === 401 && !refreshedOnce) {
        refreshedOnce = true;
        await getValidToken(true);
        continue;
      }

      if (resp.status === 429 && retries429 < 3) {
        retries429 += 1;
        const retrySec = Math.min(10, Math.max(1, parseInt(resp.headers.get('Retry-After') || '2', 10)));
        await sleep(retrySec * 1000);
        continue;
      }

      if (resp.status === 204 || (allowEmpty && resp.ok)) {
        return null;
      }

      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        if (resp.status === 403 && text.toLowerCase().includes('premium')) {
          throw new Error('Spotify Premium is required for audio playback controls.');
        }
        throw new Error(`Spotify API ${resp.status}: ${text || resp.statusText}`);
      }

      return resp.json();
    }
  }

  async function handleOAuthCallbackIfPresent() {
    const params = new URLSearchParams(window.location.search);
    const error = params.get('error');
    const code = params.get('code');
    const returnedState = params.get('state');

    if (!error && !code) return { handled: false };

    // Clean query string from URL bar immediately
    window.history.replaceState({}, document.title, getWebRedirectUri());

    if (error) {
      return { handled: true, error: `Spotify sign-in cancelled or failed: ${error}` };
    }

    const expectedState = sessionStorage.getItem(PKCE_STATE_KEY);
    if (expectedState && returnedState !== expectedState) {
      return { handled: true, error: 'OAuth state mismatch — please try signing in again.' };
    }

    try {
      await exchangeCodeForToken(code);
      return { handled: true, error: null };
    } catch (err) {
      return { handled: true, error: String(err) };
    }
  }

  async function getCurrentUser() {
    if (cachedUser) return cachedUser;
    const raw = await apiRequest('GET', `${API_BASE}/me`);
    cachedUser = {
      id: raw.id,
      display_name: raw.display_name || raw.id,
      product: raw.product || null,
      avatar_url: pickBestImage(raw.images),
    };
    return cachedUser;
  }

  async function getPlaylists(forceRefresh = false) {
    if (!forceRefresh && memCache.has('playlists')) return memCache.get('playlists');
    const out = [];
    let url = `${API_BASE}/me/playlists?limit=50`;
    while (url) {
      const page = await apiRequest('GET', url);
      for (const item of page.items || []) {
        if (item?.id) out.push(mapPlaylist(item));
      }
      url = page.next || null;
    }
    memCache.set('playlists', out);
    return out;
  }

  async function getPlaylistTracks(playlistId, forceRefresh = false) {
    const key = `pl:${playlistId}`;
    if (!forceRefresh && memCache.has(key)) return memCache.get(key);

    const out = [];
    let url = `${API_BASE}/playlists/${encodeURIComponent(playlistId)}/items?limit=100`;
    let triedFallback = false;

    while (url) {
      let page;
      try {
        page = await apiRequest('GET', url);
      } catch (err) {
        const msg = String(err);
        if (!triedFallback && out.length === 0 && url.includes('/items?') && (msg.includes('404') || msg.includes('405'))) {
          triedFallback = true;
          url = `${API_BASE}/playlists/${encodeURIComponent(playlistId)}/tracks?limit=100`;
          continue;
        }
        throw err;
      }

      for (const entry of page.items || []) {
        const raw = entry?.item || entry?.track;
        const mapped = mapTrack(raw, entry?.added_at);
        if (mapped) out.push(mapped);
      }
      url = page.next || null;
    }

    memCache.set(key, out);
    return out;
  }

  async function getLikedSongs(forceRefresh = false) {
    if (!forceRefresh && memCache.has('liked_songs')) return memCache.get('liked_songs');
    const out = [];
    let url = `${API_BASE}/me/tracks?limit=50`;
    while (url && out.length < 10000) {
      const page = await apiRequest('GET', url);
      for (const entry of page.items || []) {
        const mapped = mapTrack(entry?.track, entry?.added_at);
        if (mapped) out.push(mapped);
      }
      url = page.next || null;
    }
    memCache.set('liked_songs', out);
    memCache.set('liked_uris', out.map((t) => t.uri));
    return out;
  }

  async function getLikedUris(forceRefresh = false) {
    if (!forceRefresh && memCache.has('liked_uris')) return memCache.get('liked_uris');
    const songs = await getLikedSongs(forceRefresh);
    return songs.map((t) => t.uri);
  }

  async function pushLikedChanges(addUris = [], removeUris = []) {
    const chunked = (arr, size) => {
      const res = [];
      for (let i = 0; i < arr.length; i += size) res.push(arr.slice(i, i + size));
      return res;
    };

    for (const chunk of chunked(addUris, 40)) {
      const qs = new URLSearchParams({ uris: chunk.join(',') });
      await apiRequest('PUT', `${API_BASE}/me/library?${qs.toString()}`, { allowEmpty: true });
    }
    for (const chunk of chunked(removeUris, 40)) {
      const qs = new URLSearchParams({ uris: chunk.join(',') });
      await apiRequest('DELETE', `${API_BASE}/me/library?${qs.toString()}`, { allowEmpty: true });
    }
    return getLikedSongs(true);
  }

  async function handleInvoke(cmd, args = {}) {
    switch (cmd) {
      case 'get_bootstrap_state': {
        const settings = loadSettings();
        const auth = loadAuth();
        let is_authenticated = Boolean(auth?.access_token && settings.client_id);
        let user = null;
        if (is_authenticated) {
          try {
            user = await getCurrentUser();
          } catch {
            is_authenticated = false;
            saveAuth(null);
          }
        }
        return {
          client_id: settings.client_id,
          device_name: settings.device_name,
          redirect_port: 443,
          redirect_uri: getWebRedirectUri(),
          volume_percent: settings.volume_percent,
          is_authenticated,
          user,
        };
      }

      case 'save_client_config': {
        const prev = loadSettings();
        const next = {
          client_id: (args.clientId ?? prev.client_id ?? '').trim(),
          device_name: (args.deviceName ?? prev.device_name ?? 'Eurydice Web').trim() || 'Eurydice Web',
          volume_percent: prev.volume_percent ?? 80,
        };
        saveSettings(next);
        return handleInvoke('get_bootstrap_state');
      }

      case 'start_spotify_login': {
        const settings = loadSettings();
        if (!settings.client_id) {
          throw new Error('Please paste your Spotify Client ID first.');
        }
        const verifier = randomUrlSafe(48);
        const stateStr = randomUrlSafe(18);
        const challenge = await pkceChallenge(verifier);
        sessionStorage.setItem(PKCE_VERIFIER_KEY, verifier);
        sessionStorage.setItem(PKCE_STATE_KEY, stateStr);

        const params = new URLSearchParams({
          client_id: settings.client_id,
          response_type: 'code',
          redirect_uri: getWebRedirectUri(),
          code_challenge_method: 'S256',
          code_challenge: challenge,
          state: stateStr,
          scope: SCOPES,
        });
        window.location.assign(`${AUTH_BASE}/authorize?${params.toString()}`);
        return new Promise(() => {}); // Browser redirects away
      }

      case 'logout':
        saveAuth(null);
        cachedUser = null;
        memCache.clear();
        return null;

      case 'get_access_token':
        return getValidToken(false);

      case 'get_current_user':
        return getCurrentUser();

      case 'get_playlists':
        return getPlaylists(Boolean(args.forceRefresh));

      case 'get_playlist_tracks':
        return getPlaylistTracks(args.playlistId, Boolean(args.forceRefresh));

      case 'get_liked_uris':
        return getLikedUris(Boolean(args.forceRefresh));

      case 'get_liked_songs':
        return getLikedSongs(Boolean(args.forceRefresh));

      case 'push_liked_changes':
        return pushLikedChanges(args.addUris || [], args.removeUris || []);

      case 'search_spotify': {
        const q = (args.query || '').trim();
        const offset = Math.max(0, Number(args.offset || 0));
        const qs = new URLSearchParams({
          q,
          type: 'track,album,artist',
          limit: '10',
          offset: String(offset),
        });
        const data = await apiRequest('GET', `${API_BASE}/search?${qs.toString()}`);
        return {
          tracks: (data.tracks?.items || []).map((t) => mapTrack(t)).filter(Boolean),
          albums: (data.albums?.items || []).filter(Boolean).map(mapAlbum),
          artists: (data.artists?.items || []).filter(Boolean).map(mapArtist),
          playlists: [],
          offset,
          limit: 10,
        };
      }

      case 'get_artist_detail': {
        const id = encodeURIComponent(args.artistId);
        const [rawArtist, rawAlbums] = await Promise.all([
          apiRequest('GET', `${API_BASE}/artists/${id}`),
          apiRequest('GET', `${API_BASE}/artists/${id}/albums?include_groups=album,single&limit=10`),
        ]);
        const artist = mapArtist(rawArtist);
        const albums = (rawAlbums.items || [])
          .filter(Boolean)
          .map(mapAlbum)
          .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || ''));

        let topTracks = [];
        try {
          const rawTop = await apiRequest('GET', `${API_BASE}/artists/${id}/top-tracks?market=from_token`);
          topTracks = (rawTop?.tracks || []).filter(Boolean).map(mapTrack).slice(0, 10);
        } catch {
          // Fallback to popularity-sorted plain artist search on personal-tier API
          const cleanName = artist.name.replace(/"/g, '').trim();
          const nameLow = cleanName.toLowerCase();
          const seenNames = new Set();
          const collectFrom = async (query, offset = 0) => {
            const rawSearch = await apiRequest(
              'GET',
              `${API_BASE}/search?q=${encodeURIComponent(query)}&type=track&limit=10&offset=${offset}`
            ).catch(() => null);
            const items = (rawSearch?.tracks?.items || []).filter(Boolean).map(mapTrack);
            for (const t of items) {
              if (topTracks.length >= 10) break;
              if (
                !(t.artist_ids.includes(artist.id) || t.artists.some((a) => a.toLowerCase() === nameLow))
              ) {
                continue;
              }
              const k = t.name.toLowerCase();
              if (!seenNames.has(k)) {
                seenNames.add(k);
                topTracks.push(t);
              }
            }
          };
          await collectFrom(cleanName, 0);
          if (topTracks.length < 8) await collectFrom(cleanName, 10);
          if (topTracks.length < 6) await collectFrom(`artist:${cleanName}`, 0);
        }

        const cachedLiked = memCache.get('liked_songs') || [];
        const nameLow = artist.name.toLowerCase();
        const likedTracks = cachedLiked.filter(
          (t) => t.artist_ids?.includes(artist.id) || t.artists?.some((a) => a.toLowerCase() === nameLow)
        );

        return {
          artist,
          top_tracks: topTracks,
          liked_tracks: likedTracks,
          albums,
        };
      }

      case 'get_album_detail': {
        const id = encodeURIComponent(args.albumId);
        const rawAlbum = await apiRequest('GET', `${API_BASE}/albums/${id}`);
        const album = mapAlbum(rawAlbum);
        const tracks = (rawAlbum.tracks?.items || [])
          .map((t) =>
            mapTrack({
              ...t,
              album: {
                id: album.id,
                name: album.name,
                images: rawAlbum.images || [],
                release_date: album.release_date,
              },
            })
          )
          .filter(Boolean);
        return { album, tracks };
      }

      case 'start_playback': {
        const uris = Array.isArray(args.trackUris) ? args.trackUris : [];
        if (uris.length === 0) return null;
        const idx = Math.max(0, Math.min(Number(args.startIndex || 0), uris.length - 1));
        const windowUris = uris.slice(idx, idx + 100);
        const qs = args.deviceId ? `?device_id=${encodeURIComponent(args.deviceId)}` : '';
        await apiRequest('PUT', `${API_BASE}/me/player/play${qs}`, {
          body: {
            uris: windowUris,
            position_ms: Math.max(0, Number(args.seekToMs || 0)),
          },
          allowEmpty: true,
        });
        return null;
      }

      case 'get_remote_playback_state': {
        const data = await apiRequest('GET', `${API_BASE}/me/player`, { allowEmpty: true });
        if (!data || !data.device) return null;
        return {
          is_playing: Boolean(data.is_playing),
          progress_ms: Number(data.progress_ms || 0),
          device_id: data.device.id || null,
          device_name: data.device.name || 'Another Device',
          device_type: data.device.type || 'Unknown',
          volume_percent:
            typeof data.device.volume_percent === 'number' ? data.device.volume_percent : null,
          track: data.item ? mapTrack(data.item) : null,
        };
      }

      case 'remote_player_command': {
        const actionMap = {
          play: ['PUT', 'me/player/play'],
          pause: ['PUT', 'me/player/pause'],
          next: ['POST', 'me/player/next'],
          previous: ['POST', 'me/player/previous'],
          seek: ['PUT', 'me/player/seek'],
          volume: ['PUT', 'me/player/volume'],
          repeat_off: ['PUT', 'me/player/repeat'],
          repeat_context: ['PUT', 'me/player/repeat'],
          repeat_track: ['PUT', 'me/player/repeat'],
        };
        const spec = actionMap[args.action];
        if (!spec) throw new Error(`Unknown remote action: ${args.action}`);
        const [method, path] = spec;
        const qs = new URLSearchParams();
        if (args.action === 'seek') qs.set('position_ms', String(Math.max(0, Number(args.value || 0))));
        if (args.action === 'volume') {
          qs.set('volume_percent', String(Math.max(0, Math.min(100, Number(args.value || 80)))));
        }
        if (args.action.startsWith('repeat_')) {
          qs.set('state', args.action.replace('repeat_', ''));
        }
        if (args.deviceId) qs.set('device_id', args.deviceId);
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        await apiRequest(method, `${API_BASE}/${path}${suffix}`, { allowEmpty: true });
        return null;
      }

      case 'get_available_devices': {
        const data = await apiRequest('GET', `${API_BASE}/me/player/devices`);
        const raw = Array.isArray(data?.devices) ? data.devices : [];
        return raw
          .filter((d) => d && d.id)
          .map((d) => ({
            id: d.id,
            name: d.name || 'Spotify Device',
            device_type: d.type || 'Computer',
            is_active: Boolean(d.is_active),
            is_restricted: Boolean(d.is_restricted),
            volume_percent: typeof d.volume_percent === 'number' ? d.volume_percent : null,
          }));
      }

      case 'transfer_playback':
        await apiRequest('PUT', `${API_BASE}/me/player`, {
          body: { device_ids: [args.deviceId], play: Boolean(args.play) },
          allowEmpty: true,
        });
        return null;

      case 'add_to_queue': {
        const qs = new URLSearchParams({ uri: args.trackUri });
        if (args.deviceId) qs.set('device_id', args.deviceId);
        await apiRequest('POST', `${API_BASE}/me/player/queue?${qs.toString()}`, { allowEmpty: true });
        return null;
      }

      case 'create_playlist': {
        const payload = {
          name: String(args.name || '').trim(),
          description: String(args.description || '').trim(),
          public: Boolean(args.isPublic),
        };
        let raw;
        try {
          raw = await apiRequest('POST', `${API_BASE}/me/playlists`, { body: payload });
        } catch (err) {
          if (String(err).includes('404') || String(err).includes('405')) {
            const me = cachedUser || (await handleInvoke('get_current_user'));
            raw = await apiRequest('POST', `${API_BASE}/users/${encodeURIComponent(me.id)}/playlists`, {
              body: payload,
            });
          } else {
            throw err;
          }
        }
        memCache.delete('playlists');
        const mapped = mapPlaylist(raw);
        const me = cachedUser;
        if (me?.display_name && (mapped.owner_id === me.id || mapped.owner_name === me.id)) {
          mapped.owner_name = me.display_name;
        }
        return mapped;
      }

      case 'rename_playlist': {
        const cleanName = String(args.name || '').trim();
        const cleanDesc = String(args.description || '').trim();
        const body = { name: cleanName };
        if (cleanDesc) body.description = cleanDesc;
        const url = `${API_BASE}/playlists/${encodeURIComponent(args.playlistId)}`;
        try {
          await apiRequest('PUT', url, { body, allowEmpty: true });
        } catch (err) {
          if (cleanDesc && String(err).includes('400')) {
            await apiRequest('PUT', url, { body: { name: cleanName }, allowEmpty: true });
          } else {
            throw err;
          }
        }
        memCache.delete('playlists');
        return null;
      }

      case 'delete_playlist': {
        const pid = String(args.playlistId || '').trim();
        const libParams = new URLSearchParams({ uris: `spotify:playlist:${pid}` });
        try {
          await apiRequest('DELETE', `${API_BASE}/me/library?${libParams}`, { allowEmpty: true });
        } catch (err) {
          const msg = String(err);
          if (msg.includes('400') || msg.includes('404') || msg.includes('405')) {
            await apiRequest('DELETE', `${API_BASE}/playlists/${encodeURIComponent(pid)}/followers`, {
              allowEmpty: true,
            });
          } else {
            throw err;
          }
        }
        memCache.delete(`pl:${pid}`);
        memCache.delete('playlists');
        return null;
      }

      case 'add_tracks_to_playlist': {
        const pid = encodeURIComponent(args.playlistId);
        const body = { uris: Array.isArray(args.uris) ? args.uris : [] };
        try {
          await apiRequest('POST', `${API_BASE}/playlists/${pid}/items`, { body, allowEmpty: true });
        } catch (err) {
          if (String(err).includes('404') || String(err).includes('405')) {
            await apiRequest('POST', `${API_BASE}/playlists/${pid}/tracks`, { body, allowEmpty: true });
          } else {
            throw err;
          }
        }
        memCache.delete(`pl:${args.playlistId}`);
        memCache.delete('playlists');
        return null;
      }

      case 'remove_tracks_from_playlist': {
        const pid = encodeURIComponent(args.playlistId);
        const items = (Array.isArray(args.uris) ? args.uris : []).map((uri) => ({ uri }));
        try {
          await apiRequest('DELETE', `${API_BASE}/playlists/${pid}/items`, {
            body: { items },
            allowEmpty: true,
          });
        } catch (err) {
          if (String(err).includes('404') || String(err).includes('405') || String(err).includes('400')) {
            await apiRequest('DELETE', `${API_BASE}/playlists/${pid}/tracks`, {
              body: { tracks: items },
              allowEmpty: true,
            });
          } else {
            throw err;
          }
        }
        memCache.delete(`pl:${args.playlistId}`);
        memCache.delete('playlists');
        return null;
      }

      case 'save_volume': {
        const prev = loadSettings();
        saveSettings({
          ...prev,
          volume_percent: Math.max(0, Math.min(100, Math.round(Number(args.percent ?? 80)))),
        });
        return null;
      }

      case 'get_lyrics': {
        const title = String(args.trackName || '').trim();
        const allArtists = String(args.artistName || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const artist = allArtists[0] || '';
        const album = String(args.albumName || '').trim();
        const durSec = args.durationMs ? Math.round(Number(args.durationMs) / 1000) : 0;
        if (!title) {
          return { found: false, instrumental: false, synced_lyrics: null, plain_lyrics: null, source: 'lrclib' };
        }
        const cacheKey = `lrc|${title.toLowerCase()}|${artist.toLowerCase()}|${Math.floor(durSec / 4)}`;
        if (!args.forceRefresh && memCache.has(cacheKey)) {
          return memCache.get(cacheKey);
        }
        const stripTitleDecorations = (raw) => {
          let s = String(raw || '')
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/[\u201C\u201D]/g, '"')
            .trim();
          let prev;
          do {
            prev = s;
            s = s
              .replace(/\s*\((?:feat\.?|ft\.?|with |from |remaster|deluxe|bonus|version|edit|mono|stereo|anniversary|live|acoustic|unplugged|soundtrack|original|explicit|clean|slowed|sped up)[^)]*\)\s*$/i, '')
              .replace(/\s*\[[^\]]*\]\s*$/, '')
              .replace(/\s+-\s+(?:.*(?:remaster|edit|version|mix|live|acoustic|unplugged|deluxe|from |feat|soundtrack|bonus|mono|stereo).*)$/i, '')
              .trim();
          } while (s && s !== prev);
          return s || String(raw || '').trim();
        };
        const cleanTitle = stripTitleDecorations(title);

        const fetchWithTimeout = async (url, timeoutMs = 10_000) => {
          const ctrl = new AbortController();
          const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
          try {
            return await fetch(url, { signal: ctrl.signal });
          } catch {
            return null;
          } finally {
            window.clearTimeout(timer);
          }
        };

        const norm = (s) =>
          String(s || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const mapRecord = (rec) => {
          if (!rec) return null;
          const synced = rec.syncedLyrics?.trim() || null;
          const plain = rec.plainLyrics?.trim() || null;
          const instrumental = Boolean(rec.instrumental);
          if (!instrumental && !synced && !plain) return null;
          return {
            found: true,
            instrumental,
            synced_lyrics: synced,
            plain_lyrics: plain,
            matched_track: rec.trackName || null,
            matched_artist: rec.artistName || null,
            source: 'lrclib',
          };
        };

        const tryGet = async (t, a, alb) => {
          const qs = new URLSearchParams({ track_name: t, artist_name: a });
          if (alb) qs.set('album_name', alb);
          if (durSec > 0) qs.set('duration', String(durSec));
          const r = await fetchWithTimeout(`https://lrclib.net/api/get?${qs.toString()}`);
          if (!r || !r.ok) return null;
          return mapRecord(await r.json().catch(() => null));
        };

        const trySearch = async (paramsObj, requireArtistOrAlbum) => {
          const qs = new URLSearchParams(paramsObj);
          const r = await fetchWithTimeout(`https://lrclib.net/api/search?${qs.toString()}`);
          if (!r || !r.ok) return null;
          const list = (await r.json().catch(() => [])) || [];
          const tNorm = norm(cleanTitle);
          const aNorms = allArtists.map(norm).filter(Boolean);
          const albNorm = norm(album);
          let bestScore = 54;
          let best = null;
          for (const rec of list) {
            const mapped = mapRecord(rec);
            if (!mapped) continue;
            const ct = norm(stripTitleDecorations(rec.trackName || ''));
            const ca = norm(rec.artistName || '');
            const calb = norm(rec.albumName || '');
            if (!tNorm || !ct || !(ct === tNorm || ct.includes(tNorm) || tNorm.includes(ct))) continue;
            const artistMatch = Boolean(ca) && aNorms.some((a) => ca === a || ca.includes(a) || a.includes(ca));
            const albumMatch = Boolean(albNorm && calb && (calb === albNorm || calb.includes(albNorm) || albNorm.includes(calb)));
            if (requireArtistOrAlbum && !artistMatch && !albumMatch) continue;
            let s = mapped.synced_lyrics ? 100 : mapped.plain_lyrics ? 35 : 0;
            s += ct === tNorm ? 75 : 40;
            s += artistMatch ? 65 : albumMatch ? 45 : -35;
            if (durSec > 0 && typeof rec.duration === 'number') {
              const diff = Math.abs(durSec - rec.duration);
              s += diff <= 3 ? 80 : diff <= 8 ? 45 : diff <= 16 ? 10 : diff > 28 ? -90 : 0;
            }
            if (s > bestScore) {
              bestScore = s;
              best = mapped;
            }
          }
          return best;
        };

        let found = await tryGet(title, artist, album);
        if (!found && (cleanTitle !== title || album)) {
          found = await tryGet(cleanTitle, artist, '');
        }
        if (!found) {
          found = await trySearch({ q: `${cleanTitle} ${artist}`.trim() }, false);
        }
        if (!found) {
          found = await trySearch({ track_name: cleanTitle }, true);
        }
        if (!found) {
          for (const a of allArtists.slice(0, 2)) {
            const r = await fetchWithTimeout(
              `https://api.lyrics.ovh/v1/${encodeURIComponent(a)}/${encodeURIComponent(cleanTitle)}`,
              6_000
            );
            if (!r || !r.ok) continue;
            const data = await r.json().catch(() => null);
            const raw = data?.lyrics?.trim();
            if (raw) {
              const cleaned = raw.startsWith('Paroles de la chanson ')
                ? raw.slice(raw.indexOf('\n') + 1).trim()
                : raw;
              if (cleaned) {
                found = {
                  found: true,
                  instrumental: false,
                  synced_lyrics: null,
                  plain_lyrics: cleaned,
                  matched_track: cleanTitle,
                  matched_artist: a,
                  source: 'lyrics.ovh',
                };
                break;
              }
            }
          }
        }
        const out = found || {
          found: false,
          instrumental: false,
          synced_lyrics: null,
          plain_lyrics: null,
          matched_track: null,
          matched_artist: null,
          source: 'lrclib',
        };
        if (out.found) memCache.set(cacheKey, out);
        return out;
      }

      case 'open_external_url': {
        const rawUrl = String(args.url || '').trim();
        if (rawUrl.startsWith('https://') || rawUrl.startsWith('http://')) {
          window.open(rawUrl, '_blank', 'noopener,noreferrer');
        }
        return null;
      }

      case 'clear_cache':
        memCache.clear();
        return null;

      default:
        return null;
    }
  }

  return {
    handleOAuthCallbackIfPresent,
    handleInvoke,
  };
}
