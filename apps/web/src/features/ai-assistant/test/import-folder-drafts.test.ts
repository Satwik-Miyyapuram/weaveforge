import assert from "node:assert/strict";
import { test } from "node:test";

import { FOLDER_DRAFTS_DIR, type FolderDraft } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { FileAiProposalStore } from "@/backend/providers/files/file-ai-proposal-store";

import { importFolderDrafts, importFolderDraftsOnce } from "../application/parts";

const draft = { kind: "edit_vault_note", tool: "suggest_note_edit", resourceId: "note-1", content: "Tighter", payload: { body: "New" } };

async function withFiles(files: Record<string, string>): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  for (const [name, text] of Object.entries(files)) await fs.writeFile(`${FOLDER_DRAFTS_DIR}/${name}`, text);
  return fs;
}

async function remaining(fs: MemoryWorkspaceFs): Promise<string[]> {
  return (await fs.list(FOLDER_DRAFTS_DIR).catch(() => [])).map((e) => e.path).sort();
}

test("a valid draft is queued once and its file removed", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft) });
  const queued: FolderDraft[] = [];
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d)), 1);
  assert.equal(queued[0]?.kind, "edit_vault_note");
  assert.deepEqual(queued[0]?.payload, { body: "New" });
  assert.deepEqual(await remaining(fs), []);
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d)), 0);
});

test("files that are not drafts are left in place and nothing is queued", async () => {
  const fs = await withFiles({ "bad.json": JSON.stringify({ ...draft, kind: "delete_everything" }), "notes.txt": "hi" });
  const queued: FolderDraft[] = [];
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d)), 0);
  assert.equal(queued.length, 0);
  assert.equal((await remaining(fs)).length, 2);
});

test("the proposal store's own files in the same folder are not drafts", async () => {
  // Re-importing them brought rejected or approved suggestions back as pending.
  const fs = new MemoryWorkspaceFs();
  const store = new FileAiProposalStore(fs);
  for (const status of ["pending", "rejected", "accepted"] as const) {
    await store.save({ id: `p-${status}`, kind: "edit_vault_note", resourceId: "note-1", content: "Tighter", createdAt: "2026-12-06T00:00:00.000Z", status, sourceLinks: [] });
  }
  const before = await remaining(fs);
  assert.equal(await importFolderDrafts(fs, async () => assert.fail("queued a stored proposal")), 0);
  assert.deepEqual(await remaining(fs), before);
});

test("a missing drafts folder imports nothing", async () => {
  assert.equal(await importFolderDrafts(new MemoryWorkspaceFs(), async () => undefined), 0);
});

test("a failed queue keeps the file for the next pass", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft) });
  await assert.rejects(importFolderDrafts(fs, async () => { throw new Error("offline"); }));
  assert.equal((await remaining(fs)).length, 1);
});

test("a claim never overwrites a claimed file a crash left behind", async () => {
  const stale = JSON.stringify({ ...draft, resourceId: "note-old" });
  const fs = await withFiles({ "a.json": JSON.stringify(draft), "a.json.claimed": stale });
  const queued: string[] = [];
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d.resourceId)), 1);
  assert.deepEqual(queued, ["note-1"]);
  assert.equal(await fs.readText(`${FOLDER_DRAFTS_DIR}/a.json.claimed`), stale);
});

test("a failed queue never puts its draft back over a new draft of the same name", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft) });
  const fresh = JSON.stringify({ ...draft, resourceId: "note-new" });
  await assert.rejects(
    importFolderDrafts(fs, async () => {
      await fs.writeFile(`${FOLDER_DRAFTS_DIR}/a.json`, fresh);
      throw new Error("offline");
    }),
  );
  assert.equal(await fs.readText(`${FOLDER_DRAFTS_DIR}/a.json`), fresh);
  const kept = await Promise.all((await remaining(fs)).map((path) => fs.readText(path)));
  assert.ok(kept.includes(JSON.stringify(draft)), "the old draft is still on disk");
});

test("overlapping runs never queue the same draft twice", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft), "b.json": JSON.stringify({ ...draft, resourceId: "note-2" }) });
  const queued: string[] = [];
  const queue = async (d: FolderDraft) => {
    await new Promise((r) => setTimeout(r, 5));
    queued.push(d.resourceId);
  };
  await Promise.all([importFolderDraftsOnce(fs, queue), importFolderDraftsOnce(fs, queue)]);
  assert.deepEqual(queued.sort(), ["note-1", "note-2"]);
  assert.deepEqual(await remaining(fs), []);
});

test("a draft for another project waits in the folder until that project imports it", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify({ ...draft, projectId: "proj-b" }), "b.json": JSON.stringify(draft) });
  const queued: string[] = [];
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d.resourceId), "proj-a"), 1);
  assert.deepEqual(await remaining(fs), [`${FOLDER_DRAFTS_DIR}/a.json`]);
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d.resourceId), "proj-b"), 1);
  assert.deepEqual(await remaining(fs), []);
});

test("one draft the queue refuses does not hold back the rest (32-04)", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft), "b.json": JSON.stringify({ ...draft, resourceId: "note-2" }) });
  const queued: string[] = [];
  const queue = async (d: FolderDraft) => {
    if (d.resourceId === "note-1") throw new Error("offline");
    queued.push(d.resourceId);
  };
  await assert.rejects(importFolderDrafts(fs, queue), /offline/);
  assert.deepEqual(queued, ["note-2"]);
  assert.deepEqual(await remaining(fs), [`${FOLDER_DRAFTS_DIR}/a.json`]);
});

test("a file that cannot be claimed is not queued, so it is never queued twice (32-10)", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft) });
  const realRename = fs.rename.bind(fs);
  fs.rename = async () => { throw new Error("locked"); };
  const queued: string[] = [];
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d.resourceId)), 0);
  assert.deepEqual(await remaining(fs), [`${FOLDER_DRAFTS_DIR}/a.json`]);
  fs.rename = realRename;
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d.resourceId)), 1);
  assert.deepEqual(queued, ["note-1"]);
});

test("the draft stays on disk until the queue has it, so a crash mid-queue loses nothing (P2-1)", async () => {
  const raw = JSON.stringify(draft);
  const fs = await withFiles({ "a.json": raw });
  const onDisk: boolean[] = [];
  const queue = async () => {
    const texts = await Promise.all((await remaining(fs)).map((p) => fs.readText(p)));
    onDisk.push(texts.includes(raw));
    throw new Error("offline");
  };
  await assert.rejects(importFolderDrafts(fs, queue), /offline/);
  assert.deepEqual(onDisk, [true]);
  assert.deepEqual(await remaining(fs), [`${FOLDER_DRAFTS_DIR}/a.json`]);
});

test("a pass that throws still runs the pass a later call asked for (P2-150)", async () => {
  const first = await withFiles({ "a.json": JSON.stringify(draft) });
  const second = await withFiles({ "b.json": JSON.stringify({ ...draft, resourceId: "note-2" }) });
  const queued: string[] = [];
  const failing = async () => {
    await new Promise((r) => setTimeout(r, 5));
    throw new Error("offline");
  };
  const ok = async (d: FolderDraft) => queued.push(d.resourceId);
  const results = await Promise.allSettled([importFolderDraftsOnce(first, failing), importFolderDraftsOnce(second, ok)]);
  assert.equal(results[0].status, "rejected");
  assert.deepEqual(queued, ["note-2"]);
  assert.deepEqual(await remaining(second), []);
});

test("a call during a run imports its own folder and project on the next pass (32-03)", async () => {
  const first = await withFiles({ "a.json": JSON.stringify({ ...draft, projectId: "p1" }) });
  const second = await withFiles({ "b.json": JSON.stringify({ ...draft, resourceId: "note-2", projectId: "p2" }) });
  const queued: string[] = [];
  const queue = async (d: FolderDraft) => {
    await new Promise((r) => setTimeout(r, 5));
    queued.push(d.resourceId);
  };
  await Promise.all([importFolderDraftsOnce(first, queue, "p1"), importFolderDraftsOnce(second, queue, "p2")]);
  assert.deepEqual(queued.sort(), ["note-1", "note-2"]);
  assert.deepEqual(await remaining(second), []);
});

test("F97-P2-2: a draft whose name a new draft took is queued again on the next pass", async () => {
  const fs = await withFiles({ "a.json": JSON.stringify(draft) });
  const fresh = JSON.stringify({ ...draft, resourceId: "note-new" });
  await assert.rejects(
    importFolderDrafts(fs, async () => {
      await fs.writeFile(`${FOLDER_DRAFTS_DIR}/a.json`, fresh);
      throw new Error("offline");
    }),
  );
  const queued: string[] = [];
  assert.equal(await importFolderDrafts(fs, async (d) => queued.push(d.resourceId)), 2);
  assert.deepEqual(queued.sort(), ["note-1", "note-new"]);
  assert.deepEqual(await remaining(fs), []);
});

test("a stat that fails while finding a free draft name does not hide the queue error", async () => {
  // The name `a-2.json` cannot be checked; that must count as free, so the draft
  // goes back under it and the queue error (not the stat error) is what the caller sees.
  class FlakyStatFs extends MemoryWorkspaceFs {
    override async stat(path: string) {
      if (path.endsWith("/a-2.json")) throw new Error("EACCES: a-2.json");
      return super.stat(path);
    }
  }
  const fs = new FlakyStatFs();
  await fs.writeFile(`${FOLDER_DRAFTS_DIR}/a.json`, JSON.stringify(draft));
  // A new draft lands under the same name while the queue fails, so the failed
  // draft must find a free name, which is where the stat is checked.
  await assert.rejects(
    importFolderDrafts(fs, async () => {
      await fs.writeFile(`${FOLDER_DRAFTS_DIR}/a.json`, JSON.stringify({ ...draft, resourceId: "note-new" }));
      throw new Error("offline");
    }),
    /offline/,
  );
  assert.deepEqual(await remaining(fs), [`${FOLDER_DRAFTS_DIR}/a-2.json`, `${FOLDER_DRAFTS_DIR}/a.json`]);
});
