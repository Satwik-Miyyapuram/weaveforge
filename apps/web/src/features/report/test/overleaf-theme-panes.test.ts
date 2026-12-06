/**
 * The IDE's panes wear the app's theme. Overleaf's light theme sets some pane
 * backgrounds straight to its white or grey (`--file-tree-bg: var(--white)`,
 * `--pdf-bg: var(--neutral-10)`) under `body[data-theme=light] .ol-ide`, which
 * outranks our `:root` mapping; ours must win in both themes.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { scopeRoots } from "../../../../scripts/lib/overleaf-css-scope.mjs";

const web = join(import.meta.dirname, "../../../..");
const require = createRequire(import.meta.url);
const sass = require("sass") as typeof import("sass");

const css = scopeRoots(
  sass.compileString('@use "sass:meta";\n.ol-ide { @include meta.load-css("ol-host/ide"); }', {
    loadPaths: [
      join(web, "src/features/report"),
      join(web, "../../third_party/overleaf/services/web"),
      join(web, "node_modules"),
      join(web, "../../node_modules"),
    ],
    style: "compressed",
    quietDeps: true,
    logger: sass.Logger.silent,
  }).css,
);

/** The value `name` ends up with on `.ol-ide` under `theme`: themed rules outrank plain ones, later wins among equals. */
function effective(name: string, theme: string): string | undefined {
  let plain: string | undefined;
  let themed: string | undefined;
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = selectors!.split(",");
    const value = new RegExp(`(?:^|;)${name}:\\s*([^;]+)`).exec(body!)?.[1];
    if (value === undefined) continue;
    if (list.includes(`body[data-theme=${theme}] .ol-ide`)) themed = value;
    else if (list.includes(".ol-ide")) plain = value;
  }
  return themed ?? plain;
}

const PANES = [
  "--file-tree-bg",
  "--pdf-bg",
  "--chat-bg",
  "--chat-new-message-bg",
  "--chat-new-message-textarea-bg",
  "--dropdown-background",
  "--bs-card-bg",
  "--integrations-panel-bg",
  "--integrations-panel-card-button-background",
  "--ide-redesign-resizing-background",
  "--toolbar-header-bg-color",
  "--toolbar-alt-bg-color",
  "--toolbar-filetree-bg-color",
  "--editor-toolbar-bg",
];

for (const theme of ["light", "default"]) {
  test(`in Overleaf's ${theme} theme every pane background comes from the app's tokens`, () => {
    for (const name of PANES) {
      const value = effective(name, theme);
      assert.ok(value, `${name} is set`);
      assert.doesNotMatch(value, /--white|--neutral-|#|rgb/, `${name}: ${value}`);
    }
  });
}

// At phone width the outline pane is a few dozen pixels wide; its rows already
// end in an ellipsis, so the pane must not scroll sideways as well.
test("the narrow outline pane never scrolls sideways", () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, s]) => s!.split(",").includes(".ol-ide .outline-body"));
  assert.ok(rules.some(([, , body]) => /(?:^|;)overflow-x:hidden/.test(body!)));
});
