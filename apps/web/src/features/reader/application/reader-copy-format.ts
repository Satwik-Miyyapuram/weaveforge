/** Text the reader copies to the clipboard: a quote with its citation, or the filtered list as Markdown. */

export interface QuoteCiteInput {
  quote: string;
  title: string;
  authors?: string | null;
  year?: number | string | null;
  page?: number | null;
}

/** "> quote" lines, a blank line, then one "— Authors (Year), Title, p. N" line. */
export function formatQuoteWithCitation(input: QuoteCiteInput): string {
  const quoted = input.quote
    .trim()
    .split("\n")
    .map((line) => `> ${line.trimEnd()}`)
    .join("\n");
  const who = input.authors?.trim() ?? "";
  const year = input.year != null && String(input.year).trim() !== "" ? `(${String(input.year).trim()})` : "";
  const author = [who, year].filter(Boolean).join(" ");
  const page = input.page != null && input.page > 0 ? `p. ${input.page}` : "";
  const cite = [author, input.title.trim(), page].filter(Boolean).join(", ");
  return cite ? `${quoted}\n\n— ${cite}` : quoted;
}

export interface MarkdownAnnotation {
  text: string;
  comment: string;
  tags: string[];
  anchor: { zoteroPosition?: { pageIndex: number } | null };
}

/** One block per annotation: its quote, then a bullet with page, comment and tags. */
export function formatAnnotationsMarkdown(items: ReadonlyArray<MarkdownAnnotation>): string {
  return items
    .map((a) => {
      const quote = a.text.trim();
      const page = a.anchor.zoteroPosition ? `p. ${a.anchor.zoteroPosition.pageIndex + 1}` : "";
      const head = [page, a.comment.trim()].filter(Boolean).join(" — ");
      const tags = a.tags.map((t) => `#${t}`).join(" ");
      const bullet = [head, tags].filter(Boolean).join(" ");
      const parts = [quote ? `> ${quote}` : "", bullet ? `- ${bullet}` : ""].filter(Boolean);
      return parts.join("\n\n");
    })
    .filter(Boolean)
    .join("\n\n");
}
