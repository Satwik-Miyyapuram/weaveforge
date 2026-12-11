/**
 * The wiki screen (mock B): Pages fills the left column at full height; Draft
 * and Health stack on the right. A phone stacks Pages over Health and opens
 * Draft from the ⋯ menu.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/entity-detail.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(at, css.indexOf("}", at));
};

test("pages spans both rows; draft over health on the right", () => {
  const layout = rule(".wiki-layout");
  assert.match(layout, /grid-template-areas:\s*"pages draft"\s*"pages health"/);
  assert.match(layout, /grid-template-rows:\s*auto 1fr/);
  assert.match(rule(".wiki-pages"), /grid-area:\s*pages;[^}]*align-self:\s*stretch/);
  assert.match(rule(".wiki-draft"), /grid-area:\s*draft/);
  assert.match(rule(".wiki-health"), /grid-area:\s*health/);
});

test("a tablet keeps two columns; only a phone stacks them, Draft behind its ⋯ item", () => {
  assert.doesNotMatch(css, /@media \(max-width: 1000px\) \{ \.wiki-layout/);
  const m = /@media \(max-width: (\d+)px\) \{\s*\.wiki-layout \{([^}]*)\}([^@]*)/.exec(css);
  assert.ok(m, "a stacking breakpoint");
  assert.ok(Number(m[1]) < 768, `stacks at ${m[1]}px`);
  assert.match(m[2] ?? "", /grid-template-areas:\s*"draft"\s*"pages"\s*"health"/);
  assert.match(m[3] ?? "", /\.wiki-draft:not\(\.is-open\) \{ display: none; \}/);
  assert.doesNotMatch(css, /wiki-draft-toggle/);
});

test("Draft is a ⋯ item, not a worded head button, as in the mock", () => {
  const screen = readFileSync(fileURLToPath(new URL("../ui/wiki-screen.tsx", import.meta.url)), "utf8");
  assert.doesNotMatch(screen, /wiki-draft-toggle/);
  assert.match(screen, /\{ id: "draft", label: "Draft new pages", onSelect: openDraft \}/);
  assert.match(screen, /function openDraft\(\) \{\s*setDraftOpen\(true\);\s*requestAnimationFrame\(\(\) => draftRef\.current\?\.scrollIntoView/);
});

test("Health rows are the mock's list rows: what is wrong, then Fix", () => {
  const screen = readFileSync(fileURLToPath(new URL("../ui/wiki-screen.tsx", import.meta.url)), "utf8");
  assert.match(screen, /<ul className="dashboard-list wiki-health-rows">/);
  assert.match(screen, /<RowButton\s+aria-expanded=\{openStep === step\.kind\}/);
  assert.match(screen, /<span className="home-row-action">Fix<\/span>/);
  assert.match(css, /:root:root \.wiki-health-rows \.wf-row \{ justify-content: space-between;/);
});

// Mock B: a muted 11px overline in light; a plain 400 caption in CRT and brutal.
test("cards take the mock's tag tones and small muted headings; actions wrap", () => {
  assert.match(css, /:root:root \.wiki-layout > \.card\[data-tag-tone\] \{[^}]*background: var\(--status-tint\) !important/);
  const head = /:root:root \.wiki-layout \.settings-group \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(head, /font: 600 var\(--fs-micro\)\/1\.5 var\(--font\)/);
  assert.match(head, /letter-spacing: 0\.06em/);
  assert.match(head, /color: var\(--muted\)/);
  assert.match(head, /text-transform: none/);
  // Mock B: 4px under a section heading, 8px under the Pages card head.
  assert.match(head, /margin: 0 0 var\(--s1\)/);
  assert.match(css, /:root:root \.wiki-pages > \.settings-group \{ margin-bottom: var\(--s2\); \}/);
  const brutal = readFileSync(fileURLToPath(new URL("../../../app/styles/brutal.css", import.meta.url)), "utf8");
  assert.match(brutal, /\[data-theme="crt"\]\):root \.wiki-layout \.settings-group \{ font-size: var\(--fs-xs\); font-weight: 400; letter-spacing: normal; \}/);
  assert.match(css, /\.wiki-layout \.screen-actions \{[^}]*flex-wrap: wrap/);
});

// Mock B phone: Health has no buttons; Re-check and Rebuild live in ⋯ there.
test("a phone hides Health's buttons and ⋯ offers Re-check and Rebuild", () => {
  const screen = readFileSync(fileURLToPath(new URL("../ui/wiki-screen.tsx", import.meta.url)), "utf8");
  assert.match(screen, /id: "recheck", label: "Re-check"/);
  assert.match(screen, /id: "rebuild", label: "Rebuild index page"/);
  assert.match(screen, /className="screen-actions wiki-health-actions"/);
  assert.match(css, /\.wiki-draft:not\(\.is-open\) \{ display: none; \}\s*\.wiki-health-actions \{ display: none; \}/);
  assert.doesNotMatch(screen, /for a closer read/);
});
