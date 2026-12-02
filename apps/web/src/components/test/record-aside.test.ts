import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");
const screens = [
  "features/vault/ui/vault-screen/page-editor.tsx",
  "features/papers/ui/paper-note.tsx",
  "features/experiments/ui/experiment-detail-screen.tsx",
];

test("every record page folds its side panel through the one shared toggle", () => {
  for (const rel of screens) {
    const src = read(rel);
    assert.match(src, /useRecordAside\(\)/, rel);
    assert.match(src, /<RecordAsideToggle /, rel);
    assert.match(src, /record-grid--aside-shut/, rel);
    assert.doesNotMatch(src, /"record-aside:shut"/, `${rel} keeps its own copy of the fold state`);
  }
});
