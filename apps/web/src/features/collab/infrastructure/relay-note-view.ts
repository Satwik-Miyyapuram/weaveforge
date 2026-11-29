/**
 * Read-only view of a note shared over the relay (0.9.8 "shared with me").
 *
 * The doc is seeded only from the relay: the server's state arrives through the
 * provider, never from a local or empty body, so nothing here can overwrite the
 * note. The socket is guarded at `send`: a viewer may send only the sync handshake
 * (step 1), so no update leaves it whatever grant the server reports. Nothing is
 * written to local files.
 */
import * as Y from "yjs";
import { RelayYjsProvider, type RelayEvent, type RelaySocket } from "./relay-yjs-provider";

export type NoteViewState =
  | { status: "loading" }
  | { status: "live"; text: string }
  | { status: "denied"; reason: string }
  | { status: "offline" };

const MESSAGE_SYNC = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;

/** Drop every frame that would carry doc state from the viewer; the handshake passes. */
export function guardReadOnly(socket: RelaySocket): RelaySocket {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    if (data instanceof Uint8Array && data[0] === MESSAGE_SYNC && (data[1] === SYNC_STEP_2 || data[1] === SYNC_UPDATE)) {
      return;
    }
    send(data);
  };
  return socket;
}

/** The first Markdown heading of a note, or null when it has none. */
export function firstHeading(text: string): string | null {
  for (const line of text.split("\n")) {
    const match = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (match) return match[1]!.trim();
  }
  return null;
}

export function openRelayNoteView(opts: {
  shareKey: string;
  relayOrigin: string;
  token: () => Promise<string | null>;
  openSocket: (url: string, protocols: string[]) => RelaySocket;
  onState: (state: NoteViewState) => void;
  timing?: { rejoinBaseMs?: number; rejoinMaxMs?: number };
}): () => void {
  const doc = new Y.Doc();
  const body = doc.getText("body");
  let live = false;
  const publish = () => opts.onState({ status: "live", text: body.toString() });

  const provider = new RelayYjsProvider({
    doc,
    itemId: opts.shareKey,
    relayOrigin: opts.relayOrigin,
    token: opts.token,
    openSocket: (url, protocols) => guardReadOnly(opts.openSocket(url, protocols)),
    onEvent: (event: RelayEvent) => {
      if (event.type === "denied") opts.onState({ status: "denied", reason: event.reason });
      else if (event.type === "offline") opts.onState({ status: "offline" });
      // A rejoin greets again; show the relay's text again instead of staying offline.
      else if (event.type === "hello" && live) publish();
    },
    onSynced: () => {
      live = true;
      publish();
    },
    timing: opts.timing,
  });
  body.observe(() => {
    if (live) publish();
  });

  return () => {
    provider.destroy();
    doc.destroy();
  };
}
