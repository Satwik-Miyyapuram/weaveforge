/**
 * The header count (design rules §3): beside the title on desktop with its
 * chips; on a phone a bare count shrinks to its number and chips get a row.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";

import { HeadCountInTitle, HeadCountRow } from "../head-count-view";

test("a count with chips sits beside the title as lead + state chips", () => {
  const html = renderToStaticMarkup(<HeadCountInTitle line="41 papers · 17 read · 9 skimmed" />);
  assert.match(html, /^<span class="head-count head-chips head-count--desk"><span>41 papers<\/span>/);
  assert.match(html, /<span class="state-chip" data-state="done" data-status="read">17 read<\/span>/);
  assert.match(html, /<span class="state-chip" data-state="attention" data-status="skimmed">9 skimmed<\/span>/);
  assert.doesNotMatch(html, /head-count--phone/);
  assert.match(renderToStaticMarkup(<HeadCountRow line="41 papers · 17 read · 9 skimmed" />), /^<p class="head-chips head-chips--phone"><span>41 papers<\/span><span class="state-chip"/);
});

test("a bare count shows its number on a phone, the full text as its tooltip", () => {
  const html = renderToStaticMarkup(<HeadCountInTitle line="9 notes" />);
  assert.match(html, /<span class="head-count head-chips head-count--desk"><span>9 notes<\/span><\/span>/);
  assert.match(html, /<span class="head-count head-count--phone" title="9 notes">9<\/span>/);
  assert.equal(renderToStaticMarkup(<HeadCountRow line="9 notes" />), "");
});

test("a line that is no count renders nothing", () => {
  for (const line of ["AI safety", undefined]) {
    assert.equal(renderToStaticMarkup(<HeadCountInTitle line={line} />), "");
    assert.equal(renderToStaticMarkup(<HeadCountRow line={line} />), "");
  }
});

// Mock B phone papers: "41 papers" and only the first chip ("17 read") under the title.
test("a phone's head row keeps only its first state chip", () => {
  const css = readFileSync(fileURLToPath(new URL("../../app/styles/rules.css", import.meta.url)), "utf8");
  const phone = css.match(/@media \(max-width: 899px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(phone, /\.head-chips--phone > \.state-chip ~ \.state-chip \{ display: none; \}/);
});
