/**
 * 0.9.12: an experiment's relay key (its snapshot feed) lives in its project's local map
 * `<project>/.weaveforge/local/experiment-share-keys.json` (0.9.15), filed under the run's id, so
 * the run file never carries it. Keys start with `exp-`, which /shared reads as
 * an experiment.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { isShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import { FileExperimentShareKeys } from "../experiment-share-keys";

const MAP = "P/.weaveforge/local/experiment-share-keys.json";

test("an unshared run has no key and nothing is written to find it", async () => {
  const fs = new MemoryWorkspaceFs();
  assert.equal(await new FileExperimentShareKeys(fs, "P").find("e1"), null);
  assert.equal(await fs.stat(MAP), null);
});

test("ensure files a new exp- key under the run's id and returns the same key again", async () => {
  const fs = new MemoryWorkspaceFs();
  const keys = new FileExperimentShareKeys(fs, "P", () => "u1");
  assert.equal(await keys.ensure("e1"), "exp-u1");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [{ experimentId: "e1", shareKey: "exp-u1" }]);
  assert.equal(await keys.ensure("e1"), "exp-u1");
  assert.equal(await keys.find("e1"), "exp-u1");
});

test("the default key is a valid share key", async () => {
  const key = await new FileExperimentShareKeys(new MemoryWorkspaceFs(), "P").ensure("e1");
  assert.ok(key.startsWith("exp-") && isShareKey(key), key);
});

test("clear drops only that run's key", async () => {
  const fs = new MemoryWorkspaceFs();
  let n = 0;
  const keys = new FileExperimentShareKeys(fs, "P", () => `u${++n}`);
  await keys.ensure("e1");
  await keys.ensure("e2");
  await keys.clear("e1");
  assert.equal(await keys.find("e1"), null);
  assert.equal(await keys.find("e2"), "exp-u2");
});

test("a key in the map that is not a share key is refused, not used", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(MAP, JSON.stringify([{ experimentId: "e1", shareKey: "../x" }]));
  await assert.rejects(new FileExperimentShareKeys(fs, "P").find("e1"), /not a share key/);
});

test("with no project open there is no key and none can be made", async () => {
  const fs = new MemoryWorkspaceFs();
  const keys = new FileExperimentShareKeys(fs, "");
  assert.equal(await keys.find("e1"), null);
  await assert.rejects(keys.ensure("e1"), /Open a project/);
  await keys.clear("e1");
  assert.equal(await fs.stat(".weaveforge"), null);
});
