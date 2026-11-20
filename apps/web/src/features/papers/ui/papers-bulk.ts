import type { Paper } from "@weaveforge/core";
import type { MenuItem } from "../../../components/menu";

/** A new set with `id` added, or taken out if it was there. The old set is not changed. */
export function toggleSelected(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export interface BulkPaperMenu {
  count: number;
  statuses: readonly string[];
  statusLabel: (status: string) => string;
  setStatus: (status: string) => void;
  copyBibtex: () => void;
  clear: () => void;
}

/** The right-click menu on a picked row: it acts on every picked paper. */
export function bulkPaperMenuItems(m: BulkPaperMenu): MenuItem[] {
  const noun = `${m.count} paper${m.count === 1 ? "" : "s"}`;
  return [
    {
      id: "bulk-status",
      label: `Reading status for ${noun}`,
      submenu: m.statuses.map((status) => ({
        id: `bulk-status-${status}`,
        label: m.statusLabel(status),
        onSelect: () => m.setStatus(status),
      })),
    },
    { id: "bulk-bibtex", label: `Copy BibTeX for ${noun}`, onSelect: m.copyBibtex },
    { id: "sep-bulk", label: "", kind: "separator" },
    { id: "bulk-clear", label: "Clear selection", onSelect: m.clear },
  ];
}

export interface BulkStatusDeps {
  setStatus: (id: string, status: string) => Promise<Paper>;
  onReplace: (paper: Paper) => void;
  isReadOnly: (id: string) => boolean;
}

/** Sets the status one paper at a time; a shared paper is skipped and a failure stops only that paper. */
export async function runBulkStatus(
  deps: BulkStatusDeps,
  ids: readonly string[],
  status: string,
): Promise<{ changed: number; failed: number; skipped: number }> {
  let changed = 0;
  let failed = 0;
  let skipped = 0;
  for (const id of ids) {
    if (deps.isReadOnly(id)) {
      skipped += 1;
      continue;
    }
    try {
      deps.onReplace(await deps.setStatus(id, status));
      changed += 1;
    } catch {
      failed += 1;
    }
  }
  return { changed, failed, skipped };
}

/** Each paper's text, in order, joined by a blank line. A paper with no text (gone) is left out. */
export async function joinPaperTexts(ids: readonly string[], textFor: (id: string) => Promise<string | null>): Promise<string> {
  const texts: string[] = [];
  for (const id of ids) {
    const text = await textFor(id);
    if (text) texts.push(text);
  }
  return texts.join("\n\n");
}
