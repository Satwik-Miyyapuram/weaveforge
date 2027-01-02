import assert from "node:assert/strict";
import test from "node:test";
import { MemoryWorkspaceFs } from "../support/memory-workspace-fs.js";
import { rust } from "../../src/shared/rust.js";
import { NoOpWorkspaceGit, mirrorWorkspace, type WorkspaceProject, type WorkspaceSnapshot } from "../../src/index.js";

function snapshot(over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    papers: [], vaultPages: [], readingLists: [], readingListItems: [],
    reportSections: [], experiments: [], milestones: [], logEntries: [],
    relations: [], tags: [], collectedAt: "2026-08-05T00:00:00.000Z", ...over,
  };
}

const note = (id: string, title: string, body = "") =>
  ({ id, title, body, sortOrder: 0, createdAt: "", updatedAt: "" }) as never;

const THESIS: WorkspaceProject = { id: "8d731734-bdcd-4f08-b648-efd15fdf75da", name: "MSc Thesis" };
const ROOT = rust().projectDir(THESIS);

/** Every mirrored file is inside the project's folder. */
const at = (path: string) => `${ROOT}/${path}`;

test("a first mirror writes the whole folder", async () => {
  const fs = new MemoryWorkspaceFs();
  const result = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method")] }), fs, {
    project: THESIS,
  });

  assert.ok(result.written.includes(at("notes/method.note.md")));
  assert.equal(result.unchanged, 0);
});

test("mirroring twice writes nothing the second time", async () => {
  const fs = new MemoryWorkspaceFs();
  const input = snapshot({ vaultPages: [note("n1", "Method", "Body")] });

  await mirrorWorkspace(input, fs, { project: THESIS });
  const second = await mirrorWorkspace(input, fs, { project: THESIS });

  // Determinism is what makes this possible, and it is what stops git filling
  // with commits full of untouched files.
  assert.deepEqual(second.written, []);
  assert.ok(second.unchanged > 0);
});

test("a later run with nothing new writes nothing, though the clock moved", async () => {
  const fs = new MemoryWorkspaceFs();
  const input = snapshot({ vaultPages: [note("n1", "Method", "Body")] });
  const first = await mirrorWorkspace(input, fs, { project: THESIS });
  const second = await mirrorWorkspace({ ...input, collectedAt: "2026-08-06T00:00:00.000Z" }, fs, { project: THESIS });

  // A timestamp alone in README and manifest made a git commit every run.
  assert.deepEqual(second.written, []);
  assert.deepEqual(second.mirrored, first.mirrored);
});

test("an edit rewrites only the file that changed", async () => {
  const fs = new MemoryWorkspaceFs();
  await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One"), note("n2", "Other", "Two")] }),
    fs,
    { project: THESIS },
  );

  const result = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "Edited"), note("n2", "Other", "Two")] }),
    fs,
    { project: THESIS },
  );

  assert.deepEqual(result.written, [at("notes/method.note.md")]);
});

test("a deleted entity's file is removed", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method"), note("n2", "Gone")] }),
    fs,
    { project: THESIS },
  );

  const result = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method")] }), fs, {
    project: THESIS,
    previousPaths: first.written,
  });

  assert.ok(result.removed.includes(at("notes/gone.note.md")));
  assert.equal(await fs.stat(at("notes/gone.note.md")), null);
});

test("files the mirror does not own are left alone", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(".obsidian/workspace.json", "{}");
  await fs.writeFile(at("notes/my-own-file.md"), "Written by hand.");

  const first = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method")] }), fs, {
    project: THESIS,
  });
  await mirrorWorkspace(snapshot(), fs, { project: THESIS, previousPaths: first.written });

  // Deleting unrecognised files in a folder the user can see would be an
  // unpleasant surprise the first time it happened.
  assert.ok(await fs.stat(".obsidian/workspace.json"));
  assert.ok(await fs.stat(at("notes/my-own-file.md")));
});

/**
 * The regression this whole change exists for.
 *
 * The mirror removes a file the manifest does not claim. There used to be one
 * manifest for the whole folder, so a run for a second project was handed the
 * first project's paths as its own, wrote its own files, and removed everything
 * else — papers, notes and the cached PDFs with them. Each project's manifest now
 * names only its own files, and this is what that buys.
 */
test("mirroring a second project leaves the first project's files alone", async () => {
  const fs = new MemoryWorkspaceFs();
  const offline: WorkspaceProject = { id: "00000000-0000-4000-8000-0000000000aa", name: "Offline Trial" };
  const offlineRoot = rust().projectDir(offline);

  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Thesis method")] }),
    fs,
    { project: THESIS },
  );
  const thesisFile = at("notes/thesis-method.note.md");
  assert.ok(await fs.stat(thesisFile));

  // A run for the other project, with its own manifest — empty, because this is
  // its first run. Same folder, same filesystem.
  const second = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n2", "Trial notes")] }),
    fs,
    { project: offline, previousPaths: [] },
  );

  assert.ok(await fs.stat(thesisFile), "the first project's note is still on disk");
  assert.ok(await fs.stat(`${offlineRoot}/notes/trial-notes.note.md`));
  // And it was not reported as removed, so no manifest claims it went away.
  assert.ok(!second.removed.includes(thesisFile));
  assert.ok(!first.written.includes(`${offlineRoot}/notes/trial-notes.note.md`));
});

test("each project's bookkeeping is its own", async () => {
  const fs = new MemoryWorkspaceFs();
  const offline: WorkspaceProject = { id: "00000000-0000-4000-8000-0000000000aa", name: "Offline Trial" };
  const offlineRoot = rust().projectDir(offline);

  await mirrorWorkspace(
    snapshot({ relations: [{ id: "r1" } as never], tags: [{ id: "t1" } as never] }),
    fs,
    { project: THESIS },
  );
  await mirrorWorkspace(snapshot(), fs, { project: offline });

  const thesisRelations = await fs.readText(at(".weaveforge/relations.json"));
  const offlineRelations = await fs.readText(`${offlineRoot}/.weaveforge/relations.json`);

  assert.match(thesisRelations ?? "", /r1/, "the first project keeps its edges");
  assert.doesNotMatch(offlineRelations ?? "", /r1/, "and the second project does not inherit them");
});

test("assets are fetched once and not re-downloaded", async () => {
  const fs = new MemoryWorkspaceFs();
  let fetches = 0;
  const input = snapshot({
    vaultPages: [note("n1", "Method", "![](vault:u1/n1/a.png)")],
  });
  const fetchAsset = async () => {
    fetches += 1;
    return new Uint8Array([1, 2, 3]);
  };

  await mirrorWorkspace(input, fs, { project: THESIS, fetchAsset });
  await mirrorWorkspace(input, fs, { project: THESIS, fetchAsset });

  assert.equal(fetches, 1, "storage paths carry a uuid, so an existing asset is the same file");
  // Assets stay shared at the top of the folder: one tree, so a body's relative
  // links resolve from anywhere inside it.
  assert.ok(await fs.stat("assets/notes/u1/n1/a.png"));
});

test("a missing asset does not abort the mirror", async () => {
  const fs = new MemoryWorkspaceFs();
  const result = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "![](vault:u1/n1/gone.png)")] }),
    fs,
    { project: THESIS, fetchAsset: async () => null },
  );

  assert.ok(result.written.includes(at("notes/method.note.md")), "the note is still written");
});

test("git is off by default and answers without throwing", async () => {
  const git = new NoOpWorkspaceGit();

  assert.equal(git.kind, "none");
  assert.equal(await git.isRepo(), false);
  assert.equal(await git.commitAll(), null);
  assert.deepEqual(await git.log(), []);
  assert.equal(await git.readAt(), null);
});

test("commit messages describe what changed", () => {
  assert.equal(rust().describeChanges([]), "No changes");
  assert.equal(
    rust().describeChanges([
      { path: "a", state: "added" },
      { path: "b", state: "modified" },
      { path: "c", state: "modified" },
      { path: "d", state: "deleted" },
    ]),
    "1 added, 2 changed, 1 removed",
  );
});

/**
 * A file the reader edited belongs to the reader.
 *
 * The mirror used to write over any difference, so an edit made in the folder —
 * a sentence rewritten, an edge added by hand — was gone by the next sync,
 * before the import could ever offer to apply it.
 */
test("a file edited since the last mirror is left alone and reported", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One")] }),
    fs,
    { project: THESIS },
  );
  const path = at("notes/method.note.md");
  assert.ok(first.written.includes(path));

  // Somebody edits it in the folder.
  const edited = `${await fs.readText(path)}\nA sentence the reader added.\n`;
  await fs.writeFile(path, edited);

  const second = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One changed in the app")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );

  assert.equal(await fs.readText(path), edited, "the folder's copy is untouched");
  assert.deepEqual(second.heldBack, [path]);
  assert.deepEqual(second.written, [], "and it is not reported as written");
  assert.deepEqual(second.removed, [], "nor as removed");
});

/**
 * An edit that lands between the mirror's read and its write. The mirror decided
 * on what it read; writing blind would lose the edit, so the write is checked
 * against that read and refused, and the path held back like any other edit.
 */
test("an edit made after the mirror read the file is not overwritten", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One")] }),
    fs,
    { project: THESIS },
  );
  const path = at("notes/method.note.md");
  const racing = "typed in another editor while the mirror ran";
  const readText = fs.readText.bind(fs);
  fs.readText = async (p: string) => {
    const text = await readText(p);
    if (p === path) await fs.writeFile(path, racing);
    return text;
  };

  const second = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One changed in the app")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );

  assert.equal(await readText(path), racing, "the late edit survives");
  assert.deepEqual(second.heldBack, [path]);
  assert.ok(!second.written.includes(path));
});

test("a file the mirror never wrote is still written beside, and nothing is held", async () => {
  const fs = new MemoryWorkspaceFs();
  // A note dropped in by hand: no base digest, so the mirror owns nothing here.
  await fs.writeFile(at("notes/dropped.note.md"), "typed straight into the folder");

  const result = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One")] }),
    fs,
    { project: THESIS, base: {} },
  );

  assert.deepEqual(result.heldBack, []);
  assert.ok(await fs.stat(at("notes/dropped.note.md")), "the reader's file is left where it is");
  assert.ok(result.written.includes(at("notes/method.note.md")));
});

test("an edited file whose entity left the workspace is not deleted", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method"), note("n2", "Gone")] }),
    fs,
    { project: THESIS },
  );
  const gone = at("notes/gone.note.md");
  const edited = `${await fs.readText(gone)}\nStill wanted.\n`;
  await fs.writeFile(gone, edited);

  // The note is deleted in the app; the folder's copy was edited first.
  const second = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method")] }), fs, {
    project: THESIS,
    previousPaths: first.written,
    base: first.mirrored,
  });

  assert.equal(await fs.readText(gone), edited, "a deletion does not take an edit with it");
  assert.deepEqual(second.heldBack, [gone]);
  assert.deepEqual(second.removed, []);
});

test("an edit the import has applied no longer holds the mirror back", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One")] }),
    fs,
    { project: THESIS },
  );
  const path = at("notes/method.note.md");
  await fs.writeFile(path, "the reader's version");

  // The import applies that edit: the workspace now holds what the folder holds.
  const applied = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "the reader's version")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );
  assert.deepEqual(applied.heldBack, [path], "held while the two sides disagree");

  // Applying an edit through the import records the folder's text as the base
  // (see `applyEntries`), which is what "the two sides agree" means here: the
  // digest is the one the file now has, not the one the app would have written.
  const agreedBase = { ...first.mirrored, [path]: rust().digestText(await fs.readText(path)) };
  const agreed = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "the reader's version")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: agreedBase },
  );
  assert.deepEqual(agreed.heldBack, [], "nothing is held back once the edit has been applied");
  assert.ok(agreed.written.includes(path), "and the app's version is written normally again");
});

test("the same protection covers the project's JSON data files", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ relations: [{ id: "r1" } as never] }),
    fs,
    { project: THESIS },
  );
  const path = at(".weaveforge/relations.json");
  assert.ok(first.written.includes(path));

  // An edge added by hand, in the file the mirror writes.
  const edited = `${(await fs.readText(path)).trim()}\n`;
  await fs.writeFile(path, edited.replace("]", '  { "id": "r2" }\n]'));

  const second = await mirrorWorkspace(
    snapshot({ relations: [{ id: "r1" } as never] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );

  assert.deepEqual(second.heldBack, [path]);
  assert.match((await fs.readText(path)) ?? "", /r2/, "the hand-added edge survives the sync");
});

test("the mirror never reaches into a strokes folder", async () => {
  const fs = new MemoryWorkspaceFs();
  // A page of somebody's handwriting beside its note, written by the ink store
  // rather than by the mirror -- which is the whole reason this holds.
  const inkDir = at("notes/method.ink");
  const inkPath = `${inkDir}/01JCHUNK0000000000000000.inkb`;
  await fs.mkdirp(inkDir);
  await fs.writeFile(inkPath, new Uint8Array([1, 2, 3]));

  const first = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method")] }), fs, {
    project: THESIS,
  });
  assert.deepEqual(first.written.filter((path) => path.startsWith(inkDir)), []);

  // The note goes; the strokes stay. A chunk is never in `previousPaths`, so a
  // mirror run cannot name it as one of its own departed files.
  const second = await mirrorWorkspace(snapshot(), fs, {
    project: THESIS,
    previousPaths: first.written,
  });
  assert.deepEqual(second.removed.filter((path) => path.startsWith(inkDir)), []);
  assert.ok(second.removed.includes(at("notes/method.note.md")));
  assert.notEqual(await fs.stat(inkPath), null);
});

test("the root README, rewritten by another project's mirror, is not held back", async () => {
  const fs = new MemoryWorkspaceFs();
  const other: WorkspaceProject = { id: "407c3746-13be-4230-bdfa-47c065d7c189", name: "Offline Trial" };
  const first = await mirrorWorkspace(snapshot(), fs, { project: THESIS });
  await mirrorWorkspace(snapshot({ collectedAt: "2026-08-06T00:00:00.000Z" }), fs, { project: other });

  const second = await mirrorWorkspace(snapshot({ collectedAt: "2026-08-07T00:00:00.000Z" }), fs, {
    project: THESIS,
    previousPaths: first.written,
    base: first.mirrored,
  });

  assert.deepEqual(second.heldBack, []);
  // Only the export time differs, so it is not rewritten either.
  assert.ok(!second.written.includes("README.md"));
});

/** Counts the reads the mirror makes per path. */
class CountingFs extends MemoryWorkspaceFs {
  stats = new Map<string, number>();
  reads = new Map<string, number>();
  override async stat(path: string) {
    this.stats.set(path, (this.stats.get(path) ?? 0) + 1);
    return super.stat(path);
  }
  override async readText(path: string) {
    this.reads.set(path, (this.reads.get(path) ?? 0) + 1);
    return super.readText(path);
  }
  reset() {
    this.stats.clear();
    this.reads.clear();
  }
}

test("an unchanged file costs one read and no stat (06-03)", async () => {
  const fs = new CountingFs();
  const input = snapshot({ vaultPages: [note("n1", "Method", "Body")] });
  await mirrorWorkspace(input, fs, { project: THESIS });
  fs.reset();

  const second = await mirrorWorkspace(input, fs, { project: THESIS });

  const path = at("notes/method.note.md");
  assert.deepEqual(second.written, []);
  assert.equal(fs.stats.get(path) ?? 0, 0);
  assert.equal(fs.reads.get(path), 1);
});

test("a reader's edit is held back on the one read it took to see it (06-03)", async () => {
  const fs = new CountingFs();
  const first = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method", "One")] }), fs, {
    project: THESIS,
  });
  const path = at("notes/method.note.md");
  const edited = `${await fs.readText(path)}\nThe reader's line.\n`;
  await fs.writeFile(path, edited);
  fs.reset();

  const second = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method", "Two")] }), fs, {
    project: THESIS,
    previousPaths: first.written,
    base: first.mirrored,
  });

  assert.deepEqual(second.heldBack, [path]);
  assert.equal(await fs.readText(path), edited);
  assert.equal(fs.stats.get(path) ?? 0, 0);
  assert.equal(fs.reads.get(path), 2, "one by the mirror, one by this assertion");
});

test("a file that is gone, or cannot be read, is written (06-03)", async () => {
  const fs = new MemoryWorkspaceFs();
  const input = snapshot({ vaultPages: [note("n1", "Method", "Body")] });
  const first = await mirrorWorkspace(input, fs, { project: THESIS });
  const path = at("notes/method.note.md");
  await fs.remove(path);

  const second = await mirrorWorkspace(input, fs, {
    project: THESIS,
    previousPaths: first.written,
    base: first.mirrored,
  });

  assert.ok(second.written.includes(path));
  assert.ok((await fs.readText(path)).includes("Body"));
});

test("held-back files preserve prior mirrored digest and omit unwritten note bases", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One"), note("n2", "Unchanged", "Stay")] }),
    fs,
    { project: THESIS },
  );
  const heldPath = at("notes/method.note.md");
  const unchangedPath = at("notes/unchanged.note.md");
  await fs.writeFile(heldPath, `${await fs.readText(heldPath)}\nReader edit.\n`);

  const second = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "App edit"), note("n2", "Unchanged", "Stay")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );

  assert.deepEqual(second.heldBack, [heldPath]);
  assert.equal(second.mirrored[heldPath], first.mirrored[heldPath], "held-back path must keep prior agreed digest");
  assert.equal(heldPath in second.bases, false, "unwritten content must not corrupt 3-way merge base");
  assert.ok(unchangedPath in second.mirrored);
  assert.ok(unchangedPath in second.bases);
});

test("unimported reader edits survive a third mirror run using the second run's mirrored base", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One"), note("n2", "Departed", "Soon gone")] }),
    fs,
    { project: THESIS },
  );
  const heldPath = at("notes/method.note.md");
  const departedPath = at("notes/departed.note.md");
  await fs.writeFile(heldPath, `${await fs.readText(heldPath)}\nReader edit.\n`);
  await fs.writeFile(departedPath, `${await fs.readText(departedPath)}\nReader note on departed.\n`);

  const second = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "App edit 2")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );
  assert.deepEqual(second.heldBack, [heldPath, departedPath]);
  assert.equal(second.mirrored[heldPath], first.mirrored[heldPath]);
  assert.equal(second.mirrored[departedPath], first.mirrored[departedPath]);

  const third = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "App edit 3")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: second.mirrored },
  );
  assert.deepEqual(third.heldBack, [heldPath, departedPath]);
  assert.equal(third.mirrored[heldPath], first.mirrored[heldPath]);
  assert.equal(third.mirrored[departedPath], first.mirrored[departedPath]);
  assert.match(await fs.readText(heldPath), /Reader edit\./);
  assert.match(await fs.readText(departedPath), /Reader note on departed\./);
});

test("a concurrent writeTextIf rejection keeps the prior mirrored digest and omits bases", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "One")] }),
    fs,
    { project: THESIS },
  );
  const path = at("notes/method.note.md");
  const origReadText = fs.readText.bind(fs);
  fs.readText = async (p: string) => {
    const text = await origReadText(p);
    if (p === path) await fs.writeFile(path, "concurrent external edit");
    return text;
  };

  const second = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "Two")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: first.mirrored },
  );

  assert.deepEqual(second.heldBack, [path]);
  assert.equal(second.mirrored[path], first.mirrored[path]);
  assert.equal(path in second.bases, false);

  fs.readText = origReadText;
  const third = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method", "Three")] }),
    fs,
    { project: THESIS, previousPaths: first.written, base: second.mirrored },
  );
  assert.deepEqual(third.heldBack, [path]);
  assert.equal(await fs.readText(path), "concurrent external edit");
});

test("a failed fs.remove does not report the path as removed", async () => {
  const fs = new MemoryWorkspaceFs();
  const first = await mirrorWorkspace(
    snapshot({ vaultPages: [note("n1", "Method"), note("n2", "Locked")] }),
    fs,
    { project: THESIS },
  );
  const lockedPath = at("notes/locked.note.md");
  const origRemove = fs.remove.bind(fs);
  fs.remove = async (p: string, opts?: { recursive?: boolean }) => {
    if (p === lockedPath) throw new Error("EBUSY");
    return origRemove(p, opts);
  };

  const second = await mirrorWorkspace(snapshot({ vaultPages: [note("n1", "Method")] }), fs, {
    project: THESIS,
    previousPaths: first.written,
  });

  assert.equal(second.removed.includes(lockedPath), false);
});

test("mirrorWorkspace deduplicates mkdirp per directory and batches pre-reads", async () => {
  const fs = new CountingFs();
  const mkdirCounts = new Map<string, number>();
  const origMkdirp = fs.mkdirp.bind(fs);
  fs.mkdirp = async (dir: string) => {
    mkdirCounts.set(dir, (mkdirCounts.get(dir) ?? 0) + 1);
    return origMkdirp(dir);
  };
  let inFlightReads = 0;
  let maxInFlightReads = 0;
  const origReadText = fs.readText.bind(fs);
  fs.readText = async (p: string) => {
    inFlightReads += 1;
    maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
    try {
      await Promise.resolve();
      return await origReadText(p);
    } finally {
      inFlightReads -= 1;
    }
  };

  const pages = Array.from({ length: 10 }, (_, i) => note(`n${i}`, `Note ${i}`, `Body ${i}`));
  const result = await mirrorWorkspace(snapshot({ vaultPages: pages }), fs, { project: THESIS });

  assert.equal(result.written.filter((p) => p.includes("/notes/")).length, 10);
  assert.equal(mkdirCounts.get(at("notes")), 1, "notes directory should only be created once");
  assert.ok(maxInFlightReads > 1, "target file reads should run in parallel batches");
});
