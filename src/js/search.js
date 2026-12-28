/**
 * Instant local fuzzy search (<1 ms, zero API calls) and formatting helpers.
 */

/**
 * Scores how well `query` matches `target` (case-insensitive).
 * Returns -1 for no match, or a higher positive number for stronger matches.
 */
export function fuzzyScore(query, target) {
  if (!query) return 1;
  if (!target) return -1;

  const q = query.toLowerCase();
  const t = target.toLowerCase();

  // Fast path: direct substring match scores highest
  const exactIdx = t.indexOf(q);
  if (exactIdx !== -1) {
    return 1000 - exactIdx * 2 + (exactIdx === 0 ? 200 : 0);
  }

  // Subsequence fuzzy match with consecutive-character bonus
  let qi = 0;
  let score = 0;
  let consecutive = 0;

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
      consecutive++;
      score += 10 + consecutive * 6;
      if (ti === 0 || t[ti - 1] === ' ' || t[ti - 1] === '-') {
        score += 15;
      }
    } else {
      consecutive = 0;
    }
  }

  return qi === q.length ? score : -1;
}

/**
 * Filters tracks locally against title, artists, and album name.
 * Preserves current playlist display order when query is empty.
 */
export function filterTracksLocal(tracks, query) {
  const q = (query || '').trim();
  if (!q) {
    return tracks.map((track, displayIndex) => ({ track, displayIndex }));
  }

  const scored = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const artistText = Array.isArray(track.artists) ? track.artists.join(' ') : '';
    const best = Math.max(
      fuzzyScore(q, track.name),
      fuzzyScore(q, artistText),
      fuzzyScore(q, track.album_name),
      fuzzyScore(q, `${track.name} ${artistText}`)
    );
    if (best >= 0) {
      scored.push({ track, displayIndex: i, score: best });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.displayIndex - b.displayIndex);
  return scored;
}

export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function formatTotalDuration(tracks) {
  const totalMs = tracks.reduce((acc, t) => acc + (t.duration_ms || 0), 0);
  const totalMins = Math.floor(totalMs / 60000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs > 0) return `${hrs} hr ${mins} min`;
  return `${mins} min`;
}

export function formatAddedDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
