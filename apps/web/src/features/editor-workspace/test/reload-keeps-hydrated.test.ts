/**
 * A reload whose file listing was read before a save landed sees a preview the saved body no longer
 * starts with, so the document comes back unhydrated. Swapping its open editor for a loader then
 * remounts it, and the editor's undo history and selection are lost (a canvas lost Undo after typing
 * a card). The reload keeps the open body and asks for the file's body again instead.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import type { Document } from "../application/parts";
import { keepHydratedBodies } from "../ui/workspace-screen-support";

const lazy = (kind: string) => kind === "vault_page";
const doc = (over: Partial<Document>): Document => ({
  kind: "vault_page", id: "a.canvas", title: "a", body: "", hydrated: false, path: "", ...over,
});

test("a document hydrated before the reload keeps its body and is asked for again", () => {
  const before = [doc({ body: "new full body", hydrated: true })];
  const next = [doc({ body: "old preview", hydrated: false })];
  const { documents, refetch } = keepHydratedBodies(before, next, lazy);
  assert.deepEqual(documents, [doc({ body: "new full body", hydrated: true })]);
  assert.deepEqual(refetch, [{ kind: "vault_page", id: "a.canvas" }]);
});

test("a document never hydrated stays a summary", () => {
  const next = [doc({ body: "preview" })];
  const { documents, refetch } = keepHydratedBodies([doc({ body: "preview" })], next, lazy);
  assert.equal(documents[0], next[0]);
  assert.deepEqual(refetch, []);
});

test("a document the reload hydrated, or of an eager kind, is taken as loaded", () => {
  const before = [doc({ body: "x", hydrated: true }), doc({ kind: "paper", id: "p", body: "s", hydrated: true })];
  const next = [doc({ body: "y", hydrated: true }), doc({ kind: "paper", id: "p", body: "t", hydrated: false })];
  const { documents, refetch } = keepHydratedBodies(before, next, lazy);
  assert.deepEqual(documents, next);
  assert.deepEqual(refetch, []);
});

test("the first load has nothing to keep", () => {
  const next = [doc({ body: "preview" })];
  assert.deepEqual(keepHydratedBodies(null, next, lazy), { documents: next, refetch: [] });
});
