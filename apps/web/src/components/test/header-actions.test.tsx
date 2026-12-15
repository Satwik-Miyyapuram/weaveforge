/**
 * The header's three actions (design rules §2): `+` creates the page's main
 * thing, `+▾` when there is more than one way to create, `⋯` holds the rest.
 * All three are icon only, named by aria-label and tooltip.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { AddButton, AddMenu, MoreMenu } from "../header-actions";

const noop = () => {};

test("+ is a square primary icon button named by its label", () => {
  const html = renderToStaticMarkup(<AddButton label="New note" onClick={noop} />);
  assert.match(html, /^<button type="button" aria-label="New note" title="New note" class="wf-btn wf-icon wf-primary">/);
  assert.match(html, /<svg/);
  assert.doesNotMatch(html, />New note</);
});

test("+▾ is one primary button: plus, a rule, a caret", () => {
  const html = renderToStaticMarkup(<AddMenu label="Add paper" items={[{ id: "a", label: "Add paper", onSelect: noop }]} />);
  assert.match(html, /class="wf-btn wf-primary"/);
  assert.match(html, /aria-label="Add paper"/);
  assert.match(html, /title="Add paper"/);
  assert.match(html, /<span class="add-split-rule" aria-hidden="true"><\/span>/);
  assert.match(html, /popover-caret/);
  assert.equal(html.match(/<button/g)?.length, 1);
});

test("⋯ is an icon button named More actions, no text", () => {
  const html = renderToStaticMarkup(<MoreMenu items={[{ id: "w", label: "Wiki", onSelect: noop }]} />);
  assert.match(html, /aria-label="More actions"/);
  assert.match(html, /class="wf-btn wf-icon"/);
  assert.doesNotMatch(html, />More</);
});

test("an empty ⋯ renders nothing", () => {
  assert.equal(renderToStaticMarkup(<MoreMenu items={[]} />), "");
});
