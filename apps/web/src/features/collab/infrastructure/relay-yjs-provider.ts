/**
 * Live co-editing over the relay (0.9.8 sharing): one WebSocket per shared item at
 * `/collab/ws/{itemId}`, y-sync v1 binary frames plus JSON control frames. The
 * server is `apps/relay/server/src/collab/ws.rs`; see `docs/building/core/files-server.md`.
 *
 * The server never sends its own state vector, so on every open the client asks
 * for what it is missing (sync step 1) and sends the local edits made while the
 * socket was down as one merged update.
 */
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import { COMMENT_ORIGIN } from "./yjs-comment-repository";

export const SUBPROTOCOL = "wf.v1";
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

/** The part of a browser WebSocket the provider uses, so tests can pass a fake. */
export interface RelaySocket {
  binaryType: string;
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: string | Uint8Array): void;
  close(): void;
}

export type RelayEvent =
  | { type: "hello"; epoch: number; permission: string; readOnly: boolean }
  | { type: "denied"; reason: string }
  | { type: "rejoin"; epoch: number }
  | { type: "closing" }
  | { type: "lease"; frame: Record<string, unknown> }
  | { type: "offline" };

export interface RelayYjsProviderOptions {
  doc: Y.Doc;
  itemId: string;
  /** The relay origin, e.g. `https://api.weaveforge.org`; `http` becomes `ws`. */
  relayOrigin: string;
  /** The session token; `null` means signed out, so nothing connects. */
  token: () => Promise<string | null>;
  openSocket: (url: string, protocols: string[]) => RelaySocket;
  epoch?: number;
  awareness?: awarenessProtocol.Awareness;
  onEvent?: (event: RelayEvent) => void;
  /** Called once, when the server's state has first been applied to the doc. */
  onSynced?: () => void;
  timing?: { rejoinBaseMs?: number; rejoinMaxMs?: number };
}

/** Reasons after which reconnecting cannot help. */
export const FINAL_DENIALS = new Set(["revoked", "storage"]);

export class RelayYjsProvider {
  private socket: RelaySocket | null = null;
  private open = false;
  private destroyed = false;
  private stopped = false;
  private readOnly = false;
  private permission = "view";
  private epoch: number | undefined;
  private rejoins = 0;
  private synced = false;
  private rejoinTimer: ReturnType<typeof setTimeout> | null = null;
  /** Local edits not yet sent; merged into one on the next open. */
  private pending: Uint8Array[] = [];
  /** Comment edits not yet sent, kept apart: a commenter's read-only socket still sends them. */
  private pendingComments: Uint8Array[] = [];

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return;
    if (origin === COMMENT_ORIGIN) {
      if (!this.open) this.pendingComments.push(update);
      else if (this.mayComment()) this.sendUpdate(update);
      return;
    }
    if (this.open && !this.readOnly) this.sendUpdate(update);
    else if (!this.readOnly) this.pending.push(update);
  };

  private readonly onAwareness = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === this || !this.open || !this.opts.awareness) return;
    const me = this.opts.doc.clientID;
    if (!added.includes(me) && !updated.includes(me) && !removed.includes(me)) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.opts.awareness, [me]));
    this.socket?.send(encoding.toUint8Array(encoder));
  };

  constructor(private readonly opts: RelayYjsProviderOptions) {
    this.epoch = opts.epoch;
    opts.doc.on("update", this.onDocUpdate);
    opts.awareness?.on("update", this.onAwareness);
    void this.connect();
  }

  /** Sends a lease control frame (`lease.acquire`, `lease.renew`, ...); false when offline. */
  sendControl(frame: { type: string; device: string }): boolean {
    if (!this.open || !this.socket) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  get connected(): boolean {
    return this.open;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.opts.doc.off("update", this.onDocUpdate);
    this.opts.awareness?.off("update", this.onAwareness);
    this.closeSocket();
  }

  private url(): string {
    const base = this.opts.relayOrigin.replace(/^http/, "ws").replace(/\/$/, "");
    const query = this.epoch === undefined ? "" : `?epoch=${this.epoch}`;
    return `${base}/collab/ws/${encodeURIComponent(this.opts.itemId)}${query}`;
  }

  private async connect(): Promise<void> {
    if (this.destroyed || this.stopped) return;
    let token: string | null;
    try {
      token = await this.opts.token();
    } catch {
      if (this.destroyed || this.stopped) return;
      this.opts.onEvent?.({ type: "offline" });
      this.scheduleRejoin();
      return;
    }
    if (this.destroyed || this.stopped) return;
    if (!token) {
      this.opts.onEvent?.({ type: "offline" });
      return;
    }
    let socket: RelaySocket;
    try {
      socket = this.opts.openSocket(this.url(), [SUBPROTOCOL, token]);
    } catch {
      this.opts.onEvent?.({ type: "offline" });
      this.scheduleRejoin();
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.open = true;
      this.rejoins = 0;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeSyncStep1(encoder, this.opts.doc);
      socket.send(encoding.toUint8Array(encoder));
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data === "string") this.onText(event.data);
      else this.onBinary(new Uint8Array(event.data as ArrayBuffer));
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.open = false;
      this.opts.onEvent?.({ type: "offline" });
      this.scheduleRejoin();
    };
  }

  private onText(text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(frame.type ?? "");
    if (type === "hello") {
      this.epoch = Number(frame.epoch);
      this.readOnly = frame.read_only === true;
      this.permission = String(frame.permission ?? "view");
      this.opts.onEvent?.({
        type: "hello",
        epoch: this.epoch,
        permission: String(frame.permission ?? "view"),
        readOnly: this.readOnly,
      });
      this.flushPending();
    } else if (type === "denied") {
      const reason = String(frame.reason ?? "");
      if (FINAL_DENIALS.has(reason)) this.stop();
      this.opts.onEvent?.({ type: "denied", reason });
    } else if (type === "rejoin") {
      // A restored doc: the caller starts a fresh Y.Doc at this epoch, so old edits never mix in.
      this.stop();
      this.opts.onEvent?.({ type: "rejoin", epoch: Number(frame.epoch) });
    } else if (type === "closing") {
      this.opts.onEvent?.({ type: "closing" });
    } else if (type.startsWith("lease.")) {
      this.opts.onEvent?.({ type: "lease", frame });
    }
  }

  private onBinary(bytes: Uint8Array): void {
    try {
      const decoder = decoding.createDecoder(bytes);
      const kind = decoding.readVarUint(decoder);
      if (kind === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        const type = syncProtocol.readSyncMessage(decoder, encoder, this.opts.doc, this);
        if (type === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          this.synced = true;
          this.opts.onSynced?.();
        }
        // A peer's step 1 asks for our diff; the server never sends one, but answer if it does.
        if (encoding.length(encoder) > 1 && !this.readOnly) this.socket?.send(encoding.toUint8Array(encoder));
      } else if (kind === MESSAGE_AWARENESS && this.opts.awareness) {
        awarenessProtocol.applyAwarenessUpdate(this.opts.awareness, decoding.readVarUint8Array(decoder), this);
      }
    } catch (err) {
      console.warn("[relay-yjs] malformed binary frame", err);
    }
  }

  private flushPending(): void {
    const updates = [
      ...(this.readOnly ? [] : this.pending),
      ...(this.mayComment() ? this.pendingComments : []),
    ];
    this.pending = [];
    this.pendingComments = [];
    if (updates.length === 0) return;
    this.sendUpdate(Y.mergeUpdates(updates));
  }

  /** Comment access, or edit; the relay itself lets such updates change only the comments. */
  private mayComment(): boolean {
    return !this.readOnly || this.permission === "comment" || this.permission === "edit";
  }

  private sendUpdate(update: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.socket?.send(encoding.toUint8Array(encoder));
  }

  private stop(): void {
    this.stopped = true;
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.closeSocket();
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.open = false;
    socket?.close();
  }

  private scheduleRejoin(): void {
    if (this.destroyed || this.stopped) return;
    const base = this.opts.timing?.rejoinBaseMs ?? 1000;
    const max = this.opts.timing?.rejoinMaxMs ?? 30_000;
    const delay = Math.min(max, base * 2 ** this.rejoins);
    this.rejoins += 1;
    this.rejoinTimer = setTimeout(() => void this.connect(), delay);
  }
}
