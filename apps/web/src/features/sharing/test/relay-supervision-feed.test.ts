/**
 * 0.9.12 supervision: a student's plan and logbook as a relay feed their supervisors may read.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import type { ISupervisionRepository, LogEntry, Milestone } from "@weaveforge/core";
import { RelayHttpError, RelayUnreachableError } from "../infrastructure/relay-share-client";
import { RelaySupervisionFeed, supervisionFeedKey } from "../infrastructure/relay-supervision-feed";

const M = { id: "m1", title: "Plan", status: "todo", dependencies: [], compute: [], createdAt: "2026-12-01" } as unknown as Milestone;
const L = { id: "l1", entryDate: "2026-12-02", kind: "note", body: "did", links: [], createdAt: "2026-12-02" } as unknown as LogEntry;

function fakes(feeds: Record<string, unknown> = {}, grants: { id?: string; target_id: string; grantee_user: string | null }[] = []) {
  const calls: string[] = [];
  const client = {
    async share(input: { key: string; kind: string; state: Uint8Array }) {
      calls.push(`share ${input.key} ${input.kind} ${input.state.length}`);
    },
    async putFeed(key: string, value: unknown) {
      calls.push(`put ${key}`);
      feeds[key] = value;
    },
    async readFeed(key: string) {
      calls.push(`read ${key}`);
      const value = feeds[key];
      if (value === "unreachable") throw new RelayUnreachableError(new Error("down"));
      if (value === "forbidden") throw new RelayHttpError(403, "No access to this document.");
      if (value === undefined) throw new RelayHttpError(404, "No such document.");
      return { state: value, epoch: 1 };
    },
    async listGrants(key?: string) {
      calls.push(`grants ${key}`);
      return grants.filter((g) => g.target_id === key) as never;
    },
    async grant(input: { key: string; user: string; permission: string }) {
      calls.push(`grant ${input.key} ${input.user} ${input.permission}`);
      return {} as never;
    },
    async revoke(grantId: string) {
      calls.push(`revoke ${grantId}`);
    },
  };
  const fallback: ISupervisionRepository = {
    listMilestones: async (id) => (calls.push(`org milestones ${id}`), []),
    listLogs: async (id) => (calls.push(`org logs ${id}`), []),
    listMilestonesFor: async (ids) => new Map(ids.map((id) => [id, []])),
    listLogsFor: async (ids) => new Map(ids.map((id) => [id, []])),
  };
  return { calls, feeds, feed: new RelaySupervisionFeed({ client, fallback }) };
}

test("the feed key is a share key per member", () => {
  assert.equal(supervisionFeedKey("u1"), "sup-u1");
});

test("publish puts the plan and logbook, granting view to supervisors not yet granted", async () => {
  const { calls, feeds, feed } = fakes({}, [{ target_id: "sup-u1", grantee_user: "boss1" }]);
  await feed.publish({ memberId: "u1", supervisorIds: ["boss1", "boss2"], milestones: [M], logs: [L] });
  assert.deepEqual(calls, ["share sup-u1 feed 0", "put sup-u1", "grants sup-u1", "grant sup-u1 boss2 view"]);
  const value = feeds["sup-u1"] as { milestones: unknown[]; logs: unknown[]; updatedAt: string };
  assert.deepEqual(value.milestones, [M]);
  assert.deepEqual(value.logs, [L]);
  assert.match(value.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("a supervisor reads the student's feed", async () => {
  const { feed } = fakes({ "sup-u1": { milestones: [M], logs: [L], updatedAt: "x" } });
  assert.deepEqual(await feed.listMilestones("u1"), [M]);
  assert.deepEqual(await feed.listLogs("u1"), [L]);
  const many = await feed.listMilestonesFor(["u1", "u2"]);
  assert.deepEqual(many.get("u1"), [M]);
  assert.deepEqual(many.get("u2"), []);
  assert.deepEqual((await feed.listLogsFor(["u1"])).get("u1"), [L]);
});

test("no feed, no access or no relay falls back to the org server", async () => {
  const { calls, feed } = fakes({ "sup-u2": "forbidden", "sup-u3": "unreachable" });
  for (const id of ["u1", "u2", "u3"]) assert.deepEqual(await feed.listMilestones(id), []);
  assert.deepEqual(
    calls.filter((c) => c.startsWith("org")),
    ["org milestones u1", "org milestones u2", "org milestones u3"],
  );
});

test("a feed with bad fields reads as empty lists, not a crash", async () => {
  const { feed } = fakes({ "sup-u1": { milestones: "nope" } });
  assert.deepEqual(await feed.listMilestones("u1"), []);
  assert.deepEqual(await feed.listLogs("u1"), []);
});

test("any other relay error is not hidden", async () => {
  const { feed } = fakes();
  (feed as unknown as { deps: { client: { readFeed: () => Promise<never> } } }).deps.client.readFeed = async () => {
    throw new RelayHttpError(500, "boom");
  };
  await assert.rejects(feed.listLogs("u1"), /boom/);
});

test("publish revokes a supervisor who is no longer above the member, but keeps links", async () => {
  const { calls, feed } = fakes({}, [
    { id: "g1", target_id: "sup-u1", grantee_user: "old-boss" },
    { id: "g2", target_id: "sup-u1", grantee_user: "boss1" },
    { id: "g3", target_id: "sup-u1", grantee_user: null },
  ]);
  await feed.publish({ memberId: "u1", supervisorIds: ["boss1"], milestones: [], logs: [] });
  assert.deepEqual(calls, ["share sup-u1 feed 0", "put sup-u1", "grants sup-u1", "revoke g1"]);
});
