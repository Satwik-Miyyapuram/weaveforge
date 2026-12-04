import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanURL } from "../overrides/frontend/js/shared/utils/url-helper";

test("with no detach role the app's own URL is left alone, trailing slash included", () => {
  // The IDE writes this URL back with history.replaceState on mount; a changed
  // path makes Next re-route and drops the open project back to the list.
  assert.equal(cleanURL(new URL("https://app.localhost/report/overleaf/"), null).pathname, "/report/overleaf/");
  assert.equal(cleanURL(new URL("https://app.localhost/report/overleaf"), null).pathname, "/report/overleaf");
});

test("a detach suffix is still removed or swapped as upstream does", () => {
  assert.equal(cleanURL(new URL("https://x/project/p1/detached"), null).pathname, "/project/p1");
  assert.equal(cleanURL(new URL("https://x/project/p1/detacher/"), null).pathname, "/project/p1");
  assert.equal(cleanURL(new URL("https://x/project/p1/"), "detacher").pathname, "/project/p1/detacher");
  assert.equal(cleanURL(new URL("https://x/project/p1/detacher"), "detached").pathname, "/project/p1/detached");
});

test("every file under ol-host/overrides is swapped in by next.config", () => {
  const overrides = fileURLToPath(new URL("../overrides/", import.meta.url));
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(relative(overrides, full));
    }
  };
  walk(overrides);
  const config = readFileSync(new URL("../../../../../next.config.mjs", import.meta.url), "utf8");
  const literal = /const overridden =\s*\/(.+)\/;/.exec(config)?.[1];
  assert.ok(literal, "override regex not found in next.config.mjs");
  const overridden = new RegExp(literal);
  for (const file of files) {
    const asInSubmodule = join("third_party", "overleaf", "services", "web", file).split(sep).join("/");
    assert.match(asInSubmodule, overridden, `${file} is never swapped in`);
  }
});
