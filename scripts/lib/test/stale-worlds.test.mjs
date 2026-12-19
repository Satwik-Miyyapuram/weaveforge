import assert from "node:assert/strict";
import { test } from "node:test";

import { STALE_WORLDS_LIMIT, playwrightWorlds, staleWorldsWarning } from "../stale-worlds.mjs";

const ctx = (name, type = "isolated") => ({ id: 1, name, origin: "https://app.localhost", auxData: { type } });

test("counts only Playwright's utility worlds, not the app's own world", () => {
  const contexts = [
    ctx("", "default"),
    ctx("__playwright_utility_world_page@4136d060f72630c30cebe09eaccb05ef"),
    ctx("__playwright_utility_world_page@47a2aecd776bdb036e796a294d18eb9a"),
    ctx("some extension world"),
  ];
  assert.equal(playwrightWorlds(contexts), 2);
});

test("no contexts and nameless contexts count as zero", () => {
  assert.equal(playwrightWorlds([]), 0);
  assert.equal(playwrightWorlds([{ id: 1 }]), 0);
});

test("up to the limit is quiet; past it the warning says to restart Dev", () => {
  assert.equal(staleWorldsWarning(0), null);
  assert.equal(staleWorldsWarning(STALE_WORLDS_LIMIT), null);
  const warning = staleWorldsWarning(STALE_WORLDS_LIMIT + 1);
  assert.match(warning, new RegExp(`${STALE_WORLDS_LIMIT + 1} Playwright worlds`));
  assert.match(warning, /restart WeaveForge Dev/);
});
