/** P9: "Add to today's log" appends to today's entry, or starts one, through the logbook facade. */
import assert from "node:assert/strict";
import test from "node:test";
import type { LogEntry, NewLogEntryInput } from "@weaveforge/core";
import { appendToTodaysLog } from "../application/append-to-today";

const entry = (id: string, entryDate: string, body: string, createdAt = "2026-11-20T08:00:00Z") =>
  ({ id, entryDate, kind: "daily", body, links: [], createdAt }) as LogEntry;

function fakeLogbook(entries: LogEntry[]) {
  const added: NewLogEntryInput[] = [];
  const saved: { id: string; body: string }[] = [];
  return {
    added,
    saved,
    deps: {
      loadEntries: async () => entries,
      addLogEntry: {
        add: async (input: NewLogEntryInput) => {
          added.push(input);
          return entry("new", input.entryDate ?? "", input.body);
        },
      },
      saveEntryBody: async (id: string, body: string) => {
        saved.push({ id, body });
        return entry(id, "2026-11-20", body);
      },
    },
  };
}

const today = new Date(2026, 10, 20, 15, 30);

test("with no entry today, a daily entry for today is started with the text", async () => {
  const log = fakeLogbook([entry("old", "2026-11-19", "yesterday")]);
  assert.equal(await appendToTodaysLog(log.deps, "> quote", today), "created");
  assert.deepEqual(log.added, [{ body: "> quote", entryDate: "2026-11-20", kind: "daily" }]);
  assert.deepEqual(log.saved, []);
});

test("today's entry gets the text below what it has, after a blank line", async () => {
  const log = fakeLogbook([entry("old", "2026-11-19", "yesterday"), entry("t", "2026-11-20", "morning notes\n")]);
  assert.equal(await appendToTodaysLog(log.deps, "> quote", today), "appended");
  assert.deepEqual(log.saved, [{ id: "t", body: "morning notes\n\n> quote" }]);
  assert.deepEqual(log.added, []);
});

test("with two entries today, the newest one is appended to", async () => {
  const log = fakeLogbook([
    entry("a", "2026-11-20", "first", "2026-11-20T08:00:00Z"),
    entry("b", "2026-11-20", "second", "2026-11-20T12:00:00Z"),
  ]);
  await appendToTodaysLog(log.deps, "more", today);
  assert.deepEqual(log.saved, [{ id: "b", body: "second\n\nmore" }]);
});

test("blank text writes nothing", async () => {
  const log = fakeLogbook([]);
  assert.equal(await appendToTodaysLog(log.deps, "  \n", today), null);
  assert.deepEqual(log.added, []);
  assert.deepEqual(log.saved, []);
});
