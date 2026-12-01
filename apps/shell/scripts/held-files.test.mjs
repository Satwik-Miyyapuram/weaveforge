import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { putBackLeftHeld } from "./held-files.mjs";

/**
 * A desktop build killed outright (Task Manager, `taskkill /F`) runs no exit or
 * signal handler, so its held route files stay renamed. The next build puts each
 * one back when nothing else took its name, and refuses only when both copies exist.
 */

const HELD = ".held-for-desktop-build";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "held-files-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a held file whose name is free is renamed back", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "route.ts");
  fs.writeFileSync(file + HELD, "held");
  assert.deepEqual(putBackLeftHeld([file + HELD], HELD), { restored: [file], clashes: [] });
  assert.equal(fs.readFileSync(file, "utf8"), "held");
  assert.equal(fs.existsSync(file + HELD), false);
});

test("a held file whose name is taken is left alone and reported", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "route.ts");
  fs.writeFileSync(file + HELD, "held");
  fs.writeFileSync(file, "newer");
  assert.deepEqual(putBackLeftHeld([file + HELD], HELD), { restored: [], clashes: [file + HELD] });
  assert.equal(fs.readFileSync(file, "utf8"), "newer");
  assert.equal(fs.readFileSync(file + HELD, "utf8"), "held");
});

test("no leftovers is a no-op", () => {
  assert.deepEqual(putBackLeftHeld([], HELD), { restored: [], clashes: [] });
});
