"use client";

import { InlineError } from "@/components/form-error";
import { useCallback, useEffect, useRef, useState } from "react";
import { materializeBlobImages, REPORT_STATUSES, type ReportSection, type ReportStatus } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { BackButton } from "@/components/back-button";
import { DocumentBody } from "@/components/document-body";
import { DocumentModeSwitch, DocumentViewToggles, usePreviewSideSection } from "@/components/document-mode-switch";
import { CardMenu } from "@/components/card-menu";
import { ShareButton, CommentsToggle, PinnedPaperBadge } from "@/features/sharing";
import type { EditorHandle } from "@/components/editor-handle";
import { formatError } from "@/lib/format-error";
import { useCiteLinkCatalog } from "@/lib/hooks/use-cite-links";
import { useEditorBase } from "@/lib/hooks/use-editor-base";
import { DocumentToolbar, citeAsSection } from "@/components/document-toolbar";
import { useCitationFormatPreference } from "@/lib/hooks/parts";
import type { SectionProgress } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import { SectionRelatedExcerpts } from "./section-related-excerpts";
import { ExperimentArtifactPicker } from "./experiment-artifact-picker";
import { StatusSelect } from "@/components/status-select";
import { removeSectionLater } from "./remove-section";
import { RowButton } from "@/components/controls";
import { Button } from "@/components/button";
import { Modal, ModalActions } from "@/components/modal";
import { ViewSwitch } from "@/components/view-switch";
import { useMdVisualMode } from "@/features/settings/application/md-visual-mode";
import dynamic from "next/dynamic";
import { Markdown } from "@/components/markdown/markdown";
const LatexSectionEditor = dynamic(
  () => import("./latex-section-editor").then((m) => m.LatexSectionEditor),
  { ssr: false },
);
import {
  latexToMarkdownPreview,
  loadSectionFormat,
  markdownToLatexDraft,
  saveSectionFormat,
  type SectionFormat,
} from "../application/latex-section";
import { paperCiteKey } from "../application/report-bibliography";

/** A section is text only in DocumentModeSwitch; Read toggles cleanly beside it. */
const SECTION_MODES = ["edit"] as const;
type SectionMode = (typeof SECTION_MODES)[number];

/**
 * Full-page section writing view: back, status and word progress, one
 * toolbar (Edit / Read, comments, share, more), then the section through the
 * Editor's document host.
 */
export function SectionNote({
  section,
  progress: rolled,
  readOnly = false,
  sharedByName,
  sharedContent = false,
  canComment = false,
  onBack,
  onReplace,
  onChanged,
}: {
  section: ReportSection;
  /** Words under this section, subsections included; its own text when absent. */
  progress?: SectionProgress;
  readOnly?: boolean;
  sharedByName?: string;
  /** True for shared/pinned sections — skip viewer-scoped artifact resolve. */
  sharedContent?: boolean;
  canComment?: boolean;
  onBack: () => void;
  onReplace: (s: ReportSection) => void;
  /** After a delete commits, up to 8 s later: reload, never close what is open. */
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // A section opens in Text, as in the Editor; a reader without rights reads.
  const [mode, setMode] = useState<SectionMode>("edit");
  const [format, setFormat] = useState<SectionFormat>(() => loadSectionFormat(section.id, section.notes ?? ""));
  const [draftNotes, setDraftNotes] = useState<string>(section.notes ?? "");
  const editing = !readOnly && mode === "edit";

  useEffect(() => {
    setDraftNotes(section.notes ?? "");
  }, [section.id, section.notes]);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [readView, setReadView] = useState(false);
  const [editDetailsOpen, setEditDetailsOpen] = useState(false);
  const [editTitle, setEditTitle] = useState(section.title);
  const [editBusy, setEditBusy] = useState(false);
  // Filled in while the editor is on screen, so the buttons can insert at the caret.
  const editorHandle = useRef<(EditorHandle & { flush?: () => string | null; getText?: () => string }) | null>(null);
  const { completions } = useCiteLinkCatalog();
  const [citationFormat, setCitationFormat] = useCitationFormatPreference();
  const [pickingArtifact, setPickingArtifact] = useState(false);
  const [visual, setVisual] = useMdVisualMode();
  const previewSection = usePreviewSideSection(mode);

  const hasNotes = Boolean(draftNotes.trim());
  const { words, target, pct: progress } = rolled ?? readyCore().sectionProgress({ section, children: [] });
  const meta = [
    target ? `${words.toLocaleString()} / ${target.toLocaleString()} words` : `${words.toLocaleString()} words`,
    section.deadline ? `due ${section.deadline}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  async function changeStatus(status: ReportStatus) {
    setBusy(true);
    try {
      onReplace(await getContainer().report.manageReportSection.setStatus(section.id, status));
    } catch (err) {
      // Called as `void changeStatus(st)`: a refusal must show, not escape (P2-233).
      setSaveError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  // The notes the next save is based on: what the editor opened with or last saved, never text a reload
  // brought in meanwhile. After a conflict the page reloads and the editor remounts on the text on disk.
  const { key: editorKey, run: runSave } = useEditorBase(section.id, section.notes ?? "", onChanged);

  /** Every body write. The host saves as it goes, the way it does in the Editor. */
  const saveNotes = useCallback(
    async (nextBody: string) => {
      let uploadError: unknown;
      try {
        await runSave(async (base) => {
          // Cleared when this save runs, not when it is queued: the error shown is the latest run's.
          setSaveError(null);
          const report = getContainer().report;
          const done = await materializeBlobImages(
            nextBody,
            section.id,
            (id, blob, ext) => report.uploadImage(id, blob, ext),
            "reportimg:",
            (text: string) => readyCore().normalizeMarkdownImageSyntax(text),
          );
          uploadError = done.uploadError;
          const saved = await report.manageReportSection.setNotes(section.id, done.body, base);
          onReplace(saved);
          return saved.notes ?? "";
        });
        // The text is saved; a failed upload is still said out loud.
        if (uploadError) setSaveError(formatError(uploadError));
      } catch (err) {
        setSaveError(formatError(err));
      }
    },
    [onReplace, runSave, section.id],
  );

  /** Flushes the active editor buffer (LaTeX or Markdown) and updates local draft state. */
  function flushActiveEditor(): string {
    const handle = editorHandle.current;
    if (handle?.flush) {
      const flushed = handle.flush();
      if (flushed !== null) {
        setDraftNotes(flushed);
        return flushed;
      }
    }
    const live = handle?.getText?.() ?? handle?.text?.();
    if (live !== undefined) {
      setDraftNotes(live);
      if (live !== (section.notes ?? "")) {
        void saveNotes(live);
      }
      return live;
    }
    return draftNotes;
  }

  function switchFormat(next: SectionFormat) {
    if (next === format) return;
    flushActiveEditor();
    setFormat(next);
    saveSectionFormat(section.id, next);
  }

  function toggleReadView(nextRead: boolean) {
    if (nextRead && !readView) {
      flushActiveEditor();
    }
    setReadView(nextRead);
  }

  function convertDraftToLatex() {
    const liveBody = editorHandle.current?.getText?.() ?? editorHandle.current?.text?.() ?? draftNotes;
    const byTitle = new Map(
      completions
        .filter((c) => c.paper)
        .map((c) => {
          const p = c.paper!;
          return [
            c.title.toLowerCase(),
            paperCiteKey({ bibtex: p.bibtex, authors: [...p.authors], year: p.year }),
          ] as const;
        }),
    );
    const converted = markdownToLatexDraft(liveBody, (t) => byTitle.get(t.toLowerCase()) ?? null);
    setDraftNotes(converted);
    setFormat("latex");
    saveSectionFormat(section.id, "latex");
    void saveNotes(converted);
  }

  /**
   * A snippet from the pickers: at the caret while editing, else added to the
   * end of the section, which stays in Read so the reader sees it land.
   */
  function insertSnippet(snippet: string) {
    const editor = editorHandle.current;
    if (editing && editor) {
      editor.insert(`\n\n${snippet}\n`);
      return;
    }
    const next = `${draftNotes.trimEnd()}\n\n${snippet}\n`;
    setDraftNotes(next);
    void saveNotes(next);
  }

  // Back to the report at once; the delete runs when the Undo toast closes.
  function remove() {
    removeSectionLater(section, 0, { onHidden: onBack, onDeleted: onChanged });
  }

  return (
    <div className="paper-note section-note">
      <nav className="record-bar" aria-label="Section">
        <BackButton label="Report" onClick={onBack} />
        {section.sectionNo && <span className="record-mono record-bar-id">§{section.sectionNo}</span>}
        {readOnly && <PinnedPaperBadge ownerName={sharedByName} />}
        <StatusSelect
          value={section.status}
          statuses={REPORT_STATUSES}
          disabled={readOnly || busy}
          onChange={(st) => void changeStatus(st)}
          label="Section status"
        />
        <div className="record-actions">
          {!readOnly && (
            <>
              <ViewSwitch
                label="Section format"
                value={format}
                onChange={(next) => switchFormat(next as SectionFormat)}
                options={[
                  { value: "markdown", label: "Markdown" },
                  { value: "latex", label: "LaTeX" },
                ]}
              />
              <ViewSwitch
                label="Section view"
                value={readView ? "read" : "edit"}
                onChange={(next) => toggleReadView(next === "read")}
                options={[
                  { value: "edit", label: "Edit" },
                  { value: "read", label: "Read" },
                ]}
              />
            </>
          )}
          <CommentsToggle
            resourceType="report_section"
            resourceId={section.id}
            canComment={readOnly ? canComment : true}
            isOwner={!readOnly}
            variant="detail"
          />
          {!readOnly && (
            <>
              <ShareButton
                resourceType="report_section"
                resourceId={section.id}
                title={`Share: ${section.title}`}
              />
              <CardMenu
                label="More section actions"
                items={[
                  ...(format === "markdown" && hasNotes
                    ? [
                        {
                          id: "convert-to-latex",
                          label: "Convert draft to LaTeX",
                          onSelect: convertDraftToLatex,
                        },
                      ]
                    : []),
                  {
                    id: "edit-details",
                    label: "Rename section…",
                    onSelect: () => {
                      setEditTitle(section.title);
                      setEditDetailsOpen(true);
                    },
                  },
                  {
                    id: "delete",
                    label: "Delete section",
                    danger: true,
                    disabled: busy,
                    onSelect: () => void remove(),
                  },
                ]}
              />
            </>
          )}
        </div>
      </nav>

      {editDetailsOpen && (
        <Modal title="Rename section" onClose={() => !editBusy && setEditDetailsOpen(false)}>
          <form
            className="add-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!editTitle.trim() || editBusy) return;
              setEditBusy(true);
              void getContainer()
                .report.manageReportSection.setTitle(section.id, editTitle.trim())
                .then((updated) => {
                  onReplace(updated);
                  setEditDetailsOpen(false);
                })
                .catch((err) => setSaveError(formatError(err)))
                .finally(() => setEditBusy(false));
            }}
          >
            <div className="field">
              <label htmlFor="sec-edit-title">Title</label>
              <input id="sec-edit-title" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} autoFocus required />
            </div>
            <ModalActions>
              <Button variant="ghost" disabled={editBusy} onClick={() => setEditDetailsOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={editBusy || !editTitle.trim()}>
                {editBusy ? "Saving…" : "Save"}
              </Button>
            </ModalActions>
          </form>
        </Modal>
      )}

      <header className="record-head">
        <h1 className="paper-article-title">
          {section.sectionNo && <span className="muted">{section.sectionNo} </span>}
          {section.title}
        </h1>
        {meta && <p className="record-mono record-meta">{meta}</p>}
        {progress !== null && (
          <div className="progress-bar section-note-progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </div>
        )}
      </header>

      <div className={editing && !readView ? "section-note-layout section-note-layout--editing" : "section-note-layout"}>
      <div className="paper-note-body">
        {(!editing || readView) && !hasNotes ? (
          readOnly ? (
            <p className="muted summary-empty">No note yet.</p>
          ) : (
            <RowButton onClick={() => { setReadView(false); setMode("edit"); }}>
              <span className="record-note-empty">No note yet. Start writing — cite with [[ or @, math with $E = mc^2$.</span>
            </RowButton>
          )
        ) : (
          <div className={editing && !readView ? "record-doc record-doc--edit" : "summary"}>
            {pickingArtifact && (
              <ExperimentArtifactPicker onInsert={insertSnippet} onClose={() => setPickingArtifact(false)} />
            )}
            {/* The Editor's own document host, as a section tab mounts it:
                Edit and Read here are that code, not a copy of it. */}
            {format === "latex" ? (
              editing && !readView ? (
                <LatexSectionEditor
                  key={`${editorKey}-latex`}
                  value={draftNotes}
                  completions={completions}
                  readOnly={readOnly}
                  onSave={readOnly ? async () => undefined : saveNotes}
                  handleRef={editorHandle}
                />
              ) : (
                <div className="summary">
                  <Markdown>{latexToMarkdownPreview(draftNotes)}</Markdown>
                </div>
              )
            ) : (
              <DocumentToolbar
                lead={!readOnly && !readView ? <DocumentModeSwitch modes={SECTION_MODES} mode={mode} onMode={setMode} /> : undefined}
                end={!readOnly && !readView ? <DocumentViewToggles mode={mode} visual={visual} onVisual={setVisual} /> : undefined}
                editor={editing && !readView ? editorHandle : undefined}
                onError={setSaveError}
                insertItems={
                  editing && !busy
                    ? [{ label: "Experiment figure or table…", title: "Insert an experiment figure or results table", onSelect: () => setPickingArtifact(true) }]
                    : undefined
                }
                moreSections={editing ? [...(previewSection ? [previewSection] : []), citeAsSection(citationFormat, setCitationFormat)] : undefined}
              >
              <DocumentBody
                key={editorKey}
                tab={{ kind: "report_section", id: section.id }}
                mode={editing && !readView ? "edit" : "read"}
                body={draftNotes}
                completions={completions}
                citationFormat={citationFormat}
                skipArtifactResolve={sharedContent}
                onSave={readOnly ? async () => undefined : saveNotes}
                handleRef={editorHandle}
                onError={setSaveError}
              />
              </DocumentToolbar>
            )}
          </div>
        )}
        {saveError && <InlineError>{saveError}</InlineError>}
      </div>
      {!readOnly && <SectionRelatedExcerpts section={section} onInsert={insertSnippet} />}
      </div>
    </div>
  );
}
