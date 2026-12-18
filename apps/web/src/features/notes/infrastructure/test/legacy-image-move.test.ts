import { before, test } from "node:test";
import assert from "node:assert/strict";
import { walkByList } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { moveLegacyImages, trashUnnamedLegacyImages } from "../legacy-image-move";
import { files, setup } from "./file-note-repo-fixture";

before(loadTestCore);

const USER = "8d731734-bdcd-4f08-b648-efd15fdf75da";
const PIC = "f9280d0d-c077-48a9-b609-99f07c32187f";
const PIC2 = "a1b2c3d4-0000-4000-8000-000000000002";
const NOTE = "thesis/notes/Untitled (2).note.md";
const DIR = "thesis/notes/Untitled (2).note.ink";
const bytes = (s: string) => new TextEncoder().encode(s);
const legacy = (page: string, pic = PIC, ext = "webp") => `${USER}/${page}/${pic}.${ext}`;
const store = (project: string, ref: string) => `${project ? `${project}/` : ""}assets/notes/${ref}`;

async function seed(fs: MemoryWorkspaceFs, entries: Record<string, string>) {
  for (const [path, text] of Object.entries(entries)) await fs.writeFile(path, bytes(text));
}

async function read(fs: MemoryWorkspaceFs, path: string) {
  return { path, text: await fs.readText(path) };
}

const trashed = async (fs: MemoryWorkspaceFs) => (await files(fs)).filter((p) => p.startsWith(".weaveforge/trash/"));

test("a note's old picture, page path with spaces and parentheses, moves into its ink folder and the link becomes relative", async () => {
  const fs = new MemoryWorkspaceFs();
  const old = store("thesis", legacy(NOTE));
  await seed(fs, { [NOTE]: `# T\n\n![fig](vault:${legacy(NOTE)})\n`, [old]: "PIC", [`${old}.sha256`]: "hash" });
  assert.equal(await moveLegacyImages(fs, [await read(fs, NOTE)]), true);
  assert.equal(await fs.readText(NOTE), "# T\n\n![fig](Untitled%20%282%29.note.ink/image-1.webp)\n");
  assert.equal(await fs.readText(`${DIR}/image-1.webp`), "PIC");
  assert.equal(await fs.stat(old), null, "the old picture is trashed");
  assert.equal(await fs.stat(`${old}.sha256`), null, "and its hash file");
  assert.equal((await trashed(fs)).length, 2);
});

test("a second run changes nothing", async () => {
  const fs = new MemoryWorkspaceFs();
  await seed(fs, { [NOTE]: `![](vault:${legacy(NOTE)})\n`, [store("thesis", legacy(NOTE))]: "PIC" });
  await moveLegacyImages(fs, [await read(fs, NOTE)]);
  const before = await files(fs);
  assert.equal(await moveLegacyImages(fs, [await read(fs, NOTE)]), false);
  assert.deepEqual(await files(fs), before);
});

test("a picture shown twice in one note is copied once; two pictures get image-1 and image-2", async () => {
  const fs = new MemoryWorkspaceFs();
  const a = legacy(NOTE);
  const b = legacy(NOTE, PIC2, "png");
  await seed(fs, { [NOTE]: `![](vault:${a})\n![](vault:${b})\n![](vault:${a})\n`, [store("thesis", a)]: "A", [store("thesis", b)]: "B" });
  await moveLegacyImages(fs, [await read(fs, NOTE)]);
  const rel = "Untitled%20%282%29.note.ink";
  assert.equal(await fs.readText(NOTE), `![](${rel}/image-1.webp)\n![](${rel}/image-2.png)\n![](${rel}/image-1.webp)\n`);
  assert.deepEqual((await files(fs)).filter((p) => p.startsWith(`${DIR}/`)), [`${DIR}/image-1.webp`, `${DIR}/image-2.png`]);
});

test("another note showing the same picture gets its own copy; the old one is trashed after both moved", async () => {
  const fs = new MemoryWorkspaceFs();
  const other = "ai-stuff/notes/rescue.note.md";
  await seed(fs, {
    [NOTE]: `![](vault:${legacy(NOTE)})\n`,
    [other]: `![](vault:${legacy(NOTE)})\n`,
    [store("thesis", legacy(NOTE))]: "PIC",
  });
  await moveLegacyImages(fs, [await read(fs, NOTE), await read(fs, other)]);
  assert.equal(await fs.readText(other), "![](rescue.note.ink/image-1.webp)\n");
  assert.equal(await fs.readText("ai-stuff/notes/rescue.note.ink/image-1.webp"), "PIC");
  assert.equal(await fs.readText(`${DIR}/image-1.webp`), "PIC");
  assert.equal(await fs.stat(store("thesis", legacy(NOTE))), null);
});

test("a picture found under the workspace root or under percent-encoded names moves too", async () => {
  const fs = new MemoryWorkspaceFs();
  const encoded = `${USER}/thesis/notes/Untitled%20(2).note.md/${PIC}.webp`;
  await seed(fs, { [NOTE]: `![](vault:${encoded})\n`, [store("", legacy(NOTE))]: "ROOT" });
  assert.equal(await moveLegacyImages(fs, [await read(fs, NOTE)]), true);
  assert.equal(await fs.readText(`${DIR}/image-1.webp`), "ROOT");
});

test("a canvas picture node is renamed to its vault: path", async () => {
  const fs = new MemoryWorkspaceFs();
  const canvas = "thesis/board.canvas";
  const text = JSON.stringify({ nodes: [{ id: "n1", type: "file", file: `vault:${legacy(canvas)}` }], edges: [] });
  await seed(fs, { [canvas]: text, [store("thesis", legacy(canvas))]: "C" });
  await moveLegacyImages(fs, [await read(fs, canvas)]);
  const node = (JSON.parse(await fs.readText(canvas)) as { nodes: { file: string }[] }).nodes[0]!;
  assert.equal(node.file, "vault:thesis/board.canvas.ink/image-1.webp");
  assert.equal(await fs.readText("thesis/board.canvas.ink/image-1.webp"), "C");
});

test("an old relative ../assets/notes link moves too", async () => {
  const fs = new MemoryWorkspaceFs();
  await seed(fs, { [NOTE]: `![](../assets/notes/${legacy(NOTE)})\n`, [store("thesis", legacy(NOTE))]: "REL" });
  await moveLegacyImages(fs, [await read(fs, NOTE)]);
  assert.equal(await fs.readText(NOTE), "![](Untitled%20%282%29.note.ink/image-1.webp)\n");
});

test("a picture that is nowhere on disk leaves its link as it is", async () => {
  const fs = new MemoryWorkspaceFs();
  const text = `![](vault:${legacy(NOTE)})\n`;
  await seed(fs, { [NOTE]: text });
  assert.equal(await moveLegacyImages(fs, [await read(fs, NOTE)]), false);
  assert.equal(await fs.readText(NOTE), text);
});

test("a note changed on disk since it was read keeps its link and the old picture stays", async () => {
  const fs = new MemoryWorkspaceFs();
  const old = store("thesis", legacy(NOTE));
  await seed(fs, { [NOTE]: `edited\n![](vault:${legacy(NOTE)})\n`, [old]: "PIC" });
  const stale = { path: NOTE, text: `![](vault:${legacy(NOTE)})\n` };
  assert.equal(await moveLegacyImages(fs, [stale]), false);
  assert.equal(await fs.readText(NOTE), `edited\n![](vault:${legacy(NOTE)})\n`);
  assert.equal(await fs.readText(old), "PIC");
});

test("one note moved, another showing the same picture failed: the old picture stays for it", async () => {
  const fs = new MemoryWorkspaceFs();
  const other = "thesis/notes/B.note.md";
  const old = store("thesis", legacy(NOTE));
  await seed(fs, { [NOTE]: `![](vault:${legacy(NOTE)})\n`, [other]: `changed ![](vault:${legacy(NOTE)})\n`, [old]: "PIC" });
  await moveLegacyImages(fs, [await read(fs, NOTE), { path: other, text: `![](vault:${legacy(NOTE)})\n` }]);
  assert.equal(await fs.readText(old), "PIC");
});

test("a stop after the copy: the next run reuses it instead of copying again", async () => {
  const fs = new MemoryWorkspaceFs();
  await seed(fs, { [NOTE]: `![](vault:${legacy(NOTE)})\n`, [store("thesis", legacy(NOTE))]: "PIC", [`${DIR}/image-1.webp`]: "PIC" });
  await moveLegacyImages(fs, [await read(fs, NOTE)]);
  assert.equal(await fs.readText(NOTE), "![](Untitled%20%282%29.note.ink/image-1.webp)\n");
  assert.deepEqual((await files(fs)).filter((p) => p.startsWith(`${DIR}/`)), [`${DIR}/image-1.webp`]);
});

test("a picture another note not read this time still names is copied but not trashed", async () => {
  const fs = new MemoryWorkspaceFs();
  const other = "ai-stuff/notes/rescue.note.md";
  const old = store("thesis", legacy(NOTE));
  await seed(fs, { [other]: `![](vault:${legacy(NOTE)})\n`, [NOTE]: `![](vault:${legacy(NOTE)})\n`, [old]: "PIC" });
  await moveLegacyImages(fs, [await read(fs, other)]);
  assert.equal(await fs.readText(other), "![](rescue.note.ink/image-1.webp)\n");
  assert.equal(await fs.readText(old), "PIC", "thesis may still show it");
});

test("opening the notes moves old pictures once, and the note reads with its picture as a vault: ref", async () => {
  const { fs, repo } = setup();
  const note = "thesis/notes/Methods.note.md";
  const ref = `${USER}/${note}/${PIC}.webp`;
  await seed(fs, { [note]: `---\nid: n-1\ntitle: Methods\n---\n![](vault:${ref})\n`, [store("thesis", ref)]: "PIC" });
  const [page] = await repo.list();
  assert.match(await fs.readText(note), /!\[\]\(Methods\.note\.ink\/image-1\.webp\)/);
  assert.match(JSON.stringify(page), /vault:thesis\/notes\/Methods\.note\.ink\/image-1\.webp/);
});

test("a note linking its own image-<n> keeps the relative link when saved, edited or not", async () => {
  const { fs, repo } = setup();
  const note = "thesis/notes/Untitled (2).note.md";
  const text = "---\nid: n-1\ntitle: Untitled (2)\n---\n![](Untitled%20%282%29.note.ink/image-1.webp)\n";
  await seed(fs, { [note]: text, [`${DIR}/image-1.webp`]: "PIC" });
  const [opened] = await repo.list();
  assert.ok(opened);
  assert.match(opened.body, /vault:thesis\/notes\/Untitled%20%282%29\.note\.ink\/image-1\.webp/);
  await repo.save(opened);
  assert.match(await fs.readText(note), /---\n!\[\]\(Untitled%20%282%29\.note\.ink\/image-1\.webp\)\n$/);
  assert.doesNotMatch(await fs.readText(note), /vault:/);
  await repo.save({ ...opened, body: `${opened.body}more\n` });
  assert.match(await fs.readText(note), /!\[\]\(Untitled%20%282%29\.note\.ink\/image-1\.webp\)\nmore\n/);
});

const PAPER_FILE = "thesis/papers/attention.paper.md";
const PAPER_ID = "74a82fc5-49db-4e4f-ab29-ec41f68e5712";
const paperStore = (project: string, file: string) => `${project ? `${project}/` : ""}assets/paper-images/${USER}/${PAPER_ID}/${file}`;

test("a paper's old picture moves into its .paper.ink folder and the summary link becomes relative", async () => {
  const fs = new MemoryWorkspaceFs();
  const old = paperStore("thesis", "attention-arch.png");
  const text = `---\nsummary: "Arch:\n\n![fig](paperimg:${USER}/${PAPER_ID}/attention-arch.png)"\n---\n`;
  await seed(fs, { [PAPER_FILE]: text, [old]: "ARCH", [`${old}.sha256`]: "h" });
  assert.equal(await moveLegacyImages(fs, [await read(fs, PAPER_FILE)]), true);
  assert.equal(await fs.readText(PAPER_FILE), `---\nsummary: "Arch:\n\n![fig](attention.paper.ink/image-1.png)"\n---\n`);
  assert.equal(await fs.readText("thesis/papers/attention.paper.ink/image-1.png"), "ARCH");
  assert.equal(await fs.stat(old), null);
  assert.equal(await fs.stat(`${old}.sha256`), null);
});

test("a paper's uploaded .full picture under the workspace root moves, and its thumbnail is trashed too", async () => {
  const fs = new MemoryWorkspaceFs();
  const full = paperStore("", `${PIC}.full.webp`);
  const thumb = paperStore("", `${PIC}.thumb.webp`);
  await seed(fs, { [PAPER_FILE]: `![](paperimg:${USER}/${PAPER_ID}/${PIC}.full.webp)\n`, [full]: "FULL", [thumb]: "T", [`${thumb}.sha256`]: "h" });
  assert.equal(await moveLegacyImages(fs, [await read(fs, PAPER_FILE)]), true);
  assert.equal(await fs.readText(PAPER_FILE), "![](attention.paper.ink/image-1.webp)\n");
  assert.equal(await fs.readText("thesis/papers/attention.paper.ink/image-1.webp"), "FULL");
  for (const gone of [full, thumb, `${thumb}.sha256`]) assert.equal(await fs.stat(gone), null, gone);
});

test("a paper body's exported ../../assets/papers/ link moves with its summary's paperimg: link to one copy", async () => {
  const fs = new MemoryWorkspaceFs();
  const old = paperStore("thesis", "attention-arch.png");
  const text = `---\nsummary: "![fig](paperimg:${USER}/${PAPER_ID}/attention-arch.png)"\n---\n![fig|80%](../../assets/papers/${USER}/${PAPER_ID}/attention-arch.png)\n`;
  await seed(fs, { [PAPER_FILE]: text, [old]: "ARCH" });
  assert.equal(await moveLegacyImages(fs, [await read(fs, PAPER_FILE)]), true);
  assert.equal(
    await fs.readText(PAPER_FILE),
    `---\nsummary: "![fig](attention.paper.ink/image-1.png)"\n---\n![fig|80%](attention.paper.ink/image-1.png)\n`,
  );
  assert.equal(await fs.stat("thesis/papers/attention.paper.ink/image-2.png"), null);
  assert.equal(await fs.stat(old), null);
});

test("a paper picture that is nowhere on disk keeps its paperimg: link", async () => {
  const fs = new MemoryWorkspaceFs();
  const text = `![](paperimg:${USER}/${PAPER_ID}/attention-arch.png)\n`;
  await seed(fs, { [PAPER_FILE]: text });
  assert.equal(await moveLegacyImages(fs, [await read(fs, PAPER_FILE)]), false);
  assert.equal(await fs.readText(PAPER_FILE), text);
});

test("an old picture is trashed without listing dot folders, where a locked one would fail the walk", async () => {
  const fs = new MemoryWorkspaceFs();
  const old = paperStore("thesis", "attention-arch.png");
  await seed(fs, { [PAPER_FILE]: `![](paperimg:${USER}/${PAPER_ID}/attention-arch.png)\n`, [old]: "ARCH", ".weaveforge/db/base/1": "x", ".git/HEAD": "x" });
  const list = fs.list.bind(fs);
  fs.list = async (dir: string) => {
    if (dir.split("/").some((part) => part.startsWith("."))) throw new Error(`${dir} is locked.`);
    return list(dir);
  };
  // As the desktop fs walks: one list per folder.
  fs.walk = (dir: string) => walkByList(fs, dir);
  assert.equal(await moveLegacyImages(fs, [await read(fs, PAPER_FILE)]), true);
  assert.equal(await fs.stat(old), null);
});

test("an old picture no note or canvas names is trashed with its hash file, and the emptied buckets go", async () => {
  const fs = new MemoryWorkspaceFs();
  const inProject = store("thesis", legacy(NOTE));
  const atRoot = store("", legacy("ai-stuff/notes/e2e-canvas-1.canvas", PIC2));
  await seed(fs, {
    [NOTE]: "# T\n",
    [inProject]: "PIC",
    [`${inProject}.sha256`]: "hash",
    [atRoot]: "PIC2",
    ".weaveforge/backup/2026-12-17/body.md": `![](vault:${legacy(NOTE)})\n`,
  });
  assert.equal(await trashUnnamedLegacyImages(fs), true);
  assert.equal(await fs.stat(inProject), null);
  assert.equal(await fs.stat(atRoot), null);
  assert.equal(await fs.stat("thesis/assets/notes"), null, "the emptied bucket is removed");
  assert.equal(await fs.stat("assets/notes"), null);
  assert.equal((await trashed(fs)).filter((p) => !p.includes("/backup/")).length, 3);
  assert.equal(await fs.readText(NOTE), "# T\n");
});

test("an old picture a note still names stays, and so does a file without an id name", async () => {
  const fs = new MemoryWorkspaceFs();
  const old = store("thesis", legacy(NOTE));
  const plain = "thesis/assets/notes/readme.txt";
  await seed(fs, { [NOTE]: `![fig](vault:${legacy(NOTE)})\n`, [old]: "PIC", [plain]: "keep" });
  assert.equal(await trashUnnamedLegacyImages(fs), false);
  assert.equal(await fs.readText(old), "PIC");
  assert.equal(await fs.readText(plain), "keep");
  assert.deepEqual(await trashed(fs), []);
});

test("a paper's unnamed old picture and its thumbnail are trashed", async () => {
  const fs = new MemoryWorkspaceFs();
  const full = paperStore("thesis", `${PIC}.full.webp`);
  await seed(fs, { [PAPER_FILE]: "# P\n", [full]: "FULL", [full.replace(".full.webp", ".thumb.webp")]: "THUMB" });
  assert.equal(await trashUnnamedLegacyImages(fs), true);
  assert.equal((await trashed(fs)).length, 2);
});

test("no old bucket: only the workspace root is listed", async () => {
  const fs = new MemoryWorkspaceFs();
  await seed(fs, { [NOTE]: "# T\n" });
  const list = fs.list.bind(fs);
  const listed: string[] = [];
  fs.list = async (dir: string) => {
    listed.push(dir);
    return list(dir);
  };
  assert.equal(await trashUnnamedLegacyImages(fs), false);
  assert.deepEqual(listed, [""]);
});
