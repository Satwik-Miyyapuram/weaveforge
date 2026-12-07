import assert from "node:assert/strict";
import test from "node:test";
import { useStatusFavicon } from "../overrides/frontend/js/features/ide-react/hooks/use-status-favicon";

// Upstream swaps the page's svg favicons for compile-status ones at `ol-baseAssetPath`, which the
// workshop does not set: WeaveForge's own icon vanished and `/workspace/undefinedfavicon.svg` 404ed.
test("the IDE leaves the app's favicon alone", () => {
  const g = globalThis as { document?: unknown };
  const saved = g.document;
  g.document = new Proxy({}, { get: () => assert.fail("touched the document") });
  try {
    assert.equal(useStatusFavicon(), undefined);
  } finally {
    g.document = saved;
  }
});
