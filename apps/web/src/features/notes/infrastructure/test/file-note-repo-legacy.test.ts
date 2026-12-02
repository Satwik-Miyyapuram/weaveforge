/** FileNoteRepository on files written before 0.9.7: legacy `.ink.md` notes and relative image links. */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { VaultPage } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore as core } from "@/lib/rust-core";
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

// 0.9.7 upgrade: a note that was ink only stays its legacy `.ink.md` file (type ink_page); the app must list it.
const INK = "thesis/notes/distill.ink.md";
const inkFile = (id: string, title: string) =>
  `---\nweaveforge-id: ${id}\nweaveforge-type: ink_page\ntitle: ${title}\nink-pages: 2\n---\n<!-- page 2 -->\n`;

test("a legacy ink-only .ink.md note is listed, opened and saved in place as ink_page", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(INK, inkFile("n-ink", "Distill"));
  assert.deepEqual((await repo.list()).map((p) => p.title), ["Distill"]);
  const body = (await repo.getById("n-ink"))?.body ?? "";
  // Opened as an ink note: the header is built from the frontmatter, so the editor opens it in Ink mode.
  assert.equal(core().isInkNoteBody(body), true);
  assert.equal(core().readInkNoteBody(body).meta.pages, 2);
  assert.equal(core().readInkNoteBody(body).text, "<!-- page 2 -->\n");
  assert.equal(await repo.pathOf("n-ink"), INK);
  await repo.update("n-ink", { title: "Distillation" });
  assert.deepEqual(await files(fs), [INK], "no .note.md written beside it");
  const text = await fs.readText(INK);
  assert.match(text, /weaveforge-type: ink_page/);
  assert.match(text, /ink-pages: 2/);
  assert.match(text, /title: Distillation/);
  assert.doesNotMatch(text, /weaveforge-ink/, "the ink meta stays in the frontmatter, never the .ink.md body");
});

test("an .ink.md saved unchanged writes nothing, and a text edit keeps the ink meta in its frontmatter", async () => {
  const { fs, repo } = setup();
  // As the upgrade writes it: every field this repo owns is present.
  const original = inkFile("n-ink", "Distill").replace(
    "ink-pages: 2\n",
    'ink-pages: 2\norder: 0\ncreated-at: "2026-11-01T00:00:00Z"\nupdated-at: "2026-11-02T00:00:00Z"\n',
  );
  await fs.writeFile(INK, original);
  const opened = (await repo.getById("n-ink"))!;
  await repo.save(opened);
  assert.equal(await fs.readText(INK), original, "byte-identical when unchanged");
  const meta = core().readInkNoteBody(opened.body).meta;
  await repo.save({ ...opened, body: core().writeInkNoteBody(meta, "<!-- page 2 -->\nnew words\n") });
  const text = await fs.readText(INK);
  assert.match(text, /ink-pages: 2/);
  assert.match(text, /new words/);
  assert.doesNotMatch(text, /weaveforge-ink/);
  assert.equal(core().readInkNoteBody((await repo.getById("n-ink"))!.body).text, "<!-- page 2 -->\nnew words\n");
});

test("an .ink.md and a .note.md with one id list once, as the .note.md", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(INK, inkFile("n-1", "Ink side"));
  await fs.writeFile("thesis/notes/methods.note.md", "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Methods\n---\nbody\n");
  const all = await repo.list();
  assert.deepEqual(all.map((p) => p.title), ["Methods"]);
  assert.equal(await repo.pathOf("n-1"), "thesis/notes/methods.note.md");
});

test("deleting a note trashes its hidden .ink.md twin too, so the note does not come back as ink", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(INK, inkFile("n-1", "Ink side"));
  await fs.writeFile("thesis/notes/methods.note.md", "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Methods\n---\nbody\n");
  await repo.delete("n-1");
  assert.equal(await repo.getById("n-1"), null);
  assert.deepEqual((await files(fs)).filter((p) => p.startsWith("thesis/notes/")), []);
});

test("other files are still ignored: a .note.md of another type and an .ink.md of no ink type", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/a.note.md", "---\nweaveforge-id: a\nweaveforge-type: ink_page\ntitle: A\n---\n");
  await fs.writeFile("thesis/notes/b.ink.md", "---\nweaveforge-id: b\nweaveforge-type: paper\ntitle: B\n---\n");
  assert.deepEqual(await repo.list(), []);
});

// Files exported before 0.9.7 link images relative to the file (`../../assets/notes/…`); the app reads `vault:`.
const REL = "thesis/notes/figures.note.md";
// As the upgrade writes it: every field this repo owns is present.
const OWNED = 'order: 0\ncreated-at: "2026-11-01T00:00:00Z"\nupdated-at: "2026-11-02T00:00:00Z"\n';
const relFile = (body: string) =>
  `---\nweaveforge-id: n-rel\nweaveforge-type: vault_page\ntitle: Figures\n${OWNED}---\n${body}`;
const IMG = "![a](../../assets/notes/u/p/f.webp)\n";

test("a note's relative image links open as vault: refs", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(REL, relFile(IMG));
  assert.equal((await repo.getById("n-rel"))!.body, "![a](vault:u/p/f.webp)\n");
});

test("a note with relative image links saved unchanged writes nothing, and an edit keeps the relative links", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(REL, relFile(IMG));
  const opened = (await repo.getById("n-rel"))!;
  const before = await fs.readText(REL);
  await repo.save(opened);
  assert.equal(await fs.readText(REL), before, "byte-identical when unchanged");
  await repo.save({ ...opened, body: `${opened.body}more words\n` });
  const text = await fs.readText(REL);
  assert.match(text, /\]\(\.\.\/\.\.\/assets\/notes\/u\/p\/f\.webp\)/);
  assert.doesNotMatch(text, /vault:/);
  assert.match(text, /more words/);
});

test("a legacy .ink.md figure with a relative link opens as a vault: figure", async () => {
  const { fs, repo } = setup();
  const fig = "![figure x=1 y=2 w=3 h=4](../../assets/notes/u/p/f.webp)\n";
  const original = inkFile("n-ink", "Distill").replace("ink-pages: 2\n", `ink-pages: 2\n${OWNED}`);
  await fs.writeFile(INK, original.replace("<!-- page 2 -->\n", `<!-- page 2 -->\n${fig}`));
  const body = (await repo.getById("n-ink"))!.body;
  assert.match(core().readInkNoteBody(body).text, /\(vault:u\/p\/f\.webp\)/);
  const before = await fs.readText(INK);
  await repo.save((await repo.getById("n-ink"))!);
  assert.equal(await fs.readText(INK), before, "byte-identical when unchanged");
});

test("a note without relative links keeps vault: refs on save", async () => {
  const { fs, repo } = setup();
  await repo.save(page({ body: "![a](vault:u/p/f.webp)\n" }));
  const [path] = await files(fs);
  assert.match(await fs.readText(path!), /\(vault:u\/p\/f\.webp\)/);
});
