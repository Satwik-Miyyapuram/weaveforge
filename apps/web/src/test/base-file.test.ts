import assert from "node:assert/strict";
import test from "node:test";

import { baseRows, parseBaseFilters } from "../lib/base-file";

const BASE = `filters:
  and:
    - file.hasTag("thesis")
    - file.inFolder("notes/ch")
    - file.name.contains("intro")
views:
  - type: table
`;

test("a .base file's filters are read from its and-list; unknown lines are ignored", () => {
  assert.deepEqual(parseBaseFilters(BASE), [
    { kind: "tag", value: "thesis" },
    { kind: "folder", value: "notes/ch" },
    { kind: "name", value: "intro" },
  ]);
  assert.deepEqual(parseBaseFilters("views: []\n"), []);
  assert.deepEqual(parseBaseFilters("filters:\n  and:\n    - formula.x > 2\n"), []);
});

const doc = (path: string, body: string) => ({ kind: "vault_page", id: path, title: path.split("/").pop()!.replace(/\.note\.md$/, ""), path, body });

test("rows are the notes matching every filter, by title; raw files are left out", () => {
  const docs = [
    doc("notes/ch/Intro one.note.md", "text #thesis"),
    doc("notes/ch/Intro two.note.md", "---\ntags: [thesis, x]\n---\nbody"),
    doc("notes/ch/Methods.note.md", "#thesis"),
    doc("notes/other/Intro three.note.md", "#thesis"),
    doc("notes/ch/Intro four.note.md", "#thesisish"),
    doc("notes/ch/Intro.canvas", "#thesis"),
  ];
  const filters = parseBaseFilters(BASE);
  assert.deepEqual(baseRows(docs, filters).map((d) => d.title), ["Intro one", "Intro two"]);
  assert.equal(baseRows(docs, []).length, 5);
});
