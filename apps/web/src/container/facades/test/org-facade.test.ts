import assert from "node:assert/strict";
import { before, test } from "node:test";

import { OrgFacade } from "../org";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

function facade(calls: unknown[]) {
  return new OrgFacade({
    members: { assertCanCreate: async (role: string) => void calls.push(`gate ${role}`) },
    provisioner: {
      createMember: async (input: unknown) => {
        calls.push(input);
        return { id: "new", email: "n@example.com", role: "masters" };
      },
    },
  } as never);
}

test("createMember needs no password: the member is invited by email (0.9.8)", async () => {
  const calls: unknown[] = [];
  const stray = { email: "n@example.com", fullName: "N", role: "masters", password: "password1" };
  await facade(calls).createMember(stray as never);
  assert.equal(calls[0], "gate masters");
  const sent = calls[1] as Record<string, unknown>;
  assert.equal(sent.email, "n@example.com");
  assert.equal(sent.role, "masters");
  assert.equal("password" in sent, false, "no password reaches the provisioner");
});

test("createMember still refuses an empty email before the gate", async () => {
  const calls: unknown[] = [];
  await assert.rejects(facade(calls).createMember({ email: "", role: "masters" }), /Email is required\./);
  assert.deepEqual(calls, []);
});

test("a check-in also publishes the supervision feed to the whole supervisor chain (0.9.12)", async () => {
  const published: unknown[] = [];
  const milestones: unknown[] = [];
  const logs: unknown[] = [];
  const f = new OrgFacade({
    members: {
      getMine: async () => ({ id: "s", role: "masters", supervisorId: "p" }),
      listLab: async () => [
        { id: "s", role: "masters", supervisorId: "p" },
        { id: "p", role: "phd", supervisorId: "prof" },
        { id: "prof", role: "professor", supervisorId: "s" },
      ],
    },
    milestones: { list: async () => milestones },
    logs: { list: async () => logs },
    experiments: { list: async () => [] },
    reportSections: { list: async () => [] },
    labSnapshots: { publish: async () => "snap" },
    supervisionFeed: { publish: async (input: unknown) => void published.push(input) },
  } as never);
  assert.equal(await f.publishLabSnapshot({ title: "Week 1" }), "snap");
  assert.deepEqual(published, [{ memberId: "s", supervisorIds: ["p", "prof"], milestones, logs }]);
  const sent = published[0] as { milestones: unknown; logs: unknown };
  assert.equal(sent.milestones, milestones, "the same rows the check-in read");
  assert.equal(sent.logs, logs);
});

test("a failed feed publish never fails the check-in; no feed, nothing published", async () => {
  const deps = {
    members: { getMine: async () => ({ id: "s", role: "masters" }), listLab: async () => [] },
    milestones: { list: async () => [] },
    logs: { list: async () => [] },
    experiments: { list: async () => [] },
    reportSections: { list: async () => [] },
    labSnapshots: { publish: async () => "snap" },
  };
  const broken = { publish: async () => Promise.reject(new Error("relay down")) };
  assert.equal(await new OrgFacade({ ...deps, supervisionFeed: broken } as never).publishLabSnapshot({ title: "t" }), "snap");
  assert.equal(await new OrgFacade(deps as never).publishLabSnapshot({ title: "t" }), "snap");
});
