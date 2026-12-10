/**
 * Mock B (0.9.13) puts the wiki back in the Library group as its own item,
 * so /wiki lights Wiki on the sidebar and the phone strip, not Notes.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { activeNavItem } from "@/registry";

test("Library lists Papers, Notes, Wiki, Graph, Lists", async () => {
  const { buildModuleRegistry } = await import("../registry");
  const library = buildModuleRegistry().navGroups.find((group) => group.key === "library");
  assert.deepEqual(library?.items.map((item) => item.label), ["Papers", "Notes", "Graph", "Wiki", "Lists"]);
});

test("on /wiki the sidebar and the phone strip light Wiki", async () => {
  const { buildModuleRegistry, groupForPath, phoneItems } = await import("../registry");
  const library = groupForPath("/wiki", buildModuleRegistry().navGroups);
  assert.equal(library?.key, "library");
  for (const items of [library?.items ?? [], phoneItems(library?.items ?? [])]) {
    assert.equal(activeNavItem(items, "/wiki")?.path, "/wiki");
    assert.equal(activeNavItem(items, "/wiki/some-page")?.path, "/wiki");
  }
});

test("a path an item also lights is matched like its own, and only on a whole segment", () => {
  const items = [{ key: "notes", path: "/notes", alsoActiveOn: ["/wiki"] }];
  assert.equal(activeNavItem(items, "/wiki")?.key, "notes");
  assert.equal(activeNavItem(items, "/wikis"), undefined);
});
