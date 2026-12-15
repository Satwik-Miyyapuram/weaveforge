/**
 * The sidebar sits outside the `/mods` route, so the route says which mod page
 * it shows and the sidebar opens the Mods group on it and marks it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { shownModPage } from "../lib/mods/shown-page";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

test("the store tells its listeners when the shown page changes, once", () => {
  const seen: (string | null)[] = [];
  const stop = shownModPage.subscribe(() => seen.push(shownModPage.get()));
  shownModPage.set("wc:main");
  shownModPage.set("wc:main");
  shownModPage.set(null);
  stop();
  shownModPage.set("bc:main");
  assert.deepEqual(seen, ["wc:main", null]);
  shownModPage.set(null);
});

test("the mod page sets it and the sidebar matches with it", () => {
  assert.match(read("components/mod-page-screen.tsx"), /shownModPage\.set\(id\)/);
  const tabbar = read("app/tabbar.tsx");
  assert.match(tabbar, /modNavPath\(/);
  assert.match(tabbar, /shownModPage\.subscribe/);
});
