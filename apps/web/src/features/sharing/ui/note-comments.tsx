"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ManageCommentsUseCase, type Comment, type CommentAnchor, type ICommentRepository, type Member } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { CommentsIcon, DeleteIcon } from "@/components/view-icons";
import { FormError } from "@/components/form-error";
import { useProfile } from "@/features/org/profile";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError, isNetworkFailure } from "@/lib/format-error";
import { readyCore, typedCore } from "@/lib/rust-core";
import { readStored, writeStored } from "@/lib/safe-storage";
import type { TextSpan } from "@weaveforge/wasm";
import { offsetOf, paintHighlights } from "./note-text-ranges";
import { CommentsBadge } from "./comments-badge";
import { Button, IconButton } from "@/components/button";
import { deferDelete, useHiddenKeys } from "@/lib/toast/index";
import { FoldButton } from "@/components/controls";
import { useDocumentComments } from "@/features/collab";
import { Markdown } from "@/components/markdown/markdown";

const commentKey = (id: string) => `comment:${id}`;

/**
 * The one comment system: threads with replies that resolve and fold away. Given
 * the rendered text (`contentRef`), a selected passage can be commented on and
 * its thread lights it up, the way a shared doc does.
 *
 * Anchors live in the rendered text (what the reader selected), not the
 * markdown source, so a quote across bold or a link still matches. The
 * highlight is drawn with the CSS Custom Highlight API: nothing is written into
 * the note's DOM, which React owns. Where that API is missing the threads still
 * work; they just aren't lit in the text.
 */
const OPEN_KEY = "wf-note-comments-open";

interface Thread {
  root: Comment;
  replies: Comment[];
  span: TextSpan | null;
}

/** Comments kept outside the server, such as in a shared note's relay doc (0.9.12). */
export interface CommentStore {
  comments: Pick<ManageCommentsUseCase, "list" | "add" | "remove" | "setResolved">;
  /** Calls `listener` after any change, including a peer's. */
  subscribe(listener: () => void): () => void;
}

/** A store over a repository that reports its own changes, such as a shared copy's doc. */
export function commentStoreOf(repository: ICommentRepository & { subscribe(listener: () => void): () => void }): CommentStore {
  return { comments: new ManageCommentsUseCase({ repository }), subscribe: (listener) => repository.subscribe(listener) };
}

type NoteCommentsProps = {
  resourceType: string;
  resourceId: string;
  canComment: boolean;
  /** The viewer owns the note, so may resolve anyone's thread. The server checks too. */
  isOwner?: boolean;
  /** The rendered text threads anchor to. Absent: page-level threads only. */
  contentRef?: RefObject<HTMLElement | null>;
  /** Changes whenever the rendered text may have, so spans are found again. */
  contentKey?: string;
  /** Inside a sheet that has its own toggle: no header, always open. */
  embedded?: boolean;
  /** Where the threads live; absent: the server. */
  store?: CommentStore;
};

/**
 * Keyed on the resource, so moving to another note starts with an empty
 * composer, no reply box and that note's threads only (P2-245).
 */
export function NoteComments(props: NoteCommentsProps) {
  // A file's threads live in its shared copy, published while the editor has it open.
  const copy = useDocumentComments(`${props.resourceType}:${props.resourceId}`);
  const copyStore = useMemo(() => (copy ? commentStoreOf(copy) : undefined), [copy]);
  const store = props.store ?? copyStore;
  // A files-mode item's id is a workspace path; the server keeps comments by uuid only.
  if (!store && !readyCore().commentsAvailableFor(props.resourceId)) {
    return <p className="muted comments-empty">Comments live on shared copies. Share it to comment with others.</p>;
  }
  return <NoteCommentsBody key={`${props.resourceType}:${props.resourceId}:${store ? "copy" : "server"}`} {...props} store={store} />;
}

function NoteCommentsBody({
  resourceType,
  resourceId,
  canComment,
  isOwner = false,
  contentRef,
  contentKey = "",
  embedded = false,
  store,
}: NoteCommentsProps) {
  const { profile, team } = useProfile();
  const [comments, setComments] = useState<Comment[]>([]);
  const [members, setMembers] = useState<Member[]>(team);
  const [open, setOpen] = useState(true);
  const shown = open || embedded;
  const [showResolved, setShowResolved] = useState(false);
  const [pending, setPending] = useState<CommentAnchor | null>(null);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [selection, setSelection] = useState<{ anchor: CommentAnchor; x: number; y: number } | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const cardRefs = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => {
    // A blocked store keeps the default.
    if (readStored(OPEN_KEY) === "0") setOpen(false);
  }, []);

  function toggleOpen() {
    setOpen((was) => {
      // Remembered for this view only when storage is blocked.
      writeStored(OPEN_KEY, was ? "0" : "1");
      return !was;
    });
  }

  const manage = useCallback(() => store?.comments ?? getContainer().sharing.manageComments, [store]);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const seq = (loadSeqRef.current += 1);
    const list = await manage().list(resourceType, resourceId);
    if (!mountedRef.current || seq !== loadSeqRef.current) return;
    setComments(list);
  }, [manage, resourceType, resourceId]);

  const reportBackgroundError = useCallback((source: string, err: unknown) => {
    if (isNetworkFailure(err)) return;
    logToApp({ level: "warn", source, message: formatError(err) });
  }, []);

  // A store shared with others tells us when their threads change.
  useEffect(
    () => store?.subscribe(() => void reload().catch((err) => reportBackgroundError("comments", err))),
    [store, reload, reportBackgroundError],
  );

  useEffect(() => {
    let alive = true;
    // A thread that cannot be read (no account, offline) is an empty one here.
    reload().catch((err) => reportBackgroundError("comments", err));
    getContainer().sharing.listDirectory()
      .then((d) => alive && setMembers(d))
      .catch((err) => reportBackgroundError("comments-directory", err));
    return () => {
      alive = false;
    };
  }, [reload, reportBackgroundError]);

  const nameOf = useMemo(() => {
    const map = readyCore().memberNameMap(members);
    return (id: string) => (id === profile?.id ? "You" : map.get(id) ?? "Member");
  }, [members, profile?.id]);

  // The rendered text, re-read whenever the note re-renders.
  useEffect(() => {
    setText(contentRef?.current?.textContent ?? "");
  }, [contentRef, contentKey]);

  // A deleted comment hides while its Undo toast shows (D-07); a hidden root
  // takes its replies with it, as the delete will.
  const hiddenKeys = useHiddenKeys();
  const threads = useMemo(() => {
    const byRoot = new Map<string, Thread>();
    const shown = comments.filter((c) => !hiddenKeys.has(commentKey(c.id)));
    for (const c of shown) {
      if (!c.parentId) byRoot.set(c.id, { root: c, replies: [], span: c.anchor ? typedCore().locateAnchor(text, c.anchor) : null });
    }
    for (const c of shown) if (c.parentId) byRoot.get(c.parentId)?.replies.push(c);
    // Pinned threads in reading order, then page-level ones, then detached ones.
    const rank = (t: Thread) => (t.span ? t.span.start : t.root.anchor ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1);
    return [...byRoot.values()].sort((a, b) => rank(a) - rank(b) || a.root.createdAt.localeCompare(b.root.createdAt));
  }, [comments, text, hiddenKeys]);

  const openThreads = useMemo(() => threads.filter((t) => !t.root.resolvedAt), [threads]);
  const resolved = useMemo(() => threads.filter((t) => t.root.resolvedAt), [threads]);

  // Light the open threads' passages, and the active one more strongly.
  useEffect(() => {
    // No text to light; leave the page-wide highlights to the instance that has one.
    if (!contentRef) return;
    return paintHighlights(
      contentRef.current,
      openThreads.map((t) => ({ id: t.root.id, span: t.span })),
      activeId,
    );
  }, [contentRef, openThreads, activeId, text]);

  // Selecting text in the note offers a comment on it; clicking a lit passage
  // brings its thread forward.
  useEffect(() => {
    const el = contentRef?.current;
    if (!el || !canComment) return;
    const onSelect = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return setSelection(null);
      const range = sel.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return setSelection(null);
      const start = offsetOf(el, range.startContainer, range.startOffset);
      const end = offsetOf(el, range.endContainer, range.endOffset);
      const anchor = typedCore().anchorAt(el.textContent ?? "", start, end);
      if (!anchor) return setSelection(null);
      const box = range.getBoundingClientRect();
      setSelection({ anchor, x: box.right, y: box.top });
    };
    // The popover is placed once; a scroll would leave it behind the text.
    const onScroll = () => setSelection(null);
    document.addEventListener("selectionchange", onSelect);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", onSelect);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [contentRef, canComment, contentKey]);

  useEffect(() => {
    const el = contentRef?.current;
    if (!el) return;
    const onClick = () => {
      const sel = window.getSelection();
      if (!sel || !sel.isCollapsed || sel.rangeCount === 0) return;
      const at = offsetOf(el, sel.anchorNode!, sel.anchorOffset);
      const hit = openThreads.find((t) => t.span && at >= t.span.start && at <= t.span.end);
      if (!hit) return;
      setActiveId(hit.root.id);
      setOpen(true);
      cardRefs.current.get(hit.root.id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  }, [contentRef, openThreads, contentKey]);

  function startFromSelection() {
    if (!selection) return;
    setPending(selection.anchor);
    setSelection(null);
    setOpen(true);
    window.getSelection()?.removeAllRanges();
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
    } catch (e) {
      setError(formatError(e));
    } finally {
      setBusy(false);
    }
  }

  const add = () =>
    run(async () => {
      if (!draft.trim()) return;
      await manage().add({ resourceType, resourceId, body: draft, anchor: pending });
      setDraft("");
      setPending(null);
    });

  const answer = (rootId: string) =>
    run(async () => {
      if (!reply.trim()) return;
      await manage().add({ resourceType, resourceId, body: reply, parentId: rootId });
      setReply("");
      setReplyTo(null);
    });

  const resolve = (c: Comment, done: boolean) =>
    run(() => manage().setResolved(c.id, done));

  const remove = (c: Comment) =>
    deferDelete({
      keys: [commentKey(c.id)],
      message: c.parentId ? "Reply deleted" : "Comment deleted",
      commit: async () => {
        await manage().remove(c.id);
        await reload();
      },
    });

  function renderThread(t: Thread) {
    const { root } = t;
    const mine = root.authorId === profile?.id;
    return (
      <li
        key={root.id}
        ref={(node) => {
          if (node) cardRefs.current.set(root.id, node);
          else cardRefs.current.delete(root.id);
        }}
        className={`note-thread${root.id === activeId ? " is-active" : ""}${root.resolvedAt ? " is-resolved" : ""}`}
        onClick={() => setActiveId(root.id)}
      >
        {root.anchor && (
          <p className={`note-thread-quote${t.span ? "" : " is-detached"}`} title={t.span ? undefined : "This passage is no longer in the note"}>
            {root.anchor.quote}
          </p>
        )}
        <CommentLine c={root} name={nameOf(root.authorId)} canDelete={mine} onDelete={() => remove(root)} />
        {t.replies.map((r) => (
          <CommentLine
            key={r.id}
            c={r}
            name={nameOf(r.authorId)}
            canDelete={r.authorId === profile?.id}
            onDelete={() => remove(r)}
          />
        ))}
        <div className="note-thread-actions">
          {canComment && !root.resolvedAt && replyTo !== root.id && (
            <Button variant="ghost" size="sm" onClick={() => { setReplyTo(root.id); setReply(""); }}>
              Reply
            </Button>
          )}
          {(mine || isOwner) && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void resolve(root, !root.resolvedAt)}>
              {root.resolvedAt ? "Reopen" : "Resolve"}
            </Button>
          )}
        </div>
        {replyTo === root.id && (
          <div className="comment-add">
            <textarea rows={2} value={reply} autoFocus placeholder="Reply…" onChange={(e) => setReply(e.target.value)} />
            <div className="note-thread-actions">
              <Button variant="cancel" onClick={() => setReplyTo(null)}>Cancel</Button>
              <Button variant="primary" disabled={busy || !reply.trim()} onClick={() => void answer(root.id)}>
                Reply
              </Button>
            </div>
          </div>
        )}
      </li>
    );
  }

  return (
    <section
      className={`${embedded ? "" : "record-section "}note-comments${shown ? " is-open" : ""}`}
      id={embedded ? undefined : "record-comments"}
    >
      {!embedded && (
        <h2 className="record-section-head">
          <FoldButton expanded={shown} onClick={toggleOpen}>
            <CommentsIcon size={14} />
            <span>Comments</span>
            <CommentsBadge count={openThreads.length} />
          </FoldButton>
        </h2>
      )}

      {selection && (
        <span className="note-comment-pop" style={{ left: selection.x, top: selection.y }}>
          <Button
            variant="ghost"
            size="sm"
            // Keep the selection alive through the press.
            onMouseDown={(e) => e.preventDefault()}
            onClick={startFromSelection}
          >
            <CommentsIcon size={14} /> Comment
          </Button>
        </span>
      )}

      {shown && (
        <div className="note-comments-body">
          {canComment && (
            <div className="comment-add">
              {pending && (
                <p className="note-thread-quote">
                  {pending.quote}
                </p>
              )}
              <textarea
                ref={composerRef}
                rows={2}
                value={draft}
                placeholder={pending ? "Comment on this passage…" : contentRef ? "Comment, or select text to pin one…" : "Leave feedback…"}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="note-thread-actions">
                {pending && (
                  <Button variant="cancel" onClick={() => setPending(null)}>Cancel</Button>
                )}
                <Button variant="primary" disabled={busy || !draft.trim()} onClick={() => void add()}>
                  {busy ? "Posting…" : "Comment"}
                </Button>
              </div>
            </div>
          )}
          {error && <FormError>{error}</FormError>}
          {openThreads.length === 0 && <p className="muted comments-empty">No open comments.</p>}
          <ul className="note-threads">{openThreads.map(renderThread)}</ul>
          {resolved.length > 0 && (
            <>
              <FoldButton expanded={showResolved} count={resolved.length} onClick={() => setShowResolved((v) => !v)}>
                Resolved
              </FoldButton>
              {showResolved && <ul className="note-threads">{resolved.map(renderThread)}</ul>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function CommentLine({ c, name, canDelete, onDelete }: { c: Comment; name: string; canDelete: boolean; onDelete: () => void }) {
  return (
    <div className="note-comment">
      <div className="comment-head">
        <span className="comment-author">{name}</span>
        <span className="muted comment-time">{c.createdAt.slice(0, 10)}</span>
        {canDelete && (
          <IconButton label="Delete comment" tone="danger" tip="Delete" size="sm"
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
          >
            <DeleteIcon size={14} />
          </IconButton>
        )}
      </div>
      <Markdown className="note-comment-body">{c.body}</Markdown>
    </div>
  );
}
