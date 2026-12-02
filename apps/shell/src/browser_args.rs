//! WebView2 browser arguments shared by every WeaveForge window.
//!
//! All WebView2 windows in this process share one user data folder. WebView2
//! refuses to create an environment when two windows pass different browser
//! arguments, so every window builder must go through `with_browser_args`.

#![cfg_attr(not(windows), allow(dead_code))]

use tauri::{Manager, Runtime, WebviewWindowBuilder};

/// Tauri/wry default for WebView2 (wry-0.57.1/src/webview2/mod.rs:311).
/// wry replaces this default when `additional_browser_args` is set, so it is repeated here.
const WINDOWS_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// Optional developer override, appended after the default. Debug builds only:
/// in a release build anyone who can set the env var could inject switches such
/// as `--remote-debugging-port` into the user's windows.
#[cfg(debug_assertions)]
const EXTRA_ARGS_ENV: &str = "WF_WEBVIEW_EXTRA_ARGS";

/// The browser arguments for every WebView2 window.
#[must_use]
pub fn webview_browser_args() -> String {
    #[cfg(debug_assertions)]
    let extra = std::env::var(EXTRA_ARGS_ENV).ok();
    #[cfg(not(debug_assertions))]
    let extra: Option<String> = None;
    webview_browser_args_with(extra.as_deref())
}

/// Pure form of `webview_browser_args`: `extra` is the raw env value.
/// Empty or whitespace-only extras are ignored.
pub(crate) fn webview_browser_args_with(extra: Option<&str>) -> String {
    match extra.map(str::trim).filter(|s| !s.is_empty()) {
        Some(extra) => format!("{WINDOWS_DEFAULT_ARGS} {extra}"),
        None => WINDOWS_DEFAULT_ARGS.to_string(),
    }
}

/// Applies the shared browser arguments to a window builder (Windows only).
pub(crate) fn with_browser_args<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    #[cfg(windows)]
    let builder = builder.additional_browser_args(&webview_browser_args());
    builder
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_only_when_no_extra() {
        assert_eq!(
            webview_browser_args_with(None),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"
        );
    }

    #[test]
    fn extra_is_appended_after_default() {
        assert_eq!(
            webview_browser_args_with(Some("--remote-debugging-port=9222")),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=9222"
        );
    }

    #[test]
    fn empty_and_whitespace_extra_are_ignored() {
        assert_eq!(webview_browser_args_with(Some("")), WINDOWS_DEFAULT_ARGS);
        assert_eq!(webview_browser_args_with(Some("   ")), WINDOWS_DEFAULT_ARGS);
    }
}
