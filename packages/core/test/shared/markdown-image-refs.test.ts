/**
 * The shared half of the image-ref plumbing.
 *
 * Every surface — vault notes, paper notes, report sections — finds its own
 * refs through `imagePathsInBody` and differs only in the prefix. The pattern
 * is assembled at runtime, which is exactly the kind of code that fails
 * silently: a regex that matches nothing returns an empty list, and an empty
 * list of assets looks like a note with no images rather than a bug. So each
 * prefix is asserted here, and so is the escaping.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { materializeBlobImages } from "../../src/index.js";
import { rust } from "../../src/shared/rust.js";

const imagePathsInBody = (body: string, prefix: string) => rust().imagePathsInBody(body, prefix);
const markdownImage = (target: string, alt: string) => rust().markdownImage(target, alt);

const body = (prefix: string) => `Body text.\n\n![](${prefix}user-1/p1/diagram.png)\n\n![a fig](${prefix}user-1/p1/fig.webp)`;

test("imagePathsInBody finds each prefix's refs once, and ignores other refs", () => {
  for (const prefix of ["vault:", "paperimg:", "reportimg:"]) {
    assert.deepEqual(imagePathsInBody(body(prefix), prefix), ["user-1/p1/diagram.png", "user-1/p1/fig.webp"], prefix);
    assert.deepEqual(imagePathsInBody("![](https://example.com/x.png)", prefix), [], prefix);
  }
  assert.deepEqual(imagePathsInBody("![](vault:a/b.png) and again ![]( vault:a/b.png )", "vault:"), ["a/b.png"]);
});

test("materializeBlobImages uploads each blob ref and rewrites it, keeping the alt text", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/webp" }) })) as never;
  try {
    const { body: out, uploadError } = await materializeBlobImages(
      "![a diagram](blob:http://x/1)",
      "p1",
      async (ownerId, _blob, ext) => `user-1/${ownerId}/new.${ext}`,
      "paperimg:",
      rust().normalizeMarkdownImageSyntax,
    );
    assert.equal(out, markdownImage("paperimg:user-1/p1/new.webp", "a diagram"));
    assert.equal(uploadError, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("a stale blob URL keeps its original ref rather than vanishing from the body", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("stale");
  }) as never;
  try {
    const { body: out, uploadError } = await materializeBlobImages(
      "![](blob:http://x/1)",
      "p1",
      async () => "unused",
      "paperimg:",
      rust().normalizeMarkdownImageSyntax,
    );
    assert.equal(out, "![](blob:http://x/1)");
    // A stale blob is the browser's loss, not a failed save: nothing to report.
    assert.equal(uploadError, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("normalizeMarkdownImageSyntax stays linear on unclosed image syntax", () => {
  for (const unit of ["![\\", "![](blob:", "![](http://"]) {
    const started = performance.now();
    rust().normalizeMarkdownImageSyntax(unit.repeat(50_000));
    assert.ok(performance.now() - started < 500, `slow on repeated ${unit}`);
  }
  assert.equal(rust().normalizeMarkdownImageSyntax("![](foo![x]( vault:a.png )"), "![](foo![x](vault:a.png)");
});

test("image-ref scanning stays linear on unclosed refs", async () => {
  for (const s of ["![".repeat(50_000), "![](vault:!".repeat(50_000), `${"![](assets/notes/x".repeat(50_000)})`]) {
    const t = performance.now();
    imagePathsInBody(s, "vault:");
    assert.ok(performance.now() - t < 1000, `slow on ${s.slice(0, 20)}`);
  }
});
// The blob-link rewrite and its linearity are Rust's (`sync::blob_links`, with
// literal asserts in crates/wf-core/tests/sync_blob_links.rs).

test("replacement patterns in alt text are written literally, not expanded (01-02)", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) })) as never;
  try {
    for (const alt of ["cost $& $$", "before $` after $'", "group $1 $<name>"]) {
      const { body: out } = await materializeBlobImages(
        `intro ![${alt}](blob:http://x/1) outro`,
        "p1",
        async () => "user-1/p1/new.png",
        "paperimg:",
        rust().normalizeMarkdownImageSyntax,
      );
      assert.equal(out, `intro ${markdownImage("paperimg:user-1/p1/new.png", alt)} outro`, alt);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("a failed upload keeps its ref, rewrites the others, and is reported (34-16)", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) })) as never;
  try {
    let n = 0;
    const { body, uploadError } = await materializeBlobImages(
      "![a](blob:http://x/1) ![b](blob:http://x/2) ![c](blob:http://x/3)",
      "p1",
      async () => {
        n += 1;
        if (n === 2) throw new Error("quota exceeded");
        return `user-1/p1/${n}.png`;
      },
      "reportimg:",
      rust().normalizeMarkdownImageSyntax,
    );
    assert.equal(
      body,
      `${markdownImage("reportimg:user-1/p1/1.png", "a")} ![b](blob:http://x/2) ${markdownImage("reportimg:user-1/p1/3.png", "c")}`,
    );
    assert.ok(uploadError instanceof Error);
    assert.match(uploadError.message, /image could not be uploaded/i);
    assert.match(uploadError.message, /quota exceeded/);
  } finally {
    globalThis.fetch = original;
  }
});

test("several failed uploads are counted in one report", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) })) as never;
  try {
    const { uploadError } = await materializeBlobImages(
      "![](blob:http://x/1) ![](blob:http://x/2)",
      "p1",
      async () => {
        throw "offline";
      },
      "vault:",
      rust().normalizeMarkdownImageSyntax,
    );
    assert.match(String(uploadError?.message), /2 images could not be uploaded: offline/);
  } finally {
    globalThis.fetch = original;
  }
});

test("a body with no blob refs comes back unchanged and without a fetch", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("fetch should not run");
  }) as never;
  try {
    const text = "$$x$$ ![](vault:a.png) plain";
    const out = await materializeBlobImages(text, "p1", async () => "unused", "vault:", rust().normalizeMarkdownImageSyntax);
    assert.deepEqual(out, { body: text, uploadError: undefined });
  } finally {
    globalThis.fetch = original;
  }
});

test("duplicate blob URLs upload once and rewrite every occurrence with its own alt text", async () => {
  const original = globalThis.fetch;
  let fetches = 0;
  let uploads = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    return { ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) };
  }) as never;
  try {
    const { body: out, uploadError } = await materializeBlobImages(
      "![first](blob:http://x/1) middle ![second](blob:http://x/1)",
      "p1",
      async () => {
        uploads += 1;
        return `user-1/p1/${uploads}.png`;
      },
      "vault:",
      rust().normalizeMarkdownImageSyntax,
    );
    assert.equal(fetches, 1);
    assert.equal(uploads, 1);
    assert.equal(uploadError, undefined);
    assert.equal(
      out,
      `${markdownImage("vault:user-1/p1/1.png", "first")} middle ${markdownImage("vault:user-1/p1/1.png", "second")}`,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("identical refs where the first upload fails replace only the occurrence that succeeded", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) })) as never;
  try {
    let attempts = 0;
    const { body: out, uploadError } = await materializeBlobImages(
      "![same](blob:http://x/1) gap ![same](blob:http://x/1)",
      "p1",
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("transient");
        return "user-1/p1/ok.png";
      },
      "vault:",
      rust().normalizeMarkdownImageSyntax,
    );
    assert.equal(
      out,
      `![same](blob:http://x/1) gap ${markdownImage("vault:user-1/p1/ok.png", "same")}`,
    );
    assert.match(String(uploadError?.message), /transient/);
  } finally {
    globalThis.fetch = original;
  }
});
