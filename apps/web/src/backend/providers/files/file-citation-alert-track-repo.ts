/**
 * Citation alert watches from files (0.9.7). Since 0.9.15 a watch lives in its paper's
 * project settings file under `citationAlerts.<paper key>` (`paperSlot`), so it moves
 * and goes to the trash with the project. `listForProject` returns the open project's watches.
 */
import type { CitationAlertTrack, ICitationAlertTrackRepository, NewCitationAlertTrackInput } from "@weaveforge/core";
import type { RootLike } from "./file-entity-store";
import { activeOrNone, paperIdOf, paperSlot, type ProjectSettings } from "./project-settings";

type Stored = { id: string; trackedAt: string; lastCheckedAt?: string; seenCitingIds: string[] };

export type CitationAlertTrackFailure = { paperId: string; error: string };

function storedProblem(v: unknown): string | null {
  if (v === null || typeof v !== "object") return "entry is not an object";
  const s = v as Partial<Record<keyof Stored, unknown>>;
  if (typeof s.id !== "string") return "id is not a string";
  if (typeof s.trackedAt !== "string") return "trackedAt is not a string";
  if (s.lastCheckedAt !== undefined && typeof s.lastCheckedAt !== "string") return "lastCheckedAt is not a string";
  if (!Array.isArray(s.seenCitingIds) || !s.seenCitingIds.every((id) => typeof id === "string")) {
    return "seenCitingIds is not a string[]";
  }
  return null;
}

function toTrack(paperId: string, stored: Stored): CitationAlertTrack {
  return {
    id: stored.id,
    paperId,
    trackedAt: stored.trackedAt,
    lastCheckedAt: stored.lastCheckedAt,
    seenCitingIds: [...stored.seenCitingIds],
  };
}

export class FileCitationAlertTrackRepository implements ICitationAlertTrackRepository {
  private readonly failureByPaper = new Map<string, string>();

  constructor(
    private readonly projects: ProjectSettings,
    private readonly active: RootLike,
  ) {}

  /** Malformed stored watches seen so far, one per paper. They are skipped, never thrown. */
  async failures(): Promise<CitationAlertTrackFailure[]> {
    return [...this.failureByPaper].map(([paperId, error]) => ({ paperId, error }));
  }

  async track(input: NewCitationAlertTrackInput): Promise<CitationAlertTrack> {
    const raw = await this.raw(input.paperId);
    if (raw !== undefined && !this.check(input.paperId, raw)) {
      throw new Error(`Citation watch for paper "${input.paperId}" is malformed; it was left as stored.`);
    }
    const existing = raw === undefined ? null : (raw as Stored);
    const now = new Date().toISOString();
    const stored: Stored = {
      id: existing?.id ?? crypto.randomUUID(),
      trackedAt: existing?.trackedAt ?? now,
      lastCheckedAt: input.lastCheckedAt ?? existing?.lastCheckedAt,
      seenCitingIds: [...(input.seenCitingIds ?? existing?.seenCitingIds ?? [])],
    };
    await this.write(input.paperId, stored);
    return toTrack(input.paperId, stored);
  }

  async untrack(paperId: string): Promise<void> {
    await this.write(paperId, undefined);
  }

  async listForProject(): Promise<CitationAlertTrack[]> {
    const project = activeOrNone(this.active);
    const all = await this.projects.get(project, ["citationAlerts"]);
    if (!all || typeof all !== "object") return [];
    return Object.entries(all as Record<string, unknown>)
      .map(([key, raw]) => [paperIdOf(project, key), raw] as const)
      .filter(([paperId, raw]) => this.check(paperId, raw))
      .map(([paperId, raw]) => toTrack(paperId, raw as Stored));
  }

  async getByPaperId(paperId: string): Promise<CitationAlertTrack | null> {
    const stored = await this.read(paperId);
    return stored ? toTrack(paperId, stored) : null;
  }

  async save(track: CitationAlertTrack): Promise<void> {
    const raw = await this.raw(track.paperId);
    if (raw !== undefined && !this.check(track.paperId, raw)) {
      throw new Error(`Citation watch for paper "${track.paperId}" is malformed; it was left as stored.`);
    }
    const stored: Stored = {
      id: track.id,
      trackedAt: track.trackedAt,
      lastCheckedAt: track.lastCheckedAt,
      seenCitingIds: [...track.seenCitingIds],
    };
    await this.write(track.paperId, stored);
  }

  private raw(paperId: string): Promise<unknown> {
    const { project, key } = paperSlot(paperId, this.active);
    return this.projects.get(project, ["citationAlerts", key]);
  }

  private write(paperId: string, stored: Stored | undefined): Promise<void> {
    const { project, key } = paperSlot(paperId, this.active);
    return this.projects.set(project, ["citationAlerts", key], stored);
  }

  private async read(paperId: string): Promise<Stored | null> {
    const raw = await this.raw(paperId);
    return this.check(paperId, raw) ? (raw as Stored) : null;
  }

  private check(paperId: string, raw: unknown): boolean {
    const problem = storedProblem(raw);
    if (problem === null) {
      this.failureByPaper.delete(paperId);
      return true;
    }
    this.failureByPaper.set(paperId, problem);
    return false;
  }
}
