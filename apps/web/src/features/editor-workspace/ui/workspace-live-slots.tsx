"use client";

import { memo, useMemo, type ComponentProps } from "react";
import { hasInkView, segmentsFor, type TabRef, type WorkspaceTreeNode } from "@weaveforge/wasm";
import type { Document, ExplorerSection } from "../application/parts";
import { DocumentHost } from "./document-host";
import { ExplorerPanel } from "./explorer-panel";
import { StatusBar } from "./status-bar";
import { statusValues } from "./status-values";
import { useOutline } from "./use-outline";
import { useDebouncedValue, useDocumentMetrics, type WorkspaceMetricsStore } from "./workspace-metrics-store";

const STATS_DEBOUNCE_MS = 150;

export const LiveExplorerPanel = memo(function LiveExplorerPanel({
  store,
  activeKey,
  activeBody,
  tree,
  listsTree,
  ...rest
}: Omit<ComponentProps<typeof ExplorerPanel>, "sections" | "onRelease"> & {
  store: WorkspaceMetricsStore;
  activeBody: string;
  tree: WorkspaceTreeNode[];
  listsTree: WorkspaceTreeNode[];
}) {
  const metrics = useDocumentMetrics(store, activeKey);
  const liveBody = metrics?.text ?? activeBody;
  const debouncedBody = useDebouncedValue(liveBody, STATS_DEBOUNCE_MS);
  const { outline, jumpToHeading } = useOutline(debouncedBody);
  const sections: ExplorerSection[] = useMemo(
    () => [
      { id: "files", title: "Files", tree },
      { id: "lists", title: "Reading lists", tree: listsTree },
      { id: "outline", title: "Outline", tree: outline, collapsedByDefault: true },
    ],
    [tree, listsTree, outline],
  );
  return <ExplorerPanel {...rest} sections={sections} activeKey={activeKey} onRelease={jumpToHeading} />;
});

export const LiveStatusBar = memo(function LiveStatusBar({
  store,
  docKey,
  activeDoc,
  activeMode,
  save,
}: {
  store: WorkspaceMetricsStore;
  docKey: string | undefined;
  activeDoc: Document | undefined;
  activeMode: string | undefined;
  save: ComponentProps<typeof StatusBar>["save"];
}) {
  const metrics = useDocumentMetrics(store, docKey);
  const text = metrics?.text ?? activeDoc?.body ?? "";
  const debouncedText = useDebouncedValue(text, STATS_DEBOUNCE_MS);
  const values = useMemo(
    () => statusValues(activeDoc, { text: debouncedText, cursor: metrics?.cursor }),
    [activeDoc, debouncedText, metrics?.cursor],
  );
  const segments = useMemo(
    () =>
      activeDoc
        ? segmentsFor(activeMode === "ink" && hasInkView(activeDoc.kind) ? "ink_page" : activeDoc.kind)
        : [],
    [activeDoc, activeMode],
  );
  return <StatusBar save={save} segments={segments} values={values} />;
});

export const LivePreviewDocument = memo(function LivePreviewDocument({
  store,
  sourceKey,
  previewOf,
  fallbackBody,
  links,
  onSave,
  onOpenLink,
  onCreateNote,
  onError,
}: {
  store: WorkspaceMetricsStore;
  sourceKey: string;
  previewOf: TabRef;
  fallbackBody: string;
  links: ComponentProps<typeof DocumentHost>["links"];
  onSave: ComponentProps<typeof DocumentHost>["onSave"];
  onOpenLink: ComponentProps<typeof DocumentHost>["onOpenLink"];
  onCreateNote: ComponentProps<typeof DocumentHost>["onCreateNote"];
  onError: ComponentProps<typeof DocumentHost>["onError"];
}) {
  const metrics = useDocumentMetrics(store, sourceKey);
  return (
    <DocumentHost
      tab={previewOf}
      mode="read"
      body={metrics?.text ?? fallbackBody}
      links={links}
      onSave={onSave}
      onOpenLink={onOpenLink}
      onCreateNote={onCreateNote}
      onError={onError}
    />
  );
});
