/** The Papers header count (mock B): "41 papers · 17 read · 9 skimmed". */
export function papersCountLine(papers: readonly { status?: string | null }[]): string | undefined {
  if (!papers.length) return undefined;
  const count = (s: string) => papers.filter((p) => p.status === s).length;
  return `${papers.length} ${papers.length === 1 ? "paper" : "papers"} · ${count("read")} read · ${count("skimmed")} skimmed`;
}
