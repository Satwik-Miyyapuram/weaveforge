/**
 * 0.9.12 redesign C2: while a page is empty, its empty block owns the action.
 * The header's "New …" button only shows once there is something on the page,
 * so an empty screen never offers two identical buttons.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const head = (src: string) => src.slice(src.indexOf("<ScreenHead"), src.indexOf("</ScreenHead>"));

const SCREENS = [
  ["../../features/reading-lists/ui/lists-screen.tsx", "New list"],
  ["../../features/experiments/ui/experiments-screen.tsx", "New experiment"],
  ["../../features/plan/ui/plan-screen.tsx", "New milestone"],
  ["../../features/report/ui/report-screen.tsx", "New section"],
] as const;

for (const [path, label] of SCREENS) {
  test(`${label}: header button hides while the page is empty`, () => {
    const src = read(path);
    assert.match(src, /const empty = /, "one `empty` flag drives both places");
    assert.match(head(src), new RegExp(String.raw`\{!empty && \([\s\S]*?${label}`));
    assert.match(src, /\{empty && \(\s*<EmptyState\s+variant="first-run"/);
  });
}
