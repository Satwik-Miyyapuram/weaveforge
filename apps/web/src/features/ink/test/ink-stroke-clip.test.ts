/**
 * Copied ink goes out as a picture with the strokes riding inside its HTML,
 * so other apps get the image and WeaveForge gets the strokes back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { InkStroke } from "@weaveforge/core";

import { isStrokeClipHtml, strokeClipFromHtml, strokeClipHtml, strokesBox } from "../ui/ink-stroke-clip";

const stroke = (points: number[], width = 4): InkStroke =>
  ({ points, pressures: [], width, tool: "pen", colour: "black", t0: 0, shape: "none", lineIndex: -1 }) as unknown as InkStroke;

test("a stroke clip survives the HTML it rides in, quotes and angle brackets included", () => {
  const clip = 'weaveforge-ink:{"s":[1,2]} <&> "x" \'y\'';
  const html = strokeClipHtml("data:image/png;base64,AAAA", clip);
  assert.match(html, /^<img /);
  assert.ok(!html.slice(html.indexOf("data-weaveforge-ink")).includes("<&>"));
  assert.equal(strokeClipFromHtml(html), clip);
});

test("the clip is found inside the wrapper Chromium adds to copied HTML", () => {
  const clip = "weaveforge-ink:abc";
  const wrapped = `<html><body>\r\n<!--StartFragment-->${strokeClipHtml("data:image/png;base64,AAAA", clip)}<!--EndFragment-->\r\n</body></html>`;
  assert.equal(strokeClipFromHtml(wrapped), clip);
  assert.ok(isStrokeClipHtml(wrapped));
});

test("HTML without ink, or no HTML at all, is not a stroke clip", () => {
  assert.equal(strokeClipFromHtml('<img src="x.png">'), null);
  assert.equal(strokeClipFromHtml(""), null);
  assert.equal(strokeClipFromHtml(undefined), null);
  assert.equal(isStrokeClipHtml('<p>hello</p>'), false);
});

test("the box holds every point plus the widest nib on each side", () => {
  assert.deepEqual(strokesBox([stroke([10, 20, 30, 5], 4), stroke([50, 40], 8)]), { x: 2, y: -3, width: 56, height: 51 });
  assert.equal(strokesBox([]), null);
  assert.equal(strokesBox([stroke([])]), null);
});
