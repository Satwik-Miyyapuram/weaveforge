/** A body the note editor stored, and the list's body it was stored over. */
export interface StoredBody {
  readonly pageId: string;
  readonly over: string;
  readonly body: string;
}

/**
 * The body a note's header counts. The notes list reloads only on Read or when the note
 * closes, so while the list still holds the body a save was stored over, the stored one
 * is newer. Once the list holds any other body (the save itself, or an outside edit), the
 * list's wins.
 */
export function headerBody(pageId: string, listBody: string, stored: StoredBody | null): string {
  return stored && stored.pageId === pageId && stored.over === listBody ? stored.body : listBody;
}
