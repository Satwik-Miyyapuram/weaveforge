/**
 * The ink palette's fold is kept in the workspace settings file (I22), so a
 * folded palette stays folded on the next open and on the next device.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { PALETTE_FOLDED_KEY, readPaletteFolded, setPaletteFolded } from "../ui/use-palette-folded";

test("unfolded until someone folds it", () => {
  workspaceSettings.set(PALETTE_FOLDED_KEY, undefined);
  assert.equal(readPaletteFolded(), false);
});

test("folding writes the settings file and reads back", () => {
  setPaletteFolded(true);
  assert.equal(workspaceSettings.get(PALETTE_FOLDED_KEY), true);
  assert.equal(readPaletteFolded(), true);
  setPaletteFolded(false);
  assert.equal(readPaletteFolded(), false);
});

test("a hand-edited non-boolean reads as unfolded", () => {
  workspaceSettings.set(PALETTE_FOLDED_KEY, "yes");
  assert.equal(readPaletteFolded(), false);
  workspaceSettings.set(PALETTE_FOLDED_KEY, undefined);
});
