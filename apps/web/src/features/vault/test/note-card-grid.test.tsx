import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { VaultPageSummary } from "@weaveforge/core";

import { NoteCardGrid } from "../ui/vault-screen/note-card-grid";

const n = (id: string) => ({ id, title: id, bodyPreview: "", sortOrder: 0 }) as unknown as VaultPageSummary;

function headings(mine: number, unpinned: number, shared: number): string[] {
  const html = renderToStaticMarkup(
    createElement(NoteCardGrid, {
      mine: Array.from({ length: mine }, (_, i) => n(`m${i}`)),
      unpinned: Array.from({ length: unpinned }, (_, i) => n(`u${i}`)),
      shared: Array.from({ length: shared }, (_, i) => n(`s${i}`)),
      isPinned: () => true,
      sharedOwnerName: () => undefined,
      onOpen: () => {},
      onChanged: () => {},
    }),
  );
  return [...html.matchAll(/<h4[^>]*>([^<]*)<\/h4>/g)].map((m) => m[1]!);
}

test("sections show only when they have notes (34-25)", () => {
  assert.deepEqual(headings(1, 1, 1), ["Pinned", "All notes", "Shared with you"]);
  assert.deepEqual(headings(0, 3, 0), []);
  assert.deepEqual(headings(0, 0, 2), ["Shared with you"]);
});

test("'All notes' is labelled only under a Pinned section (34-25)", () => {
  assert.deepEqual(headings(2, 0, 0), ["Pinned"]);
  assert.deepEqual(headings(0, 2, 1), ["Shared with you"]);
});

test("nothing to show renders nothing (34-25)", () => {
  assert.deepEqual(headings(0, 0, 0), []);
});

test("a card shows how long ago it was edited, under the title", async () => {
  const { NoteCard } = await import("../ui/vault-screen/note-card");
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000 - 60_000).toISOString();
  const html = renderToStaticMarkup(
    createElement(NoteCard, {
      page: { ...n("a1"), updatedAt: twoDaysAgo } as VaultPageSummary,
      readOnly: true,
      onOpen: () => {},
      onChanged: () => {},
    }),
  );
  assert.match(html, /<p class="entity-card-meta">2d<\/p>/);
});

test("a canvas card says Canvas, never its JSON", async () => {
  // CardColumns lays out on the client, so the card is rendered on its own.
  const { NoteCard } = await import("../ui/vault-screen/note-card");
  const body = '{"nodes":[{"id":"a","type":"text","text":"#idea"}],"edges":[]}';
  const card = (kind: string | null) =>
    renderToStaticMarkup(
      createElement(NoteCard, {
        page: { ...n("c1"), kind, bodyPreview: body } as VaultPageSummary,
        // Read-only: no menu, so no Share button reaching for the app container.
        readOnly: true,
        onOpen: () => {},
        onChanged: () => {},
      }),
    );
  const canvas = card("canvas");
  assert.match(canvas, />Canvas</);
  assert.doesNotMatch(canvas, /nodes/);
  assert.doesNotMatch(canvas, /idea/, "no hashtags read out of the JSON");
  // A plain note with the same body still shows its text.
  assert.match(card(null), /nodes/);
});

test("a note deleted under Undo leaves the grid itself, so the columns are dealt once", async () => {
  // A hidden card that only renders nothing keeps its slot in the round-robin
  // deal; the reload then removes it and every later card jumps a column.
  const { loadTestCore } = await import("@/lib/test/load-test-core");
  await loadTestCore();
  const { toasts } = await import("@/lib/toast/parts");
  toasts.deferDelete({ keys: ["note:m0"], message: "x", commit: () => undefined });
  try {
    assert.deepEqual(headings(1, 1, 0), [], "the only pinned note is hidden, so no Pinned section");
  } finally {
    toasts.undoLatest();
  }
});
