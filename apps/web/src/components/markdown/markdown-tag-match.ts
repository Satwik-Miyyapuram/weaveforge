/** Tags that start with what was typed after `#`, at most twenty, so the list stays short. */
const LIMIT = 20;

export function matchTags(tags: readonly string[], query: string): string[] {
  const q = query.toLowerCase();
  const out: string[] = [];
  for (const tag of tags) {
    if (out.length >= LIMIT) break;
    if (tag.toLowerCase().startsWith(q)) out.push(tag);
  }
  return out;
}
