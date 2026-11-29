import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { FileExperimentRepository } from "@/backend/providers/files/file-experiment-repo";
import { MemorySettings } from "@/backend/providers/files/test/memory-settings";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import { rekeyPaperKey } from "@/features/papers/infrastructure/paper-id-strip";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const ROOT = "thesis";
const PATH = `${ROOT}/papers/alpha.paper.md`;
const PDF_BYTES = new Uint8Array([37, 80, 68, 70, 0, 1, 2, 255]);

test("sharing an id-less paper stamps it and moves its pins, alert, PDF and experiment link to the stamped key", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new MemorySettings();
  await fs.writeFile(PATH, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: PATH, annotationKey: "k1", reportSectionId: "s1" });
  await settings.set(["citationAlerts", PATH], { enabled: true });
  await fs.writeFile(core.paperPdfPath(PATH, ROOT), PDF_BYTES);
  const experiment = await new FileExperimentRepository(fs, () => ROOT).add({ name: "Run", relatedPaper: PATH });
  const repo = new FilePaperRepository(fs, ROOT, {
    rekeyKey: (from, to) => rekeyPaperKey(fs, settings, ROOT, from, to),
  });

  const id = await repo.shareKey(PATH);

  assert.notEqual(id, PATH, "the paper is stamped");
  const pins = new FileAnnotationPinRepository(fs, () => ROOT);
  assert.equal((await pins.listForPaper(id)).length, 1, "the pin follows the stamp");
  assert.equal((await pins.listForPaper(PATH)).length, 0, "no pin is left under the path");
  assert.ok(settings.get(["citationAlerts", id]), "the citation alert follows the stamp");
  assert.equal(settings.get(["citationAlerts", PATH]), undefined, "no alert is left under the path");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(id, ROOT)), PDF_BYTES, "the PDF opens under the stamped id");
  assert.equal(await fs.stat(core.paperPdfPath(PATH, ROOT)), null, "the old PDF is removed");
  assert.equal((await new FileExperimentRepository(fs, () => ROOT).getById(experiment.id))?.relatedPaper, id, "the experiment link follows");
});

test("stamping a paper whose id line is empty replaces that line instead of adding a second", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(PATH, '---\nweaveforge-id: ""\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n');

  const id = await new FilePaperRepository(fs, ROOT).shareKey(PATH);

  const text = await fs.readText(PATH);
  assert.equal(text.match(/^weaveforge-id:/gm)?.length, 1, "exactly one id line");
  assert.ok(text.includes(`weaveforge-id: ${JSON.stringify(id)}\n`), "the one id line holds the stamp");
});
