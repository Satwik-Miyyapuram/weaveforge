/**
 * A suggestion the folder inbox imports while the review screen is open must
 * show there. The inbox announces AI_PROPOSALS_CHANGED_EVENT; the screen used
 * to load its list once, so the nav badge counted a suggestion the screen said
 * was not there ("Nothing to review") until the person left and came back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/ai-proposal-review-screen.tsx", import.meta.url)), "utf8");

test("the review screen reloads when suggestions change", () => {
  assert.match(src, /addEventListener\(AI_PROPOSALS_CHANGED_EVENT, onChange\)/);
  assert.match(src, /removeEventListener\(AI_PROPOSALS_CHANGED_EVENT, onChange\)/);
});
