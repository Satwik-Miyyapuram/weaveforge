import { readyCore } from "@/lib/rust-core";

/**
 * A note renamed takes its links with it (N1), and the rename box says how
 * many notes point at it first (N2), the way Obsidian does.
 */

/** "N notes link here", shown while a note is renamed. Null when none do. */
export function linksHereLabel(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "1 note links here" : `${count} notes link here`;
}

/**
 * How many other notes link to `id`, from the bodies loaded so far. A note
 * not opened yet has only its preview here, so this can undercount; the
 * rename itself reads every full body.
 */
export function linksHereCount(
  docs: readonly { kind: string; id: string; title: string; body: string }[],
  id: string,
): number {
  const notes = docs.filter((d) => d.kind === "vault_page").map((d) => ({ id: d.id, title: d.title, body: d.body }));
  return readyCore().noteBacklinks(notes, id).length;
}

export interface RelinkStore {
  /** The note's full body, or null when it is gone. */
  getBody(id: string): Promise<string | null>;
  /** Writes `body`, built on `baseBody`, so an edit saved since is merged rather than lost. */
  saveBody(id: string, body: string, baseBody: string): Promise<void>;
}

/**
 * After a rename from `oldTitle` to `newTitle`, rewrites `[[Old]]`,
 * `[[Old|alias]]` and `[[Old#heading]]` in each of `noteIds`. Reads full
 * bodies from the store, never previews, since saving a preview would cut
 * the note. Returns the ids it changed; a note it could not save is left as
 * it was and the rest go on.
 */
export async function relinkRenamed(
  noteIds: readonly string[],
  oldTitle: string,
  newTitle: string,
  store: RelinkStore,
): Promise<string[]> {
  const core = readyCore();
  const from = core.normalizeTitleKey(oldTitle);
  const to = newTitle.trim();
  if (!from || !to || core.normalizeTitleKey(to) === from) return [];
  const renames = new Map([[from, to]]);
  const changed: string[] = [];
  for (const id of noteIds) {
    try {
      const body = await store.getBody(id);
      if (body === null) continue;
      const next = core.rewriteWikilinks(body, renames);
      if (next === body) continue;
      await store.saveBody(id, next, body);
      changed.push(id);
    } catch {
      // One note that would not save keeps its old link; the others still move.
    }
  }
  return changed;
}
