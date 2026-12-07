/**
 * A card far down the Overleaf list has not been seen, so its thumbnail has
 * not been asked for yet. It shows a still placeholder: pulsing every unseen
 * card kept the list animating forever, off screen.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { act, create } from "react-test-renderer";

import { OverleafProjectCard } from "../ui/overleaf-project-card";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** An observer whose element never comes near the screen. */
class NeverSeen {
  observe() {}
  disconnect() {}
}

test("an unseen card waiting for its thumbnail does not pulse", async () => {
  const g = globalThis as { IntersectionObserver?: unknown };
  const own = g.IntersectionObserver;
  g.IntersectionObserver = NeverSeen;
  try {
    let tree: ReturnType<typeof create> | undefined;
    await act(async () => {
      tree = create(createElement(OverleafProjectCard, {
        row: { id: "p-offscreen", name: "Thesis" } as never,
        meta: "",
        sessionId: "s1",
        authHeaders: (async () => ({})) as never,
        onOpen: () => {},
        pinned: false,
        onTogglePin: () => {},
      }), { createNodeMock: () => ({}) });
    });
    const pulsing = tree!.root.findAll((n) => typeof n.props.className === "string" && n.props.className.includes("is-loading"));
    assert.equal(pulsing.length, 0);
    await act(async () => tree!.unmount());
  } finally {
    g.IntersectionObserver = own;
  }
});
