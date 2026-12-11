import { test } from "node:test";
import assert from "node:assert/strict";
import { shapeHalf, textWidth } from "../ui/graph-stamp";

test("label widths are measured once per font and text", () => {
  let calls = 0;
  const ctx = { font: "12px serif", measureText: (s: string) => { calls++; return { width: s.length * 6 }; } } as unknown as CanvasRenderingContext2D;
  for (let frame = 0; frame < 60; frame++) assert.equal(textWidth(ctx, "Attention"), 54);
  assert.equal(calls, 1);
  ctx.font = "700 12px serif";
  textWidth(ctx, "Attention");
  assert.equal(calls, 2, "a new font measures again");
});

// A square or diamond at the circle's radius looks a size bigger or smaller; equal area keeps kinds on one scale.
test("a note's square and a report's diamond cover the same area as a paper's circle", () => {
  const circle = Math.PI * 10 * 10;
  const square = (2 * shapeHalf("note", 10)) ** 2;
  const diamond = 2 * shapeHalf("report", 10) ** 2;
  assert.ok(Math.abs(square - circle) < 0.01, `square ${square}`);
  assert.ok(Math.abs(diamond - circle) < 0.01, `diamond ${diamond}`);
  assert.equal(shapeHalf("paper", 10), 10);
});
