/**
 * Use-case for mutating and removing existing papers.
 *
 * Orchestration only (DIP): loads via the repository, applies the change with a
 * fresh `updatedAt`, and persists — or deletes. Separate from AddPaperUseCase so
 * each class has a single reason to change (SRP).
 */

import { PaperValidationError, PAPER_STATUSES, type Paper, type PaperStatus } from "../domain/parts.js";
import type { IPaperRepository } from "../domain/parts.js";
import type { ITagManager, TagSource } from "../../tags/domain/parts.js";
import type { Clock } from "../../../shared/parts.js";
import { NotFoundError } from "../../../shared/errors.js";
import { rust } from "../../../shared/rust.js";

export interface UpdatePaperDeps {
  repository: IPaperRepository;
  tags: ITagManager;
  clock: Clock;
}

export class UpdatePaperUseCase {
  /** Tail of the update queue per paper id; see `enqueue`. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: UpdatePaperDeps) {}

  async setStatus(id: string, status: PaperStatus): Promise<Paper> {
    if (!PAPER_STATUSES.includes(status)) {
      throw new PaperValidationError(`Unknown status "${status}".`);
    }
    return this.mutate(id, (p) => ({ ...p, status }));
  }

  /**
   * Rename the paper. Blank is refused rather than stored: a paper with no
   * title has nothing to be listed, linked or cited by.
   */
  async setTitle(id: string, title: string): Promise<Paper> {
    const trimmed = rust().cleanPaperTitle(title);
    if (!trimmed) throw new PaperValidationError("A paper needs a title.");
    return this.mutate(id, (p) => ({ ...p, title: trimmed }));
  }

  /**
   * Reader-authored summary. `base` is the summary the editor started from, as read (untrimmed):
   * the store then refuses the save when the summary on disk is no longer that, so an edit made
   * outside since is not overwritten. Without it the save is unchecked.
   */
  async setSummary(id: string, summary: string, base?: string): Promise<Paper> {
    const seen = base === undefined ? undefined : (p: Paper): Paper => ({ ...p, summary: base || undefined });
    return this.mutate(id, (p) => ({ ...p, summary: rust().cleanPaperSummary(summary) }), seen);
  }

  async setRating(id: string, rating: number | undefined): Promise<Paper> {
    if (rating != null && !rust().ratingInRange(rating)) {
      throw new PaperValidationError("Rating must be between 1 and 5.");
    }
    return this.mutate(id, (p) => ({ ...p, rating }));
  }

  /**
   * Set or clear the paper's external identifiers.
   *
   * Citation alerts need one of these to query upstream, so a paper without
   * either is silently unwatchable. Blank input clears the field rather than
   * storing an empty string, so `Boolean(paper.doi || paper.arxivId)` stays a
   * reliable "can this be tracked" test.
   */
  async setIdentifiers(
    id: string,
    identifiers: { doi?: string; arxivId?: string },
  ): Promise<Paper> {
    const doi = rust().normalizeDoi(identifiers.doi) || undefined;
    const arxivId = identifiers.arxivId?.trim() || undefined;
    return this.mutate(id, (p) => ({ ...p, doi, arxivId }));
  }

  /**
   * Remember where this paper's PDF came from.
   *
   * A paper added from a reference list often has a DOI and a landing page
   * and nothing the reader can open; when the person finds the PDF themselves
   * and fetches it by address, that address is kept as the paper's open-access
   * copy — the same field a metadata source fills — so the reader resolves it
   * on every later open, on any device, without asking again. Only https;
   * blank clears it.
   */
  async setPdfSource(id: string, url: string | undefined): Promise<Paper> {
    const trimmed = rust().cleanPdfAddress(url);
    if (trimmed && !rust().isHttpsAddress(trimmed)) {
      throw new PaperValidationError("A PDF address must start with https://.");
    }
    return this.mutate(id, (p) => {
      const metadata = { ...(p.metadata ?? {}) };
      if (trimmed) metadata.openAccessPdf = trimmed;
      else delete metadata.openAccessPdf;
      return { ...p, metadata };
    });
  }

  /**
   * Fill missing bibliographic metadata (year, venue, url, doi, openAccessPdf)
   * atomically in one save without overwriting already-populated fields.
   */
  async enrichMetadata(
    id: string,
    patch: {
      year?: number;
      venue?: string;
      url?: string;
      doi?: string;
      openAccessPdf?: string;
    },
  ): Promise<Paper> {
    const normDoi = patch.doi ? rust().normalizeDoi(patch.doi) || undefined : undefined;
    const cleanVenue = patch.venue?.trim() || undefined;
    const cleanUrl = patch.url?.trim() || undefined;
    const cleanPdf = patch.openAccessPdf ? rust().cleanPdfAddress(patch.openAccessPdf) : undefined;
    const validPdf = cleanPdf && rust().isHttpsAddress(cleanPdf) ? cleanPdf : undefined;
    const validYear =
      typeof patch.year === "number" && Number.isInteger(patch.year) && patch.year > 0
        ? patch.year
        : undefined;

    return this.mutate(id, (p) => {
      const next: Paper = { ...p };
      if (validYear !== undefined && !p.year) next.year = validYear;
      if (cleanVenue && !p.venue) next.venue = cleanVenue;
      if (cleanUrl && !p.url) next.url = cleanUrl;
      if (normDoi && !p.doi) next.doi = normDoi;
      if (validPdf && !p.metadata?.openAccessPdf) {
        next.metadata = { ...(p.metadata ?? {}), openAccessPdf: validPdf };
      }
      return next;
    });
  }

  /** Union the given tags into the paper's existing tags (idempotent). */
  async mergeTags(id: string, tags: string[], source: TagSource = "manual"): Promise<Paper> {
    return this.deps.tags.mergeTags(id, tags, source);
  }

  /** Record an uploaded image's storage path on the paper. */
  async addImage(id: string, path: string): Promise<Paper> {
    const p = rust().cleanImagePath(path);
    if (!p) throw new PaperValidationError("Image path is required.");
    return this.mutate(id, (paper) => ({
      ...paper,
      metadata: { ...paper.metadata, images: [...imagesOf(paper), p] },
    }));
  }

  /** Forget an image's storage path (the file itself is deleted by the store). */
  async removeImage(id: string, path: string): Promise<Paper> {
    return this.mutate(id, (paper) => ({
      ...paper,
      metadata: {
        ...paper.metadata,
        images: imagesOf(paper).filter((x) => x !== path),
      },
    }));
  }

  async remove(id: string): Promise<void> {
    return this.enqueue(id, () => this.deps.repository.delete(id));
  }

  private mutate(id: string, change: (p: Paper) => Paper, seen?: (p: Paper) => Paper): Promise<Paper> {
    return this.enqueue(id, () => this.apply(id, change, seen));
  }

  /**
   * Updates to one paper run one after another. Two at once (a note save and a
   * status change) each read the row, and the later save wrote the earlier,
   * stale row back over the other's change. Different papers never wait.
   * A delete waits for parked updates, so an update cannot write the row back after it.
   */
  private enqueue<T>(id: string, job: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const run = previous.then(job);
    // The tail never rejects, so one failed update does not block the next.
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, tail);
    void tail.then(() => {
      if (this.queues.get(id) === tail) this.queues.delete(id);
    });
    return run;
  }

  private async apply(
    id: string,
    change: (p: Paper) => Paper,
    seen?: (p: Paper) => Paper,
  ): Promise<Paper> {
    const existing = await this.deps.repository.getById(id);
    if (!existing) {
      // NotFound, not Validation: see the vault use case for the reasoning.
      throw new NotFoundError(`No paper with id "${id}".`);
    }
    const updated = { ...change(existing), updatedAt: this.deps.clock.nowIso() };
    await (seen ? this.deps.repository.save(updated, seen(existing)) : this.deps.repository.save(updated));
    return updated;
  }
}

/** Storage paths of a paper's attached images (kept in metadata.images). */
export function imagesOf(paper: Paper): string[] {
  return rust().imagesOf(paper.metadata);
}
