/**
 * Hidden tabs do not re-render on another tab's keystroke (0.9.6 N2).
 *
 * The workspace re-renders on every metrics report; the document hosts are
 * memoised and the workspace hands each one stable callbacks, so a host only
 * renders again when its own props change.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { DocumentHost } from "../ui/document-host";

test("DocumentHost is a memo component", () => {
  const type = (DocumentHost as unknown as { $$typeof?: symbol }).$$typeof;
  assert.equal(type, Symbol.for("react.memo"));
});

test("the workspace passes no per-render closures for save and metrics", () => {
  const source = readFileSync(fileURLToPath(new URL("../ui/workspace-screen.tsx", import.meta.url)), "utf8");
  assert.doesNotMatch(source, /onMetrics=\{\(next\)/);
  assert.doesNotMatch(source, /onSave=\{\(body, meta\) => save\(tab, body, meta\)\}/);
});
