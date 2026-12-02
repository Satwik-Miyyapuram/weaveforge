import { useEffect, useState, type ReactNode } from "react";
import { OPEN_SEARCH_EVENT, openSearchPalette, paletteModeForChord } from "@/components/open-search-palette";

type IdleScope = {
  requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Mounts its children once the browser is idle after the first paint. Use it for
 * UI that paints nothing (or only appears on a user action) so its code loads
 * after the dashboard, not with it. Falls back to a short timeout where
 * `requestIdleCallback` is missing.
 *
 * `wakeOnSearch` mounts the children early when the person presses a palette chord
 * (Ctrl/Cmd+K, Ctrl/Cmd+Shift+F or Ctrl/Cmd+Shift+P) or the nav search button fires
 * before idle, so the palette never goes dead. The open and its mode are kept by
 * `openSearchPalette` and replayed by the palette on mount.
 */
export function AfterIdle({ children, wakeOnSearch = false }: { children: ReactNode; wakeOnSearch?: boolean }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) return;
    const scope = globalThis as IdleScope;
    const go = () => setReady(true);
    const onSearchKey = (e: KeyboardEvent) => {
      // A document that handled the chord (⌘K inserts a link) keeps it, as the palette does.
      if (e.defaultPrevented) return;
      const mode = paletteModeForChord(e);
      if (!mode) return;
      e.preventDefault();
      openSearchPalette(mode);
    };
    if (wakeOnSearch) {
      window.addEventListener("keydown", onSearchKey);
      window.addEventListener(OPEN_SEARCH_EVENT, go);
    }
    let cancel: () => void;
    if (typeof scope.requestIdleCallback === "function") {
      const handle = scope.requestIdleCallback(go, { timeout: 2000 });
      cancel = () => scope.cancelIdleCallback?.(handle);
    } else {
      const timer = setTimeout(go, 200);
      cancel = () => clearTimeout(timer);
    }
    return () => {
      cancel();
      window.removeEventListener("keydown", onSearchKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, go);
    };
  }, [ready, wakeOnSearch]);
  return ready ? <>{children}</> : null;
}
