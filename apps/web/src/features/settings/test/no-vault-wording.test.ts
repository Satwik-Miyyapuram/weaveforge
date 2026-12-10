import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The app calls them notes and the workspace; "vault" is a word from the code.
const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("AI access and Overleaf labels say note and workspace, not vault", () => {
  assert.doesNotMatch(src("../ui/ai-access-panel.tsx"), /"Create a vault note"/);
  assert.match(src("../ui/ai-access-panel.tsx"), /create_vault_note: "Create a note"/);
  const overleaf = src("../../report/ui/overleaf-connect.tsx");
  assert.doesNotMatch(overleaf, /your vault/);
  assert.match(overleaf, /Edit the files in your workspace\./);
});
