import { before, test } from "node:test";
import assert from "node:assert/strict";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const stored = {
  localDepth: 2, localSeed: null, pinned: {}, selectedLists: [], selectedTags: [],
  settings: {
    boundedZoomScale: true, centerStrength: 0.05, chargeStrength: -22, colorBy: "status", colorGroups: [], edgeMode: "cites",
    groupBy: "none", hideOrphans: true, includeListsAsConcepts: true, layout: "force", linkDistance: 24, linkThickness: 1,
    minConceptDegree: 2, nodeColors: {}, nodePalette: "theme", nodeSize: 1, relationTypes: ["cites"], searchQuery: "",
    showAutoStyle: false, showConceptCooccurrence: false, showConcepts: false, textFadeThreshold: 0.55,
  },
};

test("parse and merge keep a stored showAutoStyle false", () => {
  const core = typedCore();
  assert.equal(core.parseGraphPersistedState(stored)?.settings.showAutoStyle, false);
  assert.equal(core.mergeGraphPersistedState(stored as never).settings.showAutoStyle, false);
});
