import { test } from "node:test";
import assert from "node:assert/strict";
import { timeId } from "../time-id";

test("timeId: the time with a short hex tail, safe in a file name", () => {
  const id = timeId(new Date("2026-12-18T10:22:33.123Z"));
  assert.match(id, /^2026-12-18T10-22-33-123Z-[0-9a-f]{8}$/);
});

test("timeId: ids made in the same millisecond still differ", () => {
  const now = new Date("2026-12-18T10:22:33.123Z");
  const ids = new Set(Array.from({ length: 50 }, () => timeId(now)));
  assert.equal(ids.size, 50);
});
