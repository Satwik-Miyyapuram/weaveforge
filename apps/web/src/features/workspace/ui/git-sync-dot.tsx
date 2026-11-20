"use client";

/**
 * The git sync dot: whether the workspace folder is in step with its remote.
 * The app shell shows it on every screen: at the foot of the sidebar on a
 * desktop, in the top bar on a phone. It reads the engine the app runs (`auto-sync.ts`) and paints
 * nothing when auto-sync is off: no folder, no remote, or no token.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import Link from "next/link";

import { Button } from "@/components/button";
import { showToast } from "@/lib/toast/index";

import { autoSyncView, onAutoSyncView, retryAutoSync, type AutoSyncState } from "../application/auto-sync";
import { errorToastFor } from "../application/sync-error-toast";

export type SyncDot = { tone: "good" | "info" | "muted" | "danger"; text: string; label: string };

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const changes = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

/** What the dot says for a state; null when it is not shown. */
export function syncDot(state: AutoSyncState, time: (at: number) => string = clock): SyncDot | null {
  switch (state.kind) {
    case "off":
      return null;
    case "idle": {
      const pulled = state.pulled ? " · pulled changes" : "";
      const waiting = state.waiting ? ` · ${changes(state.waiting)} waiting` : "";
      return {
        tone: "good",
        text: `Synced ${time(state.syncedAt)}${pulled}${waiting}`,
        label: `Git sync: synced at ${time(state.syncedAt)}${state.pulled ? ", and changes came in" : ""}.${
          state.waiting ? ` ${changes(state.waiting)} waiting to sync.` : ""
        }`,
      };
    }
    case "syncing":
      return { tone: "info", text: "Syncing…", label: "Git sync: syncing." };
    case "offline":
      return { tone: "muted", text: "Offline", label: "Git sync: offline. It syncs when you are back online." };
    case "error":
      return {
        tone: "danger",
        text: `Sync failed: ${state.message}`,
        label: `Git sync failed: ${state.message} Next try at ${time(state.retryAt)}.${
          state.waiting ? ` ${changes(state.waiting)} waiting to sync.` : ""
        }`,
      };
  }
}

export function GitSyncDotView({
  state,
  onRetry,
  time,
}: {
  state: AutoSyncState;
  onRetry: () => void;
  time?: (at: number) => string;
}) {
  const dot = syncDot(state, time);
  if (!dot) return null;
  return (
    <span className="git-sync-dot" data-tone={dot.tone}>
      <span role="status" aria-label={dot.label} title={dot.label}>
        <span className="git-sync-dot-mark" aria-hidden="true" />
        <span className="git-sync-dot-text">{dot.text}</span>
      </span>
      {state.kind === "error" ? (
        <Button variant="link" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
      {state.kind === "error" && state.conflict ? <Link href="/settings#settings-workspace">Resolve</Link> : null}
    </span>
  );
}

const OFF: AutoSyncState = { kind: "off" };

export function GitSyncDot() {
  const state = useSyncExternalStore(onAutoSyncView, autoSyncView, () => OFF);
  const lastToast = useRef<string | null>(null);
  useEffect(() => {
    const next = errorToastFor(lastToast.current, state);
    lastToast.current = next.last;
    if (next.toast) showToast(next.toast);
  }, [state]);
  return <GitSyncDotView state={state} onRetry={retryAutoSync} />;
}
