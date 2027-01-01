import type { Paper } from "@weaveforge/core";

export interface HighlightEntry {
  id: string;
  paperId: string;
  paperTitle: string;
  text: string;
  comment?: string;
  page?: number;
  color?: string;
  tags: string[];
  href: string;
}

interface RawAnnotation {
  key?: string;
  kind?: string;
  text?: string;
  comment?: string;
  page?: number | string;
  color?: string;
  tags?: string[];
}

/** Collects all stored highlights & annotations across every paper in the project. */
export function collectAllPaperHighlights(papers: readonly Paper[]): HighlightEntry[] {
  const out: HighlightEntry[] = [];
  for (const paper of papers) {
    const raw = (paper.metadata?.["annotations"] as RawAnnotation[] | undefined) ?? [];
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i]!;
      const text = (a.text ?? a.comment ?? "").trim();
      if (!text) continue;
      const pageNum = a.page !== undefined ? Number(a.page) : NaN;
      const page = Number.isInteger(pageNum) && pageNum > 0 ? pageNum : undefined;
      const pageIndex = page ? page - 1 : 0;
      out.push({
        id: `${paper.id}:${a.key ?? i}`,
        paperId: paper.id,
        paperTitle: paper.title,
        text,
        comment: a.text && a.comment ? a.comment.trim() : undefined,
        page,
        color: a.color,
        tags: a.tags ?? [],
        href: `/reader?paper=${encodeURIComponent(paper.id)}&page=${pageIndex}`,
      });
    }
  }
  return out;
}

/** Filters highlights by free-text query and/or tag. */
export function filterHighlights(
  entries: readonly HighlightEntry[],
  query: string,
  tag?: string,
): HighlightEntry[] {
  const q = query.trim().toLowerCase();
  const t = tag?.trim().toLowerCase();
  return entries.filter((e) => {
    if (t && !e.tags.some((x) => x.toLowerCase() === t)) return false;
    if (!q) return true;
    return (
      e.text.toLowerCase().includes(q) ||
      (e.comment?.toLowerCase().includes(q) ?? false) ||
      e.paperTitle.toLowerCase().includes(q) ||
      e.tags.some((x) => x.toLowerCase().includes(q))
    );
  });
}
