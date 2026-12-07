import assert from "node:assert/strict";
import test from "node:test";
import { buildMeta, installMeta, isRestrictedMember } from "../meta";
import type { UserSettings } from "@ol-types/user-settings";

test("meta names the project and the app, and asks for English", () => {
  const meta = buildMeta({ projectId: "0123456789abcdef01234567" });
  assert.equal(meta["ol-project_id"], "0123456789abcdef01234567");
  assert.deepEqual(meta["ol-i18n"], { currentLangCode: "en" });
  assert.equal(meta["ol-ExposedSettings"].appName, "WeaveForge");
  assert.equal(meta["ol-anonymous"], false);
});

test("meta carries no Overleaf secrets", () => {
  const meta = buildMeta({ projectId: "p" }) as Record<string, unknown>;
  assert.equal("ol-csrfToken" in meta, false);
});

test("meta keeps the editor on plain ShareJS ops and off server features", () => {
  const meta = buildMeta({ projectId: "p" });
  assert.equal(meta["ol-otMigrationStage"], 0);
  assert.deepEqual(meta["ol-capabilities"], []);
  assert.equal("ol-preventCompileOnLoad" in meta, false, "compiles on open, as on Overleaf");
  assert.deepEqual(meta["ol-splitTestVariants"], {});
});

test("installMeta fills the cache getMeta reads, replacing a previous project", () => {
  const cache = new Map<string, unknown>([["ol-project_id", "old"], ["ol-other", 1]]);
  installMeta(buildMeta({ projectId: "new" }), cache);
  assert.equal(cache.get("ol-project_id"), "new");
  assert.equal(cache.get("ol-other"), 1);
  assert.equal(cache.get("ol-ExposedSettings") !== undefined, true);
});

test("meta follows the app's mode: Overleaf's dark IDE and editor in dark mode", () => {
  const meta = buildMeta({ projectId: "p", dark: true });
  assert.equal(meta["ol-userSettings"].overallTheme, "");
  assert.equal(meta["ol-userSettings"].editorTheme, "overleaf_dark");
  assert.ok(meta["ol-editorThemes"].some((t) => t.name === "overleaf_dark" && t.dark));
});

test("meta follows the app's mode: Overleaf's light IDE and editor in light mode", () => {
  const meta = buildMeta({ projectId: "p", dark: false, settings: { pdfViewer: "pdfjs" } as UserSettings });
  assert.equal(meta["ol-userSettings"].overallTheme, "light-");
  assert.equal(meta["ol-userSettings"].editorTheme, "textmate");
  assert.equal(meta["ol-userSettings"].pdfViewer, "pdfjs", "the other settings are Overleaf's defaults, passed in");
});

test("meta starts each project as an unrestricted member", () => {
  assert.equal(buildMeta({ projectId: "p" })["ol-isRestrictedTokenMember"], false);
});

test("a read-only link member is restricted: Overleaf sends them the owner's id only", () => {
  const restricted = [{ project: { owner: { _id: "o" }, members: [] }, permissionsLevel: "readOnly" }];
  assert.equal(isRestrictedMember(restricted), true);
  const invited = [{ project: { owner: { _id: "o", email: "x" }, members: [{ _id: "me" }] }, permissionsLevel: "readOnly" }];
  assert.equal(isRestrictedMember(invited), false, "an invited reader sees the owner in full");
  const editor = [{ project: { owner: { _id: "o" }, members: [] }, permissionsLevel: "readAndWrite" }];
  assert.equal(isRestrictedMember(editor), false, "only readers are restricted");
  assert.equal(isRestrictedMember([]), false);
  assert.equal(isRestrictedMember([null]), false);
});
