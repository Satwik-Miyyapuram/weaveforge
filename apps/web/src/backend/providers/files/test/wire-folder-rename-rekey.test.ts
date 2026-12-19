import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import type { Project, WorkspaceStat } from "@weaveforge/core";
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

test("wire: renaming a project keeps the share of a note inside it", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new MemorySettings();
  const MAP = ".weaveforge/local/share-keys.json";
  await fs.writeFile(`${OLD}/notes/n.note.md`, "---\ntitle: N\n---\nbody\n");
  await fs.writeFile(MAP, JSON.stringify([{ path: `${OLD}/notes/n.note.md`, shareKey: "k1" }]));
  const files = wireFileBackend({ fs, settings, secrets: new RefusingSecretsStore() });

  await files.projectRepository.rename(PROJECT, NEW);

  assert.ok(await fs.stat(`${NEW}/notes/n.note.md`), "the note moved");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [{ path: `${NEW}/notes/n.note.md`, shareKey: "k1" }]);
});

class FailingAlphaSettings extends MemorySettings {
  failAlpha = false;
  override async set(path: readonly string[], value: unknown): Promise<void> {
    if (this.failAlpha && JSON.stringify(path).includes("alpha")) throw new Error("settings write refused");
    return super.set(path, value);
  }
}

test("wire: one paper that fails to rekey does not stop the others or the folder move", async () => {
  const fs = new MemoryWorkspaceFs();
  const settings = new FailingAlphaSettings();
  const OLD_BETA = `${OLD}/papers/beta.paper.md`;
  const NEW_BETA = `${NEW}/papers/beta.paper.md`;
  await fs.writeFile(OLD_PAPER, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  await fs.writeFile(OLD_BETA, "---\nweaveforge-type: paper\ntitle: Beta\n---\nbody\n");
  await settings.set(["citationAlerts", OLD_PAPER], { enabled: true });
  const files = wireFileBackend({ fs, settings, secrets: new RefusingSecretsStore() });
  await new FileAnnotationPinRepository(fs, () => OLD).save({ paperId: OLD_BETA, annotationKey: "k2", reportSectionId: "s2" });
  settings.failAlpha = true;

  await files.projectRepository.rename(PROJECT, NEW);

  assert.ok(await fs.stat(NEW_BETA), "the folder moved");
  assert.equal((await new FileAnnotationPinRepository(fs, () => NEW).listForPaper(NEW_BETA)).length, 1, "the other paper's pin still follows");
});

class WalkFailingFs extends MemoryWorkspaceFs {
  failWalkOf = "";
  override async *walk(dir: string): AsyncIterable<WorkspaceStat> {
    if (this.failWalkOf && dir === this.failWalkOf) throw new Error("walk refused");
    yield* super.walk(dir);
  }
}

test("wire: a folder rename whose paper walk fails keeps the project's paper field definitions", async () => {
  const fs = new WalkFailingFs();
  const settings = new MemorySettings();
  await fs.writeFile(OLD_PAPER, "---\nweaveforge-type: paper\ntitle: Alpha\n---\nbody\n");
  await fs.writeFile(`${OLD}/.weaveforge/settings.json`, JSON.stringify({ paperFields: { "field-1": { name: "Status" } } }));
  const files = wireFileBackend({ fs, settings, secrets: new RefusingSecretsStore() });
  fs.failWalkOf = NEW;

  await assert.rejects(files.projectRepository.rename(PROJECT, NEW), /walk refused/);

  const moved = JSON.parse(await fs.readText(`${NEW}/.weaveforge/settings.json`)) as { paperFields: Record<string, { name: string }> };
  assert.equal(moved.paperFields["field-1"]?.name, "Status", "the definition follows the folder");
});
