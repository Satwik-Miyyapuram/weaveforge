"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PAPER_STATUSES, type Paper, type PaperRef, type PaperStatus } from "@weaveforge/core";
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


type RefKind = Exclude<PaperRef["kind"], "bibliographic">;

const REF_LABELS: Record<RefKind, string> = {
  url: "URL",
  arxiv: "arXiv id",
  doi: "DOI",
  zotero: "Zotero key",
};

const REF_PLACEHOLDERS: Record<RefKind, string> = {
  url: "https://arxiv.org/abs/2305.12345",
  arxiv: "2305.12345 — or an abs/pdf link",
  doi: "10.1145/3592979 — or a doi.org link",
  zotero: "ABCD1234",
};

/** What the pasted value actually resolves to, for the hint under the field. */
const DETECTED_LABELS: Record<PaperRef["kind"], string> = {
  url: "reading the page",
  arxiv: "arXiv",
  doi: "Crossref DOI",
  zotero: "Zotero",
  bibliographic: "title search",
};

const REF_ORDER: RefKind[] = ["url", "arxiv", "doi", "zotero"];

/** The toast after Add paper: a duplicate is found, not added (E10). */
export function addedPaperMessage(created: boolean): string {
  return created ? "Paper added" : "Already in library";
}

/**
 * Add-paper form. UI only: it collects input and delegates to the AddPaper /
 * ImportPaper use-cases via the container. The import source (arXiv, DOI,
 * Zotero) is chosen here; the resolver picks the matching IMetadataSource.
 */
export function AddPaperForm({
  onAdded,
  onPdfs,
  onBib,
  onCancel,
}: {
  onAdded?: (paper: Paper, created: boolean) => void;
  /** Offers a PDF picker; the outcomes are the caller's to announce. */
  onPdfs?: (outcomes: PdfDropOutcome[]) => void;
  /** Offers a `.bib` picker; the form lists what was skipped, the caller announces the rest. */
  onBib?: (outcome: BibImportOutcome) => void;
  onCancel?: () => void;
}) {
  const [sourceTab, setSourceTab] = useState<"lookup" | "pdf" | "bib">("lookup");
  const fieldId = useId();
  const titleId = `${fieldId}-title`;
  const refKindId = `${fieldId}-refKind`;
  const refValueId = `${fieldId}-refValue`;
  const refValueHintId = `${fieldId}-refValueHint`;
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
  const [title, setTitle] = useState("");
  const [refKind, setRefKind] = useState<RefKind>("url");
  const [refValue, setRefValue] = useState("");
  const [status, setStatus] = useState<PaperStatus>("to_read");

  // The picker states intent; the parser decides what was actually pasted, so
  // an abs link in the arXiv box resolves as arXiv. Shown so the researcher
  // sees which source will answer before submitting.
  const [detected, setDetected] = useState<WasmPaperRef | null>(null);
  useEffect(() => {
    if (!refValue.trim()) {
      setDetected(null);
      return;
    }
    let live = true;
    loadCore().then(
      (core) => { if (live) setDetected(core.parsePaperRef(refKind, refValue)); },
      () => { if (live) setDetected(null); },
    );
    return () => { live = false; };
  }, [refKind, refValue]);

  const { busy, error, submit } = useSubmit(async () => {
    const papers = getContainer().papers;
    const { paper, created } = refValue.trim()
      ? await papers.importPaper.importRef({ kind: refKind, value: refValue.trim() }, status)
      : await papers.addPaper.add({ title, status });
    // A duplicate is the library's own paper: its note and Zotero item exist.
    if (created) {
      const saved = await scaffoldNewPaperNote(paper, papers.updatePaper);
      // Zotero is its own facade now: the push is a bibliography concern, not a
      // property of the shelf.
      await getContainer().zotero.autoPush(saved);
    }
    setTitle("");
    setRefValue("");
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
    { value: "lookup" as const, label: "DOI / arXiv / URL" },
    ...(onPdfs ? [{ value: "pdf" as const, label: "PDF files" }] : []),
    ...(onBib ? [{ value: "bib" as const, label: "BibTeX" }] : []),
  ];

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
          <div className="field-row import-row">
            <div className="field">
              <label htmlFor={refKindId}>Source</label>
              <Select
                id={refKindId}
                value={refKind}
                onChange={(e) => setRefKind(e.target.value as RefKind)}
              >
                {REF_ORDER.map((k) => (
                  <option key={k} value={k}>{REF_LABELS[k]}</option>
                ))}
              </Select>
            </div>
            <div className="field">
              <label htmlFor={refValueId}>{REF_LABELS[refKind]}</label>
              <input
                id={refValueId}
                value={refValue}
                onChange={(e) => setRefValue(e.target.value)}
                placeholder={REF_PLACEHOLDERS[refKind]}
                aria-describedby={detected ? refValueHintId : undefined}
                autoFocus
              />
              {detected && (
                <p id={refValueHintId} className="muted field-hint">
                  Recognized as {DETECTED_LABELS[detected.kind]}
                  {detected.kind !== "url" ? ` — ${detected.value}` : ""}
                </p>
              )}
            </div>
          </div>
          <div className="field-row import-row">
            <div className="field">
              <label htmlFor={titleId}>Title {refValue.trim() ? "(optional override)" : ""}</label>
              <input
                id={titleId}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Or enter a paper title manually"
                required={!refValue.trim()}
              />
            </div>
            <div className="field">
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
          <p id={pdfFileHintId} className="muted field-hint">The DOI or title on its first page finds the paper. You can also drop PDFs anywhere on Papers.</p>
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
                <li key={n}>{i.key ? `${i.key} (line ${i.line})` : `Line ${i.line}`}: {i.reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(pdfError ?? error) && <FormError>{pdfError ?? error}</FormError>}
      <ModalActions>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={busy || pdfBusy || bibBusy}>
            Cancel
          </Button>
        )}
        {sourceTab === "lookup" && (
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Adding…" : "Add paper"}
          </Button>
        )}
      </ModalActions>
    </form>
  );
}
