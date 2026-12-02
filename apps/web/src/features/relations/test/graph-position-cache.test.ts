/**
 * The graph remembers where nodes settled, per project, so a mount can draw at
 * those positions instead of laying out from scratch.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_REMEMBERED_PROJECTS,
  cachedPosition,
  rememberPositions,
  seedNodePositions,
} from "../ui/graph-position-cache";

type N = { id: string; x?: number | null; y?: number | null };

const placed = (id: string, x: number, y: number): N => ({ id, x, y });
const fresh = (id: string): N => ({ id });

test("a node with a remembered position is seeded there and no ring position is used", () => {
  rememberPositions("p1", [placed("a", 12, -7)]);
  const nodes = [fresh("a")];
  const settled = seedNodePositions("p1", nodes);
  assert.deepEqual({ x: nodes[0]!.x, y: nodes[0]!.y }, { x: 12, y: -7 });
  assert.equal(settled, true);
});

test("a node already placed keeps its position and is not overwritten by memory", () => {
  rememberPositions("p1", [placed("a", 1, 1)]);
  const nodes = [placed("a", 50, 60)];
  seedNodePositions("p1", nodes);
  assert.deepEqual({ x: nodes[0]!.x, y: nodes[0]!.y }, { x: 50, y: 60 });
});

test("nodes with no remembered position get finite, distinct ring positions", () => {
  rememberPositions("p2", []);
  const nodes = [fresh("a"), fresh("b"), fresh("c"), fresh("d")];
  const settled = seedNodePositions("p2", nodes);
  const points = nodes.map((n) => `${n.x},${n.y}`);
  assert.ok(nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
  assert.equal(new Set(points).size, nodes.length);
  assert.equal(settled, false);
});

test("a mix of remembered and new nodes seeds the known ones and places only the new ones", () => {
  rememberPositions("p3", [placed("known", 30, 40)]);
  const nodes = [fresh("known"), fresh("new")];
  const settled = seedNodePositions("p3", nodes);
  assert.deepEqual({ x: nodes[0]!.x, y: nodes[0]!.y }, { x: 30, y: 40 });
  assert.ok(Number.isFinite(nodes[1]!.x) && Number.isFinite(nodes[1]!.y));
  assert.equal(settled, false);
});

test("positions are keyed per project: another project does not see them", () => {
  rememberPositions("alpha", [placed("shared-id", 5, 5)]);
  const nodes = [fresh("shared-id")];
  seedNodePositions("beta", nodes);
  assert.notDeepEqual({ x: nodes[0]!.x, y: nodes[0]!.y }, { x: 5, y: 5 });
  assert.ok(Number.isFinite(nodes[0]!.x));
});

test("an empty graph is not reported as settled", () => {
  assert.equal(seedNodePositions("p4", []), false);
});

test("remembering merges, keeps nodes that a filter hid, and skips unplaced nodes", () => {
  rememberPositions("p5", [placed("a", 1, 2), placed("b", 3, 4)]);
  rememberPositions("p5", [placed("a", 9, 9), fresh("c")]);
  const nodes = [fresh("a"), fresh("b"), fresh("c")];
  seedNodePositions("p5", nodes);
  assert.deepEqual({ x: nodes[0]!.x, y: nodes[0]!.y }, { x: 9, y: 9 });
  assert.deepEqual({ x: nodes[1]!.x, y: nodes[1]!.y }, { x: 3, y: 4 });
  assert.ok(Number.isFinite(nodes[2]!.x));
});

test("only the most recently laid out projects are remembered", () => {
  rememberPositions("old", [placed("a", 1, 2)]);
  for (let i = 0; i < MAX_REMEMBERED_PROJECTS; i++) rememberPositions(`cap-${i}`, [placed("a", i, i)]);
  assert.equal(cachedPosition("old", "a"), undefined, "the oldest project is dropped");
  assert.deepEqual(cachedPosition(`cap-${MAX_REMEMBERED_PROJECTS - 1}`, "a"), {
    x: MAX_REMEMBERED_PROJECTS - 1,
    y: MAX_REMEMBERED_PROJECTS - 1,
  });
});

test("laying a project out again makes it the newest, so it is kept", () => {
  rememberPositions("keep", [placed("a", 3, 4)]);
  for (let i = 0; i < MAX_REMEMBERED_PROJECTS - 1; i++) {
    rememberPositions(`other-${i}`, [placed("a", i, i)]);
    rememberPositions("keep", [placed("a", 3, 4)]);
  }
  rememberPositions("one-more", [placed("a", 0, 0)]);
  assert.deepEqual(cachedPosition("keep", "a"), { x: 3, y: 4 });
});
