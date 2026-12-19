import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { FileProjectSettings } from "@/backend/providers/files/project-settings";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { rekeyPaperKey } from "@/features/papers/infrastructure/paper-id-strip";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const ROOT = "thesis";
const OLD = `${ROOT}/papers/alpha.paper.md`;
const NEW = `${ROOT}/papers/reading/alpha.paper.md`;
const alertAt = (settings: FileProjectSettings, path: string) => settings.get(ROOT, ["citationAlerts", path.slice(ROOT.length + 1)]);
const PDF_BYTES = new Uint8Array([37, 80, 68, 70, 0, 1, 2, 255]);

function unstamped(title: string): string {
  return `---\nweaveforge-type: paper\ntitle: ${title}\n---\nbody of ${title}\n`;
}

function stamped(id: string, title: string): string {
  return `---\nweaveforge-id: "${id}"\nweaveforge-type: paper\ntitle: ${title}\n---\nbody of ${title}\n`;
}

test("moving one id-less paper file rekeys its pins, citation alert and PDF to the new path", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  await fs.writeFile(NEW, unstamped("Alpha"));
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: OLD, annotationKey: "k1", reportSectionId: "s1" });
  await settings.set(ROOT, ["citationAlerts", "papers/alpha.paper.md"], { enabled: true });
  await fs.writeFile(core.paperPdfPath(OLD, ROOT), PDF_BYTES);

  await rekeyPaperKey(fs, settings, ROOT, OLD, NEW);

  const pins = new FileAnnotationPinRepository(fs, () => ROOT);
  assert.equal((await pins.listForPaper(NEW)).length, 1, "the pin follows the file");
  assert.equal((await pins.listForPaper(OLD)).length, 0, "no pin is left under the old path");
  assert.ok(await alertAt(settings, NEW), "the citation alert follows the file");
  assert.equal(await alertAt(settings, OLD), undefined, "no alert is left under the old path");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(NEW, ROOT)), PDF_BYTES, "the PDF is at the new path");
  assert.equal(await fs.stat(core.paperPdfPath(OLD, ROOT)), null, "the old PDF is removed");
});

test("moving one stamped paper file leaves its uuid-keyed pin and alert alone", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  await fs.writeFile(NEW, stamped("p-1", "Alpha"));
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: "p-1", annotationKey: "k1", reportSectionId: "s1" });
  await settings.set(ROOT, ["citationAlerts", "p-1"], { enabled: true });

  await rekeyPaperKey(fs, settings, ROOT, OLD, NEW);

  assert.equal((await new FileAnnotationPinRepository(fs, () => ROOT).listForPaper("p-1")).length, 1, "the uuid-keyed pin stays");
  assert.ok(await settings.get(ROOT, ["citationAlerts", "p-1"]), "the uuid-keyed alert stays");
  assert.equal(await alertAt(settings, NEW), undefined, "nothing is keyed by the new path");
});

test("moving one id-less paper keeps its PDF at the old path when the new path already holds other bytes", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  await fs.writeFile(NEW, unstamped("Alpha"));
  await fs.writeFile(core.paperPdfPath(OLD, ROOT), PDF_BYTES);
  await fs.writeFile(core.paperPdfPath(NEW, ROOT), new Uint8Array([9, 9, 9]));

  await rekeyPaperKey(fs, settings, ROOT, OLD, NEW);

  assert.deepEqual(await fs.readFile(core.paperPdfPath(OLD, ROOT)), PDF_BYTES, "the old PDF is not dropped on a clash");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(NEW, ROOT)), new Uint8Array([9, 9, 9]), "the clashing file is not overwritten");
});

test("a PDF clash at the new key skips the whole rekey: the pins stay under the old key", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  await fs.writeFile(NEW, unstamped("Alpha"));
  await fs.writeFile(core.paperPdfPath(OLD, ROOT), PDF_BYTES);
  await fs.writeFile(core.paperPdfPath(NEW, ROOT), new Uint8Array([9, 9, 9]));
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: OLD, annotationKey: "k1", reportSectionId: "s1" });

  await rekeyPaperKey(fs, settings, ROOT, OLD, NEW);

  assert.equal((await new FileAnnotationPinRepository(fs, () => ROOT).listForPaper(OLD)).length, 1, "the pin stays under the old key");
  assert.equal((await new FileAnnotationPinRepository(fs, () => ROOT).listForPaper(NEW)).length, 0, "no pin moves on a clash");
});
