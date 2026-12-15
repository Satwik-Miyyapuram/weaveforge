"use client";

import { InlineError } from "@/components/form-error";
import { useCallback, useRef, useState } from "react";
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
import { useMdVisualMode } from "@/features/settings/application/md-visual-mode";

/** A section is text only: the switch offers Text, with Ink greyed. */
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
  const editing = !readOnly && mode === "edit";
  const [saveError, setSaveError] = useState<string | null>(null);
  // Filled in while the editor is on screen, so the buttons can insert at the caret.
  const editorHandle = useRef<EditorHandle | null>(null);
  const { completions } = useCiteLinkCatalog();
  const [citationFormat, setCitationFormat] = useCitationFormatPreference();
  const [pickingArtifact, setPickingArtifact] = useState(false);
  const [visual, setVisual] = useMdVisualMode();
  const previewSection = usePreviewSideSection(mode);

  const hasNotes = Boolean(section.notes?.trim());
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
    void saveNotes(`${(section.notes ?? "").trimEnd()}\n\n${snippet}\n`);
  }

  // Back to the report at once; the delete runs when the Undo toast closes.
  function remove() {
    removeSectionLater(section, 0, { onHidden: onBack, onDeleted: onChanged });
  }

  return (
    <div className="paper-note">
      <BackButton label="Report" onClick={onBack} />

      {/* Status, then one toolbar, then the title: the order of the phone mock
          (PhoneSectionDetail), which reads the same on a wide screen. Delete is
          behind the ⋯ menu, not one stray tap beside Share. */}
      <div className="section-note-status">
        <div className="section-note-status-row">
          {meta && <span className="muted section-note-meta">{meta}</span>}
          {readOnly && <PinnedPaperBadge ownerName={sharedByName} />}
          <span className="paper-note-status">
            <StatusSelect
              value={section.status}
              statuses={REPORT_STATUSES}
              disabled={readOnly || busy}
              onChange={(st) => void changeStatus(st)}
              label="Section status"
            />
          </span>
        </div>
        {progress !== null && (
          <div className="progress-bar section-note-progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </div>
        )}
      </div>

      <div className="paper-note-head section-note-toolbar" role="toolbar" aria-label="Section">
        <CommentsToggle
          resourceType="report_section"
          resourceId={section.id}
          canComment={readOnly ? canComment : true}
          isOwner={!readOnly}
          variant="detail"
        />
        {!readOnly && (
          <div className="card-foot-right">
            <ShareButton
              resourceType="report_section"
              resourceId={section.id}
              title={`Share: ${section.title}`}
            />
            <CardMenu
              label="More section actions"
              items={[
                {
                  id: "delete",
                  label: "Delete section",
                  danger: true,
                  disabled: busy,
                  onSelect: () => void remove(),
                },
              ]}
            />
          </div>
        )}
      </div>

      <h1 className="paper-article-title">
        {section.sectionNo && <span className="muted">{section.sectionNo} </span>}
        {section.title}
      </h1>

      <div className={editing ? "section-note-layout section-note-layout--editing" : "section-note-layout"}>
      <div className="paper-note-body">
        {!editing && !hasNotes ? (
          readOnly ? (
            <p className="muted summary-empty">No note yet.</p>
          ) : (
            <RowButton onClick={() => setMode("edit")}>
              <span className="record-note-empty">No note yet. Start writing — cite with [[ or @, math with $E = mc^2$.</span>
            </RowButton>
          )
        ) : (
          <div className={editing ? "record-doc record-doc--edit" : "summary"}>
            {pickingArtifact && (
              <ExperimentArtifactPicker onInsert={insertSnippet} onClose={() => setPickingArtifact(false)} />
            )}
            {/* The Editor's own document host, as a section tab mounts it:
                Edit and Read here are that code, not a copy of it. */}
            <DocumentToolbar
              lead={!readOnly ? <DocumentModeSwitch modes={SECTION_MODES} mode={mode} onMode={setMode} /> : undefined}
              end={!readOnly ? <DocumentViewToggles mode={mode} visual={visual} onVisual={setVisual} /> : undefined}
              editor={editing ? editorHandle : undefined}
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
              mode={editing ? "edit" : "read"}
              body={section.notes ?? ""}
              completions={completions}
              citationFormat={citationFormat}
              skipArtifactResolve={sharedContent}
              onSave={readOnly ? async () => undefined : saveNotes}
              handleRef={editorHandle}
              onError={setSaveError}
            />
            </DocumentToolbar>
          </div>
        )}
        {saveError && <InlineError>{saveError}</InlineError>}
      </div>
      {!readOnly && <SectionRelatedExcerpts section={section} onInsert={insertSnippet} />}
      </div>
    </div>
  );
}
