import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** A remembered search left a stale query in the box after reload: the notes search starts empty on every visit. */
const src = readFileSync(fileURLToPath(new URL("../ui/vault-screen/vault-screen.tsx", import.meta.url)), "utf8");

test("the notes search is not persisted", () => {
  assert.doesNotMatch(src, /thesis\.notes\.search/);
  assert.match(src, /const \[search, setSearch\] = useState\(""\);/);
});
