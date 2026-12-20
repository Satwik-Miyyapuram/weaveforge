/**
 * The graph canvas drops its force-graph pixels on unmount, so a remount
 * (loading, empty graph) does not leave a detached canvas behind.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

test("an unmounted graph canvas zeroes every canvas under its wrapper", () => {
  const source = readFileSync(fileURLToPath(new URL("../ui/graph-canvas.tsx", import.meta.url)), "utf8");
  assert.match(
    source,
    /const wrap = wrapRef\.current;\s*return \(\) => \{\s*wrap\?\.querySelectorAll\("canvas"\)\.forEach\(\(canvas\) => \{\s*canvas\.width = 0;\s*canvas\.height = 0;/,
  );
});
