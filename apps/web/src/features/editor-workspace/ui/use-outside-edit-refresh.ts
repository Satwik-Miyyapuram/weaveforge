import { useEffect, useRef } from "react";
import { hasLazyBody, type TabRef } from "@weaveforge/wasm";

import { onOutsideEditsTakenIn, onOutsideRemovals } from "@/features/workspace/application/workspace-folder";
import type { Document } from "../application/parts";

/**
 * The workspace's documents as a ref, current every render. When a file
 * changes outside the app, each loaded note's body is read again, so an open
 * editor shows the new text (the editor keeps unsaved typing), and the tree is
 * read again, so a note added or removed outside shows in the explorer.
 */
export function useOutsideEditRefresh(
  documents: Document[] | null,
  hydrate: (tab: TabRef) => void,
  reload: () => Promise<unknown>,
) {
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  useEffect(() => {
    const readTree = () => void reload().catch((error: unknown) => console.warn("Could not reload the workspace:", error));
    const offEdits = onOutsideEditsTakenIn(() => {
      for (const doc of documentsRef.current ?? []) {
        if (hasLazyBody(doc.kind) && doc.hydrated) hydrate({ kind: doc.kind, id: doc.id });
      }
      readTree();
    });
    const offRemovals = onOutsideRemovals(() => readTree());
    return () => {
      offEdits();
      offRemovals();
    };
  }, [hydrate, reload]);
  return documentsRef;
}
