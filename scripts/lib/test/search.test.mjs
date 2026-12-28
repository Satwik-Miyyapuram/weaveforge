import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { spawnFailureDetail, trackedFiles } from "../search.mjs";

test("a spawn error wins over stderr", () => {
  assert.equal(spawnFailureDetail({ error: new Error("ENOENT"), stderr: "x", status: null }), "ENOENT");
});

test("stderr is trimmed and used when there is no spawn error", () => {
  assert.equal(spawnFailureDetail({ stderr: "  fatal: not a git repository\n", status: 128 }), "fatal: not a git repository");
});

test("empty or missing stderr falls back to the exit code", () => {
  assert.equal(spawnFailureDetail({ stderr: "  \n", status: 128 }), "exit 128");
  assert.equal(spawnFailureDetail({ stderr: null, status: 1 }), "exit 1");
});

test("trackedFiles uses git ls-files -z without shell expansion", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wf-search-"));
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir, env: cleanEnv });
    writeFileSync(path.join(dir, "with space.ts"), "export const x = 1;\n");
    writeFileSync(path.join(dir, "plain.ts"), "export const y = 2;\n");
    execFileSync("git", ["add", "with space.ts", "plain.ts"], { cwd: dir, env: cleanEnv });
    const files = trackedFiles(dir, ["with space.ts", "plain.ts"]).sort();
    assert.deepEqual(files, ["plain.ts", "with space.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
