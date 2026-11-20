/** P24: rows picked in the papers table get one menu that acts on all of them. */
import assert from "node:assert/strict";
import test from "node:test";
import type { MenuItem } from "../../../components/menu";
import { bulkPaperMenuItems, joinPaperTexts, runBulkStatus, toggleSelected } from "../ui/papers-bulk";

test("picking a row adds it, picking it again takes it out", () => {
  const one = toggleSelected(new Set<string>(), "a");
  assert.deepEqual([...one], ["a"]);
  assert.deepEqual([...toggleSelected(one, "b")].sort(), ["a", "b"]);
  assert.deepEqual([...toggleSelected(one, "a")], []);
  assert.deepEqual([...one], ["a"], "the old set is left as it was");
});

test("the bulk menu names the count and runs each action", () => {
  const ran: string[] = [];
  const items = bulkPaperMenuItems({
    count: 3,
    statuses: ["to_read", "read"],
    statusLabel: (s) => s.toUpperCase(),
    setStatus: (s) => ran.push(`status:${s}`),
    copyBibtex: () => ran.push("bibtex"),
    clear: () => ran.push("clear"),
  });
  const real = items.filter((i: MenuItem) => i.kind !== "separator");
  assert.deepEqual(real.map((i) => i.id), ["bulk-status", "bulk-bibtex", "bulk-clear"]);
  assert.match(String(real[0]!.label), /3 papers/);
  (real[0]!.submenu as MenuItem[])[1]!.onSelect?.();
  real[1]!.onSelect?.();
  real[2]!.onSelect?.();
  assert.deepEqual(ran, ["status:read", "bibtex", "clear"]);
});

test("a bulk status change skips read-only papers and counts failures", async () => {
  const replaced: string[] = [];
  const result = await runBulkStatus(
    {
      setStatus: async (id, status) => {
        if (id === "bad") throw new Error("offline");
        return { id, status } as never;
      },
      onReplace: (p) => replaced.push(p.id),
      isReadOnly: (id) => id === "shared",
    },
    ["a", "shared", "bad", "b"],
    "read",
  );
  assert.deepEqual(replaced, ["a", "b"]);
  assert.deepEqual(result, { changed: 2, failed: 1, skipped: 1 });
});

test("texts of the picked papers are joined by a blank line, missing ones left out", async () => {
  const text = await joinPaperTexts(["a", "gone", "b"], async (id) => (id === "gone" ? null : `@x{${id}}`));
  assert.equal(text, "@x{a}\n\n@x{b}");
});
