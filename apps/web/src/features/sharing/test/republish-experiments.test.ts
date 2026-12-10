/**
 * A shared experiment's snapshot is put again after each write to the run (0.9.12).
 * The republish never fails the write: a relay that is down only logs.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Experiment, IExperimentManager, IExperimentRepository } from "@weaveforge/core";
import { republishExperiments } from "@/features/sharing/infrastructure/republish-experiments";

const run = { id: "e1", name: "Run" } as Experiment;

function fakes(fail = false) {
  const calls: string[] = [];
  const inner: IExperimentRepository & IExperimentManager = {
    getById: async (id) => (calls.push(`get ${id}`), run),
    list: async () => (calls.push("list"), [run]),
    save: async (e) => void calls.push(`save ${e.id}`),
    delete: async (id) => void calls.push(`delete ${id}`),
    patch: async (id) => void calls.push(`patch ${id}`),
    add: async () => (calls.push("add"), { ...run, id: "e2" }),
    setStatus: async (id) => (calls.push(`status ${id}`), run),
    recordMetrics: async (id) => (calls.push(`metrics ${id}`), run),
    addArtifacts: async (id) => (calls.push(`artifacts ${id}`), run),
    setResultNote: async (id) => (calls.push(`note ${id}`), run),
    remove: async (id) => void calls.push(`remove ${id}`),
  };
  const repo = republishExperiments(
    inner,
    async (id) => {
      calls.push(`republish ${id}`);
      if (fail) throw new Error("relay down");
    },
    () => calls.push("warned"),
  );
  return { repo, calls };
}

test("every write to a run republishes that run; reads and deletes do not", async () => {
  const { repo, calls } = fakes();
  await repo.getById("e1");
  await repo.list();
  await repo.save(run);
  await repo.patch("e1", {});
  await repo.add({} as never);
  await repo.setStatus("e1", "done" as never);
  await repo.recordMetrics("e1", {});
  await repo.addArtifacts("e1", []);
  await repo.setResultNote("e1", "n");
  await repo.delete("e1");
  await repo.remove("e1");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls, [
    "get e1",
    "list",
    "save e1",
    "republish e1",
    "patch e1",
    "republish e1",
    "add",
    "republish e2",
    "status e1",
    "republish e1",
    "metrics e1",
    "republish e1",
    "artifacts e1",
    "republish e1",
    "note e1",
    "republish e1",
    "delete e1",
    "remove e1",
  ]);
});

test("a relay that is down does not fail the save; it is only logged", async () => {
  const { repo, calls } = fakes(true);
  await repo.save(run);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls, ["save e1", "republish e1", "warned"]);
});
