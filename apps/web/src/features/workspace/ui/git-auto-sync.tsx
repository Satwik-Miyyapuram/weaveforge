"use client";

import { useEffect } from "react";

import { createAutoSync, showAutoSync, wireAutoSync } from "../application/auto-sync";
import { folderRemoteSync, inBrowser, pullThenPush, remoteSyncAvailable } from "../application/parts-2";
import { onWebGithubChange } from "../application/web-github";
import { onBrowserFileSaved, webSync } from "../application/web-sync";
import { folderSession, onFolderConnected, onVaultCommit } from "../application/workspace-folder";

/**
 * Runs git auto-sync for the desktop app's workspace folder. Paints nothing;
 * the app shell's dot shows what it is doing.
 *
 * It starts with the app and asks each time whether there is anything to sync:
 * with no desktop folder, no remote or no token, a run is a quiet no-op. A
 * folder connected later is synced at once. In a browser it syncs the OPFS
 * clone of the GitHub repo instead, once GitHub is connected.
 */
export function GitAutoSync() {
  useEffect(() => {
    if (inBrowser()) return syncBrowser();
    if (!remoteSyncAvailable()) return;
    const engine = createAutoSync({
      remote: () =>
        folderSession()?.kind === "desktop" ? folderRemoteSync("settings") : Promise.resolve({ url: null, hasToken: false }),
      sync: pullThenPush,
      isOnline: () => navigator.onLine,
      now: Date.now,
    });
    const unwire = wireAutoSync(engine, { onCommit: onVaultCommit, target: window });
    const hide = showAutoSync(engine);
    const offConnected = onFolderConnected(() => engine.nudge());
    return () => {
      offConnected();
      unwire();
      hide();
    };
  }, []);

  return null;
}

function syncBrowser(): () => void {
  const web = webSync();
  const engine = createAutoSync({ remote: web.remote, sync: web.sync, isOnline: () => navigator.onLine, now: Date.now });
  const unwire = wireAutoSync(engine, { onCommit: onBrowserFileSaved, target: window });
  // A new sign-in should not wait out the backoff a refused token left.
  const offGithub = onWebGithubChange(() => engine.retry());
  return () => {
    offGithub();
    unwire();
  };
}
