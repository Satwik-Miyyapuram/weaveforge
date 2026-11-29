import { useEffect, useRef } from "react";
import { hasLazyBody, type TabRef } from "@weaveforge/wasm";

import { onOutsideEditsTakenIn } from "@/features/workspace/application/workspace-folder";
import type { Document } from "../application/parts";

/**
 * The workspace's documents as a ref, current every render. When a file
 * changes outside the app, each loaded note's body is read again, so an open
 * editor shows the new text (the editor keeps unsaved typing).
 */
export function useOutsideEditRefresh(documents: Document[] | null, hydrate: (tab: TabRef) => void) {
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  useEffect(
    () =>
      onOutsideEditsTakenIn(() => {
        for (const doc of documentsRef.current ?? []) {
          if (hasLazyBody(doc.kind) && doc.hydrated) hydrate({ kind: doc.kind, id: doc.id });
        }
      }),
    [hydrate],
  );
  return documentsRef;
}
