//! Idle memory: while the main window is minimized, WebView2 is asked to keep less in memory
//! (`MemoryUsageTargetLevel` Low, WebView2 runtime 1.0.1774+). On restore it goes back to
//! Normal. Low lets the renderer and GPU process drop caches and trim their working sets; the
//! page keeps running (sync, timers), unlike `TrySuspend`. Other platforms: no-op.
//! The same happens once the window has been in the background (unfocused) for
//! [`AWAY_AFTER`]; focus brings it straight back.
//! The page also reports input (`set_input_idle`): with the window focused and no input for
//! [`INPUT_IDLE_AFTER`] the page calls it with `true` (Low); the first input calls it with `false`.

use std::time::Duration;

use crate::util::lock_or_recover;

/// How long the window sits unfocused before WebView2 is asked to keep less.
pub const AWAY_AFTER: Duration = Duration::from_secs(45);

/// How long a focused window may go without input before the page reports it idle (web timer).
pub const INPUT_IDLE_AFTER: Duration = Duration::from_secs(30);

/// What decides the memory target. Every method returns the level to send now
/// (`true` = Low), or `None` when it has not changed.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default)]
struct Idle {
    minimized: bool,
    away: bool,
    /// The page reports no input while focused (see `INPUT_IDLE_AFTER`).
    input_idle: bool,
    /// Bumped on every focus change, so a countdown started by an older blur is void.
    ticket: u64,
    sent_low: bool,
    /// Handle for the active away countdown task, aborted on focus change so old timers stop immediately.
    #[cfg(windows)]
    countdown: Option<tauri::async_runtime::JoinHandle<()>>,
}

/// The one main window's state, shared by the window watcher and `set_input_idle`.
#[cfg_attr(not(windows), allow(dead_code))]
static IDLE: std::sync::Mutex<Idle> = std::sync::Mutex::new(Idle {
    minimized: false,
    away: false,
    input_idle: false,
    ticket: 0,
    sent_low: false,
    #[cfg(windows)]
    countdown: None,
});

#[cfg_attr(not(windows), allow(dead_code))]
impl Idle {
    fn change(&mut self) -> Option<bool> {
        let low = self.minimized || self.away || self.input_idle;
        (low != self.sent_low).then(|| {
            self.sent_low = low;
            low
        })
    }

    /// The page's input report: `true` when idle for [`INPUT_IDLE_AFTER`], `false` on input.
    fn input(&mut self, idle: bool) -> Option<bool> {
        self.input_idle = idle;
        self.change()
    }

    fn resized(&mut self, minimized: bool) -> Option<bool> {
        self.minimized = minimized;
        self.change()
    }

    /// A focus change. Returns the ticket for the away countdown a blur starts.
    fn focused(&mut self, focused: bool) -> (u64, Option<bool>) {
        self.ticket += 1;
        #[cfg(windows)]
        if let Some(handle) = self.countdown.take() {
            handle.abort();
        }
        if focused {
            self.away = false;
        }
        (self.ticket, self.change())
    }

    /// The countdown for `ticket` ran out; it counts only if focus has not changed since.
    fn away_elapsed(&mut self, ticket: u64) -> Option<bool> {
        if ticket != self.ticket {
            return None;
        }
        #[cfg(windows)]
        {
            self.countdown = None;
        }
        self.away = true;
        self.change()
    }
}

/// Watches the main window and switches the WebView2 memory target as it is minimized, restored,
/// or left in the background. Each switch is sent once per change.
#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
    let watched = window.clone();
    window.on_window_event(move |event| {
        let change = match event {
            // Minimize and restore arrive as resizes on Windows (to and from 0x0).
            tauri::WindowEvent::Resized(_) => {
                let minimized = watched.is_minimized().unwrap_or(false);
                lock_or_recover(&IDLE).resized(minimized)
            }
            tauri::WindowEvent::Focused(focused) => {
                let mut idle = lock_or_recover(&IDLE);
                let (ticket, change) = idle.focused(*focused);
                if !*focused {
                    let window = watched.clone();
                    idle.countdown = Some(tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(AWAY_AFTER).await;
                        if let Some(low) = lock_or_recover(&IDLE).away_elapsed(ticket) {
                            set_target(&window, low);
                        }
                    }));
                }
                change
            }
            _ => None,
        };
        if let Some(low) = change {
            set_target(&watched, low);
        }
    });
}

/// The page reports input: `idle` is `true` after [`INPUT_IDLE_AFTER`] without input while the
/// window is focused, and `false` on the first input after that. Sets the memory target at once.
#[tauri::command]
#[specta::specta]
#[allow(
    clippy::needless_pass_by_value,
    reason = "Tauri hands commands the window by value"
)]
pub fn set_input_idle(window: tauri::WebviewWindow<tauri::Wry>, idle: bool) {
    // The state is the main window's; another window's page must not move it.
    if window.label() != crate::MAIN_WINDOW {
        return;
    }
    let change = lock_or_recover(&IDLE).input(idle);
    if let Some(low) = change {
        set_target(&window, low);
    }
}

/// No memory target outside WebView2.
#[cfg(not(windows))]
pub fn watch(_window: &tauri::WebviewWindow) {}

/// Put a lightweight auxiliary window (such as the static plan widget) into low-memory mode.
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) fn set_low_memory(window: &tauri::WebviewWindow) {
    set_target(window, true);
}

#[cfg(not(windows))]
fn set_target(_window: &tauri::WebviewWindow, _low: bool) {}

#[cfg(windows)]
fn set_target(window: &tauri::WebviewWindow, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        ICoreWebView2_19,
    };
    use windows::core::Interface as _;
    let level = if low {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    // An older runtime without ICoreWebView2_19 just keeps its normal level.
    let _ = window.with_webview(move |webview| {
        #[allow(unsafe_code)]
        // SAFETY: COM calls on the live controller Tauri hands to this closure on the UI
        // thread; the interfaces are reference-counted and dropped here.
        unsafe {
            if let Ok(core) = webview.controller().CoreWebView2()
                && let Ok(core19) = core.cast::<ICoreWebView2_19>()
            {
                let _ = core19.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimizing_goes_low_at_once_and_restore_goes_back() {
        let mut idle = Idle::default();
        assert_eq!(idle.resized(true), Some(true));
        assert_eq!(idle.resized(true), None);
        assert_eq!(idle.resized(false), Some(false));
    }

    #[test]
    fn a_blur_goes_low_only_when_its_countdown_ends() {
        let mut idle = Idle::default();
        let (t, c) = idle.focused(false);
        assert_eq!(c, None);
        assert_eq!(idle.away_elapsed(t), Some(true));
    }

    #[test]
    fn focus_back_returns_to_normal_and_voids_the_countdown() {
        let mut idle = Idle::default();
        let (t, _) = idle.focused(false);
        assert_eq!(idle.away_elapsed(t), Some(true));
        let (_, c) = idle.focused(true);
        assert_eq!(c, Some(false));
        assert_eq!(idle.away_elapsed(t), None);
    }

    #[test]
    fn an_old_countdown_after_refocus_and_reblur_does_nothing() {
        let mut idle = Idle::default();
        let (t1, _) = idle.focused(false);
        let _ = idle.focused(true);
        let (t2, _) = idle.focused(false);
        assert_eq!(idle.away_elapsed(t1), None);
        assert_eq!(idle.away_elapsed(t2), Some(true));
    }

    #[test]
    fn restore_while_away_stays_low() {
        let mut idle = Idle::default();
        let (t, _) = idle.focused(false);
        assert_eq!(idle.away_elapsed(t), Some(true));
        assert_eq!(idle.resized(true), None);
        assert_eq!(idle.resized(false), None);
    }

    #[test]
    fn refocus_while_minimized_stays_low() {
        let mut idle = Idle::default();
        assert_eq!(idle.resized(true), Some(true));
        let (_, c) = idle.focused(true);
        assert_eq!(c, None);
    }

    #[test]
    fn the_countdown_is_forty_five_seconds() {
        assert_eq!(AWAY_AFTER, Duration::from_secs(45));
    }

    #[test]
    fn the_input_countdown_is_thirty_seconds() {
        assert_eq!(INPUT_IDLE_AFTER, Duration::from_secs(30));
    }

    #[test]
    fn input_idle_goes_low_and_input_goes_normal_at_once() {
        let mut idle = Idle::default();
        assert_eq!(idle.input(true), Some(true));
        assert_eq!(idle.input(true), None);
        assert_eq!(idle.input(false), Some(false));
        assert_eq!(idle.input(false), None);
    }

    #[test]
    fn input_idle_while_minimized_stays_low() {
        let mut idle = Idle::default();
        assert_eq!(idle.resized(true), Some(true));
        assert_eq!(idle.input(true), None);
        assert_eq!(idle.input(false), None);
        assert_eq!(idle.resized(false), Some(false));
    }

    #[test]
    fn input_idle_while_away_stays_low_until_input() {
        let mut idle = Idle::default();
        let (t, _) = idle.focused(false);
        assert_eq!(idle.away_elapsed(t), Some(true));
        assert_eq!(idle.input(true), None);
        let (_, c) = idle.focused(true);
        assert_eq!(c, None);
        assert_eq!(idle.input(false), Some(false));
    }

    #[test]
    fn focus_change_keeps_input_idle_low() {
        let mut idle = Idle::default();
        assert_eq!(idle.input(true), Some(true));
        let (_, c) = idle.focused(false);
        assert_eq!(c, None);
        let (_, c) = idle.focused(true);
        assert_eq!(c, None);
        assert_eq!(idle.input(false), Some(false));
    }

    #[test]
    fn blur_while_input_idle_waits_for_focus_to_return_to_normal() {
        let mut idle = Idle::default();
        assert_eq!(idle.input(true), Some(true));
        let (t, _) = idle.focused(false);
        // The countdown still counts while input is idle: away is set, the target stays Low.
        assert_eq!(idle.away_elapsed(t), None);
        assert_eq!(idle.input(false), None);
        assert_eq!(idle.focused(true).1, Some(false));
    }
}
