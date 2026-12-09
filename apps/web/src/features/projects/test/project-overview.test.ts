import assert from "node:assert/strict";
import { before, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { loadTestCore } from "@/lib/test/load-test-core";

import {
  groupByDay,
  kindOf,
  loadOverview,
  planProgress,
  titleOf,
  type ActivityItem,
} from "../application/project-overview";
import { projectColour, projectTint } from "../application/project-colour";

before(async () => {
  await loadTestCore();
});

test("kindOf: papers, notes and runs by folder and suffix", () => {
  assert.equal(kindOf("papers/Attention.paper.md"), "paper");
  assert.equal(kindOf("papers/sub/X.paper.md"), "paper");
  assert.equal(kindOf("notes/Ideas.md"), "note");
  assert.equal(kindOf("notes/deep/Old.note.md"), "note");
  assert.equal(kindOf("experiments/run-a--abc123.experiment.md"), "run");
  // Wrong folder, other files, ink stroke folders and conflict copies are not items.
  assert.equal(kindOf("notes/X.paper.md"), null);
  assert.equal(kindOf("plan/M.milestone.md"), null);
  assert.equal(kindOf("notes/Ideas.ink/page-1.md"), null);
  assert.equal(kindOf("notes/a.png"), null);
  assert.equal(kindOf("Readme.md"), null);
});

test("titleOf drops suffixes and a run's id", () => {
  assert.equal(titleOf("P/papers/Attention.paper.md"), "Attention");
  assert.equal(titleOf("P/notes/Ideas.md"), "Ideas");
  assert.equal(titleOf("P/notes/Old.note.md"), "Old");
  assert.equal(titleOf("P/experiments/lr-sweep--k3j9.experiment.md"), "lr-sweep");
});

test("planProgress: done/total and earliest open milestone, undated last", () => {
  const p = planProgress([
    { title: "Draft", status: "done", targetDate: "2026-01-01" },
    { title: "Undated", status: "planned" },
    { title: "Late", status: "in_progress", targetDate: "2026-03-01" },
    { title: "Soon", status: "blocked", targetDate: "2026-02-01" },
  ]);
  assert.deepEqual(p, { done: 1, total: 4, next: { title: "Soon", due: "2026-02-01" } });
  assert.deepEqual(planProgress([{ title: "A", status: "planned" }]), { done: 0, total: 1, next: { title: "A" } });
  assert.deepEqual(planProgress([]), { done: 0, total: 0 });
  assert.deepEqual(planProgress([{ title: "A", status: "done" }]), { done: 1, total: 1 });
});

const item = (title: string, modifiedAt: string): ActivityItem => ({ kind: "note", path: title, title, modifiedAt, projectId: "P" });

test("groupByDay: today, yesterday, this week; older dropped; capped", () => {
  const now = new Date(2026, 11, 9, 15, 0);
  const at = (d: number, h = 10) => new Date(2026, 11, d, h).toISOString();
  const groups = groupByDay([item("old", at(1)), item("y", at(8)), item("t1", at(9, 9)), item("t2", at(9, 14)), item("w", at(4))], now);
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((i) => i.title)]),
    [
      ["Today", ["t2", "t1"]],
      ["Yesterday", ["y"]],
      ["This week", ["w"]],
    ],
  );
  assert.equal(groupByDay([item("t1", at(9)), item("t2", at(9))], now, 1)[0]!.items.length, 1);
  assert.deepEqual(groupByDay([item("bad", "not a date")], now), []);
});

test("projectTint and projectColour: tones, hex, none", () => {
  assert.deepEqual(projectTint("3"), { tone: "3" });
  assert.deepEqual(projectTint(undefined), {});
  assert.deepEqual(projectTint("red"), {});
  const custom = projectTint("#7c9885");
  assert.equal(custom.tone, "custom");
  assert.equal((custom.style as Record<string, string>)["--status-chip"], "#7c9885");
  assert.equal(projectColour("5"), "var(--tag-5-chip, var(--accent))");
  assert.equal(projectColour("#abc"), "#abc");
  assert.equal(projectColour(undefined), undefined);
  assert.equal(projectColour("7"), undefined);
});

test("loadOverview counts items, reads open keys and plan progress", async () => {
  let tick = 0;
  const fs = new MemoryWorkspaceFs(() => new Date(Date.UTC(2026, 11, 9, 0, tick++)).toISOString());
  await fs.writeFile("P/papers/A.paper.md", "---\nid: paper-a\ntitle: A\n---\n");
  await fs.writeFile("P/notes/N.md", "---\nweaveforge-id: note-n\n---\nbody");
  await fs.writeFile("P/notes/Bare.md", "no frontmatter");
  await fs.writeFile("P/notes/N.ink/strokes.inkb", "x");
  await fs.writeFile("P/experiments/sweep--k1.experiment.md", "---\nname: sweep\n---\n");
  await fs.writeFile("Other/notes/X.md", "other project");
  const o = await loadOverview(fs, { id: "P" });
  assert.deepEqual(o.counts, { paper: 1, note: 2, run: 1 });
  assert.deepEqual(o.recent.map((r) => r.title), ["sweep", "Bare", "N", "A"]);
  const byTitle = Object.fromEntries(o.recent.map((r) => [r.title, r.openKey]));
  assert.equal(byTitle.N, "vault_page:note-n");
  assert.equal(byTitle.Bare, "vault_page:P/notes/Bare.md");
  assert.equal(byTitle.sweep, undefined);
  assert.match(byTitle.A ?? "", /^paper:/);
  assert.deepEqual([o.done, o.total, o.next], [0, 0, undefined]);
});

test("loadOverview on an empty project folder", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("Empty");
  const o = await loadOverview(fs, { id: "Empty" });
  assert.deepEqual(o.counts, { paper: 0, note: 0, run: 0 });
  assert.deepEqual(o.recent, []);
});
