"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BackButton } from "@/components/back-button";
import { useRouter, useSearchParams } from "next/navigation";
import type { ReaderAnnotation, ReportSection } from "@weaveforge/core";
import type { PdfLocus } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import { getContainer } from "@/bootstrap";
import { logToApp } from "@/lib/error-report/app-log";
import { showToast } from "@/lib/toast";
import { PaperPdfPane } from "./paper-pdf-pane";
import { backToPaper } from "./back-to-paper";
import { PaneErrorBoundary } from "./pane-error-boundary";
import { safeReaderBackHref } from "../application/reader-back-target";
import {
  appendActivityLog,
  type ActivityLogEntry,
} from "../application/parts";
import { ActivityCenter, ReaderPaperNoteSplit, ReaderReportSectionSplit, ReaderSplitPanel } from "./reader-loop-panels";
import { Button } from "@/components/button";
import { DocumentToolbar } from "@/components/document-toolbar";
import { FigureSnipOverlay } from "./figure-snip-overlay";

/** Reader route: renders a PDF via the source ladder and jumps to an optional locus. */
export function ReaderScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const paperId = params.get("paper");
  const pdfParam = params.get("pdf");
  const pageParam = params.get("page");
  const locusRaw = params.get("locus");
  const pane = readyCore().parseReaderSplitPane(params.get("pane"));
  const sectionId = params.get("section");
  const noteId = params.get("note");
  const locus: PdfLocus | null = useMemo(() => readyCore().decodeLocus(locusRaw) as PdfLocus | null, [locusRaw]);
  const page = useMemo(() => {
    const n = pageParam ? Number(pageParam) : NaN;
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  }, [pageParam]);

  const pdfFromParam = useMemo(() => {
    const sanitized = readyCore().sanitizePdfUrl(pdfParam);
    if (!sanitized) return null;
    return readyCore().looksLikePdfUrl(sanitized) ? sanitized : null;
  }, [pdfParam]);
  const [title, setTitle] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<ReaderAnnotation[]>([]);
  const [activity, setActivity] = useState<ActivityLogEntry[]>([]);
  const [showActivity, setShowActivity] = useState(false);
  const [paperNoteOpen, setPaperNoteOpen] = useState(false);
  const [reportSplitOpen, setReportSplitOpen] = useState(false);
  const [reportSections, setReportSections] = useState<ReportSection[]>([]);
  const [activeReportSectionId, setActiveReportSectionId] = useState<string | null>(null);
  const [reportDraftBody, setReportDraftBody] = useState("");
  const [reportSaving, setReportSaving] = useState(false);
  const [snipMode, setSnipMode] = useState(false);

  useEffect(() => {
    if (!reportSplitOpen) return;
    let cancelled = false;
    void getContainer()
      .report.loadScreenData()
      .then((d) => {
        if (cancelled) return;
        const list = d.flat ?? [];
        setReportSections(list);
        setActiveReportSectionId((prev) => prev ?? list[0]?.id ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [reportSplitOpen]);

  useEffect(() => {
    if (!reportSplitOpen || !activeReportSectionId) return;
    let cancelled = false;
    void getContainer()
      .report.getSection(activeReportSectionId)
      .then((s) => {
        if (!cancelled && s) setReportDraftBody(s.notes ?? "");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [reportSplitOpen, activeReportSectionId]);

  const activeReportSection = useMemo(
    () => reportSections.find((s) => s.id === activeReportSectionId) ?? null,
    [reportSections, activeReportSectionId],
  );

  async function saveReportDraft(nextBody?: string) {
    if (!activeReportSectionId) return;
    const content = nextBody ?? reportDraftBody;
    setReportSaving(true);
    try {
      await getContainer().report.manageReportSection.setNotes(activeReportSectionId, content);
      showToast("Saved report section");
    } catch {
      showToast("Could not save report section");
    } finally {
      setReportSaving(false);
    }
  }
  const [splitTitle, setSplitTitle] = useState("Untitled");
  const [splitBody, setSplitBody] = useState("");
  const [splitHref, setSplitHref] = useState("/report");
  // A `?pdf=` that is not an https PDF is refused, not opened.
  const badPdfParam = !paperId && Boolean(pdfParam) && !pdfFromParam;

  useEffect(() => {
    if (!pane) return;
    let cancelled = false;
    void (async () => {
      try {
        if (pane === "report") {
          if (!sectionId) {
            if (!cancelled) {
              setSplitTitle("Pick a report section");
              setSplitBody("Open a section from the report screen, or add ?section=<id> to the reader URL.");
              setSplitHref("/report");
            }
            return;
          }
          const section = await getContainer().report.getSection(sectionId);
          if (cancelled) return;
          if (!section) {
            setSplitTitle("Section not found");
            setSplitBody("");
            setSplitHref("/report");
            return;
          }
          setSplitTitle(section.title || "Untitled section");
          setSplitBody(section.notes ?? "");
          setSplitHref(`/report?section=${encodeURIComponent(section.id)}`);
          return;
        }
        if (pane === "vault") {
          if (!noteId) {
            if (!cancelled) {
              setSplitTitle("Pick a note");
              setSplitBody("Open a note from Notes, or add ?note=<id> to the reader URL.");
              setSplitHref("/notes");
            }
            return;
          }
          const page = await getContainer().vault.getPage(noteId);
          if (cancelled) return;
          if (!page) {
            setSplitTitle("Note not found");
            setSplitBody("");
            setSplitHref("/notes");
            return;
          }
          setSplitTitle(page.title || "Untitled note");
          setSplitBody(page.body ?? "");
          setSplitHref(`/notes?page=${encodeURIComponent(page.id)}`);
        }
      } catch (err) {
        logToApp({ level: "warn", source: "reader", message: `Split pane ${pane} could not load`, detail: String(err) });
        if (!cancelled) {
          setSplitTitle("Unavailable");
          setSplitBody("");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pane, sectionId, noteId]);

  const logActivity = useCallback((kind: string, message: string) => {
    setActivity((prev) => appendActivityLog(prev, { kind, message }));
  }, []);

  function closeSplit() {
    const next = new URLSearchParams(params.toString());
    next.delete("pane");
    next.delete("section");
    next.delete("note");
    router.replace(`/reader?${next.toString()}`);
  }

  // Known up front from the annotations, so the action is hidden when there is
  // nothing to list (P18).
  const imageRegionCount = useMemo(
    () => readyCore().collectAnnotationImageRegions(annotations).length,
    [annotations],
  );

  function runBatchExtractImages() {
    const count = imageRegionCount;
    logActivity("batch", `Listed ${count} image region(s) for extract`);
    showToast(`Found ${count} image region(s)`);
    setShowActivity(true);
  }

  const splitOpen = Boolean(pane || (paperId && paperNoteOpen) || reportSplitOpen);

  return (
    <section className={`screen reader-screen${splitOpen ? " reader-screen--split" : ""}`}>
      {/* One bar, the mock's: back, the paper's title, and Paper Note split toggle.
          The page count, zoom and find sit in the reader's own bar below. */}
      <div className="reader-screen-bar">
        {paperId && (
          <BackButton
            label="Paper"
            onClick={() => {
              // A safe in-app `?from=` origin wins (P19); otherwise back to the paper without a loop.
              const from = safeReaderBackHref(params.get("from"));
              if (from) router.push(from);
              else backToPaper(router, paperId);
            }}
          />
        )}
        <h1 className="reader-screen-title">{title ?? "Reader"}</h1>
        <div className="reader-screen-actions">
          <Button
            variant={snipMode ? "primary" : "ghost"}
            size="sm"
            aria-pressed={snipMode}
            title="Drag a box over any figure, table, or equation to clip PNG + page backlink"
            onClick={() => setSnipMode((v) => !v)}
          >
            Snip figure
          </Button>
          <Button
            variant={reportSplitOpen ? "primary" : "ghost"}
            size="sm"
            aria-pressed={reportSplitOpen}
            title="Open any Report section side-by-side to draft and insert figure snips directly"
            onClick={() => {
              setReportSplitOpen((v) => {
                const next = !v;
                if (next) setPaperNoteOpen(false);
                return next;
              });
            }}
          >
            Write in Report
          </Button>
          {paperId && (
            <Button
              variant={paperNoteOpen ? "primary" : "ghost"}
              size="sm"
              aria-pressed={paperNoteOpen}
              onClick={() => {
                setPaperNoteOpen((v) => {
                  const next = !v;
                  if (next) setReportSplitOpen(false);
                  return next;
                });
              }}
            >
              Paper note
            </Button>
          )}
          {imageRegionCount > 0 && (
            <Button variant="ghost" size="sm" onClick={runBatchExtractImages}>
              List images
            </Button>
          )}
          {activity.length > 0 && (
            <Button
              variant="ghost" size="sm"
              aria-pressed={showActivity}
              onClick={() => setShowActivity((v) => !v)}
            >
              Activity ({activity.length})
            </Button>
          )}
        </div>
      </div>
      {showActivity && (
        <ActivityCenter entries={activity} onClear={() => setActivity([])} />
      )}
      {badPdfParam ? (
        <div className="card empty-state">
          <h2>Cannot open this source</h2>
          <p>That PDF link is not allowed — only https PDF URLs can be opened.</p>
        </div>
      ) : (
        // The reader's bar goes up into the one document toolbar, which folds
        // into More as it narrows, as the Editor's does, rather than wrapping.
        <DocumentToolbar onError={() => undefined}>
        <PaneErrorBoundary label="Reader">
        <PaperPdfPane
          paperId={paperId}
          pdfUrl={pdfFromParam}
          locus={locus ?? undefined}
          page={page}
          onActivity={logActivity}
          onTitle={setTitle}
          onAnnotations={setAnnotations}
          inkRail={params.get("pen") === "1"}
          aside={
            pane ? (
              <ReaderSplitPanel
                kind={pane}
                title={splitTitle}
                bodyPreview={splitBody.slice(0, 4000)}
                href={splitHref}
                onClose={closeSplit}
              />
            ) : reportSplitOpen ? (
              <ReaderReportSectionSplit
                activeSection={activeReportSection}
                sections={reportSections}
                onSelectSection={setActiveReportSectionId}
                body={reportDraftBody}
                saving={reportSaving}
                onChangeBody={setReportDraftBody}
                onSaveBody={() => void saveReportDraft()}
                onClose={() => setReportSplitOpen(false)}
              />
            ) : paperId && paperNoteOpen ? (
              <ReaderPaperNoteSplit
                paperId={paperId}
                paperTitle={title}
                onClose={() => setPaperNoteOpen(false)}
              />
            ) : undefined
          }
        />
        </PaneErrorBoundary>
        </DocumentToolbar>
      )}
      <FigureSnipOverlay
        active={snipMode}
        paperId={paperId}
        title={title}
        insertLabel={reportSplitOpen && activeReportSection ? activeReportSection.title : null}
        onInsertMarkdown={
          reportSplitOpen && activeReportSectionId
            ? async (md) => {
                const next = reportDraftBody.trim() ? `${reportDraftBody.trimEnd()}\n\n${md}\n` : `${md}\n`;
                setReportDraftBody(next);
                await saveReportDraft(next);
              }
            : undefined
        }
        onClose={() => setSnipMode(false)}
      />
    </section>
  );
}
