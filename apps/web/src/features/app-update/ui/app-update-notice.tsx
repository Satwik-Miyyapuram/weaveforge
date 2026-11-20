"use client";

import { useState } from "react";
import { Button } from "@/components/button";
import { usePersistedState } from "@/lib/hooks/parts";
import { appUpdateView } from "../application/app-update-view";
import { shouldShowNotice } from "../application/notice-policy";
import { useAppUpdate } from "./use-app-update";

const LATER_KEY = "weaveforge.appUpdate.later";

/**
 * The one-click notice for a newer desktop release, shown above the page.
 *
 * "Later" hides the notice for the release it was about; the next release
 * shows it again. A failure shows only for a check or install the user started,
 * and "Dismiss" hides that error until a different one happens. Nothing
 * installs until the button is pressed.
 */
export function AppUpdateNotice() {
  const { status, userStarted, install } = useAppUpdate();
  const [laterVersion, setLaterVersion] = usePersistedState<string | null>(LATER_KEY, null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  if (!status) return null;
  const view = appUpdateView(status);
  if (!shouldShowNotice(status, { laterVersion, dismissedError, userStarted })) return null;

  return (
    <div className="release-notice-banner" role="status">
      <strong>{view.notice ?? view.error}</strong>
      {view.notice && view.error ? <p className="release-notice-body">{view.error}</p> : null}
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
        <Button size="sm" onClick={() => setDismissedError(view.error)}>
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}
