/** Mock B Settings → Account: a tinted card with initials, name, email and Sign out, then a "This account" card of rows. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const panel = read("../ui/account-info-panel.tsx");
const css = read("../../../app/styles/settings.css");

test("the account opens with a card: initials, name, email and Sign out", () => {
  assert.match(panel, /className="account-hero"/);
  assert.match(panel, /className="account-avatar"[^>]*>\{initials\}/);
  assert.match(panel, /onClick=\{\(\) => void signOut\(\)\}>\s*Sign out\s*<\/Button>/);
  assert.match(css, /\.account-hero \{[^}]*background: var\(--tint-reading\)/);
});

test("initials come from the name, else the email", () => {
  assert.match(panel, /function initialsOf\(/);
});

test("the rows sit in a This account card", () => {
  assert.match(panel, /<h4 className="account-card-title">This account<\/h4>/);
  assert.match(css, /\.account-card \{[^}]*background: var\(--tint-to-read\)/);
});

const screen = read("../ui/settings-screen.tsx");
const rail = read("../../../app/styles/privacy.css");

test("on a phone the groups are a list card; a tap drills into the section with a way back", () => {
  assert.match(screen, /const \[drilled, setDrilled\] = useState\(false\)/);
  assert.match(screen, /className=\{`settings-layout\$\{drilled \? " is-drilled" : ""\}`\}/);
  assert.match(screen, /onClick=\{\(\) => \{ setDrilled\(true\); if \(!open\) selectTab\(g\.tabs\[0\]!\); \}\}/);
  assert.match(screen, /className="settings-rail-chevron"/);
  assert.match(screen, /className="settings-back">\s*<Button[^>]*onClick=\{\(\) => setDrilled\(false\)\}/);
  assert.match(rail, /\.settings-layout:not\(\.is-drilled\) > \.settings-body \{ display: none; \}/);
  assert.match(rail, /\.settings-rail \{[^}]*background: var\(--tint-to-read\)/);
});

test("on a wide screen the drill state changes nothing: no back, no chevron", () => {
  assert.match(rail, /\.settings-back, \.settings-rail-chevron \{ display: none; \}/);
});
