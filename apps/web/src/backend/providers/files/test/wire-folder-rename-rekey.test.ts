import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import type { Project } from "@weaveforge/core";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { renameProject } from "@/features/projects/application/rename-project";
import { loadTestCore } from "@/lib/test/load-test-core";
import { RefusingSecretsStore } from "../refusing-secrets-store";
import { wireFileBackend } from "../wire-file-backend";
import { MemorySettings } from "./memory-settings";

before(loadTestCore);

const OLD = "MSc Thesis";
const NEW = "Thesis Final";
const PROJECT: Project = { id: OLD, name: OLD, color: "#7c9885", createdAt: "2026-01-01T00:00:00.000Z" };
const OLD_PAPER = `${OLD}/papers/alpha.paper.md`;
const NEW_PAPER = `${NEW}/papers/alpha.paper.md`;

test("wire: renaming a project through the wired backend moves an id-less paper's pin to its new path", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new MemorySettings();
  await fs.writeFile(OLD_PAPER, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  const files = wireFileBackend({ fs, settings, secrets: new RefusingSecretsStore() });
  await new FileAnnotationPinRepository(fs, () => OLD).save({ paperId: OLD_PAPER, annotationKey: "k1", reportSectionId: "s1" });

  // The wired project repository is the only rename seam: its onFolderMoved must reach rekeyMovedFolder.
  await renameProject(PROJECT, NEW, { rename: (project, name) => files.projectRepository.rename(project, name) });

  assert.equal((await new FileAnnotationPinRepository(fs, () => NEW).listForPaper(NEW_PAPER)).length, 1, "the pin follows the paper");
  assert.equal((await new FileAnnotationPinRepository(fs, () => NEW).listForPaper(OLD_PAPER)).length, 0, "no pin under the old path");
});
