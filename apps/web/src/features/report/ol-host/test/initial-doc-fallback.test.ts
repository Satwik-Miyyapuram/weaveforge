import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The IDE reopens the doc id saved under `doc.open_id.<project>`. Before each IDE kept
// its own project id, a second open IDE saved its doc under the first one's key, and
// upstream opens nothing for an id that is not in the project: no doc, so no compile.
// The override opens the root doc instead.
const FILE = "features/ide-react/context/editor-manager-context.tsx";
const STORED =
  "      const docId =\n" +
  "        customLocalStorage.getItem(currentDocumentIdStorageKey) || fallbackDocId\n";
const CHECKED =
  "      const storedDocId = customLocalStorage.getItem(currentDocumentIdStorageKey)\n" +
  "      const docId =\n" +
  "        storedDocId && findDocEntityById(fileTreeData, storedDocId)\n" +
  "          ? storedDocId\n" +
  "          : fallbackDocId\n";

test(`${FILE} opens the root doc when the saved doc is not in the project, otherwise matches upstream`, () => {
  const upstream = readFileSync(
    new URL(`../../../../../../../third_party/overleaf/services/web/frontend/js/${FILE}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n"); // a Windows checkout of the submodule may have CRLF
  const override = readFileSync(new URL(`../overrides/frontend/js/${FILE}`, import.meta.url), "utf8");
  assert.ok(upstream.includes(STORED), "upstream changed; redo the override");
  const expected = upstream
    .replace(STORED, CHECKED)
    // Relative paths resolve from the override's own folder, so upstream modules go by alias.
    .replace("'../../../../../types/doc'", "'@ol-types/doc'")
    .replace("'../../../../../types/project-settings'", "'@ol-types/project-settings'")
    .replace("'../hooks/use-debug-diff-tracker'", "'@/features/ide-react/hooks/use-debug-diff-tracker'");
  // The first line is the WeaveForge note saying why the file is swapped in.
  assert.match(override, /^\/\/ WeaveForge override/);
  assert.equal(override.slice(override.indexOf("\n") + 1), expected);
});
