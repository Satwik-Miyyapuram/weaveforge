"use client";

import { useEffect, useId, useRef, useState } from "react";
import { getContainer } from "@/bootstrap";
import { Button, IconButton } from "@/components/button";
import { CommentsIcon } from "@/components/view-icons";
import { useDismissOnOutside } from "@/lib/hooks/use-dismiss-on-outside";
import { CommentsBadge } from "./comments-badge";
import { NoteComments, type CommentStore } from "./note-comments";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Comments trigger. Cards use the compact icon; detail pages use a labeled
 * control so the action isn't lost among tiny chrome icons.
 */
export function CommentsToggle({
  resourceType,
  resourceId,
  canComment,
  isOwner = false,
  variant = "compact",
  store,
}: {
  resourceType: string;
  resourceId: string;
  canComment: boolean;
  /** May resolve anyone's thread. */
  isOwner?: boolean;
  variant?: "compact" | "detail";
  /** Where the threads live; absent: the server. */
  store?: CommentStore;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const detail = variant === "detail";
  const label = open ? "Hide comments" : "Comments";

  useDismissOnOutside(open, () => setOpen(false), wrapRef);

  // The open-thread count, on the detail toggle only: a list of cards would
  // ask the server once per card. Read again each time the sheet closes.
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!detail || open) return;
    // Server comments store UUID resource_ids; skip local workspace file paths
    // so opening an unshared local section/note never fires a 400 Bad Request.
    if (!store && !UUID_RE.test(resourceId)) {
      setCount(0);
      return;
    }
    let alive = true;
    (store?.comments ?? getContainer().sharing.manageComments)
      .list(resourceType, resourceId)
      .then((all) => alive && setCount(all.filter((c) => !c.parentId && !c.resolvedAt).length))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [detail, open, resourceType, resourceId, store]);

  const trigger = {
    onClick: () => setOpen((v) => !v),
    "aria-expanded": open,
    "aria-controls": open ? panelId : undefined,
  };
  return (
    <div className={`comments-toggle${detail ? " comments-toggle--detail" : ""}`} ref={wrapRef}>
      {detail ? (
        <Button size="sm" variant="ghost" aria-label={label} title={label} {...trigger}>
          <CommentsIcon size={18} />
          <span>{open ? "Hide comments" : "Comments"}</span>
          <CommentsBadge count={count} />
        </Button>
      ) : (
        <IconButton label={label} {...trigger}>
          <CommentsIcon size={16} />
          <CommentsBadge count={count} />
        </IconButton>
      )}
      {open && (
        <div id={panelId} className="comments-sheet" role="region" aria-label="Comments">
          <NoteComments
            embedded
            resourceType={resourceType}
            resourceId={resourceId}
            canComment={canComment}
            isOwner={isOwner}
            store={store}
          />
        </div>
      )}
    </div>
  );
}
