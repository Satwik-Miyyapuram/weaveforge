/**
 * Comments on a note shared over the relay (0.9.12): threads live in the shared
 * doc's `comments` array, one Y.Map per comment, so they travel with the note and
 * the relay can let a commenter change that array and nothing else.
 */
import * as Y from "yjs";
import type { Comment, CommentAnchor, ICommentRepository, NewCommentInput } from "@weaveforge/core";

/** The doc root the relay lets commenters write (`comment_gate.rs`). */
export const COMMENTS_ROOT = "comments";
/** Origin of every comment write, so a read-only socket can still send these. */
export const COMMENT_ORIGIN = Symbol("comments");

type Entry = Y.Map<unknown>;

export class YjsCommentRepository implements ICommentRepository {
  private readonly comments: Y.Array<unknown>;

  constructor(
    private readonly doc: Y.Doc,
    private readonly opts: { authorId: string; now?: () => Date; newId?: () => string },
  ) {
    this.comments = doc.getArray(COMMENTS_ROOT);
  }

  async list(resourceType: string, resourceId: string): Promise<Comment[]> {
    const out: Comment[] = [];
    for (const entry of this.comments.toArray()) {
      const comment = entry instanceof Y.Map ? read(entry, resourceType, resourceId) : null;
      if (comment) out.push(comment);
    }
    return out;
  }

  async add(input: NewCommentInput): Promise<Comment> {
    const entry: Entry = new Y.Map();
    const id = input.id ?? this.opts.newId?.() ?? crypto.randomUUID();
    const createdAt = input.createdAt ?? (this.opts.now?.() ?? new Date()).toISOString();
    this.write(() => {
      this.comments.push([entry]);
      entry.set("id", id);
      entry.set("authorId", this.opts.authorId);
      entry.set("body", input.body);
      entry.set("createdAt", createdAt);
      if (input.parentId) entry.set("parentId", input.parentId);
      if (input.anchor) entry.set("anchor", { ...input.anchor });
    });
    return read(entry, input.resourceType, input.resourceId)!;
  }

  async remove(id: string): Promise<void> {
    this.write(() => {
      // A thread root takes its replies with it, as the server's cascade does.
      const items = this.comments.toArray();
      for (let at = items.length - 1; at >= 0; at--) {
        const entry = items[at];
        if (entry instanceof Y.Map && (entry.get("id") === id || entry.get("parentId") === id)) {
          this.comments.delete(at, 1);
        }
      }
    });
  }

  async setResolved(id: string, resolved: boolean): Promise<string | null> {
    const entry = this.find(id);
    if (!entry) throw new Error(`Comment not found: ${id}`);
    const at = resolved ? (this.opts.now?.() ?? new Date()).toISOString() : null;
    this.write(() => {
      if (at) entry.set("resolvedAt", at);
      else entry.delete("resolvedAt");
    });
    return at;
  }

  /** Calls `listener` after any change to the comments, local or from a peer. */
  subscribe(listener: () => void): () => void {
    this.comments.observeDeep(listener);
    return () => this.comments.unobserveDeep(listener);
  }

  private find(id: string): Entry | null {
    for (const entry of this.comments.toArray()) {
      if (entry instanceof Y.Map && entry.get("id") === id) return entry;
    }
    return null;
  }

  private write(fn: () => void): void {
    this.doc.transact(fn, COMMENT_ORIGIN);
  }
}

function read(entry: Entry, resourceType: string, resourceId: string): Comment | null {
  const id = entry.get("id");
  const body = entry.get("body");
  if (typeof id !== "string" || typeof body !== "string") return null;
  const str = (key: string) => {
    const value = entry.get(key);
    return typeof value === "string" ? value : null;
  };
  return {
    id,
    authorId: str("authorId") ?? "",
    resourceType,
    resourceId,
    body,
    createdAt: str("createdAt") ?? "",
    anchor: anchorOf(entry.get("anchor")),
    parentId: str("parentId"),
    resolvedAt: str("resolvedAt"),
  };
}

function anchorOf(value: unknown): CommentAnchor | null {
  if (!value || typeof value !== "object") return null;
  const { quote, prefix, suffix } = value as Record<string, unknown>;
  if (typeof quote !== "string") return null;
  return { quote, prefix: typeof prefix === "string" ? prefix : "", suffix: typeof suffix === "string" ? suffix : "" };
}
