/**
 * Notes shows its list as soon as the notes are read. Paper and report titles feed only `[[link]]`
 * completion, so they load beside the list instead of holding it back (~150 ms on a 150-paper project).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../ui/vault-screen/vault-screen.tsx", import.meta.url)), "utf8");

test("the Notes loader does not wait for papers or report sections", () => {
  const loader = source.slice(source.indexOf("const loadScreen"), source.indexOf("useScreenData(\"vault\""));
  assert.ok(loader.length > 0, "loadScreen found");
  assert.doesNotMatch(loader, /loadLinkTargets|papers\.loadScreenData|report\.loadScreenData/);
});

test("link targets still load on the Notes screen", () => {
  assert.match(source, /loadLinkTargets\(/);
});
