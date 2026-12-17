/**
 * A painted PDF page is shown as an <img>, not a <canvas>: Chromium gives every
 * 2D canvas a GPU layer of its own, and the text layer, annotations and margins
 * painted over it were each lifted into one too (18 layers on the reader).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { clearPageBitmap, showPageBitmap } from "../page-bitmap";

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), "utf8");

function fakes(blob: Blob | null = new Blob(["png"])) {
  const made: string[] = [];
  const revoked: string[] = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const url = `blob:page-${made.length}`;
    made.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  const canvas = {
    toBlob: (done: (b: Blob | null) => void, type?: string) => {
      assert.equal(type, "image/png");
      done(blob);
    },
  } as unknown as HTMLCanvasElement;
  const attrs = new Map<string, string>();
  const img = {
    style: {} as Record<string, string>,
    decoded: 0,
    set src(v: string) {
      attrs.set("src", v);
    },
    get src() {
      return attrs.get("src") ?? "";
    },
    removeAttribute: (name: string) => attrs.delete(name),
    getAttribute: (name: string) => attrs.get(name) ?? null,
    async decode() {
      this.decoded++;
    },
  };
  const restore = () => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  };
  return { made, revoked, canvas, img, restore };
}

test("shows the painted canvas as a PNG in the page's img, at the CSS size", async () => {
  const f = fakes();
  try {
    const shown = await showPageBitmap(f.img as unknown as HTMLImageElement, f.canvas, 400, 520, () => false);
    assert.equal(shown, true);
    assert.equal(f.img.src, "blob:page-0");
    assert.equal(f.img.decoded, 1);
    assert.equal(f.img.style.width, "400px");
    assert.equal(f.img.style.height, "520px");
    // Decoded, the img keeps its pixels; the URL is let go at once, so no page leaks one.
    assert.deepEqual(f.revoked, ["blob:page-0"]);
  } finally {
    f.restore();
  }
});

test("a page evicted or re-rendered while encoding keeps its img untouched", async () => {
  const f = fakes();
  try {
    f.img.src = "blob:old";
    const shown = await showPageBitmap(f.img as unknown as HTMLImageElement, f.canvas, 400, 520, () => true);
    assert.equal(shown, false);
    assert.equal(f.img.src, "blob:old");
    assert.deepEqual(f.made, []);
  } finally {
    f.restore();
  }
});

test("a canvas that will not encode shows nothing", async () => {
  const f = fakes(null);
  try {
    assert.equal(await showPageBitmap(f.img as unknown as HTMLImageElement, f.canvas, 1, 1, () => false), false);
    assert.equal(f.img.getAttribute("src"), null);
  } finally {
    f.restore();
  }
});

test("clearing a page drops its picture", () => {
  const f = fakes();
  try {
    f.img.src = "blob:old";
    clearPageBitmap(f.img as unknown as HTMLImageElement);
    assert.equal(f.img.getAttribute("src"), null);
  } finally {
    f.restore();
  }
});

test("page rows hold an img, and no page canvas is queried or painted on screen", () => {
  const reader = read("pdf-reader.tsx");
  assert.match(reader, /<img className="pdf-reader-bitmap" alt="" draggable=\{false\} \/>/);
  assert.doesNotMatch(reader, /<canvas width=\{0\} height=\{0\} \/>/);
  assert.doesNotMatch(reader, /querySelector\("canvas"\)/);
  const rendering = read("use-pdf-rendering.ts");
  assert.doesNotMatch(rendering, /querySelector\("canvas"\)/);
  assert.match(rendering, /showPageBitmap\(/);
  assert.match(rendering, /clearPageBitmap\(/);
  assert.doesNotMatch(read("page-box.ts"), /querySelector<HTMLElement>\("canvas"\)/);
});
