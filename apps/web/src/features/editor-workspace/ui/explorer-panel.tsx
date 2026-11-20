"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "@weaveforge/core";
import { ChevronIcon } from "@/components/chevron-icon";
import { FolderIcon } from "@/components/view-icons";
import { NavIcon } from "@/app/nav-icon";
import {
  canDrop,
  canRename,
  creatableUnder,
  type CreateKind,
  creationTarget,
  type Draft,
  draftPlaceholder,
  dropParentId,
  isDocumentKind,
  isSectionOpen,
  kindIcon,
  kindIconClass,
  rootKey,
  rootOf,
  toggleExpanded,
  toggleSection,
} from "@weaveforge/wasm";
import {
  writeExpanded,
  writeSections,
  type ExplorerSection,
} from "../application/parts";
import { rowMenuIds, type RowMenuId } from "../application/explorer-row-menu";
import { linksHereLabel } from "../application/relink";
import {
  explorerEmptyAction,
  nextTypeAheadBuffer,
  typeAheadTarget,
} from "../application/explorer-panel-state";
import { openContextMenu } from "@/components/context-menu-store";
import type { MenuItem } from "@/components/menu";
import { showToast } from "@/lib/toast";
import { EXPLORER_ROW_METRICS, EXPLORER_ROW_PX } from "./explorer-window-constants";
import { findRow, useExplorerWindow } from "./use-explorer-window";
import { useExplorerExpansion } from "./use-explorer-expansion";
import type { TreeNodeKind, VisibleRow, WorkspaceTreeNode } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import {
  DraftIcon,
  HideGlyph,
  InlineTitle,
  RefreshGlyph,
} from "./explorer-glyphs";
import { copyText, isMacPlatform } from "@/lib/parts";
import { FoldButton } from "@/components/controls";
import { Button, CloseButton, IconButton } from "@/components/button";

/** The "new in here" hover actions on a row, in the order they show. */
/** The MIME type explorer rows drag as. */
const EXPLORER_DRAG_TYPE = "application/x-weaveforge-node";

const NEW_HERE: { kind: CreateKind; label: string; icon: React.ReactNode }[] = [
  { kind: "note", label: "New note here", icon: <NavIcon name="notes" /> },
  { kind: "canvas", label: "New page here", icon: <NavIcon name="canvas" /> },
  { kind: "section", label: "New section here", icon: <NavIcon name="doc" /> },
  { kind: "folder", label: "New folder here", icon: <FolderIcon /> },
];

export interface ExplorerSelection {
  kind: TreeNodeKind;
  id: string;
}

/** One row plus the position it sits at in the panel's single flat list. */
interface PaintedRow extends VisibleRow {
  index: number;
}

/**
 * The left panel: the workspace as a stack of sections.
 *
 * Three sections — Files, Reading lists, Outline — the way VS Code stacks
 * Explorer / Outline / Timeline: each with its own header, its own collapse and
 * its own data source. Files is the mirror folder; Reading lists is a view over
 * the *same* papers and notes seen through the lists they belong to, which is
 * why the same document can appear in both without either being a copy.
 *
 * Rows are painted from a flattened list rather than by recursing in JSX, so
 * arrow-key navigation is "the next row" instead of a tree walk, and a single
 * roving tabindex keeps the whole panel one tab stop. There is no Unicode
 * glyph left in this file: every mark is an SVG on the app's 24 grid, at the
 * stroke weight of the set it belongs to.
 */
export function ExplorerPanel({
  sections,
  activeKey,
  activeDoc,
  onOpen,
  onStartNote,
  onRelease,
  renameRequest,
  draft,
  onDraft,
  onCreate,
  onRename,
  onMove,
  onOpenSplit,
  onDuplicate,
  onDelete,
  onHide,
  onRefresh,
  gitStatus,
  listNames,
  linksHere,
}: {
  sections: readonly ExplorerSection[];
  /** The document currently focused in a pane, highlighted here. */
  activeKey?: string;
  /** The same document, with its parent: where a "new file" from the head lands. */
  activeDoc?: { kind: string; id: string; parentId?: string };
  /** Bumped by `F2`: rename the active document's row. */
  renameRequest?: number;
  onOpen: (selection: ExplorerSelection) => void;
  /** Offered on a paper that has no note yet. */
  onStartNote?: (paperId: string) => void;
  /**
   * A row that is not a document — an Outline heading. It scrolls rather than
   * opening, and this is the only thing the panel does with it.
   */
  onRelease?: (node: WorkspaceTreeNode) => void;
  /**
   * The draft row on screen, if any. The screen owns it so `⌘N` can start
   * one; the panel starts them from its head and its row buttons the same way.
   */
  draft?: Draft | null;
  onDraft?: (draft: Draft | null) => void;
  /** Enter on a draft row. Rejects with the use case's message on a bad title. */
  onCreate?: (draft: Draft, title: string) => Promise<void>;
  /** Enter on a row being renamed. Rejects likewise. */
  onRename?: (node: WorkspaceTreeNode, title: string) => Promise<void>;
  /** A row dropped on another: `parentId` is `null` for a drop on the root. */
  onMove?: (node: WorkspaceTreeNode, parentId: string | null) => Promise<void>;
  /** Opens a document beside the focused pane. */
  onOpenSplit?: (node: WorkspaceTreeNode) => void;
  /** Copies a note, opened beside. */
  onDuplicate?: (node: WorkspaceTreeNode) => void;
  /** Deletes a note, with an Undo toast. */
  onDelete?: (node: WorkspaceTreeNode) => void;
  /** Puts the panel away; `⌘B` brings it back. */
  onHide?: () => void;
  onRefresh?: () => void;
  /** `M` / `U` ticks, keyed by tree key. Absent where git is not watching. */
  gitStatus?: ReadonlyMap<string, string>;
  /** Which lists a document belongs to, for the "N lists" hint. */
  listNames?: ReadonlyMap<string, string[]>;
  /** How many notes link to a row, said beside its rename box. */
  linksHere?: (node: WorkspaceTreeNode) => number;
}) {
  const { expanded, setExpanded, openSections, setOpenSections } = useExplorerExpansion(sections);
  const [query, setQuery] = useState("");
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const { bodyRef, views, focusOncePainted } = useExplorerWindow(listRef);
  /** The row whose label is a text box, and what its last attempt said. */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ key: string; message: string } | null>(null);
  /** The row a drag is over and may drop on. */
  const [dropKey, setDropKey] = useState<string | null>(null);
  /** The letters typed on a focused row, and when the last one came. */
  const typeAhead = useRef({ buffer: "", at: 0 });
  // The filter narrows every section at once and opens whatever it matched.
  const filtered = useMemo(() => {
    const forced = new Set<string>();
    const byId = new Map<string, VisibleRow[]>();
    for (const section of sections) {
      const rows = readyCore().visibleRows(section.tree, expanded);
      const result = readyCore().filterRows(rows, query);
      for (const key of result.expand) forced.add(key);
      byId.set(section.id, result.rows);
    }
    return { byId, forced };
  }, [sections, expanded, query]);

  // A new note from the head lands in the open note's folder only when that
  // parent is a real folder.
  const folderIds = useMemo(() => readyCore().folderIdsOf(sections.flatMap((section) => section.tree)), [sections]);

  const effectiveExpanded = useMemo(
    () => (query.trim() ? new Set([...expanded, ...filtered.forced]) : expanded),
    [expanded, filtered.forced, query],
  );

  const persistExpanded = useCallback((next: ReadonlySet<string>) => {
    writeExpanded(typeof localStorage === "undefined" ? undefined : localStorage, next);
  }, []);

  const setOpen = useCallback(
    (key: string) => {
      // Persist outside the updater: React may run an updater twice.
      const next = toggleExpanded(expanded, key);
      setExpanded(next);
      persistExpanded(next);
    },
    [expanded, persistExpanded, setExpanded],
  );

  const nodeByKey = useMemo(() => {
    const map = new Map<string, WorkspaceTreeNode>();
    const walk = (node: WorkspaceTreeNode) => {
      map.set(node.key, node);
      for (const child of node.children) walk(child);
    };
    for (const section of sections) for (const root of section.tree) walk(root);
    return map;
  }, [sections]);

  // `F2` anywhere: the open document's row becomes a text box, its folders
  // opened so the box is on screen. A count, so each press starts it once.
  useEffect(() => {
    const node = renameRequest && activeKey ? nodeByKey.get(activeKey) : undefined;
    if (!node || !onRename || !canRename(node)) return;
    const path: string[] = [];
    const find = (n: WorkspaceTreeNode): boolean =>
      n.key === node.key || (n.children.some(find) && (path.push(n.key), true));
    for (const section of sections) section.tree.some(find);
    const missing = path.filter((key) => !expanded.has(key));
    if (missing.length > 0) {
      const next = new Set([...expanded, ...missing]);
      setExpanded(next);
      persistExpanded(next);
    }
    setProblem(null);
    setRenaming(node.key);
    // Only a new press starts it; the tree changing under a rename must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renameRequest]);

  /**
   * The key of the row a draft sits under. A note's parent is a note row;
   * `null` is the root row. Searched, because a key carries the kind and the
   * draft carries only the id.
   */
  const draftParentKey = useMemo(() => {
    if (!draft) return null;
    if (draft.parentId === null) return rootKey(draft.root);
    for (const node of nodeByKey.values()) {
      if (node.id === draft.parentId && rootOf(node) === draft.root) return node.key;
    }
    return rootKey(draft.root);
  }, [draft, nodeByKey]);

  // A draft's folder opens, or the draft would be typed into blind.
  useEffect(() => {
    if (!draftParentKey) return;
    setExpanded((current) => {
      if (current.has(draftParentKey)) return current;
      const next = toggleExpanded(current, draftParentKey);
      persistExpanded(next);
      return next;
    });
  }, [draftParentKey, persistExpanded, setExpanded]);

  const startDraft = useCallback(
    (kind: CreateKind, under?: WorkspaceTreeNode) => {
      setProblem(null);
      setRenaming(null);
      if (under) {
        const root = rootOf(under);
        if (!root) return;
        // The same question a drop asks: a new row lands where a dragged one
        // would, so the parent id comes from the same helper.
        onDraft?.({ kind, root, parentId: dropParentId(under) });
        return;
      }
      onDraft?.({ kind, ...creationTarget(kind, activeDoc, folderIds) });
    },
    [activeDoc, folderIds, onDraft],
  );

  const submitDraft = useCallback(
    async (title: string) => {
      if (!draft) return;
      if (!title.trim()) {
        onDraft?.(null);
        return;
      }
      try {
        await onCreate?.(draft, title.trim());
        setProblem(null);
        onDraft?.(null);
      } catch (error) {
        setProblem({ key: "draft", message: errorMessage(error) });
        // Rethrow so the name box reopens for a retry.
        throw error;
      }
    },
    [draft, onCreate, onDraft],
  );

  const submitRename = useCallback(
    async (node: WorkspaceTreeNode, title: string) => {
      if (!title.trim() || title.trim() === node.label) {
        setRenaming(null);
        return;
      }
      try {
        await onRename?.(node, title.trim());
        setProblem(null);
        setRenaming(null);
      } catch (error) {
        setProblem({ key: node.key, message: errorMessage(error) });
        // Rethrow so the name box reopens for a retry.
        throw error;
      }
    },
    [onRename],
  );

  /** The dragged row, read off the transfer; `null` when it is not ours. */
  const draggedFrom = (event: React.DragEvent): WorkspaceTreeNode | null => {
    const key = event.dataTransfer.getData(EXPLORER_DRAG_TYPE) || dragging.current;
    return key ? (nodeByKey.get(key) ?? null) : null;
  };
  // `getData` is empty during `dragover` in Chromium, so the key is kept here too.
  const dragging = useRef<string | null>(null);

  const onToggleSection = useCallback((id: string) => {
    setOpenSections((current) => {
      const next = toggleSection(current, id);
      writeSections(typeof localStorage === "undefined" ? undefined : localStorage, next);
      return next;
    });
  }, [setOpenSections]);

  const activate = useCallback(
    (node: WorkspaceTreeNode) => {
      // An Outline heading is not a document: it scrolls the pane rather than
      // opening a tab, which is the only thing that makes it useful.
      if (node.headingLevel !== undefined) {
        onRelease?.(node);
        return;
      }
      if (node.children.length > 0 || !isDocumentKind(node.kind) || node.folder) setOpen(node.key);
      if (node.id && isDocumentKind(node.kind) && !node.folder) onOpen({ kind: node.kind, id: node.id });
    },
    [onOpen, onRelease, setOpen],
  );

  // Focus follows the roving tabindex, so the browser scrolls the row into view
  // for us and screen readers announce the move.
  // Home, End and a climb can land on a row scrolled out of the painted window;
  // the focused row is always painted, so it is focused once it renders.
  const focusRow = useCallback((key: string) => {
    setFocusKey(key);
    const row = findRow(listRef.current, key);
    if (row) row.focus();
    else focusOncePainted(key);
  }, [focusOncePainted]);

  // One flat list across every open section is what makes an arrow key mean
  // "the next row" rather than "the next row in this section".
  const flat = useMemo<PaintedRow[]>(
    () =>
      sections
        .flatMap((section) =>
          isSectionOpen(openSections, section.id) ? (filtered.byId.get(section.id) ?? []) : [],
        )
        .map((row, index) => ({ ...row, index })),
    [sections, openSections, filtered.byId],
  );
  const flatByKey = useMemo(() => new Map(flat.map((row) => [row.node.key, row])), [flat]);

  const onKeyDown = (event: React.KeyboardEvent, row: PaintedRow) => {
    const { node } = row;
    const step = (delta: number) => {
      const next = flat[row.index + delta];
      if (!next) return;
      event.preventDefault();
      focusRow(next.node.key);
    };

    if (event.key === "ArrowDown") return step(1);
    if (event.key === "ArrowUp") return step(-1);
    if (event.key === "Home") {
      event.preventDefault();
      if (flat[0]) focusRow(flat[0].node.key);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      const last = flat[flat.length - 1];
      if (last) focusRow(last.node.key);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      if (node.children.length === 0) return;
      // Right on an open row moves into it, which is what makes a keyboard walk
      // down a deep tree feel like one gesture rather than open-then-descend.
      if (effectiveExpanded.has(node.key)) step(1);
      else setOpen(node.key);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (node.children.length > 0 && effectiveExpanded.has(node.key)) {
        setOpen(node.key);
        return;
      }
      // Otherwise climb: the nearest row above with a smaller indent.
      const depth = row.depth;
      for (let i = row.index - 1; i >= 0; i--) {
        if (flat[i]!.depth < depth) {
          focusRow(flat[i]!.node.key);
          return;
        }
      }
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(node);
      return;
    }
    if (
      event.key === "Delete" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.target === event.currentTarget &&
      canDelete(node)
    ) {
      event.preventDefault();
      onDelete?.(node);
      return;
    }
    // Type-ahead: letters jump to the next row whose name starts with them.
    // Only keys aimed at the row itself, never at a rename box inside it.
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.target === event.currentTarget
    ) {
      const now = Date.now();
      typeAhead.current = {
        buffer: nextTypeAheadBuffer(typeAhead.current.buffer, typeAhead.current.at, now, event.key.toLowerCase()),
        at: now,
      };
      const index = typeAheadTarget(
        flat.map((item) => item.node.label),
        row.index,
        typeAhead.current.buffer,
      );
      if (index !== null) {
        event.preventDefault();
        focusRow(flat[index]!.node.key);
      }
      return;
    }
    if (event.key === "F2" && canRename(node)) {
      event.preventDefault();
      setProblem(null);
      setRenaming(node.key);
    }
  };

  /** A vault note or ink page; a paper is vault-owned too but is not a page the vault page store removes or copies. */
  const isVaultNote = (node: WorkspaceTreeNode) => node.kind === "vault_page" || node.kind === "ink_page";

  /** A note with nothing under it that the vault owns: what the menu and the Delete key may delete. */
  const canDelete = (node: WorkspaceTreeNode) =>
    Boolean(onDelete) && Boolean(node.id) && isVaultNote(node) && node.children.length === 0 && canRename(node);

  /** The right-click menu of a row: the same actions its hover buttons and F2 start. */
  const rowMenu = (row: PaintedRow) => {
    const { node } = row;
    const labels: Record<RowMenuId, string> = {
      open: "Open",
      "open-split": "Open to the side",
      rename: "Rename",
      "new-note-here": "New note here",
      duplicate: "Duplicate",
      "move-to-top": "Move to top level",
      "copy-link": "Copy link",
      "copy-path": "Copy path",
      delete: "Delete",
    };
    // The parent is the nearest row above with a smaller indent, as ArrowLeft climbs.
    let parent: PaintedRow | undefined;
    for (let i = row.index - 1; i >= 0; i--) {
      if (flat[i]!.depth < row.depth) {
        parent = flat[i];
        break;
      }
    }
    const ids = rowMenuIds({
      document: isDocumentKind(node.kind) && !node.folder && Boolean(node.id),
      renamable: Boolean(onRename) && canRename(node),
      canCreateNote: Boolean(onDraft) && creatableUnder(node).includes("note"),
      splittable: Boolean(onOpenSplit),
      duplicable: Boolean(onDuplicate) && isVaultNote(node),
      nested:
        Boolean(onMove) &&
        canRename(node) &&
        parent !== undefined &&
        Boolean(parent.node.id) &&
        isDocumentKind(parent.node.kind),
      deletable: canDelete(node),
    });
    const run = (id: RowMenuId) => {
      if (id === "open") activate(node);
      if (id === "open-split") onOpenSplit?.(node);
      if (id === "duplicate") onDuplicate?.(node);
      if (id === "delete") onDelete?.(node);
      if (id === "move-to-top") void onMove?.(node, null).catch((e: unknown) => showToast(errorMessage(e)));
      if (id === "rename") {
        setProblem(null);
        setRenaming(node.key);
      }
      if (id === "new-note-here") startDraft("note", node);
      if (id === "copy-link") {
        void copyText(`[[${node.label}]]`).then((ok) => showToast(ok ? "Link copied" : "Could not copy the link"));
      }
      if (id === "copy-path") {
        void copyText(node.path).then((ok) => showToast(ok ? "Path copied" : "Could not copy the path"));
      }
    };
    return ids.flatMap((id): MenuItem[] =>
      id === "delete"
        ? [
            { id: "sep-delete", label: "", kind: "separator" as const },
            { id, label: labels[id], onSelect: () => run(id) },
          ]
        : [{ id, label: labels[id], onSelect: () => run(id) }],
    );
  };

  let visibleRows = 0;
  for (const rows of filtered.byId.values()) visibleRows += rows.length;
  const emptyAction = explorerEmptyAction(query, visibleRows);
  /** New note from the empty tree, or a note named after the filter. */
  const runEmptyAction = async () => {
    if (!emptyAction) return;
    if (emptyAction.kind === "new-note") {
      startDraft("note");
      return;
    }
    try {
      await onCreate?.({ kind: "note", ...creationTarget("note", activeDoc, folderIds) }, emptyAction.title);
    } catch (error) {
      showToast(errorMessage(error));
    }
  };

  const focused = flat.some((row) => row.node.key === focusKey)
    ? focusKey
    : (flat[0]?.node.key ?? null);

  // Rows that stay painted out of view: unmounting them would drop the tree's
  // focus, or the text of a rename or a draft being typed.
  const pinnedKeys = new Set(
    [focused, renaming, draft ? draftParentKey : null, problem?.key].filter(
      (key): key is string => Boolean(key),
    ),
  );

  return (
    <nav className="explorer-panel" aria-label="Workspace">
      {/* Head: the panel's name and its actions. 36px, with the filter on the
          row below it, so the panel reads as a titled surface rather than as a
          search box with a tree under it. */}
      <div className="explorer-head">
        <span className="explorer-title">Explorer</span>
        <div className="explorer-head-actions">
          {onDraft ? (
            <>
              <IconButton size="sm" label="New note" onClick={() => startDraft("note")}>
                <NavIcon name="notes" />
              </IconButton>
              <IconButton size="sm" label="New page" onClick={() => startDraft("canvas")}>
                <NavIcon name="canvas" />
              </IconButton>
              <IconButton size="sm" label="New folder" onClick={() => startDraft("folder")}>
                <FolderIcon />
              </IconButton>
            </>
          ) : null}
          {onHide ? (
            <IconButton size="sm" label="Hide explorer" tip={`Hide explorer (${readyCore().shortcutLabel("⌘B", isMacPlatform())})`} onClick={onHide}>
              <HideGlyph />
            </IconButton>
          ) : null}
          {onRefresh ? (
            <IconButton size="sm" label="Refresh" onClick={onRefresh}>
              <RefreshGlyph />
            </IconButton>
          ) : null}
        </div>
      </div>

      {/* The tree is the only navigation and had no way to search it: quick
          open covers documents, never folders or lists. This matches the label
          *and* the path, so `.list` narrows to lists. */}
      <div className="explorer-search">
        <input
          type="search"
          className="explorer-filter"
          placeholder="Filter files…"
          aria-label="Filter files"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
        {query ? (
          <span className="explorer-filter-clear">
            <CloseButton size="sm" label="Clear filter" onClick={() => setQuery("")} />
          </span>
        ) : null}
      </div>

      <div className="explorer-body" ref={bodyRef}>
        <ul className="explorer-tree" role="tree" ref={listRef}>
          {sections.map((section) => {
            const open = isSectionOpen(openSections, section.id);
            const rows = filtered.byId.get(section.id) ?? [];
            return (
              <li
                key={section.id}
                role="none"
                className={`explorer-section${open ? "" : " is-collapsed"}`}
              >
                <div className="explorer-section-head">
                  {/* The header *is* the collapse control. */}
                  <FoldButton
                    expanded={open}
                    aria-controls={`explorer-section-${section.id}`}
                    onClick={() => onToggleSection(section.id)}
                    count={rows.length > 0 ? rows.length : undefined}
                  >
                    <span className="explorer-section-title">{section.title}</span>
                  </FoldButton>
                </div>
                <ul
                  id={`explorer-section-${section.id}`}
                  className="explorer-section-rows"
                  role="group"
                  hidden={!open}
                  data-section-rows={section.id}
                >
                  {readyCore().rowSlots(
                    rows.length,
                    views?.[section.id] ?? null,
                    rows.flatMap((row, i) => (pinnedKeys.has(row.node.key) ? [i] : [])),
                    EXPLORER_ROW_METRICS,
                  ).map((slot, s) => {
                    if (slot.kind === "gap") {
                      return (
                        <li
                          key={`gap-${s}`}
                          role="none"
                          style={{ height: `${slot.rows * EXPLORER_ROW_PX}px` }}
                        />
                      );
                    }
                    const row = rows[slot.index]!;
                    const { node, depth } = row;
                    const painted = flatByKey.get(node.key);
                    const branch = node.children.length > 0;
                    const rowOpen = effectiveExpanded.has(node.key);
                    const lists = node.id ? listNames?.get(`${node.kind}:${node.id}`) : undefined;
                    const git = gitStatus?.get(node.key);
                    const tint = kindIconClass(node.kind, rowOpen);
                    const offered = onDraft ? creatableUnder(node) : [];
                    const rowProblem = problem?.key === node.key ? problem.message : null;
                    const draggable = Boolean(onMove) && canRename(node);
                    const title = [
                      node.path,
                      lists && lists.length > 0
                        ? `${lists.length} list${lists.length === 1 ? "" : "s"}: ${lists.join(", ")}`
                        : null,
                      node.inheritedFrom ? `Inherited from ${node.inheritedFrom}` : null,
                    ]
                      .filter(Boolean)
                      .join("\n");
                    return (
                      <li key={node.key} role="none">
                        <div
                          role="treeitem"
                          data-row-key={node.key}
                          aria-level={depth + 1}
                          aria-expanded={branch ? rowOpen : undefined}
                          aria-selected={node.key === activeKey}
                          aria-current={node.key === activeKey ? "true" : undefined}
                          tabIndex={node.key === focused ? 0 : -1}
                          title={title}
                          className={[
                            "explorer-row",
                            node.key === activeKey ? "is-active" : "",
                            node.isMember ? "is-member" : "",
                            node.inherited ? "is-inherited" : "",
                            rowOpen ? "is-open" : "",
                            dropKey === node.key ? "is-drop-target" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          style={{ paddingInlineStart: `${8 + depth * 16}px` }}
                          onClick={() => {
                            if (renaming === node.key) return;
                            setFocusKey(node.key);
                            activate(node);
                          }}
                          onKeyDown={(event) => painted && onKeyDown(event, painted)}
                          onContextMenu={(event) => {
                            if (renaming === node.key) return;
                            setFocusKey(node.key);
                            if (painted) openContextMenu(event, rowMenu(painted));
                          }}
                          draggable={draggable}
                          onDragStart={(event) => {
                            event.dataTransfer.setData(EXPLORER_DRAG_TYPE, node.key);
                            event.dataTransfer.effectAllowed = "move";
                            dragging.current = node.key;
                          }}
                          onDragEnd={() => {
                            dragging.current = null;
                            setDropKey(null);
                          }}
                          onDragOver={(event) => {
                            const source = draggedFrom(event);
                            if (!source || !canDrop(source, node)) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = "move";
                            if (dropKey !== node.key) setDropKey(node.key);
                          }}
                          onDragLeave={() => {
                            if (dropKey === node.key) setDropKey(null);
                          }}
                          onDrop={(event) => {
                            setDropKey(null);
                            const source = draggedFrom(event);
                            if (!source || !canDrop(source, node)) return;
                            event.preventDefault();
                            void onMove?.(source, dropParentId(node)).catch((error) =>
                              setProblem({ key: node.key, message: errorMessage(error) }),
                            );
                          }}
                        >
                          {/* One 1px rule per level, 5px inside each 16px step. */}
                          {Array.from({ length: depth }, (_, level) => (
                            <span
                              key={level}
                              className="explorer-guide"
                              aria-hidden="true"
                              style={{ insetInlineStart: `${8 + 16 * (level + 1) - 5}px` }}
                            />
                          ))}
                          <span className="explorer-twisty" aria-hidden="true">
                            {branch ? <ChevronIcon open={rowOpen} variant="expand" /> : null}
                          </span>
                          <span className={`explorer-icon${tint ? ` ${tint}` : ""}`} aria-hidden="true">
                            {!isDocumentKind(node.kind) || node.folder ? (
                              <FolderIcon />
                            ) : (
                              <NavIcon name={kindIcon(node.kind)} />
                            )}
                          </span>
                          {renaming === node.key ? (
                            <>
                              <InlineTitle
                                className="explorer-label"
                                initial={node.label}
                                placeholder="Title"
                                onSubmit={(title) => submitRename(node, title)}
                                onCancel={() => {
                                  setRenaming(null);
                                  setProblem(null);
                                }}
                              />
                              {(() => {
                                const hint = linksHereLabel(linksHere?.(node) ?? 0);
                                return hint ? <span className="explorer-links-here">{hint}</span> : null;
                              })()}
                            </>
                          ) : (
                            <span className="explorer-label" title={node.label}>{node.label}</span>
                          )}
                          {/* An Outline row says its heading level in mono. A
                              file row shows no suffix: its icon says the kind,
                              and the tab and breadcrumbs show the filename (DA-32). */}
                          {node.headingLevel !== undefined ? (
                            <span className="explorer-heading-level">H{node.headingLevel}</span>
                          ) : null}
                          {/* Membership is discoverable without opening the
                              second section. */}
                          {lists && lists.length > 0 ? (
                            <span className="explorer-in-lists">
                              {lists.length} list{lists.length === 1 ? "" : "s"}
                            </span>
                          ) : null}
                          {git ? (
                            <span
                              className={`explorer-git is-${git === "M" ? "modified" : "untracked"}`}
                              aria-label={git === "M" ? "Modified" : "Untracked"}
                            >
                              {git}
                            </span>
                          ) : null}
                          {/* Hover actions, VS Code's way: they sit on the
                              row they act on, so "new in here" needs no
                              question about where. */}
                          {(offered.length > 0 || (onRename && canRename(node))) && renaming !== node.key ? (
                            <span className="explorer-row-actions">
                              {NEW_HERE.filter((item) => offered.includes(item.kind)).map((item) => (
                                <IconButton
                                  key={item.kind}
                                  size="sm"
                                  label={item.label}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    startDraft(item.kind, node);
                                  }}
                                >
                                  {item.icon}
                                </IconButton>
                              ))}
                              {onRename && canRename(node) ? (
                                <IconButton
                                  size="sm"
                                  label="Rename"
                                  tip="Rename (F2)"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setProblem(null);
                                    setRenaming(node.key);
                                  }}
                                >
                                  <NavIcon name="pencil" />
                                </IconButton>
                              ) : null}
                            </span>
                          ) : null}
                          {node.missingNote && onStartNote && node.id ? (
                            <span className="explorer-start-note">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onStartNote(node.id!);
                                }}
                              >
                                Start note
                              </Button>
                            </span>
                          ) : null}
                        </div>
                        {rowProblem ? (
                          <div
                            className="explorer-problem"
                            role="alert"
                            style={{ paddingInlineStart: `${8 + (depth + 1) * 16}px` }}
                          >
                            {rowProblem}
                          </div>
                        ) : null}
                        {draft && draftParentKey === node.key ? (
                          <div
                            className="explorer-row is-draft"
                            style={{ paddingInlineStart: `${8 + (depth + 1) * 16}px` }}
                          >
                            <span className="explorer-twisty" aria-hidden="true" />
                            <span className="explorer-icon" aria-hidden="true">
                              <DraftIcon kind={draft.kind} />
                            </span>
                            <InlineTitle
                              className="explorer-label"
                              initial=""
                              placeholder={draftPlaceholder(draft.kind)}
                              onSubmit={submitDraft}
                              onCancel={() => {
                                setProblem(null);
                                onDraft?.(null);
                              }}
                            />
                          </div>
                        ) : null}
                        {draft && draftParentKey === node.key && problem?.key === "draft" ? (
                          <div
                            className="explorer-problem"
                            role="alert"
                            style={{ paddingInlineStart: `${8 + (depth + 2) * 16}px` }}
                          >
                            {problem.message}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                  {open && rows.length === 0 ? (
                    <li role="none" className="explorer-section-empty muted">
                      {query.trim() ? "No matches" : "Nothing here yet"}
                    </li>
                  ) : null}
                </ul>
              </li>
            );
          })}
        </ul>
        {emptyAction && onDraft && (emptyAction.kind === "new-note" || onCreate) ? (
          <Button variant="ghost" size="sm" onClick={() => void runEmptyAction()}>
            {emptyAction.kind === "new-note" ? "New note" : `Create '${emptyAction.title}'`}
          </Button>
        ) : null}
      </div>
    </nav>
  );
}

