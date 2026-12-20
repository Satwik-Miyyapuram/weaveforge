import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import type { Project } from "@weaveforge/core";

import { FileProjectRepository } from "@/backend/providers/files/file-project-repo";
import { FileProjectSettings } from "@/backend/providers/files/project-settings";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { rekeyMovedFolder } from "@/features/papers/infrastructure/paper-id-strip";
import { renameProject } from "@/features/projects/application/rename-project";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const OLD = "MSc Thesis";
const NEW = "Thesis Final";
const PROJECT: Project = { id: OLD, name: OLD, color: "#7c9885", createdAt: "2026-01-01T00:00:00.000Z" };
const OLD_PAPER = `${OLD}/papers/alpha.paper.md`;
const NEW_PAPER = `${NEW}/papers/alpha.paper.md`;
const KEY = "papers/alpha.paper.md";

function unstamped(title: string): string {
  return `---\nweaveforge-type: paper\ntitle: ${title}\n---\nbody of ${title}\n`;
}

function stamped(id: string, title: string): string {
  return `---\nweaveforge-id: "${id}"\nweaveforge-type: paper\ntitle: ${title}\n---\nbody of ${title}\n`;
}

async function renameFolder(fs: MemoryWorkspaceFs, settings: FileProjectSettings): Promise<void> {
  await renameProject(PROJECT, NEW, {
    rename: (p, name) => new FileProjectRepository(fs, (from, to) => rekeyMovedFolder(fs, settings, from, to)).rename(p, name),
  });
}

test("renaming a project folder moves an id-less paper's pins to its new path; its citation alert goes with the folder", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  await fs.writeFile(OLD_PAPER, unstamped("Alpha"));
  await new FileAnnotationPinRepository(fs, () => OLD).save({ paperId: OLD_PAPER, annotationKey: "k1", reportSectionId: "s1" });
  await settings.set(OLD, ["citationAlerts", KEY], { enabled: true });

  await renameFolder(fs, settings);

  const pins = new FileAnnotationPinRepository(fs, () => NEW);
  assert.equal((await pins.listForPaper(NEW_PAPER)).length, 1, "the pin follows the paper to its new path");
  assert.equal((await pins.listForPaper(OLD_PAPER)).length, 0, "no pin is left under the old path");
  assert.ok(await settings.get(NEW, ["citationAlerts", KEY]), "the citation alert follows the paper");
  assert.equal(await settings.get(OLD, ["citationAlerts", KEY]), undefined, "no citation alert is left under the old name");
});

test("renaming a project folder leaves a stamped paper's pins and citation alert under its id", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  await fs.writeFile(OLD_PAPER, stamped("p-1", "Alpha"));
  await new FileAnnotationPinRepository(fs, () => OLD).save({ paperId: "p-1", annotationKey: "k1", reportSectionId: "s1" });
  await settings.set(OLD, ["citationAlerts", "p-1"], { enabled: true });

  await renameFolder(fs, settings);

  const pins = new FileAnnotationPinRepository(fs, () => NEW);
  assert.equal((await pins.listForPaper("p-1")).length, 1, "the uuid-keyed pin is untouched");
  assert.ok(await settings.get(NEW, ["citationAlerts", "p-1"]), "the uuid-keyed alert moves with the folder, untouched");
});
