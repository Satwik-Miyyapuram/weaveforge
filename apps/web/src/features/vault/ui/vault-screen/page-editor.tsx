"use client";

import { MarkdownInline } from "@/components/markdown/markdown";
import { InlineError } from "@/components/form-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type VaultPage,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { deletedMessage, removeLater } from "@/lib/toast/index";
import { readyCore } from "@/lib/rust-core";
import { noteKey } from "./note-key";
import { toastLinkRewriteFailed } from "../../application/rename-link-toast";
import type { RenamedVaultPage } from "../../application/rename-updates-links";
import type { EditorHandle } from "@/components/editor-handle";
import { CommentsIcon, OpenIcon } from "@/components/view-icons";
import { RecordAsideToggle, RecordEmpty, RecordFacts, RecordSection, recordDate, useRecordAside, wordCount } from "@/components/record";
import { BackButton } from "@/components/back-button";
import { DetailHeaderExtras } from "@/components/detail-header-extras";
import { DocumentBody } from "@/components/document-body";
import { DocumentModeSwitch, DocumentViewToggles, usePreviewSideSection } from "@/components/document-mode-switch";
import { useMdVisualMode } from "@/features/settings/application/md-visual-mode";
import { DocumentToolbar } from "@/components/document-toolbar";
import { InkFocusButton, InkFocusExit, useInkFocus } from "@/components/ink-focus";
import { ContributedSidePanels } from "@/components/contributed-ui";
import { RelatedPanel } from "@/components/related-panel";
import { NoteComments, ShareButton, PinnedPaperBadge } from "@/features/sharing";
import { formatError } from "@/lib/format-error";
import { useCiteLinkCatalog } from "@/lib/hooks/use-cite-links";
import { WORKSPACE_PATH } from "@/lib/hooks/parts";
import { materializeBlobImagesInBody } from "../../lib/materialize-blob-images";
import { headerBody, type StoredBody } from "./note-header-body";
import { holdOpenNotes } from "@/features/workspace/application/parts-3";
import { NoteSaves } from "@/features/editor-workspace/application/parts";
import { handBackRenamedBody } from "@/features/editor-workspace/application/rename-hand-back";
import { LazyCanvasEditor } from "@/features/canvas";
import { canvasImages } from "@/features/canvas/application/canvas-images";
import { canvasText } from "@/features/canvas/application/canvas-doc";
import { resolveCanvasFile } from "@/features/canvas/application/canvas-files";
import { NoteTagEditor } from "./note-tag-editor";
import { runNoteAction } from "./run-note-action";
import { refreshOnModeChange } from "./note-mode-refresh";
import { RowButton } from "@/components/controls";
import { Button, IconButton } from "@/components/button";
import { MoreMenu } from "@/components/header-actions";

/** The modes the switch offers, as the Editor's toolbar does. */
const NOTE_MODES = ["edit", "ink"] as const;
/** Read is what a reader without edit rights sees; the switch never offers it. */
type NoteMode = (typeof NOTE_MODES)[number] | "read";

/** A handwritten note opens on its sheet, any other in Text. */
const openMode = (body: string): NoteMode => (readyCore().isInkNoteBody(body) ? "ink" : "edit");

export function PageEditor({
  page,
  readOnly = false,
  sharedPage = false,
  sharedByName,
  canComment = false,
  notes = [],
  papers = [],
  sections = [],
  onCreateNote,
  resolveEmbed,
  onChanged,
  onDeleted,
  onBack,
  backlinks = [],
  onOpenPage,
  focusTitle = false,
}: {
  page: VaultPage;
  readOnly?: boolean;
  sharedPage?: boolean;
  sharedByName?: string;
  canComment?: boolean;
  notes?: { id: string; title: string; kind?: string | null }[];
  papers?: { id: string; title: string }[];
  sections?: { id: string; title: string }[];
  onCreateNote?: (title: string, opts?: { open?: boolean }) => void;
  resolveEmbed?: (title: string) => string | null;
  onChanged: () => void;
  /** The note was deleted: leave it at once (the delete itself follows the Undo toast). */
  onDeleted: () => void;
  /** Back to the list; absent where the page is embedded rather than opened. */
  onBack?: () => void;
  /** Notes that [[wikilink]] here. */
  backlinks?: { id: string; title: string }[];
  onOpenPage?: (id: string) => void;
  /** A note New note just made: focus and select the title to type over. */
  focusTitle?: boolean;
}) {
  const [title, setTitle] = useState(page.title);
  const aside = useRecordAside();
  // Text or Ink, as in the Editor's toolbar.
  const [mode, setMode] = useState<NoteMode>(() => openMode(page.body));
  const modeRef = useRef<NoteMode>(mode);
  modeRef.current = mode;
  /** A body was stored since the list last reloaded. */
  const savedRef = useRef(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  // A note put away from Text or Ink with a save the list has not seen reloads it on close.
  useEffect(
    () => () => {
      if (savedRef.current) {
        savedRef.current = false;
        void onChangedRef.current();
      }
    },
    [page.id],
  );
  /** The rendered note, which margin comments select from and light up. */
  const noteTextRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Whether the delete confirmation is up. */
  // Filled in while the editor is on screen, for the image button.
  const editorHandle = useRef<EditorHandle | null>(null);
  const { completions } = useCiteLinkCatalog();
  const links = useMemo(() => ({ notes, papers, sections }), [notes, papers, sections]);

  useEffect(() => {
    setTitle(page.title);
    setSaveError(null);
  }, [page.id, page.title]);

  useEffect(() => {
    // A note New note just made opens in Edit, where its title can be typed over.
    if (page.id) setMode(focusTitle ? "edit" : openMode(page.body));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a page change picks the mode
  }, [page.id]);

  // A handwritten note keeps its ink header and page markers in the body. Its
  // three modes are the Editor's, drawn by the Editor's own document host:
  // Edit the source, Read the sheet with the pen down, Ink the ink surface.
  const ink = readyCore().isInkNoteBody(page.body);
  // A canvas note's body is JSON Canvas: it opens in the canvas editor, never as text.
  const canvas = page.kind === "canvas";
  const readBody = useMemo(
    () => (canvas ? canvasText(page.body) : readyCore().readableText(page.body)),
    [canvas, page.body],
  );
  const canEditBody = !readOnly;
  // An ink note's title is its frontmatter title like any note's; a rename moves its strokes with it.
  const canEditTitle = canEditBody && !sharedPage;
  const view: NoteMode = canEditBody ? mode : "read";
  const hasBody = !!readBody.trim();
  const inkFocus = useInkFocus(view === "ink");
  // While the body can be typed into, an outside edit to this note waits for review.
  useEffect(() => (view === "read" ? undefined : holdOpenNotes([page.id])), [page.id, view]);

  /**
   * Every body write, from any mode — the host saves as it goes, the way it
   * does in the Editor. The list is refreshed from Read only: a new body
   * arriving mid-edit or mid-stroke would shut the surface under the writer,
   * so a saved body reaches the list on Read or when the note closes.
   */
  // The body the store last held: a save names it, so an edit someone else
  // saved since is merged in or kept as a copy. Saves of a note run one at a
  // time, each against the body the last one stored (a merged one included).
  const basesRef = useRef(new Map<string, string>());
  const activePageIdRef = useRef(page.id);
  activePageIdRef.current = page.id;
  const savesRef = useRef<NoteSaves | null>(null);
  savesRef.current ??= new NoteSaves(basesRef.current);
  useEffect(() => {
    const id = page.id;
    const bases = basesRef.current;
    bases.set(id, page.body);
    return () => {
      void savesRef.current?.settled(id).then(() => {
        if (activePageIdRef.current !== id) bases.delete(id);
      });
    };
  }, [page.id, page.body]);
  // The last body stored, for the header: the list keeps the older one until Read or close.
  const [lastStored, setLastStored] = useState<StoredBody | null>(null);
  const listBodyRef = useRef(page.body);
  listBodyRef.current = page.body;

  /**
   * Stores a body against the one its edit was built on (`baseBody` when the
   * caller knows it, as the canvas does; else the last one stored) and
   * resolves the body stored. Says so when theirs was kept as a conflict copy.
   */
  const storeBody = useCallback(
    async (body: string, meta?: { sessionDigests?: readonly string[]; baseBody?: string }) => {
      let conflictCopyId: string | undefined;
      // `undefined`: the effect above has already set the loaded body as base.
      const stored = await savesRef.current!.run(page.id, undefined, async (chained) => {
        const base = meta?.baseBody ?? chained;
        const saved = await getContainer().vault.manageVaultPage.update(page.id, {
          body,
          ...(base !== undefined ? { baseBody: base } : {}),
          ...(meta?.sessionDigests ? { sessionDigests: meta.sessionDigests } : {}),
        });
        conflictCopyId = saved.conflictCopyId ?? undefined;
        savedRef.current = true;
        return saved.body;
      });
      setLastStored({ pageId: page.id, over: listBodyRef.current, body: stored });
      if (conflictCopyId) {
        setSaveError(
          "Someone else changed this note at the same time. Your text was saved; theirs is kept as a conflict copy beside it.",
        );
      }
      return stored;
    },
    [page.id],
  );

  const saveBody = useCallback(
    async (nextBody: string, meta?: { sessionDigests: readonly string[] }) => {
      setSaveError(null);
      try {
        const vault = getContainer().vault;
        const { body, uploadError } = await materializeBlobImagesInBody(nextBody, page.id, (id, blob, ext) =>
          vault.uploadAsset(id, blob, ext),
        );
        await storeBody(body, meta);
        if (modeRef.current === "read") {
          savedRef.current = false;
          await onChanged();
        }
        // The text is saved; a failed upload is still said out loud.
        if (uploadError) throw uploadError;
      } catch (err) {
        setSaveError(formatError(err));
      }
    },
    [onChanged, page.id, storeBody],
  );

  // A canvas saves through its own editor, which retries a failed write and
  // reports it, so its save throws rather than settling into `saveError`. It
  // names the body its change was built on and gets back the one stored.
  const saveCanvas = useCallback(
    async (body: string, base: string | undefined) => {
      setSaveError(null);
      return storeBody(body, { baseBody: base });
    },
    [storeBody],
  );
  /** The notes a canvas file node can name, at the paths the Editor gives them. */
  const canvasTargets = useMemo(
    () =>
      notes
        .filter((n) => n.id !== page.id)
        .map((n) => ({
          kind: "vault_page",
          id: n.id,
          title: n.title,
          // As the workspace names them: a canvas note is kept as `.canvas`.
          path: `notes/${n.title}${n.kind === "canvas" ? ".canvas" : ".note.md"}`,
        })),
    [notes, page.id],
  );
  const canvasPaths = useMemo(() => canvasTargets.map((t) => t.path), [canvasTargets]);
  const canvasPictures = useMemo(() => canvasImages(page.id), [page.id]);
  const [visual, setVisual] = useMdVisualMode();
  const previewSection = usePreviewSideSection(view === "read" ? "edit" : view);
  const openCanvasFile = useCallback(
    (path: string) => {
      const target = onOpenPage ? resolveCanvasFile(canvasTargets, path) : undefined;
      if (target) onOpenPage!(target.id);
      return target !== undefined;
    },
    [canvasTargets, onOpenPage],
  );

  /** The title is a plain input beside the shared body: it saves when left. */
  async function saveTitle() {
    const next = title.trim();
    if (!canEditTitle || !next || next === page.title) {
      setTitle(page.title);
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const renamed: RenamedVaultPage = await getContainer().vault.manageVaultPage.update(page.id, { title: next });
      toastLinkRewriteFailed(renamed);
      // The note's own `[[Old]]` self-links are rewritten from the editor's
      // current text (unsaved typing included), and its autosave stores it.
      const core = readyCore();
      const renames = new Map([[core.normalizeTitleKey(page.title), renamed.title]]);
      await handBackRenamedBody(
        renamed,
        editorHandle.current,
        (body) => storeBody(body),
        (text) => core.rewriteWikilinksOutsideCode(text, renames),
      );
      await onChanged();
    } catch (err) {
      setSaveError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  // Rule D-07: back to the list at once; the delete runs when the Undo toast
  // closes, then the list reloads. A failed delete brings the note back with a toast.
  function remove() {
    removeLater({
      key: noteKey(page.id),
      message: deletedMessage(page.title, "Note"),
      remove: () => getContainer().vault.manageVaultPage.remove(page.id),
      onHidden: onDeleted,
      onDeleted: onChanged,
    });
  }

  /** The switch in the section head. Text and Ink swap at once; Read takes a saved body into the list. */
  function chooseMode(next: NoteMode) {
    if (next === mode) return;
    setSaveError(null);
    if (refreshOnModeChange(next, savedRef.current)) {
      savedRef.current = false;
      void onChanged();
    }
    setMode(next);
  }

  const headerText = useMemo(
    () => readyCore().readableText(headerBody(page.id, page.body, lastStored)),
    [page.id, page.body, lastStored],
  );
  const words = wordCount(headerText);
  const wordsLabel = `${words} ${words === 1 ? "word" : "words"}`;
  const tags = readyCore().extractHashtags(headerText);
  const linksOut = new Set([...headerText.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1]!.trim().toLowerCase())).size;
  const edited = recordDate(page.updatedAt);
  const created = recordDate(page.createdAt);
  const meta = [
    created ? `Created ${created}` : null,
    edited && edited !== created ? `Edited ${edited}` : null,
    wordsLabel,
  ].filter(Boolean).join(" / ");

  const editorHref = `${WORKSPACE_PATH}?open=${encodeURIComponent(`vault_page:${page.id}`)}`;

  return (
    <article className="record">
      <nav className="record-bar" aria-label="Note">
        {onBack && <BackButton label="Notes" onClick={onBack} />}
        {sharedPage && <span className="record-mono record-bar-id">Shared</span>}
        {sharedByName && <PinnedPaperBadge ownerName={sharedByName} />}
        <div className="record-actions">
          <DetailHeaderExtras />
          {/* Writing here starts from the Edit / Read / Ink switch over the
              note; Open in editor leaves for the full Editor with its tabs and
              sidebar. */}
          {!readOnly && !sharedPage && (
            <Button variant="ghost" size="sm" href={editorHref}>
              <OpenIcon />
              <span>Open in editor</span>
            </Button>
          )}
          {!readOnly && !sharedPage && (
            <ShareButton resourceType="vault_page" resourceId={page.id} title={`Share: ${page.title}`} showLabel />
          )}
          <IconButton
            size="sm"
            label="Comments"
            onClick={() => {
              if (!aside.open) aside.toggle();
              requestAnimationFrame(() => document.getElementById("record-comments")?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
            }}
          >
            <CommentsIcon />
          </IconButton>
          {!sharedPage && !readOnly && (
            <MoreMenu
              items={[
                { id: "delete", label: "Delete note", danger: true, disabled: busy, onSelect: remove },
              ]}
            />
          )}
        </div>
      </nav>

      <header className="record-head">
        {view === "edit" && canEditTitle ? (
          <input
            className="vault-title-input record-title-input"
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void saveTitle()}
            onKeyDown={(e) => {
              // Enter saves the title and carries on into the body, as in a new document.
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
                editorHandle.current?.focus();
              }
              if (e.key === "Escape") setTitle(page.title);
            }}
            aria-label="Note title"
            data-help-id="notes-title"
            autoFocus={focusTitle}
            onFocus={(e) => { if (focusTitle) e.currentTarget.select(); }}
          />
        ) : (
          <h1 className="record-title"><MarkdownInline>{page.title}</MarkdownInline></h1>
        )}
        <p className="record-mono record-meta">{meta}</p>
        {canEditBody && !canvas && <NoteTagEditor page={page} onChanged={onChanged} />}
      </header>

      <div className={`record-grid${aside.open ? "" : " record-grid--aside-shut"}`}>
        <div className="record-main">
          <RecordSection
            label={canvas ? "Canvas" : ink ? "Pages" : "Text"}
            tag={
              hasBody && !canvas ? wordsLabel : undefined
            }
          >
            {canvas ? (
              <div className="record-doc record-doc--canvas">
                {/* The strip the note's bar sits in, so the canvas's bar folds the same way. */}
                <DocumentToolbar onError={setSaveError}>
                  <LazyCanvasEditor
                    key={page.id}
                    path={page.id}
                    body={page.body}
                    onSave={canEditBody ? saveCanvas : async () => undefined}
                    filePaths={canvasPaths}
                    onOpenFile={openCanvasFile}
                    images={canvasPictures}
                  />
                </DocumentToolbar>
              </div>
            ) : view === "read" && !hasBody && !ink ? (
              canEditBody ? (
                <RowButton onClick={() => chooseMode("edit")}>
                  <span className="record-note-empty">Nothing written yet. Start typing — #hashtags and [[wikilinks]] join this note to the graph.</span>
                </RowButton>
              ) : (
                <RecordEmpty>Nothing written yet.</RecordEmpty>
              )
            ) : (
              <div
                ref={noteTextRef}
                className={view === "read" ? (ink ? "record-note-read record-note-read--ink" : "record-note-read") : `record-doc record-doc--${view}${inkFocus.focus ? " record-ink-focus is-focus" : ""}`}
              >
                {inkFocus.focus && <InkFocusExit onClick={inkFocus.toggle} />}
                {/* The Editor's own document host: Edit, Read and Ink here are
                    the same code as in a tab, not a copy of it. */}
                <DocumentToolbar
                  lead={
                    canEditBody ? (
                      <>
                        <DocumentModeSwitch modes={NOTE_MODES} mode={view === "read" ? "edit" : view} onMode={chooseMode} />
                        {view === "ink" && <InkFocusButton onClick={inkFocus.toggle} />}
                      </>
                    ) : undefined
                  }
                  end={canEditBody ? <DocumentViewToggles mode={view === "read" ? "edit" : view} visual={visual} onVisual={setVisual} /> : undefined}
                  editor={view === "edit" ? editorHandle : undefined}
                  onError={setSaveError}
                  moreSections={previewSection ? [previewSection] : undefined}
                  focus={inkFocus.focus}
                >
                <DocumentBody
                  tab={{ kind: "vault_page", id: page.id }}
                  mode={view}
                  body={page.body}
                  links={links}
                  completions={completions}
                  onSave={canEditBody ? saveBody : async () => undefined}
                  onCreateNote={onCreateNote}
                  resolveEmbed={resolveEmbed}
                  handleRef={editorHandle}
                  onError={setSaveError}
                />
                </DocumentToolbar>
              </div>
            )}
            {saveError && <InlineError>{saveError}</InlineError>}
          </RecordSection>
        </div>

        <aside className="record-aside">
          <RecordAsideToggle open={aside.open} onToggle={aside.toggle} />
          {aside.open && (
          <>
          <NoteComments
            resourceType="vault_page"
            resourceId={page.id}
            canComment={readOnly ? canComment : true}
            isOwner={!sharedPage && !readOnly}
            contentRef={noteTextRef}
            contentKey={`${view}:${page.body}`}
          />

          <RecordSection label="Record">
            <RecordFacts
              rows={[
                ["Created", created || "—"],
                edited && edited !== created ? ["Edited", edited] : null,
                ["Words", String(words)],
                ["Links from here", String(linksOut)],
                ["Links here", String(backlinks.length)],
                tags.length > 0 ? ["Tags", tags.map((t) => `#${t}`).join(" ")] : null,
              ]}
            />
          </RecordSection>

          <RecordSection label="Links here" tag={backlinks.length > 0 ? String(backlinks.length) : undefined}>
            {backlinks.length > 0 ? (
              <ul className="record-related">
                {backlinks.map((it) => (
                  <li key={it.id}>
                    <Button variant="link" onClick={() => onOpenPage?.(it.id)}>
                      <span className="record-related-title">{it.title}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <RecordEmpty>No note links here yet. Write [[{page.title}]] in another note and it shows up here.</RecordEmpty>
            )}
          </RecordSection>

          {/* Backlinks are what points here; Related is what the graph, the
              wording and the meaning suggest is adjacent, linked or not. */}
          <RelatedPanel seedKind="note" seedId={page.id} variant="record" />
          <ContributedSidePanels where="notes" />
          </>
          )}
        </aside>
      </div>

    </article>
  );
}
