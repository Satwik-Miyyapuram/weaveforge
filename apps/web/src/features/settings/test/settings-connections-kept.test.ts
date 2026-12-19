import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The project Connections panel (git, plan integrations, Mattermost) is not offline sync: settings must still render it. */
const src = readFileSync(fileURLToPath(new URL("../../settings/ui/settings-screen.tsx", import.meta.url)), "utf8");

test("settings still imports the Connections panel from features/sync", () => {
  assert.match(src, /import\("@\/features\/sync"\)\.then\(\(m\) => m\.SyncSettings\)|import \{ SyncSettings \} from "@\/features\/sync";/);
});

test("settings still renders <SyncSettings /> in the sync tabpanel", () => {
  assert.match(src, /<SyncSettings \/>/);
});

test("the tab that shows the Connections panel is labelled Connections, not Sync", () => {
  assert.match(src, /\{ id: "sync", label: "Connections" \}/);
});

test("integrations copy says choose, not tap", () => {
  assert.match(src, /Choose one to configure it\./);
  assert.doesNotMatch(src, /Tap one to configure it/);
});
