/**
 * The log's calendar and Kinds card (design D19, DA-111): the count badge sat
 * half off its cell, nothing said what an outlined or shaded day meant, the
 * Kinds chips looked clickable and were not, and "Daily" was green on an
 * entry card but blue as a chip.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LogKind } from "@weaveforge/core";
import { calendarLegend } from "../lib/calendar-legend";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), "utf8");
const css = read("app/styles/entity-detail.css");
const screen = read("features/logbook/ui/logbook-screen.tsx");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

test("a kind is one colour on its card, its chip and its calendar day", () => {
  // The card wash reads the shared map (card-tint.css): daily is the "good"
  // step, weekly the "info" step. The chip rule has to agree.
  const positive = /\n([^\n{]*)\{ background: var\(--st-positive-bg\)/.exec(css)?.[1] ?? "";
  const info = /\n([^\n{]*)\{\n\s*background: var\(--st-info-bg\)/.exec(css)?.[1] ?? "";
  assert.match(positive, /\.status-daily\b/);
  assert.match(info, /\.status-weekly\b/);
  assert.doesNotMatch(info, /\.status-daily\b/);
  assert.match(rule(".log-calendar-day.is-logged"), /var\(--status-chip\)/, "a logged day takes its kind's colour");
});

test("the count sits inside its day", () => {
  const count = rule(".log-calendar-count");
  assert.doesNotMatch(count, /-\d+px/, "no negative offset pushes it out of the cell");
});

test("the calendar has a legend for its marks", () => {
  assert.match(screen, /className="log-calendar-legend"/);
  assert.match(screen, /calendarLegend\(/, "the legend lists the marks the month shows");
});

// The legend said Daily, Weekly and an outlined Today on a month with no logged
// day, while the theme drew today as a filled box: it named marks the reader
// could not find and drew one they could not match.
test("the legend names only the marks this month shows", () => {
  const days = (...k: LogKind[][]) => new Map(k.map((kinds, i) => [`2026-12-0${i + 1}`, new Set(kinds)]));
  assert.deepEqual(calendarLegend(new Map(), "2026-12", false), []);
  assert.deepEqual(calendarLegend(new Map(), "2026-12", true), ["today"]);
  assert.deepEqual(calendarLegend(days(["daily"]), "2026-12", false), ["daily"]);
  assert.deepEqual(calendarLegend(days(["weekly"], ["daily"]), "2026-12", true), ["daily", "weekly", "today"]);
  assert.deepEqual(calendarLegend(days(["daily", "weekly"]), "2026-12", false), ["both"]);
  assert.deepEqual(calendarLegend(days(["weekly"]), "2026-11", false), [], "another month's days do not count");
});

test("the Today swatch looks like the today cell in every theme", () => {
  // brutal, brutal-dark and CRT fill today with the accent; the swatch shares that rule.
  const brutal = read("app/styles/brutal.css");
  const filled = /([^{}\n]*\.log-calendar-swatch\.is-today[^{}\n]*)\{([^}]*)\}/.exec(brutal);
  assert.match(filled?.[1] ?? "", /\.log-calendar-day\.is-today/, "one rule draws the today cell and its swatch");
  assert.match(filled?.[2] ?? "", /background: var\(--accent\)/);
  assert.match(brutal, /:is\(\.log-calendar-day\.is-logged, \.log-calendar-swatch\[data-status\], \.log-calendar-swatch\.is-mixed\) \{/, "kind swatches are filled like their days");
  assert.match(brutal, /:is\(\.log-calendar-day\.is-mixed, \.log-calendar-swatch\.is-mixed\) \{/);
  assert.match(rule(".log-calendar-swatch.is-today"), /var\(--accent\)/);
  assert.match(css, /\.log-calendar-swatch\.is-mixed[^{]*\{[^}]*linear-gradient/, "a both-kinds swatch splits like its day");
});

test("Kinds are filter chips that narrow the timeline", () => {
  assert.match(screen, /<LogKinds entries=\{entries\} active=\{kind\} onPick=\{setKind\} \/>/);
  // A plain row per kind: one pill (the kind) and its count, not a pill around a pill.
  assert.match(screen, /<RowButton current=\{active === k\} aria-pressed=\{active === k\}/);
  assert.doesNotMatch(screen, /<Chip pressed=\{active === k\}/);
  assert.match(css, /\.log-kinds li > \.wf-row \{ justify-content: space-between; \}/);
  assert.match(screen, /kind \? entries\.filter\(\(e\) => e\.kind === kind\) : entries/);
  assert.match(screen, /setKind\(null\)/, "Clear filters clears the kind too");
});

test("the calendar fits its 300px rail and a logged day fills its whole cell", () => {
  // 1fr is minmax(auto, 1fr): a wide cell pushed the rail past the window.
  assert.match(css, /\.log-calendar-grid \{[^}]*grid-template-columns: repeat\(7, minmax\(0, 1fr\)\)/);
  // The catalogue's :root:root .wf-row padding shrank the coloured box round the digits.
  assert.match(css, /:root:root \.log-calendar-grid > \.wf-row \{ display: grid; padding: 0; \}/);
});

test("the side cards' headings are small muted labels; the month stays the calendar's title", () => {
  const css = readFileSync(fileURLToPath(new URL("../../../app/styles/entity-detail.css", import.meta.url)), "utf8");
  assert.match(css, /\.log-kinds h2, \.log-check-ins h2 \{[^}]*font-size: var\(--fs-sm\);[^}]*color: var\(--muted\)/);
  assert.match(css, /\.log-calendar h2 \{[^}]*font-size: var\(--fs-h2\)/);
});
