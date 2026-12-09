/**
 * A reload right after an appearance change: the settings file's pagehide handler is added on mount,
 * the appearance flush only on the first change, so it ran after the file had closed and the change
 * sat on the file's 500 ms timer when the page went away. The close handler now saves it first.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/workspace-settings-sync.tsx", import.meta.url)), "utf8");

test("the settings close handler saves a waiting appearance change before closing the file", () => {
  const close = /const close = \(\) => \{([^}]*)\};/.exec(src)?.[1] ?? "";
  const flushAt = close.indexOf("flushAppearanceSave()");
  const closeAt = close.indexOf("workspaceSettings.close()");
  assert.ok(flushAt >= 0, "close calls flushAppearanceSave");
  assert.ok(closeAt > flushAt, "the appearance is flushed before the file closes");
});
