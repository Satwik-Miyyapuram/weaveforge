"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PAPER_STATUSES, type Paper, type PaperRef, type PaperStatus, type PaperSummary } from "@weaveforge/core";
import type { PaperRef as WasmPaperRef } from "@weaveforge/wasm";
import { loadCore, readyCore } from "@/lib/rust-core";
import { getContainer } from "@/bootstrap";
import { Select } from "@/components/select";
import { scaffoldNewPaperNote } from "../application/parts-2";
import { useSubmit } from "@/lib/hooks/parts";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import { ModalActions } from "@/components/modal";
import { SegmentedControl } from "@/components/segmented-control";
import { formatError } from "@/lib/format-error";
import type { BibImportOutcome, PdfDropOutcome } from "../application/parts-2";
import { addPdfFiles } from "./pdf-drop";
import { addBibFile } from "./bib-import";
import { PaperDiscoverResults } from "./paper-discover-panel";
import { looksLikeRawBibtex, parseRawBibtexEntry } from "../application/raw-bibtex-parse";

type RefKind = Exclude<PaperRef["kind"], "bibliographic">;

/** What the pasted value actually resolves to, for the hint under the field. */
const DETECTED_LABELS: Record<PaperRef["kind"], string> = {
  url: "reading the page",
  arxiv: "arXiv",
  doi: "Crossref DOI",
  zotero: "Zotero",
  bibliographic: "title search",
};

/**
 * Determine whether the unified input is a direct identifier/URL (exact lookup)
 * rather than a plain-text literature search query.
 */
export function inferDirectRefKind(raw: string): RefKind | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return "url";
  if (/^(?:doi:\s*)?10\.\d{4,9}\/\S+$/i.test(s)) return "doi";
  if (/^(?:arxiv:\s*)?(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)$/i.test(s)) {
    return "arxiv";
  }
  return null;
}

/** The toast after Add paper: a duplicate is found, not added (E10). */
export function addedPaperMessage(created: boolean): string {
  return created ? "Paper added" : "Already in library";
}

/**
 * Unified Add / Discover paper form:
 * - Paste a DOI, arXiv ID, or URL for exact metadata lookup
 * - Type a title, topic, or author for live multi-source literature search (OpenAlex + Semantic Scholar + arXiv)
 * - Or add a paper manually by title, or import PDF / BibTeX files
 */
export function AddPaperForm({
  library = [],
  initialQuery = "",
  onAdded,
  onDiscoveredAdded,
  onOpenPaper,
  onPdfs,
  onBib,
  onCancel,
}: {
  library?: readonly PaperSummary[];
  initialQuery?: string;
  onAdded?: (paper: Paper, created: boolean) => void;
  /** Called when a paper is added from live literature search (keeps the modal open so more can be added). */
  onDiscoveredAdded?: (paper: Paper, created: boolean) => void;
  onOpenPaper?: (paperId: string) => void;
  /** Offers a PDF picker; the outcomes are the caller's to announce. */
  onPdfs?: (outcomes: PdfDropOutcome[]) => void;
  /** Offers a `.bib` picker; the form lists what was skipped, the caller announces the rest. */
  onBib?: (outcome: BibImportOutcome) => void;
  onCancel?: () => void;
}) {
  const [sourceTab, setSourceTab] = useState<"lookup" | "pdf" | "bib">("lookup");
  const fieldId = useId();
  const queryId = `${fieldId}-query`;
  const queryHintId = `${fieldId}-queryHint`;
  const titleId = `${fieldId}-title`;
  const statusId = `${fieldId}-status`;
  const pdfFileId = `${fieldId}-pdfFile`;
  const pdfFileHintId = `${fieldId}-pdfFileHint`;
  const bibFileId = `${fieldId}-bibFile`;
  const bibFileHintId = `${fieldId}-bibFileHint`;
  const bibRef = useRef<HTMLInputElement>(null);
  const [bibBusy, setBibBusy] = useState(false);
  const [bibOutcome, setBibOutcome] = useState<BibImportOutcome | null>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [titleOverride, setTitleOverride] = useState("");
  const [status, setStatus] = useState<PaperStatus>("to_read");

  useEffect(() => {
    if (initialQuery) setQuery(initialQuery);
  }, [initialQuery]);

  const directKind = useMemo(() => inferDirectRefKind(query), [query]);

  const [detected, setDetected] = useState<WasmPaperRef | null>(null);
  useEffect(() => {
    if (!directKind || !query.trim()) {
      setDetected(null);
      return;
    }
    let live = true;
    loadCore().then(
      (core) => {
        if (live) setDetected(core.parsePaperRef(directKind, query));
      },
      () => {
        if (live) setDetected(null);
      },
    );
    return () => {
      live = false;
    };
  }, [directKind, query]);

  const { busy, error, submit } = useSubmit(async () => {
    const papers = getContainer().papers;
    const trimmed = query.trim();
    const rawBib = looksLikeRawBibtex(trimmed) ? parseRawBibtexEntry(trimmed) : null;
    let paper: Paper;
    let created: boolean;
    if (rawBib) {
      paper = await papers.addPaper.addManual({
        title: titleOverride.trim() || rawBib.title,
        authors: rawBib.authors,
        year: rawBib.year,
        venue: rawBib.venue,
        doi: rawBib.doi,
        url: rawBib.url,
        abstract: rawBib.abstract,
        bibtex: rawBib.bibtex,
        status,
      });
      created = true;
    } else if (directKind) {
      const res = await papers.importPaper.importRef({ kind: directKind, value: trimmed }, status);
      paper = res.paper;
      created = res.created;
    } else {
      const res = await papers.addPaper.add({ title: (titleOverride.trim() || trimmed), status });
      paper = res.paper;
      created = res.created;
    }
    if (created) {
      const saved = await scaffoldNewPaperNote(paper, papers.updatePaper);
      await getContainer().zotero.autoPush(saved);
    }
    setTitleOverride("");
    setQuery("");
    onAdded?.(paper, created);
  });

  async function pickPdfs(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length === 0 || !onPdfs) return;
    setPdfBusy(true);
    setPdfError(null);
    try {
      onPdfs(await addPdfFiles(files));
    } catch (err) {
      setPdfError(formatError(err));
    } finally {
      setPdfBusy(false);
    }
  }

  async function pickBib(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file || !onBib) return;
    setBibBusy(true);
    setPdfError(null);
    setBibOutcome(null);
    try {
      const outcome = await addBibFile(file);
      setBibOutcome(outcome);
      onBib(outcome);
    } catch (err) {
      setPdfError(formatError(err));
    } finally {
      setBibBusy(false);
    }
  }

  const bibIssues = bibOutcome ? [...bibOutcome.skipped, ...bibOutcome.problems] : [];
  const tabOptions = [
    { value: "lookup" as const, label: "Search / DOI / URL" },
    ...(onPdfs ? [{ value: "pdf" as const, label: "PDF files" }] : []),
    ...(onBib ? [{ value: "bib" as const, label: "BibTeX" }] : []),
  ];

  const isLiveSearch = sourceTab === "lookup" && !directKind && query.trim().length >= 2;

  return (
    <form className="add-form" onSubmit={submit}>
      {tabOptions.length > 1 && (
        <SegmentedControl
          label="How to add a paper"
          value={sourceTab}
          onChange={setSourceTab}
          options={tabOptions}
        />
      )}

      {sourceTab === "lookup" && (
        <>
          <div className="discover-search-row">
            <div className="field discover-search-field">
              <label htmlFor={queryId}>Search or paste DOI / arXiv / URL</label>
              <input
                id={queryId}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Title, topic, author — or 10.1145/…, 2305.12345, URL"
                aria-describedby={detected ? queryHintId : undefined}
                autoFocus
              />
              {detected && (
                <p id={queryHintId} className="muted field-hint">
                  Recognized as {DETECTED_LABELS[detected.kind]}
                  {detected.kind !== "url" ? ` — ${detected.value}` : ""}
                </p>
              )}
            </div>
            <div className="field discover-status-field">
              <label htmlFor={statusId}>Status</label>
              <Select
                id={statusId}
                value={status}
                onChange={(e) => setStatus(e.target.value as PaperStatus)}
              >
                {PAPER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {readyCore().enumLabel("paperStatus", s)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {directKind && (
            <div className="field">
              <label htmlFor={titleId}>Title (optional override)</label>
              <input
                id={titleId}
                value={titleOverride}
                onChange={(e) => setTitleOverride(e.target.value)}
                placeholder="Leave blank to use fetched metadata title"
              />
            </div>
          )}

          {isLiveSearch && (
            <PaperDiscoverResults
              query={query}
              status={status}
              library={library}
              onAdded={(paper, created) => {
                onDiscoveredAdded?.(paper, created);
              }}
              onOpenPaper={onOpenPaper}
            />
          )}
        </>
      )}

      {sourceTab === "pdf" && onPdfs && (
        <div className="field">
          <label htmlFor={pdfFileId}>Add from PDF files</label>
          <input
            ref={pdfRef}
            id={pdfFileId}
            className="sr-only"
            type="file"
            accept="application/pdf,.pdf"
            multiple
            disabled={pdfBusy}
            aria-describedby={pdfFileHintId}
            onChange={(e) => void pickPdfs(e.currentTarget)}
          />
          <div>
            <Button variant="primary" size="sm" disabled={pdfBusy} onClick={() => pdfRef.current?.click()}>
              {pdfBusy ? "Reading PDF…" : "Choose PDFs…"}
            </Button>
          </div>
          <p id={pdfFileHintId} className="muted field-hint">
            The DOI or title on its first page finds the paper. You can also drop PDFs anywhere on Papers.
          </p>
        </div>
      )}

      {sourceTab === "bib" && onBib && (
        <div className="field">
          <label htmlFor={bibFileId}>Import a BibTeX (.bib) file</label>
          <input
            ref={bibRef}
            id={bibFileId}
            className="sr-only"
            type="file"
            accept=".bib,.bibtex,text/x-bibtex,application/x-bibtex"
            disabled={bibBusy}
            aria-describedby={bibFileHintId}
            onChange={(e) => void pickBib(e.currentTarget)}
          />
          <div>
            <Button variant="primary" size="sm" disabled={bibBusy} onClick={() => bibRef.current?.click()}>
              {bibBusy ? "Importing…" : "Choose .bib file…"}
            </Button>
          </div>
          <p id={bibFileHintId} className="muted field-hint">
            Exports from Zotero, Mendeley, Google Scholar or Paperpile. Papers already in the library (same DOI or citation key) are skipped.
          </p>
          {bibIssues.length > 0 && (
            <ul className="muted field-hint bib-import-issues" aria-label="Entries not imported">
              {bibIssues.map((i, n) => (
                <li key={n}>
                  {i.key ? `${i.key} (line ${i.line})` : `Line ${i.line}`}: {i.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(pdfError ?? error) && <FormError>{pdfError ?? error}</FormError>}
      <ModalActions>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={busy || pdfBusy || bibBusy}>
            {isLiveSearch ? "Done" : "Cancel"}
          </Button>
        )}
        {sourceTab === "lookup" && query.trim() && (
          <Button type="submit" variant={directKind ? "primary" : undefined} disabled={busy}>
            {busy ? "Adding…" : directKind ? "Add paper" : "Add manually by title"}
          </Button>
        )}
      </ModalActions>
    </form>
  );
}
