import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Two open editors share window.metaAttributesCache, and the last one mounted
// owns 'ol-project_id'. These providers read it while rendering, so an earlier
// editor that re-renders would take the later one's project for compiles and
// file links. The overrides read it once, on first render (mounts run one at a
// time and render synchronously, see mount.tsx).
const FILES: [string, [string, string][]][] = [
  ["features/ide-react/context/ide-react-context.tsx", []],
  [
    "features/file-tree/contexts/file-tree-path.tsx",
    [
      ["useContext, useMemo } from 'react'", "useContext, useMemo, useState } from 'react'"],
      // Relative paths resolve from the override's own folder, so upstream types go by alias.
      ["'../../../../../types/folder'", "'@ol-types/folder'"],
      ["'../../../../../types/preview-path'", "'@ol-types/preview-path'"],
    ],
  ],
];
const READ = "  const projectId = getMeta('ol-project_id')\n";
const ONCE = "  const [projectId] = useState(() => getMeta('ol-project_id'))\n";

for (const [file, imports] of FILES) {
  test(`${file} reads its project id once and otherwise matches upstream`, () => {
    const upstream = readFileSync(
      new URL(`../../../../../../../third_party/overleaf/services/web/frontend/js/${file}`, import.meta.url),
      "utf8",
    ).replace(/\r\n/g, "\n"); // a Windows checkout of the submodule may have CRLF
    const override = readFileSync(new URL(`../overrides/frontend/js/${file}`, import.meta.url), "utf8");
    assert.ok(upstream.includes(READ), "upstream changed; redo the override");
    assert.ok(override.includes(ONCE));
    assert.ok(!override.includes(READ));
    let expected = upstream.replace(READ, ONCE);
    for (const [from, to] of imports) expected = expected.replace(from, to);
    // The first line is the WeaveForge note saying why the file is swapped in.
    assert.match(override, /^\/\/ WeaveForge override/);
    assert.equal(override.slice(override.indexOf("\n") + 1), expected);
  });
}
