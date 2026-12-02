"use client";

import { useEffect } from "react";

import { useAuth } from "@/features/auth/ui/auth-provider";
import { authHeaders } from "@/lib/auth-headers";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { logToApp } from "@/lib/error-report/app-log";
import { collabRelayOrigin } from "@/lib/parts";
import { drainSdkInbox } from "../infrastructure/sdk-inbox-drain";

/**
 * On desktop, once per sign-in, pulls SDK rows the server queued while the app
 * was closed into the workspace (experiments.md "Desktop off"). Renders nothing.
 */
export function SdkInboxDrain() {
  const { user } = useAuth();
  const userId = user?.id;
  useEffect(() => {
    const drain = desktop()?.drainSdkInbox;
    const origin = collabRelayOrigin();
    if (!userId || !drain || !origin) return;
    drainSdkInbox({
      fetchFn: (input, init) => fetch(input, init),
      headers: () => authHeaders(),
      url: (path) => `${origin}${path}`,
      device: crypto.randomUUID(),
      drain: (rows) => drain(rows),
    }).catch((error: unknown) =>
      logToApp({
        level: "warn",
        source: "sdk-inbox",
        message: "Could not pull queued SDK rows",
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
  }, [userId]);
  return null;
}
