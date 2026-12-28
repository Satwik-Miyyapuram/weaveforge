import assert from "node:assert/strict";
import { before, test } from "node:test";
import { loadTestCore } from "@/lib/test/load-test-core";
import { typedCore } from "@/lib/rust-core";
import { convertVsCodeTheme, stripJsonc } from "../vscode-theme";

before(async () => {
  await loadTestCore();
});

test("stripJsonc removes line comments, block comments, and trailing commas without breaking strings", () => {
  const raw = `{
    // line comment
    "name": "Tokyo // Night",
    /* block comment */
    "colors": {
      "editor.background": "#1a1b26",
    },
  }`;
  const parsed = JSON.parse(stripJsonc(raw)) as { name: string; colors: Record<string, string> };
  assert.equal(parsed.name, "Tokyo // Night");
  assert.equal(parsed.colors["editor.background"], "#1a1b26");
});

test("converts a VS Code dark theme JSON into a valid WeaveForge ThemeConfig via Rust parseThemeConfig", () => {
  const vscodeJson = `{
    // Popular VS Code theme shape
    "name": "Tokyo Night",
    "type": "dark",
    "colors": {
      "editor.background": "#1a1b26",
      "sideBar.background": "#16161e",
      "editorWidget.background": "#1f2335",
      "panel.border": "#292e42",
      "editor.foreground": "#c0caf5",
      "descriptionForeground": "#9aa5ce",
      "button.background": "#7aa2f7",
      "button.foreground": "#15161e",
      "editorError.foreground": "#f7768e",
      "editorWarning.foreground": "#e0af68",
      "gitDecoration.addedResourceForeground": "#9ece6a",
      "editorInfo.foreground": "#0db9d7",
    },
    "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#565f89" } }]
  }`;
  const converted = convertVsCodeTheme(vscodeJson, "tokyo-night.json");
  assert.ok(converted, "expected VS Code theme to be detected and converted");
  const result = typedCore().parseThemeConfig(converted);
  assert.deepEqual(result.errors, []);
  assert.ok(result.config);
  assert.equal(result.config.name, "Tokyo Night");
  assert.equal(result.config.mode, "dark");
  assert.equal(result.config.vars["--bg"], "#1a1b26");
  assert.equal(result.config.vars["--surface"], "#16161e");
  assert.equal(result.config.vars["--accent"], "#7aa2f7");
  assert.equal(result.config.vars["--s-danger"], "#f7768e");
});

test("infers light mode from bright editor.background when type is omitted", () => {
  const lightTheme = JSON.stringify({
    colors: {
      "editor.background": "#fafafa",
      "editor.foreground": "#383a42",
    },
  });
  const converted = convertVsCodeTheme(lightTheme, "one-light.json");
  assert.ok(converted);
  const result = typedCore().parseThemeConfig(converted);
  assert.deepEqual(result.errors, []);
  assert.equal(result.config?.mode, "light");
  assert.equal(result.config?.name, "one light");
});

test("leaves native WeaveForge config.json untouched (returns null)", () => {
  const nativeConfig = typedCore().themeConfigTemplate();
  assert.equal(convertVsCodeTheme(nativeConfig), null);
});
