/**
 * The link a caret sits in, read from the line's text: a Markdown link's target, or a bare
 * web address. Pure, so the context menu can offer "Copy link" without a DOM or a parser.
 */
const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)[^)]*\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

export function linkAt(line: string, column: number): string | null {
  for (const match of line.matchAll(MARKDOWN_LINK)) {
    const start = match.index ?? 0;
    if (column >= start && column <= start + match[0].length) return match[1] ?? null;
  }
  for (const match of line.matchAll(BARE_URL)) {
    const start = match.index ?? 0;
    const url = match[0].replace(TRAILING_PUNCTUATION, "");
    if (column >= start && column <= start + url.length) return url;
  }
  return null;
}
