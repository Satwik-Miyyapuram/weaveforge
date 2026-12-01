import { before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { loadTestCore } from "@/lib/test/load-test-core";
import { filterLocal } from "../ui/local-filter";

before(async () => {
  await loadTestCore();
});

describe("filterLocal", () => {
  const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const links = [
    { source: "a", target: "b" },
    { source: "b", target: "c" },
  ];

  it("returns the inputs uncopied when there is no local set", () => {
    const out = filterLocal(nodes, links, null);
    assert.equal(out.nodes, nodes);
    assert.equal(out.links, links);
  });

  it("filters nodes and links by the local set", () => {
    const out = filterLocal(nodes, links, new Set(["a", "b"]));
    assert.deepEqual(
      out.nodes.map((n) => n.id),
      ["a", "b"],
    );
    assert.equal(out.links.length, 1);
  });
});
