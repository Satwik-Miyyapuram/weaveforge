import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// A PDF that finishes loading while its tab is in the background sets its scale in a
// hidden pane, and pdf.js then logs "offsetParent is not set -- cannot scroll". The
// override skips the scroll while the viewer is hidden; the scale still applies.
const FILE = "features/pdf-preview/util/pdf-js-wrapper.ts";
const ANCHOR = "    this.linkService.setViewer(this.viewer)\n";
const GUARD =
  ANCHOR +
  "\n" +
  "    // A hidden viewer has no layout to scroll, and pdf.js logs an error when asked to.\n" +
  "    const scrollPageIntoView = this.viewer.scrollPageIntoView.bind(this.viewer)\n" +
  "    this.viewer.scrollPageIntoView = params => {\n" +
  "      if (this.isVisible()) scrollPageIntoView(params)\n" +
  "    }\n";

test(`${FILE} skips scrolling while hidden and otherwise matches upstream`, () => {
  const upstream = readFileSync(
    new URL(`../../../../../../../third_party/overleaf/services/web/frontend/js/${FILE}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n"); // a Windows checkout of the submodule may have CRLF
  const override = readFileSync(new URL(`../overrides/frontend/js/${FILE}`, import.meta.url), "utf8");
  assert.ok(upstream.includes(ANCHOR), "upstream changed; redo the override");
  const expected = upstream
    .replace(ANCHOR, GUARD)
    // Relative paths resolve from the override's own folder, so upstream modules go by alias.
    .replace(/from '\.\/([\w-]+)'/g, "from '@/features/pdf-preview/util/$1'");
  // The first line is the WeaveForge note saying why the file is swapped in.
  assert.match(override, /^\/\/ WeaveForge override/);
  assert.equal(override.slice(override.indexOf("\n") + 1), expected);
});
