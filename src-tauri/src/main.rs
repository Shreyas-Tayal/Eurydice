// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // When relaunched via Settings -> Restart Now, wait until the previous Eurydice PID
    // finishes exiting so the old WebView2 Manager tears down before we spawn a fresh tree.
    eurydice_lib::wait_for_previous_instance_exit();

    // Allow Spotify Web Playback SDK remote Connect playback without user-gesture blocks,
    // and trim unused Chromium subsystems for lower RAM. GPU acceleration is user-toggleable
    // in Settings (stored in %LOCALAPPDATA%\Eurydice\settings.json, default on for smooth UI;
    // toggle off for ~52 MB software mode).
    // Always re-apply from settings unless an explicit EURYDICE_WEBVIEW2_ARGS override is set
    // (so app.restart() picks up the newly toggled GPU flag instead of inheriting the old env).
    if let Ok(custom) = std::env::var("EURYDICE_WEBVIEW2_ARGS") {
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", custom);
    } else {
        let gpu_enabled = eurydice_lib::read_gpu_enabled_early();
        let args = if gpu_enabled {
            "--autoplay-policy=no-user-gesture-required --disable-accelerated-video-decode --disable-gpu-shader-disk-cache --disable-extensions --disable-background-networking --disable-sync --no-pings --disable-spell-checking --disable-speech-api --disable-features=BackForwardCache,Translate,MediaRouter,OptimizationHints,SpareRendererForSitePerProcess --js-flags=--max-old-space-size=64"
        } else {
            "--autoplay-policy=no-user-gesture-required --disable-gpu --disable-accelerated-video-decode --disable-extensions --disable-background-networking --disable-sync --no-pings --disable-spell-checking --disable-speech-api --disable-features=BackForwardCache,Translate,MediaRouter,OptimizationHints,SpareRendererForSitePerProcess --js-flags=--max-old-space-size=64"
        };
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", args);
    }

    eurydice_lib::run();
}
