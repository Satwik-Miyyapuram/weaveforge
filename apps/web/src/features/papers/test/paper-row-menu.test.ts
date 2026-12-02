/** The card's and the table row's right-click menu: one builder, so both offer the same actions. */
import assert from "node:assert/strict";
import test from "node:test";
import type { MenuItem } from "../../../components/menu";
import { paperRowMenuItems, rowHasRemoteReader } from "../ui/paper-row-menu";

const ids = (items: readonly MenuItem[]) => items.map((i) => i.id);

function menu(over: { hasReader?: boolean } = {}) {
  const ran: string[] = [];
  return {
    ran,
    items: paperRowMenuItems({
      hasReader: over.hasReader ?? true,
      openNote: () => ran.push("note"),
      openReader: () => ran.push("reader"),
      copyReference: () => ran.push("reference"),
      copyBibtex: () => ran.push("bibtex"),
    }),
  };
}

test("the row menu offers note, reader, reference and BibTeX, in that order", () => {
  assert.deepEqual(ids(menu().items), ["open-note", "open-reader", "copy-reference", "copy-bibtex"]);
});

test("no remote reader means no reader item", () => {
  assert.deepEqual(ids(menu({ hasReader: false }).items), ["open-note", "copy-reference", "copy-bibtex"]);
});

test("each item runs its own action", () => {
  const m = menu();
  for (const item of m.items) item.onSelect?.();
  assert.deepEqual(m.ran, ["note", "reader", "reference", "bibtex"]);
});

test("a remote reader is a URL, an arXiv ID or an open-access PDF", () => {
  assert.equal(rowHasRemoteReader({ url: "https://x.org/p.pdf" }), true);
  assert.equal(rowHasRemoteReader({ arxivId: "2401.00001" }), true);
  assert.equal(rowHasRemoteReader({ metadata: { openAccessPdf: "https://x.org/o.pdf" } }), true);
  assert.equal(rowHasRemoteReader({}), false);
  assert.equal(rowHasRemoteReader({ url: "", metadata: { openAccessPdf: 3 } }), false);
});
