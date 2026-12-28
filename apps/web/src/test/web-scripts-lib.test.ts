import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadEnvFile } from "../../scripts/lib/env-file.mjs";
import { integrationArgs, testArgs } from "../../scripts/lib/test-args.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("testArgs and integrationArgs default concurrency to 1 and validate WF_TEST_CONCURRENCY", () => {
  assert.deepEqual(
    testArgs([], { isDir: () => false, env: {} }),
    ["--test-concurrency=1", "src/**/*.test.ts", "src/**/*.test.tsx"],
  );
  assert.deepEqual(
    testArgs(["src/test/foo.test.ts"], { isDir: () => false, env: { WF_TEST_CONCURRENCY: "4" } }),
    ["--test-concurrency=4", "src/test/foo.test.ts"],
  );
  assert.deepEqual(
    testArgs(["src/test/foo.test.ts"], { isDir: () => false, env: { WF_TEST_CONCURRENCY: "0" } }),
    ["--test-concurrency=1", "src/test/foo.test.ts"],
  );
  assert.deepEqual(
    testArgs(["src/test/foo.test.ts"], { isDir: () => false, env: { WF_TEST_CONCURRENCY: "nope" } }),
    ["--test-concurrency=1", "src/test/foo.test.ts"],
  );
  assert.deepEqual(
    integrationArgs(["a.integration.ts"], { WF_TEST_CONCURRENCY: "2" }),
    ["--test-concurrency=2", "a.integration.ts"],
  );
});

test("loadEnvFile parses quotes, ignores comments, and never overwrites existing keys", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wf-env-file-"));
  try {
    const file = path.join(dir, ".env.local");
    writeFileSync(
      file,
      [
        "# comment",
        'A="hello world"',
        "B='single'",
        "C=plain",
        "EMPTY=",
        "EXISTING=from-file",
      ].join("\n"),
    );

    const target: Record<string, string | undefined> = { EXISTING: "already-set" };
    assert.equal(loadEnvFile(file, { target, skipEmpty: true }), true);
    assert.equal(target.A, "hello world");
    assert.equal(target.B, "single");
    assert.equal(target.C, "plain");
    assert.equal(target.EMPTY, undefined);
    assert.equal(target.EXISTING, "already-set");
    assert.equal(loadEnvFile(path.join(dir, "missing.env"), { target }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("open-app.mjs --kill looks up CDP targets via /json/list and analyze.mjs runs in apps/web", () => {
  const openApp = readFileSync(path.join(webRoot, "scripts", "open-app.mjs"), "utf8");
  assert.match(openApp, /\/json\/list/);
  assert.doesNotMatch(openApp, /\/json\/close\/\$\{process\.pid\}/);

  const analyze = readFileSync(path.join(webRoot, "scripts", "analyze.mjs"), "utf8");
  assert.match(analyze, /path\.resolve\(path\.dirname\(fileURLToPath\(import\.meta\.url\)\),\s*"\.\."\)/);
});
