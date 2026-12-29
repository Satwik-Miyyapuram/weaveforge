/**
 * Per-route first-load JS budget, measured from the build's own manifests.
 *
 * Per route, not one total: the failure mode is a single route that drags a heavy
 * library in. Runs after `npm run build` (reads build output): `npm run bundle:budget`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { gzipSync } from "node:zlib";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// BUNDLE_BUILD_DIR lets a test point this at a made-up build.
const buildDir = process.env.BUNDLE_BUILD_DIR ?? path.join(root, "apps/web/.next");

/**
 * What a route may load before it paints, gzipped — a ratchet.
 *
 * The default is the shared shell plus room for one feature to grow; allowances
 * below are routes already above it. They may only come down: raising one needs a
 * note saying what makes that route heavy. Numbers are the CI measure (CI inlines
 * public config the local build does not), plus 2 KB.
 */
const ROUTE_BUDGET_KB = 445;

/*
 * Limits were reset for Next 16 / React 19: routes are now read from each page's
 * client reference manifest, which includes the layout chunks every page loads.
 */

/**
 * Headroom for build-environment variance (inlined public config), on every limit.
 * Far smaller than the regressions this gate exists for (a 75 KB library on a route).
 */
const ENVIRONMENT_ALLOWANCE_KB = 12;

/** Routes already above the default, at their measured size plus a little. */
const ROUTE_ALLOWANCES_KB = {
  "/papers": 494,
  // The page a community mod contributes (`/mods?id=…`), framed by the shell.
  "/mods": 445,
  "/report": 458,
  "/notes": 492,
  // The AI review panel and its proposal executors live in the container every route
  // boots. Settings adds folder mirror, git conflict resolution, sync issues, the
  // local API token and Connect panels, and DatePicker.
  "/settings": 516,
  // Graph and experiments share the top navigation (live sync status); experiments adds
  // the image viewer, result editor and token form, and graph shares that chunk plus
  // its settings drawer (tabs, relation chips, reading lists).
  "/graph": 473,
  "/experiments": 478,
  // The review panel and the PDF reader shell each sit a little above the default;
  // /reader also carries cross-page highlight clamping, wet-ink smoothing, and
  // the shared command palette's title-first search ranking.
  "/ai-review": 446,
  "/reader": 463,
  // The dashboard's widgets pull the inline markdown renderer.
  "/dashboard": 479,
  // Lists screen carries reading lists, membership management, and EntityCardMenu.
  "/lists": 467,
  "/log": 464,
  "/plan": 462,
  // The pitch page sits on the shell only; it grows with the shell.
  "/pitch": 453,
  "/supervision": 467,
};

/** The allowance for a route, longest matching prefix first, plus the environment's. */
function allowanceFor(route) {
  const prefixes = Object.keys(ROUTE_ALLOWANCES_KB).sort((a, b) => b.length - a.length);
  const match = prefixes.find((prefix) => route.startsWith(prefix));
  return (match ? ROUTE_ALLOWANCES_KB[match] : ROUTE_BUDGET_KB) + ENVIRONMENT_ALLOWANCE_KB;
}

/** Chunks a manifest names that the build did not write; see the check below. */
const missingChunks = new Set();

/** Gzipped size by chunk path: most chunks are shared, so each is compressed once (41-06). */
const gzippedSizes = new Map();

function gzippedChunkSize(file) {
  if (!gzippedSizes.has(file)) gzippedSizes.set(file, measureChunk(file));
  return gzippedSizes.get(file);
}

function measureChunk(file) {
  try {
    return gzipSync(readFileSync(file)).byteLength;
  } catch {
    // Counting it as zero would pass a route whose bytes were never measured (41-05).
    missingChunks.add(path.relative(buildDir, file).split(path.sep).join("/"));
    return 0;
  }
}

/**
 * Every route's first-load JS: the chunks its client components need (layouts
 * included, from each page's client reference manifest) plus the framework's
 * root chunks (`build-manifest.json`'s `rootMainFiles`).
 */
function readRoutes() {
  const rootMainFiles = JSON.parse(readFileSync(path.join(buildDir, "build-manifest.json"), "utf8")).rootMainFiles ?? [];
  const appDir = path.join(buildDir, "server/app");
  const routes = new Map();
  for (const entry of readdirSync(appDir, { recursive: true })) {
    const file = String(entry);
    if (path.basename(file) !== "page_client-reference-manifest.js") continue;
    const sandbox = {};
    sandbox.globalThis = sandbox;
    runInNewContext(readFileSync(path.join(appDir, file), "utf8"), sandbox);
    for (const [page, manifest] of Object.entries(sandbox.__RSC_MANIFEST ?? {})) {
      const chunks = Object.values(manifest.clientModules ?? {}).flatMap((mod) => mod.chunks ?? []);
      const route = page.replace(/\/page$/, "") || "/";
      routes.set(route, new Set([...rootMainFiles, ...chunks].filter((chunk) => String(chunk).endsWith(".js"))));
    }
  }
  return routes;
}

let routes;
try {
  routes = readRoutes();
} catch {
  console.error(
    "FAIL: no build output to measure. Run `npm run build` first — this check reads\n" +
      "      .next/build-manifest.json and .next/server/app, which only exist after one.",
  );
  process.exit(1);
}

const measured = [];
for (const [route, files] of routes) {
  let bytes = 0;
  // Manifest paths are relative to the build root (`static/chunks/…`).
  // The manifest names a dynamic segment URL-encoded (`%5Bid%5D`); the file on disk is `[id]`.
  for (const file of files) bytes += gzippedChunkSize(path.join(buildDir, decodeURIComponent(file)));
  measured.push({ route, kb: Math.round(bytes / 1024) });
}

if (missingChunks.size) {
  console.error("FAIL: the build manifest names chunks the build did not write, so their size is unknown:");
  for (const chunk of missingChunks) console.error(`  ${chunk}`);
  console.error("\n  Rebuild (`npm run build`) and run this again on the fresh output.");
  process.exit(1);
}

if (measured.length === 0) {
  console.error("FAIL: the build manifest lists no routes — this check read nothing.");
  process.exit(1);
}

const overBudget = measured
  .map(({ route, kb }) => ({ route, kb, limit: allowanceFor(route) }))
  .filter(({ kb, limit }) => kb > limit)
  .sort((a, b) => b.kb - a.kb);

const heaviest = [...measured].sort((a, b) => b.kb - a.kb).slice(0, 5);

if (overBudget.length) {
  console.error("FAIL: a route loads more first-load JS than its budget:");
  for (const { route, kb, limit } of overBudget) {
    console.error(`  ${route}: ${kb} KB gzipped (budget ${limit} KB)`);
  }
  console.error("\n  The five heaviest routes, for comparison:");
  for (const { route, kb } of heaviest) console.error(`    ${kb} KB  ${route}`);
  console.error(
    "\n  What to do: find the import that arrived. A library a route does not paint\n" +
      "  with belongs behind `next/dynamic(() => import(…))` — see WF-P07, which was\n" +
      "  written because a static import in a module the layout reaches ships to\n" +
      "  every page. Raise a budget only with a note saying why this route is heavy.",
  );
  process.exit(1);
}

console.log(
  `Bundle budget OK (${measured.length} routes; heaviest ${heaviest[0].kb} KB for ${heaviest[0].route}; default budget ${ROUTE_BUDGET_KB} KB).`,
);
