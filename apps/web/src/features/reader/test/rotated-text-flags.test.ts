/**
 * The outline pass marks rotated text runs once per page: the matrices' first
 * two numbers cross to Rust in one array, not one call per text item.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

test("one call flags each item as isRotatedText does", () => {
  const transforms = [
    [1, 0, 0, 1, 72, 700],
    [0, 1, -1, 0, 10, 10],
    [1, 0.5, 0, 1, 0, 0],
    [-1, 0, 0, 1, 0, 0],
  ];
  const pairs = Float64Array.from(transforms.flatMap((t) => [t[0]!, t[1]!]));
  assert.deepEqual(
    Array.from(readyCore().rotatedTextFlags(pairs), Boolean),
    transforms.map((t) => readyCore().isRotatedText(t)),
  );
  assert.equal(readyCore().rotatedTextFlags(new Float64Array()).length, 0);
});
