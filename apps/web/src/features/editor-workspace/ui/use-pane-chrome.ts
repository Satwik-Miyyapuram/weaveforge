import { useCallback, useMemo } from "react";

import { readyCore } from "@/lib/rust-core";
import type { TabRef, WorkspaceTreeNode } from "@weaveforge/wasm";
import type { Document } from "../application/parts";
import { crumbCache } from "./crumb-cache";
import { documentSuffix, rawDocumentExtension } from "./document-host";
import { documentIcon } from "./explorer-glyphs";

/** A pane's breadcrumbs and file suffix for the tab it shows. */
export function usePaneChrome(
  tree: WorkspaceTreeNode[],
  listsTree: WorkspaceTreeNode[],
  previewOf: TabRef | undefined,
  byKey: Map<string, Document>,
) {
  // Breadcrumbs are per pane, because a split shows two documents and each
  // one has its own path.
  const crumbsOf = useMemo(() => crumbCache(tree, listsTree), [tree, listsTree]);
  const crumbsFor = useCallback(
    (tab: TabRef) => {
      // The preview shows another document, so it shows that one's path.
      const shown = readyCore().isPreviewTab(tab) ? previewOf : tab;
      return shown ? crumbsOf(shown) : [];
    },
    [crumbsOf, previewOf],
  );
  // A raw file (`.canvas`, `.base`, a mod view's) shows its own extension, not the note kind's.
  const suffixFor = useCallback(
    (tab: TabRef) => {
      const doc = byKey.get(readyCore().tabKey(tab));
      return documentSuffix(doc, readyCore().kindSuffix(tab.kind));
    },
    [byKey],
  );
  const iconFor = useCallback(
    (tab: TabRef) => {
      const doc = byKey.get(readyCore().tabKey(tab));
      return documentIcon(tab.kind, Boolean(doc && rawDocumentExtension(doc)));
    },
    [byKey],
  );
  return { crumbsFor, suffixFor, iconFor };
}
