/** Notes' Sort select and its Type and Folder filters. The stored sort is never trusted as-is. */
import type { VaultPageSummary } from "@weaveforge/core";

export type NoteSortKey = "edited" | "added" | "title";
export type NoteType = "note" | "canvas" | "folder";

export const NOTE_SORTS: readonly { value: NoteSortKey; label: string }[] = [
  { value: "edited", label: "Sort: Edited" },
  { value: "added", label: "Sort: Added" },
  { value: "title", label: "Sort: Title" },
];

export const NOTE_TYPES: readonly { value: NoteType; label: string }[] = [
  { value: "note", label: "Note" },
  { value: "canvas", label: "Canvas" },
  { value: "folder", label: "Folder" },
];

type Note = Pick<VaultPageSummary, "id" | "title" | "parentId" | "folder" | "kind" | "createdAt" | "updatedAt">;

/** Keeps a stored sort only when it is known; anything else is Edited. */
export function sanitizeNoteSort(raw: unknown): NoteSortKey {
  return NOTE_SORTS.some((s) => s.value === raw) ? (raw as NoteSortKey) : "edited";
}

const byKey: Record<NoteSortKey, (a: Note, b: Note) => number> = {
  edited: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  added: (a, b) => b.createdAt.localeCompare(a.createdAt),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
};

/** A sorted copy; the input keeps its order. */
export function sortNotes<N extends Note>(notes: readonly N[], key: NoteSortKey): N[] {
  return [...notes].sort(byKey[key]);
}

export function noteType(note: Note): NoteType {
  return note.folder ? "folder" : (note.kind ?? "note");
}

/** The folders a note can sit in, for the Folder filter. */
export function folderOptions(notes: readonly Note[]): { value: string; label: string }[] {
  return notes.filter((n) => n.folder).map((n) => ({ value: n.id, label: n.title }));
}

/** Notes of a picked type, directly in a picked folder; an empty pick keeps all. */
export function pickNoteFacets<N extends Note>(notes: readonly N[], pick: { types: readonly string[]; folders: readonly string[] }): N[] {
  return notes.filter(
    (n) =>
      (pick.types.length === 0 || pick.types.includes(noteType(n))) &&
      (pick.folders.length === 0 || (n.parentId !== undefined && pick.folders.includes(n.parentId))),
  );
}
