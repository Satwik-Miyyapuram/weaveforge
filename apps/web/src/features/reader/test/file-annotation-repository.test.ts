import { before, test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import type { NewReaderAnnotation } from "@weaveforge/core";
import { ConflictError, NotFoundError } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { FileReaderAnnotationRepository } from "../infrastructure/file-annotation-repository";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";
const FILE = `${ROOT}/papers/Attention.annotations.json`;
const PAPERS: Record<string, string> = {
  "p-1": `${ROOT}/papers/Attention.paper.md`,
  "p-2": `${ROOT}/papers/Other.paper.md`,
};
const paperFileOf = async (paperId: string) => PAPERS[paperId] ?? null;

function draft(overrides: Partial<NewReaderAnnotation> = {}): NewReaderAnnotation {
  return {
    type: "highlight",
    color: "#ff0000",
    text: " quoted ",
    anchor: { rects: [], locus: null } as unknown as NewReaderAnnotation["anchor"],
    pageIndex: 2,
    ...overrides,
  };
}

function setup() {
  const fs = new MemoryWorkspaceFs();
  return { fs, repo: new FileReaderAnnotationRepository(fs, ROOT, paperFileOf) };
}

test("create writes the sidecar next to the paper file, under the paper's name", async () => {
  const { fs, repo } = setup();
  const made = await repo.create("p-1", draft({ id: "a1", color: " " }));
  assert.equal(made.color, "#ffd400");
  assert.equal(made.text, "quoted");
  assert.equal(made.syncState, "local");
  const rows = JSON.parse(await fs.readText(FILE)) as Array<{ id: string }>;
  assert.deepEqual(rows.map((r) => r.id), ["a1"]);
  assert.deepEqual(await repo.list("p-1"), [made]);
  assert.deepEqual(await repo.list("other"), []);
});

test("an unknown paper lists nothing and create refuses it; no file is written", async () => {
  const { fs, repo } = setup();
  assert.deepEqual(await repo.list("missing"), []);
  await assert.rejects(repo.create("missing", draft({ id: "a1" })), NotFoundError);
  assert.equal(await fs.stat(`${ROOT}/papers`), null);
});

test("a renamed paper file takes its annotations by name, never by id", async () => {
  const fs = new MemoryWorkspaceFs();
  const paths: Record<string, string> = { "p-1": `${ROOT}/papers/Attention.paper.md` };
  const repo = new FileReaderAnnotationRepository(fs, ROOT, async (id) => paths[id] ?? null);
  await repo.create("p-1", draft({ id: "a1" }));
  await fs.rename(FILE, `${ROOT}/papers/Renamed.annotations.json`);
  paths["p-1"] = `${ROOT}/papers/Renamed.paper.md`;
  assert.deepEqual((await repo.list("p-1")).map((a) => a.id), ["a1"]);
  await repo.update("a1", { comment: "x" });
  assert.equal(await fs.stat(FILE), null);
});

test("create rejects a bad type and a live id", async () => {
  const { repo } = setup();
  await assert.rejects(repo.create("p-1", draft({ type: "nope" as never })));
  await repo.create("p-1", draft({ id: "a1" }));
  await assert.rejects(repo.create("p-1", draft({ id: "a1" })), ConflictError);
});

test("update patches fields, marks pending; unknown id is NotFound", async () => {
  const { repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  const updated = await repo.update("a1", { comment: " note ", color: "#00ff00" });
  assert.equal(updated.comment, "note");
  assert.equal(updated.color, "#00ff00");
  assert.equal(updated.syncState, "pending");
  assert.deepEqual((await repo.list("p-1"))[0], updated);
  await assert.rejects(repo.update("missing", {}), NotFoundError);
});

test("remove deletes the row and keeps the others", async () => {
  const { repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  await repo.create("p-1", draft({ id: "a2" }));
  await repo.remove("a1");
  await repo.remove("missing");
  assert.deepEqual((await repo.list("p-1")).map((a) => a.id), ["a2"]);
});

test("an id in two annotations files: update and remove are refused, neither file changes", async () => {
  const { fs, repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  const other = `${ROOT}/papers/Other.annotations.json`;
  const text = await fs.readText(FILE);
  await fs.writeFile(other, text);
  await assert.rejects(repo.update("a1", { comment: "x" }), (error: unknown) => {
    assert.ok(error instanceof ConflictError);
    assert.ok(error.message.includes(FILE) && error.message.includes(other), error.message);
    return true;
  });
  await assert.rejects(repo.remove("a1"), ConflictError);
  assert.equal(await fs.readText(FILE), text);
  assert.equal(await fs.readText(other), text);
});

test("without a conditional write the repository refuses to write", async () => {
  const { fs, repo } = setup();
  Object.defineProperty(fs, "writeTextIf", { value: undefined });
  await assert.rejects(repo.create("p-1", draft({ id: "a1" })), /conditional write/i);
  assert.equal(await fs.stat(FILE), null);
});

test("list is sorted by sortIndex", async () => {
  const { repo } = setup();
  await repo.create("p-1", draft({ id: "z", pageIndex: 1 }));
  await repo.create("p-1", draft({ id: "a", pageIndex: 5 }));
  assert.deepEqual((await repo.list("p-1")).map((a) => a.id), ["z", "a"]);
});

test("unknown keys in a row survive an update", async () => {
  const { fs, repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  const rows = JSON.parse(await fs.readText(FILE)) as Array<Record<string, unknown>>;
  rows[0]!.extra = "kept";
  await fs.writeFile(FILE, JSON.stringify(rows));
  await repo.update("a1", { comment: "x" });
  assert.match(await fs.readText(FILE), /"extra": ?"kept"/);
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

test("a sidecar trashed between the read and the write is not recreated", async () => {
  const fs = new RacingFs();
  const repo = new FileReaderAnnotationRepository(fs, ROOT, paperFileOf);
  await repo.create("p-1", draft({ id: "a1" }));
  fs.race = async () => {
    await fs.mkdirp(".weaveforge/trash");
    await fs.rename(FILE, ".weaveforge/trash/Attention.annotations.json");
  };
  await assert.rejects(repo.create("p-1", draft({ id: "a2" })), ConflictError);
  assert.equal(await fs.stat(FILE), null, "the trashed sidecar stays trashed");
});

// ---- Laws (fast-check) ----

const ids = fc.uniqueArray(fc.stringMatching(/^[a-f0-9]{1,6}$/), { minLength: 1, maxLength: 6 });

test("law: list(create(d)) contains the new annotation", async () => {
  await fc.assert(
    fc.asyncProperty(ids, async (made) => {
      const { repo } = setup();
      for (const id of made) await repo.create("p-1", draft({ id }));
      const listed = (await repo.list("p-1")).map((a) => a.id).sort();
      assert.deepEqual(listed, [...made].sort());
    }),
    { numRuns: 40 },
  );
});

test("law: an annotation written outside the app between read and write is never lost", async () => {
  await fc.assert(
    fc.asyncProperty(ids, fc.stringMatching(/^ext-[a-z]{1,6}$/), async (made, external) => {
      const fs = new RacingFs();
      const repo = new FileReaderAnnotationRepository(fs, ROOT, paperFileOf);
      for (const id of made) await repo.create("p-1", draft({ id }));
      fs.race = async () => {
        const rows = JSON.parse(await fs.readText(FILE)) as unknown[];
        rows.push({ id: external, type: "highlight", color: "#000", sortIndex: "0" });
        await fs.writeFile(FILE, JSON.stringify(rows));
      };
      await repo.create("p-1", draft({ id: "mine" }));
      const listed = (await repo.list("p-1")).map((a) => a.id);
      for (const id of [...made, external, "mine"]) assert.ok(listed.includes(id), `${id} kept`);
    }),
    { numRuns: 40 },
  );
});

test("a caller's id, createdAt and updatedAt are kept; the repository mints only when absent", async () => {
  const { repo } = setup();
  const made = await repo.create(
    "p-1",
    draft({ id: "ann-from-export", createdAt: "2026-01-02T03:04:05.000Z", updatedAt: "2026-01-03T00:00:00.000Z" }),
  );
  assert.equal(made.id, "ann-from-export");
  assert.equal(made.createdAt, "2026-01-02T03:04:05.000Z");
  assert.equal(made.updatedAt, "2026-01-03T00:00:00.000Z");
  const minted = await repo.create("p-1", draft());
  assert.match(minted.id, /^local-ann-/);
  assert.ok(!Number.isNaN(Date.parse(minted.createdAt)));
});

// ---- Zotero write-back bookkeeping and the project-wide list ----

const PAPER_FILES = async () => Object.entries(PAPERS).map(([paperId, path]) => ({ paperId, path }));

function setupWithFiles() {
  const fs = new MemoryWorkspaceFs();
  return { fs, repo: new FileReaderAnnotationRepository(fs, ROOT, paperFileOf, PAPER_FILES) };
}

test("recordZoteroSync stores the key, version and state; updatedAt is not bumped", async () => {
  const { repo } = setup();
  const made = await repo.create("p-1", draft({ id: "a1" }));
  await repo.recordZoteroSync("a1", { zoteroKey: "ZK1", zoteroVersion: 7, syncState: "synced" });
  const [row] = await repo.list("p-1");
  assert.equal(row!.zoteroKey, "ZK1");
  assert.equal(row!.zoteroVersion, 7);
  assert.equal(row!.syncState, "synced");
  assert.equal(row!.updatedAt, made.updatedAt);
});

test("recordZoteroSync with a matching ifUpdatedAt sets the state", async () => {
  const { repo } = setup();
  const made = await repo.create("p-1", draft({ id: "a1" }));
  await repo.recordZoteroSync("a1", { zoteroKey: "ZK1", zoteroVersion: 1, syncState: "synced", ifUpdatedAt: made.updatedAt });
  assert.equal((await repo.list("p-1"))[0]!.syncState, "synced");
});

test("recordZoteroSync after an edit keeps the key and version but leaves the edit owed", async () => {
  const { repo } = setup();
  await repo.create("p-1", draft({ id: "a1", updatedAt: "2026-01-01T00:00:00.000Z" }));
  await repo.update("a1", { comment: "edited" });
  await repo.recordZoteroSync("a1", {
    zoteroKey: "ZK1",
    zoteroVersion: null,
    syncState: "synced",
    ifUpdatedAt: "2026-01-01T00:00:00.000Z",
  });
  const [row] = await repo.list("p-1");
  assert.equal(row!.zoteroKey, "ZK1");
  assert.equal(row!.zoteroVersion, null);
  assert.equal(row!.syncState, "pending");
  assert.equal(row!.comment, "edited");
});

test("recordZoteroSync of an unknown id is NotFound and writes nothing", async () => {
  const { fs, repo } = setup();
  await assert.rejects(
    repo.recordZoteroSync("missing", { zoteroKey: "K", zoteroVersion: 1, syncState: "synced" }),
    NotFoundError,
  );
  assert.equal(await fs.stat(FILE), null);
});

test("recordZoteroSync keeps a row written outside the app between read and write", async () => {
  const fs = new RacingFs();
  const repo = new FileReaderAnnotationRepository(fs, ROOT, paperFileOf);
  await repo.create("p-1", draft({ id: "a1" }));
  fs.race = async () => {
    const rows = JSON.parse(await fs.readText(FILE)) as unknown[];
    rows.push({ id: "ext", type: "highlight", color: "#000", sortIndex: "0" });
    await fs.writeFile(FILE, JSON.stringify(rows));
  };
  await repo.recordZoteroSync("a1", { zoteroKey: "ZK1", zoteroVersion: 2, syncState: "synced" });
  const rows = await repo.list("p-1");
  assert.deepEqual(rows.map((a) => a.id).sort(), ["a1", "ext"]);
  assert.equal(rows.find((a) => a.id === "a1")!.zoteroKey, "ZK1");
});

test("listForProject gives every paper's annotations with paperId and pageIndex", async () => {
  const { repo } = setupWithFiles();
  await repo.create("p-1", draft({ id: "a1", pageIndex: 4 }));
  await repo.create(
    "p-2",
    draft({ id: "b1", pageIndex: 0, anchor: { zoteroPosition: { pageIndex: 9, rects: [] } } }),
  );
  const all = await repo.listForProject();
  const byId = new Map(all.map((a) => [a.id, a]));
  assert.equal(all.length, 2);
  assert.equal(byId.get("a1")!.paperId, "p-1");
  assert.equal(byId.get("a1")!.pageIndex, 4);
  assert.equal(byId.get("b1")!.paperId, "p-2");
  assert.equal(byId.get("b1")!.pageIndex, 9);
});

test("listForProject skips papers without a sidecar and sidecars that do not parse", async () => {
  const { fs, repo } = setupWithFiles();
  await repo.create("p-1", draft({ id: "a1" }));
  await fs.writeFile(`${ROOT}/papers/Other.annotations.json`, "{ not json");
  const logs = await appLogs(async () => {
    assert.deepEqual((await repo.listForProject()).map((a) => a.id), ["a1"]);
  });
  assert.ok(logs.some((l) => l.message.includes(`${ROOT}/papers/Other.annotations.json`)), "the skipped sidecar is logged by path");
});

test("a change to an annotation in a sidecar beside a broken one names the parse error, not just NotFound", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(FILE, "{ not json");
  await assert.rejects(repo.update("a1", { comment: "x" }), (err: Error) => {
    assert.ok(err instanceof NotFoundError);
    assert.match(err.message, /Attention\.annotations\.json/);
    assert.match(err.message, /could not be read/);
    return true;
  });
});

test("remove of an id in a sidecar that cannot be read names the parse error and changes nothing", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(FILE, "{ not json");
  await assert.rejects(repo.remove("a1"), (err: Error) => {
    assert.ok(err instanceof NotFoundError);
    assert.match(err.message, /Attention\.annotations\.json/);
    assert.match(err.message, /could not be read/);
    return true;
  });
  assert.equal(await fs.readText(FILE), "{ not json");
});

test("remove of an unknown id with every sidecar readable is a no-op", async () => {
  const { repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  await repo.remove("missing");
  assert.deepEqual((await repo.list("p-1")).map((a) => a.id), ["a1"]);
});

test("recordZoteroSync with the paper id goes straight to that paper's sidecar", async () => {
  const { fs, repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  // A broken sidecar elsewhere would stop a walk of every sidecar; the paper id skips it.
  await fs.writeFile(`${ROOT}/papers/Other.annotations.json`, "{ not json");
  await repo.recordZoteroSync("a1", { zoteroKey: "ZK1", zoteroVersion: 3, syncState: "synced", paperId: "p-1" });
  assert.equal((await repo.list("p-1"))[0]!.zoteroKey, "ZK1");
  await assert.rejects(
    repo.recordZoteroSync("gone", { zoteroKey: "K", zoteroVersion: 1, syncState: "synced", paperId: "p-1" }),
    NotFoundError,
  );
  assert.equal(await fs.stat(`${ROOT}/papers/Other.annotations.json`).then((s) => s !== null), true);
});

/** Captures the app-log lines written while `work` runs. */
async function appLogs(work: () => Promise<void>): Promise<{ message: string }[]> {
  const logs: { message: string }[] = [];
  const g = globalThis as { window?: unknown };
  const prior = g.window;
  g.window = { weaveforge: { fetchTitle: () => Promise.resolve({}), reportAppLog: (e: { message: string }) => void logs.push(e) } };
  try {
    await work();
  } finally {
    g.window = prior;
  }
  return logs;
}

test("0.9.8: listForProject reads the sidecars together and keeps the paper order", async () => {
  const { fs, repo } = setupWithFiles();
  await repo.create("p-2", draft({ id: "b1" }));
  await repo.create("p-1", draft({ id: "a1" }));
  const readText = fs.readText.bind(fs);
  let open = 0;
  let most = 0;
  fs.readText = async (path: string) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setImmediate(resolve));
    open -= 1;
    return readText(path);
  };
  assert.deepEqual((await repo.listForProject()).map((a) => a.id), ["a1", "b1"]);
  assert.equal(most, 2);
});

test("listForProject with no paper files lists nothing", async () => {
  const { repo } = setup();
  await repo.create("p-1", draft({ id: "a1" }));
  assert.deepEqual(await repo.listForProject(), []);
});

test("a sidecar trashed between the read and the write is not recreated", async () => {
  const fs = new RacingFs();
  const repo = new FileReaderAnnotationRepository(fs, ROOT, paperFileOf);
  await repo.create("p-1", draft({ id: "a1" }));
  fs.race = async () => {
    await fs.mkdirp(".weaveforge/trash");
    await fs.rename(FILE, ".weaveforge/trash/Attention.annotations.json");
  };
  await assert.rejects(repo.create("p-1", draft({ id: "a2" })), ConflictError);
  assert.equal(await fs.stat(FILE), null, "the trashed sidecar stays trashed");
});
