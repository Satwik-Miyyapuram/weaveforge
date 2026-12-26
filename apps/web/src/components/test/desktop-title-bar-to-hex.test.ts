import assert from "node:assert/strict";
import test from "node:test";

import { toHex } from "@/components/desktop-title-bar";

test("toHex parses rgb, rgba, and color(srgb ...) including scientific notation", () => {
  assert.equal(toHex("rgb(16, 16, 20)"), "#101014");
  assert.equal(toHex("rgba(255, 128, 0, 0.5)"), "#ff8000");
  assert.equal(toHex("color(srgb 0.06 0.06 0.08)"), "#0f0f14");
  assert.equal(toHex("color(srgb 1e-5 0.5 0)"), "#008000");
  assert.equal(toHex("color(srgb 1.0e+0 0 2.5e-1)"), "#ff0040");
});

test("toHex returns null for unsupported color spaces such as srgb-linear, oklab, and oklch", () => {
  assert.equal(toHex("color(srgb-linear 0.5 0.5 0.5)"), null);
  assert.equal(toHex("oklab(0.6 0.1 -0.1)"), null);
  assert.equal(toHex("oklch(0.7 0.15 240)"), null);
  assert.equal(toHex("transparent"), null);
});
