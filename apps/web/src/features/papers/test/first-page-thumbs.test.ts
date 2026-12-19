/**
 * The paper page's first-page preview is kept on the device once drawn, so a
 * later visit shows it without reading the whole PDF back and drawing it again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { closeAppDb } from "@/lib/cache/parts-1";
import { createFakeIndexedDb } from "@/lib/test/fake-indexeddb";
import { clearFirstPageThumbs, loadFirstPageThumb, saveFirstPageThumb } from "../infrastructure/first-page-thumbs";

async function withDb(run: (settle: <T>(work: Promise<T>) => Promise<T>) => Promise<void>) {
  const idb = createFakeIndexedDb();
  idb.install();
  // A call on an open connection queues its request only after an await, so
  // let it get that far before draining.
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const settle = async <T>(work: Promise<T>): Promise<T> => {
    await tick();
    await idb.settle(tick);
    return work;
  };
  try {
    await run(settle);
  } finally {
    closeAppDb();
    idb.uninstall();
  }
}

test("a saved preview loads back for the same paper of the same project", async () => {
  await withDb(async (settle) => {
    const png = new Blob(["png"], { type: "image/png" });
    await settle(saveFirstPageThumb("proj", "p1", png));
    assert.equal(await settle(loadFirstPageThumb("proj", "p1")), png);
  });
});

test("another paper, or the same paper id in another project, is a miss", async () => {
  await withDb(async (settle) => {
    await settle(saveFirstPageThumb("proj", "p1", new Blob(["png"])));
    assert.equal(await settle(loadFirstPageThumb("proj", "p2")), null);
    assert.equal(await settle(loadFirstPageThumb("other", "p1")), null);
  });
});

test("clearing drops every saved preview", async () => {
  await withDb(async (settle) => {
    await settle(saveFirstPageThumb("proj", "p1", new Blob(["png"])));
    await settle(clearFirstPageThumbs());
    assert.equal(await settle(loadFirstPageThumb("proj", "p1")), null);
  });
});

test("without IndexedDB nothing is kept and nothing throws", async () => {
  await saveFirstPageThumb("proj", "p1", new Blob(["png"]));
  assert.equal(await loadFirstPageThumb("proj", "p1"), null);
  await clearFirstPageThumbs();
});
