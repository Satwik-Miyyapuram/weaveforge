"use client";

import { useEffect, useRef } from "react";

/**
 * Run `tick` every `ms` while `enabled`, skipping ticks while the window is
 * hidden. Coming back into view ticks once at once, so the screen does not wait
 * out a full interval to catch up.
 */
export function useVisibleInterval(enabled: boolean, tick: () => void, ms: number): void {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!enabled) return;
    const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const timer = setInterval(() => {
      if (!hidden()) latest.current();
    }, ms);
    const onVisibility = () => {
      if (!hidden()) latest.current();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, ms]);
}
