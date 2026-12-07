//! Closing the window, quitting (from the menu, the Dock or the OS ending the session) or
//! installing an update first lets the page save. The editors write their last debounced edit on `pagehide` (note body, ink, canvas,
//! workspace settings), but a window torn down by the shell, or `exit(0)`, fires no
//! `pagehide`. So the shell runs the page's flush (`__wfFlushForClose`, in
//! `apps/web/src/lib/desktop/close-flush.ts`): it fires `pagehide` and resolves once no editor
//! has a write on its way. The page then emits [`FLUSHED`] and the shell closes or exits. A
//! fixed grace either cut a slow write short or kept every close waiting.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use tauri::{Listener as _, Manager as _, Runtime};

/// The page's answer: its last writes have landed (or its own cap ran out).
const FLUSHED: &str = "wf://close-flushed";

/// Longest the shell waits for that answer; a little over the page's own 3 s cap.
const CAP: Duration = Duration::from_millis(3500);

/// The only window with editors; the others hold no unsaved work.
const MAIN: &str = "main";

/// Runs the page's flush, falling back to its close hooks, and answers either way.
const FLUSH_SCRIPT: &str = "Promise.resolve(typeof __wfFlushForClose==='function'?__wfFlushForClose():dispatchEvent(new Event('pagehide'))).catch(()=>{}).then(()=>__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'wf://close-flushed',payload:null}))";

/// Holds the first close of a window for the flush; a second close request goes through.
#[derive(Default)]
struct CloseGate(AtomicBool);

impl CloseGate {
    /// `true` the first time: hold this close and flush. Afterwards `false`: let it close.
    fn hold(&self) -> bool {
        !self.0.swap(true, Ordering::SeqCst)
    }
}

/// Holds the window's close until the page has saved, at most [`CAP`].
pub fn watch<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    let gate = CloseGate::default();
    let watched = window.clone();
    window.on_window_event(move |event| {
        let tauri::WindowEvent::CloseRequested { api, .. } = event else {
            return;
        };
        if !gate.hold() {
            return;
        }
        api.prevent_close();
        let closing = watched.clone();
        flush_then(watched.app_handle(), move || {
            let _ = closing.destroy();
        });
    });
}

/// Holds an exit the user asked for (not one the shell made with `exit`) until the page has
/// saved, then exits. A quit that closes no window, such as the macOS Dock's, gets here.
pub fn hold_exit<R: Runtime>(app: &tauri::AppHandle<R>, api: &tauri::ExitRequestApi) {
    static GATE: CloseGate = CloseGate(AtomicBool::new(false));
    if !GATE.hold() {
        return;
    }
    api.prevent_exit();
    let exiting = app.clone();
    flush_then(app, move || exiting.exit(0));
}

/// Asks the page to save, then runs `done` once it has (off the event loop).
pub fn flush_then<R: Runtime>(app: &tauri::AppHandle<R>, done: impl FnOnce() + Send + 'static) {
    let app = app.clone();
    let _detached = std::thread::spawn(move || {
        flush_and_wait(&app);
        done();
    });
}

/// Asks the page to save and blocks until it answers, at most [`CAP`]. Returns at once when
/// there is no main window or the script cannot run.
pub fn flush_and_wait<R: Runtime>(app: &tauri::AppHandle<R>) {
    flush_waiting(app, |answer| {
        let _ = answer.recv_timeout(CAP);
    });
}

/// Runs the flush script and lets `wait` wait for the page's answer.
fn flush_waiting<R: Runtime>(app: &tauri::AppHandle<R>, wait: impl FnOnce(&mpsc::Receiver<()>)) {
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    let (flushed, answer) = mpsc::channel::<()>();
    let listening = app.listen_any(FLUSHED, move |_| {
        let _ = flushed.send(());
    });
    if window.eval(FLUSH_SCRIPT).is_ok() {
        wait(&answer);
    }
    app.unlisten(listening);
}

/// Windows ending the session (shut down, restart, sign out) closes no window and fires no
/// exit the shell can hold: tao exits the process on `WM_ENDSESSION`. Every window hears
/// `WM_QUERYENDSESSION` before any hears `WM_ENDSESSION`, so the main window saves there.
/// The flush runs on the UI thread, which the page's answer needs, so it pumps messages
/// while it waits instead of blocking. If the shutdown is then cancelled the page has had a
/// `pagehide` it did not need; its edits are on disk either way.
#[cfg(windows)]
#[allow(unsafe_code)]
pub mod session_end {
    use std::sync::{OnceLock, mpsc};
    use std::time::Instant;

    use tauri::{Manager as _, Runtime};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, MSG, MsgWaitForMultipleObjects, PM_REMOVE, PeekMessageW, PostQuitMessage,
        QS_ALLINPUT, TranslateMessage, WM_QUERYENDSESSION, WM_QUIT,
    };

    use super::CAP;

    /// The main window's flush, set once when its window is watched.
    static FLUSH: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

    /// Saves the page when Windows asks the main window whether the session may end.
    pub fn watch<R: Runtime>(window: &tauri::WebviewWindow<R>) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let app = window.app_handle().clone();
        if FLUSH
            .set(Box::new(move || super::flush_waiting(&app, pump_until)))
            .is_err()
        {
            return;
        }
        // SAFETY: the window is alive and owned by this (the UI) thread.
        let _ = unsafe { SetWindowSubclass(HWND(hwnd.0), Some(on_message), 1, 0) };
    }

    unsafe extern "system" fn on_message(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if msg == WM_QUERYENDSESSION
            && let Some(flush) = FLUSH.get()
        {
            flush();
        }
        // SAFETY: passes the message on unchanged to the window's own procedure.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    /// Runs this thread's messages until the page answers, at most [`CAP`].
    fn pump_until(answer: &mpsc::Receiver<()>) {
        let end = Instant::now() + CAP;
        while answer.try_recv().is_err() {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            let mut msg = MSG::default();
            // SAFETY: plain message-loop calls on this thread's queue.
            unsafe {
                while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    if msg.message == WM_QUIT {
                        // Not ours to take: put it back for the real loop.
                        PostQuitMessage(i32::try_from(msg.wParam.0).unwrap_or(0));
                        return;
                    }
                    let _ = TranslateMessage(&raw const msg);
                    let _ = DispatchMessageW(&raw const msg);
                }
                let wait = u32::try_from(left.as_millis()).unwrap_or(u32::MAX).min(25);
                let _ = MsgWaitForMultipleObjects(None, false, wait, QS_ALLINPUT);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_close_is_held_and_a_second_goes_through() {
        let gate = CloseGate::default();
        assert!(gate.hold());
        assert!(!gate.hold());
        assert!(!gate.hold());
    }

    #[test]
    fn the_shell_waits_longer_than_the_page_and_less_than_windows() {
        // The page caps its flush at 3 s; Windows calls an app hung after 5 s at shutdown.
        assert!(CAP > Duration::from_millis(3000));
        assert!(CAP < Duration::from_millis(5000));
    }

    #[test]
    fn the_script_answers_with_the_event_the_shell_waits_for() {
        assert!(FLUSH_SCRIPT.contains(&format!("event:'{FLUSHED}'")));
        assert!(
            !FLUSH_SCRIPT.contains('"'),
            "the page test reads the script between quotes"
        );
    }
}
