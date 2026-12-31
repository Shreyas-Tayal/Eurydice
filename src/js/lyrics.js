/**
 * Lazy-loaded Synced Live Lyrics (LRCLIB) parser & renderer.
 * Only imported when the user opens the Lyrics view (0 startup RAM / 0 background CPU).
 */

const LRC_TAG_RE = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

/**
 * Parses standard LRC text into sorted `{ timeMs, text, isBreak }` entries.
 */
export function parseLrc(lrcText) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const entries = [];
  const rawLines = lrcText.split(/\r?\n/);

  for (const raw of rawLines) {
    LRC_TAG_RE.lastIndex = 0;
    const timestamps = [];
    let match;
    while ((match = LRC_TAG_RE.exec(raw)) !== null) {
      const mins = parseInt(match[1], 10);
      const secs = parseInt(match[2], 10);
      const fracStr = match[3] || '0';
      const ms =
        fracStr.length === 1
          ? parseInt(fracStr, 10) * 100
          : fracStr.length === 2
            ? parseInt(fracStr, 10) * 10
            : parseInt(fracStr.slice(0, 3), 10);
      timestamps.push(mins * 60_000 + secs * 1000 + ms);
    }
    if (timestamps.length === 0) continue;
    const text = raw.replace(LRC_TAG_RE, '').trim();
    for (const timeMs of timestamps) {
      entries.push({ timeMs, text, isBreak: text.length === 0 });
    }
  }

  entries.sort((a, b) => a.timeMs - b.timeMs);

  // Deduplicate consecutive instrumental breaks
  const cleaned = [];
  for (const item of entries) {
    if (item.isBreak && (cleaned.length === 0 || cleaned[cleaned.length - 1].isBreak)) {
      continue;
    }
    cleaned.push(item);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].isBreak) {
    cleaned.pop();
  }
  return cleaned;
}

/**
 * Binary searches the active lyric line for a given playback position (with tiny anticipation).
 */
export function findActiveLineIndex(lines, positionMs) {
  if (!lines || lines.length === 0) return -1;
  const target = (positionMs || 0) + 180;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Creates a self-contained Lyrics view controller.
 */
export function createLyricsController({ scrollEl, bodyEl, syncBtnEl, onSeek, onRetry, onFindSheetMusic }) {
  let syncedLines = [];
  let lineEls = [];
  let activeIdx = -1;
  let isUnsynced = false;
  let offsetMs = 0;
  let lastPositionMs = 0;
  let programmaticScrollUntil = 0;
  let scrollCheckTimer = null;

  const isActiveInUpperHalf = () => {
    if (activeIdx < 0 || !lineEls[activeIdx] || !scrollEl) return false;
    const cRect = scrollEl.getBoundingClientRect();
    const lRect = lineEls[activeIdx].getBoundingClientRect();
    const lineMid = (lRect.top + lRect.bottom) / 2;
    return lineMid >= cRect.top && lineMid <= cRect.top + cRect.height * 0.55;
  };

  const updateSyncButtonVisibility = () => {
    if (!syncBtnEl) return;
    const show = syncedLines.length > 0 && isUnsynced && activeIdx >= 0;
    syncBtnEl.classList.toggle('hidden', !show);
  };

  const markManualScroll = () => {
    if (syncedLines.length === 0) return;
    if (Date.now() < programmaticScrollUntil) return;
    isUnsynced = true;
    updateSyncButtonVisibility();
    window.clearTimeout(scrollCheckTimer);
    scrollCheckTimer = window.setTimeout(() => {
      scrollCheckTimer = null;
      if (isUnsynced && isActiveInUpperHalf()) {
        isUnsynced = false;
        updateSyncButtonVisibility();
      }
    }, 180);
  };

  scrollEl?.addEventListener('wheel', markManualScroll, { passive: true });
  scrollEl?.addEventListener('touchstart', markManualScroll, { passive: true });
  scrollEl?.addEventListener(
    'scroll',
    () => {
      if (syncedLines.length === 0 || Date.now() < programmaticScrollUntil) return;
      if (!isUnsynced) return;
      window.clearTimeout(scrollCheckTimer);
      scrollCheckTimer = window.setTimeout(() => {
        scrollCheckTimer = null;
        if (isUnsynced && isActiveInUpperHalf()) {
          isUnsynced = false;
          updateSyncButtonVisibility();
        }
      }, 180);
    },
    { passive: true }
  );

  syncBtnEl?.addEventListener('click', () => {
    window.clearTimeout(scrollCheckTimer);
    isUnsynced = false;
    updateSyncButtonVisibility();
    scrollToActive(true);
  });

  function scrollToActive(smooth = true) {
    if (activeIdx < 0 || !lineEls[activeIdx] || !scrollEl) return;
    programmaticScrollUntil = Date.now() + 650;
    lineEls[activeIdx].scrollIntoView({
      behavior: smooth ? 'smooth' : 'auto',
      block: 'center',
    });
  }

  function clear() {
    window.clearTimeout(scrollCheckTimer);
    scrollCheckTimer = null;
    syncedLines = [];
    lineEls = [];
    activeIdx = -1;
    isUnsynced = false;
    if (bodyEl) bodyEl.innerHTML = '';
    if (syncBtnEl) syncBtnEl.classList.add('hidden');
  }

  function renderEmpty(title, subtitle, showRetry = false) {
    clear();
    if (!bodyEl) return;
    const wrap = document.createElement('div');
    wrap.className = 'lyrics-empty-state';
    const icon = document.createElement('div');
    icon.className = 'lyrics-empty-icon';
    icon.textContent = '♪';
    const h = document.createElement('h3');
    h.className = 'lyrics-empty-title';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'lyrics-empty-sub';
    p.textContent = subtitle;
    wrap.append(icon, h, p);
    if (showRetry && typeof onRetry === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary btn-sm';
      btn.textContent = 'Try Again';
      btn.addEventListener('click', () => onRetry());
      wrap.appendChild(btn);
    }
    bodyEl.appendChild(wrap);
  }

  function renderLoading(trackName) {
    clear();
    if (!bodyEl) return;
    const wrap = document.createElement('div');
    wrap.className = 'lyrics-empty-state';
    const spinner = document.createElement('div');
    spinner.className = 'lyrics-spinner';
    const p = document.createElement('p');
    p.className = 'lyrics-empty-sub';
    p.textContent = trackName ? `Looking up lyrics for "${trackName}"...` : 'Looking up lyrics...';
    wrap.append(spinner, p);
    bodyEl.appendChild(wrap);
  }

  function renderInstrumental(trackMeta = null) {
    clear();
    if (!bodyEl) return;
    const wrap = document.createElement('div');
    wrap.className = 'instrumental-stage';

    const staff = document.createElement('div');
    staff.className = 'instrumental-staff-wrap';
    staff.setAttribute('aria-hidden', 'true');
    staff.innerHTML = `
      <svg class="instrumental-staff-svg" viewBox="0 0 360 116" fill="none" xmlns="http://www.w3.org/2000/svg">
        <g class="staff-lines" stroke="currentColor" stroke-width="1.15" opacity="0.28">
          <line x1="12" y1="30" x2="348" y2="30" />
          <line x1="12" y1="43" x2="348" y2="43" />
          <line x1="12" y1="56" x2="348" y2="56" />
          <line x1="12" y1="69" x2="348" y2="69" />
          <line x1="12" y1="82" x2="348" y2="82" />
          <line x1="178" y1="30" x2="178" y2="82" opacity="0.7" />
          <line x1="340" y1="30" x2="340" y2="82" opacity="0.7" />
          <line x1="346" y1="30" x2="346" y2="82" stroke-width="2.4" opacity="0.85" />
        </g>
        <g class="staff-clef" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
          <path d="M44 95 C38 95 34 90 36 85 C38 80 45 81 45 87 C45 92 40 96 47 96 C54 96 55 86 52 72 L42 26 C40 16 46 10 51 14 C56 18 54 31 44 42 C33 53 26 62 29 73 C32 82 44 85 53 80 C62 75 64 62 56 56 C49 51 39 55 39 64 C39 70 44 74 49 72" stroke-width="2.4" />
        </g>
        <g class="staff-note staff-note--1" fill="currentColor" stroke="currentColor">
          <ellipse cx="98" cy="69" rx="6.2" ry="4.5" transform="rotate(-18 98 69)" stroke="none" />
          <line x1="103.5" y1="67" x2="103.5" y2="32" stroke-width="1.8" stroke-linecap="round" />
        </g>
        <g class="staff-note staff-note--2" fill="currentColor" stroke="currentColor">
          <ellipse cx="132" cy="56" rx="6.2" ry="4.5" transform="rotate(-18 132 56)" stroke="none" />
          <line x1="137.5" y1="54" x2="137.5" y2="21" stroke-width="1.8" stroke-linecap="round" />
          <ellipse cx="156" cy="49.5" rx="6.2" ry="4.5" transform="rotate(-18 156 49.5)" stroke="none" />
          <line x1="161.5" y1="47.5" x2="161.5" y2="16" stroke-width="1.8" stroke-linecap="round" />
          <polygon points="136.8,20 162.3,14.5 162.3,19.5 136.8,25" stroke="none" />
        </g>
        <g class="staff-note staff-note--3" fill="currentColor" stroke="currentColor">
          <ellipse cx="212" cy="43" rx="6.2" ry="4.5" transform="rotate(-18 212 43)" stroke="none" />
          <line x1="206.5" y1="45" x2="206.5" y2="80" stroke-width="1.8" stroke-linecap="round" />
        </g>
        <g class="staff-note staff-note--4" fill="currentColor" stroke="currentColor">
          <ellipse cx="250" cy="62.5" rx="6.2" ry="4.5" transform="rotate(-18 250 62.5)" stroke="none" />
          <line x1="255.5" y1="60.5" x2="255.5" y2="27" stroke-width="1.8" stroke-linecap="round" />
          <ellipse cx="278" cy="56" rx="6.2" ry="4.5" transform="rotate(-18 278 56)" stroke="none" />
          <line x1="283.5" y1="54" x2="283.5" y2="21" stroke-width="1.8" stroke-linecap="round" />
          <polygon points="254.8,26 284.3,19.5 284.3,24.5 254.8,31" stroke="none" />
        </g>
        <g class="staff-note staff-note--5" fill="currentColor" stroke="currentColor">
          <ellipse cx="314" cy="49.5" rx="6.2" ry="4.5" transform="rotate(-18 314 49.5)" fill="none" stroke-width="2" />
          <line x1="319.5" y1="47.5" x2="319.5" y2="16" stroke-width="1.8" stroke-linecap="round" />
        </g>
      </svg>
    `;

    const title = document.createElement('h3');
    title.className = 'lyrics-empty-title';
    title.textContent = 'Instrumental';

    const sub = document.createElement('p');
    sub.className = 'lyrics-empty-sub';
    sub.textContent = 'No vocals — sit back and enjoy the music.';

    wrap.append(staff, title, sub);

    if (typeof onFindSheetMusic === 'function' && trackMeta?.name) {
      const sheetBtn = document.createElement('button');
      sheetBtn.type = 'button';
      sheetBtn.className = 'btn btn-secondary btn-sm instrumental-sheet-btn';
      sheetBtn.textContent = 'Find Sheet Music ↗';
      sheetBtn.addEventListener('click', () => onFindSheetMusic(trackMeta));
      wrap.appendChild(sheetBtn);
    }

    bodyEl.appendChild(wrap);
  }

  function renderResult(result, currentPosMs = 0, trackMeta = null) {
    clear();
    if (!bodyEl) return;
    if (!result || !result.found) {
      renderEmpty(
        'No lyrics found',
        'We couldn’t find lyrics for this track on LRCLIB.',
        true
      );
      return { mode: 'none' };
    }
    if (result.instrumental) {
      renderInstrumental(trackMeta);
      return { mode: 'instrumental' };
    }

    const parsed = result.synced_lyrics ? parseLrc(result.synced_lyrics) : [];
    if (parsed.length > 0) {
      // If the track has a noticeable instrumental intro before vocals begin, prepend an animated
      // waiting indicator so live sync feels active instead of every upcoming line looking frozen.
      const linesWithIntro =
        parsed[0].timeMs >= 3000
          ? [{ timeMs: 0, text: '', isBreak: true, isIntro: true }, ...parsed]
          : parsed;
      syncedLines = linesWithIntro;
      const frag = document.createDocumentFragment();
      const list = document.createElement('div');
      list.className = 'lyrics-lines is-synced';

      linesWithIntro.forEach((line, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `lyric-line${line.isBreak ? ' is-break' : ''}`;
        btn.dataset.idx = String(idx);
        if (line.isBreak) {
          btn.setAttribute('aria-label', line.isIntro ? 'Instrumental intro' : 'Instrumental break');
          btn.innerHTML =
            '<span class="lyric-break-dots" aria-hidden="true"><span></span><span></span><span></span></span>';
        } else {
          btn.dir = 'auto';
          btn.textContent = line.text;
        }
        btn.addEventListener('click', () => {
          window.clearTimeout(scrollCheckTimer);
          isUnsynced = false;
          updateSyncButtonVisibility();
          onSeek?.(line.timeMs);
        });
        lineEls.push(btn);
        list.appendChild(btn);
      });

      frag.appendChild(list);
      bodyEl.appendChild(frag);
      if (scrollEl) scrollEl.scrollTop = 0;
      updatePosition(currentPosMs, { forceScroll: true, smooth: false });
      return { mode: 'synced' };
    }

    if (result.plain_lyrics) {
      const list = document.createElement('div');
      list.className = 'lyrics-lines is-plain';
      for (const rawLine of result.plain_lyrics.split(/\r?\n/)) {
        const p = document.createElement('p');
        const trimmed = rawLine.trim();
        p.className = trimmed ? 'lyric-line-plain' : 'lyric-line-spacer';
        if (trimmed) p.dir = 'auto';
        p.textContent = trimmed || '\u00A0';
        list.appendChild(p);
      }
      bodyEl.appendChild(list);
      if (scrollEl) scrollEl.scrollTop = 0;
      return { mode: 'plain' };
    }

    renderEmpty('No lyrics found', 'We couldn’t find lyrics for this track on LRCLIB.', true);
    return { mode: 'none' };
  }

  function updatePosition(positionMs, { forceScroll = false, smooth = true } = {}) {
    lastPositionMs = positionMs || 0;
    if (syncedLines.length === 0) return;
    const adjustedPos = Math.max(0, lastPositionMs + offsetMs);
    const nextIdx = findActiveLineIndex(syncedLines, adjustedPos);

    if (nextIdx === activeIdx && !forceScroll) {
      updateSyncButtonVisibility();
      return;
    }

    const prevIdx = activeIdx;
    activeIdx = nextIdx;

    // Update only changed classes cleanly
    if (prevIdx >= 0 && lineEls[prevIdx]) {
      lineEls[prevIdx].classList.remove('is-active');
    }
    for (let i = 0; i < lineEls.length; i++) {
      lineEls[i].classList.toggle('is-past', activeIdx >= 0 && i < activeIdx);
    }
    if (activeIdx >= 0 && lineEls[activeIdx]) {
      lineEls[activeIdx].classList.add('is-active');
      // If user had unsynced but left the active line in the upper half (or song caught up to it), resume sync!
      if (isUnsynced && isActiveInUpperHalf()) {
        isUnsynced = false;
      }
      if (forceScroll || !isUnsynced) {
        scrollToActive(smooth);
      }
    }
    updateSyncButtonVisibility();
  }

  function setOffsetMs(nextMs, { currentPosMs = null } = {}) {
    offsetMs = Math.max(-15_000, Math.min(15_000, Math.round(Number(nextMs) || 0)));
    if (syncedLines.length > 0) {
      updatePosition(currentPosMs !== null ? currentPosMs : lastPositionMs, {
        forceScroll: true,
        smooth: true,
      });
    }
  }

  function getOffsetMs() {
    return offsetMs;
  }

  return {
    clear,
    renderEmpty,
    renderLoading,
    renderResult,
    updatePosition,
    setOffsetMs,
    getOffsetMs,
    hasSyncedLines: () => syncedLines.length > 0,
  };
}
