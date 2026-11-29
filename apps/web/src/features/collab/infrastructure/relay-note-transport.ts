/**
 * 0.9.8 sharing: opens a note's live document over the relay while the note is
 * shared. The note's body seeds the document exactly once: after the relay's
 * state is in, so the two are never added together, or at once when the note
 * is not shared or the relay goes away before it synced (then the note stays
 * local until it is reopened).
 */
import { FINAL_DENIALS, type RelayEvent } from "./relay-yjs-provider";

export interface RelayHooks {
  onSynced: () => void;
  onEvent: (event: RelayEvent) => void;
}

export interface RelayNoteTransport {
  /** True while the relay carries the document; remote edits are then this device's to save. */
  live(): boolean;
  destroy(): void;
}

export function connectRelayNote(deps: {
  shareKey: () => Promise<string | null>;
  /** Opens the relay provider for the key; see `RelayYjsProvider`. */
  open: (key: string, hooks: RelayHooks) => { destroy(): void };
  seed: () => void;
  onError: (stage: string, detail: string) => void;
  onConnected: () => void;
  /** The relay replaced the document (a restore, or a room retired mid-save): start a fresh doc at `epoch`. */
  onRejoin: (epoch: number) => void;
}): RelayNoteTransport {
  let provider: { destroy(): void } | null = null;
  let disposed = false;
  let seeded = false;

  const seedOnce = () => {
    if (seeded || disposed) return;
    seeded = true;
    deps.seed();
  };
  const fallBack = (detail: string) => {
    provider?.destroy();
    provider = null;
    deps.onError("relay", detail);
    seedOnce();
  };

  deps.shareKey().then(
    (key) => {
      if (disposed) return;
      if (!key) return seedOnce();
      provider = deps.open(key, {
        onSynced: () => {
          if (seeded) return;
          deps.onConnected();
          seedOnce();
        },
        onEvent: (event) => {
          if (disposed || !provider) return;
          if (event.type === "rejoin") {
            provider.destroy();
            provider = null;
            return deps.onRejoin(event.epoch);
          }
          const problem = event.type === "offline" ? "offline" : event.type === "denied" ? event.reason : null;
          // A final denial stops the provider, so the note is local from here on.
          if (problem && (!seeded || FINAL_DENIALS.has(problem))) fallBack(problem);
          else if (problem) deps.onError("relay", problem);
          else if (event.type === "hello" && seeded) deps.onConnected();
        },
      });
    },
    (err) => {
      if (!disposed) fallBack(String(err));
    },
  );

  return {
    live: () => provider !== null,
    destroy: () => {
      disposed = true;
      provider?.destroy();
      provider = null;
    },
  };
}
