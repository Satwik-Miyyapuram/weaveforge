/** 0.9.12 Home: the subtitle greets by time of day, first name and date. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeGreeting } from "../application/home-greeting";

const at = (h: number) => new Date(2026, 11, 9, h, 5);

test("morning, afternoon and evening, with the first name and the date", () => {
  assert.equal(homeGreeting(at(8), "Ada Lovelace"), "Good morning, Ada · Wednesday 9 December");
  assert.equal(homeGreeting(at(14), "Ada"), "Good afternoon, Ada · Wednesday 9 December");
  assert.equal(homeGreeting(at(20), "Ada"), "Good evening, Ada · Wednesday 9 December");
});

test("no name drops the comma; the short form abbreviates the date", () => {
  assert.equal(homeGreeting(at(3), "  "), "Good evening · Wednesday 9 December");
  assert.equal(homeGreeting(at(14), undefined, true), "Good afternoon · Wed 9 Dec");
});
