/** The editor's right-click menu: which items show with and without a selection. */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import type { MenuItem } from "../../menu";
import { editorMenuItems, opensAppMenu, type EditorMenuContext } from "../markdown-context-menu";
import { loadTestCore } from "../../../lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

function ctx(over: Partial<EditorMenuContext> = {}): EditorMenuContext & { applied: string[] } {
  const applied: string[] = [];
  return {
    applied,
    hasSelection: false,
    readOnly: false,
    apply: (action) => applied.push(action.id),
    cut: () => applied.push("cut"),
    copy: () => applied.push("copy"),
    paste: () => applied.push("paste"),
    pasteFormatted: () => applied.push("paste-formatted"),
    pastePlain: () => applied.push("paste-plain"),
    selectAll: () => applied.push("select-all"),
    spellcheck: true,
    toggleSpellcheck: () => applied.push("spellcheck"),
    ...over,
  };
}

const ids = (items: readonly MenuItem[]) => items.filter((i) => i.kind !== "separator").map((i) => i.id);

test("with a selection: clipboard, inline formats, then headings and lists", () => {
  assert.deepEqual(ids(editorMenuItems(ctx({ hasSelection: true }))), [
    "cut", "copy", "paste", "paste-formatted", "paste-plain",
    "bold", "italic", "underline", "strike", "code", "sup", "sub", "link", "clear",
    "headings", "lists",
    "spellcheck",
  ]);
});

test("with only a caret: paste, select all, block formats and link", () => {
  assert.deepEqual(ids(editorMenuItems(ctx())), ["paste", "paste-formatted", "paste-plain", "select-all", "headings", "lists", "link", "spellcheck"]);
});

test("the paste items show their shortcuts", () => {
  const items = editorMenuItems(ctx());
  const formatted = items.find((i) => i.id === "paste-formatted")!;
  const plain = items.find((i) => i.id === "paste-plain")!;
  assert.equal(formatted.label, "Paste with formatting");
  assert.equal(formatted.accelerator, "Ctrl+Shift+V");
  assert.equal(plain.label, "Paste as plain text");
  assert.equal(plain.accelerator, "Ctrl+Alt+Shift+V");
});

test("items run their action and show the shortcut", () => {
  const c = ctx({ hasSelection: true });
  const bold = editorMenuItems(c).find((i) => i.id === "bold")!;
  assert.equal(bold.accelerator, "Ctrl+B");
  bold.onSelect?.();
  assert.deepEqual(c.applied, ["bold"]);
});

test("the headings submenu lists normal text and six levels", () => {
  const headings = editorMenuItems(ctx()).find((i) => i.id === "headings")!;
  assert.ok(Array.isArray(headings.submenu));
  assert.deepEqual(ids(headings.submenu as MenuItem[]), ["normal", "h1", "h2", "h3", "h4", "h5", "h6"]);
});

test("a read-only editor still copies but cannot change the text", () => {
  const items = editorMenuItems(ctx({ hasSelection: true, readOnly: true }));
  const disabled = (id: string) => items.find((i) => i.id === id)?.disabled === true;
  assert.equal(disabled("copy"), false);
  for (const id of ["cut", "paste", "paste-formatted", "paste-plain", "bold", "headings", "lists"]) assert.ok(disabled(id), id);
});

test("Check spelling is a check item that shows and flips the setting", () => {
  const off = ctx({ spellcheck: false });
  const item = editorMenuItems(off).find((i) => i.id === "spellcheck")!;
  assert.equal(item.kind, "check");
  assert.equal(item.checked, false);
  assert.equal(editorMenuItems(ctx()).find((i) => i.id === "spellcheck")!.checked, true);
  item.onSelect?.();
  assert.deepEqual(off.applied, ["spellcheck"]);
});

test("Shift+right-click leaves the system menu (spelling fixes) alone", () => {
  assert.equal(opensAppMenu({ shiftKey: false }), true);
  assert.equal(opensAppMenu({ shiftKey: true }), false);
});

test("Copy link appears only when the caret is on a link, and copies it", () => {
  const without = ids(editorMenuItems(ctx()));
  assert.equal(without.includes("copy-link"), false);
  const copied: string[] = [];
  const withLink = ctx({ link: "https://example.org/p", copyLink: () => copied.push("link") });
  const item = editorMenuItems(withLink).find((i) => i.id === "copy-link")!;
  assert.equal(item.label, "Copy link");
  item.onSelect?.();
  assert.deepEqual(copied, ["link"]);
  assert.ok(ids(editorMenuItems(ctx({ hasSelection: true, link: "https://x.y", copyLink: () => {} }))).includes("copy-link"));
});

test("on a Mac the menu shows the Command and Shift symbols", () => {
  const items = editorMenuItems(ctx({ isMac: true }));
  assert.equal(items.find((i) => i.id === "paste-formatted")!.accelerator, "\u2318\u21e7V");
  assert.equal(items.find((i) => i.id === "select-all")!.accelerator, "\u2318A");
});

test("with a selection, Clean up text lists the cleanups and runs one by id", () => {
  const ran: string[] = [];
  const cleanups = [{ id: "table", label: "Tab-separated to table" }];
  const items = editorMenuItems(ctx({ hasSelection: true, cleanups, cleanup: (id) => ran.push(id) }));
  const submenu = items.find((i) => i.id === "clean-up")!.submenu as MenuItem[];
  assert.deepEqual(submenu.map((i) => [i.id, i.label]), [["table", "Tab-separated to table"]]);
  submenu[0]!.onSelect?.();
  assert.deepEqual(ran, ["table"]);
  assert.equal(ids(editorMenuItems(ctx({ hasSelection: true }))).includes("clean-up"), false);
});
