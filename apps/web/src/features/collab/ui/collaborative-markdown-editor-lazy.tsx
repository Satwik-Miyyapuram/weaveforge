"use client";

import type { ComponentProps } from "react";
import dynamic from "next/dynamic";
import type { CollaborativeMarkdownEditor as CollaborativeMarkdownEditorType } from "./collaborative-markdown-editor";

type Props = ComponentProps<typeof CollaborativeMarkdownEditorType>;

/**
 * Lazy boundary for the live markdown editor, so other features can mount it
 * through the collab barrel without pulling Yjs into their first load.
 */
const LazyCollaborativeMarkdownEditor = dynamic(
  () => import("./collaborative-markdown-editor").then((m) => m.CollaborativeMarkdownEditor),
  { ssr: false, loading: () => <p className="muted">Loading editor…</p> },
);

export function CollaborativeMarkdownEditor(props: Props) {
  return <LazyCollaborativeMarkdownEditor {...props} />;
}
