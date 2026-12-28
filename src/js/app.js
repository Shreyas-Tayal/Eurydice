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

const { invoke } = window.__TAURI__.core;

const state = {
  bootstrap: null,
  playlists: [],
  activeView: 'playlist', // 'playlist' | 'search'
  activePlaylistId: null, // 'liked' or Spotify playlist id
  activePlaylistMeta: null,
  originalTracks: [],
  displayTracks: [],
  isShuffled: false,
  sortBy: 'custom',
  sortDir: 'asc',
  viewMode: localStorage.getItem('featherplay_view_mode') === 'compact' ? 'compact' : 'list',
  playbackShuffle: localStorage.getItem('featherplay_playback_shuffle') === 'true',
  trackFilter: '',
  playlistFilter: '',
  trackIndexByUri: new Map(),
  playback: {
    connected: false,
    device_id: null,
    device_name: 'Featherplay',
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

let volumeSaveTimer = null;

const sdkPlayer = new SpotifySdkPlayer({
  getAccessToken: () => invoke('get_access_token'),
  onStateChange: (partial) => applyPlaybackState(partial),
  onError: (msg) => showToast(msg, 'error'),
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

  navSearch: document.getElementById('nav-search'),
  navLiked: document.getElementById('nav-liked'),
  inputPlaylistFilter: document.getElementById('input-playlist-filter'),
  playlistList: document.getElementById('playlist-list'),
  userAvatar: document.getElementById('user-avatar'),
  userName: document.getElementById('user-name'),
  userTier: document.getElementById('user-tier'),
  btnRefreshLibrary: document.getElementById('btn-refresh-library'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  btnLogout: document.getElementById('btn-logout'),

  playlistView: document.getElementById('playlist-view'),
  searchView: document.getElementById('search-view'),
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
  btnSortMenu: document.getElementById('btn-sort-menu'),
  sortTriggerLabel: document.getElementById('sort-trigger-label'),
  sortPopover: document.getElementById('sort-popover'),
  inputTrackFilter: document.getElementById('input-track-filter'),
  filterCount: document.getElementById('filter-count'),
  trackList: document.getElementById('track-list'),

  catalogSearchForm: document.getElementById('catalog-search-form'),
  inputCatalogSearch: document.getElementById('input-catalog-search'),
  searchResultsArea: document.getElementById('search-results-area'),

  nowArt: document.getElementById('now-art'),
  nowTitle: document.getElementById('now-title'),
  nowArtist: document.getElementById('now-artist'),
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

  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  settingsForm: document.getElementById('settings-form'),
  modalClientId: document.getElementById('modal-client-id'),
  modalDeviceName: document.getElementById('modal-device-name'),
  modalRedirectPort: document.getElementById('modal-redirect-port'),
  btnClearCache: document.getElementById('btn-clear-cache'),
};

async function init() {
  bindEvents();
  renderSortMenu();
  renderViewMode();
  renderPlaybackShuffleButton();

  window.addEventListener('beforeunload', () => {
    sdkPlayer.disconnect();
  });

  // Smooth local progress ticker while playing (zero API polling)
  window.setInterval(() => {
    if (state.playback.is_playing && !state.isSeeking && state.playback.duration_ms > 0) {
      state.playback.position_ms = Math.min(
        state.playback.position_ms + 500,
        state.playback.duration_ms
      );
      renderProgress();
    }
  }, 500);

  await bootstrap();
}

async function bootstrap() {
  try {
    const info = await invoke('get_bootstrap_state');
    state.bootstrap = info;
    els.inputClientId.value = info.client_id || '';
    els.inputDeviceName.value = info.device_name || 'Featherplay';
    els.inputRedirectPort.value = info.redirect_port || 43821;
    els.setupRedirectUri.textContent = info.redirect_uri;

    applyPlaybackState({
      device_name: info.device_name || 'Featherplay',
      volume_percent: info.volume_percent ?? 80,
    });

    if (info.is_authenticated) {
      showAppShell(info.user);
      // Connect official Web Playback SDK + load library in parallel for fast startup
      connectSdkPlayer(false);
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
  const deviceName = state.bootstrap?.device_name || 'Featherplay';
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
  els.userTier.textContent = user.product ? `${user.product} plan` : 'Spotify';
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

async function loadLibrary(forceRefresh) {
  try {
    const playlists = await invoke('get_playlists', { forceRefresh });
    state.playlists = playlists;
    renderSidebarPlaylists();

    if (!state.activePlaylistId) {
      if (playlists.length > 0) {
        await selectPlaylist(playlists[0].id, false);
      } else {
        await selectLikedSongs(false);
      }
    }
  } catch (err) {
    showToast(`Failed loading playlists: ${err}`, 'error');
  }
}

function renderSidebarPlaylists() {
  const q = state.playlistFilter.trim();
  const list = q
    ? state.playlists.filter((p) => fuzzyScore(q, p.name) >= 0)
    : state.playlists;

  els.playlistList.innerHTML = '';
  const frag = document.createDocumentFragment();

  for (const pl of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `playlist-item${state.activeView === 'playlist' && state.activePlaylistId === pl.id ? ' active' : ''}`;
    btn.dataset.playlistId = pl.id;

    const thumb = document.createElement('div');
    thumb.className = 'playlist-thumb';
    if (pl.image_url) {
      const img = document.createElement('img');
      img.src = pl.image_url;
      img.loading = 'lazy';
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
    setLoadedTracks(tracks);
    if (forceRefresh) {
      showToast(`Synced ${tracks.length} Liked Songs`);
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
    state.trackIndexByUri.set(t.uri, t);
  }

  renderHero(state.activePlaylistMeta, state.displayTracks);
  renderShuffleControls();
  renderSortMenu();
  renderHeroPlayButton();
  renderTrackList();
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

  // Keep Spotify playback queue synced if playing sequentially from this playlist
  syncActivePlaybackQueue();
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

async function syncActivePlaybackQueue() {
  const currentUri = state.playback.current_track_uri;
  if (!currentUri || !state.playback.is_playing || !sdkPlayer.connected) return;
  const idx = state.displayTracks.findIndex((t) => t.uri === currentUri);
  if (idx === -1) return;

  try {
    const { uris, startIndex } = buildPlaybackQueue(idx);
    await playTrackUris(uris, startIndex, state.playback.position_ms || 0);
  } catch (err) {
    showToast(`Queue update warning: ${err}`, 'error');
  }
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
  els.heroType.textContent = meta?.isLiked ? 'COLLECTION' : 'PLAYLIST';
  els.heroTitle.textContent = meta?.name || 'Playlist';
  const countText = `${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}`;
  const durText = tracks.length > 0 ? ` • ${formatTotalDuration(tracks)}` : '';
  const owner = meta?.owner_name ? `${meta.owner_name} • ` : '';
  els.heroSubtitle.textContent = `${owner}${countText}${durText}`;

  els.heroCover.innerHTML = '';
  if (meta?.image_url) {
    const img = document.createElement('img');
    img.src = meta.image_url;
    img.alt = meta.name || '';
    els.heroCover.appendChild(img);
  } else {
    els.heroCover.textContent = meta?.isLiked ? '♥' : '♪';
  }
}

function renderShuffleControls() {
  els.shuffleBadge.classList.toggle('hidden', !state.isShuffled);
  els.btnRestoreOrder.classList.toggle('hidden', !state.isShuffled);
  els.btnShuffleLocal.classList.toggle('active', state.isShuffled);
}

function renderTrackList() {
  const filtered = filterTracksLocal(state.displayTracks, state.trackFilter);
  els.filterCount.textContent = state.trackFilter.trim()
    ? `${filtered.length}/${state.displayTracks.length}`
    : '';

  if (filtered.length === 0) {
    els.trackList.innerHTML = state.displayTracks.length === 0
      ? '<p class="empty-hint">No playable tracks found in this playlist.</p>'
      : '<p class="empty-hint">No tracks match your filter.</p>';
    return;
  }

  els.trackList.innerHTML = '';
  const frag = document.createDocumentFragment();
  const currentUri = state.playback.current_track_uri;

  for (const { track, displayIndex } of filtered) {
    const row = document.createElement('div');
    const isPlaying = currentUri && track.uri === currentUri;
    row.className = `track-row${isPlaying ? ' is-playing' : ''}`;
    row.dataset.uri = track.uri;
    row.dataset.index = String(displayIndex);

    const colNum = document.createElement('span');
    colNum.className = 'col-num';
    colNum.textContent = isPlaying && state.playback.is_playing ? '▶' : String(displayIndex + 1);

    const colTitle = document.createElement('div');
    colTitle.className = 'track-title-cell';
    if (track.album_art_url) {
      const img = document.createElement('img');
      img.className = 'track-art';
      img.src = track.album_art_url;
      img.loading = 'lazy';
      img.alt = '';
      colTitle.appendChild(img);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'track-art';
      colTitle.appendChild(placeholder);
    }

    const textWrap = document.createElement('div');
    textWrap.className = 'track-text';
    const titleEl = document.createElement('div');
    titleEl.className = 'track-name';
    titleEl.textContent = track.name;
    const artistEl = document.createElement('div');
    artistEl.className = 'track-artist';
    if (track.explicit) {
      const badge = document.createElement('span');
      badge.className = 'explicit-tag';
      badge.textContent = 'E';
      artistEl.appendChild(badge);
    }
    const artistText = document.createElement('span');
    artistText.textContent = track.artists.join(', ');
    artistEl.appendChild(artistText);
    textWrap.append(titleEl, artistEl);
    colTitle.appendChild(textWrap);

    const colAlbum = document.createElement('span');
    colAlbum.className = 'track-album';
    colAlbum.textContent = track.album_name;

    const colDate = document.createElement('span');
    colDate.className = 'track-date';
    colDate.textContent = formatAddedDate(track.added_at);

    const colDur = document.createElement('span');
    colDur.className = 'col-dur track-dur';
    colDur.textContent = formatDuration(track.duration_ms);

    row.append(colNum, colTitle, colAlbum, colDate, colDur);
    row.addEventListener('click', () => handleTrackRowClick(track, displayIndex));
    frag.appendChild(row);
  }

  els.trackList.appendChild(frag);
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
  await sdkPlayer.activateElement();
  const deviceId = await ensureDeviceId();
  await invoke('start_playback', {
    deviceId,
    trackUris: uris,
    startIndex,
    seekToMs,
  });
}

async function playFromDisplayIndex(index) {
  if (!state.displayTracks.length) return;
  const { uris, startIndex, track } = buildPlaybackQueue(index);

  try {
    await playTrackUris(uris, startIndex, 0);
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
      await sdkPlayer.togglePlay();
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
      await sdkPlayer.togglePlay();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
    return;
  }
  await playFromDisplayIndex(state.playbackShuffle ? null : 0);
}

async function handleTogglePlaybackShuffle() {
  state.playbackShuffle = !state.playbackShuffle;
  localStorage.setItem('featherplay_playback_shuffle', String(state.playbackShuffle));
  renderPlaybackShuffleButton();
  showToast(
    state.playbackShuffle
      ? 'Playback shuffle ON (playlist order kept)'
      : 'Playback shuffle OFF'
  );
  await syncActivePlaybackQueue();
}

/**
 * Local Fisher-Yates shuffle (visual playlist order):
 * - Zero playlist write API calls, <1 ms in memory
 * - Full unbiased shuffle across all tracks (no pinning to #1)
 * - Preserves every Date Added timestamp
 */
async function handleLocalShuffle() {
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
  await syncActivePlaybackQueue();
}

async function handleRestoreOriginalOrder() {
  if (!state.isShuffled) return;
  state.sortBy = 'custom';
  state.sortDir = 'asc';
  state.displayTracks = state.originalTracks.slice();
  state.isShuffled = false;
  renderShuffleControls();
  renderSortMenu();
  renderTrackList();
  showToast('Restored original playlist order');
  await syncActivePlaybackQueue();
}

function updateViewVisibility() {
  const isSearch = state.activeView === 'search';
  els.playlistView.classList.toggle('hidden', isSearch);
  els.searchView.classList.toggle('hidden', !isSearch);
  els.navSearch.classList.toggle('active', isSearch);
  els.navLiked.classList.toggle('active', !isSearch && state.activePlaylistId === 'liked');
}

async function runCatalogSearch(query, offset = 0) {
  const q = query.trim();
  if (!q) return;
  state.searchQuery = q;
  state.searchOffset = offset;
  els.searchResultsArea.innerHTML = '<p class="empty-hint">Searching Spotify...</p>';

  try {
    const res = await invoke('search_spotify', { query: q, offset });
    state.searchResults = res;
    for (const t of res.tracks) {
      state.trackIndexByUri.set(t.uri, t);
    }
    renderCatalogSearchResults(res);
  } catch (err) {
    els.searchResultsArea.innerHTML = `<p class="empty-hint">Search failed: ${escapeHtml(String(err))}</p>`;
    showToast(`Search error: ${err}`, 'error');
  }
}

function renderCatalogSearchResults(res) {
  els.searchResultsArea.innerHTML = '';
  const frag = document.createDocumentFragment();

  const tracksHeading = document.createElement('h3');
  tracksHeading.className = 'search-section-title';
  tracksHeading.textContent = `Tracks (${res.offset + 1}–${res.offset + res.tracks.length})`;
  frag.appendChild(tracksHeading);

  if (res.tracks.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = 'No tracks found.';
    frag.appendChild(p);
  } else {
    const uris = res.tracks.map((t) => t.uri);
    res.tracks.forEach((track, idx) => {
      const row = document.createElement('div');
      row.className = 'track-row';
      row.innerHTML = `
        <span class="col-num">${res.offset + idx + 1}</span>
        <div class="track-title-cell">
          ${track.album_art_url ? `<img class="track-art" src="${track.album_art_url}" loading="lazy" alt="" />` : '<div class="track-art"></div>'}
          <div class="track-text">
            <div class="track-name">${escapeHtml(track.name)}</div>
            <div class="track-artist">${escapeHtml(track.artists.join(', '))}</div>
          </div>
        </div>
        <span class="track-album">${escapeHtml(track.album_name)}</span>
        <span class="track-date">—</span>
        <span class="col-dur track-dur">${formatDuration(track.duration_ms)}</span>
      `;
      row.addEventListener('click', async () => {
        try {
          if (state.playback.current_track_uri === track.uri) {
            await sdkPlayer.togglePlay();
          } else {
            await playTrackUris(uris, idx, 0);
          }
        } catch (err) {
          showToast(`Playback failed: ${err}`, 'error');
        }
      });
      frag.appendChild(row);
    });
  }

  const pager = document.createElement('div');
  pager.className = 'search-pager';
  if (res.offset > 0) {
    const prevBtn = document.createElement('button');
    prevBtn.className = 'btn btn-secondary btn-sm';
    prevBtn.textContent = 'Previous 10';
    prevBtn.addEventListener('click', () => runCatalogSearch(state.searchQuery, Math.max(0, res.offset - 10)));
    pager.appendChild(prevBtn);
  }
  if (res.tracks.length === 10) {
    const nextBtn = document.createElement('button');
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.textContent = 'Next 10';
    nextBtn.addEventListener('click', () => runCatalogSearch(state.searchQuery, res.offset + 10));
    pager.appendChild(nextBtn);
  }
  if (pager.children.length > 0) {
    frag.appendChild(pager);
  }

  els.searchResultsArea.appendChild(frag);
}

function applyPlaybackState(pb) {
  if (!pb) return;
  const prevUri = state.playback.current_track_uri;
  const prevPlaying = state.playback.is_playing;
  state.playback = { ...state.playback, ...pb };

  if (pb.current_track_meta?.uri) {
    state.trackIndexByUri.set(pb.current_track_meta.uri, pb.current_track_meta);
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
    renderTrackList();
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
  els.nowTitle.textContent = track.name;
  els.nowArtist.textContent = (track.artists || []).join(', ');
  els.nowArt.innerHTML = '';
  if (track.album_art_url) {
    const img = document.createElement('img');
    img.src = track.album_art_url;
    img.alt = '';
    els.nowArt.appendChild(img);
  }
}

function bindEvents() {
  els.inputRedirectPort.addEventListener('input', () => {
    const port = els.inputRedirectPort.value || '43821';
    els.setupRedirectUri.textContent = `http://127.0.0.1:${port}/callback`;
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
    const deviceName = els.inputDeviceName.value.trim() || 'Featherplay';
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

  els.navSearch.addEventListener('click', () => {
    state.activeView = 'search';
    updateViewVisibility();
    renderSidebarPlaylists();
    els.inputCatalogSearch.focus();
  });

  els.navLiked.addEventListener('click', () => selectLikedSongs(false));

  els.inputPlaylistFilter.addEventListener('input', (e) => {
    state.playlistFilter = e.target.value;
    renderSidebarPlaylists();
  });

  els.inputTrackFilter.addEventListener('input', (e) => {
    state.trackFilter = e.target.value;
    renderTrackList();
  });

  els.btnRefreshLibrary.addEventListener('click', async () => {
    await loadLibrary(true);
    showToast('Library refreshed');
  });

  els.btnRefreshTracks.addEventListener('click', async () => {
    if (state.activePlaylistId === 'liked') {
      await selectLikedSongs(true);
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
      localStorage.setItem('featherplay_view_mode', state.viewMode);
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
      if (!state.playback.current_track_uri && state.displayTracks.length > 0) {
        await playFromDisplayIndex(0);
      } else {
        await sdkPlayer.togglePlay();
      }
    } catch (err) {
      showToast(`${err}`, 'error');
    }
  });

  els.btnNext.addEventListener('click', async () => {
    try {
      await sdkPlayer.nextTrack();
    } catch (err) {
      showToast(`${err}`, 'error');
    }
  });

  els.btnPrev.addEventListener('click', async () => {
    try {
      await sdkPlayer.previousTrack();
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
      await sdkPlayer.seek(pos);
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
      await sdkPlayer.setVolume(percent);
    } catch {
      // Ignore transient drag errors
    }
    window.clearTimeout(volumeSaveTimer);
    volumeSaveTimer = window.setTimeout(() => {
      invoke('save_volume', { percent }).catch(() => {});
    }, 250);
  });

  els.btnConnectPill.addEventListener('click', async () => {
    await sdkPlayer.activateElement();
    if (sdkPlayer.connected && sdkPlayer.deviceId) {
      try {
        await invoke('transfer_playback', { deviceId: sdkPlayer.deviceId, play: false });
        showToast(`Transferred active device to ${state.playback.device_name}`);
      } catch (err) {
        showToast(`Transfer warning: ${err}`, 'error');
      }
    } else {
      await connectSdkPlayer(true);
    }
  });

  els.btnLogout.addEventListener('click', async () => {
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
    const info = await invoke('get_bootstrap_state');
    els.modalClientId.value = info.client_id || '';
    els.modalDeviceName.value = info.device_name || 'Featherplay';
    els.modalRedirectPort.value = info.redirect_port || 43821;
    els.settingsModal.classList.remove('hidden');
  });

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
