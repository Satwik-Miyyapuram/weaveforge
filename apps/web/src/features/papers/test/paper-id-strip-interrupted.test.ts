import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { MemoryProjectSettings } from "@/backend/providers/files/test/memory-settings";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { readLegacyIdMap, recordLegacyIds } from "@/features/papers/infrastructure/paper-id-map";
import { rekeyPaperKey, stripPaperIds } from "@/features/papers/infrastructure/paper-id-strip";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const ROOT = "thesis";
const PATH = `${ROOT}/papers/alpha.paper.md`;
/** Alpha's key in its project's settings: its path inside the project. */
const PATH_KEY = "papers/alpha.paper.md";
const NEW = `${ROOT}/papers/reading/alpha.paper.md`;
const PDF_BYTES = new Uint8Array([37, 80, 68, 70, 9]);

test("a map that cannot be parsed is not overwritten: recording more ids fails and keeps the file", async () => {
  const fs = new MemoryWorkspaceFs();
  await recordLegacyIds(fs, ROOT, { "p-1": PATH });
  const file = `${ROOT}/.weaveforge/local/id-map.json`;
  const damaged = (await fs.readText(file)).slice(0, -3);
  await fs.writeFile(file, damaged);
  await assert.rejects(recordLegacyIds(fs, ROOT, { "p-2": NEW }));
  assert.equal(await fs.readText(file), damaged);
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), {}, "reading stays lenient");
});

test("a paper whose id was dropped before its rows moved is finished by the next open", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new MemoryProjectSettings();
  // The id line is gone (the drop ran) but the rows and the PDF still name "p-1": the run stopped in between.
  await fs.writeFile(PATH, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  await recordLegacyIds(fs, ROOT, { "p-1": PATH });
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: "p-1", annotationKey: "k1", reportSectionId: "s1" });
  settings.of(ROOT).set(["citationAlerts", "p-1"], { enabled: true });
  await fs.writeFile(core.paperPdfPath("p-1", ROOT), PDF_BYTES);

  await stripPaperIds({ fs, root: ROOT, settings, isShared: async () => false });

  const pins = new FileAnnotationPinRepository(fs, () => ROOT);
  assert.equal((await pins.listForPaper(PATH)).length, 1, "the pin moves to the path");
  assert.equal((await pins.listForPaper("p-1")).length, 0, "no pin is left under the old id");
  assert.ok(settings.of(ROOT).get(["citationAlerts", PATH_KEY]), "the alert moves to the path");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(PATH, ROOT)), PDF_BYTES, "the PDF moves to the path");
  assert.equal(await fs.stat(core.paperPdfPath("p-1", ROOT)), null, "the old PDF is removed");
});

test("moving a paper merges pins that share a key by keeping the newer row", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new MemoryProjectSettings();
  // The moving row (PATH) is the newer one; the destination row (NEW) is stale and must not win.
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: NEW, annotationKey: "k1", reportSectionId: "stale", createdAt: "2026-01-01T00:00:00.000Z" });
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: PATH, annotationKey: "k1", reportSectionId: "newer", createdAt: "2026-02-01T00:00:00.000Z" });

  await rekeyPaperKey(fs, settings, ROOT, PATH, NEW);

  const rows = await new FileAnnotationPinRepository(fs, () => ROOT).listForPaper(NEW);
  assert.equal(rows.length, 1, "one pin for the key");
  assert.equal(rows[0]?.reportSectionId, "newer", "the newer row is kept");
});

class DropFailingFs extends MemoryWorkspaceFs {
  failDrop = true;
  override async writeTextIf(path: string, text: string, expected: string | null): Promise<boolean> {
    if (this.failDrop && path === PATH && !/^weaveforge-id:/m.test(text)) throw new Error("drop interrupted");
    return super.writeTextIf(path, text, expected);
  }
}

test("a crash between the map write and the id drop leaves the paper stamped, and the next pass finishes it", async () => {
  const core = readyCore();
  const fs = new DropFailingFs();
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, '---\nweaveforge-id: "p-1"\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n');
  await fs.writeFile(core.paperPdfPath("p-1", ROOT), PDF_BYTES);

  const first = await stripPaperIds({ fs, root: ROOT, settings, isShared: async () => false });

  assert.equal(first.status, "incomplete");
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), { "p-1": PATH }, "the map names the paper before its drop");
  assert.match(await fs.readText(PATH), /weaveforge-id: "p-1"/, "the id line is still there");

  fs.failDrop = false;
  const second = await stripPaperIds({ fs, root: ROOT, settings, isShared: async () => false });

  assert.equal(second.status, "done");
  assert.doesNotMatch(await fs.readText(PATH), /weaveforge-id:/, "the id line is dropped");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(PATH, ROOT)), PDF_BYTES, "the PDF moves to the path");
});

class ReadbackFs extends MemoryWorkspaceFs {
  raceOn = "";
  private raced = false;
  override async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    await super.writeFile(path, data);
    if (path === this.raceOn) this.raced = true;
  }
  override async readFile(path: string): Promise<Uint8Array> {
    if (this.raced && path === this.raceOn) return new Uint8Array([0]); // another writer replaced the copy
    return super.readFile(path);
  }
}

test("a PDF copy that reads back other bytes keeps the paper's id and its old PDF", async () => {
  const core = readyCore();
  const fs = new ReadbackFs();
  fs.raceOn = core.paperPdfPath(PATH, ROOT);
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, '---\nweaveforge-id: "p-1"\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n');
  await fs.writeFile(core.paperPdfPath("p-1", ROOT), PDF_BYTES);

  const result = await stripPaperIds({ fs, root: ROOT, settings, isShared: async () => false });

  assert.deepEqual(result.skipped, [PATH], "the paper is skipped");
  assert.match(await fs.readText(PATH), /weaveforge-id: "p-1"/, "the id stays");
  assert.deepEqual(await fs.readFile(core.paperPdfPath("p-1", ROOT)), PDF_BYTES, "the old PDF is kept");
});

const STAMPED = '---\nweaveforge-id: "p-1"\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n';

/** Saves an edit to the paper just before the pass's drop write, as the user typing would. */
class EditBeforeDropFs extends MemoryWorkspaceFs {
  edits = 1;
  override async writeTextIf(path: string, text: string, expected: string | null): Promise<boolean> {
    if (this.edits > 0 && path === PATH && !/^weaveforge-id:/m.test(text)) {
      this.edits -= 1;
      await super.writeFile(PATH, STAMPED.replace("body", `edited body ${this.edits}`));
    }
    return super.writeTextIf(path, text, expected);
  }
}

test("a paper edited between the scan and the drop drops its id from the edited text", async () => {
  const fs = new EditBeforeDropFs();
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, STAMPED);
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: "p-1", annotationKey: "k1", reportSectionId: "s1" });

  const result = await stripPaperIds({ fs, root: ROOT, settings, isShared: async () => false });

  assert.equal(result.status, "done");
  const text = await fs.readText(PATH);
  assert.doesNotMatch(text, /weaveforge-id:/, "the id line is dropped");
  assert.match(text, /edited body/, "the edit is kept");
  assert.equal((await new FileAnnotationPinRepository(fs, () => ROOT).listForPaper(PATH)).length, 1, "the pin is under the path");
});

test("a drop that keeps failing moves the rows back under the id the paper still has", async () => {
  const fs = new EditBeforeDropFs();
  fs.edits = 2;
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, STAMPED);
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: "p-1", annotationKey: "k1", reportSectionId: "s1" });
  settings.of(ROOT).set(["citationAlerts", "p-1"], { enabled: true });

  const result = await stripPaperIds({ fs, root: ROOT, settings, isShared: async () => false });

  assert.equal(result.status, "incomplete");
  assert.match(await fs.readText(PATH), /weaveforge-id: "p-1"/, "the paper keeps its id");
  const pins = new FileAnnotationPinRepository(fs, () => ROOT);
  assert.equal((await pins.listForPaper("p-1")).length, 1, "the pin is back under the id");
  assert.equal((await pins.listForPaper(PATH)).length, 0, "no pin waits under the path");
  assert.ok(settings.of(ROOT).get(["citationAlerts", "p-1"]), "the alert is back under the id");
  assert.equal(settings.of(ROOT).get(["citationAlerts", PATH_KEY]), undefined);
});
