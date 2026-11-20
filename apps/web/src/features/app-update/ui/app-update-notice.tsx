"use client";

import { useState } from "react";
import { Button } from "@/components/button";
import { usePersistedState } from "@/lib/hooks/parts";
import { appUpdateView } from "../application/app-update-view";
import { releaseNotesPreview } from "../application/release-notes-preview";
import { useAppUpdate } from "./use-app-update";

const LATER_KEY = "weaveforge.appUpdate.later";

/**
 * The one-click notice for a newer desktop release, shown above the page.
 *
 * "Later" hides the notice for the release it was about; the next release
 * shows it again, also after a restart. Nothing installs until the button is
 * pressed. A failed check is not shown here; a release that did not install is.
 */
export function AppUpdateNotice() {
  const { status, install } = useAppUpdate();
  const [laterVersion, setLaterVersion] = usePersistedState<string | null>(LATER_KEY, null);
  // The status an error was dismissed on; the shell's next status shows again.
  const [dismissed, setDismissed] = useState<typeof status>(null);
  if (!status) return null;
  // A failed check found no release: the automatic check is silent here, and the update settings show its error.
  if (status.phase === "failed" && status.version === null) return null;
  const view = appUpdateView(status);
  if (!view.notice && !view.error) return null;
  if (status.phase === "available" && laterVersion === status.version) return null;
  if (status === dismissed) return null;
  const notes = status.phase === "available" ? releaseNotesPreview(status.notes) : null;

  return (
    <div className="release-notice-banner" role="status">
      <strong>{view.notice ?? view.error}</strong>
      {view.notice && view.error ? <p className="release-notice-body">{view.error}</p> : null}
      {notes ? (
        <details className="release-notice-body">
          <summary>What&apos;s new</summary>
          {notes.lines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {notes.more > 0 ? <p className="muted">and {notes.more} more</p> : null}
        </details>
      ) : null}
      {view.canInstall ? (
        <Button size="sm" onClick={install}>
          {view.installLabel}
        </Button>
      ) : null}
      {status.phase === "available" ? (
        <Button size="sm" onClick={() => setLaterVersion(status.version)}>
          Later
        </Button>
      ) : null}
      {view.error ? (
        <Button size="sm" onClick={() => setDismissed(status)}>
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}
