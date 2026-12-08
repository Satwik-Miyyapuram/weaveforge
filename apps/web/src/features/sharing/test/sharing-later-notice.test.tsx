import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { SharingLaterBody } from "../ui/sharing-later-notice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("SharingLaterBody: files mode says sharing is coming back, names no past version, and closes", () => {
  let closed = 0;
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(createElement(SharingLaterBody, { onClose: () => closed++ }));
  });
  const text = JSON.stringify(renderer!.toJSON());
  assert.doesNotMatch(text, /\d+\.\d+\.\d+/, "no version: a past version number reads as a broken promise");
  assert.match(text, /not available yet/);
  assert.match(text, /live collaboration/);
  const close = renderer!.root.findAll((n) => n.type === "button" && JSON.stringify(n.props.children ?? "").includes("Close"));
  assert.ok(close.length > 0, "a Close button");
  act(() => close[0]!.props.onClick());
  assert.ok(closed > 0);
});

test("SharingLaterBody: with the relay up, it points to sharing one item at a time instead of saying sharing is missing", () => {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(createElement(SharingLaterBody, { onClose: () => {}, oneAtATime: true }));
  });
  const text = JSON.stringify(renderer!.toJSON());
  assert.doesNotMatch(text, /Sharing is not available yet/);
  assert.match(text, /one note, paper or experiment at a time/);
  assert.match(text, /Share/);
});

test("ShareDialog: the notice knows whether the relay is up", () => {
  const src = readFileSync(new URL("../ui/share-dialog.tsx", import.meta.url), "utf8");
  assert.match(src, /<SharingLaterNotice[^>]*oneAtATime=\{relay\}/);
});

test("ShareDialog: files mode asks the Rust core which items share, and never loads shares before it answers", () => {
  const src = readFileSync(new URL("../ui/share-dialog.tsx", import.meta.url), "utf8");
  const head = src.slice(src.indexOf("export function ShareDialog("), src.indexOf("function ManageShareDialog("));
  assert.match(head, /getContainer\(\)\.workspace\.filesMode/);
  assert.match(head, /filesModeCanShare/);
  assert.match(head, /SharingLaterNotice/);
  assert.doesNotMatch(head, /manageSharing|useState|useEffect/);
});
