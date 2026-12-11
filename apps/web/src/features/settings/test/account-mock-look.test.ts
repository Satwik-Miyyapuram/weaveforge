/** Mock B Settings → Account: a plain card with initials, name, email and Sign out, then a "This account" card of rows. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const panel = read("../ui/account-info-panel.tsx");
const css = read("../../../app/styles/settings.css");

test("the account opens with a card: initials, name, email and Sign out", () => {
  assert.match(panel, /className="account-hero">/);
  assert.match(panel, /className="account-avatar"[^>]*>\{initialsOf\(name, email\)\}/);
  assert.match(panel, /<Button onClick=\{\(\) => void signOut\(\)\}>\s*Sign out\s*<\/Button>/);
  assert.match(css, /\.account-hero \{[^}]*background: var\(--surface\)/);
  assert.match(css, /\.account-hero \{[^}]*border: var\(--bw, 1px\) solid var\(--bw-line, var\(--line\)\)/);
  assert.match(css, /\.account-avatar \{[^}]*width: 70px; height: 70px;[^}]*background: var\(--surface2\)/);
});

test("initials come from the name, else the email", () => {
  assert.match(panel, /function initialsOf\(/);
});

test("the rows sit in a This account card", () => {
  assert.match(panel, /<section className="account-card" aria-label/);
  assert.match(panel, /<h4 className="account-card-title">This account<\/h4>/);
  assert.match(css, /\.account-card \{[^}]*background: var\(--surface\)/);
  // A muted overline in light, a plain caption in CRT and brutal.
  assert.match(css, /\.account-card-title \{ margin: 0; font-size: var\(--fs-micro\); font-weight: 600; letter-spacing: 0\.06em; color: var\(--muted\); \}/);
  assert.match(read("../../../app/styles/brutal.css"), /\[data-theme="crt"\]\) :is\(\.org-members-title, \.account-card-title\) \{ font-size: var\(--fs-xs\); font-weight: 400; letter-spacing: normal; \}/);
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
  assert.match(rail, /\.settings-rail \{[^}]*background: var\(--surface\)/);
});

test("on a wide screen the drill state changes nothing: no back, no chevron", () => {
  assert.match(rail, /\.settings-back, \.settings-rail-chevron, \.settings-account-link \{ display: none; \}/);
});

test("rail sub-tabs are small like the mock and the hint is muted", () => {
  assert.match(rail, /\.settings-rail-tabs > \.wf-tab \{[^}]*font-size: var\(--fs-sm\); font-weight: 500; line-height: 19\.5px; padding: var\(--s1\) var\(--s3\);/);
  assert.match(rail, /\.settings-rail-hint \{[^}]*color: var\(--muted\)/);
});

// Mock B phone: the account card heads the list, which has no Find field or hints; the desk eyebrow reads App.
test("a phone's settings list opens with the account card and has no Find field", () => {
  assert.match(panel, /export function AccountHero\(/);
  assert.match(screen, /<a className="settings-account-link" href="#settings-account">\s*<AccountHero \/>/);
  assert.match(rail, /\.settings-back, \.settings-rail-chevron, \.settings-account-link \{ display: none; \}/);
  assert.match(rail, /\.settings-find, \.settings-rail-hint \{ display: none; \}/);
  assert.match(rail, /\.settings-layout:not\(\.is-drilled\) \.settings-account-link \{ display: block;/);
});

// Mock B: Organization is a rail group of its own, and opening it titles the page Organization.
test("Organization is its own rail group and titles the page", () => {
  assert.match(screen, /id: "account", label: "Account", icon: "person",\s*tabs: \["account", "tokens"\]/);
  assert.match(screen, /id: "org", label: "Organization", icon: "people", tabs: \["org"\], hints: \[\["org", "lab, members, roles"\]\]/);
  assert.match(screen, /title=\{tab === "org" \? "Organization" : "Settings"\}/);
  assert.match(screen, /eyebrow=\{tab === "org" \? "Settings" : "App"\}/);
  assert.match(screen, /\{tab === "org" && <span id="settings-head-slot" className="settings-head-slot" \/>\}/);
});

// :root:root .wf-row (0,3,0) shows every row; the drilled hide must outrank it, or the list stays above the section.
test("a drilled phone hides the group rows over the shared row look", () => {
  assert.match(rail, /\.settings-layout\.is-drilled \.settings-rail-group > \.wf-row \{ display: none; \}/);
});

// Colour only where it means something: the list card is plain surface, its rows plain 400 text with no fill for the open group; the account card stands in for the Account row.
test("a phone's settings list is a plain card of plain rows, with no Account row", () => {
  assert.match(screen, /<nav className="settings-rail" aria-label="Settings sections">/);
  assert.match(screen, /className=\{`settings-rail-group\$\{open \? " is-open" : ""\}`\} data-group=\{g\.id\}/);
  assert.match(rail, /\.settings-rail \{[^}]*padding: 8px 12px;[^}]*background: var\(--surface\)/);
  assert.match(rail, /:root:root \.settings-layout:not\(\.is-drilled\) \.settings-rail-group > \.wf-row \{ padding: var\(--s1\) 0; background: none; color: var\(--text\); font-weight: 400; \}/);
  assert.match(rail, /\.settings-layout:not\(\.is-drilled\) \.settings-rail-group\[data-group="account"\] \{ display: none; \}/);
  assert.match(rail, /\.settings-rail-label \{ font-weight: 400; \}/);
});

// Colour only where it adds meaning: no settings or org card carries a tag tone, and no phone rail icon is boxed.
test("settings and org cards are plain, and phone rail icons are bare glyphs", () => {
  for (const src of [panel, screen, read("../../org/ui/org-screen.tsx"), read("../../org/ui/member-tree.tsx")]) {
    assert.doesNotMatch(src, /className="(account-hero|account-card|settings-rail|org-hero|org-members)"[^>]*data-tag-tone/);
  }
  assert.doesNotMatch(read("../../../app/styles/brutal.css"), /\.settings-rail-icon \{[^}]*border: var\(--bw\)/);
});
