"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/button";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { usePersistedState } from "@/lib/hooks/parts";
import { lostDbNotice } from "../application/folder-lost-db-guard";
import { dismissedFor, isDismissedFor } from "../application/lost-db-dismiss";

const DISMISSED_KEY = "weaveforge.lostDb.dismissedFor";

/**
 * The banner shown above the page when the local database was recreated empty.
 * It names where the old data was kept aside and that folder sync waits for a restart.
 * "Dismiss" hides it for this app version; a newer version shows it again.
 * A failed state lookup shows nothing rather than an error.
 */
export function LostDbNotice() {
  const [notice, setNotice] = useState<{ title: string; body: string } | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [dismissed, setDismissed] = usePersistedState<string | null>(DISMISSED_KEY, null);

  useEffect(() => {
    let cancelled = false;
    setVersion(desktop()?.version ?? null);
    (async () => {
      try {
        const state = await desktop()?.localDbState();
        if (!cancelled) setNotice(lostDbNotice(state));
      } catch {
        if (!cancelled) setNotice(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!notice || isDismissedFor(dismissed, version)) return null;
  return (
    <div className="release-notice-banner" role="alert">
      <strong>{notice.title}</strong>
      <p className="release-notice-body">{notice.body}</p>
      <Button size="sm" onClick={() => setDismissed(dismissedFor(version))}>
        Dismiss
      </Button>
    </div>
  );
}
