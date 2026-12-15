/**
 * Mod importers and exporters as menu rows: one "Import …" row per importer on
 * the Notes menu, one "Export as …" row per exporter on a note's menu. A
 * failing exporter reports instead of throwing out of the menu.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  exporterMenuItems,
  importerAccept,
  importerMenuItems,
  type ExporterContribution,
  type ImporterContribution,
} from "../lib/contributions";

const bib: ImporterContribution = { id: "bib", label: "BibTeX", extensions: [".bib"], import: async (f) => ({ title: f.name, body: f.text }) };
const ris: ImporterContribution = { id: "ris", label: "RIS", extensions: [".ris", ".txt"], import: async (f) => ({ title: f.name, body: f.text }) };
const html: ExporterContribution = { id: "html", label: "HTML", extension: ".html", export: (n) => `<h1>${n.title}</h1>${n.body}` };
const bad: ExporterContribution = { id: "bad", label: "Broken", extension: ".x", export: () => { throw new Error("boom"); } };

test("no importers or exporters adds no rows", () => {
  assert.deepEqual(importerMenuItems([], () => {}), []);
  assert.deepEqual(exporterMenuItems([], async () => ({ title: "", body: "" }), () => {}, () => {}), []);
});

test("one import row per importer, picking hands back that importer", () => {
  const picked: string[] = [];
  const rows = importerMenuItems([bib, ris], (i) => picked.push(i.id));
  assert.deepEqual(rows.map((r) => r.label), ["Import BibTeX…", "Import RIS…"]);
  assert.match(rows[1]?.title ?? "", /\.ris, \.txt/);
  rows[0]?.onSelect?.();
  assert.deepEqual(picked, ["bib"]);
});

test("the file picker accepts the importer's extensions", () => {
  assert.equal(importerAccept(ris), ".ris,.txt");
});

test("an export row saves the note under its title and the exporter's extension", async () => {
  const saved: { name: string; text: string }[] = [];
  const rows = exporterMenuItems([html], async () => ({ title: "My note", body: "hi" }), (name, text) => saved.push({ name, text }), () => {});
  assert.deepEqual(rows.map((r) => r.label), ["Export as HTML"]);
  await rows[0]?.onSelect?.();
  assert.deepEqual(saved, [{ name: "My note.html", text: "<h1>My note</h1>hi" }]);
});

test("a failing exporter reports its error and saves nothing", async () => {
  const saved: string[] = [];
  const errors: string[] = [];
  const rows = exporterMenuItems([bad], async () => ({ title: "n", body: "" }), (name) => saved.push(name), (e) => errors.push(String(e)));
  await rows[0]?.onSelect?.();
  assert.deepEqual(saved, []);
  assert.match(errors[0] ?? "", /boom/);
});
