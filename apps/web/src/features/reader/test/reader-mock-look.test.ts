/** Mock B reader: Notes/Outline side pane of tinted note cards, numbered pins in the margin, and a phone note sheet. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const reader = read("../ui/pdf-reader/pdf-reader.tsx");
const overlays = read("../ui/pdf-reader/overlays.tsx");
const sheet = read("../ui/pdf-reader/note-sheet.tsx");
const sidebar = read("../ui/annotation-sidebar.tsx");
const css = read("../../../app/styles/reader.css");

test("the side pane has two tabs, Notes then Outline, and Notes is the default", () => {
  assert.match(reader, /\{ value: "annotations" as const, label: "Notes"/);
  assert.match(reader, /\{ value: "outline" as const, label: "Outline"/);
  assert.ok(reader.indexOf('label: "Notes"') < reader.indexOf('label: "Outline"'));
  assert.match(reader, /usePersistedState<"outline" \| "references" \| "annotations">\(\s*"reader\.sidebar\.tab",\s*"annotations",/);
  assert.doesNotMatch(reader, /label: refs\.index\.references\.length/);
});

test("References stays one click away, under the outline", () => {
  assert.match(reader, /className="pdf-reader-side-refs"/);
  assert.match(reader, /setActiveSideTab\("references"\)/);
});

test("a note is a tinted card: a small label over the note's words", () => {
  assert.match(sidebar, /className="pdf-reader-note-card"/);
  assert.match(sidebar, /\["--note-tint" as string\]: a\.color/);
  assert.match(sidebar, /<span className="pdf-reader-note-label">/);
  assert.match(sidebar, /<span className="pdf-reader-note-text">/);
  assert.doesNotMatch(sidebar, /<h2>Annotations<\/h2>/);
  assert.match(css, /\.pdf-reader-note-card \{[^}]*color-mix\(in srgb, var\(--note-tint\)/);
});

test("filters and per-note actions wait until they are needed", () => {
  assert.match(sidebar, /const showFilters = annotations\.length > FILTER_AT/);
  assert.match(sidebar, /selectedId === a\.id && \(/);
});

test("the margin shows numbered pins in the note's colour, not cards", () => {
  assert.match(overlays, /className="pdf-reader-margin-pin"/);
  assert.match(overlays, /\{numbers\.get\(note\.annotation\.id\)\}/);
  assert.doesNotMatch(overlays, /pdf-reader-margin-note-comment/);
  assert.match(reader, /layoutMarginNotes\(pageAnnotations\(n\), pageProjection\(n\), MARGIN_PIN_HEIGHT\)/);
});

test("on a wide screen the pins step aside while the Notes pane shows the cards", () => {
  assert.match(reader, /pdf-reader-side is-list-open\$\{sideTab === "annotations" \? " is-notes" : ""\}/);
  assert.match(css, /\.pdf-reader:has\(\.pdf-reader-side\.is-notes\) \.pdf-reader-margin-pin \{ display: none; \}/);
});

test("a phone shows the picked note in a sheet: Edit, Open in notes, Next pin", () => {
  assert.match(sheet, /className="pdf-reader-note-sheet"/);
  assert.match(sheet, />\s*Edit\s*</);
  assert.match(sheet, />\s*Open in notes\s*</);
  assert.match(sheet, /Next pin/);
  assert.match(sheet, /\/papers\?paper=\$\{encodeURIComponent\(paperId\)\}/);
  assert.match(reader, /<NoteSheet/);
  assert.match(css, /@media \(min-width: 861px\) \{[^}]*\.pdf-reader-note-sheet \{ display: none; \}/);
});

test("the phone sheet floats above the tab bar and stands in for the ink pill", () => {
  assert.match(css, /\.pdf-reader-note-sheet \{[^}]*position: fixed;[^}]*bottom: var\(--nav-clear\);/);
  assert.match(css, /\.pdf-reader:has\(\.pdf-reader-note-sheet\) \.pdf-reader-pill \{ display: none; \}/);
});

test("the Notes / Outline tabs keep their own width instead of filling the pane", () => {
  assert.match(css, /\.pdf-reader-side-seg \{\s*display: inline-flex; flex: none;\s*\}/);
  assert.match(css, /\.pdf-reader-side-seg button \{\s*flex: none;/);
});
