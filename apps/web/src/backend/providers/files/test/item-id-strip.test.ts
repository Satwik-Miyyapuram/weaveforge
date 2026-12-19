import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { FileNoteRepository } from "@/features/notes/infrastructure/file-note-repo";
import { recordLegacyIds } from "@/features/papers/infrastructure/paper-id-map";
import { markerPath as paperStripMarkerPath } from "@/features/papers/infrastructure/paper-id-strip";
import { gateUntilItemIdsStripped, itemIdMapPath, itemStripMarkerPath, legacyItemIds, readItemIdMap, stripItemIds } from "../item-id-strip";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";
const P = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";
const N = "33333333-3333-4333-8333-333333333333";
const L = "44444444-4444-4444-8444-444444444444";
const PAPER = "55555555-5555-4555-8555-555555555555";

const PARENT_LIST = `${ROOT}/reading-lists/distillation.list.md`;
const CHILD_LIST = `${ROOT}/reading-lists/distillation/agents.list.md`;
const NOTE = `${ROOT}/notes/idea.note.md`;
const LOG = `${ROOT}/logbook/2026/10/2026-10-10--abc123.log.md`;
const PAPER_FILE = `${ROOT}/papers/alpha.paper.md`;

function file(id: string | null, type: string, extra = "", body = "body\n"): string {
  return `---\n${id ? `weaveforge-id: ${id}\n` : ""}weaveforge-type: ${type}\ntitle: T\n${extra}---\n${body}`;
}

/** A folder whose paper pass has finished, unless `papersDone` is false. */
async function fsWith(files: Record<string, string>, papersDone = true): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  if (papersDone) await fs.writeFile(paperStripMarkerPath(ROOT), "{}\n");
  for (const [path, text] of Object.entries(files)) await fs.writeFile(path, text);
  return fs;
}

const noInk = async (): Promise<boolean> => false;

test("drops the id line of every item kind, keeps its type, and writes the marker", async () => {
  const files = {
    [NOTE]: file(N, "vault_page"),
    [LOG]: file(L, "log_entry", "links: []\n"),
    [PARENT_LIST]: file(P, "reading_list"),
    [`${ROOT}/report/intro.report.md`]: file("66666666-6666-4666-8666-666666666666", "report_section"),
    [`${ROOT}/plan/Submit.milestone.md`]: file("77777777-7777-4777-8777-777777777777", "milestone"),
    [`${ROOT}/experiments/run.experiment.md`]: file("88888888-8888-4888-8888-888888888888", "experiment"),
  };
  const fs = await fsWith(files);
  const result = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(result.status, "done");
  assert.equal(result.stripped, 6);
  for (const path of Object.keys(files)) {
    const text = await fs.readText(path);
    assert.doesNotMatch(text, /weaveforge-id/, path);
    assert.match(text, /^weaveforge-type: /m, path);
  }
  assert.ok(await fs.stat(itemStripMarkerPath(ROOT)));
  assert.equal((await readItemIdMap(fs, ROOT))[N], NOTE);
});

test("a parent named by an old id now names the parent's path", async () => {
  const fs = await fsWith({
    [PARENT_LIST]: file(P, "reading_list"),
    [CHILD_LIST]: file(C, "reading_list", `parent: "${P}"\n`),
    [NOTE]: file(N, "vault_page", `parent: ${P}\n`),
  });
  await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  const child = await fs.readText(CHILD_LIST);
  assert.match(child, new RegExp(`^parent: ${JSON.stringify(PARENT_LIST).replace(/[/.]/g, "\\$&")}$`, "m"));
  assert.doesNotMatch(child, /weaveforge-id/);
  // A note's parent is not a list, but an id that is no one's in the map is still rewritten only when known.
  assert.match(await fs.readText(NOTE), new RegExp(`^parent: "${PARENT_LIST}"$`, "m"));
});

test("an item already without an id gets its stale parent rewritten too", async () => {
  const fs = await fsWith({
    [PARENT_LIST]: file(P, "reading_list"),
    [CHILD_LIST]: file(null, "reading_list", `parent: "${P}"\n`),
  });
  await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.match(await fs.readText(CHILD_LIST), new RegExp(`^parent: "${PARENT_LIST}"$`, "m"));
});

test("links naming old item or paper ids now name paths; other values stay", async () => {
  const fs = await fsWith({
    [NOTE]: file(N, "vault_page"),
    [LOG]: file(L, "log_entry", `links: [{"kind":"vault_page","id":"${N}"},{"kind":"paper","id":"${PAPER}"},{"kind":"paper","id":"gone"}]\n`),
  });
  await recordLegacyIds(fs, ROOT, { [PAPER]: PAPER_FILE });
  await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  const line = /^links: (.*)$/m.exec(await fs.readText(LOG))![1]!;
  assert.deepEqual(JSON.parse(line), [
    { kind: "vault_page", id: NOTE },
    { kind: "paper", id: PAPER_FILE },
    { kind: "paper", id: "gone" },
  ]);
});

test("a milestone dependency naming an old id inside its JSON string now names the path", async () => {
  const milestone = `${ROOT}/plan/Submit.milestone.md`;
  const deps = [JSON.stringify({ kind: "paper", refId: PAPER }), JSON.stringify({ kind: "vault_page", refId: N }), JSON.stringify({ kind: "paper", refId: "gone" })];
  const fs = await fsWith({
    [NOTE]: file(N, "vault_page"),
    [milestone]: file("77777777-7777-4777-8777-777777777777", "milestone", `dependencies: ${JSON.stringify(deps)}
`),
  });
  await recordLegacyIds(fs, ROOT, { [PAPER]: PAPER_FILE });
  await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  const line = /^dependencies: (.*)$/m.exec(await fs.readText(milestone))![1]!;
  assert.deepEqual((JSON.parse(line) as string[]).map((d) => JSON.parse(d)), [
    { kind: "paper", refId: PAPER_FILE },
    { kind: "vault_page", refId: NOTE },
    { kind: "paper", refId: "gone" },
  ]);
});

test("a gate runs its before hook first, so the paper map is known to the rewrite", async () => {
  const raw = await fsWith({ [LOG]: file(L, "log_entry", `links: [{"kind":"paper","id":"${PAPER}"}]
`) });
  const fs = gateUntilItemIdsStripped(raw, () => ROOT, {
    inkUncopied: noInk,
    before: () => recordLegacyIds(raw, ROOT, { [PAPER]: PAPER_FILE }),
  });
  assert.match(await fs.readText(LOG), new RegExp(`"id":"${PAPER_FILE.replace(/[/.]/g, "\$&")}"`));
});

test("conflict copies, duplicate ids and paper files keep their id lines; the marker is still written", async () => {
  const copy = `${ROOT}/notes/idea.note (conflict).md`;
  const dupA = `${ROOT}/notes/a.note.md`;
  const dupB = `${ROOT}/notes/b.note.md`;
  const fs = await fsWith({
    [copy]: file(N, "vault_page"),
    [`${ROOT}/notes/other.note.md`]: file(null, "vault_page", `conflictOf: ${N}\nweaveforge-id: ${C}\n`),
    [dupA]: file(L, "vault_page"),
    [dupB]: file(L, "vault_page"),
    [PAPER_FILE]: file(PAPER, "paper"),
  });
  const result = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(result.status, "done");
  assert.equal(result.stripped, 0);
  for (const path of [copy, dupA, dupB, PAPER_FILE, `${ROOT}/notes/other.note.md`]) {
    assert.match(await fs.readText(path), /weaveforge-id/, path);
  }
  assert.deepEqual([...result.skipped].sort(), [dupA, dupB].sort());
});

test("a note whose legacy ink is not copied yet keeps its id, and the pass runs again next time", async () => {
  const fs = await fsWith({ [NOTE]: file(N, "vault_page"), [LOG]: file(L, "log_entry") });
  let uncopied = true;
  const first = await stripItemIds({ fs, root: ROOT, inkUncopied: async (id: string) => id === N && uncopied });
  assert.equal(first.status, "incomplete");
  assert.deepEqual(first.deferred, [NOTE]);
  assert.match(await fs.readText(NOTE), /weaveforge-id/);
  assert.doesNotMatch(await fs.readText(LOG), /weaveforge-id/);
  assert.equal(await fs.stat(itemStripMarkerPath(ROOT)), null);

  uncopied = false;
  const second = await stripItemIds({ fs, root: ROOT, inkUncopied: async (id: string) => id === N && uncopied });
  assert.equal(second.status, "done");
  assert.doesNotMatch(await fs.readText(NOTE), /weaveforge-id/);
});

test("a failed write leaves that item stamped, maps it first, and the next run finishes", async () => {
  const fs = await fsWith({ [PARENT_LIST]: file(P, "reading_list"), [CHILD_LIST]: file(C, "reading_list", `parent: "${P}"\n`) });
  const realWrite = fs.writeTextIf.bind(fs);
  let fail = true;
  fs.writeTextIf = async (path: string, text: string, expected: string | null) => {
    if (fail && path === PARENT_LIST) throw new Error("disk full");
    return realWrite(path, text, expected);
  };
  const first = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(first.status, "incomplete");
  assert.match(await fs.readText(PARENT_LIST), /weaveforge-id/);
  assert.equal((await readItemIdMap(fs, ROOT))[P], undefined, "a still stamped file is not mapped: it is found by its id");
  assert.equal(await fs.stat(itemStripMarkerPath(ROOT)), null);
  assert.match(await fs.readText(CHILD_LIST), new RegExp(`^parent: "${P}"$`, "m"), "a still stamped parent is still named by its id");

  fail = false;
  const second = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(second.status, "done");
  assert.doesNotMatch(await fs.readText(PARENT_LIST), /weaveforge-id/);
  assert.match(await fs.readText(CHILD_LIST), new RegExp(`^parent: "${PARENT_LIST}"$`, "m"));
});

test("a done marker stops the pass", async () => {
  const fs = await fsWith({ [NOTE]: file(N, "vault_page"), [itemStripMarkerPath(ROOT)]: '{"version":2}\n' });
  const result = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(result.status, "already-done");
  assert.match(await fs.readText(NOTE), /weaveforge-id/);
});

const TWIN = `${ROOT}/notes/idea.ink.md`;
const INK_HEADER = "<!-- weaveforge-ink ink-pages=2 ink-paper=blank ink-page-order=01M7TPBBNGXZGDP4N0SEMH600E,01M7TPBBNTGTPZFJRBXC87SHFH ink-recognised=0 ink-hand=right -->\n";

test("a version-1 marker runs the pass once more; a twin .ink.md with the note's text goes to trash and the note drops its id", async () => {
  const fs = await fsWith({
    [itemStripMarkerPath(ROOT)]: '{"version":1}\n',
    [NOTE]: file(N, "vault_page", "", `${INK_HEADER}line one\n\nline two\n`),
    [TWIN]: file(N, "ink_page", "ink-pages: 2\n", "line one\n\nline two\n\n<!-- page 2 -->\n"),
    [LOG]: file(null, "log_entry", `links: ["${N}"]\n`),
  });
  const result = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(result.status, "done");
  assert.equal(result.stripped, 1);
  assert.deepEqual(result.skipped, []);
  assert.equal(await fs.stat(TWIN), null);
  const trashed: string[] = [];
  for await (const entry of fs.walk(".weaveforge/trash")) trashed.push(entry.path);
  assert.ok(trashed.some((p) => p.endsWith("notes/idea.ink.md")), trashed.join());
  assert.doesNotMatch(await fs.readText(NOTE), /weaveforge-id/);
  assert.match(await fs.readText(LOG), new RegExp(NOTE));
  assert.match(await fs.readText(itemStripMarkerPath(ROOT)), /"version":2/);
});

test("a twin .ink.md with other text, or strokes of its own, keeps both files stamped", async () => {
  const cases: Record<string, string>[] = [{ [TWIN]: file(N, "ink_page", "", "other text\n") }, { [TWIN]: file(N, "ink_page", "", "body\n"), [`${ROOT}/notes/idea.ink/page-1.inkb`]: "x" }];
  for (const extra of cases) {
    const fs = await fsWith({ [NOTE]: file(N, "vault_page"), ...extra });
    const result = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
    assert.equal(result.stripped, 0);
    assert.deepEqual([...result.skipped].sort(), [NOTE, TWIN].sort());
    assert.match(await fs.readText(NOTE), /weaveforge-id/);
    assert.match(await fs.readText(TWIN), /weaveforge-id/);
  }
});

test("the item id map is per device, under .weaveforge/local", () => {
  assert.equal(itemIdMapPath(ROOT), `${ROOT}/.weaveforge/local/item-id-map.json`);
  assert.equal(itemStripMarkerPath(""), ".weaveforge/item-id-strip.json");
});

test("a repo behind the gate reads the item by its path, and the session map knows the old id", async () => {
  const raw = await fsWith({ [NOTE]: file(N, "vault_page") });
  const fs = gateUntilItemIdsStripped(raw, () => ROOT, { inkUncopied: noInk });
  const notes = new FileNoteRepository(fs, () => ROOT);
  const all = await notes.list({});
  assert.deepEqual(all.map((page) => page.id), [NOTE]);
  assert.equal(legacyItemIds().get(N), NOTE);
  assert.equal((await notes.getById(N))?.id, NOTE, "an old id still finds the note");
});

test("until the paper pass has finished, ids are dropped but the marker waits, so paper refs get another pass", async () => {
  const fs = await fsWith({ [NOTE]: file(N, "vault_page") }, false);
  const first = await stripItemIds({ fs, root: ROOT, inkUncopied: noInk });
  assert.equal(first.status, "incomplete");
  assert.doesNotMatch(await fs.readText(NOTE), /weaveforge-id/);
  assert.equal(await fs.stat(itemStripMarkerPath(ROOT)), null);
  await fs.writeFile(paperStripMarkerPath(ROOT), "{}\n");
  assert.equal((await stripItemIds({ fs, root: ROOT, inkUncopied: noInk })).status, "done");
});

test("a gated no-replace move keeps a file at the new name", async () => {
  const raw = await fsWith({ "notes/a.md": "A", "notes/b.md": "B" });
  const fs = gateUntilItemIdsStripped(raw, () => ROOT, { inkUncopied: noInk });
  assert.equal(await fs.renameNew!("notes/a.md", "notes/b.md"), false);
  assert.equal(await raw.readText("notes/b.md"), "B");
  assert.equal(await raw.readText("notes/a.md"), "A");
});
