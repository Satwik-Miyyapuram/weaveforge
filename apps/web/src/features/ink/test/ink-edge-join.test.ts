/**
 * Where a page-break split stroke picks up on the next sheet: the exit point
 * when it sits on that sheet's top or bottom edge, otherwise nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { joinPoint, samplesToEdge } from "../ui/ink-edge-join";

const box = { top: 100, bottom: 500 };

test("no exit point gives no join", () => {
  assert.equal(joinPoint(null, box), null);
});

test("exit on the top edge is the join point", () => {
  assert.deepEqual(joinPoint({ x: 10, y: 100 }, box), { x: 10, y: 100 });
});

test("exit on the bottom edge is the join point", () => {
  assert.deepEqual(joinPoint({ x: 10, y: 500 }, box), { x: 10, y: 500 });
});

test("exit within default tolerance of an edge is the join point", () => {
  assert.deepEqual(joinPoint({ x: 10, y: 101.2 }, box), { x: 10, y: 101.2 });
});

test("exit beyond default tolerance of an edge is not a join", () => {
  assert.equal(joinPoint({ x: 10, y: 103 }, box), null);
});

test("exit in the middle of the sheet is not a join", () => {
  assert.equal(joinPoint({ x: 10, y: 300 }, box), null);
});

test("custom tolerance widens the edge band", () => {
  assert.deepEqual(joinPoint({ x: 10, y: 103 }, box, 5), { x: 10, y: 103 });
});

test("non-finite box edge is not a join", () => {
  assert.equal(joinPoint({ x: 10, y: 100 }, { top: NaN, bottom: 500 }), null);
});

const sample = (x: number, y: number, t: number) => ({
  pointerId: 7,
  pointerType: "pen",
  pressure: 0.5,
  clientX: x,
  clientY: y,
  timeStamp: t,
});

test("the exit move keeps its samples on the sheet and ends at the crossing", () => {
  const out = samplesToEdge(
    [sample(10, 490, 1), sample(12, 496, 2), sample(14, 502, 3), sample(16, 508, 4)],
    box,
    { x: 13.3, y: 500 },
    sample(16, 508, 4),
  );
  assert.deepEqual(
    out.map((s) => [s.clientX, s.clientY]),
    [[10, 490], [12, 496], [13.3, 500]],
  );
  // The crossing is a real sample of the same pointer, so the stream keeps it.
  const end = out[out.length - 1]!;
  assert.equal(end.pointerId, 7);
  assert.equal(end.pressure, 0.5);
  assert.equal(end.timeStamp, 4);
});

test("an exit move without coalesced samples is just the crossing", () => {
  const out = samplesToEdge([], box, { x: 5, y: 100 }, sample(5, 95, 9));
  assert.deepEqual(out.map((s) => [s.clientX, s.clientY]), [[5, 100]]);
});

test("samples are cut at the first one off the sheet, upward too", () => {
  const out = samplesToEdge(
    [sample(0, 104, 1), sample(0, 98, 2), sample(0, 102, 3)],
    box,
    { x: 0, y: 100 },
    sample(0, 102, 3),
  );
  assert.deepEqual(out.map((s) => [s.clientX, s.clientY]), [[0, 104], [0, 100]]);
});
