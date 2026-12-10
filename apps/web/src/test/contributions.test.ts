import assert from "node:assert/strict";
import test from "node:test";

import { type ContextMenuContribution, contributedMenuItems, paletteCommands } from "../lib/contributions";

/** A stand-in for a DOM element: only `closest` is read. */
const elementMatching = (selectors: readonly string[]) =>
  ({ closest: (s: string) => (selectors.includes(s) ? {} : null) }) as unknown as Element;

const paperMenu: ContextMenuContribution = {
  id: "mod.cite",
  selector: ".paper-card",
  items: () => [{ id: "cite", label: "Copy citation" }],
};

test("a menu contribution adds its items under a separator when the target matches", () => {
  const items = contributedMenuItems(elementMatching([".paper-card"]), [paperMenu]);
  assert.deepEqual(
    items.map((i) => i.kind ?? i.id),
    ["separator", "cite"],
  );
});

test("a menu contribution adds nothing when the target does not match", () => {
  assert.deepEqual(contributedMenuItems(elementMatching([".note"]), [paperMenu]), []);
});

test("a target that is not an element gets no contributions", () => {
  assert.deepEqual(contributedMenuItems(null, [paperMenu]), []);
  assert.deepEqual(contributedMenuItems({} as EventTarget, [paperMenu]), []);
});

test("a contribution that throws is skipped, the others still show", () => {
  const broken: ContextMenuContribution = {
    id: "mod.broken",
    selector: ".paper-card",
    items: () => {
      throw new Error("boom");
    },
  };
  const items = contributedMenuItems(elementMatching([".paper-card"]), [broken, paperMenu]);
  assert.deepEqual(
    items.map((i) => i.kind ?? i.id),
    ["separator", "cite"],
  );
});

test("palette commands keep their order and get a command: key", () => {
  let ran = "";
  const rows = paletteCommands([
    { id: "a", label: "A", run: () => (ran = "a") },
    { id: "b", label: "B", run: () => (ran = "b") },
  ]);
  assert.deepEqual(
    rows.map((r) => r.key),
    ["command:a", "command:b"],
  );
  rows[1]!.run();
  assert.equal(ran, "b");
});
