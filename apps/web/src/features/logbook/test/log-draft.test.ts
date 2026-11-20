import assert from "node:assert/strict";
import test from "node:test";

import type { LogEntry } from "@weaveforge/core";
import {
  appendToEntryBody,
  findEntryForDay,
  localDayOf,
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
