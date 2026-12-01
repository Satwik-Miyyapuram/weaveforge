import assert from "node:assert/strict";
import test from "node:test";

import type { LogEntry } from "@weaveforge/core";
import {
  appendToEntryBody,
  findEntryForDay,
  localDayOf,
  saveLogDraft,
} from "../application/log-draft";

function entry(id: string, entryDate: string, createdAt: string, body = `body ${id}`): LogEntry {
  return { id, entryDate, createdAt, body, kind: "daily", links: [] } as LogEntry;
}

test("localDayOf formats the local calendar date as yyyy-mm-dd with padding", () => {
  assert.equal(localDayOf(new Date(2026, 10, 20, 9, 30)), "2026-11-20");
  assert.equal(localDayOf(new Date(2026, 0, 5, 0, 5)), "2026-01-05");
});

test("findEntryForDay returns undefined when no entry is on that day", () => {
  const entries = [entry("a", "2026-11-19", "2026-11-19T10:00:00Z")];
  assert.equal(findEntryForDay(entries, "2026-11-20"), undefined);
  assert.equal(findEntryForDay([], "2026-11-20"), undefined);
});

test("findEntryForDay finds today's entry and ignores other days", () => {
  const entries = [
    entry("old", "2026-11-19", "2026-11-19T10:00:00Z"),
    entry("today", "2026-11-20", "2026-11-20T08:00:00Z"),
  ];
  assert.equal(findEntryForDay(entries, "2026-11-20")?.id, "today");
});

test("findEntryForDay prefers the most recently created entry when a day has several", () => {
  const entries = [
    entry("first", "2026-11-20", "2026-11-20T08:00:00Z"),
    entry("later", "2026-11-20", "2026-11-20T15:00:00Z"),
  ];
  assert.equal(findEntryForDay(entries, "2026-11-20")?.id, "later");
});

test("appendToEntryBody separates the old and new text with a blank line", () => {
  assert.equal(appendToEntryBody("Read two papers.\n", "Wrote notes."), "Read two papers.\n\nWrote notes.");
});

test("appendToEntryBody keeps only the addition when the existing body is blank", () => {
  assert.equal(appendToEntryBody("  \n", "Wrote notes."), "Wrote notes.");
  assert.equal(appendToEntryBody("", "Wrote notes."), "Wrote notes.");
});

/** An in-memory logbook: `entries` is what is on disk now. */
function fakeLogbook(entries: LogEntry[]) {
  const updates: { id: string; body: string }[] = [];
  const adds: string[] = [];
  return {
    updates,
    adds,
    loadEntries: async () => entries,
    update: async (id: string, patch: { body: string; kind: LogEntry["kind"] }) => {
      updates.push({ id, body: patch.body });
      return { ...entries.find((e) => e.id === id)!, ...patch };
    },
    add: async (draft: { body: string; kind: LogEntry["kind"] }) => {
      adds.push(draft.body);
      return entry("new", "2026-11-20", "2026-11-20T12:00:00Z", draft.body);
    },
  };
}

test("saveLogDraft appends to today's entry as it is on disk now, keeping edits made elsewhere", async () => {
  // The form loaded "old" when it opened; another window then saved "old + edit".
  const onDisk = [entry("t", "2026-11-20", "2026-11-20T09:00:00Z", "old\n\nedited elsewhere")];
  const logbook = fakeLogbook(onDisk);
  const saved = await saveLogDraft(logbook, { body: "new line", kind: "daily" }, "2026-11-20", true);
  assert.deepEqual(logbook.updates, [{ id: "t", body: "old\n\nedited elsewhere\n\nnew line" }]);
  assert.deepEqual(logbook.adds, []);
  assert.equal(saved.appended, true);
});

test("saveLogDraft creates an entry when asked to, or when today's entry is gone", async () => {
  const create = fakeLogbook([entry("t", "2026-11-20", "2026-11-20T09:00:00Z")]);
  assert.equal((await saveLogDraft(create, { body: "x", kind: "daily" }, "2026-11-20", false)).appended, false);
  assert.deepEqual(create.adds, ["x"]);
  const gone = fakeLogbook([]);
  assert.equal((await saveLogDraft(gone, { body: "y", kind: "daily" }, "2026-11-20", true)).appended, false);
  assert.deepEqual(gone.adds, ["y"]);
  assert.deepEqual(gone.updates, []);
});
