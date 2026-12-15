import { test } from "node:test";
import assert from "node:assert/strict";
import { withDangerSeparators, type MenuItem } from "@/components/menu";

const kinds = (items: readonly MenuItem[]) => items.map((i) => (i.kind === "separator" ? "|" : i.id)).join(" ");

test("a divider sits above every destructive item", () => {
  const items: MenuItem[] = [
    { id: "edit", label: "Edit" },
    { id: "share", label: "Share" },
    { id: "delete", label: "Delete paper", danger: true },
  ];
  assert.equal(kinds(withDangerSeparators(items)), "edit share | delete");
});

test("no divider first, twice, or between two destructive items", () => {
  assert.equal(kinds(withDangerSeparators([{ id: "quit", label: "Quit", danger: true }])), "quit");
  assert.equal(
    kinds(withDangerSeparators([
      { id: "a", label: "A" },
      { id: "s", label: "", kind: "separator" },
      { id: "del", label: "Delete", danger: true },
      { id: "wipe", label: "Wipe", danger: true },
    ])),
    "a | del wipe",
  );
});

test("a menu without destructive items is unchanged", () => {
  const items: MenuItem[] = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
  assert.equal(withDangerSeparators(items), items);
});
