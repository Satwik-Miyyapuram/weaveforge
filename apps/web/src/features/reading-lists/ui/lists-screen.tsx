"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useWhileShown } from "@/app/keep-alive";
import type {
  Paper,
  ReadingList,
  ReadingListItem,
  ReadingListLegacyLeftover,
  ReadingListTreeNode,
  VaultPage,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ScreenLoading } from "@/components/screen-loading";
import { usePinnedOwnerNames } from "@/features/sharing";
import { AddListForm } from "./add-list-form";
import { EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { readyCore } from "@/lib/rust-core";
import { ListNode, type ListTreeContext } from "./list-node";
import { runListAction } from "./run-list-action";
import { ListsRail, findListNode, pruneHiddenLists } from "./lists-rail";
import { useHiddenKeys } from "@/lib/toast/index";
import { useProject } from "@/features/projects";
import { projectScopedKey, usePersistedState } from "@/lib/hooks/parts";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { emptyArray, emptyMap } from "@/lib/parts";
import { usePinnedSharing } from "@/lib/hooks/use-pinned-sharing";
import type { ReadingListsScreenData } from "@/features/reading-lists/application/parts";
import { leftoverNoticeText } from "@/features/reading-lists/application/leftover-notice";
import { ScreenHead } from "@/components/screen-head";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { FormError } from "@/components/form-error";
import { useSubtreeItems } from "./use-subtree-items";
import { Button } from "@/components/button";
import { AddMenu, MoreMenu } from "@/components/header-actions";

type ListsViewData = ReadingListsScreenData & { ownerNames: Map<string, string> };

const fetchListItems = (ids: readonly string[]) => getContainer().readingLists.listItemsForLists(ids);

/**
 * Reading-lists screen. Renders the nested list hierarchy; each list shows its
 * member papers with an inline picker to add more. Presentation + view-state
 * only — all data access goes through the container.
 */
export function ListsScreen() {
  // A hidden kept screen keeps the URL it was last shown with.
  const searchParams = useWhileShown(useSearchParams());
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  // The parent "New sublist" pre-picks; empty for a top-level list.
  const [addParentId, setAddParentId] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const isSharedView = searchParams.get("shared") === "1";
  const focusFromUrl = searchParams.get("list");
  const appliedFocus = useRef<string | null>(null);

  const loadScreen = useCallback(async (): Promise<ListsViewData> => {
    const data = await getContainer().readingLists.loadScreenData();
    // Owner labels arrive separately — see usePinnedOwnerNames. Awaiting the
    // lab directory here delayed the whole screen by ~1.8s.
    return { ...data, ownerNames: emptyMap<string, string>() };
  }, []);

  const { data, loading, error: loadError, reload, setData } = useScreenData("lists", loadScreen);

  usePinnedOwnerNames(data, setData);

  useEffect(() => {
    setError(loadError);
  }, [loadError]);

  const allTree = data?.tree ?? emptyArray<ReadingListTreeNode>();
  const allFlat = data?.lists ?? emptyArray<ReadingList>();
  const hiddenKeys = useHiddenKeys();
  const { tree, flat } = useMemo(() => {
    const pruned = pruneHiddenLists(allTree, hiddenKeys);
    if (pruned.hiddenIds.size === 0) return { tree: allTree, flat: allFlat };
    return { tree: pruned.tree, flat: allFlat.filter((l) => !pruned.hiddenIds.has(l.id)) };
  }, [allTree, allFlat, hiddenKeys]);
  const papers = data?.papers ?? emptyArray<Paper>();
  const notes = data?.notes ?? emptyArray<VaultPage>();
  const unreadable = data?.unreadablePaths ?? emptyArray<string>();
  const leftovers = data?.legacyLeftovers ?? emptyArray<ReadingListLegacyLeftover>();
  const pinnedSharedBy = data?.pinnedSharedBy ?? emptyMap<string, string>();
  const listCanComment = data?.listCanComment ?? emptyMap<string, boolean>();
  const ownerNames = data?.ownerNames ?? emptyMap<string, string>();

  const ownedIds = useMemo(
    () => new Set(readyCore().collectListIds(tree)),
    [tree],
  );

  const pinnedLists = useMemo(
    () => flat.filter((l) => pinnedSharedBy.has(l.id) && !ownedIds.has(l.id)),
    [flat, pinnedSharedBy, ownedIds],
  );

  const load = useCallback(async () => {
    setError(null);
    await reload();
    setRefresh((n) => n + 1);
  }, [reload]);

  useEffect(() => {
    if (!focusFromUrl) {
      appliedFocus.current = null;
      return;
    }
    if (appliedFocus.current === focusFromUrl) return;
    if (flat.some((l) => l.id === focusFromUrl)) {
      appliedFocus.current = focusFromUrl;
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(focusFromUrl);
        return next;
      });
      requestAnimationFrame(() => {
        document.getElementById(`list-${focusFromUrl}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    if (isSharedView || pinnedSharedBy.has(focusFromUrl)) {
      // A shared list is not in the owned data: fetch it, unless the link
      // changed meanwhile. A failed fetch is shown, so the link never just
      // silently fails to focus.
      let cancelled = false;
      void runListAction(async () => {
        const l = await getContainer().readingLists.getList(focusFromUrl);
        if (cancelled || !l) return;
        appliedFocus.current = focusFromUrl;
        setData((prev) =>
          prev && !prev.lists.some((x) => x.id === l.id)
            ? { ...prev, lists: [...prev.lists, l] }
            : prev,
        );
        setCollapsed((prev) => {
          const next = new Set(prev);
          next.delete(focusFromUrl);
          return next;
        });
        requestAnimationFrame(() => {
          document.getElementById(`list-${focusFromUrl}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      }, (message) => {
        if (message && !cancelled) setError(message);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [focusFromUrl, flat, isSharedView, pinnedSharedBy, setData]);

  const { isReadOnly: isReadOnlyList, sharedOwnerName, isPinned: isPinnedList } = usePinnedSharing({ isSharedView, pinnedSharedBy, ownerNames });

  // Two panes: the rail picks one list, the right pane shows it and its sublists.
  // A list id belongs to one project: each project remembers its own pick.
  const projectId = useProject().current?.id;
  const [storedSelected, setSelected] = usePersistedState<string>(projectScopedKey("thesis.lists.selected", projectId), "");
  // A phone shows the rail or one opened list, never both (mock B).
  const [detailOpen, setDetailOpen] = useState(false);
  const openList = useCallback((id: string) => { setSelected(id); setDetailOpen(true); }, [setSelected]);
  const [search, setSearch] = useState("");
  const match = useScreenSearch(search, "list");
  const railTree = useMemo(() => {
    if (!search.trim()) return tree;
    const hits = new Set(match(flat, (l) => l.id, (l) => l.name).map((l) => l.id));
    return matchTree(tree, hits);
  }, [tree, flat, search, match]);
  const railPinned = useMemo(() => match(pinnedLists, (l) => l.id, (l) => l.name), [pinnedLists, match]);
  useEffect(() => {
    if (focusFromUrl) setSelected(focusFromUrl);
  }, [focusFromUrl, setSelected]);
  const selectedNode = useMemo((): ReadingListTreeNode | null => {
    const pick = (id: string): ReadingListTreeNode | null => {
      if (!id) return null;
      const inTree = findListNode(tree, id);
      if (inTree) return inTree;
      const pinned = pinnedLists.find((l) => l.id === id) ?? (id === focusFromUrl ? flat.find((l) => l.id === id) : undefined);
      return pinned ? { list: pinned, children: [] } : null;
    };
    return (
      pick(storedSelected) ??
      tree[0] ??
      (pinnedLists[0] ? { list: pinnedLists[0], children: [] } : null)
    );
  }, [storedSelected, tree, pinnedLists, flat, focusFromUrl]);


  // One fetch for the shown subtree's items, not one per list node (36-08).
  const { itemsByList, error: itemsError, retry: retryItems } = useSubtreeItems(selectedNode, refresh, fetchListItems);

  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const paperTitles = useMemo(() => new Map(papers.map((p) => [p.id, p.title])), [papers]);
  const noteTitles = useMemo(() => new Map(notes.map((n) => [n.id, n.title])), [notes]);
  const listNames = useMemo(() => new Map(flat.map((l) => [l.id, l.name])), [flat]);

  const toggleCollapsed = useCallback((listId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(listId)) next.delete(listId);
      else next.add(listId);
      return next;
    });
  }, []);

  const treeContext: ListTreeContext = {
    papers,
    notes,
    paperTitles,
    noteTitles,
    listNames,
    itemsByList,
    collapsedSet: collapsed,
    onToggleCollapse: toggleCollapsed,
    onChanged: bump,
    onReload: load,
  };

  if (loading) {
    return <ScreenLoading status="Loading reading lists…" />;
  }

  return (
    <section className={detailOpen ? "screen lists-screen is-detail" : "screen lists-screen"}>
      <div className="lists-phone-back">
        <Button variant="ghost" size="sm" onClick={() => setDetailOpen(false)}>
          ‹ Lists
        </Button>
      </div>
      <ScreenHead
        title={detailOpen ? "Lists" : undefined}
        phoneTitle={detailOpen ? selectedNode?.list.name : undefined}
        eyebrow={listsEyebrow(flat)}
        search={flat.length > 0 ? { value: search, onChange: setSearch, label: "Search lists" } : undefined}
      >
        <AddMenu
          label="New list"
          items={[
            { id: "list", label: "New list", onSelect: () => { setAddParentId(""); setAddOpen(true); } },
            {
              id: "sublist",
              label: "New sublist",
              // Only an own list can take a sublist; a shared one is read-only.
              disabled: !selectedNode || !flat.some((l) => l.id === selectedNode.list.id),
              onSelect: () => { setAddParentId(selectedNode?.list.id ?? ""); setAddOpen(true); },
            },
          ]}
        />
        <MoreMenu
          items={[
            {
              id: "collapse",
              label: "Collapse all",
              disabled: !selectedNode?.children.length,
              onSelect: () => selectedNode && setCollapsed(new Set(readyCore().collectListIds(selectedNode.children))),
            },
            {
              id: "expand",
              label: "Expand all",
              disabled: !selectedNode?.children.length,
              onSelect: () => setCollapsed(new Set()),
            },
          ]}
        />
      </ScreenHead>

      {addOpen && (
        <Modal title="New list" onClose={() => setAddOpen(false)}>
          <AddListForm parents={flat} defaultParentId={addParentId} onAdded={() => { setAddOpen(false); void load(); }} />
        </Modal>
      )}

      {error && <FormError>{error}</FormError>}
      {unreadable.length > 0 && (
        <p role="status" className="lists-screen__notice">
          {unreadable.length === 1 ? "One paper or note has" : `${unreadable.length} papers or notes have`} a list
          membership this app cannot read, so {unreadable.length === 1 ? "it is" : "they are"} left out of its lists:{" "}
          {unreadable.map((p) => p.slice(p.lastIndexOf("/") + 1)).join(", ")}.
        </p>
      )}
      {leftovers.length > 0 && (
        <p role="status" className="lists-screen__notice">
          {leftoverNoticeText(leftovers, (id) => allFlat.find((x) => x.id === id)?.name ?? id)}
        </p>
      )}
      {!loadError && tree.length === 0 && pinnedLists.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="list" />}
          title="No reading lists yet"
          body="A reading list is how a pile of papers becomes an argument: group them by theme, nest the groups, and keep the reason each one is there. It is a view over your papers, not a second copy of them."
          action={
            <Button variant="primary" onClick={() => { setAddParentId(""); setAddOpen(true); }}>
              New list
            </Button>
          }
        />
      )}

      {/* An error is shown above the panes, never instead of them (P2-179). */}
      {selectedNode && (
        <div className="lists-two-pane">
          <ListsRail
            tree={railTree}
            pinned={railPinned}
            selectedId={selectedNode.list.id}
            onSelect={openList}
          />
          <div className="card list-tree-panel">
            {itemsError && (
              <FormError>
                Could not load this list&apos;s items: {itemsError}{" "}
                <Button variant="link" onClick={retryItems}>Retry</Button>
              </FormError>
            )}
            <ul className="list-tree-root">
              <ListNode
                {...treeContext}
                key={selectedNode.list.id}
                node={selectedNode}
                depth={0}
                isCollapsed={false}
                readOnly={isReadOnlyList(selectedNode.list.id) || !ownedIds.has(selectedNode.list.id)}
                isPinned={isPinnedList(selectedNode.list.id)}
                sharedByName={sharedOwnerName(selectedNode.list.id)}
                canComment={listCanComment.get(selectedNode.list.id) ?? false}
              />
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

/** Lists the search found, with their whole subtree, plus the parents leading to them. */
function matchTree(nodes: readonly ReadingListTreeNode[], hits: ReadonlySet<string>): ReadingListTreeNode[] {
  return nodes.flatMap((n) => {
    if (hits.has(n.list.id)) return [n];
    const children = matchTree(n.children, hits);
    return children.length ? [{ ...n, children }] : [];
  });
}

/** "2 lists · 1 sublist": the count the brutal themes set over the title. */
function listsEyebrow(lists: ReadingList[]): string | undefined {
  if (lists.length === 0) return undefined;
  const sub = lists.filter((l) => l.parentId).length;
  const top = lists.length - sub;
  const parts = [`${top} ${top === 1 ? "list" : "lists"}`];
  if (sub > 0) parts.push(`${sub} ${sub === 1 ? "sublist" : "sublists"}`);
  return parts.join(" · ");
}
