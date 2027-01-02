"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { PAPER_STATUSES, type Paper, type PaperSummary, type ReadingList } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { rememberRecentTarget } from "@/lib/parts-2";
import { getContainer } from "@/bootstrap";
import { formatError } from "@/lib/format-error";
import { Modal } from "@/components/modal";
import { ScreenLoading } from "@/components/screen-loading";
import { CardsViewIcon, ListViewIcon } from "@/components/view-icons";
import { CardColumns } from "@/components/card-columns";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { usePinnedOwnerNames } from "@/features/sharing";
import { AddPaperForm, addedPaperMessage } from "./add-paper-form";
import { FilterRow } from "@/components/filter-row";
import { ViewSwitch } from "@/components/view-switch";
import { useProject } from "@/features/projects";
import { formatZoteroSyncMessage } from "./zotero-sync-message";
import { projectScopedKey, usePersistedState } from "@/lib/hooks/parts";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { useDetailBack, useDetailPushFlag } from "@/lib/hooks/use-detail-back";
import { emptyArray, emptyMap } from "@/lib/parts";
import type { PapersScreenData } from "@/features/papers/application/parts-1";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { PaperCard } from "./paper-card";
import { LibraryTidyNotice } from "./library-tidy";
import { PaperNote } from "./paper-note";
import { PapersTable } from "./papers-table";
import { ScreenHead } from "@/components/screen-head";
import { ClearFiltersButton, EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { FormError } from "@/components/form-error";
import { statusLabel } from "@/components/status-select";
import { navTransition } from "@/lib/view-transition";
import { Button } from "@/components/button";
import { AddMenu, MoreMenu } from "@/components/header-actions";
import { showToast, useHiddenKeys } from "@/lib/toast/index";
import { paperKey } from "./remove-paper";
import { PAPER_SORTS, sanitizePaperSort, sortPapers } from "./card-sort";
import { Select } from "@/components/select";
import dynamic from "next/dynamic";
import { PaperDropZone } from "./pdf-drop-zone";
const PaperWatchlistModal = dynamic(
  () => import("./paper-watchlist-modal").then((m) => m.PaperWatchlistModal),
  { ssr: false },
);
const BulkEnrichModal = dynamic(
  () => import("./bulk-enrich-modal").then((m) => m.BulkEnrichModal),
  { ssr: false },
);
const HighlightsHubModal = dynamic(
  () => import("./highlights-hub-modal").then((m) => m.HighlightsHubModal),
  { ssr: false },
);
import { useWhileShown } from "@/app/keep-alive";
import { papersCountLine } from "./papers-count-line";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useHeldWhileHidden } from "@/lib/hooks/use-released-while-hidden";
import {
  bibImportMessage,
  type BibImportOutcome,
  type PdfDropOutcome,
  summarizePdfDrop,
} from "../application/parts-2";

type PapersViewData = PapersScreenData & { ownerNames: Map<string, string> };

type PapersLayout = "cards" | "list";

/**
 * Papers screen. Presentation + view-state only; all data access goes through
 * the repository obtained from the container.
 */
export function PapersScreen() {
  const router = useRouter();
  // Kept mounted behind other screens (`app/keep-alive.tsx`): while hidden,
  // the URL belongs to the screen on show, so hold the last one seen here.
  const searchParams = useWhileShown(useSearchParams());
  const onScreen = useScreenActive();
  const keepCards = useHeldWhileHidden();
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  // Resolved after mount: the server has no shell, and disagreeing with it on
  // the first render would be a hydration mismatch.
  const [hasShell, setHasShell] = useState(false);
  const [checkingAlerts, setCheckingAlerts] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [enrichOpen, setEnrichOpen] = useState(false);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [discoverInitialQuery, setDiscoverInitialQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [guestPaper, setGuestPaper] = useState<Paper | null>(null);
  const isSharedView = searchParams.get("shared") === "1";
  // Filters name lists and tags of one project, so each project keeps its own.
  const projectId = useProject().current?.id;
  const [statusFilter, setStatusFilter] = usePersistedState<string[]>(projectScopedKey("thesis.papers.status", projectId), []);
  const [listFilter, setListFilter] = usePersistedState<string[]>(projectScopedKey("thesis.papers.list", projectId), []);
  const [tagFilter, setTagFilter] = usePersistedState<string[]>(projectScopedKey("thesis.papers.tags", projectId), []);
  const [yearFilter, setYearFilter] = usePersistedState<string[]>(projectScopedKey("thesis.papers.years", projectId), []);
  const [search, setSearch] = usePersistedState<string>(projectScopedKey("thesis.papers.search", projectId), "");
  const [storedSort, setSort] = usePersistedState<string>("thesis.papers.sort", "added");
  const sort = sanitizePaperSort(storedSort);
  const [storedLayout, setLayout] = usePersistedState<PapersLayout>("thesis.papers.view", "cards");
  // A status board used to be a third layout; a reader who last left it on
  // gets the cards.
  const layout: PapersLayout = storedLayout === "list" ? "list" : "cards";
  const { setPushed, consumePushed } = useDetailPushFlag();
  const goBackToList = useDetailBack("/papers", "paper", consumePushed);

  const openPaperById = useCallback(
    (id: string) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("paper", id);
      setPushed();
      navTransition("forward", () => router.push(`/papers?${params.toString()}`));
    },
    [router, searchParams, setPushed],
  );

  const loadScreen = useCallback(async (): Promise<PapersViewData> => {
    const data = await getContainer().papers.loadScreenData();
    // Owner labels arrive separately — see usePinnedOwnerNames. Awaiting the
    // lab directory here delayed the whole screen by ~1.8s.
    return { ...data, ownerNames: emptyMap<string, string>() };
  }, []);

  const { data, loading, error: loadError, refresh, setData } = useScreenData("papers", loadScreen);
  const match = useScreenSearch(search, "paper");

  usePinnedOwnerNames(data, setData);

  useEffect(() => {
    setError(loadError);
  }, [loadError]);

  useEffect(() => setHasShell(typeof desktop()?.zoteroLocal === "function"), []);

  // Command palette ("Search literature for '…'") opens Discover with ?discover=<query>.
  const discoverParam = searchParams.get("discover");
  useEffect(() => {
    if (!discoverParam) return;
    setDiscoverInitialQuery(discoverParam);
    setComposeOpen(true);
    const params = new URLSearchParams(searchParams.toString());
    params.delete("discover");
    const qs = params.toString();
    router.replace(qs ? `/papers?${qs}` : "/papers");
  }, [discoverParam, router, searchParams]);

  const papers = data?.papers ?? emptyArray<PaperSummary>();
  const lists = data?.lists ?? emptyArray<ReadingList>();
  const membership = data?.membership ?? emptyMap<string, Set<string>>();
  const pinnedSharedBy = data?.pinnedSharedBy ?? emptyMap<string, string>();
  const paperCanComment = data?.paperCanComment ?? emptyMap<string, boolean>();
  const ownerNames = data?.ownerNames ?? emptyMap<string, string>();
  // Only the reader's own papers are offered for tidying: a pinned paper
  // shared by someone else is theirs to rename or merge.
  const ownPapers = useMemo(
    () => (isSharedView ? emptyArray<PaperSummary>() : papers.filter((p) => !pinnedSharedBy.has(p.id))),
    [papers, pinnedSharedBy, isSharedView],
  );

  const syncZotero = useCallback(async () => {
    setSyncing(true);
    setSyncMsg(null);
    setError(null);
    try {
      const { library, annotations, writeBack } = await getContainer().zotero.syncBibliography();
      setSyncMsg(
        `${formatZoteroSyncMessage(library)} ${annotations} annotations` +
          `${readyCore().zoteroWriteBackMessage(writeBack)}.`,
      );
      await refresh();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSyncing(false);
    }
  }, [refresh]);

  /**
   * The Zotero on this machine, rather than the one in the cloud.
   *
   * Only offered in the desktop app, because only the shell can reach a
   * plain-HTTP loopback server. Its items become papers, and those papers
   * gain their annotations; nothing is sent back.
   */
  const importLocalZotero = useCallback(async () => {
    setSyncing(true);
    setSyncMsg(null);
    setError(null);
    try {
      const { papers, annotations, items } = await getContainer().zotero.importLocalZotero();
      setSyncMsg(
        `Read Zotero on this computer — ${papers} new paper${papers === 1 ? "" : "s"}, ${items} annotated item${items === 1 ? "" : "s"}, ${annotations} paper${annotations === 1 ? "" : "s"} updated.`,
      );
      await refresh();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSyncing(false);
    }
  }, [refresh]);

  const checkCitationAlerts = useCallback(async () => {
    setCheckingAlerts(true);
    setSyncMsg(null);
    setError(null);
    try {
      const result = await getContainer().papers.checkCitationAlerts(true);
      setSyncMsg(
        result.tracked === 0
          ? // Saying "nothing is tracked" without saying how to track anything
            // leaves the user stuck. Name the control that turns it on.
            "No papers are tracked yet — open a paper and use the bell icon to watch it for new citations."
          : `Checked ${result.checked} tracked paper${result.checked === 1 ? "" : "s"} — ${result.found} new citation${result.found === 1 ? "" : "s"}.` +
              (result.failed > 0
                ? ` ${result.failed} could not be checked; try again later.`
                : ""),
      );
    } catch (err) {
      setError(formatError(err));
    } finally {
      setCheckingAlerts(false);
    }
  }, []);

  const onPdfsAdded = useCallback(
    (outcomes: PdfDropOutcome[]) => {
      setComposeOpen(false);
      void refresh();
      const { message, open } = summarizePdfDrop(outcomes);
      const only = outcomes.length === 1 ? outcomes[0] : undefined;
      // A paper already in the library is opened, not added twice (E10).
      if (open && only?.kind === "added" && !only.created) openPaperById(open.id);
      showToast(message, open ? { label: "Open", run: () => openPaperById(open.id) } : undefined);
    },
    [refresh, openPaperById],
  );

  const onBibImported = useCallback(
    (outcome: BibImportOutcome) => {
      void refresh();
      showToast(bibImportMessage(outcome));
    },
    [refresh],
  );

  const replace = useCallback(
    (p: Paper) => {
      setData((prev) =>
        prev ? { ...prev, papers: prev.papers.map((x) => (x.id === p.id ? p : x)) } : prev,
      );
      setGuestPaper((g) => (g?.id === p.id ? p : g));
    },
    [setData],
  );

  const paperFromUrl = searchParams.get("paper");
  const appliedPaperFromUrl = useRef<string | null>(null);
  const paperOpenGeneration = useRef(0);
  /**
   * Which paper `guestPaper` currently holds, readable from inside the effect
   * below without adding it to that effect's dependency list — re-running the
   * fetch every time the hydrated paper changes is what the generation counter
   * above exists to prevent.
   */
  const guestPaperIdRef = useRef<string | null>(null);
  guestPaperIdRef.current = guestPaper?.id ?? null;
  const listPaperStamp = paperFromUrl
    ? papers.find((p) => p.id === paperFromUrl)?.updatedAt ?? "missing"
    : null;
  useEffect(() => {
    if (!paperFromUrl) {
      appliedPaperFromUrl.current = null;
      setGuestPaper(null);
      setOpenId(null);
      return;
    }
    const owned = papers.some((p) => p.id === paperFromUrl);
    const shared = isSharedView || pinnedSharedBy.has(paperFromUrl);
    if (!owned && !shared) {
      appliedPaperFromUrl.current = null;
      setGuestPaper(null);
      setOpenId(null);
      return;
    }
    // Re-hydrate when list stamp changes (e.g. Zotero sync) so annotations refresh.
    const appliedKey = `${paperFromUrl}:${listPaperStamp ?? ""}`;
    if (appliedPaperFromUrl.current === appliedKey) {
      setOpenId(paperFromUrl);
      return;
    }
    const requestedId = paperFromUrl;
    const generation = ++paperOpenGeneration.current;
    let cancelled = false;
    // A paper we cannot re-read is either already hydrated on screen or it is
    // not; both the "not found" and the "read failed" paths answer that the same
    // way, so they ask here rather than each spelling it out. The ref (not the
    // state) is what makes the answer the value at the moment the response
    // lands, rather than the one captured when the effect started.
    const keepOrDrop = () => {
      const keepHydrated = guestPaperIdRef.current === requestedId;
      if (!keepHydrated) setGuestPaper(null);
      appliedPaperFromUrl.current = appliedKey;
      // Close the view when nothing hydrated is left to open. Leaving `openId`
      // set is what would strand the screen on "Opening paper…": the list still
      // holds the row, so `papers.some(...)` alone cannot tell the difference.
      setOpenId((cur) => (cur !== requestedId ? cur : keepHydrated ? cur : null));
    };
    setOpenId(requestedId);
    void getContainer()
      .papers.getPaper(requestedId)
      .then((p) => {
        if (cancelled || generation !== paperOpenGeneration.current) return;
        if (!p) {
          // No hydrated row to show, and the list's summary is not a paper the
          // note page can render — so this either keeps the paper already on
          // screen or closes the view.
          keepOrDrop();
          return;
        }
        appliedPaperFromUrl.current = appliedKey;
        setGuestPaper(p);
        setOpenId(requestedId);
      })
      .catch(() => {
        if (cancelled || generation !== paperOpenGeneration.current) return;
        // Transient rehydrate failure must not kick the user out after a save —
        // `keepOrDrop` keeps the view open whenever the hydrated paper is still
        // in hand, which is exactly the post-save case.
        keepOrDrop();
      });
    return () => {
      cancelled = true;
    };
  }, [paperFromUrl, papers, isSharedView, pinnedSharedBy, listPaperStamp]);

  const closePaper = useCallback(() => {
    paperOpenGeneration.current += 1;
    setOpenId(null);
    setGuestPaper(null);
    appliedPaperFromUrl.current = null;
    goBackToList();
  }, [goBackToList]);

  const sharedOwnerName = useCallback(
    (paperId: string) => {
      const ownerId = pinnedSharedBy.get(paperId);
      return ownerId ? ownerNames.get(ownerId) : undefined;
    },
    [pinnedSharedBy, ownerNames],
  );

  const isReadOnlyPaper = useCallback(
    (paperId: string) => isSharedView || pinnedSharedBy.has(paperId),
    [isSharedView, pinnedSharedBy],
  );


  // Every distinct tag across the library (for the tag filter dropdown).
  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const p of papers) for (const t of p.tags) set.add(t);
    return [...set].sort();
  }, [papers]);

  const allYears = useMemo(() => {
    const set = new Set<number>();
    for (const p of papers) if (typeof p.year === "number") set.add(p.year);
    return [...set].sort((a, b) => b - a).map(String);
  }, [papers]);

  // Papers deleted but still undoable leave the grid at once (D-07).
  const hiddenKeys = useHiddenKeys();
  const visible = useMemo(() => {
    const statuses = new Set(statusFilter);
    const inAnyList = (id: string) =>
      listFilter.some((lid) => membership.get(lid)?.has(id) ?? false);
    const hasAnyTag = (p: PaperSummary) => tagFilter.some((t) => p.tags.includes(t));
    const years = new Set(yearFilter);
    // Facet filters first; the ranked pass then orders what survives them.
    const scoped = papers.filter(
      (p) =>
        !hiddenKeys.has(paperKey(p.id)) &&
        (statuses.size === 0 || statuses.has(p.status)) &&
        (listFilter.length === 0 || inAnyList(p.id)) &&
        (tagFilter.length === 0 || hasAnyTag(p)) &&
        (years.size === 0 || (p.year != null && years.has(String(p.year)))),
    );
    // Now also matches on abstract, summary, venue, and identifiers — not just
    // title and author.
    // Sorted first: a search keeps this order among equal ranks.
    return match(sortPapers(scoped, sort), (p) => p.id, (p) => `${p.title}\n${p.authors.join(" ")}`);
  }, [papers, statusFilter, listFilter, tagFilter, yearFilter, membership, match, hiddenKeys, sort]);

  /*
   * The open paper must be the hydrated row, never the list's summary.
   *
   * The list holds the summary projection, and `PaperNote` genuinely needs the
   * full paper: it reads `paper.metadata` for the cite key, offers the delete
   * that clears that metadata, and seeds its editor from the note text. Falling
   * back to `papers.find(...)` handed it a projection with no `metadata` — a
   * `Paper` by type and not one in fact, which is the class of bug review-2 F6
   * is about. The effect above loads the real row; until it lands the screen
   * keeps a loading state rather than rendering the note against a projection.
   */
  const openPaper = openId && guestPaper?.id === openId ? guestPaper : null;

  useEffect(() => {
    if (!openPaper) return;
    rememberRecentTarget(getContainer().projects.context.projectId, {
      kind: "paper",
      id: openPaper.id,
      title: openPaper.title,
      href: `/papers?paper=${encodeURIComponent(openPaper.id)}`,
    });
  }, [openPaper]);

  // Full-page reading view for a single paper's note.
  if (openPaper) {
    const readOnly = isReadOnlyPaper(openPaper.id);
    return (
      <section className="screen">
        <PaperNote
          key={openPaper.id}
          paper={openPaper}
          readOnly={readOnly}
          sharedByName={sharedOwnerName(openPaper.id)}
          canComment={paperCanComment.get(openPaper.id) ?? false}
          onBack={closePaper}
          onReplace={replace}
          onChanged={() => { closePaper(); void refresh(); }}
          onDeleted={refresh}
          onConflict={() => {
            // A refused summary save: re-read the paper and keep the page open on the text on disk.
            const id = openPaper.id;
            void refresh();
            void getContainer()
              .papers.getPaper(id)
              .then((p) => { if (p) replace(p); })
              .catch((err: unknown) => setError(formatError(err)));
          }}
          library={papers}
          onListChanged={() => void refresh()}
        />
      </section>
    );
  }

  if (loading) {
    return <ScreenLoading status="Loading papers…" />;
  }

  // A paper is open but not hydrated yet. `keepOrDrop` below resolves this to
  // either a hydrated paper or a closed view, so this is the in-flight frame
  // rather than a state the screen can settle in.
  if (openId) {
    return <ScreenLoading status="Opening paper…" />;
  }

  return (
    <section className="screen papers-screen">
      {/* Its listeners are document-wide, so only while Papers is on show. */}
      {!isSharedView && onScreen && <PaperDropZone onPdfs={onPdfsAdded} onBib={onBibImported} />}
      <ScreenHead
        eyebrow={papersCountLine(papers)}
        search={papers.length > 0 ? { value: search, onChange: setSearch, label: "Search papers" } : undefined}
        note={syncMsg && <p className="muted">{syncMsg}</p>}
      >
        {/* Add paper and the imports are the ways to create (+▾); the wiki
            (which reads papers and notes together) and the citation check
            sit in ⋯ (design rules §2). */}
        <AddMenu
          label="Add paper"
          items={[
            { id: "add", label: "Add paper", disabled: syncing, onSelect: () => setComposeOpen(true) },
            { id: "sep", label: "", kind: "separator" as const },
            {
              id: "zotero-sync",
              label: syncing ? "Syncing…" : "Sync Zotero",
              disabled: syncing,
              title: "Pull papers from your linked Zotero library",
              onSelect: () => void syncZotero(),
            },
            ...(hasShell
              ? [{
                  id: "zotero-local",
                  label: "Read Zotero on this computer",
                  disabled: syncing,
                  title: "Import annotations from the running Zotero. No API key, and nothing is written back.",
                  onSelect: () => void importLocalZotero(),
                }]
              : []),
          ]}
        />
        {/* A phone has no +▾, so its ⋯ sheet carries the Zotero imports too (mock B). */}
        <MoreMenu
          items={[
            {
              id: "paper-watchlist",
              label: "Paper watchlist",
              title: "Saved topic and author alerts from OpenAlex",
              onSelect: () => setWatchlistOpen(true),
            },
            {
              id: "highlights-hub",
              label: "All highlights",
              title: "Search and copy PDF highlights across every paper in this project",
              onSelect: () => setHighlightsOpen(true),
            },
            {
              id: "bulk-enrich",
              label: "Enrich missing metadata",
              title: "Fill missing venues, years, DOIs, and open-access PDFs from OpenAlex",
              onSelect: () => setEnrichOpen(true),
            },
            {
              id: "zotero-sync-more",
              label: syncing ? "Syncing…" : "Sync Zotero",
              icon: <NavIcon name="sync" />,
              phoneOnly: true,
              disabled: syncing,
              onSelect: () => void syncZotero(),
            },
            ...(hasShell
              ? [{
                  id: "zotero-local-more",
                  label: "Read Zotero on this computer",
                  icon: <NavIcon name="book" />,
                  phoneOnly: true,
                  disabled: syncing,
                  onSelect: () => void importLocalZotero(),
                }]
              : []),
            { id: "wiki", label: "Wiki", icon: <NavIcon name="wiki" />, onSelect: () => router.push("/wiki") },
            {
              id: "citations",
              label: checkingAlerts ? "Checking citations…" : "Check citations",
              icon: <NavIcon name="flag" />,
              disabled: checkingAlerts,
              onSelect: () => void checkCitationAlerts(),
            },
          ]}
        />
      </ScreenHead>

      {watchlistOpen && (
        <PaperWatchlistModal
          projectId={projectId}
          existingPapers={papers}
          onClose={() => setWatchlistOpen(false)}
          onLibraryChanged={() => void refresh()}
        />
      )}

      {enrichOpen && (
        <BulkEnrichModal
          onClose={() => setEnrichOpen(false)}
          onChanged={() => void refresh()}
        />
      )}

      {highlightsOpen && <HighlightsHubModal onClose={() => setHighlightsOpen(false)} />}

      {composeOpen && (
        <Modal
          title="Add or discover papers"
          className="discover-modal"
          onClose={() => {
            setComposeOpen(false);
            setDiscoverInitialQuery("");
          }}
        >
          <AddPaperForm
            library={papers}
            initialQuery={discoverInitialQuery}
            onCancel={() => {
              setComposeOpen(false);
              setDiscoverInitialQuery("");
            }}
            onOpenPaper={(id) => {
              setComposeOpen(false);
              setDiscoverInitialQuery("");
              openPaperById(id);
            }}
            onDiscoveredAdded={() => {
              void refresh();
            }}
            onPdfs={onPdfsAdded}
            onBib={(outcome) => {
              // Keep the form open while it lists skipped or broken entries.
              if (outcome.skipped.length === 0 && outcome.problems.length === 0) setComposeOpen(false);
              onBibImported(outcome);
            }}
            onAdded={(paper, created) => {
              setComposeOpen(false);
              setDiscoverInitialQuery("");
              void refresh();
              showToast(addedPaperMessage(created), { label: "Open", run: () => openPaperById(paper.id) });
            }}
          />
        </Modal>
      )}

      {papers.length > 0 && (
        <FilterRow
          label="Filter papers"
          search={{ value: search, onChange: setSearch, label: "Search papers" }}
          resultsLabel={`Show ${visible.length} ${visible.length === 1 ? "paper" : "papers"}`}
          facets={[
            {
              id: "fstatus",
              label: "Status",
              chipPrefix: "Status: ",
              values: statusFilter,
              onChange: setStatusFilter,
              options: PAPER_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })),
            },
            {
              id: "flist",
              label: "Lists",
              anyLabel: "Any list",
              chipPrefix: "List: ",
              values: listFilter,
              onChange: setListFilter,
              options: lists.map((l) => ({ value: l.id, label: l.name })),
            },
            {
              id: "ftags",
              label: "Tags",
              anyLabel: "Any tag",
              values: tagFilter,
              onChange: setTagFilter,
              options: allTags.map((t) => ({ value: t, label: `#${t}` })),
            },
            ...(allYears.length > 0
              ? [{
                  id: "fyear",
                  label: "Year",
                  anyLabel: "Any year",
                  chipPrefix: "Year: ",
                  values: yearFilter,
                  onChange: setYearFilter,
                  options: allYears.map((y) => ({ value: y, label: y })),
                }]
              : []),
          ]}
        >
          <span className="filter-row-trail">
            <Select className="filter-select" aria-label="Sort papers" value={sort} onChange={(e) => setSort(e.target.value)}>
              {PAPER_SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
            <div className="filter-sheet-extra is-inline">
              <span className="filter-sheet-label">Layout</span>
              <ViewSwitch
                label="Papers layout"
                iconOnly
                value={layout}
                onChange={setLayout}
                options={[
                  { value: "cards", label: "Cards", icon: <CardsViewIcon /> },
                  { value: "list", label: "List", icon: <ListViewIcon /> },
                ]}
              />
            </div>
          </span>
        </FilterRow>
      )}

      <LibraryTidyNotice papers={ownPapers} onChanged={refresh} />

      {error && <FormError>{error}</FormError>}
      {!error && papers.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="book" />}
          title="No papers yet"
          body="Everything in WeaveForge hangs off a paper: the notes you take on it, the runs it inspired, the section it ends up in. Add your first one and the rest has somewhere to attach."
          action={
            <Button
              variant="primary"
              onClick={() => setComposeOpen(true)}
            >
              Add paper
            </Button>
          }
        />
      )}
      {!error && papers.length > 0 && visible.length === 0 && (
        <EmptyState
          variant="no-results"
          body="No papers match the filter."
          action={
            <ClearFiltersButton
              onClear={() => {
                setSearch("");
                setStatusFilter([]);
                setListFilter([]);
                setTagFilter([]);
                setYearFilter([]);
              }}
            />
          }
        />
      )}

      {keepCards && visible.length > 0 && layout === "list" && (
        <PapersTable
          papers={visible}
          externalSort={sort}
          isReadOnly={isReadOnlyPaper}
          sharedOwnerName={sharedOwnerName}
          onOpen={openPaperById}
          onReplace={replace}
        />
      )}

      {keepCards && visible.length > 0 && layout === "cards" && (
        <CardColumns
          items={visible}
          getKey={(p) => p.id}
          deferOffscreen={visible.length > 20}
          renderItem={(p) => (
            <PaperCard
              paper={p}
              readOnly={isReadOnlyPaper(p.id)}
              isPinned={pinnedSharedBy.has(p.id)}
              sharedByName={sharedOwnerName(p.id)}
              onOpen={openPaperById}
              onReplace={replace}
              onChanged={refresh}
            />
          )}
        />
      )}

    </section>
  );
}
