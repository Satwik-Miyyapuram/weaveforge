"use client";

import { useMemo } from "react";
import { useDocumentComments } from "@/features/collab";
import { CommentsToggle } from "./comments-toggle";
import { commentStoreOf } from "./note-comments";

/**
 * Comments on the open document's shared copy (0.9.12), for its owner: shown only while
 * the editor has the copy open, since the threads live in that copy, not in the file.
 */
export function SharedCopyComments({ kind, id }: { kind: string; id: string }) {
  const comments = useDocumentComments(`${kind}:${id}`);
  const store = useMemo(() => (comments ? commentStoreOf(comments) : undefined), [comments]);
  if (!store) return null;
  return <CommentsToggle resourceType={kind} resourceId={id} canComment isOwner store={store} />;
}
