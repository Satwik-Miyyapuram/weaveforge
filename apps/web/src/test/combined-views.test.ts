/**
 * Combined views (mods plan 4h): one nav entry hosting several modules, e.g.
 * Library = Papers + Notes. Declared under `views` in settings.json.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { FeatureModule } from "@weaveforge/core";

import { LIBRARY_VIEW, applyCombinedViews, combinedViewPath, newViewId, parseCombinedViews, viewModules, withView, withoutView } from "../lib/combined-views";

const mod = (id: string, navGroup?: string): FeatureModule => ({
  id,
  title: id.toUpperCase(),
  navGroup,
  navItems: [{ key: id, label: id.toUpperCase(), path: `/${id}`, icon: id }],
  routes: [],
});
const papers = mod("papers", "library");
const vault = mod("vault", "library");
const plan = mod("plan", "work");
const library = { id: "library", label: "Library", icon: "book", modules: ["papers", "vault"] };

test("parse keeps well-formed views and drops the rest", () => {
  const raw = [library, { id: "", label: "x", modules: ["papers"] }, { id: "a", modules: ["papers"] }, { id: "b", label: "B", modules: "papers" }, null, 3];
  assert.deepEqual(parseCombinedViews(raw), [library]);
  assert.deepEqual(parseCombinedViews(undefined), []);
  assert.deepEqual(parseCombinedViews({ library }), []);
});

test("parse drops a repeated id and non-string module ids, and the icon is optional", () => {
  const raw = [{ id: "l", label: "L", modules: ["papers", 4] }, { id: "l", label: "Again", modules: ["vault"] }];
  assert.deepEqual(parseCombinedViews(raw), [{ id: "l", label: "L", modules: ["papers"] }]);
});

test("a view's path carries its id", () => {
  assert.equal(combinedViewPath("library"), "/view?id=library");
  assert.equal(combinedViewPath("a b"), "/view?id=a%20b");
});

test("viewModules lists the view's modules that are on, in the view's order", () => {
  assert.deepEqual(viewModules({ ...library, modules: ["vault", "gone", "papers"] }, [papers, vault]).map((m) => m.id), ["vault", "papers"]);
});

test("a view takes its members' place in the first member's group", () => {
  const groups = applyCombinedViews([{ key: "library", label: "Library", icon: "book", items: [...papers.navItems, ...mod("lists").navItems, ...vault.navItems] }], [library], [papers, vault]);
  assert.deepEqual(groups[0]?.items.map((i) => i.key), ["view:library", "lists"]);
  assert.equal(groups[0]?.items[0]?.path, "/view?id=library");
  assert.equal(groups[0]?.items[0]?.label, "Library");
  assert.equal(groups[0]?.items[0]?.icon, "book");
});

test("members from another group leave that group, and an emptied group goes", () => {
  const groups = applyCombinedViews(
    [
      { key: "library", label: "Library", icon: "book", items: [...papers.navItems] },
      { key: "work", label: "Work", icon: "flask", items: [...plan.navItems] },
    ],
    [{ id: "mix", label: "Mix", modules: ["papers", "plan"] }],
    [papers, plan],
  );
  assert.deepEqual(groups.map((g) => [g.key, g.items.map((i) => i.key)]), [["library", ["view:mix"]]]);
});

test("a view with no member on changes nothing", () => {
  const groups = [{ key: "work", label: "Work", icon: "flask", items: [...plan.navItems] }];
  assert.deepEqual(applyCombinedViews(groups, [library], [plan]), groups);
});

test("the Library view joins Papers and Notes, added once", () => {
  const once = withView([], LIBRARY_VIEW);
  assert.deepEqual(once, [{ id: "library", label: "Library", modules: ["papers", "vault"] }]);
  assert.equal(withView(once, LIBRARY_VIEW), once);
});

test("removing a view keeps the rest in order", () => {
  const views = [LIBRARY_VIEW, { id: "b", label: "B", modules: ["plan"] }];
  assert.deepEqual(withoutView(views, "library"), [{ id: "b", label: "B", modules: ["plan"] }]);
});

test("a new view's id comes from its name and never repeats", () => {
  assert.equal(newViewId("My Work!", []), "my-work");
  assert.equal(newViewId("My Work", [{ id: "my-work", label: "x", modules: [] }]), "my-work-2");
  assert.equal(newViewId("  ", []), "view");
});
