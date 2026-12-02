/**
 * Tells the desktop shell when the focused window has gone idle, so it can
 * ask WebView2 for its lower memory level. One timer, reset by any input. When
 * it runs out while the window has focus, `send(true)` goes out once; the first
 * input after that sends `send(false)`. Nothing else is sent, so the shell
 * hears transitions only.
 */

/**
 * Input that counts as the user being active. Passive, so scrolling never waits;
 * capture phase, so input a handler stops (the ink pen does) still counts.
 */
export const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

type Timers = {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
};

export type InputIdleDeps = {
  target?: EventTarget;
  hasFocus?: () => boolean;
  timers?: Timers;
};

const DEFAULT_TIMERS: Timers = {
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Watch the page for input and report idleness to `send`. Returns the stop,
 * which removes the listeners and cancels the timer.
 */
export function startInputIdleWatch(
  send: (idle: boolean) => void,
  afterMs = 30_000,
  deps: InputIdleDeps = {},
): () => void {
  const target = deps.target ?? (typeof window === "undefined" ? undefined : window);
  if (!target) return () => {};
  const hasFocus =
    deps.hasFocus ?? (() => (typeof document === "undefined" ? false : document.hasFocus()));
  const timers = deps.timers ?? DEFAULT_TIMERS;

  let idle = false;
  let timer: unknown;

  const arm = () => {
    timers.clearTimer(timer);
    timer = timers.setTimer(fire, afterMs);
  };

  // Without focus the window is not idle in the sense the shell cares about: it
  // is in the background, which the shell already handles. No timer runs until
  // the window gets focus back.
  function fire() {
    timer = undefined;
    if (!hasFocus()) return;
    if (!idle) {
      idle = true;
      send(true);
    }
  }

  const onInput = () => {
    arm();
    if (idle) {
      idle = false;
      send(false);
    }
  };

  const listen = { capture: true, passive: true };
  for (const type of INPUT_EVENTS) target.addEventListener(type, onInput, listen);
  target.addEventListener("focus", arm);
  arm();

  return () => {
    for (const type of INPUT_EVENTS) target.removeEventListener(type, onInput, listen);
    target.removeEventListener("focus", arm);
    timers.clearTimer(timer);
    timer = undefined;
  };
}
