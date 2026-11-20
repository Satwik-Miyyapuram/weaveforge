/**
 * What a `[[` query means. Only the note name before a `#heading` or a `|alias` is completable:
 * once a separator is typed the note is fixed, and a list of notes would replace the wrong text.
 */
export interface WikilinkQuery {
  note: string;
  completable: boolean;
}

export function parseWikilinkQuery(query: string): WikilinkQuery {
  const cut = query.search(/[#|]/);
  if (cut === -1) return { note: query.trim(), completable: true };
  return { note: query.slice(0, cut).trim(), completable: false };
}
