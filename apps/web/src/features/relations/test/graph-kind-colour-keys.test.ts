/**
 * The Colours section lists only the swatches the active mode paints with, so
 * every swatch shown changes some node. (A "Paper" swatch in status mode did
 * nothing: papers there take their status colour.)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { kindColourKeys } from "../ui/graph-colours";

const KINDS = ["note", "report", "experiment"];
const STATUSES = ["to_read", "reading", "read", "skimmed"];

test("status and list modes paint papers by status, not the plain paper colour", () => {
  assert.deepEqual(kindColourKeys("status"), [...STATUSES, ...KINDS]);
  // A paper in no list falls back to its status colour.
  assert.deepEqual(kindColourKeys("list"), [...STATUSES, ...KINDS]);
});

test("type mode paints every paper one colour", () => {
  assert.deepEqual(kindColourKeys("type"), ["paper", ...KINDS]);
});

test("tag mode paints papers by tag hue, so only the other kinds are swatches", () => {
  assert.deepEqual(kindColourKeys("tag"), KINDS);
});

test("modes with their own ramps offer no swatches", () => {
  for (const mode of ["year", "degree", "cluster", "groups"] as const) assert.deepEqual(kindColourKeys(mode), [], mode);
});
