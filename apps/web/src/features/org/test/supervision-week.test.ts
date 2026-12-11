/** Mock B Supervision: a "This week" grid of each student's days, and the check-ins they sent this week. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { recentCheckIns, weekDays, weekMarks } from "../ui/supervision-week";

// Thursday 10 December 2026, local time.
const THU = new Date(2026, 11, 10, 15, 0);

test("the week is Monday to Friday of today's week, labelled like the calendar", () => {
  assert.deepEqual(weekDays(THU), [
    { iso: "2026-12-07", label: "Mon 7", today: false },
    { iso: "2026-12-08", label: "Tue 8", today: false },
    { iso: "2026-12-09", label: "Wed 9", today: false },
    { iso: "2026-12-10", label: "Thu 10", today: true },
    { iso: "2026-12-11", label: "Fri 11", today: false },
  ]);
});

test("on a weekend the week is the one just past, with no day marked today", () => {
  const sun = weekDays(new Date(2026, 11, 13, 9, 0));
  assert.equal(sun[0]?.iso, "2026-12-07");
  assert.equal(sun.some((d) => d.today), false);
});

test("a week across a month end keeps each day's own date", () => {
  assert.deepEqual(weekDays(new Date(2026, 11, 2)).map((d) => d.iso), [
    "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04",
  ]);
});

test("log entries and check-ins land on their day; other days stay empty", () => {
  const days = weekDays(THU).map((d) => d.iso);
  const marks = weekMarks(
    [
      { entryDate: "2026-12-07", kind: "daily" },
      { entryDate: "2026-12-09", kind: "weekly" },
      { entryDate: "2026-11-30", kind: "daily" },
    ],
    [{ publishedAt: new Date(2026, 11, 10, 11, 0).toISOString() }],
    days,
  );
  assert.deepEqual(marks.get("2026-12-07"), [{ label: "Log", tone: "log" }]);
  assert.deepEqual(marks.get("2026-12-09"), [{ label: "Weekly log", tone: "log" }]);
  assert.deepEqual(marks.get("2026-12-10"), [{ label: "Check-in", tone: "checkin" }]);
  assert.equal(marks.get("2026-12-08"), undefined);
  assert.equal(marks.has("2026-11-30"), false);
});

test("two logs on one day show once, as a count", () => {
  const marks = weekMarks(
    [{ entryDate: "2026-12-08", kind: "daily" }, { entryDate: "2026-12-08", kind: "daily" }],
    [],
    weekDays(THU).map((d) => d.iso),
  );
  assert.deepEqual(marks.get("2026-12-08"), [{ label: "Log ×2", tone: "log" }]);
});

test("check-ins from the last seven days count, newest first; older or later ones do not", () => {
  const at = (d: number) => ({ id: String(d), publishedAt: new Date(2026, 11, d, 12).toISOString() });
  assert.deepEqual(recentCheckIns([at(2), at(4), at(9), at(10), at(12)], THU).map((s) => s.id), ["10", "9", "4"]);
});

const screen = readFileSync(fileURLToPath(new URL("../ui/supervision-screen.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../app/styles/org-chart.css", import.meta.url)), "utf8");

// Mock B: the head holds only ⋯; Invite is its first item.
test("the head counts students and new check-ins, with Invite inside the ⋯", () => {
  assert.match(screen, /"student" : "students"/);
  assert.match(screen, /new check-in/);
  assert.match(screen, /\{ id: "invite", label: "Invite", onSelect: \(\) => router\.push\("\/settings#settings-org"\) \}/);
  assert.doesNotMatch(screen, /<PlusIcon \/> Invite/);
});

test("the check-ins card is tinted and each row opens that student", () => {
  assert.match(screen, /className="superv-waiting"/);
  assert.match(css, /\.superv-waiting \{[^}]*background: var\(--tint-skimmed\)/);
  assert.match(screen, /onClick=\{\(\) => onOpen\(c\.member\.id\)\}/);
});

test("This week is a card grid: a name column, then Monday to Friday, today shaded", () => {
  assert.match(screen, /<h2 className="superv-section-title">This week<\/h2>/);
  assert.match(css, /\.superv-week \{[^}]*grid-template-columns: minmax\(160px, 1\.2fr\) repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.superv-week-cell\.is-today \{[^}]*background: var\(--tint-reading\)/);
});
