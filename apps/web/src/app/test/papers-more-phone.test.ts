/**
 * Mock B's Papers ⋯ sheet on a phone lists the Zotero imports beside Wiki and
 * Check citations, each with an icon. The wide screen keeps Zotero under +▾.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const tsx = read("../../features/papers/ui/papers-list.tsx");
const css = read("../styles/overlays.css");
const more = tsx.slice(tsx.indexOf("<MoreMenu"), tsx.indexOf("</ScreenHead>"));

test("the ⋯ menu holds the Zotero items for phones, with icons on every row", () => {
  assert.match(more, /id: "zotero-sync-more"[\s\S]*?phoneOnly: true/);
  assert.match(more, /id: "zotero-local-more"[\s\S]*?phoneOnly: true/);
  for (const id of ["zotero-sync-more", "zotero-local-more", "wiki", "citations"]) {
    assert.match(more, new RegExp(`id: "${id}"[^}]*icon:`), `${id} has an icon`);
  }
});

test("phone-only rows hide at 600px and up", () => {
  assert.match(css, /@media \(min-width: 600px\) \{[^}]*\.menu-row--phone \{[^}]*display:\s*none/);
});
