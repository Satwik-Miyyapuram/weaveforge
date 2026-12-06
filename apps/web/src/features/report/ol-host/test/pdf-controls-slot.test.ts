import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Upstream finds the PDF toolbar's controls slot by id in the whole document, so with
// two editors open both put their zoom and page controls into the first editor's
// toolbar. The override looks for the slot inside its own editor's PDF pane.
const FILE = "features/pdf-preview/components/pdf-viewer-controls-toolbar.tsx";
const GLOBAL = "  const toolbarControlsElement = document.querySelector('#toolbar-pdf-controls')\n";
const SCOPED =
  "  const toolbarControlsElement =\n" +
  "    pdfContainer?.closest('.pdf')?.querySelector('#toolbar-pdf-controls') ?? null\n";

test(`${FILE} finds the controls slot in its own editor and otherwise matches upstream`, () => {
  const upstream = readFileSync(
    new URL(`../../../../../../../third_party/overleaf/services/web/frontend/js/${FILE}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n"); // a Windows checkout of the submodule may have CRLF
  const override = readFileSync(new URL(`../overrides/frontend/js/${FILE}`, import.meta.url), "utf8");
  assert.ok(upstream.includes(GLOBAL), "upstream changed; redo the override");
  const expected = upstream
    .replace(GLOBAL, SCOPED)
    // Relative paths resolve from the override's own folder, so upstream modules go by alias.
    .replace("'../../../shared/context/detach-compile-context'", "'@/shared/context/detach-compile-context'")
    .replace(/from '\.\/([\w-]+)'/g, "from '@/features/pdf-preview/components/$1'");
  // The first line is the WeaveForge note saying why the file is swapped in.
  assert.match(override, /^\/\/ WeaveForge override/);
  assert.equal(override.slice(override.indexOf("\n") + 1), expected);
});
