/** The counts a Zotero sync returns, as one line. "Added here" is what was pulled from Zotero. */
export function formatZoteroSyncMessage(r: {
  pushed: number;
  pulled: number;
  deletedLocal: number;
  deletesSkipped?: number;
}): string {
  const parts: string[] = [];
  if (r.pulled > 0) parts.push(`${r.pulled} added here`);
  if (r.pushed > 0) parts.push(`${r.pushed} sent to Zotero`);
  if (r.deletedLocal > 0) parts.push(`${r.deletedLocal} removed here`);
  // Still in Zotero outside this sync (another collection or untitled), so not removed here.
  if (r.deletesSkipped) parts.push(`${r.deletesSkipped} kept (still in Zotero outside this sync)`);
  return parts.length === 0 ? "Zotero is up to date." : `Zotero sync: ${parts.join(", ")}.`;
}
