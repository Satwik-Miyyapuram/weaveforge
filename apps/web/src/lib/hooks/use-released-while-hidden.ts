import { useEffect, useState } from "react";
import { useScreenActive } from "./use-screen-active";

/**
 * How long a screen stays hidden behind another before its heavy parts are let go.
 * Quick hops away and back stay instant; a screen left for a minute gives its
 * memory back and repaints what is in view when it returns.
 */
export const HIDDEN_RELEASE_MS = 60_000;

/**
 * Whether the screen around a component has been hidden (`useScreenActive`) for
 * `delayMs`. True means: free what can be rebuilt (painted pages, caches). It is
 * false again as soon as the screen is shown.
 */
export function useReleasedWhileHidden(delayMs: number = HIDDEN_RELEASE_MS, activeOverride?: boolean): boolean {
  const screenActive = useScreenActive();
  const active = activeOverride ?? screenActive;
  const [released, setReleased] = useState(false);
  useEffect(() => {
    if (active) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      setReleased(true);
      return () => setReleased(false);
    }
    const timer = setTimeout(() => setReleased(true), delayMs);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        clearTimeout(timer);
        setReleased(true);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      setReleased(false);
    };
  }, [active, delayMs]);
  return released && !active;
}

/**
 * Whether a screen should keep what it built: true while on show and through a
 * hide shorter than `delayMs`, false before it was first shown and once
 * `useReleasedWhileHidden` says release.
 */
export function useHeldWhileHidden(delayMs: number = HIDDEN_RELEASE_MS, activeOverride?: boolean): boolean {
  const screenActive = useScreenActive();
  const active = activeOverride ?? screenActive;
  const released = useReleasedWhileHidden(delayMs, active);
  const [held, setHeld] = useState(active);
  if (active && !held) setHeld(true);
  if (released && held) setHeld(false);
  return held;
}
