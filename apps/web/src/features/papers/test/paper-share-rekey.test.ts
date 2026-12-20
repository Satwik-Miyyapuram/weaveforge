import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { FileExperimentRepository } from "@/backend/providers/files/file-experiment-repo";
import { MemoryProjectSettings } from "@/backend/providers/files/test/memory-settings";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import { rekeyPaperKey, shareArtifactClash } from "@/features/papers/infrastructure/paper-id-strip";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const ROOT = "thesis";
const PATH = `${ROOT}/papers/alpha.paper.md`;
/** Alpha's key in its project's settings: its path inside the project. */
const PATH_KEY = "papers/alpha.paper.md";
const PDF_BYTES = new Uint8Array([37, 80, 68, 70, 0, 1, 2, 255]);

test("sharing an id-less paper stamps it and moves its pins, alert, PDF and experiment link to the stamped key", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: PATH, annotationKey: "k1", reportSectionId: "s1" });
  settings.of(ROOT).set(["citationAlerts", PATH_KEY], { enabled: true });
  await fs.writeFile(core.paperPdfPath(PATH, ROOT), PDF_BYTES);
  const experiment = await new FileExperimentRepository(fs, () => ROOT).add({ name: "Run", relatedPaper: PATH });
  const repo = new FilePaperRepository(fs, ROOT, {
    rekeyKey: (from, to) => rekeyPaperKey(fs, settings, ROOT, from, to, from),
  });

  const id = await repo.shareKey(PATH);

  assert.notEqual(id, PATH, "the paper is stamped");
  const pins = new FileAnnotationPinRepository(fs, () => ROOT);
  assert.equal((await pins.listForPaper(id)).length, 1, "the pin follows the stamp");
  assert.equal((await pins.listForPaper(PATH)).length, 0, "no pin is left under the path");
  assert.ok(settings.of(ROOT).get(["citationAlerts", id]), "the citation alert follows the stamp");
  assert.equal(settings.of(ROOT).get(["citationAlerts", PATH_KEY]), undefined, "no alert is left under the path");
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

test("a shared paper's annotation rows name its stamped id", async () => {
  const core = readyCore();
  const fs = new MemoryWorkspaceFs();
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  const rows = [{ id: "a1", paperId: PATH, pageIndex: 0, kind: "highlight", text: "x" }];
  await fs.writeFile(core.annotationsFilePath(PATH), core.renderAnnotationsFile(rows as never));
  const repo = new FilePaperRepository(fs, ROOT, {
    rekeyKey: (from, to) => rekeyPaperKey(fs, settings, ROOT, from, to, from),
  });

  const id = await repo.shareKey(PATH);

  const after = core.parseAnnotationsFile(await fs.readText(core.annotationsFilePath(PATH))) as unknown as { paperId: string }[];
  assert.equal(after[0]?.paperId, id, "the annotation row follows the stamp");
});

test("a share whose rekey threw is finished by the retry", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new MemoryProjectSettings();
  await fs.writeFile(PATH, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: PATH, annotationKey: "k1", reportSectionId: "s1" });
  let calls = 0;
  const repo = new FilePaperRepository(fs, ROOT, {
    rekeyKey: async (from, to) => {
      calls += 1;
      if (calls === 1) throw new Error("rekey interrupted");
      await rekeyPaperKey(fs, settings, ROOT, from, to);
    },
  });
  await assert.rejects(repo.shareKey(PATH), /rekey interrupted/);

  const id = await repo.shareKey(PATH);

  const pins = new FileAnnotationPinRepository(fs, () => ROOT);
  assert.equal((await pins.listForPaper(id)).length, 1, "the retry moves the pin to the stamp");
  assert.equal((await pins.listForPaper(PATH)).length, 0, "no pin is left under the path");
});

test("a share whose PDF already sits at the stamped key is refused before the stamp is written", async (t) => {
  const core = readyCore();
  const UUID = "11111111-2222-4333-8444-555555555555";
  t.mock.method(crypto, "randomUUID", () => UUID);
  const fs = new MemoryWorkspaceFs();
  const settings = new MemoryProjectSettings();
  const text = "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n";
  await fs.writeFile(PATH, text);
  await new FileAnnotationPinRepository(fs, () => ROOT).save({ paperId: PATH, annotationKey: "k1", reportSectionId: "s1" });
  await fs.writeFile(core.paperPdfPath(PATH, ROOT), PDF_BYTES);
  await fs.writeFile(core.paperPdfPath(UUID, ROOT), new Uint8Array([9, 9, 9]));
  const repo = new FilePaperRepository(fs, ROOT, {
    rekeyKey: (from, to) => rekeyPaperKey(fs, settings, ROOT, from, to, from),
    checkShare: (from, to) => shareArtifactClash(fs, ROOT, from, to),
  });

  await assert.rejects(repo.shareKey(PATH), /Can't share: a PDF already exists at /);

  assert.equal(await fs.readText(PATH), text, "no id line is written");
  assert.equal((await new FileAnnotationPinRepository(fs, () => ROOT).listForPaper(PATH)).length, 1, "the pin stays under the path");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(PATH, ROOT)), PDF_BYTES, "the path's PDF is untouched");
  assert.deepEqual(await fs.readFile(core.paperPdfPath(UUID, ROOT)), new Uint8Array([9, 9, 9]), "the stamped key's PDF is untouched");
});
