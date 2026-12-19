/** The reference popover's × sits inside the card's padding, not pushed into its corner. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/reader.css", import.meta.url)), "utf8");
const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";
const px = (block: string, prop: string) => Number(new RegExp(`[{;]\\s*${prop}:\\s*(-?\\d+)(?:px)?[;\\s]`).exec(block)?.[1]);

test("the × keeps inside the popover's padding", () => {
  const close = rule(".pdf-reader-ref-close");
  assert.ok(px(close, "top") >= -2, close);
  assert.ok(px(close, "right") >= 0, close);
});

test("the title leaves room for the × (28px small close button + a gap)", () => {
  const body = rule(".pdf-reader-ref-body");
  assert.ok(px(body, "padding-right") >= 32, body);
});
