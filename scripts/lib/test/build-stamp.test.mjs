/**
 * Pins the prebuild stamp cache: the fingerprint moves with any input, and a
 * stamp counts only when it matches and every output is still on disk.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildFingerprint, isBuildCurrent, writeBuildStamp } from "../build-stamp.mjs";

let root;
let savedForce;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "build-stamp-"));
  mkdirSync(path.join(root, "src", "nested"), { recursive: true });
  writeFileSync(path.join(root, "src", "a.txt"), "a");
  writeFileSync(path.join(root, "src", "nested", "b.txt"), "b");
  writeFileSync(path.join(root, "script.mjs"), "// script");
  savedForce = process.env.WF_FORCE_REBUILD;
  delete process.env.WF_FORCE_REBUILD;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (savedForce === undefined) delete process.env.WF_FORCE_REBUILD;
  else process.env.WF_FORCE_REBUILD = savedForce;
});

const fp = (extra = {}) =>
  buildFingerprint({
    root,
    inputs: [path.join(root, "src"), path.join(root, "script.mjs")],
    keys: { WF_FLAG: "0" },
    ...extra,
  });

test("fingerprint is deterministic and independent of input order", () => {
  const a = fp();
  const b = buildFingerprint({
    root,
    inputs: [path.join(root, "script.mjs"), path.join(root, "src")],
    keys: { WF_FLAG: "0" },
  });
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("fingerprint changes with a nested file's contents", () => {
  const before = fp();
  writeFileSync(path.join(root, "src", "nested", "b.txt"), "changed");
  assert.notEqual(fp(), before);
});

test("fingerprint changes when a file is added to an input directory", () => {
  const before = fp();
  writeFileSync(path.join(root, "src", "nested", "c.txt"), "c");
  assert.notEqual(fp(), before);
});

test("fingerprint changes with the script file and with extra keys", () => {
  const before = fp();
  assert.notEqual(fp({ keys: { WF_FLAG: "1" } }), before);
  writeFileSync(path.join(root, "script.mjs"), "// edited");
  assert.notEqual(fp(), before);
});

test("a missing input is hashed as missing, distinct from an empty file", () => {
  const optional = path.join(root, "optional.txt");
  const missing = fp({ inputs: [optional] });
  writeFileSync(optional, "");
  assert.notEqual(fp({ inputs: [optional] }), missing);
});

test("does not depend on where the checkout lives", () => {
  const other = mkdtempSync(path.join(tmpdir(), "build-stamp-other-"));
  try {
    mkdirSync(path.join(other, "src", "nested"), { recursive: true });
    writeFileSync(path.join(other, "src", "a.txt"), "a");
    writeFileSync(path.join(other, "src", "nested", "b.txt"), "b");
    writeFileSync(path.join(other, "script.mjs"), "// script");
    const there = buildFingerprint({
      root: other,
      inputs: [path.join(other, "src"), path.join(other, "script.mjs")],
      keys: { WF_FLAG: "0" },
    });
    assert.equal(there, fp());
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

test("isBuildCurrent: hit only with matching stamp and all outputs present", () => {
  const stampFile = path.join(root, "out", ".stamp.json");
  const output = path.join(root, "out", "artifact.js");
  const fingerprint = fp();

  assert.equal(isBuildCurrent({ stampFile, fingerprint, outputs: [output] }), false, "no stamp");

  writeBuildStamp({ stampFile, fingerprint });
  assert.equal(isBuildCurrent({ stampFile, fingerprint, outputs: [output] }), false, "output missing");

  writeFileSync(output, "built");
  assert.equal(isBuildCurrent({ stampFile, fingerprint, outputs: [output] }), true, "hit");
  assert.equal(isBuildCurrent({ stampFile, fingerprint: "other", outputs: [output] }), false, "stale stamp");
});

test("WF_FORCE_REBUILD=1 always misses", () => {
  const stampFile = path.join(root, ".stamp.json");
  const fingerprint = fp();
  writeBuildStamp({ stampFile, fingerprint });
  process.env.WF_FORCE_REBUILD = "1";
  assert.equal(isBuildCurrent({ stampFile, fingerprint, outputs: [] }), false);
});

test("a corrupt stamp is a miss, not a crash", () => {
  const stampFile = path.join(root, ".stamp.json");
  writeFileSync(stampFile, "{not json");
  assert.equal(isBuildCurrent({ stampFile, fingerprint: fp(), outputs: [] }), false);
});

test("writeBuildStamp creates the parent directory and leaves no temp file", () => {
  const stampFile = path.join(root, "deep", "er", ".stamp.json");
  writeBuildStamp({ stampFile, fingerprint: "abc" });
  assert.equal(JSON.parse(readFileSync(stampFile, "utf8")).fingerprint, "abc");
  assert.equal(existsSync(`${stampFile}.${process.pid}.tmp`), false);
});
