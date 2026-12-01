"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getContainer } from "@/bootstrap";
import { Markdown } from "@/components/markdown/markdown";
import { collabRelayOrigin } from "@/lib/parts";
import {
  firstHeading,
  openRelayNoteView,
  type NoteViewState,
} from "@/features/collab/infrastructure/relay-note-view";
import type { RelaySocket } from "@/features/collab/infrastructure/relay-yjs-provider";
import { rememberNoteTitle } from "@/features/sharing/infrastructure/relay-note-title";

/** A note shared with me over the relay, read-only: seeded from the relay, never saved. */
export function RelaySharedNote({ shareKey }: { shareKey: string }) {
  const [state, setState] = useState<NoteViewState>({ status: "loading" });

  useEffect(() => {
    const origin = collabRelayOrigin();
    if (!origin) {
      setState({ status: "offline" });
      return undefined;
    }
    setState({ status: "loading" });
    return openRelayNoteView({
      shareKey,
      relayOrigin: origin,
      token: () => getContainer().auth.auth.getAccessToken(),
      openSocket: (url, protocols) => new WebSocket(url, protocols) as unknown as RelaySocket,
      onState: (next) => {
        setState(next);
        if (next.status === "live") {
          const heading = firstHeading(next.text);
          if (heading) rememberNoteTitle(shareKey, heading);
        }
      },
    });
  }, [shareKey]);

  return (
    <div className="relay-shared-note">
      <p>
        <Link href="/shared">Back to shared with you</Link>
      </p>
      {state.status === "loading" && <p>Opening shared note...</p>}
      {state.status === "offline" && <p>This note cannot be reached right now. Try again later.</p>}
      {state.status === "denied" && <p>This note is no longer shared with you.</p>}
      {state.status === "live" && (
        <>
          <p className="muted">Read-only.</p>
          <Markdown>{state.text}</Markdown>
        </>
      )}
    </div>
  );
}
