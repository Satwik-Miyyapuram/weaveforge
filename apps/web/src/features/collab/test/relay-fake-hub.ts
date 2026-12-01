/**
 * Fake relay for collab tests: a hub stands in for `collab/ws.rs`. It greets with
 * `hello`, answers sync step 1 with step 2, applies updates and relays them to the
 * other sockets, and refuses writes from read-only callers.
 */
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as syncProtocol from "y-protocols/sync";

import type { RelaySocket } from "../infrastructure/relay-yjs-provider";

export class FakeSocket implements RelaySocket {
  binaryType = "blob";
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(
    readonly url: string,
    readonly protocols: string[],
    private readonly hub: FakeHub,
  ) {}
  send(data: string | Uint8Array) {
    if (this.closed) throw new Error("send on closed socket");
    this.hub.receive(this, data);
  }
  close() {
    this.closed = true;
    this.hub.leave(this);
  }
  deliver(data: string | Uint8Array) {
    if (this.closed) return;
    this.onmessage?.({ data: typeof data === "string" ? data : data.slice().buffer });
  }
  drop() {
    this.closed = true;
    this.hub.leave(this);
    this.onclose?.();
  }
}

export class FakeHub {
  readonly doc = new Y.Doc();
  readonly sockets: FakeSocket[] = [];
  readonly opened: FakeSocket[] = [];
  readOnlyTokens = new Set<string>();
  epoch = 1;

  open = (url: string, protocols: string[]): RelaySocket => {
    const socket = new FakeSocket(url, protocols, this);
    this.opened.push(socket);
    queueMicrotask(() => {
      this.sockets.push(socket);
      socket.readyState = 1;
      socket.onopen?.();
      const ro = this.readOnlyTokens.has(protocols[1]!);
      socket.deliver(JSON.stringify({ type: "hello", epoch: this.epoch, format_version: 1, permission: ro ? "view" : "edit", read_only: ro }));
    });
    return socket;
  };

  leave(socket: FakeSocket) {
    const at = this.sockets.indexOf(socket);
    if (at >= 0) this.sockets.splice(at, 1);
  }

  receive(from: FakeSocket, data: string | Uint8Array) {
    if (typeof data === "string") return;
    const decoder = decoding.createDecoder(data);
    if (decoding.readVarUint(decoder) !== 0) return;
    const kind = decoding.readVarUint(decoder);
    const payload = decoding.readVarUint8Array(decoder);
    if (kind === syncProtocol.messageYjsSyncStep1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeSyncStep2(encoder, this.doc, payload);
      from.deliver(encoding.toUint8Array(encoder));
      return;
    }
    if (this.readOnlyTokens.has(from.protocols[1]!)) {
      from.deliver(JSON.stringify({ type: "denied", reason: "read-only" }));
      return;
    }
    Y.applyUpdate(this.doc, payload);
    for (const other of this.sockets) if (other !== from) other.deliver(data);
  }
}
