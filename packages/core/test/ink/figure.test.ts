import assert from "node:assert/strict";
import test from "node:test";

import {
  FIGURE_ALT,
} from "../../src/ink/parts.js";
import { rust } from "../../src/shared/rust.js";

// Boundary smoke checks; the figure edge cases live in the wf-core ink tests.

test("tokens round-trip, and a placement needs its whole box", () => {
  const geometry = { x: 120, y: 80.5, w: 600, h: 400, crop: [0, 5, 0, 10] as [number, number, number, number] };
  const tokens = rust().formatFigureTokens(geometry);
  assert.equal(tokens, "x=120 y=80.5 w=600 h=400 c=0,5,0,10");
  assert.deepEqual(rust().parseFigureTokens(`${FIGURE_ALT} ${tokens}`), geometry);
  assert.equal(rust().parseFigureTokens("figure photo w=600"), null);
  assert.deepEqual(rust().parseFigureTokens("figure x=1 y=2 w=3 h=4 c=-5,50,150,3")?.crop, [0, 50, 99, 3]);
});

test("a page's figure block is read and rewritten around the background and text", () => {
  const start = "![page background](vault:bg.png)\n\n![figure x=10 y=20 w=100 h=80](vault:old.png)\n\nhello";
  assert.equal(rust().inkPageFigures(start)[0]!.path, "old.png");
  const next = rust().withInkPageFigures(start, [{ path: "new.png", x: 10, y: 20, w: 100, h: 80, crop: [5, 5, 5, 5] }]);
  assert.equal(next, "![page background](vault:bg.png)\n\n![figure x=10 y=20 w=100 h=80 c=5,5,5,5](vault:new.png)\n\nhello");
  assert.equal(rust().withInkPageFigures(next, []), "![page background](vault:bg.png)\n\nhello");
  assert.equal(rust().figureAltFor(next, "new.png"), "figure x=10 y=20 w=100 h=80 c=5,5,5,5");
  assert.equal(rust().figureAltFor(next, "missing.png"), null);
});

test("z-order, resize and crop", () => {
  assert.deepEqual(rust().reorderFigures(["a", "b", "c"], 0, "front"), ["b", "c", "a"]);
  assert.deepEqual(rust().reorderFigures(["a", "b", "c"], 2, "forward"), ["a", "b", "c"]);
  const box = { x: 100, y: 100, w: 400, h: 200 };
  // South-east by +100 on x: the width wins, the height follows at 2:1.
  assert.deepEqual(rust().resizeFigureBox(box, "se", 100, 10), { x: 100, y: 100, w: 500, h: 250 });
  assert.deepEqual(rust().resizeFigureBox(box, "se", 100, 10, { free: true }), { x: 100, y: 100, w: 500, h: 210 });
  const half = rust().cropFigureTo(box, { x: 300, y: 100, w: 200, h: 200 });
  assert.deepEqual(half, { x: 300, y: 100, w: 200, h: 200, crop: [50, 0, 0, 0] });
  assert.deepEqual(rust().uncroppedFigureBox(half), box);
});
