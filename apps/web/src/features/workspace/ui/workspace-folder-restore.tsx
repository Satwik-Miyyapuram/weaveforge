"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/button";
import { chooseDesktopFolder, folderSession, markFolderRestored } from "../application/workspace-folder";
import { restoreNotice } from "../application/restore-notice";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { logToApp } from "@/lib/error-report/app-log";

/**
 * Take up the remembered workspace folder at startup, once.
 *
 * The shell remembers the chosen folder across launches (a preference and
 * `~/.weaveforge/desktop.json`), and the main process re-verifies the path is
 * still there before answering. What was missing is anyone *asking* at startup:
 * the reconnect lived in the Settings → Workspace panel, so the folder only came
 * back when a reader happened to open that tab. Until then `activeWorkspaceFs()`
 * was `null`, every `requestSync()` was a no-op, and the mirror — which is
 * continuous by design — simply did not run. Edit for an hour after a restart
 * and the folder still held yesterday.
 *
 * Mounted above the project-scoped shell, and once, for two reasons: the mirror
 * is per session and not per project, and `chooseDesktopFolder` writes the
 * git preference when told not to reuse. A second run would be a second
 * connection attempt for no gain.
 *
 * Quiet unless a remembered folder fails. There is no folder to take up on a
 * fresh install, and that stays silent. A remembered folder that will not come
 * back (an unplugged drive, a dead share) shows one notice with Reconnect and
 * Dismiss, so the reader knows the folder is not connected.
 */
export function WorkspaceFolderRestore() {
  const asked = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    // A browser has no shell and no remembered folder.
    if (!desktop()) return;
    // Already connected: a folder picked earlier in this session wins, because
    // reconnecting over it would silently swap where the next write lands.
    if (folderSession()) return markFolderRestored();
    void chooseDesktopFolder({ git: false, reuse: true })
      .catch((err: unknown) => {
        // A path that has gone — an unplugged drive, a dead network share —
        // leaves `activeFs` as it was. The log keeps it for a report, and the
        // notice below tells the reader.
        setFailed(true);
        logToApp({
          level: "warn",
          source: "workspace",
          message: "The remembered folder could not be reconnected",
          detail: err instanceof Error ? err.message : String(err),
        });
      })
      // Whatever the answer, the readers held for it can go ahead.
      .finally(markFolderRestored);
  }, []);

  const notice = restoreNotice(failed);
  if (!notice) return null;

  const reconnect = () => {
    // Retries the remembered folder; it stays on the notice if it is still missing.
    chooseDesktopFolder({ git: false, retry: true })
      .then((back) => setFailed(!back))
      .catch(() => setFailed(true));
  };

  return (
    <div className="release-notice-banner" role="alert">
      <strong>{notice.title}</strong>
      <p className="release-notice-body">{notice.body}</p>
      <Button size="sm" onClick={reconnect}>
        Reconnect
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setFailed(false)}>
        Dismiss
      </Button>
    </div>
  );
}
