/**
 * Eurydice Interactive Demo Mode & Built-in Procedural Web Audio Synthesizer.
 *
 * - 100% offline, zero Spotify API calls, zero link to any Spotify account.
 * - Generates warm, pleasant, distinct musical chord/arpeggio loops per track
 *   using the browser's native Web Audio API so visitors & Free-tier friends can
 *   test-drive the entire Eurydice UI and audio controls in 2 seconds.
 */

const DAYLIST_SOURCE_URI = 'spotify:playlist:37i9dQZF1EP6YuccBxUcC1';

function svgDataUri(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

function makeCoverArt({ c1, c2, c3, motif = 'rings', label = '' }) {
  let shapes = '';
  if (motif === 'rings') {
    shapes = `
      <circle cx="290" cy="120" r="140" fill="${c3}" opacity="0.28"/>
      <circle cx="110" cy="300" r="120" fill="${c1}" opacity="0.32"/>
      <circle cx="200" cy="200" r="96" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="2.5"/>
      <circle cx="200" cy="200" r="62" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
      <circle cx="200" cy="200" r="18" fill="rgba(255,255,255,0.85)"/>
    `;
  } else if (motif === 'waves') {
    shapes = `
      <circle cx="310" cy="95" r="115" fill="${c3}" opacity="0.34"/>
      <path d="M0 245 Q100 185 200 245 T400 245 L400 400 L0 400 Z" fill="rgba(0,0,0,0.22)"/>
      <path d="M0 285 Q100 230 200 285 T400 285 L400 400 L0 400 Z" fill="rgba(255,255,255,0.14)"/>
      <path d="M0 325 Q100 278 200 325 T400 325 L400 400 L0 400 Z" fill="rgba(0,0,0,0.28)"/>
    `;
  } else if (motif === 'bars') {
    shapes = `
      <circle cx="90" cy="90" r="130" fill="${c3}" opacity="0.28"/>
      <rect x="96" y="168" width="26" height="118" rx="13" fill="rgba(255,255,255,0.78)"/>
      <rect x="144" y="122" width="26" height="164" rx="13" fill="rgba(255,255,255,0.92)"/>
      <rect x="192" y="96" width="26" height="190" rx="13" fill="rgba(255,255,255,0.86)"/>
      <rect x="240" y="138" width="26" height="148" rx="13" fill="rgba(255,255,255,0.76)"/>
      <rect x="288" y="180" width="26" height="106" rx="13" fill="rgba(255,255,255,0.62)"/>
    `;
  } else if (motif === 'lyre') {
    shapes = `
      <circle cx="300" cy="110" r="145" fill="${c3}" opacity="0.32"/>
      <path d="M126 104 C156 104 158 134 146 168 C130 212 122 246 140 282 C156 312 180 324 200 324 C220 324 244 312 260 282 C278 246 270 212 254 168 C242 134 244 104 274 104"
        fill="none" stroke="rgba(255,255,255,0.9)" stroke-width="18" stroke-linecap="round"/>
      <line x1="172" y1="168" x2="172" y2="256" stroke="rgba(255,255,255,0.82)" stroke-width="14" stroke-linecap="round"/>
      <line x1="200" y1="146" x2="200" y2="274" stroke="rgba(255,255,255,0.95)" stroke-width="14" stroke-linecap="round"/>
      <line x1="228" y1="168" x2="228" y2="256" stroke="rgba(255,255,255,0.82)" stroke-width="14" stroke-linecap="round"/>
    `;
  } else {
    shapes = `
      <polygon points="200,74 316,288 84,288" fill="none" stroke="rgba(255,255,255,0.34)" stroke-width="4"/>
      <circle cx="200" cy="204" r="68" fill="${c3}" opacity="0.45"/>
      <circle cx="200" cy="204" r="32" fill="rgba(255,255,255,0.84)"/>
    `;
  }

  const labelEl = label
    ? `<text x="28" y="366" fill="rgba(255,255,255,0.9)" font-family="Segoe UI, system-ui, sans-serif" font-size="24" font-weight="700" letter-spacing="-0.4">${label}</text>`
    : '';

  return svgDataUri(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${c1}"/>
          <stop offset="55%" stop-color="${c2}"/>
          <stop offset="100%" stop-color="${c3}"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#bg)"/>
      ${shapes}
      ${labelEl}
    </svg>
  `);
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Procedural Web Audio API synthesizer that turns each demo track's chord
 * progression & timbre preset into a warm, musical ambient/lo-fi loop.
 */
export class DemoSynthPlayer {
  constructor({ onStateChange, getTrackByUri }) {
    this.onStateChange = onStateChange;
    this.getTrackByUri = getTrackByUri;
    this.ctx = null;
    this.masterGain = null;
    this.filter = null;
    this.volumePercent = 78;
    this.queue = [];
    this.queueIndex = 0;
    this.currentUri = null;
    this.repeatMode = 'off';
    this.isPlaying = false;
    this.positionMs = 0;
    this.durationMs = 180000;
    this.lastTickAt = 0;
    this.stepIndex = 0;
    this.nextStepTime = 0;
    this.schedulerTimer = null;
    this.progressTimer = null;
  }

  ensureAudioContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      this.filter.frequency.value = 1350;
      this.filter.Q.value = 0.7;

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.computeMasterGain();

      this.filter.connect(compressor);
      compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  computeMasterGain() {
    const v = Math.max(0, Math.min(100, this.volumePercent)) / 100;
    if (v <= 0) return 0;
    return Math.pow(v, 1.8) * 0.25;
  }

  emitState() {
    const track = this.currentUri ? this.getTrackByUri(this.currentUri) : null;
    this.onStateChange?.({
      connected: true,
      is_active_local: true,
      device_id: 'eurydice_demo_synth',
      device_name: 'Built-in Synth',
      remote_device_id: null,
      remote_device_name: null,
      is_playing: this.isPlaying,
      current_track_uri: this.currentUri,
      current_track_meta: track || null,
      position_ms: Math.floor(this.positionMs),
      duration_ms: track?.duration_ms || this.durationMs,
      volume_percent: this.volumePercent,
      status_message: 'Built-in Web Audio Synth (Demo)',
    });
  }

  async playQueue(trackUris, startIndex = 0, seekToMs = 0) {
    if (!Array.isArray(trackUris) || trackUris.length === 0) return;
    this.ensureAudioContext();
    this.queue = [...trackUris];
    this.queueIndex = Math.max(0, Math.min(startIndex, this.queue.length - 1));
    this.currentUri = this.queue[this.queueIndex];
    const track = this.getTrackByUri(this.currentUri);
    this.durationMs = track?.duration_ms || 180000;
    this.positionMs = Math.max(0, Math.min(seekToMs, this.durationMs));
    this.isPlaying = true;
    this.lastTickAt = performance.now();
    this.stepIndex = Math.floor(this.positionMs / 500);
    this.nextStepTime = this.ctx.currentTime + 0.04;

    this.startTimers();
    this.emitState();
  }

  startTimers() {
    this.stopTimers();

    this.schedulerTimer = window.setInterval(() => {
      if (!this.isPlaying || !this.ctx) return;
      const track = this.currentUri ? this.getTrackByUri(this.currentUri) : null;
      const synth = track?._synth || {
        bpm: 84,
        style: 'rhodes',
        chords: [
          [57, 60, 64, 67],
          [53, 57, 60, 64],
          [55, 59, 62, 67],
          [52, 55, 59, 64],
        ],
      };

      const stepSec = 60 / synth.bpm / 2; // eighth-note pulse
      const lookahead = 0.22;

      while (this.nextStepTime < this.ctx.currentTime + lookahead) {
        this.scheduleMusicalStep(synth, this.stepIndex, this.nextStepTime, stepSec);
        this.stepIndex += 1;
        this.nextStepTime += stepSec;
      }
    }, 80);

    this.progressTimer = window.setInterval(() => {
      if (!this.isPlaying) return;
      const now = performance.now();
      const delta = now - this.lastTickAt;
      this.lastTickAt = now;
      this.positionMs += delta;
      if (this.positionMs >= this.durationMs) {
        if (this.repeatMode === 'once') {
          this.repeatMode = 'off';
          this.onStateChange({ repeat_mode: 'off' });
          this.seek(0);
        } else if (this.repeatMode === 'track') {
          this.seek(0);
        } else {
          this.nextTrack();
        }
      }
    }, 250);
  }

  stopTimers() {
    if (this.schedulerTimer) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.progressTimer) {
      window.clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  scheduleMusicalStep(synth, step, when, stepSec) {
    const chordIdx = Math.floor(step / 8) % synth.chords.length;
    const beatInBar = step % 8;
    const chord = synth.chords[chordIdx];
    const cutoff =
      synth.style === 'pad' ? 1050 : synth.style === 'chime' ? 2100 : synth.style === 'arp' ? 1750 : 1380;
    this.filter.frequency.setTargetAtTime(cutoff, when, 0.08);

    // Warm chord swell on beat 0 (and gentle re-articulation on beat 4 for rhythmic presets)
    if (beatInBar === 0 || (beatInBar === 4 && (synth.style === 'rhodes' || synth.style === 'lofi'))) {
      const chordDur = synth.style === 'pad' ? stepSec * 8.2 : stepSec * 4.4;
      const wave = synth.style === 'pad' ? 'sine' : 'triangle';
      const baseGain = beatInBar === 0 ? 0.14 : 0.08;

      chord.forEach((midi, idx) => {
        this.triggerVoice({
          freq: midiToFreq(midi),
          when: when + idx * 0.018,
          duration: chordDur,
          attack: synth.style === 'pad' ? 0.28 : 0.03,
          gain: baseGain / Math.sqrt(chord.length),
          type: wave,
          detune: (idx % 2 === 0 ? -4 : 4),
        });
      });

      // Soft warm sub-bass root an octave below
      if (beatInBar === 0) {
        this.triggerVoice({
          freq: midiToFreq(chord[0] - 12),
          when,
          duration: stepSec * 7.6,
          attack: 0.05,
          gain: 0.16,
          type: 'sine',
          detune: 0,
        });
      }
    }

    // Gentle melodic arpeggio / bell motif so each track feels alive and distinct
    const arpPattern =
      synth.style === 'arp'
        ? [0, 1, 2, 3, 2, 1, 3, 2]
        : synth.style === 'chime'
          ? [3, -1, 2, -1, 1, 3, -1, 2]
          : [0, -1, 2, 3, -1, 2, 1, -1];
    const notePos = arpPattern[beatInBar];
    if (notePos >= 0) {
      const baseMidi = chord[notePos % chord.length];
      const octaveLift = synth.style === 'chime' || synth.style === 'arp' ? 12 : beatInBar >= 4 ? 12 : 0;
      this.triggerVoice({
        freq: midiToFreq(baseMidi + octaveLift),
        when,
        duration: stepSec * (synth.style === 'chime' ? 2.8 : 1.7),
        attack: 0.012,
        gain: synth.style === 'pad' ? 0.05 : 0.085,
        type: synth.style === 'arp' ? 'triangle' : 'sine',
        detune: synth.style === 'lofi' ? (Math.sin(step) * 7) : 2,
      });
    }
  }

  triggerVoice({ freq, when, duration, attack, gain, type, detune }) {
    if (!this.ctx || !this.filter) return;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, when);
    if (detune) osc.detune.setValueAtTime(detune, when);

    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(gain, when + Math.min(attack, duration * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, when + duration);

    osc.connect(env);
    env.connect(this.filter);
    osc.start(when);
    osc.stop(when + duration + 0.04);
  }

  async togglePlay() {
    if (!this.currentUri) return false;
    this.ensureAudioContext();
    if (this.isPlaying) {
      const now = performance.now();
      this.positionMs = Math.min(this.durationMs, this.positionMs + (now - this.lastTickAt));
      this.isPlaying = false;
      this.stopTimers();
    } else {
      this.isPlaying = true;
      this.lastTickAt = performance.now();
      this.nextStepTime = this.ctx.currentTime + 0.04;
      this.startTimers();
    }
    this.emitState();
    return true;
  }

  async nextTrack() {
    if (this.queue.length === 0) return;
    const nextIdx = (this.queueIndex + 1) % this.queue.length;
    await this.playQueue(this.queue, nextIdx, 0);
  }

  async previousTrack() {
    if (this.queue.length === 0) return;
    if (this.positionMs > 3000) {
      await this.seek(0);
      return;
    }
    const prevIdx = (this.queueIndex - 1 + this.queue.length) % this.queue.length;
    await this.playQueue(this.queue, prevIdx, 0);
  }

  async seek(posMs) {
    this.positionMs = Math.max(0, Math.min(posMs, this.durationMs));
    this.lastTickAt = performance.now();
    this.stepIndex = Math.floor(this.positionMs / 500);
    if (this.ctx && this.isPlaying) {
      this.nextStepTime = this.ctx.currentTime + 0.04;
    }
    this.emitState();
  }

  setRepeatMode(mode) {
    this.repeatMode = mode === 'once' || mode === 'track' ? mode : 'off';
  }

  async setVolume(percent) {
    this.volumePercent = Math.max(0, Math.min(100, Math.round(percent)));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.computeMasterGain(), this.ctx.currentTime, 0.03);
    }
  }

  stop() {
    this.isPlaying = false;
    this.stopTimers();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.filter = null;
    }
  }
}

/**
 * Builds the in-memory Demo Mode backend so every Eurydice view (Home, Playlists,
 * Liked Songs, Artist, Album, Search, Shuffle, Sort, Themes) works offline.
 */
export function createDemoBackend() {
  const nowSec = Math.floor(Date.now() / 1000);

  const covers = {
    daylist: makeCoverArt({ c1: '#5b21b6', c2: '#9333ea', c3: '#f43f5e', motif: 'lyre', label: 'daylist' }),
    discover: makeCoverArt({ c1: '#0f766e', c2: '#0d9488', c3: '#38bdf8', motif: 'rings', label: 'Discover' }),
    daily1: makeCoverArt({ c1: '#4338ca', c2: '#6d28d9', c3: '#c084fc', motif: 'bars', label: 'Daily Mix 1' }),
    daily2: makeCoverArt({ c1: '#9a3412', c2: '#d97706', c3: '#fbbf24', motif: 'waves', label: 'Daily Mix 2' }),
    focus: makeCoverArt({ c1: '#1e3a8a', c2: '#0369a1', c3: '#2dd4bf', motif: 'prism', label: 'Deep Focus' }),
    rain: makeCoverArt({ c1: '#312e81', c2: '#475569', c3: '#94a3b8', motif: 'waves', label: 'Rainy Chill' }),
    coding: makeCoverArt({ c1: '#3b0764', c2: '#6d28d9', c3: '#ec4899', motif: 'bars', label: 'Late Night' }),
    synthwave: makeCoverArt({ c1: '#701a75', c2: '#be185d', c3: '#fb923c', motif: 'prism', label: 'Synthwave' }),
    acoustic: makeCoverArt({ c1: '#78350f', c2: '#b45309', c3: '#fde68a', motif: 'rings', label: 'Golden Hour' }),
  };

  const artists = [
    {
      id: 'demo_art_lyra',
      name: 'Lyra & The Tides',
      image_url: makeCoverArt({ c1: '#4c1d95', c2: '#7c3aed', c3: '#f472b6', motif: 'lyre' }),
      followers: 482900,
      genres: ['ambient synth', 'dream pop', 'chillwave'],
    },
    {
      id: 'demo_art_koji',
      name: 'Kōji Sato',
      image_url: makeCoverArt({ c1: '#134e4a', c2: '#0f766e', c3: '#5eead4', motif: 'waves' }),
      followers: 319400,
      genres: ['lo-fi keys', 'tokyo ambient', 'instrumental'],
    },
    {
      id: 'demo_art_vespera',
      name: 'Vespera',
      image_url: makeCoverArt({ c1: '#831843', c2: '#db2777', c3: '#fb923c', motif: 'prism' }),
      followers: 612050,
      genres: ['nocturnal synthwave', 'electronic', 'downtempo'],
    },
    {
      id: 'demo_art_maren',
      name: 'Maren Vale',
      image_url: makeCoverArt({ c1: '#78350f', c2: '#d97706', c3: '#fcd34d', motif: 'rings' }),
      followers: 245800,
      genres: ['indie folk', 'warm acoustic', 'minimalist'],
    },
    {
      id: 'demo_art_sable',
      name: 'Sable Horizon',
      image_url: makeCoverArt({ c1: '#1e1b4b', c2: '#3730a3', c3: '#38bdf8', motif: 'bars' }),
      followers: 194300,
      genres: ['focus electronics', 'modular ambient'],
    },
  ];

  const artistMap = new Map(artists.map((a) => [a.id, a]));

  const albums = [
    {
      id: 'demo_alb_velvet',
      name: 'Velvet Constellations',
      artists: ['Lyra & The Tides'],
      artist_ids: ['demo_art_lyra'],
      release_date: '2026-04-18',
      album_type: 'album',
      total_tracks: 4,
      image_url: makeCoverArt({ c1: '#3b0764', c2: '#7e22ce', c3: '#f472b6', motif: 'rings' }),
    },
    {
      id: 'demo_alb_rain',
      name: 'Rain on Shinjuku Glass',
      artists: ['Kōji Sato'],
      artist_ids: ['demo_art_koji'],
      release_date: '2025-11-07',
      album_type: 'album',
      total_tracks: 4,
      image_url: makeCoverArt({ c1: '#115e59', c2: '#0284c7', c3: '#67e8f9', motif: 'waves' }),
    },
    {
      id: 'demo_alb_neon',
      name: 'Afterglow Telemetry',
      artists: ['Vespera'],
      artist_ids: ['demo_art_vespera'],
      release_date: '2026-08-22',
      album_type: 'album',
      total_tracks: 4,
      image_url: makeCoverArt({ c1: '#581c87', c2: '#be185d', c3: '#fb7185', motif: 'prism' }),
    },
    {
      id: 'demo_alb_amber',
      name: 'Lanterns by the Pier',
      artists: ['Maren Vale'],
      artist_ids: ['demo_art_maren'],
      release_date: '2025-06-14',
      album_type: 'ep',
      total_tracks: 4,
      image_url: makeCoverArt({ c1: '#7c2d12', c2: '#ea580c', c3: '#fde047', motif: 'rings' }),
    },
    {
      id: 'demo_alb_modular',
      name: 'Zero-Latency Dreams',
      artists: ['Sable Horizon'],
      artist_ids: ['demo_art_sable'],
      release_date: '2026-10-03',
      album_type: 'album',
      total_tracks: 4,
      image_url: makeCoverArt({ c1: '#0f172a', c2: '#312e81', c3: '#38bdf8', motif: 'bars' }),
    },
  ];

  const albumMap = new Map(albums.map((a) => [a.id, a]));

  const rawTracks = [
    // Velvet Constellations (Lyra & The Tides)
    {
      id: 'dt_01',
      name: 'Starlight Over Still Water (Synth Preview)',
      albumId: 'demo_alb_velvet',
      duration_ms: 204000,
      added_at: '2026-12-20T18:10:00Z',
      synth: {
        bpm: 76,
        style: 'pad',
        chords: [
          [57, 60, 64, 67],
          [53, 57, 60, 64],
          [55, 59, 62, 67],
          [52, 55, 59, 64],
        ],
      },
    },
    {
      id: 'dt_02',
      name: 'Violet Resonance',
      albumId: 'demo_alb_velvet',
      duration_ms: 191000,
      added_at: '2026-12-19T21:30:00Z',
      synth: {
        bpm: 88,
        style: 'chime',
        chords: [
          [60, 64, 67, 71],
          [57, 60, 64, 67],
          [53, 57, 60, 64],
          [55, 59, 62, 65],
        ],
      },
    },
    {
      id: 'dt_03',
      name: 'Orpheus in Blue',
      albumId: 'demo_alb_velvet',
      duration_ms: 223000,
      added_at: '2026-12-18T14:20:00Z',
      synth: {
        bpm: 72,
        style: 'rhodes',
        chords: [
          [50, 53, 57, 60],
          [55, 58, 62, 65],
          [53, 57, 60, 64],
          [57, 60, 64, 69],
        ],
      },
    },
    {
      id: 'dt_04',
      name: 'Soft Horizon',
      albumId: 'demo_alb_velvet',
      duration_ms: 178000,
      added_at: '2026-12-15T10:05:00Z',
      synth: {
        bpm: 82,
        style: 'pad',
        chords: [
          [55, 59, 62, 66],
          [52, 55, 59, 62],
          [57, 60, 64, 67],
          [50, 54, 57, 62],
        ],
      },
    },
    // Rain on Shinjuku Glass (Kōji Sato)
    {
      id: 'dt_05',
      name: '2:14 AM Espresso',
      albumId: 'demo_alb_rain',
      duration_ms: 168000,
      added_at: '2026-12-22T02:14:00Z',
      synth: {
        bpm: 80,
        style: 'lofi',
        chords: [
          [53, 57, 60, 64],
          [52, 55, 59, 62],
          [50, 53, 57, 60],
          [55, 59, 62, 65],
        ],
      },
    },
    {
      id: 'dt_06',
      name: 'Subway Window Drizzle',
      albumId: 'demo_alb_rain',
      duration_ms: 196000,
      added_at: '2026-12-21T23:45:00Z',
      synth: {
        bpm: 74,
        style: 'rhodes',
        chords: [
          [57, 60, 64, 69],
          [55, 59, 62, 67],
          [53, 57, 60, 65],
          [52, 55, 59, 64],
        ],
      },
    },
    {
      id: 'dt_07',
      name: 'Paper Lantern Static',
      albumId: 'demo_alb_rain',
      duration_ms: 184000,
      added_at: '2026-12-16T19:15:00Z',
      synth: {
        bpm: 86,
        style: 'lofi',
        chords: [
          [60, 64, 67, 71],
          [58, 62, 65, 69],
          [57, 60, 64, 67],
          [55, 59, 62, 67],
        ],
      },
    },
    {
      id: 'dt_08',
      name: 'Quiet Vending Machine',
      albumId: 'demo_alb_rain',
      duration_ms: 159000,
      added_at: '2026-12-12T11:00:00Z',
      synth: {
        bpm: 78,
        style: 'chime',
        chords: [
          [52, 55, 59, 64],
          [57, 60, 64, 67],
          [50, 53, 57, 62],
          [55, 59, 62, 66],
        ],
      },
    },
    // Afterglow Telemetry (Vespera)
    {
      id: 'dt_09',
      name: 'Midnight Compiler',
      albumId: 'demo_alb_neon',
      duration_ms: 212000,
      added_at: '2026-12-26T00:40:00Z',
      synth: {
        bpm: 102,
        style: 'arp',
        chords: [
          [57, 60, 64, 67],
          [53, 57, 60, 65],
          [60, 64, 67, 72],
          [55, 59, 62, 67],
        ],
      },
    },
    {
      id: 'dt_10',
      name: 'Chrome Highway',
      albumId: 'demo_alb_neon',
      duration_ms: 229000,
      added_at: '2026-12-25T20:10:00Z',
      synth: {
        bpm: 108,
        style: 'arp',
        chords: [
          [52, 55, 59, 64],
          [55, 59, 62, 67],
          [50, 54, 57, 62],
          [57, 60, 64, 69],
        ],
      },
    },
    {
      id: 'dt_11',
      name: 'Crimson Telemetry',
      albumId: 'demo_alb_neon',
      duration_ms: 198000,
      added_at: '2026-12-24T17:30:00Z',
      synth: {
        bpm: 96,
        style: 'rhodes',
        chords: [
          [50, 53, 57, 62],
          [58, 62, 65, 69],
          [55, 58, 62, 67],
          [57, 61, 64, 69],
        ],
      },
    },
    {
      id: 'dt_12',
      name: 'Phosphor Drift',
      albumId: 'demo_alb_neon',
      duration_ms: 215000,
      added_at: '2026-12-10T22:20:00Z',
      synth: {
        bpm: 94,
        style: 'pad',
        chords: [
          [55, 58, 62, 65],
          [51, 55, 58, 62],
          [53, 56, 60, 63],
          [50, 53, 57, 62],
        ],
      },
    },
    // Lanterns by the Pier (Maren Vale)
    {
      id: 'dt_13',
      name: 'Golden Hour Harbor',
      albumId: 'demo_alb_amber',
      duration_ms: 187000,
      added_at: '2026-12-23T16:40:00Z',
      synth: {
        bpm: 84,
        style: 'chime',
        chords: [
          [55, 59, 62, 67],
          [60, 64, 67, 71],
          [57, 60, 64, 69],
          [50, 54, 57, 62],
        ],
      },
    },
    {
      id: 'dt_14',
      name: 'Cedar & Salt Air',
      albumId: 'demo_alb_amber',
      duration_ms: 201000,
      added_at: '2026-12-17T15:00:00Z',
      synth: {
        bpm: 78,
        style: 'rhodes',
        chords: [
          [60, 64, 67, 72],
          [55, 59, 62, 67],
          [57, 60, 64, 69],
          [53, 57, 60, 65],
        ],
      },
    },
    {
      id: 'dt_15',
      name: 'Amber Sunbeam',
      albumId: 'demo_alb_amber',
      duration_ms: 174000,
      added_at: '2026-12-14T13:10:00Z',
      synth: {
        bpm: 88,
        style: 'chime',
        chords: [
          [53, 57, 60, 64],
          [55, 59, 62, 67],
          [60, 64, 67, 71],
          [57, 60, 64, 67],
        ],
      },
    },
    {
      id: 'dt_16',
      name: 'Evening Porch',
      albumId: 'demo_alb_amber',
      duration_ms: 193000,
      added_at: '2026-12-08T18:50:00Z',
      synth: {
        bpm: 70,
        style: 'pad',
        chords: [
          [50, 54, 57, 62],
          [55, 59, 62, 66],
          [57, 61, 64, 69],
          [50, 54, 57, 61],
        ],
      },
    },
    // Zero-Latency Dreams (Sable Horizon)
    {
      id: 'dt_17',
      name: 'Working Set 38 MB',
      albumId: 'demo_alb_modular',
      duration_ms: 205000,
      added_at: '2026-12-28T09:15:00Z',
      synth: {
        bpm: 98,
        style: 'arp',
        chords: [
          [57, 60, 64, 67],
          [55, 59, 62, 67],
          [53, 57, 60, 64],
          [52, 55, 59, 64],
        ],
      },
    },
    {
      id: 'dt_18',
      name: 'Fisher-Yates Cascade',
      albumId: 'demo_alb_modular',
      duration_ms: 189000,
      added_at: '2026-12-27T14:25:00Z',
      synth: {
        bpm: 104,
        style: 'arp',
        chords: [
          [60, 64, 67, 71],
          [55, 59, 62, 66],
          [57, 60, 64, 69],
          [53, 57, 60, 64],
        ],
      },
    },
    {
      id: 'dt_19',
      name: 'Thread Pool Lullaby',
      albumId: 'demo_alb_modular',
      duration_ms: 234000,
      added_at: '2026-12-25T03:00:00Z',
      synth: {
        bpm: 74,
        style: 'pad',
        chords: [
          [52, 55, 59, 62],
          [53, 57, 60, 64],
          [57, 60, 64, 67],
          [55, 59, 62, 66],
        ],
      },
    },
    {
      id: 'dt_20',
      name: 'Loopback Echoes',
      albumId: 'demo_alb_modular',
      duration_ms: 176000,
      added_at: '2026-12-19T12:40:00Z',
      synth: {
        bpm: 90,
        style: 'lofi',
        chords: [
          [55, 59, 62, 67],
          [53, 57, 60, 64],
          [52, 55, 59, 64],
          [57, 60, 64, 69],
        ],
      },
    },
  ];

  const tracks = rawTracks.map((t) => {
    const alb = albumMap.get(t.albumId);
    return {
      id: t.id,
      uri: `spotify:track:${t.id}`,
      name: t.name,
      artists: alb.artists,
      artist_ids: alb.artist_ids,
      album_name: alb.name,
      album_id: alb.id,
      album_art_url: alb.image_url,
      album_thumb_url: alb.image_url,
      duration_ms: t.duration_ms,
      added_at: t.added_at,
      release_date: alb.release_date,
      explicit: false,
      is_local: false,
      _synth: t.synth,
    };
  });

  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const trackByUri = new Map(tracks.map((t) => [t.uri, t]));
  const pick = (...ids) => ids.map((id) => trackById.get(id)).filter(Boolean);

  const playlistTracksMap = new Map([
    ['demo_pl_daylist', pick('dt_01', 'dt_05', 'dt_09', 'dt_17', 'dt_06', 'dt_13', 'dt_18', 'dt_02')],
    ['demo_pl_discover', pick('dt_17', 'dt_02', 'dt_10', 'dt_14', 'dt_07', 'dt_19', 'dt_03', 'dt_15')],
    ['demo_pl_daily1', pick('dt_09', 'dt_10', 'dt_17', 'dt_18', 'dt_11', 'dt_12', 'dt_20', 'dt_01')],
    ['demo_pl_daily2', pick('dt_05', 'dt_06', 'dt_13', 'dt_14', 'dt_07', 'dt_08', 'dt_15', 'dt_16')],
    ['demo_pl_focus', pick('dt_19', 'dt_01', 'dt_04', 'dt_12', 'dt_16', 'dt_20', 'dt_06')],
    ['demo_pl_rain', pick('dt_05', 'dt_06', 'dt_07', 'dt_08', 'dt_03', 'dt_16')],
    ['demo_pl_coding', pick('dt_17', 'dt_09', 'dt_18', 'dt_05', 'dt_20', 'dt_10', 'dt_02', 'dt_11', 'dt_01', 'dt_19')],
    ['demo_pl_synth', pick('dt_09', 'dt_10', 'dt_11', 'dt_12', 'dt_17', 'dt_18', 'dt_02', 'dt_01')],
    ['demo_pl_acoustic', pick('dt_13', 'dt_14', 'dt_15', 'dt_16', 'dt_03', 'dt_04', 'dt_08')],
  ]);

  const playlists = [
    {
      id: 'demo_pl_daylist',
      name: 'Daylist',
      display_name: 'cozy midnight synth & dreamy focus',
      owner_name: 'Eurydice Demo',
      track_count: playlistTracksMap.get('demo_pl_daylist').length,
      image_url: covers.daylist,
      is_mirrored_mix: true,
      source_uri: DAYLIST_SOURCE_URI,
      last_synced_at: nowSec - 900,
    },
    {
      id: 'demo_pl_discover',
      name: 'Discover Weekly',
      display_name: null,
      owner_name: 'Eurydice Demo',
      track_count: playlistTracksMap.get('demo_pl_discover').length,
      image_url: covers.discover,
      is_mirrored_mix: true,
      source_uri: 'spotify:playlist:demo_discover',
      last_synced_at: nowSec - 3600,
    },
    {
      id: 'demo_pl_daily1',
      name: 'Daily Mix 1',
      display_name: null,
      owner_name: 'Eurydice Demo',
      track_count: playlistTracksMap.get('demo_pl_daily1').length,
      image_url: covers.daily1,
      is_mirrored_mix: true,
      source_uri: 'spotify:playlist:demo_daily1',
      last_synced_at: nowSec - 5400,
    },
    {
      id: 'demo_pl_daily2',
      name: 'Daily Mix 2',
      display_name: null,
      owner_name: 'Eurydice Demo',
      track_count: playlistTracksMap.get('demo_pl_daily2').length,
      image_url: covers.daily2,
      is_mirrored_mix: true,
      source_uri: 'spotify:playlist:demo_daily2',
      last_synced_at: nowSec - 5400,
    },
    {
      id: 'demo_pl_focus',
      name: 'Deep Focus Ambient',
      display_name: null,
      owner_name: 'Eurydice Demo',
      track_count: playlistTracksMap.get('demo_pl_focus').length,
      image_url: covers.focus,
      is_mirrored_mix: true,
      source_uri: 'spotify:playlist:demo_focus',
      last_synced_at: nowSec - 7200,
    },
    {
      id: 'demo_pl_rain',
      name: 'Rainy Window Chill',
      display_name: null,
      owner_name: 'Eurydice Demo',
      track_count: playlistTracksMap.get('demo_pl_rain').length,
      image_url: covers.rain,
      is_mirrored_mix: true,
      source_uri: 'spotify:playlist:demo_rain',
      last_synced_at: nowSec - 7200,
    },
    {
      id: 'demo_pl_coding',
      name: 'Late Night Coding',
      display_name: null,
      owner_name: 'Guest Listener',
      track_count: playlistTracksMap.get('demo_pl_coding').length,
      image_url: covers.coding,
      is_mirrored_mix: false,
      source_uri: null,
      last_synced_at: null,
    },
    {
      id: 'demo_pl_synth',
      name: 'Nocturnal Synthwave',
      display_name: null,
      owner_name: 'Guest Listener',
      track_count: playlistTracksMap.get('demo_pl_synth').length,
      image_url: covers.synthwave,
      is_mirrored_mix: false,
      source_uri: null,
      last_synced_at: null,
    },
    {
      id: 'demo_pl_acoustic',
      name: 'Golden Hour Acoustics',
      display_name: null,
      owner_name: 'Guest Listener',
      track_count: playlistTracksMap.get('demo_pl_acoustic').length,
      image_url: covers.acoustic,
      is_mirrored_mix: false,
      source_uri: null,
      last_synced_at: null,
    },
  ];

  let likedIds = ['dt_01', 'dt_05', 'dt_09', 'dt_13', 'dt_17', 'dt_02', 'dt_06', 'dt_10', 'dt_18', 'dt_14'];

  const demoUser = {
    id: 'eurydice_demo_guest',
    display_name: 'Guest Listener',
    product: 'Demo Synth Mode',
    avatar_url: null,
  };

  function getTrackByUri(uri) {
    return trackByUri.get(uri) || null;
  }

  async function handleInvoke(cmd, args = {}) {
    switch (cmd) {
      case 'get_playlists':
        return playlists.map((p) => ({ ...p }));

      case 'get_playlist_tracks': {
        const list = playlistTracksMap.get(args.playlistId) || [];
        return list.map((t) => ({ ...t }));
      }

      case 'get_liked_uris':
        return likedIds.map((id) => `spotify:track:${id}`);

      case 'get_liked_songs':
        return likedIds.map((id) => ({ ...trackById.get(id) })).filter(Boolean);

      case 'push_liked_changes': {
        const addUris = Array.isArray(args.addUris) ? args.addUris : [];
        const removeSet = new Set(Array.isArray(args.removeUris) ? args.removeUris : []);
        likedIds = likedIds.filter((id) => !removeSet.has(`spotify:track:${id}`));
        for (const uri of addUris) {
          const id = uri.replace('spotify:track:', '');
          if (trackById.has(id) && !likedIds.includes(id)) {
            likedIds.unshift(id);
          }
        }
        return likedIds.map((id) => ({ ...trackById.get(id) })).filter(Boolean);
      }

      case 'get_artist_detail': {
        const artist = artistMap.get(args.artistId) || artists[0];
        const artistAlbums = albums
          .filter((a) => a.artist_ids.includes(artist.id))
          .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || ''));
        const artistTracks = tracks.filter((t) => t.artist_ids.includes(artist.id));
        const likedSet = new Set(likedIds);
        const likedArtistTracks = artistTracks.filter((t) => likedSet.has(t.id));
        return {
          artist: { ...artist },
          top_tracks: artistTracks.slice(0, 10).map((t) => ({ ...t })),
          liked_tracks: likedArtistTracks.map((t) => ({ ...t })),
          albums: artistAlbums.map((a) => ({ ...a })),
        };
      }

      case 'get_album_detail': {
        const album = albumMap.get(args.albumId) || albums[0];
        const albumTracks = tracks.filter((t) => t.album_id === album.id);
        return { album: { ...album }, tracks: albumTracks.map((t) => ({ ...t })) };
      }

      case 'search_spotify': {
        const q = (args.query || '').trim().toLowerCase();
        const offset = Number(args.offset || 0);
        const matchTracks = tracks.filter(
          (t) =>
            !q ||
            t.name.toLowerCase().includes(q) ||
            t.album_name.toLowerCase().includes(q) ||
            t.artists.some((a) => a.toLowerCase().includes(q))
        );
        const matchArtists = artists.filter(
          (a) =>
            !q ||
            a.name.toLowerCase().includes(q) ||
            a.genres.some((g) => g.toLowerCase().includes(q))
        );
        const matchAlbums = albums.filter(
          (a) =>
            !q ||
            a.name.toLowerCase().includes(q) ||
            a.artists.some((ar) => ar.toLowerCase().includes(q))
        );
        const page = matchTracks.slice(offset, offset + 10);
        const albumPage = matchAlbums.slice(offset, offset + 10);
        const artistPage = matchArtists.slice(offset, offset + 10);
        return {
          tracks: page.map((t) => ({ ...t })),
          artists: artistPage.map((a) => ({ ...a })),
          albums: albumPage.map((a) => ({ ...a })),
          offset,
          limit: 10,
          has_more:
            offset + 10 < matchTracks.length ||
            offset + 10 < matchAlbums.length ||
            offset + 10 < matchArtists.length,
        };
      }

      case 'get_lyrics': {
        const title = args.trackName || 'Synth Demo';
        const artist = args.artistName || 'Eurydice Synth';
        const synced = [
          `[00:00.50] ✦ ${title}`,
          `[00:04.20] Warm analog pads drifting through the quiet room`,
          `[00:09.00] Click any lyric line to jump straight to that beat`,
          `[00:14.40] Synthesized live right inside your browser`,
          `[00:20.00] Soft bassline pulsing under midnight chords`,
          `[00:26.20] Sign in with Spotify to sync real tracks via LRCLIB`,
          `[00:32.50] Floating light across the waveform`,
          `[00:39.00] Letting the arpeggio carry the melody home`,
          `[00:46.00] ♪  Instrumental outro  ♪`,
        ].join('\n');
        return {
          found: true,
          instrumental: false,
          synced_lyrics: synced,
          plain_lyrics: null,
          matched_track: title,
          matched_artist: artist,
          source: 'demo',
        };
      }

      case 'add_to_queue':
        return null;

      case 'create_playlist': {
        const name = String(args.name || '').trim() || 'New Demo Playlist';
        const id = `dp_user_${Date.now()}`;
        const created = {
          id,
          name,
          description: String(args.description || '').trim(),
          owner_name: demoUser.display_name,
          owner_id: demoUser.id,
          track_count: 0,
          image_url: null,
          thumb_url: null,
          uri: `spotify:playlist:${id}`,
          snapshot_id: 'demo-1',
          is_mirrored_mix: false,
          source_uri: null,
          last_synced_at: null,
        };
        playlists.push(created);
        playlistTracksMap.set(id, []);
        return { ...created };
      }

      case 'rename_playlist': {
        const pl = playlists.find((p) => p.id === args.playlistId);
        if (pl && args.name) {
          pl.name = String(args.name).trim();
          if (args.description !== undefined && args.description !== null) {
            pl.description = String(args.description).trim();
          }
        }
        return null;
      }

      case 'delete_playlist': {
        const idx = playlists.findIndex((p) => p.id === args.playlistId);
        if (idx >= 0) playlists.splice(idx, 1);
        playlistTracksMap.delete(args.playlistId);
        return null;
      }

      case 'add_tracks_to_playlist': {
        const pl = playlists.find((p) => p.id === args.playlistId);
        if (pl && Array.isArray(args.uris)) {
          const list = playlistTracksMap.get(pl.id) || [];
          const existing = new Set(list.map((t) => t.uri));
          for (const uri of args.uris) {
            const track = trackByUri.get(String(uri));
            if (track && !existing.has(track.uri)) {
              list.push({ ...track });
              existing.add(track.uri);
            }
          }
          playlistTracksMap.set(pl.id, list);
          pl.track_count = list.length;
          if (!pl.image_url && list[0]?.album_art_url) {
            pl.image_url = list[0].album_art_url;
            pl.thumb_url = list[0].album_thumb_url || list[0].album_art_url;
          }
        }
        return null;
      }

      case 'remove_tracks_from_playlist': {
        const pl = playlists.find((p) => p.id === args.playlistId);
        if (pl && Array.isArray(args.uris)) {
          const rm = new Set(args.uris.map((u) => String(u)));
          const next = (playlistTracksMap.get(pl.id) || []).filter((t) => !rm.has(t.uri));
          playlistTracksMap.set(pl.id, next);
          pl.track_count = next.length;
        }
        return null;
      }

      case 'get_remote_playback_state':
      case 'save_volume':
      case 'clear_cache':
        return null;

      default:
        return null;
    }
  }

  return {
    demoUser,
    getTrackByUri,
    handleInvoke,
  };
}
