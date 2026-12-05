/**
 * Every message the worker has a handler for must get through the route
 * (crates/wf-core/src/ink/worker_route.rs). A kind the route does not know is
 * dropped without a word: `seamless` was, so a flowing note's wet ink stayed
 * clipped to the merged page, and `dispose` was, so the worker never closed
 * itself and the host's backstop killed it five seconds later.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";

import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const source = readFileSync(new URL("../worker/ink-worker.ts", import.meta.url), "utf8");
const handled = [...new Set([...source.matchAll(/case "([a-z-]+)"/g)].map((m) => m[1]!))];

test("the worker's handlers are all found", () => {
  assert.ok(handled.includes("seamless"));
  assert.ok(handled.includes("dispose"));
});

test("every handled message kind reaches its handler", () => {
  // The live stroke and the shown page match, so the scoped kinds pass too.
  const dropped = handled.filter((type) => {
    if (type === "samples-returned") return false; // a no-op on purpose
    const plan = readyCore().inkWorkerRoute({
      type,
      state: { liveStrokeId: 1, pageIndex: 0 },
      strokeId: 1,
      pageIndex: 0,
      predicted: undefined,
    });
    return plan.action !== type;
  });
  assert.deepEqual(dropped, []);
});
