import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { IShareRepository, IWorkspaceFs, Share } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { FilePaperRepository } from "../infrastructure/file-paper-repository";
import { PaperShareKeyRepository } from "../infrastructure/paper-share-key-repository";
import { stripPaperIds } from "../infrastructure/paper-id-strip";
import type { ProjectSettings } from "@/backend/providers/files/project-settings";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";
const ALPHA = `${ROOT}/papers/alpha.paper.md`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function unstamped(title: string): string {
  return `---\nweaveforge-type: paper\ntitle: ${title}\n---\nbody of ${title}\n`;
}

function stamped(id: string, title: string): string {
  return `---\nweaveforge-id: ${id}\nweaveforge-type: paper\ntitle: ${title}\n---\nbody of ${title}\n`;
}

async function fsWith(text: string): Promise<IWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(ALPHA, text);
  return fs;
}

/** The share repository a grant reaches: records what it was asked, stores nothing. */
function recordingShares() {
  const grants: Array<{ type: string; id: string }> = [];
  const lists: Array<{ type: string; id: string }> = [];
  const repo: IShareRepository = {
    async grant(input) {
      grants.push({ type: input.resourceType, id: input.resourceId ?? "" });
      return { id: "s" } as unknown as Share;
    },
    async revoke() {},
    async listForResource(resourceType, resourceId) {
      lists.push({ type: resourceType, id: resourceId ?? "" });
      return [];
    },
    async listSharedWithMe() {
      return [];
    },
  };
  return { repo, grants, lists };
}

function setup(text: string) {
  return fsWith(text).then((fs) => {
    const papers = new FilePaperRepository(fs, ROOT);
    const recorded = recordingShares();
    const shares = new PaperShareKeyRepository(recorded.repo, papers);
    return { fs, papers, shares, ...recorded };
  });
}

test("share: an id-less paper is stamped with a uuid by its first grant, and the grant names that uuid", async () => {
  const { fs, papers, shares, grants } = await setup(unstamped("Alpha"));

  await shares.grant({ recipientId: "r", resourceType: "paper", resourceId: ALPHA, access: "view" } as never);

  assert.equal(grants.length, 1);
  assert.equal(grants[0]!.type, "paper");
  const granted = grants[0]!.id;
  assert.match(granted, UUID, "the grant names the stamped uuid, not the path");
  const text = await fs.readText(ALPHA);
  assert.ok(text.includes(`weaveforge-id: "${granted}"`), "the frontmatter holds the same uuid");
  assert.ok(text.endsWith("body of Alpha\n"), "the body is kept");
  assert.equal((await papers.getById(granted))?.title, "Alpha", "the paper is found by its new id");
  assert.equal((await papers.getById(ALPHA))?.title, "Alpha", "the old path still resolves");
});

test("share: a second grant reuses the stamped uuid and does not write the file again", async () => {
  const { fs, shares, grants } = await setup(unstamped("Alpha"));
  await shares.grant({ recipientId: "a", resourceType: "paper", resourceId: ALPHA, access: "view" } as never);
  const once = await fs.readText(ALPHA);
  await shares.grant({ recipientId: "b", resourceType: "paper", resourceId: ALPHA, access: "view" } as never);
  assert.equal(grants[1]!.id, grants[0]!.id, "both grants name the same id");
  assert.equal(await fs.readText(ALPHA), once, "no second stamp");
});

test("share: a paper that already has an id keeps it and its file is not written", async () => {
  const text = stamped("p-1", "Alpha");
  const { fs, shares, grants } = await setup(text);
  await shares.grant({ recipientId: "r", resourceType: "paper", resourceId: "p-1", access: "view" } as never);
  assert.deepEqual(grants, [{ type: "paper", id: "p-1" }]);
  assert.equal(await fs.readText(ALPHA), text);
});

test("share: listing never stamps; after a stamp, the path and the uuid list the same shares", async () => {
  const { fs, shares, lists } = await setup(unstamped("Alpha"));
  const before = await fs.readText(ALPHA);
  await shares.listForResource("paper", ALPHA);
  assert.deepEqual(lists, [{ type: "paper", id: ALPHA }], "an unstamped paper is listed by its path");
  assert.equal(await fs.readText(ALPHA), before, "listing wrote nothing");

  await shares.grant({ recipientId: "r", resourceType: "paper", resourceId: ALPHA, access: "view" } as never);
  const uuid = (await fs.readText(ALPHA)).match(/weaveforge-id: "([^"]+)"/)![1]!;
  await shares.listForResource("paper", ALPHA);
  assert.equal(lists[1]!.id, uuid, "a listing by the old path resolves to the stamped uuid");
});

test("share: a note (vault_page) grant passes through untouched", async () => {
  const text = unstamped("Alpha");
  const { fs, shares, grants } = await setup(text);
  await shares.grant({ recipientId: "r", resourceType: "vault_page", resourceId: "note-1", access: "view" } as never);
  assert.deepEqual(grants, [{ type: "vault_page", id: "note-1" }]);
  assert.equal(await fs.readText(ALPHA), text);
});

test("share: a shared stamped paper keeps its id through the id-strip pass", async () => {
  const text = stamped("p-1", "Alpha");
  const fs = await fsWith(text);
  const settings: ProjectSettings = { get: async () => undefined, set: async () => undefined };
  const result = await stripPaperIds({
    fs,
    root: ROOT,
    settings,
    isShared: async (id) => id === "p-1",
  });
  assert.equal(result.stripped, 0, "the shared paper is not stripped");
  assert.equal(await fs.readText(ALPHA), text, "its file still carries the id");
});
