import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { Milestone } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore } from "@/lib/rust-core";
import { FileMilestoneRepository, hasBadDate, type FeedItem } from "../file-milestone-repo";
import { rememberItemIds } from "@/backend/providers/files/legacy-item-ids";

before(loadTestCore);

function milestone(over: Partial<Milestone> = {}): Milestone {
  return {
    id: "ms-1",
    title: "Submit draft",
    status: "planned",
    targetDate: "2026-12-01",
    dependencies: [],
    compute: [],
    createdAt: "2026-11-01T00:00:00Z",
    ...over,
  };
}

function setup() {
  const fs = new MemoryWorkspaceFs();
  const published: FeedItem[][] = [];
  const repo = new FileMilestoneRepository(fs, "thesis", async (items) => {
    published.push(items);
  });
  return { fs, repo, published };
}

async function files(fs: MemoryWorkspaceFs): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of fs.walk("")) out.push(entry.path);
  return out.sort();
}

test("a saved milestone reads back unchanged", async () => {
  const { repo } = setup();
  const saved = milestone({ description: "Chapters 1 to 3." });
  await repo.save(saved);
  assert.deepEqual(await repo.getById("ms-1"), saved);
  assert.deepEqual(await repo.list(), [saved]);
});

test("dependencies and compute needs read back as objects, not JSON text", async () => {
  const { repo } = setup();
  const saved = milestone({
    dependencies: [
      { kind: "paper", label: "On-Policy Distillation: \"quotes\", commas", refId: "edd3050c" },
      { kind: "external", label: "Cluster account" },
    ],
    compute: [{ resource: "A100", count: 4, hours: 200 }],
  });
  await repo.save(saved);
  assert.deepEqual(await repo.getById("ms-1"), saved);
});

test("a list item that is not a JSON object is dropped, not passed on as text", async () => {
  const { fs, repo } = setup();
  await repo.save(milestone());
  const [path] = await files(fs);
  const text = (await fs.readText(path ?? "")) ?? "";
  await fs.writeFile(path ?? "", text.replace("---\n", '---\ndependencies: [not json, "{\\"kind\\":\\"external\\",\\"label\\":\\"Ok\\"}"]\n'));
  assert.deepEqual((await repo.getById("ms-1"))?.dependencies, [{ kind: "external", label: "Ok" }]);
});

test("dependencies and compute survive a save, and an unreadable item is dropped", async () => {
  const { fs, repo } = setup();
  const saved = milestone({
    dependencies: [{ kind: "milestone", label: 'Say "hi", then go' }, { kind: "paper", refId: "p-1" }],
    compute: [{ resource: "A100", count: 2, hours: 80, notes: "sweep β ∈ {1,2}" }],
  });
  await repo.save(saved);
  assert.deepEqual(await repo.getById("ms-1"), saved);
  const [path] = await files(fs);
  const text = await fs.readText(path!);
  await fs.writeFile(path!, text.replace("compute: [", 'compute: ["not json", '));
  assert.deepEqual((await repo.getById("ms-1"))?.compute, saved.compute);
});

test("milestone_change_publishes_feed: every save and delete publishes the whole feed", async () => {
  const { repo, published } = setup();
  await repo.save(milestone());
  await repo.save(milestone({ status: "done" }));
  await repo.delete("ms-1");
  assert.equal(published.length, 3);
  assert.equal(published[1]?.[0]?.status, "done");
  assert.deepEqual(published[2], []);
});

test("F97-P2-24: a deleted milestone moves to .weaveforge/trash/<day>/, never unlinked", async () => {
  const { fs, repo } = setup();
  await repo.save(milestone());
  const [path] = await files(fs);
  await repo.delete("ms-1");
  const after = await files(fs);
  assert.equal(after.length, 1);
  const [trashed] = after;
  assert.match(trashed ?? "", /^\.weaveforge\/trash\/\d{4}-\d{2}-\d{2}\//);
  assert.ok(trashed?.endsWith(path ?? "missing"), trashed);
  assert.equal(await repo.getById("ms-1"), null);
  // A second delete of the same name the same day takes a free name, not the first one.
  await repo.save(milestone());
  await repo.delete("ms-1");
  assert.equal((await files(fs)).length, 2);
});

test("F97-P2-23: one unreadable milestone file is skipped and reported; the rest still list", async () => {
  const { fs, repo } = setup();
  await repo.save(milestone({ id: "ms-1", title: "One" }));
  await repo.save(milestone({ id: "ms-2", title: "Two" }));
  await repo.save(milestone({ id: "ms-3", title: "Three" }));
  const bad = (await files(fs)).find((p) => p.includes("Two"));
  assert.ok(bad);
  const readText = fs.readText.bind(fs);
  fs.readText = async (path: string) => {
    if (path === bad) throw new Error("EACCES");
    return readText(path);
  };
  const warned: unknown[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args);
  try {
    const listed = (await repo.list()).map((m) => m.id).sort();
    assert.deepEqual(listed, ["ms-1", "ms-3"]);
    assert.equal(warned.length, 1);
  } finally {
    console.warn = warn;
  }
});

test("no_milestones_valid_calendar: an empty folder lists nothing and publishes an empty feed", async () => {
  const { repo, published } = setup();
  assert.deepEqual(await repo.list(), []);
  await repo.delete("missing");
  assert.deepEqual(published, [[]]);
});

test("a file with only `due` reads its date from `due`; `target-date` wins over it", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(
    "thesis/plan/a--x.milestone.md",
    "---\nweaveforge-id: ms-a\nweaveforge-type: milestone\ntitle: A\ndue: 2026-10-10\n---\n",
  );
  await fs.writeFile(
    "thesis/plan/b--y.milestone.md",
    "---\nweaveforge-id: ms-b\nweaveforge-type: milestone\ntitle: B\ndue: 2026-10-10\ntarget-date: 2026-11-11\n---\n",
  );
  assert.equal((await repo.getById("ms-a"))?.targetDate, "2026-10-10");
  assert.equal((await repo.getById("ms-b"))?.targetDate, "2026-11-11");
});

test("invalid_due_date: badge, left out of the feed, file not changed", async () => {
  const { fs, repo, published } = setup();
  const path = "thesis/plan/bad--z.milestone.md";
  const text = "---\nweaveforge-id: ms-bad\nweaveforge-type: milestone\ntitle: Bad\ndue: 2026-02-30\n---\n";
  await fs.writeFile(path, text);
  const bad = await repo.getById("ms-bad");
  assert.ok(bad && hasBadDate(bad));
  await repo.save(milestone());
  const feed = published.at(-1) ?? [];
  assert.equal(feed.find((item) => item.id === "ms-bad")?.targetDate, undefined);
  assert.equal(await fs.readText(path), text);
});

test("filters by status and title, case-insensitively", async () => {
  const { repo } = setup();
  await repo.save(milestone());
  await repo.save(milestone({ id: "ms-2", title: "Defend", status: "done" }));
  assert.deepEqual((await repo.list({ status: "done" })).map((m) => m.id), ["ms-2"]);
  assert.deepEqual((await repo.list({ titleContains: "SUBMIT" })).map((m) => m.id), ["ms-1"]);
});

test("a save keeps fields it does not own and the path it was found at", async () => {
  const { fs, repo } = setup();
  const path = "thesis/plan/old-name--q.milestone.md";
  await fs.writeFile(path, "---\nweaveforge-id: ms-1\nweaveforge-type: milestone\ntitle: Old\ncolour: red\n---\nbody\n");
  await repo.save(milestone({ title: "New" }));
  assert.deepEqual(await files(fs), [path]);
  assert.match(await fs.readText(path), /colour: red/);
  assert.equal((await repo.getById("ms-1"))?.title, "New");
});

test("a file changed between read and write is not overwritten", async () => {
  const { fs, repo } = setup();
  await repo.save(milestone());
  const [path] = await files(fs);
  const real = fs.writeTextIf.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    await fs.writeFile(p, "---\nweaveforge-id: ms-1\nweaveforge-type: milestone\ntitle: Theirs\n---\n");
    return real(p, text, expected);
  };
  await assert.rejects(repo.save(milestone({ title: "Mine" })));
  assert.match(await fs.readText(path ?? ""), /Theirs/);
});

test("a filesystem without a checked write refuses the save rather than overwrite unchecked", async () => {
  const { fs, repo } = setup();
  await repo.save(milestone());
  const [path] = await files(fs);
  const before = await fs.readText(path ?? "");
  (fs as { writeTextIf?: unknown }).writeTextIf = undefined;
  await assert.rejects(repo.save(milestone({ title: "Mine" })));
  assert.equal(await fs.readText(path ?? ""), before);
});

test("non-milestone files in the plan folder are ignored", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/plan/readme.md", "# Plan\n");
  await fs.writeFile("thesis/plan/n--a.note.md", "---\nweaveforge-id: n\nweaveforge-type: note\n---\n");
  assert.deepEqual(await repo.list(), []);
});

test("add: builds the milestone with planned status, a trimmed title and a new id, and saves it", async () => {
  const { repo, published } = setup();
  const made = await repo.add({ title: "  Draft chapter 2 " });
  assert.equal(made.title, "Draft chapter 2");
  assert.equal(made.status, "planned");
  assert.equal(made.id, "thesis/plan/Draft chapter 2.milestone.md");
  assert.deepEqual(await repo.getById(made.id), made);
  assert.equal(published.at(-1)?.[0]?.title, "Draft chapter 2");
});

test("add: a new milestone has no weaveforge-id line, its file is named by title, and a fresh repo reloads it", async () => {
  const { fs, repo } = setup();
  const made = await repo.add({ title: "Submit draft" });
  assert.deepEqual(await files(fs), ["thesis/plan/Submit draft.milestone.md"]);
  assert.equal(made.id, "thesis/plan/Submit draft.milestone.md");
  const text = await fs.readText(made.id);
  assert.doesNotMatch(text, /weaveforge-id/);
  const reloaded = new FileMilestoneRepository(fs, "thesis");
  assert.deepEqual(await reloaded.getById(made.id), made);
});

test("add: a title whose file name is taken, ignoring case, takes the next free ` N` name", async () => {
  const { fs, repo } = setup();
  const first = await repo.add({ title: "Submit draft" });
  const second = await repo.add({ title: "Submit draft" });
  const third = await repo.add({ title: "SUBMIT DRAFT" });
  assert.equal(first.id, "thesis/plan/Submit draft.milestone.md");
  assert.equal(second.id, "thesis/plan/Submit draft 2.milestone.md");
  assert.equal(third.id, "thesis/plan/SUBMIT DRAFT 3.milestone.md");
  assert.deepEqual(await files(fs), [first.id, second.id, third.id].sort());
  assert.equal(await repo.getById(second.id).then((m) => m?.title), "Submit draft");
});

test("a legacy stamped milestone file loads by its weaveforge-id and keeps the stamp on save", async () => {
  const { fs, repo } = setup();
  const path = "thesis/plan/Legacy--ab12cd.milestone.md";
  await fs.writeFile(path, "---\nweaveforge-id: ms-legacy\nweaveforge-type: milestone\ntitle: Legacy\nstatus: planned\n---\n");
  const found = await repo.getById("ms-legacy");
  assert.equal(found?.title, "Legacy");
  await repo.save({ ...found!, status: "done" });
  const text = await fs.readText(path);
  assert.match(text, /weaveforge-id: ms-legacy/);
  assert.equal((await repo.getById("ms-legacy"))?.status, "done");
  assert.deepEqual(await files(fs), [path]);
});

test("add: refuses an empty title and a target date that is not a calendar day, saving nothing", async () => {
  const { repo, fs } = setup();
  await assert.rejects(repo.add({ title: "   " }), /Milestone title is required\./);
  await assert.rejects(repo.add({ title: "Bad", targetDate: "2026-02-30" }), /Target date must be yyyy-mm-dd\./);
  assert.deepEqual(await files(fs), []);
});

test("setStatus: changes only the status", async () => {
  const { repo } = setup();
  await repo.save(milestone());
  const changed = await repo.setStatus("ms-1", "done");
  assert.deepEqual(changed, { ...milestone(), status: "done" });
  assert.deepEqual(await repo.getById("ms-1"), changed);
});

test("update: applies the present fields and an empty targetDate clears the date", async () => {
  const { repo } = setup();
  await repo.save(milestone());
  const renamed = await repo.update("ms-1", { title: " Submit thesis " });
  assert.equal(renamed.title, "Submit thesis");
  assert.equal(renamed.targetDate, "2026-12-01");
  const cleared = await repo.update("ms-1", { targetDate: "" });
  assert.equal(cleared.targetDate, undefined);
});

test("update: an empty title is refused and the stored milestone is unchanged", async () => {
  const { repo } = setup();
  await repo.save(milestone());
  await assert.rejects(repo.update("ms-1", { title: "  " }), /Milestone title is required\./);
  assert.equal((await repo.getById("ms-1"))?.title, "Submit draft");
});

test("setStatus: an unknown status is refused and the stored milestone is unchanged", async () => {
  const { repo } = setup();
  await repo.save(milestone());
  await assert.rejects(repo.setStatus("ms-1", "bogus" as never), /Unknown milestone status/);
  assert.equal((await repo.getById("ms-1"))?.status, "planned");
});

test("remove: moves the milestone to the trash like delete", async () => {
  const { repo, fs } = setup();
  await repo.save(milestone());
  await repo.remove("ms-1");
  assert.equal(await repo.getById("ms-1"), null);
  assert.ok((await files(fs)).some((path) => path.includes(".weaveforge/trash/")));
});

test("a file that appears at the trash name during a delete is kept beside the trashed milestone", async () => {
  const { repo, fs } = setup();
  await repo.save(milestone());
  const [source] = await files(fs);
  assert.ok(source);
  const mine = await fs.readText(source);
  // Another delete lands on the first free trash name after this one looked.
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
  await repo.delete("ms-1");
  const all = await files(fs);
  assert.equal(all.length, 2, all.join());
  const texts = await Promise.all(all.map((p) => fs.readText(p)));
  assert.deepEqual(texts.sort(), [mine, "the other delete"].sort());
});

test("0.9.8: a milestone file with no weaveforge-id is the milestone at its path and stays id-less when saved", async () => {
  const { fs, repo } = setup();
  const path = "thesis/plan/Defend.milestone.md";
  await fs.writeFile(path, "---\nstatus: in_progress\nnote: mine\n---\nPrepare slides\n");
  await fs.writeFile("thesis/plan/Other.milestone.md", "---\nweaveforge-type: paper\n---\n");
  const [found] = await repo.list();
  assert.equal((await repo.list()).length, 1);
  assert.equal(found!.id, path);
  assert.equal(found!.title, "Defend");
  assert.equal(found!.status, "in_progress");
  await repo.save({ ...found!, status: "done" });
  const text = await fs.readText(path);
  assert.doesNotMatch(text, /weaveforge-id/);
  assert.match(text, /note: mine/);
  assert.equal((await repo.getById(path))?.status, "done");
});

test("a milestone whose id was dropped is found and saved by its old id, never duplicated", async () => {
  const { fs, repo } = setup();
  const path = "thesis/plan/Submit draft.milestone.md";
  await fs.writeFile(path, '---\nweaveforge-type: milestone\ntitle: Submit draft\nstatus: planned\ntarget-date: "2026-12-01"\ncreated-at: "2026-11-01T00:00:00Z"\n---\n');
  rememberItemIds({ "ms-old": path });
  assert.equal((await repo.getById("ms-old"))?.id, path);
  await repo.save(milestone({ id: "ms-old", status: "done" }));
  assert.deepEqual((await files(fs)).filter((f) => f.endsWith(".milestone.md")), [path]);
  assert.doesNotMatch(await fs.readText(path), /weaveforge-id/);
  assert.equal((await repo.getById(path))?.status, "done");
});
