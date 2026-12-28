"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getContainer } from "@/bootstrap";
import { BackButton } from "@/components/back-button";
import { Markdown } from "@/components/markdown/markdown";
import { collabRelayOrigin } from "@/lib/parts";
import { readyCore } from "@/lib/rust-core";
import {
  firstHeading,
  openRelayNoteView,
  type NoteViewState,
} from "@/features/collab/infrastructure/relay-note-view";
import type { RelaySocket } from "@/features/collab/infrastructure/relay-yjs-provider";
import type { YjsCommentRepository } from "@/features/collab/infrastructure/yjs-comment-repository";
import { NoteComments, commentStoreOf, type CommentStore } from "./note-comments";
import { rememberNoteTitle } from "@/features/sharing/infrastructure/relay-note-title";
import { saveCopyFailure, saveSharedCopy } from "@/features/sharing/application/save-shared-copy";
import { Button } from "@/components/button";
import { CollaborativeMarkdownEditor } from "@/features/collab";
import { noFileSave, recipientSession } from "@/features/collab/application/recipient-session";

/**
 * A note shared with me over the relay: read-only, or co-edited when the grant
 * allows. Either way it comes only from the relay and is never saved to a file.
 */
export function RelaySharedNote({ shareKey }: { shareKey: string }) {
  const router = useRouter();
  const [state, setState] = useState<NoteViewState>({ status: "loading" });
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<{ busy: boolean; message?: string }>({ busy: false });
  const [authorId, setAuthorId] = useState<string | null>(null);
  const [commentRepo, setCommentRepo] = useState<YjsCommentRepository | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Comments live in the shared copy, so they come and go with this view's connection.
  const commentStore = useMemo<CommentStore | null>(() => (commentRepo ? commentStoreOf(commentRepo) : null), [commentRepo]);

  useEffect(() => {
    let live = true;
    getContainer().collab.authorId().then(
      (id) => live && setAuthorId(id),
      () => live && setAuthorId(""),
    );
    return () => {
      live = false;
    };
  }, []);

  // A one-off copy into my workspace, of the text as it is now.
  const saveCopy = async (text: string) => {
    setSaved({ busy: true });
    try {
      const vault = getContainer().vault.manageVaultPage;
      await saveSharedCopy({ add: (input) => vault.add(input) }, firstHeading(text) ?? "Shared note", text);
      setSaved({ busy: false, message: "Saved a copy as a note in your workspace." });
    } catch (error) {
      setSaved({ busy: false, message: saveCopyFailure(error) });
    }
  };

  useEffect(() => {
    // The editor holds its own connection; the view closes while it is open.
    if (editing || authorId === null) return undefined;
    const origin = collabRelayOrigin();
    if (!origin) {
      setState({ status: "offline" });
      return undefined;
    }
    setState({ status: "loading" });
    setCommentRepo(null);
    return openRelayNoteView({
      shareKey,
      relayOrigin: origin,
      token: () => getContainer().auth.auth.getAccessToken(),
      openSocket: (url, protocols) => new WebSocket(url, protocols) as unknown as RelaySocket,
      authorId,
      onComments: setCommentRepo,
      onState: (next) => {
        setState(next);
        if (next.status === "live") {
          const heading = firstHeading(next.text);
          if (heading) rememberNoteTitle(shareKey, heading);
        }
      },
    });
  }, [shareKey, editing, authorId]);

  return (
    <section className="screen">
      <article className="record relay-shared-note">
        <nav className="record-bar" aria-label="Shared note">
          <BackButton label="Shared" onClick={() => router.push("/shared")} />
          {state.status === "live" && (
            <span className="state-chip" data-state={state.canEdit ? "done" : "idle"}>
              {state.canEdit ? "Live co-editing" : "Read-only"}
            </span>
          )}
          <div className="record-actions">
            {editing ? (
              <Button size="sm" variant="primary" onClick={() => setEditing(false)}>
                Done editing
              </Button>
            ) : state.status === "live" ? (
              <>
                {state.canEdit && (
                  <Button size="sm" variant="primary" onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                )}
                <Button size="sm" disabled={saved.busy} onClick={() => void saveCopy(state.text)}>
                  Save a copy
                </Button>
              </>
            ) : null}
          </div>
        </nav>
        {state.status === "loading" && <p className="muted">Opening shared note…</p>}
        {state.status === "offline" && <p className="muted">This note cannot be reached right now. Try again later.</p>}
        {state.status === "denied" && <p className="muted">This note is no longer shared with you.</p>}
        {saved.message ? <p className="muted" role="status">{saved.message}</p> : null}
        {editing ? <RelaySharedEditor shareKey={shareKey} /> : null}
        {!editing && state.status === "live" && (
          <div className="record-main">
            <div ref={contentRef}>
              {/* A shared paper note reads without its template's placeholders and empty fields. */}
              <Markdown>{readyCore().readableMarkdown(state.text)}</Markdown>
            </div>
            {commentStore ? (
              <NoteComments
                resourceType="relay_note"
                resourceId={shareKey}
                canComment
                contentRef={contentRef}
                contentKey={state.text}
                store={commentStore}
              />
            ) : null}
          </div>
        )}
      </article>
    </section>
  );
}

/** Co-edits the shared copy over the relay; the owner brings the changes into their file. */
function RelaySharedEditor({ shareKey }: { shareKey: string }) {
  const [author, setAuthor] = useState<{ id: string; name: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const origin = collabRelayOrigin();
  const session = useMemo(
    () => (origin ? recipientSession({ origin, token: () => getContainer().auth.auth.getAccessToken() }, shareKey) : null),
    [origin, shareKey],
  );

  useEffect(() => {
    let live = true;
    const container = getContainer();
    Promise.all([container.collab.authorId(), container.org.loadProfile().catch(() => null)]).then(
      ([id, profile]) => {
        if (live) setAuthor({ id, name: profile?.fullName ?? profile?.email ?? "Editor" });
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  if (!session) return <p>This note cannot be reached right now. Try again later.</p>;
  if (failed) return <p>Could not open the editor. Try again later.</p>;
  if (!author) return <p className="muted">Loading editor…</p>;
  return (
    <CollaborativeMarkdownEditor
      resourceType="relay_note"
      resourceId={shareKey}
      // Empty: the text comes only from the relay, so nothing local is seeded into the copy.
      initialBody=""
      session={session}
      authorId={author.id}
      displayName={author.name}
      onSave={noFileSave}
    />
  );
}
