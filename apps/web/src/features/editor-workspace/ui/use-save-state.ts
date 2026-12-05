"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { hasPendingBodySave } from "@/features/collab";
import { getInkSaveStatus } from "@/features/ink/application/parts";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { closeWouldLoseWork } from "./workspace-screen-support";

/**
 * The workspace's saves in flight and whether the last write failed, behind a close guard.
 * Saves are debounced inside the editor, so a window closed a keystroke after typing can have a write still in
 * flight. Counted rather than a boolean: several panes can be saving at once. A write that failed leaves the
 * document dirty — "Saved" would be a lie.
 */
export function useSaveState() {
  const [pending, setPending] = useState(0);
  const [dirty, setDirty] = useState(false);
  // Read by the close guard, which is registered once.
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const pendingRef = useRef(0);
  const startSave = useCallback(() => setPending((pendingRef.current += 1)), []);
  const endSave = useCallback(() => setPending((pendingRef.current -= 1)), []);

  // The browser only honours the guard if the handler is registered before the close is attempted, so it lives
  // here rather than being added when a save starts.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const hold = closeWouldLoseWork({
        pending: pendingRef.current, dirty: dirtyRef.current,
        inkPending: getInkSaveStatus().pending, inkFailed: getInkSaveStatus().failed,
        bodyPending: hasPendingBodySave(),
      });
      // The shell's WebView shows no leave dialog and freezes waiting on one; its close holds on the writes
      // instead (`holdCloseWhile`), and the pagehide/beforeunload flushes have started them.
      if (!hold || desktop()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  return { pending, dirty, setDirty, startSave, endSave };
}
