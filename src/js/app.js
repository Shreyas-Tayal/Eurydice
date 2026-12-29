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
import { createDemoBackend, DemoSynthPlayer } from './demo-mode.js';
import { createWebSpotifyBackend } from './web-spotify.js';
import { showToast } from './toast.js';

const IS_TAURI = Boolean(window.__TAURI__?.core?.invoke);
const rawInvoke = IS_TAURI ? window.__TAURI__.core.invoke : async () => null;
const RELEASES_URL = 'https://github.com/Shreyas-Tayal/Eurydice/releases';

const webBackend = IS_TAURI ? null : createWebSpotifyBackend();
let demoBackend = null;
let demoSynth = null;

const DEMO_INTERCEPTED_CMDS = new Set([
  'get_playlists',
  'get_playlist_tracks',
  'get_liked_songs',
  'get_liked_uris',
  'push_liked_changes',
  'get_artist_detail',
  'get_album_detail',
  'search_spotify',
  'get_remote_playback_state',
  'save_volume',
  'clear_cache',
]);

async function invoke(cmd, args = {}) {
  if (state?.isDemoMode && demoBackend && DEMO_INTERCEPTED_CMDS.has(cmd)) {
    return demoBackend.handleInvoke(cmd, args);
  }
  if (!IS_TAURI && webBackend) {
    if (cmd === 'open_external_url' && args?.url) {
      window.open(args.url, '_blank', 'noopener,noreferrer');
      return null;
    }
    return webBackend.handleInvoke(cmd, args);
  }
  return rawInvoke(cmd, args);
}

const state = {
  isDemoMode: false,
  bootstrap: null,
  playlists: [],
  activeView: 'home', // 'home' | 'moods' | 'playlist' | 'search' | 'artist' | 'album'
  navHistory: [],
  moodsFilter: '',
  moodsSort: 'last_played',
  lastPlayedByPlaylist: new Map(), // playlistId (or 'liked') -> epochMs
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
  sortBy: 'custom',
  sortDir: 'asc',
  viewMode: (localStorage.getItem('eurydice_view_mode') ?? localStorage.getItem('featherplay_view_mode')) === 'compact' ? 'compact' : 'list',
  theme: localStorage.getItem('eurydice_theme') || localStorage.getItem('featherplay_theme') || 'violet',
  playbackShuffle: (localStorage.getItem('eurydice_playback_shuffle') ?? localStorage.getItem('featherplay_playback_shuffle')) === 'true',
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
    position_ms: 0,
    duration_ms: 0,
    volume_percent: 80,
    status_message: 'Disconnected',
  },
  isSeeking: false,
  searchQuery: '',
  searchOffset: 0,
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
const LAST_PLAYED_MAX_ENTRIES = 60;
const LAST_PLAYED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RECENTLY_PLAYED_SHELF_LIMIT = 10;

function pruneLastPlayedMap() {
  const cutoff = Date.now() - LAST_PLAYED_MAX_AGE_MS;
  const fresh = Array.from(state.lastPlayedByPlaylist.entries())
    .filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts) && ts >= cutoff)
    .sort((a, b) => b[1] - a[1])
    .slice(0, LAST_PLAYED_MAX_ENTRIES);
  state.lastPlayedByPlaylist = new Map(fresh);
  return fresh;
}

function loadLastPlayedFromStorage() {
  state.lastPlayedByPlaylist.clear();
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
  } catch {
    // Ignore storage quota errors
  }
}

function recordPlaylistPlayed(playlistId) {
  if (!playlistId) return;
  state.lastPlayedByPlaylist.set(playlistId, Date.now());
  saveLastPlayedToStorage();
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
  btn.innerHTML = liked ? ICON_LIKED_SVG : ICON_UNLIKED_SVG;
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
let hibernateTimer = null;
let hibernateSecondTrimTimer = null;

function isWindowHidden() {
  return document.hidden || state.isMinimized;
}

function isWindowBackgrounded() {
  return isWindowHidden() || !state.isFocused;
}

function startProgressTicker() {
  if (progressTickTimer !== null) return;
  progressTickTimer = window.setInterval(() => {
    if (isWindowBackgrounded()) return;
    if (state.playback.is_playing && !state.isSeeking && state.playback.duration_ms > 0) {
      const now = Date.now();
      const elapsed = Math.max(0, now - state.lastPlaybackSyncAt);
      state.lastPlaybackSyncAt = now;
      state.playback.position_ms = Math.min(
        state.playback.position_ms + elapsed,
        state.playback.duration_ms
      );
      renderProgress();
    }
  }, 500);
}

function stopProgressTicker() {
  if (progressTickTimer !== null) {
    window.clearInterval(progressTickTimer);
    progressTickTimer = null;
  }
}

function enterBackgroundHibernate() {
  if (!isWindowHidden() || state.isHibernated) return;
  state.isHibernated = true;

  // Unmount all UI DOM trees & cover art so Chromium frees decoded full-res bitmaps while minimized.
  // Spotify Web Playback SDK runs in its own hidden iframe so 256 kbps AAC playback is untouched.
  els.homeContent.innerHTML = '';
  if (els.moodsContent) els.moodsContent.innerHTML = '';
  els.trackList.innerHTML = '';
  state.virtualRangeKey = '';
  els.artistContent.innerHTML = '';
  els.albumContent.innerHTML = '';
  els.searchResultsArea.innerHTML = '';
  els.playlistList.innerHTML = '';
  els.heroCover.innerHTML = '';
  if (els.playlistHero) {
    els.playlistHero.style.removeProperty('--hero-banner-img');
    els.playlistHero.classList.remove('has-banner', 'is-liked-banner');
  }
  els.nowArt.innerHTML = '';

  // Keep only the currently playing track in the metadata index
  const activeUri = state.playback.current_track_uri;
  const activeMeta = activeUri ? state.trackIndexByUri.get(activeUri) : null;
  state.trackIndexByUri.clear();
  if (activeUri && activeMeta) {
    state.trackIndexByUri.set(activeUri, activeMeta);
  }
}

function exitBackgroundHibernate() {
  window.clearTimeout(hibernateTimer);
  hibernateTimer = null;
  window.clearTimeout(hibernateSecondTrimTimer);
  hibernateSecondTrimTimer = null;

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
  if (state.playback.volume_percent !== undefined) {
    els.volumeSlider.value = String(state.playback.volume_percent);
  }
  els.btnConnectPill.classList.toggle('connected', !!state.playback.connected);
  els.connectLabel.textContent =
    state.playback.status_message ||
    (state.playback.connected ? `${state.playback.device_name} • 256 kbps AAC` : 'Disconnected');
  renderProgress();
  renderNowPlayingMeta();
  renderHeroPlayButton();

  if (!state.isHibernated) {
    if (state.activeView === 'playlist' && state.displayTracks.length > 0) {
      renderTrackList();
    } else if (state.activeView === 'album' && state.activeAlbum) {
      renderAlbumPage(state.activeAlbum);
    } else if (state.activeView === 'artist' && state.activeArtist) {
      renderArtistPage(state.activeArtist);
    } else if (state.activeView === 'search' && state.searchResults) {
      const tracksSection = document.getElementById('search-tracks-section');
      if (tracksSection) renderSearchTracksSection(tracksSection, state.searchResults);
    }
    return;
  }

  state.isHibernated = false;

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
  } else if (state.activeView === 'album' && state.activeAlbum) {
    for (const t of state.activeAlbum.tracks || []) indexTrack(t);
    renderAlbumPage(state.activeAlbum);
  } else if (state.activeView === 'search') {
    if (state.searchResults) {
      renderCatalogSearchResults(state.searchResults);
    } else {
      els.searchResultsArea.innerHTML =
        '<p class="empty-hint">Search Spotify\'s catalog (10 results per page to stay within personal-tier limits).</p>';
    }
  }
}

function handleVisibilityChange() {
  if (isWindowHidden()) {
    // Minimized / fully hidden: pause UI ticker & unmount DOM immediately
    stopProgressTicker();
    stopRemotePlaybackPoll();
    window.clearTimeout(hibernateTimer);
    enterBackgroundHibernate();
  } else if (!state.isFocused) {
    // Unfocused (e.g. maximized behind Chrome / VS Code): pause UI ticker & skip DOM updates
    // while keeping visual DOM intact for Alt+Tab; Rust trims Win32 working sets after 5s!
    stopProgressTicker();
    stopRemotePlaybackPoll();
  } else {
    exitBackgroundHibernate();
    if (!sdkPlayer.isActiveDevice || !state.playback.is_playing) {
      syncRemotePlaybackState(true, { forceCheck: true });
    }
  }
}

let remotePollTimer = null;

function isControllingRemote() {
  return Boolean(!sdkPlayer.isActiveDevice && state.playback.remote_device_id);
}

function stopRemotePlaybackPoll() {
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
      if (!sdkPlayer.isActiveDevice) {
        applyPlaybackState({
          is_active_local: false,
          remote_device_id: null,
          remote_device_name: null,
          is_playing: false,
          status_message: sdkPlayer.connected
            ? `${state.playback.device_name} • 256 kbps AAC`
            : 'Disconnected',
        });
      }
      stopRemotePlaybackPoll();
      return null;
    }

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
  navSearch: document.getElementById('nav-search'),
  navLiked: document.getElementById('nav-liked'),
  navLikedBadge: document.getElementById('nav-liked-badge'),
  navRefreshMixes: document.getElementById('nav-refresh-mixes'),
  navRefreshMixesLabel: document.getElementById('nav-refresh-mixes-label'),
  inputPlaylistFilter: document.getElementById('input-playlist-filter'),
  playlistList: document.getElementById('playlist-list'),
  userAvatar: document.getElementById('user-avatar'),
  userName: document.getElementById('user-name'),
  userTier: document.getElementById('user-tier'),
  btnRefreshLibrary: document.getElementById('btn-refresh-library'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  btnLogout: document.getElementById('btn-logout'),

  homeView: document.getElementById('home-view'),
  homeContent: document.getElementById('home-content'),
  moodsView: document.getElementById('moods-view'),
  moodsContent: document.getElementById('moods-content'),
  btnMoodsBack: document.getElementById('btn-moods-back'),
  playlistView: document.getElementById('playlist-view'),
  searchView: document.getElementById('search-view'),
  artistView: document.getElementById('artist-view'),
  albumView: document.getElementById('album-view'),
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
  timeElapsed: document.getElementById('time-elapsed'),
  timeTotal: document.getElementById('time-total'),
  seekSlider: document.getElementById('seek-slider'),
  btnConnectPill: document.getElementById('btn-connect-pill'),
  connectLabel: document.getElementById('connect-label'),
  volumeSlider: document.getElementById('volume-slider'),

  mixesModal: document.getElementById('mixes-modal'),
  btnCloseMixes: document.getElementById('btn-close-mixes'),
  mixesChecklistSection: document.getElementById('mixes-checklist-section'),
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
  modalTheme: document.getElementById('modal-theme'),
  modalClientId: document.getElementById('modal-client-id'),
  modalDeviceName: document.getElementById('modal-device-name'),
  modalRedirectPort: document.getElementById('modal-redirect-port'),
  btnClearCache: document.getElementById('btn-clear-cache'),
};

function applyTheme(themeName) {
  const valid = ['violet', 'teal', 'amber', 'sky', 'coral', 'silver', 'emerald'];
  const chosen = valid.includes(themeName) ? themeName : 'violet';
  state.theme = chosen;
  document.documentElement.dataset.theme = chosen;
  localStorage.setItem('eurydice_theme', chosen);
  if (els.modalTheme) {
    els.modalTheme.value = chosen;
  }
}

function setupFramelessWindowControls() {
  const btnMin = document.getElementById('btn-win-min');
  const btnMax = document.getElementById('btn-win-max');
  const btnClose = document.getElementById('btn-win-close');
  const iconMax = document.getElementById('win-icon-max');
  const iconRestore = document.getElementById('win-icon-restore');

  const syncMaxIcon = async (knownMax = null) => {
    try {
      const isMax = knownMax !== null ? Boolean(knownMax) : await invoke('window_is_maximized');
      iconMax?.classList.toggle('hidden', isMax);
      iconRestore?.classList.toggle('hidden', !isMax);
      if (btnMax) btnMax.title = isMax ? 'Restore' : 'Maximize';
    } catch {
      // Non-fatal
    }
  };

  btnMin?.addEventListener('click', () => invoke('window_minimize').catch(() => {}));
  btnMax?.addEventListener('click', async () => {
    try {
      const isMax = await invoke('window_toggle_maximize');
      syncMaxIcon(isMax);
    } catch {
      // Non-fatal
    }
  });
  btnClose?.addEventListener('click', () => invoke('window_close').catch(() => {}));

  // Allow dragging the frameless window from the top strip or empty header/banner areas,
  // and double-clicking empty header/banner space to maximize/restore.
  const isDragSurface = (target) => {
    if (!target || typeof target.closest !== 'function') return false;
    if (
      target.closest(
        'button, a, input, select, textarea, [role="button"], .clickable, .window-controls, .modal-card'
      )
    ) {
      return false;
    }
    return Boolean(
      target.closest(
        '.window-drag-strip, .sidebar-header, .playlist-hero, .home-header, .catalog-search-header'
      )
    );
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
    document.body.classList.add('is-web-preview');
  }
  applyTheme(state.theme);
  if (IS_TAURI) {
    setupFramelessWindowControls();
  }
  loadPendingLikesFromStorage();
  loadLastPlayedFromStorage();
  bindEvents();
  renderSortMenu();
  renderViewMode();
  renderPlaybackShuffleButton();
  renderPendingLikesUi();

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
  if (!IS_TAURI && webBackend) {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1') {
      await enterDemoMode();
      return;
    }
    const cb = await webBackend.handleOAuthCallbackIfPresent();
    if (cb.handled && cb.error) {
      showToast(cb.error, 'error');
    }
  }
  try {
    const info = await invoke('get_bootstrap_state');
    state.bootstrap = info;
    els.inputClientId.value = info.client_id || '';
    els.inputDeviceName.value = info.device_name || (IS_TAURI ? 'Eurydice' : 'Eurydice Web');
    els.inputRedirectPort.value = info.redirect_port || 43821;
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

async function connectSdkPlayer(showSuccessToast = false) {
  const deviceName = state.bootstrap?.device_name || 'Eurydice';
  const volume = state.playback.volume_percent ?? 80;
  try {
    const deviceId = await sdkPlayer.connect(deviceName, volume);
    if (showSuccessToast) {
      showToast(`Connected as ${deviceName} (256 kbps AAC)`);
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
  if (els.btnLogout) {
    els.btnLogout.dataset.tooltip = state.isDemoMode ? 'Exit Demo & Sign In' : 'Sign out';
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
  demoBackend = createDemoBackend();
  demoSynth?.stop();
  demoSynth = new DemoSynthPlayer({
    onStateChange: (partial) => applyPlaybackState(partial),
    getTrackByUri: (uri) => demoBackend.getTrackByUri(uri) || state.trackIndexByUri.get(uri),
  });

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
  loadLastPlayedFromStorage();
  renderPendingLikesUi();
  applyPlaybackState({
    connected: false,
    is_active_local: false,
    is_playing: false,
    current_track_uri: null,
    current_track_meta: null,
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
      message: "Last sync time isn't recorded yet — press Sync to make sure this mirror is up to date with Spotify.",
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

function getMoodAndOtherPlaylists() {
  return state.playlists
    .filter((p) => isAutogeneratedMixPlaylist(p) && !isCoreOrDailyMixPlaylist(p))
    .sort((a, b) => {
      const ta = state.lastPlayedByPlaylist.get(a.id) || 0;
      const tb = state.lastPlayedByPlaylist.get(b.id) || 0;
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
    const pl = byId.get(id);
    if (pl) items.push(pl);
  }
  return items;
}

function openHomePage() {
  state.activeView = 'home';
  updateViewVisibility();
  renderSidebarPlaylists();
  renderHomePage();
}

function openMoodsPage() {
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
    // Default: most recently played mood playlists first
    filtered = filtered.slice().sort((a, b) => {
      const ta = state.lastPlayedByPlaylist.get(a.id) || 0;
      const tb = state.lastPlayedByPlaylist.get(b.id) || 0;
      if (tb !== ta) return tb - ta;
      return cleanMixTitle(a.name).localeCompare(cleanMixTitle(b.name));
    });
  }

  if (countEl) {
    countEl.textContent = q
      ? `${filtered.length} of ${allMoods.length} playlists`
      : `${allMoods.length} ${allMoods.length === 1 ? 'playlist' : 'playlists'}`;
  }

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
      <p class="moods-sub">Browse, search, and quick-play all your mirrored mood, genre, and editorial playlists.</p>
    </div>
  `;

  if (!state.isDemoMode) {
    const actions = document.createElement('div');
    actions.className = 'home-header-actions';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-primary';
    addBtn.textContent = '+ Add Mood / Mix';
    addBtn.disabled = state.isRefreshingMixes;
    addBtn.addEventListener('click', openAddMixModal);

    const checklistBtn = document.createElement('button');
    checklistBtn.type = 'button';
    checklistBtn.className = 'btn btn-ghost';
    checklistBtn.textContent = '☑ Sync Checklist';
    checklistBtn.disabled = state.isRefreshingMixes;
    checklistBtn.addEventListener('click', openMixesModalAndCheck);

    actions.append(addBtn, checklistBtn);
    header.appendChild(actions);
  }
  frag.appendChild(header);

  const controls = document.createElement('div');
  controls.className = 'moods-controls-bar';

  const filterInput = document.createElement('input');
  filterInput.id = 'input-moods-filter';
  filterInput.type = 'search';
  filterInput.className = 'moods-filter-input';
  filterInput.placeholder = 'Filter mood playlists (Ctrl+F)...';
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

function renderHomePage() {
  if (!els.homeContent) return;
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
          ? 'Interactive Demo Mode — built-in Web Audio synth preview (no Spotify account linked).'
          : 'Your autogenerated mixes &amp; library — zero bloat.'
      }</p>
    </div>
  `;
  const headerActions = document.createElement('div');
  headerActions.className = 'home-header-actions';

  if (state.isDemoMode) {
    if (!IS_TAURI) {
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-ghost';
      dlBtn.textContent = 'Windows App (.exe) ↗';
      dlBtn.addEventListener('click', () => window.open(RELEASES_URL, '_blank', 'noopener,noreferrer'));
      headerActions.appendChild(dlBtn);
    }
    const signInBtn = document.createElement('button');
    signInBtn.type = 'button';
    signInBtn.className = 'btn btn-primary';
    signInBtn.textContent = 'Sign in with Spotify';
    signInBtn.addEventListener('click', exitDemoMode);
    headerActions.appendChild(signInBtn);
  } else if (!IS_TAURI) {
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn-ghost';
    dlBtn.textContent = 'Windows App (.exe) ↗';
    dlBtn.addEventListener('click', () => window.open(RELEASES_URL, '_blank', 'noopener,noreferrer'));
    headerActions.appendChild(dlBtn);
  } else {
    const addMixBtn = document.createElement('button');
    addMixBtn.type = 'button';
    addMixBtn.className = 'btn btn-ghost';
    addMixBtn.textContent = '+ Add Mood / Mix';
    addMixBtn.disabled = state.isRefreshingMixes;
    addMixBtn.addEventListener('click', openAddMixModal);

    const checklistBtn = document.createElement('button');
    checklistBtn.type = 'button';
    checklistBtn.className = 'btn btn-ghost';
    checklistBtn.textContent = '☑ Sync Checklist';
    checklistBtn.disabled = state.isRefreshingMixes;
    checklistBtn.dataset.tooltip = 'Pick specific mixes or mood playlists to sync';
    checklistBtn.addEventListener('click', openMixesModalAndCheck);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-secondary';
    refreshBtn.textContent = state.isRefreshingMixes ? 'Refreshing...' : '✦ Refresh Mixes';
    refreshBtn.disabled = state.isRefreshingMixes;
    refreshBtn.dataset.tooltip = 'Refresh Daylist, Discover Weekly & Daily Mix 1–6';
    refreshBtn.addEventListener('click', handleRefreshMixesClick);

    headerActions.append(addMixBtn, checklistBtn, refreshBtn);
  }
  header.appendChild(headerActions);
  frag.appendChild(header);

  if (state.isDemoMode) {
    const demoBanner = document.createElement('div');
    demoBanner.className = 'demo-synth-banner';
    demoBanner.innerHTML = `
      <div class="demo-synth-banner-copy">
        <span class="demo-synth-banner-title">✦ Built-in Web Audio Synth Preview</span>
        <span class="demo-synth-banner-sub">Press Play on any playlist or song to hear a live procedural chord synth generated locally — test shuffle, sorting, themes, Liked Songs staging, and taskbar controls with zero Spotify login.</span>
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
  if (coreAndDailyMixes.length === 0 && IS_TAURI) {
    const mixHead = document.createElement('div');
    mixHead.className = 'home-section-head';
    mixHead.innerHTML = `<h2>Made For You</h2>`;
    frag.appendChild(mixHead);

    const empty = document.createElement('div');
    empty.className = 'mix-empty-card';
    empty.innerHTML = `
      <div>
        <h3>No mirrored mixes loaded yet</h3>
        <p>Click <strong>Refresh Mixes</strong> to sync Daylist, Discover Weekly, and Daily Mix 1–6.</p>
      </div>
    `;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = 'Refresh Mixes';
    btn.addEventListener('click', handleRefreshMixesClick);
    empty.appendChild(btn);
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
    addMoreBtn.addEventListener('click', openAddMixModal);
    frag.appendChild(
      buildHomeShelfSection(
        'Mood & Spotify Playlists',
        moodAndOtherMirrors,
        'mood',
        state.isDemoMode ? null : addMoreBtn,
        openMoodsPage
      )
    );
  }

  // Section 3: Your Playlists (horizontal carousel showing all personal playlists)
  if (otherPlaylists.length > 0) {
    frag.appendChild(buildHomeShelfSection('Your Playlists', otherPlaylists, 'user'));
  }

  els.homeContent.appendChild(frag);
}

function buildHomeShelfSection(title, items, kind, extraActionEl = null, onTitleClick = null) {
  const section = document.createElement('section');
  section.className = 'home-section';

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
  items.forEach((pl) => shelf.appendChild(buildHomePlaylistCard(pl, kind)));

  const updateArrows = () => {
    const maxScroll = Math.max(0, shelf.scrollWidth - shelf.clientWidth);
    const hasOverflow = maxScroll > 6;
    btnLeft.classList.toggle('hidden', !hasOverflow);
    btnRight.classList.toggle('hidden', !hasOverflow);
    btnLeft.disabled = shelf.scrollLeft <= 2;
    btnRight.disabled = shelf.scrollLeft >= maxScroll - 2;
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

function buildHomePlaylistCard(pl, kind = 'user') {
  const isMirrored = kind === 'mix' || kind === 'mood' || isAutogeneratedMixPlaylist(pl);
  const card = document.createElement('div');
  card.className = 'media-card mix-card';
  card.role = 'button';
  card.tabIndex = 0;

  const displayName = pl.isLiked ? 'Liked Songs' : isMirrored ? cleanMixTitle(pl.name) : pl.name;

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
    img.src = pl.image_url;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = displayName;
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
  quickPlay.setAttribute('aria-label', `${isPlayingThisCard ? 'Pause' : 'Play'} ${displayName}`);
  quickPlay.innerHTML = isPlayingThisCard
    ? `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z" /></svg>`
    : `<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.86-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z" /></svg>`;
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
    subEl.textContent = `${pl.track_count} tracks • ${age || 'just now'}`;
  } else if (pl.isLiked) {
    subEl.textContent = pl.track_count > 0 ? `${pl.track_count} liked songs` : 'Liked Songs';
  } else {
    subEl.textContent = `${pl.track_count} tracks`;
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
    sub.textContent = `${pl.track_count} tracks • ${pl.owner_name}`;
    meta.append(name, sub);

    btn.append(thumb, meta);
    btn.addEventListener('click', () => selectPlaylist(pl.id, false));
    frag.appendChild(btn);
  }

  els.playlistList.appendChild(frag);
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
      renderHomePage();
    } else if (state.activeView === 'moods') {
      renderMoodsGridOnly();
    }
  } catch (err) {
    showToast(`Playback failed: ${err}`, 'error');
  }
}

async function selectPlaylist(playlistId, forceRefresh) {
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

async function selectLikedSongs(forceRefresh) {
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

function renderHero(meta, tracks) {
  els.heroType.textContent = meta?.isLiked
    ? 'COLLECTION'
    : isAutogeneratedMixPlaylist(meta)
      ? 'SPOTIFY MIX'
      : 'PLAYLIST';
  els.heroTitle.textContent = isAutogeneratedMixPlaylist(meta)
    ? cleanMixTitle(meta?.name || 'Mix')
    : meta?.name || 'Playlist';
  const countText = `${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}`;
  const durText = tracks.length > 0 ? ` • ${formatTotalDuration(tracks)}` : '';
  const owner = meta?.owner_name ? `${meta.owner_name} • ` : '';
  const syncedText =
    !meta?.isLiked && isAutogeneratedMixPlaylist(meta) && meta?.last_synced_at
      ? ` • Synced ${formatRelativeAge(meta.last_synced_at)}`
      : '';
  els.heroSubtitle.textContent = `${owner}${countText}${durText}${syncedText}`;

  els.heroCover.innerHTML = '';
  els.heroCover.classList.toggle('hidden', Boolean(meta?.isLiked));
  if (meta?.image_url && !meta?.isLiked) {
    const img = document.createElement('img');
    img.src = meta.image_url;
    img.alt = meta.name || '';
    els.heroCover.appendChild(img);
    if (els.playlistHero) {
      els.playlistHero.style.setProperty('--hero-banner-img', `url("${meta.image_url.replace(/"/g, '\\"')}")`);
      els.playlistHero.classList.add('has-banner');
      els.playlistHero.classList.remove('is-liked-banner');
    }
  } else {
    els.heroCover.textContent = meta?.isLiked ? '' : '♪';
    if (els.playlistHero) {
      els.playlistHero.style.removeProperty('--hero-banner-img');
      els.playlistHero.classList.remove('has-banner');
      els.playlistHero.classList.toggle('is-liked-banner', Boolean(meta?.isLiked));
    }
  }

  if (els.btnRefreshTracks) {
    els.btnRefreshTracks.dataset.tooltip =
      !meta?.isLiked && isAutogeneratedMixPlaylist(meta)
        ? `Sync ${cleanMixTitle(meta.name)} from Spotify`
        : 'Sync playlist from Spotify';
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

function toSmallThumb(url) {
  if (!url) return null;
  // Spotify CDN encodes 640px as ab67616d0000b273 and 64px as ab67616d00004851 (100x less decoded RAM)
  return url.replace('ab67616d0000b273', 'ab67616d00004851');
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
    els.trackList.scrollTop = 0;
    if (els.playlistHero) {
      els.playlistHero.classList.remove('is-compact');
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
      // Re-sync virtual rows after the transition frees ~200px of viewport height
      window.setTimeout(() => renderVirtualTrackWindow(true), 210);
    }
  } else if (isCompact && st < 16) {
    els.playlistHero.classList.remove('is-compact');
    window.setTimeout(() => renderVirtualTrackWindow(true), 210);
  }
}

/**
 * Virtualized track list renderer: mounts only ~20-30 visible DOM rows regardless
 * of playlist length (keeps DOM & decoded image RAM tiny even on 1,000+ song playlists).
 */
function renderVirtualTrackWindow(force = false) {
  const filtered = state.filteredTracks;
  if (!filtered || filtered.length === 0) {
    els.trackList.innerHTML = state.displayTracks.length === 0
      ? '<p class="empty-hint">No playable tracks found in this playlist.</p>'
      : '<p class="empty-hint">No tracks match your filter.</p>';
    return;
  }

  const rowHeight = getRowHeight();
  const totalHeight = filtered.length * rowHeight;
  const scrollTop = els.trackList.scrollTop || 0;
  const viewportHeight = els.trackList.clientHeight || 600;
  const overscan = 6;

  const startIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const endIdx = Math.min(
    filtered.length,
    Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan
  );

  const currentUri = state.playback.current_track_uri || '';
  const rangeKey = `${startIdx}:${endIdx}:${rowHeight}:${filtered.length}:${currentUri}:${state.playback.is_playing}`;
  if (!force && rangeKey === state.virtualRangeKey) {
    return;
  }
  state.virtualRangeKey = rangeKey;

  let spacer = els.trackList.firstElementChild;
  if (!spacer || !spacer.classList.contains('virtual-spacer')) {
    els.trackList.innerHTML = '';
    spacer = document.createElement('div');
    spacer.className = 'virtual-spacer';
    els.trackList.appendChild(spacer);
  }
  spacer.style.height = `${totalHeight}px`;

  const frag = document.createDocumentFragment();
  const isCompact = state.viewMode === 'compact';

  for (let vi = startIdx; vi < endIdx; vi++) {
    const { track, displayIndex } = filtered[vi];
    const row = document.createElement('div');
    const isPlaying = currentUri && track.uri === currentUri;
    row.className = `track-row virtual-row${isPlaying ? ' is-playing' : ''}`;
    row.style.transform = `translateY(${vi * rowHeight}px)`;
    row.dataset.uri = track.uri;
    row.dataset.index = String(displayIndex);

    const colNum = document.createElement('span');
    colNum.className = 'col-num';
    colNum.textContent = isPlaying && state.playback.is_playing ? '▶' : String(displayIndex + 1);

    const colTitle = document.createElement('div');
    colTitle.className = 'track-title-cell';
    if (!isCompact) {
      const thumbUrl = toSmallThumb(track.album_thumb_url || track.album_art_url);
      if (thumbUrl) {
        const img = document.createElement('img');
        img.className = 'track-art';
        img.src = thumbUrl;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = '';
        colTitle.appendChild(img);
      } else {
        const placeholder = document.createElement('div');
        placeholder.className = 'track-art';
        colTitle.appendChild(placeholder);
      }
    }

    const textWrap = document.createElement('div');
    textWrap.className = 'track-text';
    const titleEl = document.createElement('div');
    titleEl.className = 'track-name';
    titleEl.textContent = track.name;
    if (state.activePlaylistId === 'liked' && state.pendingLikes.has(track.uri)) {
      const pend = document.createElement('span');
      pend.className = 'pending-pill';
      pend.textContent = 'Pending';
      titleEl.appendChild(pend);
    }
    const artistEl = document.createElement('div');
    artistEl.className = 'track-artist';
    if (track.explicit) {
      const badge = document.createElement('span');
      badge.className = 'explicit-tag';
      badge.textContent = 'E';
      artistEl.appendChild(badge);
    }
    appendArtistLinks(artistEl, track.artists, track.artist_ids);
    textWrap.append(titleEl, artistEl);
    colTitle.appendChild(textWrap);

    const colAlbum = document.createElement('span');
    colAlbum.className = 'track-album';
    if (track.album_id && track.album_name) {
      const albBtn = document.createElement('button');
      albBtn.type = 'button';
      albBtn.className = 'meta-link';
      albBtn.textContent = track.album_name;
      albBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openAlbumPage(track.album_id);
      });
      colAlbum.appendChild(albBtn);
    } else {
      colAlbum.textContent = track.album_name;
    }

    const colDate = document.createElement('span');
    colDate.className = 'track-date';
    colDate.textContent = formatAddedDate(track.added_at);

    const colLike = createTrackLikeButton(track);

    const colDur = document.createElement('span');
    colDur.className = 'col-dur track-dur';
    colDur.textContent = formatDuration(track.duration_ms);

    row.append(colNum, colTitle, colAlbum, colDate, colLike, colDur);
    row.addEventListener('click', () => handleTrackRowClick(track, displayIndex));
    frag.appendChild(row);
  }

  spacer.replaceChildren(frag);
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
  state.queueOutOfSync = false;
  state.queueDirtyFromUri = null;

  if (state.isDemoMode && demoSynth) {
    await demoSynth.playQueue(uris, startIndex, seekToMs);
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
}

async function smartTogglePlay() {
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
  await sdkPlayer.seek(pos);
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
  els.homeView.classList.toggle('hidden', v !== 'home');
  if (els.moodsView) els.moodsView.classList.toggle('hidden', v !== 'moods');
  els.playlistView.classList.toggle('hidden', v !== 'playlist');
  els.searchView.classList.toggle('hidden', v !== 'search');
  els.artistView.classList.toggle('hidden', v !== 'artist');
  els.albumView.classList.toggle('hidden', v !== 'album');
  els.navHome.classList.toggle('active', v === 'home' || v === 'moods');
  els.navSearch.classList.toggle('active', v === 'search');
  els.navLiked.classList.toggle('active', v === 'playlist' && state.activePlaylistId === 'liked');

  // Release DOM nodes & decoded cover bitmaps in hidden views to keep WebView2 RAM lean
  if (v !== 'home' && els.homeContent.childElementCount > 0) {
    els.homeContent.innerHTML = '';
  }
  if (v !== 'moods' && els.moodsContent && els.moodsContent.childElementCount > 0) {
    els.moodsContent.innerHTML = '';
  }
  if (v !== 'playlist' && els.trackList.childElementCount > 0) {
    els.trackList.innerHTML = '';
    state.virtualRangeKey = '';
  }
  if (v !== 'playlist' || state.activePlaylistId !== 'liked') {
    // Free full Liked Songs track objects whenever not viewing Liked Songs (keep only lightweight URI Set)
    state.serverLikedTracks = [];
  }
  if (v !== 'artist' && els.artistContent.childElementCount > 0) {
    els.artistContent.innerHTML = '';
  }
  if (v !== 'album' && els.albumContent.childElementCount > 0) {
    els.albumContent.innerHTML = '';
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

function pushNavSnapshot() {
  state.navHistory.push({
    view: state.activeView,
    artistId: state.activeArtist?.artist?.id || null,
    albumId: state.activeAlbum?.album?.id || null,
  });
  if (state.navHistory.length > 20) state.navHistory.shift();
}

function navigateBack() {
  const prev = state.navHistory.pop();
  if (!prev) {
    openHomePage();
    return;
  }
  if (prev.view === 'artist' && prev.artistId) {
    openArtistPage(prev.artistId, false);
  } else if (prev.view === 'album' && prev.albumId) {
    openAlbumPage(prev.albumId, false);
  } else if (prev.view === 'home') {
    openHomePage();
  } else if (prev.view === 'search') {
    state.activeView = 'search';
    updateViewVisibility();
    if (state.searchResults) renderCatalogSearchResults(state.searchResults);
  } else {
    state.activeView = prev.view;
    updateViewVisibility();
    if (prev.view === 'playlist' && state.displayTracks.length > 0) {
      renderTrackList();
    }
  }
}

async function openArtistPage(artistId, recordHistory = true) {
  if (!artistId) return;
  if (recordHistory) pushNavSnapshot();
  state.activeView = 'artist';
  updateViewVisibility();
  renderSidebarPlaylists();
  els.artistContent.innerHTML = '<p class="empty-hint">Loading artist discography...</p>';

  try {
    const detail = await invoke('get_artist_detail', { artistId });
    state.activeArtist = detail;
    renderArtistPage(detail);
  } catch (err) {
    els.artistContent.innerHTML = `<p class="empty-hint">Could not load artist: ${escapeHtml(String(err))}</p>`;
    showToast(`Artist error: ${err}`, 'error');
  }
}

function renderArtistPage(detail) {
  const { artist, albums } = detail;
  els.artistContent.innerHTML = '';
  const frag = document.createDocumentFragment();

  const hero = document.createElement('div');
  hero.className = 'artist-hero';
  const avatar = document.createElement('div');
  avatar.className = 'artist-avatar-lg';
  if (artist.image_url) {
    const img = document.createElement('img');
    img.src = artist.image_url;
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
  const subParts = [followersText, genresText, `${albums.length} releases`].filter(Boolean);
  meta.innerHTML = `
    <div class="hero-label-row"><span class="hero-type">ARTIST</span></div>
    <h1 class="hero-title">${escapeHtml(artist.name)}</h1>
    <p class="hero-subtitle">${escapeHtml(subParts.join(' • '))}</p>
  `;
  hero.append(avatar, meta);
  frag.appendChild(hero);

  // Instant <1 ms local library tracks by this artist (zero extra API calls)
  const libraryMatches = [];
  for (const t of state.trackIndexByUri.values()) {
    if (
      (Array.isArray(t.artist_ids) && t.artist_ids.includes(artist.id)) ||
      (Array.isArray(t.artists) && t.artists.some((a) => a.toLowerCase() === artist.name.toLowerCase()))
    ) {
      libraryMatches.push(t);
    }
  }

  if (libraryMatches.length > 0) {
    const libTitle = document.createElement('h2');
    libTitle.className = 'subview-section-title';
    libTitle.textContent = `In Your Loaded Library (${libraryMatches.length})`;
    frag.appendChild(libTitle);

    const uris = libraryMatches.map((t) => t.uri);
    libraryMatches.slice(0, 10).forEach((track, idx) => {
      const row = buildSimpleTrackRow(track, idx, uris);
      frag.appendChild(row);
    });
  }

  const discTitle = document.createElement('h2');
  discTitle.className = 'subview-section-title';
  discTitle.textContent = `Discography (${albums.length})`;
  frag.appendChild(discTitle);

  if (albums.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = 'No albums or singles found.';
    frag.appendChild(p);
  } else {
    const grid = document.createElement('div');
    grid.className = 'card-grid';
    for (const alb of albums) {
      grid.appendChild(buildAlbumCard(alb));
    }
    frag.appendChild(grid);
  }

  els.artistContent.appendChild(frag);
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
  const frag = document.createDocumentFragment();

  const hero = document.createElement('div');
  hero.className = 'playlist-hero';
  hero.style.padding = '8px 0 18px';

  const cover = document.createElement('div');
  cover.className = 'hero-cover';
  if (album.image_url) {
    const img = document.createElement('img');
    img.src = album.image_url;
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
  const suffix = [year, `${tracks.length} songs`, formatTotalDuration(tracks)].filter(Boolean).join(' • ');
  if (suffix) sub.appendChild(document.createTextNode(` • ${suffix}`));

  meta.append(typeLabel, title, sub);
  hero.append(cover, meta);
  frag.appendChild(hero);

  const actions = document.createElement('div');
  actions.className = 'album-hero-actions';
  const uris = tracks.map((t) => t.uri);
  const isAlbumActive =
    state.playback.current_track_uri && tracks.some((t) => t.uri === state.playback.current_track_uri);
  const playingHere = isAlbumActive && state.playback.is_playing;

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'btn btn-primary';
  playBtn.textContent = playingHere ? '❚❚ Pause' : '▶ Play Album';
  playBtn.addEventListener('click', async () => {
    try {
      if (isAlbumActive) {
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
  frag.appendChild(actions);

  tracks.forEach((track, idx) => {
    frag.appendChild(buildSimpleTrackRow(track, idx, uris));
  });

  els.albumContent.appendChild(frag);
}

function buildSimpleTrackRow(track, idx, uris, displayNum = idx + 1) {
  const isPlaying = state.playback.current_track_uri === track.uri;
  const row = document.createElement('div');
  row.className = `track-row${isPlaying ? ' is-playing' : ''}`;

  const num = document.createElement('span');
  num.className = 'col-num';
  num.textContent = isPlaying && state.playback.is_playing ? '▶' : String(displayNum);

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

function buildAlbumCard(alb) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'media-card';
  const year = alb.release_date ? alb.release_date.slice(0, 4) : '';
  const sub = [year, alb.album_type].filter(Boolean).join(' • ');
  card.innerHTML = `
    <div class="media-card-art">
      ${alb.image_url ? `<img src="${alb.image_url}" loading="lazy" alt="" />` : '♪'}
    </div>
    <div class="media-card-title">${escapeHtml(alb.name)}</div>
    <div class="media-card-sub">${escapeHtml(sub || 'Album')}</div>
  `;
  card.addEventListener('click', () => openAlbumPage(alb.id));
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
    const isCore = isCoreOrDailyMixPlaylist(pl);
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

    const catTag = document.createElement('span');
    catTag.className = `mix-cat-badge ${isCore ? 'cat-core' : 'cat-mood'}`;
    catTag.textContent = isCore ? 'Mix' : 'Mood';
    badges.appendChild(catTag);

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

async function openMixesModalAndCheck() {
  if (state.isDemoMode) {
    showToast('Spicetify Mixes sync is available when signed in with Spotify');
    return;
  }
  els.mixesModal.classList.remove('hidden');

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
          ${status.spicetify_extensions_dir ? 'Detected' : 'Not found (install Spicetify)'}
        </span>
      </div>
      <div class="mixes-status-row">
        <span>eurydice-mirror.js</span>
        <span class="${status.extension_installed ? 'status-ok' : 'status-warn'}">
          ${status.extension_installed ? 'Installed' : 'Not installed yet'}
        </span>
      </div>
    `;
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
  if (state.isDemoMode) {
    showToast('Spicetify Mixes sync is available when signed in with Spotify');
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
  els.mixesModal.classList.add('hidden');
  els.navRefreshMixesLabel.textContent = 'Refreshing...';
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
    els.navRefreshMixesLabel.textContent = 'Refresh Mixes';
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
  els.mixesModal.classList.add('hidden');
  els.navRefreshMixesLabel.textContent = 'Syncing...';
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
    els.navRefreshMixesLabel.textContent = 'Refresh Mixes';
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
  if (state.isDemoMode) {
    showToast('Adding Spotify mood playlists is available when signed in with Spotify');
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
  els.inputCustomMixUrl.value = '';
  state.discoveredMixFilter = '';
  if (els.inputDiscoveredMixFilter) els.inputDiscoveredMixFilter.value = '';
  renderDiscoveredMixesList();
  els.addMixModal.classList.remove('hidden');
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
      img.src = item.image_url;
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
    const catTag = document.createElement('span');
    catTag.className = `mix-cat-badge cat-${item.category}`;
    catTag.textContent =
      item.category === 'mood'
        ? 'Mood'
        : item.category === 'daily'
          ? 'Daily Mix'
          : item.category === 'core'
            ? 'Core'
            : item.category === 'mix'
              ? 'Mix'
              : 'Spotify';
    badges.appendChild(catTag);

    if (alreadyAdded) {
      const addedTag = document.createElement('span');
      addedTag.className = 'mix-added-badge';
      addedTag.textContent = 'In Library';
      badges.appendChild(addedTag);
    }

    info.append(title, badges);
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
  els.btnScanSpotifyMixes.textContent = 'Scanning...';
  els.discoveredMixesList.innerHTML =
    '<p class="empty-hint">Launching Spotify minimized to scan your Mood mixes &amp; playlists (~6–10s)...</p>';

  try {
    const found = await invoke('discover_spotify_mixes');
    state.discoveredMixes = found || [];
    state.selectedDiscoveredUris.clear();
    state.discoveredMixFilter = '';
    if (els.inputDiscoveredMixFilter) els.inputDiscoveredMixFilter.value = '';
    renderDiscoveredMixesList();
    if (state.discoveredMixes.length > 0) {
      showToast(`Found ${state.discoveredMixes.length} Spotify mood & mix playlists`);
      els.inputDiscoveredMixFilter?.focus();
    } else {
      showToast('No additional mixes found — you can still paste any Spotify playlist link above');
    }
  } catch (err) {
    els.discoveredMixesList.innerHTML = `<p class="empty-hint">Scan failed: ${escapeHtml(String(err))}</p>`;
    showToast(`Scan failed: ${err}`, 'error');
  } finally {
    state.isScanningMixes = false;
    els.btnScanSpotifyMixes.disabled = false;
    els.btnScanSpotifyMixes.textContent = 'Scan Spotify';
  }
}

async function handleMirrorCustomUrl(e) {
  e.preventDefault();
  if (state.isRefreshingMixes) return;
  const raw = els.inputCustomMixUrl.value.trim();
  if (!raw) return;

  state.isRefreshingMixes = true;
  els.btnMirrorCustomUrl.disabled = true;
  els.btnMirrorCustomUrl.textContent = 'Mirroring...';
  showToast('Mirroring Spotify playlist...');

  try {
    const res = await invoke('refresh_mixes', { targetUri: raw });
    const secs = (res.duration_ms / 1000).toFixed(1);
    await loadLibrary(true);
    els.addMixModal.classList.add('hidden');
    if (res.mirrored.length > 0) {
      showToast(`Added ${res.mirrored[0]} in ${secs}s`);
    } else if (res.errors?.length > 0) {
      showToast(`Could not mirror playlist: ${res.errors[0]}`, 'error');
    }
  } catch (err) {
    showToast(`${err}`, 'error');
  } finally {
    state.isRefreshingMixes = false;
    els.btnMirrorCustomUrl.disabled = false;
    els.btnMirrorCustomUrl.textContent = 'Add & Mirror';
  }
}

async function handleMirrorSelectedMixes() {
  if (state.isRefreshingMixes || state.selectedDiscoveredUris.size === 0) return;
  const uris = Array.from(state.selectedDiscoveredUris);

  state.isRefreshingMixes = true;
  els.btnMirrorSelectedMixes.disabled = true;
  els.btnMirrorSelectedMixes.textContent = 'Mirroring...';
  els.addMixModal.classList.add('hidden');
  showToast(`Mirroring ${uris.length} selected ${uris.length === 1 ? 'playlist' : 'playlists'}...`);

  try {
    const res = await invoke('refresh_mixes', { targetUris: uris });
    const secs = (res.duration_ms / 1000).toFixed(1);
    state.selectedDiscoveredUris.clear();
    await loadLibrary(true);
    if (res.mirrored.length > 0) {
      showToast(`Mirrored ${res.mirrored.length} ${res.mirrored.length === 1 ? 'playlist' : 'playlists'} in ${secs}s`);
    } else if (res.errors?.length > 0) {
      showToast(`Mirror error: ${res.errors[0]}`, 'error');
    }
  } catch (err) {
    showToast(`Mirror failed: ${err}`, 'error');
  } finally {
    state.isRefreshingMixes = false;
    els.btnMirrorSelectedMixes.textContent = 'Mirror Selected';
    updateSelectedDiscoveredCount();
  }
}

async function runCatalogSearch(query, offset = 0, { isPaging = false } = {}) {
  const q = query.trim();
  if (!q) return;
  const tracksSection = isPaging ? document.getElementById('search-tracks-section') : null;
  const canUpdateInPlace = Boolean(isPaging && tracksSection && q === state.searchQuery && state.searchResults);

  state.searchQuery = q;
  state.searchOffset = offset;

  if (canUpdateInPlace) {
    // Keep Artists/Albums and current scroll position intact while fetching the next page of tracks
    tracksSection.querySelectorAll('.search-pager button').forEach((btn) => {
      btn.disabled = true;
    });
    tracksSection.classList.add('is-loading');
  } else {
    els.searchResultsArea.innerHTML = '<p class="empty-hint">Searching Spotify...</p>';
  }

  try {
    const res = await invoke('search_spotify', { query: q, offset });
    for (const t of res.tracks) {
      indexTrack(t);
    }

    if (canUpdateInPlace) {
      // Preserve existing Artists & Albums from page 1 and only swap the Tracks section in-place
      state.searchResults = {
        ...state.searchResults,
        tracks: res.tracks,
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
    if (canUpdateInPlace) {
      tracksSection.classList.remove('is-loading');
      tracksSection.querySelectorAll('.search-pager button').forEach((btn) => {
        btn.disabled = false;
      });
    } else {
      els.searchResultsArea.innerHTML = `<p class="empty-hint">Search failed: ${escapeHtml(String(err))}</p>`;
    }
    showToast(`Search error: ${err}`, 'error');
  }
}

function renderSearchTracksSection(container, res) {
  container.innerHTML = '';
  const frag = document.createDocumentFragment();

  const tracksHeading = document.createElement('h3');
  tracksHeading.className = 'search-section-title';
  tracksHeading.textContent =
    res.tracks.length > 0
      ? `Tracks (${res.offset + 1}–${res.offset + res.tracks.length})`
      : 'Tracks';
  frag.appendChild(tracksHeading);

  if (res.tracks.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = res.offset > 0 ? 'No more tracks on this page.' : 'No tracks found.';
    frag.appendChild(p);
  } else {
    const uris = res.tracks.map((t) => t.uri);
    res.tracks.forEach((track, idx) => {
      frag.appendChild(buildSimpleTrackRow(track, idx, uris, res.offset + idx + 1));
    });
  }

  const pager = document.createElement('div');
  pager.className = 'search-pager';
  if (res.offset > 0) {
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn btn-secondary btn-sm';
    prevBtn.textContent = 'Previous 10';
    prevBtn.addEventListener('click', () =>
      runCatalogSearch(state.searchQuery, Math.max(0, res.offset - 10), { isPaging: true })
    );
    pager.appendChild(prevBtn);
  }
  if (res.tracks.length === 10) {
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.textContent = 'Next 10';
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

  if (res.artists?.length) {
    const h = document.createElement('h3');
    h.className = 'search-section-title';
    h.textContent = 'Artists';
    frag.appendChild(h);
    const grid = document.createElement('div');
    grid.className = 'card-grid';
    res.artists.slice(0, 6).forEach((a) => grid.appendChild(buildArtistCard(a)));
    frag.appendChild(grid);
  }

  if (res.albums?.length) {
    const h = document.createElement('h3');
    h.className = 'search-section-title';
    h.textContent = 'Albums';
    frag.appendChild(h);
    const grid = document.createElement('div');
    grid.className = 'card-grid';
    res.albums.slice(0, 6).forEach((alb) => grid.appendChild(buildAlbumCard(alb)));
    frag.appendChild(grid);
  }

  const tracksSection = document.createElement('div');
  tracksSection.id = 'search-tracks-section';
  renderSearchTracksSection(tracksSection, res);
  frag.appendChild(tracksSection);

  els.searchResultsArea.appendChild(frag);
}

function applyPlaybackState(pb) {
  if (!pb) return;
  const prevUri = state.playback.current_track_uri;
  const prevPlaying = state.playback.is_playing;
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

  // Skip all DOM mutations & cover decoding while window is minimized or unfocused in background
  if (isWindowBackgrounded() || state.isHibernated) {
    return;
  }

  els.iconPlay.classList.toggle('hidden', state.playback.is_playing);
  els.iconPause.classList.toggle('hidden', !state.playback.is_playing);
  if (pb.volume_percent !== undefined) {
    els.volumeSlider.value = String(state.playback.volume_percent);
  }

  els.btnConnectPill.classList.toggle('connected', !!state.playback.connected);
  els.connectLabel.textContent = state.playback.status_message || (state.playback.connected ? `${state.playback.device_name} • 256 kbps AAC` : 'Disconnected');

  renderProgress();
  renderNowPlayingMeta();
  renderHeroPlayButton();

  if (prevUri !== state.playback.current_track_uri || prevPlaying !== state.playback.is_playing) {
    if (state.activeView === 'home') {
      renderHomePage();
    } else if (state.activeView === 'moods') {
      renderMoodsGridOnly();
    } else if (state.activeView === 'playlist') {
      renderTrackList();
    } else if (state.activeView === 'album' && state.activeAlbum) {
      renderAlbumPage(state.activeAlbum);
    } else if (state.activeView === 'artist' && state.activeArtist) {
      renderArtistPage(state.activeArtist);
    } else if (state.activeView === 'search' && state.searchResults) {
      const tracksSection = document.getElementById('search-tracks-section');
      if (tracksSection) renderSearchTracksSection(tracksSection, state.searchResults);
    }
  }
}

function renderProgress() {
  const dur = state.playback.duration_ms || 0;
  const pos = Math.min(state.playback.position_ms || 0, dur);
  els.timeElapsed.textContent = formatDuration(pos);
  els.timeTotal.textContent = formatDuration(dur);
  if (!state.isSeeking) {
    els.seekSlider.max = String(Math.max(dur, 1));
    els.seekSlider.value = String(pos);
  }
}

function renderNowPlayingMeta() {
  const uri = state.playback.current_track_uri;
  if (!uri) return;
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
  els.nowArt.innerHTML = '';
  if (track.album_art_url) {
    const img = document.createElement('img');
    img.src = track.album_art_url;
    img.alt = '';
    els.nowArt.appendChild(img);
  }
  if (els.btnNowLike) {
    els.btnNowLike.classList.remove('hidden');
    els.btnNowLike.dataset.likeUri = uri;
    applyLikeButtonState(els.btnNowLike, uri);
  }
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
      showToast('Redirect URI copied');
    } catch {
      showToast('Select and copy the URI manually', 'error');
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

  els.navHome.addEventListener('click', openHomePage);
  els.btnMoodsBack?.addEventListener('click', openHomePage);

  els.navSearch.addEventListener('click', () => {
    state.activeView = 'search';
    updateViewVisibility();
    renderSidebarPlaylists();
    if (state.searchResults) {
      renderCatalogSearchResults(state.searchResults);
    } else if (!els.searchResultsArea.childElementCount) {
      els.searchResultsArea.innerHTML =
        '<p class="empty-hint">Search Spotify\'s catalog (10 results per page to stay within personal-tier limits).</p>';
    }
    els.inputCatalogSearch.focus();
  });

  els.navLiked.addEventListener('click', () => selectLikedSongs(false));
  els.navRefreshMixes.addEventListener('click', openMixesModalAndCheck);
  els.btnArtistBack.addEventListener('click', navigateBack);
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

  els.btnCloseMixes.addEventListener('click', () => {
    els.mixesModal.classList.add('hidden');
  });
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

  els.btnCloseAddMix.addEventListener('click', () => {
    els.addMixModal.classList.add('hidden');
  });
  els.customMixForm.addEventListener('submit', handleMirrorCustomUrl);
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

  els.inputTrackFilter.addEventListener('input', (e) => {
    state.trackFilter = e.target.value;
    renderTrackList(true);
  });

  let virtualScrollRaf = 0;
  els.trackList.addEventListener(
    'scroll',
    () => {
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
    if (state.activeView === 'playlist') {
      renderVirtualTrackWindow(false);
    }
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
  });

  els.catalogSearchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runCatalogSearch(els.inputCatalogSearch.value, 0);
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

  els.seekSlider.addEventListener('input', () => {
    state.isSeeking = true;
    els.timeElapsed.textContent = formatDuration(Number(els.seekSlider.value));
  });
  els.seekSlider.addEventListener('change', async () => {
    const pos = Number(els.seekSlider.value);
    state.isSeeking = false;
    try {
      await smartSeek(pos);
      state.playback.position_ms = pos;
      renderProgress();
    } catch (err) {
      showToast(`Seek failed: ${err}`, 'error');
    }
  });

  els.volumeSlider.addEventListener('input', async (e) => {
    const percent = Number(e.target.value);
    state.playback.volume_percent = percent;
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

  els.btnConnectPill.addEventListener('click', async () => {
    if (state.isDemoMode) {
      showToast('Playing built-in Web Audio synth preview — click Sign in with Spotify to stream real tracks');
      return;
    }
    await sdkPlayer.activateElement();
    if (sdkPlayer.connected && sdkPlayer.deviceId) {
      try {
        const shouldResume = Boolean(state.playback.is_playing);
        await invoke('transfer_playback', { deviceId: sdkPlayer.deviceId, play: shouldResume });
        stopRemotePlaybackPoll();
        applyPlaybackState({
          is_active_local: true,
          remote_device_id: null,
          remote_device_name: null,
          status_message: `${state.playback.device_name} • 256 kbps AAC`,
        });
        showToast(`Switched audio to ${state.playback.device_name}`);
      } catch (err) {
        showToast(`Transfer warning: ${err}`, 'error');
      }
    } else {
      await connectSdkPlayer(true);
    }
  });

  els.btnLogout.addEventListener('click', async () => {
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
  });

  // Settings Modal
  els.btnOpenSettings.addEventListener('click', async () => {
    if (els.modalTheme) els.modalTheme.value = state.theme;
    if (!state.isDemoMode) {
      const info = await invoke('get_bootstrap_state');
      els.modalClientId.value = info?.client_id || '';
      els.modalDeviceName.value = info?.device_name || (IS_TAURI ? 'Eurydice' : 'Eurydice Web');
      els.modalRedirectPort.value = info?.redirect_port || 43821;
    }
    els.settingsModal.classList.remove('hidden');
  });

  if (els.modalTheme) {
    els.modalTheme.addEventListener('change', (e) => {
      applyTheme(e.target.value);
    });
  }

  els.btnCloseSettings.addEventListener('click', () => {
    els.settingsModal.classList.add('hidden');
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
      els.settingsModal.classList.add('hidden');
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
    const tag = document.activeElement?.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA';

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      if (state.activeView === 'playlist' && !els.appShell.classList.contains('hidden')) {
        e.preventDefault();
        els.inputTrackFilter.focus();
        els.inputTrackFilter.select();
      } else if (state.activeView === 'moods' && !els.appShell.classList.contains('hidden')) {
        const moodsInput = document.getElementById('input-moods-filter');
        if (moodsInput) {
          e.preventDefault();
          moodsInput.focus();
          moodsInput.select();
        }
      }
      return;
    }

    if (e.code === 'Space' && !isInput && !els.appShell.classList.contains('hidden')) {
      e.preventDefault();
      els.btnPlayPause.click();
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
