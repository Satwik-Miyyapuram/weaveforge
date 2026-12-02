/**
 * Whether a note's strokes folder (`x/foo.note.ink/`) is shared with another note.
 * No in-app path renames a note file today (titles live in frontmatter), so strokes never move.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";

/**
 * Whether another note that still exists keeps its strokes in `notePath`'s
 * strokes folder (`x/foo.md` and a legacy `x/foo.ink.md` share `x/foo.ink`).
 */
export async function inkFolderShared(fs: IWorkspaceFs, notePath: string): Promise<boolean> {
  const sharer = readyCore().inkStrokesDirSharer(notePath);
  return sharer !== undefined && (await fs.stat(sharer)) !== null;
}
