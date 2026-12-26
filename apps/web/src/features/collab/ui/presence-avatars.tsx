"use client";

import { useSyncExternalStore } from "react";
import { memberInitials } from "@/lib/member-initials";
import type { Peer } from "../domain/presence";
import { peersFor, subscribePeers } from "../application/parts";

const SHOWN = 4;

/** Coloured initials, one per person, in the colour of their caret. */
export function PresenceAvatars({ peers }: { peers: readonly Peer[] }) {
  if (peers.length === 0) return null;
  const extra = peers.length - SHOWN;
  return (
    <span className="pane-peers" role="status" aria-label={`Also editing: ${peers.map((p) => p.name).join(", ")}`}>
      {peers.slice(0, SHOWN).map((peer) => (
        <span className="pane-peer" key={peer.key} title={peer.name} style={{ background: peer.color }}>
          {memberInitials(peer.name)}
        </span>
      ))}
      {extra > 0 ? (
        <span className="pane-peer" title={peers.slice(SHOWN).map((p) => p.name).join(", ")}>
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

/** Avatars for a document by its `<kind>:<id>` key; re-renders only itself. */
export function DocumentPresence({ docKey }: { docKey: string }) {
  const peers = useSyncExternalStore(subscribePeers, () => peersFor(docKey), () => peersFor(docKey));
  return <PresenceAvatars peers={peers} />;
}
