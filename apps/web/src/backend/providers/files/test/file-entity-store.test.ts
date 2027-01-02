import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore } from "@/lib/rust-core";
import { moveToTrash } from "@/lib/workspace-trash";
import { FileEntityStore } from "../file-entity-store";

before(loadTestCore);

interface Row {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  metrics: Record<string, unknown>;
  artifacts: string[];
  createdAt: string;
  resultNote?: string;
}

function row(over: Partial<Row> = {}): Row {
  return {
    id: "0123456789abcdef",
    name: "Ablation",
    status: "planned",
    config: {},
    metrics: {},
    artifacts: [],
    createdAt: "2026-11-01T00:00:00Z",
    ...over,
  };
}

async function files(fs: MemoryWorkspaceFs): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of fs.walk("")) out.push(entry.path);
  return out.sort();
}

function setup(root = "thesis") {
  const fs = new MemoryWorkspaceFs();
  const store = new FileEntityStore<Row>(fs, () => root, "experiment");
  return { fs, store };
}

/** The id of the one row in the store: a new item's id is its path. */
async function onlyId(store: FileEntityStore<Row>): Promise<string> {
  const [only] = await store.all();
  assert.ok(only);
  return only.id;
}

/** The row to save as an update of the store's one row (its id is its path). */
async function rowOf(store: FileEntityStore<Row>, over: Partial<Row> = {}): Promise<Row> {
  return row({ ...over, id: await onlyId(store) });
}

test("T4: a saved row reads back unchanged, at the codec's path", async () => {
  const { fs, store } = setup();
  const saved = row({ name: "Ünïcode — “run”", resultNote: "Line 1\nLine 2" });
  const id = await store.save(saved);
  assert.ok(id.startsWith("thesis/experiments/") && id.endsWith(".experiment.md"), id);
  assert.deepEqual(await store.get(id), { ...saved, id });
  assert.deepEqual(await store.all(), [{ ...saved, id }]);
  assert.deepEqual(await files(fs), [id]);
});

test("the workspace root ('') keeps entity folders at the top", async () => {
  const { fs, store } = setup("");
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path?.startsWith("experiments/"), path);
});

test("duplicate titles get distinct files", async () => {
  const { fs, store } = setup();
  await store.save(row({ id: "aaaaaaaa1" }));
  await store.save(row({ id: "bbbbbbbb2" }));
  assert.equal((await files(fs)).length, 2);
  assert.equal((await store.all()).length, 2);
});

test("a save keeps the path and every key the kind does not own", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const text = await fs.readText(path);
  await fs.writeFile(path, text.replace("---\n", "---\nmine: hello\n"));
  await store.save(row({ name: "Renamed", status: "done" }));
  assert.deepEqual(await files(fs), [path]);
  const after = await fs.readText(path);
  assert.match(after, /mine: hello/);
  assert.equal((await store.get((await onlyId(store))))?.name, "Renamed");
});

test("a save never overwrites a file changed on disk since it was read", async () => {
  const fs = new MemoryWorkspaceFs();
  const store = new FileEntityStore<Row>(fs, () => "", "experiment");
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const original = fs.writeTextIf!.bind(fs);
  fs.writeTextIf = async (p, text, _expected) => original(p, text, "something else");
  await assert.rejects(store.save(row({ status: "done" })), /changed on disk/);
});

test("a save from a stale row keeps the outside edit and puts the row in a conflict copy", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const loaded = await store.get((await onlyId(store)));
  assert.ok(loaded);
  const [path] = await files(fs);
  assert.ok(path);
  // Another app edits the file after this store handed the row out.
  const theirs = (await fs.readText(path)).replace('status: "planned"', 'status: "running"');
  assert.notEqual(theirs, await fs.readText(path));
  await fs.writeFile(path, theirs);
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...args: unknown[]) => void warned.push(args);
  try {
    await assert.rejects(store.save({ ...loaded, name: "Mine" }), (e: Error) => e.name === "ConflictError");
    assert.equal(await fs.readText(path), theirs, "the outside edit is kept");
    const all = await files(fs);
    assert.equal(all.length, 2, all.join());
    const copy = all.find((p) => p !== path)!;
    assert.match(copy, /\.experiment \(conflict \d{4}-\d{2}-\d{2}\)\.md$/);
    const copyText = await fs.readText(copy);
    assert.match(copyText, /Mine/);
    assert.doesNotMatch(copyText, /^weaveforge-id:/m, "the copy never repeats the id");
    // The store still lists the one row, from the outside edit.
    assert.deepEqual((await store.all()).map((r) => r.status), ["running"]);
  } finally {
    console.warn = warn;
  }
  assert.equal(warned.length, 0, "the conflict copy is not reported as a bad file");
});

test("after a conflict, a save without a fresh read still refuses; a fresh read lets it through (one copy)", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  await fs.writeFile(path, (await fs.readText(path)).replace('status: "planned"', 'status: "running"'));
  await assert.rejects(store.save(row({ name: "Mine" })), (e: Error) => e.name === "ConflictError");
  await assert.rejects(store.save(row({ name: "Mine again" })), (e: Error) => e.name === "ConflictError");
  assert.equal((await files(fs)).length, 2, "the refused saves share one copy");
  const fresh = await store.get((await onlyId(store)));
  assert.ok(fresh);
  await store.save({ ...fresh, name: "Mine" });
  assert.equal((await store.get((await onlyId(store))))?.name, "Mine");
  assert.equal((await store.get((await onlyId(store))))?.status, "running");
});

/** Saves the row, then changes its status on disk as another app would; returns the file's path and new text. */
async function editedOutside(fs: MemoryWorkspaceFs, store: FileEntityStore<Row>): Promise<{ path: string; theirs: string }> {
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const theirs = (await fs.readText(path)).replace('status: "planned"', 'status: "running"');
  await fs.writeFile(path, theirs);
  return { path, theirs };
}

const isConflict = (e: Error) => e.name === "ConflictError";

test("a stale save with its base conflicts even after an unrelated read refreshed the store", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const base = await store.get((await onlyId(store)));
  assert.ok(base);
  const [path] = await files(fs);
  const theirs = (await fs.readText(path!)).replace('status: "planned"', 'status: "running"');
  await fs.writeFile(path!, theirs);
  await store.all(); // another view lists the rows
  await assert.rejects(store.save({ ...base, name: "Mine" }, base), isConflict);
  assert.equal(await fs.readText(path!), theirs, "the outside edit is kept");
  const all = await files(fs);
  assert.equal(all.length, 2, all.join());
  assert.match(await fs.readText(all.find((p) => p !== path)!), /Mine/);
});

test("a save whose base matches the file goes through and keeps the outside edit's other fields", async () => {
  const { fs, store } = setup();
  await editedOutside(fs, store);
  const base = await store.get((await onlyId(store)));
  assert.ok(base);
  await store.save({ ...base, name: "Mine" }, base);
  const saved = await store.get((await onlyId(store)));
  assert.equal(saved?.name, "Mine");
  assert.equal(saved?.status, "running");
  assert.equal((await files(fs)).length, 1);
});

test("three retries of the same stale save leave exactly one conflict copy", async () => {
  const { fs, store } = setup();
  const { path, theirs } = await editedOutside(fs, store);
  for (let n = 0; n < 3; n += 1) await assert.rejects(store.save(row({ name: "Mine" })), isConflict);
  const all = await files(fs);
  assert.equal(all.length, 2, all.join());
  assert.equal(await fs.readText(path), theirs);
});

test("a retry with new content updates the one conflict copy", async () => {
  const { fs, store } = setup();
  const { path } = await editedOutside(fs, store);
  await assert.rejects(store.save(row({ name: "Mine" })), isConflict);
  await assert.rejects(store.save(row({ name: "Mine again" })), isConflict);
  const all = await files(fs);
  assert.equal(all.length, 2, all.join());
  assert.match(await fs.readText(all.find((p) => p !== path)!), /Mine again/);
});

test("a conflict copy edited since it was written is kept; a retry writes a new copy", async () => {
  const { fs, store } = setup();
  const { path } = await editedOutside(fs, store);
  await assert.rejects(store.save(row({ name: "Mine" })), isConflict);
  const copy = (await files(fs)).find((p) => p !== path)!;
  const edited = `${await fs.readText(copy)}\nmy notes\n`;
  await fs.writeFile(copy, edited);
  await assert.rejects(store.save(row({ name: "Mine again" })), isConflict);
  assert.equal(await fs.readText(copy), edited, "the edited copy is untouched");
  assert.equal((await files(fs)).length, 3);
});

test("two saves in a row from one store need no read in between", async () => {
  const { store } = setup();
  await store.save(row());
  await store.save(row({ status: "running" }));
  await store.save(row({ status: "done" }));
  assert.equal((await store.get((await onlyId(store))))?.status, "done");
});

test("a filesystem without conditional writes refuses to save", async () => {
  const fs = new MemoryWorkspaceFs();
  (fs as { writeTextIf?: unknown }).writeTextIf = undefined;
  const store = new FileEntityStore<Row>(fs, () => "", "experiment");
  await assert.rejects(store.save(row()), /cannot save without overwriting/);
});

test("delete moves the file to .weaveforge/trash/<day>/, a second delete takes a fresh name", async () => {
  const { fs, store } = setup();
  await store.save(row());
  await store.delete((await onlyId(store)));
  await store.save(row());
  await store.delete((await onlyId(store)));
  const all = await files(fs);
  assert.equal(all.length, 2);
  assert.ok(all.every((p) => p.startsWith(".weaveforge/trash/")), all.join());
  assert.deepEqual(await store.all(), []);
  await store.delete("missing");
});

test("0.9.8: a file that appears at the trash name after the look is never overwritten", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const mkdirp = fs.mkdirp.bind(fs);
  let planted = "";
  // Another app writes into the trash between the free-name look and the move.
  fs.mkdirp = async (path: string) => {
    await mkdirp(path);
    if (!planted && path.startsWith(".weaveforge/trash/")) {
      const target = readyCore().trashPathFor((await files(fs)).find((p) => !p.startsWith(".weaveforge/"))!, Date.now(), 1);
      await fs.writeFile(target, "THEIRS");
      planted = target;
    }
  };
  await store.delete((await onlyId(store)));
  assert.equal(await fs.readText(planted), "THEIRS", "the other file is kept");
  const all = await files(fs);
  assert.equal(all.length, 2, all.join());
  assert.ok(all.every((p) => p.startsWith(".weaveforge/trash/")), all.join());
});

test("0.9.8: a failed move leaves no empty placeholder in the trash and keeps the file", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const text = await fs.readText(path);
  fs.rename = async () => {
    throw new Error("EACCES");
  };
  await assert.rejects(store.delete((await onlyId(store))), /EACCES/);
  assert.deepEqual(await files(fs), [path]);
  assert.equal(await fs.readText(path), text);
});

test("0.9.8: a move that lands and then reports a failure keeps the trashed copy", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const text = await fs.readText(path);
  const rename = fs.rename.bind(fs);
  fs.rename = async (from, to) => {
    await rename(from, to);
    throw new Error("EIO after move");
  };
  await moveToTrash(fs, path, Date.now());
  const all = await files(fs);
  assert.equal(all.length, 1, all.join());
  assert.ok(all[0]!.startsWith(".weaveforge/trash/"), all.join());
  assert.equal(await fs.readText(all[0]!), text);
});

test("0.9.8: an empty file whose move lands and then fails keeps its trashed copy", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  // The source is gone, so the empty file at the trash name is the moved file, not our claim: kept.
  await fs.writeFile(path, "");
  const rename = fs.rename.bind(fs);
  fs.rename = async (from, to) => {
    await rename(from, to);
    throw new Error("EIO after move");
  };
  await moveToTrash(fs, path, Date.now());
  const all = await files(fs);
  assert.equal(all.length, 1, all.join());
  assert.ok(all[0]!.startsWith(".weaveforge/trash/"), all.join());
  assert.equal(await fs.readText(all[0]!), "");
});

test("a delete racing another into the same trash name keeps both files", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [source] = await files(fs);
  assert.ok(source);
  const mine = await fs.readText(source);
  // Another delete lands on the first free trash name between this one's look and its move.
  const target = readyCore().trashPathFor(source, Date.now(), 1);
  const mkdirp = fs.mkdirp.bind(fs);
  let raced = false;
  fs.mkdirp = async (dir) => {
    await mkdirp(dir);
    if (!raced) {
      raced = true;
      await fs.writeTextIf!(target, "the other delete", null);
    }
  };
  await store.delete((await onlyId(store)));
  const all = await files(fs);
  assert.equal(all.length, 2, all.join());
  const texts = await Promise.all(all.map((p) => fs.readText(p)));
  assert.deepEqual(texts.sort(), [mine, "the other delete"].sort());
});
test("unreadable, empty, foreign and newer files are skipped, not fatal", async () => {
  const { fs, store } = setup();
  const id = await store.save(row());
  await fs.writeFile("thesis/experiments/empty.experiment.md", "");
  await fs.writeFile("thesis/experiments/plain.md", "# just a note\n");
  await fs.writeFile(
    "thesis/experiments/log.log.md",
    "---\nweaveforge-id: x\nweaveforge-type: log_entry\n---\nbody\n",
  );
  await fs.writeFile(
    "thesis/experiments/newer.experiment.md",
    "---\nweaveforge-id: n\nweaveforge-type: experiment\nwf: 99\n---\n",
  );
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...args: unknown[]) => void warned.push(args);
  try {
    assert.deepEqual((await store.all()).map((r) => r.id), [id]);
  } finally {
    console.warn = warn;
  }
  assert.equal(warned.length, 1, "only the newer file is reported");
});

test("0.9.8: a scan reads the files together and still lists them sorted by path", async () => {
  const { fs, store } = setup();
  for (const n of [3, 1, 2]) await store.save(row({ id: `0123456789abcde${n}`, name: `Run ${n}` }));
  const readText = fs.readText.bind(fs);
  let open = 0;
  let most = 0;
  fs.readText = async (path: string) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setImmediate(resolve));
    open -= 1;
    return readText(path);
  };
  const found = await store.readAll();
  assert.deepEqual(found.map((f) => f.row.name), ["Run 1", "Run 2", "Run 3"]);
  assert.deepEqual(found.map((f) => f.path), [...found.map((f) => f.path)].sort());
  assert.equal(most, 3);
});

test("an empty or missing folder lists nothing", async () => {
  const { store } = setup();
  assert.deepEqual(await store.all(), []);
});

test("reads the exporter's shape: a 0.9.5 serializer file", async () => {
  const { fs, store } = setup("");
  await fs.writeFile(
    "experiments/run-a--e1.experiment.md",
    "---\nweaveforge-id: e1\nweaveforge-type: experiment\ntitle: Run A\nstatus: done\ncreated-at: 2026-01-01T00:00:00Z\n---\n## Result\n\nR text\n",
  );
  const got = await store.get("e1");
  assert.equal(got?.name, "Run A");
  assert.equal(got?.resultNote, "R text");
});

test("an unreadable file keeps its id and name: a save never overwrites or duplicates it", async () => {
  const { fs, store } = setup();
  const kept = await store.save(row());
  const text = (await fs.readText(kept)).replace("wf: 3", "wf: 99");
  await fs.writeFile(kept, text);
  const warn = console.warn;
  console.warn = () => {};
  try {
    // The row's own file is unreadable now: refuse, rather than write a second file for the same row.
    await assert.rejects(store.save({ ...row({ status: "done" }), id: kept }), /could not be read/);
    // Another item whose name would land on that exact file takes a numbered name.
    const other = await store.save(row({ id: "fedcba9876543210" }));
    assert.match(other, /Ablation 2\.experiment\.md$/);
    assert.equal(await fs.readText(kept), text);
    assert.equal((await store.get(other))?.name, "Ablation");
  } finally {
    console.warn = warn;
  }
  assert.equal((await files(fs)).length, 2);
});


test("a read that fails (I/O) on the row's own file blocks the save: no duplicate id", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const realRead = fs.readText.bind(fs);
  fs.readText = async (p) => {
    if (p === path) throw new Error("EIO");
    return realRead(p);
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(store.save({ ...row({ status: "done" }), id: path }), /could not be read/);
  } finally {
    console.warn = warn;
  }
  assert.equal((await files(fs)).length, 1);
});

test("a concurrent readAll does not clear the refusal of an in-flight save", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const realRead = fs.readText.bind(fs);
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  fs.readText = async (p) => {
    if (p !== path) return realRead(p);
    calls += 1;
    if (calls === 1) {
      await gate;
      throw new Error("EIO");
    }
    return realRead(p);
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const saving = store.save({ ...row({ status: "done" }), id: path }).then(() => "saved", (e: Error) => e.message);
    while (calls < 1) await new Promise((r) => setImmediate(r));
    await store.readAll();
    release();
    assert.match(await saving, /could not be read/);
  } finally {
    console.warn = warn;
  }
  assert.equal((await files(fs)).length, 1);
});

test("a log entry whose title path is taken gets a numbered name and keeps its file", async () => {
  const fs = new MemoryWorkspaceFs();
  const store = new FileEntityStore<{ id: string; entryDate: string }>(fs, () => "thesis", "log_entry");
  const first = await store.save({ id: "logid01", entryDate: "2026-06-24" });
  const firstText = await fs.readText(first);
  const second = await store.save({ id: "logid02", entryDate: "2026-06-24" });
  assert.notEqual(second, first);
  assert.match(second, / 2\.log\.md$/);
  assert.equal(await fs.readText(first), firstText);
  assert.deepEqual(await store.get(second), { id: second, entryDate: "2026-06-24", body: "" });
});


test("0.9.9: a new item has no minted id: no weaveforge-id, named by its title, its id is its path", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.equal(path, "thesis/experiments/Ablation.experiment.md");
  assert.doesNotMatch(await fs.readText(path), /^weaveforge-id:/m);
  assert.deepEqual((await store.all()).map((r) => r.id), [path]);
});

test("0.9.9: a second new item with the same title takes `<Title> 2`", async () => {
  const { fs, store } = setup();
  await store.save(row({ id: "aaaaaaaa1" }));
  await store.save(row({ id: "bbbbbbbb2" }));
  assert.deepEqual(await files(fs), [
    "thesis/experiments/Ablation 2.experiment.md",
    "thesis/experiments/Ablation.experiment.md",
  ]);
});

test("0.9.9: an existing file that carries weaveforge-id still loads with its stamped id", async () => {
  const { fs, store } = setup();
  await fs.writeFile(
    "thesis/experiments/Old.experiment.md",
    "---\nweaveforge-id: e1\nweaveforge-type: experiment\ntitle: Old\nstatus: done\ncreated-at: 2026-01-01T00:00:00Z\n---\n",
  );
  assert.equal((await store.get("e1"))?.name, "Old");
});

// REVIEW-B P1/P2: the caller's base (`seen`), conflict copies per base, and saves of one id in a queue.

test("two quick saves, each based on the row the last one wrote, both go through", async () => {
  const { store } = setup();
  const first = row();
  const id = await store.save(first);
  const base = { ...first, id };
  const second = { ...base, name: "One" };
  await store.save(second, base);
  await store.save({ ...second, name: "Two" }, second);
  assert.equal((await store.get(id))?.name, "Two");
});


test("a base that differs from the file only by codec normalisation is not a conflict", async () => {
  const { store } = setup();
  const id = await store.save(row({ resultNote: "a\nb" }));
  const saved = row({ resultNote: "a\nb", id });
  // CRLF, a null field and a key the kind does not own all normalise away in the codec.
  const base = { ...saved, resultNote: "a\r\nb", relatedPaper: null, extra: 1 } as unknown as Row;
  await store.save({ ...saved, name: "Mine" }, base);
  assert.equal((await store.get(id))?.name, "Mine");
});


test("a partial base conflicts only when one of its own fields changed outside", async () => {
  const { fs, store } = setup();
  const { path, theirs } = await editedOutside(fs, store); // status planned -> running
  const current = await store.get((await onlyId(store)));
  assert.ok(current);
  await store.save({ ...current, resultNote: "mine" }, { resultNote: undefined });
  assert.equal((await store.get((await onlyId(store))))?.resultNote, "mine");
  await assert.rejects(store.save({ ...current, status: "done" }, { status: "planned" }), isConflict);
  assert.match(await fs.readText(path), /status: "running"/);
  assert.notEqual(theirs, "");
});

test("two different stale bases keep two conflict copies", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const first = await store.get((await onlyId(store)));
  assert.ok(first);
  await fs.writeFile(path, (await fs.readText(path)).replace('status: "planned"', 'status: "running"'));
  await assert.rejects(store.save({ ...first, name: "Mine 1" }, first), isConflict);
  const second = await store.get((await onlyId(store)));
  assert.ok(second);
  await fs.writeFile(path, (await fs.readText(path)).replace('status: "running"', 'status: "done"'));
  await assert.rejects(store.save({ ...second, name: "Mine 2" }, second), isConflict);
  const copies = (await files(fs)).filter((p) => p !== path);
  assert.equal(copies.length, 2, copies.join());
  const texts = await Promise.all(copies.map((p) => fs.readText(p)));
  assert.ok(texts.some((t) => t.includes("Mine 1")), "the first copy is kept");
  assert.ok(texts.some((t) => t.includes("Mine 2")), "the second copy is kept");
});

test("concurrent saves of one id from one store both land; the last one wins", async () => {
  const { store } = setup();
  await store.save(row());
  await Promise.all([store.save(row({ name: "A" })), store.save(row({ name: "B" }))]);
  assert.equal((await store.get((await onlyId(store))))?.name, "B");
});

test("concurrent saves from the same base: the second is kept in a conflict copy", async () => {
  const { fs, store } = setup();
  const id = await store.save(row());
  const base = { ...row(), id };
  const [path] = await files(fs);
  assert.ok(path);
  const [a, b] = await Promise.allSettled([
    store.save({ ...base, name: "A" }, base),
    store.save({ ...base, name: "B" }, base),
  ]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.ok(isConflict((b as PromiseRejectedResult).reason as Error));
  assert.equal((await store.get(id))?.name, "A");
  const copy = (await files(fs)).find((p) => p !== path);
  assert.ok(copy, "B is kept in a copy");
  assert.match(await fs.readText(copy), /title: "B"/);
});


test("a save that loses a race to an outside edit keeps both: theirs in the file, mine in a copy", async () => {
  const { fs, store } = setup();
  await store.save(row());
  const [path] = await files(fs);
  assert.ok(path);
  const theirs = (await fs.readText(path)).replace('status: "planned"', 'status: "running"');
  const original = fs.writeTextIf!.bind(fs);
  let raced = false;
  fs.writeTextIf = async (p, text, expected) => {
    if (p === path && !raced) {
      raced = true;
      await fs.writeFile(p, theirs);
    }
    return original(p, text, expected);
  };
  await assert.rejects(store.save(row({ name: "Mine" })), isConflict);
  assert.equal(await fs.readText(path), theirs, "the outside edit is kept");
  const copy = (await files(fs)).find((p) => p !== path);
  assert.ok(copy, "mine is kept in a copy");
  assert.match(await fs.readText(copy), /Mine/);
});
test("0.9.8: a rescan reuses parsed rows; a caller's edit to a row never leaks, and an outside edit is still picked up", async () => {
  const { fs, store } = setup();
  const one = row({ id: "0123456789abcdef", name: "One" });
  const two = row({ id: "fedcba9876543210", name: "Two" });
  await store.save(one);
  await store.save(two);
  const first = await store.all();
  first[0]!.artifacts.push("leak");
  first[0]!.name = "changed in memory";
  const again = await store.all();
  assert.deepEqual(again.map((r) => r.name).sort(), ["One", "Two"]);
  assert.ok(again.every((r) => r.artifacts.length === 0), "the cached row is not the caller's");
  const path = (await files(fs)).find((p) => p.includes("two") || p.includes("Two"))!;
  await fs.writeFile(path, (await fs.readText(path)).replace("Two", "Two edited"));
  assert.ok((await store.all()).some((r) => r.name === "Two edited"), "changed text is parsed again");
});

test("0.9.8: entity files are parsed only when their text changed since the last scan", () => {
  const src = readFileSync(fileURLToPath(new URL("../file-entity-store.ts", import.meta.url)), "utf8");
  assert.match(src, /if \(known\?\.text === text\) row = known\.row;\s*else \{\s*row = core\.entityRowFromFile/);
  assert.match(src, /structuredClone\(row\)/);
  assert.match(src, /if \(!seen\.has\(path\)\) this\.parsed\.delete\(path\)/, "deleted files leave the cache");
});

test("concurrent creates with the same title claim distinct numbered paths without failing", async () => {
  const { fs, store } = setup();
  const [p1, p2, p3] = await Promise.all([
    store.save(row({ id: "tmp-1", name: "Same Title" })),
    store.save(row({ id: "tmp-2", name: "Same Title" })),
    store.save(row({ id: "tmp-3", name: "Same Title" })),
  ]);
  assert.equal(new Set([p1, p2, p3]).size, 3, "each concurrent create receives a unique path");
  assert.equal((await files(fs)).length, 3);
});

test("find/get fast-path reads known entity directly without walking the whole folder", async () => {
  const { fs, store } = setup();
  const id = await store.save(row({ id: "tmp-fast", name: "Fast Lookup" }));
  await store.save(row({ id: "tmp-other", name: "Other" }));
  let walks = 0;
  const origWalk = fs.walk.bind(fs);
  fs.walk = async function* (dir) {
    walks += 1;
    yield* origWalk(dir);
  };
  const got = await store.get(id);
  assert.equal(got?.name, "Fast Lookup");
  assert.equal(walks, 0, "indexed get avoids full-folder walk");
});
