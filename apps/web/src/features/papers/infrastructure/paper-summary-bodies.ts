/**
 * 0.9.12: a paper's summary seen as the text of a shared item, so the note
 * bring-in (merge, stop sharing, history) works on papers unchanged.
 */
import { ConflictError } from "@weaveforge/core";
import type { NoteBodies } from "@/features/collab/application/bring-in";
import { typedCore } from "@/lib/rust-core";

const WRITE_ATTEMPTS = 5;

type SharedPaper = {
  summary?: string;
  title?: string;
  authors?: readonly string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
};

/** The summary, or the title and reference when there is none, so a share is never blank. */
function shownBody(paper: SharedPaper): string {
  if (paper.summary?.trim()) return paper.summary;
  return `# ${paper.title ?? "Untitled paper"}\n\n${typedCore().formatReference({ ...paper, authors: paper.authors ?? [] })}`;
}

export function paperSummaryBodies(
  papers: {
    getById(id: string): Promise<SharedPaper | null>;
    replaceSummary(id: string, expected: string | undefined, next: string, updatedAt: string): Promise<boolean>;
  },
  now: () => Date = () => new Date(),
): NoteBodies {
  return {
    async getById(id) {
      const paper = await papers.getById(id);
      return paper ? { body: shownBody(paper) } : null;
    },
    async update(id, input) {
      const next = input.body ?? "";
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
        const paper = await papers.getById(id);
        if (!paper) throw new ConflictError(`Paper ${id} not found; not saved.`);
        // The unchanged fallback text is not an edit; keep the summary empty.
        if (!paper.summary?.trim() && next === shownBody(paper)) return;
        // A false means the file changed between the read and the write; read again.
        if (await papers.replaceSummary(id, paper.summary, next, now().toISOString())) return;
      }
      throw new ConflictError(`Paper ${id} kept changing on disk; not saved.`);
    },
  };
}
