import assert from "node:assert/strict";
import { test } from "node:test";
import { rebaseImages } from "../../../../scripts/lib/overleaf-css-scope.mjs";

// The stylesheet is served from /overleaf/ide.css, so Overleaf's `../../public/img/…` urls resolved to
// /public/img/…, which nothing serves: every IDE mount logged 404s for its logos.
test("image urls point next to the stylesheet and list the files to copy", () => {
  const { css, images } = rebaseImages(
    `a{b:url("../../../public/img/ol-brand/overleaf-o.svg")}c{d:url(../../../../public/img/ol-brand/overleaf-o.svg)}e{f:url('../../public/img/x/y.png')}`,
  );
  assert.equal(css, `a{b:url("img/ol-brand/overleaf-o.svg")}c{d:url(img/ol-brand/overleaf-o.svg)}e{f:url('img/x/y.png')}`);
  assert.deepEqual(images, ["ol-brand/overleaf-o.svg", "x/y.png"]);
});

test("the upsell pattern image is dropped, not copied", () => {
  assert.deepEqual(rebaseImages(`a{b:url("../../public/img/website-redesign/overleaf-pattern-purple.png")}`), {
    css: `a{b:none}`,
    images: [],
  });
});

test("other urls are left alone", () => {
  assert.deepEqual(rebaseImages(`a{b:url(fonts/x.woff2)}`), { css: `a{b:url(fonts/x.woff2)}`, images: [] });
});
