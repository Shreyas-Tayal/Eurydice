import { fisherYatesShuffle } from './shuffle.js';
import { getDefaultDirection, getSortLabel, sortTracks } from './sort.js';
import {
  filterTracksLocal,
  formatAddedDate,
  formatDuration,
  formatTotalDuration,
  fuzzyScore,
} from './search.js';
import { SpotifySdkPlayer } from './sdk-player.js';
import { showToast } from './toast.js';

const IS_TAURI = Boolean(window.__TAURI__?.core?.invoke);
const rawInvoke = IS_TAURI ? window.__TAURI__.core.invoke : async () => null;
const RELEASES_URL = 'https://github.com/Shreyas-Tayal/Eurydice/releases';

let webBackend = null;
let webBackendPromise = null;
let demoBackend = null;
let demoSynth = null;

async function ensureWebBackend() {
  if (IS_TAURI) return null;
  if (webBackend) return webBackend;
  if (!webBackendPromise) {
    webBackendPromise = import('./web-spotify.js').then(({ createWebSpotifyBackend }) => {
      webBackend = createWebSpotifyBackend();
      return webBackend;
    });
  }
  return webBackendPromise;
}

const DEMO_INTERCEPTED_CMDS = new Set([
  'get_playlists',
  'get_playlist_tracks',
  'get_liked_songs',
  'get_liked_uris',
  'push_liked_changes',
  'get_artist_detail',
  'get_album_detail',
  'search_spotify',
  'get_lyrics',
  'add_to_queue',
  'create_playlist',
  'rename_playlist',
  'delete_playlist',
  'add_tracks_to_playlist',
  'remove_tracks_from_playlist',
  'get_remote_playback_state',
  'save_volume',
  'clear_cache',
]);

async function invoke(cmd, args = {}) {
  if (state?.isDemoMode && demoBackend) {
    if (DEMO_INTERCEPTED_CMDS.has(cmd)) {
      return demoBackend.handleInvoke(cmd, args);
    }
    if (!IS_TAURI) return null;
  }
  if (!IS_TAURI) {
    if (cmd === 'open_external_url' && args?.url) {
      window.open(args.url, '_blank', 'noopener,noreferrer');
      return null;
    }
    const wb = await ensureWebBackend();
    if (wb) return wb.handleInvoke(cmd, args);
  }
  return rawInvoke(cmd, args);
}

const state = {
  isDemoMode: false,
  bootstrap: null,
  playlists: [],
  activeView: 'home', // 'home' | 'moods' | 'playlist' | 'search' | 'artist' | 'album' | 'lyrics'
  navHistory: [],
  navForward: [],
  preMuteVolume: 80,
  sleepTimer: { mode: null, endsAt: 0, timeoutId: null, uiIntervalId: null },
  moodsFilter: '',
  moodsSort: 'last_played',
  dismissedMixesPromo: localStorage.getItem('eurydice_dismiss_mixes_promo') === 'true',
  lastPlayedByPlaylist: new Map(), // playlistId, 'liked', or 'album:<id>' -> epochMs
  recentAlbumsById: new Map(), // albumId -> compact album metadata for Recently Played
  moodAddedAt: new Map(), // playlistId -> epochMs (newly added moods float to front)
  activePlaylistId: null, // 'liked' or Spotify playlist id
  activePlaylistMeta: null,
  playingContext: null, // { type: 'playlist' | 'album' | 'artist', id: string }
  activeArtist: null,
  activeAlbum: null,
  isRefreshingMixes: false,
  isScanningMixes: false,
  discoveredMixes: [],
  discoveredMixFilter: '',
  selectedDiscoveredUris: new Set(),
  selectedChecklistIds: new Set(),
  dismissedStaleIds: new Set(),
  serverLikedTracks: [],
  serverLikedUris: new Set(),
  pendingLikes: new Map(), // uri -> TrackItem
  pendingUnlikes: new Set(), // uri
  isPushingLikes: false,
  isMinimized: false,
  isFocused: true,
  isHibernated: false,
  isMiniMode: false,
  liveWhenUnfocused: localStorage.getItem('eurydice_live_unfocused') === 'true',
  idleTrimEnabled: localStorage.getItem('eurydice_idle_trim') !== 'false',
  coverQuality: localStorage.getItem('eurydice_cover_quality') || 'high',
  gpuEnabledAtLaunch: null,
  gpuEnabled: false,
  lastWindowTitle: 'Eurydice',
  homeShelfScroll: new Map(),
  lastPlaybackSyncAt: Date.now(),
  originalTracks: [],
  displayTracks: [],
  filteredTracks: [],
  virtualRangeKey: '',
  isShuffled: false,
  queueOutOfSync: false,
  queueDirtyFromUri: null,
  playNextQueue: [], // [{ id, track }]
  manualQueue: [], // [{ id, track }]
  playingQueueUris: [], // ordered URIs of the active playback queue (playlist/album/artist/quick-play)
  queueTab: 'upnext', // 'upnext' | 'history'
  playHistory: [], // [{ uri, name, artists, artist_ids, album_name, album_id, album_art_url, album_thumb_url, duration_ms, played_at }]
  availableDevices: [],
  audioOutputs: [],
  devicesTab: 'connect', // 'connect' | 'output'
  isLoadingDevices: false,
  playNextAnchorUri: null,
  playNextResumeUri: null,
  isAdvancingPlayNext: false,
  playlistEditorMode: 'create',
  playlistEditorTarget: null,
  playlistEditorPendingTrack: null,
  pendingDeletePlaylist: null,
  sortBy: 'custom',
  sortDir: 'asc',
  viewMode: (localStorage.getItem('eurydice_view_mode') ?? localStorage.getItem('featherplay_view_mode')) === 'compact' ? 'compact' : 'list',
  theme: localStorage.getItem('eurydice_theme') || localStorage.getItem('featherplay_theme') || 'violet',
  mode: localStorage.getItem('eurydice_mode') === 'light' ? 'light' : 'dark',
  ambientEffects: localStorage.getItem('eurydice_visual_style') !== 'minimal',
  miniStudyTimer: localStorage.getItem('eurydice_mini_study_timer') === 'true',
  studyTimerMode: localStorage.getItem('eurydice_study_timer_mode') === 'stopwatch' ? 'stopwatch' : 'countdown',
  studyTimerMins: Math.max(1, Math.min(360, Number(localStorage.getItem('eurydice_study_timer_mins')) || 25)),
  stageShowArt: localStorage.getItem('eurydice_stage_art') !== 'false',
  playbackShuffle: (localStorage.getItem('eurydice_playback_shuffle') ?? localStorage.getItem('featherplay_playback_shuffle')) === 'true',
  repeatMode: ['once', 'track'].includes(localStorage.getItem('eurydice_repeat_mode'))
    ? localStorage.getItem('eurydice_repeat_mode')
    : 'off', // 'off' | 'once' | 'track'
  trackFilter: '',
  playlistFilter: '',
  trackIndexByUri: new Map(),
  playback: {
    connected: false,
    is_active_local: false,
    device_id: null,
    device_name: 'Eurydice',
    remote_device_id: null,
    remote_device_name: null,
    is_playing: false,
    current_track_uri: null,
    current_track_meta: null,
    sdk_next_tracks: [],
    position_ms: 0,
    duration_ms: 0,
    volume_percent: 80,
    status_message: 'Disconnected',
  },
  isSeeking: false,
  searchQuery: '',
  searchOffset: 0,
  searchTab: 'all',
  searchResults: null,
};

const MAX_TRACK_INDEX_SIZE = 1500;

function indexTrack(track) {
  if (!track?.uri) return;
  if (state.trackIndexByUri.has(track.uri)) {
    state.trackIndexByUri.delete(track.uri);
  }
  state.trackIndexByUri.set(track.uri, track);
  if (state.trackIndexByUri.size > MAX_TRACK_INDEX_SIZE) {
    const activeUri = state.playback.current_track_uri;
    for (const key of state.trackIndexByUri.keys()) {
      if (state.trackIndexByUri.size <= MAX_TRACK_INDEX_SIZE) break;
      if (key === activeUri) continue;
      state.trackIndexByUri.delete(key);
    }
  }
}

const PENDING_LIKES_KEY = 'eurydice_pending_likes_v1';
const LAST_PLAYED_KEY = 'eurydice_last_played_v1';
const RECENT_ALBUMS_KEY = 'eurydice_recent_albums_v1';
const MOOD_ADDED_KEY = 'eurydice_mood_added_v1';
const LAST_PLAYED_MAX_ENTRIES = 60;
const LAST_PLAYED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RECENTLY_PLAYED_SHELF_LIMIT = 10;

function compactAlbumMeta(alb) {
  if (!alb?.id || !alb?.name) return null;
  const artistName =
    alb.artist_name ||
    (Array.isArray(alb.artists) ? alb.artists.filter(Boolean).join(', ') : '');
  return {
    id: alb.id,
    name: alb.name,
    image_url: alb.image_url || null,
    release_date: alb.release_date || '',
    album_type: alb.album_type || 'album',
    artist_name: artistName || '',
    total_tracks: Number(alb.total_tracks || 0),
  };
}

function pruneLastPlayedMap() {
  const cutoff = Date.now() - LAST_PLAYED_MAX_AGE_MS;
  const fresh = Array.from(state.lastPlayedByPlaylist.entries())
    .filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts) && ts >= cutoff)
    .sort((a, b) => b[1] - a[1])
    .slice(0, LAST_PLAYED_MAX_ENTRIES);
  state.lastPlayedByPlaylist = new Map(fresh);
  const keptAlbumIds = new Set(
    fresh.filter(([k]) => k.startsWith('album:')).map(([k]) => k.slice(6))
  );
  for (const id of Array.from(state.recentAlbumsById.keys())) {
    if (!keptAlbumIds.has(id)) state.recentAlbumsById.delete(id);
  }
  return fresh;
}

function loadLastPlayedFromStorage() {
  state.lastPlayedByPlaylist.clear();
  state.recentAlbumsById.clear();
  try {
    const rawAlbums = localStorage.getItem(RECENT_ALBUMS_KEY);
    if (rawAlbums) {
      const parsedAlbums = JSON.parse(rawAlbums);
      if (parsedAlbums && typeof parsedAlbums === 'object') {
        for (const [id, meta] of Object.entries(parsedAlbums)) {
          const compact = compactAlbumMeta({ ...(meta || {}), id });
          if (compact) state.recentAlbumsById.set(id, compact);
        }
      }
    }
  } catch {
    // Ignore malformed storage
  }
  try {
    const raw = localStorage.getItem(LAST_PLAYED_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const cutoff = Date.now() - LAST_PLAYED_MAX_AGE_MS;
      for (const [id, ts] of Object.entries(parsed)) {
        if (typeof ts === 'number' && Number.isFinite(ts) && ts >= cutoff) {
          state.lastPlayedByPlaylist.set(id, ts);
        }
      }
      pruneLastPlayedMap();
    }
  } catch {
    // Ignore malformed storage
  }
}

function saveLastPlayedToStorage() {
  if (state.isDemoMode) return;
  try {
    const entries = pruneLastPlayedMap();
    localStorage.setItem(LAST_PLAYED_KEY, JSON.stringify(Object.fromEntries(entries)));
    localStorage.setItem(
      RECENT_ALBUMS_KEY,
      JSON.stringify(Object.fromEntries(state.recentAlbumsById.entries()))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function recordPlaylistPlayed(playlistId) {
  if (!playlistId) return;
  state.lastPlayedByPlaylist.set(playlistId, Date.now());
  saveLastPlayedToStorage();
}

function resolveAlbumMetaForRecent(albumId, albumMeta = null) {
  if (albumMeta?.id === albumId && albumMeta?.name) return compactAlbumMeta(albumMeta);
  if (state.activeAlbum?.album?.id === albumId) return compactAlbumMeta(state.activeAlbum.album);
  const cached = discogAlbumCache.get(albumId)?.album;
  if (cached?.id === albumId) return compactAlbumMeta(cached);
  const fromArtist = state.activeArtist?.albums?.find((a) => a.id === albumId);
  if (fromArtist) {
    return compactAlbumMeta({
      ...fromArtist,
      artist_name: fromArtist.artist_name || state.activeArtist?.artist?.name || '',
    });
  }
  const existing = state.recentAlbumsById.get(albumId);
  if (existing) return existing;
  const curMeta = state.playback.current_track_meta;
  if (curMeta?.album_id === albumId && curMeta?.album) {
    return compactAlbumMeta({
      id: albumId,
      name: curMeta.album,
      image_url: curMeta.image_url || null,
      release_date: curMeta.release_date || '',
      album_type: 'album',
      artist_name: curMeta.artists || '',
    });
  }
  return null;
}

function recordAlbumPlayed(albumId, albumMeta = null) {
  if (!albumId) return;
  const meta = resolveAlbumMetaForRecent(albumId, albumMeta);
  if (!meta) return;
  state.recentAlbumsById.set(albumId, meta);
  state.lastPlayedByPlaylist.set(`album:${albumId}`, Date.now());
  saveLastPlayedToStorage();
}

function loadMoodAddedFromStorage() {
  state.moodAddedAt.clear();
  try {
    const raw = localStorage.getItem(MOOD_ADDED_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [id, ts] of Object.entries(parsed)) {
        if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
          state.moodAddedAt.set(id, ts);
        }
      }
    }
  } catch {
    // Ignore malformed storage
  }
}

function saveMoodAddedToStorage() {
  if (state.isDemoMode) return;
  try {
    const entries = Array.from(state.moodAddedAt.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 120);
    localStorage.setItem(MOOD_ADDED_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore quota issues
  }
}

function markNewMoodsAdded(prevIds) {
  const now = Date.now();
  let offset = 0;
  let changed = false;
  for (const pl of state.playlists) {
    if (!prevIds.has(pl.id) && isAutogeneratedMixPlaylist(pl) && !isCoreOrDailyMixPlaylist(pl)) {
      state.moodAddedAt.set(pl.id, now + offset);
      offset += 1;
      changed = true;
    }
  }
  if (changed) {
    saveMoodAddedToStorage();
    if (state.activeView === 'home') renderHomePage();
    else if (state.activeView === 'moods') renderMoodsGridOnly();
  }
}

function loadPendingLikesFromStorage() {
  try {
    const raw = localStorage.getItem(PENDING_LIKES_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.likes)) {
      for (const item of parsed.likes) {
        if (item?.uri) state.pendingLikes.set(item.uri, item);
      }
    }
    if (Array.isArray(parsed?.unlikes)) {
      for (const uri of parsed.unlikes) {
        if (typeof uri === 'string' && uri.startsWith('spotify:track:')) {
          state.pendingUnlikes.add(uri);
        }
      }
    }
  } catch {
    // Ignore malformed storage
  }
}

function savePendingLikesToStorage() {
  if (state.isDemoMode) return;
  try {
    const payload = {
      likes: Array.from(state.pendingLikes.values()),
      unlikes: Array.from(state.pendingUnlikes.values()),
    };
    localStorage.setItem(PENDING_LIKES_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

function isTrackLiked(uri) {
  if (!uri) return false;
  if (state.pendingLikes.has(uri)) return true;
  if (state.pendingUnlikes.has(uri)) return false;
  return state.serverLikedUris.has(uri);
}

function isTrackLikePending(uri) {
  if (!uri) return false;
  return state.pendingLikes.has(uri) || state.pendingUnlikes.has(uri);
}

const ICON_LIKED_SVG = `<svg width="19" height="19" aria-hidden="true"><use href="#icon-heart-filled"/></svg>`;
const ICON_UNLIKED_SVG = `<svg width="19" height="19" aria-hidden="true"><use href="#icon-heart-outline"/></svg>`;

function applyLikeButtonState(btn, uri) {
  if (!btn || !uri) return;
  const liked = isTrackLiked(uri);
  const pending = isTrackLikePending(uri);
  btn.classList.toggle('liked', liked);
  btn.classList.toggle('pending', pending);
  const useEl = btn.firstElementChild?.firstElementChild;
  if (useEl && useEl.tagName.toLowerCase() === 'use') {
    useEl.setAttribute('href', liked ? '#icon-heart-filled' : '#icon-heart-outline');
  } else {
    btn.innerHTML = liked ? ICON_LIKED_SVG : ICON_UNLIKED_SVG;
  }
  btn.setAttribute('aria-pressed', String(liked));
  btn.dataset.tooltip = liked
    ? pending
      ? 'Syncing to Liked Songs...'
      : 'Remove from Liked Songs'
    : pending
      ? 'Removing from Liked Songs...'
      : 'Save to Liked Songs';
}

function createTrackLikeButton(track) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'like-btn';
  btn.dataset.likeUri = track.uri;
  applyLikeButtonState(btn, track.uri);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleTrackLikeLocal(track);
  });
  return btn;
}

function buildEffectiveLikedTracks() {
  const seen = new Set();
  const out = [];
  // Show newly staged local likes at the top
  const stagedLikes = Array.from(state.pendingLikes.values()).reverse();
  for (const t of stagedLikes) {
    if (t?.uri && !state.serverLikedUris.has(t.uri) && !seen.has(t.uri)) {
      seen.add(t.uri);
      out.push(t);
    }
  }
  for (const t of state.serverLikedTracks) {
    if (t?.uri && !state.pendingUnlikes.has(t.uri) && !seen.has(t.uri)) {
      seen.add(t.uri);
      out.push(t);
    }
  }
  return out;
}

function renderPendingLikesUi() {
  const addCount = state.pendingLikes.size;
  const remCount = state.pendingUnlikes.size;
  const total = addCount + remCount;

  if (els.navLikedBadge) {
    els.navLikedBadge.textContent = String(total);
    els.navLikedBadge.classList.toggle('hidden', total === 0);
  }

  // Keep Rust window close guard aware of whether there are unpushed Liked Songs changes
  invoke('set_pending_likes_count', { count: total }).catch(() => {});

  if (els.btnPushLikesPill && els.pushLikesPillLabel) {
    els.pushLikesPillLabel.textContent = state.isPushingLikes ? 'Pushing...' : `Push ${total}`;
    els.btnPushLikesPill.classList.toggle('hidden', total === 0);
    els.btnPushLikesPill.disabled = state.isPushingLikes;
  }

  if (els.likedPushBanner && els.likedPushText) {
    const showBanner = total > 0 && state.activeView === 'playlist' && state.activePlaylistId === 'liked';
    els.likedPushBanner.classList.toggle('hidden', !showBanner);
    if (showBanner) {
      const parts = [];
      if (addCount > 0) parts.push(`+${addCount} liked`);
      if (remCount > 0) parts.push(`−${remCount} removed`);
      els.likedPushText.textContent = `${total} local ${total === 1 ? 'change' : 'changes'} ready to push (${parts.join(', ')})`;
      els.btnPushLikesNow.disabled = state.isPushingLikes;
      els.btnPushLikesNow.textContent = state.isPushingLikes ? 'Pushing...' : 'Push to Spotify';
      els.btnDiscardLikes.disabled = state.isPushingLikes;
    }
  }
}

function updateLikeUiEverywhere(uri) {
  if (uri) {
    document.querySelectorAll(`.like-btn[data-like-uri="${CSS.escape(uri)}"]`).forEach((btn) => {
      applyLikeButtonState(btn, uri);
    });
  }
  if (els.btnNowLike && state.playback.current_track_uri) {
    applyLikeButtonState(els.btnNowLike, state.playback.current_track_uri);
  }
  renderPendingLikesUi();
}

let autoPushLikesTimer = null;
let autoPushLikesQueued = false;

function scheduleAutoPushLikes() {
  window.clearTimeout(autoPushLikesTimer);
  const total = state.pendingLikes.size + state.pendingUnlikes.size;
  if (total === 0) return;
  autoPushLikesTimer = window.setTimeout(() => {
    autoPushLikesTimer = null;
    pushPendingLikesToSpotify({ silent: true });
  }, 650);
}

function toggleTrackLikeLocal(track) {
  if (!track?.uri || !track.uri.startsWith('spotify:track:')) return;
  const uri = track.uri;
  const currentlyLiked = isTrackLiked(uri);

  if (currentlyLiked) {
    if (state.pendingLikes.has(uri)) {
      state.pendingLikes.delete(uri);
    } else if (state.serverLikedUris.has(uri)) {
      state.pendingUnlikes.add(uri);
    }
    showToast(`Removed "${track.name || 'Track'}" from Liked Songs`);
  } else {
    if (state.pendingUnlikes.has(uri)) {
      state.pendingUnlikes.delete(uri);
    } else if (!state.serverLikedUris.has(uri)) {
      state.pendingLikes.set(uri, {
        ...track,
        added_at: track.added_at || new Date().toISOString(),
      });
    }
    showToast(`Saved "${track.name || 'Track'}" to Liked Songs`);
  }

  savePendingLikesToStorage();
  updateLikeUiEverywhere(uri);

  if (state.activeView === 'playlist' && state.activePlaylistId === 'liked') {
    setLoadedTracks(buildEffectiveLikedTracks());
  }

  scheduleAutoPushLikes();
}

function discardPendingLikes() {
  if (state.isPushingLikes) return;
  window.clearTimeout(autoPushLikesTimer);
  autoPushLikesTimer = null;
  state.pendingLikes.clear();
  state.pendingUnlikes.clear();
  savePendingLikesToStorage();
  document.querySelectorAll('.like-btn[data-like-uri]').forEach((btn) => {
    applyLikeButtonState(btn, btn.dataset.likeUri);
  });
  updateLikeUiEverywhere(null);
  if (state.activeView === 'playlist' && state.activePlaylistId === 'liked') {
    setLoadedTracks(buildEffectiveLikedTracks());
  }
  showToast('Discarded pending Liked Songs changes');
}

async function pushPendingLikesToSpotify(opts = {}) {
  const silent = Boolean(opts && opts.silent === true);
  if (state.isPushingLikes) {
    autoPushLikesQueued = true;
    return false;
  }
  window.clearTimeout(autoPushLikesTimer);
  autoPushLikesTimer = null;

  const addUris = Array.from(state.pendingLikes.keys());
  const removeUris = Array.from(state.pendingUnlikes.values());
  if (addUris.length === 0 && removeUris.length === 0) return true;

  state.isPushingLikes = true;
  renderPendingLikesUi();
  if (!silent) {
    showToast('Pushing Liked Songs changes to Spotify...');
  }

  try {
    const freshTracks = await invoke('push_liked_changes', { addUris, removeUris });
    state.serverLikedUris = new Set(freshTracks.map((t) => t.uri));
    state.serverLikedTracks =
      state.activeView === 'playlist' && state.activePlaylistId === 'liked' ? freshTracks : [];
    // Only clear the URIs included in this batch so clicks made mid-flight are preserved
    for (const uri of addUris) state.pendingLikes.delete(uri);
    for (const uri of removeUris) state.pendingUnlikes.delete(uri);
    savePendingLikesToStorage();

    document.querySelectorAll('.like-btn[data-like-uri]').forEach((btn) => {
      applyLikeButtonState(btn, btn.dataset.likeUri);
    });
    updateLikeUiEverywhere(null);

    if (state.activeView === 'playlist' && state.activePlaylistId === 'liked') {
      setLoadedTracks(buildEffectiveLikedTracks());
    }

    if (!silent) {
      const parts = [];
      if (addUris.length > 0) parts.push(`${addUris.length} ${addUris.length === 1 ? 'like' : 'likes'}`);
      if (removeUris.length > 0) parts.push(`${removeUris.length} ${removeUris.length === 1 ? 'removal' : 'removals'}`);
      showToast(`Pushed ${parts.join(' & ')} to Spotify`);
    }
    return true;
  } catch (err) {
    showToast(`Syncing likes failed (saved locally): ${err}`, 'error');
    return false;
  } finally {
    state.isPushingLikes = false;
    renderPendingLikesUi();
    if (autoPushLikesQueued && (state.pendingLikes.size > 0 || state.pendingUnlikes.size > 0)) {
      autoPushLikesQueued = false;
      scheduleAutoPushLikes();
    } else {
      autoPushLikesQueued = false;
    }
  }
}

function openCloseLikesModal() {
  const addCount = state.pendingLikes.size;
  const remCount = state.pendingUnlikes.size;
  const total = addCount + remCount;
  if (total === 0) {
    sdkPlayer.disconnect();
    invoke('force_close_app').catch(() => {});
    return;
  }
  const parts = [];
  if (addCount > 0) parts.push(`+${addCount} liked`);
  if (remCount > 0) parts.push(`−${remCount} removed`);
  els.closeLikesDesc.textContent = `You have ${total} staged Liked Songs ${total === 1 ? 'change' : 'changes'} (${parts.join(', ')}) that haven't been pushed to Spotify yet. If you close without pushing, they'll stay staged locally for next time.`;
  els.btnPushAndClose.disabled = false;
  els.btnPushAndClose.textContent = 'Push & Close';
  els.btnCloseWithoutPush.disabled = false;
  els.closeLikesModal.classList.remove('hidden');
}

async function loadLikedSongsIndex(forceRefresh = false) {
  try {
    // Fetch only URIs (not full TrackItem objects) so JS heap stays tiny at startup
    const uris = await invoke('get_liked_uris', { forceRefresh });
    state.serverLikedUris = new Set(uris);
    // Reconcile any staged changes that Spotify already matches
    for (const uri of Array.from(state.pendingLikes.keys())) {
      if (state.serverLikedUris.has(uri)) state.pendingLikes.delete(uri);
    }
    for (const uri of Array.from(state.pendingUnlikes.values())) {
      if (!state.serverLikedUris.has(uri)) state.pendingUnlikes.delete(uri);
    }
    savePendingLikesToStorage();
    document.querySelectorAll('.like-btn[data-like-uri]').forEach((btn) => {
      applyLikeButtonState(btn, btn.dataset.likeUri);
    });
    updateLikeUiEverywhere(null);
  } catch {
    // Non-fatal background sync
  }
}

let volumeSaveTimer = null;
let progressTickTimer = null;
let activeIdleTrimTimer = null;

function scheduleActiveIdleTrim() {
  window.clearTimeout(activeIdleTrimTimer);
  activeIdleTrimTimer = null;
  if (!IS_TAURI || !state.idleTrimEnabled) return;
  if (isWindowBackgrounded() || state.isHibernated) return;
  activeIdleTrimTimer = window.setTimeout(() => {
    activeIdleTrimTimer = null;
    if (!state.idleTrimEnabled || isWindowBackgrounded() || state.isHibernated) return;
    invoke('trim_background_memory').catch(() => {});
  }, 12_000);
}

function clearActiveIdleTrim() {
  window.clearTimeout(activeIdleTrimTimer);
  activeIdleTrimTimer = null;
}

function isWindowHidden() {
  return document.hidden || state.isMinimized;
}

function isWindowBackgrounded() {
  if (state.isMiniMode) return isWindowHidden();
  return isWindowHidden() || (!state.liveWhenUnfocused && !state.isFocused);
}

let progressTickIntervalMs = 0;

function startProgressTicker() {
  if (!state.playback.is_playing || isWindowBackgrounded()) {
    stopProgressTicker();
    return;
  }
  const desiredMs = state.isMiniMode ? 2500 : 500;
  if (progressTickTimer !== null && progressTickIntervalMs === desiredMs) return;
  stopProgressTicker();
  progressTickIntervalMs = desiredMs;
  progressTickTimer = window.setInterval(() => {
    if (!state.playback.is_playing || isWindowBackgrounded()) {
      stopProgressTicker();
      return;
    }
    if (!state.isSeeking && state.playback.duration_ms > 0) {
      const now = Date.now();
      const elapsed = Math.max(0, now - state.lastPlaybackSyncAt);
      state.lastPlaybackSyncAt = now;
      state.playback.position_ms = Math.min(
        state.playback.position_ms + elapsed,
        state.playback.duration_ms
      );
      renderProgress();
    }
  }, desiredMs);
}

function stopProgressTicker() {
  if (progressTickTimer !== null) {
    window.clearInterval(progressTickTimer);
    progressTickTimer = null;
  }
  progressTickIntervalMs = 0;
}

function enterBackgroundHibernate() {
  if (!isWindowHidden() || state.isHibernated) return;
  state.isHibernated = true;

  // Unmount all UI DOM trees & cover art so Chromium frees decoded full-res bitmaps while minimized.
  // Spotify Web Playback SDK runs in its own hidden iframe so 256 kbps AAC playback is untouched.
  els.homeContent.innerHTML = '';
  if (els.moodsContent) els.moodsContent.innerHTML = '';
  disconnectCardArtObserver();
  resetFastScrollMorph();
  clearTrackRowPool();
  els.trackList.innerHTML = '';
  state.virtualRangeKey = '';
  els.artistContent.innerHTML = '';
  disconnectDiscogObserver();
  if (els.discographyContent) els.discographyContent.innerHTML = '';
  els.albumContent.innerHTML = '';
  els.searchResultsArea.innerHTML = '';
  stopLyricsSyncTimer();
  lyricsController?.clear();
  lyricsLoadedUri = null;
  clearPageAmbient(els.lyricsView);
  els.playlistList.innerHTML = '';
  els.heroCover.innerHTML = '';
  clearPageAmbient(els.playlistView, els.playlistHero);
  clearPageAmbient(els.albumView);
  clearPageAmbient(els.artistView);
  if (els.discographyView) clearPageAmbient(els.discographyView);
  setShellVoidAmbient();
  ambientBannerSeq++;
  nowTintSeq++;
  els.nowArt.innerHTML = '';
  lastNowArtUrl = null;
  if (els.appShell) {
    els.appShell.style.removeProperty('--now-tint-a');
    els.appShell.style.removeProperty('--now-tint-b');
  }
  if (els.playerBar) {
    els.playerBar.classList.remove('has-now-tint', 'is-playing');
  }
  closeQueuePopover();
  closeDevicesPopover();
  closeTrackContextMenu();

  // Keep only the currently playing track in the metadata index & flush banner/discog caches
  const activeUri = state.playback.current_track_uri;
  const activeMeta = activeUri ? state.trackIndexByUri.get(activeUri) : null;
  state.trackIndexByUri.clear();
  if (activeUri && activeMeta) {
    state.trackIndexByUri.set(activeUri, activeMeta);
  }
  preblurCache.clear();
  discogAlbumCache.clear();
}

function exitBackgroundHibernate() {
  if (!state.isMiniMode) {
    document.body.classList.remove('is-mini-mode');
    els.miniPill?.classList.add('hidden');
  }
  // Catch up playback position smoothly after being hidden
  if (state.playback.is_playing && !state.isSeeking && state.playback.duration_ms > 0) {
    const now = Date.now();
    const elapsed = Math.max(0, now - state.lastPlaybackSyncAt);
    state.lastPlaybackSyncAt = now;
    state.playback.position_ms = Math.min(
      state.playback.position_ms + elapsed,
      state.playback.duration_ms
    );
  } else {
    state.lastPlaybackSyncAt = Date.now();
  }

  startProgressTicker();

  // Always refresh bottom bar playback icons/progress on return from hidden state
  els.iconPlay.classList.toggle('hidden', state.playback.is_playing);
  els.iconPause.classList.toggle('hidden', !state.playback.is_playing);
  renderMiniPillPlayState();
  if (els.playerBar) {
    els.playerBar.classList.toggle('is-playing', Boolean(state.playback.is_playing));
  }
  if (els.lyricsView) {
    els.lyricsView.classList.toggle('is-playing', Boolean(state.playback.is_playing));
  }
  if (state.playback.volume_percent !== undefined) {
    els.volumeSlider.value = String(state.playback.volume_percent);
    setRangeFill(els.volumeSlider, state.playback.volume_percent, 100);
    updateMuteButtonUi();
  }
  const wasHibernated = state.isHibernated;
  state.isHibernated = false;

  renderConnectPill();
  renderRepeatButton();
  renderSleepTimerUi();
  renderProgress();
  renderNowPlayingMeta();
  renderHeroPlayButton();

  if (!wasHibernated) {
    if (state.activeView === 'playlist' && state.displayTracks.length > 0) {
      renderTrackList();
    } else if (state.activeView === 'album' && state.activeAlbum) {
      renderAlbumPage(state.activeAlbum);
    } else if (state.activeView === 'artist' && state.activeArtist) {
      renderArtistPage(state.activeArtist, { preserveScroll: true });
    } else if (state.activeView === 'search' && state.searchResults) {
      const tracksSection = document.getElementById('search-tracks-section');
      if (tracksSection) renderSearchTracksSection(tracksSection, state.searchResults);
    }
    return;
  }

  // Restore sidebar & active view cleanly on focus
  renderSidebarPlaylists();
  renderPendingLikesUi();

  if (state.activeView === 'home') {
    renderHomePage();
  } else if (state.activeView === 'moods') {
    renderMoodsPage();
  } else if (state.activeView === 'playlist') {
    for (const t of state.originalTracks) indexTrack(t);
    renderHero(state.activePlaylistMeta, state.displayTracks);
    renderTrackList();
  } else if (state.activeView === 'artist' && state.activeArtist) {
    renderArtistPage(state.activeArtist);
  } else if (state.activeView === 'discography' && state.activeArtist) {
    renderDiscographyPage(state.activeArtist);
  } else if (state.activeView === 'album' && state.activeAlbum) {
    for (const t of state.activeAlbum.tracks || []) indexTrack(t);
    renderAlbumPage(state.activeAlbum);
  } else if (state.activeView === 'search') {
    if (state.searchResults) {
      renderCatalogSearchResults(state.searchResults);
    } else {
      els.searchResultsArea.innerHTML =
        '<p class="empty-hint">Search for songs, artists, or albums.</p>';
    }
  } else if (state.activeView === 'lyrics') {
    loadLyricsForCurrentTrack(false);
  }
}

function handleVisibilityChange() {
  if (isWindowHidden()) {
    // Minimized / fully hidden: pause UI ticker & unmount DOM immediately
    stopProgressTicker();
    stopRemotePlaybackPoll();
    stopLyricsSyncTimer();
    clearActiveIdleTrim();
    enterBackgroundHibernate();
  } else if (state.isMiniMode) {
    // Floating pill stays visible over other apps — keep ticker alive without re-rendering hidden views
    clearActiveIdleTrim();
    startProgressTicker();
  } else if (!state.isFocused && !state.liveWhenUnfocused) {
    // Unfocused (and user didn't enable live-when-unfocused): pause UI ticker & skip DOM updates
    // while keeping visual DOM intact for Alt+Tab; Rust trims Win32 working sets after 5s!
    stopProgressTicker();
    stopRemotePlaybackPoll();
    stopLyricsSyncTimer();
    clearActiveIdleTrim();
    if (els.playerBar) els.playerBar.classList.remove('is-playing');
  } else {
    exitBackgroundHibernate();
    scheduleActiveIdleTrim();
    syncLyricsTicker();
    if (!sdkPlayer.isActiveDevice || !state.playback.is_playing) {
      syncRemotePlaybackState(true, { forceCheck: true });
    }
  }
}

let remotePollTimer = null;
let remoteEmptyPollCount = 0;

function isControllingRemote() {
  return Boolean(!sdkPlayer.isActiveDevice && state.playback.remote_device_id);
}

function stopRemotePlaybackPoll() {
  remoteEmptyPollCount = 0;
  if (remotePollTimer !== null) {
    window.clearInterval(remotePollTimer);
    remotePollTimer = null;
  }
}

function ensureRemotePlaybackPoll() {
  if (remotePollTimer !== null) return;
  remotePollTimer = window.setInterval(() => {
    if (isWindowBackgrounded() || sdkPlayer.isActiveDevice) {
      stopRemotePlaybackPoll();
      return;
    }
    syncRemotePlaybackState(true);
  }, 5000);
}

async function syncRemotePlaybackState(silent = true, { forceCheck = false } = {}) {
  if (!forceCheck && sdkPlayer.isActiveDevice) {
    stopRemotePlaybackPoll();
    return null;
  }
  try {
    const remote = await invoke('get_remote_playback_state');
    if (!forceCheck && sdkPlayer.isActiveDevice) return null;
    if (!remote) {
      // Right after switching to a remote device (or on a transient Spotify 204 blip),
      // keep the remote session alive briefly instead of flipping the pill back to Eurydice.
      if (state.playback.remote_device_id) {
        if (Date.now() - lastDeviceSwitchAt < 6000) {
          return null;
        }
        remoteEmptyPollCount += 1;
        if (remoteEmptyPollCount < 2) {
          return null;
        }
      }
      if (!sdkPlayer.isActiveDevice) {
        applyPlaybackState({
          is_active_local: false,
          remote_device_id: null,
          remote_device_name: null,
          is_playing: false,
          status_message: sdkPlayer.connected
            ? state.playback.device_name
            : 'Disconnected',
        });
      }
      stopRemotePlaybackPoll();
      return null;
    }
    remoteEmptyPollCount = 0;

    // If the remote device reported by Spotify is actually Eurydice itself, let the SDK handle it
    if (sdkPlayer.deviceId && remote.device_id === sdkPlayer.deviceId) {
      stopRemotePlaybackPoll();
      return null;
    }

    // Spotify confirmed another device (e.g. phone) is active — clear any stale local flag
    sdkPlayer.isActiveDevice = false;

    const deviceLabel = remote.device_name || 'Another Device';
    applyPlaybackState({
      connected: true,
      is_active_local: false,
      remote_device_id: remote.device_id || null,
      remote_device_name: deviceLabel,
      is_playing: remote.is_playing,
      position_ms: remote.progress_ms || 0,
      duration_ms: remote.track?.duration_ms || state.playback.duration_ms || 0,
      current_track_uri: remote.track?.uri || state.playback.current_track_uri,
      current_track_meta: remote.track || state.playback.current_track_meta,
      volume_percent:
        remote.volume_percent !== null && remote.volume_percent !== undefined
          ? remote.volume_percent
          : state.playback.volume_percent,
      status_message: `Playing on ${deviceLabel}`,
    });

    if (!isWindowBackgrounded()) {
      ensureRemotePlaybackPoll();
    }
    return remote;
  } catch (err) {
    if (!silent) showToast(`${err}`, 'error');
    return null;
  }
}

const sdkPlayer = new SpotifySdkPlayer({
  getAccessToken: () => invoke('get_access_token'),
  onStateChange: (partial) => applyPlaybackState(partial),
  onError: (msg) => showToast(msg, 'error'),
  onBecameInactive: () => {
    // Playback moved to another device (e.g. phone) — pull remote state so Eurydice controls it seamlessly!
    syncRemotePlaybackState(true);
  },
});

const els = {
  authScreen: document.getElementById('auth-screen'),
  appShell: document.getElementById('app-shell'),
  setupForm: document.getElementById('setup-form'),
  setupRedirectUri: document.getElementById('setup-redirect-uri'),
  btnCopyRedirect: document.getElementById('btn-copy-redirect'),
  inputClientId: document.getElementById('input-client-id'),
  inputDeviceName: document.getElementById('input-device-name'),
  inputRedirectPort: document.getElementById('input-redirect-port'),
  btnLoginSubmit: document.getElementById('btn-login-submit'),
  authStatusText: document.getElementById('auth-status-text'),

  navHome: document.getElementById('nav-home'),
  navSidebarHome: document.getElementById('nav-sidebar-home'),
  navSearch: document.getElementById('nav-search'),
  navLiked: document.getElementById('nav-liked'),
  navLikedBadge: document.getElementById('nav-liked-badge'),
  inputPlaylistFilter: document.getElementById('input-playlist-filter'),
  btnCreatePlaylist: document.getElementById('btn-create-playlist'),
  playlistList: document.getElementById('playlist-list'),
  userAvatar: document.getElementById('user-avatar'),
  userName: document.getElementById('user-name'),
  userTier: document.getElementById('user-tier'),
  btnToggleMode: document.getElementById('btn-toggle-mode'),
  iconModeSun: document.getElementById('icon-mode-sun'),
  iconModeMoon: document.getElementById('icon-mode-moon'),
  btnRefreshLibrary: document.getElementById('btn-refresh-library'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  btnProfileSettings: document.getElementById('btn-profile-settings'),

  homeView: document.getElementById('home-view'),
  homeContent: document.getElementById('home-content'),
  moodsView: document.getElementById('moods-view'),
  moodsContent: document.getElementById('moods-content'),
  btnMoodsBack: document.getElementById('btn-moods-back'),
  lyricsView: document.getElementById('lyrics-view'),
  stageArtCol: document.getElementById('stage-art-col'),
  stageCover: document.getElementById('stage-cover'),
  stageTitle: document.getElementById('stage-title'),
  stageArtists: document.getElementById('stage-artists'),
  stageAlbum: document.getElementById('stage-album'),
  btnStageLike: document.getElementById('btn-stage-like'),
  btnStageToggleArt: document.getElementById('btn-stage-toggle-art'),
  lyricsScroll: document.getElementById('lyrics-scroll'),
  lyricsBody: document.getElementById('lyrics-body'),
  lyricsOffsetGroup: document.getElementById('lyrics-offset-group'),
  btnLyricsOffsetMinus: document.getElementById('btn-lyrics-offset-minus'),
  btnLyricsOffsetReset: document.getElementById('btn-lyrics-offset-reset'),
  btnLyricsOffsetPlus: document.getElementById('btn-lyrics-offset-plus'),
  btnLyrics: document.getElementById('btn-lyrics'),
  btnLyricsSync: document.getElementById('btn-lyrics-sync'),
  btnLyricsClose: document.getElementById('btn-lyrics-close'),
  playlistView: document.getElementById('playlist-view'),
  searchView: document.getElementById('search-view'),
  artistView: document.getElementById('artist-view'),
  albumView: document.getElementById('album-view'),
  discographyView: document.getElementById('discography-view'),
  discographyContent: document.getElementById('discography-content'),
  btnDiscogBack: document.getElementById('btn-discog-back'),
  discogTopbarTitle: document.getElementById('discog-topbar-title'),
  discogTopbarControls: document.getElementById('discog-topbar-controls'),
  btnArtistBack: document.getElementById('btn-artist-back'),
  artistContent: document.getElementById('artist-content'),
  btnAlbumBack: document.getElementById('btn-album-back'),
  albumContent: document.getElementById('album-content'),
  playlistHero: document.querySelector('.playlist-hero'),
  heroCover: document.getElementById('hero-cover'),
  heroType: document.getElementById('hero-type'),
  shuffleBadge: document.getElementById('shuffle-badge'),
  heroTitle: document.getElementById('hero-title'),
  heroSubtitle: document.getElementById('hero-subtitle'),
  btnPlayPlaylist: document.getElementById('btn-play-playlist'),
  heroIconPlay: document.getElementById('hero-icon-play'),
  heroIconPause: document.getElementById('hero-icon-pause'),
  heroPlayLabel: document.getElementById('hero-play-label'),
  btnHeroShuffle: document.getElementById('btn-hero-shuffle'),
  btnShuffleLocal: document.getElementById('btn-shuffle-local'),
  btnRestoreOrder: document.getElementById('btn-restore-order'),
  btnRefreshTracks: document.getElementById('btn-refresh-tracks'),
  btnRenamePlaylist: document.getElementById('btn-rename-playlist'),
  btnDeletePlaylist: document.getElementById('btn-delete-playlist'),
  syncDisclaimerBanner: document.getElementById('sync-disclaimer-banner'),
  syncDisclaimerText: document.getElementById('sync-disclaimer-text'),
  btnSyncDisclaimerNow: document.getElementById('btn-sync-disclaimer-now'),
  btnSyncDisclaimerDismiss: document.getElementById('btn-sync-disclaimer-dismiss'),
  likedPushBanner: document.getElementById('liked-push-banner'),
  likedPushText: document.getElementById('liked-push-text'),
  btnPushLikesNow: document.getElementById('btn-push-likes-now'),
  btnDiscardLikes: document.getElementById('btn-discard-likes'),
  btnSortMenu: document.getElementById('btn-sort-menu'),
  sortTriggerLabel: document.getElementById('sort-trigger-label'),
  sortPopover: document.getElementById('sort-popover'),
  inputTrackFilter: document.getElementById('input-track-filter'),
  filterCount: document.getElementById('filter-count'),
  trackList: document.getElementById('track-list'),

  catalogSearchForm: document.getElementById('catalog-search-form'),
  inputCatalogSearch: document.getElementById('input-catalog-search'),
  searchResultsArea: document.getElementById('search-results-area'),

  playerBar: document.querySelector('.player-bar'),
  playerNow: document.querySelector('.player-now'),
  nowArt: document.getElementById('now-art'),
  nowTitle: document.getElementById('now-title'),
  nowArtist: document.getElementById('now-artist'),
  btnNowLike: document.getElementById('btn-now-like'),
  btnPushLikesPill: document.getElementById('btn-push-likes-pill'),
  pushLikesPillLabel: document.getElementById('push-likes-pill-label'),
  btnPlaybackShuffle: document.getElementById('btn-playback-shuffle'),
  btnPrev: document.getElementById('btn-prev'),
  btnPlayPause: document.getElementById('btn-play-pause'),
  iconPlay: document.getElementById('icon-play'),
  iconPause: document.getElementById('icon-pause'),
  btnNext: document.getElementById('btn-next'),
  btnRepeat: document.getElementById('btn-repeat'),
  repeatOneBadge: document.getElementById('repeat-one-badge'),
  btnSleepTimer: document.getElementById('btn-sleep-timer'),
  sleepTimerBadge: document.getElementById('sleep-timer-badge'),
  sleepTimerPopover: document.getElementById('sleep-timer-popover'),
  sleepTimerStatus: document.getElementById('sleep-timer-status'),
  btnSleepCancel: document.getElementById('btn-sleep-cancel'),
  btnQueue: document.getElementById('btn-queue'),
  queuePopover: document.getElementById('queue-popover'),
  btnCloseQueue: document.getElementById('btn-close-queue'),
  queuePopoverBody: document.getElementById('queue-popover-body'),
  timeElapsed: document.getElementById('time-elapsed'),
  timeTotal: document.getElementById('time-total'),
  seekSlider: document.getElementById('seek-slider'),
  btnConnectPill: document.getElementById('btn-connect-pill'),
  connectIcon: document.getElementById('connect-icon'),
  connectLabel: document.getElementById('connect-label'),
  devicesPopover: document.getElementById('devices-popover'),
  devicesPopoverTitle: document.getElementById('devices-popover-title'),
  devicesTabs: document.getElementById('devices-tabs'),
  devicesPopoverBody: document.getElementById('devices-popover-body'),
  btnCloseDevices: document.getElementById('btn-close-devices'),
  btnMute: document.getElementById('btn-mute'),
  iconVolOn: document.getElementById('icon-vol-on'),
  iconVolMuted: document.getElementById('icon-vol-muted'),
  volumeSlider: document.getElementById('volume-slider'),

  btnMiniMode: document.getElementById('btn-mini-mode'),
  miniPill: document.getElementById('mini-pill'),
  miniArt: document.getElementById('mini-art'),
  miniTitle: document.getElementById('mini-title'),
  miniArtist: document.getElementById('mini-artist'),
  miniPrev: document.getElementById('mini-prev'),
  miniPlayPause: document.getElementById('mini-play-pause'),
  miniIconPlay: document.getElementById('mini-icon-play'),
  miniIconPause: document.getElementById('mini-icon-pause'),
  miniNext: document.getElementById('mini-next'),
  miniMinimize: document.getElementById('mini-minimize'),
  miniTimerDisplay: document.getElementById('mini-timer-display'),
  miniTimerToggle: document.getElementById('mini-timer-toggle'),
  miniTimerIconPlay: document.getElementById('mini-timer-icon-play'),
  miniTimerIconPause: document.getElementById('mini-timer-icon-pause'),
  miniTimerReset: document.getElementById('mini-timer-reset'),
  miniTimerSong: document.getElementById('mini-timer-song'),
  miniTimerArtist: document.getElementById('mini-timer-artist'),
  miniProgressTrack: document.getElementById('mini-progress-track'),
  miniProgressFill: document.getElementById('mini-progress-fill'),

  mixesModal: document.getElementById('mixes-modal'),
  btnCloseMixes: document.getElementById('btn-close-mixes'),
  mixesChecklistList: document.getElementById('mixes-checklist-list'),
  btnCheckStale: document.getElementById('btn-check-stale'),
  btnCheckCore: document.getElementById('btn-check-core'),
  btnCheckAll: document.getElementById('btn-check-all'),
  btnCheckNone: document.getElementById('btn-check-none'),
  btnSyncChecklistSelected: document.getElementById('btn-sync-checklist-selected'),
  mixesStatusBox: document.getElementById('mixes-status-box'),
  btnInstallSpicetifyExt: document.getElementById('btn-install-spicetify-ext'),
  btnRunMixesSync: document.getElementById('btn-run-mixes-sync'),

  addMixModal: document.getElementById('add-mix-modal'),
  btnCloseAddMix: document.getElementById('btn-close-add-mix'),
  customMixForm: document.getElementById('custom-mix-form'),
  inputCustomMixUrl: document.getElementById('input-custom-mix-url'),
  btnMirrorCustomUrl: document.getElementById('btn-mirror-custom-url'),
  btnScanSpotifyMixes: document.getElementById('btn-scan-spotify-mixes'),
  spotifyMixSearchForm: document.getElementById('spotify-mix-search-form'),
  inputSpotifyMixSearch: document.getElementById('input-spotify-mix-search'),
  btnSearchSpotifyMixes: document.getElementById('btn-search-spotify-mixes'),
  inputDiscoveredMixFilter: document.getElementById('input-discovered-mix-filter'),
  discoveredMixesList: document.getElementById('discovered-mixes-list'),
  addMixSelectedCount: document.getElementById('add-mix-selected-count'),
  btnMirrorSelectedMixes: document.getElementById('btn-mirror-selected-mixes'),

  settingsModal: document.getElementById('settings-modal'),
  closeLikesModal: document.getElementById('close-likes-modal'),
  closeLikesDesc: document.getElementById('close-likes-desc'),
  btnCloseLikesCancelX: document.getElementById('btn-close-likes-cancel-x'),
  btnCloseLikesCancel: document.getElementById('btn-close-likes-cancel'),
  btnCloseWithoutPush: document.getElementById('btn-close-without-push'),
  btnPushAndClose: document.getElementById('btn-push-and-close'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  settingsForm: document.getElementById('settings-form'),
  modalClientId: document.getElementById('modal-client-id'),
  modalDeviceName: document.getElementById('modal-device-name'),
  modalRedirectPort: document.getElementById('modal-redirect-port'),
  btnClearCache: document.getElementById('btn-clear-cache'),

  playlistEditorModal: document.getElementById('playlist-editor-modal'),
  playlistEditorForm: document.getElementById('playlist-editor-form'),
  playlistEditorTitle: document.getElementById('playlist-editor-title'),
  playlistEditorSubtitle: document.getElementById('playlist-editor-subtitle'),
  inputPlaylistName: document.getElementById('input-playlist-name'),
  inputPlaylistDesc: document.getElementById('input-playlist-desc'),
  playlistPublicRow: document.getElementById('playlist-public-row'),
  inputPlaylistPublic: document.getElementById('input-playlist-public'),
  btnPlaylistEditorSubmit: document.getElementById('btn-playlist-editor-submit'),
  btnDeletePlaylistFromModal: document.getElementById('btn-delete-playlist-from-modal'),
  btnClosePlaylistEditor: document.getElementById('btn-close-playlist-editor'),
  btnCancelPlaylistEditor: document.getElementById('btn-cancel-playlist-editor'),
  confirmDeletePlaylistModal: document.getElementById('confirm-delete-playlist-modal'),
  confirmDeletePlaylistTitle: document.getElementById('confirm-delete-playlist-title'),
  confirmDeletePlaylistDesc: document.getElementById('confirm-delete-playlist-desc'),
  btnCloseConfirmDelete: document.getElementById('btn-close-confirm-delete'),
  btnCancelConfirmDelete: document.getElementById('btn-cancel-confirm-delete'),
  btnConfirmDeletePlaylist: document.getElementById('btn-confirm-delete-playlist'),
  trackContextMenu: document.getElementById('track-context-menu'),
};

function applyTheme(themeName) {
  const valid = ['violet', 'teal', 'amber', 'sky', 'coral', 'silver', 'emerald'];
  const chosen = valid.includes(themeName) ? themeName : 'violet';
  state.theme = chosen;
  document.documentElement.dataset.theme = chosen;
  localStorage.setItem('eurydice_theme', chosen);
  document.querySelectorAll('#theme-swatch-grid [data-theme-pick]').forEach((btn) => {
    const isActive = btn.dataset.themePick === chosen;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', String(isActive));
  });
}

function applyColorMode(modeName) {
  const chosen = modeName === 'light' ? 'light' : 'dark';
  const changed = state.mode !== chosen;
  state.mode = chosen;
  document.documentElement.dataset.mode = chosen;
  localStorage.setItem('eurydice_mode', chosen);
  const isLight = chosen === 'light';
  if (els.iconModeSun) els.iconModeSun.classList.toggle('hidden', isLight);
  if (els.iconModeMoon) els.iconModeMoon.classList.toggle('hidden', !isLight);
  if (els.btnToggleMode) {
    els.btnToggleMode.dataset.tooltip = isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode';
  }
  document.querySelectorAll('#mode-toggle-group [data-mode-pick]').forEach((btn) => {
    const isActive = btn.dataset.modePick === chosen;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', String(isActive));
  });
  if (changed && state.ambientEffects && lastAmbientCoverArgs && ['playlist', 'album', 'artist', 'lyrics'].includes(state.activeView)) {
    applyPageAmbientCover(lastAmbientCoverArgs.imageUrl, lastAmbientCoverArgs.opts);
  }
}

function applyVisualStyle(ambientOn) {
  const next = Boolean(ambientOn);
  const changed = state.ambientEffects !== next;
  state.ambientEffects = next;
  const styleName = next ? 'ambient' : 'minimal';
  document.documentElement.dataset.visualStyle = styleName;
  localStorage.setItem('eurydice_visual_style', styleName);
  const toggle = document.getElementById('toggle-ambient-effects');
  if (toggle) toggle.checked = next;
  if (changed && next) {
    if (lastAmbientCoverArgs && ['playlist', 'album', 'artist', 'lyrics'].includes(state.activeView)) {
      applyPageAmbientCover(lastAmbientCoverArgs.imageUrl, lastAmbientCoverArgs.opts);
    }
    const track = state.playback.current_track_meta;
    const artUrl = track?.album_art_url || null;
    if (artUrl) {
      const seq = ++nowTintSeq;
      const applyPalette = (pal) => {
        if (seq !== nowTintSeq || state.isHibernated || !state.ambientEffects) return;
        if (pal && els.appShell) {
          els.appShell.style.setProperty('--now-tint-a', pal.rgbA);
          els.appShell.style.setProperty('--now-tint-b', pal.rgbB);
          els.playerBar?.classList.add('has-now-tint');
        }
      };
      const cachedPal = getCachedPreblur(artUrl, 'now-tint');
      if (cachedPal) applyPalette(cachedPal);
      else extractNowPlayingPalette(artUrl).then(applyPalette);
    }
    [els.settingsModal, els.mixesModal, els.addMixModal].forEach((d) => {
      if (d && !d.classList.contains('hidden')) updateDrawerLighting(d);
    });
  }
}

function setupFramelessWindowControls() {
  const syncMaxIcon = async (knownMax = null) => {
    try {
      const isMax = knownMax !== null ? Boolean(knownMax) : await invoke('window_is_maximized');
      document.querySelectorAll('.win-icon-max').forEach((el) => el.classList.toggle('hidden', isMax));
      document.querySelectorAll('.win-icon-restore').forEach((el) => el.classList.toggle('hidden', !isMax));
      document.querySelectorAll('[data-win-action="max"]').forEach((btn) => {
        btn.title = isMax ? 'Restore' : 'Maximize';
      });
    } catch {
      // Non-fatal
    }
  };

  document.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-win-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.winAction;
    if (action === 'min') {
      invoke('window_minimize').catch(() => {});
    } else if (action === 'max') {
      invoke('window_toggle_maximize').then((isMax) => syncMaxIcon(isMax)).catch(() => {});
    } else if (action === 'close') {
      invoke('window_close').catch(() => {});
    }
  });

  // Allow dragging the frameless window ONLY from empty space in the top bar (or onboarding auth screen),
  // never from content headers like Home, Playlist, or Sidebar.
  const isDragSurface = (target) => {
    if (!target || typeof target.closest !== 'function') return false;
    if (
      target.closest(
        'button, a, input, select, textarea, form, [role="button"], .clickable, .win-ctrl-group, .modal-card, .settings-drawer'
      )
    ) {
      return false;
    }
    return Boolean(target.closest('.top-bar, .auth-screen'));
  };

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !isDragSurface(e.target)) return;
    if (e.detail === 2) {
      invoke('window_toggle_maximize').then((isMax) => syncMaxIcon(isMax)).catch(() => {});
    } else {
      invoke('window_start_dragging').catch(() => {});
    }
  });

  let resizeSyncTimer = null;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeSyncTimer);
    resizeSyncTimer = window.setTimeout(() => syncMaxIcon(), 120);
  });

  syncMaxIcon();
}

async function init() {
  if (!IS_TAURI) {
    document.body.classList.add('is-web-preview', 'gpu-accelerated');
    // Disable hidden desktop-only callback port inputs so HTML5 constraint validation never blocks web form submit
    if (els.inputRedirectPort) els.inputRedirectPort.disabled = true;
    if (els.modalRedirectPort) els.modalRedirectPort.disabled = true;
  }
  applyTheme(state.theme);
  applyColorMode(state.mode);
  applyVisualStyle(state.ambientEffects);
  applyMiniStudyTimerMode(state.miniStudyTimer);
  applyStageLayout();
  if (IS_TAURI) {
    setupFramelessWindowControls();
  }
  loadPendingLikesFromStorage();
  state.playHistory = loadPlayHistoryFromStorage();
  loadLastPlayedFromStorage();
  loadMoodAddedFromStorage();
  bindEvents();
  renderSortMenu();
  renderViewMode();
  renderPlaybackShuffleButton();
  renderRepeatButton();
  setRangeFill(els.volumeSlider, state.playback.volume_percent ?? 80, 100);
  updateMuteButtonUi();
  setRangeFill(els.seekSlider, 0, 1000);
  renderPendingLikesUi();
  if (IS_TAURI) {
    invoke('set_live_when_unfocused', { enabled: state.liveWhenUnfocused }).catch(() => {});
    const onUserActivity = () => scheduleActiveIdleTrim();
    window.addEventListener('pointerdown', onUserActivity, { passive: true });
    window.addEventListener('keydown', onUserActivity, { passive: true });
    window.addEventListener('wheel', onUserActivity, { passive: true });
    scheduleActiveIdleTrim();
  }

  window.addEventListener('beforeunload', () => {
    sdkPlayer.disconnect();
    demoSynth?.stop();
  });

  if (window.__TAURI__?.event?.listen) {
    window.__TAURI__.event.listen('eurydice-confirm-close', () => {
      openCloseLikesModal();
    });
    window.__TAURI__.event.listen('eurydice-minimized', ({ payload }) => {
      state.isMinimized = Boolean(payload);
      handleVisibilityChange();
    });
    window.__TAURI__.event.listen('eurydice-focused', ({ payload }) => {
      state.isFocused = Boolean(payload);
      handleVisibilityChange();
    });
    window.__TAURI__.event.listen('eurydice-exit-mini', () => {
      if (state.isMiniMode) {
        setMiniMode(false).catch(() => {});
      }
    });
    window.__TAURI__.event.listen('eurydice-taskbar-cmd', async ({ payload }) => {
      try {
        if (payload === 'prev') await smartPrevTrack();
        else if (payload === 'playpause') await smartTogglePlay();
        else if (payload === 'next') await smartNextTrack();
      } catch (err) {
        showToast(`${err}`, 'error');
      }
    });
  }

  document.addEventListener('visibilitychange', handleVisibilityChange);
  startProgressTicker();

  await bootstrap();
}

async function bootstrap() {
  if (!IS_TAURI) {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1') {
      await enterDemoMode();
      return;
    }
    const wb = await ensureWebBackend();
    if (wb) {
      const cb = await wb.handleOAuthCallbackIfPresent();
      if (cb.handled && cb.error) {
        showToast(cb.error, 'error');
      }
    }
  }
  try {
    const info = await invoke('get_bootstrap_state');
    state.bootstrap = info;
    if (IS_TAURI && typeof info?.gpu_enabled === 'boolean') {
      state.gpuEnabledAtLaunch = info.gpu_enabled;
      state.gpuEnabled = info.gpu_enabled;
      document.body.classList.toggle('gpu-accelerated', Boolean(info.gpu_enabled));
    }
    els.inputClientId.value = info.client_id || '';
    els.inputDeviceName.value = info.device_name || (IS_TAURI ? 'Eurydice' : 'Eurydice Web');
    if (IS_TAURI) {
      els.inputRedirectPort.value = info.redirect_port || 43821;
    }
    els.setupRedirectUri.textContent = info.redirect_uri;

    applyPlaybackState({
      device_name: info.device_name || 'Eurydice',
      volume_percent: info.volume_percent ?? 80,
    });

    if (info.is_authenticated) {
      showAppShell(info.user);
      // Connect official Web Playback SDK + load library in parallel for fast startup
      connectSdkPlayer(false).then(() => {
        if (!sdkPlayer.isActiveDevice) syncRemotePlaybackState(true);
      });
      await loadLibrary(false);
    } else {
      showAuthScreen();
    }
  } catch (err) {
    showToast(`Startup error: ${err}`, 'error');
    showAuthScreen();
  }
}

async function connectSdkPlayer(showSuccessToast = false, opts = {}) {
  const deviceName = state.bootstrap?.device_name || 'Eurydice';
  const volume = state.playback.volume_percent ?? 80;
  try {
    const deviceId = await sdkPlayer.connect(deviceName, volume, opts);
    if (showSuccessToast) {
      showToast(`Connected as ${deviceName}`);
    }
    return deviceId;
  } catch (err) {
    if (showSuccessToast) {
      showToast(`${err}`, 'error');
    }
    return null;
  }
}

function showAuthScreen() {
  els.appShell.classList.add('hidden');
  els.authScreen.classList.remove('hidden');
}

function showAppShell(user) {
  els.authScreen.classList.add('hidden');
  els.appShell.classList.remove('hidden');
  renderUser(user);
}

function renderUser(user) {
  if (!user) return;
  els.userName.textContent = user.display_name || user.id;
  els.userTier.textContent = state.isDemoMode
    ? 'Built-in Synth Demo'
    : user.product
      ? `${user.product} plan`
      : 'Spotify';
  if (els.btnProfileSettings) {
    els.btnProfileSettings.dataset.tooltip = state.isDemoMode
      ? 'Account, Settings & Exit Demo'
      : 'Account & Settings';
  }
  els.userAvatar.innerHTML = '';
  if (user.avatar_url) {
    const img = document.createElement('img');
    img.src = user.avatar_url;
    img.alt = user.display_name || '';
    els.userAvatar.appendChild(img);
  } else {
    els.userAvatar.textContent = (user.display_name || 'U').slice(0, 1).toUpperCase();
  }
}

async function enterDemoMode() {
  sdkPlayer.disconnect();
  stopRemotePlaybackPoll();
  const { createDemoBackend, DemoSynthPlayer } = await import('./demo-mode.js');
  demoBackend = createDemoBackend();
  demoSynth?.stop();
  demoSynth = new DemoSynthPlayer({
    onStateChange: (partial) => applyPlaybackState(partial),
    getTrackByUri: (uri) => demoBackend.getTrackByUri(uri) || state.trackIndexByUri.get(uri),
  });
  demoSynth.setRepeatMode(state.repeatMode);

  state.isDemoMode = true;
  document.body.classList.add('is-demo-mode');
  state.pendingLikes.clear();
  state.pendingUnlikes.clear();
  state.serverLikedUris.clear();
  state.serverLikedTracks = [];
  state.trackIndexByUri.clear();
  const now = Date.now();
  state.lastPlayedByPlaylist = new Map([
    ['demo_pl_coding', now - 12 * 60 * 1000],
    ['demo_pl_focus', now - 48 * 60 * 1000],
    ['demo_pl_daylist', now - 2 * 60 * 60 * 1000],
    ['liked', now - 4 * 60 * 60 * 1000],
  ]);
  state.activePlaylistId = null;
  state.activePlaylistMeta = null;
  state.activeView = 'home';
  state.bootstrap = {
    ...(state.bootstrap || {}),
    is_authenticated: true,
    user: demoBackend.demoUser,
    device_name: 'Built-in Synth',
  };

  renderPendingLikesUi();
  showAppShell(demoBackend.demoUser);
  applyPlaybackState({
    connected: true,
    is_active_local: true,
    device_id: 'eurydice_demo_synth',
    device_name: 'Built-in Synth',
    remote_device_id: null,
    remote_device_name: null,
    is_playing: false,
    current_track_uri: null,
    current_track_meta: null,
    sdk_next_tracks: [],
    position_ms: 0,
    duration_ms: 0,
    status_message: 'Built-in Web Audio Synth (Demo)',
  });

  await loadLibrary(false);
  showToast('Demo Mode active — click Play on any track to hear the built-in Web Audio synth!');
}

function exitDemoMode() {
  demoSynth?.stop();
  demoSynth = null;
  demoBackend = null;
  state.isDemoMode = false;
  document.body.classList.remove('is-demo-mode');
  state.playlists = [];
  state.activePlaylistId = null;
  state.activePlaylistMeta = null;
  state.originalTracks = [];
  state.displayTracks = [];
  state.filteredTracks = [];
  state.pendingLikes.clear();
  state.pendingUnlikes.clear();
  state.serverLikedUris.clear();
  state.serverLikedTracks = [];
  state.trackIndexByUri.clear();
  loadPendingLikesFromStorage();
  state.playHistory = loadPlayHistoryFromStorage();
  loadLastPlayedFromStorage();
  renderPendingLikesUi();
  applyPlaybackState({
    connected: false,
    is_active_local: false,
    is_playing: false,
    current_track_uri: null,
    current_track_meta: null,
    sdk_next_tracks: [],
    position_ms: 0,
    duration_ms: 0,
    status_message: 'Disconnected',
  });
  showAuthScreen();
  showToast('Exited Demo Mode — sign in with Spotify anytime');
}

async function loadLibrary(forceRefresh) {
  try {
    const playlists = await invoke('get_playlists', { forceRefresh });
    state.playlists = playlists;
    renderSidebarPlaylists();
    if (state.activeView === 'home') {
      renderHomePage();
    } else if (state.activeView === 'moods') {
      renderMoodsPage();
    }
    updateViewVisibility();
    // Pull lightweight URI-only Liked Songs index in background so heart indicators work everywhere
    loadLikedSongsIndex(false);
  } catch (err) {
    showToast(`Failed loading playlists: ${err}`, 'error');
  }
}

const DAYLIST_SOURCE_URI = 'spotify:playlist:37i9dQZF1EP6YuccBxUcC1';
const MIX_NAME_REGEX = /^(daylist\b|daily mix\s*\d+|discover weekly|release radar|on repeat|repeat rewind|time capsule)/i;

function isDaylistPlaylist(pl) {
  if (!pl) return false;
  if (pl.source_uri === DAYLIST_SOURCE_URI) return true;
  return cleanMixTitle(pl.name || '').toLowerCase().startsWith('daylist');
}

function isAutogeneratedMixPlaylist(pl) {
  if (!pl || pl.isLiked) return false;
  if (pl.is_mirrored_mix || isDaylistPlaylist(pl)) return true;
  if (/\(Mirror\)\s*$/i.test(pl.name || '')) return true;
  const clean = (pl.name || '').replace(/\s*\(Mirror\)\s*$/i, '').trim();
  return MIX_NAME_REGEX.test(clean);
}

function cleanMixTitle(name) {
  return (name || '').replace(/\s*\(Mirror\)\s*$/i, '').trim();
}

function mixSortRank(pl) {
  if (isDaylistPlaylist(pl)) return 0;
  const clean = cleanMixTitle(pl.name).toLowerCase();
  if (clean === 'discover weekly') return 1;
  if (clean === 'release radar') return 2;
  const dm = clean.match(/^daily mix\s*(\d+)/);
  if (dm) return 10 + parseInt(dm[1], 10);
  if (clean === 'on repeat') return 20;
  if (clean === 'repeat rewind') return 21;
  return 50;
}

function formatRelativeAge(epochSecs) {
  if (!epochSecs) return null;
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - epochSecs);
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

function getMostRecentWeekdayMidnight(targetDayOfWeek) {
  // targetDayOfWeek: 0=Sun, 1=Mon, ..., 5=Fri
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const diff = (d.getDay() - targetDayOfWeek + 7) % 7;
  d.setDate(d.getDate() - diff);
  return d.getTime();
}

/**
 * Predicts whether a mirrored mix/mood playlist is likely out of sync with Spotify
 * based on Spotify's known refresh cadence and our persisted `last_synced_at` timestamp.
 */
function predictMixStaleness(meta) {
  if (!meta || meta.isLiked || !isAutogeneratedMixPlaylist(meta)) return null;

  const syncedAt = meta.last_synced_at;
  if (!syncedAt) {
    return {
      stale: true,
      message: 'Not synced recently — press Sync to update.',
    };
  }

  const syncedMs = syncedAt * 1000;
  const now = new Date();
  const ageHrs = (now.getTime() - syncedMs) / (1000 * 60 * 60);
  const ageLabel = formatRelativeAge(syncedAt);
  const clean = cleanMixTitle(meta.name).toLowerCase();

  // 1. Daylist refreshes every ~3–4 hours (4-hour local blocks)
  if (isDaylistPlaylist(meta)) {
    const blockStart = new Date(now);
    blockStart.setHours(Math.floor(now.getHours() / 4) * 4, 0, 0, 0);
    if (syncedMs < blockStart.getTime() || ageHrs >= 4) {
      return {
        stale: true,
        message: `Daylist rotates every few hours (last synced ${ageLabel}) — likely out of sync with Spotify.`,
      };
    }
    return null;
  }

  // 2. Discover Weekly refreshes every Monday at 00:00 local time
  if (clean === 'discover weekly') {
    const lastMonday = getMostRecentWeekdayMidnight(1);
    if (syncedMs < lastMonday) {
      return {
        stale: true,
        message: `Discover Weekly refreshed this Monday (last synced ${ageLabel}) — out of sync with Spotify.`,
      };
    }
    return null;
  }

  // 3. Release Radar refreshes every Friday at 00:00 local time
  if (clean === 'release radar') {
    const lastFriday = getMostRecentWeekdayMidnight(5);
    if (syncedMs < lastFriday) {
      return {
        stale: true,
        message: `Release Radar refreshed this Friday (last synced ${ageLabel}) — out of sync with Spotify.`,
      };
    }
    return null;
  }

  // 4. Daily Mix 1–6 refresh once a day
  if (/^daily mix\s*\d+/.test(clean)) {
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    if (syncedMs < todayStart.getTime() || ageHrs >= 24) {
      return {
        stale: true,
        message: `Daily Mixes update daily (last synced ${ageLabel}) — may be out of sync with Spotify.`,
      };
    }
    return null;
  }

  // 5. Mood Mixes / Genre Mixes / On Repeat / Editorial playlists refresh every few days
  if (ageHrs >= 72) {
    return {
      stale: true,
      message: `Spotify mood & mix playlists update every few days (last synced ${ageLabel}) — may be out of sync.`,
    };
  }

  return null;
}

function isCoreOrDailyMixPlaylist(pl) {
  if (isDaylistPlaylist(pl)) return true;
  const clean = cleanMixTitle(pl?.name || '').toLowerCase();
  return (
    clean === 'discover weekly' ||
    clean === 'release radar' ||
    /^daily mix\s*\d+$/.test(clean)
  );
}

function getTimeGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 18) return 'Good afternoon';
  return 'Good evening';
}

function getMoodRecencyScore(pl) {
  return Math.max(
    state.lastPlayedByPlaylist.get(pl.id) || 0,
    state.moodAddedAt.get(pl.id) || 0
  );
}

function getMoodAndOtherPlaylists() {
  return state.playlists
    .filter((p) => isAutogeneratedMixPlaylist(p) && !isCoreOrDailyMixPlaylist(p))
    .sort((a, b) => {
      const ta = getMoodRecencyScore(a);
      const tb = getMoodRecencyScore(b);
      if (tb !== ta) return tb - ta;
      return mixSortRank(a) - mixSortRank(b) || a.name.localeCompare(b.name);
    });
}

function getRecentlyPlayedPlaylists(limit = RECENTLY_PLAYED_SHELF_LIMIT) {
  const byId = new Map(state.playlists.map((p) => [p.id, p]));
  const items = [];
  const cutoff = Date.now() - LAST_PLAYED_MAX_AGE_MS;
  const sortedEntries = Array.from(state.lastPlayedByPlaylist.entries())
    .filter(([, ts]) => ts >= cutoff)
    .sort((a, b) => b[1] - a[1]);

  for (const [id] of sortedEntries) {
    if (items.length >= limit) break;
    if (id === 'liked') {
      const likedCount = Math.max(
        0,
        state.serverLikedUris.size + state.pendingLikes.size - state.pendingUnlikes.size
      );
      items.push({
        id: 'liked',
        name: 'Liked Songs',
        isLiked: true,
        track_count: likedCount,
        image_url: null,
      });
      continue;
    }
    if (id.startsWith('album:')) {
      const alb = state.recentAlbumsById.get(id.slice(6));
      if (alb) items.push({ ...alb, isAlbum: true });
      continue;
    }
    const pl = byId.get(id);
    if (pl) items.push(pl);
  }
  return items;
}

function openHomePage(recordHistory = true) {
  if (recordHistory !== false && state.activeView !== 'home') pushNavSnapshot();
  state.activeView = 'home';
  updateViewVisibility();
  renderSidebarPlaylists();
  renderHomePage();
}

function openMoodsPage(recordHistory = true) {
  if (recordHistory !== false && state.activeView !== 'moods') pushNavSnapshot();
  state.activeView = 'moods';
  updateViewVisibility();
  renderSidebarPlaylists();
  renderMoodsPage();
}

function renderMoodsGridOnly() {
  const grid = document.getElementById('moods-grid');
  const countEl = document.getElementById('moods-count-label');
  if (!grid) return;

  const allMoods = getMoodAndOtherPlaylists();
  const q = (state.moodsFilter || '').trim().toLowerCase();
  let filtered = allMoods.filter((pl) => {
    if (!q) return true;
    const title = cleanMixTitle(pl.name).toLowerCase();
    return title.includes(q) || fuzzyScore(q, title) > 0;
  });

  if (state.moodsSort === 'tracks') {
    filtered = filtered.slice().sort((a, b) => (b.track_count || 0) - (a.track_count || 0) || a.name.localeCompare(b.name));
  } else if (state.moodsSort === 'recent') {
    filtered = filtered.slice().sort((a, b) => (b.last_synced_at || 0) - (a.last_synced_at || 0) || a.name.localeCompare(b.name));
  } else if (state.moodsSort === 'stale') {
    filtered = filtered.slice().sort((a, b) => {
      const sa = predictMixStaleness(a)?.stale ? 0 : 1;
      const sb = predictMixStaleness(b)?.stale ? 0 : 1;
      return sa - sb || a.name.localeCompare(b.name);
    });
  } else if (state.moodsSort === 'name') {
    filtered = filtered.slice().sort((a, b) => cleanMixTitle(a.name).localeCompare(cleanMixTitle(b.name)));
  } else {
    // Default: newly added & most recently played mood playlists first
    filtered = filtered.slice().sort((a, b) => {
      const ta = getMoodRecencyScore(a);
      const tb = getMoodRecencyScore(b);
      if (tb !== ta) return tb - ta;
      return cleanMixTitle(a.name).localeCompare(cleanMixTitle(b.name));
    });
  }

  if (countEl) {
    countEl.textContent = q
      ? `${filtered.length} of ${allMoods.length} playlists`
      : `${allMoods.length} ${allMoods.length === 1 ? 'playlist' : 'playlists'}`;
  }

  disconnectCardArtObserver();
  grid.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = q
      ? `No mood playlists match "${state.moodsFilter.trim()}".`
      : 'No mood playlists added yet. Click "+ Add Mood / Mix" to scan Spotify or paste a playlist link.';
    grid.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  filtered.forEach((pl) => frag.appendChild(buildHomePlaylistCard(pl, 'mood')));
  grid.appendChild(frag);
}

function renderMoodsPage() {
  if (!els.moodsContent) return;
  const allMoods = getMoodAndOtherPlaylists();

  els.moodsContent.innerHTML = '';
  const frag = document.createDocumentFragment();

  const header = document.createElement('div');
  header.className = 'moods-header';
  header.innerHTML = `
    <div>
      <h1 class="moods-title">Mood &amp; Spotify Playlists</h1>
      <p class="moods-sub">Browse, search, and play your mood playlists.</p>
    </div>
  `;

  const actions = document.createElement('div');
  actions.className = 'home-header-actions';

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn btn-primary';
  addBtn.textContent = '+ Add Mood / Mix';
  addBtn.disabled = state.isRefreshingMixes;
  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openAddMixModal();
  });

  const checklistBtn = document.createElement('button');
  checklistBtn.type = 'button';
  checklistBtn.className = 'btn btn-ghost';
  checklistBtn.textContent = '☑ Sync Checklist';
  checklistBtn.disabled = state.isRefreshingMixes;
  checklistBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openMixesModalAndCheck();
  });

  actions.append(addBtn, checklistBtn);
  header.appendChild(actions);
  frag.appendChild(header);

  const controls = document.createElement('div');
  controls.className = 'moods-controls-bar';

  const filterInput = document.createElement('input');
  filterInput.id = 'input-moods-filter';
  filterInput.type = 'search';
  filterInput.className = 'moods-filter-input';
  filterInput.placeholder = 'Search mood playlists';
  filterInput.autocomplete = 'off';
  filterInput.value = state.moodsFilter || '';
  filterInput.addEventListener('input', (e) => {
    state.moodsFilter = e.target.value;
    renderMoodsGridOnly();
  });

  const right = document.createElement('div');
  right.className = 'moods-controls-right';

  const countLabel = document.createElement('span');
  countLabel.id = 'moods-count-label';
  countLabel.className = 'moods-count-label';
  countLabel.textContent = `${allMoods.length} ${allMoods.length === 1 ? 'playlist' : 'playlists'}`;

  const sortSelect = document.createElement('select');
  sortSelect.className = 'moods-sort-select';
  sortSelect.setAttribute('aria-label', 'Sort mood playlists');
  sortSelect.innerHTML = `
    <option value="last_played">Sort: Recently Played</option>
    <option value="name">Sort: A → Z</option>
    <option value="tracks">Sort: Most Tracks</option>
    <option value="recent">Sort: Recently Synced</option>
    <option value="stale">Sort: Out of Sync First</option>
  `;
  sortSelect.value = state.moodsSort || 'last_played';
  sortSelect.addEventListener('change', (e) => {
    state.moodsSort = e.target.value;
    renderMoodsGridOnly();
  });

  right.append(countLabel, sortSelect);
  controls.append(filterInput, right);
  frag.appendChild(controls);

  const grid = document.createElement('div');
  grid.id = 'moods-grid';
  grid.className = 'moods-grid';
  frag.appendChild(grid);

  els.moodsContent.appendChild(frag);
  renderMoodsGridOnly();
}

let cardArtObserver = null;

function disconnectCardArtObserver() {
  if (cardArtObserver) {
    cardArtObserver.disconnect();
    cardArtObserver = null;
  }
}

function getCardArtObserver() {
  if (!cardArtObserver && typeof IntersectionObserver !== 'undefined') {
    cardArtObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const img = entry.target;
          obs.unobserve(img);
          const src = img.dataset.lazySrc;
          if (!src) continue;
          delete img.dataset.lazySrc;
          img.src = src;
          if (img.complete) {
            img.classList.remove('is-loading');
          } else {
            img.addEventListener('load', () => img.classList.remove('is-loading'), { once: true });
            img.addEventListener('error', () => img.classList.remove('is-loading'), { once: true });
          }
        }
      },
      { root: null, rootMargin: '120px 180px' }
    );
  }
  return cardArtObserver;
}

function renderHomePage() {
  if (!els.homeContent) return;
  disconnectCardArtObserver();
  els.homeContent.innerHTML = '';
  const frag = document.createDocumentFragment();

  const userName = state.bootstrap?.user?.display_name || '';
  const header = document.createElement('div');
  header.className = 'home-header';
  header.innerHTML = `
    <div>
      <h1 class="home-greeting">${getTimeGreeting()}${userName ? `, ${escapeHtml(userName)}` : ''}</h1>
      <p class="home-sub">${
        state.isDemoMode
          ? 'Demo Mode — playing built-in synth tracks.'
          : 'Your mixes &amp; library.'
      }</p>
    </div>
  `;
  const headerActions = document.createElement('div');
  headerActions.className = 'home-header-actions';

  const addMixBtn = document.createElement('button');
  addMixBtn.type = 'button';
  addMixBtn.className = 'btn btn-ghost';
  addMixBtn.textContent = '+ Add Mood / Mix';
  addMixBtn.disabled = state.isRefreshingMixes;
  addMixBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openAddMixModal();
  });

  const checklistBtn = document.createElement('button');
  checklistBtn.type = 'button';
  checklistBtn.className = 'btn btn-ghost';
  checklistBtn.textContent = '☑ Sync Checklist';
  checklistBtn.disabled = state.isRefreshingMixes;
  checklistBtn.dataset.tooltip = 'Pick specific mixes or mood playlists to sync';
  checklistBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openMixesModalAndCheck();
  });

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'btn btn-secondary';
  refreshBtn.textContent = state.isRefreshingMixes ? 'Refreshing...' : '✦ Refresh Mixes';
  refreshBtn.disabled = state.isRefreshingMixes;
  refreshBtn.dataset.tooltip = 'Refresh Daylist, Discover Weekly & Daily Mix 1–6';
  refreshBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handleRefreshMixesClick();
  });

  headerActions.append(addMixBtn, checklistBtn, refreshBtn);

  if (!IS_TAURI) {
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn-ghost';
    dlBtn.textContent = 'Windows App (.exe) ↗';
    dlBtn.addEventListener('click', () => window.open(RELEASES_URL, '_blank', 'noopener,noreferrer'));
    headerActions.appendChild(dlBtn);
  }
  if (state.isDemoMode) {
    const signInBtn = document.createElement('button');
    signInBtn.type = 'button';
    signInBtn.className = 'btn btn-primary';
    signInBtn.textContent = 'Sign in with Spotify';
    signInBtn.addEventListener('click', exitDemoMode);
    headerActions.appendChild(signInBtn);
  }
  header.appendChild(headerActions);
  frag.appendChild(header);

  if (state.isDemoMode) {
    const demoBanner = document.createElement('div');
    demoBanner.className = 'demo-synth-banner';
    demoBanner.innerHTML = `
      <div class="demo-synth-banner-copy">
        <span class="demo-synth-banner-title">✦ Built-in Synth Preview</span>
        <span class="demo-synth-banner-sub">Press Play on any playlist or song to hear built-in synth music — explore shuffle, themes, and playlists without signing in.</span>
      </div>
    `;
    frag.appendChild(demoBanner);
  }

  const allMirrored = state.playlists.filter(isAutogeneratedMixPlaylist);
  const coreAndDailyMixes = allMirrored
    .filter(isCoreOrDailyMixPlaylist)
    .sort((a, b) => mixSortRank(a) - mixSortRank(b) || a.name.localeCompare(b.name));
  const moodAndOtherMirrors = getMoodAndOtherPlaylists();

  const mixIds = new Set(allMirrored.map((m) => m.id));
  const otherPlaylists = state.playlists.filter((p) => !mixIds.has(p.id));
  const recentlyPlayed = getRecentlyPlayedPlaylists(RECENTLY_PLAYED_SHELF_LIMIT);

  // Section 0: Recently Played
  if (recentlyPlayed.length > 0) {
    frag.appendChild(buildHomeShelfSection('Recently Played', recentlyPlayed, 'recent'));
  }

  // Section 1: Made For You (Daylist, Discover Weekly, Release Radar, Daily Mixes)
  if (coreAndDailyMixes.length === 0 && !state.dismissedMixesPromo) {
    const mixHead = document.createElement('div');
    mixHead.className = 'home-section-head';
    mixHead.innerHTML = `<h2>Made For You</h2>`;
    frag.appendChild(mixHead);

    const empty = document.createElement('div');
    empty.className = 'mix-empty-card';
    empty.innerHTML = `
      <div>
        <h3>Add your Spotify mixes</h3>
        <p>Sync <strong>Daylist</strong>, <strong>Discover Weekly</strong>, and <strong>Daily Mix 1–6</strong>, or dismiss this if you only use your library.</p>
      </div>
    `;
    const actions = document.createElement('div');
    actions.className = 'mix-empty-actions';

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'btn btn-ghost btn-sm';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', () => {
      state.dismissedMixesPromo = true;
      localStorage.setItem('eurydice_dismiss_mixes_promo', 'true');
      renderHomePage();
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = 'Refresh Mixes';
    btn.addEventListener('click', handleRefreshMixesClick);

    actions.append(dismissBtn, btn);
    empty.appendChild(actions);
    frag.appendChild(empty);
  } else if (coreAndDailyMixes.length > 0) {
    frag.appendChild(buildHomeShelfSection('Made For You', coreAndDailyMixes, 'mix'));
  }

  // Section 2: Mood & Spotify Playlists (separate from Daylist / Discover / Daily Mixes)
  if (moodAndOtherMirrors.length > 0) {
    const addMoreBtn = document.createElement('button');
    addMoreBtn.type = 'button';
    addMoreBtn.className = 'btn btn-ghost btn-xs';
    addMoreBtn.textContent = '+ Add More';
    addMoreBtn.disabled = state.isRefreshingMixes;
    addMoreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAddMixModal();
    });
    frag.appendChild(
      buildHomeShelfSection(
        'Mood & Spotify Playlists',
        moodAndOtherMirrors,
        'mood',
        addMoreBtn,
        openMoodsPage
      )
    );
  } else if (!state.dismissedMixesPromo) {
    const moodHead = document.createElement('div');
    moodHead.className = 'home-section-head';
    moodHead.innerHTML = `<h2>Mood &amp; Spotify Playlists</h2>`;
    const addMoreBtn = document.createElement('button');
    addMoreBtn.type = 'button';
    addMoreBtn.className = 'btn btn-ghost btn-xs';
    addMoreBtn.textContent = '+ Add Mood / Mix';
    addMoreBtn.disabled = state.isRefreshingMixes;
    addMoreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAddMixModal();
    });
    moodHead.appendChild(addMoreBtn);
    frag.appendChild(moodHead);
  }

  // Section 3: Your Playlists (horizontal carousel showing all personal playlists)
  if (otherPlaylists.length > 0) {
    frag.appendChild(buildHomeShelfSection('Your Playlists', otherPlaylists, 'user'));
  }

  els.homeContent.appendChild(frag);
  els.homeContent.classList.toggle('is-scrolled', els.homeContent.scrollTop > 6);
}

function refreshRecentlyPlayedShelfInPlace() {
  if (state.activeView !== 'home' || !els.homeContent) return;
  const recentlyPlayed = getRecentlyPlayedPlaylists(RECENTLY_PLAYED_SHELF_LIMIT);
  const existing = els.homeContent.querySelector('.home-section[data-shelf-kind="recent"]');
  if (recentlyPlayed.length === 0) {
    existing?.remove();
    return;
  }
  const nextKey = recentlyPlayed.map((p) => (p.isAlbum ? `album:${p.id}` : p.id)).join(',');
  if (existing && existing.dataset.recentKey === nextKey) {
    return;
  }
  const fresh = buildHomeShelfSection('Recently Played', recentlyPlayed, 'recent');
  if (existing) {
    existing.replaceWith(fresh);
  } else {
    const anchor =
      els.homeContent.querySelector('.demo-synth-banner') ||
      els.homeContent.querySelector('.home-header');
    if (anchor) anchor.after(fresh);
    else els.homeContent.prepend(fresh);
  }
}

/**
 * Smart diagonal & edge-aware touchpad/wheel handler for horizontal `.home-shelf` rows.
 * - Slightly prioritizes vertical scrolling over horizontal (horizontal requires |dx| > |dy| * 1.35).
 * - If a new gesture (after a >120ms pause) starts while already at the left/right boundary
 *   and scrolls further past that edge diagonally (|dy| >= 0.5), routes cleanly to vertical page scroll.
 * - Within one continuous horizontal swipe, hitting the left/right boundary stops cleanly without
 *   suddenly jerking the page vertically.
 */
function attachShelfWheelHandler(shelf) {
  let axis = null; // 'x' | 'y' | null
  let lastTs = 0;
  let startTs = 0;
  let sumX = 0;
  let sumY = 0;
  let startedAtLeft = false;
  let startedAtRight = false;
  let hasOverflow = false;

  shelf.addEventListener(
    'wheel',
    (e) => {
      if (!shelf.classList.contains('home-shelf')) return;
      if (e.ctrlKey || e.shiftKey || e.defaultPrevented) return;

      const mult = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? 240 : 1;
      const dx = e.deltaX * mult;
      const dy = e.deltaY * mult;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (absX < 0.1 && absY < 0.1) return;

      const now = performance.now();
      const isNewGesture = now - lastTs > 120;
      lastTs = now;

      if (isNewGesture) {
        const maxScroll = Math.max(0, shelf.scrollWidth - shelf.clientWidth);
        hasOverflow = maxScroll > 1;
        startedAtLeft = shelf.scrollLeft <= 1;
        startedAtRight = shelf.scrollLeft >= maxScroll - 1;
        axis = null;
        startTs = now;
        sumX = 0;
        sumY = 0;
      }

      sumX += absX;
      sumY += absY;

      // Pure vertical wheel (no horizontal component) while not locked horizontal:
      // let Chromium handle native smooth vertical scrolling untouched.
      if (axis !== 'x' && absX < 0.5) {
        axis = 'y';
        return;
      }

      const vParent = shelf.closest('.subview-scroll, .search-results-area');
      const pushingPastStartEdge =
        !hasOverflow || (startedAtLeft && dx < 0) || (startedAtRight && dx > 0);

      if (axis === null) {
        if (pushingPastStartEdge) {
          // Started at the edge and pushing further out: scroll vertically only if diagonal
          if (absY >= 0.5 || sumY >= 0.5) {
            axis = 'y';
          } else {
            if (now - startTs > 35) axis = 'x';
            e.preventDefault();
            return;
          }
        } else if (absY < 0.5 && sumY < 0.5) {
          axis = 'x';
        } else {
          // Diagonal scroll while shelf can move horizontally: slightly prioritize vertical
          axis = sumX > sumY * 1.35 ? 'x' : 'y';
        }
      } else if (axis === 'x' && now - startTs <= 35) {
        // Brief touchdown grace window so 1-frame trackpad jitter doesn't mis-lock horizontal
        if (pushingPastStartEdge && absY >= 0.5) {
          axis = 'y';
        } else if (sumY > 0.5 && sumX <= sumY * 1.35) {
          axis = 'y';
        }
      }

      e.preventDefault();
      if (axis === 'y') {
        if (vParent && absY > 0) {
          vParent.scrollTop += dy;
        }
      } else if (absX > 0) {
        shelf.scrollLeft += dx;
      }
    },
    { passive: false }
  );
}

function buildHomeShelfSection(title, items, kind, extraActionEl = null, onTitleClick = null) {
  const section = document.createElement('section');
  section.className = 'home-section';
  section.dataset.shelfKind = kind;
  if (kind === 'recent') {
    section.dataset.recentKey = items.map((p) => (p.isAlbum ? `album:${p.id}` : p.id)).join(',');
  }

  const head = document.createElement('div');
  head.className = 'home-section-head';

  if (typeof onTitleClick === 'function') {
    const linkBtn = document.createElement('button');
    linkBtn.type = 'button';
    linkBtn.className = 'home-section-link';
    linkBtn.dataset.tooltip = `Browse all ${items.length} playlists`;
    linkBtn.innerHTML = `
      <span>${escapeHtml(title)}</span>
      <span class="section-link-count">${items.length}</span>
      <svg class="section-link-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
    `;
    linkBtn.addEventListener('click', onTitleClick);
    head.appendChild(linkBtn);
  } else {
    const heading = document.createElement('h2');
    heading.textContent = title;
    head.appendChild(heading);
  }

  const controls = document.createElement('div');
  controls.className = 'shelf-controls';
  if (extraActionEl) controls.appendChild(extraActionEl);

  const btnLeft = document.createElement('button');
  btnLeft.type = 'button';
  btnLeft.className = 'shelf-nav-btn';
  btnLeft.setAttribute('aria-label', `Scroll ${title} left`);
  btnLeft.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;

  const btnRight = document.createElement('button');
  btnRight.type = 'button';
  btnRight.className = 'shelf-nav-btn';
  btnRight.setAttribute('aria-label', `Scroll ${title} right`);
  btnRight.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;

  controls.append(btnLeft, btnRight);
  head.appendChild(controls);

  const shelf = document.createElement('div');
  shelf.className = 'home-shelf';
  attachShelfWheelHandler(shelf);
  items.forEach((item) =>
    shelf.appendChild(item.isAlbum ? buildAlbumCard(item, { showArtist: true }) : buildHomePlaylistCard(item, kind))
  );

  const updateArrows = () => {
    const maxScroll = Math.max(0, shelf.scrollWidth - shelf.clientWidth);
    const hasOverflow = maxScroll > 6;
    const canLeft = hasOverflow && shelf.scrollLeft > 2;
    const canRight = hasOverflow && shelf.scrollLeft < maxScroll - 2;
    btnLeft.classList.toggle('hidden', !hasOverflow);
    btnRight.classList.toggle('hidden', !hasOverflow);
    btnLeft.disabled = !canLeft;
    btnRight.disabled = !canRight;
    shelf.classList.toggle('can-scroll-left', canLeft);
    shelf.classList.toggle('can-scroll-right', canRight);
  };

  btnLeft.addEventListener('click', () => {
    const step = Math.max(360, shelf.clientWidth * 0.75);
    shelf.scrollBy({ left: -step, behavior: 'smooth' });
  });
  btnRight.addEventListener('click', () => {
    const step = Math.max(360, shelf.clientWidth * 0.75);
    shelf.scrollBy({ left: step, behavior: 'smooth' });
  });
  shelf.addEventListener(
    'scroll',
    () => {
      state.homeShelfScroll.set(title, shelf.scrollLeft);
      updateArrows();
    },
    { passive: true }
  );

  // Restore saved scroll offset & compute arrow states once laid out
  const savedLeft = state.homeShelfScroll.get(title) || 0;
  requestAnimationFrame(() => {
    if (savedLeft > 0) shelf.scrollLeft = savedLeft;
    updateArrows();
  });

  section.append(head, shelf);
  return section;
}

const ICON_QUICK_PLAY_SVG = `<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.86-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z" /></svg>`;
const ICON_QUICK_PAUSE_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z" /></svg>`;

function updateAlbumCardPlayStates(root) {
  if (!root) return;
  const activeAlbId =
    state.playingContext?.type === 'album' && state.playback.is_playing
      ? state.playingContext.id
      : null;
  root.querySelectorAll('.album-card[data-album-id]').forEach((card) => {
    const btn = card.querySelector('.mix-quick-play');
    if (!btn) return;
    const isPlayingHere = Boolean(activeAlbId && card.dataset.albumId === activeAlbId);
    const wasPlaying = btn.dataset.playing === 'true';
    if (isPlayingHere === wasPlaying) return;
    btn.dataset.playing = String(isPlayingHere);
    btn.innerHTML = isPlayingHere ? ICON_QUICK_PAUSE_SVG : ICON_QUICK_PLAY_SVG;
    const label = card.dataset.displayName || 'album';
    btn.setAttribute('aria-label', `${isPlayingHere ? 'Pause' : 'Play'} ${label}`);
  });
}

function updateHomeCardPlayStates() {
  const root = state.activeView === 'moods' ? els.moodsContent : els.homeContent;
  if (!root) return;
  const activePlId =
    state.playingContext?.type === 'playlist' && state.playback.is_playing
      ? state.playingContext.id
      : null;
  root.querySelectorAll('.mix-card[data-playlist-id]').forEach((card) => {
    const btn = card.querySelector('.mix-quick-play');
    if (!btn) return;
    const isPlayingHere = Boolean(activePlId && card.dataset.playlistId === activePlId);
    const wasPlaying = btn.dataset.playing === 'true';
    if (isPlayingHere === wasPlaying) return;
    btn.dataset.playing = String(isPlayingHere);
    btn.innerHTML = isPlayingHere ? ICON_QUICK_PAUSE_SVG : ICON_QUICK_PLAY_SVG;
    const label = card.dataset.displayName || 'playlist';
    btn.setAttribute('aria-label', `${isPlayingHere ? 'Pause' : 'Play'} ${label}`);
  });
  updateAlbumCardPlayStates(root);
}

const SEARCH_NOTE_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

function updateSimpleTrackRowsPlayState(container) {
  if (!container) return;
  const curUri = state.playback.current_track_uri;
  const playing = Boolean(state.playback.is_playing);
  container.querySelectorAll('.track-row[data-uri]').forEach((row) => {
    const isMatch = Boolean(curUri && row.dataset.uri === curUri);
    row.classList.toggle('is-playing', isMatch);
    const numEl = row.querySelector('.col-num');
    if (numEl) {
      if (isMatch && playing) {
        numEl.textContent = '▶';
      } else if (row.dataset.displayNum === 'icon') {
        numEl.innerHTML = SEARCH_NOTE_SVG;
      } else {
        numEl.textContent = row.dataset.displayNum || numEl.textContent;
      }
    }
  });
}

function buildHomePlaylistCard(pl, kind = 'user') {
  const isMirrored = kind === 'mix' || kind === 'mood' || isAutogeneratedMixPlaylist(pl);
  const card = document.createElement('div');
  card.className = 'media-card mix-card';
  card.dataset.playlistId = pl.id;
  card.role = 'button';
  card.tabIndex = 0;

  const displayName = pl.isLiked ? 'Liked Songs' : isMirrored ? cleanMixTitle(pl.name) : pl.name;
  card.dataset.displayName = displayName;

  const artWrap = document.createElement('div');
  artWrap.className = 'mix-card-art-wrap';

  const art = document.createElement('div');
  art.className = 'media-card-art';
  if (pl.isLiked) {
    const likedArt = document.createElement('div');
    likedArt.className = 'liked-home-card-art';
    likedArt.innerHTML = `<svg viewBox="0 0 24 24" width="54" height="54" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
    art.appendChild(likedArt);
  } else if (pl.image_url) {
    const img = document.createElement('img');
    const url = resolveCoverUrl(pl.image_url, 'card', pl.thumb_url);
    img.decoding = 'async';
    img.alt = displayName;
    const obs = getCardArtObserver();
    if (obs && url) {
      img.classList.add('is-loading');
      img.dataset.lazySrc = url;
      obs.observe(img);
    } else if (url) {
      img.src = url;
    }
    art.appendChild(img);
  } else {
    const fb = document.createElement('div');
    fb.className = 'mix-fallback-art';
    fb.textContent = isMirrored ? '✦' : '♪';
    art.appendChild(fb);
  }

  const isPlayingThisCard =
    state.playingContext?.type === 'playlist' &&
    state.playingContext.id === pl.id &&
    state.playback.is_playing;

  const quickPlay = document.createElement('button');
  quickPlay.type = 'button';
  quickPlay.className = 'mix-quick-play';
  quickPlay.dataset.playing = String(Boolean(isPlayingThisCard));
  quickPlay.setAttribute('aria-label', `${isPlayingThisCard ? 'Pause' : 'Play'} ${displayName}`);
  quickPlay.innerHTML = isPlayingThisCard ? ICON_QUICK_PAUSE_SVG : ICON_QUICK_PLAY_SVG;
  quickPlay.addEventListener('click', async (e) => {
    e.stopPropagation();
    await quickPlayPlaylistFromHome(pl);
  });

  artWrap.append(art, quickPlay);

  const titleEl = document.createElement('div');
  titleEl.className = 'media-card-title';
  titleEl.textContent = displayName;
  titleEl.title = displayName;

  const subEl = document.createElement('div');
  subEl.className = 'media-card-sub';
  const lastPlayedMs = state.lastPlayedByPlaylist.get(pl.id);
  if (kind === 'mood' && lastPlayedMs) {
    const age = formatRelativeAge(Math.floor(lastPlayedMs / 1000));
    subEl.textContent = `${formatTrackCount(pl.track_count)} • ${age || 'just now'}`;
  } else if (pl.isLiked) {
    subEl.textContent = pl.track_count > 0 ? `${pl.track_count} liked ${pl.track_count === 1 ? 'track' : 'tracks'}` : 'Liked Songs';
  } else {
    subEl.textContent = formatTrackCount(pl.track_count);
  }

  card.append(artWrap, titleEl, subEl);
  const openCard = () => {
    if (pl.isLiked) selectLikedSongs(false);
    else selectPlaylist(pl.id, false);
  };
  card.addEventListener('click', openCard);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openCard();
    }
  });
  return card;
}

function renderSidebarPlaylists() {
  const q = state.playlistFilter.trim();
  // Keep mirrored mixes & mood playlists out of the sidebar library — they live on Home
  const personalPlaylists = state.playlists.filter((p) => !isAutogeneratedMixPlaylist(p));
  const list = q
    ? personalPlaylists.filter((p) => fuzzyScore(q, p.name) >= 0)
    : personalPlaylists;

  els.playlistList.innerHTML = '';
  const frag = document.createDocumentFragment();

  for (const pl of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `playlist-item${state.activeView === 'playlist' && state.activePlaylistId === pl.id ? ' active' : ''}`;
    btn.dataset.playlistId = pl.id;

    const thumb = document.createElement('div');
    thumb.className = 'playlist-thumb';
    const plThumb = toSmallThumb(pl.thumb_url || pl.image_url);
    if (plThumb) {
      const img = document.createElement('img');
      img.src = plThumb;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = '';
      thumb.appendChild(img);
    } else {
      thumb.textContent = '♪';
    }

    const meta = document.createElement('div');
    meta.className = 'playlist-meta';
    const name = document.createElement('div');
    name.className = 'playlist-name';
    name.textContent = pl.name;
    const sub = document.createElement('div');
    sub.className = 'playlist-sub';
    const ownerLabel = formatPlaylistOwner(pl);
    sub.textContent = ownerLabel
      ? `${formatTrackCount(pl.track_count)} • ${ownerLabel}`
      : formatTrackCount(pl.track_count);
    meta.append(name, sub);

    btn.append(thumb, meta);
    btn.addEventListener('click', () => selectPlaylist(pl.id, false));
    frag.appendChild(btn);
  }

  els.playlistList.appendChild(frag);
}

async function quickPlayAlbum(alb) {
  if (!alb?.id) return;

  if (
    state.playingContext?.type === 'album' &&
    state.playingContext.id === alb.id &&
    state.playback.current_track_uri
  ) {
    try {
      await smartTogglePlay();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
    return;
  }

  try {
    let detail = discogAlbumCache.get(alb.id);
    if (!detail) {
      detail = await invoke('get_album_detail', { albumId: alb.id });
      if (detail?.tracks) {
        while (discogAlbumCache.size >= DISCOG_CACHE_MAX) {
          const firstKey = discogAlbumCache.keys().next().value;
          if (!firstKey) break;
          discogAlbumCache.delete(firstKey);
        }
        discogAlbumCache.set(alb.id, detail);
      }
    }
    const tracks = detail?.tracks || [];
    if (tracks.length === 0) {
      showToast('No playable tracks found in this album.', 'error');
      return;
    }

    for (const t of tracks) indexTrack(t);
    const ordered = state.playbackShuffle ? fisherYatesShuffle(tracks) : tracks;
    const uris = ordered.map((t) => t.uri);
    const first = ordered[0];
    const albumMeta = detail?.album
      ? { ...alb, ...detail.album }
      : { ...alb, artist_name: alb.artist_name || state.activeArtist?.artist?.name || '' };

    await playTrackUris(uris, 0, 0);
    setPlayingContext({ type: 'album', id: alb.id, album: albumMeta });
    if (first) {
      applyPlaybackState({
        current_track_uri: first.uri,
        current_track_meta: first,
        duration_ms: first.duration_ms,
        position_ms: 0,
        is_playing: true,
      });
    }
    if (state.activeView === 'home') {
      refreshRecentlyPlayedShelfInPlace();
      updateHomeCardPlayStates();
    } else if (state.activeView === 'artist') {
      updateAlbumCardPlayStates(els.artistContent);
    } else if (state.activeView === 'discography') {
      updateAlbumCardPlayStates(els.discographyContent);
    }
  } catch (err) {
    showToast(`Playback failed: ${err}`, 'error');
  }
}

async function quickPlayPlaylistFromHome(pl) {
  if (!pl?.id) return;

  // If this playlist is already the active playing context, toggle play/pause right from Home
  if (
    state.playingContext?.type === 'playlist' &&
    state.playingContext.id === pl.id &&
    state.playback.current_track_uri
  ) {
    try {
      await smartTogglePlay();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
    return;
  }

  try {
    const tracks = pl.isLiked
      ? await invoke('get_liked_songs', { forceRefresh: false })
      : await invoke('get_playlist_tracks', { playlistId: pl.id, forceRefresh: false });
    if (!tracks || tracks.length === 0) {
      showToast('No playable tracks found in this playlist.', 'error');
      return;
    }

    for (const t of tracks) indexTrack(t);
    const ordered = state.playbackShuffle ? fisherYatesShuffle(tracks) : tracks;
    const uris = ordered.map((t) => t.uri);
    const first = ordered[0];

    await playTrackUris(uris, 0, 0);
    setPlayingContext({ type: 'playlist', id: pl.id });
    if (first) {
      applyPlaybackState({
        current_track_uri: first.uri,
        current_track_meta: first,
        duration_ms: first.duration_ms,
        position_ms: 0,
        is_playing: true,
      });
    }
    if (state.activeView === 'home') {
      refreshRecentlyPlayedShelfInPlace();
      updateHomeCardPlayStates();
    } else if (state.activeView === 'moods') {
      updateHomeCardPlayStates();
    }
  } catch (err) {
    showToast(`Playback failed: ${err}`, 'error');
  }
}

async function selectPlaylist(playlistId, forceRefresh, recordHistory = true) {
  if (
    recordHistory !== false &&
    !(state.activeView === 'playlist' && state.activePlaylistId === playlistId)
  ) {
    pushNavSnapshot();
  }
  state.activeView = 'playlist';
  state.activePlaylistId = playlistId;
  state.isShuffled = false;
  state.trackFilter = '';
  els.inputTrackFilter.value = '';
  updateViewVisibility();

  const meta = state.playlists.find((p) => p.id === playlistId) || {
    id: playlistId,
    name: 'Playlist',
    owner_name: '',
    image_url: null,
    track_count: 0,
  };
  state.activePlaylistMeta = meta;
  renderSidebarPlaylists();
  renderHero(meta, []);
  els.trackList.innerHTML = '<p class="empty-hint">Loading tracks...</p>';

  try {
    const tracks = await invoke('get_playlist_tracks', { playlistId, forceRefresh });
    setLoadedTracks(tracks);
    if (forceRefresh) {
      showToast(`Synced ${tracks.length} tracks`);
    }
  } catch (err) {
    els.trackList.innerHTML = `<p class="empty-hint">Could not load tracks: ${escapeHtml(String(err))}</p>`;
    showToast(`Failed loading tracks: ${err}`, 'error');
  }
}

async function selectLikedSongs(forceRefresh, recordHistory = true) {
  if (
    recordHistory !== false &&
    !(state.activeView === 'playlist' && state.activePlaylistId === 'liked')
  ) {
    pushNavSnapshot();
  }
  state.activeView = 'playlist';
  state.activePlaylistId = 'liked';
  state.isShuffled = false;
  state.trackFilter = '';
  els.inputTrackFilter.value = '';
  updateViewVisibility();

  const meta = {
    id: 'liked',
    name: 'Liked Songs',
    owner_name: state.bootstrap?.user?.display_name || 'Your Library',
    image_url: null,
    isLiked: true,
  };
  state.activePlaylistMeta = meta;
  renderSidebarPlaylists();
  renderHero(meta, []);
  els.trackList.innerHTML = '<p class="empty-hint">Loading Liked Songs...</p>';

  try {
    const tracks = await invoke('get_liked_songs', { forceRefresh });
    state.serverLikedTracks = tracks;
    state.serverLikedUris = new Set(tracks.map((t) => t.uri));
    for (const uri of Array.from(state.pendingLikes.keys())) {
      if (state.serverLikedUris.has(uri)) state.pendingLikes.delete(uri);
    }
    for (const uri of Array.from(state.pendingUnlikes.values())) {
      if (!state.serverLikedUris.has(uri)) state.pendingUnlikes.delete(uri);
    }
    savePendingLikesToStorage();
    setLoadedTracks(buildEffectiveLikedTracks());
    renderPendingLikesUi();
    if (forceRefresh) {
      showToast(`Synced ${tracks.length} Liked Songs from Spotify`);
    }
  } catch (err) {
    els.trackList.innerHTML = `<p class="empty-hint">Could not load Liked Songs: ${escapeHtml(String(err))}</p>`;
    showToast(`Failed loading Liked Songs: ${err}`, 'error');
  }
}

function setLoadedTracks(tracks) {
  state.originalTracks = tracks.slice();
  state.isShuffled = false;
  state.displayTracks = sortTracks(state.originalTracks, state.sortBy, state.sortDir);

  for (const t of tracks) {
    indexTrack(t);
  }

  // Keep sidebar & Home track_count accurate even if Spotify's /me/playlists count lagged behind
  if (state.activePlaylistId && state.activePlaylistId !== 'liked') {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (pl && pl.track_count !== tracks.length) {
      pl.track_count = tracks.length;
      renderSidebarPlaylists();
    }
  }

  renderHero(state.activePlaylistMeta, state.displayTracks);
  renderShuffleControls();
  renderSortMenu();
  renderHeroPlayButton();
  renderTrackList(true);
  renderNowPlayingMeta();
}

function renderSortMenu() {
  const label = state.isShuffled ? 'Randomised' : getSortLabel(state.sortBy);
  const arrow =
    !state.isShuffled && state.sortBy !== 'custom'
      ? state.sortDir === 'desc'
        ? ' ↓'
        : ' ↑'
      : '';
  els.sortTriggerLabel.textContent = `${label}${arrow}`;

  els.sortPopover.querySelectorAll('[data-sort]').forEach((btn) => {
    const key = btn.dataset.sort;
    const isActive = !state.isShuffled && state.sortBy === key;
    btn.classList.toggle('active', isActive);
    const ind = btn.querySelector('.sort-indicator');
    if (ind) {
      if (!isActive) {
        ind.textContent = '';
      } else if (key === 'custom') {
        ind.textContent = '✓';
      } else {
        ind.textContent = state.sortDir === 'desc' ? '↓' : '↑';
      }
    }
  });

  els.sortPopover.querySelectorAll('[data-view-mode]').forEach((btn) => {
    const isActive = btn.dataset.viewMode === state.viewMode;
    btn.classList.toggle('active', isActive);
    const ind = btn.querySelector('.sort-indicator');
    if (ind) ind.textContent = isActive ? '✓' : '';
  });

  document.querySelectorAll('[data-col-sort]').forEach((btn) => {
    const key = btn.dataset.colSort;
    const isActive = !state.isShuffled && state.sortBy === key;
    btn.classList.toggle('active', isActive);
    const baseLabel =
      key === 'title'
        ? 'Title'
        : key === 'album'
          ? 'Album'
          : key === 'added_at'
            ? 'Date added'
            : 'Time';
    btn.textContent = isActive ? `${baseLabel} ${state.sortDir === 'desc' ? '↓' : '↑'}` : baseLabel;
  });
}

function renderViewMode() {
  els.trackList.classList.toggle('view-compact', state.viewMode === 'compact');
  renderSortMenu();
  renderTrackList(true);
}

function renderPlaybackShuffleButton() {
  const on = state.playbackShuffle;
  const tip = on
    ? 'Disable Shuffle'
    : 'Enable Shuffle (keeps playlist order)';

  for (const btn of [els.btnPlaybackShuffle, els.btnHeroShuffle]) {
    if (!btn) continue;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.dataset.tooltip = tip;
  }
}

function applySortSelection(sortKey) {
  if (!state.isShuffled && state.sortBy === sortKey && sortKey !== 'custom') {
    state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
  } else {
    state.sortBy = sortKey;
    state.sortDir = getDefaultDirection(sortKey);
  }
  state.isShuffled = false;
  state.displayTracks = sortTracks(state.originalTracks, state.sortBy, state.sortDir);
  renderShuffleControls();
  renderSortMenu();
  renderTrackList();

  if (sortKey === 'release_date' && state.displayTracks.length > 0 && state.displayTracks.every((t) => !t.release_date)) {
    showToast('Click Sync (↻) once to fetch release dates for this cached playlist');
  } else {
    const dirLabel = sortKey === 'custom' ? '' : state.sortDir === 'desc' ? ' (descending)' : ' (ascending)';
    showToast(`Sorted by ${getSortLabel(sortKey)}${dirLabel}`);
  }

  // Defer queue update until next track so current audio never stutters or rewinds
  markQueueDirtyIfPlayingHere();
}

/**
 * Builds the playback URI order + startIndex.
 * - When `playbackShuffle` is ON (and playlist isn't visually randomised):
 *   keeps `clickedIndex` track first, then Fisher-Yates shuffles all remaining tracks
 *   WITHOUT changing the displayed playlist order.
 * - When `playbackShuffle` is OFF: plays in the exact displayed order.
 */
function buildPlaybackQueue(clickedIndex = null) {
  const tracks = state.displayTracks;
  if (!tracks.length) return { uris: [], startIndex: 0, track: null };

  if (state.playbackShuffle) {
    if (clickedIndex !== null && clickedIndex >= 0 && clickedIndex < tracks.length) {
      const chosen = tracks[clickedIndex];
      const rest = tracks.filter((_, i) => i !== clickedIndex);
      const shuffledRest = fisherYatesShuffle(rest);
      return {
        uris: [chosen.uri, ...shuffledRest.map((t) => t.uri)],
        startIndex: 0,
        track: chosen,
      };
    }
    const shuffledAll = fisherYatesShuffle(tracks);
    return {
      uris: shuffledAll.map((t) => t.uri),
      startIndex: 0,
      track: shuffledAll[0],
    };
  }

  const idx = clickedIndex !== null ? Math.max(0, Math.min(clickedIndex, tracks.length - 1)) : 0;
  return {
    uris: tracks.map((t) => t.uri),
    startIndex: idx,
    track: tracks[idx],
  };
}

function markQueueDirtyIfPlayingHere() {
  const currentUri = state.playback.current_track_uri;
  if (currentUri && state.displayTracks.some((t) => t.uri === currentUri)) {
    state.queueOutOfSync = true;
    state.queueDirtyFromUri = currentUri;
  }
}

/**
 * Picks the next (delta = +1) or previous (delta = -1) track index from the current
 * displayed/shuffled order without interrupting playback until track change.
 */
async function playAdjacentFromCurrentOrder(delta) {
  const tracks = state.displayTracks;
  if (!tracks.length) return false;

  const refUri = state.queueDirtyFromUri || state.playback.current_track_uri;
  const curIdx = tracks.findIndex((t) => t.uri === refUri);

  if (state.playbackShuffle) {
    const candidates = tracks
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.uri !== refUri);
    const chosen = candidates.length
      ? candidates[Math.floor(Math.random() * candidates.length)].i
      : 0;
    await playFromDisplayIndex(chosen);
    return true;
  }

  const nextIdx =
    curIdx === -1
      ? 0
      : (curIdx + delta + tracks.length) % tracks.length;
  await playFromDisplayIndex(nextIdx);
  return true;
}

function isViewingActivePlaylist() {
  const uri = state.playback.current_track_uri;
  return Boolean(uri && state.displayTracks.some((t) => t.uri === uri));
}

function renderHeroPlayButton() {
  const playingHere = isViewingActivePlaylist() && state.playback.is_playing;
  els.heroIconPlay.classList.toggle('hidden', playingHere);
  els.heroIconPause.classList.toggle('hidden', !playingHere);
  els.heroPlayLabel.textContent = playingHere ? 'Pause' : 'Play';
  els.btnPlayPlaylist.dataset.tooltip = playingHere ? 'Pause playlist' : 'Play playlist';
}

// Offscreen <canvas> one-time pre-blur cache so Chromium software rendering never runs
// live CSS filter: blur(...) on large ambient banner layers.
const PREBLUR_CACHE_MAX = 24;
const preblurCache = new Map();
let ambientBannerSeq = 0;
let lastAmbientCoverArgs = null;
let nowTintSeq = 0;
let lastNowArtUrl = null;
let lastRenderedView = null;
let artistPopularExpanded = false;
let artistLikedExpanded = false;
let artistDiscogTab = 'all';
let artistDiscogExpanded = false;

function formatCssUrl(url) {
  return `url("${String(url).replace(/"/g, '\\"')}")`;
}

function getCachedPreblur(imageUrl, mode) {
  const key = `${mode}|${imageUrl}`;
  const hit = preblurCache.get(key);
  if (!hit) return null;
  preblurCache.delete(key);
  preblurCache.set(key, hit);
  return hit;
}

function setPreblurCache(key, value) {
  if (preblurCache.has(key)) preblurCache.delete(key);
  while (preblurCache.size >= PREBLUR_CACHE_MAX) {
    const oldest = preblurCache.keys().next().value;
    if (!oldest) break;
    preblurCache.delete(oldest);
  }
  preblurCache.set(key, value);
}

function clearPageAmbient(viewEl, heroEl = null, { isLiked = false } = {}) {
  if (heroEl) {
    heroEl.classList.toggle('is-liked-banner', Boolean(isLiked));
  }
  if (viewEl) {
    viewEl.style.removeProperty('--page-tint-rgb');
    viewEl.classList.remove('has-page-banner', 'is-raw-banner');
    if (viewEl === els.playlistView) {
      viewEl.classList.toggle('is-liked-page', Boolean(isLiked));
    }
  }
}

function isGpuVisualMode() {
  return Boolean(!IS_TAURI || state.gpuEnabledAtLaunch);
}

function getPreblurModeKey() {
  const gpu = isGpuVisualMode();
  const isLight = state.mode === 'light';
  return isLight ? (gpu ? 'light-hd' : 'light') : (gpu ? 'ambient-hd' : 'ambient');
}

function preblurCoverArt(imageUrl) {
  if (!imageUrl) return Promise.resolve(null);
  const gpu = isGpuVisualMode();
  const isLight = state.mode === 'light';
  const modeKey = getPreblurModeKey();
  const cached = getCachedPreblur(imageUrl, modeKey);
  if (cached) return Promise.resolve(cached);

  const key = `${modeKey}|${imageUrl}`;
  const fetchUrl = gpu
    ? imageUrl
    : toSmallThumb(imageUrl) || imageUrl;

  return new Promise((resolve) => {
    let triedNativeProxy = false;
    const img = new Image();
    if (!fetchUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = () => {
      img.onload = null;
      img.onerror = null;
      let canvas = null;
      try {
        // Render a crisp offscreen soft-focus banner (~18-22px equivalent screen blur) so artwork
        // hides upscaled pixelation cleanly without turning to soup in either GPU or software mode.
        const size = gpu ? 384 : 256;
        const pad = gpu ? 24 : 18;
        canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.fillStyle = isLight ? '#d8dce4' : '#0e0e12';
        ctx.fillRect(0, 0, size, size);
        ctx.filter = isLight
          ? gpu
            ? 'blur(4.5px) saturate(1.26) brightness(1.06)'
            : 'blur(3.2px) saturate(1.28) brightness(1.06)'
          : gpu
            ? 'blur(4.5px) saturate(1.40) brightness(0.68)'
            : 'blur(3.2px) saturate(1.42) brightness(0.62)';
        ctx.drawImage(img, -pad, -pad, size + pad * 2, size + pad * 2);

        // Compute average cover tint RGB (strided for <0.05 ms)
        const margin = gpu ? 48 : 32;
        const pixels = ctx.getImageData(margin, margin, size - margin * 2, size - margin * 2).data;
        const step = gpu ? 128 : 64;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;
        for (let i = 0; i < pixels.length; i += step) {
          rSum += pixels[i];
          gSum += pixels[i + 1];
          bSum += pixels[i + 2];
          count++;
        }
        const tintRgb = `${Math.round(rSum / count)}, ${Math.round(gSum / count)}, ${Math.round(bSum / count)}`;

        const result = { dataUrl: canvas.toDataURL('image/jpeg', gpu ? 0.85 : 0.78), tintRgb };
        setPreblurCache(key, result);
        resolve(result);
      } catch {
        const fallback = { dataUrl: fetchUrl, tintRgb: null, isRaw: true };
        setPreblurCache(key, fallback);
        resolve(fallback);
      } finally {
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        img.src = '';
      }
    };
    img.onerror = () => {
      // Non-CORS Spotify mix CDNs (e.g. dailymix-images.scdn.co) fail crossOrigin img load.
      // On Desktop, fetch once via Rust so we can pre-blur offscreen (zero live CSS blur lag).
      if (IS_TAURI && !triedNativeProxy && fetchUrl.startsWith('https://')) {
        triedNativeProxy = true;
        invoke('fetch_image_data_url', { url: fetchUrl })
          .then((dataUrl) => {
            if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
              img.removeAttribute('crossorigin');
              img.src = dataUrl;
            } else {
              img.onload = null;
              img.onerror = null;
              resolve({ dataUrl: fetchUrl, tintRgb: null, isRaw: true });
            }
          })
          .catch(() => {
            img.onload = null;
            img.onerror = null;
            resolve({ dataUrl: fetchUrl, tintRgb: null, isRaw: true });
          });
        return;
      }
      img.onload = null;
      img.onerror = null;
      img.src = '';
      // Don't poison preblurCache with transient network errors
      resolve({ dataUrl: fetchUrl, tintRgb: null, isRaw: true });
    };
    img.src = fetchUrl;
  });
}

function extractNowPlayingPalette(imageUrl) {
  if (!imageUrl) return Promise.resolve(null);
  const cached = getCachedPreblur(imageUrl, 'now-tint');
  if (cached) return Promise.resolve(cached.unavailable ? null : cached);

  const key = `now-tint|${imageUrl}`;
  const fetchUrl = toSmallThumb(imageUrl) || imageUrl;

  return new Promise((resolve) => {
    const img = new Image();
    if (!fetchUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = () => {
      img.onload = null;
      img.onerror = null;
      let canvas = null;
      try {
        const size = 24;
        canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.filter = 'saturate(1.35)';
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        // 12 hue buckets (30deg each) weighted by saturation^2 so white/black/grey backgrounds
        // never wash out an album's real signature colors into muddy grey.
        const buckets = Array.from({ length: 12 }, () => ({ r: 0, g: 0, b: 0, w: 0 }));
        let fallbackR = 0, fallbackG = 0, fallbackB = 0, fallbackC = 0;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          fallbackR += r;
          fallbackG += g;
          fallbackB += b;
          fallbackC++;

          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const delta = max - min;
          if (delta < 24 || max < 28 || min > 230) continue;

          const sat = delta / Math.max(1, max);
          const lum = (max + min) / 510; // 0..1
          const midWeight = 1 - Math.abs(lum - 0.52) * 1.1;
          const weight = sat * sat * Math.max(0.2, midWeight) * (delta / 255);

          let hue = 0;
          if (max === r) hue = ((g - b) / delta) % 6;
          else if (max === g) hue = (b - r) / delta + 2;
          else hue = (r - g) / delta + 4;
          hue = ((hue * 60) + 360) % 360;
          const bi = Math.min(11, Math.floor(hue / 30));

          buckets[bi].r += r * weight;
          buckets[bi].g += g * weight;
          buckets[bi].b += b * weight;
          buckets[bi].w += weight;
        }

        const ranked = buckets
          .map((bk, idx) => ({ ...bk, idx }))
          .filter((bk) => bk.w > 0.05)
          .sort((a, b) => b.w - a.w);

        const toRgb = (bk) =>
          `${Math.round(bk.r / bk.w)}, ${Math.round(bk.g / bk.w)}, ${Math.round(bk.b / bk.w)}`;

        let rgbA;
        let rgbB;
        if (ranked.length > 0) {
          rgbA = toRgb(ranked[0]);
          const distinct = ranked.find((bk) => {
            const diff = Math.abs(bk.idx - ranked[0].idx);
            return Math.min(diff, 12 - diff) >= 2;
          });
          rgbB = distinct ? toRgb(distinct) : rgbA;
        } else {
          const avg = `${Math.round(fallbackR / Math.max(1, fallbackC))}, ${Math.round(fallbackG / Math.max(1, fallbackC))}, ${Math.round(fallbackB / Math.max(1, fallbackC))}`;
          rgbA = avg;
          rgbB = avg;
        }

        const palette = { rgbA, rgbB };
        setPreblurCache(key, palette);
        resolve(palette);
      } catch {
        setPreblurCache(key, { unavailable: true });
        resolve(null);
      } finally {
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        img.src = '';
      }
    };
    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      img.src = '';
      resolve(null);
    };
    img.src = fetchUrl;
  });
}

function setShellVoidAmbient({ bannerVal = null, tintRgb = null, isLiked = false, isRaw = false } = {}) {
  if (!els.appShell) return;
  if (bannerVal && !isLiked) {
    els.appShell.style.setProperty('--void-banner-img', bannerVal);
    if (tintRgb) {
      els.appShell.style.setProperty('--void-page-rgb', tintRgb);
    } else {
      els.appShell.style.removeProperty('--void-page-rgb');
    }
    els.appShell.classList.add('has-void-banner');
    els.appShell.classList.toggle('is-raw-banner', Boolean(isRaw));
    els.appShell.classList.remove('is-liked-void');
  } else {
    els.appShell.style.removeProperty('--void-banner-img');
    if (isLiked) {
      els.appShell.style.setProperty('--void-page-rgb', '244, 63, 94');
    } else {
      els.appShell.style.removeProperty('--void-page-rgb');
    }
    els.appShell.classList.remove('has-void-banner', 'is-raw-banner');
    els.appShell.classList.toggle('is-liked-void', Boolean(isLiked));
    lastAmbientCoverArgs = null;
  }
}

function applyPageAmbientCover(imageUrl, { targetView, heroEl }) {
  lastAmbientCoverArgs = { imageUrl, opts: { targetView, heroEl } };
  if (!state.ambientEffects) return;
  const seq = ++ambientBannerSeq;
  const applyVal = (result) => {
    if (seq !== ambientBannerSeq || state.isHibernated) return;
    if (!result?.dataUrl) {
      clearPageAmbient(targetView, heroEl);
      setShellVoidAmbient();
      return;
    }
    const bannerVal = formatCssUrl(result.dataUrl);
    const isRaw = Boolean(result.isRaw);
    if (heroEl) {
      heroEl.classList.remove('is-liked-banner');
    }
    if (targetView) {
      if (result.tintRgb) {
        targetView.style.setProperty('--page-tint-rgb', result.tintRgb);
      } else {
        targetView.style.removeProperty('--page-tint-rgb');
      }
      targetView.classList.add('has-page-banner');
      targetView.classList.toggle('is-raw-banner', isRaw);
      targetView.classList.remove('is-liked-page');
    }
    setShellVoidAmbient({ bannerVal, tintRgb: result.tintRgb || null, isRaw });
  };

  const cached = getCachedPreblur(imageUrl, getPreblurModeKey());
  if (cached) {
    applyVal(cached);
  } else {
    preblurCoverArt(imageUrl).then(applyVal);
  }
}

function renderHero(meta, tracks) {
  const isLiked = Boolean(meta?.isLiked);
  els.heroType.textContent = isLiked
    ? ''
    : isAutogeneratedMixPlaylist(meta)
      ? 'SPOTIFY MIX'
      : 'PLAYLIST';
  els.heroType.classList.toggle('hidden', isLiked);
  els.heroTitle.textContent = isAutogeneratedMixPlaylist(meta)
    ? cleanMixTitle(meta?.name || 'Mix')
    : meta?.name || 'Playlist';
  const countText = formatTrackCount(tracks.length);
  const durText = tracks.length > 0 ? ` • ${formatTotalDuration(tracks)}` : '';
  const ownerDisplay = formatPlaylistOwner(meta);
  const owner = ownerDisplay ? `${ownerDisplay} • ` : '';
  const syncedText =
    !meta?.isLiked && isAutogeneratedMixPlaylist(meta) && meta?.last_synced_at
      ? ` • Synced ${formatRelativeAge(meta.last_synced_at)}`
      : '';
  els.heroSubtitle.textContent = `${owner}${countText}${durText}${syncedText}`;

  els.heroCover.innerHTML = '';
  els.heroCover.classList.toggle('hidden', Boolean(meta?.isLiked));
  if (meta?.image_url && !meta?.isLiked) {
    const img = document.createElement('img');
    img.src = resolveCoverUrl(meta.image_url, 'hero', meta.thumb_url);
    img.alt = meta.name || '';
    els.heroCover.appendChild(img);
    applyPageAmbientCover(
      isGpuVisualMode() ? meta.image_url : meta.thumb_url || meta.image_url,
      {
        targetView: els.playlistView,
        heroEl: els.playlistHero,
      }
    );
  } else {
    ambientBannerSeq++;
    els.heroCover.textContent = meta?.isLiked ? '' : '♪';
    clearPageAmbient(els.playlistView, els.playlistHero, { isLiked: Boolean(meta?.isLiked) });
    setShellVoidAmbient({ isLiked: Boolean(meta?.isLiked) });
  }

  if (els.btnRefreshTracks) {
    els.btnRefreshTracks.dataset.tooltip =
      !meta?.isLiked && isAutogeneratedMixPlaylist(meta)
        ? `Sync ${cleanMixTitle(meta.name)} from Spotify`
        : 'Sync playlist from Spotify';
  }
  const editable = isUserEditablePlaylist(meta);
  if (els.btnRenamePlaylist) {
    els.btnRenamePlaylist.classList.toggle('hidden', !editable);
  }
  if (els.btnDeletePlaylist) {
    const removable = Boolean(meta && !meta.isLiked && !isAutogeneratedMixPlaylist(meta));
    els.btnDeletePlaylist.classList.toggle('hidden', !removable);
    els.btnDeletePlaylist.dataset.tooltip = editable ? 'Delete playlist' : 'Remove from library';
    els.btnDeletePlaylist.setAttribute(
      'aria-label',
      editable ? 'Delete playlist' : 'Remove from library'
    );
  }

  renderSyncDisclaimer(meta);
  renderPendingLikesUi();
}

function renderSyncDisclaimer(meta) {
  if (!els.syncDisclaimerBanner || !els.syncDisclaimerText) return;
  if (!meta || meta.isLiked || state.dismissedStaleIds.has(meta.id)) {
    els.syncDisclaimerBanner.classList.add('hidden');
    return;
  }
  const prediction = predictMixStaleness(meta);
  if (!prediction?.stale) {
    els.syncDisclaimerBanner.classList.add('hidden');
    return;
  }
  els.syncDisclaimerText.textContent = prediction.message;
  els.btnSyncDisclaimerNow.disabled = state.isRefreshingMixes;
  els.syncDisclaimerBanner.classList.remove('hidden');
}

function renderShuffleControls() {
  els.shuffleBadge.classList.toggle('hidden', !state.isShuffled);
  els.btnRestoreOrder.classList.toggle('hidden', !state.isShuffled);
  els.btnShuffleLocal.classList.toggle('active', state.isShuffled);
}

function toMediumCover(url) {
  if (!url) return null;
  // Spotify CDN encodes 640px as ab67616d0000b273 and 300px as ab67616d00001e02 (~4.5x less decoded RAM)
  return url
    .replace('ab67616d0000b273', 'ab67616d00001e02')
    .replace('mosaic.scdn.co/640/', 'mosaic.scdn.co/300/');
}

function toSmallThumb(url) {
  if (!url) return null;
  // Spotify CDN encodes 640px as ab67616d0000b273 and 64px as ab67616d00004851 (~100x less decoded RAM)
  return url
    .replace('ab67616d0000b273', 'ab67616d00004851')
    .replace('ab67616d00001e02', 'ab67616d00004851')
    .replace('mosaic.scdn.co/640/', 'mosaic.scdn.co/60/');
}

function resolveCoverUrl(url, slot = 'card', thumbFallback = null) {
  if (!url) return thumbFallback || null;
  const q = state.coverQuality || 'high';
  if (slot === 'row' || slot === 'sidebar') {
    return toSmallThumb(thumbFallback || url);
  }
  if (q === 'low') {
    if (slot === 'now') return toSmallThumb(thumbFallback || url);
    return toMediumCover(url);
  }
  if (q === 'balanced') {
    if (slot === 'hero') return url;
    return toMediumCover(url);
  }
  // 'high' (default): full original resolution
  return url;
}

function getRowHeight() {
  return state.viewMode === 'compact' ? 36 : 54;
}

function renderTrackList(resetScroll = false) {
  state.filteredTracks = filterTracksLocal(state.displayTracks, state.trackFilter);
  els.filterCount.textContent = state.trackFilter.trim()
    ? `${state.filteredTracks.length}/${state.displayTracks.length}`
    : '';

  if (resetScroll) {
    resetFastScrollMorph();
    els.trackList.scrollTop = 0;
    if (els.playlistHero) {
      els.playlistHero.classList.remove('is-compact');
    }
    if (els.playlistView) {
      els.playlistView.classList.remove('is-scrolled');
    }
  }
  state.virtualRangeKey = '';
  renderVirtualTrackWindow(true);
}

function updateHeroCompactOnScroll() {
  if (!els.playlistHero) return;
  const st = els.trackList.scrollTop || 0;
  const isCompact = els.playlistHero.classList.contains('is-compact');

  if (!isCompact && st > 88) {
    // Only collapse when there's enough scrollable overflow to avoid bounce jitter
    const overflow = els.trackList.scrollHeight - els.trackList.clientHeight;
    if (overflow > 220) {
      els.playlistHero.classList.add('is-compact');
      els.playlistView?.classList.add('is-scrolled');
      // Mount the few newly revealed rows after transition frees ~200px (incremental, no rebuild)
      window.setTimeout(() => renderVirtualTrackWindow(false), 210);
    }
  } else if (isCompact && st < 16) {
    els.playlistHero.classList.remove('is-compact');
    els.playlistView?.classList.remove('is-scrolled');
    window.setTimeout(() => renderVirtualTrackWindow(false), 210);
  }
}

let trackRowPool = []; // Reusable DOM row pool — zero createElement/remove during scroll
let trackPoolSignature = '';
let lastVirtualPlayingUri = '';
let lastVirtualIsPlaying = false;
let trackScrollSamples = []; // { t, st } over last ~160ms for sustained fling detection
let isFastTrackScrolling = false;
let trackScrollSettleTimer = null;
let trackScrollHudHideTimer = null;

function clearTrackRowPool() {
  trackRowPool = [];
  trackPoolSignature = '';
}

function updateTrackScrollHud(scrollTop) {
  const hud = document.getElementById('track-scroll-hud');
  const filtered = state.filteredTracks;
  if (!hud || !filtered || filtered.length === 0) return;

  const rowHeight = getRowHeight();
  const topIdx = Math.min(filtered.length - 1, Math.max(0, Math.floor(scrollTop / rowHeight)));
  const entry = filtered[topIdx];
  const track = entry?.track;
  let keyLabel = '';
  if (track) {
    if (state.sortBy === 'title' && track.name) {
      const ch = track.name.trim().charAt(0).toUpperCase();
      keyLabel = /[A-Z0-9]/.test(ch) ? ch : '#';
    } else if (state.sortBy === 'artist' && track.artists?.[0]) {
      const ch = track.artists[0].trim().charAt(0).toUpperCase();
      keyLabel = /[A-Z0-9]/.test(ch) ? ch : '#';
    } else if (state.sortBy === 'album' && track.album_name) {
      const ch = track.album_name.trim().charAt(0).toUpperCase();
      keyLabel = /[A-Z0-9]/.test(ch) ? ch : '#';
    } else if (state.sortBy === 'release_date' && track.release_date) {
      keyLabel = track.release_date.slice(0, 4);
    } else if (state.sortBy === 'added_at' && track.added_at) {
      const fmt = track._fmtDate || formatAddedDate(track.added_at);
      const parts = fmt.split(' ');
      keyLabel = parts.length >= 3 ? `${parts[0]} ${parts[2]}` : fmt;
    }
  }
  const posText = `#${topIdx + 1} / ${filtered.length}`;
  hud.innerHTML = keyLabel
    ? `<span class="track-scroll-hud-key">${escapeHtml(keyLabel)}</span><span>${posText}</span>`
    : `<span>${posText}</span>`;
  hud.classList.add('visible');
}

function resetFastScrollMorph() {
  window.clearTimeout(trackScrollSettleTimer);
  window.clearTimeout(trackScrollHudHideTimer);
  trackScrollSettleTimer = null;
  trackScrollHudHideTimer = null;
  isFastTrackScrolling = false;
  trackScrollSamples = [];
  els.trackList?.classList.remove('is-fast-scrolling');
  document.getElementById('track-scroll-hud')?.classList.remove('visible');
}

function hydrateSlotLinks(slot, track) {
  if (!track) return;
  slot.artistWrap.innerHTML = '';
  const artists = track.artists || [];
  const artistIds = track.artist_ids || [];
  for (let i = 0; i < artists.length; i++) {
    if (i > 0) slot.artistWrap.appendChild(document.createTextNode(', '));
    const aid = artistIds[i];
    if (aid) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'meta-link';
      btn.dataset.artistId = aid;
      btn.textContent = artists[i];
      slot.artistWrap.appendChild(btn);
    } else {
      slot.artistWrap.appendChild(document.createTextNode(artists[i]));
    }
  }
  slot.albumWrap.innerHTML = '';
  if (track.album_id && track.album_name) {
    const albBtn = document.createElement('button');
    albBtn.type = 'button';
    albBtn.className = 'meta-link';
    albBtn.dataset.albumId = track.album_id;
    albBtn.textContent = track.album_name;
    slot.albumWrap.appendChild(albBtn);
  } else {
    slot.albumWrap.textContent = track.album_name || '';
  }
  slot.linksHydrated = true;
}

function applySlotThumb(slot, thumbUrl, isCompact) {
  if (isCompact) {
    slot.artImg.classList.add('hidden');
    slot.artBlank.classList.add('hidden');
    return;
  }
  if (thumbUrl) {
    slot.artBlank.classList.add('hidden');
    slot.artImg.classList.remove('hidden');
    if (slot.boundThumbUrl !== thumbUrl) {
      slot.boundThumbUrl = thumbUrl;
      slot.artImg.src = thumbUrl;
      if (!slot.artImg.complete) {
        slot.artImg.classList.add('is-loading');
      } else {
        slot.artImg.classList.remove('is-loading');
      }
    }
  } else {
    slot.boundThumbUrl = '';
    slot.artImg.classList.add('hidden');
    slot.artBlank.classList.remove('hidden');
  }
}

function settleFastScrollMorph() {
  trackScrollSettleTimer = null;
  if (!isFastTrackScrolling) return;
  isFastTrackScrolling = false;
  const filtered = state.filteredTracks;
  const isCompact = state.viewMode === 'compact';
  for (let i = 0; i < trackRowPool.length; i++) {
    const slot = trackRowPool[i];
    if (slot.vi < 0) continue;
    const entry = filtered?.[slot.vi];
    if (!entry) continue;
    if (slot.deferredThumb !== null) {
      const url = slot.deferredThumb;
      slot.deferredThumb = null;
      applySlotThumb(slot, url, isCompact);
    }
    if (!slot.linksHydrated) {
      hydrateSlotLinks(slot, entry.track);
    }
  }
  requestAnimationFrame(() => {
    if (!isFastTrackScrolling) {
      els.trackList?.classList.remove('is-fast-scrolling');
    }
  });
  window.clearTimeout(trackScrollHudHideTimer);
  trackScrollHudHideTimer = window.setTimeout(() => {
    if (!isFastTrackScrolling) {
      document.getElementById('track-scroll-hud')?.classList.remove('visible');
    }
  }, 260);
}

function allocatePooledTrackRow() {
  const el = document.createElement('div');
  el.className = 'track-row virtual-row';

  const numEl = document.createElement('span');
  numEl.className = 'col-num';

  const colTitle = document.createElement('div');
  colTitle.className = 'track-title-cell';

  const artImg = document.createElement('img');
  artImg.className = 'track-art';
  artImg.decoding = 'async';
  artImg.alt = '';
  artImg.addEventListener('load', () => artImg.classList.remove('is-loading'));
  artImg.addEventListener('error', () => artImg.classList.remove('is-loading'));

  const artBlank = document.createElement('div');
  artBlank.className = 'track-art hidden';

  const textWrap = document.createElement('div');
  textWrap.className = 'track-text';

  const titleEl = document.createElement('div');
  titleEl.className = 'track-name';
  const titleText = document.createTextNode('');
  const pendEl = document.createElement('span');
  pendEl.className = 'pending-pill hidden';
  pendEl.textContent = 'Pending';
  titleEl.append(titleText, pendEl);

  const artistEl = document.createElement('div');
  artistEl.className = 'track-artist';
  const explicitEl = document.createElement('span');
  explicitEl.className = 'explicit-tag hidden';
  explicitEl.textContent = 'E';
  const artistWrap = document.createElement('span');
  artistWrap.className = 'artist-links';
  artistEl.append(explicitEl, artistWrap);

  textWrap.append(titleEl, artistEl);
  colTitle.append(artImg, artBlank, textWrap);

  const albumWrap = document.createElement('span');
  albumWrap.className = 'track-album';

  const dateEl = document.createElement('span');
  dateEl.className = 'track-date';

  const likeBtn = document.createElement('button');
  likeBtn.type = 'button';
  likeBtn.className = 'like-btn';
  likeBtn.innerHTML = ICON_UNLIKED_SVG;

  const durEl = document.createElement('span');
  durEl.className = 'col-dur track-dur';

  el.append(numEl, colTitle, albumWrap, dateEl, likeBtn, durEl);
  return {
    el,
    numEl,
    artImg,
    artBlank,
    titleText,
    pendEl,
    explicitEl,
    artistWrap,
    albumWrap,
    dateEl,
    likeBtn,
    durEl,
    vi: -1,
    boundThumbUrl: '',
    deferredThumb: null,
    linksHydrated: false,
  };
}

function bindPooledTrackRow(slot, vi, entry, rowHeight, isCompact, currentUri, isPlayingNow, fastMode) {
  const { track, displayIndex } = entry;
  const isPlaying = Boolean(currentUri && track.uri === currentUri);

  slot.vi = vi;
  slot.el.style.display = '';
  slot.el.style.top = `${vi * rowHeight}px`;
  slot.el.classList.toggle('is-playing', isPlaying);
  slot.el.dataset.uri = track.uri;
  slot.el.dataset.index = String(displayIndex);

  slot.numEl.textContent = isPlaying && isPlayingNow ? '▶' : String(displayIndex + 1);
  slot.titleText.data = track.name || '';
  slot.pendEl.classList.toggle(
    'hidden',
    !(state.activePlaylistId === 'liked' && state.pendingLikes.has(track.uri))
  );
  slot.explicitEl.classList.toggle('hidden', !track.explicit);

  if (track._fmtDate === undefined) track._fmtDate = formatAddedDate(track.added_at);
  if (track._fmtDur === undefined) track._fmtDur = formatDuration(track.duration_ms);
  slot.dateEl.textContent = track._fmtDate;
  slot.durEl.textContent = track._fmtDur;

  slot.likeBtn.dataset.likeUri = track.uri;
  applyLikeButtonState(slot.likeBtn, track.uri);

  const thumbUrl = isCompact ? null : toSmallThumb(track.album_thumb_url || track.album_art_url);
  if (fastMode) {
    slot.deferredThumb = thumbUrl;
    if (track._artistsText === undefined) {
      track._artistsText = (track.artists || []).join(', ');
    }
    slot.artistWrap.textContent = track._artistsText;
    slot.albumWrap.textContent = track.album_name || '';
    slot.linksHydrated = false;
  } else {
    slot.deferredThumb = null;
    applySlotThumb(slot, thumbUrl, isCompact);
    hydrateSlotLinks(slot, track);
  }
}

/**
 * Zero-allocation pooled virtual track renderer (RecyclerView pattern):
 * Allocates ~22 reusable DOM row shells once and recycles them in-place by mutating
 * textContent & top offset during scroll — zero createElement/remove/SVG parses on scroll.
 */
function renderVirtualTrackWindow(force = false) {
  const filtered = state.filteredTracks;
  if (!filtered || filtered.length === 0) {
    clearTrackRowPool();
    els.trackList.innerHTML = state.displayTracks.length === 0
      ? '<p class="empty-hint">No playable tracks found in this playlist.</p>'
      : '<p class="empty-hint">No tracks match your filter.</p>';
    return;
  }

  const rowHeight = getRowHeight();
  const totalHeight = filtered.length * rowHeight;
  const scrollTop = els.trackList.scrollTop || 0;
  const viewportHeight = els.trackList.clientHeight || 600;
  const overscan = 4;

  const startIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const endIdx = Math.min(
    filtered.length,
    Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan
  );

  const isCompact = state.viewMode === 'compact';
  const currentUri = state.playback.current_track_uri || '';
  const isPlayingNow = Boolean(state.playback.is_playing);
  const rangeKey = `${startIdx}:${endIdx}:${rowHeight}:${filtered.length}:${currentUri}:${isPlayingNow}`;
  if (!force && rangeKey === state.virtualRangeKey) {
    return;
  }
  state.virtualRangeKey = rangeKey;

  let spacer = els.trackList.firstElementChild;
  if (!spacer || !spacer.classList.contains('virtual-spacer')) {
    clearTrackRowPool();
    els.trackList.innerHTML = '';
    spacer = document.createElement('div');
    spacer.className = 'virtual-spacer';
    els.trackList.appendChild(spacer);
  }
  spacer.style.height = `${totalHeight}px`;

  const structSig = `${rowHeight}:${isCompact}:${filtered.length}:${state.activePlaylistId}`;
  const fullRebind = force || structSig !== trackPoolSignature;
  if (fullRebind) {
    trackPoolSignature = structSig;
    for (let i = 0; i < trackRowPool.length; i++) {
      trackRowPool[i].vi = -1;
    }
  }

  const inUse = new Set();
  const freeSlots = [];
  for (let i = 0; i < trackRowPool.length; i++) {
    const slot = trackRowPool[i];
    if (!fullRebind && slot.vi >= startIdx && slot.vi < endIdx) {
      inUse.add(slot.vi);
    } else {
      freeSlots.push(slot);
    }
  }

  // Update playing indicator in-place for already-visible rows if playback state changed
  if (!fullRebind && (currentUri !== lastVirtualPlayingUri || isPlayingNow !== lastVirtualIsPlaying)) {
    for (let i = 0; i < trackRowPool.length; i++) {
      const slot = trackRowPool[i];
      if (slot.vi < startIdx || slot.vi >= endIdx) continue;
      const entry = filtered[slot.vi];
      if (!entry) continue;
      const active = Boolean(currentUri && entry.track.uri === currentUri);
      slot.el.classList.toggle('is-playing', active);
      slot.numEl.textContent = active && isPlayingNow ? '▶' : String(entry.displayIndex + 1);
    }
  }
  lastVirtualPlayingUri = currentUri;
  lastVirtualIsPlaying = isPlayingNow;

  // Bind missing visible indices using recycled pool slots (allocate only if pool is too small)
  let newFrag = null;
  for (let vi = startIdx; vi < endIdx; vi++) {
    if (inUse.has(vi)) continue;
    let slot = freeSlots.pop();
    if (!slot) {
      slot = allocatePooledTrackRow();
      trackRowPool.push(slot);
      if (!newFrag) newFrag = document.createDocumentFragment();
      newFrag.appendChild(slot.el);
    }
    bindPooledTrackRow(
      slot,
      vi,
      filtered[vi],
      rowHeight,
      isCompact,
      currentUri,
      isPlayingNow,
      isFastTrackScrolling
    );
  }
  if (newFrag) {
    spacer.appendChild(newFrag);
  }

  // Hide any excess pool slots without destroying them
  for (let i = 0; i < freeSlots.length; i++) {
    const slot = freeSlots[i];
    slot.vi = -1;
    slot.el.style.display = 'none';
  }
}

async function ensureDeviceId() {
  if (sdkPlayer.connected && sdkPlayer.deviceId) {
    return sdkPlayer.deviceId;
  }
  const id = await connectSdkPlayer(false);
  if (!id) {
    throw new Error('Could not connect Spotify Web Playback SDK.');
  }
  return id;
}

async function playTrackUris(uris, startIndex, seekToMs = 0) {
  lastManualTrackSwitchAt = Date.now();
  state.queueOutOfSync = false;
  state.queueDirtyFromUri = null;
  if (Array.isArray(uris) && uris.length > 0) {
    state.playingQueueUris = [...uris];
  }
  if (!state.isAdvancingPlayNext && state.playNextQueue.length > 0) {
    const startedUri = uris[startIndex] || uris[0] || null;
    state.playNextAnchorUri = startedUri;
    state.playNextResumeUri = startedUri;
  }

  if (state.isDemoMode && demoSynth) {
    await demoSynth.playQueue(uris, startIndex, seekToMs);
    demoSynth.setRepeatMode(state.repeatMode);
    return;
  }

  // If user is currently playing on a remote Spotify Connect device (e.g. phone),
  // seamlessly play the chosen track/playlist on that device instead of hijacking audio to laptop!
  let targetRemoteId = isControllingRemote() ? state.playback.remote_device_id : null;
  if (!targetRemoteId && (!sdkPlayer.isActiveDevice || !state.playback.is_playing)) {
    const remote = await syncRemotePlaybackState(true, { forceCheck: true });
    if (remote?.device_id && remote.device_id !== sdkPlayer.deviceId) {
      targetRemoteId = remote.device_id;
    }
  }

  if (targetRemoteId) {
    await invoke('start_playback', {
      deviceId: targetRemoteId,
      trackUris: uris,
      startIndex,
      seekToMs,
    });
    if (state.repeatMode === 'once' || state.repeatMode === 'track') {
      window.setTimeout(() => {
        if (state.repeatMode === 'once' || state.repeatMode === 'track') {
          syncRepeatModeToSpotify('track');
        }
      }, 380);
    }
    window.setTimeout(() => syncRemotePlaybackState(true, { forceCheck: true }), 600);
    return;
  }

  await sdkPlayer.activateElement();
  const deviceId = await ensureDeviceId();
  await invoke('start_playback', {
    deviceId,
    trackUris: uris,
    startIndex,
    seekToMs,
  });
  // Spotify resets repeat_mode to off whenever starting a uris: [...] queue — re-apply Repeat Song
  if (state.repeatMode === 'once' || state.repeatMode === 'track') {
    window.setTimeout(() => {
      if (state.repeatMode === 'once' || state.repeatMode === 'track') {
        syncRepeatModeToSpotify('track');
      }
    }, 380);
  }
}

async function smartTogglePlay() {
  if (state.playback.is_playing) {
    lastManualPauseAt = Date.now();
  }
  if (state.isDemoMode && demoSynth) {
    const toggled = await demoSynth.togglePlay();
    if (!toggled) {
      if (state.displayTracks.length > 0) {
        await playFromDisplayIndex(0);
      } else {
        const firstPl = state.playlists[0];
        if (firstPl) {
          const tracks = await invoke('get_playlist_tracks', { playlistId: firstPl.id, forceRefresh: false });
          if (tracks.length > 0) {
            tracks.forEach(indexTrack);
            setPlayingContext({ type: 'playlist', id: firstPl.id });
            await demoSynth.playQueue(tracks.map((t) => t.uri), 0, 0);
          }
        }
      }
    }
    return;
  }
  if (sdkPlayer.isActiveDevice) {
    await sdkPlayer.togglePlay();
    return;
  }

  // Check if another Spotify Connect device (like your phone) is active
  const remote = isControllingRemote()
    ? { device_id: state.playback.remote_device_id, is_playing: state.playback.is_playing }
    : await syncRemotePlaybackState(true);

  if (remote?.device_id) {
    const nextAction = remote.is_playing ? 'pause' : 'play';
    await invoke('remote_player_command', {
      action: nextAction,
      deviceId: remote.device_id,
    });
    applyPlaybackState({ is_playing: nextAction === 'play' });
    window.setTimeout(() => syncRemotePlaybackState(true), 500);
    return;
  }

  // No remote device active — automatically transfer & start playback on Eurydice
  if (state.displayTracks.length > 0) {
    await playFromDisplayIndex(0);
  } else if (sdkPlayer.connected && sdkPlayer.deviceId) {
    await sdkPlayer.activateElement();
    await invoke('transfer_playback', { deviceId: sdkPlayer.deviceId, play: true });
  } else {
    await connectSdkPlayer(true);
  }
}

async function smartNextTrack() {
  lastManualTrackSwitchAt = Date.now();
  if (state.playNextQueue.length > 0) {
    await playNextQueuedItem();
    return;
  }
  if (state.isDemoMode && state.manualQueue.length > 0) {
    const next = state.manualQueue.shift();
    if (next?.track) {
      await playQueuedTrack(next.track);
      return;
    }
  }
  if (state.queueOutOfSync) {
    await playAdjacentFromCurrentOrder(1);
    return;
  }
  if (state.isDemoMode && demoSynth) {
    await demoSynth.nextTrack();
    return;
  }
  if (sdkPlayer.isActiveDevice) {
    await sdkPlayer.nextTrack();
    return;
  }
  const remote = isControllingRemote()
    ? { device_id: state.playback.remote_device_id }
    : await syncRemotePlaybackState(true);
  if (remote?.device_id) {
    await invoke('remote_player_command', { action: 'next', deviceId: remote.device_id });
    window.setTimeout(() => syncRemotePlaybackState(true), 600);
    return;
  }
  if (state.displayTracks.length > 0) {
    await playAdjacentFromCurrentOrder(1);
  }
}

async function smartPrevTrack() {
  lastManualTrackSwitchAt = Date.now();
  if (state.queueOutOfSync && (state.playback.position_ms || 0) <= 3000) {
    await playAdjacentFromCurrentOrder(-1);
    return;
  }
  if (state.isDemoMode && demoSynth) {
    await demoSynth.previousTrack();
    return;
  }
  if (sdkPlayer.isActiveDevice) {
    await sdkPlayer.previousTrack();
    return;
  }
  const remote = isControllingRemote()
    ? { device_id: state.playback.remote_device_id }
    : await syncRemotePlaybackState(true);
  if (remote?.device_id) {
    await invoke('remote_player_command', { action: 'previous', deviceId: remote.device_id });
    window.setTimeout(() => syncRemotePlaybackState(true), 600);
    return;
  }
  if (state.displayTracks.length > 0) {
    await playAdjacentFromCurrentOrder(-1);
  }
}

async function smartSeek(pos) {
  lastManualSeekAt = Date.now();
  if (state.isDemoMode && demoSynth) {
    await demoSynth.seek(pos);
    return;
  }
  if (sdkPlayer.isActiveDevice) {
    await sdkPlayer.seek(pos);
    return;
  }
  if (isControllingRemote()) {
    await invoke('remote_player_command', {
      action: 'seek',
      value: Math.max(0, Math.floor(pos)),
      deviceId: state.playback.remote_device_id,
    });
    return;
  }
  if (!sdkPlayer.connected) return;
  await sdkPlayer.seek(pos);
}

async function smartPause() {
  lastManualPauseAt = Date.now();
  if (state.isDemoMode && demoSynth) {
    if (demoSynth.isPlaying) await demoSynth.togglePlay();
    return;
  }
  if (sdkPlayer.isActiveDevice) {
    await sdkPlayer.pause();
    return;
  }
  if (isControllingRemote() && state.playback.remote_device_id) {
    await invoke('remote_player_command', {
      action: 'pause',
      deviceId: state.playback.remote_device_id,
    });
    window.setTimeout(() => syncRemotePlaybackState(true), 450);
    return;
  }
  if (sdkPlayer.connected) {
    await sdkPlayer.pause();
  }
}

async function smartSetVolume(percent) {
  if (state.isDemoMode && demoSynth) {
    await demoSynth.setVolume(percent);
    return;
  }
  if (isControllingRemote()) {
    await invoke('remote_player_command', {
      action: 'volume',
      value: Math.max(0, Math.min(100, Math.round(percent))),
      deviceId: state.playback.remote_device_id,
    });
    return;
  }
  await sdkPlayer.setVolume(percent);
}

function setPlayingContext(ctx) {
  state.playingContext = ctx || null;
  if (ctx?.type === 'playlist' && ctx.id) {
    recordPlaylistPlayed(ctx.id);
  } else if (ctx?.type === 'album' && ctx.id) {
    recordAlbumPlayed(ctx.id, ctx.album || null);
  }
  if (els.playerNow) {
    els.playerNow.classList.toggle('has-context', Boolean(state.playingContext || state.activePlaylistId));
  }
}

async function openPlayingContext() {
  const ctx =
    state.playingContext ||
    (state.activePlaylistId ? { type: 'playlist', id: state.activePlaylistId } : null);
  if (!ctx || !ctx.id) return;

  if (ctx.type === 'playlist') {
    if (ctx.id === 'liked') {
      if (state.activeView !== 'playlist' || state.activePlaylistId !== 'liked') {
        await selectLikedSongs(false);
      }
    } else if (state.activeView !== 'playlist' || state.activePlaylistId !== ctx.id) {
      await selectPlaylist(ctx.id, false);
    }
    // Scroll the currently playing track into view smoothly if present
    const curUri = state.playback.current_track_uri;
    if (curUri && state.filteredTracks.length > 0) {
      const idx = state.filteredTracks.findIndex((x) => x.track.uri === curUri);
      if (idx >= 0) {
        const targetTop = Math.max(0, idx * getRowHeight() - (els.trackList.clientHeight || 400) / 3);
        els.trackList.scrollTop = targetTop;
        renderVirtualTrackWindow(true);
      }
    }
  } else if (ctx.type === 'album') {
    await openAlbumPage(ctx.id);
  } else if (ctx.type === 'artist') {
    await openArtistPage(ctx.id);
  }
}

async function playFromDisplayIndex(index) {
  if (!state.displayTracks.length) return;
  const { uris, startIndex, track } = buildPlaybackQueue(index);

  try {
    await playTrackUris(uris, startIndex, 0);
    if (state.activePlaylistId) {
      setPlayingContext({ type: 'playlist', id: state.activePlaylistId });
    }
    if (track) {
      applyPlaybackState({
        current_track_uri: track.uri,
        duration_ms: track.duration_ms,
        position_ms: 0,
        is_playing: true,
      });
    }
  } catch (err) {
    showToast(`Playback failed: ${err}`, 'error');
  }
}

async function handleTrackRowClick(track, displayIndex) {
  if (state.playback.current_track_uri && state.playback.current_track_uri === track.uri) {
    try {
      await smartTogglePlay();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
    return;
  }
  await playFromDisplayIndex(displayIndex);
}

async function handlePlaylistPlayButton() {
  if (!state.displayTracks.length) return;
  if (isViewingActivePlaylist()) {
    try {
      await smartTogglePlay();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
    return;
  }
  await playFromDisplayIndex(state.playbackShuffle ? null : 0);
}

async function handleTogglePlaybackShuffle() {
  state.playbackShuffle = !state.playbackShuffle;
  localStorage.setItem('eurydice_playback_shuffle', String(state.playbackShuffle));
  renderPlaybackShuffleButton();
  showToast(
    state.playbackShuffle
      ? 'Playback shuffle ON (playlist order kept)'
      : 'Playback shuffle OFF'
  );
  markQueueDirtyIfPlayingHere();
}

/**
 * Local Fisher-Yates shuffle (visual playlist order):
 * - Zero API calls, <1 ms in memory, zero audio interruption
 * - Full unbiased shuffle across all tracks (no pinning to #1)
 * - Preserves every Date Added timestamp
 */
function handleLocalShuffle() {
  if (state.displayTracks.length <= 1) {
    showToast('Need at least 2 tracks to randomise');
    return;
  }

  state.displayTracks = fisherYatesShuffle(state.originalTracks);
  state.isShuffled = true;
  renderShuffleControls();
  renderSortMenu();
  renderTrackList();

  showToast(`Randomised ${state.displayTracks.length} tracks locally`);
  markQueueDirtyIfPlayingHere();
}

function handleRestoreOriginalOrder() {
  if (!state.isShuffled) return;
  state.sortBy = 'custom';
  state.sortDir = 'asc';
  state.displayTracks = state.originalTracks.slice();
  state.isShuffled = false;
  renderShuffleControls();
  renderSortMenu();
  renderTrackList();
  showToast('Restored original playlist order');
  markQueueDirtyIfPlayingHere();
}

function updateViewVisibility() {
  const v = state.activeView;
  const viewChanged = v !== lastRenderedView;
  lastRenderedView = v;

  els.homeView.classList.toggle('hidden', v !== 'home');
  if (els.moodsView) els.moodsView.classList.toggle('hidden', v !== 'moods');
  if (els.lyricsView) els.lyricsView.classList.toggle('hidden', v !== 'lyrics');
  els.playlistView.classList.toggle('hidden', v !== 'playlist');
  els.searchView.classList.toggle('hidden', v !== 'search');
  els.artistView.classList.toggle('hidden', v !== 'artist');
  if (els.discographyView) els.discographyView.classList.toggle('hidden', v !== 'discography');
  els.albumView.classList.toggle('hidden', v !== 'album');

  if (viewChanged && isGpuVisualMode()) {
    const viewMap = {
      home: els.homeView,
      moods: els.moodsView,
      lyrics: els.lyricsView,
      playlist: els.playlistView,
      search: els.searchView,
      artist: els.artistView,
      discography: els.discographyView,
      album: els.albumView,
    };
    const activeEl = viewMap[v];
    if (activeEl) {
      activeEl.classList.remove('view-entering');
      void activeEl.offsetWidth;
      activeEl.classList.add('view-entering');
    }
  }
  els.navHome.classList.toggle('active', v === 'home' || v === 'moods');
  els.navSidebarHome?.classList.toggle('active', v === 'home' || v === 'moods');
  els.navSearch.classList.toggle('active', v === 'search');
  els.navLiked.classList.toggle('active', v === 'playlist' && state.activePlaylistId === 'liked');
  if (els.btnLyrics) {
    els.btnLyrics.classList.toggle('active', v === 'lyrics');
    els.btnLyrics.setAttribute('aria-pressed', String(v === 'lyrics'));
  }

  // Release DOM nodes & decoded cover bitmaps in hidden views to keep WebView2 RAM lean
  if (v !== 'home' && els.homeContent.childElementCount > 0) {
    els.homeContent.innerHTML = '';
  }
  if (v !== 'moods' && els.moodsContent && els.moodsContent.childElementCount > 0) {
    els.moodsContent.innerHTML = '';
  }
  if (v !== 'home' && v !== 'moods') {
    disconnectCardArtObserver();
  }
  if (v !== 'playlist' && els.trackList.childElementCount > 0) {
    resetFastScrollMorph();
    clearTrackRowPool();
    els.trackList.innerHTML = '';
    state.virtualRangeKey = '';
  }
  if (v !== 'playlist' && els.playlistView) {
    clearPageAmbient(els.playlistView, els.playlistHero);
  }
  if (v !== 'playlist' || state.activePlaylistId !== 'liked') {
    // Free full Liked Songs track objects whenever not viewing Liked Songs (keep only lightweight URI Set)
    state.serverLikedTracks = [];
  }
  if (v !== 'artist' && els.artistContent.childElementCount > 0) {
    els.artistContent.innerHTML = '';
  }
  if (v !== 'artist' && els.artistView) {
    clearPageAmbient(els.artistView);
  }
  if (v !== 'discography') {
    disconnectDiscogObserver();
    if (els.discographyContent && els.discographyContent.childElementCount > 0) {
      els.discographyContent.innerHTML = '';
    }
    if (els.discographyView) clearPageAmbient(els.discographyView);
  }
  if (v !== 'album' && els.albumContent.childElementCount > 0) {
    els.albumContent.innerHTML = '';
  }
  if (v !== 'album' && els.albumView) {
    clearPageAmbient(els.albumView);
  }
  if (v !== 'lyrics') {
    stopLyricsSyncTimer();
    lyricsController?.clear();
    lyricsLoadedUri = null;
    clearPageAmbient(els.lyricsView);
  }
  if (v !== 'playlist' && v !== 'album' && v !== 'artist' && v !== 'lyrics') {
    ambientBannerSeq++;
    setShellVoidAmbient();
  }
  if (v !== 'search' && els.searchResultsArea.childElementCount > 0) {
    els.searchResultsArea.innerHTML = '';
  }
}

function appendArtistLinks(container, artists = [], artistIds = []) {
  const wrapper = document.createElement('span');
  wrapper.className = 'artist-links';
  artists.forEach((name, idx) => {
    if (idx > 0) {
      wrapper.appendChild(document.createTextNode(', '));
    }
    const id = artistIds?.[idx];
    if (id) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'meta-link';
      btn.textContent = name;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openArtistPage(id);
      });
      wrapper.appendChild(btn);
    } else {
      wrapper.appendChild(document.createTextNode(name));
    }
  });
  container.appendChild(wrapper);
}

function captureNavSnapshot() {
  return {
    view: state.activeView || 'home',
    playlistId: state.activeView === 'playlist' ? state.activePlaylistId : null,
    artistId:
      state.activeView === 'artist' || state.activeView === 'discography'
        ? state.activeArtist?.artist?.id || null
        : null,
    discogTab: state.activeView === 'discography' ? artistDiscogTab : null,
    albumId: state.activeView === 'album' ? state.activeAlbum?.album?.id || null : null,
    searchQuery: state.activeView === 'search' ? state.searchQuery || '' : '',
    searchTab: state.activeView === 'search' ? state.searchTab || 'all' : 'all',
  };
}

function isSameNavSnapshot(a, b) {
  if (!a || !b) return false;
  return (
    a.view === b.view &&
    a.playlistId === b.playlistId &&
    a.artistId === b.artistId &&
    a.discogTab === b.discogTab &&
    a.albumId === b.albumId &&
    a.searchQuery === b.searchQuery &&
    a.searchTab === b.searchTab
  );
}

function pushNavSnapshot() {
  const snap = captureNavSnapshot();
  const top = state.navHistory[state.navHistory.length - 1];
  if (isSameNavSnapshot(top, snap)) return;
  state.navHistory.push(snap);
  if (state.navHistory.length > 30) state.navHistory.shift();
  state.navForward.length = 0;
}

function restoreNavSnapshot(snap) {
  if (!snap) {
    openHomePage(false);
    return;
  }
  if (snap.view === 'artist' && snap.artistId) {
    openArtistPage(snap.artistId, false);
  } else if (snap.view === 'discography' && snap.artistId) {
    if (state.activeArtist?.artist?.id === snap.artistId) {
      openDiscographyPage(state.activeArtist, snap.discogTab || artistDiscogTab, false);
    } else {
      openArtistPage(snap.artistId, false);
    }
  } else if (snap.view === 'album' && snap.albumId) {
    openAlbumPage(snap.albumId, false);
  } else if (snap.view === 'playlist') {
    if (snap.playlistId === 'liked') {
      selectLikedSongs(false, false);
    } else if (snap.playlistId) {
      selectPlaylist(snap.playlistId, false, false);
    } else {
      openHomePage(false);
    }
  } else if (snap.view === 'moods') {
    openMoodsPage(false);
  } else if (snap.view === 'home') {
    openHomePage(false);
  } else if (snap.view === 'search') {
    state.searchTab = snap.searchTab || 'all';
    state.activeView = 'search';
    updateViewVisibility();
    renderSidebarPlaylists();
    if (snap.searchQuery && snap.searchQuery !== state.searchQuery) {
      els.inputCatalogSearch.value = snap.searchQuery;
      runCatalogSearch(snap.searchQuery, 0);
    } else if (state.searchResults) {
      renderCatalogSearchResults(state.searchResults);
    }
  } else if (snap.view === 'lyrics') {
    openLyricsView(false);
  } else {
    openHomePage(false);
  }
}

function navigateBack() {
  if (state.navHistory.length === 0) {
    if (
      state.activeView === 'artist' ||
      state.activeView === 'album' ||
      state.activeView === 'lyrics'
    ) {
      openHomePage(false);
    }
    return;
  }
  const prev = state.navHistory.pop();
  const current = captureNavSnapshot();
  if (!isSameNavSnapshot(prev, current)) {
    state.navForward.push(current);
    if (state.navForward.length > 30) state.navForward.shift();
  }
  restoreNavSnapshot(prev);
}

function navigateForward() {
  if (state.navForward.length === 0) return;
  const next = state.navForward.pop();
  const current = captureNavSnapshot();
  if (!isSameNavSnapshot(next, current)) {
    state.navHistory.push(current);
    if (state.navHistory.length > 30) state.navHistory.shift();
  }
  restoreNavSnapshot(next);
}

async function openArtistPage(artistId, recordHistory = true) {
  if (!artistId) return;
  if (recordHistory) pushNavSnapshot();
  artistPopularExpanded = false;
  artistLikedExpanded = false;
  artistDiscogTab = 'all';
  artistDiscogExpanded = false;
  state.activeView = 'artist';
  updateViewVisibility();
  renderSidebarPlaylists();
  els.artistContent.innerHTML = '<p class="empty-hint">Loading artist...</p>';

  try {
    const detail = await invoke('get_artist_detail', { artistId });
    state.activeArtist = detail;
    for (const t of detail.top_tracks || []) indexTrack(t);
    for (const t of detail.liked_tracks || []) indexTrack(t);
    renderArtistPage(detail);
  } catch (err) {
    els.artistContent.innerHTML = `<p class="empty-hint">Could not load artist: ${escapeHtml(String(err))}</p>`;
    showToast(`Artist error: ${err}`, 'error');
  }
}

function getEffectiveLikedTracksForArtist(detail) {
  const { artist } = detail;
  const targetName = (artist?.name || '').trim().toLowerCase();
  const matchesArtist = (t) =>
    (Array.isArray(t.artist_ids) && t.artist_ids.includes(artist.id)) ||
    (targetName && Array.isArray(t.artists) && t.artists.some((a) => a.trim().toLowerCase() === targetName));

  const byUri = new Map();
  // Newly staged local likes first
  for (const t of Array.from(state.pendingLikes.values()).reverse()) {
    if (matchesArtist(t) && !state.pendingUnlikes.has(t.uri)) {
      byUri.set(t.uri, t);
    }
  }
  // Backend liked_tracks (from full liked_songs.json cache)
  for (const t of detail.liked_tracks || []) {
    if (!state.pendingUnlikes.has(t.uri) && !byUri.has(t.uri)) {
      byUri.set(t.uri, t);
    }
  }
  // Any additional liked tracks already in memory index
  for (const t of state.trackIndexByUri.values()) {
    if (matchesArtist(t) && isTrackLiked(t.uri) && !byUri.has(t.uri)) {
      byUri.set(t.uri, t);
    }
  }
  return Array.from(byUri.values());
}

function isRecentReleaseDate(dateStr) {
  if (!dateStr) return false;
  const parsed = Date.parse(dateStr.length === 4 ? `${dateStr}-01-01` : dateStr);
  if (Number.isNaN(parsed)) return false;
  const ageDays = (Date.now() - parsed) / 86_400_000;
  return ageDays >= -7 && ageDays <= 180;
}

function formatReleaseDatePretty(dateStr) {
  if (!dateStr) return '';
  if (dateStr.length >= 10) return formatAddedDate(dateStr);
  if (dateStr.length === 7) return formatAddedDate(`${dateStr}-01`).replace(/ 1, /, ' ');
  return dateStr;
}

function renderArtistPage(detail, { preserveScroll = false } = {}) {
  const { artist, albums = [], top_tracks: topTracks = [] } = detail;
  const prevScroll = preserveScroll ? els.artistContent.scrollTop : 0;
  els.artistContent.innerHTML = '';
  if (!preserveScroll) {
    els.artistContent.scrollTop = 0;
  }
  const frag = document.createDocumentFragment();

  // Full-bleed ambient Artist Hero Banner
  const hero = document.createElement('div');
  hero.className = 'playlist-hero album-banner-hero artist-banner-hero';
  if (artist.image_url) {
    applyPageAmbientCover(artist.image_url, {
      targetView: els.artistView,
      heroEl: hero,
    });
  } else if (els.artistView) {
    ambientBannerSeq++;
    clearPageAmbient(els.artistView);
    setShellVoidAmbient();
  }

  const avatar = document.createElement('div');
  avatar.className = 'artist-avatar-lg hero-cover';
  if (artist.image_url) {
    const img = document.createElement('img');
    img.src = resolveCoverUrl(artist.image_url, 'hero');
    img.alt = artist.name;
    avatar.appendChild(img);
  } else {
    avatar.textContent = artist.name.slice(0, 1).toUpperCase();
  }

  const meta = document.createElement('div');
  meta.className = 'hero-meta';
  const followersText = artist.followers
    ? `${artist.followers.toLocaleString()} followers`
    : '';
  const genresText = artist.genres?.length ? artist.genres.slice(0, 3).join(' • ') : '';
  const subParts = [followersText, genresText, `${albums.length} ${albums.length === 1 ? 'release' : 'releases'}`].filter(Boolean);
  meta.innerHTML = `
    <div class="hero-label-row"><span class="hero-type">ARTIST</span></div>
    <h1 class="hero-title">${escapeHtml(artist.name)}</h1>
    <p class="hero-subtitle">${escapeHtml(subParts.join(' • '))}</p>
  `;
  hero.append(avatar, meta);

  // Dock Latest / New Release spotlight card on the right side of the hero so Popular tracks sit above the fold
  if (albums.length > 0) {
    const latest = albums[0];
    const isNew = isRecentReleaseDate(latest.release_date);
    const spotlight = document.createElement('button');
    spotlight.type = 'button';
    spotlight.className = `artist-latest-card${isNew ? ' is-new' : ''}`;
    spotlight.addEventListener('click', () => openAlbumPage(latest.id));

    const spArt = document.createElement('div');
    spArt.className = 'artist-latest-art';
    if (latest.image_url) {
      const img = document.createElement('img');
      img.src = resolveCoverUrl(latest.image_url, 'card');
      img.alt = latest.name;
      spArt.appendChild(img);
    } else {
      spArt.textContent = '♪';
    }

    const spInfo = document.createElement('div');
    spInfo.className = 'artist-latest-info';
    const typeText = (latest.album_type || 'release').replace(/^\w/, (c) => c.toUpperCase());
    const dateText = formatReleaseDatePretty(latest.release_date);
    const tracksText = latest.total_tracks
      ? formatTrackCount(latest.total_tracks)
      : '';
    spInfo.innerHTML = `
      <span class="artist-latest-badge${isNew ? ' is-new' : ''}">${isNew ? 'New Release' : 'Latest Release'}</span>
      <div class="artist-latest-title">${escapeHtml(latest.name)}</div>
      <div class="artist-latest-meta">${escapeHtml([dateText, typeText, tracksText].filter(Boolean).join(' • '))}</div>
    `;

    const spArrow = document.createElement('span');
    spArrow.className = 'artist-latest-arrow';
    spArrow.textContent = '→';

    spotlight.append(spArt, spInfo, spArrow);
    hero.appendChild(spotlight);
  }

  frag.appendChild(hero);

  const body = document.createElement('div');
  body.className = 'album-body artist-body';

  const likedTracks = getEffectiveLikedTracksForArtist(detail);

  // Action bar: Play Popular + Play Liked
  const actions = document.createElement('div');
  actions.className = 'album-hero-actions';
  const primaryTracks = topTracks.length > 0 ? topTracks : likedTracks;
  if (primaryTracks.length > 0) {
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn btn-primary';
    playBtn.textContent = topTracks.length > 0 ? '▶ Play Popular' : '▶ Play';
    playBtn.addEventListener('click', async () => {
      try {
        const uris = primaryTracks.map((t) => t.uri);
        await playTrackUris(uris, 0, 0);
        setPlayingContext({ type: 'artist', id: artist.id });
      } catch (err) {
        showToast(`Playback failed: ${err}`, 'error');
      }
    });
    actions.appendChild(playBtn);
  }
  if (likedTracks.length > 0 && topTracks.length > 0) {
    const playLikedBtn = document.createElement('button');
    playLikedBtn.type = 'button';
    playLikedBtn.className = 'btn btn-secondary';
    playLikedBtn.textContent = `♥ Play Liked (${likedTracks.length})`;
    playLikedBtn.addEventListener('click', async () => {
      try {
        const uris = likedTracks.map((t) => t.uri);
        await playTrackUris(uris, 0, 0);
        setPlayingContext({ type: 'artist', id: artist.id });
      } catch (err) {
        showToast(`Playback failed: ${err}`, 'error');
      }
    });
    actions.appendChild(playLikedBtn);
  }

  // Artist Radio button: opens immediately if already synced, or loads from Spotify via Spicetify bridge
  const radioMatchName = `${(artist.name || '').trim().toLowerCase()} radio`;
  const existingRadioPl = state.playlists.find((pl) => {
    const clean = cleanMixTitle(pl.name || '').trim().toLowerCase();
    return clean === radioMatchName;
  });
  if (existingRadioPl) {
    const openRadioBtn = document.createElement('button');
    openRadioBtn.type = 'button';
    openRadioBtn.className = 'btn btn-secondary';
    openRadioBtn.textContent = '✦ Open Artist Radio';
    openRadioBtn.dataset.tooltip = 'Open synced Artist Radio playlist';
    openRadioBtn.addEventListener('click', () => selectPlaylist(existingRadioPl.id, false));
    actions.appendChild(openRadioBtn);
  } else {
    const loadRadioBtn = document.createElement('button');
    loadRadioBtn.type = 'button';
    loadRadioBtn.className = 'btn btn-secondary';
    loadRadioBtn.textContent = '✦ Load Artist Radio';
    loadRadioBtn.dataset.tooltip = "Fetches Spotify's artist radio (may take a few seconds)";
    loadRadioBtn.disabled = state.isRefreshingMixes;
    loadRadioBtn.addEventListener('click', async () => {
      if (!IS_TAURI || state.isDemoMode) {
        showDesktopOnlyToast('Artist Radio sync');
        return;
      }
      if (state.isRefreshingMixes) return;
      state.isRefreshingMixes = true;
      loadRadioBtn.disabled = true;
      loadRadioBtn.innerHTML = '<span class="btn-inline-spinner" aria-hidden="true"></span><span>Loading Radio…</span>';
      showToast(`Loading ${artist.name} Radio from Spotify...`);
      try {
        const prevIds = new Set(state.playlists.map((p) => p.id));
        const res = await invoke('load_artist_radio', {
          artistId: artist.id,
          artistName: artist.name,
        });
        await loadLibrary(true);
        markNewMoodsAdded(prevIds);
        const foundRadio = state.playlists.find(
          (pl) => cleanMixTitle(pl.name || '').trim().toLowerCase() === radioMatchName
        );
        if (foundRadio) {
          showToast(`Loaded ${artist.name} Radio!`);
          await selectPlaylist(foundRadio.id, true);
        } else {
          showToast(
            res?.mirrored?.length
              ? `Loaded ${res.mirrored[0]}!`
              : `Loaded ${artist.name} Radio — check your Moods shelf`
          );
          if (state.activeView === 'artist' && state.activeArtist) {
            renderArtistPage(state.activeArtist, { preserveScroll: true });
          }
        }
      } catch (err) {
        showToast(`Artist Radio error: ${err}`, 'error');
        loadRadioBtn.disabled = false;
        loadRadioBtn.textContent = '✦ Load Artist Radio';
      } finally {
        state.isRefreshingMixes = false;
      }
    });
    actions.appendChild(loadRadioBtn);
  }

  if (actions.childElementCount > 0) {
    body.appendChild(actions);
  }

  // Popular Songs section
  if (topTracks.length > 0) {
    const popHeader = document.createElement('div');
    popHeader.className = 'artist-section-head';
    const popTitle = document.createElement('h2');
    popTitle.className = 'subview-section-title';
    popTitle.textContent = 'Popular';
    popHeader.appendChild(popTitle);
    body.appendChild(popHeader);

    const uris = topTracks.map((t) => t.uri);
    const visibleCount = artistPopularExpanded ? topTracks.length : Math.min(5, topTracks.length);
    const popList = document.createElement('div');
    popList.className = 'artist-track-group';
    topTracks.slice(0, visibleCount).forEach((track, idx) => {
      popList.appendChild(buildSimpleTrackRow(track, idx, uris));
    });
    body.appendChild(popList);

    if (topTracks.length > 5) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-ghost btn-xs artist-see-more-btn';
      toggleBtn.textContent = artistPopularExpanded ? 'Show less' : `See more (${topTracks.length})`;
      toggleBtn.addEventListener('click', () => {
        artistPopularExpanded = !artistPopularExpanded;
        renderArtistPage(detail, { preserveScroll: true });
      });
      body.appendChild(toggleBtn);
    }
  }

  // Liked Songs by this Artist section
  if (likedTracks.length > 0) {
    const likedHeader = document.createElement('div');
    likedHeader.className = 'artist-section-head';
    const likedTitle = document.createElement('h2');
    likedTitle.className = 'subview-section-title artist-liked-title';
    likedTitle.innerHTML = `<span class="artist-liked-heart">♥</span> Liked Songs <span class="artist-section-count">(${likedTracks.length})</span>`;
    likedHeader.appendChild(likedTitle);
    body.appendChild(likedHeader);

    const uris = likedTracks.map((t) => t.uri);
    const visibleCount = artistLikedExpanded ? likedTracks.length : Math.min(5, likedTracks.length);
    const likedList = document.createElement('div');
    likedList.className = 'artist-track-group';
    likedTracks.slice(0, visibleCount).forEach((track, idx) => {
      likedList.appendChild(buildSimpleTrackRow(track, idx, uris));
    });
    body.appendChild(likedList);

    if (likedTracks.length > 5) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-ghost btn-xs artist-see-more-btn';
      toggleBtn.textContent = artistLikedExpanded ? 'Show less' : `See all ${likedTracks.length} liked tracks`;
      toggleBtn.addEventListener('click', () => {
        artistLikedExpanded = !artistLikedExpanded;
        renderArtistPage(detail, { preserveScroll: true });
      });
      body.appendChild(toggleBtn);
    }
  }

  // Discography — clean horizontal scrollable shelf + "Show all" inline grid toggle below to the right,
  // while clicking "Discography ›" opens the dedicated Spotify-style Discography page with songs.
  const onlyAlbums = albums.filter((a) => (a.album_type || '').toLowerCase() === 'album');
  const onlySingles = albums.filter((a) => (a.album_type || '').toLowerCase() !== 'album');

  const discHead = document.createElement('div');
  discHead.className = 'artist-section-head artist-discog-head';

  const discTitleBtn = document.createElement('button');
  discTitleBtn.type = 'button';
  discTitleBtn.className = 'home-section-link';
  discTitleBtn.dataset.tooltip = 'Open full Discography with songs';
  discTitleBtn.innerHTML = `
    <span>Discography</span>
    <span class="section-link-count">${albums.length}</span>
    <svg class="section-link-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
  `;
  discTitleBtn.addEventListener('click', () => openDiscographyPage(detail, artistDiscogTab, true));
  discHead.appendChild(discTitleBtn);

  const discContainer = document.createElement('div');
  attachShelfWheelHandler(discContainer);
  const discFooter = document.createElement('div');
  discFooter.className = 'artist-discog-footer';
  const toggleDumpBtn = document.createElement('button');
  toggleDumpBtn.type = 'button';
  toggleDumpBtn.className = 'btn btn-ghost btn-xs';
  discFooter.appendChild(toggleDumpBtn);

  const renderDiscogSection = (tab) => {
    artistDiscogTab = tab;
    discContainer.innerHTML = '';
    const subset = tab === 'albums' ? onlyAlbums : tab === 'singles' ? onlySingles : albums;
    if (subset.length === 0) {
      discContainer.className = '';
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = 'No releases in this category.';
      discContainer.appendChild(p);
      discFooter.classList.add('hidden');
      return;
    }

    if (artistDiscogExpanded) {
      discContainer.className = 'card-grid artist-discog-grid';
      for (const alb of subset) {
        discContainer.appendChild(buildAlbumCard(alb));
      }
      toggleDumpBtn.textContent = 'Show less';
      discFooter.classList.toggle('hidden', subset.length <= 6);
    } else {
      discContainer.className = 'home-shelf artist-discog-shelf';
      discContainer.scrollLeft = 0;
      for (const alb of subset) {
        discContainer.appendChild(buildAlbumCard(alb));
      }
      toggleDumpBtn.textContent = `Show all (${subset.length})`;
      discFooter.classList.toggle('hidden', subset.length <= 5);
    }
  };

  toggleDumpBtn.addEventListener('click', () => {
    artistDiscogExpanded = !artistDiscogExpanded;
    renderDiscogSection(artistDiscogTab);
  });

  if (albums.length > 0 && onlyAlbums.length > 0 && onlySingles.length > 0) {
    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'artist-discog-tabs';
    const tabs = [
      { id: 'all', label: `All (${albums.length})` },
      { id: 'albums', label: `Albums (${onlyAlbums.length})` },
      { id: 'singles', label: `Singles & EPs (${onlySingles.length})` },
    ];
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `artist-discog-tab${artistDiscogTab === t.id ? ' active' : ''}`;
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        tabsWrap.querySelectorAll('.artist-discog-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderDiscogSection(t.id);
      });
      tabsWrap.appendChild(btn);
    }
    discHead.appendChild(tabsWrap);
  }

  body.appendChild(discHead);
  if (albums.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = 'No albums or singles found.';
    body.appendChild(p);
  } else {
    renderDiscogSection(artistDiscogTab);
    body.append(discContainer, discFooter);
  }

  frag.appendChild(body);
  els.artistContent.appendChild(frag);
  if (preserveScroll) {
    els.artistContent.scrollTop = prevScroll;
  }
  els.artistContent.classList.toggle('is-scrolled', els.artistContent.scrollTop > 6);
}

// ============================================================================
// Dedicated Spotify-Style Artist Discography Page (Songs List + Grid View)
// ============================================================================
let discogViewMode = 'list'; // 'list' (with songs) | 'grid'
let discogObserver = null;
let discogRenderSeq = 0;
const discogAlbumCache = new Map(); // albumId -> AlbumDetail
const DISCOG_CACHE_MAX = 60;
const discogFetchQueue = [];
let discogInFlight = 0;

function disconnectDiscogObserver() {
  discogRenderSeq += 1;
  discogFetchQueue.length = 0;
  if (discogObserver) {
    discogObserver.disconnect();
    discogObserver = null;
  }
}

function enqueueDiscogAlbumLoad(albumId, onLoaded, seq) {
  if (discogAlbumCache.has(albumId)) {
    onLoaded(discogAlbumCache.get(albumId));
    return;
  }
  discogFetchQueue.push({ albumId, onLoaded, seq });
  drainDiscogFetchQueue();
}

function drainDiscogFetchQueue() {
  while (discogInFlight < 2 && discogFetchQueue.length > 0) {
    const job = discogFetchQueue.shift();
    if (!job || job.seq !== discogRenderSeq) continue;
    if (discogAlbumCache.has(job.albumId)) {
      job.onLoaded(discogAlbumCache.get(job.albumId));
      continue;
    }
    discogInFlight += 1;
    invoke('get_album_detail', { albumId: job.albumId })
      .then((detail) => {
        if (detail?.tracks) {
          for (const t of detail.tracks) indexTrack(t);
        }
        while (discogAlbumCache.size >= DISCOG_CACHE_MAX) {
          const firstKey = discogAlbumCache.keys().next().value;
          if (!firstKey) break;
          discogAlbumCache.delete(firstKey);
        }
        discogAlbumCache.set(job.albumId, detail);
        if (job.seq === discogRenderSeq) {
          job.onLoaded(detail);
        }
      })
      .catch((err) => {
        if (job.seq === discogRenderSeq) {
          job.onLoaded(null, err);
        }
      })
      .finally(() => {
        discogInFlight = Math.max(0, discogInFlight - 1);
        drainDiscogFetchQueue();
      });
  }
}

function openDiscographyPage(detail, initialTab = 'all', recordHistory = true) {
  if (!detail?.artist) return;
  if (recordHistory) pushNavSnapshot();
  state.activeArtist = detail;
  artistDiscogTab = initialTab || 'all';
  state.activeView = 'discography';
  updateViewVisibility();
  renderSidebarPlaylists();
  renderDiscographyPage(detail);
}

function renderDiscographyPage(detail) {
  if (!els.discographyContent || !detail?.artist) return;
  disconnectDiscogObserver();
  const seq = discogRenderSeq;
  const { artist, albums = [] } = detail;
  const onlyAlbums = albums.filter((a) => (a.album_type || '').toLowerCase() === 'album');
  const onlySingles = albums.filter((a) => (a.album_type || '').toLowerCase() !== 'album');

  if (els.btnDiscogBack) {
    els.btnDiscogBack.textContent = `← ${artist.name}`;
  }
  if (els.discogTopbarTitle) {
    els.discogTopbarTitle.textContent = 'Discography';
  }
  if (artist.image_url) {
    applyPageAmbientCover(artist.image_url, {
      targetView: els.discographyView,
      heroEl: null,
    });
  } else if (els.discographyView) {
    clearPageAmbient(els.discographyView);
  }

  if (els.discogTopbarControls) {
    els.discogTopbarControls.innerHTML = '';
    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'artist-discog-tabs';
    const tabs = [
      { id: 'all', label: `All (${albums.length})` },
      ...(onlyAlbums.length > 0 ? [{ id: 'albums', label: `Albums (${onlyAlbums.length})` }] : []),
      ...(onlySingles.length > 0 ? [{ id: 'singles', label: `Singles & EPs (${onlySingles.length})` }] : []),
    ];
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `artist-discog-tab${artistDiscogTab === t.id ? ' active' : ''}`;
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        if (artistDiscogTab === t.id) return;
        artistDiscogTab = t.id;
        renderDiscographyPage(detail);
      });
      tabsWrap.appendChild(btn);
    }

    const modeSeg = document.createElement('div');
    modeSeg.className = 'discog-view-toggle';
    modeSeg.setAttribute('role', 'group');
    modeSeg.setAttribute('aria-label', 'Discography layout');

    const btnList = document.createElement('button');
    btnList.type = 'button';
    btnList.className = `discog-mode-btn${discogViewMode === 'list' ? ' active' : ''}`;
    btnList.textContent = 'Songs';
    btnList.addEventListener('click', () => {
      if (discogViewMode === 'list') return;
      discogViewMode = 'list';
      renderDiscographyPage(detail);
    });

    const btnGrid = document.createElement('button');
    btnGrid.type = 'button';
    btnGrid.className = `discog-mode-btn${discogViewMode === 'grid' ? ' active' : ''}`;
    btnGrid.textContent = 'Grid';
    btnGrid.addEventListener('click', () => {
      if (discogViewMode === 'grid') return;
      discogViewMode = 'grid';
      renderDiscographyPage(detail);
    });

    modeSeg.append(btnList, btnGrid);
    els.discogTopbarControls.append(tabsWrap, modeSeg);
  }

  els.discographyContent.innerHTML = '';
  els.discographyContent.scrollTop = 0;
  els.discographyContent.classList.remove('is-scrolled');

  const subset =
    artistDiscogTab === 'albums' ? onlyAlbums : artistDiscogTab === 'singles' ? onlySingles : albums;

  if (subset.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.style.padding = '28px';
    empty.textContent = 'No releases in this category.';
    els.discographyContent.appendChild(empty);
    return;
  }

  if (discogViewMode === 'grid') {
    const grid = document.createElement('div');
    grid.className = 'card-grid discog-full-grid';
    for (const alb of subset) {
      grid.appendChild(buildAlbumCard(alb));
    }
    els.discographyContent.appendChild(grid);
    return;
  }

  const listWrap = document.createElement('div');
  listWrap.className = 'discog-release-list';

  // Separate multi-track releases (Albums & EPs) from 1-track singles so Albums show first with
  // full tracklists and 1-track singles render in a sleek compact list without redundant headers.
  const isSingleTrackRelease = (a) =>
    (a.album_type || '').toLowerCase() !== 'album' && Number(a.total_tracks || 0) <= 1;

  const fullReleases =
    artistDiscogTab === 'all'
      ? [
          ...subset.filter((a) => (a.album_type || '').toLowerCase() === 'album'),
          ...subset.filter((a) => (a.album_type || '').toLowerCase() !== 'album' && !isSingleTrackRelease(a)),
        ]
      : subset.filter((a) => !isSingleTrackRelease(a));
  const oneTrackSingles = subset.filter(isSingleTrackRelease);

  const blockLoaders = new Map();
  if (typeof IntersectionObserver !== 'undefined') {
    discogObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const loader = blockLoaders.get(entry.target);
          if (loader) {
            blockLoaders.delete(entry.target);
            obs.unobserve(entry.target);
            loader();
          }
        }
      },
      { root: els.discographyContent, rootMargin: '320px 0px' }
    );
  }

  for (const alb of fullReleases) {
    const block = document.createElement('section');
    block.className = 'discog-release-block';

    const head = document.createElement('div');
    head.className = 'discog-release-head';

    const artBtn = document.createElement('button');
    artBtn.type = 'button';
    artBtn.className = 'discog-release-art';
    artBtn.title = `Open ${alb.name}`;
    if (alb.image_url) {
      const img = document.createElement('img');
      img.src = resolveCoverUrl(alb.image_url, 'card');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = alb.name;
      artBtn.appendChild(img);
    } else {
      artBtn.textContent = '💿';
    }
    artBtn.addEventListener('click', () => openAlbumPage(alb.id));

    const meta = document.createElement('div');
    meta.className = 'discog-release-meta';
    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'discog-release-title';
    titleBtn.textContent = alb.name;
    titleBtn.addEventListener('click', () => openAlbumPage(alb.id));

    const year = (alb.release_date || '').slice(0, 4);
    const typeLabel = alb.album_type
      ? alb.album_type.charAt(0).toUpperCase() + alb.album_type.slice(1)
      : 'Release';
    const sub = document.createElement('div');
    sub.className = 'discog-release-sub';
    sub.textContent = [
      typeLabel,
      year,
      alb.total_tracks ? formatTrackCount(alb.total_tracks) : '',
    ]
      .filter(Boolean)
      .join(' • ');
    meta.append(titleBtn, sub);

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn btn-primary btn-xs discog-play-btn';
    playBtn.textContent = '▶ Play';
    playBtn.addEventListener('click', async () => {
      try {
        let cached = discogAlbumCache.get(alb.id);
        if (!cached) {
          playBtn.disabled = true;
          cached = await invoke('get_album_detail', { albumId: alb.id });
          if (cached?.tracks) {
            for (const t of cached.tracks) indexTrack(t);
            discogAlbumCache.set(alb.id, cached);
          }
          playBtn.disabled = false;
        }
        const uris = (cached?.tracks || []).map((t) => t.uri);
        if (uris.length > 0) {
          await playTrackUris(uris, 0, 0);
          setPlayingContext({ type: 'album', id: alb.id });
        }
      } catch (err) {
        playBtn.disabled = false;
        showToast(`Playback failed: ${err}`, 'error');
      }
    });

    head.append(artBtn, meta, playBtn);

    const tracksWrap = document.createElement('div');
    tracksWrap.className = 'artist-track-group discog-release-tracks';
    const loadingHint = document.createElement('div');
    loadingHint.className = 'discog-tracks-loading';
    loadingHint.textContent = 'Loading tracks…';
    tracksWrap.appendChild(loadingHint);

    const loadReleaseTracks = () => {
      enqueueDiscogAlbumLoad(
        alb.id,
        (albDetail, err) => {
          tracksWrap.innerHTML = '';
          if (err || !albDetail?.tracks?.length) {
            const p = document.createElement('p');
            p.className = 'discog-tracks-loading';
            p.textContent = err ? 'Could not load tracks.' : 'No tracks listed.';
            tracksWrap.appendChild(p);
            return;
          }
          const uris = albDetail.tracks.map((t) => t.uri);
          albDetail.tracks.forEach((track, idx) => {
            tracksWrap.appendChild(buildSimpleTrackRow(track, idx, uris));
          });
        },
        seq
      );
    };

    block.append(head, tracksWrap);
    listWrap.appendChild(block);

    if (discogObserver) {
      blockLoaders.set(block, loadReleaseTracks);
      discogObserver.observe(block);
    } else {
      loadReleaseTracks();
    }
  }

  // Compact Singles list (eliminates giant redundant 1-track headers & avoids 40+ eager API fetches)
  if (oneTrackSingles.length > 0) {
    const singlesSection = document.createElement('section');
    singlesSection.className = 'discog-singles-section';

    if (fullReleases.length > 0) {
      const sHead = document.createElement('h3');
      sHead.className = 'discog-singles-heading';
      sHead.textContent = `Singles (${oneTrackSingles.length})`;
      singlesSection.appendChild(sHead);
    }

    const singlesList = document.createElement('div');
    singlesList.className = 'discog-singles-list';

    for (const alb of oneTrackSingles) {
      const row = document.createElement('div');
      row.className = 'discog-single-row';
      row.setAttribute('role', 'button');
      row.tabIndex = 0;

      const art = document.createElement('div');
      art.className = 'discog-single-art';
      if (alb.image_url) {
        const img = document.createElement('img');
        img.src = toSmallThumb(alb.image_url) || alb.image_url;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = alb.name;
        art.appendChild(img);
      } else {
        art.textContent = '♪';
      }

      const meta = document.createElement('div');
      meta.className = 'discog-single-meta';
      const title = document.createElement('div');
      title.className = 'discog-single-title';
      title.textContent = alb.name;
      const year = (alb.release_date || '').slice(0, 4);
      const sub = document.createElement('div');
      sub.className = 'discog-single-sub';
      sub.textContent = year ? `Single • ${year}` : 'Single';
      meta.append(title, sub);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-ghost btn-xs discog-single-open';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openAlbumPage(alb.id);
      });

      const playSingle = async () => {
        try {
          let cached = discogAlbumCache.get(alb.id);
          if (!cached) {
            row.classList.add('is-loading');
            cached = await invoke('get_album_detail', { albumId: alb.id });
            if (cached?.tracks) {
              for (const t of cached.tracks) indexTrack(t);
              discogAlbumCache.set(alb.id, cached);
            }
            row.classList.remove('is-loading');
          }
          const uris = (cached?.tracks || []).map((t) => t.uri);
          if (uris.length > 0) {
            await playTrackUris(uris, 0, 0);
            setPlayingContext({ type: 'album', id: alb.id });
          }
        } catch (err) {
          row.classList.remove('is-loading');
          showToast(`Playback failed: ${err}`, 'error');
        }
      };

      row.append(art, meta, openBtn);
      row.addEventListener('click', playSingle);
      singlesList.appendChild(row);
    }

    singlesSection.appendChild(singlesList);
    listWrap.appendChild(singlesSection);
  }

  els.discographyContent.appendChild(listWrap);
}

async function openAlbumPage(albumId, recordHistory = true) {
  if (!albumId) return;
  if (recordHistory) pushNavSnapshot();
  state.activeView = 'album';
  updateViewVisibility();
  renderSidebarPlaylists();
  els.albumContent.innerHTML = '<p class="empty-hint">Loading album...</p>';

  try {
    const detail = await invoke('get_album_detail', { albumId });
    state.activeAlbum = detail;
    for (const t of detail.tracks) {
      indexTrack(t);
    }
    renderAlbumPage(detail);
  } catch (err) {
    els.albumContent.innerHTML = `<p class="empty-hint">Could not load album: ${escapeHtml(String(err))}</p>`;
    showToast(`Album error: ${err}`, 'error');
  }
}

function renderAlbumPage(detail) {
  const { album, tracks } = detail;
  els.albumContent.innerHTML = '';
  els.albumContent.scrollTop = 0;
  const frag = document.createDocumentFragment();

  const hero = document.createElement('div');
  hero.className = 'playlist-hero album-banner-hero';
  if (album.image_url) {
    applyPageAmbientCover(album.image_url, {
      targetView: els.albumView,
      heroEl: hero,
    });
  } else if (els.albumView) {
    ambientBannerSeq++;
    clearPageAmbient(els.albumView);
    setShellVoidAmbient();
  }

  const cover = document.createElement('div');
  cover.className = 'hero-cover';
  if (album.image_url) {
    const img = document.createElement('img');
    img.src = resolveCoverUrl(album.image_url, 'hero');
    img.alt = album.name;
    cover.appendChild(img);
  } else {
    cover.textContent = '♪';
  }

  const meta = document.createElement('div');
  meta.className = 'hero-meta';
  const typeLabel = document.createElement('div');
  typeLabel.className = 'hero-label-row';
  typeLabel.innerHTML = `<span class="hero-type">${escapeHtml((album.album_type || 'album').toUpperCase())}</span>`;

  const title = document.createElement('h1');
  title.className = 'hero-title';
  title.textContent = album.name;

  const sub = document.createElement('p');
  sub.className = 'hero-subtitle';
  appendArtistLinks(sub, album.artists, album.artist_ids);
  const year = album.release_date ? album.release_date.slice(0, 4) : '';
  const suffix = [year, formatTrackCount(tracks.length), formatTotalDuration(tracks)].filter(Boolean).join(' • ');
  if (suffix) sub.appendChild(document.createTextNode(` • ${suffix}`));

  meta.append(typeLabel, title, sub);
  hero.append(cover, meta);
  frag.appendChild(hero);

  const body = document.createElement('div');
  body.className = 'album-body';

  const actions = document.createElement('div');
  actions.className = 'album-hero-actions';
  const uris = tracks.map((t) => t.uri);
  const isAlbumActive =
    state.playback.current_track_uri && tracks.some((t) => t.uri === state.playback.current_track_uri);
  const playingHere = isAlbumActive && state.playback.is_playing;

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'btn btn-primary album-hero-play-btn';
  playBtn.textContent = playingHere ? '❚❚ Pause' : '▶ Play Album';
  playBtn.addEventListener('click', async () => {
    try {
      const activeNow =
        state.playback.current_track_uri &&
        tracks.some((t) => t.uri === state.playback.current_track_uri);
      if (activeNow) {
        await smartTogglePlay();
      } else if (uris.length > 0) {
        await playTrackUris(uris, 0, 0);
        setPlayingContext({ type: 'album', id: album.id });
      }
    } catch (err) {
      showToast(`Playback failed: ${err}`, 'error');
    }
  });
  actions.appendChild(playBtn);
  body.appendChild(actions);

  tracks.forEach((track, idx) => {
    body.appendChild(buildSimpleTrackRow(track, idx, uris));
  });

  frag.appendChild(body);
  els.albumContent.appendChild(frag);
}

function buildSimpleTrackRow(track, idx, uris, displayNum = idx + 1) {
  indexTrack(track);
  const isPlaying = state.playback.current_track_uri === track.uri;
  const useIcon = displayNum === null;
  const row = document.createElement('div');
  row.className = `track-row${isPlaying ? ' is-playing' : ''}`;
  row.dataset.uri = track.uri;
  row.dataset.displayNum = useIcon ? 'icon' : String(displayNum);

  const num = document.createElement('span');
  num.className = `col-num${useIcon ? ' search-track-icon' : ''}`;
  if (isPlaying && state.playback.is_playing) {
    num.textContent = '▶';
  } else if (useIcon) {
    num.innerHTML = SEARCH_NOTE_SVG;
  } else {
    num.textContent = String(displayNum);
  }

  const titleCell = document.createElement('div');
  titleCell.className = 'track-title-cell';
  const rowThumb = toSmallThumb(track.album_thumb_url || track.album_art_url);
  if (rowThumb) {
    const img = document.createElement('img');
    img.className = 'track-art';
    img.src = rowThumb;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    titleCell.appendChild(img);
  }
  const textWrap = document.createElement('div');
  textWrap.className = 'track-text';
  const nameEl = document.createElement('div');
  nameEl.className = 'track-name';
  nameEl.textContent = track.name;
  const artistEl = document.createElement('div');
  artistEl.className = 'track-artist';
  appendArtistLinks(artistEl, track.artists, track.artist_ids);
  textWrap.append(nameEl, artistEl);
  titleCell.appendChild(textWrap);

  const albumEl = document.createElement('span');
  albumEl.className = 'track-album';
  if (track.album_id && track.album_name) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'meta-link';
    btn.textContent = track.album_name;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAlbumPage(track.album_id);
    });
    albumEl.appendChild(btn);
  } else {
    albumEl.textContent = track.album_name || '';
  }

  const dateEl = document.createElement('span');
  dateEl.className = 'track-date';
  dateEl.textContent = track.release_date ? track.release_date.slice(0, 4) : '—';

  const likeEl = createTrackLikeButton(track);

  const durEl = document.createElement('span');
  durEl.className = 'col-dur track-dur';
  durEl.textContent = formatDuration(track.duration_ms);

  row.append(num, titleCell, albumEl, dateEl, likeEl, durEl);
  row.addEventListener('click', async () => {
    try {
      if (state.playback.current_track_uri === track.uri) {
        await smartTogglePlay();
      } else {
        await playTrackUris(uris, idx, 0);
        if (state.activeView === 'album' && state.activeAlbum?.album?.id) {
          setPlayingContext({ type: 'album', id: state.activeAlbum.album.id });
        } else if (state.activeView === 'discography' && track.album_id) {
          setPlayingContext({ type: 'album', id: track.album_id });
        } else if (state.activeView === 'artist' && state.activeArtist?.artist?.id) {
          setPlayingContext({ type: 'artist', id: state.activeArtist.artist.id });
        }
      }
    } catch (err) {
      showToast(`Playback failed: ${err}`, 'error');
    }
  });
  return row;
}

function buildAlbumCard(alb, { showArtist = false } = {}) {
  const card = document.createElement('div');
  card.className = 'media-card mix-card album-card';
  card.dataset.albumId = alb.id;
  card.dataset.displayName = alb.name || 'Album';
  card.role = 'button';
  card.tabIndex = 0;

  const artWrap = document.createElement('div');
  artWrap.className = 'mix-card-art-wrap';

  const art = document.createElement('div');
  art.className = 'media-card-art';
  if (alb.image_url) {
    const img = document.createElement('img');
    img.src = resolveCoverUrl(alb.image_url, 'card');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = alb.name || '';
    art.appendChild(img);
  } else {
    art.textContent = '♪';
  }

  const isPlayingThisCard =
    state.playingContext?.type === 'album' &&
    state.playingContext.id === alb.id &&
    state.playback.is_playing;

  const quickPlay = document.createElement('button');
  quickPlay.type = 'button';
  quickPlay.className = 'mix-quick-play';
  quickPlay.dataset.playing = String(Boolean(isPlayingThisCard));
  quickPlay.setAttribute('aria-label', `${isPlayingThisCard ? 'Pause' : 'Play'} ${alb.name || 'album'}`);
  quickPlay.innerHTML = isPlayingThisCard ? ICON_QUICK_PAUSE_SVG : ICON_QUICK_PLAY_SVG;
  quickPlay.addEventListener('click', async (e) => {
    e.stopPropagation();
    await quickPlayAlbum(alb);
  });

  artWrap.append(art, quickPlay);

  const titleEl = document.createElement('div');
  titleEl.className = 'media-card-title';
  titleEl.textContent = alb.name || 'Album';
  titleEl.title = alb.name || 'Album';

  const year = alb.release_date ? alb.release_date.slice(0, 4) : '';
  const typeLabel = alb.album_type
    ? alb.album_type.replace(/^\w/, (c) => c.toUpperCase())
    : 'Album';
  const artistName =
    alb.artist_name ||
    (Array.isArray(alb.artists) ? alb.artists.filter(Boolean).join(', ') : '');
  const subParts = showArtist
    ? [artistName || year, typeLabel].filter(Boolean)
    : [year, typeLabel].filter(Boolean);

  const subEl = document.createElement('div');
  subEl.className = 'media-card-sub';
  subEl.textContent = subParts.join(' • ') || 'Album';

  card.append(artWrap, titleEl, subEl);
  const openCard = () => openAlbumPage(alb.id);
  card.addEventListener('click', openCard);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openCard();
    }
  });
  return card;
}

function buildArtistCard(artist) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'media-card';
  card.innerHTML = `
    <div class="media-card-art round">
      ${artist.image_url ? `<img src="${artist.image_url}" loading="lazy" alt="" />` : escapeHtml(artist.name.slice(0, 1).toUpperCase())}
    </div>
    <div class="media-card-title">${escapeHtml(artist.name)}</div>
    <div class="media-card-sub">Artist</div>
  `;
  card.addEventListener('click', () => openArtistPage(artist.id));
  return card;
}

function getMirroredPlaylistsSorted() {
  return state.playlists
    .filter(isAutogeneratedMixPlaylist)
    .sort((a, b) => mixSortRank(a) - mixSortRank(b) || a.name.localeCompare(b.name));
}

function renderMixesChecklist() {
  if (!els.mixesChecklistList) return;
  const mirrored = getMirroredPlaylistsSorted();
  els.mixesChecklistList.innerHTML = '';

  if (mirrored.length === 0) {
    els.mixesChecklistList.innerHTML =
      '<p class="empty-hint">No mirrored playlists yet — click <strong>Refresh Mixes</strong> below to sync Daylist, Discover Weekly &amp; Daily Mix 1–6.</p>';
    updateChecklistSyncButton();
    return;
  }

  const frag = document.createDocumentFragment();
  for (const pl of mirrored) {
    const clean = cleanMixTitle(pl.name);
    const staleInfo = predictMixStaleness(pl);
    const checked = state.selectedChecklistIds.has(pl.id);

    const row = document.createElement('label');
    row.className = `discovered-mix-row${checked ? ' selected' : ''}`;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => {
      if (cb.checked) state.selectedChecklistIds.add(pl.id);
      else state.selectedChecklistIds.delete(pl.id);
      row.classList.toggle('selected', cb.checked);
      updateChecklistSyncButton();
    });

    const art = document.createElement('div');
    art.className = 'discovered-mix-art';
    if (pl.image_url) {
      const img = document.createElement('img');
      img.src = pl.image_url;
      img.loading = 'lazy';
      img.alt = '';
      art.appendChild(img);
    } else {
      art.textContent = '✦';
    }

    const info = document.createElement('div');
    info.className = 'discovered-mix-info';

    const title = document.createElement('div');
    title.className = 'discovered-mix-name';
    title.textContent = clean;

    const badges = document.createElement('div');
    badges.className = 'discovered-mix-badges';

    const syncTag = document.createElement('span');
    if (staleInfo?.stale) {
      syncTag.className = 'mix-stale-badge';
      syncTag.textContent = pl.last_synced_at
        ? `Out of sync • ${formatRelativeAge(pl.last_synced_at)}`
        : 'Needs sync';
    } else {
      syncTag.className = 'mix-fresh-badge';
      syncTag.textContent = `Synced ${formatRelativeAge(pl.last_synced_at)}`;
    }
    badges.appendChild(syncTag);

    info.append(title, badges);
    row.append(cb, art, info);
    frag.appendChild(row);
  }

  els.mixesChecklistList.appendChild(frag);
  updateChecklistSyncButton();
}

function updateChecklistSyncButton() {
  if (!els.btnSyncChecklistSelected) return;
  const n = state.selectedChecklistIds.size;
  els.btnSyncChecklistSelected.textContent = n > 0 ? `Sync Selected (${n})` : 'Sync Selected';
  els.btnSyncChecklistSelected.disabled = n === 0 || state.isRefreshingMixes || els.btnRunMixesSync.disabled;
}

function selectChecklistPreset(preset) {
  const mirrored = getMirroredPlaylistsSorted();
  state.selectedChecklistIds.clear();
  for (const pl of mirrored) {
    if (preset === 'all') {
      state.selectedChecklistIds.add(pl.id);
    } else if (preset === 'core' && isCoreOrDailyMixPlaylist(pl)) {
      state.selectedChecklistIds.add(pl.id);
    } else if (preset === 'stale' && predictMixStaleness(pl)?.stale) {
      state.selectedChecklistIds.add(pl.id);
    }
  }
  renderMixesChecklist();
}

function showDesktopOnlyToast(feature = 'This feature') {
  if (state.isDemoMode) {
    showToast(`${feature} is not supported in Demo Mode — available in the Windows desktop app.`);
  } else {
    showToast(`${feature} is not supported in the web version — download the Windows app (.exe).`);
  }
}

async function openMixesModalAndCheck() {
  if (!IS_TAURI || state.isDemoMode) {
    showDesktopOnlyToast('Sync Checklist');
    return;
  }
  closeSettingsDrawer();
  closeAddMixModal();
  closeQueuePopover();
  closeDevicesPopover();
  closeSleepTimerPopover();
  closeTrackContextMenu();
  els.mixesModal?.classList.remove('hidden');
  clampFloatingDrawer(els.mixesModal);

  // Pre-select out-of-sync mixes (or Core & Daily if everything is fresh)
  const mirrored = getMirroredPlaylistsSorted();
  state.selectedChecklistIds.clear();
  for (const pl of mirrored) {
    if (predictMixStaleness(pl)?.stale) {
      state.selectedChecklistIds.add(pl.id);
    }
  }
  if (state.selectedChecklistIds.size === 0) {
    for (const pl of mirrored) {
      if (isCoreOrDailyMixPlaylist(pl)) state.selectedChecklistIds.add(pl.id);
    }
  }
  renderMixesChecklist();

  els.mixesStatusBox.innerHTML = '<div>Checking Spotify &amp; Spicetify installation...</div>';
  try {
    const status = await invoke('check_mixes_bridge_status');
    const ready = Boolean(status.spotify_exe_path && status.extension_installed);
    els.mixesStatusBox.classList.toggle('hidden', ready);
    els.btnInstallSpicetifyExt.classList.toggle('hidden', ready);
    const spicetifyInstallCmd =
      'iwr -useb https://raw.githubusercontent.com/spicetify/cli/main/install.ps1 | iex';
    const installHelperHtml = !status.spicetify_extensions_dir
      ? `
        <div class="spicetify-install-helper">
          <p><strong>Optional:</strong> Install Spicetify in PowerShell to sync Spotify's mixes, then click <strong>Install Extension</strong>:</p>
          <div class="copy-row">
            <code>${spicetifyInstallCmd}</code>
            <button id="btn-copy-spicetify-cmd" class="btn btn-ghost btn-sm" type="button">Copy</button>
            <button id="btn-open-spicetify-site" class="btn btn-ghost btn-sm" type="button">spicetify.app ↗</button>
          </div>
        </div>
      `
      : '';

    els.mixesStatusBox.innerHTML = `
      <div class="mixes-status-row">
        <span>Official Spotify.exe</span>
        <span class="${status.spotify_exe_path ? 'status-ok' : 'status-warn'}">
          ${status.spotify_exe_path ? 'Detected' : 'Not found'}
        </span>
      </div>
      <div class="mixes-status-row">
        <span>Spicetify Extensions Folder</span>
        <span class="${status.spicetify_extensions_dir ? 'status-ok' : 'status-warn'}">
          ${status.spicetify_extensions_dir ? 'Detected' : 'Not installed (optional)'}
        </span>
      </div>
      <div class="mixes-status-row">
        <span>eurydice-mirror.js</span>
        <span class="${status.extension_installed ? 'status-ok' : 'status-warn'}">
          ${status.extension_installed ? 'Installed' : 'Not installed yet'}
        </span>
      </div>
      ${installHelperHtml}
    `;

    document.getElementById('btn-copy-spicetify-cmd')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(spicetifyInstallCmd);
        showToast('Spicetify PowerShell install command copied');
      } catch {
        showToast('Select and copy the command manually', 'error');
      }
    });
    document.getElementById('btn-open-spicetify-site')?.addEventListener('click', async () => {
      try {
        await invoke('open_external_url', { url: 'https://spicetify.app/docs/getting-started' });
      } catch (err) {
        showToast(`${err}`, 'error');
      }
    });

    els.btnInstallSpicetifyExt.disabled = !status.spicetify_extensions_dir;
    els.btnRunMixesSync.disabled = !ready || state.isRefreshingMixes;
    updateChecklistSyncButton();
    return status;
  } catch (err) {
    els.mixesStatusBox.classList.remove('hidden');
    els.mixesStatusBox.innerHTML = `<div class="status-warn">${escapeHtml(String(err))}</div>`;
    return null;
  }
}

async function handleRefreshMixesClick() {
  if (!IS_TAURI || state.isDemoMode) {
    showDesktopOnlyToast('Refresh Mixes');
    return;
  }
  if (state.isRefreshingMixes) return;
  try {
    const status = await invoke('check_mixes_bridge_status');
    if (status.spotify_exe_path && status.extension_installed) {
      await executeRefreshMixes();
    } else {
      await openMixesModalAndCheck();
    }
  } catch {
    await openMixesModalAndCheck();
  }
}

async function executeRefreshMixes() {
  if (state.isRefreshingMixes) return;
  state.isRefreshingMixes = true;
  closeMixesDrawer();
  if (state.activeView === 'home') renderHomePage();
  showToast('Refreshing Daylist, Discover Weekly & Daily Mixes...');

  try {
    const res = await invoke('refresh_mixes');
    const secs = (res.duration_ms / 1000).toFixed(1);
    await invoke('clear_cache');
    await loadLibrary(true);
    if (state.activeView === 'playlist' && state.activePlaylistId && state.activePlaylistId !== 'liked') {
      await selectPlaylist(state.activePlaylistId, true);
    }
    if (res.mirrored.length > 0) {
      showToast(`Refreshed ${res.mirrored.length} mixes in ${secs}s`);
    } else if (res.errors?.length > 0) {
      showToast(`Mix mirror error: ${res.errors[0]}`, 'error');
    } else {
      showToast(`Sync finished in ${secs}s (no mixes found)`);
    }
  } catch (err) {
    showToast(`Refresh Mixes failed: ${err}`, 'error');
    await openMixesModalAndCheck();
  } finally {
    state.isRefreshingMixes = false;
    if (state.activeView === 'home') renderHomePage();
  }
}

async function executeChecklistSync() {
  if (state.isRefreshingMixes || state.selectedChecklistIds.size === 0) return;

  const selectedPlaylists = state.playlists.filter((p) => state.selectedChecklistIds.has(p.id));
  if (selectedPlaylists.length === 0) return;

  const targetUris = [];
  const targetMixes = [];
  for (const pl of selectedPlaylists) {
    if (pl.source_uri) targetUris.push(pl.source_uri);
    else targetMixes.push(cleanMixTitle(pl.name));
  }

  state.isRefreshingMixes = true;
  closeMixesDrawer();
  if (state.activeView === 'home') renderHomePage();
  showToast(`Syncing ${selectedPlaylists.length} selected ${selectedPlaylists.length === 1 ? 'playlist' : 'playlists'}...`);

  try {
    const res = await invoke('refresh_mixes', { targetUris, targetMixes });
    const secs = (res.duration_ms / 1000).toFixed(1);
    for (const pl of selectedPlaylists) state.dismissedStaleIds.delete(pl.id);
    await invoke('clear_cache');
    await loadLibrary(true);
    if (state.activeView === 'playlist' && state.activePlaylistId && state.activePlaylistId !== 'liked') {
      await selectPlaylist(state.activePlaylistId, true);
    }
    if (res.mirrored.length > 0) {
      showToast(`Synced ${res.mirrored.length} ${res.mirrored.length === 1 ? 'playlist' : 'playlists'} in ${secs}s`);
    } else if (res.errors?.length > 0) {
      showToast(`Sync error: ${res.errors[0]}`, 'error');
    }
  } catch (err) {
    showToast(`Checklist sync failed: ${err}`, 'error');
  } finally {
    state.isRefreshingMixes = false;
    if (state.activeView === 'home') renderHomePage();
  }
}

async function executeSingleMixSync(playlistId, meta) {
  if (state.isRefreshingMixes) {
    showToast('A mix sync is already running...');
    return;
  }

  try {
    const status = await invoke('check_mixes_bridge_status');
    if (!status.spotify_exe_path || !status.extension_installed) {
      await openMixesModalAndCheck();
      return;
    }
  } catch {
    await openMixesModalAndCheck();
    return;
  }

  const label = cleanMixTitle(meta?.name || 'Mix');
  state.isRefreshingMixes = true;
  els.btnRefreshTracks.disabled = true;
  els.btnRefreshTracks.classList.add('syncing');
  if (els.btnSyncDisclaimerNow) els.btnSyncDisclaimerNow.disabled = true;
  showToast(`Syncing ${label} from Spotify...`);

  try {
    const res = await invoke('refresh_mixes', {
      targetMix: meta.name,
      targetUri: meta.source_uri || null,
    });
    const secs = (res.duration_ms / 1000).toFixed(1);
    state.dismissedStaleIds.delete(playlistId);
    await loadLibrary(true);
    if (state.activeView === 'playlist' && state.activePlaylistId === playlistId) {
      await selectPlaylist(playlistId, true);
    }
    if (res.mirrored.length > 0) {
      showToast(`Synced ${label} in ${secs}s`);
    } else if (res.errors?.length > 0) {
      showToast(`Sync error: ${res.errors[0]}`, 'error');
    } else {
      showToast(`Sync finished in ${secs}s`);
    }
  } catch (err) {
    showToast(`Failed syncing ${label}: ${err}`, 'error');
  } finally {
    state.isRefreshingMixes = false;
    els.btnRefreshTracks.disabled = false;
    els.btnRefreshTracks.classList.remove('syncing');
    if (els.btnSyncDisclaimerNow) els.btnSyncDisclaimerNow.disabled = false;
  }
}

async function openAddMixModal() {
  if (!IS_TAURI || state.isDemoMode) {
    showDesktopOnlyToast('Adding Spotify mood mixes');
    return;
  }
  closeSettingsDrawer();
  closeMixesDrawer();
  closeQueuePopover();
  closeDevicesPopover();
  closeSleepTimerPopover();
  closeTrackContextMenu();
  try {
    const status = await invoke('check_mixes_bridge_status');
    if (!status.spotify_exe_path || !status.extension_installed) {
      await openMixesModalAndCheck();
      return;
    }
  } catch {
    await openMixesModalAndCheck();
    return;
  }
  els.inputCustomMixUrl.value = '';
  state.discoveredMixFilter = '';
  if (els.inputDiscoveredMixFilter) els.inputDiscoveredMixFilter.value = '';
  renderDiscoveredMixesList();
  els.addMixModal?.classList.remove('hidden');
  clampFloatingDrawer(els.addMixModal);
  els.inputSpotifyMixSearch?.focus();
}

function closeAddMixModal() {
  if (!els.addMixModal) return;
  const wasOpen = !els.addMixModal.classList.contains('hidden');
  els.addMixModal.classList.add('hidden');
  if (wasOpen && IS_TAURI && !state.isRefreshingMixes) {
    invoke('close_bridge_spotify').catch(() => {});
  }
}

function renderDiscoveredMixesList() {
  const list = state.discoveredMixes;
  const existingNames = new Set(state.playlists.map((p) => p.name.trim().toLowerCase()));

  els.discoveredMixesList.innerHTML = '';
  if (els.inputDiscoveredMixFilter) {
    els.inputDiscoveredMixFilter.classList.toggle('hidden', !list || list.length === 0);
  }
  if (!list || list.length === 0) {
    els.discoveredMixesList.innerHTML =
      '<p class="empty-hint">Click <strong>Scan Spotify</strong> to list your Mood mixes, Genre/Decade mixes, On Repeat, and saved Spotify playlists.</p>';
    updateSelectedDiscoveredCount();
    return;
  }

  const catRank = { mood: 0, mix: 1, spotify: 2, daily: 3, core: 4 };
  const query = (state.discoveredMixFilter || '').trim().toLowerCase();
  const sorted = list
    .filter((item) => {
      if (!query) return true;
      const haystack = `${item.name || ''} ${item.mirror_name || ''} ${item.category || ''}`.toLowerCase();
      return haystack.includes(query) || fuzzyScore(query, item.name || '') > 0;
    })
    .sort(
      (a, b) => (catRank[a.category] ?? 9) - (catRank[b.category] ?? 9) || a.name.localeCompare(b.name)
    );

  if (sorted.length === 0) {
    els.discoveredMixesList.innerHTML = `<p class="empty-hint">No discovered playlists match "${escapeHtml(state.discoveredMixFilter.trim())}".</p>`;
    updateSelectedDiscoveredCount();
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of sorted) {
    const alreadyAdded = existingNames.has(item.mirror_name.toLowerCase());
    const checked = state.selectedDiscoveredUris.has(item.uri);

    const row = document.createElement('label');
    row.className = `discovered-mix-row${checked ? ' selected' : ''}`;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => {
      if (cb.checked) state.selectedDiscoveredUris.add(item.uri);
      else state.selectedDiscoveredUris.delete(item.uri);
      row.classList.toggle('selected', cb.checked);
      updateSelectedDiscoveredCount();
    });

    const art = document.createElement('div');
    art.className = 'discovered-mix-art';
    if (item.image_url) {
      const img = document.createElement('img');
      img.src = resolveCoverUrl(item.image_url, 'card');
      img.loading = 'lazy';
      img.alt = '';
      art.appendChild(img);
    } else {
      art.textContent = '✦';
    }

    const info = document.createElement('div');
    info.className = 'discovered-mix-info';
    const title = document.createElement('div');
    title.className = 'discovered-mix-name';
    title.textContent = item.name;

    const badges = document.createElement('div');
    badges.className = 'discovered-mix-badges';

    if (alreadyAdded) {
      const addedTag = document.createElement('span');
      addedTag.className = 'mix-added-badge';
      addedTag.textContent = 'In Library';
      badges.appendChild(addedTag);
    }

    if (badges.childElementCount > 0) {
      info.append(title, badges);
    } else {
      info.append(title);
    }
    row.append(cb, art, info);
    frag.appendChild(row);
  }

  els.discoveredMixesList.appendChild(frag);
  updateSelectedDiscoveredCount();
}

function updateSelectedDiscoveredCount() {
  const n = state.selectedDiscoveredUris.size;
  els.addMixSelectedCount.textContent = n > 0 ? `${n} selected` : '';
  els.btnMirrorSelectedMixes.disabled = n === 0 || state.isRefreshingMixes;
}

async function handleScanSpotifyMixes() {
  if (state.isScanningMixes || state.isRefreshingMixes) return;
  state.isScanningMixes = true;
  els.btnScanSpotifyMixes.disabled = true;
  if (els.btnSearchSpotifyMixes) els.btnSearchSpotifyMixes.disabled = true;
  els.btnScanSpotifyMixes.textContent = 'Scanning...';
  els.discoveredMixesList.innerHTML = '<p class="empty-hint">Scanning Spotify...</p>';

  try {
    const found = await invoke('discover_spotify_mixes', { keepOpen: true });
    state.discoveredMixes = found || [];
    state.discoveredMixFilter = '';
    if (els.inputDiscoveredMixFilter) els.inputDiscoveredMixFilter.value = '';
    renderDiscoveredMixesList();
    if (state.discoveredMixes.length > 0) {
      showToast(`Found ${state.discoveredMixes.length} playlists`);
    } else {
      showToast('No playlists found — try searching a mood name above');
    }
  } catch (err) {
    els.discoveredMixesList.innerHTML = `<p class="empty-hint">Scan failed: ${escapeHtml(String(err))}</p>`;
    showToast(`Scan failed: ${err}`, 'error');
  } finally {
    state.isScanningMixes = false;
    els.btnScanSpotifyMixes.disabled = false;
    if (els.btnSearchSpotifyMixes) els.btnSearchSpotifyMixes.disabled = false;
    els.btnScanSpotifyMixes.textContent = 'Scan Hub';
  }
}

async function handleSearchSpotifyMixes(e) {
  e.preventDefault();
  if (state.isScanningMixes || state.isRefreshingMixes) return;
  const query = (els.inputSpotifyMixSearch?.value || '').trim();
  if (!query) {
    els.inputSpotifyMixSearch?.focus();
    return;
  }

  state.isScanningMixes = true;
  els.btnScanSpotifyMixes.disabled = true;
  if (els.btnSearchSpotifyMixes) {
    els.btnSearchSpotifyMixes.disabled = true;
    els.btnSearchSpotifyMixes.textContent = 'Searching...';
  }
  els.discoveredMixesList.innerHTML = `<p class="empty-hint">Searching Spotify for "${escapeHtml(query)}" playlists...</p>`;

  try {
    const found = await invoke('search_spotify_mixes', { query, keepOpen: true });
    state.discoveredMixes = found || [];
    state.discoveredMixFilter = '';
    if (els.inputDiscoveredMixFilter) els.inputDiscoveredMixFilter.value = '';
    renderDiscoveredMixesList();
    if (state.discoveredMixes.length > 0) {
      showToast(`Found ${state.discoveredMixes.length} playlists for "${query}"`);
    } else {
      showToast(`No playlists found for "${query}"`);
    }
  } catch (err) {
    els.discoveredMixesList.innerHTML = `<p class="empty-hint">Search failed: ${escapeHtml(String(err))}</p>`;
    showToast(`Search failed: ${err}`, 'error');
  } finally {
    state.isScanningMixes = false;
    els.btnScanSpotifyMixes.disabled = false;
    if (els.btnSearchSpotifyMixes) {
      els.btnSearchSpotifyMixes.disabled = false;
      els.btnSearchSpotifyMixes.textContent = 'Search';
    }
  }
}

async function handleMirrorCustomUrl(e) {
  e.preventDefault();
  if (state.isRefreshingMixes) return;
  const raw = els.inputCustomMixUrl.value.trim();
  if (!raw) return;

  const prevIds = new Set(state.playlists.map((p) => p.id));
  state.isRefreshingMixes = true;
  els.btnMirrorCustomUrl.disabled = true;
  els.btnMirrorCustomUrl.textContent = 'Adding...';
  showToast('Adding playlist...');

  try {
    const res = await invoke('refresh_mixes', { targetUri: raw });
    await loadLibrary(true);
    markNewMoodsAdded(prevIds);
    closeAddMixModal();
    if (res.mirrored.length > 0) {
      showToast(`Added ${res.mirrored[0]}`);
    } else if (res.errors?.length > 0) {
      showToast(`Could not add playlist: ${res.errors[0]}`, 'error');
    }
  } catch (err) {
    showToast(`${err}`, 'error');
  } finally {
    state.isRefreshingMixes = false;
    els.btnMirrorCustomUrl.disabled = false;
    els.btnMirrorCustomUrl.textContent = 'Add';
  }
}

async function handleMirrorSelectedMixes() {
  if (state.isRefreshingMixes || state.selectedDiscoveredUris.size === 0) return;
  const uris = Array.from(state.selectedDiscoveredUris);
  const prevIds = new Set(state.playlists.map((p) => p.id));

  state.isRefreshingMixes = true;
  els.btnMirrorSelectedMixes.disabled = true;
  els.btnMirrorSelectedMixes.textContent = 'Adding...';
  closeAddMixModal();
  showToast(`Adding ${uris.length} ${uris.length === 1 ? 'playlist' : 'playlists'}...`);

  try {
    const res = await invoke('refresh_mixes', { targetUris: uris });
    state.selectedDiscoveredUris.clear();
    await loadLibrary(true);
    markNewMoodsAdded(prevIds);
    if (res.mirrored.length > 0) {
      showToast(`Added ${res.mirrored.length} ${res.mirrored.length === 1 ? 'playlist' : 'playlists'}`);
    } else if (res.errors?.length > 0) {
      showToast(`Error: ${res.errors[0]}`, 'error');
    }
  } catch (err) {
    showToast(`Failed: ${err}`, 'error');
  } finally {
    state.isRefreshingMixes = false;
    els.btnMirrorSelectedMixes.textContent = 'Add Selected';
    updateSelectedDiscoveredCount();
  }
}

let catalogSearchDebounceTimer = null;
let catalogSearchSeq = 0;

function isMultiTrackAlbum(album) {
  if (!album) return false;
  const albumType = (album.album_type || '').toLowerCase();
  const count = Number(album.total_tracks || 0);
  // Spotify's Search API lumps 1-track singles under type=album; exclude 1-track singles
  // so Albums and mixed search results only surface real albums, compilations, and multi-track EPs.
  if (albumType === 'single' && count <= 1) return false;
  return true;
}

async function runCatalogSearch(query, offset = 0, { isPaging = false, isLive = false } = {}) {
  const q = query.trim();
  if (!q) return;
  const reqSeq = ++catalogSearchSeq;
  const tracksSection = isPaging ? document.getElementById('search-tracks-section') : null;
  const canUpdateInPlace = Boolean(isPaging && tracksSection && q === state.searchQuery && state.searchResults);

  state.searchQuery = q;
  state.searchOffset = offset;

  if (canUpdateInPlace) {
    // Keep Artists and current scroll position intact while fetching the next page
    tracksSection.querySelectorAll('.search-pager button').forEach((btn) => {
      btn.disabled = true;
    });
    tracksSection.classList.add('is-loading');
  } else if (isLive && els.searchResultsArea.querySelector('.search-tabs')) {
    const existingList = document.getElementById('search-tracks-section');
    if (existingList) existingList.classList.add('is-loading');
  } else {
    els.searchResultsArea.innerHTML = '<p class="empty-hint">Searching Spotify...</p>';
  }

  try {
    const res = await invoke('search_spotify', { query: q, offset });
    if (reqSeq !== catalogSearchSeq) return;
    for (const t of res.tracks) {
      indexTrack(t);
    }

    if (canUpdateInPlace) {
      // Preserve page-1 Artists when paging Songs/Albums/All; update Artists when paging the Artists tab
      state.searchResults = {
        ...state.searchResults,
        tracks: res.tracks,
        albums: res.albums,
        artists: state.searchTab === 'artists' ? res.artists : state.searchResults.artists,
        offset: res.offset,
      };
      renderSearchTracksSection(tracksSection, state.searchResults);
      tracksSection.classList.remove('is-loading');
    } else {
      state.searchResults = res;
      renderCatalogSearchResults(res);
      els.searchResultsArea.scrollTop = 0;
    }
  } catch (err) {
    if (reqSeq !== catalogSearchSeq) return;
    if (canUpdateInPlace) {
      tracksSection.classList.remove('is-loading');
      tracksSection.querySelectorAll('.search-pager button').forEach((btn) => {
        btn.disabled = false;
      });
    } else {
      const existingList = document.getElementById('search-tracks-section');
      if (existingList) existingList.classList.remove('is-loading');
      if (!isLive) {
        els.searchResultsArea.innerHTML = `<p class="empty-hint">Search failed: ${escapeHtml(String(err))}</p>`;
      }
    }
    showToast(`Search error: ${err}`, 'error');
  }
}

function normalizeSearchKey(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function interleaveSearchTracksAndAlbums(query, tracks, albums) {
  const safeTracks = Array.isArray(tracks) ? tracks : [];
  const safeAlbums = (Array.isArray(albums) ? albums : []).filter(isMultiTrackAlbum);
  const normQ = normalizeSearchKey(query);
  const qTokens = normQ ? normQ.split(' ') : [];

  const scoreItem = (name, artists, rankIdx, isAlbum, albumObj) => {
    const normName = normalizeSearchKey(name);
    const normArtists = (artists || []).map(normalizeSearchKey);
    let score = (10 - rankIdx) * 4.5;

    if (normQ) {
      if (normName === normQ) score += 46;
      else if (normName.startsWith(normQ)) score += 26;
      else if (normName.includes(normQ)) score += 14;
      else if (qTokens.length > 1) {
        const hay = `${normName} ${normArtists.join(' ')}`;
        const hits = qTokens.filter((tok) => hay.includes(tok)).length;
        score += (hits / qTokens.length) * 12;
      }

      if (normArtists.some((a) => a === normQ)) score += 7;
      else if (normArtists.some((a) => a.includes(normQ))) score += 3;
    }

    if (isAlbum && albumObj && (albumObj.album_type || '').toLowerCase() === 'album') {
      score += 3;
    }
    return score;
  };

  const trackEntries = safeTracks.map((track, idx) => ({
    kind: 'track',
    track,
    trackIdx: idx,
    score: scoreItem(track.name, track.artists, idx, false, null),
    tieOrder: idx * 2,
  }));

  // Keep up to 6 best-matching albums per page so albums feel natural alongside the 10 tracks
  const albumEntries = safeAlbums
    .map((album, idx) => ({
      kind: 'album',
      album,
      score: scoreItem(album.name, album.artists, idx, true, album),
      tieOrder: idx * 2 + 1,
    }))
    .sort((a, b) => b.score - a.score || a.tieOrder - b.tieOrder)
    .slice(0, 6);

  return [...trackEntries, ...albumEntries].sort(
    (a, b) => b.score - a.score || a.tieOrder - b.tieOrder
  );
}

function buildSearchAlbumRow(album) {
  const row = document.createElement('div');
  row.className = 'track-row search-album-row';
  row.setAttribute('role', 'button');
  row.tabIndex = 0;

  const num = document.createElement('span');
  num.className = 'col-num search-album-icon';
  num.title = 'Open album';
  num.innerHTML =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/></svg>';

  const titleCell = document.createElement('div');
  titleCell.className = 'track-title-cell';
  const rowThumb = toSmallThumb(album.image_url);
  if (rowThumb) {
    const artWrap = document.createElement('div');
    artWrap.className = 'search-album-art-wrap';
    const img = document.createElement('img');
    img.className = 'track-art search-album-art';
    img.src = rowThumb;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    artWrap.appendChild(img);
    titleCell.appendChild(artWrap);
  }
  const textWrap = document.createElement('div');
  textWrap.className = 'track-text';
  const nameEl = document.createElement('div');
  nameEl.className = 'track-name';
  nameEl.textContent = album.name;
  const artistEl = document.createElement('div');
  artistEl.className = 'track-artist';
  appendArtistLinks(artistEl, album.artists, album.artist_ids);
  textWrap.append(nameEl, artistEl);
  titleCell.appendChild(textWrap);

  const metaEl = document.createElement('span');
  metaEl.className = 'track-album search-album-meta';
  const rawType = (album.album_type || 'album').toLowerCase();
  const kindLabel =
    rawType === 'single' || rawType === 'ep'
      ? 'EP'
      : rawType === 'compilation'
        ? 'Compilation'
        : 'Album';
  const trackCountLabel =
    album.total_tracks > 0
      ? `${album.total_tracks} ${album.total_tracks === 1 ? 'track' : 'tracks'}`
      : '';
  metaEl.textContent = trackCountLabel ? `${kindLabel} • ${trackCountLabel}` : kindLabel;

  const dateEl = document.createElement('span');
  dateEl.className = 'track-date';
  dateEl.textContent = album.release_date ? album.release_date.slice(0, 4) : '—';

  const spacerEl = document.createElement('span');
  spacerEl.className = 'search-album-spacer';
  spacerEl.setAttribute('aria-hidden', 'true');

  const openEl = document.createElement('span');
  openEl.className = 'col-dur search-album-open';
  openEl.innerHTML =
    '<svg viewBox="8 5 9 14" width="8" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

  row.append(num, titleCell, metaEl, dateEl, spacerEl, openEl);
  row.addEventListener('click', () => openAlbumPage(album.id));
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openAlbumPage(album.id);
    }
  });
  return row;
}

function shouldPrioritizeArtists(query, res) {
  const artists = res?.artists || [];
  const tracks = res?.tracks || [];
  const albums = (res?.albums || []).filter(isMultiTrackAlbum);
  if (artists.length === 0) return false;
  if (tracks.length === 0 && albums.length === 0) return true;

  const normQ = normalizeSearchKey(query);
  if (!normQ) return true;
  const qTokens = normQ.split(' ').filter(Boolean);

  // Score top artists (up to 3) by name match + how many top tracks/albums they actually authored
  const topSampleMedia = [...tracks.slice(0, 5), ...albums.slice(0, 5)];
  let bestArtistBase = 0;
  let bestArtistTotal = 0;

  artists.slice(0, 3).forEach((artist, idx) => {
    const normName = normalizeSearchKey(artist.name);
    let base = 0;
    if (normName === normQ) base = 90;
    else if (normQ.length >= 3 && normName.startsWith(normQ)) base = 72;
    else if (qTokens.length > 1 && qTokens.every((tok) => normName.includes(tok))) base = 60;
    else if (normQ.length >= 3 && normName.includes(normQ)) base = 46;

    if (base === 0) return;

    let authored = 0;
    for (const m of topSampleMedia) {
      const idHit = m.artist_ids?.includes(artist.id);
      const nameHit = (m.artists || []).some((a) => normalizeSearchKey(a) === normName);
      if (idHit || nameHit) authored += 1;
    }
    const authoredRatio = topSampleMedia.length > 0 ? authored / topSampleMedia.length : 0;
    let total = base - idx * 10 + Math.round(authoredRatio * 30);
    if (Number(artist.followers || 0) >= 250_000 && base >= 72) total += 6;

    if (total > bestArtistTotal) {
      bestArtistTotal = total;
      bestArtistBase = base;
    }
  });

  // Score top tracks & albums (up to 3 each)
  let bestMediaScore = 0;
  const evalMedia = (name, mediaArtists) => {
    const normTitle = normalizeSearchKey(name);
    const normArtists = (mediaArtists || []).map(normalizeSearchKey).filter(Boolean);
    let s = 0;
    if (normTitle === normQ) s = 96;
    else if (normQ.length >= 3 && normTitle.startsWith(normQ)) s = 74;
    else if (normQ.length >= 3 && normTitle.includes(normQ)) s = 50;

    // Detect "artist + song/album" queries like "mf doom doomsday" -> user wants the song/album first
    if (qTokens.length >= 2 && normTitle.length >= 3) {
      const titleHit =
        normQ.includes(normTitle) ||
        normTitle.split(' ').some((w) => w.length >= 3 && qTokens.includes(w));
      const artistHit = normArtists.some(
        (a) =>
          a.length >= 2 &&
          (normQ.includes(a) || a.split(' ').some((w) => w.length >= 3 && qTokens.includes(w)))
      );
      if (titleHit && artistHit) {
        const hay = `${normTitle} ${normArtists.join(' ')}`;
        const covered = qTokens.filter((tok) => hay.includes(tok)).length / qTokens.length;
        if (covered >= 0.75) s = Math.max(s, 115);
      }
    }
    if (s > bestMediaScore) bestMediaScore = s;
  };

  tracks.slice(0, 3).forEach((t) => evalMedia(t.name, t.artists));
  albums.slice(0, 3).forEach((a) => evalMedia(a.name, a.artists));

  return bestArtistBase >= 46 && bestArtistTotal >= bestMediaScore;
}

function buildSearchTabsBar() {
  const bar = document.createElement('div');
  bar.className = 'search-tabs';
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', 'Search result categories');

  const tabs = [
    { id: 'all', label: 'All' },
    { id: 'tracks', label: 'Songs' },
    { id: 'albums', label: 'Albums' },
    { id: 'artists', label: 'Artists' },
  ];

  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.className = `search-tab${state.searchTab === t.id ? ' active' : ''}`;
    btn.setAttribute('aria-selected', state.searchTab === t.id ? 'true' : 'false');
    btn.textContent = t.label;
    btn.addEventListener('click', () => {
      if (state.searchTab === t.id) return;
      state.searchTab = t.id;
      if (state.searchOffset > 0 && state.searchQuery) {
        runCatalogSearch(state.searchQuery, 0);
      } else if (state.searchResults) {
        renderCatalogSearchResults(state.searchResults);
        els.searchResultsArea.scrollTop = 0;
      }
    });
    bar.appendChild(btn);
  }
  return bar;
}

function renderSearchTracksSection(container, res) {
  container.innerHTML = '';
  const frag = document.createDocumentFragment();
  const tab = state.searchTab || 'all';
  const pageNum = Math.floor((res.offset || 0) / 10) + 1;
  const pageSuffix = pageNum > 1 ? ` • Page ${pageNum}` : '';

  if (tab === 'artists') {
    const artists = res.artists || [];
    if (pageNum > 1) {
      const heading = document.createElement('h3');
      heading.className = 'search-section-title';
      heading.textContent = `Artists${pageSuffix}`;
      frag.appendChild(heading);
    }
    if (artists.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = res.offset > 0 ? 'No more artists on this page.' : 'No artists found.';
      frag.appendChild(p);
    } else {
      const grid = document.createElement('div');
      grid.className = 'card-grid';
      artists.forEach((a) => grid.appendChild(buildArtistCard(a)));
      frag.appendChild(grid);
    }
  } else if (tab === 'albums') {
    const albums = (res.albums || []).filter(isMultiTrackAlbum);
    if (pageNum > 1) {
      const heading = document.createElement('h3');
      heading.className = 'search-section-title';
      heading.textContent = `Albums${pageSuffix}`;
      frag.appendChild(heading);
    }
    if (albums.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = res.offset > 0 ? 'No more albums on this page.' : 'No albums found.';
      frag.appendChild(p);
    } else {
      albums.forEach((album) => frag.appendChild(buildSearchAlbumRow(album)));
    }
  } else if (tab === 'tracks') {
    const tracks = res.tracks || [];
    if (pageNum > 1) {
      const heading = document.createElement('h3');
      heading.className = 'search-section-title';
      heading.textContent = `Songs${pageSuffix}`;
      frag.appendChild(heading);
    }
    if (tracks.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = res.offset > 0 ? 'No more songs on this page.' : 'No songs found.';
      frag.appendChild(p);
    } else {
      const uris = tracks.map((t) => t.uri);
      tracks.forEach((track, idx) => {
        frag.appendChild(buildSimpleTrackRow(track, idx, uris, null));
      });
    }
  } else {
    const combined = interleaveSearchTracksAndAlbums(state.searchQuery, res.tracks, res.albums);
    const heading = document.createElement('h3');
    heading.className = 'search-section-title';
    heading.textContent = `Songs & Albums${pageSuffix}`;
    frag.appendChild(heading);

    if (combined.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = res.offset > 0 ? 'No more results on this page.' : 'No songs or albums found.';
      frag.appendChild(p);
    } else {
      const uris = (res.tracks || []).map((t) => t.uri);
      for (const item of combined) {
        if (item.kind === 'album') {
          frag.appendChild(buildSearchAlbumRow(item.album));
        } else {
          frag.appendChild(buildSimpleTrackRow(item.track, item.trackIdx, uris, null));
        }
      }
    }
  }

  const pager = document.createElement('div');
  pager.className = 'search-pager';
  if (res.offset > 0) {
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn btn-secondary btn-sm';
    prevBtn.textContent = 'Previous page';
    prevBtn.addEventListener('click', () =>
      runCatalogSearch(state.searchQuery, Math.max(0, res.offset - 10), { isPaging: true })
    );
    pager.appendChild(prevBtn);
  }
  const hasMore =
    tab === 'artists'
      ? (res.artists?.length || 0) === 10
      : tab === 'albums'
        ? (res.albums?.length || 0) === 10
        : tab === 'tracks'
          ? (res.tracks?.length || 0) === 10
          : (res.tracks?.length || 0) === 10 || (res.albums?.length || 0) === 10;
  if (hasMore) {
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.textContent = 'Next page';
    nextBtn.addEventListener('click', () =>
      runCatalogSearch(state.searchQuery, res.offset + 10, { isPaging: true })
    );
    pager.appendChild(nextBtn);
  }
  if (pager.children.length > 0) {
    frag.appendChild(pager);
  }

  container.appendChild(frag);
}

function renderCatalogSearchResults(res) {
  els.searchResultsArea.innerHTML = '';
  const frag = document.createDocumentFragment();
  frag.appendChild(buildSearchTabsBar());

  const tab = state.searchTab || 'all';
  if (tab !== 'all') {
    const section = document.createElement('div');
    section.id = 'search-tracks-section';
    section.className = 'search-tab-panel';
    renderSearchTracksSection(section, res);
    frag.appendChild(section);
    els.searchResultsArea.appendChild(frag);
    return;
  }

  const buildArtistsBlock = () => {
    if (!res.artists?.length) return null;
    const wrap = document.createElement('div');
    wrap.className = 'search-artists-block';
    const h = document.createElement('h3');
    h.className = 'search-section-title';
    h.textContent = 'Artists';
    wrap.appendChild(h);
    const grid = document.createElement('div');
    grid.className = 'card-grid';
    res.artists.slice(0, 6).forEach((a) => grid.appendChild(buildArtistCard(a)));
    wrap.appendChild(grid);
    return wrap;
  };

  const tracksSection = document.createElement('div');
  tracksSection.id = 'search-tracks-section';
  renderSearchTracksSection(tracksSection, res);

  const artistsBlock = buildArtistsBlock();
  const artistsFirst = shouldPrioritizeArtists(state.searchQuery, res);

  if (artistsFirst) {
    if (artistsBlock) frag.appendChild(artistsBlock);
    frag.appendChild(tracksSection);
  } else {
    frag.appendChild(tracksSection);
    if (artistsBlock) frag.appendChild(artistsBlock);
  }

  els.searchResultsArea.appendChild(frag);
}

function applyPlaybackState(pb) {
  if (!pb) return;
  const prevUri = state.playback.current_track_uri;
  const prevPlaying = state.playback.is_playing;
  const prevDurMs = state.playback.duration_ms || 0;
  const prevPosMs = getInterpolatedPlaybackPosMs();
  state.playback = { ...state.playback, ...pb };
  state.lastPlaybackSyncAt = Date.now();

  if (pb.current_track_meta?.uri) {
    indexTrack(pb.current_track_meta);
  }

  // Always keep Windows taskbar thumbnail Play/Pause icon & song title synced even while minimized
  if (prevPlaying !== state.playback.is_playing) {
    invoke('set_taskbar_playing', { isPlaying: state.playback.is_playing }).catch(() => {});
  }
  if (prevUri !== state.playback.current_track_uri || pb.current_track_meta) {
    const uri = state.playback.current_track_uri;
    const t = uri ? state.trackIndexByUri.get(uri) || state.playback.current_track_meta : null;
    const winTitle = t?.name
      ? `${t.name}${t.artists?.length ? ` — ${t.artists.join(', ')}` : ''}`
      : 'Eurydice';
    if (winTitle !== state.lastWindowTitle) {
      state.lastWindowTitle = winTitle;
      document.title = winTitle;
      invoke('set_window_title', { title: winTitle }).catch(() => {});
    }
  }

  // Sleep timer: pause cleanly at end of current track (works even while minimized/hibernated)
  if (
    state.sleepTimer.mode === 'end_of_track' &&
    pb.current_track_uri &&
    prevUri &&
    pb.current_track_uri !== prevUri
  ) {
    triggerSleepTimerPause();
    return;
  }

  // Repeat Song ('once' = replay 1 time then turn off; 'track' = loop forever).
  // Handles both Spotify's native seamless loop (consuming 'once' on wrap-to-0) and a
  // bulletproof local safeguard if Spotify resets repeat_mode on a uris: [...] queue or last track.
  if (
    (state.repeatMode === 'once' || state.repeatMode === 'track') &&
    !state.isDemoMode &&
    prevUri &&
    !state.isAdvancingPlayNext
  ) {
    const now = Date.now();
    const isManualChange = now - lastManualTrackSwitchAt < 2000;
    const isManualPause = now - lastManualPauseAt < 2000;
    const isManualSeek = now - lastManualSeekAt < 2000;
    const nearTrackEnd = prevDurMs > 4000 && prevPosMs >= prevDurMs - 6000;
    const newPosMs = Number(pb.position_ms ?? state.playback.position_ms ?? 0);

    // 1. Spotify natively looped the same song back to 0:00 — if in 'once' mode, consume the repeat!
    const nativeLooped = Boolean(
      state.repeatMode === 'once' &&
        (!pb.current_track_uri || pb.current_track_uri === prevUri) &&
        nearTrackEnd &&
        newPosMs < 4000 &&
        !isManualSeek &&
        !isManualChange &&
        state.playback.is_playing
    );
    if (nativeLooped) {
      consumeRepeatOnce();
    } else {
      // 2. Safeguard if Spotify auto-advanced or stopped at the end instead of repeating
      const autoAdvanced = Boolean(
        pb.current_track_uri && pb.current_track_uri !== prevUri && nearTrackEnd
      );
      const endedAtLastTrack = Boolean(
        prevPlaying &&
          pb.is_playing === false &&
          newPosMs <= 600 &&
          prevDurMs > 4000 &&
          prevPosMs >= prevDurMs - 4500 &&
          !isManualPause
      );
      if (!isManualChange && (autoAdvanced || endedAtLastTrack)) {
        if (state.repeatMode === 'once') {
          consumeRepeatOnce();
        }
        replaySingleTrackForRepeat(prevUri).catch(() => {});
        return;
      }
    }
  }

  // Sync manual queue list when a queued track starts playing
  if (pb.current_track_uri && prevUri && pb.current_track_uri !== prevUri) {
    if (state.manualQueue.length > 0) {
      const matchIdx = state.manualQueue.findIndex((item) => item.track?.uri === pb.current_track_uri);
      if (matchIdx >= 0) {
        state.manualQueue.splice(matchIdx, 1);
      }
    }
    if (
      !state.isAdvancingPlayNext &&
      state.playNextQueue.length > 0 &&
      state.playNextAnchorUri &&
      pb.current_track_uri !== state.playNextAnchorUri
    ) {
      playNextQueuedItem().catch(() => {});
      return;
    }
    if (state.playNextQueue.length === 0) {
      state.playNextAnchorUri = null;
      state.playNextResumeUri = null;
    }
  }

  // Keep lazy shuffle/sort queue advancing seamlessly even while hibernated in the background
  if (
    state.queueOutOfSync &&
    state.queueDirtyFromUri &&
    pb.current_track_uri &&
    pb.current_track_uri !== state.queueDirtyFromUri
  ) {
    playAdjacentFromCurrentOrder(1).catch(() => {});
    return;
  }

  // Sync Demo Mode auto-consume ('once' -> 'off') or external remote repeat toggles
  if (pb.repeat_mode) {
    if (state.isDemoMode) {
      const normalized = pb.repeat_mode === 'once' || pb.repeat_mode === 'track' ? pb.repeat_mode : 'off';
      if (normalized !== state.repeatMode) {
        state.repeatMode = normalized;
        localStorage.setItem('eurydice_repeat_mode', normalized);
      }
    } else if (
      isControllingRemote() &&
      Date.now() - lastRepeatToggleAt > 4000 &&
      Date.now() - lastManualTrackSwitchAt > 4000
    ) {
      const normalized = pb.repeat_mode === 'track' ? (state.repeatMode === 'once' ? 'once' : 'track') : 'off';
      if (normalized !== state.repeatMode) {
        state.repeatMode = normalized;
        localStorage.setItem('eurydice_repeat_mode', normalized);
      }
    }
  }

  // Skip all DOM mutations & cover decoding while window is minimized or unfocused in background
  if (isWindowBackgrounded() || state.isHibernated) {
    return;
  }

  // Fast path while in floating Mini Pill Mode — skip hidden main-window & player-bar DOM work
  if (state.isMiniMode) {
    if (prevPlaying !== state.playback.is_playing) {
      startProgressTicker();
    }
    renderMiniPillPlayState();
    renderMiniPillProgress();
    if (prevUri !== state.playback.current_track_uri || pb.current_track_meta) {
      renderNowPlayingMeta();
    }
    return;
  }

  if (prevPlaying !== state.playback.is_playing) {
    startProgressTicker();
  }

  els.iconPlay.classList.toggle('hidden', state.playback.is_playing);
  els.iconPause.classList.toggle('hidden', !state.playback.is_playing);
  renderMiniPillPlayState();
  if (els.playerBar) {
    els.playerBar.classList.toggle('is-playing', Boolean(state.playback.is_playing));
  }
  if (els.lyricsView) {
    els.lyricsView.classList.toggle('is-playing', Boolean(state.playback.is_playing));
  }
  if (pb.repeat_mode !== undefined) {
    renderRepeatButton();
  }
  if (pb.volume_percent !== undefined) {
    els.volumeSlider.value = String(state.playback.volume_percent);
    setRangeFill(els.volumeSlider, state.playback.volume_percent, 100);
    if (pb.volume_percent > 0) state.preMuteVolume = pb.volume_percent;
    updateMuteButtonUi();
  }

  renderConnectPill();

  renderProgress();
  renderNowPlayingMeta();
  renderHeroPlayButton();
  if (els.queuePopover && !els.queuePopover.classList.contains('hidden')) {
    renderQueuePopover();
  }

  if (Array.isArray(pb.next_tracks)) {
    state.playback.sdk_next_tracks = pb.next_tracks;
    for (const t of pb.next_tracks) {
      if (t?.uri && !state.trackIndexByUri.has(t.uri)) {
        state.trackIndexByUri.set(t.uri, t);
      }
    }
  }
  if (prevUri !== state.playback.current_track_uri && state.playback.current_track_uri) {
    const playedTrack =
      state.trackIndexByUri.get(state.playback.current_track_uri) || state.playback.current_track_meta;
    if (playedTrack?.uri) {
      recordPlayHistory(playedTrack);
    }
  }

  if (prevUri !== state.playback.current_track_uri || prevPlaying !== state.playback.is_playing) {
    if (state.activeView === 'home') {
      refreshRecentlyPlayedShelfInPlace();
      updateHomeCardPlayStates();
    } else if (state.activeView === 'moods') {
      updateHomeCardPlayStates();
    } else if (state.activeView === 'playlist') {
      renderVirtualTrackWindow(false);
    } else if (state.activeView === 'album' && state.activeAlbum) {
      updateSimpleTrackRowsPlayState(els.albumContent);
      const albumPlayBtn = els.albumContent?.querySelector('.album-hero-play-btn');
      if (albumPlayBtn) {
        const albumTracks = state.activeAlbum.tracks || [];
        const playingAlbum =
          Boolean(state.playback.is_playing) &&
          Boolean(state.playback.current_track_uri) &&
          albumTracks.some((t) => t.uri === state.playback.current_track_uri);
        albumPlayBtn.textContent = playingAlbum ? '❚❚ Pause' : '▶ Play Album';
      }
    } else if (state.activeView === 'artist' && state.activeArtist) {
      updateSimpleTrackRowsPlayState(els.artistContent);
      updateAlbumCardPlayStates(els.artistContent);
    } else if (state.activeView === 'discography' && els.discographyContent) {
      updateSimpleTrackRowsPlayState(els.discographyContent);
      updateAlbumCardPlayStates(els.discographyContent);
    } else if (state.activeView === 'search' && state.searchResults) {
      updateSimpleTrackRowsPlayState(document.getElementById('search-tracks-section'));
      updateAlbumCardPlayStates(els.searchResultsArea);
    } else if (state.activeView === 'lyrics') {
      if (prevUri !== state.playback.current_track_uri) {
        loadLyricsForCurrentTrack(false);
      } else {
        syncLyricsTicker();
      }
    }
  } else if (state.activeView === 'lyrics' && pb.position_ms !== undefined && lyricsController?.hasSyncedLines()) {
    lyricsController.updatePosition(getInterpolatedPlaybackPosMs());
  }
}

function setRangeFill(slider, val, max) {
  if (!slider) return;
  const pct = max > 0 ? Math.max(0, Math.min(100, (Number(val) / Number(max)) * 100)) : 0;
  slider.style.setProperty('--range-pct', `${pct.toFixed(2)}%`);
}

let lastRepeatToggleAt = 0;
let lastManualTrackSwitchAt = 0;
let lastManualPauseAt = 0;
let lastManualSeekAt = 0;
let lastRepeatReplayAt = 0;

function renderRepeatButton() {
  if (!els.btnRepeat) return;
  const mode = state.repeatMode || 'off';
  const active = mode === 'once' || mode === 'track';
  els.btnRepeat.classList.toggle('active', active);
  els.btnRepeat.setAttribute('aria-pressed', String(active));
  els.btnRepeat.dataset.tooltip =
    mode === 'once'
      ? 'Repeat song: Once (R)'
      : mode === 'track'
        ? 'Repeat song: Forever (R)'
        : 'Repeat: Off (R)';
  if (els.repeatOneBadge) {
    els.repeatOneBadge.classList.toggle('hidden', !active);
    els.repeatOneBadge.textContent = mode === 'track' ? '∞' : '1';
  }
}

function consumeRepeatOnce() {
  lastRepeatToggleAt = Date.now();
  state.repeatMode = 'off';
  localStorage.setItem('eurydice_repeat_mode', 'off');
  renderRepeatButton();
  syncRepeatModeToSpotify('off').catch(() => {});
}

async function syncRepeatModeToSpotify(mode) {
  if (state.isDemoMode && demoSynth) {
    demoSynth.setRepeatMode(mode);
    return true;
  }
  const action = mode === 'once' || mode === 'track' ? 'repeat_track' : 'repeat_off';
  const deviceId = isControllingRemote()
    ? state.playback.remote_device_id
    : sdkPlayer.deviceId || null;
  try {
    await invoke('remote_player_command', { action, deviceId });
    return true;
  } catch {
    if (deviceId) {
      try {
        await invoke('remote_player_command', { action, deviceId: null });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

async function replaySingleTrackForRepeat(uri) {
  const now = Date.now();
  if (!uri || now - lastRepeatReplayAt < 1800) return;
  lastRepeatReplayAt = now;
  const uris =
    Array.isArray(state.playingQueueUris) && state.playingQueueUris.includes(uri)
      ? state.playingQueueUris
      : [uri];
  const idx = Math.max(0, uris.indexOf(uri));
  await playTrackUris(uris, idx, 0);
}

async function handleToggleRepeatMode() {
  const order = ['off', 'once', 'track'];
  const next = order[(order.indexOf(state.repeatMode) + 1) % order.length];
  lastRepeatToggleAt = Date.now();
  state.repeatMode = next;
  localStorage.setItem('eurydice_repeat_mode', next);
  renderRepeatButton();

  await syncRepeatModeToSpotify(next);
  showToast(
    next === 'once'
      ? 'Repeat song once'
      : next === 'track'
        ? 'Repeat song forever'
        : 'Repeat off'
  );
}

const ICON_DEVICE_LOCAL = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><line x1="12" y1="6" x2="12.01" y2="6"/></svg>`;
const ICON_DEVICE_PHONE = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`;

let lyricsController = null;
let lyricsControllerPromise = null;
let lyricsPrevView = 'home';
let lyricsLoadedUri = null;
let lyricsFetchSeq = 0;
let lyricsSyncTimer = null;

function getInterpolatedPlaybackPosMs() {
  const dur = state.playback.duration_ms || 0;
  let pos = state.playback.position_ms || 0;
  if (state.playback.is_playing && !state.isSeeking && dur > 0) {
    pos = Math.min(dur, pos + Math.max(0, Date.now() - state.lastPlaybackSyncAt));
  }
  return pos;
}

function stopLyricsSyncTimer() {
  if (lyricsSyncTimer !== null) {
    window.clearInterval(lyricsSyncTimer);
    lyricsSyncTimer = null;
  }
}

function syncLyricsTicker() {
  const shouldTick = Boolean(
    state.activeView === 'lyrics' &&
      !isWindowBackgrounded() &&
      !state.isHibernated &&
      state.playback.is_playing &&
      lyricsController?.hasSyncedLines()
  );
  if (shouldTick) {
    if (lyricsSyncTimer === null) {
      lyricsSyncTimer = window.setInterval(() => {
        if (
          state.activeView !== 'lyrics' ||
          isWindowBackgrounded() ||
          state.isHibernated ||
          !state.playback.is_playing
        ) {
          stopLyricsSyncTimer();
          return;
        }
        lyricsController?.updatePosition(getInterpolatedPlaybackPosMs());
      }, 180);
    }
  } else {
    stopLyricsSyncTimer();
  }
}

async function ensureLyricsController() {
  if (lyricsController) return lyricsController;
  if (!lyricsControllerPromise) {
    lyricsControllerPromise = import('./lyrics.js').then(({ createLyricsController }) => {
      lyricsController = createLyricsController({
        scrollEl: els.lyricsScroll,
        bodyEl: els.lyricsBody,
        syncBtnEl: els.btnLyricsSync,
        onSeek: async (timeMs) => {
          try {
            await smartSeek(timeMs);
            state.playback.position_ms = timeMs;
            state.lastPlaybackSyncAt = Date.now();
            renderProgress();
            lyricsController?.updatePosition(timeMs, { forceScroll: true });
          } catch (err) {
            showToast(`Seek failed: ${err}`, 'error');
          }
        },
        onRetry: () => loadLyricsForCurrentTrack(true),
        onFindSheetMusic: async (meta) => {
          const query = [meta?.name, meta?.artist].filter(Boolean).join(' ').trim();
          if (!query) return;
          const url = `https://musescore.com/sheetmusic?text=${encodeURIComponent(query)}`;
          try {
            await invoke('open_external_url', { url });
          } catch (err) {
            showToast(`Could not open browser: ${err}`, 'error');
          }
        },
      });
      return lyricsController;
    });
  }
  return lyricsControllerPromise;
}

const LYRIC_OFFSETS_KEY = 'eurydice_lyric_offsets';
const MAX_LYRIC_OFFSETS = 200;

function loadLyricOffsetsMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(LYRIC_OFFSETS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function getTrackLyricOffsetMs(uri) {
  if (!uri) return 0;
  const map = loadLyricOffsetsMap();
  return Number(map[uri]) || 0;
}

function saveTrackLyricOffsetMs(uri, ms) {
  if (!uri) return;
  const map = loadLyricOffsetsMap();
  if (!ms) {
    delete map[uri];
  } else {
    delete map[uri];
    map[uri] = ms;
    const keys = Object.keys(map);
    while (keys.length > MAX_LYRIC_OFFSETS) {
      delete map[keys.shift()];
    }
  }
  try {
    localStorage.setItem(LYRIC_OFFSETS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota issues
  }
}

function renderLyricOffsetUi() {
  if (!els.lyricsOffsetGroup || !els.btnLyricsOffsetReset) return;
  const show = Boolean(state.activeView === 'lyrics' && lyricsController?.hasSyncedLines());
  els.lyricsOffsetGroup.classList.toggle('hidden', !show);
  if (!show) return;
  const ms = lyricsController?.getOffsetMs() || 0;
  const secs = (ms / 1000).toFixed(1);
  els.btnLyricsOffsetReset.textContent = ms > 0 ? `+${secs}s` : `${secs}s`;
  els.lyricsOffsetGroup.classList.toggle('is-shifted', ms !== 0);
}

function nudgeLyricOffset(deltaMs) {
  if (!lyricsController?.hasSyncedLines()) return;
  const uri = state.playback.current_track_uri;
  const nextMs = Math.max(
    -15_000,
    Math.min(15_000, (lyricsController.getOffsetMs() || 0) + deltaMs)
  );
  lyricsController.setOffsetMs(nextMs, { currentPosMs: getInterpolatedPlaybackPosMs() });
  saveTrackLyricOffsetMs(uri, nextMs);
  renderLyricOffsetUi();
}

function resetLyricOffset() {
  if (!lyricsController?.hasSyncedLines()) return;
  const uri = state.playback.current_track_uri;
  lyricsController.setOffsetMs(0, { currentPosMs: getInterpolatedPlaybackPosMs() });
  saveTrackLyricOffsetMs(uri, 0);
  renderLyricOffsetUi();
}

function updateMuteButtonUi() {
  if (!els.btnMute) return;
  const muted = (state.playback.volume_percent || 0) === 0;
  els.btnMute.classList.toggle('is-muted', muted);
  els.btnMute.dataset.tooltip = muted ? 'Unmute (M)' : 'Mute (M)';
  els.iconVolOn?.classList.toggle('hidden', muted);
  els.iconVolMuted?.classList.toggle('hidden', !muted);
}

async function setVolumeAndPersist(percent) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  state.playback.volume_percent = clamped;
  if (clamped > 0) state.preMuteVolume = clamped;
  els.volumeSlider.value = String(clamped);
  setRangeFill(els.volumeSlider, clamped, 100);
  updateMuteButtonUi();
  try {
    await smartSetVolume(clamped);
  } catch {
    // Ignore transient errors
  }
  invoke('save_volume', { percent: clamped }).catch(() => {});
}

async function toggleMute() {
  const cur = Number(state.playback.volume_percent || 0);
  if (cur > 0) {
    state.preMuteVolume = cur;
    await setVolumeAndPersist(0);
  } else {
    await setVolumeAndPersist(state.preMuteVolume > 0 ? state.preMuteVolume : 80);
  }
}

function formatSleepRemaining(ms) {
  const totalSecs = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function stopSleepUiInterval() {
  if (state.sleepTimer.uiIntervalId !== null) {
    window.clearInterval(state.sleepTimer.uiIntervalId);
    state.sleepTimer.uiIntervalId = null;
  }
}

function renderSleepTimerUi() {
  const st = state.sleepTimer;
  const isActive = Boolean(st.mode);
  if (els.btnSleepTimer) {
    els.btnSleepTimer.classList.toggle('active', isActive);
  }
  if (els.sleepTimerBadge) {
    if (!isActive) {
      els.sleepTimerBadge.classList.add('hidden');
      els.sleepTimerBadge.textContent = '';
    } else if (st.mode === 'end_of_track') {
      els.sleepTimerBadge.classList.remove('hidden');
      els.sleepTimerBadge.textContent = '1';
    } else {
      const minsLeft = Math.max(1, Math.ceil((st.endsAt - Date.now()) / 60_000));
      els.sleepTimerBadge.classList.remove('hidden');
      els.sleepTimerBadge.textContent = `${minsLeft}m`;
    }
  }
  if (els.btnSleepTimer) {
    if (!isActive) {
      els.btnSleepTimer.dataset.tooltip = 'Sleep timer';
    } else if (st.mode === 'end_of_track') {
      els.btnSleepTimer.dataset.tooltip = 'Sleep timer: pauses after current track';
    } else {
      const rem = formatSleepRemaining(st.endsAt - Date.now());
      els.btnSleepTimer.dataset.tooltip = `Sleep timer: ${rem} left`;
    }
  }
  if (els.sleepTimerStatus) {
    if (!isActive) {
      els.sleepTimerStatus.textContent = 'Off';
    } else if (st.mode === 'end_of_track') {
      els.sleepTimerStatus.textContent = 'End of track';
    } else {
      els.sleepTimerStatus.textContent = formatSleepRemaining(st.endsAt - Date.now());
    }
  }
  if (els.btnSleepCancel) {
    els.btnSleepCancel.classList.toggle('hidden', !isActive);
  }
  if (els.sleepTimerPopover) {
    els.sleepTimerPopover.querySelectorAll('.sleep-timer-opt').forEach((btn) => {
      const m = Number(btn.dataset.sleepMins || 0);
      const isMatch =
        (st.mode === 'end_of_track' && btn.dataset.sleepMode === 'end_of_track') ||
        (st.mode === 'countdown' && m > 0 && st.durationMins === m);
      btn.classList.toggle('active', isMatch);
    });
  }
}

function closeSettingsDrawer() {
  if (!els.settingsModal) return;
  els.settingsModal.classList.add('hidden');
  els.btnOpenSettings?.classList.remove('active');
}

function closeMixesDrawer() {
  if (!els.mixesModal) return;
  els.mixesModal.classList.add('hidden');
}

function closeAllDrawers() {
  closeSettingsDrawer();
  closeMixesDrawer();
  closeAddMixModal();
}

function updateDrawerLighting(drawer) {
  if (!drawer || drawer.classList.contains('hidden') || !state.ambientEffects) return;
  const shell = els.appShell;
  if (!shell) return;
  const sRect = shell.getBoundingClientRect();
  const dRect = drawer.getBoundingClientRect();
  if (sRect.width <= 0 || sRect.height <= 0 || dRect.width <= 0 || dRect.height <= 0) return;

  // Global lamp positions in viewport coordinates (matching .app-shell::after)
  const tlX = sRect.left + sRect.width * 0.12;
  const tlY = sRect.top + sRect.height * 0.03;
  const blX = sRect.left + sRect.width * 0.10;
  const blY = sRect.top + sRect.height * 0.98;
  const brX = sRect.left + sRect.width * 0.96;
  const brY = sRect.top + sRect.height * 0.78;

  drawer.style.setProperty('--lamp-tl-x', `${Math.round(tlX - dRect.left)}px`);
  drawer.style.setProperty('--lamp-tl-y', `${Math.round(tlY - dRect.top)}px`);
  drawer.style.setProperty('--lamp-bl-x', `${Math.round(blX - dRect.left)}px`);
  drawer.style.setProperty('--lamp-bl-y', `${Math.round(blY - dRect.top)}px`);
  drawer.style.setProperty('--lamp-br-x', `${Math.round(brX - dRect.left)}px`);
  drawer.style.setProperty('--lamp-br-y', `${Math.round(brY - dRect.top)}px`);

  // Subtle directional shadow cast away from the primary top-left lamp
  const cx = dRect.left + dRect.width * 0.5;
  const cy = dRect.top + dRect.height * 0.5;
  const normX = Math.max(-1, Math.min(1, (cx - tlX) / (sRect.width * 0.65)));
  const normY = Math.max(-1, Math.min(1, (cy - tlY) / (sRect.height * 0.65)));
  drawer.style.setProperty('--drawer-shadow-x', `${Math.round(normX * 14)}px`);
  drawer.style.setProperty('--drawer-shadow-y', `${Math.round(10 + normY * 12)}px`);
}

function clampFloatingDrawer(drawer) {
  if (!drawer) return;
  const ws = document.querySelector('.workspace');
  if (!ws) return;
  const wsRect = ws.getBoundingClientRect();
  const pad = 0;
  const maxW = Math.max(320, wsRect.width - pad * 2);
  const maxH = Math.max(260, wsRect.height - pad * 2);
  if (drawer.style.width) {
    const w = parseFloat(drawer.style.width) || 416;
    drawer.style.width = `${Math.round(Math.min(Math.max(320, w), maxW))}px`;
  }
  if (!drawer.classList.contains('is-floating')) {
    updateDrawerLighting(drawer);
    return;
  }
  if (drawer.style.height) {
    const h = parseFloat(drawer.style.height) || maxH;
    drawer.style.height = `${Math.round(Math.min(Math.max(260, h), maxH))}px`;
  }
  const rect = drawer.getBoundingClientRect();
  const maxLeft = Math.max(pad, wsRect.width - rect.width - pad);
  const maxTop = Math.max(pad, wsRect.height - 260 - pad);
  const curLeft = parseFloat(drawer.style.left) || 0;
  const curTop = parseFloat(drawer.style.top) || 0;
  const nextLeft = Math.round(Math.min(Math.max(pad, curLeft), maxLeft));
  const nextTop = Math.round(Math.min(Math.max(pad, curTop), maxTop));
  drawer.style.left = `${nextLeft}px`;
  drawer.style.top = `${nextTop}px`;
  drawer.style.maxHeight = `${Math.max(260, Math.round(wsRect.height - nextTop - pad))}px`;
  updateDrawerLighting(drawer);
}

function resetDrawerDock(drawer) {
  if (!drawer) return;
  drawer.classList.remove('is-floating', 'is-dragging');
  drawer.style.left = '';
  drawer.style.top = '';
  drawer.style.width = '';
  drawer.style.height = '';
  drawer.style.maxHeight = '';
  updateDrawerLighting(drawer);
}

let lastDrawerDragEndAt = 0;

function initDraggableDrawers() {
  const ws = document.querySelector('.workspace');
  if (!ws) return;
  const drawers = ws.querySelectorAll('.settings-drawer');
  const MIN_W = 320;
  const MIN_H = 260;
  const PAD = 0;

  drawers.forEach((drawer) => {
    const header = drawer.querySelector('.settings-drawer-header');
    if (!header) return;

    let dragState = null;

    header.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, a, input')) return;
      resetDrawerDock(drawer);
    });

    header.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, a, input')) return;
      const wsRect = ws.getBoundingClientRect();
      const dRect = drawer.getBoundingClientRect();
      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originLeft: dRect.left - wsRect.left,
        originTop: dRect.top - wsRect.top,
        originHeight: dRect.height,
        moved: false,
      };
      try {
        header.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });

    header.addEventListener('pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        dragState.moved = true;
        if (!drawer.classList.contains('is-floating')) {
          drawer.style.height = `${Math.round(dragState.originHeight)}px`;
        }
        drawer.classList.add('is-floating', 'is-dragging');
      }
      const wsRect = ws.getBoundingClientRect();
      const dRect = drawer.getBoundingClientRect();
      const maxLeft = Math.max(PAD, wsRect.width - dRect.width - PAD);
      const maxTop = Math.max(PAD, wsRect.height - MIN_H - PAD);
      const nextLeft = Math.round(Math.min(Math.max(PAD, dragState.originLeft + dx), maxLeft));
      const nextTop = Math.round(Math.min(Math.max(PAD, dragState.originTop + dy), maxTop));
      drawer.style.left = `${nextLeft}px`;
      drawer.style.top = `${nextTop}px`;
      drawer.style.maxHeight = `${Math.max(MIN_H, Math.round(wsRect.height - nextTop - PAD))}px`;
      updateDrawerLighting(drawer);
    });

    const endDrag = (e) => {
      if (!dragState || (e.pointerId !== undefined && e.pointerId !== dragState.pointerId)) return;
      if (header.hasPointerCapture?.(dragState.pointerId)) {
        try {
          header.releasePointerCapture(dragState.pointerId);
        } catch {
          // ignore
        }
      }
      if (dragState.moved) {
        lastDrawerDragEndAt = performance.now();
      }
      drawer.classList.remove('is-dragging');
      dragState = null;
    };

    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);

    // Edge & corner resize handles (left, right, bottom, bottom-left, bottom-right)
    ['w', 'e', 's', 'sw', 'se'].forEach((dir) => {
      const handle = document.createElement('div');
      handle.className = 'drawer-resize-handle';
      handle.dataset.resize = dir;
      handle.setAttribute('aria-hidden', 'true');
      drawer.appendChild(handle);

      let rs = null;

      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const wsRect = ws.getBoundingClientRect();
        const dRect = drawer.getBoundingClientRect();
        rs = {
          pointerId: e.pointerId,
          dir,
          startX: e.clientX,
          startY: e.clientY,
          startLeft: dRect.left - wsRect.left,
          startTop: dRect.top - wsRect.top,
          startWidth: dRect.width,
          startHeight: dRect.height,
          wasFloating: drawer.classList.contains('is-floating'),
        };
        if (dir.includes('s') && !rs.wasFloating) {
          drawer.classList.add('is-floating');
          drawer.style.left = `${Math.round(rs.startLeft)}px`;
          drawer.style.top = `${Math.round(rs.startTop)}px`;
          drawer.style.height = `${Math.round(rs.startHeight)}px`;
          rs.wasFloating = true;
        }
        drawer.classList.add('is-dragging');
        try {
          handle.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      });

      handle.addEventListener('pointermove', (e) => {
        if (!rs || e.pointerId !== rs.pointerId) return;
        const dx = e.clientX - rs.startX;
        const dy = e.clientY - rs.startY;
        const wsRect = ws.getBoundingClientRect();

        if (rs.dir.includes('w')) {
          if (rs.wasFloating) {
            const rightEdge = rs.startLeft + rs.startWidth;
            const clampedLeft = Math.min(Math.max(PAD, rs.startLeft + dx), rightEdge - MIN_W);
            const nextW = Math.min(rightEdge - clampedLeft, wsRect.width - PAD * 2);
            drawer.style.left = `${Math.round(rightEdge - nextW)}px`;
            drawer.style.width = `${Math.round(nextW)}px`;
          } else {
            const maxW = Math.max(MIN_W, wsRect.width - PAD * 2);
            const nextW = Math.min(Math.max(MIN_W, rs.startWidth - dx), maxW);
            drawer.style.width = `${Math.round(nextW)}px`;
          }
        }
        if (rs.dir.includes('e') && rs.wasFloating) {
          const maxW = Math.max(MIN_W, wsRect.width - rs.startLeft - PAD);
          const nextW = Math.min(Math.max(MIN_W, rs.startWidth + dx), maxW);
          drawer.style.width = `${Math.round(nextW)}px`;
        }
        if (rs.dir.includes('s')) {
          const maxH = Math.max(MIN_H, wsRect.height - rs.startTop - PAD);
          const nextH = Math.min(Math.max(MIN_H, rs.startHeight + dy), maxH);
          drawer.style.maxHeight = `${Math.round(maxH)}px`;
          drawer.style.height = `${Math.round(nextH)}px`;
        }
        updateDrawerLighting(drawer);
      });

      const endResize = (e) => {
        if (!rs || (e.pointerId !== undefined && e.pointerId !== rs.pointerId)) return;
        if (handle.hasPointerCapture?.(rs.pointerId)) {
          try {
            handle.releasePointerCapture(rs.pointerId);
          } catch {
            // ignore
          }
        }
        lastDrawerDragEndAt = performance.now();
        drawer.classList.remove('is-dragging');
        rs = null;
      };

      handle.addEventListener('pointerup', endResize);
      handle.addEventListener('pointercancel', endResize);
    });
  });

  window.addEventListener('resize', () => {
    drawers.forEach((d) => {
      if (!d.classList.contains('hidden')) clampFloatingDrawer(d);
    });
  });
}

function closeSleepTimerPopover() {
  if (!els.sleepTimerPopover) return;
  els.sleepTimerPopover.classList.add('hidden');
  stopSleepUiInterval();
  els.btnSleepTimer?.setAttribute('aria-expanded', 'false');
}

function cancelSleepTimer({ silent = false } = {}) {
  if (state.sleepTimer.timeoutId !== null) {
    window.clearTimeout(state.sleepTimer.timeoutId);
    state.sleepTimer.timeoutId = null;
  }
  stopSleepUiInterval();
  state.sleepTimer.mode = null;
  state.sleepTimer.endsAt = 0;
  state.sleepTimer.durationMins = 0;
  renderSleepTimerUi();
  if (!silent) showToast('Sleep timer turned off');
}

async function triggerSleepTimerPause() {
  cancelSleepTimer({ silent: true });
  try {
    await smartPause();
    showToast('Sleep timer finished — playback paused');
  } catch (err) {
    showToast(`Sleep timer could not pause: ${err}`, 'error');
  }
}

function setSleepTimerMinutes(mins) {
  cancelSleepTimer({ silent: true });
  const durationMs = mins * 60_000;
  state.sleepTimer.mode = 'countdown';
  state.sleepTimer.durationMins = mins;
  state.sleepTimer.endsAt = Date.now() + durationMs;
  state.sleepTimer.timeoutId = window.setTimeout(() => {
    triggerSleepTimerPause();
  }, durationMs);
  renderSleepTimerUi();
  closeSleepTimerPopover();
  showToast(`Sleep timer set for ${mins === 60 ? '1 hour' : `${mins} minutes`}`);
}

function setSleepTimerEndOfTrack() {
  cancelSleepTimer({ silent: true });
  state.sleepTimer.mode = 'end_of_track';
  state.sleepTimer.durationMins = 0;
  state.sleepTimer.endsAt = 0;
  renderSleepTimerUi();
  closeSleepTimerPopover();
  showToast('Sleep timer: will pause after current track');
}

function toggleSleepTimerPopover() {
  if (!els.sleepTimerPopover) return;
  const isHidden = els.sleepTimerPopover.classList.contains('hidden');
  if (isHidden) {
    closeQueuePopover();
    closeDevicesPopover();
    closeTrackContextMenu();
    els.sleepTimerPopover.classList.remove('hidden');
    els.btnSleepTimer?.setAttribute('aria-expanded', 'true');
    renderSleepTimerUi();
    stopSleepUiInterval();
    if (state.sleepTimer.mode === 'countdown') {
      state.sleepTimer.uiIntervalId = window.setInterval(renderSleepTimerUi, 1000);
    }
  } else {
    closeSleepTimerPopover();
  }
}

let lastStageCoverUrl = null;

function applyStageLayout() {
  const showArt = Boolean(state.stageShowArt);
  els.lyricsView?.classList.toggle('is-lyrics-only', !showArt);
  if (els.btnStageToggleArt) {
    els.btnStageToggleArt.classList.toggle('active', showArt);
    els.btnStageToggleArt.setAttribute('aria-pressed', String(showArt));
    els.btnStageToggleArt.dataset.tooltip = showArt ? 'Hide album art (Lyrics only)' : 'Show album art (Split stage)';
  }
}

function renderNowPlayingStage() {
  if (!els.stageCover || !els.stageTitle) return;
  const uri = state.playback.current_track_uri;
  const track = uri ? state.trackIndexByUri.get(uri) || state.playback.current_track_meta : null;

  if (!uri || !track) {
    lastStageCoverUrl = null;
    els.stageCover.innerHTML = '<span class="stage-cover-empty" aria-hidden="true">♪</span>';
    els.stageCover.classList.remove('clickable');
    els.stageTitle.textContent = 'Nothing playing';
    if (els.stageArtists) els.stageArtists.textContent = 'Pick any song to open the focus stage';
    if (els.stageAlbum) {
      els.stageAlbum.textContent = '';
      els.stageAlbum.classList.add('hidden');
    }
    if (els.btnStageLike) {
      els.btnStageLike.classList.add('hidden');
      delete els.btnStageLike.dataset.likeUri;
    }
    return;
  }

  const artUrl = track.album_art_url ? resolveCoverUrl(track.album_art_url, 'hero', track.album_thumb_url) : null;
  if (artUrl !== lastStageCoverUrl || (artUrl && els.stageCover.childElementCount === 0)) {
    lastStageCoverUrl = artUrl;
    els.stageCover.innerHTML = '';
    if (artUrl) {
      const img = document.createElement('img');
      img.src = artUrl;
      img.alt = track.album_name || track.name || '';
      els.stageCover.appendChild(img);
    } else {
      els.stageCover.innerHTML = '<span class="stage-cover-empty" aria-hidden="true">♪</span>';
    }
  }
  els.stageCover.classList.toggle('clickable', Boolean(track.album_id));

  els.stageTitle.textContent = track.name || 'Unknown Track';

  if (els.stageArtists) {
    els.stageArtists.innerHTML = '';
    const artists = Array.isArray(track.artists) ? track.artists : [];
    const artistIds = Array.isArray(track.artist_ids) ? track.artist_ids : [];
    if (artists.length === 0) {
      els.stageArtists.textContent = '';
    } else {
      artists.forEach((name, idx) => {
        if (idx > 0) els.stageArtists.appendChild(document.createTextNode(', '));
        const aid = artistIds[idx];
        if (aid) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'stage-artist-link';
          btn.textContent = name;
          btn.addEventListener('click', () => openArtistPage(aid, name));
          els.stageArtists.appendChild(btn);
        } else {
          els.stageArtists.appendChild(document.createTextNode(name));
        }
      });
    }
  }

  if (els.stageAlbum) {
    if (track.album_name) {
      els.stageAlbum.textContent = track.album_name;
      els.stageAlbum.classList.remove('hidden');
      els.stageAlbum.disabled = !track.album_id;
    } else {
      els.stageAlbum.textContent = '';
      els.stageAlbum.classList.add('hidden');
    }
  }

  if (els.btnStageLike) {
    els.btnStageLike.classList.remove('hidden');
    els.btnStageLike.dataset.likeUri = uri;
    applyLikeButtonState(els.btnStageLike, uri);
  }
}

async function loadLyricsForCurrentTrack(forceRefresh = false) {
  renderNowPlayingStage();
  const ctrl = await ensureLyricsController();
  const uri = state.playback.current_track_uri;
  const track = uri ? state.trackIndexByUri.get(uri) || state.playback.current_track_meta : null;

  if (!uri || !track) {
    lyricsLoadedUri = null;
    stopLyricsSyncTimer();
    clearPageAmbient(els.lyricsView);
    setShellVoidAmbient();
    ctrl.renderEmpty('Nothing playing', 'Start playing any track to see live synced lyrics.');
    renderLyricOffsetUi();
    return;
  }

  if (track.album_art_url) {
    applyPageAmbientCover(
      isGpuVisualMode() ? track.album_art_url : track.album_thumb_url || track.album_art_url,
      { targetView: els.lyricsView, heroEl: null }
    );
  } else {
    clearPageAmbient(els.lyricsView);
    setShellVoidAmbient();
  }

  const savedOffset = getTrackLyricOffsetMs(uri);
  if (!forceRefresh && lyricsLoadedUri === uri && els.lyricsBody?.childElementCount > 0) {
    ctrl.setOffsetMs(savedOffset, { currentPosMs: getInterpolatedPlaybackPosMs() });
    renderLyricOffsetUi();
    syncLyricsTicker();
    return;
  }

  const seq = ++lyricsFetchSeq;
  lyricsLoadedUri = uri;
  stopLyricsSyncTimer();
  ctrl.renderLoading(track.name);
  renderLyricOffsetUi();

  try {
    const res = await invoke('get_lyrics', {
      trackName: track.name || '',
      artistName: Array.isArray(track.artists) ? track.artists.join(', ') : '',
      albumName: track.album_name || null,
      durationMs: track.duration_ms || state.playback.duration_ms || null,
      forceRefresh: Boolean(forceRefresh),
    });
    if (seq !== lyricsFetchSeq || state.activeView !== 'lyrics' || state.isHibernated) return;
    ctrl.setOffsetMs(savedOffset, { currentPosMs: getInterpolatedPlaybackPosMs() });
    ctrl.renderResult(res, getInterpolatedPlaybackPosMs(), {
      name: track.name || '',
      artist: Array.isArray(track.artists) ? track.artists[0] || '' : '',
    });
    renderLyricOffsetUi();
    syncLyricsTicker();
  } catch (err) {
    if (seq !== lyricsFetchSeq || state.activeView !== 'lyrics') return;
    ctrl.renderEmpty('Could not load lyrics', String(err), true);
    renderLyricOffsetUi();
  }
}

function openLyricsView(recordHistory = true) {
  if (state.activeView !== 'lyrics') {
    if (recordHistory !== false) pushNavSnapshot();
    lyricsPrevView = state.activeView || 'home';
  }
  closeQueuePopover();
  closeDevicesPopover();
  closeSleepTimerPopover();
  state.activeView = 'lyrics';
  els.lyricsView?.classList.toggle('is-playing', Boolean(state.playback.is_playing));
  updateViewVisibility();
  loadLyricsForCurrentTrack(false);
}

function closeLyricsView() {
  if (state.activeView !== 'lyrics') return;
  const target = lyricsPrevView && lyricsPrevView !== 'lyrics' ? lyricsPrevView : 'home';
  state.activeView = target;
  updateViewVisibility();
  if (target === 'home') {
    renderHomePage();
  } else if (target === 'moods') {
    renderMoodsPage();
  } else if (target === 'playlist' && state.activePlaylistMeta) {
    renderHero(state.activePlaylistMeta, state.displayTracks);
    renderTrackList();
  } else if (target === 'album' && state.activeAlbum) {
    renderAlbumPage(state.activeAlbum);
  } else if (target === 'artist' && state.activeArtist) {
    renderArtistPage(state.activeArtist);
  } else if (target === 'search' && state.searchResults) {
    renderCatalogSearchResults(state.searchResults);
  } else {
    state.activeView = 'home';
    updateViewVisibility();
    renderHomePage();
  }
}

function toggleLyricsView() {
  if (state.activeView === 'lyrics') {
    closeLyricsView();
  } else {
    openLyricsView();
  }
}

function renderConnectPill() {
  if (!els.btnConnectPill || !els.connectLabel) return;
  const remote = isControllingRemote();
  els.btnConnectPill.classList.toggle('connected', !!state.playback.connected);
  els.btnConnectPill.classList.toggle('is-remote', remote);
  if (els.connectIcon) {
    els.connectIcon.innerHTML = remote ? ICON_DEVICE_PHONE : ICON_DEVICE_LOCAL;
  }
  if (remote) {
    const name = state.playback.remote_device_name || 'Another Device';
    els.connectLabel.textContent = name;
    els.btnConnectPill.dataset.tooltip = `Playing on ${name} — click to switch devices`;
  } else if (state.isDemoMode) {
    els.connectLabel.textContent = 'Demo Synth';
    els.btnConnectPill.dataset.tooltip = 'Built-in Web Audio Synth (Demo)';
  } else if (state.playback.connected) {
    const name = state.playback.device_name || 'Eurydice';
    els.connectLabel.textContent = name;
    els.btnConnectPill.dataset.tooltip = `Playing on ${name} — click to switch devices`;
  } else if (state.playback.connecting) {
    els.connectLabel.textContent = 'Connecting...';
    els.btnConnectPill.dataset.tooltip = 'Connecting to Spotify...';
  } else {
    els.connectLabel.textContent = 'Disconnected';
    els.btnConnectPill.dataset.tooltip = 'Click to connect or switch devices';
  }
}

const PLAY_HISTORY_KEY = 'eurydice_play_history';
const PLAY_HISTORY_MAX = 50;

function loadPlayHistoryFromStorage() {
  try {
    const raw = localStorage.getItem(PLAY_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => t && t.uri).slice(0, PLAY_HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

function savePlayHistoryToStorage() {
  try {
    localStorage.setItem(PLAY_HISTORY_KEY, JSON.stringify(state.playHistory.slice(0, PLAY_HISTORY_MAX)));
  } catch {
    // Non-fatal storage quota error
  }
}

function recordPlayHistory(track) {
  if (!track?.uri) return;
  const existingTop = state.playHistory[0];
  if (existingTop && existingTop.uri === track.uri) {
    existingTop.played_at = Date.now();
    savePlayHistoryToStorage();
    return;
  }
  const entry = {
    uri: track.uri,
    name: track.name || 'Untitled',
    artists: Array.isArray(track.artists) ? track.artists : [],
    artist_ids: Array.isArray(track.artist_ids) ? track.artist_ids : [],
    album_name: track.album_name || '',
    album_id: track.album_id || null,
    album_art_url: track.album_art_url || null,
    album_thumb_url: track.album_thumb_url || null,
    duration_ms: Number(track.duration_ms || 0),
    played_at: Date.now(),
  };
  state.playHistory = [entry, ...state.playHistory.filter((t) => t.uri !== track.uri)].slice(
    0,
    PLAY_HISTORY_MAX
  );
  savePlayHistoryToStorage();
  if (
    state.queueTab === 'history' &&
    els.queuePopover &&
    !els.queuePopover.classList.contains('hidden')
  ) {
    renderQueuePopover();
  }
}

function formatTimeAgoShort(epochMs) {
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(epochMs || 0)) / 1000));
  if (diffSec < 60) return 'Now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function getDeviceTypeIcon(deviceType) {
  const t = String(deviceType || '').toLowerCase();
  if (t.includes('phone') || t.includes('mobile') || t.includes('tablet')) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
  }
  if (t.includes('speaker') || t.includes('avr') || t.includes('cast')) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><line x1="12" y1="6" x2="12.01" y2="6"/></svg>';
  }
  if (t.includes('tv')) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="18" x2="12" y2="21"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
}

function getAudioOutputIcon(kind) {
  if (kind === 'headphones') {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>';
  }
  if (kind === 'monitor') {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
}

let devicesPollTimer = null;
let devicesPollTick = 0;

function stopDevicesPopoverPoll() {
  if (devicesPollTimer !== null) {
    window.clearInterval(devicesPollTimer);
    devicesPollTimer = null;
  }
  devicesPollTick = 0;
}

function startDevicesPopoverPoll() {
  stopDevicesPopoverPoll();
  devicesPollTimer = window.setInterval(() => {
    if (!els.devicesPopover || els.devicesPopover.classList.contains('hidden') || isWindowBackgrounded()) {
      stopDevicesPopoverPoll();
      return;
    }
    devicesPollTick += 1;
    if (state.devicesTab === 'output' && IS_TAURI) {
      // Local Win32 COM query (~1ms, zero network) every 2s while Output tab is open
      refreshDevicesList({ silent: true, outputsOnly: true });
    } else if (!state.isDemoMode && devicesPollTick % 2 === 0) {
      // Spotify Connect list refresh every 4s while Devices tab is open
      refreshDevicesList({ silent: true });
    }
  }, 2000);
}

function closeDevicesPopover() {
  stopDevicesPopoverPoll();
  if (!els.devicesPopover) return;
  els.devicesPopover.classList.add('hidden');
  if (els.btnConnectPill) {
    els.btnConnectPill.setAttribute('aria-expanded', 'false');
  }
}

async function openDevicesPopover() {
  if (!els.devicesPopover) return;
  closeQueuePopover();
  closeSleepTimerPopover();
  closeTrackContextMenu();
  els.devicesPopover.classList.remove('hidden');
  els.btnConnectPill?.setAttribute('aria-expanded', 'true');
  startDevicesPopoverPoll();
  await refreshDevicesList();
}

function serializeDevicesSnapshot(devices) {
  return (devices || [])
    .map((d) => `${d.id}|${d.name}|${d.device_type}|${d.is_active ? 1 : 0}|${d.is_restricted ? 1 : 0}`)
    .join(';');
}

function serializeOutputsSnapshot(outputs) {
  return (outputs || [])
    .map((o) => `${o.id}|${o.name}|${o.kind}|${o.is_default ? 1 : 0}`)
    .join(';');
}

async function refreshDevicesList({ silent = false, outputsOnly = false } = {}) {
  if (!els.devicesPopoverBody) return;
  const fetchOutputs = () =>
    IS_TAURI
      ? invoke('get_audio_outputs')
          .then((list) => (Array.isArray(list) ? list : []))
          .catch(() => [])
      : Promise.resolve([]);

  if (outputsOnly) {
    const prevKey = serializeOutputsSnapshot(state.audioOutputs);
    const outputs = await fetchOutputs();
    state.audioOutputs = outputs;
    if (
      !silent ||
      serializeOutputsSnapshot(outputs) !== prevKey
    ) {
      renderDevicesPopover();
    }
    return;
  }

  if (state.isDemoMode) {
    state.availableDevices = [
      {
        id: 'eurydice_demo_synth',
        name: 'Built-in Demo Synth',
        device_type: 'Computer',
        is_active: true,
        is_restricted: false,
      },
    ];
    const prevOutKey = serializeOutputsSnapshot(state.audioOutputs);
    state.audioOutputs = await fetchOutputs();
    state.isLoadingDevices = false;
    if (!silent || serializeOutputsSnapshot(state.audioOutputs) !== prevOutKey) {
      renderDevicesPopover();
    }
    return;
  }

  const prevDevKey = serializeDevicesSnapshot(state.availableDevices);
  const prevOutKey = serializeOutputsSnapshot(state.audioOutputs);
  if (!silent) {
    state.isLoadingDevices = true;
    renderDevicesPopover();
  }
  try {
    const [devices, outputs] = await Promise.all([
      invoke('get_available_devices'),
      fetchOutputs(),
    ]);
    state.availableDevices = Array.isArray(devices) ? devices : [];
    state.audioOutputs = outputs;
    // Keep the player pill in sync with Spotify's live active device
    const recentlySwitchedHere = Date.now() - lastDeviceSwitchAt < 4000;
    if (!recentlySwitchedHere) {
      const apiActive = state.availableDevices.find((d) => d.is_active);
      if (apiActive && (!sdkPlayer.deviceId || apiActive.id !== sdkPlayer.deviceId)) {
        sdkPlayer.isActiveDevice = false;
        applyPlaybackState({
          is_active_local: false,
          remote_device_id: apiActive.id,
          remote_device_name: apiActive.name,
          ...(typeof apiActive.volume_percent === 'number'
            ? { volume_percent: apiActive.volume_percent }
            : {}),
          status_message: `Playing on ${apiActive.name}`,
        });
        ensureRemotePlaybackPoll();
        syncRemotePlaybackState(true, { forceCheck: true });
      } else if (apiActive && sdkPlayer.deviceId && apiActive.id === sdkPlayer.deviceId) {
        if (state.playback.remote_device_id) {
          stopRemotePlaybackPoll();
          applyPlaybackState({
            is_active_local: true,
            remote_device_id: null,
            remote_device_name: null,
            status_message: state.playback.device_name || apiActive.name,
          });
        }
      }
    }
  } catch (err) {
    if (!silent) {
      state.availableDevices = [];
      state.audioOutputs = await fetchOutputs();
      showToast(`Could not load devices: ${err}`, 'error');
    }
  } finally {
    state.isLoadingDevices = false;
    const changed =
      serializeDevicesSnapshot(state.availableDevices) !== prevDevKey ||
      serializeOutputsSnapshot(state.audioOutputs) !== prevOutKey;
    if (!silent || changed) {
      renderDevicesPopover();
    }
  }
}

function renderDevicesPopover() {
  if (!els.devicesPopoverBody) return;
  const showOutputTab = Boolean(IS_TAURI);
  if (els.devicesTabs) els.devicesTabs.classList.toggle('hidden', !showOutputTab);
  if (els.devicesPopoverTitle) els.devicesPopoverTitle.classList.toggle('hidden', showOutputTab);
  if (!showOutputTab && state.devicesTab !== 'connect') {
    state.devicesTab = 'connect';
  }
  document.querySelectorAll('#devices-popover [data-devices-tab]').forEach((btn) => {
    const active = btn.dataset.devicesTab === state.devicesTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  els.devicesPopoverBody.innerHTML = '';
  const frag = document.createDocumentFragment();

  if (state.devicesTab === 'output' && showOutputTab) {
    if (state.isLoadingDevices && state.audioOutputs.length === 0) {
      const loading = document.createElement('p');
      loading.className = 'devices-empty';
      loading.textContent = 'Scanning PC audio outputs...';
      frag.appendChild(loading);
      els.devicesPopoverBody.appendChild(frag);
      return;
    }

    if (!Array.isArray(state.audioOutputs) || state.audioOutputs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'devices-empty';
      empty.textContent = 'No active Windows audio output devices found.';
      frag.appendChild(empty);
      els.devicesPopoverBody.appendChild(frag);
      return;
    }

    for (const out of state.audioOutputs) {
      const isDefault = Boolean(out.is_default);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `device-row${isDefault ? ' is-active' : ''}`;

      const icon = document.createElement('span');
      icon.className = 'device-row-icon';
      icon.innerHTML = getAudioOutputIcon(out.kind);

      const meta = document.createElement('div');
      meta.className = 'device-row-meta';
      const name = document.createElement('div');
      name.className = 'device-row-name';
      name.textContent = out.name;
      const sub = document.createElement('div');
      sub.className = 'device-row-sub';
      sub.textContent =
        out.kind === 'headphones'
          ? 'Headphones'
          : out.kind === 'monitor'
            ? 'Display Audio'
            : 'Speakers';
      meta.append(name, sub);

      row.append(icon, meta);
      if (isDefault) {
        const badge = document.createElement('span');
        badge.className = 'device-active-badge';
        badge.textContent = 'Active';
        row.appendChild(badge);
      }

      row.addEventListener('click', () => {
        if (isDefault) {
          closeDevicesPopover();
          return;
        }
        switchAudioOutput(out, row);
      });
      frag.appendChild(row);
    }

    els.devicesPopoverBody.appendChild(frag);
    return;
  }

  if (!state.isDemoMode && !sdkPlayer.connected) {
    const reconnectBtn = document.createElement('button');
    reconnectBtn.type = 'button';
    reconnectBtn.className = 'devices-reconnect-btn';
    reconnectBtn.textContent = state.playback.connecting
      ? 'Connecting Eurydice...'
      : `Connect ${state.playback.device_name || 'Eurydice'} (this device)`;
    reconnectBtn.disabled = Boolean(state.playback.connecting);
    reconnectBtn.addEventListener('click', async () => {
      await sdkPlayer.activateElement();
      await connectSdkPlayer(true, { force: true });
      await refreshDevicesList();
    });
    frag.appendChild(reconnectBtn);
  }

  if (state.isLoadingDevices && state.availableDevices.length === 0) {
    const loading = document.createElement('p');
    loading.className = 'devices-empty';
    loading.textContent = 'Scanning Spotify Connect devices...';
    frag.appendChild(loading);
    els.devicesPopoverBody.appendChild(frag);
    return;
  }

  const devices = [...state.availableDevices];
  // Ensure this Eurydice SDK session appears even if Spotify hasn't indexed it yet
  if (!state.isDemoMode && sdkPlayer.connected && sdkPlayer.deviceId) {
    const hasLocal = devices.some((d) => d.id === sdkPlayer.deviceId);
    if (!hasLocal) {
      devices.unshift({
        id: sdkPlayer.deviceId,
        name: state.playback.device_name || 'Eurydice',
        device_type: 'Computer',
        is_active: Boolean(state.playback.is_active_local),
        is_restricted: false,
      });
    }
  }

  // Resolve a single authoritative active device ID so two devices can never both show ACTIVE.
  const apiActiveId = devices.find((d) => d.is_active)?.id || null;
  const localKnownActiveId = state.playback.is_active_local
    ? sdkPlayer.deviceId
    : state.playback.remote_device_id || null;
  const recentlySwitchedHere = Date.now() - lastDeviceSwitchAt < 4000;
  const activeDeviceId =
    (recentlySwitchedHere && localKnownActiveId) || apiActiveId || localKnownActiveId || null;

  // Sort active device first, then local Eurydice
  devices.sort((a, b) => {
    const aActive = activeDeviceId && a.id === activeDeviceId ? 1 : 0;
    const bActive = activeDeviceId && b.id === activeDeviceId ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    const aLocal = sdkPlayer.deviceId && a.id === sdkPlayer.deviceId ? 1 : 0;
    const bLocal = sdkPlayer.deviceId && b.id === sdkPlayer.deviceId ? 1 : 0;
    return bLocal - aLocal;
  });

  if (devices.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'devices-empty';
    empty.textContent = 'No active Spotify Connect devices found. Open Spotify on your phone or speaker and hit refresh.';
    frag.appendChild(empty);
  } else {
    for (const dev of devices) {
      const isThisDevice = Boolean(sdkPlayer.deviceId && dev.id === sdkPlayer.deviceId);
      const isActive = Boolean(activeDeviceId && dev.id === activeDeviceId);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `device-row${isActive ? ' is-active' : ''}`;
      if (dev.is_restricted) row.disabled = true;

      const icon = document.createElement('span');
      icon.className = 'device-row-icon';
      icon.innerHTML = getDeviceTypeIcon(dev.device_type);

      const meta = document.createElement('div');
      meta.className = 'device-row-meta';
      const name = document.createElement('div');
      name.className = 'device-row-name';
      name.textContent = dev.name;
      const sub = document.createElement('div');
      sub.className = 'device-row-sub';
      sub.textContent = isThisDevice
        ? 'This device'
        : dev.is_restricted
          ? `${dev.device_type} • Restricted`
          : dev.device_type;
      meta.append(name, sub);

      row.append(icon, meta);
      if (isActive) {
        const badge = document.createElement('span');
        badge.className = 'device-active-badge';
        badge.textContent = 'Active';
        row.appendChild(badge);
      }

      row.addEventListener('click', () => {
        if (state.isDemoMode) {
          showToast('Demo Mode uses the built-in synth — sign in with Spotify to switch Connect devices');
          return;
        }
        if (isActive) {
          closeDevicesPopover();
          return;
        }
        switchToDevice(dev, row);
      });
      frag.appendChild(row);
    }
  }

  if (state.isDemoMode) {
    const note = document.createElement('p');
    note.className = 'devices-empty';
    note.textContent = 'Sign in with Spotify to switch between your PC, phone, and speakers.';
    frag.appendChild(note);
  }

  els.devicesPopoverBody.appendChild(frag);
}

let isSwitchingAudioOutput = false;

async function switchAudioOutput(out, rowEl = null) {
  if (!out?.id || isSwitchingAudioOutput) return;
  isSwitchingAudioOutput = true;
  if (rowEl) rowEl.disabled = true;
  try {
    await invoke('set_default_audio_output', { deviceId: out.id });
    state.audioOutputs = state.audioOutputs.map((d) => ({
      ...d,
      is_default: d.id === out.id,
    }));
    showToast(`Switched output to ${out.name}`);
    closeDevicesPopover();
  } catch (err) {
    showToast(`Could not switch audio output: ${err}`, 'error');
  } finally {
    isSwitchingAudioOutput = false;
    if (rowEl) rowEl.disabled = false;
  }
}

let isSwitchingDevice = false;
let lastDeviceSwitchAt = 0;
let lastSwitchWantedPlay = false;

async function switchToDevice(dev, rowEl = null) {
  if (!dev?.id || isSwitchingDevice) return;
  isSwitchingDevice = true;
  if (rowEl) rowEl.disabled = true;

  const isLocal = Boolean(sdkPlayer.deviceId && dev.id === sdkPlayer.deviceId);
  // Preserve playing intent across rapid back-and-forth switches even if SDK briefly dipped to paused mid-handoff
  const shouldResume = Boolean(
    state.playback.is_playing ||
      (Date.now() - lastDeviceSwitchAt < 5000 && lastSwitchWantedPlay)
  );
  const currentUri = state.playback.current_track_uri || null;
  const currentPosMs = Math.max(0, Math.round(state.playback.position_ms || 0));

  try {
    if (isLocal) {
      await sdkPlayer.activateElement();
    }

    let transferred = false;
    let lastErr = null;
    try {
      await invoke('transfer_playback', { deviceId: dev.id, play: shouldResume });
      transferred = true;
    } catch (err) {
      lastErr = err;
      const errStr = String(err || '');
      const isTransientConnectErr =
        errStr.includes('500') || errStr.includes('502') || errStr.includes('503');

      if (isTransientConnectErr) {
        // Spotify's PUT /me/player often returns 500 when live-handing off from the Web
        // Playback SDK to a sleeping/backgrounded mobile Connect client. Pause local SDK,
        // wait briefly, then fall back to play:false transfer or direct start_playback.
        if (!isLocal && sdkPlayer.connected && sdkPlayer.isActiveDevice) {
          await sdkPlayer.pause().catch(() => {});
        }
        await new Promise((r) => setTimeout(r, 320));

        try {
          await invoke('transfer_playback', { deviceId: dev.id, play: false });
          if (shouldResume) {
            await new Promise((r) => setTimeout(r, 280));
            if (isLocal && sdkPlayer.connected) {
              await sdkPlayer.resume().catch(() => {});
            } else {
              await invoke('remote_player_command', {
                action: 'play',
                value: null,
                deviceId: dev.id,
              }).catch(() => {});
            }
          }
          transferred = true;
        } catch (retryErr) {
          lastErr = retryErr;
          if (currentUri && shouldResume) {
            const queueUris =
              Array.isArray(state.playingQueueUris) && state.playingQueueUris.length > 0
                ? state.playingQueueUris
                : [currentUri];
            const idx = Math.max(0, queueUris.indexOf(currentUri));
            const fallbackUris = queueUris.includes(currentUri) ? queueUris : [currentUri];
            try {
              await invoke('start_playback', {
                deviceId: dev.id,
                trackUris: fallbackUris,
                startIndex: queueUris.includes(currentUri) ? idx : 0,
                seekToMs: currentPosMs,
              });
              transferred = true;
            } catch (playErr) {
              lastErr = playErr;
            }
          }
        }
      }
    }

    if (!transferred) {
      throw lastErr || new Error('Device transfer failed');
    }

    lastDeviceSwitchAt = Date.now();
    lastSwitchWantedPlay = shouldResume;
    if (isLocal) {
      stopRemotePlaybackPoll();
      applyPlaybackState({
        is_active_local: true,
        is_playing: shouldResume,
        remote_device_id: null,
        remote_device_name: null,
        status_message: state.playback.device_name || dev.name,
      });
      if (shouldResume) {
        const switchStamp = lastDeviceSwitchAt;
        window.setTimeout(() => {
          if (lastDeviceSwitchAt !== switchStamp) return;
          if (sdkPlayer.connected && sdkPlayer.isActiveDevice && !state.playback.is_playing) {
            sdkPlayer.resume().catch(() => {});
          }
        }, 450);
      }
    } else {
      sdkPlayer.isActiveDevice = false;
      applyPlaybackState({
        is_active_local: false,
        is_playing: shouldResume,
        remote_device_id: dev.id,
        remote_device_name: dev.name,
        ...(typeof dev.volume_percent === 'number' ? { volume_percent: dev.volume_percent } : {}),
        status_message: `Playing on ${dev.name}`,
      });
      ensureRemotePlaybackPoll();
      setTimeout(() => syncRemotePlaybackState(true, { forceCheck: true }), 600);
    }
    showToast(`Switched audio to ${dev.name}`);
    closeDevicesPopover();
  } catch (err) {
    const raw = String(err || '');
    if (raw.includes('500') || raw.includes('502') || raw.includes('503')) {
      showToast(
        `Spotify couldn't wake ${dev.name} right now — open Spotify on it and try again.`,
        'error'
      );
    } else if (raw.includes('404')) {
      showToast(`${dev.name} appears offline — open Spotify on it and refresh devices.`, 'error');
    } else {
      showToast(`Could not switch to ${dev.name}: ${raw}`, 'error');
    }
  } finally {
    isSwitchingDevice = false;
    if (rowEl) rowEl.disabled = false;
  }
}

function closeQueuePopover() {
  if (!els.queuePopover) return;
  els.queuePopover.classList.add('hidden');
  if (els.queuePopoverBody) els.queuePopoverBody.innerHTML = '';
  if (els.btnQueue) {
    els.btnQueue.classList.remove('active');
    els.btnQueue.setAttribute('aria-expanded', 'false');
  }
}

let queueEntrySeq = 0;

function formatTrackCount(count) {
  const n = Number(count) || 0;
  return `${n} ${n === 1 ? 'track' : 'tracks'}`;
}

function formatPlaylistOwner(pl) {
  if (!pl) return '';
  const raw = (pl.owner_name || '').trim();
  const user = state.bootstrap?.user;
  if (user?.display_name && ((pl.owner_id && pl.owner_id === user.id) || (raw && raw === user.id))) {
    return user.display_name;
  }
  return raw;
}

function isUserEditablePlaylist(pl) {
  if (!pl || pl.isLiked || isAutogeneratedMixPlaylist(pl)) return false;
  const user = state.bootstrap?.user;
  if (!user) return false;
  if (pl.owner_id && user.id && pl.owner_id === user.id) return true;
  const ownerNorm = (pl.owner_name || '').trim().toLowerCase();
  if (!ownerNorm) return false;
  const idNorm = (user.id || '').trim().toLowerCase();
  const nameNorm = (user.display_name || '').trim().toLowerCase();
  return (idNorm && ownerNorm === idNorm) || (nameNorm && ownerNorm === nameNorm);
}

function buildContinuationUrisAfter(track) {
  const uris = [track.uri];
  const refUri = state.playNextResumeUri || state.playback.current_track_uri;
  if (state.displayTracks.length > 0) {
    const idx = refUri ? state.displayTracks.findIndex((t) => t.uri === refUri) : -1;
    const start = idx >= 0 ? idx + 1 : 0;
    for (let i = start; i < state.displayTracks.length && uris.length < 60; i++) {
      const nextUri = state.displayTracks[i]?.uri;
      if (nextUri && nextUri !== track.uri) {
        uris.push(nextUri);
      }
    }
  }
  return uris;
}

async function playQueuedTrack(track) {
  if (!track?.uri) return;
  indexTrack(track);
  state.isAdvancingPlayNext = true;
  state.playNextAnchorUri = state.playNextQueue.length > 0 ? track.uri : null;
  try {
    const uris = buildContinuationUrisAfter(track);
    await playTrackUris(uris, 0, 0);
    applyPlaybackState({
      current_track_uri: track.uri,
      current_track_meta: track,
      duration_ms: track.duration_ms || 0,
      position_ms: 0,
      is_playing: true,
    });
    if (els.queuePopover && !els.queuePopover.classList.contains('hidden')) {
      renderQueuePopover();
    }
  } finally {
    window.setTimeout(() => {
      state.isAdvancingPlayNext = false;
    }, 300);
  }
}

async function playNextQueuedItem() {
  if (state.playNextQueue.length === 0) return false;
  const next = state.playNextQueue.shift();
  if (!next?.track) return false;
  await playQueuedTrack(next.track);
  return true;
}

async function playTrackNext(track) {
  if (!track?.uri) return;
  indexTrack(track);
  if (!state.playback.current_track_uri) {
    try {
      await playQueuedTrack(track);
      showToast(`Playing "${track.name}"`);
    } catch (err) {
      showToast(`Playback failed: ${err}`, 'error');
    }
    return;
  }

  if (state.playNextQueue.length === 0) {
    state.playNextAnchorUri = state.playback.current_track_uri;
    state.playNextResumeUri = state.playback.current_track_uri;
  }
  state.playNextQueue.unshift({ id: ++queueEntrySeq, track });
  if (els.queuePopover && !els.queuePopover.classList.contains('hidden')) {
    renderQueuePopover();
  }
  showToast(`Playing "${track.name}" next`);
}

async function addTrackToQueue(track) {
  if (!track?.uri) return;
  indexTrack(track);
  const deviceId = isControllingRemote()
    ? state.playback.remote_device_id
    : sdkPlayer.deviceId || null;

  try {
    await invoke('add_to_queue', { trackUri: track.uri, deviceId });
    state.manualQueue.push({ id: ++queueEntrySeq, track });
    if (els.queuePopover && !els.queuePopover.classList.contains('hidden')) {
      renderQueuePopover();
    }
    showToast(`Added "${track.name}" to queue`);
  } catch (err) {
    showToast(`Could not add to queue: ${err}`, 'error');
  }
}

async function addTrackToPlaylist(playlist, track, { silent = false } = {}) {
  if (!playlist?.id || !track?.uri) return false;
  try {
    await invoke('add_tracks_to_playlist', {
      playlistId: playlist.id,
      uris: [track.uri],
    });
    const listEntry = state.playlists.find((p) => p.id === playlist.id);
    if (listEntry) {
      listEntry.track_count = (listEntry.track_count || 0) + 1;
      if (!listEntry.image_url && track.album_art_url) {
        listEntry.image_url = track.album_art_url;
        listEntry.thumb_url = track.album_thumb_url || track.album_art_url;
      }
    }
    if (state.activePlaylistMeta?.id === playlist.id) {
      state.activePlaylistMeta.track_count = (state.activePlaylistMeta.track_count || 0) + 1;
      if (!state.activePlaylistMeta.image_url && track.album_art_url) {
        state.activePlaylistMeta.image_url = track.album_art_url;
        state.activePlaylistMeta.thumb_url = track.album_thumb_url || track.album_art_url;
      }
    }
    renderSidebarPlaylists();

    if (state.activeView === 'playlist' && state.activePlaylistId === playlist.id) {
      const addedTrack = { ...track, added_at: new Date().toISOString() };
      state.originalTracks = [...state.originalTracks, addedTrack];
      setLoadedTracks(state.originalTracks);
      renderHero(state.activePlaylistMeta, state.displayTracks);
    }

    if (!silent) {
      showToast(`Added "${track.name}" to ${playlist.name}`);
    }
    return true;
  } catch (err) {
    showToast(`${err}`, 'error');
    return false;
  }
}

async function removeTrackFromActivePlaylist(track) {
  const pl = state.activePlaylistMeta;
  if (!track?.uri || state.activeView !== 'playlist' || !isUserEditablePlaylist(pl)) return;

  try {
    await invoke('remove_tracks_from_playlist', {
      playlistId: pl.id,
      uris: [track.uri],
    });
    state.originalTracks = state.originalTracks.filter((t) => t.uri !== track.uri);
    pl.track_count = state.originalTracks.length;
    const listEntry = state.playlists.find((p) => p.id === pl.id);
    if (listEntry) listEntry.track_count = state.originalTracks.length;

    setLoadedTracks(state.originalTracks);
    renderHero(pl, state.displayTracks);
    renderSidebarPlaylists();
    showToast(`Removed "${track.name}" from ${pl.name}`);
  } catch (err) {
    showToast(`${err}`, 'error');
  }
}

function openPlaylistEditorModal({ mode = 'create', playlist = null, pendingTrack = null } = {}) {
  if (!els.playlistEditorModal) return;
  closeTrackContextMenu();
  state.playlistEditorMode = mode;
  state.playlistEditorTarget = playlist;
  state.playlistEditorPendingTrack = pendingTrack;

  const isRename = mode === 'rename' && playlist;
  els.playlistEditorTitle.textContent = isRename ? 'Edit Playlist Details' : 'Create Playlist';
  els.playlistEditorSubtitle.textContent = isRename
    ? 'Update the name or description for this playlist.'
    : pendingTrack
      ? `Create a new playlist and add "${pendingTrack.name}".`
      : 'Give your playlist a name and optional description.';
  els.inputPlaylistName.value = isRename ? playlist.name || '' : '';
  els.inputPlaylistDesc.value = isRename ? playlist.description || '' : '';
  els.playlistPublicRow.classList.toggle('hidden', isRename);
  if (!isRename && els.inputPlaylistPublic) {
    els.inputPlaylistPublic.checked = false;
  }
  els.btnPlaylistEditorSubmit.textContent = isRename ? 'Save Changes' : 'Create';
  els.btnPlaylistEditorSubmit.disabled = false;
  if (els.btnDeletePlaylistFromModal) {
    els.btnDeletePlaylistFromModal.classList.toggle('hidden', !isRename);
  }

  els.playlistEditorModal.classList.remove('hidden');
  window.setTimeout(() => {
    els.inputPlaylistName?.focus();
    els.inputPlaylistName?.select();
  }, 15);
}

function closePlaylistEditorModal() {
  if (!els.playlistEditorModal) return;
  els.playlistEditorModal.classList.add('hidden');
  state.playlistEditorTarget = null;
  state.playlistEditorPendingTrack = null;
}

function openDeletePlaylistModal(playlist) {
  if (!playlist?.id || !els.confirmDeletePlaylistModal) return;
  closeTrackContextMenu();
  closePlaylistEditorModal();
  state.pendingDeletePlaylist = playlist;
  const owned = isUserEditablePlaylist(playlist);
  els.confirmDeletePlaylistTitle.textContent = owned ? 'Delete Playlist?' : 'Remove Playlist?';
  els.confirmDeletePlaylistDesc.textContent = owned
    ? `Remove "${playlist.name}" from your Spotify library?`
    : `Remove "${playlist.name}" from your library?`;
  els.btnConfirmDeletePlaylist.textContent = owned ? 'Delete' : 'Remove';
  els.btnConfirmDeletePlaylist.disabled = false;
  els.confirmDeletePlaylistModal.classList.remove('hidden');
}

function closeDeletePlaylistModal() {
  if (!els.confirmDeletePlaylistModal) return;
  els.confirmDeletePlaylistModal.classList.add('hidden');
  state.pendingDeletePlaylist = null;
}

async function confirmDeletePlaylist() {
  const pl = state.pendingDeletePlaylist;
  if (!pl?.id) return;
  const owned = isUserEditablePlaylist(pl);
  els.btnConfirmDeletePlaylist.disabled = true;
  els.btnConfirmDeletePlaylist.textContent = owned ? 'Deleting...' : 'Removing...';

  try {
    await invoke('delete_playlist', { playlistId: pl.id });
    state.playlists = state.playlists.filter((p) => p.id !== pl.id);
    const wasViewing = state.activeView === 'playlist' && state.activePlaylistId === pl.id;
    closeDeletePlaylistModal();
    renderSidebarPlaylists();
    if (wasViewing) {
      state.activePlaylistId = null;
      state.activePlaylistMeta = null;
      state.originalTracks = [];
      state.displayTracks = [];
      openHomePage();
    } else if (state.activeView === 'home') {
      renderHomePage();
    }
    showToast(owned ? `Deleted "${pl.name}"` : `Removed "${pl.name}" from library`);
  } catch (err) {
    showToast(`${err}`, 'error');
    els.btnConfirmDeletePlaylist.disabled = false;
    els.btnConfirmDeletePlaylist.textContent = owned ? 'Delete' : 'Remove';
  }
}

function openPlaylistContextMenu(playlist, clientX, clientY) {
  if (!els.trackContextMenu || !playlist?.id) return;
  closeQueuePopover();
  if (!els.sortPopover.classList.contains('hidden')) {
    els.sortPopover.classList.add('hidden');
    els.btnSortMenu.setAttribute('aria-expanded', 'false');
  }

  const menu = els.trackContextMenu;
  menu.innerHTML = '';
  const editable = isUserEditablePlaylist(playlist);

  menu.appendChild(
    createContextMenuItem({
      label: 'Play',
      iconSvg:
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.86-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"/></svg>',
      onClick: () => quickPlayPlaylistFromHome(playlist),
    })
  );

  if (editable) {
    menu.appendChild(
      createContextMenuItem({
        label: 'Edit details',
        iconSvg:
          '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',
        onClick: () => openPlaylistEditorModal({ mode: 'rename', playlist }),
      })
    );
  }

  menu.appendChild(
    createContextMenuItem({
      label: 'Copy Spotify Link',
      iconSvg:
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
      onClick: async () => {
        const url = `https://open.spotify.com/playlist/${playlist.id}`;
        try {
          await navigator.clipboard.writeText(url);
          showToast('Spotify link copied');
        } catch {
          showToast('Could not copy link to clipboard', 'error');
        }
      },
    })
  );

  if (!playlist.isLiked && !isAutogeneratedMixPlaylist(playlist)) {
    menu.appendChild(createContextMenuDivider());
    menu.appendChild(
      createContextMenuItem({
        label: editable ? 'Delete playlist' : 'Remove from library',
        danger: true,
        iconSvg:
          '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
        onClick: () => openDeletePlaylistModal(playlist),
      })
    );
  }

  menu.classList.remove('hidden');
  menu.style.left = `${clientX}px`;
  menu.style.top = `${clientY}px`;
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  menu.style.left = `${Math.round(Math.max(pad, Math.min(clientX, window.innerWidth - rect.width - pad)))}px`;
  menu.style.top = `${Math.round(Math.max(pad, Math.min(clientY, window.innerHeight - rect.height - pad)))}px`;
}

async function handlePlaylistEditorSubmit(e) {
  e.preventDefault();
  const name = els.inputPlaylistName.value.trim();
  const description = els.inputPlaylistDesc.value.trim();
  if (!name) {
    els.inputPlaylistName.focus();
    return;
  }

  const mode = state.playlistEditorMode;
  const targetPl = state.playlistEditorTarget;
  const pendingTrack = state.playlistEditorPendingTrack;

  els.btnPlaylistEditorSubmit.disabled = true;
  els.btnPlaylistEditorSubmit.textContent = mode === 'rename' ? 'Saving...' : 'Creating...';

  try {
    if (mode === 'rename' && targetPl?.id) {
      await invoke('rename_playlist', {
        playlistId: targetPl.id,
        name,
        description,
      });
      const entry = state.playlists.find((p) => p.id === targetPl.id);
      if (entry) {
        entry.name = name;
        entry.description = description;
      }
      if (state.activePlaylistMeta?.id === targetPl.id) {
        state.activePlaylistMeta.name = name;
        state.activePlaylistMeta.description = description;
        renderHero(state.activePlaylistMeta, state.displayTracks);
      }
      renderSidebarPlaylists();
      if (state.activeView === 'home') renderHomePage();
      closePlaylistEditorModal();
      showToast(`Updated "${name}"`);
    } else {
      const isPublic = Boolean(els.inputPlaylistPublic?.checked);
      const created = await invoke('create_playlist', {
        name,
        description,
        isPublic,
      });
      if (created?.id) {
        state.playlists = [created, ...state.playlists.filter((p) => p.id !== created.id)];
        renderSidebarPlaylists();
        if (state.activeView === 'home') renderHomePage();

        closePlaylistEditorModal();
        if (pendingTrack?.uri) {
          const added = await addTrackToPlaylist(created, pendingTrack, { silent: true });
          if (added) {
            showToast(`Created "${created.name}" and added "${pendingTrack.name}"`);
          }
        } else {
          showToast(`Created "${created.name}"`);
          await selectPlaylist(created.id, false);
        }
      } else {
        closePlaylistEditorModal();
      }
    }
  } catch (err) {
    showToast(`${err}`, 'error');
    els.btnPlaylistEditorSubmit.disabled = false;
    els.btnPlaylistEditorSubmit.textContent = mode === 'rename' ? 'Save Changes' : 'Create';
  }
}

function closeTrackContextMenu() {
  if (!els.trackContextMenu) return;
  els.trackContextMenu.classList.add('hidden');
  els.trackContextMenu.innerHTML = '';
}

function resolveTrackFromContextTarget(target) {
  const row = target.closest('.track-row[data-uri]');
  if (row) {
    const uri = row.dataset.uri;
    const isPlaylistRow = row.classList.contains('virtual-row') && state.activeView === 'playlist';
    let track = null;
    if (isPlaylistRow && row.dataset.index !== undefined) {
      track = state.displayTracks[Number(row.dataset.index)] || null;
    }
    if (!track && uri) {
      track = state.trackIndexByUri.get(uri) || null;
    }
    if (track) {
      return {
        track,
        playlistId: isPlaylistRow ? state.activePlaylistId : null,
      };
    }
  }

  if (target.closest('.player-now')) {
    const uri = state.playback.current_track_uri;
    const track = uri ? state.trackIndexByUri.get(uri) || state.playback.current_track_meta : null;
    if (track?.uri) {
      return { track, playlistId: null };
    }
  }

  return null;
}

function createContextMenuItem({ label, iconSvg, danger = false, chevron = false, onClick }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.role = 'menuitem';
  btn.className = `context-menu-item${danger ? ' danger' : ''}`;
  btn.innerHTML = `
    <span class="context-menu-icon">${iconSvg}</span>
    <span class="context-menu-label">${escapeHtml(label)}</span>
    ${chevron ? '<span class="context-menu-chevron" aria-hidden="true">▸</span>' : ''}
  `;
  if (onClick) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTrackContextMenu();
      onClick();
    });
  }
  return btn;
}

function createContextMenuDivider() {
  const div = document.createElement('div');
  div.className = 'context-menu-divider';
  div.setAttribute('role', 'separator');
  return div;
}

function openTrackContextMenu(track, clientX, clientY, context = {}) {
  if (!els.trackContextMenu || !track?.uri) return;
  closeQueuePopover();
  closeDevicesPopover();
  if (!els.sortPopover.classList.contains('hidden')) {
    els.sortPopover.classList.add('hidden');
    els.btnSortMenu.setAttribute('aria-expanded', 'false');
  }

  const menu = els.trackContextMenu;
  menu.innerHTML = '';

  const liked = isTrackLiked(track.uri);
  const canRemoveFromCurrent =
    context.playlistId &&
    context.playlistId !== 'liked' &&
    state.activePlaylistMeta?.id === context.playlistId &&
    isUserEditablePlaylist(state.activePlaylistMeta);

  // 1. Playback queue actions
  menu.appendChild(
    createContextMenuItem({
      label: 'Play Next',
      iconSvg:
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>',
      onClick: () => playTrackNext(track),
    })
  );
  menu.appendChild(
    createContextMenuItem({
      label: 'Add to Queue',
      iconSvg:
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="15" y2="18"/><line x1="19" y1="15" x2="19" y2="21"/><line x1="16" y1="18" x2="22" y2="18"/><circle cx="3.5" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r="1" fill="currentColor" stroke="none"/></svg>',
      onClick: () => addTrackToQueue(track),
    })
  );

  menu.appendChild(createContextMenuDivider());

  // 2. Add to Playlist submenu
  const subWrap = document.createElement('div');
  subWrap.className = 'context-submenu-wrap';
  const subTrigger = createContextMenuItem({
    label: 'Add to Playlist',
    iconSvg:
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    chevron: true,
  });
  subTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    subWrap.classList.toggle('is-open');
  });

  const submenu = document.createElement('div');
  submenu.className = 'context-submenu';
  submenu.setAttribute('role', 'menu');

  submenu.appendChild(
    createContextMenuItem({
      label: 'New Playlist...',
      iconSvg:
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
      onClick: () => openPlaylistEditorModal({ mode: 'create', pendingTrack: track }),
    })
  );

  const editablePlaylists = state.playlists.filter(isUserEditablePlaylist);
  if (editablePlaylists.length > 0) {
    submenu.appendChild(createContextMenuDivider());
    for (const pl of editablePlaylists) {
      const plBtn = document.createElement('button');
      plBtn.type = 'button';
      plBtn.role = 'menuitem';
      plBtn.className = 'context-menu-item context-submenu-pl';
      plBtn.innerHTML = `<span class="context-menu-label">${escapeHtml(pl.name)}</span>`;
      plBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTrackContextMenu();
        addTrackToPlaylist(pl, track);
      });
      submenu.appendChild(plBtn);
    }
  } else {
    const empty = document.createElement('div');
    empty.className = 'context-submenu-empty';
    empty.textContent = 'No editable playlists yet';
    submenu.appendChild(empty);
  }

  subWrap.append(subTrigger, submenu);
  menu.appendChild(subWrap);

  if (canRemoveFromCurrent) {
    menu.appendChild(
      createContextMenuItem({
        label: 'Remove from this playlist',
        danger: true,
        iconSvg:
          '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
        onClick: () => removeTrackFromActivePlaylist(track),
      })
    );
  }

  menu.appendChild(
    createContextMenuItem({
      label: liked ? 'Remove from Liked Songs' : 'Save to Liked Songs',
      iconSvg: liked
        ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>'
        : '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
      onClick: () => toggleTrackLikeLocal(track),
    })
  );

  menu.appendChild(createContextMenuDivider());

  // 3. Navigation & Link actions
  const primaryArtistId = Array.isArray(track.artist_ids) ? track.artist_ids[0] : null;
  if (primaryArtistId) {
    menu.appendChild(
      createContextMenuItem({
        label: 'Go to Artist',
        iconSvg:
          '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
        onClick: () => openArtistPage(primaryArtistId),
      })
    );
  }
  if (track.album_id) {
    menu.appendChild(
      createContextMenuItem({
        label: 'Go to Album',
        iconSvg:
          '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>',
        onClick: () => openAlbumPage(track.album_id),
      })
    );
  }

  menu.appendChild(
    createContextMenuItem({
      label: 'Copy Spotify Link',
      iconSvg:
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
      onClick: async () => {
        const trackId = track.uri.startsWith('spotify:track:')
          ? track.uri.slice('spotify:track:'.length)
          : track.id || '';
        const url = trackId ? `https://open.spotify.com/track/${trackId}` : track.uri;
        try {
          await navigator.clipboard.writeText(url);
          showToast('Spotify link copied');
        } catch {
          showToast('Could not copy link to clipboard', 'error');
        }
      },
    })
  );

  // Position and clamp inside viewport
  menu.classList.remove('hidden');
  menu.style.left = `${clientX}px`;
  menu.style.top = `${clientY}px`;
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  const clampedX = Math.max(pad, Math.min(clientX, window.innerWidth - rect.width - pad));
  const clampedY = Math.max(pad, Math.min(clientY, window.innerHeight - rect.height - pad));
  menu.style.left = `${Math.round(clampedX)}px`;
  menu.style.top = `${Math.round(clampedY)}px`;

  // Flip submenu left or upward if near viewport edges
  const finalRect = menu.getBoundingClientRect();
  submenu.classList.toggle('flip-left', finalRect.right + 230 > window.innerWidth - pad);
  submenu.classList.toggle('flip-up', finalRect.bottom + 140 > window.innerHeight - pad);
}

function renderQueuePopover() {
  if (!els.queuePopoverBody) return;
  document.querySelectorAll('#queue-popover [data-queue-tab]').forEach((btn) => {
    const active = btn.dataset.queueTab === state.queueTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  els.queuePopoverBody.innerHTML = '';
  const frag = document.createDocumentFragment();

  const curUri = state.playback.current_track_uri;
  const curTrack = curUri ? state.trackIndexByUri.get(curUri) || state.playback.current_track_meta : null;

  if (state.queueTab === 'history') {
    const historyItems = state.playHistory || [];
    const head = document.createElement('div');
    head.className = 'queue-section-head';
    const lbl = document.createElement('span');
    lbl.className = 'queue-section-label';
    lbl.textContent = historyItems.length > 0 ? `Recently Played (${historyItems.length})` : 'Recently Played';
    head.appendChild(lbl);
    if (historyItems.length > 0) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'queue-clear-btn';
      clearBtn.textContent = 'Clear';
      clearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.playHistory = [];
        savePlayHistoryToStorage();
        renderQueuePopover();
      });
      head.appendChild(clearBtn);
    }
    frag.appendChild(head);

    if (historyItems.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-hint';
      empty.style.padding = '18px 10px';
      empty.textContent = 'Tracks you play will show up here so you can jump back anytime.';
      frag.appendChild(empty);
    } else {
      for (const item of historyItems) {
        const isNow = Boolean(curUri && item.uri === curUri);
        frag.appendChild(
          buildQueueRow(item, -1, isNow, {
            rightText: isNow ? 'Playing' : formatTimeAgoShort(item.played_at),
            onPlay: async () => {
              if (isNow) {
                await smartTogglePlay().catch(() => {});
              } else {
                await playQueuedTrack(item);
              }
            },
          })
        );
      }
    }

    els.queuePopoverBody.appendChild(frag);
    return;
  }

  if (curTrack) {
    const lbl = document.createElement('div');
    lbl.className = 'queue-section-label';
    lbl.textContent = 'Now Playing';
    frag.appendChild(lbl);
    frag.appendChild(buildQueueRow(curTrack, -1, true));
  }

  const totalQueued = state.playNextQueue.length + state.manualQueue.length;
  if (totalQueued > 0) {
    const head = document.createElement('div');
    head.className = 'queue-section-head';
    const qLbl = document.createElement('span');
    qLbl.className = 'queue-section-label';
    qLbl.textContent = `Queued (${totalQueued})`;
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'queue-clear-btn';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.playNextQueue = [];
      state.manualQueue = [];
      state.playNextAnchorUri = null;
      state.playNextResumeUri = null;
      renderQueuePopover();
    });
    head.append(qLbl, clearBtn);
    frag.appendChild(head);

    for (const item of state.playNextQueue) {
      frag.appendChild(
        buildQueueRow(item.track, -1, false, {
          badge: 'Next',
          onPlay: async () => {
            state.playNextQueue = state.playNextQueue.filter((q) => q.id !== item.id);
            await playQueuedTrack(item.track);
          },
          onRemove: () => {
            state.playNextQueue = state.playNextQueue.filter((q) => q.id !== item.id);
            if (state.playNextQueue.length === 0) {
              state.playNextAnchorUri = null;
              state.playNextResumeUri = null;
            }
            renderQueuePopover();
          },
        })
      );
    }

    for (const item of state.manualQueue) {
      frag.appendChild(
        buildQueueRow(item.track, -1, false, {
          onPlay: async () => {
            state.manualQueue = state.manualQueue.filter((q) => q.id !== item.id);
            await playQueuedTrack(item.track);
          },
          onRemove: () => {
            state.manualQueue = state.manualQueue.filter((q) => q.id !== item.id);
            renderQueuePopover();
          },
        })
      );
    }
  }

  const upcoming = [];
  const seenUpcoming = new Set();
  const pushUpcoming = (entry) => {
    if (!entry?.track?.uri || seenUpcoming.has(entry.track.uri) || upcoming.length >= 12) return;
    seenUpcoming.add(entry.track.uri);
    upcoming.push(entry);
  };

  const sdkNext = Array.isArray(state.playback.sdk_next_tracks) ? state.playback.sdk_next_tracks : [];
  const playingUris = Array.isArray(state.playingQueueUris) ? state.playingQueueUris : [];
  const playingIdx = curUri ? playingUris.indexOf(curUri) : -1;

  // 1. Always prioritize Spotify SDK's true next_tracks first when Spotify shuffle is on or
  //    when the current track didn't originate from our tracked playingQueueUris.
  if (sdkNext.length > 0 && (state.playbackShuffle || playingIdx < 0)) {
    sdkNext.forEach((track, sdkIdx) => pushUpcoming({ track, sdkIdx }));
  }

  // 2. Follow with the active playback queue (works even after navigating back to Home / another view)
  if (playingIdx >= 0 && !state.playbackShuffle) {
    for (let i = playingIdx + 1; i < playingUris.length && upcoming.length < 12; i++) {
      const t = state.trackIndexByUri.get(playingUris[i]);
      if (t) pushUpcoming({ track: t, queueIdx: i });
    }
  }

  // 3. Fallback to currently open playlist displayTracks if active queue wasn't populated
  if (upcoming.length === 0 && state.displayTracks.length > 0) {
    const curIdx = curUri ? state.displayTracks.findIndex((t) => t.uri === curUri) : -1;
    if (curIdx >= 0) {
      for (let i = curIdx + 1; i < state.displayTracks.length && upcoming.length < 12; i++) {
        pushUpcoming({ track: state.displayTracks[i], displayIdx: i });
      }
    } else if (!curUri) {
      for (let i = 0; i < Math.min(12, state.displayTracks.length); i++) {
        pushUpcoming({ track: state.displayTracks[i], displayIdx: i });
      }
    }
  }

  // 4. Final fallback: any remaining SDK next_tracks (e.g. playback started on phone / external playlist)
  if (upcoming.length === 0 && sdkNext.length > 0) {
    sdkNext.forEach((track, sdkIdx) => pushUpcoming({ track, sdkIdx }));
  }

  const nextLbl = document.createElement('div');
  nextLbl.className = 'queue-section-label';
  nextLbl.textContent =
    totalQueued > 0
      ? upcoming.length > 0
        ? `Next in Playlist (${upcoming.length})`
        : 'Next in Playlist'
      : upcoming.length > 0
        ? `Up Next (${upcoming.length})`
        : 'Up Next';
  frag.appendChild(nextLbl);

  if (upcoming.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.style.padding = '16px 10px';
    empty.textContent = 'Right-click any track to Play Next or Add to Queue.';
    frag.appendChild(empty);
  } else {
    for (const item of upcoming) {
      if (typeof item.displayIdx === 'number' && item.displayIdx >= 0) {
        frag.appendChild(buildQueueRow(item.track, item.displayIdx, false));
      } else if (typeof item.queueIdx === 'number' && item.queueIdx >= 0) {
        frag.appendChild(
          buildQueueRow(item.track, -1, false, {
            onPlay: async () => {
              await playTrackUris(state.playingQueueUris, item.queueIdx, 0);
              renderQueuePopover();
            },
          })
        );
      } else {
        frag.appendChild(
          buildQueueRow(item.track, -1, false, {
            onPlay: async () => {
              if (item.sdkIdx === 0) {
                await smartNextTrack().catch(() => {});
              } else {
                await playQueuedTrack(item.track);
              }
              renderQueuePopover();
            },
          })
        );
      }
    }
  }

  els.queuePopoverBody.appendChild(frag);
}

function buildQueueRow(track, displayIdx, isNow, opts = {}) {
  const row = document.createElement('div');
  row.className = `queue-row${isNow ? ' is-now' : ''}`;
  row.setAttribute('role', 'button');
  row.tabIndex = 0;

  const art = document.createElement('div');
  art.className = 'queue-row-art';
  const thumb = toSmallThumb(track.album_thumb_url || track.album_art_url);
  if (thumb) {
    const img = document.createElement('img');
    img.src = thumb;
    img.loading = 'lazy';
    img.alt = '';
    art.appendChild(img);
  } else {
    art.textContent = '♪';
  }

  const meta = document.createElement('div');
  meta.className = 'queue-row-meta';
  const title = document.createElement('div');
  title.className = 'queue-row-title';
  title.textContent = track.name || 'Untitled';
  const artist = document.createElement('div');
  artist.className = 'queue-row-artist';
  artist.textContent = (track.artists || []).join(', ');
  meta.append(title, artist);

  row.append(art, meta);

  if (opts.badge) {
    const badge = document.createElement('span');
    badge.className = 'queue-badge';
    badge.textContent = opts.badge;
    row.appendChild(badge);
  }

  if (opts.onRemove) {
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'queue-row-remove';
    removeBtn.setAttribute('aria-label', 'Remove from queue');
    removeBtn.textContent = '✕';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      opts.onRemove();
    });
    row.appendChild(removeBtn);
  } else {
    const dur = document.createElement('span');
    dur.className = 'queue-row-dur';
    dur.textContent = opts.rightText !== undefined ? opts.rightText : formatDuration(track.duration_ms || 0);
    row.appendChild(dur);
  }

  row.addEventListener('contextmenu', (e) => {
    if (!track?.uri) return;
    e.preventDefault();
    e.stopPropagation();
    openTrackContextMenu(track, e.clientX, e.clientY, { canRemoveFromCurrent: false });
  });

  row.addEventListener('click', async () => {
    if (opts.onPlay) {
      await opts.onPlay();
    } else if (isNow) {
      await smartTogglePlay().catch(() => {});
    } else if (displayIdx >= 0) {
      await playFromDisplayIndex(displayIdx);
      renderQueuePopover();
    }
  });
  return row;
}

function renderProgress() {
  if (state.isMiniMode) {
    renderMiniPillProgress();
    return;
  }
  const dur = state.playback.duration_ms || 0;
  const pos = Math.min(state.playback.position_ms || 0, dur);
  els.timeElapsed.textContent = formatDuration(pos);
  els.timeTotal.textContent = formatDuration(dur);
  if (!state.isSeeking) {
    const maxVal = Math.max(dur, 1);
    els.seekSlider.max = String(maxVal);
    els.seekSlider.value = String(pos);
    setRangeFill(els.seekSlider, pos, maxVal);
  }
  renderMiniPillProgress();
}

let lastMiniArtUrl = null;
let lastMiniProgressPct = -1;

function renderMiniPillPlayState() {
  if (!els.miniIconPlay || !els.miniIconPause) return;
  const playing = Boolean(state.playback.is_playing);
  els.miniIconPlay.classList.toggle('hidden', playing);
  els.miniIconPause.classList.toggle('hidden', !playing);
}

function renderMiniPillProgress() {
  if (!state.isMiniMode || !els.miniProgressFill) return;
  const dur = state.playback.duration_ms || 0;
  const pos = Math.min(state.playback.position_ms || 0, dur);
  const ratio = dur > 0 ? Math.max(0, Math.min(1, pos / dur)) : 0;
  // Quantize to ~120 steps (~1px on the 158px pill) so sub-pixel changes never trigger DWM repaints
  const quantized = Math.round(ratio * 120) / 120;
  if (quantized === lastMiniProgressPct) return;
  lastMiniProgressPct = quantized;
  els.miniProgressFill.style.transform = `scaleX(${quantized})`;
}

// Study Timer controller for Floating Mini-Pill Mode (wall-clock accurate, 0% CPU when paused)
const studyTimer = {
  running: false,
  startedAt: 0,
  elapsedMs: 0,
  done: false,
  tickId: null,
  doneTimeoutId: null,
};

function getStudyTimerElapsedMs() {
  return studyTimer.elapsedMs + (studyTimer.running ? Math.max(0, Date.now() - studyTimer.startedAt) : 0);
}

function getStudyTimerTargetMs() {
  return Math.max(1, state.studyTimerMins || 25) * 60 * 1000;
}

function formatStudyClock(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function playStudyCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 1046.5, start: 0.0, dur: 0.32 }, // C6
      { freq: 1318.5, start: 0.16, dur: 0.45 }, // E6
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.11, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
    window.setTimeout(() => ctx.close().catch(() => {}), 900);
  } catch {
    // Ignore audio context errors
  }
}

function stopStudyTimerIntervals() {
  if (studyTimer.tickId !== null) {
    window.clearInterval(studyTimer.tickId);
    studyTimer.tickId = null;
  }
  if (studyTimer.doneTimeoutId !== null) {
    window.clearTimeout(studyTimer.doneTimeoutId);
    studyTimer.doneTimeoutId = null;
  }
}

function completeStudyCountdown() {
  studyTimer.running = false;
  studyTimer.elapsedMs = getStudyTimerTargetMs();
  studyTimer.done = true;
  stopStudyTimerIntervals();
  renderStudyTimerUi();
  playStudyCompletionChime();
  if (!state.isMiniMode) {
    showToast('Study timer finished!');
  }
}

function syncStudyTimerSchedules() {
  stopStudyTimerIntervals();
  if (!studyTimer.running) return;

  if (state.studyTimerMode === 'countdown') {
    const remainingMs = getStudyTimerTargetMs() - getStudyTimerElapsedMs();
    if (remainingMs <= 0) {
      completeStudyCountdown();
      return;
    }
    studyTimer.doneTimeoutId = window.setTimeout(completeStudyCountdown, remainingMs + 20);
  }

  // Only tick DOM text every 1s while the Mini Pill study timer is actually visible
  if (state.isMiniMode && state.miniStudyTimer) {
    studyTimer.tickId = window.setInterval(() => {
      if (!studyTimer.running || !state.isMiniMode || !state.miniStudyTimer) {
        if (studyTimer.tickId !== null) {
          window.clearInterval(studyTimer.tickId);
          studyTimer.tickId = null;
        }
        return;
      }
      renderStudyTimerUi();
    }, 1000);
  }
}

function renderStudyTimerUi() {
  const isCountdown = state.studyTimerMode === 'countdown';
  const elapsed = getStudyTimerElapsedMs();
  let displayMs = elapsed;
  if (isCountdown) {
    displayMs = Math.max(0, getStudyTimerTargetMs() - elapsed);
    if (studyTimer.running && displayMs <= 0) {
      completeStudyCountdown();
      return;
    }
  }
  if (els.miniTimerDisplay) {
    els.miniTimerDisplay.textContent = isCountdown
      ? formatStudyClock(displayMs)
      : formatStudyClock(Math.floor(displayMs / 1000) * 1000);
    els.miniTimerDisplay.classList.toggle('is-timer-done', Boolean(studyTimer.done));
  }
  if (els.miniTimerIconPlay) els.miniTimerIconPlay.classList.toggle('hidden', studyTimer.running);
  if (els.miniTimerIconPause) els.miniTimerIconPause.classList.toggle('hidden', !studyTimer.running);
  if (els.miniTimerToggle) {
    els.miniTimerToggle.title = studyTimer.running ? 'Pause timer' : 'Start timer';
    els.miniTimerToggle.setAttribute('aria-label', studyTimer.running ? 'Pause study timer' : 'Start study timer');
  }
}

function toggleStudyTimer() {
  if (studyTimer.running) {
    studyTimer.elapsedMs = getStudyTimerElapsedMs();
    studyTimer.running = false;
    stopStudyTimerIntervals();
  } else {
    if (studyTimer.done) {
      studyTimer.elapsedMs = 0;
      studyTimer.done = false;
    }
    studyTimer.startedAt = Date.now();
    studyTimer.running = true;
    syncStudyTimerSchedules();
  }
  renderStudyTimerUi();
}

function resetStudyTimer() {
  studyTimer.running = false;
  studyTimer.elapsedMs = 0;
  studyTimer.startedAt = 0;
  studyTimer.done = false;
  stopStudyTimerIntervals();
  renderStudyTimerUi();
}

function applyMiniStudyTimerMode(enabled) {
  state.miniStudyTimer = Boolean(enabled);
  localStorage.setItem('eurydice_mini_study_timer', String(state.miniStudyTimer));
  document.body.classList.toggle('is-mini-timer-mode', state.miniStudyTimer);
  const cfg = document.getElementById('mini-timer-config');
  if (cfg) cfg.classList.toggle('hidden', !state.miniStudyTimer);
  renderStudyTimerPresetUi();
  renderStudyTimerUi();
  syncStudyTimerSchedules();
}

function renderStudyTimerPresetUi() {
  const isStopwatch = state.studyTimerMode === 'stopwatch';
  document.querySelectorAll('#mini-timer-config [data-study-preset]').forEach((btn) => {
    const val = btn.dataset.studyPreset;
    const active = isStopwatch
      ? val === 'stopwatch'
      : val !== 'stopwatch' && Number(val) === state.studyTimerMins;
    btn.classList.toggle('active', active);
  });
  const minsInput = document.getElementById('input-study-mins');
  if (minsInput && document.activeElement !== minsInput) {
    minsInput.value = String(state.studyTimerMins);
  }
}

function renderMiniPillMeta() {
  if (!els.miniPill) return;
  const uri = state.playback.current_track_uri;
  els.miniPill.classList.toggle('is-empty', !uri);
  if (!uri) {
    if (els.miniTitle) els.miniTitle.textContent = 'Nothing playing';
    if (els.miniArtist) els.miniArtist.textContent = 'Select a track in Eurydice';
    if (els.miniTimerSong) els.miniTimerSong.textContent = '';
    if (els.miniTimerArtist) els.miniTimerArtist.textContent = '';
    if (els.miniArt) {
      els.miniArt.style.backgroundImage = '';
      els.miniArt.classList.remove('has-cover');
    }
    lastMiniArtUrl = null;
    return;
  }

  const track = state.trackIndexByUri.get(uri) || state.playback.current_track_meta;
  if (!track) {
    if (els.miniTitle) els.miniTitle.textContent = 'Playing via Spotify Connect';
    if (els.miniArtist) els.miniArtist.textContent = '';
    if (els.miniTimerSong) els.miniTimerSong.textContent = 'Spotify Connect';
    if (els.miniTimerArtist) els.miniTimerArtist.textContent = '';
    return;
  }

  const titleText = track.name || 'Unknown track';
  const artistText = Array.isArray(track.artists) ? track.artists.join(', ') : '';
  if (els.miniTitle) els.miniTitle.textContent = titleText;
  if (els.miniArtist) els.miniArtist.textContent = artistText;
  if (els.miniTimerSong) els.miniTimerSong.textContent = titleText;
  if (els.miniTimerArtist) els.miniTimerArtist.textContent = artistText;

  const nextArtUrl = track.album_art_url || track.album_thumb_url || null;
  const resolvedMiniArt = nextArtUrl
    ? resolveCoverUrl(nextArtUrl, 'card', track.album_thumb_url)
    : null;
  if (els.miniArt && resolvedMiniArt !== lastMiniArtUrl) {
    lastMiniArtUrl = resolvedMiniArt;
    if (resolvedMiniArt) {
      els.miniArt.style.backgroundImage = formatCssUrl(resolvedMiniArt);
      els.miniArt.classList.add('has-cover');
    } else {
      els.miniArt.style.backgroundImage = '';
      els.miniArt.classList.remove('has-cover');
    }
  }
}

async function setMiniMode(enabled) {
  if (els.appShell.classList.contains('hidden')) return;
  if (!IS_TAURI) {
    if (enabled) showDesktopOnlyToast('Mini-Player Pill Mode');
    return;
  }
  const next = Boolean(enabled);
  if (next === state.isMiniMode) return;

  closeTrackContextMenu();
  closeQueuePopover();
  closeDevicesPopover();
  closeSleepTimerPopover();
  closeAllDrawers();

  state.isMiniMode = next;
  document.body.classList.toggle('is-mini-mode', next);
  els.miniPill?.classList.toggle('hidden', !next);

  if (next) {
    // Apply the same aggressive DOM, bitmap & cache cleanup as Minimized Hibernate
    // so Floating Pill Mode runs ultra-lean (Rust also runs Win32 working-set trimming).
    resetFastScrollMorph();
    clearTrackRowPool();
    disconnectCardArtObserver();
    disconnectDiscogObserver();
    if (els.homeContent) els.homeContent.innerHTML = '';
    if (els.moodsContent) els.moodsContent.innerHTML = '';
    if (els.trackList) els.trackList.innerHTML = '';
    state.virtualRangeKey = '';
    if (els.artistContent) els.artistContent.innerHTML = '';
    if (els.discographyContent) els.discographyContent.innerHTML = '';
    if (els.albumContent) els.albumContent.innerHTML = '';
    if (els.searchResultsArea) els.searchResultsArea.innerHTML = '';
    if (els.playlistList) els.playlistList.innerHTML = '';
    if (els.heroCover) els.heroCover.innerHTML = '';
    if (els.nowArt) els.nowArt.innerHTML = '';
    lastNowArtUrl = null;
    stopLyricsSyncTimer();
    lyricsController?.clear();
    lyricsLoadedUri = null;
    clearPageAmbient(els.lyricsView);
    clearPageAmbient(els.playlistView, els.playlistHero);
    clearPageAmbient(els.albumView);
    clearPageAmbient(els.artistView);
    if (els.discographyView) clearPageAmbient(els.discographyView);
    setShellVoidAmbient();
    ambientBannerSeq++;

    const activeUri = state.playback.current_track_uri;
    const activeTrack = activeUri ? state.trackIndexByUri.get(activeUri) : null;
    state.trackIndexByUri.clear();
    if (activeUri && activeTrack) state.trackIndexByUri.set(activeUri, activeTrack);
    state.serverLikedTracks = [];
    preblurCache.clear();
    discogAlbumCache.clear();

    renderMiniPillMeta();
    renderMiniPillPlayState();
    renderStudyTimerUi();
    syncStudyTimerSchedules();
    lastMiniProgressPct = -1;
    renderMiniPillProgress();
    startProgressTicker();
    clearActiveIdleTrim();
    await invoke('window_set_mini_mode', { enabled: true }).catch(() => {});
  } else {
    syncStudyTimerSchedules();
    await invoke('window_set_mini_mode', { enabled: false }).catch(() => {});
    // Force full restore of the unmounted active view + sidebar
    state.isHibernated = true;
    exitBackgroundHibernate();
    updateViewVisibility();
    renderNowPlayingMeta();
    renderProgress();
  }
}

function toggleMiniMode() {
  return setMiniMode(!state.isMiniMode);
}

async function minimizeFromMiniMode() {
  if (!IS_TAURI || !state.isMiniMode) return;
  closeTrackContextMenu();
  closeQueuePopover();
  closeDevicesPopover();
  closeSleepTimerPopover();
  closeAllDrawers();
  state.isMiniMode = false;
  state.isHibernated = true;
  syncStudyTimerSchedules();
  stopProgressTicker();
  stopRemotePlaybackPoll();
  stopLyricsSyncTimer();
  // Keep `is-mini-mode` active until Windows minimizes so DWM captures the clean Pill
  // preview instead of a squished 158x60 frame of the full-window top bar.
  await invoke('window_minimize_from_mini_mode').catch(() => {});
  window.setTimeout(() => {
    if (!state.isMiniMode && state.isHibernated) {
      document.body.classList.remove('is-mini-mode');
      els.miniPill?.classList.add('hidden');
    }
  }, 250);
}

const NOW_ART_EMPTY_HTML = `<span class="now-art-empty" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3.4c2.4 0 2.6 2.1 1.6 4.7C4.8 11.4 4.1 14 5.4 17c1.2 2.7 3.8 4 6.6 4s5.4-1.3 6.6-4c1.3-3 .6-5.6-.7-8.9-1-2.6-.8-4.7 1.6-4.7"/><line x1="8.7" y1="8.6" x2="8.7" y2="15.6" stroke-width="1.8"/><line x1="12" y1="6.8" x2="12" y2="17.0" stroke-width="1.8"/><line x1="15.3" y1="8.6" x2="15.3" y2="15.6" stroke-width="1.8"/></svg></span>`;

function renderNowPlayingMeta() {
  if (state.isMiniMode) {
    renderMiniPillMeta();
    return;
  }
  if (state.isHibernated) {
    return;
  }
  const uri = state.playback.current_track_uri;
  if (els.playerBar) {
    els.playerBar.classList.toggle('is-empty', !uri);
  }
  if (!uri) {
    if (els.nowArt && !els.nowArt.querySelector('.now-art-empty')) {
      els.nowArt.innerHTML = NOW_ART_EMPTY_HTML;
    }
    lastNowArtUrl = null;
    renderMiniPillMeta();
    return;
  }
  const track = state.trackIndexByUri.get(uri) || state.playback.current_track_meta;
  if (!track) {
    els.nowTitle.textContent = 'Playing via Spotify Connect';
    els.nowArtist.textContent = uri;
    return;
  }
  const albumId = track.album_id || state.playback.current_track_meta?.album_id || null;
  els.nowTitle.textContent = track.name;
  els.nowTitle.classList.toggle('clickable', Boolean(albumId));
  els.nowTitle.dataset.albumId = albumId || '';
  els.nowArt.classList.toggle('clickable', Boolean(albumId));
  els.nowArt.dataset.albumId = albumId || '';

  els.nowArtist.innerHTML = '';
  const artistIds =
    Array.isArray(track.artist_ids) && track.artist_ids.length > 0
      ? track.artist_ids
      : state.playback.current_track_meta?.artist_ids || [];
  if (artistIds.length > 0) {
    appendArtistLinks(els.nowArtist, track.artists || [], artistIds);
  } else {
    els.nowArtist.textContent = (track.artists || []).join(', ');
  }
  const nextArtUrl = track.album_art_url || null;
  const resolvedNowArt = nextArtUrl
    ? resolveCoverUrl(nextArtUrl, 'now', track.album_thumb_url)
    : null;
  if (resolvedNowArt !== lastNowArtUrl || (resolvedNowArt && els.nowArt.childElementCount === 0)) {
    lastNowArtUrl = resolvedNowArt;
    els.nowArt.innerHTML = '';
    if (resolvedNowArt) {
      const img = document.createElement('img');
      img.src = resolvedNowArt;
      img.alt = '';
      els.nowArt.appendChild(img);
      if (state.ambientEffects) {
        const seq = ++nowTintSeq;
        const applyPalette = (pal) => {
          if (seq !== nowTintSeq || state.isHibernated || !state.ambientEffects) return;
          if (pal && els.appShell) {
            els.appShell.style.setProperty('--now-tint-a', pal.rgbA);
            els.appShell.style.setProperty('--now-tint-b', pal.rgbB);
            els.playerBar?.classList.add('has-now-tint');
          } else if (els.appShell) {
            els.appShell.style.removeProperty('--now-tint-a');
            els.appShell.style.removeProperty('--now-tint-b');
            els.playerBar?.classList.remove('has-now-tint');
          }
        };
        const cachedPal = getCachedPreblur(nextArtUrl, 'now-tint');
        if (cachedPal) applyPalette(cachedPal);
        else extractNowPlayingPalette(nextArtUrl).then(applyPalette);
      }
    } else {
      els.nowArt.innerHTML = NOW_ART_EMPTY_HTML;
      nowTintSeq++;
      els.appShell?.style.removeProperty('--now-tint-a');
      els.appShell?.style.removeProperty('--now-tint-b');
      els.playerBar?.classList.remove('has-now-tint');
    }
  }
  if (els.btnNowLike) {
    els.btnNowLike.classList.remove('hidden');
    els.btnNowLike.dataset.likeUri = uri;
    applyLikeButtonState(els.btnNowLike, uri);
  }
  if (state.activeView === 'lyrics') {
    renderNowPlayingStage();
  }
  renderMiniPillMeta();
}

function bindEvents() {
  els.inputRedirectPort.addEventListener('input', () => {
    const port = els.inputRedirectPort.value || '43821';
    els.setupRedirectUri.textContent = `http://127.0.0.1:${port}/callback`;
  });

  document.getElementById('btn-enter-demo')?.addEventListener('click', () => {
    enterDemoMode().catch((err) => showToast(`Demo error: ${err}`, 'error'));
  });

  document.getElementById('btn-open-spotify-dashboard')?.addEventListener('click', async () => {
    try {
      await invoke('open_external_url', { url: 'https://developer.spotify.com/dashboard' });
    } catch (err) {
      showToast(`${err}`, 'error');
    }
  });

  els.btnCopyRedirect.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.setupRedirectUri.textContent);
      const prev = els.btnCopyRedirect.textContent;
      els.btnCopyRedirect.textContent = 'Copied ✓';
      window.setTimeout(() => {
        els.btnCopyRedirect.textContent = prev;
      }, 1800);
      showToast('Redirect link copied');
    } catch {
      showToast('Select and copy the link manually', 'error');
    }
  });

  els.setupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clientId = els.inputClientId.value.trim();
    const deviceName = els.inputDeviceName.value.trim() || 'Eurydice';
    const redirectPort = parseInt(els.inputRedirectPort.value, 10) || 43821;

    els.btnLoginSubmit.disabled = true;
    els.authStatusText.textContent = 'Opening Spotify in your browser — complete sign-in there...';

    try {
      await invoke('save_client_config', { clientId, redirectPort, deviceName });
      const user = await invoke('start_spotify_login');
      state.bootstrap = await invoke('get_bootstrap_state');
      showAppShell(user);
      showToast(`Signed in as ${user.display_name}`);
      connectSdkPlayer(false);
      await loadLibrary(true);
    } catch (err) {
      els.authStatusText.textContent = String(err);
      showToast(`Login failed: ${err}`, 'error');
    } finally {
      els.btnLoginSubmit.disabled = false;
    }
  });

  document.getElementById('btn-brand-home')?.addEventListener('click', openHomePage);
  els.navHome.addEventListener('click', openHomePage);
  els.navSidebarHome?.addEventListener('click', openHomePage);
  els.btnMoodsBack?.addEventListener('click', openHomePage);

  els.inputCatalogSearch.addEventListener('focus', () => {
    if (state.activeView !== 'search' && state.searchResults && els.inputCatalogSearch.value.trim()) {
      pushNavSnapshot();
      state.activeView = 'search';
      updateViewVisibility();
      renderSidebarPlaylists();
      renderCatalogSearchResults(state.searchResults);
    }
  });

  els.navLiked.addEventListener('click', () => selectLikedSongs(false));
  els.homeContent?.addEventListener(
    'scroll',
    () => {
      els.homeContent.classList.toggle('is-scrolled', els.homeContent.scrollTop > 6);
    },
    { passive: true }
  );
  els.moodsContent?.addEventListener(
    'scroll',
    () => {
      els.moodsContent.classList.toggle('is-scrolled', els.moodsContent.scrollTop > 6);
    },
    { passive: true }
  );
  els.searchResultsArea?.addEventListener(
    'scroll',
    () => {
      els.searchResultsArea.classList.toggle('is-scrolled', els.searchResultsArea.scrollTop > 6);
    },
    { passive: true }
  );
  els.artistContent?.addEventListener(
    'scroll',
    () => {
      els.artistContent.classList.toggle('is-scrolled', els.artistContent.scrollTop > 6);
    },
    { passive: true }
  );
  els.albumContent?.addEventListener(
    'scroll',
    () => {
      els.albumContent.classList.toggle('is-scrolled', els.albumContent.scrollTop > 6);
    },
    { passive: true }
  );
  els.discographyContent?.addEventListener(
    'scroll',
    () => {
      els.discographyContent.classList.toggle('is-scrolled', els.discographyContent.scrollTop > 6);
    },
    { passive: true }
  );
  els.playlistList?.addEventListener(
    'scroll',
    () => {
      els.playlistList.classList.toggle('is-scrolled', els.playlistList.scrollTop > 6);
    },
    { passive: true }
  );
  els.btnArtistBack.addEventListener('click', navigateBack);
  els.btnDiscogBack?.addEventListener('click', navigateBack);
  els.btnAlbumBack.addEventListener('click', navigateBack);

  const openNowPlayingAlbum = (e) => {
    e.stopPropagation();
    const albumId = els.nowTitle.dataset.albumId;
    if (albumId) openAlbumPage(albumId);
  };
  els.nowTitle.addEventListener('click', openNowPlayingAlbum);
  els.nowArt.addEventListener('click', openNowPlayingAlbum);
  els.btnNowLike.addEventListener('click', (e) => {
    e.stopPropagation();
    const uri = state.playback.current_track_uri;
    if (!uri) return;
    const track = state.trackIndexByUri.get(uri) || state.playback.current_track_meta;
    if (track) toggleTrackLikeLocal(track);
  });
  if (els.playerBar) {
    els.playerBar.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, .meta-link, #now-title, #now-art, .progress-row, .player-buttons, .player-right')) {
        return;
      }
      const artRect = els.nowArt?.getBoundingClientRect();
      const progRect = els.timeElapsed?.getBoundingClientRect() || els.seekSlider?.getBoundingClientRect();
      if (artRect && progRect && e.clientX >= artRect.right && e.clientX <= progRect.left) {
        openPlayingContext();
      } else if (e.target.closest('.player-now')) {
        openPlayingContext();
      }
    });
  }
  els.btnPushLikesNow.addEventListener('click', pushPendingLikesToSpotify);
  els.btnPushLikesPill.addEventListener('click', pushPendingLikesToSpotify);
  els.btnDiscardLikes.addEventListener('click', discardPendingLikes);

  const cancelCloseLikesModal = () => {
    if (!state.isPushingLikes) {
      els.closeLikesModal.classList.add('hidden');
    }
  };
  els.btnCloseLikesCancelX.addEventListener('click', cancelCloseLikesModal);
  els.btnCloseLikesCancel.addEventListener('click', cancelCloseLikesModal);
  els.btnCloseWithoutPush.addEventListener('click', () => {
    sdkPlayer.disconnect();
    invoke('force_close_app').catch(() => {});
  });
  els.btnPushAndClose.addEventListener('click', async () => {
    els.btnPushAndClose.disabled = true;
    els.btnCloseWithoutPush.disabled = true;
    els.btnPushAndClose.textContent = 'Pushing...';
    const ok = await pushPendingLikesToSpotify();
    if (ok) {
      sdkPlayer.disconnect();
      invoke('force_close_app').catch(() => {});
    } else {
      els.btnPushAndClose.disabled = false;
      els.btnCloseWithoutPush.disabled = false;
      els.btnPushAndClose.textContent = 'Push & Close';
    }
  });

  els.btnCloseMixes.addEventListener('click', closeMixesDrawer);
  els.btnInstallSpicetifyExt.addEventListener('click', async () => {
    els.btnInstallSpicetifyExt.disabled = true;
    try {
      const msg = await invoke('install_spicetify_extension');
      showToast(msg);
      await openMixesModalAndCheck();
    } catch (err) {
      showToast(`${err}`, 'error');
    } finally {
      els.btnInstallSpicetifyExt.disabled = false;
    }
  });
  els.btnRunMixesSync.addEventListener('click', executeRefreshMixes);
  els.btnSyncChecklistSelected.addEventListener('click', executeChecklistSync);
  els.btnCheckStale.addEventListener('click', () => selectChecklistPreset('stale'));
  els.btnCheckCore.addEventListener('click', () => selectChecklistPreset('core'));
  els.btnCheckAll.addEventListener('click', () => selectChecklistPreset('all'));
  els.btnCheckNone.addEventListener('click', () => selectChecklistPreset('none'));

  els.btnCloseAddMix.addEventListener('click', closeAddMixModal);
  els.customMixForm.addEventListener('submit', handleMirrorCustomUrl);
  els.spotifyMixSearchForm?.addEventListener('submit', handleSearchSpotifyMixes);
  document.getElementById('mood-quick-chips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-mood-query]');
    if (!chip || state.isScanningMixes || state.isRefreshingMixes) return;
    if (els.inputSpotifyMixSearch) {
      els.inputSpotifyMixSearch.value = chip.dataset.moodQuery;
    }
    handleSearchSpotifyMixes({ preventDefault() {} });
  });
  els.btnScanSpotifyMixes.addEventListener('click', handleScanSpotifyMixes);
  els.inputDiscoveredMixFilter?.addEventListener('input', (e) => {
    state.discoveredMixFilter = e.target.value;
    renderDiscoveredMixesList();
  });
  els.btnMirrorSelectedMixes.addEventListener('click', handleMirrorSelectedMixes);

  els.btnSyncDisclaimerNow.addEventListener('click', async () => {
    if (state.activePlaylistId && state.activePlaylistId !== 'liked' && state.activePlaylistMeta) {
      await executeSingleMixSync(state.activePlaylistId, state.activePlaylistMeta);
    }
  });
  els.btnSyncDisclaimerDismiss.addEventListener('click', () => {
    if (state.activePlaylistId) {
      state.dismissedStaleIds.add(state.activePlaylistId);
    }
    els.syncDisclaimerBanner.classList.add('hidden');
  });

  els.inputPlaylistFilter.addEventListener('input', (e) => {
    state.playlistFilter = e.target.value;
    renderSidebarPlaylists();
  });

  els.btnCreatePlaylist?.addEventListener('click', () => {
    openPlaylistEditorModal({ mode: 'create' });
  });

  els.btnRenamePlaylist?.addEventListener('click', () => {
    if (isUserEditablePlaylist(state.activePlaylistMeta)) {
      openPlaylistEditorModal({ mode: 'rename', playlist: state.activePlaylistMeta });
    }
  });

  els.btnDeletePlaylist?.addEventListener('click', () => {
    if (state.activePlaylistMeta && !state.activePlaylistMeta.isLiked) {
      openDeletePlaylistModal(state.activePlaylistMeta);
    }
  });

  els.btnDeletePlaylistFromModal?.addEventListener('click', () => {
    if (state.playlistEditorTarget) {
      openDeletePlaylistModal(state.playlistEditorTarget);
    }
  });

  els.playlistEditorForm?.addEventListener('submit', handlePlaylistEditorSubmit);
  els.btnClosePlaylistEditor?.addEventListener('click', closePlaylistEditorModal);
  els.btnCancelPlaylistEditor?.addEventListener('click', closePlaylistEditorModal);
  els.playlistEditorModal?.addEventListener('click', (e) => {
    if (e.target === els.playlistEditorModal) closePlaylistEditorModal();
  });

  els.btnCloseConfirmDelete?.addEventListener('click', closeDeletePlaylistModal);
  els.btnCancelConfirmDelete?.addEventListener('click', closeDeletePlaylistModal);
  els.btnConfirmDeletePlaylist?.addEventListener('click', confirmDeletePlaylist);
  els.confirmDeletePlaylistModal?.addEventListener('click', (e) => {
    if (e.target === els.confirmDeletePlaylistModal) closeDeletePlaylistModal();
  });

  document.addEventListener('contextmenu', (e) => {
    if (els.appShell.classList.contains('hidden')) return;
    const plBtn = e.target.closest('.playlist-item[data-playlist-id]');
    if (plBtn) {
      const pl = state.playlists.find((p) => p.id === plBtn.dataset.playlistId);
      if (pl) {
        e.preventDefault();
        openPlaylistContextMenu(pl, e.clientX, e.clientY);
        return;
      }
    }
    const resolved = resolveTrackFromContextTarget(e.target);
    if (!resolved) {
      closeTrackContextMenu();
      return;
    }
    e.preventDefault();
    openTrackContextMenu(resolved.track, e.clientX, e.clientY, {
      playlistId: resolved.playlistId,
    });
  });

  document.addEventListener(
    'scroll',
    (e) => {
      if (
        els.trackContextMenu &&
        !els.trackContextMenu.classList.contains('hidden') &&
        !els.trackContextMenu.contains(e.target)
      ) {
        closeTrackContextMenu();
      }
    },
    true
  );

  els.inputTrackFilter.addEventListener('input', (e) => {
    state.trackFilter = e.target.value;
    renderTrackList(true);
  });

  let virtualScrollRaf = 0;
  els.trackList.addEventListener('click', (e) => {
    const artistBtn = e.target.closest('button[data-artist-id]');
    if (artistBtn) {
      e.stopPropagation();
      openArtistPage(artistBtn.dataset.artistId);
      return;
    }
    const albumBtn = e.target.closest('button[data-album-id]');
    if (albumBtn) {
      e.stopPropagation();
      openAlbumPage(albumBtn.dataset.albumId);
      return;
    }
    const row = e.target.closest('.track-row.virtual-row');
    if (!row) return;
    const displayIndex = Number(row.dataset.index);
    const track = state.displayTracks[displayIndex];
    if (!track) return;
    if (e.target.closest('.like-btn')) {
      e.stopPropagation();
      toggleTrackLikeLocal(track);
      return;
    }
    handleTrackRowClick(track, displayIndex);
  });
  els.playlistView?.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.defaultPrevented) return;
      if (e.target.closest('#track-list') || e.target.closest('.sort-popover')) return;
      if (!els.trackList || Math.abs(e.deltaY) < 0.1) return;
      const mult = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? els.trackList.clientHeight : 1;
      els.trackList.scrollTop += e.deltaY * mult;
      e.preventDefault();
    },
    { passive: false }
  );

  els.trackList.addEventListener(
    'scroll',
    () => {
      const now = performance.now();
      const st = els.trackList.scrollTop || 0;
      trackScrollSamples.push({ t: now, st });
      while (trackScrollSamples.length > 1 && now - trackScrollSamples[0].t > 160) {
        trackScrollSamples.shift();
      }
      const oldest = trackScrollSamples[0];
      const windowDt = now - oldest.t;
      const windowDist = Math.abs(st - oldest.st);
      // Require sustained high-speed fling (>750px / ~14 songs within 160ms, or single huge jump like scrollbar drag)
      const isSustainedFling =
        state.filteredTracks.length > 35 &&
        ((windowDt >= 60 && windowDist > 750) || windowDist > 1200);

      if (isSustainedFling) {
        if (!isFastTrackScrolling) {
          isFastTrackScrolling = true;
          els.trackList.classList.add('is-fast-scrolling');
        }
        window.clearTimeout(trackScrollHudHideTimer);
        updateTrackScrollHud(st);
      } else if (isFastTrackScrolling) {
        updateTrackScrollHud(st);
      }

      if (isFastTrackScrolling) {
        window.clearTimeout(trackScrollSettleTimer);
        trackScrollSettleTimer = window.setTimeout(settleFastScrollMorph, 170);
      }

      if (virtualScrollRaf) return;
      virtualScrollRaf = requestAnimationFrame(() => {
        virtualScrollRaf = 0;
        updateHeroCompactOnScroll();
        renderVirtualTrackWindow(false);
      });
    },
    { passive: true }
  );
  window.addEventListener('resize', () => {
    closeTrackContextMenu();
    if (state.activeView === 'playlist') {
      renderVirtualTrackWindow(false);
    }
  });

  els.btnToggleMode?.addEventListener('click', () => {
    applyColorMode(state.mode === 'light' ? 'dark' : 'light');
  });

  document.getElementById('mode-toggle-group')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode-pick]');
    if (!btn) return;
    applyColorMode(btn.dataset.modePick);
  });

  els.btnRefreshLibrary.addEventListener('click', async () => {
    await loadLibrary(true);
    showToast('Library refreshed');
  });

  els.btnRefreshTracks.addEventListener('click', async () => {
    if (state.activePlaylistId === 'liked') {
      await selectLikedSongs(true);
    } else if ((state.isDemoMode || !IS_TAURI) && state.activePlaylistId) {
      await selectPlaylist(state.activePlaylistId, true);
      showToast(state.isDemoMode ? 'Demo playlist refreshed' : 'Playlist refreshed');
    } else if (state.activePlaylistId && isAutogeneratedMixPlaylist(state.activePlaylistMeta)) {
      await executeSingleMixSync(state.activePlaylistId, state.activePlaylistMeta);
    } else if (state.activePlaylistId) {
      await selectPlaylist(state.activePlaylistId, true);
    }
  });

  els.btnPlayPlaylist.addEventListener('click', handlePlaylistPlayButton);
  els.btnHeroShuffle.addEventListener('click', handleTogglePlaybackShuffle);
  els.btnShuffleLocal.addEventListener('click', handleLocalShuffle);
  els.btnRestoreOrder.addEventListener('click', handleRestoreOriginalOrder);
  els.btnPlaybackShuffle.addEventListener('click', handleTogglePlaybackShuffle);

  // Sort & View dropdown
  els.btnSortMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = els.sortPopover.classList.contains('hidden');
    els.sortPopover.classList.toggle('hidden', !willOpen);
    els.btnSortMenu.setAttribute('aria-expanded', String(willOpen));
  });

  els.sortPopover.addEventListener('click', (e) => {
    const sortBtn = e.target.closest('[data-sort]');
    if (sortBtn) {
      applySortSelection(sortBtn.dataset.sort);
      els.sortPopover.classList.add('hidden');
      els.btnSortMenu.setAttribute('aria-expanded', 'false');
      return;
    }
    const viewBtn = e.target.closest('[data-view-mode]');
    if (viewBtn) {
      state.viewMode = viewBtn.dataset.viewMode;
      localStorage.setItem('eurydice_view_mode', state.viewMode);
      renderViewMode();
      els.sortPopover.classList.add('hidden');
      els.btnSortMenu.setAttribute('aria-expanded', 'false');
    }
  });

  document.querySelectorAll('[data-col-sort]').forEach((btn) => {
    btn.addEventListener('click', () => applySortSelection(btn.dataset.colSort));
  });

  document.addEventListener('click', (e) => {
    if (!els.sortPopover.classList.contains('hidden') && !e.target.closest('.sort-dropdown')) {
      els.sortPopover.classList.add('hidden');
      els.btnSortMenu.setAttribute('aria-expanded', 'false');
    }
    if (
      els.queuePopover &&
      !els.queuePopover.classList.contains('hidden') &&
      !e.target.closest('#queue-popover') &&
      !e.target.closest('#btn-queue')
    ) {
      closeQueuePopover();
    }
    if (
      els.devicesPopover &&
      !els.devicesPopover.classList.contains('hidden') &&
      !e.target.closest('#devices-popover') &&
      !e.target.closest('#btn-connect-pill')
    ) {
      closeDevicesPopover();
    }
    if (
      els.trackContextMenu &&
      !els.trackContextMenu.classList.contains('hidden') &&
      !e.target.closest('#track-context-menu')
    ) {
      closeTrackContextMenu();
    }
  });

  els.inputCatalogSearch.addEventListener('input', () => {
    const q = els.inputCatalogSearch.value.trim();
    if (catalogSearchDebounceTimer) {
      clearTimeout(catalogSearchDebounceTimer);
      catalogSearchDebounceTimer = null;
    }

    if (!q) {
      catalogSearchSeq += 1;
      if (state.activeView === 'search') {
        state.searchQuery = '';
        state.searchResults = null;
        els.searchResultsArea.innerHTML =
          '<p class="empty-hint">Search for songs, artists, or albums.</p>';
      }
      return;
    }

    if (state.activeView !== 'search') {
      pushNavSnapshot();
      state.activeView = 'search';
      updateViewVisibility();
      renderSidebarPlaylists();
      if (!state.searchResults) {
        els.searchResultsArea.innerHTML = '<p class="empty-hint">Searching Spotify...</p>';
      }
    }

    if (q.length >= 2) {
      catalogSearchDebounceTimer = window.setTimeout(() => {
        catalogSearchDebounceTimer = null;
        if (els.inputCatalogSearch.value.trim() === q) {
          runCatalogSearch(q, 0, { isLive: true });
        }
      }, 300);
    }
  });

  els.catalogSearchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (catalogSearchDebounceTimer) {
      clearTimeout(catalogSearchDebounceTimer);
      catalogSearchDebounceTimer = null;
    }
    const q = els.inputCatalogSearch.value.trim();
    if (!q) {
      els.inputCatalogSearch.focus();
      return;
    }
    if (state.activeView !== 'search') {
      pushNavSnapshot();
      state.activeView = 'search';
      updateViewVisibility();
      renderSidebarPlaylists();
    }
    runCatalogSearch(q, 0);
  });

  els.btnPlayPause.addEventListener('click', async () => {
    try {
      await smartTogglePlay();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
  });

  els.btnNext.addEventListener('click', async () => {
    try {
      await smartNextTrack();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
  });

  els.btnPrev.addEventListener('click', async () => {
    try {
      await smartPrevTrack();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
  });

  els.btnRepeat?.addEventListener('click', handleToggleRepeatMode);

  els.btnQueue?.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = els.queuePopover.classList.contains('hidden');
    if (willOpen) {
      closeSleepTimerPopover();
      closeDevicesPopover();
      renderQueuePopover();
      els.queuePopover.classList.remove('hidden');
      els.btnQueue.classList.add('active');
      els.btnQueue.setAttribute('aria-expanded', 'true');
    } else {
      closeQueuePopover();
    }
  });
  els.btnCloseQueue?.addEventListener('click', closeQueuePopover);
  document.querySelectorAll('#queue-popover [data-queue-tab]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tab = btn.dataset.queueTab === 'history' ? 'history' : 'upnext';
      if (state.queueTab === tab) return;
      state.queueTab = tab;
      renderQueuePopover();
    });
  });

  document.querySelectorAll('#devices-popover [data-devices-tab]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tab = btn.dataset.devicesTab === 'output' ? 'output' : 'connect';
      if (state.devicesTab === tab) return;
      state.devicesTab = tab;
      renderDevicesPopover();
      refreshDevicesList({ silent: true, outputsOnly: tab === 'output' });
    });
  });

  // Synced Live Lyrics toggle & close
  els.btnLyrics?.addEventListener('click', () => {
    toggleLyricsView();
  });
  els.btnLyricsClose?.addEventListener('click', () => {
    closeLyricsView();
  });
  els.btnStageToggleArt?.addEventListener('click', () => {
    state.stageShowArt = !state.stageShowArt;
    localStorage.setItem('eurydice_stage_art', String(state.stageShowArt));
    applyStageLayout();
  });
  els.stageCover?.addEventListener('click', openNowPlayingAlbum);
  els.stageAlbum?.addEventListener('click', openNowPlayingAlbum);
  els.btnStageLike?.addEventListener('click', (e) => {
    e.stopPropagation();
    const uri = state.playback.current_track_uri;
    const track = uri ? state.trackIndexByUri.get(uri) || state.playback.current_track_meta : null;
    if (track) toggleTrackLikeLocal(track);
  });

  els.seekSlider.addEventListener('input', () => {
    state.isSeeking = true;
    const val = Number(els.seekSlider.value);
    const maxVal = Number(els.seekSlider.max) || 1;
    els.timeElapsed.textContent = formatDuration(val);
    setRangeFill(els.seekSlider, val, maxVal);
  });
  els.seekSlider.addEventListener('change', async () => {
    const pos = Number(els.seekSlider.value);
    state.isSeeking = false;
    try {
      await smartSeek(pos);
      state.playback.position_ms = pos;
      state.lastPlaybackSyncAt = Date.now();
      renderProgress();
      if (state.activeView === 'lyrics' && lyricsController?.hasSyncedLines()) {
        lyricsController.updatePosition(pos, { forceScroll: true });
      }
    } catch (err) {
      showToast(`Seek failed: ${err}`, 'error');
    }
  });

  els.volumeSlider.addEventListener('input', async (e) => {
    const percent = Number(e.target.value);
    state.playback.volume_percent = percent;
    if (percent > 0) state.preMuteVolume = percent;
    setRangeFill(els.volumeSlider, percent, 100);
    updateMuteButtonUi();
    try {
      await smartSetVolume(percent);
    } catch {
      // Ignore transient drag errors
    }
    window.clearTimeout(volumeSaveTimer);
    volumeSaveTimer = window.setTimeout(() => {
      invoke('save_volume', { percent }).catch(() => {});
    }, 250);
  });

  els.btnMute?.addEventListener('click', () => {
    toggleMute().catch(() => {});
  });

  // Fine-grained mouse wheel volume adjustment (±2% per notch) over the volume control
  els.volumeSlider?.closest('.volume-wrap')?.addEventListener(
    'wheel',
    (e) => {
      if (!e.deltaY) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 2 : -2;
      setVolumeAndPersist((state.playback.volume_percent || 0) + step);
    },
    { passive: false }
  );

  // Floating Mini Player Pill Mode controls & native drag
  els.btnMiniMode?.addEventListener('click', () => {
    toggleMiniMode().catch(() => {});
  });
  els.miniMinimize?.addEventListener('click', (e) => {
    e.stopPropagation();
    minimizeFromMiniMode().catch(() => {});
  });
  els.miniTimerToggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleStudyTimer();
  });
  els.miniTimerReset?.addEventListener('click', (e) => {
    e.stopPropagation();
    resetStudyTimer();
  });
  els.miniPrev?.addEventListener('click', () => {
    els.btnPrev?.click();
  });
  els.miniPlayPause?.addEventListener('click', () => {
    els.btnPlayPause?.click();
  });
  els.miniNext?.addEventListener('click', () => {
    els.btnNext?.click();
  });
  els.miniProgressTrack?.addEventListener('click', async (e) => {
    const dur = state.playback.duration_ms || 0;
    if (dur <= 0) return;
    const rect = els.miniProgressTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const targetPos = Math.round(ratio * dur);
    try {
      await smartSeek(targetPos);
      state.playback.position_ms = targetPos;
      state.lastPlaybackSyncAt = Date.now();
      renderProgress();
    } catch {
      // Ignore transient seek errors
    }
  });
  els.miniPill?.querySelectorAll('.mini-resize-handle').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (!IS_TAURI || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const dir = handle.dataset.miniResize;
      if (dir) {
        invoke('window_start_resize_dragging', { direction: dir }).catch(() => {});
      }
    });
  });

  // Mini pill background: drag (>=5px) moves the pill; clean click outside the button
  // wiggle zones expands back to the full window.
  let miniPointerStart = null;
  let miniDragging = false;
  const isNearMiniInteractive = (x, y) => {
    const guards = [
      { el: els.miniPrev, pad: 3 },
      { el: els.miniPlayPause, pad: 3 },
      { el: els.miniNext, pad: 3 },
      { el: els.miniMinimize, pad: 3 },
      { el: els.miniTimerToggle, pad: 3 },
      { el: els.miniTimerReset, pad: 3 },
      { el: els.miniProgressTrack, pad: 2 },
    ];
    for (const { el, pad } of guards) {
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) {
        return true;
      }
    }
    return false;
  };
  els.miniPill?.addEventListener('mousedown', (e) => {
    if (!IS_TAURI || e.button !== 0) return;
    if (e.target.closest('button, .mini-pill-progress, .mini-resize-handle')) return;
    e.preventDefault();
    miniPointerStart = {
      x: e.clientX,
      y: e.clientY,
      inGuardZone: isNearMiniInteractive(e.clientX, e.clientY),
    };
    miniDragging = false;
  });
  window.addEventListener('mousemove', (e) => {
    if (!miniPointerStart || miniDragging) return;
    const dx = e.clientX - miniPointerStart.x;
    const dy = e.clientY - miniPointerStart.y;
    if (Math.hypot(dx, dy) >= 5) {
      miniDragging = true;
      miniPointerStart = null;
      invoke('window_start_dragging').catch(() => {});
    }
  });
  window.addEventListener('mouseup', (e) => {
    if (!miniPointerStart) return;
    const start = miniPointerStart;
    miniPointerStart = null;
    if (miniDragging || !state.isMiniMode || e.button !== 0) return;
    if (start.inGuardZone || isNearMiniInteractive(e.clientX, e.clientY)) return;
    setMiniMode(false).catch(() => {});
  });

  els.btnLyricsOffsetMinus?.addEventListener('click', () => nudgeLyricOffset(-500));
  els.btnLyricsOffsetPlus?.addEventListener('click', () => nudgeLyricOffset(500));
  els.btnLyricsOffsetReset?.addEventListener('click', () => resetLyricOffset());

  els.btnSleepTimer?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSleepTimerPopover();
  });
  els.sleepTimerPopover?.addEventListener('click', (e) => {
    const opt = e.target.closest('.sleep-timer-opt');
    if (!opt) return;
    if (opt.id === 'btn-sleep-cancel') {
      cancelSleepTimer();
      closeSleepTimerPopover();
      return;
    }
    if (opt.dataset.sleepMode === 'end_of_track') {
      setSleepTimerEndOfTrack();
      return;
    }
    const mins = Number(opt.dataset.sleepMins || 0);
    if (mins > 0) setSleepTimerMinutes(mins);
  });
  document.addEventListener('click', (e) => {
    if (
      els.sleepTimerPopover &&
      !els.sleepTimerPopover.classList.contains('hidden') &&
      !els.sleepTimerPopover.contains(e.target) &&
      !els.btnSleepTimer?.contains(e.target)
    ) {
      closeSleepTimerPopover();
    }
  });

  // Mouse side buttons (Mouse4 = Back, Mouse5 = Forward)
  window.addEventListener('mousedown', (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
    }
  });
  window.addEventListener('mouseup', (e) => {
    if (els.appShell.classList.contains('hidden')) return;
    if (e.button === 3) {
      e.preventDefault();
      navigateBack();
    } else if (e.button === 4) {
      e.preventDefault();
      navigateForward();
    }
  });

  els.btnConnectPill.addEventListener('click', async (e) => {
    e.stopPropagation();
    const isHidden = els.devicesPopover?.classList.contains('hidden');
    if (isHidden) {
      await openDevicesPopover();
    } else {
      closeDevicesPopover();
    }
  });
  els.btnCloseDevices?.addEventListener('click', closeDevicesPopover);

  async function performLogout() {
    if (state.isDemoMode) {
      exitDemoMode();
      return;
    }
    try {
      sdkPlayer.disconnect();
      await invoke('logout');
      state.playlists = [];
      state.activePlaylistId = null;
      state.originalTracks = [];
      state.displayTracks = [];
      showToast('Signed out');
      showAuthScreen();
    } catch (err) {
      showToast(`Logout error: ${err}`, 'error');
    }
  }

  els.btnProfileSettings?.addEventListener('click', (e) => {
    e.stopPropagation();
    els.btnOpenSettings?.click();
  });

  // Frosted Slide-Over Settings Drawer
  els.btnOpenSettings.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!els.settingsModal.classList.contains('hidden')) {
      closeSettingsDrawer();
      return;
    }
    closeQueuePopover();
    closeDevicesPopover();
    closeSleepTimerPopover();
    closeTrackContextMenu();
    closeMixesDrawer();
    closeAddMixModal();
    const accLabel = document.getElementById('settings-account-label');
    const logoutBtn = document.getElementById('btn-settings-logout');
    if (accLabel) {
      const name = state.bootstrap?.user?.display_name || '';
      accLabel.textContent = state.isDemoMode
        ? 'Demo Mode (Built-in Synth)'
        : name
          ? `Signed in as ${name}`
          : 'Signed in';
    }
    if (logoutBtn) {
      logoutBtn.textContent = state.isDemoMode ? 'Exit Demo' : 'Sign Out';
    }
    const ambientToggle = document.getElementById('toggle-ambient-effects');
    if (ambientToggle) ambientToggle.checked = Boolean(state.ambientEffects);
    const studyTimerToggle = document.getElementById('toggle-mini-study-timer');
    if (studyTimerToggle) studyTimerToggle.checked = Boolean(state.miniStudyTimer);
    const timerCfg = document.getElementById('mini-timer-config');
    if (timerCfg) timerCfg.classList.toggle('hidden', !state.miniStudyTimer);
    renderStudyTimerPresetUi();
    const liveToggle = document.getElementById('toggle-live-unfocused');
    if (liveToggle) liveToggle.checked = Boolean(state.liveWhenUnfocused);
    const idleTrimToggle = document.getElementById('toggle-idle-trim');
    if (idleTrimToggle) idleTrimToggle.checked = Boolean(state.idleTrimEnabled);
    const gpuToggle = document.getElementById('toggle-gpu-enabled');
    if (gpuToggle) gpuToggle.checked = IS_TAURI ? Boolean(state.gpuEnabled) : true;
    const qualitySelect = document.getElementById('select-cover-quality');
    if (qualitySelect) qualitySelect.value = state.coverQuality || 'high';
    if (!state.isDemoMode) {
      const info = await invoke('get_bootstrap_state');
      els.modalClientId.value = info?.client_id || '';
      els.modalDeviceName.value = info?.device_name || (IS_TAURI ? 'Eurydice' : 'Eurydice Web');
      if (IS_TAURI) {
        els.modalRedirectPort.value = info?.redirect_port || 43821;
      }
      if (IS_TAURI && typeof info?.gpu_enabled === 'boolean') {
        if (state.gpuEnabledAtLaunch === null) state.gpuEnabledAtLaunch = info.gpu_enabled;
        state.gpuEnabled = info.gpu_enabled;
        const gpuToggle = document.getElementById('toggle-gpu-enabled');
        if (gpuToggle) gpuToggle.checked = state.gpuEnabled;
        const restartBtn = document.getElementById('btn-restart-for-gpu');
        if (restartBtn) restartBtn.classList.toggle('hidden', state.gpuEnabled === state.gpuEnabledAtLaunch);
      }
    }
    els.settingsModal.classList.remove('hidden');
    clampFloatingDrawer(els.settingsModal);
    els.btnOpenSettings.classList.add('active');
  });

  document.getElementById('toggle-ambient-effects')?.addEventListener('change', (e) => {
    const enabled = Boolean(e.target.checked);
    applyVisualStyle(enabled);
    showToast(enabled ? 'Ambient lighting & projections enabled' : 'Minimal mode enabled');
  });

  document.getElementById('toggle-mini-study-timer')?.addEventListener('change', (e) => {
    const enabled = Boolean(e.target.checked);
    applyMiniStudyTimerMode(enabled);
    showToast(enabled ? 'Mini Pill Study Timer enabled' : 'Mini Pill returned to music mode');
  });

  document.querySelectorAll('#mini-timer-config [data-study-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.studyPreset;
      if (val === 'stopwatch') {
        state.studyTimerMode = 'stopwatch';
        localStorage.setItem('eurydice_study_timer_mode', 'stopwatch');
      } else {
        const mins = Math.max(1, Math.min(360, Number(val) || 25));
        state.studyTimerMode = 'countdown';
        state.studyTimerMins = mins;
        localStorage.setItem('eurydice_study_timer_mode', 'countdown');
        localStorage.setItem('eurydice_study_timer_mins', String(mins));
      }
      resetStudyTimer();
      renderStudyTimerPresetUi();
    });
  });

  document.getElementById('input-study-mins')?.addEventListener('change', (e) => {
    const mins = Math.max(1, Math.min(360, Math.round(Number(e.target.value) || 25)));
    e.target.value = String(mins);
    state.studyTimerMode = 'countdown';
    state.studyTimerMins = mins;
    localStorage.setItem('eurydice_study_timer_mode', 'countdown');
    localStorage.setItem('eurydice_study_timer_mins', String(mins));
    resetStudyTimer();
    renderStudyTimerPresetUi();
  });

  document.getElementById('toggle-live-unfocused')?.addEventListener('change', (e) => {
    if (!IS_TAURI) {
      e.target.checked = Boolean(state.liveWhenUnfocused);
      showDesktopOnlyToast('Background focus throttling');
      return;
    }
    state.liveWhenUnfocused = Boolean(e.target.checked);
    localStorage.setItem('eurydice_live_unfocused', String(state.liveWhenUnfocused));
    invoke('set_live_when_unfocused', { enabled: state.liveWhenUnfocused }).catch(() => {});
    handleVisibilityChange();
    showToast(
      state.liveWhenUnfocused
        ? 'UI will stay live when unfocused'
        : 'UI will pause & trim RAM when unfocused'
    );
  });

  document.getElementById('toggle-idle-trim')?.addEventListener('change', (e) => {
    if (!IS_TAURI) {
      e.target.checked = Boolean(state.idleTrimEnabled);
      showDesktopOnlyToast('Idle RAM auto-trim');
      return;
    }
    state.idleTrimEnabled = Boolean(e.target.checked);
    localStorage.setItem('eurydice_idle_trim', String(state.idleTrimEnabled));
    if (state.idleTrimEnabled) {
      scheduleActiveIdleTrim();
      showToast('Idle memory auto-trim enabled');
    } else {
      clearActiveIdleTrim();
      showToast('Idle memory auto-trim disabled');
    }
  });

  document.getElementById('select-cover-quality')?.addEventListener('change', (e) => {
    const val = ['high', 'balanced', 'low'].includes(e.target.value) ? e.target.value : 'high';
    state.coverQuality = val;
    localStorage.setItem('eurydice_cover_quality', val);
    lastNowArtUrl = null;
    renderNowPlayingMeta();
    if (state.activeView === 'home') renderHomePage();
    else if (state.activeView === 'moods') renderMoodsGridOnly();
    else if (state.activeView === 'playlist' && state.activePlaylistMeta) {
      renderHero(state.activePlaylistMeta, state.displayTracks);
    } else if (state.activeView === 'album' && state.activeAlbum) {
      renderAlbumPage(state.activeAlbum);
    } else if (state.activeView === 'artist' && state.activeArtist) {
      renderArtistPage(state.activeArtist, { preserveScroll: true });
    } else if (state.activeView === 'lyrics') {
      loadLyricsForCurrentTrack(false);
    }
    const labels = { high: 'High (Original)', balanced: 'Balanced', low: 'RAM Saver' };
    showToast(`Cover art quality set to ${labels[val]}`);
  });

  document.getElementById('toggle-gpu-enabled')?.addEventListener('change', async (e) => {
    if (!IS_TAURI) {
      e.target.checked = true;
      showDesktopOnlyToast('Hardware acceleration toggle');
      return;
    }
    const enabled = Boolean(e.target.checked);
    try {
      await invoke('set_gpu_enabled', { enabled });
      state.gpuEnabled = enabled;
      const restartBtn = document.getElementById('btn-restart-for-gpu');
      if (restartBtn) {
        restartBtn.classList.toggle(
          'hidden',
          state.gpuEnabledAtLaunch !== null && state.gpuEnabled === state.gpuEnabledAtLaunch
        );
      }
      showToast(
        enabled
          ? 'GPU acceleration enabled — click Restart to apply'
          : 'Low-RAM software mode enabled — click Restart to apply'
      );
    } catch (err) {
      e.target.checked = !enabled;
      showToast(`Could not save GPU setting: ${err}`, 'error');
    }
  });

  document.getElementById('btn-restart-for-gpu')?.addEventListener('click', async () => {
    if (!IS_TAURI) return;
    try {
      const res = await invoke('restart_app');
      if (res === 'dev_mode') {
        showToast('Saved! Re-run `npm run dev` to apply GPU change (Restart auto-relaunches in the installed .exe).');
      }
    } catch (err) {
      showToast(`Restart failed: ${err}`, 'error');
    }
  });

  document.getElementById('btn-settings-logout')?.addEventListener('click', () => {
    closeSettingsDrawer();
    performLogout();
  });

  document.getElementById('theme-swatch-grid')?.addEventListener('click', (e) => {
    const swatch = e.target.closest('[data-theme-pick]');
    if (!swatch) return;
    applyTheme(swatch.dataset.themePick);
  });

  initDraggableDrawers();
  els.btnCloseSettings.addEventListener('click', closeSettingsDrawer);
  document.addEventListener('click', (e) => {
    if (performance.now() - lastDrawerDragEndAt < 120) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const clickedInside = (el) => Boolean(el && (el.contains(e.target) || path.includes(el)));
    if (
      els.settingsModal &&
      !els.settingsModal.classList.contains('hidden') &&
      !clickedInside(els.settingsModal) &&
      !clickedInside(els.btnOpenSettings) &&
      !clickedInside(els.btnProfileSettings)
    ) {
      closeSettingsDrawer();
    }
    if (
      els.mixesModal &&
      !els.mixesModal.classList.contains('hidden') &&
      !clickedInside(els.mixesModal)
    ) {
      closeMixesDrawer();
    }
    if (
      els.addMixModal &&
      !els.addMixModal.classList.contains('hidden') &&
      !clickedInside(els.addMixModal)
    ) {
      closeAddMixModal();
    }
  });

  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const updated = await invoke('save_client_config', {
        clientId: els.modalClientId.value.trim(),
        deviceName: els.modalDeviceName.value.trim(),
        redirectPort: parseInt(els.modalRedirectPort.value, 10) || 43821,
      });
      state.bootstrap = updated;
      closeSettingsDrawer();
      showToast('Settings saved');
    } catch (err) {
      showToast(`Save failed: ${err}`, 'error');
    }
  });

  els.btnClearCache.addEventListener('click', async () => {
    try {
      await invoke('clear_cache');
      showToast('Local disk cache cleared');
    } catch (err) {
      showToast(`Failed clearing cache: ${err}`, 'error');
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const appVisible = !els.appShell.classList.contains('hidden');
    if (!appVisible) return;

    if (e.key === 'Escape') {
      if (state.isMiniMode) {
        setMiniMode(false).catch(() => {});
        return;
      }
      if (els.trackContextMenu && !els.trackContextMenu.classList.contains('hidden')) {
        closeTrackContextMenu();
        return;
      }
      if (els.devicesPopover && !els.devicesPopover.classList.contains('hidden')) {
        closeDevicesPopover();
        return;
      }
      if (els.sleepTimerPopover && !els.sleepTimerPopover.classList.contains('hidden')) {
        closeSleepTimerPopover();
        return;
      }
      if (els.queuePopover && !els.queuePopover.classList.contains('hidden')) {
        closeQueuePopover();
        return;
      }
      if (els.confirmDeletePlaylistModal && !els.confirmDeletePlaylistModal.classList.contains('hidden')) {
        closeDeletePlaylistModal();
        return;
      }
      if (els.playlistEditorModal && !els.playlistEditorModal.classList.contains('hidden')) {
        closePlaylistEditorModal();
        return;
      }
      if (els.settingsModal && !els.settingsModal.classList.contains('hidden')) {
        closeSettingsDrawer();
        return;
      }
      if (els.addMixModal && !els.addMixModal.classList.contains('hidden')) {
        closeAddMixModal();
        return;
      }
      if (els.mixesModal && !els.mixesModal.classList.contains('hidden')) {
        closeMixesDrawer();
        return;
      }
      if (state.activeView === 'lyrics') {
        closeLyricsView();
        return;
      }
      if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
        document.activeElement.blur();
      }
      return;
    }

    // Browser-style Back / Forward (Alt+Left / Alt+Right & hardware navigation keys)
    if (e.key === 'BrowserBack' || (e.altKey && e.key === 'ArrowLeft')) {
      e.preventDefault();
      navigateBack();
      return;
    }
    if (e.key === 'BrowserForward' || (e.altKey && e.key === 'ArrowRight')) {
      e.preventDefault();
      navigateForward();
      return;
    }

    const keyLow = e.key.toLowerCase();
    const tag = document.activeElement?.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    // Global Search shortcut: Ctrl+K / Cmd+K
    if ((e.ctrlKey || e.metaKey) && keyLow === 'k') {
      e.preventDefault();
      els.inputCatalogSearch?.focus();
      els.inputCatalogSearch?.select();
      return;
    }

    // Local filter shortcut: Ctrl+F / Cmd+F (falls back to global search on other pages)
    if ((e.ctrlKey || e.metaKey) && keyLow === 'f') {
      if (state.activeView === 'playlist') {
        e.preventDefault();
        els.inputTrackFilter.focus();
        els.inputTrackFilter.select();
      } else if (state.activeView === 'moods') {
        const moodsInput = document.getElementById('input-moods-filter');
        if (moodsInput) {
          e.preventDefault();
          moodsInput.focus();
          moodsInput.select();
        }
      } else {
        e.preventDefault();
        els.inputCatalogSearch?.focus();
        els.inputCatalogSearch?.select();
      }
      return;
    }

    if (isInput) return;

    // Don't fire single-key playback shortcuts while a modal dialog or slide-over drawer is open
    const hasOpenModal = [
      els.settingsModal,
      els.mixesModal,
      els.addMixModal,
      els.playlistEditorModal,
      els.confirmDeletePlaylistModal,
      els.closeLikesModal,
    ].some((m) => m && !m.classList.contains('hidden'));
    if (hasOpenModal) return;

    // Volume Up / Down: Ctrl+ArrowUp / Ctrl+ArrowDown
    if ((e.ctrlKey || e.metaKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const delta = e.key === 'ArrowUp' ? 5 : -5;
      setVolumeAndPersist((state.playback.volume_percent || 0) + delta);
      return;
    }

    // Next / Previous track: Shift+ArrowRight / Shift+ArrowLeft (or Ctrl+ArrowRight / Left)
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === 'ArrowRight') {
      e.preventDefault();
      els.btnNext?.click();
      return;
    }
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === 'ArrowLeft') {
      e.preventDefault();
      els.btnPrev?.click();
      return;
    }

    // Remaining shortcuts require no Ctrl/Meta/Alt modifiers
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.code === 'Space') {
      e.preventDefault();
      els.btnPlayPause.click();
      return;
    }

    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const dur = state.playback.duration_ms || 0;
      if (dur > 0) {
        e.preventDefault();
        const cur = getInterpolatedPlaybackPosMs();
        const nextPos = Math.max(0, Math.min(dur - 500, cur + (e.key === 'ArrowRight' ? 5000 : -5000)));
        smartSeek(nextPos)
          .then(() => {
            state.playback.position_ms = nextPos;
            state.lastPlaybackSyncAt = Date.now();
            renderProgress();
            if (state.activeView === 'lyrics' && lyricsController?.hasSyncedLines()) {
              lyricsController.updatePosition(nextPos, { forceScroll: true });
            }
          })
          .catch(() => {});
      }
      return;
    }

    if (keyLow === 'm') {
      e.preventDefault();
      toggleMute().catch(() => {});
    } else if (keyLow === 'l') {
      e.preventDefault();
      toggleLyricsView();
    } else if (keyLow === 's') {
      e.preventDefault();
      els.btnPlaybackShuffle?.click();
    } else if (keyLow === 'r') {
      e.preventDefault();
      els.btnRepeat?.click();
    } else if (keyLow === 'q') {
      e.preventDefault();
      els.btnQueue?.click();
    } else if (keyLow === 'p' && IS_TAURI) {
      e.preventDefault();
      toggleMiniMode().catch(() => {});
    } else if (state.activeView === 'lyrics' && e.key === '[') {
      e.preventDefault();
      nudgeLyricOffset(-500);
    } else if (state.activeView === 'lyrics' && e.key === ']') {
      e.preventDefault();
      nudgeLyricOffset(500);
    }
  });
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
