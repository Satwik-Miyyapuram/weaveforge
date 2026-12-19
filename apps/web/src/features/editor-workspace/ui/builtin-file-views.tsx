"use client";

import { useMemo, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { EmptyState } from "@/components/empty-state";
import { baseRows, parseBaseFilters } from "@/lib/base-file";
import { type FileViewProps, fileViewFor, fileViewRegistry } from "@/lib/file-views";
import { CanvasDocument } from "./canvas-document";

/**
 * A `.base` file: the notes its filters match, as a table; Edit shows the
 * file's text to change by hand.
 */
function BaseView({ doc, documents, onSave, onOpen }: FileViewProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const filters = useMemo(() => parseBaseFilters(doc.body), [doc.body]);
  const rows = useMemo(() => baseRows(documents, filters), [documents, filters]);
  if (draft !== null) {
    return (
      <div className="base-view">
        <div className="base-view-bar">
          <Button size="sm" variant="primary" onClick={() => void Promise.resolve(onSave(draft, doc.body)).then(() => setDraft(null))}>
            Save
          </Button>
          <Button size="sm" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
        <textarea className="base-view-source" aria-label="Base file text" value={draft} onChange={(e) => setDraft(e.target.value)} />
      </div>
    );
  }
  return (
    <div className="base-view">
      <div className="base-view-bar">
        <span className="muted">
          {rows.length} {rows.length === 1 ? "note" : "notes"}
          {filters.length > 0 ? ` · ${filters.map((f) => `${f.kind}: ${f.value}`).join(" · ")}` : ""}
        </span>
        <Button size="sm" onClick={() => setDraft(doc.body)}>
          Edit
        </Button>
      </div>
      <div className="table-scroll">
      <table className="cmp-table">
        <thead>
          <tr>
            <th>Note</th>
            <th>Folder</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Button variant="link" onClick={() => onOpen(row)}>
                  {row.title}
                </Button>
              </td>
              <td className="muted">{row.path.slice(0, Math.max(0, row.path.lastIndexOf("/")))}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr className="table-empty">
              <td colSpan={2}>No notes match the filters in this base.</td>
            </tr>
          )}
        </tbody>
      </table>
      </div>
    </div>
  );
}

let registered = false;

/** Puts the built-in file views on the registry once; mods add theirs beside them. */
export function registerBuiltinFileViews(): void {
  if (registered) return;
  registered = true;
  fileViewRegistry.register({ id: ".canvas", label: "JSON Canvas", component: CanvasDocument });
  fileViewRegistry.register({ id: ".base", label: "Base", component: BaseView });
}

registerBuiltinFileViews();

/** A raw file in a pane: its registered view, or a note saying no view is on for it. */
export function FileViewHost(props: FileViewProps) {
  const views = useSyncExternalStore(fileViewRegistry.subscribe, fileViewRegistry.list, fileViewRegistry.list);
  const view = fileViewFor(props.doc, views);
  if (!view) {
    return <EmptyState variant="no-results" body="No view is on for this kind of file. Turn on the mod that opens it in Settings → Editor and writing → Mods." />;
  }
  const View = view.component;
  return <View {...props} />;
}
