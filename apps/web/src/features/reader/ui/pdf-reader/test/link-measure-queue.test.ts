/**
 * The idle drain that measures each page's links. It must not pin a page's
 * text content for the whole document: an entry carries only what was found,
 * and the content is fetched again, one page at a time, when its turn comes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { measureQueuedLinks, type QueuedLinks } from "../link-measure-queue";

const entry = (pageNumber: number): QueuedLinks => ({
  pageNumber,
  items: [],
  found: [{ rect: [0, 0, 1, 1], url: `u${pageNumber}` }],
});

test("each page's content is loaded only when its turn comes, then measured", async () => {
  const log: string[] = [];
  const queue = [entry(1), entry(2)];
  const out = await measureQueuedLinks(queue, {
    pause: async () => void log.push("pause"),
    load: async (n) => {
      log.push(`load ${n}`);
      return { content: `c${n}`, viewport: `v${n}` };
    },
    measure: async (content, viewport, _items, found) => {
      log.push(`measure ${content} ${viewport}`);
      return found.map((link) => ({ ...link, url: `${link.url}!` }));
    },
    isCancelled: () => false,
  });
  assert.deepEqual(log, ["pause", "load 1", "measure c1 v1", "pause", "load 2", "measure c2 v2"]);
  assert.equal(out?.get(1)?.[0]?.url, "u1!");
  assert.equal(out?.get(2)?.[0]?.url, "u2!");
  assert.equal(queue.length, 0);
});

test("a page that fails to load or measure is left out, the rest still measured", async () => {
  const out = await measureQueuedLinks([entry(1), entry(2), entry(3)], {
    pause: async () => {},
    load: async (n) => {
      if (n === 1) throw new Error("gone");
      return { content: n, viewport: n };
    },
    measure: async (content, _viewport, _items, found) => {
      if (content === 2) throw new Error("mismatch");
      return [...found];
    },
    isCancelled: () => false,
  });
  assert.deepEqual([...(out?.keys() ?? [])], [3]);
});

test("cancelled mid-drain returns null and empties the queue", async () => {
  let cancelled = false;
  const queue = [entry(1), entry(2), entry(3)];
  const out = await measureQueuedLinks(queue, {
    pause: async () => {},
    load: async (n) => ({ content: n, viewport: n }),
    measure: async (_c, _v, _i, found) => {
      cancelled = true;
      return [...found];
    },
    isCancelled: () => cancelled,
  });
  assert.equal(out, null);
  assert.equal(queue.length, 0);
});
