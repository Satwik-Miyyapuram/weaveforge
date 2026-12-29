"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Paper, PaperStatus, PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { readyCore, typedCore } from "@/lib/rust-core";
import { sanitizeExternalHref } from "@/lib/safe-external-href";
import { formatError } from "@/lib/format-error";
import { showToast } from "@/lib/toast";
import { Button } from "@/components/button";
import { Chip } from "@/components/controls";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/select";
import { downloadPaperPdfToCache, getReaderPdfByteCache } from "@/features/reader/application/parts-3";
import {
  fetchDiscoverNeighbours,
  searchLiterature,
  type DiscoverNeighbourKind,
  type DiscoverPaperHit,
  type DiscoverSort,
} from "../application/discover-papers";
import { scaffoldNewPaperNote } from "../application/parts-2";

const YEAR_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "Any year" },
  { value: "2026", label: "Since 2026" },
  { value: "2025", label: "Since 2025" },
  { value: "2023", label: "Since 2023" },
  { value: "2020", label: "Since 2020" },
  { value: "2015", label: "Since 2015" },
];

const SORT_OPTIONS: readonly { value: DiscoverSort; label: string }[] = [
  { value: "relevance", label: "Relevance" },
  { value: "citations", label: "Most cited" },
  { value: "newest", label: "Newest" },
];

const SOURCE_LABELS: Record<DiscoverPaperHit["sources"][number], string> = {
  huggingface: "Hugging Face",
  europepmc: "Europe PMC",
  crossref: "Crossref",
  openalex: "OpenAlex",
  "semantic-scholar": "Semantic Scholar",
  arxiv: "arXiv",
};

interface NeighbourState {
  kind: DiscoverNeighbourKind;
  loading: boolean;
  error: string | null;
  hits: DiscoverPaperHit[];
}

/**
 * Multi-source literature search results list with filters, collapsible abstract/TL;DR,
 * Add / Add & Read, inline Cited by & References exploration, and Drop PDF for paywalled hits.
 */
export function PaperDiscoverResults({
  query,
  status,
  library,
  keyboardNav = false,
  onAdded,
  onOpenPaper,
}: {
  query: string;
  status: PaperStatus;
  library: readonly PaperSummary[];
  /** Enable Up/Down + Enter / Shift+Enter keyboard navigation (used inside Ctrl+K palette). */
  keyboardNav?: boolean;
  onAdded?: (paper: Paper, created: boolean) => void;
  onOpenPaper?: (paperId: string) => void;
}) {
  const router = useRouter();
  const fieldId = useId();
  const [yearFrom, setYearFrom] = useState("");
  const [openAccessOnly, setOpenAccessOnly] = useState(false);
  const [sort, setSort] = useState<DiscoverSort>("relevance");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [hits, setHits] = useState<DiscoverPaperHit[]>([]);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [addedByKey, setAddedByKey] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expandedAbstracts, setExpandedAbstracts] = useState<Record<string, boolean>>({});
  const [neighbours, setNeighbours] = useState<Record<string, NeighbourState>>({});
  const [activeIndex, setActiveIndex] = useState(0);
  const resultsListRef = useRef<HTMLUListElement>(null);
  const dropPdfInputRef = useRef<HTMLInputElement>(null);
  const dropPdfTargetRef = useRef<DiscoverPaperHit | null>(null);
  const actionsRef = useRef<{
    hits: DiscoverPaperHit[];
    activeIndex: number;
    addedByKey: Record<string, string>;
    busyKey: string | null;
    handleAdd: (hit: DiscoverPaperHit) => Promise<void>;
    handleAddAndRead: (hit: DiscoverPaperHit) => Promise<void>;
    onOpenPaper?: (paperId: string) => void;
  }>({
    hits: [],
    activeIndex: 0,
    addedByKey: {},
    busyKey: null,
    handleAdd: async () => undefined,
    handleAddAndRead: async () => undefined,
  });

  const runSearch = useCallback(
    async (q: string, signal?: AbortSignal) => {
      const trimmed = q.trim();
      if (trimmed.length < 2) {
        setHits([]);
        setWarnings([]);
        setError(null);
        setSearchedQuery("");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const settings = await getContainer().settings.manageSettings.get();
        const result = await searchLiterature({
          query: trimmed,
          library,
          yearFrom: yearFrom ? Number(yearFrom) : undefined,
          openAccessOnly,
          sort,
          apiKey: typedCore().getUserIntegrationField(settings, "semantic-scholar", "apiKey"),
          openAlexKey: typedCore().getUserIntegrationField(settings, "semantic-scholar", "openAlexKey"),
          signal,
          onPartial: (partial) => {
            if (signal?.aborted) return;
            setHits(partial.hits);
            setWarnings(partial.warnings);
            setSearchedQuery(trimmed);
            if (partial.hits.length > 0) setBusy(false);
          },
        });
        if (signal?.aborted) return;
        setHits(result.hits);
        setWarnings(result.warnings);
        setSearchedQuery(trimmed);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(formatError(err));
        setHits([]);
      } finally {
        if (!signal?.aborted) setBusy(false);
      }
    },
    [library, yearFrom, openAccessOnly, sort],
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setHits([]);
      setWarnings([]);
      setError(null);
      setSearchedQuery("");
      return;
    }
    const controller = new AbortController();
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      void runSearch(trimmed, controller.signal);
    }, 280);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, runSearch]);

  async function saveHit(hit: DiscoverPaperHit): Promise<{ paper: Paper; created: boolean }> {
    const papers = getContainer().papers;
    const result = await papers.addPaper.add({
      title: hit.title,
      authors: hit.authors,
      year: hit.year,
      venue: hit.venue,
      doi: hit.doi,
      arxivId: hit.arxivId,
      url: hit.url,
      abstract: hit.abstract,
      status,
      metadata: hit.pdfUrl ? { openAccessPdf: hit.pdfUrl } : undefined,
    });
    if (result.created) {
      const saved = await scaffoldNewPaperNote(result.paper, papers.updatePaper);
      await getContainer().zotero.autoPush(saved);
      // Invalidate the workspace search index so the new paper is searchable immediately.
      getContainer().search.invalidate();
      void getContainer().search.ensure().catch(() => undefined);
    }
    setAddedByKey((prev) => ({ ...prev, [hit.key]: result.paper.id }));
    onAdded?.(result.paper, result.created);
    return result;
  }

  async function handleAdd(hit: DiscoverPaperHit) {
    setBusyKey(hit.key);
    setError(null);
    try {
      const { paper, created } = await saveHit(hit);
      showToast(created ? `Added “${paper.title}”` : "Already in library", {
        label: "Open",
        run: () => onOpenPaper?.(paper.id),
      });
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAddAndRead(hit: DiscoverPaperHit) {
    setBusyKey(hit.key);
    setError(null);
    try {
      const { paper } = await saveHit(hit);
      if (hit.pdfUrl) {
        await downloadPaperPdfToCache(paper.id, hit.pdfUrl).catch(() => false);
      }
      router.push(readyCore().buildLocusLink({ paperId: paper.id }));
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusyKey(null);
    }
  }

  function triggerDropPdf(hit: DiscoverPaperHit) {
    dropPdfTargetRef.current = hit;
    dropPdfInputRef.current?.click();
  }

  async function handlePickedPdf(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    const hit = dropPdfTargetRef.current;
    dropPdfTargetRef.current = null;
    if (!file || !hit) return;

    setBusyKey(hit.key);
    setError(null);
    try {
      const { paper } = await saveHit(hit);
      const cache = getReaderPdfByteCache();
      if (!cache) {
        throw new Error("Open a workspace folder first to attach a PDF.");
      }
      await cache.set(paper.id, await file.arrayBuffer());
      showToast(`Attached PDF to “${paper.title}”`, {
        label: "Read",
        run: () => router.push(readyCore().buildLocusLink({ paperId: paper.id })),
      });
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleNeighbours(hit: DiscoverPaperHit, kind: DiscoverNeighbourKind) {
    const existing = neighbours[hit.key];
    if (existing && existing.kind === kind && !existing.loading) {
      setNeighbours((prev) => {
        const next = { ...prev };
        delete next[hit.key];
        return next;
      });
      return;
    }

    setNeighbours((prev) => ({
      ...prev,
      [hit.key]: { kind, loading: true, error: null, hits: [] },
    }));
    try {
      const settings = await getContainer().settings.manageSettings.get();
      const found = await fetchDiscoverNeighbours(hit, kind, library, {
        apiKey: typedCore().getUserIntegrationField(settings, "semantic-scholar", "apiKey"),
        openAlexKey: typedCore().getUserIntegrationField(settings, "semantic-scholar", "openAlexKey"),
      });
      setNeighbours((prev) => ({
        ...prev,
        [hit.key]: { kind, loading: false, error: null, hits: found },
      }));
    } catch (err) {
      setNeighbours((prev) => ({
        ...prev,
        [hit.key]: { kind, loading: false, error: formatError(err), hits: [] },
      }));
    }
  }

  const clampedActive = hits.length > 0 ? Math.min(activeIndex, hits.length - 1) : 0;
  actionsRef.current = {
    hits,
    activeIndex: clampedActive,
    addedByKey,
    busyKey,
    handleAdd,
    handleAddAndRead,
    onOpenPaper,
  };

  useEffect(() => {
    if (!keyboardNav || hits.length === 0) return;
    const selected = resultsListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ block: "nearest" });
  }, [keyboardNav, clampedActive, hits.length]);

  useEffect(() => {
    if (!keyboardNav) return;
    function onKey(e: KeyboardEvent) {
      const cur = actionsRef.current;
      if (cur.hits.length === 0) return;
      // Don't hijack arrow keys when a dropdown or menu has focus.
      if (e.target instanceof HTMLSelectElement) return;
      if (e.target instanceof HTMLElement && e.target.closest('[role="menu"]')) return;
      const vimDown = e.ctrlKey && (e.key === "j" || e.key === "n");
      const vimUp = e.ctrlKey && (e.key === "k" || e.key === "p");
      if (e.key === "ArrowDown" || vimDown) {
        e.preventDefault();
        setActiveIndex((i) => Math.min(i + 1, cur.hits.length - 1));
      } else if (e.key === "ArrowUp" || vimUp) {
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
      } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLAnchorElement)) {
        const hit = cur.hits[cur.activeIndex];
        if (!hit || cur.busyKey === hit.key) return;
        e.preventDefault();
        const existingId = cur.addedByKey[hit.key] ?? hit.inLibraryId;
        if (e.shiftKey && hit.pdfUrl) {
          void cur.handleAddAndRead(hit);
        } else if (existingId) {
          cur.onOpenPaper?.(existingId);
        } else {
          void cur.handleAdd(hit);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboardNav]);

  return (
    <div className="discover-panel">
      <input
        ref={dropPdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        aria-label="Attach PDF to selected paper"
        onChange={(e) => void handlePickedPdf(e.currentTarget)}
      />

      <div className="discover-controls">
        <div className="discover-control-group">
          <label htmlFor={`${fieldId}-year`} className="sr-only">Year filter</label>
          <Select
            id={`${fieldId}-year`}
            className="filter-select"
            aria-label="Publication year"
            value={yearFrom}
            onChange={(e) => setYearFrom(e.target.value)}
          >
            {YEAR_OPTIONS.map((opt) => (
              <option key={opt.value || "any"} value={opt.value}>{opt.label}</option>
            ))}
          </Select>

          <label htmlFor={`${fieldId}-sort`} className="sr-only">Sort results</label>
          <Select
            id={`${fieldId}-sort`}
            className="filter-select"
            aria-label="Sort literature results"
            value={sort}
            onChange={(e) => setSort(e.target.value as DiscoverSort)}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </Select>
        </div>

        <Chip
          pressed={openAccessOnly}
          onClick={() => setOpenAccessOnly((v) => !v)}
        >
          Has open-access PDF
        </Chip>
      </div>

      {warnings.length > 0 && hits.length === 0 && (
        <p className="muted discover-warning" role="status">
          {warnings.join(" · ")}
        </p>
      )}
      {error && <FormError>{error}</FormError>}
      {busy && <p className="muted" role="status">Searching literature…</p>}
      {!busy && !error && searchedQuery && hits.length === 0 && (
        <p className="muted">No matching papers found for “{searchedQuery}”.</p>
      )}

      {hits.length > 0 && (
        <ul ref={resultsListRef} className="discover-results" role={keyboardNav ? "listbox" : undefined} aria-label="Literature search results">
          {hits.map((hit, hitIndex) => {
            const existingId = addedByKey[hit.key] ?? hit.inLibraryId;
            const isBusy = busyKey === hit.key;
            const safeUrl = sanitizeExternalHref(hit.url);
            const hasAbstract = Boolean(hit.tldr || hit.abstract);
            const expanded = Boolean(expandedAbstracts[hit.key]);
            const canExplore = Boolean(hit.doi || hit.arxivId);
            const neighbour = neighbours[hit.key];
            const isSelected = keyboardNav && hitIndex === clampedActive;

            return (
              <li
                key={hit.key}
                className="discover-result-card"
                role={keyboardNav ? "option" : undefined}
                aria-selected={keyboardNav ? isSelected : undefined}
                onMouseEnter={keyboardNav ? () => setActiveIndex(hitIndex) : undefined}
              >
                <div className="discover-result-head">
                  <strong className="discover-result-title">{hit.title}</strong>
                  <div className="discover-badges">
                    {hit.pdfUrl && <span className="discover-badge discover-badge-pdf">PDF available</span>}
                    {existingId && (
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => onOpenPaper?.(existingId)}
                      >
                        In library
                      </Button>
                    )}
                  </div>
                </div>

                <p className="muted discover-result-meta">
                  {hit.authors.length > 0
                    ? `${hit.authors.slice(0, 3).join(", ")}${hit.authors.length > 3 ? " et al." : ""}`
                    : "Unknown authors"}
                  {hit.venue ? ` · ${hit.venue}` : ""}
                  {hit.year ? ` · ${hit.year}` : ""}
                  {typeof hit.citationCount === "number"
                    ? ` · ${hit.citationCount.toLocaleString()} citation${hit.citationCount === 1 ? "" : "s"}`
                    : ""}
                  {" · "}
                  {hit.sources.map((s) => SOURCE_LABELS[s]).join(" + ")}
                </p>

                {hasAbstract && (
                  <div className="discover-abstract-wrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setExpandedAbstracts((prev) => ({ ...prev, [hit.key]: !prev[hit.key] }))
                      }
                    >
                      {expanded ? "Hide abstract" : hit.tldr ? "TL;DR & abstract" : "Abstract"}
                    </Button>
                    {expanded && (
                      <div className="discover-abstract-body">
                        {hit.tldr && <p><strong>TL;DR:</strong> {hit.tldr}</p>}
                        {hit.abstract && <p className="muted">{hit.abstract}</p>}
                      </div>
                    )}
                  </div>
                )}

                <div className="discover-result-actions">
                  {!existingId && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleAdd(hit)}
                    >
                      {isBusy ? "Adding…" : "Add"}
                    </Button>
                  )}
                  {hit.pdfUrl && (
                    <Button
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleAddAndRead(hit)}
                    >
                      {existingId ? "Read PDF" : "Add & Read"}
                    </Button>
                  )}
                  {!hit.pdfUrl && safeUrl && (
                    <Button
                      variant="link"
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open publisher page
                    </Button>
                  )}
                  {!hit.pdfUrl && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => triggerDropPdf(hit)}
                    >
                      Drop PDF
                    </Button>
                  )}
                  {canExplore && (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void toggleNeighbours(hit, "citedBy")}
                      >
                        Cited by
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void toggleNeighbours(hit, "references")}
                      >
                        References
                      </Button>
                    </>
                  )}
                </div>

                {neighbour && (
                  <div className="discover-neighbours">
                    <div className="discover-neighbours-head">
                      <strong>
                        {neighbour.kind === "citedBy" ? "Cited by" : "References"}
                      </strong>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setNeighbours((prev) => {
                            const next = { ...prev };
                            delete next[hit.key];
                            return next;
                          })
                        }
                      >
                        Close
                      </Button>
                    </div>
                    {neighbour.loading && <p className="muted">Loading…</p>}
                    {neighbour.error && <FormError>{neighbour.error}</FormError>}
                    {!neighbour.loading && !neighbour.error && neighbour.hits.length === 0 && (
                      <p className="muted">
                        {neighbour.kind === "citedBy" ? "No citing papers found." : "No references found."}
                      </p>
                    )}
                    {neighbour.hits.length > 0 && (
                      <ul className="discover-neighbours-list">
                        {neighbour.hits.map((sub) => {
                          const subLibId = addedByKey[sub.key] ?? sub.inLibraryId;
                          return (
                            <li key={sub.key} className="discover-neighbour-row">
                              <div className="discover-neighbour-info">
                                <span>{sub.title}</span>
                                <span className="muted">
                                  {sub.authors.slice(0, 2).join(", ")}
                                  {sub.authors.length > 2 ? " et al." : ""}
                                  {sub.year ? ` · ${sub.year}` : ""}
                                  {typeof sub.citationCount === "number"
                                    ? ` · ${sub.citationCount.toLocaleString()} cites`
                                    : ""}
                                </span>
                              </div>
                              {subLibId ? (
                                <Button
                                  variant="link"
                                  size="sm"
                                  onClick={() => onOpenPaper?.(subLibId)}
                                >
                                  In library
                                </Button>
                              ) : (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busyKey === sub.key}
                                  onClick={() => void handleAdd(sub)}
                                >
                                  {busyKey === sub.key ? "Adding…" : "Add"}
                                </Button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
