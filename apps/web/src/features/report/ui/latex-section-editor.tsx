"use client";

import { useEffect, useRef } from "react";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, placeholder as cmPlaceholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { createCodeMirrorThemeForSite } from "@/lib/theme/codemirror-theme";
import { delimitedToLatexTable, looksLikeTabularPaste } from "@/components/markdown/csv-table-convert";
import type { CiteCompletion } from "@/lib/hooks/use-cite-links";
import type { EditorHandle } from "@/components/editor-handle";
import { showToast } from "@/lib/toast";
import { paperCiteKey } from "../application/report-bibliography";

export type LatexSectionEditorHandle = EditorHandle & {
  /** Flushes any pending debounced save immediately and returns the live buffer. */
  flush: () => string | null;
  /** Alias for `text()` returning the live buffer. */
  getText: () => string;
};

function citeKeyOf(c: CiteCompletion): string {
  const p = c.paper as { bibtex?: string; authors?: string[]; year?: number } | undefined;
  return paperCiteKey({
    bibtex: p?.bibtex,
    authors: p?.authors ?? [],
    year: p?.year,
  });
}

/**
 * CodeMirror 6 LaTeX editor for Report sections:
 * - sTeX/LaTeX syntax highlighting
 * - `\cite{` autocomplete from the project's paper library
 * - Inline CSV/TSV paste -> `booktabs` LaTeX table in one undoable step
 */
export function LatexSectionEditor({
  value,
  completions = [],
  readOnly = false,
  onSave,
  handleRef,
}: {
  value: string;
  completions?: readonly CiteCompletion[];
  readOnly?: boolean;
  onSave: (next: string) => Promise<void> | void;
  handleRef?: { current: (EditorHandle & { flush?: () => string | null; getText?: () => string }) | null };
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const lastSavedRef = useRef(value);
  const syncingExternalRef = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const completionsRef = useRef(completions);
  completionsRef.current = completions;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const langCompartment = new Compartment();

    const citeSource = (ctx: CompletionContext): CompletionResult | null => {
      const before = ctx.matchBefore(/\\cite[pt*?]?\{[^}]*/);
      if (!before) return null;
      const braceIdx = before.text.lastIndexOf("{");
      const commaIdx = before.text.lastIndexOf(",");
      const from = before.from + Math.max(braceIdx, commaIdx) + 1;
      const q = ctx.state.sliceDoc(from, ctx.pos).trim().toLowerCase();
      const options = completionsRef.current
        .filter((c) => c.paper)
        .map((c) => {
          const key = citeKeyOf(c);
          return { label: key, detail: c.title, info: c.detail };
        })
        .filter((o) => !q || o.label.toLowerCase().includes(q) || o.detail.toLowerCase().includes(q));
      return { from, options };
    };

    const pasteHandler = EditorView.domEventHandlers({
      paste(event, view) {
        if (readOnly) return false;
        const raw = event.clipboardData?.getData("text/plain");
        if (!raw || !looksLikeTabularPaste(raw)) return false;
        const tex = delimitedToLatexTable(raw);
        if (!tex) return false;
        event.preventDefault();
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: tex },
          selection: { anchor: from + tex.length },
          userEvent: "input.paste",
        });
        showToast("Pasted as LaTeX booktabs table");
        return true;
      },
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        createCodeMirrorThemeForSite(),
        langCompartment.of([]),
        autocompletion({ override: [citeSource] }),
        cmPlaceholder("Write LaTeX here — type \\cite{ to cite papers from your library, or paste CSV for a booktabs table…"),
        EditorView.lineWrapping,
        EditorState.readOnly.of(readOnly),
        pasteHandler,
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || readOnly || syncingExternalRef.current) return;
          dirtyRef.current = true;
          if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
          saveTimerRef.current = setTimeout(() => {
            saveTimerRef.current = null;
            if (viewRef.current !== view) return;
            const next = view.state.doc.toString();
            dirtyRef.current = false;
            lastSavedRef.current = next;
            void onSaveRef.current(next);
          }, 500);
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    dirtyRef.current = false;
    lastSavedRef.current = value;

    const flushPendingSave = (): string | null => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const current = view.state.doc.toString();
      if (dirtyRef.current && !readOnly) {
        dirtyRef.current = false;
        lastSavedRef.current = current;
        void onSaveRef.current(current);
      }
      return current;
    };

    // Load sTeX / LaTeX syntax highlighting asynchronously (dynamic language-data import).
    void import("@codemirror/language-data").then(({ languages }) => {
      const texLang = languages.find((l) => l.name.toLowerCase() === "stex" || l.alias.includes("latex"));
      if (!texLang || viewRef.current !== view) return;
      return texLang.load().then((support) => {
        if (viewRef.current === view) {
          view.dispatch({ effects: langCompartment.reconfigure(support) });
        }
      });
    });

    if (handleRef) {
      const handle: LatexSectionEditorHandle = {
        focus: () => view.focus(),
        insert: (text: string) => {
          const { from, to } = view.state.selection.main;
          view.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length },
          });
          view.focus();
        },
        insertFiles: () => undefined,
        text: () => view.state.doc.toString(),
        getText: () => view.state.doc.toString(),
        replaceAll: (next: string) => {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: next },
          });
        },
        flush: flushPendingSave,
      };
      handleRef.current = handle;
    }

    return () => {
      flushPendingSave();
      if (handleRef) handleRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
    // Mount once per editorKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  // Sync external `value` updates (e.g. excerpt/artifact insert or sync reload) when not mid-typing.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value === current) {
      lastSavedRef.current = value;
      return;
    }
    if (dirtyRef.current || value === lastSavedRef.current) return;
    syncingExternalRef.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
      lastSavedRef.current = value;
    } finally {
      syncingExternalRef.current = false;
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      className="latex-section-editor"
      data-testid="latex-section-editor"
      aria-label="LaTeX section editor"
      style={{ minHeight: 360 }}
    />
  );
}
