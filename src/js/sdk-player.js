/**
 * Official Spotify Web Playback SDK wrapper for Windows Tauri (WebView2 + Widevine DRM).
 * - Uses your personal Spotify Developer App OAuth PKCE token (auto-refreshed via Rust backend)
 * - Registers Featherplay as a full Spotify Connect device (256 kbps AAC)
 * - Local Play/Pause/Next/Prev/Seek/Volume require ZERO Spotify Web API calls
 */

const SDK_SCRIPT_URL = 'https://sdk.scdn.co/spotify-player.js';

let sdkLoadPromise = null;

function loadSpotifySdk() {
  if (window.Spotify?.Player) {
    return Promise.resolve(window.Spotify);
  }
  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      sdkLoadPromise = null;
      reject(new Error('Timed out loading Spotify Web Playback SDK (check internet connection).'));
    }, 15000);

    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timer);
      resolve(window.Spotify);
    };

    const existing = document.querySelector(`script[src="${SDK_SCRIPT_URL}"]`);
    if (!existing) {
      const script = document.createElement('script');
      script.src = SDK_SCRIPT_URL;
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timer);
        sdkLoadPromise = null;
        reject(new Error('Failed to load Spotify Web Playback SDK script.'));
      };
      document.head.appendChild(script);
    }
  });

  return sdkLoadPromise;
}

export class SpotifySdkPlayer {
  constructor({ getAccessToken, onStateChange, onError, onBecameInactive }) {
    this.getAccessToken = getAccessToken;
    this.onStateChange = onStateChange;
    this.onError = onError;
    this.onBecameInactive = onBecameInactive;
    this.player = null;
    this.deviceId = null;
    this.deviceName = 'Featherplay';
    this.connected = false;
    this.isActiveDevice = false;
    this.connectingPromise = null;
  }

  async connect(deviceName = 'Featherplay', volumePercent = 80) {
    if (this.connected && this.deviceId && this.player) {
      return this.deviceId;
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.deviceName = deviceName;
    this.disconnect();

    this.onStateChange({
      connected: false,
      device_name: deviceName,
      status_message: 'Connecting Web Playback SDK...',
    });

    this.connectingPromise = (async () => {
      try {
        const Spotify = await loadSpotifySdk();
        const initialVolume = Math.max(0, Math.min(1, (volumePercent ?? 80) / 100));

        const player = new Spotify.Player({
          name: deviceName,
          volume: initialVolume,
          getOAuthToken: async (cb) => {
            try {
              const token = await this.getAccessToken();
              cb(token);
            } catch (err) {
              this.onError?.(`Token refresh error: ${err}`);
            }
          },
        });

        this.player = player;

        const readyPromise = new Promise((resolve, reject) => {
          const timeout = window.setTimeout(() => {
            reject(new Error('Timed out waiting for Spotify Connect device ready event.'));
          }, 15000);

          player.addListener('ready', ({ device_id }) => {
            window.clearTimeout(timeout);
            this.deviceId = device_id;
            this.connected = true;
            this.onStateChange({
              connected: true,
              device_id,
              device_name: deviceName,
              status_message: `${deviceName} • 256 kbps AAC`,
            });
            resolve(device_id);
          });

          player.addListener('not_ready', () => {
            this.connected = false;
            this.onStateChange({
              connected: false,
              status_message: 'Offline (click to reconnect)',
            });
          });

          player.addListener('initialization_error', ({ message }) => {
            window.clearTimeout(timeout);
            const msg = `Web Playback SDK init error (Widevine/EME): ${message}`;
            this.onError?.(msg);
            reject(new Error(msg));
          });

          player.addListener('authentication_error', ({ message }) => {
            window.clearTimeout(timeout);
            const msg = `Spotify SDK auth error: ${message}`;
            this.onError?.(msg);
            reject(new Error(msg));
          });

          player.addListener('account_error', ({ message }) => {
            window.clearTimeout(timeout);
            const msg = `Spotify Premium required: ${message}`;
            this.onError?.(msg);
            reject(new Error(msg));
          });

          player.addListener('playback_error', ({ message }) => {
            // Suppress harmless SDK error when playback is active on another Spotify Connect device (e.g. phone)
            if (typeof message === 'string' && message.toLowerCase().includes('no list was loaded')) {
              this.isActiveDevice = false;
              this.onBecameInactive?.();
              return;
            }
            this.onError?.(`Playback error: ${message}`);
          });

          player.addListener('player_state_changed', (sdkState) => {
            if (!sdkState) {
              this.isActiveDevice = false;
              this.onStateChange({
                is_active_local: false,
                is_playing: false,
              });
              this.onBecameInactive?.();
              return;
            }
            this.isActiveDevice = true;
            const cur = sdkState.track_window?.current_track;
            this.onStateChange({
              connected: true,
              is_active_local: true,
              remote_device_id: null,
              remote_device_name: null,
              is_playing: !sdkState.paused,
              position_ms: sdkState.position ?? 0,
              duration_ms: sdkState.duration ?? cur?.duration_ms ?? 0,
              current_track_uri: cur?.uri ?? null,
              current_track_meta: cur
                ? {
                    uri: cur.uri,
                    name: cur.name,
                    artists: (cur.artists || []).map((a) => a.name),
                    artist_ids: (cur.artists || [])
                      .map((a) => a.uri?.split(':').pop())
                      .filter(Boolean),
                    album_name: cur.album?.name || '',
                    album_id: cur.album?.uri?.split(':').pop() || null,
                    album_art_url: cur.album?.images?.[0]?.url || null,
                    duration_ms: sdkState.duration ?? cur.duration_ms ?? 0,
                  }
                : null,
              status_message: `${this.deviceName} • 256 kbps AAC`,
            });
          });
        });

        const ok = await player.connect();
        if (!ok) {
          throw new Error('Spotify Web Playback SDK failed to connect.');
        }

        return await readyPromise;
      } catch (err) {
        this.connected = false;
        this.onStateChange({
          connected: false,
          status_message: 'Disconnected (click to retry)',
        });
        throw err;
      } finally {
        this.connectingPromise = null;
      }
    })();

    return this.connectingPromise;
  }

  async activateElement() {
    if (this.player && typeof this.player.activateElement === 'function') {
      try {
        await this.player.activateElement();
      } catch {
        // Safe to ignore if already activated
      }
    }
  }

  async togglePlay() {
    if (!this.player) throw new Error('Audio player is not connected yet.');
    await this.activateElement();
    await this.player.togglePlay();
  }

  async nextTrack() {
    if (!this.player) throw new Error('Audio player is not connected yet.');
    await this.player.nextTrack();
  }

  async previousTrack() {
    if (!this.player) throw new Error('Audio player is not connected yet.');
    await this.player.previousTrack();
  }

  async seek(positionMs) {
    if (!this.player) throw new Error('Audio player is not connected yet.');
    await this.player.seek(Math.max(0, Math.floor(positionMs)));
  }

  async setVolume(percent) {
    if (!this.player) return;
    const clamped = Math.max(0, Math.min(100, percent)) / 100;
    await this.player.setVolume(clamped);
  }

  disconnect() {
    if (this.player) {
      try {
        this.player.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this.player = null;
    }
    this.deviceId = null;
    this.connected = false;
    this.isActiveDevice = false;
  }
}
