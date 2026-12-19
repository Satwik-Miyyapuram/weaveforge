import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { moveStrandedPaperFiles, trashCopiedIdFiles } from "../infrastructure/stranded-paper-files";

before(async () => {
  await loadTestCore();
});

const ID = "daa05340-7a50-4063-8218-f446bfe11bf9";
const OTHER = "346089f4-1829-410e-9896-ffa64ed6ca0d";
const PAPER = "thesis/papers/barlow-twins--daa053.paper.md";
const BESIDE = "thesis/papers/barlow-twins--daa053.pdf";
const HTML_BESIDE = "thesis/papers/barlow-twins--daa053.html";
const MAP = "thesis/.weaveforge/local/id-map.json";
const bytes = (text: string) => new TextEncoder().encode(text);

async function fsWith(files: Record<string, string>): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  for (const [path, text] of Object.entries(files)) await fs.writeFile(path, bytes(text));
  return fs;
}

/** Files under the trash, keyed by the path after `.weaveforge/trash/<day>/`. */
async function trashed(fs: MemoryWorkspaceFs): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!(await fs.stat(".weaveforge/trash"))) return out;
  for await (const entry of fs.walk(".weaveforge/trash")) {
    if (entry.kind !== "file") continue;
    out[entry.path.split("/").slice(3).join("/")] = await fs.readText(entry.path);
  }
  return out;
}

const map = (ids: Record<string, string>) => JSON.stringify(ids);
const silent = () => undefined;

test("a uuid PDF in another project is copied beside its paper and the uuid copy goes to the trash", async () => {
  const fs = await fsWith({
    [PAPER]: "---\ntitle: Barlow\n---\n",
    [MAP]: map({ [ID]: PAPER }),
    [`thesis-windows/papers/pdf/${ID}.pdf`]: "%PDF barlow",
    [`thesis-windows/papers/html/${ID}.html`]: "<p>barlow</p>",
  });
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.equal(await fs.readText(BESIDE), "%PDF barlow");
  assert.equal(await fs.readText(HTML_BESIDE), "<p>barlow</p>");
  assert.equal(await fs.stat(`thesis-windows/papers/pdf/${ID}.pdf`), null);
  assert.equal(await fs.stat("thesis-windows/papers/pdf"), null, "the emptied pdf folder is removed");
  assert.deepEqual(await trashed(fs), {
    [`thesis-windows/papers/pdf/${ID}.pdf`]: "%PDF barlow",
    [`thesis-windows/papers/html/${ID}.html`]: "<p>barlow</p>",
  });
});

test("every byte-identical copy in every project goes to the trash; the PDF beside the paper stays", async () => {
  const fs = await fsWith({
    [PAPER]: "---\ntitle: Barlow\n---\n",
    [BESIDE]: "%PDF barlow",
    [MAP]: map({ [ID]: PAPER }),
    [`hnvae/papers/pdf/${ID}.pdf`]: "%PDF barlow",
    [`causal/papers/pdf/${ID}.pdf`]: "%PDF barlow",
    [`causal/papers/pdf/${OTHER}.pdf`]: "%PDF unmapped",
  });
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.equal(await fs.readText(BESIDE), "%PDF barlow");
  assert.equal(await fs.stat(`hnvae/papers/pdf/${ID}.pdf`), null);
  assert.equal(await fs.stat(`causal/papers/pdf/${ID}.pdf`), null);
  assert.equal(await fs.readText(`causal/papers/pdf/${OTHER}.pdf`), "%PDF unmapped", "an id the map does not name stays");
  assert.deepEqual(Object.keys(await trashed(fs)).sort(), [`causal/papers/pdf/${ID}.pdf`, `hnvae/papers/pdf/${ID}.pdf`]);
});

test("a copy with other bytes than the paper's PDF is kept and reported", async () => {
  const fs = await fsWith({
    [PAPER]: "---\ntitle: Barlow\n---\n",
    [BESIDE]: "%PDF barlow v2",
    [MAP]: map({ [ID]: PAPER }),
    [`hnvae/papers/pdf/${ID}.pdf`]: "%PDF barlow v1",
  });
  const reports: string[] = [];
  await moveStrandedPaperFiles(fs, "thesis", (entry: { message: string }) => reports.push(entry.message));
  assert.equal(await fs.readText(BESIDE), "%PDF barlow v2");
  assert.equal(await fs.readText(`hnvae/papers/pdf/${ID}.pdf`), "%PDF barlow v1");
  assert.deepEqual(await trashed(fs), {});
  assert.ok(reports.some((m) => m.includes(`hnvae/papers/pdf/${ID}.pdf`)));
});

test("a map entry whose paper is gone moves nothing", async () => {
  const fs = await fsWith({
    [MAP]: map({ [ID]: PAPER }),
    [`hnvae/papers/pdf/${ID}.pdf`]: "%PDF barlow",
  });
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.equal(await fs.readText(`hnvae/papers/pdf/${ID}.pdf`), "%PDF barlow");
  assert.equal(await fs.stat(BESIDE), null);
  assert.deepEqual(await trashed(fs), {});
});

test("a copy in the same project and one at the workspace root move too", async () => {
  const fs = await fsWith({
    [PAPER]: "---\ntitle: Barlow\n---\n",
    [MAP]: map({ [ID]: PAPER }),
    [`thesis/papers/pdf/${ID}.pdf`]: "%PDF barlow",
    [`papers/pdf/${ID}.pdf`]: "%PDF barlow",
  });
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.equal(await fs.readText(BESIDE), "%PDF barlow");
  assert.equal(await fs.stat(`thesis/papers/pdf/${ID}.pdf`), null);
  assert.equal(await fs.stat(`papers/pdf/${ID}.pdf`), null);
});

test("no id map: nothing is read beyond the map", async () => {
  const fs = await fsWith({ [`hnvae/papers/pdf/${ID}.pdf`]: "%PDF barlow" });
  let lists = 0;
  const list = fs.list.bind(fs);
  fs.list = async (path) => {
    lists += 1;
    return list(path);
  };
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.equal(lists, 0);
  assert.equal(await fs.readText(`hnvae/papers/pdf/${ID}.pdf`), "%PDF barlow");
});

test("a second run after a clean one changes nothing", async () => {
  const fs = await fsWith({
    [PAPER]: "---\ntitle: Barlow\n---\n",
    [MAP]: map({ [ID]: PAPER }),
    [`hnvae/papers/pdf/${ID}.pdf`]: "%PDF barlow",
  });
  await moveStrandedPaperFiles(fs, "thesis", silent);
  const once = await trashed(fs);
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.deepEqual(await trashed(fs), once);
  assert.equal(await fs.readText(BESIDE), "%PDF barlow");
});

test("a paper still stamped with the old id keeps its id-keyed PDF", async () => {
  const fs = await fsWith({
    [PAPER]: `---
weaveforge-id: ${ID}
title: Barlow
---
`,
    [MAP]: map({ [ID]: PAPER }),
    [`thesis/papers/pdf/${ID}.pdf`]: "%PDF barlow",
  });
  await moveStrandedPaperFiles(fs, "thesis", silent);
  assert.equal(await fs.readText(`thesis/papers/pdf/${ID}.pdf`), "%PDF barlow");
  assert.equal(await fs.stat(BESIDE), null);
  assert.deepEqual(await trashed(fs), {});
});

test("an id-named PDF no map names goes to the trash when a paper's PDF holds its bytes", async () => {
  const warns: string[] = [];
  const fs = await fsWith({
    [PAPER]: "---\ntitle: Barlow\n---\n",
    [BESIDE]: "%PDF barlow",
    [`causal-forge-adam/papers/pdf/${OTHER}.pdf`]: "%PDF barlow",
    [`causal-forge-adam/papers/html/${OTHER}.html`]: "<p>no copy</p>",
  });
  await trashCopiedIdFiles(fs, (entry) => warns.push(entry.message));
  assert.equal(await fs.stat("causal-forge-adam/papers/pdf"), null, "the emptied pdf folder is removed");
  assert.equal(await fs.readText(`causal-forge-adam/papers/html/${OTHER}.html`), "<p>no copy</p>");
  assert.deepEqual(await trashed(fs), { [`causal-forge-adam/papers/pdf/${OTHER}.pdf`]: "%PDF barlow" });
  assert.equal(warns.length, 1, "the file with no copy is reported");
  assert.equal(await fs.readText(BESIDE), "%PDF barlow");
});

test("an id-named PDF a paper still names stays, even with a copy", async () => {
  const fs = await fsWith({
    [PAPER]: `---\nweaveforge-id: ${OTHER}\ntitle: Barlow\n---\n`,
    [BESIDE]: "%PDF barlow",
    [`thesis/papers/pdf/${OTHER}.pdf`]: "%PDF barlow",
  });
  await trashCopiedIdFiles(fs, silent);
  assert.equal(await fs.readText(`thesis/papers/pdf/${OTHER}.pdf`), "%PDF barlow");
  assert.deepEqual(await trashed(fs), {});
});

test("no id-named paper files: no paper is read", async () => {
  const fs = await fsWith({ [PAPER]: "---\ntitle: Barlow\n---\n", [BESIDE]: "%PDF barlow" });
  let reads = 0;
  const readFile = fs.readFile.bind(fs);
  fs.readFile = async (path) => {
    reads += 1;
    return readFile(path);
  };
  await trashCopiedIdFiles(fs, silent);
  assert.equal(reads, 0);
});

test("an id a paper only lists as merged from does not keep its copied PDF", async () => {
  const fs = await fsWith({
    [PAPER]: `---\ntitle: Barlow\nmetadata: {"zoteroKey":"K","mergedFrom":["${OTHER}"],"annotations":[]}\n---\n`,
    [BESIDE]: "%PDF barlow",
    [`thesis/papers/pdf/${OTHER}.pdf`]: "%PDF barlow",
  });
  await trashCopiedIdFiles(fs, silent);
  assert.deepEqual(await trashed(fs), { [`thesis/papers/pdf/${OTHER}.pdf`]: "%PDF barlow" });
  assert.equal(await fs.readText(BESIDE), "%PDF barlow");
});

test("a share-keyed file and paper files of other sizes: only the same-size copy is read", async () => {
  const fs = await fsWith({
    [PAPER]: `---
share-key: ${ID}
title: Barlow
---
`,
    [`thesis/papers/pdf/${ID}.pdf`]: "%PDF shared",
    [BESIDE]: "%PDF barlow",
    ["thesis/papers/other.pdf"]: "%PDF a much longer paper",
    ["causal/papers/third.pdf"]: "%PDF 3rd",
    [`causal/papers/pdf/${OTHER}.pdf`]: "%PDF barlow",
  });
  // Paper texts and the trash move read too; only PDF byte reads count.
  const reads = new Set<string>();
  const readFile = fs.readFile.bind(fs);
  fs.readFile = async (path) => {
    if (path.endsWith(".pdf") && !path.startsWith(".weaveforge/")) reads.add(path);
    return readFile(path);
  };
  await trashCopiedIdFiles(fs, silent);
  fs.readFile = readFile;
  assert.deepEqual([...reads].sort(), [`causal/papers/pdf/${OTHER}.pdf`, BESIDE].sort());
  assert.equal(await fs.readText(`thesis/papers/pdf/${ID}.pdf`), "%PDF shared");
  assert.deepEqual(await trashed(fs), { [`causal/papers/pdf/${OTHER}.pdf`]: "%PDF barlow" });
});

test("a share-keyed file with no same-size paper file: no paper or file is read", async () => {
  const fs = await fsWith({
    [PAPER]: `---\nshare-key: ${ID}\ntitle: Barlow\n---\n`,
    [`thesis/papers/pdf/${ID}.pdf`]: "%PDF shared copy",
    [BESIDE]: "%PDF barlow",
  });
  const reads: string[] = [];
  const readFile = fs.readFile.bind(fs);
  const readText = fs.readText.bind(fs);
  fs.readFile = async (path) => (reads.push(path), readFile(path));
  fs.readText = async (path) => (reads.push(path), readText(path));
  await trashCopiedIdFiles(fs, silent);
  fs.readFile = readFile;
  fs.readText = readText;
  assert.deepEqual(reads, []);
  assert.equal(await fs.readText(`thesis/papers/pdf/${ID}.pdf`), "%PDF shared copy");
  assert.deepEqual(await trashed(fs), {});
});
