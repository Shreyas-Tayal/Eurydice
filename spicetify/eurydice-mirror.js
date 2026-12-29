// Eurydice Companion Spicetify Extension — Algorithmic & Mood Mix Mirror (v14.0)
// Installed to: %APPDATA%\spicetify\Extensions\eurydice-mirror.js
//
// Zero public `api.spotify.com` calls (eliminates 429 rate limits completely):
// - Uses 100% native Spotify Desktop `Platform.PlaylistAPI` & `Platform.RootlistAPI`
// - Clean playlist names (no "(Mirror)" suffix) organized into two Spotify folders:
//     - "Eurydice Mirrors" for Daylist, Discover Weekly, Release Radar & Daily Mix 1–6
//     - "Eurydice Moods" for Mood, Genre & Editorial Spotify playlists
// - Supports 5 modes controlled by Eurydice's temporary 127.0.0.1:43822 bridge:
//     - "core":         Refreshes Daylist, Discover Weekly & Daily Mix 1–6
//     - "single":       Refreshes a single playlist by exact `target_uri` or `target` name
//     - "batch":        Syncs a user-selected checklist (`target_uris` and/or `target_mixes`)
//     - "discover":     Scans Made For You, Spotify's Mood hub & saved Spotify playlists
//     - "search_mixes": Searches Spotify Desktop's internal search for mood/mix playlists by name

(function EurydiceMirror() {
  const BRIDGE_URL = "http://127.0.0.1:43822";
  const LEGACY_SUFFIX = " (Mirror)";
  const MIRROR_FOLDER_NAME = "Eurydice Mirrors";
  const MOOD_FOLDER_NAME = "Eurydice Moods";
  const LEGACY_MIRROR_FOLDER_NAME = "Featherplay Mirrors";
  const LEGACY_MOOD_FOLDER_NAME = "Featherplay Moods";
  const DAYLIST_URI = "spotify:playlist:37i9dQZF1EP6YuccBxUcC1";
  const MADE_FOR_YOU_SECTION = "/section/0JQ5DAt0tbjZptfcdMSKl3";
  const MOOD_GENRE_SECTION = "/genre/0JQ5DAqbMKFzHmL4tf05da";
  const PERSONALIZED_ID_REGEX = /37i9dQZF1E[A-Za-z0-9]{12}/g;
  const ANY_SPOTIFY_ID_REGEX = /37i9dQZF1[A-Za-z0-9]{13}/g;
  const ANY_PLAYLIST_URI_REGEX = /(?:spotify:playlist:|\/playlist\/)([A-Za-z0-9]{22})/g;
  const STORAGE_KEY = "eurydice_mix_sources_v1";
  const LEGACY_STORAGE_KEY = "featherplay_mix_sources_v1";

  const MOOD_NAME_REGEX =
    /\b(mood|moody|happy|chill|calm|sad|upbeat|romantic|energetic|focus|sleep|relax|feel good|peaceful|lofi|lo-fi|vibes|rain|night|morning|workout|party|cozy|melancholy|dark|dreamy|ambient)\b/i;

  const ALGO_PATTERNS = [
    /^daylist\b/i,
    /^daily mix\s*[1-6]$/i,
    /^discover weekly$/i,
    /^release radar$/i,
    /^on repeat$/i,
    /^repeat rewind$/i,
    /^time capsule$/i,
    /\bmix$/i,
  ];

  const observedPersonalizedIds = new Set();
  const observedAllSpotifyIds = new Set();
  const observedSearchPlaylistIds = new Set();
  let captureGeneralSearchPlaylists = false;

  function scanTextForMixIds(text) {
    if (!text || typeof text !== "string") return;
    const pers = text.match(PERSONALIZED_ID_REGEX);
    if (pers) {
      for (const id of pers) {
        observedPersonalizedIds.add(id);
        observedAllSpotifyIds.add(id);
      }
    }
    const all = text.match(ANY_SPOTIFY_ID_REGEX);
    if (all) {
      for (const id of all) observedAllSpotifyIds.add(id);
    }
    if (captureGeneralSearchPlaylists) {
      ANY_PLAYLIST_URI_REGEX.lastIndex = 0;
      let m;
      while ((m = ANY_PLAYLIST_URI_REGEX.exec(text)) !== null) {
        if (m[1]) observedSearchPlaylistIds.add(m[1]);
      }
    }
  }

  function stripLegacySuffix(name) {
    return String(name || "").replace(/\s*\(Mirror\)\s*$/i, "").trim();
  }

  function hasLegacySuffix(name) {
    return /\s*\(Mirror\)\s*$/i.test(String(name || "").trim());
  }

  function isSpotifyOwnedPlaylist(pl) {
    if (!pl) return false;
    if (typeof pl.uri === "string" && pl.uri.includes("37i9dQZF1")) return true;
    const owner = (pl.owner?.username || pl.owner?.displayName || "").toLowerCase();
    return owner === "spotify";
  }

  function isAlgorithmicMixName(name) {
    const trimmed = stripLegacySuffix(name);
    if (!trimmed) return false;
    return ALGO_PATTERNS.some((re) => re.test(trimmed));
  }

  function canonicalCleanName(sourceName) {
    const trimmed = stripLegacySuffix(sourceName);
    if (!trimmed) return "Spotify Mix";
    if (/^daylist\b/i.test(trimmed)) return "Daylist";
    const dm = trimmed.match(/^daily mix\s*(\d+)/i);
    if (dm) return `Daily Mix ${dm[1]}`;
    if (/^discover weekly$/i.test(trimmed)) return "Discover Weekly";
    if (/^release radar$/i.test(trimmed)) return "Release Radar";
    return trimmed;
  }

  function isCoreOrDailyName(name) {
    const clean = canonicalCleanName(name).toLowerCase();
    return (
      clean === "daylist" ||
      clean === "discover weekly" ||
      clean === "release radar" ||
      /^daily mix\s*[1-6]$/.test(clean)
    );
  }

  function isDefaultRefreshName(name) {
    const clean = canonicalCleanName(name).toLowerCase();
    return clean === "daylist" || clean === "discover weekly" || /^daily mix\s*[1-6]$/.test(clean);
  }

  function classifyMixCategory(name, uri) {
    const clean = canonicalCleanName(name);
    if (/^daylist$/i.test(clean) || /^discover weekly$/i.test(clean)) return "core";
    if (/^daily mix\s*\d+/i.test(clean)) return "daily";
    if (MOOD_NAME_REGEX.test(clean)) return "mood";
    if (/\bmix$/i.test(clean) || /^(release radar|on repeat|repeat rewind|time capsule)$/i.test(clean)) {
      return "mix";
    }
    if (String(uri || "").includes("37i9dQZF1E")) return "mix";
    return "spotify";
  }

  function recordMix(map, uri, name, allowAnyName = false) {
    if (!uri || !name) return;
    if (!uri.includes("37i9dQZF1")) return;
    const clean = canonicalCleanName(name);
    if (!clean) return;
    if (!allowAnyName && !isAlgorithmicMixName(clean)) return;
    const key = clean.toLowerCase();
    if (!map.has(key)) {
      map.set(key, { uri, name: clean });
    }
  }

  function loadCachedMixSources() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCachedMixSources(targetsMap) {
    try {
      const existing = loadCachedMixSources();
      const merged = new Map();
      for (const item of existing) {
        if (item?.uri && item?.name && item.uri.includes("37i9dQZF1")) {
          const clean = canonicalCleanName(item.name);
          merged.set(clean.toLowerCase(), { uri: item.uri, name: clean });
        }
      }
      for (const [k, v] of targetsMap.entries()) {
        if (v?.uri && v.uri.includes("37i9dQZF1")) {
          merged.set(k, { uri: v.uri, name: canonicalCleanName(v.name) });
        }
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(merged.values())));
    } catch {
      // Ignore storage quota issues
    }
  }

  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  let observerActive = false;

  function startObserver() {
    if (!origFetch || observerActive) return;
    observerActive = true;
    window.fetch = async function eurydiceFetchObserver(input, init) {
      const resp = await origFetch(input, init);
      if (!observerActive) return resp;
      try {
        const url = typeof input === "string" ? input : input?.url || "";
        if (
          url.includes("pathfinder") ||
          url.includes("home") ||
          url.includes("browse") ||
          url.includes("search")
        ) {
          resp
            .clone()
            .text()
            .then(scanTextForMixIds)
            .catch(() => {});
        }
      } catch {
        // Never interfere with Spotify requests
      }
      return resp;
    };
  }

  function stopObserver() {
    observerActive = false;
    if (origFetch) window.fetch = origFetch;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function waitForSpicetify(maxWaitMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (
        window.Spicetify &&
        Spicetify.Platform &&
        Spicetify.Platform.PlaylistAPI &&
        Spicetify.Platform.RootlistAPI
      ) {
        return true;
      }
      await sleep(250);
    }
    return false;
  }

  async function checkSyncTrigger() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const resp = await origFetch(`${BRIDGE_URL}/sync`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      return data && data.sync === true ? data : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function flattenRootlist(node, out = [], parentFolderUri = null, parentFolderName = null) {
    if (!node) return out;
    const items = Array.isArray(node.items) ? node.items : [];
    for (const item of items) {
      if (!item) continue;
      if (item.type === "folder" && Array.isArray(item.items)) {
        flattenRootlist(
          item,
          out,
          item.uri || parentFolderUri,
          item.name || parentFolderName
        );
      } else if (item.uri && item.uri.startsWith("spotify:playlist:")) {
        out.push({
          ...item,
          _parentFolderUri: parentFolderUri,
          _parentFolderName: parentFolderName,
        });
      }
    }
    return out;
  }

  function findFolderRecursively(node, predicate) {
    if (!node) return null;
    const items = Array.isArray(node.items) ? node.items : [];
    for (const item of items) {
      if (!item || item.type !== "folder") continue;
      if (predicate(item)) return item;
      const nested = findFolderRecursively(item, predicate);
      if (nested) return nested;
    }
    return null;
  }

  function isInEurydiceFolder(pl) {
    const fn = (pl?._parentFolderName || "").trim().toLowerCase();
    return (
      fn === MIRROR_FOLDER_NAME.toLowerCase() ||
      fn === MOOD_FOLDER_NAME.toLowerCase() ||
      fn === LEGACY_MIRROR_FOLDER_NAME.toLowerCase() ||
      fn === LEGACY_MOOD_FOLDER_NAME.toLowerCase()
    );
  }

  function isExistingMirrorPlaylist(pl) {
    if (!pl || isSpotifyOwnedPlaylist(pl)) return false;
    if (hasLegacySuffix(pl.name)) return true;
    if (isInEurydiceFolder(pl)) return true;
    return isCoreOrDailyName(pl.name);
  }

  function createFolderResolver(rootlist) {
    const cache = { mixes: undefined, moods: undefined };

    async function getFolderUri(group) {
      if (cache[group] !== undefined) return cache[group];

      const preferredName = group === "moods" ? MOOD_FOLDER_NAME : MIRROR_FOLDER_NAME;
      const legacyName = group === "moods" ? LEGACY_MOOD_FOLDER_NAME : LEGACY_MIRROR_FOLDER_NAME;
      const otherName = group === "moods" ? MIRROR_FOLDER_NAME : MOOD_FOLDER_NAME;
      const otherLegacyName = group === "moods" ? LEGACY_MIRROR_FOLDER_NAME : LEGACY_MOOD_FOLDER_NAME;

      // 1. Reuse existing named folder if present
      const named = findFolderRecursively(
        rootlist,
        (f) => (f.name || "").trim().toLowerCase() === preferredName.toLowerCase()
      );
      if (named?.uri) {
        cache[group] = named.uri;
        return named.uri;
      }

      // 1b. Reuse (and rename if supported) legacy Featherplay folder to avoid duplicate folders
      const legacy = findFolderRecursively(
        rootlist,
        (f) => (f.name || "").trim().toLowerCase() === legacyName.toLowerCase()
      );
      if (legacy?.uri) {
        try {
          if (Spicetify.Platform.RootlistAPI.renameFolder) {
            await Spicetify.Platform.RootlistAPI.renameFolder(legacy.uri, preferredName);
          }
        } catch {
          // Non-fatal: still reuse existing folder cleanly
        }
        cache[group] = legacy.uri;
        return legacy.uri;
      }

      // 2. Reuse a custom folder that already holds the same category of mirrors
      const existingCustom = findFolderRecursively(rootlist, (f) => {
        const fname = (f.name || "").trim().toLowerCase();
        if (fname === otherName.toLowerCase() || fname === otherLegacyName.toLowerCase()) return false;
        const items = Array.isArray(f.items) ? f.items : [];
        const mirrors = items.filter((it) => !isSpotifyOwnedPlaylist(it) && (hasLegacySuffix(it?.name) || isCoreOrDailyName(it?.name)));
        if (mirrors.length === 0) return false;
        if (group === "mixes") {
          return mirrors.some((it) => isCoreOrDailyName(it.name));
        }
        return mirrors.every((it) => !isCoreOrDailyName(it.name));
      });
      if (existingCustom?.uri) {
        cache[group] = existingCustom.uri;
        return existingCustom.uri;
      }

      // 3. Create the folder at the top of the library
      try {
        if (Spicetify.Platform.RootlistAPI.createFolder) {
          const created = await Spicetify.Platform.RootlistAPI.createFolder(preferredName, {
            before: "start",
          });
          const uri = typeof created === "string" ? created : created?.uri;
          if (uri) {
            await sleep(400);
            cache[group] = uri;
            return uri;
          }
        }
      } catch {
        // Non-fatal: fall back to root level
      }

      cache[group] = null;
      return null;
    }

    return async function getFolderForName(cleanName) {
      const group = isCoreOrDailyName(cleanName) ? "mixes" : "moods";
      return getFolderUri(group);
    };
  }

  async function renamePlaylistCleanIfNeeded(pl, cleanName) {
    if (!pl?.uri || !cleanName) return;
    if ((pl.name || "").trim() === cleanName) return;
    if (!Spicetify.Platform.PlaylistAPI.updateDetails) return;
    try {
      await Spicetify.Platform.PlaylistAPI.updateDetails(pl.uri, { name: cleanName });
      pl.name = cleanName;
      await sleep(150);
    } catch {
      // Non-fatal
    }
  }

  async function tidyExistingMirrors(allPlaylists, getFolderForName) {
    const mirrors = allPlaylists.filter(isExistingMirrorPlaylist);
    if (mirrors.length === 0) return;

    // 1. Strip legacy "(Mirror)" suffix from any existing mirror playlists in Spotify
    for (const pl of mirrors) {
      if (hasLegacySuffix(pl.name)) {
        await renamePlaylistCleanIfNeeded(pl, canonicalCleanName(pl.name));
      }
    }

    // 2. Move any loose root-level mirrors into their respective folder
    if (!Spicetify.Platform.RootlistAPI.move) return;
    const loose = mirrors.filter((pl) => !pl._parentFolderUri && pl.uri);
    if (loose.length === 0) return;

    const looseMixes = loose.filter((pl) => isCoreOrDailyName(pl.name));
    const looseMoods = loose.filter((pl) => !isCoreOrDailyName(pl.name));

    for (const groupList of [looseMixes, looseMoods]) {
      if (groupList.length === 0) continue;
      const folderUri = await getFolderForName(groupList[0].name);
      if (!folderUri) continue;
      try {
        await Spicetify.Platform.RootlistAPI.move(
          groupList.map((pl) => ({ uri: pl.uri })),
          { after: { uri: folderUri } }
        );
        for (const pl of groupList) pl._parentFolderUri = folderUri;
        await sleep(300);
      } catch {
        // Non-fatal
      }
    }
  }

  function normalizeImageUrl(raw) {
    if (!raw || typeof raw !== "string") return null;
    const s = raw.trim();
    if (s.startsWith("https://") || s.startsWith("http://")) return s;
    if (s.startsWith("spotify:image:")) {
      return `https://i.scdn.co/image/${s.slice("spotify:image:".length)}`;
    }
    if (s.startsWith("spotify:mosaic:")) {
      const joined = s.slice("spotify:mosaic:".length).replace(/:/g, "");
      if (joined) return `https://mosaic.scdn.co/640/${joined}`;
    }
    return null;
  }

  function extractImageUrl(meta) {
    if (!meta || typeof meta !== "object") return null;
    if (Array.isArray(meta.images) && meta.images.length > 0) {
      const preferred =
        meta.images.find((i) => i?.label === "large") ||
        meta.images.find((i) => i?.label === "standard") ||
        meta.images[0];
      const raw =
        typeof preferred === "string"
          ? preferred
          : preferred?.url || preferred?.uri || null;
      const norm = normalizeImageUrl(raw);
      if (norm) return norm;
    }
    if (Array.isArray(meta.coverArt?.sources) && meta.coverArt.sources.length > 0) {
      const norm = normalizeImageUrl(meta.coverArt.sources[0]?.url);
      if (norm) return norm;
    }
    if (typeof meta.image === "string") {
      return normalizeImageUrl(meta.image);
    }
    if (meta.image?.url) {
      return normalizeImageUrl(meta.image.url);
    }
    return null;
  }

  async function resolvePlaylistMetaNative(uri) {
    try {
      if (Spicetify.Platform.PlaylistAPI.getMetadata) {
        const meta = await Spicetify.Platform.PlaylistAPI.getMetadata(uri);
        if (meta?.name) {
          return { name: meta.name, imageUrl: extractImageUrl(meta) };
        }
      }
    } catch {
      // Ignore
    }
    try {
      const contents = await Spicetify.Platform.PlaylistAPI.getContents(uri, {
        offset: 0,
        limit: 1,
      });
      const m = contents?.metadata;
      if (m?.name) {
        return { name: m.name, imageUrl: extractImageUrl(m) };
      }
    } catch {
      // Ignore
    }
    return null;
  }

  async function discoverFromGraphQLAndDom(includeMoodHub = false) {
    await sleep(700);
    scanTextForMixIds(document.body?.innerHTML || "");

    const gql = Spicetify.GraphQL;
    if (gql?.Request && gql?.Definitions) {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const sectionUris = includeMoodHub
        ? ["spotify:section:0JQ5DAt0tbjZptfcdMSKl3", "spotify:page:0JQ5DAqbMKFzHmL4tf05da"]
        : ["spotify:section:0JQ5DAt0tbjZptfcdMSKl3"];
      for (const [key, def] of Object.entries(gql.Definitions)) {
        if (!/home|browse|section/i.test(key)) continue;
        const varAttempts = [
          ...sectionUris.map((uri) => ({ uri, pagination: { offset: 0, limit: 30 } })),
          { timeZone: tz, sp_t: "", facet: "", sectionItemsLimit: 20 },
          ...sectionUris.map((uri) => ({ uri, limit: 30, offset: 0, locale: "en" })),
        ];
        for (const vars of varAttempts) {
          try {
            const res = await gql.Request(def, vars);
            if (res) {
              scanTextForMixIds(JSON.stringify(res));
              break;
            }
          } catch {
            // Try next
          }
        }
      }
    }

    const routes = includeMoodHub
      ? [MADE_FOR_YOU_SECTION, MOOD_GENRE_SECTION]
      : [MADE_FOR_YOU_SECTION];

    for (const route of routes) {
      try {
        if (Spicetify.Platform?.History?.push) {
          Spicetify.Platform.History.push(route);
        }
      } catch {
        // Non-fatal
      }

      const polls = includeMoodHub ? 7 : 6;
      for (let i = 0; i < polls; i++) {
        await sleep(350);
        scanTextForMixIds(document.body?.innerHTML || "");
        if (!includeMoodHub && observedPersonalizedIds.size >= 8) break;
      }
    }
  }

  async function readSourceTrackUrisNative(playlistUri) {
    const contents = await Spicetify.Platform.PlaylistAPI.getContents(playlistUri, {
      offset: 0,
      limit: 200,
    });
    const rawItems = Array.isArray(contents?.items) ? contents.items : [];
    return rawItems
      .map((item) => item?.uri || item?.track?.uri || item?.item?.uri)
      .filter((u) => typeof u === "string" && u.startsWith("spotify:track:"));
  }

  async function ensureMirrorPlaylistNative(cleanName, existingMirrorsByKey, getFolderForName) {
    const folderUri = await getFolderForName(cleanName);
    const key = cleanName.toLowerCase();
    const found = existingMirrorsByKey.get(key);

    if (found && found.uri) {
      await renamePlaylistCleanIfNeeded(found, cleanName);
      if (folderUri && found._parentFolderUri !== folderUri && Spicetify.Platform.RootlistAPI.move) {
        try {
          await Spicetify.Platform.RootlistAPI.move([{ uri: found.uri }], {
            after: { uri: folderUri },
          });
          found._parentFolderUri = folderUri;
        } catch {
          // Non-fatal
        }
      }
      return found.uri;
    }

    const location = folderUri ? { after: { uri: folderUri } } : { before: "start" };
    const created = await Spicetify.Platform.RootlistAPI.createPlaylist(cleanName, location);
    const uri = typeof created === "string" ? created : created?.uri;
    if (!uri) throw new Error(`Could not create mirrored playlist "${cleanName}"`);
    existingMirrorsByKey.set(key, {
      name: cleanName,
      uri,
      _parentFolderUri: folderUri || null,
    });
    await sleep(500);
    return uri;
  }

  async function replaceMirrorTracksNative(mirrorUri, trackUris) {
    try {
      const existing = await Spicetify.Platform.PlaylistAPI.getContents(mirrorUri, {
        offset: 0,
        limit: 200,
      });
      const items = Array.isArray(existing?.items) ? existing.items : [];
      const toRemove = items
        .filter((t) => t && t.uri && t.uid)
        .map((t) => ({ uri: t.uri, uid: t.uid }));
      if (toRemove.length > 0) {
        await Spicetify.Platform.PlaylistAPI.remove(mirrorUri, toRemove);
      }
    } catch {
      // Safe to ignore on empty playlist
    }

    for (let i = Math.floor((trackUris.length - 1) / 100) * 100; i >= 0; i -= 100) {
      const batch = trackUris.slice(i, i + 100);
      try {
        await Spicetify.Platform.PlaylistAPI.add(mirrorUri, batch, { before: "start" });
      } catch {
        await Spicetify.Platform.PlaylistAPI.add(mirrorUri, batch);
      }
    }
  }

  function extractPlaylistId(uri) {
    if (typeof uri !== "string") return null;
    const parts = uri.split(":");
    return parts.length >= 3 ? parts[parts.length - 1] : null;
  }

  async function mirrorOnePlaylist(
    sourceUri,
    sourceName,
    existingMirrorsByKey,
    getFolderForName,
    coversOut,
    countsOut,
    sourceUrisOut,
    mirrorIdsOut,
    displayNamesOut,
    syncedKeysOut
  ) {
    const meta = await resolvePlaylistMetaNative(sourceUri);
    const isDaylist = sourceUri === DAYLIST_URI;
    const liveName = (meta?.name || sourceName || "").trim();
    const resolvedName = isDaylist ? "Daylist" : (sourceName || meta?.name);
    if (!resolvedName) {
      throw new Error(`Could not read playlist metadata for ${sourceUri}`);
    }

    const trackUris = await readSourceTrackUrisNative(sourceUri);
    if (trackUris.length === 0) return null;

    const cleanName = isDaylist ? "Daylist" : canonicalCleanName(resolvedName);
    const key = cleanName.toLowerCase();
    countsOut[key] = trackUris.length;
    sourceUrisOut[key] = sourceUri;
    syncedKeysOut.push(key);

    if (isDaylist && liveName && liveName.toLowerCase() !== "daylist") {
      const goofy = liveName.replace(/^daylist\s*[•·:\-–—]?\s*/i, "").trim();
      if (goofy) displayNamesOut[key] = goofy;
    }

    if (meta?.imageUrl) {
      coversOut[key] = meta.imageUrl;
    }

    const mirrorUri = await ensureMirrorPlaylistNative(
      cleanName,
      existingMirrorsByKey,
      getFolderForName
    );
    const mirrorId = extractPlaylistId(mirrorUri);
    if (mirrorId) {
      mirrorIdsOut[key] = mirrorId;
    }

    await replaceMirrorTracksNative(mirrorUri, trackUris);
    return `${cleanName} (${trackUris.length})`;
  }

  function buildTargetMapFromCacheAndRootlist(allPlaylists) {
    const targets = new Map();
    for (const cached of loadCachedMixSources()) {
      recordMix(targets, cached.uri, cached.name, true);
    }
    for (const pl of allPlaylists) {
      if (isSpotifyOwnedPlaylist(pl)) {
        recordMix(targets, pl.uri, pl.name, true);
      }
    }
    recordMix(targets, DAYLIST_URI, "Daylist", true);
    return targets;
  }

  async function enrichTargetsFromDiscovery(targets, includeMoodHub = false) {
    await discoverFromGraphQLAndDom(includeMoodHub);
    const candidateIds = Array.from(observedPersonalizedIds).slice(0, 30);
    if (candidateIds.length > 0) {
      const resolved = await Promise.all(
        candidateIds.map(async (id) => {
          const uri = `spotify:playlist:${id}`;
          const meta = await resolvePlaylistMetaNative(uri);
          return { uri, name: meta?.name || null };
        })
      );
      for (const { uri, name } of resolved) {
        if (name) recordMix(targets, uri, name, true);
      }
    }
    if (targets.size > 0) {
      saveCachedMixSources(targets);
    }
  }

  async function reportDone(nonce, payload) {
    try {
      await origFetch(`${BRIDGE_URL}/done`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nonce, ...payload }),
      });
    } catch {
      // Ignore if listener closed
    }
  }

  let isSyncing = false;
  let lastHandledNonce = null;

  async function handleTrigger(trigger) {
    if (!trigger || !trigger.nonce || isSyncing || trigger.nonce === lastHandledNonce) {
      return;
    }
    isSyncing = true;
    lastHandledNonce = trigger.nonce;
    activeSessionUntil = Date.now() + 120000;
    observedPersonalizedIds.clear();
    observedAllSpotifyIds.clear();
    observedSearchPlaylistIds.clear();
    captureGeneralSearchPlaylists = false;
    startObserver();

    const mode = trigger.mode || (trigger.target || trigger.target_uri ? "single" : "core");
    const mirrored = [];
    const errors = [];
    const covers = {};
    const trackCounts = {};
    const sourceUris = {};
    const mirrorIds = {};
    const displayNames = {};
    const syncedKeys = [];
    const discovered = [];

    try {
      const rootlist = await Spicetify.Platform.RootlistAPI.getContents();
      const allPlaylists = flattenRootlist(rootlist);

      // Index ONLY user-owned existing mirrors (never collide with Spotify-owned sources or personal playlists)
      const existingMirrorsByKey = new Map();
      for (const pl of allPlaylists) {
        if (isExistingMirrorPlaylist(pl) && pl.name) {
          const key = canonicalCleanName(pl.name).toLowerCase();
          if (!existingMirrorsByKey.has(key)) {
            existingMirrorsByKey.set(key, pl);
          }
        }
      }

      // === MODE 1B: SEARCH_MIXES (live search Spotify Desktop's playlists for a mood/vibe query) ===
      if (mode === "search_mixes") {
        const rawQuery = (trigger.query || "").trim();
        if (!rawQuery) {
          stopObserver();
          await reportDone(trigger.nonce, {
            ok: true,
            discovered: [],
            errors: [],
            debug: "mode=search_mixes, empty query",
          });
          return;
        }

        captureGeneralSearchPlaylists = true;
        const encoded = encodeURIComponent(rawQuery);
        const searchRoutes = [`/search/${encoded}/playlists`];
        if (!/\bmix\b/i.test(rawQuery)) {
          searchRoutes.push(`/search/${encodeURIComponent(`${rawQuery} mix`)}/playlists`);
        }

        for (const route of searchRoutes) {
          try {
            if (Spicetify.Platform?.History?.push) {
              Spicetify.Platform.History.push(route);
            }
          } catch {
            // Non-fatal
          }

          for (let i = 0; i < 6; i++) {
            await sleep(320);
            const mainEl = document.querySelector("main") || document.body;
            if (mainEl) {
              const links = mainEl.querySelectorAll('a[href*="/playlist/"]');
              for (const a of links) {
                const href = a.getAttribute("href") || "";
                const m = href.match(/\/playlist\/([A-Za-z0-9]{22})/);
                if (m?.[1]) {
                  observedSearchPlaylistIds.add(m[1]);
                  if (m[1].startsWith("37i9dQZF1")) observedAllSpotifyIds.add(m[1]);
                }
              }
            }
            if (observedAllSpotifyIds.size >= 16) break;
          }
        }

        captureGeneralSearchPlaylists = false;
        stopObserver();

        // Exclude user's own existing mirror playlists from search results
        const ownMirrorIds = new Set();
        for (const pl of allPlaylists) {
          if (isExistingMirrorPlaylist(pl)) {
            const pid = extractPlaylistId(pl.uri);
            if (pid) ownMirrorIds.add(pid);
          }
        }

        // Prioritize Spotify personalized/editorial 37i9dQZF1... playlists first, then general matches
        const orderedIds = [];
        const seenId = new Set();
        for (const id of observedPersonalizedIds) {
          if (!seenId.has(id) && !ownMirrorIds.has(id)) {
            seenId.add(id);
            orderedIds.push(id);
          }
        }
        for (const id of observedAllSpotifyIds) {
          if (!seenId.has(id) && !ownMirrorIds.has(id)) {
            seenId.add(id);
            orderedIds.push(id);
          }
        }
        for (const id of observedSearchPlaylistIds) {
          if (orderedIds.length >= 32) break;
          if (!seenId.has(id) && !ownMirrorIds.has(id)) {
            seenId.add(id);
            orderedIds.push(id);
          }
        }

        const uriList = orderedIds.slice(0, 32).map((id) => `spotify:playlist:${id}`);
        const resolved = await Promise.all(
          uriList.map(async (uri) => {
            const meta = await resolvePlaylistMetaNative(uri);
            return meta ? { uri, ...meta } : null;
          })
        );

        const qLower = rawQuery.toLowerCase();
        const qTokens = qLower.split(/\s+/).filter(Boolean);
        const scored = [];
        const seenClean = new Set();

        for (const item of resolved) {
          if (!item || !item.name) continue;
          const cleanName = canonicalCleanName(item.name);
          const key = cleanName.toLowerCase();
          if (seenClean.has(key)) continue;
          seenClean.add(key);

          const isOfficial = item.uri.includes("37i9dQZF1");
          const exactMatch = key.includes(qLower) ? 3 : 0;
          const tokenMatch = qTokens.filter((t) => key.includes(t)).length;
          if (!isOfficial && exactMatch === 0 && tokenMatch === 0) continue;

          scored.push({
            score: (isOfficial ? 10 : 0) + exactMatch * 4 + tokenMatch * 2,
            data: {
              uri: item.uri,
              name: cleanName,
              mirror_name: cleanName,
              image_url: item.imageUrl || null,
              category: classifyMixCategory(cleanName, item.uri),
            },
          });
        }

        scored.sort((a, b) => b.score - a.score || a.data.name.localeCompare(b.data.name));
        for (const s of scored) discovered.push(s.data);

        const cacheMap = new Map();
        for (const d of discovered) {
          cacheMap.set(d.name.toLowerCase(), { uri: d.uri, name: d.name });
        }
        if (cacheMap.size > 0) saveCachedMixSources(cacheMap);

        const debugInfo = `mode=search_mixes, query=${rawQuery}, candidates=${uriList.length}, matched=${discovered.length}`;
        await reportDone(trigger.nonce, {
          ok: true,
          discovered,
          errors,
          debug: debugInfo,
        });
        return;
      }

      // === MODE 1: DISCOVER (scan Made For You + Mood hub + Spotify playlists in library) ===
      if (mode === "discover") {
        await discoverFromGraphQLAndDom(true);
        stopObserver();

        const candidateUris = new Set();
        candidateUris.add(DAYLIST_URI);

        for (const cached of loadCachedMixSources()) {
          if (cached?.uri && cached.uri.includes("37i9dQZF1")) candidateUris.add(cached.uri);
        }
        for (const pl of allPlaylists) {
          if (isSpotifyOwnedPlaylist(pl) && pl.name) {
            candidateUris.add(pl.uri);
          }
        }
        for (const id of observedPersonalizedIds) {
          candidateUris.add(`spotify:playlist:${id}`);
        }
        for (const id of observedAllSpotifyIds) {
          if (candidateUris.size >= 45) break;
          candidateUris.add(`spotify:playlist:${id}`);
        }

        const uriList = Array.from(candidateUris).slice(0, 45);
        const resolved = await Promise.all(
          uriList.map(async (uri) => {
            const meta = await resolvePlaylistMetaNative(uri);
            return meta ? { uri, ...meta } : null;
          })
        );

        const seenClean = new Set();
        for (const item of resolved) {
          if (!item || !item.name) continue;
          const cleanName = canonicalCleanName(item.name);
          const key = cleanName.toLowerCase();
          if (seenClean.has(key)) continue;
          seenClean.add(key);

          discovered.push({
            uri: item.uri,
            name: cleanName,
            mirror_name: cleanName,
            image_url: item.imageUrl || null,
            category: classifyMixCategory(cleanName, item.uri),
          });
        }

        const cacheMap = new Map();
        for (const d of discovered) {
          cacheMap.set(d.name.toLowerCase(), { uri: d.uri, name: d.name });
        }
        if (cacheMap.size > 0) saveCachedMixSources(cacheMap);

        const debugInfo = `mode=discover, candidates=${uriList.length}, discovered=${discovered.length}`;
        await reportDone(trigger.nonce, {
          ok: true,
          discovered,
          errors,
          debug: debugInfo,
        });
        return;
      }

      // Organize into "Eurydice Mirrors" (Core/Daily) & "Eurydice Moods" (Mood/Other) + strip legacy "(Mirror)"
      const getFolderForName = createFolderResolver(rootlist);
      await tidyExistingMirrors(allPlaylists, getFolderForName);

      // === MODE 2: BATCH (checklist sync or picker batch: supports target_uris and/or target_mixes) ===
      if (mode === "batch") {
        const reqUris = Array.isArray(trigger.target_uris) ? trigger.target_uris : [];
        const reqNames = Array.isArray(trigger.target_mixes) ? trigger.target_mixes : [];

        const jobs = [];
        const seenJobUri = new Set();

        for (const uri of reqUris) {
          if (typeof uri === "string" && uri.startsWith("spotify:playlist:") && !seenJobUri.has(uri)) {
            seenJobUri.add(uri);
            jobs.push({ uri, name: null });
          }
        }

        if (reqNames.length > 0) {
          const targets = buildTargetMapFromCacheAndRootlist(allPlaylists);
          const missingAny = reqNames.some((n) => !targets.has(canonicalCleanName(n).toLowerCase()));
          if (missingAny) {
            await enrichTargetsFromDiscovery(targets, false);
          }
          for (const rawName of reqNames) {
            const key = canonicalCleanName(rawName).toLowerCase();
            const found = targets.get(key);
            if (found && !seenJobUri.has(found.uri)) {
              seenJobUri.add(found.uri);
              jobs.push({ uri: found.uri, name: found.name });
            } else if (!found) {
              errors.push(`Could not find "${canonicalCleanName(rawName)}" in Spotify.`);
            }
          }
        }
        stopObserver();

        const cacheMap = new Map();
        for (const job of jobs) {
          try {
            const result = await mirrorOnePlaylist(
              job.uri,
              job.name,
              existingMirrorsByKey,
              getFolderForName,
              covers,
              trackCounts,
              sourceUris,
              mirrorIds,
              displayNames,
              syncedKeys
            );
            if (result) {
              mirrored.push(result);
              const meta = await resolvePlaylistMetaNative(job.uri);
              if (meta?.name) {
                const cn = canonicalCleanName(meta.name);
                cacheMap.set(cn.toLowerCase(), { uri: job.uri, name: cn });
              }
            }
          } catch (err) {
            errors.push(`${job.name || job.uri}: ${err?.message || String(err)}`);
          }
          if (jobs.length > 1) await sleep(200);
        }
        if (cacheMap.size > 0) saveCachedMixSources(cacheMap);

        await sleep(jobs.length <= 1 ? 1500 : 2500);
        const debugInfo = `mode=batch, jobs=${jobs.length}, mirrored=${mirrored.length}, covers=${Object.keys(covers).length}`;
        await reportDone(trigger.nonce, {
          ok: errors.length === 0 || mirrored.length > 0,
          mirrored,
          errors,
          covers,
          track_counts: trackCounts,
          source_uris: sourceUris,
          mirror_ids: mirrorIds,
          display_names: displayNames,
          synced_keys: syncedKeys,
          debug: debugInfo,
        });
        return;
      }

      // === MODE 2B: ARTIST_RADIO (resolve Spotify's official <Artist> Radio playlist & mirror it) ===
      if (mode === "artist_radio") {
        const artistUri = typeof trigger.target_uri === "string" ? trigger.target_uri.trim() : "";
        const artistName = typeof trigger.target === "string" ? trigger.target.trim() : "";
        let radioUri = null;

        // 1. Official Spotify inspiredby-mix seed_to_playlist endpoint (instant & exact)
        if (artistUri.startsWith("spotify:artist:")) {
          try {
            const seedRes = await Spicetify.CosmosAsync.get(
              `https://spclient.wg.spotify.com/inspiredby-mix/v2/seed_to_playlist/${artistUri}?response-format=json`
            );
            const candidate = seedRes?.mediaItems?.[0]?.uri || seedRes?.uri || null;
            if (typeof candidate === "string" && candidate.startsWith("spotify:playlist:")) {
              radioUri = candidate;
            }
          } catch {}
        }

        // 2. Fallback: search Spotify Desktop for "<Artist> Radio" playlist
        if (!radioUri && artistName) {
          captureGeneralSearchPlaylists = true;
          const prevRoute = Spicetify.Platform?.History?.location?.pathname || "/";
          const q = `${artistName} Radio`;
          await visitRoute(`/search/${encodeURIComponent(q)}/playlists`, 2600);
          captureGeneralSearchPlaylists = false;
          if (Spicetify.Platform?.History?.push && prevRoute !== `/search/${encodeURIComponent(q)}/playlists`) {
            try { Spicetify.Platform.History.push(prevRoute); } catch {}
          }
          const wantLow = q.toLowerCase();
          const allCandidates = Array.from(
            new Set([
              ...Array.from(discoveredFromGraphQL.keys()),
              ...Array.from(discoveredGeneralUris),
            ])
          );
          for (const uri of allCandidates) {
            if (!uri.startsWith("spotify:playlist:")) continue;
            const hint = discoveredFromGraphQL.get(uri);
            const hintName = (hint?.name || "").trim().toLowerCase();
            if (hintName === wantLow && uri.includes("37i9dQZF1")) {
              radioUri = uri;
              break;
            }
          }
          if (!radioUri) {
            for (const uri of allCandidates) {
              if (!uri.includes("37i9dQZF1E4")) continue;
              const meta = await resolvePlaylistMetaNative(uri).catch(() => null);
              if (meta?.name && meta.name.trim().toLowerCase().includes(artistName.toLowerCase()) && /radio/i.test(meta.name)) {
                radioUri = uri;
                break;
              }
            }
          }
        }

        stopObserver();
        if (!radioUri) {
          errors.push(`Could not find Spotify Artist Radio for "${artistName || artistUri}".`);
        } else {
          try {
            const result = await mirrorOnePlaylist(
              radioUri,
              null,
              existingMirrorsByKey,
              getFolderForName,
              covers,
              trackCounts,
              sourceUris,
              mirrorIds,
              displayNames,
              syncedKeys
            );
            if (result) {
              mirrored.push(result);
              const meta = await resolvePlaylistMetaNative(radioUri).catch(() => null);
              const cn = canonicalCleanName(meta?.name || `${artistName} Radio`);
              const cacheMap = new Map();
              cacheMap.set(cn.toLowerCase(), { uri: radioUri, name: cn });
              saveCachedMixSources(cacheMap);
            } else {
              errors.push("Artist Radio playlist had no playable tracks.");
            }
          } catch (err) {
            errors.push(err?.message || String(err));
          }
        }

        await sleep(1400);
        const debugInfo = `mode=artist_radio, artist=${artistName}, radioUri=${radioUri || "none"}, mirrored=${mirrored.length}`;
        await reportDone(trigger.nonce, {
          ok: mirrored.length > 0,
          mirrored,
          errors,
          covers,
          track_counts: trackCounts,
          source_uris: sourceUris,
          mirror_ids: mirrorIds,
          display_names: displayNames,
          synced_keys: syncedKeys,
          debug: debugInfo,
        });
        return;
      }

      // === MODE 3: SINGLE BY EXACT URI (fast direct path — works for any Spotify mood/editorial/mix URL!) ===
      if (mode === "single" && typeof trigger.target_uri === "string" && trigger.target_uri.startsWith("spotify:playlist:")) {
        stopObserver();
        try {
          const result = await mirrorOnePlaylist(
            trigger.target_uri,
            null,
            existingMirrorsByKey,
            getFolderForName,
            covers,
            trackCounts,
            sourceUris,
            mirrorIds,
            displayNames,
            syncedKeys
          );
          if (result) {
            mirrored.push(result);
            if (trigger.target_uri !== DAYLIST_URI) {
              const meta = await resolvePlaylistMetaNative(trigger.target_uri);
              if (meta?.name) {
                const cn = canonicalCleanName(meta.name);
                const cacheMap = new Map();
                cacheMap.set(cn.toLowerCase(), { uri: trigger.target_uri, name: cn });
                saveCachedMixSources(cacheMap);
              }
            }
          } else {
            errors.push("That playlist has no playable tracks.");
          }
        } catch (err) {
          errors.push(err?.message || String(err));
        }

        await sleep(1500);
        const debugInfo = `mode=single_uri, uri=${trigger.target_uri}, mirrored=${mirrored.length}, covers=${Object.keys(covers).length}`;
        await reportDone(trigger.nonce, {
          ok: errors.length === 0 || mirrored.length > 0,
          mirrored,
          errors,
          covers,
          track_counts: trackCounts,
          source_uris: sourceUris,
          mirror_ids: mirrorIds,
          display_names: displayNames,
          synced_keys: syncedKeys,
          debug: debugInfo,
        });
        return;
      }

      // === MODE 4: CORE (Daylist + Discover Weekly + Daily Mix 1–6) OR SINGLE BY NAME ===
      const targets = buildTargetMapFromCacheAndRootlist(allPlaylists);
      const targetFilter =
        mode === "single" && trigger.target ? canonicalCleanName(trigger.target).toLowerCase() : null;

      const cachedDailyCount = Array.from(targets.keys()).filter((k) =>
        /^daily mix\s*[1-6]$/.test(k)
      ).length;
      const needsDiscovery = targetFilter
        ? !targets.has(targetFilter)
        : !targets.has("discover weekly") || cachedDailyCount < 6;

      if (needsDiscovery) {
        await enrichTargetsFromDiscovery(targets, false);
      }
      stopObserver();

      let workList;
      if (targetFilter) {
        const matched = targets.get(targetFilter);
        workList = matched ? [matched] : [];
        if (workList.length === 0) {
          errors.push(`Could not find "${canonicalCleanName(trigger.target)}" in your Spotify mixes.`);
        }
      } else {
        // Default Refresh Mixes: Daylist, Discover Weekly, and Daily Mix 1–6!
        workList = Array.from(targets.values()).filter((t) => isDefaultRefreshName(t.name));
      }

      for (const target of workList) {
        try {
          const result = await mirrorOnePlaylist(
            target.uri,
            target.name,
            existingMirrorsByKey,
            getFolderForName,
            covers,
            trackCounts,
            sourceUris,
            mirrorIds,
            displayNames,
            syncedKeys
          );
          if (result) mirrored.push(result);
        } catch (err) {
          errors.push(`${target.name}: ${err?.message || String(err)}`);
        }
        if (workList.length > 1) await sleep(200);
      }

      await sleep(workList.length <= 1 ? 1500 : 2500);

      const sampleCover = Object.values(covers)[0] || "none";
      const debugInfo = `mode=${targetFilter || mode}, targets=${workList.length}/${targets.size}, covers=${Object.keys(covers).length} (sample=${sampleCover})`;
      await reportDone(trigger.nonce, {
        ok: errors.length === 0 || mirrored.length > 0,
        mirrored,
        errors,
        covers,
        track_counts: trackCounts,
        source_uris: sourceUris,
        mirror_ids: mirrorIds,
        display_names: displayNames,
        synced_keys: syncedKeys,
        debug: debugInfo,
      });
    } catch (err) {
      stopObserver();
      await reportDone(trigger.nonce, {
        ok: false,
        mirrored,
        errors: [err?.message || String(err)],
        debug: `mode=${mode}, candidates=${observedPersonalizedIds.size}`,
      });
    } finally {
      captureGeneralSearchPlaylists = false;
      stopObserver();
      isSyncing = false;
    }
  }

  let activeSessionUntil = 0;

  async function pollOnce() {
    if (isSyncing) return;
    const trigger = await checkSyncTrigger();
    if (trigger) {
      await handleTrigger(trigger);
    }
  }

  async function boot() {
    const ready = await waitForSpicetify();
    if (!ready) return;
    while (true) {
      await pollOnce();
      const delay = Date.now() < activeSessionUntil ? 900 : 2500;
      await sleep(delay);
    }
  }

  boot();
})();
