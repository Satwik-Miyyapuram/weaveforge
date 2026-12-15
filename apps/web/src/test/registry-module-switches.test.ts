import assert from "node:assert/strict";
import test from "node:test";

/** A module switched off in settings.json leaves the nav, its group and the route list. */
test("a switched-off module drops out of every registry list", async () => {
  const { buildModuleRegistry } = await import("../registry");
  const on = buildModuleRegistry(undefined, { disabled: [] });
  assert.ok(on.modules.some((m) => m.id === "plan"), "plan must be in this build for the test to mean anything");
  const off = buildModuleRegistry(undefined, { disabled: ["plan"] });
  assert.ok(!off.modules.some((m) => m.id === "plan"));
  assert.ok(!off.webModules.some((m) => m.id === "plan"));
  assert.ok(!off.navItems.some((i) => i.key === "plan"));
  assert.ok(!off.navGroups.flatMap((g) => g.items).some((i) => i.key === "plan"));
});

test("switching off Home or Settings changes nothing", async () => {
  const { buildModuleRegistry } = await import("../registry");
  const on = buildModuleRegistry(undefined, { disabled: [] });
  const off = buildModuleRegistry(undefined, { disabled: ["dashboard", "settings", "editor-workspace"] });
  assert.deepEqual(
    off.allModules.map((m) => m.id),
    on.allModules.map((m) => m.id),
  );
});

test("a combined view replaces its members in the nav groups", async () => {
  const { buildModuleRegistry } = await import("../registry");
  const reg = buildModuleRegistry(undefined, { disabled: [] }, [{ id: "library", label: "Library", modules: ["papers", "vault"] }]);
  const keys = reg.navGroups.flatMap((g) => g.items.map((i) => i.key));
  assert.ok(keys.includes("view:library"));
  assert.ok(!keys.includes("papers"));
  assert.ok(reg.modules.some((m) => m.id === "papers"), "the members stay on; only their nav entries go");
});
