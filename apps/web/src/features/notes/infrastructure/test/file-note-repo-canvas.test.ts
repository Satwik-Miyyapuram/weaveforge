/** FileNoteRepository on .canvas pages: JSON Canvas files listed beside the notes. */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { loadTestCore } from "@/lib/test/load-test-core";
import { EMPTY_CANVAS_TEXT } from "@/features/canvas/application/canvas-doc";
import { files, setup } from "./file-note-repo-fixture";

before(loadTestCore);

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
