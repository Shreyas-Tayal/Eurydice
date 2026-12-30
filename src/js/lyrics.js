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
export function createLyricsController({ scrollEl, bodyEl, syncBtnEl, onSeek, onRetry }) {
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

  function renderResult(result, currentPosMs = 0) {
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
      renderEmpty('Instrumental', 'Enjoy the music — this track has no vocals.', false);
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
        p.className = rawLine.trim() ? 'lyric-line-plain' : 'lyric-line-spacer';
        p.textContent = rawLine.trim() || '\u00A0';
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
