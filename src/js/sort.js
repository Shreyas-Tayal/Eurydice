/**
 * Playlist sorting helpers (Custom order, Title, Artist, Album, Recently added, Release date, Duration).
 * Runs locally in memory (<1 ms, zero API calls).
 */

export const SORT_OPTIONS = [
  { key: 'custom', label: 'Custom order', defaultDir: 'asc' },
  { key: 'title', label: 'Title', defaultDir: 'asc' },
  { key: 'artist', label: 'Artist', defaultDir: 'asc' },
  { key: 'album', label: 'Album', defaultDir: 'asc' },
  { key: 'added_at', label: 'Recently added', defaultDir: 'desc' },
  { key: 'release_date', label: 'Release date', defaultDir: 'desc' },
  { key: 'duration', label: 'Duration', defaultDir: 'asc' },
];

const textCollator = new Intl.Collator(undefined, {
  sensitivity: 'base',
  numeric: true,
});

function parseDateValue(str) {
  if (!str) return null;
  // Handle Spotify partial release dates: "YYYY", "YYYY-MM", "YYYY-MM-DD", or full ISO timestamp
  const normalized =
    /^\d{4}$/.test(str)
      ? `${str}-01-01T00:00:00Z`
      : /^\d{4}-\d{2}$/.test(str)
        ? `${str}-01T00:00:00Z`
        : str;
  const ts = Date.parse(normalized);
  return Number.isNaN(ts) ? null : ts;
}

function compareNullableNum(a, b, mult) {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // Always push missing dates to bottom
  if (b === null) return -1;
  return (a - b) * mult;
}

/**
 * Returns a new sorted array of tracks without mutating `tracks`.
 *
 * @template T
 * @param {readonly T[]} tracks
 * @param {string} sortKey
 * @param {'asc' | 'desc'} [direction]
 * @returns {T[]}
 */
export function sortTracks(tracks, sortKey = 'custom', direction = 'asc') {
  if (sortKey === 'custom') {
    return tracks.slice();
  }

  const mult = direction === 'desc' ? -1 : 1;
  const indexed = tracks.map((track, idx) => ({ track, idx }));

  indexed.sort((a, b) => {
    const ta = a.track;
    const tb = b.track;
    let cmp = 0;

    switch (sortKey) {
      case 'title':
        cmp = textCollator.compare(ta.name || '', tb.name || '') * mult;
        break;
      case 'artist': {
        const aa = Array.isArray(ta.artists) ? ta.artists.join(', ') : '';
        const ab = Array.isArray(tb.artists) ? tb.artists.join(', ') : '';
        cmp = textCollator.compare(aa, ab) * mult;
        if (cmp === 0) cmp = textCollator.compare(ta.name || '', tb.name || '');
        break;
      }
      case 'album':
        cmp = textCollator.compare(ta.album_name || '', tb.album_name || '') * mult;
        if (cmp === 0) cmp = textCollator.compare(ta.name || '', tb.name || '');
        break;
      case 'added_at':
        cmp = compareNullableNum(parseDateValue(ta.added_at), parseDateValue(tb.added_at), mult);
        break;
      case 'release_date':
        cmp = compareNullableNum(
          parseDateValue(ta.release_date),
          parseDateValue(tb.release_date),
          mult
        );
        break;
      case 'duration':
        cmp = ((ta.duration_ms || 0) - (tb.duration_ms || 0)) * mult;
        break;
      default:
        cmp = 0;
    }

    return cmp !== 0 ? cmp : a.idx - b.idx;
  });

  return indexed.map((entry) => entry.track);
}

export function getSortLabel(sortKey) {
  return SORT_OPTIONS.find((o) => o.key === sortKey)?.label || 'Custom order';
}

export function getDefaultDirection(sortKey) {
  return SORT_OPTIONS.find((o) => o.key === sortKey)?.defaultDir || 'asc';
}
