"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { GraphExperimentEntry, Paper, PaperRelation, ReadingList, ReportSection, VaultPage } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ScreenHead } from "@/components/screen-head";
import { ScreenLoading } from "@/components/screen-loading";
import { useProject } from "@/features/projects";
import { AddEdgeForm } from "./add-edge-form";
import { BraveGraphWarning } from "./brave-graph-warning";
import { GraphCanvas } from "./graph-canvas";
import type { GNode } from "@weaveforge/wasm";
import { SlidersIcon } from "@/components/view-icons";
import { Chip } from "@/components/controls";
import { Select } from "@/components/select";
import { ClearFiltersButton, EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { GraphLegend, GraphLegendChips } from "./graph-legend";
import { GraphSettingsDrawer } from "./graph-settings-drawer";
import { GraphSidePanel } from "./graph-side-panel";
import { useHiddenKeys } from "@/lib/toast/index";
import { relationKey } from "./remove-relation";
import { isOfflineBuild } from "@/deployment/build-target";
import { useGraphPersistedState } from "../application/use-graph-persisted-state";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { emptyArray, emptyMap } from "@/lib/parts";
import type { GraphScreenData } from "@/container/facades";
import { formatError } from "@/lib/format-error";
import { FormError } from "@/components/form-error";
import { Button, IconButton } from "@/components/button";
import { MoreMenu } from "@/components/header-actions";
import { readyCore } from "@/lib/rust-core";

/** Graph screen — data loading, view-state, and child presentation components. */
export function GraphScreen() {
  const { current: project } = useProject();
  const router = useRouter();
  const {
    settings,
    patchSettings,
    selectedLists,
    setSelectedLists,
    selectedTags,
    setSelectedTags,
    localSeed,
    setLocalSeed,
    localDepth,
    setLocalDepth,
    pinned,
    setPinned,
    handlePinToggle,
    resetLocalGraph: resetPersistedLocalGraph,
    error: settingsError,
  } = useGraphPersistedState(project?.id);
  const loadScreen = useCallback(
    (): Promise<GraphScreenData> => getContainer().graph.loadScreenData(),
    [],
  );

  const { data, loading, error: loadError, reload: load } = useScreenData("graph", loadScreen);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(loadError ?? settingsError);
  }, [loadError, settingsError]);

  const papers = data?.papers ?? emptyArray<Paper>();
  const notes = data?.notes ?? emptyArray<VaultPage>();
  const sections = data?.sections ?? emptyArray<ReportSection>();
  const allEdges = data?.relations ?? emptyArray<PaperRelation>();
  // A deleted relation leaves the graph while its Undo toast shows (D-07).
  const hiddenKeys = useHiddenKeys();
  const edges = useMemo(() => allEdges.filter((e) => !hiddenKeys.has(relationKey(e.id))), [allEdges, hiddenKeys]);
  const lists = data?.lists ?? emptyArray<ReadingList>();
  const membership = data?.membership ?? emptyMap<string, Set<string>>();
  const experiments = data?.experiments ?? emptyArray<GraphExperimentEntry>();
  const [linking, setLinking] = useState(false);
  const [linkMsg, setLinkMsg] = useState<string | null>(null);
  const [focus, setFocus] = useState(false);
  /** Bumped by the phone's Fit button; the canvas re-frames the whole graph. */
  const [fitRequest, setFitRequest] = useState(0);
  // The bar's Papers / Notes chips: which kinds the canvas draws (view only, not saved).
  const [showPapers, setShowPapers] = useState(true);
  const [showNotes, setShowNotes] = useState(true);
  const [composeOpen, setComposeOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [selectedConcept, setSelectedConcept] = useState<string | null>(null);
  const [tagToPapers, setTagToPapers] = useState<Map<string, string[]>>(new Map());
  const [tagToNotes, setTagToNotes] = useState<Map<string, string[]>>(new Map());

  useEffect(() => {
    if (!focus) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [focus]);

  const allTags = useMemo(
    () => readyCore().graphTagNames(papers, notes, lists, settings.includeListsAsConcepts !== false),
    [papers, notes, lists, settings.includeListsAsConcepts],
  );

  const visiblePapers = useMemo(() => {
    if (!showPapers) return emptyArray<Paper>();
    if (selectedLists.length === 0 && selectedTags.length === 0) return papers;
    const allowed = new Set<string>();
    for (const listId of selectedLists) membership.get(listId)?.forEach((pid) => allowed.add(pid));
    return papers.filter(
      (p) =>
        (selectedLists.length === 0 || allowed.has(p.id)) &&
        (selectedTags.length === 0 || selectedTags.some((t) => p.tags.includes(t))),
    );
  }, [papers, selectedLists, selectedTags, membership, showPapers]);

  const visibleEdges = useMemo(() => {
    const shown = new Set(visiblePapers.map((p) => p.id));
    return edges.filter((e) => shown.has(e.fromPaper) && shown.has(e.toPaper));
  }, [edges, visiblePapers]);

  const visibleNotes = useMemo(
    () => (!showNotes ? emptyArray<VaultPage>() : selectedTags.length === 0 ? notes : readyCore().notesTagged(notes, selectedTags).map((i) => notes[i]!)),
    [notes, selectedTags, showNotes],
  );

  const hasGraphItems = papers.length > 0 || notes.length > 0 || sections.length > 0;
  const hasVisibleItems = visiblePapers.length > 0 || visibleNotes.length > 0 || sections.length > 0;

  const activeFilters = readyCore().graphFilterCount(selectedTags, selectedLists, settings);
  const selectedPaper = selectedPaperId ? papers.find((p) => p.id === selectedPaperId) ?? null : null;
  const selectedNote = selectedNoteId ? notes.find((n) => n.id === selectedNoteId) ?? null : null;
  const selectedSection = selectedSectionId
    ? sections.find((s) => s.id === selectedSectionId) ?? null
    : null;

  async function autoLink() {
    setLinking(true);
    setLinkMsg(null);
    setError(null);
    try {
      const { created } = await getContainer().graph.linkCitations.forAll(papers);
      setLinkMsg(
        created.length > 0
          ? `Added ${created.length} citation edge${created.length === 1 ? "" : "s"}.`
          : "No new citation edges found among your papers.",
      );
      await load();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setLinking(false);
    }
  }

  function handleNodeClick(node: GNode) {
    if (node.kind === "tag") {
      const name = node.tagName ?? node.id.replace(/^tag:/, "").replace(/^list:/, "");
      setSelectedConcept(name);
      setSelectedPaperId(null);
      setSelectedNoteId(null);
      setSelectedSectionId(null);
      setLocalSeed(node.id);
      return;
    }
    /**
     * A run opens its own detail screen rather than a panel here.
     *
     * Every other node has a side panel because the graph *is* where that
     * document is read — a paper's abstract, a note's body. A run's detail is a
     * screen of its own (metrics, config, figures, git chips), it already
     * exists, and rebuilding a reduced copy in a 320px panel would be a second
     * answer to "what is this run" that drifts from the first. So the click
     * leaves the graph, and `localSeed` is deliberately *not* set: seeding the
     * local subgraph on a node the reader is navigating away from would change
     * the view they come back to.
     */
    if (node.kind === "experiment") {
      router.push(readyCore().experimentHref(node.experimentId ?? node.id, isOfflineBuild()));
      return;
    }
    if (node.kind === "report" || node.sectionId) {
      const sectionId = node.sectionId ?? node.id;
      setSelectedSectionId(sectionId);
      setSelectedPaperId(null);
      setSelectedNoteId(null);
      setSelectedConcept(null);
      setLocalSeed(sectionId);
      return;
    }
    if (node.kind === "note" || node.noteId) {
      const noteId = node.noteId ?? node.id;
      setSelectedNoteId(noteId);
      setSelectedPaperId(null);
      setSelectedSectionId(null);
      setSelectedConcept(null);
      setLocalSeed(noteId);
      return;
    }
    if (node.kind === "paper" || node.paperId || !node.id.startsWith("tag:")) {
      selectPaper(node.paperId ?? node.id);
    }
  }

  function selectPaper(paperId: string) {
    setSelectedPaperId(paperId);
    setSelectedNoteId(null);
    setSelectedSectionId(null);
    setSelectedConcept(null);
    setLocalSeed(paperId);
  }

  function resetLocalGraph() {
    resetPersistedLocalGraph();
    setSelectedPaperId(null);
    setSelectedNoteId(null);
    setSelectedSectionId(null);
    setSelectedConcept(null);
  }

  function exportVisiblePapers() {
    const lines = visiblePapers.map((p) => `- ${p.title} (${p.status})`);
    const blob = new Blob([`# Graph export\n\n${lines.join("\n")}\n`], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "graph-papers.md";
    a.click();
    URL.revokeObjectURL(url);
  }

  const canvas = !loading && hasVisibleItems ? (
    <GraphCanvas
      papers={visiblePapers}
      notes={visibleNotes}
      sections={sections}
      relations={visibleEdges}
      experiments={experiments}
      settings={settings}
      membership={membership}
      lists={lists}
      fill={focus}
      fitRequest={fitRequest}
      localSeed={localSeed}
      localDepth={localDepth}
      pinned={pinned}
      onPinToggle={handlePinToggle}
      onNodeClick={handleNodeClick}
      onTagToPapers={setTagToPapers}
      onTagToNotes={setTagToNotes}
      onRefresh={load}
      projectId={project?.id}
      onShowUnlinked={() => patchSettings({ hideOrphans: false })}
    />
  ) : null;

  const itemCount = visiblePapers.length + visibleNotes.length;
  const header = (
    <ScreenHead
      className={focus ? "graph-head graph-focus-head" : "graph-head"}
      eyebrow={`${itemCount} ${itemCount === 1 ? "item" : "items"} · ${visibleEdges.length} ${visibleEdges.length === 1 ? "link" : "links"}`}
      search={
        !loading && hasVisibleItems
          ? { value: settings.searchQuery, onChange: (searchQuery) => patchSettings({ searchQuery }), label: "Find node" }
          : undefined
      }
    >
      {/* The graph has no `+` (design rules §2): both ways to link sit in ⋯. */}
      <MoreMenu
        items={[
          {
            id: "focus",
            label: "Focus",
            disabled: !canvas,
            onSelect: () => setFocus(true),
          },
          {
            id: "link",
            label: linking ? "Linking…" : "Link papers",
            disabled: linking || papers.length < 2,
            title: papers.length < 2 ? "Add at least two papers to link them" : undefined,
            onSelect: () => setComposeOpen(true),
          },
          {
            id: "auto-link",
            label: "Auto-link citations",
            disabled: linking || papers.length === 0,
            title: "Create citation links from paper bibliographies",
            onSelect: () => void autoLink(),
          },
        ]}
      />
    </ScreenHead>
  );

  const settingsDrawer = (
    <GraphSettingsDrawer
      open={drawerOpen}
      onClose={() => setDrawerOpen(false)}
      settings={settings}
      onChange={patchSettings}
      allTags={allTags}
      lists={lists}
      selectedTags={selectedTags}
      selectedLists={selectedLists}
      onTagsChange={setSelectedTags}
      onListsChange={setSelectedLists}
      localSeed={localSeed}
      localDepth={localDepth}
      onLocalDepthChange={setLocalDepth}
      onResetLocal={resetLocalGraph}
      pinnedCount={pinned.size}
      onUnpinAll={() => setPinned(new Map())}
      onExport={exportVisiblePapers}
    />
  );

  const localBanner = localSeed ? (
    <div className="graph-local-banner">
      <span>Local graph · depth {localDepth}</span>
      <Button variant="link" onClick={resetLocalGraph}>
        Show all
      </Button>
    </div>
  ) : null;

  const settingsButton = (
    <span className="graph-settings-toggle">
    <IconButton
      label="Graph settings"
      aria-pressed={drawerOpen}
      onClick={() => setDrawerOpen((v) => !v)}
    >
      <SlidersIcon />
      <span className="graph-settings-label">Filters</span>
      {activeFilters > 0 && (
        <span className="graph-settings-count" aria-hidden>
          {activeFilters}
        </span>
      )}
    </IconButton>
    </span>
  );

  const graphView = hasGraphItems ? (
    <div className={`graph-stage${canvas ? "" : " graph-stage--empty"}`}>
      {!focus && (
        <div className="graph-stage-bar">
          <div className="graph-kind-chips" role="group" aria-label="Show">
            <Chip pressed={showPapers} onClick={() => setShowPapers((v) => !v)}>Papers</Chip>
            <Chip pressed={showNotes} onClick={() => setShowNotes((v) => !v)}>Notes</Chip>
            <Chip pressed={settings.showConcepts} onClick={() => patchSettings({ showConcepts: !settings.showConcepts })}>Tags</Chip>
          </div>
          <div className="graph-kind-chips" role="group" aria-label="Scope">
            <Chip pressed={!!localSeed} disabled={!localSeed} onClick={() => undefined}>Local</Chip>
            <Chip pressed={!localSeed} onClick={resetLocalGraph}>All</Chip>
          </div>
          <Select
            className="graph-depth-select"
            value={String(localDepth)}
            onChange={(e) => setLocalDepth(Number(e.target.value))}
            aria-label="Depth"
          >
            {[1, 2, 3].map((d) => <option key={d} value={d}>Depth {d}</option>)}
          </Select>
          {/* Phones (mock B): Find node and Fit sit in the card instead of the chips. */}
          <span className="graph-find-row">
            <input
              className="search-input"
              type="search"
              value={settings.searchQuery}
              onChange={(e) => patchSettings({ searchQuery: e.target.value })}
              placeholder="Find node"
              aria-label="Find node"
            />
            <Button onClick={() => setFitRequest((n) => n + 1)}>Fit</Button>
          </span>
          {settingsButton}
        </div>
      )}
      {localBanner}
      {canvas}
      {canvas && !focus && <GraphLegendChips settings={settings} />}
    </div>
  ) : null;

  /**
   * The run-down below the canvas: legend, then settings, then the panel.
   *
   * This exists as its own block, rather than living inside `graph-stage`, so
   * that a narrow window can put it *under* the graph in the document order it
   * is read in. Inside the stage every one of these was absolutely positioned
   * against the canvas — which is right on a wide screen, where they float over
   * it and cost no height, and wrong on a phone, where a 300px panel anchored to
   * the canvas covers most of the graph it is describing and cannot be scrolled
   * away from. Outside the stage they are ordinary blocks on a phone and
   * positioned again at the desktop breakpoint, so the wide layout is unchanged.
   *
   * `settingsDrawer` is placed **here and only here**. Above the breakpoint
   * `.graph-below` is `display: contents`, so the panel is a direct child of the
   * screen for layout purposes and its own `position: fixed` makes it the drawer
   * it has always been; below it, the same element is an ordinary block in this
   * column. One render, one set of ids, and the position is a stylesheet
   * decision rather than a `matchMedia` guess that could disagree with the CSS.
   */
  const graphBelow = canvas ? (
    <div className="graph-below">
      {settingsDrawer}
      {(selectedPaper || selectedNote || selectedSection || selectedConcept) && (
        <GraphSidePanel
          paper={selectedPaper}
          note={selectedNote}
          section={selectedSection}
          conceptName={selectedConcept}
          papers={visiblePapers}
          notes={visibleNotes}
          relations={visibleEdges}
          tagToPapers={tagToPapers}
          tagToNotes={tagToNotes}
          onClose={() => {
            setSelectedPaperId(null);
            setSelectedNoteId(null);
            setSelectedSectionId(null);
            setSelectedConcept(null);
          }}
          onRefresh={load}
          onSelectPaper={selectPaper}
          onSelectNote={(id) => {
            setSelectedNoteId(id);
            setSelectedPaperId(null);
            setSelectedSectionId(null);
            setSelectedConcept(null);
            setLocalSeed(id);
          }}
          onSelectConcept={(name) => {
            setSelectedConcept(name);
            setSelectedPaperId(null);
            setSelectedNoteId(null);
            setSelectedSectionId(null);
            setLocalSeed(`tag:${name}`);
          }}
        />
      )}
    </div>
  ) : null;

  const addEdgeModal = composeOpen && (
    <Modal title="Link papers" onClose={() => setComposeOpen(false)}>
      <AddEdgeForm
        papers={papers}
        onAdded={(paperId) => {
          void load();
          selectPaper(paperId);
        }}
        onClose={() => setComposeOpen(false)} />
    </Modal>
  );

  if (loading) {
    return <ScreenLoading status="Loading citation graph…" />;
  }

  if (focus) {
    return (
      <div className="graph-focus">
        <div className="graph-focus-bar">
          <div className="graph-focus-bar__row">
            {header}
            {settingsButton}
            <Button onClick={() => setFocus(false)}>Exit focus</Button>
          </div>
          <BraveGraphWarning />
        </div>
        {/* No `settingsDrawer` here: focus mode renders `graphView` and nothing
            else, and the one render lives inside `graph-below` — which focus
            mode does not use, so the settings button in the focus bar would have
            nothing to open. It falls through to `graphBelow` below instead. */}
        {graphView}
        {graphBelow}
        {!hasVisibleItems && (
          <div className="gf-empty">
            <EmptyState
              variant="no-results"
              body="No items match the filter."
              action={
                <ClearFiltersButton
                  onClear={() => {
                    setSelectedLists([]);
                    setSelectedTags([]);
                    setShowPapers(true);
                    setShowNotes(true);
                  }}
                />
              }
            />
          </div>
        )}
        {/* Focus mode has no room for the panel, so it keeps the floating
            legend it has always had; only the plain view gets `graphBelow`. */}
        <div className="graph-focus-legend"><GraphLegend settings={settings} /></div>
        {addEdgeModal}
      </div>
    );
  }

  return (
    <section className="screen screen--wide">
      {header}
      {addEdgeModal}
      <BraveGraphWarning />
      {error && <FormError>{error}</FormError>}
      {linkMsg && <p className="muted">{linkMsg}</p>}
      {!hasGraphItems && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="graph" />}
          title="Nothing to link yet"
          body="The graph draws what is already connected: a note that cites a paper, a paper a run came from, a section a note ends up in. Add papers or notes first, and the links appear here as you make them."
          action={
            <Button href="/papers">
              Go to papers
            </Button>
          }
        />
      )}
      {hasGraphItems && !hasVisibleItems && (
        <EmptyState
          variant="no-results"
          body="No items match the filter."
          action={
            <ClearFiltersButton
              onClear={() => {
                setSelectedLists([]);
                setSelectedTags([]);
                setShowPapers(true);
                setShowNotes(true);
              }}
            />
          }
        />
      )}
      <div className="graph-body">
        {graphView}
        {/* The legend moved inside `graphBelow`, which owns the whole run-down
            under the canvas: legend, then the selected item's panel. Ordering them
            as one block is what lets a narrow window put the graph first and
            everything that describes it underneath, in one flex or grid rule,
            instead of three separately-positioned elements that each had to be
            taught about the phone layout. */}
        {graphBelow}
      </div>
    </section>
  );
}
