import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import type { PaperFieldDef, Project } from "@weaveforge/core";

import { FilePaperFieldRepository } from "@/backend/providers/files/file-paper-field-repo";
import { FileProjectRepository } from "@/backend/providers/files/file-project-repo";
import { FileProjectSettings } from "@/backend/providers/files/project-settings";
import { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import { renameProject } from "@/features/projects/application/rename-project";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const PROJECT: Project = {
  id: "MSc Thesis",
  name: "MSc Thesis",
  color: "#7c9885",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const DEF: PaperFieldDef = { id: "f-venue", name: "Venue", kind: "text", options: [], sortOrder: 0 };

test("renaming a project carries its field definitions in its folder; a same-name new project starts without them", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new FileProjectSettings(fs);
  const oldRoot = PROJECT.id;
  await fs.mkdirp(`${oldRoot}/papers`);
  const papers = new FilePaperRepository(fs, "");
  await new FilePaperFieldRepository(papers, settings, fs, () => oldRoot).saveDef(DEF);

  const renamed = await renameProject(PROJECT, "Thesis Final", {
    rename: (p, name) => new FileProjectRepository(fs).rename(p, name),
  });

  assert.equal(renamed.id, "Thesis Final");
  assert.deepEqual(await new FilePaperFieldRepository(papers, settings, fs, () => renamed.id).listDefs(), [DEF]);
  await fs.mkdirp(oldRoot);
  assert.deepEqual(await new FilePaperFieldRepository(papers, settings, fs, () => oldRoot).listDefs(), []);
});
