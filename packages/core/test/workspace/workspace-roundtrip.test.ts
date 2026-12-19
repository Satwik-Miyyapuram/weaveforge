import { rust } from "../../src/shared/rust.js";
import assert from "node:assert/strict";
import test from "node:test";
import { MemoryWorkspaceFs } from "../support/memory-workspace-fs.js";
import { WORKSPACE_META_DIR, WorkspacePathError, isSafeWorkspacePath, safeWorkspacePath, type ExistingEntity, type WorkspaceSnapshot } from "../../src/index.js";

function snapshot(over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    papers: [], vaultPages: [], readingLists: [], readingListItems: [],
    reportSections: [], experiments: [], milestones: [], logEntries: [],
    relations: [], tags: [], readerAnnotations: [], collectedAt: "2026-08-05T00:00:00.000Z", ...over,
  };
}

const note = (over: Record<string, unknown> = {}) =>
  ({
    id: "n1", title: "Method", body: "Body text.", sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z", ...over,
  }) as never;

const PROJECT = { id: "8d731734-bdcd-4f08-b648-efd15fdf75da", name: "MSc Thesis" };
const ROOT = rust().projectDir(PROJECT);
const at = (path: string) => `${ROOT}/${path}`;

test("paths: slugs, folder notes, logbook dates", () => {
  assert.equal(rust().slugFor("Café / Résumé"), "cafe-resume");
  assert.equal(rust().slugFor("CON"), "con-file");
  const paths = rust().treePaths(
    [{ id: "root", title: "Method" }, { id: "child", title: "Baselines", parentId: "root" }],
    "vault_page",
  );
  assert.equal(paths.get("child"), "notes/method/baselines.note.md");
  assert.equal(rust().logPath("l1", "2026-03-14"), "logbook/2026/03/2026-03-14.log.md");
});

test("traversal is rejected, including Windows-style and absolute paths", () => {
  assert.throws(() => safeWorkspacePath("../../etc/passwd"), WorkspacePathError);
  assert.throws(() => safeWorkspacePath("..\\..\\etc"), WorkspacePathError);
  assert.throws(() => safeWorkspacePath("C:/Windows"), WorkspacePathError);
  assert.equal(safeWorkspacePath("./notes/a.md"), "notes/a.md");
  assert.equal(isSafeWorkspacePath("notes/../../x"), false);
});

test("frontmatter round-trips scalars and lists", () => {
  const parsed = rust().readFrontmatter(rust().writeFrontmatter({ title: "A, B", tags: ["x", "y"], year: 2017 }, "Body"));
  assert.deepEqual(parsed.frontmatter, { title: "A, B", tags: ["x", "y"], year: 2017 });
  assert.equal(parsed.body.trim(), "Body");
});

test("blob links go folder-relative and never come back as another user's storage path", () => {
  const { body, assets } = rust().toRelativeBlobLinks("![](vault:user-1/n1/diagram.png)", "notes/method/baselines.note.md");
  assert.match(body, /\.\.\/\.\.\/assets\/notes\/user-1\/n1\/diagram\.png/);
  assert.equal(assets[0]!.storagePath, "user-1/n1/diagram.png");

  const foreign = "![](../assets/notes/other-user/n9/secret.png)";
  assert.equal(rust().fromRelativeBlobLinks(foreign, {}), foreign);
  assert.equal(
    rust().fromRelativeBlobLinks(foreign, { "assets/notes/other-user/n9/secret.png": "me/n9/secret.png" }),
    "![](vault:me/n9/secret.png)",
  );
});

test("serialize → parse preserves type, title and body, deterministically", async () => {
  const input = snapshot({ vaultPages: [note()] });
  const { files } = rust().serializeWorkspace(input, PROJECT);
  assert.deepEqual(files, rust().serializeWorkspace(input, PROJECT).files);
  assert.ok(files[at(`${WORKSPACE_META_DIR}/manifest.json`)]);
  const parsed = rust().parseWorkspaceFolder(files);
  assert.equal(parsed.length, 1, "only the note is an entity");
  assert.equal(parsed[0]!.type, "vault_page");
  assert.equal(parsed[0]!.id, undefined);

  const fs = new MemoryWorkspaceFs(() => "2026-08-05T00:00:00.000Z");
  for (const [path, content] of Object.entries(files)) await fs.writeFile(path, content);
  assert.match(await fs.readText(at("notes/method.note.md")), /Body text/);
});

const existing = (over: Partial<ExistingEntity> = {}): ExistingEntity => ({
  id: "n1", type: "vault_page", title: "Method", body: "Body text.", path: at("notes/method.note.md"), ...over,
});

const parsedFrom = (snap: WorkspaceSnapshot) => rust().parseWorkspaceFolder(rust().serializeWorkspace(snap, PROJECT).files);

test("diffWorkspace: unchanged, updated, created", () => {
  assert.equal(rust().diffWorkspace(parsedFrom(snapshot({ vaultPages: [note()] })), [existing()]).counts.unchanged, 1);
  assert.equal(rust().diffWorkspace(parsedFrom(snapshot({ vaultPages: [note({ body: "Edited." })] })), [existing()]).counts.updated, 1);
  assert.equal(rust().diffWorkspace(rust().parseWorkspaceFolder({ "notes/x.md": "Typed." }), []).counts.created, 1);
});

test("an id claiming a different entity type is a conflict, never a write", () => {
  const files = rust().serializeWorkspace(
    snapshot({ papers: [{ id: "p1", title: "Impostor", authors: [], tags: [], createdAt: "", updatedAt: "" } as never] }),
    PROJECT,
  ).files;
  const [path, content] = Object.entries(files).find(([p]) => p.endsWith(".paper.md"))!;
  const parsed = rust().parseWorkspaceFolder({ [path]: content.replace("---\n", "---\nweaveforge-id: n1\n") });
  const diff = rust().diffWorkspace(parsed, [existing()]);
  assert.equal(diff.counts.conflict, 1);
  assert.equal(diff.counts.updated, 0);
});
