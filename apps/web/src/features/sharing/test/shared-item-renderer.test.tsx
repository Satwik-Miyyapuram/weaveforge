import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

import type { SharedItemDetail } from "../application/parts";
import { SharedItemRenderer } from "../ui/shared-item-renderer";

/**
 * The non-paper share cards share one shell (33-21, mock B): a type icon and
 * the title, "<who> shared a <kind>", the kind's body, and a foot that opens
 * with state chips and always ends in Open.
 */

const base = { ownerId: "owner-1", canComment: false } as const;

const ITEMS: Record<string, SharedItemDetail> = {
  vault: {
    ...base,
    kind: "vault_page",
    id: "v1",
    title: "Notes",
    status: "",
    vaultPage: { id: "v1", title: "Notes", body: "Some   body text", sortOrder: 0, createdAt: "", updatedAt: "" },
  } as unknown as SharedItemDetail,
  experiment: {
    ...base,
    kind: "experiment",
    id: "e1",
    title: "Run",
    status: "",
    experiment: { id: "e1", name: "Run", hypothesis: "It works", metrics: { acc: 0.22 } },
  } as unknown as SharedItemDetail,
  milestone: { ...base, kind: "milestone", id: "m1", title: "Ship", status: "open" } as unknown as SharedItemDetail,
};

function render(item: SharedItemDetail, filesMode = false): string {
  // The copy button reads the router; a stub one is enough to render.
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(SharedItemRenderer, { item, ownerName: "Ada", canComment: true, filesMode }),
    ),
  );
}

for (const [name, item] of Object.entries(ITEMS)) {
  test(`${name} share card keeps the shared shell (33-21)`, () => {
    const html = render(item);
    assert.match(html, /^<li class="card exp-item shared-item">/);
    assert.match(html, /<div class="card-head shared-card-head"><span class="shared-type-icon" aria-hidden="true"><svg[^]*?<\/svg><\/span><h3 class="card-title"><span class="markdown-inline">[^<]+<\/span><\/h3><\/div><p class="muted shared-line">Ada shared an? (note|experiment|milestone)<\/p>/);
    assert.match(html, /<div class="card-foot shared-item-foot"><span class="shared-chips">.*<span class="state-chip" data-state="idle">Can comment<\/span><\/span>/);
    assert.doesNotMatch(html, /shared-tags|Shared by/);
    assert.match(html, /<div class="card-foot shared-item-foot">.*aria-label="Open".*<\/div><\/li>$/);
  });
}

test("each kind keeps its own body and foot buttons (33-21)", () => {
  assert.match(render(ITEMS.vault!), /<p class="muted">Some body text<\/p>/);
  assert.match(render(ITEMS.experiment!), /<div class="markdown muted"><p>It works<\/p><\/div>.*<em>acc<\/em>/);
  assert.match(render(ITEMS.milestone!), /<span class="state-chip" data-state="active">Open<\/span>/);
});

test("each status chip takes its own status token: Done, In progress and Planned differ", () => {
  for (const [status, label] of [["done", "Done"], ["in_progress", "In progress"], ["planned", "Planned"]]) {
    const html = render({ ...ITEMS.milestone!, status } as SharedItemDetail);
    assert.match(html, new RegExp(`data-status="${status}">${label}<`));
  }
});

test("a plain share card names its status once, as a chip: the icon already says what it is", () => {
  const html = render({ ...ITEMS.milestone!, status: "in_progress" } as SharedItemDetail);
  assert.doesNotMatch(html, /<em>type<\/em>|<em>status<\/em>/);
  assert.match(html, /<span class="state-chip" data-state="active" data-status="in_progress">In progress<\/span>/);
  const paper = render({ ...ITEMS.milestone!, kind: "paper", status: "to_read" } as SharedItemDetail);
  assert.doesNotMatch(paper, />to_read</);
  assert.match(paper, />To read</);
});

test("a relay experiment snapshot (0.9.12) reads on its card: no link, no copy to library", () => {
  const html = render({ ...ITEMS.experiment!, id: "exp-a", relayKey: "exp-a" } as SharedItemDetail);
  assert.match(html, /<div class="markdown muted"><p>It works<\/p><\/div>.*<em>acc<\/em>/);
  assert.doesNotMatch(html, /<a /);
  assert.doesNotMatch(html, /aria-label="Open"/);
  assert.doesNotMatch(html, /library/i);
});

const paper = {
  ...base,
  kind: "paper",
  id: "p1",
  title: "Paper",
  status: "",
  paper: { id: "p1", title: "Paper", authors: [], tags: [], status: "to_read", metadata: {} },
} as unknown as SharedItemDetail;

test("an old org share in files mode reads on its card: no link to a screen that cannot open it", () => {
  // Files-mode screens read the recipient's own files, so a database share
  // opened as an empty plan or "Experiment not found".
  for (const item of [...Object.values(ITEMS), paper]) {
    const html = render(item, true);
    assert.doesNotMatch(html, /<a /, item.kind);
    assert.doesNotMatch(html, /library|copy/i, item.kind);
    assert.match(html, /Shared before project files: ask them to share it again to open it\./, item.kind);
  }
});

test("a relay share in files mode still opens", () => {
  const html = render({ ...ITEMS.vault!, id: "k1", relayKey: "k1" } as SharedItemDetail, true);
  assert.match(html, /<a [^>]*href="[^"]*k1/);
  assert.doesNotMatch(html, /Shared before project files/);
});

test("a relay note or paper card offers no library pin: a pin of a share key never lists anywhere", () => {
  for (const kind of ["vault_page", "paper"] as const) {
    const item = { kind, id: "k2", relayKey: kind === "paper" ? "pap-k2" : "k2", title: "T", ownerId: "o" } as SharedItemDetail;
    const html = render(item, true);
    assert.match(html, /<a [^>]*href="[^"]*relay=/, kind);
    assert.doesNotMatch(html, /Add to library/, kind);
  }
});

test("the shared screen tells the cards when it runs on files", () => {
  const screen = readFileSync(fileURLToPath(new URL("../ui/shared-with-me-screen.tsx", import.meta.url)), "utf8");
  assert.match(screen, /filesMode=\{getContainer\(\)\.workspace\.filesMode\}/);
});

test("shared note and paper cards preview like the library's cards: plain text, no template", () => {
  const note = render({
    ...ITEMS.vault!,
    vaultPage: { ...(ITEMS.vault as { vaultPage: object }).vaultPage, body: "# Heading\n\n**Bold** idea" },
  } as SharedItemDetail);
  assert.match(note, /<p class="muted">Bold idea<\/p>/);
  const summary = [
    "<!-- wf:generated:metadata -->\n# Paper\n- Authors:\n<!-- /wf:generated:metadata -->",
    "## Notes\n<!-- wf:editable:notes -->\nYour notes stay here across re-renders.\n<!-- /wf:editable:notes -->",
    "Read section 3 again.",
  ].join("\n\n");
  const html = render({ ...paper, paper: { ...paper.paper, summary } } as SharedItemDetail);
  assert.doesNotMatch(html, /wf:generated|Authors:|Your notes stay here/);
  assert.match(html, /Read section 3 again\./);
});

test("a shared paper card has the same head: icon, title, who shared it, and its status as a chip", () => {
  const html = render(paper);
  assert.match(html, /<span class="shared-type-icon" aria-hidden="true"><svg/);
  assert.match(html, /<p class="muted shared-line">Ada shared a paper<\/p>/);
  assert.match(html, /<span class="state-chip" data-state="active" data-status="to_read">To read<\/span>/);
  assert.doesNotMatch(html, /shared-tags|Shared by|<em>status<\/em>/);
});
