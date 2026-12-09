/**
 * Every settings tab names a panel labelled by it (role="tabpanel", aria-labelledby="settings-tab-<id>"). The
 * Account tab had none, so a screen reader announced a tab that controlled nothing and the desktop explorer
 * spec found no panel to read.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));
const sources = readdirSync(UI)
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => readFileSync(UI + f, "utf8"));
const screen = readFileSync(UI + "settings-screen.tsx", "utf8");
const ids = [...screen.slice(screen.indexOf("const SETTINGS_TABS"), screen.indexOf("] as const")).matchAll(/id: "(\w+)"/g)].map(
  (m) => m[1]!,
);

test("the tab list is read", () => {
  assert.ok(ids.includes("account") && ids.length >= 10, ids.join(","));
});

for (const id of ids) {
  test(`the ${id} tab labels a tabpanel`, () => {
    const labelled = sources.some((s) =>
      [...s.matchAll(/role="tabpanel"[^>]*?aria-labelledby=\{?[^>]*?"settings-tab-(\w+)"/g)].some((m) => m[0].includes(`"settings-tab-${id}"`)),
    );
    assert.ok(labelled, `no role="tabpanel" with aria-labelledby "settings-tab-${id}"`);
  });
}
