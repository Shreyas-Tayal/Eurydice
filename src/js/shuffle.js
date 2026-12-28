/**
 * Local True-Random Fisher-Yates Playlist Shuffle
 * - Runs in memory (<1 ms, zero Spotify playlist write API calls)
 * - Unbiased full shuffle across all tracks (no pinning to #1)
 * - Preserves every track's original metadata & `added_at` timestamp
 * - Supports 1-click Restore Original Order via untouched original array
 */

/**
 * Returns a new uniformly Fisher-Yates shuffled copy of `tracks`.
 *
 * @template T
 * @param {readonly T[]} tracks
 * @param {() => number} [rng] Optional RNG returning [0, 1) for deterministic testing
 * @returns {T[]}
 */
export function fisherYatesShuffle(tracks, rng = Math.random) {
  const result = tracks.slice();
  const n = result.length;
  if (n <= 1) {
    return result;
  }

  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }

  return result;
}
