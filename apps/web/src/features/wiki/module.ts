import type { FeatureModule } from "@weaveforge/core";

/** The wiki is a Library item of its own (mock B, 0.9.13). */
export const wikiModule: FeatureModule = {
  id: "wiki",
  title: "Wiki",
  navGroup: "library",
  navItems: [{ key: "wiki", label: "Wiki", path: "/wiki", icon: "wiki" }],
  routes: [{ path: "/wiki", component: "wiki/WikiScreen" }],
};
