/**
 * Escape closes the graph settings drawer, as its backdrop comment promises
 * and as every other overlay in the app does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const drawer = readFileSync(fileURLToPath(new URL("../ui/graph-settings-drawer.tsx", import.meta.url)), "utf8");

test("the settings drawer closes on Escape while open", () => {
  assert.match(drawer, /useEscapeToClear\(open, onClose\);/);
  // Hooks run before the closed drawer returns null.
  assert.ok(drawer.indexOf("useEscapeToClear(open, onClose);") < drawer.indexOf("if (!open) return null;"));
});
