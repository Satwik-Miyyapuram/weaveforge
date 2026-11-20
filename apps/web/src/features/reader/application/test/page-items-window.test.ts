/**
 * The reader keeps a page's text items only while the page is near the view
 * (P3). Citations and find highlights read the window; a page outside it is
 * fetched on demand and not kept.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { PageItemsWindow, pageItemsRange } from "../page-items-window";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeDocument(numPages: number) {
  const loads: number[] = [];
  const load = async (n: number) => {
    loads.push(n);
    if (n < 1 || n > numPages) throw new Error(`no page ${n}`);
    return [{ str: `page ${n}` }];
  };
  return { loads, load };
}

test("the range is the pages on show plus three either side, inside the document", () => {
  assert.deepEqual(pageItemsRange(10, 2, 200), { first: 7, last: 14 });
  assert.deepEqual(pageItemsRange(1, 1, 200), { first: 1, last: 4 });
  assert.deepEqual(pageItemsRange(199, 3, 200), { first: 196, last: 200 });
  assert.deepEqual(pageItemsRange(5, 1, 0), { first: 1, last: 0 });
});

test("only the pages in the window are loaded and kept", async () => {
  const doc = fakeDocument(200);
  const window = new PageItemsWindow(doc.load, () => {});
  window.show(7, 14);
  await tick();
  assert.equal(window.retained, 8);
  assert.deepEqual(window.get(10), [{ str: "page 10" }]);
  assert.equal(window.get(15), undefined);
});

test("moving the window drops the pages it left and loads the new ones once", async () => {
  const doc = fakeDocument(200);
  let changes = 0;
  const window = new PageItemsWindow(doc.load, () => changes++);
  window.show(1, 4);
  await tick();
  window.show(3, 6);
  await tick();
  assert.equal(window.get(1), undefined);
  assert.deepEqual(window.get(6), [{ str: "page 6" }]);
  assert.deepEqual(doc.loads, [1, 2, 3, 4, 5, 6]);
  assert.ok(changes > 0);
});

test("reading through a 200-page document keeps at most the window, where all 200 were kept before", async () => {
  const doc = fakeDocument(200);
  const window = new PageItemsWindow(doc.load, () => {});
  let most = 0;
  for (let page = 1; page <= 200; page++) {
    const { first, last } = pageItemsRange(page, 2, 200);
    window.show(first, last);
    await tick();
    most = Math.max(most, window.retained);
  }
  // Before P3 every page's items stayed for the document's life: 200 pages.
  assert.ok(most <= 2 + 2 * 3, `kept ${most} pages`);
});

test("an answer for a page the window has left is not kept", async () => {
  let release: () => void = () => {};
  const window = new PageItemsWindow<{ str: string }>(
    (n) => new Promise((resolve) => (release = () => resolve([{ str: `page ${n}` }]))),
    () => {},
  );
  window.show(1, 1);
  window.show(50, 49);
  release();
  await tick();
  assert.equal(window.retained, 0);
});

test("a page outside the window is read on demand and not kept", async () => {
  const doc = fakeDocument(200);
  const window = new PageItemsWindow(doc.load, () => {});
  window.show(1, 4);
  await tick();
  assert.deepEqual(await window.read(100), [{ str: "page 100" }]);
  assert.equal(window.get(100), undefined);
  assert.equal(window.retained, 4);
  // A page the window holds is read from it, not fetched again.
  await window.read(2);
  assert.equal(doc.loads.filter((n) => n === 2).length, 1);
});

test("each page the window lets go is released, never one it still holds", async () => {
  const doc = fakeDocument(200);
  const released: number[] = [];
  const window = new PageItemsWindow(doc.load, () => {}, (n) => released.push(n));
  window.show(1, 4);
  await tick();
  window.show(3, 6);
  await tick();
  assert.deepEqual(released, [1, 2]);
  // Read on demand and not kept: released once read.
  await window.read(100);
  assert.deepEqual(released, [1, 2, 100]);
  // Held by the window: not released.
  await window.read(4);
  assert.deepEqual(released, [1, 2, 100]);
  window.dispose();
  assert.deepEqual(released.slice(3).sort((a, b) => a - b), [3, 4, 5, 6]);
});

test("a late answer for a page the window has left is released", async () => {
  let answer: () => void = () => {};
  const released: number[] = [];
  const window = new PageItemsWindow<{ str: string }>(
    (n) => new Promise((resolve) => (answer = () => resolve([{ str: `page ${n}` }]))),
    () => {},
    (n) => released.push(n),
  );
  window.show(1, 1);
  window.show(50, 49);
  answer();
  await tick();
  assert.deepEqual(released, [1]);
});

test("a page whose text will not load stays empty, and dispose drops everything", async () => {
  const doc = fakeDocument(3);
  const window = new PageItemsWindow(doc.load, () => {});
  window.show(2, 5);
  await tick();
  assert.equal(window.retained, 2);
  assert.equal(window.get(4), undefined);
  window.dispose();
  assert.equal(window.retained, 0);
  window.show(1, 3);
  await tick();
  assert.equal(window.retained, 0);
});
