/**
 * Read-only view of a note shared over the relay (0.9.8 "shared with me").
 *
 * The doc is seeded only from the relay: the server's state arrives through the
 * provider, never from a local or empty body, so nothing here can overwrite the
 * note. The socket is guarded at `send`: a viewer may send only the sync handshake
 * (step 1), so no update leaves it whatever grant the server reports. A grant that
 * may comment (0.9.12) also sends updates; this view never writes the note text,
 * so its only updates are comments, and the relay refuses any that touch the text.
 * Nothing is written to local files.
 */
import * as Y from "yjs";
import { RelayYjsProvider, type RelayEvent, type RelaySocket } from "./relay-yjs-provider";
import { YjsCommentRepository } from "./yjs-comment-repository";

export type NoteViewState =
  | { status: "loading" }
  /** `canEdit`: the grant may edit (the relay's greeting); this view still sends nothing. */
  | { status: "live"; text: string; canEdit: boolean }
  | { status: "denied"; reason: string }
  | { status: "offline" };

const MESSAGE_SYNC = 0;
const SYNC_STEP_1 = 0;
const SYNC_UPDATE = 2;

/**
 * Deny by default: a viewer's socket sends only the binary sync step 1 handshake.
 * Every other frame (step 2, updates, awareness, text, ArrayBuffer) is dropped,
 * except binary doc updates while `allowUpdates()` says the grant may comment.
 */
export function guardReadOnly(socket: RelaySocket, allowUpdates: () => boolean = () => false): RelaySocket {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    if (isSync(data, SYNC_STEP_1) || (isSync(data, SYNC_UPDATE) && allowUpdates())) send(data);
  };
  return socket;
}

function isSync(data: unknown, kind: number): boolean {
  return data instanceof Uint8Array && data[0] === MESSAGE_SYNC && data[1] === kind;
}

/** The first Markdown heading of a note, or null when it has none. */
export function firstHeading(text: string): string | null {
  for (const line of text.split("\n")) {
    const match = /^\s*#{1,6}\s(.*)$/.exec(skipMarkers(line));
    // The closing `#`s are trimmed in code: `(.+?)\s*#*\s*$` backtracks polynomially on long space runs.
    let title = match?.[1]!.trim() ?? "";
    let end = title.length;
    while (end > 0 && title[end - 1] === "#") end--;
    title = title.slice(0, end).trim();
    if (title) return title;
  }
  return null;
}

/**
 * `line` after the template region markers (`<!-- wf:… -->`) that can sit before a heading. A loop, not a
 * regex: `(<!--.*?-->)*` backtracks exponentially on a line of repeated markers (CodeQL).
 */
function skipMarkers(line: string): string {
  let rest = line;
  for (;;) {
    const trimmed = rest.trimStart();
    if (!trimmed.startsWith("<!--")) return rest;
    const end = trimmed.indexOf("-->", 4);
    if (end < 0) return rest;
    rest = trimmed.slice(end + 3);
  }
}

export function openRelayNoteView(opts: {
  shareKey: string;
  relayOrigin: string;
  token: () => Promise<string | null>;
  openSocket: (url: string, protocols: string[]) => RelaySocket;
  onState: (state: NoteViewState) => void;
  /** The note's comments once the relay greets: a store when the grant may comment, else null. */
  onComments?: (comments: YjsCommentRepository | null) => void;
  /** Written as the author of new comments. */
  authorId?: string;
  timing?: { rejoinBaseMs?: number; rejoinMaxMs?: number };
}): () => void {
  const doc = new Y.Doc();
  const body = doc.getText("body");
  const comments = new YjsCommentRepository(doc, { authorId: opts.authorId ?? "" });
  let canComment = false;
  // "live" needs both: the relay greeted this connection, and the note has arrived once.
  // The provider does not sync again after a reconnect, so `synced` outlives `connected`.
  let connected = false;
  let synced = false;
  let canEdit = false;
  const publish = () => {
    if (connected && synced) opts.onState({ status: "live", text: body.toString(), canEdit });
  };
  const notLive = () => {
    connected = false;
    opts.onState({ status: "offline" });
  };

  const provider = new RelayYjsProvider({
    doc,
    itemId: opts.shareKey,
    relayOrigin: opts.relayOrigin,
    token: opts.token,
    openSocket: (url, protocols) => guardReadOnly(opts.openSocket(url, protocols), () => canComment),
    onEvent: (event: RelayEvent) => {
      if (event.type === "hello") {
        connected = true;
        canEdit = !event.readOnly;
        canComment = event.permission === "comment" || event.permission === "edit";
        opts.onComments?.(canComment ? comments : null);
        publish();
      } else if (event.type === "denied" && event.reason === "read-only" && canComment) {
        // A comment the relay refused; the note itself is still open.
      } else if (event.type === "denied") {
        connected = false;
        opts.onState({ status: "denied", reason: event.reason });
      } else if (event.type === "offline" || event.type === "rejoin" || event.type === "closing") {
        notLive();
      }
    },
    onSynced: () => {
      synced = true;
      publish();
    },
    timing: opts.timing,
  });
  body.observe(publish);

  return () => {
    provider.destroy();
    doc.destroy();
  };
}
