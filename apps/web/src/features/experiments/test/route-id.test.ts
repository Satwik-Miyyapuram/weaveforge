/**
 * `/experiments/[id]` hands the page its id still percent-encoded. A files-mode
 * id is a workspace path, so the link encodes its "/" and the page decodes it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { experimentIdFromRoute } from "../ui/route-id";

test("a files-mode path id comes back whole", () => {
  assert.equal(
    experimentIdFromRoute("P%2Fexperiments%2Fa%20b.experiment.md"),
    "P/experiments/a b.experiment.md",
  );
});

test("a plain id is unchanged", () => {
  assert.equal(experimentIdFromRoute("3f2b9c1e-0000-4000-8000-000000000001"), "3f2b9c1e-0000-4000-8000-000000000001");
});

test("a malformed escape is kept as typed instead of throwing", () => {
  assert.equal(experimentIdFromRoute("100%"), "100%");
});
