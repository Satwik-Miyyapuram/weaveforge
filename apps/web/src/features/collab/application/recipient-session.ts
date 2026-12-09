/**
 * 0.9.12 files sharing: the session a recipient with an edit grant co-edits a
 * shared note in. It has only the relay: no file, no CRDT log and no bring-in,
 * so the editor writes nothing locally and edits reach only the shared copy.
 */
import type { ICrdtUpdateStore } from "@weaveforge/core";
import type { CollabSession } from "./parts";

const NO_LOG = "a recipient's session has no CRDT log";

// The editor takes the CRDT log only when there is no relay, which here never happens.
const noLog = new Proxy({} as ICrdtUpdateStore, {
  get: () => () => Promise.reject(new Error(NO_LOG)),
});

export function recipientSession(
  relay: { origin: string; token: () => Promise<string | null> },
  shareKey: string,
): CollabSession {
  return {
    crdtStore: noLog,
    crdtUpdateStore: noLog,
    db: null,
    projectId: () => null,
    getSnapshotUpto: async () => 0,
    relay: { origin: relay.origin, token: relay.token, shareKey: async () => shareKey },
  };
}

/** Never writes: the shared copy is the only copy a recipient edits. */
export const noFileSave = async (): Promise<void> => {};
