"use client";

/**
 * The one place that decides what a document kind is on screen. `CollabBodyHost` (CodeMirror + Yjs) is
 * wrapped, never replaced, and renders every text kind. Read mode reuses each kind's own renderer;
 * it is read-only and a wikilink click opens a tab. Per-kind decision: `documentKind(kind)` in `kind.ts`.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { EditorView } from "@codemirror/view";

import { getContainer } from "@/bootstrap";
import type { EditorHandleRef } from "@/components/editor-handle";
import type { ImagePasteConfig } from "@/components/markdown/markdown-image-paste";
import type { SaveBody } from "@/features/collab";
// The workspace screen is already lazy: no second loading step for the editor.
import { CollabBodyHost } from "@/features/collab/eager";
// The features' public APIs, not their `ui/` folders: a feature may reach a
// sibling only through its index (CONTRIBUTING.md § SOLID). A paper's
// `paperimg:` and a section's `reportimg:` resolve here because the resolvers
// are theirs, not because this screen learned the prefixes.
import { InkHost } from "@/features/ink/host";
import { PaperMarkdown, paperImageMarkdown } from "@/features/papers";
import { PaneErrorBoundary, PaperPdfPane } from "@/features/reader";
import {
  OVERLEAF_SIGN_IN_ROW,
  OverleafProjectTab,
  ReportOverleafScreen,
  ReportSectionMarkdown,
} from "@/features/report";
import { NoteReadView, VaultMarkdown, type WikilinkEntry } from "@/features/vault";
import { editorImageUpload } from "@/lib/editor-image-upload";
import { readyCore } from "@/lib/rust-core";
import type { CiteCompletion } from "@/lib/hooks/use-cite-links";
import type { EditorCitationFormat } from "@/lib/parts";
import type { DocumentMode, TabRef } from "@weaveforge/wasm";
import { ImageSizeControl } from "@/components/image-size-control";
import { useMdPreviewMode } from "@/lib/hooks/use-md-preview-mode";
import { LivePreview } from "./md-live-preview";
import type { Document } from "../application/parts";
import { rawFileExtension } from "@/lib/file-views";

/** What the active renderer tells the pane about itself. */
export interface DocumentMetrics {
  text?: string;
  cursor?: { line: number; col: number };
}

/**
 * `sink`, called only when the text or the cursor differs from the last call.
 * One keystroke reaches the editor's watchers as a doc change, a DOM input and
 * a keyup; the pane re-renders its outline and status bar once, not three times.
 */
export function dedupeMetrics(sink: (metrics: DocumentMetrics) => void): (metrics: DocumentMetrics) => void {
  let last: DocumentMetrics | undefined;
  return (metrics) => {
    if (
      last &&
      last.text === metrics.text &&
      last.cursor?.line === metrics.cursor?.line &&
      last.cursor?.col === metrics.cursor?.col
    ) {
      return;
    }
    last = metrics;
    sink(metrics);
  };
}

export interface DocumentLinks {
  notes: WikilinkEntry[];
  papers: WikilinkEntry[];
  sections: WikilinkEntry[];
}

export interface DocumentHostProps {
  tab: TabRef;
  mode: DocumentMode;
  /** The document's title, which names an ink note's printed and exported pages. */
  title?: string;
  body: string;
  /** Where a read-mode wikilink can go. The same lists `/notes` passes. */
  links?: DocumentLinks;
  /** `[[` and `@` completions — the same catalogue `/notes` offers. */
  completions?: CiteCompletion[];
  /** `#tag` completions: every tag the project already uses. */
  tags?: readonly string[];
  onSave: SaveBody;
  /** The renderer reporting on itself — see `DocumentMetrics`. */
  onMetrics?: (metrics: DocumentMetrics) => void;
  /**
   * Read mode: a wikilink that resolves opens the document it names as a tab
   * rather than leaving for that document's own screen.
   */
  onOpenLink?: (tab: TabRef) => void;
  /**
   * A `[[title]]` that names no note. Read mode calls it for a click on an
   * unresolved link; Edit mode for the "Create note" completion row and for a
   * link typed and left behind (`open: false` — the person is still writing).
   * Absent when the person has turned creation off in settings.
   */
  onCreateNote?: (title: string, opts?: { open?: boolean }) => void;
  /** Where the pane's toolbar reaches the editor, for the image button. */
  handleRef?: EditorHandleRef;
  /** Where an upload failure is shown. */
  onError?: (message: string | null) => void;
  /** Read mode: the note a `![[title]]` embed names, where the host knows. */
  resolveEmbed?: (title: string) => string | null;
  /** What an `@` citation inserts; the Editor keeps the wikilink default. */
  citationFormat?: EditorCitationFormat;
  /**
   * A shared section read by someone else: its experiment artifacts are the
   * owner's, so the read view does not try to resolve them.
   */
  skipArtifactResolve?: boolean;
  /**
   * Split shows the preview beside the editor, inside it. The Editor turns
   * this off: there the preview is a pane of its own.
   */
  inlinePreview?: boolean;
}

/** 1-based `Ln`/`Col` for a character offset, without importing CodeMirror values. */
export function cursorAt(view: EditorView): { line: number; col: number } {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  return { line: line.number, col: head - line.from + 1 };
}

/** Which of the renderers a (kind, mode) pair means. */
export type RendererName = "editor" | "markdown" | "ink" | "pdf_ink" | "ink_reader" | "overleaf";

/**
 * The renderer decision, as data (testable without a DOM). `body` matters: a note carrying ink reads as
 * the same sheet with the pen down, not as markdown that drops the strokes.
 */
export function rendererFor(kind: string, mode: DocumentMode, body = ""): RendererName {
  // The Overleaf row is a screen, the same in every mode.
  if (readyCore().documentKind(kind) === "overleaf") return "overleaf";
  // A PDF row is read and inked in one: the reader with the pen rail up, in
  // every mode — same annotations, not a separate canvas.
  if (readyCore().documentKind(kind) === "pdf") return readyCore().hasPdfView(kind) ? "pdf_ink" : "editor";
  if (mode === "ink") return readyCore().hasInkView(kind) ? "ink" : "editor";
  if (mode === "read") {
    // A note written in ink is read as the sheet it was written on. A note
    // with no ink in it stays prose, which is what it is.
    return readyCore().documentKind(kind) === "ink" || (readyCore().hasInkView(kind) && readyCore().isInkNoteBody(body))
      ? "ink_reader"
      : "markdown";
  }
  return "editor";
}

type ImageStore = Pick<Parameters<typeof editorImageUpload>[0], "store" | "toMarkdown">;

/** The extension of a workspace document kept as a raw file (`.canvas`, `.base`, a mod's), or undefined. */
export function rawDocumentExtension(doc: Pick<Document, "kind" | "path">): string | undefined {
  return doc.kind === "vault_page" ? rawFileExtension(doc.path) : undefined;
}

/** The suffix a tab shows: the file's own for a raw file or a legacy `.ink.md` note, else the kind's. */
export function documentSuffix(doc: Pick<Document, "kind" | "path"> | undefined, kindSuffix: string | null): string | null {
  if (!doc) return kindSuffix;
  const raw = rawDocumentExtension(doc);
  if (raw) return raw;
  if (doc.path.endsWith(".ink.md")) return ".ink.md";
  return kindSuffix;
}

/**
 * How each kind stores a pasted or dropped image, and the markdown it writes. A kind with no row
 * accepts no images.
 */
function imageStore(kind: string, id: string): ImageStore | null {
  switch (kind) {
    case "vault_page":
    case "ink_page":
      return {
        store: (blob, ext) => getContainer().vault.uploadAsset(id, blob, ext),
        toMarkdown: readyCore().vaultImageMarkdown,
      };
    case "paper":
      return {
        store: (blob, ext) => getContainer().papers.uploadImage(id, blob, ext),
        toMarkdown: paperImageMarkdown,
      };
    case "report_section":
      return {
        store: (blob, ext) => getContainer().report.uploadImage(id, blob, ext),
        toMarkdown: (path: string, alt = "image") => readyCore().markdownImage(`reportimg:${path}`, alt),
      };
    default:
      return null;
  }
}

/** The routes `makeWikilinkResolver` writes, read back as tabs. */
const LINK_ROUTES: Record<string, { param: string; kind: string }> = {
  "/notes": { param: "page", kind: "vault_page" },
  "/papers": { param: "paper", kind: "paper" },
  "/report": { param: "section", kind: "report_section" },
};

/**
 * A path on this origin. `//host` and `/\host` are protocol-relative: the
 * browser reads them as another site, so the router must not take them.
 */
export function isInAppHref(href: string): boolean {
  return href.startsWith("/") && href[1] !== "/" && href[1] !== "\\";
}

export function tabForHref(href: string | null): TabRef | null {
  if (!href) return null;
  const [path, query = ""] = href.split("?");
  const route = LINK_ROUTES[path ?? ""];
  if (!route) return null;
  const id = new URLSearchParams(query).get(route.param);
  return id ? { kind: route.kind, id } : null;
}

/**
 * The body a surface opens on: the editor's live text when there is one, else
 * the saved body. Switching from Edit to Ink mounts the sheet before the
 * editor's save has landed, so the saved body is a step behind (E35).
 */
export function surfaceBody(saved: string, live: string | null): string {
  return live ?? saved;
}

/**
 * A reader that flattens each document version once: CodeMirror documents are immutable, so one
 * keystroke's input, keyup and change reports share a single `toString()`.
 */
export function docText(): (doc: { toString(): string }) => string {
  let last: object | undefined;
  let text = "";
  return (doc) => {
    if (doc !== last) {
      last = doc;
      text = doc.toString();
    }
    return text;
  };
}

/**
 * Memoised: the workspace re-renders on every metrics report, and each open
 * tab's host (hidden ones too) used to render again with it (0.9.6 N2).
 */
export const DocumentHost = memo(DocumentHostView);

function DocumentHostView({
  tab,
  mode,
  title,
  body,
  links,
  completions,
  tags,
  onSave,
  onMetrics,
  onOpenLink,
  onCreateNote,
  handleRef,
  onError,
  resolveEmbed,
  citationFormat,
  skipArtifactResolve = false,
  inlinePreview = true,
}: DocumentHostProps) {
  // Held in a ref so the editor's `onViewCreated` identity never changes: it is
  // a dependency of the CodeMirror stack, and rebuilding that stack would throw
  // away the document and its undo history.
  const metricsRef = useRef(onMetrics);
  metricsRef.current = onMetrics;
  const reportMetrics = useMemo(() => dedupeMetrics((metrics) => metricsRef.current?.(metrics)), []);
  // The ink and read views only save; the stored body is the live editor's to use.
  const saveOnly = useCallback(async (next: string) => void (await onSave(next)), [onSave]);
  // The same for the error sink and the create handler: the editing description
  // below is read once, when the stack is built.
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const createRef = useRef(onCreateNote);
  createRef.current = onCreateNote;

  const textOf = useMemo(() => docText(), []);

  const watch = useCallback((view: EditorView) => {
    const report = () => reportMetrics({ text: textOf(view.state.doc), cursor: cursorAt(view) });
    report();
    // `input` is CodeMirror's own DOM event for "the document changed", and a
    // selection change arrives as a keyup or a mouseup next to it. Listening on
    // the editor's own element keeps this a reporting seam rather than a
    // CodeMirror value import in the screen's bundle.
    const onInput = () => report();
    view.dom.addEventListener("input", onInput);
    view.dom.addEventListener("keyup", onInput);
    view.dom.addEventListener("mouseup", onInput);
    view.dom.addEventListener("focus", onInput);
    return () => {
      view.dom.removeEventListener("input", onInput);
      view.dom.removeEventListener("keyup", onInput);
      view.dom.removeEventListener("mouseup", onInput);
      view.dom.removeEventListener("focus", onInput);
    };
  }, [reportMetrics, textOf]);

  // The live text, kept here as well as reported, because the preview below
  // reads it: a preview of the last save is a preview of half a minute ago.
  const [liveBody, setLiveBody] = useState<string | null>(body || null);
  useEffect(() => {
    setLiveBody(body || null);
  }, [body]);
  const [previewMode] = useMdPreviewMode();
  const previewOn = inlinePreview && previewMode !== "off";
  const previewOnRef = useRef(previewOn);
  previewOnRef.current = previewOn;
  const viewRef = useRef<EditorView | null>(null);
  useEffect(() => {
    if (previewOn && viewRef.current) {
      setLiveBody(textOf(viewRef.current.state.doc));
    }
  }, [previewOn, textOf]);
  const metricsAsked = Boolean(onMetrics);
  const liveWatch = useCallback(
    (view: EditorView) => {
      viewRef.current = view;
      // The metrics report runs only where the pane asked for one; liveBody is
      // only populated when inline preview is active or on unmount.
      const inner = metricsAsked ? watch(view) : undefined;
      if (previewOnRef.current) setLiveBody(textOf(view.state.doc));
      return () => {
        setLiveBody(textOf(view.state.doc));
        if (viewRef.current === view) viewRef.current = null;
        inner?.();
      };
    },
    [metricsAsked, watch, textOf],
  );
  // Paste, undo and remote edits never fire a DOM input event, so the live
  // text follows CodeMirror's own change report.
  const onDocChange = useCallback((view: EditorView) => {
    if (!previewOnRef.current && !metricsRef.current) return;
    const text = textOf(view.state.doc);
    if (previewOnRef.current) setLiveBody(text);
    if (metricsRef.current) reportMetrics({ text, cursor: cursorAt(view) });
  }, [reportMetrics, textOf]);

  const imagePaste = useMemo<ImagePasteConfig | undefined>(() => {
    const store = imageStore(tab.kind, tab.id);
    if (!store) return undefined;
    return editorImageUpload({ ...store, onError: (message) => errorRef.current?.(message) });
  }, [tab.kind, tab.id]);

  const canCreate = Boolean(onCreateNote);
  const markdownEditing = useMemo(
    () => ({
      placeholder: "Write… [[links]], #tags and @cites complete as you type.",
      wikilinkCompletions: completions,
      tags,
      imagePaste,
      citationFormat,
      onCreateNote: canCreate
        ? (title: string, opts?: { open?: boolean }) => createRef.current?.(title, opts)
        : undefined,
    }),
    [completions, tags, imagePaste, canCreate, citationFormat],
  );

  // Wikilinks and root-relative links open as tabs: caught in capture phase, before the renderers' own
  // route push. Unresolved links (`data-create`) stay theirs; other root-relative targets go through the router.
  const router = useRouter();
  const onReadClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
      const anchor = (event.target as HTMLElement).closest("a[href]");
      if (!anchor || anchor.hasAttribute("data-create") || anchor.getAttribute("target")) return;
      const href = anchor.getAttribute("href") ?? "";
      if (!isInAppHref(href)) return;
      const target = tabForHref(href);
      if (target && onOpenLink) {
        event.preventDefault();
        event.stopPropagation();
        onOpenLink(target);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      router.push(href);
    },
    [onOpenLink, router],
  );

  const renderer = rendererFor(tab.kind, mode, body);

  // The read view's renderer per kind, shared by Read mode and live preview so they never disagree.
  const renderMarkdown = useCallback(
    (text: string) =>
      tab.kind === "paper" ? (
        <PaperMarkdown body={text} className="document-read-body" />
      ) : tab.kind === "report_section" ? (
        <ReportSectionMarkdown body={text} className="document-read-body" skipArtifactResolve={skipArtifactResolve} />
      ) : (
        <VaultMarkdown
          body={text}
          className="document-read-body"
          notes={links?.notes ?? []}
          papers={links?.papers ?? []}
          sections={links?.sections ?? []}
          onCreateNote={onCreateNote}
        />
      ),
    [tab.kind, links, onCreateNote, skipArtifactResolve],
  );

  // A paper's own Notes tab is also an ink sheet (§paper), and its images are
  // `paperimg:` blobs behind the papers facade, so the sheet is told which
  // paper it belongs to. For any other note the id is the note's own and means
  // nothing to a paper lookup, so it is not passed.
  const sheetPaperId = tab.kind === "paper" ? tab.id : null;

  const currentLiveBody = viewRef.current ? textOf(viewRef.current.state.doc) : liveBody;

  if (renderer === "ink") {
    // Ink: `InkHost` starts on the body's text layer and loads the `<name>.ink/` strokes itself.
    return (
      <InkHost
        noteId={tab.id}
        title={title}
        body={surfaceBody(body, currentLiveBody)}
        deps={getContainer().ink}
        onSave={saveOnly}
        paperId={sheetPaperId}
      />
    );
  }

  if (renderer === "ink_reader") {
    // Read mode of an ink note: the same sheet as Ink with the pen down, so
    // everything drawn on it — strokes, figures, diagrams, images — is there
    // to read. It takes no `onSave`: there is nothing to edit.
    return <NoteReadView ink noteId={tab.id} body={surfaceBody(body, currentLiveBody)} paperId={sheetPaperId} />;
  }

  if (renderer === "overleaf") {
    // A project row opens its editor; the sign-in row opens the Overleaf screen.
    return (
      <div className="overleaf-tab">
        {tab.id === OVERLEAF_SIGN_IN_ROW.id ? <ReportOverleafScreen /> : <OverleafProjectTab overleafId={tab.id} />}
      </div>
    );
  }

  if (renderer === "pdf_ink") {
    // The reader's paper half, in the tab. The route is the same component
    // with a header around it; the PDF is not loaded twice.
    return (
      <PaneErrorBoundary label="Reader">
        <PaperPdfPane paperId={tab.id} inkRail />
      </PaneErrorBoundary>
    );
  }

  if (renderer === "markdown" && tab.kind !== "paper" && tab.kind !== "report_section") {
    // A note reads through the renderer `/notes` uses too, so the two agree.
    return (
      <NoteReadView
        ink={false}
        noteId={tab.id}
        body={body}
        onSave={saveOnly}
        onClickCapture={onReadClick}
        notes={links?.notes ?? []}
        papers={links?.papers ?? []}
        sections={links?.sections ?? []}
        onCreateNote={onCreateNote}
        resolveEmbed={resolveEmbed}
      />
    );
  }

  if (renderer === "markdown") {
    return (
      <div className="document-read" onClickCapture={onReadClick}>
        <ImageSizeControl body={body} onSave={saveOnly}>
          {renderMarkdown(body)}
        </ImageSizeControl>
      </div>
    );
  }

  return (
    <LivePreview
      mode={inlinePreview ? previewMode : "off"}
      liveBody={liveBody}
      savedBody={body}
      // The live preview is a read view too: a wikilink clicked there opens
      // the target's tab, not the vault route the renderer would push.
      preview={(text) => (
        <div className="md-live-read" onClickCapture={onReadClick}>
          {renderMarkdown(text)}
        </div>
      )}
    >
      <CollabBodyHost
        resourceType={tab.kind}
        resourceId={tab.id}
        initialBody={body}
        onSave={onSave}
        markdownEditing={markdownEditing}
        className="md-live-host"
        editorClassName="workspace-editor"
        onViewCreated={liveWatch}
        onDocChange={onDocChange}
        handleRef={handleRef}
        inlinePresence={false}
      />
    </LivePreview>
  );
}
