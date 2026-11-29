/**
 * A share that lives on the collab relay (0.9.8 notes). Its id carries this prefix
 * so revoke knows which store holds it; the application layer reads the same
 * prefix to tell relay notes from org-server rows.
 */
import type { Share } from "@weaveforge/core";

export const RELAY_SHARE_PREFIX = "relay:";

export function isRelayShare(share: Pick<Share, "id">): boolean {
  return share.id.startsWith(RELAY_SHARE_PREFIX);
}

/** The `/shared` address of a note received over the relay, opened read-only. */
export function relayNoteHref(shareKey: string): string {
  return `/shared?relay=${encodeURIComponent(shareKey)}`;
}
