/**
 * The ink note itself: frontmatter, the text layer in the body, the sidecar's
 * paths, and the pressure-aware packer. Smoke checks over the Rust wrappers;
 * the edge cases live in the wf-core tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { rust } from "../../src/shared/rust.js";
import { INK_A4_HEIGHT, INK_A4_WIDTH, INK_NOTE_TYPE, INK_PAGE_STROKE_BUDGET, LEGACY_INK_DIR } from "../../src/ink/parts-2.js";
import { parseWorkspaceFile } from "../../src/workspace/parts-1.js";

/** Chunk ids that are valid by construction (26 Crockford characters). */
const CHUNK_A = "01JABC0DEF0GH0JK0MN0PQ0RST";
const CHUNK_B = "01JABC0DEF0GH0JK0MN0PQ0RSV";

test("ink metadata round-trips through the frontmatter the workspace writes", () => {
  const meta = {
    pages: 3,
    paper: "dotted" as const,
    pageOrder: [CHUNK_A, CHUNK_B],
    recognised: 0.94,
    engine: "windows-ink@1",
    hand: "left" as const,
  };
  const file = rust().writeFrontmatter(
    { "weaveforge-type": INK_NOTE_TYPE, title: "Meeting", ...rust().writeInkNoteMeta(meta) },
    "Drop the β sweep.\n",
  );
  const { frontmatter, body } = rust().readFrontmatter(file);
  assert.equal(rust().isInkNoteFrontmatter(frontmatter), true);
  assert.deepEqual(rust().readInkNoteMeta(frontmatter), meta);
  assert.equal(body, "Drop the β sweep.\n");
});

test("a note with no ink keys is one blank A4 page", () => {
  const { frontmatter } = rust().readFrontmatter(rust().writeFrontmatter({ "weaveforge-type": INK_NOTE_TYPE }, ""));
  assert.deepEqual(rust().readInkNoteMeta(frontmatter), rust().defaultInkNoteMeta());
  assert.deepEqual(rust().blankInkPage().strokes, []);
  assert.equal(rust().blankInkPage().width, INK_A4_WIDTH);
  assert.deepEqual(rust().clampInkPageSize(0, 0), { width: INK_A4_WIDTH, height: INK_A4_HEIGHT });
});

test("the text layer splits into pages on its markers and rejoins unchanged", () => {
  const pages = rust().splitInkTextLayer(["first", "", rust().inkPageMarker(2), "", "second", ""].join("\n"));
  assert.deepEqual(pages, ["first", "second"]);
  assert.deepEqual(rust().splitInkTextLayer(rust().joinInkTextLayer(pages)), pages);
});

test("the strokes sit in a folder named after the note file, paired by name alone", () => {
  assert.equal(rust().inkStrokesDir("p/notes/foo.note.md"), "p/notes/foo.note.ink");
  const path = rust().inkChunkPath("p/notes/foo.ink.md", CHUNK_A);
  assert.equal(path, `p/notes/foo.ink/${CHUNK_A}.inkb`);
  assert.deepEqual(rust().parseInkChunkPath(path), { notePath: "p/notes/foo.ink.md", chunkId: CHUNK_A });
  assert.equal(rust().parseInkChunkPath(`../escape.ink/${CHUNK_A}.inkb`), null);
  assert.equal(rust().legacyInkDir("01JNOTE"), `${LEGACY_INK_DIR}/01JNOTE`);
  assert.equal(rust().isInkNoteId("../escape"), false);
});

test("a new chunk id is the next page number, and page order keeps disk extras", () => {
  assert.equal(rust().nextInkChunkId(["page-1", "page-9"]), "page-10");
  assert.equal(rust().isInkChunkId("page-01"), false);
  assert.deepEqual(rust().resolveInkPageOrder([CHUNK_B], [CHUNK_A, CHUNK_B]), [CHUNK_B, CHUNK_A]);
});

test("a page over the stroke budget says so", () => {
  const strokes = Array.from({ length: INK_PAGE_STROKE_BUDGET + 1 }, () => rust().makeInkStroke({ points: [0, 0, 10, 10] }));
  assert.equal(rust().inkPageOverBudget(rust().blankInkPage()), false);
  assert.equal(rust().inkPageOverBudget({ ...rust().blankInkPage(), strokes }), true);
});

test("packing a stroke simplifies it, keeps its ends, and keeps a pressure taper", () => {
  const coords: number[] = [];
  for (let i = 0; i < 200; i += 1) coords.push(i * 4, 400 + Math.sin(i / 6) * 12);
  const packed = rust().packInkStroke(coords);
  assert.ok(packed.points.length < coords.length / 2);
  assert.equal(packed.pressures.length, packed.points.length / 2);
  assert.deepEqual(rust().packInkStroke([]), { points: [], pressures: [] });

  const line = [0, 0, 10, 0, 20, 0, 30, 0, 40, 0];
  assert.deepEqual(rust().simplifyPathIndices(line, 1.2), [0, 4]);
  assert.ok(rust().packInkStroke(line, [0, 190, 220, 190, 0]).points.length / 2 > 2);
});

test("the body header round-trips the ink metadata, and the mirror lifts it to frontmatter", () => {
  const meta = { ...rust().defaultInkNoteMeta(), pageOrder: ["01JABCDEFGHJKMNPQRSTVWXYZ0"], recognised: 0.5 };
  const body = rust().writeInkNoteBody(meta, "hello");
  assert.ok(rust().isInkNoteBody(body));
  assert.deepEqual(rust().readInkNoteBody(body), { meta, text: "hello" });
  assert.deepEqual(rust().readInkNoteBody("just words").meta, rust().defaultInkNoteMeta());

  const out = rust().serializeWorkspace({
    papers: [],
    vaultPages: [{ id: "n1", title: "Ink", body, sortOrder: 0, createdAt: "", updatedAt: "" } as never],
    readingLists: [], readingListItems: [], reportSections: [], experiments: [],
    milestones: [], logEntries: [], relations: [], tags: [], readerAnnotations: [],
    collectedAt: "2026-01-01T00:00:00Z",
  }, { id: "8d731734-bdcd-4f08-b648-efd15fdf75da", name: "MSc Thesis" });
  const path = Object.keys(out.files).find((file) => file.endsWith(".ink.md"))!;
  assert.ok(!out.files[path]!.includes("weaveforge-ink"));
  assert.deepEqual(rust().readInkNoteBody(parseWorkspaceFile(path, out.files[path]!)!.body).meta, meta);
});

test("a page's background is the first-line image ref, and its attachment index is its position", () => {
  const withBg = rust().withInkPageBackground("first line", "u/p/a.png");
  assert.equal(withBg, "![page background](vault:u/p/a.png)\n\nfirst line");
  assert.equal(rust().inkPageBackground(withBg), "u/p/a.png");
  assert.equal(rust().withInkPageBackground(withBg, null), "first line");
  const body = "![x](vault:u/p/a.png)\n![page background](vault:u/p/b.png)";
  assert.equal(rust().inkAttachmentIndex(body, "u/p/b.png"), 2);
  assert.equal(rust().inkAttachmentIndex(body, null), 0);
});
