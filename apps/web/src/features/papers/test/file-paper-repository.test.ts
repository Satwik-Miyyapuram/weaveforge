import { before, test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import type { Paper } from "@weaveforge/core";
import { ConflictError } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { typedCore } from "@/lib/rust-core";
import { FilePaperRepository } from "../infrastructure/file-paper-repository";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";

function paper(overrides: Partial<Paper> = {}): Paper {
  return {
    id: "p-1",
    title: "Attention Is All You Need",
    authors: ["Vaswani"],
    status: "to_read",
    tags: [],
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function setup() {
  const fs = new MemoryWorkspaceFs();
  return { fs, repo: new FilePaperRepository(fs, ROOT, { writeIds: true }) };
}

async function onlyFile(fs: MemoryWorkspaceFs): Promise<string> {
  const paths: string[] = [];
  for await (const entry of fs.walk(`${ROOT}/papers`)) paths.push(entry.path);
  assert.equal(paths.length, 1, `one file, got ${paths.join(", ")}`);
  return paths[0]!;
}

test("save writes one .paper.md under papers/ and reads it back", async () => {
  const { fs, repo } = setup();
  const p = paper({ doi: "10.1/x", year: 2017, summary: "short" });
  await repo.save(p);
  const path = await onlyFile(fs);
  assert.match(path, /^thesis\/papers\/[^/]+\.paper\.md$/);
  assert.match(await fs.readText(path), /weaveforge-id: "p-1"/);
  assert.deepEqual(await repo.getById("p-1"), p);
  assert.deepEqual(await repo.findByDoi("https://doi.org/10.1/X"), p);
  assert.deepEqual(await repo.findIdentityByDoi("10.1/x"), { id: "p-1", title: p.title, status: "to_read" });
});

test("save keeps the body and keys the app does not own", async () => {
  const { fs, repo } = setup();
  await repo.save(paper());
  const path = await onlyFile(fs);
  const text = await fs.readText(path);
  const edited = text.replace("---\n", "---\nmy-key: kept\n") + "\nMy notes.\n";
  await fs.writeFile(path, edited);
  await repo.save(paper({ title: "Renamed", status: "read" }));
  const after = await fs.readText(path);
  assert.match(after, /my-key: kept/);
  assert.match(after, /My notes\./);
  assert.equal((await repo.getById("p-1"))?.title, "Renamed");
  assert.equal(await onlyFile(fs), path, "renaming the title keeps the file");
});

test("list filters and sorts newest first; skips files that are not papers", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "a", title: "Old", createdAt: "2026-01-01" }));
  await repo.save(paper({ id: "b", title: "New", status: "read", createdAt: "2026-02-01" }));
  await fs.writeFile(`${ROOT}/papers/broken.paper.md`, "no frontmatter");
  assert.deepEqual((await repo.list()).map((p) => p.id), ["b", "a"]);
  assert.deepEqual((await repo.list({ status: "read" })).map((p) => p.id), ["b"]);
  assert.deepEqual((await repo.list({ titleContains: "ol" })).map((p) => p.id), ["a"]);
});

test("setTags, replaceSummary and delete", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ summary: "one" }));
  await repo.setTags("p-1", ["ml", "nlp"], "2026-03-01");
  assert.deepEqual((await repo.getById("p-1"))?.tags, ["ml", "nlp"]);
  assert.equal(await repo.replaceSummary("p-1", "stale", "two", "2026-03-02"), false);
  assert.equal(await repo.replaceSummary("p-1", "one", "two", "2026-03-02"), true);
  assert.equal((await repo.getById("p-1"))?.summary, "two");
  await repo.setTags("missing", ["x"], "2026-03-03");
  await repo.delete("p-1");
  assert.equal(await repo.getById("p-1"), null);
  for await (const entry of fs.walk(`${ROOT}/papers`)) assert.fail(`left ${entry.path}`);
});

async function trashed(fs: MemoryWorkspaceFs): Promise<string[]> {
  const paths: string[] = [];
  if (!(await fs.stat(".weaveforge/trash"))) return paths;
  for await (const entry of fs.walk(".weaveforge/trash")) paths.push(entry.path);
  return paths.sort();
}

test("delete moves the file to the workspace trash; it never unlinks", async () => {
  const { fs, repo } = setup();
  await repo.save(paper());
  const path = await onlyFile(fs);
  const text = await fs.readText(path);
  const removed: string[] = [];
  const remove = fs.remove.bind(fs);
  fs.remove = async (target, options) => {
    removed.push(target);
    await remove(target, options);
  };
  await repo.delete("p-1");
  assert.deepEqual(removed, []);
  assert.equal(await fs.stat(path), null);
  const moved = await trashed(fs);
  assert.equal(moved.length, 1, moved.join(", "));
  assert.match(moved[0]!, /^\.weaveforge\/trash\/\d{4}-\d{2}-\d{2}\//);
  assert.ok(moved[0]!.endsWith(`/${path}`), moved[0]);
  assert.equal(await fs.readText(moved[0]!), text);
});

test("deleting the same path twice keeps both copies in the trash", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ summary: "first" }));
  await repo.delete("p-1");
  await repo.save(paper({ summary: "second" }));
  await repo.delete("p-1");
  const copies = await trashed(fs);
  assert.equal(copies.length, 2, copies.join(", "));
  assert.ok(copies.some((c) => / 2(\.paper)?\.md$/.test(c)), copies.join(", "));
  const texts = await Promise.all(copies.map((c) => fs.readText(c)));
  assert.ok(texts.some((t) => /summary: "?first"?$/m.test(t)), texts.join("\n"));
  assert.ok(texts.some((t) => /summary: "?second"?$/m.test(t)), texts.join("\n"));
});

test("two files with one id: the first by path keeps it, the copy is its own paper and writes never touch it", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ summary: "one" }));
  const first = await onlyFile(fs);
  const second = `${ROOT}/papers/zz-copy.paper.md`;
  const text = await fs.readText(first);
  await fs.writeFile(second, text);
  assert.deepEqual((await repo.list()).map((p) => p.id).sort(), ["p-1", second].sort());

  await repo.save(paper({ title: "New" }));
  await repo.setTags("p-1", ["x"], "2026-03-01");
  assert.match(await fs.readText(first), /title: "?New"?/);
  assert.equal(await fs.readText(second), text, "the copy is left as it was");
  assert.equal((await repo.getById(second))?.id, second);
  assert.deepEqual(await trashed(fs), []);
});

test("without a conditional write the repository refuses to write", async () => {
  const { fs, repo } = setup();
  Object.defineProperty(fs, "writeTextIf", { value: undefined });
  await assert.rejects(repo.save(paper()), /conditional write/i);
  assert.equal(await fs.stat(`${ROOT}/papers`), null);
});

test("a file from a newer app is never overwritten", async () => {
  const { fs, repo } = setup();
  const path = `${ROOT}/papers/future--p1.paper.md`;
  const text = "---\nweaveforge-id: p-1\nweaveforge-type: paper\nwf: 99\ntitle: Future\n---\nbody\n";
  await fs.writeFile(path, text);
  await assert.rejects(repo.save(paper()));
  assert.equal(await fs.readText(path), text);
});

// ---- Identity by path, names, failures, CRLF (review rows L1L2 P1/P2) ----

test("a new file is named after the title only; a second paper of that title gets ' 2'", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1" }));
  await repo.save(paper({ id: "p-2" }));
  const paths: string[] = [];
  for await (const entry of fs.walk(`${ROOT}/papers`)) paths.push(entry.path);
  paths.sort();
  assert.equal(paths.length, 2, paths.join(", "));
  for (const path of paths) assert.ok(!path.includes("--"), `no id in ${path}`);
  assert.deepEqual(paths, [
    `${ROOT}/papers/Attention Is All You Need 2.paper.md`,
    `${ROOT}/papers/Attention Is All You Need.paper.md`,
  ]);
  assert.equal((await repo.getById("p-1"))?.id, "p-1");
  assert.equal((await repo.getById("p-2"))?.id, "p-2");
});

test("a file with no weaveforge-id is the paper at its path; a write adds no id", async () => {
  const { fs, repo } = setup();
  const path = `${ROOT}/papers/Hand made.paper.md`;
  await fs.writeFile(path, '---\nweaveforge-type: "paper"\ntitle: "Hand made"\nstatus: "to_read"\n---\nnotes\n');
  const [listed] = await repo.list();
  assert.equal(listed?.id, path);
  assert.equal((await repo.getById(path))?.title, "Hand made");
  await repo.setTags(path, ["x"], "2026-03-01");
  const after = await fs.readText(path);
  assert.doesNotMatch(after, /weaveforge-id/);
  assert.match(after, /notes/);
  assert.deepEqual((await repo.getById(path))?.tags, ["x"]);
});

test("writeIds: false writes no id; the paper is then known by its path", async () => {
  const fs = new MemoryWorkspaceFs();
  const repo = new FilePaperRepository(fs, ROOT, { writeIds: false });
  await repo.save(paper());
  const path = await onlyFile(fs);
  assert.doesNotMatch(await fs.readText(path), /weaveforge-id/);
  assert.equal((await repo.list())[0]?.id, path);
  assert.equal(await repo.pathOf(path), path);
});

test("failures() names each file that is not a paper; list still skips it", async () => {
  const { fs, repo } = setup();
  await repo.save(paper());
  await fs.writeFile(`${ROOT}/papers/broken.paper.md`, "no frontmatter");
  const failures = await repo.failures();
  assert.deepEqual(failures.map((f) => f.path), [`${ROOT}/papers/broken.paper.md`]);
  assert.ok(failures[0]!.error.length > 0);
  assert.equal((await repo.list()).length, 1);
});

test("one unreadable file in a folder of 3: list keeps the other 2, failures() reports it", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1", title: "One" }));
  await repo.save(paper({ id: "p-2", title: "Two" }));
  await repo.save(paper({ id: "p-3", title: "Three" }));
  const bad = (await repo.list()).find((p) => p.id === "p-2")!;
  const badPath = await repo.pathOf(bad.id);
  const readText = fs.readText.bind(fs);
  fs.readText = async (path: string) => {
    if (path === badPath) throw new Error("EACCES: permission denied");
    return readText(path);
  };
  assert.deepEqual((await repo.list()).map((p) => p.id).sort(), ["p-1", "p-3"]);
  const failures = await repo.failures();
  assert.deepEqual(failures.map((f) => f.path), [badPath]);
  assert.match(failures[0]!.error, /EACCES/);
});

test("0.9.8: list reads the paper files together, not one after another (workspace load)", async () => {
  const { fs, repo } = setup();
  for (const [id, title] of [["p-1", "One"], ["p-2", "Two"], ["p-3", "Three"]]) await repo.save(paper({ id, title }));
  const readText = fs.readText.bind(fs);
  let open = 0;
  let most = 0;
  fs.readText = async (path: string) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setImmediate(resolve));
    open -= 1;
    return readText(path);
  };
  assert.deepEqual((await repo.list()).map((p) => p.id).sort(), ["p-1", "p-2", "p-3"]);
  assert.equal(most, 3);
});

test("a CRLF file stays CRLF after setTags", async () => {
  const { fs, repo } = setup();
  await repo.save(paper());
  const path = await onlyFile(fs);
  await fs.writeFile(path, (await fs.readText(path)).replace(/\n/g, "\r\n") + "Body\r\n");
  await repo.setTags("p-1", ["ml"], "2026-03-01");
  const after = await fs.readText(path);
  assert.doesNotMatch(after.replace(/\r\n/g, ""), /\n/, "every line ends in CRLF");
  assert.match(after, /Body\r\n$/);
});

test("a file without createdAt never gets an empty createdAt written", async () => {
  const { fs, repo } = setup();
  const path = `${ROOT}/papers/Bare.paper.md`;
  await fs.writeFile(path, '---\nweaveforge-id: "p-9"\nweaveforge-type: "paper"\ntitle: "Bare"\nstatus: "to_read"\n---\n');
  await repo.setTags("p-9", ["x"], "2026-03-01");
  assert.doesNotMatch(await fs.readText(path), /createdAt|created-at|created: ""/i);
});

test("delete trashes the paper, its annotations and comments sidecars and its PDF together", async () => {
  const { fs, repo } = setup();
  const pdf = `${ROOT}/papers/pdf/attention.pdf`;
  await fs.writeFile(pdf, "%PDF");
  await repo.save(paper({ pdfPath: pdf }));
  // papers/ also holds the PDF, so pick out the one paper file.
  const papers: string[] = [];
  for await (const entry of fs.walk(`${ROOT}/papers`)) if (entry.path.endsWith(".paper.md")) papers.push(entry.path);
  assert.equal(papers.length, 1, papers.join(", "));
  const path = papers[0]!;
  const stem = path.slice(0, -".paper.md".length);
  await fs.writeFile(`${stem}.annotations.json`, "[]\n");
  await fs.writeFile(`${stem}.comments.json`, "[]\n");
  await repo.delete("p-1");
  for (const gone of [path, `${stem}.annotations.json`, `${stem}.comments.json`, pdf]) {
    assert.equal(await fs.stat(gone), null, `${gone} moved`);
  }
  const moved = await trashed(fs);
  assert.equal(moved.length, 4, moved.join(", "));
  const day = moved[0]!.split("/").slice(0, 3).join("/");
  for (const entry of moved) assert.ok(entry.startsWith(`${day}/`), "one day folder");
});

test("delete keeps a PDF another paper still uses, and never touches one outside the workspace", async () => {
  const { fs, repo } = setup();
  const pdf = `${ROOT}/papers/pdf/shared.pdf`;
  await fs.writeFile(pdf, "%PDF");
  await repo.save(paper({ id: "p-1", title: "One", pdfPath: pdf }));
  await repo.save(paper({ id: "p-2", title: "Two", pdfPath: pdf }));
  await repo.save(paper({ id: "p-3", title: "Three", pdfPath: "../outside.pdf" }));
  await repo.delete("p-1");
  await repo.delete("p-3");
  assert.equal(await fs.readText(pdf), "%PDF");
});

test("delete never overwrites a trash file that appears after it looked (time-of-check gap)", async () => {
  const fs = new MemoryWorkspaceFs();
  const repo = new FilePaperRepository(fs, ROOT, { writeIds: true });
  await repo.save(paper());
  const path = await onlyFile(fs);
  const first = typedCore().trashPathFor(path, Date.now(), 1);
  await fs.writeFile(first, "someone else's file");
  const stat = fs.stat.bind(fs);
  fs.stat = async (target) => (target.startsWith(".weaveforge/trash") ? null : stat(target));
  await repo.delete("p-1");
  assert.equal(await fs.readText(first), "someone else's file");
  fs.stat = stat;
  const moved = await trashed(fs);
  assert.equal(moved.length, 2, moved.join(", "));
  assert.ok(moved.some((entry) => entry.endsWith(" 2.paper.md")), moved.join(", "));
});

/** A file system whose next conditional write first lets "another app" edit the file. */
class RacingFs extends MemoryWorkspaceFs {
  race: (() => Promise<void>) | null = null;

  override async writeTextIf(path: string, text: string, expected: string | null): Promise<boolean> {
    const race = this.race;
    this.race = null;
    if (race) await race();
    return super.writeTextIf(path, text, expected);
  }
}

test("setTags racing an outside edit keeps that edit", async () => {
  const fs = new RacingFs();
  const repo = new FilePaperRepository(fs, ROOT, { writeIds: true });
  await repo.save(paper());
  const path = await onlyFile(fs);
  fs.race = async () => fs.writeFile(path, (await fs.readText(path)) + "Outside edit.\n");
  await repo.setTags("p-1", ["ml"], "2026-03-01");
  const after = await fs.readText(path);
  assert.match(after, /Outside edit\./);
  assert.deepEqual((await repo.getById("p-1"))?.tags, ["ml"]);
});

test("save racing a trash of the paper file throws ConflictError and does not bring the paper back", async () => {
  const fs = new RacingFs();
  const repo = new FilePaperRepository(fs, ROOT, { writeIds: true });
  await repo.save(paper());
  const path = await onlyFile(fs);
  fs.race = async () => {
    await repo.delete("p-1");
  };
  await assert.rejects(repo.save(paper({ title: "Edited" })), ConflictError);
  assert.equal(await fs.stat(path), null);
  assert.equal(await repo.getById("p-1"), null);
});

test("setTags racing a trash of the paper file throws ConflictError and writes nothing", async () => {
  const fs = new RacingFs();
  const repo = new FilePaperRepository(fs, ROOT, { writeIds: true });
  await repo.save(paper());
  fs.race = async () => {
    await repo.delete("p-1");
  };
  await assert.rejects(repo.setTags("p-1", ["ml"], "2026-03-01"), ConflictError);
  assert.equal(await repo.getById("p-1"), null);
});

// ---- Laws (fast-check) ----

const text = fc.string({ maxLength: 20 });
const paperArb = fc.record({
  title: text,
  authors: fc.array(text, { maxLength: 3 }),
  status: fc.constantFrom("to_read", "reading", "read"),
  tags: fc.uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 3 }),
  year: fc.option(fc.integer({ min: 1900, max: 2100 }), { nil: undefined }),
  summary: fc.option(text.filter((s) => s.length > 0), { nil: undefined }),
});

test("law: getById(save(p)) == p", async () => {
  await fc.assert(
    fc.asyncProperty(paperArb, async (fields) => {
      const { repo } = setup();
      const p = paper(stripUndefined(fields) as Partial<Paper>);
      await repo.save(p);
      assert.deepEqual(await repo.getById(p.id), p);
    }),
    { numRuns: 60 },
  );
});

test("law: save never drops the body or unknown keys of the file it rewrites", async () => {
  await fc.assert(
    fc.asyncProperty(paperArb, text, async (fields, body) => {
      const { fs, repo } = setup();
      await repo.save(paper());
      const path = await onlyFile(fs);
      const original = await fs.readText(path);
      await fs.writeFile(path, original.replace("---\n", "---\nmy-key: kept\n") + body);
      await repo.save(paper(stripUndefined(fields) as Partial<Paper>));
      const after = await fs.readText(path);
      assert.ok(after.includes("my-key: kept"));
      assert.ok(after.endsWith(body), "body kept");
    }),
    { numRuns: 60 },
  );
});

test("law: delete moves exactly that paper's file to the trash and changes no other file", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 5 }), fc.nat(), async (count, pick) => {
      const { fs, repo } = setup();
      for (let i = 0; i < count; i += 1) await repo.save(paper({ id: `p-${i}`, title: `T${i}` }));
      const before = new Map<string, string>();
      for await (const entry of fs.walk(`${ROOT}/papers`)) before.set(entry.path, await fs.readText(entry.path));
      const id = `p-${pick % count}`;
      // Found by the id the file carries, not by its name: the name's id suffix drops the dash.
      const [gone] = [...before].filter(([, body]) => body.includes(`weaveforge-id: "${id}"`)).map(([path]) => path);
      assert.ok(gone, `a file carries ${id}`);
      await repo.delete(id);
      for (const [path, text] of before) {
        if (path === gone) assert.equal(await fs.stat(path), null);
        else assert.equal(await fs.readText(path), text);
      }
      const moved = await trashed(fs);
      assert.equal(moved.length, 1);
      assert.equal(await fs.readText(moved[0]!), before.get(gone!));
    }),
    { numRuns: 40 },
  );
});

function stripUndefined(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
}

test("setPinned writes pinned into the file; listPinnedIds reads it back; clearing removes it", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1", title: "One" }));
  await repo.save(paper({ id: "p-2", title: "Two" }));
  const before = await repo.getById("p-1");
  assert.deepEqual(await repo.listPinnedIds(), []);
  assert.equal(await repo.setPinned("p-1", true), true);
  assert.deepEqual(await repo.listPinnedIds(), ["p-1"]);
  assert.match(await fs.readText((await repo.pathOf("p-1"))!), /pinned: true/);
  assert.deepEqual(await repo.getById("p-1"), before);
  assert.equal(await repo.setPinned("p-1", false), true);
  assert.deepEqual(await repo.listPinnedIds(), []);
});

test("setPinned keeps the body and the keys the app does not own", async () => {
  const { fs, repo } = setup();
  await repo.save(paper());
  const path = (await repo.pathOf("p-1"))!;
  await fs.writeFile(path, (await fs.readText(path)).replace("---\n", "---\nmy-key: kept\n") + "\nMy notes.\n");
  await repo.setPinned("p-1", true);
  const text = await fs.readText(path);
  assert.match(text, /my-key: kept/);
  assert.match(text, /My notes\./);
  assert.match(text, /pinned: true/);
});

test("setPinned on an unknown id returns false and writes nothing", async () => {
  const { fs, repo } = setup();
  await repo.save(paper());
  const path = (await repo.pathOf("p-1"))!;
  const before = await fs.readText(path);
  assert.equal(await repo.setPinned("missing", true), false);
  assert.equal(await fs.readText(path), before);
  assert.deepEqual(await repo.listPinnedIds(), []);
});

test("one unreadable file: listPinnedIds keeps the readable pinned paper and skips the bad one", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1", title: "One" }));
  await repo.save(paper({ id: "p-2", title: "Two" }));
  await repo.setPinned("p-1", true);
  await repo.setPinned("p-2", true);
  const badPath = (await repo.pathOf("p-2"))!;
  const readText = fs.readText.bind(fs);
  fs.readText = async (path: string) => {
    if (path === badPath) throw new Error("EACCES: permission denied");
    return readText(path);
  };
  assert.deepEqual(await repo.listPinnedIds(), ["p-1"]);
  assert.deepEqual((await repo.failures()).map((f) => f.path), [badPath]);
});

test("setPinned on an unreadable paper file returns false and leaves the file untouched", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1", title: "One" }));
  await repo.save(paper({ id: "p-2", title: "Two" }));
  const badPath = (await repo.pathOf("p-2"))!;
  const original = await fs.readText(badPath);
  const readText = fs.readText.bind(fs);
  const writeFile = fs.writeFile.bind(fs);
  let written = 0;
  fs.readText = async (path: string) => {
    if (path === badPath) throw new Error("EACCES: permission denied");
    return readText(path);
  };
  fs.writeFile = async (path: string, text: string) => {
    if (path === badPath) written += 1;
    return writeFile(path, text);
  };
  assert.equal(await repo.setPinned("p-2", true), false);
  assert.equal(written, 0);
  assert.equal(await readText(badPath), original);
  assert.doesNotMatch(original, /pinned: true/);
});

test("files() lists each paper's id with its file, in one scan", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1", title: "One" }));
  await repo.save(paper({ id: "p-2", title: "Two" }));
  const expected = [
    { paperId: "p-1", path: (await repo.pathOf("p-1"))! },
    { paperId: "p-2", path: (await repo.pathOf("p-2"))! },
  ];
  let reads = 0;
  const readText = fs.readText.bind(fs);
  fs.readText = async (path: string) => {
    reads += 1;
    return readText(path);
  };
  const files = (await repo.files()).sort((a, b) => a.paperId.localeCompare(b.paperId));
  assert.deepEqual(files, expected);
  assert.equal(reads, 2);
});
test("0.9.8: a later scan parses only the files whose text changed, and still sees an outside edit", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1", title: "One" }));
  await repo.save(paper({ id: "p-2", title: "Two" }));
  const byId = async () => new Map((await repo.list()).map((p) => [p.id, p]));
  const first = await byId();
  const again = await byId();
  // The parsed row is kept per file text: an unchanged file hands back the same parse.
  assert.equal(again.get("p-1")!.authors, first.get("p-1")!.authors, "p-1 not parsed again");
  assert.equal(again.get("p-2")!.authors, first.get("p-2")!.authors, "p-2 not parsed again");
  assert.notEqual(again.get("p-1"), first.get("p-1"), "each call still gets its own Paper object");
  const path = (await repo.files()).find((f) => f.paperId === "p-2")!.path;
  await fs.writeFile(path, (await fs.readText(path)).replace("Two", "Two edited"));
  const edited = await byId();
  assert.equal(edited.get("p-2")!.title, "Two edited", "an outside edit is picked up");
  assert.notEqual(edited.get("p-2")!.authors, first.get("p-2")!.authors, "the edited file is parsed again");
  assert.equal(edited.get("p-1")!.authors, first.get("p-1")!.authors);
  assert.deepEqual(await repo.listPinnedIds(), []);
});

test("save: a new paper is written with no weaveforge-id and save() returns its path (0.9.8)", async () => {
  const fs = new MemoryWorkspaceFs();
  const repo = new FilePaperRepository(fs, ROOT);
  const stored = await repo.save(paper({ id: "generated-id" }));
  const path = await onlyFile(fs);
  assert.equal(stored, path);
  assert.doesNotMatch(await fs.readText(path), /weaveforge-id/);
  assert.equal((await repo.list())[0]?.id, path);
});

test("save: an existing stamped paper keeps its id and save() returns it (0.9.8)", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ id: "p-1" }));
  assert.equal(await repo.save(paper({ id: "p-1", title: "Renamed" })), "p-1");
});

test("save with seen refuses when the summary on disk changed since; the outside edit is kept", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ summary: "  opened\n\nwith a blank line\n\n" }));
  const opened = (await repo.getById("p-1"))!;
  const path = await onlyFile(fs);
  await repo.save(paper({ summary: "outside edit", status: "read" }));
  const outside = await fs.readText(path);
  await assert.rejects(repo.save(paper({ summary: "mine" }), opened), ConflictError);
  assert.equal(await fs.readText(path), outside, "the outside edit is kept");
});

test("a refused save keeps the user's summary in one conflict copy beside the paper, not listed as a paper", async () => {
  const { fs, repo } = setup();
  await repo.save(paper({ summary: "opened" }));
  const opened = (await repo.getById("p-1"))!;
  const path = await onlyFile(fs);
  await repo.save(paper({ summary: "outside edit" }));
  await assert.rejects(repo.save(paper({ summary: "mine" }), opened), ConflictError);
  await assert.rejects(repo.save(paper({ summary: "mine, more" }), opened), ConflictError);
  const copies: string[] = [];
  for await (const entry of fs.walk(`${ROOT}/papers`)) if (entry.path !== path) copies.push(entry.path);
  assert.equal(copies.length, 1, `one copy per base, got ${copies.join(", ")}`);
  const copy = await fs.readText(copies[0]!);
  assert.match(copy, /mine, more/, "the copy holds the user's latest summary");
  assert.doesNotMatch(copy, /^weaveforge-id:/m, "the copy does not claim the paper's id");
  assert.equal((await repo.list()).length, 1, "the copy is not read as a second paper");
  assert.equal((await repo.getById("p-1"))?.summary, "outside edit");
});

test("save with seen goes through when the summary on disk is what it was based on, indent and blank lines too", async () => {
  const { repo } = setup();
  await repo.save(paper({ summary: "  opened\n\nwith a blank line\n\n" }));
  const opened = (await repo.getById("p-1"))!;
  await repo.save(paper({ summary: "mine" }), opened);
  const first = (await repo.getById("p-1"))!;
  assert.equal(first.summary, "mine");
  await repo.save(paper({ summary: "mine, again" }), first);
  assert.equal((await repo.getById("p-1"))?.summary, "mine, again");
  // No summary on disk and a base of none: not a conflict.
  await repo.save(paper({ summary: undefined }), (await repo.getById("p-1"))!);
  await repo.save(paper({ summary: "new" }), paper({ summary: undefined }));
  assert.equal((await repo.getById("p-1"))?.summary, "new");
});

test("save with seen never brings back a paper whose file is gone", async () => {
  const { fs, repo } = setup();
  await assert.rejects(repo.save(paper({ summary: "mine" }), paper()), ConflictError);
  for await (const entry of fs.walk(`${ROOT}/papers`)) assert.fail(`wrote ${entry.path}`);
});

test("opening the papers renames a paper's old ULID stroke pages to page-<n> and rewrites its header", async () => {
  const { fs, repo } = setup();
  const ulid = "01M515E812RHRT9VFH0B4FCK83";
  const path = `${ROOT}/papers/causalforge.paper.md`;
  const header = `<!-- weaveforge-ink ink-pages=1 ink-paper=blank ink-page-order=${ulid} -->`;
  await fs.writeFile(path, `---\nweaveforge-type: paper\ntitle: causalforge\nstatus: reading\n---\n${header}\n# causalforge\n`);
  await fs.writeFile(`${ROOT}/papers/causalforge.paper.ink/${ulid}.inkb`, "ink");
  const [read] = await repo.list();
  assert.ok(read);
  assert.doesNotMatch(await fs.readText(path), new RegExp(ulid));
  assert.match(await fs.readText(path), /ink-page-order=page-1 -->/);
  assert.equal(await fs.readText(`${ROOT}/papers/causalforge.paper.ink/page-1.inkb`), "ink");
  assert.equal(await fs.stat(`${ROOT}/papers/causalforge.paper.ink/${ulid}.inkb`), null);
});

const USER = "00000000-0000-4000-8000-000000000001";
const PID = "74a82fc5-49db-4e4f-ab29-ec41f68e5712";

test("opening the papers moves old paperimg: pictures into the paper's ink folder; the summary reads them by workspace path", async () => {
  const { fs, repo } = setup();
  const path = `${ROOT}/papers/attention.paper.md`;
  const old = `${ROOT}/assets/paper-images/${USER}/${PID}/attention-arch.png`;
  await fs.writeFile(path, `---\nweaveforge-type: paper\ntitle: attention\nstatus: reading\nsummary: "![arch](paperimg:${USER}/${PID}/attention-arch.png)"\n---\n`);
  await fs.writeFile(old, "ARCH");
  const [read] = await repo.list();
  assert.equal(read?.summary, "![arch](paperimg:thesis/papers/attention.paper.ink/image-1.png)");
  assert.match(await fs.readText(path), /summary: "!\[arch\]\(attention\.paper\.ink\/image-1\.png\)"/);
  assert.equal(await fs.readText(`${ROOT}/papers/attention.paper.ink/image-1.png`), "ARCH");
  assert.equal(await fs.stat(old), null);
});

test("opening the papers moves a picture only the body links, by its exported ../../assets/papers/ path", async () => {
  const { fs, repo } = setup();
  const path = `${ROOT}/papers/attention.paper.md`;
  const old = `${ROOT}/assets/paper-images/${USER}/${PID}/attention-arch.png`;
  await fs.writeFile(path, `---\nweaveforge-type: paper\ntitle: attention\nstatus: reading\n---\n![arch](../../assets/papers/${USER}/${PID}/attention-arch.png)\n`);
  await fs.writeFile(old, "ARCH");
  await repo.list();
  assert.match(await fs.readText(path), /---\n!\[arch\]\(attention\.paper\.ink\/image-1\.png\)\n$/);
  assert.equal(await fs.readText(`${ROOT}/papers/attention.paper.ink/image-1.png`), "ARCH");
  assert.equal(await fs.stat(old), null);
});

test("a saved summary keeps its pictures linked relative to the paper on disk", async () => {
  const { fs, repo } = setup();
  const id = await repo.save(paper({ title: "Attention" }));
  const summary = "Fig:\n\n![](paperimg:thesis/papers/Attention.paper.ink/image-2.webp)";
  await repo.save(paper({ id, title: "Attention", summary }));
  const file = await onlyFile(fs);
  assert.equal(file, `${ROOT}/papers/Attention.paper.md`);
  assert.match(await fs.readText(file), /\]\(Attention\.paper\.ink\/image-2\.webp\)/);
  assert.doesNotMatch(await fs.readText(file), /paperimg:/);
  assert.equal((await repo.getById(id))?.summary, summary);
  assert.equal(await repo.replaceSummary(id, summary, `${summary}\nmore`, "2026-02-01T00:00:00.000Z"), true);
  assert.doesNotMatch(await fs.readText(file), /paperimg:/);
});

test("delete trashes the paper's ink folder with it", async () => {
  const { fs, repo } = setup();
  const id = await repo.save(paper({ title: "Attention" }));
  await fs.writeFile(`${ROOT}/papers/Attention.paper.ink/image-1.png`, "P");
  await fs.writeFile(`${ROOT}/papers/Attention.paper.ink/page-1.inkb`, "I");
  await repo.delete(id);
  assert.equal(await fs.stat(`${ROOT}/papers/Attention.paper.ink/image-1.png`), null);
  assert.equal(await fs.stat(`${ROOT}/papers/Attention.paper.ink/page-1.inkb`), null);
  const trashed: string[] = [];
  for await (const entry of fs.walk(".weaveforge/trash")) if (entry.kind === "file") trashed.push(entry.path);
  assert.ok(trashed.some((p) => p.endsWith("Attention.paper.ink/image-1.png")), trashed.join(", "));
});
