"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compartment, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { getContainer } from "@/bootstrap";
import { Button } from "@/components/button";
import { usePasteSettingsRef } from "@/lib/paste-cleanup-preference";
import type { ImagePasteConfig } from "@/components/markdown/markdown-image-paste";
import {
  markdownEditorExtensions,
  toCompletions,
} from "@/components/markdown/markdown-editor-extensions";
import { bindEditorHandle } from "@/components/markdown/markdown-editor-handle";
import { markdownVisual } from "@/components/markdown/markdown-visual";
import { useMdVisualMode } from "@/features/settings/application/md-visual-mode";
import type { EditorHandleRef } from "@/components/editor-handle";
import { createCodeMirrorThemeForSite, watchSiteTheme } from "@/lib/theme/codemirror-theme";
import type { CiteCompletion } from "@/lib/hooks/use-cite-links";
import type { EditorCitationFormat } from "@/lib/parts";
import { CollaborativeMarkdownEditor } from "./collaborative-markdown-editor.js";
import type { SaveBody } from "../application/parts.js";
import { docChangeListener } from "./doc-change-listener";

/**
 * The full markdown editing stack, described as data.
 *
 * Callers used to build the CodeMirror extension array themselves and hand it
 * over as `extraExtensions`. That is a value import of `@codemirror/*` in a
 * screen module, which pulled the whole editor — CodeMirror plus
 * `@codemirror/language-data` — into that route's first-load bundle and
 * defeated the point of this component being lazily loaded. `/notes` paid 217 kB
 * of route JS for it while `/log`, which uses the same collaborative editor
 * without extensions, paid 9 kB. Everything here is plain data, so the screen
 * imports no CodeMirror at all and the editor arrives with its own chunk.
 */
export interface CollabMarkdownEditing {
  placeholder?: string;
  /** Note/paper/section titles offered as `[[` / `@` completions. */
  wikilinkTitles?: string[];
  /** Rich cite options (Author year · title). Preferred over `wikilinkTitles`. */
  wikilinkCompletions?: CiteCompletion[];
  citationFormat?: EditorCitationFormat;
  /**
   * How this surface stores a pasted image. Plain data like the rest of this
   * interface, so a screen can describe image handling without importing
   * CodeMirror into its own bundle.
   */
  imagePaste?: ImagePasteConfig;
  /** `#tag` completions: every tag the project already uses. */
  tags?: readonly string[];
  /**
   * Called when a `[[title]]` completion names a note that does not exist and
   * the person picks "Create note". Absent on a surface that cannot create.
   */
  onCreateNote?: (title: string, opts?: { open?: boolean }) => void;
}

export function CollabBodyHost({
  resourceType,
  resourceId,
  initialBody,
  onSave,
  className,
  extraExtensions,
  markdownEditing,
  readOnly,
  editorClassName,
  onViewCreated,
  onDocChange,
  handleRef,
  inlinePresence,
}: {
  resourceType: string;
  resourceId: string;
  initialBody: string;
  onSave: SaveBody;
  className?: string;
  /** Caller's CodeMirror stack — see `CollaborativeMarkdownEditor`. */
  extraExtensions?: Extension[];
  /** Markdown editing described as data; built into extensions in here. */
  markdownEditing?: CollabMarkdownEditing;
  readOnly?: boolean;
  editorClassName?: string;
  onViewCreated?: (view: EditorView) => (() => void) | void;
  /** Every document change, paste and undo included; may change between renders. */
  onDocChange?: (view: EditorView) => void;
  /**
   * Filled in while the editor is on screen, so a toolbar button can insert at
   * the caret. A plain box, not a CodeMirror view: handing the screen the view
   * would put CodeMirror back in its bundle, which is what this component is
   * for avoiding.
   */
  handleRef?: EditorHandleRef;
  /** See `CollaborativeMarkdownEditor`. */
  inlinePresence?: boolean;
}) {
  const [authorId, setAuthorId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("Editor");
  const [authorFailed, setAuthorFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // A failed lookup shows a retry instead of loading forever; a missing
  // profile keeps the default name (P2-146).
  useEffect(() => {
    let live = true;
    getContainer().collab.authorId().then(
      (id) => { if (live) setAuthorId(id); },
      () => { if (live) setAuthorFailed(true); },
    );
    getContainer()
      .org.loadProfile()
      .then(
        (p) => { if (live) setDisplayName(p?.fullName ?? p?.email ?? "Editor"); },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [attempt]);

  // `collabSession` builds a fresh object every call, and the editor keys its
  // Yjs/CodeMirror effect on that object. Calling it inline made the identity
  // change on every render, so the editor tore itself down and rebuilt — and
  // each teardown flushed a save, which re-rendered the host, which built
  // another session. Memoised per resource; the container is a singleton.
  const session = useMemo(
    () => getContainer().collab.collabSession(resourceType, resourceId),
    [resourceType, resourceId],
  );

  // The collaborative editor rebuilds its document whenever the extension array
  // changes, so the stack is built once and fed new completions through refs
  // rather than rebuilt whenever a note or paper is added.
  const completionsRef = useRef<CiteCompletion[]>([]);
  completionsRef.current = toCompletions(
    markdownEditing?.wikilinkTitles,
    markdownEditing?.wikilinkCompletions,
  );
  const citationFormatRef = useRef<EditorCitationFormat>(
    markdownEditing?.citationFormat ?? "wikilink",
  );
  citationFormatRef.current = markdownEditing?.citationFormat ?? "wikilink";
  // Lazy initialisers: a `useRef(new …)` argument is rebuilt on every render.
  const [editableCompartment] = useState(() => new Compartment());
  const [themeCompartment] = useState(() => new Compartment());
  const [visualCompartment] = useState(() => new Compartment());
  const [visual] = useMdVisualMode();
  // The memo is built once, so the current choice is read through a ref.
  const visualRef = useRef(visual);
  visualRef.current = visual;
  const viewRef = useRef<EditorView | null>(null);
  const pasteSettingsRef = usePasteSettingsRef();
  const imagePasteRef = useRef(markdownEditing?.imagePaste);
  imagePasteRef.current = markdownEditing?.imagePaste;
  const tagsRef = useRef<readonly string[]>(markdownEditing?.tags ?? []);
  tagsRef.current = markdownEditing?.tags ?? [];
  const createNoteRef = useRef(markdownEditing?.onCreateNote);
  createNoteRef.current = markdownEditing?.onCreateNote;
  const placeholder = markdownEditing?.placeholder;
  const isMarkdown = Boolean(markdownEditing);

  const markdownExtensions = useMemo(
    () =>
      markdownEditing
        ? markdownEditorExtensions({
            placeholder,
            completionsRef,
            citationFormatRef,
            editableCompartment,
            themeCompartment,
            visualCompartment,
            visual: visualRef.current,
            pasteSettingsRef,
            tagsRef,
            createNoteRef,
            imagePaste: markdownEditing.imagePaste
              ? {
                  upload: (file) => imagePasteRef.current!.upload(file),
                  onError: (message) => imagePasteRef.current?.onError?.(message),
                  maxBytes: markdownEditing.imagePaste.maxBytes,
                }
              : undefined,
          })
        : null,
    // `placeholder` is read once, when the stack is built; a later change to it
    // must not tear the shared document down mid-edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isMarkdown],
  );

  const docChangeRef = useRef(onDocChange);
  docChangeRef.current = onDocChange;
  const [docChange] = useState(() => docChangeListener(docChangeRef));

  const extensions = useMemo(() => {
    // Nothing given: the editor falls back to its own plain stack.
    if (!markdownExtensions && !extraExtensions) return undefined;
    return [docChange, ...(markdownExtensions ?? []), ...(extraExtensions ?? [])];
  }, [docChange, markdownExtensions, extraExtensions]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: visualCompartment.reconfigure(visual ? markdownVisual() : []),
    });
  }, [visual, visualCompartment]);

  const handleViewCreated = useCallback(
    (view: EditorView) => {
      viewRef.current = view;
      const stopCallerWatch = onViewCreated?.(view);
      if (!markdownExtensions) return stopCallerWatch;
      const stopThemeWatch = watchSiteTheme(() => {
        view.dispatch({
          effects: themeCompartment.reconfigure(createCodeMirrorThemeForSite()),
        });
      });
      const releaseHandle = bindEditorHandle(handleRef, view, () => imagePasteRef.current);
      return () => {
        viewRef.current = null;
        releaseHandle();
        stopThemeWatch();
        stopCallerWatch?.();
      };
    },
    // `handleRef` is a box the caller keeps for the life of the screen; reading
    // it again would rebuild the editor and take the shared document with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markdownExtensions, onViewCreated],
  );

  if (!authorId && authorFailed) {
    return (
      <p className="muted">
        Could not open the editor.{" "}
        <Button
          onClick={() => {
            setAuthorFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </p>
    );
  }
  if (!authorId) return <p className="muted">Loading editor…</p>;

  return (
    <CollaborativeMarkdownEditor
      resourceType={resourceType}
      resourceId={resourceId}
      initialBody={initialBody}
      session={session}
      authorId={authorId}
      displayName={displayName}
      onSave={onSave}
      className={className}
      extraExtensions={extensions}
      readOnly={readOnly}
      editorClassName={editorClassName}
      onViewCreated={handleViewCreated}
      inlinePresence={inlinePresence}
    />
  );
}
