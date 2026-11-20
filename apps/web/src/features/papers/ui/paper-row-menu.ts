import type { MenuItem } from "../../../components/menu";

/** What a card or a table row can do with a paper, as menu items. Shared so both offer the same actions. */
export interface PaperRowMenu {
  /** A remote PDF or web page the reader can open. */
  hasReader: boolean;
  openNote: () => void;
  openReader: () => void;
  copyReference: () => void;
  copyBibtex: () => void;
}

export function paperRowMenuItems(m: PaperRowMenu): MenuItem[] {
  const items: MenuItem[] = [{ id: "open-note", label: "Open note", onSelect: m.openNote }];
  if (m.hasReader) items.push({ id: "open-reader", label: "Open in reader", onSelect: m.openReader });
  items.push(
    { id: "copy-reference", label: "Copy reference", onSelect: m.copyReference },
    { id: "copy-bibtex", label: "Copy BibTeX", onSelect: m.copyBibtex },
  );
  return items;
}

/** The reader can open a paper whose record names a remote PDF or a web link. Local PDFs need the note page. */
export function rowHasRemoteReader(p: {
  url?: string | null;
  arxivId?: string | null;
  metadata?: Record<string, unknown> | null;
}): boolean {
  const oa = p.metadata?.["openAccessPdf"];
  return Boolean(p.url || p.arxivId || (typeof oa === "string" && oa));
}
