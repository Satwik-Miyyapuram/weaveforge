import type { ISupervisionRepository, LogEntry, Milestone } from "@weaveforge/core";
import { RelayHttpError, RelayUnreachableError, type RelayShareClient } from "./relay-share-client";

/** The relay key of a member's supervision feed. */
export const supervisionFeedKey = (memberId: string) => `sup-${memberId}`;

interface FeedState {
  milestones: Milestone[];
  logs: LogEntry[];
  updatedAt: string;
}

/**
 * 0.9.12: in files mode a student's plan and logbook live in their workspace, so the
 * org server has nothing to show their supervisors. Each check-in puts them on the
 * relay as a JSON feed that only the student's supervisor chain may read. Reads fall
 * back to the org server when a member has no feed, or the relay can't be reached.
 */
export class RelaySupervisionFeed implements ISupervisionRepository {
  constructor(
    private readonly deps: {
      client: Pick<RelayShareClient, "share" | "putFeed" | "readFeed" | "listGrants" | "grant" | "revoke">;
      fallback: ISupervisionRepository;
    },
  ) {}

  async publish(input: { memberId: string; supervisorIds: readonly string[]; milestones: Milestone[]; logs: LogEntry[] }) {
    const key = supervisionFeedKey(input.memberId);
    await this.deps.client.share({ key, kind: "feed", state: new Uint8Array() });
    const state: FeedState = { milestones: input.milestones, logs: input.logs, updatedAt: new Date().toISOString() };
    await this.deps.client.putFeed(key, state);
    const grants = await this.deps.client.listGrants(key);
    // Someone no longer above the member (a changed supervisor) stops reading the feed.
    for (const g of grants) {
      if (g.grantee_user && !input.supervisorIds.includes(g.grantee_user)) await this.deps.client.revoke(g.id);
    }
    const granted = new Set(grants.map((g) => g.grantee_user));
    for (const user of input.supervisorIds) {
      if (!granted.has(user)) await this.deps.client.grant({ key, user, permission: "view" });
    }
  }

  async listMilestones(memberId: string): Promise<Milestone[]> {
    const feed = await this.read(memberId);
    return feed ? feed.milestones : this.deps.fallback.listMilestones(memberId);
  }

  async listLogs(memberId: string): Promise<LogEntry[]> {
    const feed = await this.read(memberId);
    return feed ? feed.logs : this.deps.fallback.listLogs(memberId);
  }

  async listMilestonesFor(memberIds: readonly string[]): Promise<Map<string, Milestone[]>> {
    return new Map(await Promise.all(memberIds.map(async (id) => [id, await this.listMilestones(id)] as const)));
  }

  async listLogsFor(memberIds: readonly string[]): Promise<Map<string, LogEntry[]>> {
    return new Map(await Promise.all(memberIds.map(async (id) => [id, await this.listLogs(id)] as const)));
  }

  /** The member's feed, or null when there is none to read (no feed, no access, no relay). */
  private async read(memberId: string): Promise<FeedState | null> {
    let state: unknown;
    try {
      ({ state } = await this.deps.client.readFeed(supervisionFeedKey(memberId)));
    } catch (error) {
      if (error instanceof RelayUnreachableError) return null;
      if (error instanceof RelayHttpError && (error.status === 403 || error.status === 404)) return null;
      throw error;
    }
    const value = (state ?? {}) as Partial<Record<keyof FeedState, unknown>>;
    return {
      milestones: Array.isArray(value.milestones) ? (value.milestones as Milestone[]) : [],
      logs: Array.isArray(value.logs) ? (value.logs as LogEntry[]) : [],
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
    };
  }
}
