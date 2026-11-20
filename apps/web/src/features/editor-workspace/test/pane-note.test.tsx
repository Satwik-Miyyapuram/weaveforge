/**
 * N17, N18, N19: a pane message offers its next step, and the error banner can
 * be dismissed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { PaneNote, WorkspaceError } from "../ui/pane-note";

test("a pane note with no actions is just its message", () => {
  const html = renderToStaticMarkup(createElement(PaneNote, { message: "Nothing here." }));
  assert.match(html, /Nothing here\./);
  assert.doesNotMatch(html, /<button/);
});

test("each action is a button with its label, in order", () => {
  const html = renderToStaticMarkup(
    createElement(PaneNote, {
      message: "Gone.",
      actions: [
        { label: "Close tab", run: () => {} },
        { label: "Find a note", run: () => {} },
      ],
    }),
  );
  const labels = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Close tab", "Find a note"]);
  assert.match(html, /type="button"/);
});

test("the error banner shows the message and a dismiss button", () => {
  const html = renderToStaticMarkup(createElement(WorkspaceError, { message: "Save failed", onDismiss: () => {} }));
  assert.match(html, /class="error workspace-error"/);
  assert.match(html, /Save failed/);
  assert.match(html, /aria-label="Dismiss"/);
});

test("the workspace screen wires the notes and the banner", () => {
  const src = readFileSync(new URL("../ui/workspace-screen.tsx", import.meta.url), "utf8");
  assert.match(src, /<WorkspaceError[^>]*onDismiss=\{\(\) => setError\(null\)\}/);
  assert.match(src, /label: "Close tab"/);
  assert.match(src, /label: "Find a note"/);
  assert.match(src, /label: "New note"/);
  assert.doesNotMatch(src, /<p className="error workspace-error">/);
});
