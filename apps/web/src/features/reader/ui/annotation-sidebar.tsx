"use client";

import Link from "next/link";
import { useMemo, useState, type MouseEvent } from "react";
import { type QuotationType, type ReaderAnnotation } from "@weaveforge/core";
import { copyText, QUOTATION_TYPE_LABELS } from "@/lib/parts";
import { usePersistedState } from "@/lib/hooks/parts";
import { showToast } from "@/lib/toast";
import { readyCore } from "@/lib/rust-core";
import { READER_ANNOTATION_COLORS } from "../application/parts";
import { formatAnnotationsMarkdown } from "../application/reader-copy-format";
import type { AnnotationBacklinkTarget } from "@weaveforge/wasm";
import { Select } from "@/components/select";
import { Button, IconButton } from "@/components/button";
import { MarkdownField } from "@/components/markdown-field";
import { MarkdownInline } from "@/components/markdown/markdown";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { openContextMenu } from "@/components/context-menu-store";
import type { MenuItem } from "@/components/menu";
import { RowButton, Swatch } from "@/components/controls";
import { SegmentedControl } from "@/components/segmented-control";

export interface ReportSectionOption {
  id: string;
  title: string;
}

interface AnnotationSidebarProps {
  annotations: ReaderAnnotation[];
  quotationTypes?: Map<string, QuotationType>;
  paperTitle: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Local edit affordances — only for origin === "local". */
  canEditLocal?: boolean;
  reportSections?: ReportSectionOption[];
  pinsByKey?: Map<string, string | null>;
  onUpdateLocal?: (
    id: string,
    patch: { comment?: string; tags?: string[]; color?: string },
  ) => Promise<unknown>;
  onRemoveLocal?: (id: string) => void;
  onPinLocal?: (ann: ReaderAnnotation, sectionId: string | null) => Promise<void>;
  backlinks?: AnnotationBacklinkTarget[];
}

export function AnnotationSidebar({
  annotations,
  quotationTypes,
  paperTitle,
  selectedId,
  onSelect,
  canEditLocal = false,
  reportSections = [],
  pinsByKey,
  onUpdateLocal,
  onRemoveLocal,
  onPinLocal,
  backlinks = [],
}: AnnotationSidebarProps) {
  // Remembered between visits (P11), like the tab that holds this list.
  const [kindFilter, setKindFilter] = usePersistedState<AnnotationKindFilter>("reader.sidebar.kind", "all");
  const [searchQuery, setSearchQuery] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [pageFilter, setPageFilter] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const tags = useMemo(() => {
    const set = new Set<string>();
    for (const a of annotations) for (const t of a.tags) set.add(t);
    return [...set].sort();
  }, [annotations]);

  const showFilters = annotations.length > FILTER_AT;
  const q = searchQuery.trim().toLowerCase();
  const filtered = annotations.filter((a) => {
    if (q) {
      const hay = `${a.text} ${a.comment} ${a.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (!showFilters) return true;
    if (!matchesKind(a, kindFilter)) return false;
    if (tagFilter && !a.tags.includes(tagFilter)) return false;
    if (pageFilter.trim() !== "") {
      // Compare as numbers: a string compare makes "01" or a stray space match
      // nothing, with no indication why the list went empty.
      const wanted = Number(pageFilter);
      const page = a.anchor.zoteroPosition?.pageIndex;
      if (!Number.isFinite(wanted) || page == null || page + 1 !== wanted) return false;
    }
    return true;
  });

  async function copyCite(a: ReaderAnnotation) {
    const quote = (a.text || a.comment).trim();
    if (!quote) return;
    try {
      await navigator.clipboard.writeText(readyCore().formatQuoteCiteClipboard(quote, paperTitle));
    } catch {
      /* clipboard may be unavailable */
    }
  }

  async function copyFilteredMarkdown() {
    const ok = await copyText(formatAnnotationsMarkdown(filtered));
    showToast(ok ? `Copied ${filtered.length} as Markdown` : "Could not copy to the clipboard");
  }

  function deleteFiltered() {
    const local = filtered.filter((a) => a.origin === "local");
    if (!onRemoveLocal || local.length === 0) return;
    setPendingDelete(local.map((a) => a.id));
  }

  function removeAnnotations(ids: string[]) {
    if (!onRemoveLocal) return;
    for (const id of ids) onRemoveLocal(id);
    showToast(`Deleted ${ids.length} annotation(s)`);
  }

  /** Ids awaiting the in-app confirmation (not window.confirm, which ignores the theme). */
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);

  /** One "⋯" menu for the filtered list: copy always, delete only when local marks can be removed. */
  function openFilteredMenu(event: MouseEvent<HTMLButtonElement>) {
    const items: MenuItem[] = [
      { id: "copy-filtered", label: "Copy filtered as Markdown", onSelect: () => void copyFilteredMarkdown() },
    ];
    if (canEditLocal && onRemoveLocal && filtered.some((a) => a.origin === "local")) {
      items.push({ id: "delete-filtered", label: "Delete filtered", danger: true, onSelect: deleteFiltered });
    }
    openContextMenu(event, items);
  }

  function beginEdit(a: ReaderAnnotation) {
    setEditingId(a.id);
    setDraftComment(a.comment);
    setDraftTags(a.tags.join(", "));
  }

  async function saveEdit(a: ReaderAnnotation) {
    if (!onUpdateLocal) return;
    setBusyId(a.id);
    try {
      const tagsNext = draftTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      await onUpdateLocal(a.id, { comment: draftComment, tags: tagsNext });
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <aside className="pdf-reader-sidebar" aria-label="Annotations">
      {annotations.length > 0 && (
        <div className="pdf-reader-sidebar-head">
          <input
            type="search"
            className="search-input"
            placeholder="Search annotations…"
            aria-label="Search annotations"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {filtered.length > 0 && (
            <IconButton label="Filtered annotations actions" size="sm" onClick={openFilteredMenu}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="19" cy="12" r="2" />
              </svg>
            </IconButton>
          )}
        </div>
      )}
      {/* What the list shows. Pressed buttons rather than a tablist: they
          filter one list, they do not switch between panels. Mock B keeps a
          short list plain; the filters come once it grows. */}
      {showFilters && (
      <>
      <SegmentedControl label="Show" className="pdf-reader-sidebar-kinds" value={kindFilter} onChange={setKindFilter} options={KIND_CHOICES} />
      <div className="pdf-reader-sidebar-filters">
        {tags.length > 0 && (
        <Select
          aria-label="Filter by tag"
          value={tagFilter}
          onChange={(e) => setTagFilter(e.target.value)}
        >
          <option value="">All tags</option>
          {tags.map((t) => (
            <option key={t} value={t}>
              #{t}
            </option>
          ))}
        </Select>
        )}
        <input
          type="number"
          min={1}
          placeholder="Page"
          aria-label="Filter by page"
          value={pageFilter}
          onChange={(e) => setPageFilter(e.target.value)}
        />
      </div>
      </>
      )}
      <ul className="pdf-reader-sidebar-list">
        {filtered.map((a) => {
          const qType = a.zoteroKey ? quotationTypes?.get(a.zoteroKey) : undefined;
          const pinKey = readyCore().annotationPinKey(a.id, a.zoteroKey);
          const pinnedSection = pinsByKey?.get(pinKey) ?? null;
          const localEditable = canEditLocal && a.origin === "local";
          return (
            <li key={a.id}>
              <RowButton current={selectedId === a.id} onClick={() => onSelect(a.id)}>
                <span className="pdf-reader-note-card" style={{ ["--note-tint" as string]: a.color }}>
                  <span className="pdf-reader-note-label">
                    {a.anchor.zoteroPosition ? `p. ${a.anchor.zoteroPosition.pageIndex + 1} · ` : ""}
                    {a.type}
                    {qType ? ` · ${QUOTATION_TYPE_LABELS[qType]}` : ""}
                    {a.origin === "local" ? " · local" : ""}
                    {a.syncState ? ` · ${a.syncState}` : ""}
                  </span>
                  {editingId !== a.id && (
                    <span className="pdf-reader-note-text">
                      {a.comment ? <MarkdownInline>{a.comment}</MarkdownInline> : a.text}
                    </span>
                  )}
                </span>
              </RowButton>
              {selectedId === a.id && (
              <>
              <div className="pdf-reader-sidebar-actions">
                {(a.text || a.comment) && (
                  <Button variant="ghost" size="sm" onClick={() => void copyCite(a)}>
                    Copy quote + cite
                  </Button>
                )}
                {localEditable && editingId !== a.id && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => beginEdit(a)}>
                      Edit
                    </Button>
                    <Button
                     
                      variant="ghost" size="sm"
                      disabled={busyId === a.id}
                      onClick={() => onRemoveLocal?.(a.id)}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </div>
              {localEditable && editingId === a.id && (
                <div className="pdf-reader-sidebar-edit">
                  <span id={`ann-comment-${a.id}`} className="sr-only">Comment</span>
                  <MarkdownField
                    labelledBy={`ann-comment-${a.id}`}
                    value={draftComment}
                    onChange={setDraftComment}
                    className="md-field"
                  />
                  <input
                    aria-label="Tags"
                    placeholder="tags, comma, separated"
                    value={draftTags}
                    onChange={(e) => setDraftTags(e.target.value)}
                  />
                  <div className="pdf-reader-create-colors" role="group" aria-label="Colour">
                    {READER_ANNOTATION_COLORS.map((color) => (
                      <Swatch
                        key={color}
                        label={`Set colour ${color}`}
                        colour={color}
                        selected={a.color === color}
                        disabled={busyId === a.id}
                        onClick={() => void onUpdateLocal?.(a.id, { color })}
                      />
                    ))}
                  </div>
                  <div className="pdf-reader-sidebar-actions">
                    <Button size="sm"
                      disabled={busyId === a.id}
                      onClick={() => void saveEdit(a)}
                    >
                      Save
                    </Button>
                    <Button variant="cancel" size="sm" onClick={() => setEditingId(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
              {localEditable && reportSections.length > 0 && onPinLocal && (
                <label className="pdf-reader-sidebar-pin">
                  <span className="muted">Pin to section</span>
                  <Select
                    aria-label="Pin annotation to report section"
                    title="Attach this annotation to a report section so it shows there"
                    value={pinnedSection ?? ""}
                    disabled={busyId === a.id}
                    onChange={(e) => {
                      const v = e.target.value || null;
                      void onPinLocal(a, v);
                    }}
                  >
                    <option value="">Not pinned</option>
                    {reportSections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title || "Untitled section"}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              </>
              )}
            </li>
          );
        })}
        {filtered.length === 0 && (
          <li className="muted">
            {annotations.length === 0
              ? "No annotations yet. Select text on the page to highlight it."
              : "No annotations match these filters."}
          </li>
        )}
      </ul>
      {backlinks.length > 0 && (
        <div className="pdf-reader-backlinks" aria-label="Annotation backlinks">
          <strong>Cited in</strong>
          <ul>
            {backlinks.map((b) => (
              <li key={`${b.kind}:${b.id}`}>
                <Link
                  href={
                    b.kind === "report_section"
                      ? `/report?section=${encodeURIComponent(b.id)}`
                      : `/notes?page=${encodeURIComponent(b.id)}`
                  }
                >
                  {b.kind === "report_section" ? "Report" : "Note"} · {b.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pendingDelete && (
        <ConfirmDialog
          title="Delete annotations"
          body={`Delete ${pendingDelete.length} filtered annotation(s)? This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            const ids = pendingDelete;
            setPendingDelete(null);
            removeAnnotations(ids);
          }}
          onClose={() => setPendingDelete(null)}
        />
      )}
    </aside>
  );
}

type AnnotationKindFilter = "all" | "highlights" | "comments";

/** Mock B: the kind and tag/page filters show only once the list is longer than this. */
const FILTER_AT = 6;

const KIND_CHOICES: ReadonlyArray<{ value: AnnotationKindFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "highlights", label: "Highlights" },
  { value: "comments", label: "Comments" },
];

/** A comment is any mark that carries words of the reader's own. */
function matchesKind(a: ReaderAnnotation, kind: AnnotationKindFilter): boolean {
  if (kind === "highlights") return a.type === "highlight" || a.type === "underline";
  if (kind === "comments") return a.type === "note" || a.type === "text" || a.comment.trim() !== "";
  return true;
}
