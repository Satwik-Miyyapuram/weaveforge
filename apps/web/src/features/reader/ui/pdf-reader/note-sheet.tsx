import { useState } from "react";
import type { ReaderAnnotation } from "@weaveforge/core";
import { Button, IconButton } from "@/components/button";

/**
 * Phones (mock B): the picked margin pin's note in a sheet over the page foot,
 * the first pin's until one is tapped. Wide screens hide it in CSS; the Notes
 * pane shows the same notes as cards there.
 */
export function NoteSheet({
  notes,
  numbers,
  selectedId,
  paperId,
  onSelect,
  onEdit,
}: {
  notes: readonly ReaderAnnotation[];
  numbers: ReadonlyMap<string, number>;
  selectedId: string | null;
  paperId: string | undefined;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
}) {
  // Hidden until another pin is picked: the handle folds the sheet away.
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const index = Math.max(0, notes.findIndex((a) => a.id === selectedId));
  const note = notes[index];
  if (!note || hiddenFor === note.id) return null;
  const next = notes[(index + 1) % notes.length]!;
  return (
    <section className="pdf-reader-note-sheet" aria-label="Note">
      <div className="pdf-reader-note-sheet-handle">
        <IconButton label="Hide the note" size="sm" onClick={() => setHiddenFor(note.id)}>
          <span className="pdf-reader-note-sheet-grip" />
        </IconButton>
      </div>
      <strong className="pdf-reader-note-sheet-title">
        {numbers.get(note.id)} · {note.text?.trim() || `Page ${(note.anchor.zoteroPosition?.pageIndex ?? 0) + 1}`}
      </strong>
      <p className="pdf-reader-note-sheet-text">{note.comment}</p>
      <div className="pdf-reader-note-sheet-actions">
        <Button variant="secondary" size="sm" onClick={() => onEdit(note.id)}>
          Edit
        </Button>
        {paperId && (
          <Button variant="secondary" size="sm" href={`/papers?paper=${encodeURIComponent(paperId)}`}>
            Open in notes
          </Button>
        )}
        <Button variant="secondary" size="sm" disabled={notes.length < 2} onClick={() => onSelect(next.id)}>
          Next pin ›
        </Button>
      </div>
    </section>
  );
}
