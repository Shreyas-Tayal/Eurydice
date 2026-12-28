// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Allow Spotify Web Playback SDK remote Connect playback without user-gesture blocks,
    // and trim unused Chromium subsystems (video decode, extensions, background net) for lower RAM.
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--autoplay-policy=no-user-gesture-required --disable-gpu --disable-accelerated-video-decode --disable-extensions --disable-background-networking --disable-spell-checking --disable-speech-api --disable-features=BackForwardCache,Translate,MediaRouter,OptimizationHints --js-flags=--max-old-space-size=64",
        );
    }

    featherplay_lib::run();
}
