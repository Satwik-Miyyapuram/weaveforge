/** `create-weaveforge-mod <id>` copies the template (or an example) into a new mod folder. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/create.mjs", import.meta.url));

async function inTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), "wf-create-mod-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("creates a mod folder named after the id from the template", () =>
  inTemp(async (dir) => {
    await run(process.execPath, [bin, "my-mod", "--into", dir]);
    const manifest = JSON.parse(await readFile(join(dir, "my-mod", "manifest.json"), "utf8"));
    assert.equal(manifest.id, "my-mod");
    assert.equal(manifest.name, "My mod");
    assert.deepEqual((await readdir(join(dir, "my-mod"))).sort(), ["README.md", "main.js", "manifest.json", "styles.css"]);
  }));

test("--from copies an example under the new id", () =>
  inTemp(async (dir) => {
    await run(process.execPath, [bin, "counter", "--from", "word-count", "--into", dir]);
    const manifest = JSON.parse(await readFile(join(dir, "counter", "manifest.json"), "utf8"));
    assert.equal(manifest.id, "counter");
    assert.match(await readFile(join(dir, "counter", "main.js"), "utf8"), /registerPage/);
  }));

test("refuses a bad id, an unknown example and an existing folder", () =>
  inTemp(async (dir) => {
    await assert.rejects(run(process.execPath, [bin, "Bad Id", "--into", dir]), /lowercase/);
    await assert.rejects(run(process.execPath, [bin, "ok-id", "--from", "nope", "--into", dir]), /word-count/);
    await run(process.execPath, [bin, "twice", "--into", dir]);
    await assert.rejects(run(process.execPath, [bin, "twice", "--into", dir]), /already exists/);
  }));

test("accepts flags before <id> and rejects dangling or unknown flags", () =>
  inTemp(async (dir) => {
    await run(process.execPath, [bin, "--from", "word-count", "--into", dir, "before-id"]);
    const manifest = JSON.parse(await readFile(join(dir, "before-id", "manifest.json"), "utf8"));
    assert.equal(manifest.id, "before-id");
    await assert.rejects(run(process.execPath, [bin, "bad-into", "--into"]), /argument missing|requires/i);
    await assert.rejects(run(process.execPath, [bin, "bad-from", "--from", "--into", dir]), /ambiguous|requires/i);
    await assert.rejects(run(process.execPath, [bin, "bad-flag", "--unknown", "--into", dir]), /Unknown option/i);
  }));
