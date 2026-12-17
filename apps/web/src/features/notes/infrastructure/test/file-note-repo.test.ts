import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { VaultPage } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { EMPTY_CANVAS_TEXT } from "@/features/canvas/application/canvas-doc";
import { FileNoteRepository } from "../file-note-repo";

before(loadTestCore);

function page(over: Partial<VaultPage> = {}): VaultPage {
  return {
    id: "n-1",
    title: "Methods",
    body: "# Methods\n\nWe measure things.\n",
    sortOrder: 0,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-02T00:00:00Z",
    ...over,
  };
}

function setup() {
  const fs = new MemoryWorkspaceFs();
  return { fs, repo: new FileNoteRepository(fs, "thesis") };
}

async function files(fs: MemoryWorkspaceFs): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of fs.walk("")) out.push(entry.path);
  return out.sort();
}

test("note_body_round_trip: a saved note reads back unchanged", async () => {
  const { repo } = setup();
  const saved = page({ parentId: "n-0", pinned: true, sortOrder: 3 });
  await repo.save(page({ id: "n-0", title: "Chapter" }));
  await repo.save(saved);
  // A note's id is its path: the minted ids resolve to the files they took.
  assert.deepEqual(await repo.getById("n-1"), { ...saved, id: "thesis/notes/Methods.note.md", parentId: "thesis/notes/Chapter.note.md" });
});

test("note body round trip holds for awkward bodies", async () => {
  const { repo } = setup();
  const bodies = ["---\nnot: frontmatter\n---\n", "  leading space\n\n\n", "no newline", "émoji 🧵 and ``` fences\n"];
  for (const [i, body] of bodies.entries()) {
    const saved = page({ id: `n-${i}`, title: `T${i}`, body });
    await repo.save(saved);
    assert.equal((await repo.getById(saved.id))?.body, body, JSON.stringify(body));
  }
});

test("empty_note: a note with no body is one file and reads back empty", async () => {
  const { fs, repo } = setup();
  await repo.save(page({ body: "" }));
  assert.equal((await files(fs)).length, 1);
  assert.equal((await repo.getById("n-1"))?.body, "");
});

test("note_crlf_normalised_once: CRLF is stored as LF and a second save writes nothing", async () => {
  const { fs, repo } = setup();
  await repo.save(page({ body: "a\r\nb\r\n" }));
  const [path] = await files(fs);
  const first = await fs.readText(path ?? "");
  assert.ok(!first.includes("\r"));
  assert.equal((await repo.getById("n-1"))?.body, "a\nb\n");
  let writes = 0;
  const real = fs.writeTextIf.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    writes += 1;
    return real(p, text, expected);
  };
  await repo.save(page({ body: "a\r\nb\r\n" }));
  assert.equal(writes, 0);
});

test("section_reorder_changes_order_only: a new sortOrder changes only the order line", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const [path] = await files(fs);
  const before = (await fs.readText(path ?? "")).split("\n");
  await repo.save(page({ sortOrder: 7 }));
  const after = (await fs.readText(path ?? "")).split("\n");
  assert.equal(after.length, before.length);
  const changed = after.filter((line, i) => line !== before[i]);
  assert.deepEqual(changed, ["order: 7"]);
});

test("parent_cycle: a save that makes a page its own ancestor is refused and writes nothing", async () => {
  const { fs, repo } = setup();
  await repo.save(page({ id: "a", title: "A" }));
  await repo.save(page({ id: "b", title: "B", parentId: "a" }));
  const snapshot = await Promise.all((await files(fs)).map((p) => fs.readText(p)));
  await assert.rejects(repo.save(page({ id: "a", title: "A", parentId: "b" })), /cycle/);
  await assert.rejects(repo.save(page({ id: "a", title: "A", parentId: "a" })), /cycle/);
  assert.deepEqual(await Promise.all((await files(fs)).map((p) => fs.readText(p))), snapshot);
});

test("getTree nests children under parents in sortOrder", async () => {
  const { repo } = setup();
  await repo.save(page({ id: "root", title: "Root" }));
  await repo.save(page({ id: "c2", title: "Second", parentId: "root", sortOrder: 2 }));
  await repo.save(page({ id: "c1", title: "First", parentId: "root", sortOrder: 1 }));
  await repo.save(page({ id: "orphan", title: "Orphan", parentId: "gone" }));
  const tree = await repo.getTree();
  assert.deepEqual(
    tree.map((n) => [n.page.id, n.children.map((c) => c.page.id)]),
    [
      ["thesis/notes/Orphan.note.md", []],
      ["thesis/notes/Root.note.md", ["thesis/notes/First.note.md", "thesis/notes/Second.note.md"]],
    ],
  );
  assert.equal((tree[1]?.page as { body?: string }).body, undefined);
});

test("list filters by parent and by query; titleTaken ignores case and the page itself", async () => {
  const { repo } = setup();
  await repo.save(page({ id: "a", title: "Alpha", body: "about lasers" }));
  await repo.save(page({ id: "b", title: "Beta", parentId: "a" }));
  assert.deepEqual((await repo.list({ parentId: null })).map((p) => p.id), ["thesis/notes/Alpha.note.md"]);
  assert.deepEqual((await repo.list({ parentId: "a" })).map((p) => p.id), ["thesis/notes/Beta.note.md"]);
  assert.deepEqual((await repo.list({ query: "LASER" })).map((p) => p.id), ["thesis/notes/Alpha.note.md"]);
  assert.equal(await repo.titleTaken("alpha"), true);
  assert.equal(await repo.titleTaken("Alpha", "a"), false);
  assert.equal(await repo.titleTaken("Gamma"), false);
});

test("a save keeps unknown fields and the path; delete moves the file to the trash", async () => {
  const { fs, repo } = setup();
  const path = "thesis/notes/old--q.note.md";
  await fs.writeFile(path, "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Old\ntags: [x]\n---\nold\n");
  await repo.save(page({ title: "New" }));
  assert.deepEqual(await files(fs), [path]);
  assert.match(await fs.readText(path), /tags:/);
  const text = await fs.readText(path);
  await repo.delete("n-1");
  assert.equal(await fs.stat(path), null, "the note left its folder");
  assert.equal(await repo.getById("n-1"), null);
  // P1-3: a deleted note is recoverable, as a deleted paper is.
  const trash: string[] = [];
  for await (const entry of fs.walk(".weaveforge/trash")) trash.push(entry.path);
  assert.equal(trash.length, 1, trash.join(", "));
  assert.equal(await fs.readText(trash[0]!), text);
});

test("a file changed between read and write is not overwritten", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const [path] = await files(fs);
  const real = fs.writeTextIf.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    await fs.writeFile(p, "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Theirs\n---\n");
    return real(p, text, expected);
  };
  await assert.rejects(repo.save(page({ body: "mine\n" })), /changed on disk/);
  assert.match(await fs.readText(path ?? ""), /Theirs/);
});

test("a save from a stale page keeps the outside edit and puts the page in a conflict copy", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const loaded = (await repo.getById("n-1"))!;
  const [path] = await files(fs);
  const theirs = (await fs.readText(path ?? "")).replace("We measure things.", "They edited this.");
  await fs.writeFile(path ?? "", theirs);
  await assert.rejects(repo.save({ ...loaded, body: "mine\n" }), { name: "ConflictError" });
  assert.equal(await fs.readText(path ?? ""), theirs, "the outside edit is kept");
  const all = await repo.list();
  assert.equal(all.length, 2);
  const copy = all.find((p) => /\(conflict /.test(p.title))!;
  assert.match(copy.title, /^Methods \(conflict \d{4}-\d{2}-\d{2}\)$/);
  assert.equal(copy.body, "mine\n");
  // After a fresh read the save goes through.
  const fresh = (await repo.getById("n-1"))!;
  await repo.save({ ...fresh, body: "mine\n" });
  assert.equal((await repo.getById("n-1"))?.body, "mine\n");
});

/** Loads the note, then edits its body on disk as another writer would; returns the page as loaded. */
async function editedOutside(fs: MemoryWorkspaceFs, repo: FileNoteRepository): Promise<VaultPage> {
  await repo.save(page());
  const loaded = (await repo.getById("n-1"))!;
  const [path] = await files(fs);
  await fs.writeFile(path ?? "", (await fs.readText(path ?? "")).replace("We measure things.", "They edited this."));
  return loaded;
}

test("a stale save with its base conflicts even after an unrelated read", async () => {
  const { fs, repo } = setup();
  const loaded = await editedOutside(fs, repo);
  await repo.list();
  await assert.rejects(repo.save({ ...loaded, body: "mine\n" }, loaded), { name: "ConflictError" });
  assert.equal((await repo.list()).length, 2);
  assert.match((await repo.getById("n-1"))!.body, /They edited this/);
});

test("three retries of a stale save leave exactly one conflict copy", async () => {
  const { fs, repo } = setup();
  const loaded = await editedOutside(fs, repo);
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(repo.save({ ...loaded, body: "mine\n" }, loaded), { name: "ConflictError" });
  }
  const copies = (await repo.list()).filter((p) => /\(conflict /.test(p.title));
  assert.equal(copies.length, 1);
  assert.equal(copies[0]?.body, "mine\n");
});

test("a retry with new content updates the one conflict copy", async () => {
  const { fs, repo } = setup();
  const loaded = await editedOutside(fs, repo);
  await assert.rejects(repo.save({ ...loaded, body: "mine\n" }, loaded), { name: "ConflictError" });
  await assert.rejects(repo.save({ ...loaded, body: "mine, more\n" }, loaded), { name: "ConflictError" });
  const copies = (await repo.list()).filter((p) => /\(conflict /.test(p.title));
  assert.equal(copies.length, 1);
  assert.equal(copies[0]?.body, "mine, more\n");
});

test("a conflict copy edited since is kept and a retry writes a new copy", async () => {
  const { fs, repo } = setup();
  const loaded = await editedOutside(fs, repo);
  await assert.rejects(repo.save({ ...loaded, body: "mine\n" }, loaded), { name: "ConflictError" });
  const first = (await repo.list()).find((p) => /\(conflict /.test(p.title))!;
  const firstPath = (await repo.pathOf(first.id))!;
  await fs.writeFile(firstPath, (await fs.readText(firstPath)).replace("mine", "user kept this"));
  await assert.rejects(repo.save({ ...loaded, body: "mine, more\n" }, loaded), { name: "ConflictError" });
  assert.equal((await repo.list()).filter((p) => /\(conflict /.test(p.title)).length, 2);
  assert.match(await fs.readText(firstPath), /user kept this/);
});

test("a save whose base matches the file goes through", async () => {
  const { repo } = setup();
  await repo.save(page());
  const loaded = (await repo.getById("n-1"))!;
  await repo.save({ ...loaded, body: "mine\n" }, loaded);
  assert.equal((await repo.getById("n-1"))?.body, "mine\n");
  assert.equal((await repo.list()).length, 1);
});

test("a page edited outside only in keys the repo does not own saves without a conflict", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const loaded = (await repo.getById("n-1"))!;
  const [path] = await files(fs);
  await fs.writeFile(path ?? "", (await fs.readText(path ?? "")).replace("title:", "tags: [x]\ntitle:"));
  await repo.save({ ...loaded, body: "mine\n" });
  assert.equal((await repo.list()).length, 1);
  assert.match(await fs.readText(path ?? ""), /tags:/);
  assert.equal((await repo.getById("n-1"))?.body, "mine\n");
});

test("a filesystem without a checked write refuses the save rather than overwrite unchecked", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const [path] = await files(fs);
  const before = await fs.readText(path ?? "");
  (fs as { writeTextIf?: unknown }).writeTextIf = undefined;
  await assert.rejects(repo.save(page({ body: "mine\n" })));
  assert.equal(await fs.readText(path ?? ""), before);
});

test("canvas: add writes <Title>.canvas holding the empty JSON Canvas, or the given body", async () => {
  const { fs, repo } = setup();
  const added = await repo.add({ title: "Board", kind: "canvas" });
  assert.equal(added.id, "thesis/notes/Board.canvas");
  assert.equal(added.title, "Board");
  assert.equal(added.kind, "canvas");
  assert.equal(added.body, EMPTY_CANVAS_TEXT);
  assert.deepEqual(await files(fs), ["thesis/notes/Board.canvas"]);
  assert.equal(await fs.readText("thesis/notes/Board.canvas"), EMPTY_CANVAS_TEXT);
  await repo.add({ title: "Sketch", kind: "canvas", body: '{"nodes":[],"edges":[]}' });
  assert.equal(await fs.readText("thesis/notes/Sketch.canvas"), '{"nodes":[],"edges":[]}');
});

test("canvas: a title Windows cannot hold as a file name gets the same safe name a note gets", async () => {
  const { repo } = setup();
  assert.equal((await repo.add({ title: "CON", kind: "canvas" })).id, "thesis/notes/CON-.canvas");
  assert.equal((await repo.add({ title: "Plan. ", kind: "canvas" })).id, "thesis/notes/Plan.canvas");
  assert.equal((await repo.add({ title: "a/b", kind: "canvas" })).id, "thesis/notes/a-b.canvas");
});

test("canvas: a hand-written .canvas file is listed as a canvas page titled by its name", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Plan.canvas", '{"nodes":[],"edges":[]}');
  assert.deepEqual(await repo.getById("thesis/notes/Plan.canvas"), {
    id: "thesis/notes/Plan.canvas",
    title: "Plan",
    body: '{"nodes":[],"edges":[]}',
    kind: "canvas",
    sortOrder: 0,
    createdAt: "",
    updatedAt: "",
  });
  assert.deepEqual((await repo.list()).map((p) => p.id), ["thesis/notes/Plan.canvas"]);
});

test("canvas: saving a new body writes it verbatim (CRLF as LF); the same body again writes nothing", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Plan.canvas", '{"nodes":[],"edges":[]}');
  const loaded = (await repo.getById("thesis/notes/Plan.canvas"))!;
  await repo.save({ ...loaded, body: '{\r\n"nodes":[{"id":"a"}],\r\n"edges":[]\r\n}' }, loaded);
  assert.equal(await fs.readText("thesis/notes/Plan.canvas"), '{\n"nodes":[{"id":"a"}],\n"edges":[]\n}');
  assert.deepEqual(await files(fs), ["thesis/notes/Plan.canvas"]);
  let writes = 0;
  const real = fs.writeTextIf.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    writes += 1;
    return real(p, text, expected);
  };
  const fresh = (await repo.getById("thesis/notes/Plan.canvas"))!;
  await repo.save({ ...fresh, body: '{\n"nodes":[{"id":"a"}],\n"edges":[]\n}' });
  assert.equal(writes, 0);
});

test("canvas: a title taken by a note or another canvas is refused, both ways; writes nothing", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Plan.canvas", "{}");
  await repo.add({ title: "Methods" });
  const before = await files(fs);
  await assert.rejects(repo.add({ title: "plan" }), /already exists/);
  await assert.rejects(repo.add({ title: "Methods", kind: "canvas" }), /already exists/);
  assert.deepEqual(await files(fs), before);
});

test("canvas: renaming through update is refused and writes nothing", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Plan.canvas", "{}");
  await assert.rejects(repo.update("thesis/notes/Plan.canvas", { title: "Other" }), /rename/i);
  assert.equal(await fs.readText("thesis/notes/Plan.canvas"), "{}");
  assert.deepEqual(await files(fs), ["thesis/notes/Plan.canvas"]);
});

test("canvas: delete moves the .canvas file out of notes", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Plan.canvas", "{}");
  await repo.delete("thesis/notes/Plan.canvas");
  assert.equal((await files(fs)).includes("thesis/notes/Plan.canvas"), false);
  assert.equal(await repo.getById("thesis/notes/Plan.canvas"), null);
});

test("canvas: a parentId is ignored, a canvas file stores no parent", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Chapter" });
  const board = await repo.add({ title: "Board", kind: "canvas", parentId: note.id });
  assert.equal(board.id, "thesis/notes/Board.canvas");
  assert.equal(board.parentId, undefined);
  assert.notEqual(await fs.stat("thesis/notes/Board.canvas"), null);
  assert.equal(await fs.readText("thesis/notes/Board.canvas"), EMPTY_CANVAS_TEXT);
});

// --- IVaultPageManager: add / update / remove (files mode had none: HIGH 1) ---

test("add writes a note file with a trimmed title, order 0 and the given body", async () => {
  const { fs, repo } = setup();
  const added = await repo.add({ title: "  Results  ", body: "r\n" });
  assert.equal(added.title, "Results");
  assert.equal(added.sortOrder, 0);
  assert.equal(added.id, "thesis/notes/Results.note.md");
  assert.equal(added.createdAt, added.updatedAt);
  assert.deepEqual(await repo.getById(added.id), added);
  assert.equal((await files(fs)).length, 1);
});

test("create: a new note's id is its path, and it writes no weaveforge-id line", async () => {
  const { fs, repo } = setup();
  const added = await repo.add({ title: "My Idea" });
  assert.equal(added.id, "thesis/notes/My Idea.note.md");
  assert.deepEqual(await files(fs), ["thesis/notes/My Idea.note.md"]);
  assert.doesNotMatch(await fs.readText("thesis/notes/My Idea.note.md"), /weaveforge-id/);
  const reopened = new FileNoteRepository(fs, "thesis");
  assert.equal((await reopened.getById(added.id))?.title, "My Idea");
});

test("create: a file name taken case-insensitively gets a numbered name", async () => {
  const { fs, repo } = setup();
  const first = await repo.add({ title: "Idea?" });
  const second = await repo.add({ title: "idea-" });
  assert.equal(first.id, "thesis/notes/Idea-.note.md");
  assert.equal(second.id, "thesis/notes/idea- 2.note.md");
  assert.equal((await files(fs)).length, 2);
});

test("an existing stamped note loads with its stamped id and keeps the stamp on save", async () => {
  const fs = new MemoryWorkspaceFs();
  const repo = new FileNoteRepository(fs, "thesis");
  const path = "thesis/notes/Stamped.note.md";
  await fs.writeFile(path, "---\nweaveforge-id: n-9\nweaveforge-type: vault_page\ntitle: Stamped\n---\nold\n");
  const loaded = (await repo.getById("n-9"))!;
  assert.equal(loaded.title, "Stamped");
  await repo.save({ ...loaded, body: "new\n" });
  assert.match(await fs.readText(path), /weaveforge-id: n-9/);
  assert.equal((await repo.getById("n-9"))?.body, "new\n");
});

test("add keeps parent, folder, sortOrder and a dated createdAt", async () => {
  const { repo } = setup();
  const parent = await repo.add({ title: "Chapter" });
  const added = await repo.add({
    title: "Child",
    parentId: parent.id,
    folder: true,
    sortOrder: 4,
    createdAt: "2025-01-02T03:04:05Z",
  });
  assert.equal(added.parentId, parent.id);
  assert.equal(added.folder, true);
  assert.equal(added.sortOrder, 4);
  assert.equal(added.createdAt, "2025-01-02T03:04:05Z");
  assert.deepEqual(await repo.getById(added.id), added);
});

test("add ignores a given id: the new note's id is its path and no weaveforge-id is written", async () => {
  const { fs, repo } = setup();
  const added = await repo.add({ title: "Methods", id: "0b7f3c1e-2a4d-4c8e-9f10-123456789abc" } as never);
  assert.match(added.id, /Methods\.note\.md$/);
  assert.doesNotMatch(await fs.readText(added.id), /weaveforge-id/);
});

test("add refuses a blank title and a taken title (any case); writes nothing", async () => {
  const { fs, repo } = setup();
  await repo.add({ title: "Methods" });
  const before = await files(fs);
  await assert.rejects(repo.add({ title: "   " }), /title is required/);
  await assert.rejects(repo.add({ title: "methods" }), /already exists/);
  assert.deepEqual(await files(fs), before);
});

test("add ignores a createdAt that is not a date", async () => {
  const { repo } = setup();
  const added = await repo.add({ title: "X", createdAt: "yesterday" });
  assert.equal(added.createdAt, added.updatedAt);
});

test("update renames, edits the body, sets and clears parent and pinned", async () => {
  const { repo } = setup();
  const parent = await repo.add({ title: "Chapter" });
  const note = await repo.add({ title: "Draft", body: "old\n" });
  const moved = await repo.update(note.id, { title: " Final ", body: "new\n", parentId: parent.id, pinned: true });
  assert.equal(moved.title, "Final");
  assert.equal(moved.body, "new\n");
  assert.equal(moved.parentId, parent.id);
  assert.equal(moved.pinned, true);
  assert.equal(moved.conflictCopyId, undefined);
  assert.deepEqual(await repo.getById(note.id), { ...moved });
  const cleared = await repo.update(note.id, { parentId: null, pinned: false });
  assert.equal(cleared.parentId, undefined);
  assert.equal(cleared.pinned, undefined);
  assert.equal((await repo.getById(note.id))?.parentId, undefined);
});

test("update lets a note change the case of its own title", async () => {
  const { repo } = setup();
  const note = await repo.add({ title: "draft" });
  assert.equal((await repo.update(note.id, { title: "Draft" })).title, "Draft");
});

test("update refuses a missing note, blank title, another note's title, a missing parent and a cycle", async () => {
  const { fs, repo } = setup();
  const a = await repo.add({ title: "A" });
  const b = await repo.add({ title: "B", parentId: a.id });
  const snapshot = await Promise.all((await files(fs)).map((p) => fs.readText(p)));
  await assert.rejects(repo.update("nope", { title: "X" }), /No vault page with id "nope"/);
  await assert.rejects(repo.update(a.id, { title: "  " }), /title is required/);
  await assert.rejects(repo.update(a.id, { title: "b" }), /already exists/);
  await assert.rejects(repo.update(a.id, { parentId: "gone" }), /No vault page with id "gone"/);
  await assert.rejects(repo.update(a.id, { parentId: a.id }), /inside itself/);
  await assert.rejects(repo.update(a.id, { parentId: b.id }), /inside itself/);
  assert.deepEqual(await Promise.all((await files(fs)).map((p) => fs.readText(p))), snapshot);
});

test("update with nothing changed writes nothing", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Same", body: "b\n" });
  let writes = 0;
  const real = fs.writeTextIf.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    writes += 1;
    return real(p, text, expected);
  };
  const same = await repo.update(note.id, { title: "Same", body: "b\n" });
  assert.equal(writes, 0);
  assert.deepEqual(same, note);
});

test("guarded update: theirs equal to base or mine, or a session digest, writes mine with no copy", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "G", body: "base\n" });
  const a = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  assert.equal(a.body, "mine\n");
  assert.equal(a.conflictCopyId, undefined);
  const b = await repo.update(note.id, { body: "mine\n", baseBody: "stale\n" });
  assert.equal(b.conflictCopyId, undefined);
  const { readyCore } = await import("@/lib/rust-core");
  const c = await repo.update(note.id, {
    body: "mine 2\n",
    baseBody: "stale\n",
    sessionDigests: [readyCore().digestText("mine\n")],
  });
  assert.equal(c.body, "mine 2\n");
  assert.equal(c.conflictCopyId, undefined);
  assert.equal((await files(fs)).length, 1);
});

test("guarded update: a file git checked out with CRLF is not someone else's edit", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Eol", body: "base\n" });
  const [path] = await files(fs);
  // core.autocrlf=true rewrites the file with CRLF on checkout; the text is the same.
  const crlf = async () => fs.writeFile(path ?? "", (await fs.readText(path ?? "")).replace(/\n/g, "\r\n"));
  await crlf();
  const a = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  assert.equal(a.conflictCopyId, undefined);
  await crlf();
  // The editor's base read from the CRLF file is CRLF too.
  const loaded = (await repo.getById(note.id))!;
  const b = await repo.update(note.id, { body: "mine 2\n", baseBody: loaded.body });
  assert.equal(b.conflictCopyId, undefined);
  assert.equal((await files(fs)).length, 1);
  assert.equal((await repo.getById(note.id))?.body, "mine 2\n");
});

test("guarded update: an outside edit is kept as a conflict copy, then mine is written", async () => {
  const { repo } = setup();
  const note = await repo.add({ title: "Clash", body: "base\n", sortOrder: 2 });
  await repo.update(note.id, { body: "theirs\n" });
  const saved = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  assert.equal(saved.body, "mine\n");
  assert.ok(saved.conflictCopyId);
  assert.deepEqual(saved.conflictCopyIds, [saved.conflictCopyId]);
  const copy = await repo.getById(saved.conflictCopyId!);
  assert.equal(copy?.body, "theirs\n");
  assert.match(copy?.title ?? "", /^Clash \(conflict \d{4}-\d{2}-\d{2}\)$/);
  assert.equal(copy?.sortOrder, 2);
  assert.equal((await repo.getById(note.id))?.body, "mine\n");
});

test("a conflict copy gets a copy of the note's ink folder, paired by its own name", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Inked", body: "base\n" });
  const inkDir = note.id.replace(/\.note\.md$/, ".note.ink");
  await fs.writeFile(`${inkDir}/01A.inkb`, "page one");
  await fs.writeFile(`${inkDir}/01B.inkb`, "page two");
  await repo.update(note.id, { body: "theirs\n" });
  const saved = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  const copyDir = saved.conflictCopyId!.replace(/\.note\.md$/, ".note.ink");
  assert.notEqual(copyDir, inkDir);
  assert.equal(await fs.readText(`${copyDir}/01A.inkb`), "page one");
  assert.equal(await fs.readText(`${copyDir}/01B.inkb`), "page two");
  assert.equal(await fs.readText(`${inkDir}/01A.inkb`), "page one", "the original keeps its ink");
});

test("a conflict copy of a note with no ink folder makes no ink folder", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Plain", body: "base\n" });
  await repo.update(note.id, { body: "theirs\n" });
  const saved = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  assert.equal(await fs.stat(saved.conflictCopyId!.replace(/\.note\.md$/, ".note.ink")), null);
});

test("guarded update: a taken conflict-copy title gets the next number", async () => {
  const fs = new MemoryWorkspaceFs();
  const repo = new FileNoteRepository(fs, "thesis", () => "2026-11-23T10:00:00.000Z");
  await repo.add({ title: "Tag (conflict 2026-11-23)" });
  const note = await repo.add({ title: "Tag", body: "base\n" });
  await repo.update(note.id, { body: "theirs\n" });
  const saved = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  const copy = await repo.getById(saved.conflictCopyId!);
  assert.equal(copy?.title, "Tag (conflict 2026-11-23 2)");
  assert.equal(saved.conflictCopyId, "thesis/notes/Tag (conflict 2026-11-23 2).note.md");
  assert.equal(copy?.body, "theirs\n");
});

test("guarded update: a file changed between read and write becomes a copy, never a silent overwrite", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Race", body: "base\n" });
  const [path] = await files(fs);
  const real = fs.writeTextIf.bind(fs);
  let raced = false;
  fs.writeTextIf = async (p, text, expected) => {
    if (!raced && p === path) {
      raced = true;
      const current = await fs.readText(p);
      await fs.writeFile(p, current.replace("base\n", "theirs\n"));
    }
    return real(p, text, expected);
  };
  const saved = await repo.update(note.id, { body: "mine\n", baseBody: "base\n" });
  assert.equal(saved.body, "mine\n");
  assert.ok(saved.conflictCopyId, "the racing edit was kept");
  assert.equal((await repo.getById(saved.conflictCopyId!))?.body, "theirs\n");
  assert.equal((await repo.getById(note.id))?.body, "mine\n");
});

test("unguarded update: a file changed between read and write is refused, not overwritten", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Race", body: "base\n" });
  const [path] = await files(fs);
  const real = fs.writeTextIf.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    const current = await fs.readText(p);
    await fs.writeFile(p, current.replace("base\n", "theirs\n"));
    return real(p, text, expected);
  };
  await assert.rejects(repo.update(note.id, { body: "mine\n" }), /changed on disk/);
  assert.match(await fs.readText(path ?? ""), /theirs/);
});

test("remove moves the note file to the trash", async () => {
  const { fs, repo } = setup();
  const note = await repo.add({ title: "Gone" });
  await repo.remove(note.id);
  assert.equal(await repo.getById(note.id), null);
  const trash: string[] = [];
  for await (const entry of fs.walk(".weaveforge/trash")) trash.push(entry.path);
  assert.equal(trash.length, 1);
});

test("a rename through withRenameLinkRewrite rewrites [[Old]] in another note file", async () => {
  const { withRenameLinkRewrite } = await import("@/features/vault/application/rename-updates-links");
  const { repo } = setup();
  const target = await repo.add({ title: "Old" });
  const linker = await repo.add({ title: "Linker", body: "see [[Old]]\n" });
  const pages = withRenameLinkRewrite(repo);
  await pages.update(target.id, { title: "New" });
  assert.equal((await repo.getById(linker.id))?.body, "see [[New]]\n");
});

test("add refuses a parentId no note has, as update does, and writes nothing", async () => {
  const { fs, repo } = setup();
  await assert.rejects(repo.add({ title: "Child", body: "", parentId: "missing" }), /No vault page with id "missing"/);
  assert.deepEqual(await files(fs), []);
  const parent = await repo.add({ title: "Parent", body: "" });
  const child = await repo.add({ title: "Child", body: "", parentId: parent.id });
  assert.equal(child.parentId, parent.id);
});
test("two stale saves from different bases leave two conflict copies", async () => {
  const { fs, repo } = setup();
  const loaded = await editedOutside(fs, repo);
  await assert.rejects(repo.save({ ...loaded, body: "first\n" }, loaded), { name: "ConflictError" });
  const other = { ...loaded, body: "a later base\n" };
  await assert.rejects(repo.save({ ...loaded, body: "second\n" }, other), { name: "ConflictError" });
  const bodies = (await repo.list()).filter((p) => /\(conflict /.test(p.title)).map((p) => p.body).sort();
  assert.deepEqual(bodies, ["first\n", "second\n"]);
});

test("a conflict copy carries the saved title; a retry with another title writes its own copy", async () => {
  const { fs, repo } = setup();
  const loaded = await editedOutside(fs, repo);
  await assert.rejects(repo.save({ ...loaded, title: "Results", body: "mine\n" }, loaded), { name: "ConflictError" });
  await assert.rejects(repo.save({ ...loaded, title: "Findings", body: "mine\n" }, loaded), { name: "ConflictError" });
  const titles = (await repo.list()).filter((p) => /\(conflict /.test(p.title)).map((p) => p.title).sort();
  assert.equal(titles.length, 2);
  assert.match(titles[0] ?? "", /^Findings \(conflict \d{4}-\d{2}-\d{2}\)$/);
  assert.match(titles[1] ?? "", /^Results \(conflict \d{4}-\d{2}-\d{2}\)$/);
});

test("two quick saves, each based on the one before, both go through", async () => {
  const { repo } = setup();
  await repo.save(page());
  const loaded = (await repo.getById("n-1"))!;
  const first = { ...loaded, body: "one\n" };
  await repo.save(first, loaded);
  await repo.save({ ...first, body: "two\n" }, first);
  assert.equal((await repo.getById("n-1"))?.body, "two\n");
  assert.equal((await repo.list()).length, 1);
});

test("save: a file changed between read and write keeps both, mine in a conflict copy", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const loaded = (await repo.getById("n-1"))!;
  const [path] = await files(fs);
  const real = fs.writeTextIf.bind(fs);
  let raced = false;
  fs.writeTextIf = async (p, text, expected) => {
    if (!raced && p === path) {
      raced = true;
      await fs.writeFile(p, (await fs.readText(p)).replace("We measure things.", "They edited this."));
    }
    return real(p, text, expected);
  };
  await assert.rejects(repo.save({ ...loaded, body: "mine\n" }, loaded), { name: "ConflictError" });
  assert.match((await repo.getById("n-1"))!.body, /They edited this/);
  const copies = (await repo.list()).filter((p) => /\(conflict /.test(p.title));
  assert.deepEqual(copies.map((p) => p.body), ["mine\n"]);
});
test("guarded update: typing saves, each against the body the last one stored, never make a copy", async () => {
  const { fs, repo } = setup();
  for (const start of ["", "a", "\n\nlead", "---\nx: 1\n---\nfm-like", "crlf\r\nline", "trail  \n\n\n"]) {
    const note = await repo.add({ title: `T ${JSON.stringify(start)}`, body: start });
    let base = note.body;
    for (const next of [`${start}h`, `${start}he`, `${start}hel\n`, `${start}hel\n\n`, ""]) {
      const saved = await repo.update(note.id, { body: next, baseBody: base });
      assert.equal(saved.conflictCopyId, undefined, `${JSON.stringify(start)} -> ${JSON.stringify(next)}`);
      base = saved.body;
    }
  }
  assert.equal((await files(fs)).length, 6);
});

test("a same-id twin in notes/ (the old mirror's file) never turns typing into conflict copies", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  const [own] = (await files(fs)).filter((p) => p.endsWith(".note.md"));
  const text = await fs.readText(own!);
  // Sorts after the note's own file, as the mirror's `untitled-4.note.md` did beside `untitled-4--3ce938.note.md`.
  await fs.writeFile("thesis/notes/zzz-twin.note.md", text.replace("We measure things.", ""));
  // The editor and the list re-read between saves: that read took the twin as the loaded text.
  for (let i = 0; i < 3; i++) {
    await repo.getById("n-1");
    await repo.save(page({ body: `typed ${i}\n` }));
  }
  const copies = (await repo.list()).filter((p) => /\(conflict /.test(p.title));
  assert.equal(copies.length, 0);
  assert.equal((await repo.getById("n-1"))?.body, "typed 2\n");
});

test("deleting a note with a same-id twin removes both, so the note does not come back", async () => {
  const { fs, repo } = setup();
  // Only a legacy file carries an id, so only a legacy file can have a same-id twin.
  const legacy = "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Methods\n---\n";
  await fs.writeFile("thesis/notes/methods.note.md", legacy);
  await fs.writeFile("thesis/notes/zzz-twin.note.md", legacy);
  await repo.getById("n-1");
  await repo.delete("n-1");
  assert.equal(await repo.getById("n-1"), null);
  assert.deepEqual((await files(fs)).filter((p) => p.startsWith("thesis/notes/")), []);
});

test("deleting a note moves its ink folder to the trash too, so no strokes are left without a note", async () => {
  const { fs, repo } = setup();
  const path = "thesis/notes/methods--q.note.md";
  await fs.writeFile(path, "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Methods\n---\n");
  await fs.writeFile("thesis/notes/methods--q.note.ink/01A.inkb", "page");
  await fs.writeFile("thesis/notes/other--r.note.ink/01B.inkb", "kept");
  await repo.delete("n-1");
  assert.deepEqual((await files(fs)).filter((p) => p.startsWith("thesis/")), ["thesis/notes/other--r.note.ink/01B.inkb"]);
  assert.equal(await fs.stat("thesis/notes/methods--q.note.ink"), null, "the emptied ink folder is gone");
  const trash: string[] = [];
  for await (const entry of fs.walk(".weaveforge/trash")) trash.push(entry.path);
  assert.equal(trash.filter((p) => p.endsWith("/01A.inkb")).length, 1, trash.join(", "));
});

test("deleting a note with no ink folder trashes only the note", async () => {
  const { fs, repo } = setup();
  await repo.save(page());
  await repo.delete("n-1");
  const trash: string[] = [];
  for await (const entry of fs.walk(".weaveforge/trash")) trash.push(entry.path);
  assert.equal(trash.length, 1, trash.join(", "));
});

test("0.9.8: list reads the note files together and keeps them sorted by path (workspace load)", async () => {
  const { fs, repo } = setup();
  for (const [id, title] of [["c", "Gamma"], ["a", "Alpha"], ["b", "Beta"]]) await repo.save(page({ id, title }));
  const readText = fs.readText.bind(fs);
  let open = 0;
  let most = 0;
  fs.readText = async (path: string) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setImmediate(resolve));
    open -= 1;
    return readText(path);
  };
  assert.deepEqual((await repo.list()).map((p) => p.title), ["Alpha", "Beta", "Gamma"]);
  assert.equal(most, 3);
});

test("0.9.8: a note file with no weaveforge-id is the note at its path, titled from its name", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Ideas.note.md", "---\ntitle: Big ideas\n---\nfirst\n");
  await fs.writeFile("thesis/notes/sub/Plain.note.md", "just text\n");
  await fs.writeFile("thesis/notes/Paper.note.md", "---\nweaveforge-type: paper\n---\nx\n");
  const pages = await repo.list();
  assert.deepEqual(pages.map((p) => [p.id, p.title]), [
    ["thesis/notes/Ideas.note.md", "Big ideas"],
    ["thesis/notes/sub/Plain.note.md", "Plain"],
  ]);
  assert.equal((await repo.getById("thesis/notes/sub/Plain.note.md"))?.body, "just text\n");
});

test("0.9.8: editing a note with no id keeps it id-less at the same path", async () => {
  const { fs, repo } = setup();
  const path = "thesis/notes/Ideas.note.md";
  await fs.writeFile(path, "---\ntitle: Ideas\ntags: [x]\n---\nold\n");
  const edited = await repo.update(path, { title: "Better ideas", body: "new\n" });
  assert.equal(edited.id, path);
  assert.deepEqual(await files(fs), [path]);
  const text = await fs.readText(path);
  assert.doesNotMatch(text, /weaveforge-id/);
  assert.match(text, /tags:/);
  assert.equal((await repo.getById(path))?.title, "Better ideas");
});

test("0.9.8: parent: [[Name]] is the note with that file name, or else that title, and an edit keeps the link", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Ideas.note.md", "---\ntitle: Big ideas\n---\n");
  await fs.writeFile("thesis/notes/Child.note.md", '---\nparent: "[[Ideas]]"\n---\nc\n');
  await fs.writeFile("thesis/notes/ByTitle.note.md", '---\nparent: "[[big ideas|alias]]"\n---\n');
  await fs.writeFile("thesis/notes/Lost.note.md", '---\nparent: "[[Nowhere]]"\n---\n');
  const tree = await repo.getTree();
  const ideas = tree.find((n) => n.page.id === "thesis/notes/Ideas.note.md");
  assert.deepEqual(ideas?.children.map((n) => n.page.id).sort(), ["thesis/notes/ByTitle.note.md", "thesis/notes/Child.note.md"]);
  assert.ok(tree.some((n) => n.page.id === "thesis/notes/Lost.note.md"), "an unresolved link sits at the root");
  await repo.update("thesis/notes/Child.note.md", { body: "edited\n" });
  assert.match(await fs.readText("thesis/notes/Child.note.md"), /parent: "?\[\[Ideas\]\]"?/);
});

test("0.9.8: a note moved under an id-less note gets parent: [[its file name]], not a path", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Ideas.note.md", "---\ntitle: Big ideas\n---\n");
  await fs.writeFile("thesis/notes/Child.note.md", "---\ntitle: Child\n---\n");
  await repo.update("thesis/notes/Child.note.md", { parentId: "thesis/notes/Ideas.note.md" });
  const text = await fs.readText("thesis/notes/Child.note.md");
  assert.match(text, /parent: "?\[\[Ideas\]\]"?/);
  assert.equal((await repo.getById("thesis/notes/Child.note.md"))?.parentId, "thesis/notes/Ideas.note.md");
});
