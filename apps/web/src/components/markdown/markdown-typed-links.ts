/**
 * Whether the editor should scan for finished `[[links]]` to offer creating. Scanning is only
 * useful when the text or caret moved and someone can actually create the note.
 */
export interface TypedLinkTransaction {
  docChanged: boolean;
  selectionSet: boolean;
  focusChanged: boolean;
}

export function shouldScanTypedLinks(tr: TypedLinkTransaction, hasCreateHandler: boolean): boolean {
  if (!hasCreateHandler) return false;
  return tr.docChanged || tr.selectionSet || tr.focusChanged;
}
