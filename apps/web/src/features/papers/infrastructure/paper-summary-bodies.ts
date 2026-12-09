/**
 * 0.9.12: a paper's summary seen as the text of a shared item, so the note
 * bring-in (merge, stop sharing, history) works on papers unchanged.
 */
import { ConflictError } from "@weaveforge/core";
import type { NoteBodies } from "@/features/collab/application/bring-in";

const WRITE_ATTEMPTS = 5;

export function paperSummaryBodies(
  papers: {
    getById(id: string): Promise<{ summary?: string } | null>;
    replaceSummary(id: string, expected: string | undefined, next: string, updatedAt: string): Promise<boolean>;
  },
  now: () => Date = () => new Date(),
): NoteBodies {
  return {
    async getById(id) {
      const paper = await papers.getById(id);
      return paper ? { body: paper.summary ?? "" } : null;
    },
    async update(id, input) {
      const next = input.body ?? "";
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
        const paper = await papers.getById(id);
        if (!paper) throw new ConflictError(`Paper ${id} not found; not saved.`);
        // A false means the file changed between the read and the write; read again.
        if (await papers.replaceSummary(id, paper.summary, next, now().toISOString())) return;
      }
      throw new ConflictError(`Paper ${id} kept changing on disk; not saved.`);
    },
  };
}
