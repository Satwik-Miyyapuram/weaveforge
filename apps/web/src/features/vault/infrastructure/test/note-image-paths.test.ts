import { before, test } from "node:test";
import assert from "node:assert/strict";
import { loadTestCore } from "@/lib/test/load-test-core";
import {
  encodeImagePath,
  fromNoteRelativeImages,
  nextImageName,
  noteImageDir,
  noteImagePathOf,
  toNoteRelativeImages,
} from "../note-image-paths";

before(loadTestCore);

const NOTE = "thesis/notes/Untitled (2).note.md";
const PIC = "thesis/notes/Untitled (2).note.ink/image-1.webp";

test("a path encodes per segment with no space or parenthesis left, and decodes back", () => {
  const ref = encodeImagePath(PIC);
  assert.equal(ref, "thesis/notes/Untitled%20%282%29.note.ink/image-1.webp");
  assert.doesNotMatch(ref, /[\s()]/);
  assert.equal(noteImagePathOf(ref), PIC);
});

test("only an image-<n> in an ink folder is a note picture", () => {
  assert.equal(noteImagePathOf("a/b.note.ink/image-3.png"), "a/b.note.ink/image-3.png");
  for (const ref of [
    "8d731734-bdcd-4f08-b648-efd15fdf75da/thesis/x.note.md/f9280d0d-c077-48a9-b609-99f07c32187f.webp",
    "a/b.note.ink/photo.png",
    "a/b/image-1.png",
    ".ink/image-1.png",
    "image-1.png",
    "a/../b.note.ink/image-1.png",
    "a/b.note.ink%2Fimage-1.png",
    "a/%E0%A4%A/b.note.ink/image-1.png",
  ]) {
    assert.equal(noteImagePathOf(ref), null, ref);
  }
});

test("pictures go in the page's ink folder; a canvas gets <name>.canvas.ink", () => {
  assert.equal(noteImageDir("x/Methods.note.md"), "x/Methods.note.ink");
  assert.equal(noteImageDir("x/board.canvas"), "x/board.canvas.ink");
  assert.equal(noteImageDir("x/paper.pdf"), null);
});

test("the next name is one past the highest image-<n>, whatever its extension", () => {
  assert.equal(nextImageName([], "png"), "image-1.png");
  assert.equal(nextImageName(["image-2.webp", "page-1.inkb", "image-10.png", "ink.json"], "webp"), "image-11.webp");
});

test("a note's relative picture links read as vault: refs and write back unchanged", () => {
  const disk = "![a](Untitled%20%282%29.note.ink/image-1.webp) and ![b](Untitled%20%282%29.note.ink/image-2.png)";
  const app = fromNoteRelativeImages(disk, NOTE);
  assert.equal(app, `![a](vault:${encodeImagePath(PIC)}) and ![b](vault:thesis/notes/Untitled%20%282%29.note.ink/image-2.png)`);
  assert.equal(toNoteRelativeImages(app, NOTE), disk);
});

test("a picture in another folder, an old ref and a plain link are left as they are", () => {
  const body = [
    "![](vault:other/Elsewhere.note.ink/image-1.png)",
    "![](vault:8d731734-bdcd-4f08-b648-efd15fdf75da/thesis/x.note.md/f9280d0d-c077-48a9-b609-99f07c32187f.webp)",
    "[site](https://example.com/a/image-1.png)",
    "![](folder/image-1.png)",
  ].join("\n");
  assert.equal(toNoteRelativeImages(body, NOTE), body);
  assert.equal(fromNoteRelativeImages("[site](https://example.com/a/image-1.png)\n![](folder/image-1.png)", NOTE), "[site](https://example.com/a/image-1.png)\n![](folder/image-1.png)");
});

test("a note at the workspace root links its pictures without a leading folder", () => {
  const app = fromNoteRelativeImages("![](Top.note.ink/image-1.png)", "Top.note.md");
  assert.equal(app, "![](vault:Top.note.ink/image-1.png)");
  assert.equal(toNoteRelativeImages(app, "Top.note.md"), "![](Top.note.ink/image-1.png)");
});

test("a paper's summary links read and write with the paperimg: prefix", () => {
  const paper = "thesis/papers/x.paper.md";
  const app = fromNoteRelativeImages("![](x.paper.ink/image-1.png)", paper, "paperimg:");
  assert.equal(app, "![](paperimg:thesis/papers/x.paper.ink/image-1.png)");
  assert.equal(toNoteRelativeImages(app, paper, "paperimg:"), "![](x.paper.ink/image-1.png)");
  assert.equal(toNoteRelativeImages("![](vault:thesis/papers/x.paper.ink/image-1.png)", paper, "paperimg:"), "![](vault:thesis/papers/x.paper.ink/image-1.png)");
});
