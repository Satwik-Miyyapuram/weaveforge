// In-app tab switches (click -> wf:screen:<x>:shown + 2 rAF), then per-screen memory (private per process + allocator dump).
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { chromium } = createRequire(path.join(REPO_ROOT, "apps/web/package.json"))("@playwright/test");
const CDP_URL = process.env.CDP_URL ?? `http://127.0.0.1:${process.env.CDP_PORT ?? "9223"}`;
setTimeout(() => { console.log("TIMEOUT"); process.exit(0); }, 15 * 60000);
const b = await chromium.connectOverCDP(CDP_URL);
const isAppOrigin = (url) => { try { return new URL(url).origin === "https://app.localhost"; } catch { return false; } };
const p = b.contexts().flatMap((c) => c.pages()).find((x) => isAppOrigin(x.url()));
const nav = ["Notes", "Papers", "Reading lists", "Log", "Plan", "Experiments", "Report", "Graph", "Home"];
async function go(label) {
  return p.evaluate(async (label) => {
    const a = [...document.querySelectorAll('nav[aria-label="Primary"] a[href]')].find((e) => e.getAttribute("aria-label") === label);
    if (!a) return { label, err: "no link" };
    const want = new URL(a.href).pathname;
    const before = new Set(performance.getEntriesByType("measure").filter((m) => m.name.startsWith("wf:screen:")).map((m) => m.name + m.startTime));
    const t0 = performance.now();
    a.click();
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    while (location.pathname !== want && performance.now() - t0 < 10000) await frame();
    if (location.pathname !== want) return { label, err: "no route in 10 s", path: location.pathname };
    const routeMs = performance.now() - t0;
    await frame(); await frame();
    const routePaintMs = performance.now() - t0;
    // A screen mounting for the first time marks wf:screen:<x>:shown when its data is in; a kept screen does not. Wait up to 3 s for one.
    let m;
    while (!(m = performance.getEntriesByType("measure").find((x) => x.name.startsWith("wf:screen:") && !before.has(x.name + x.startTime))) && performance.now() - t0 < 3000) await frame();
    // clickToPaintMs: route painted, plus content if this mount marked it later.
    const contentMs = m ? m.startTime + m.duration - t0 : null;
    return { label, screen: m?.name.split(":")[2] ?? "(kept)", routeMs: Math.round(routeMs), appMs: m ? Math.round(m.duration) : null, clickToPaintMs: Math.round(Math.max(routePaintMs, contentMs ?? 0)) };
  }, label);
}
const open = (path) => p.goto("https://app.localhost" + path.replace(/\/?(\?|$)/, "/$1"), { waitUntil: "load" });
// Dev starts with no project open: the nav then has only Home and Workspace. Open ai-stuff (the fixtures' project) first.
await open("/dashboard");
await p.waitForTimeout(4000);
if ((await p.getByRole("button", { name: /^Project: / }).count()) === 0) {
  const rows = p.locator("main li > button:first-child");
  const names = await rows.allInnerTexts();
  const i = Math.max(0, names.findIndex((n) => n.trim().startsWith("ai-stuff")));
  console.log("projects:", names.map((n) => n.trim().split("\n")[0]).join(" | "), "-> opening", i);
  await rows.nth(i).click();
  await p.getByRole("link", { name: "Notes", exact: true }).first().waitFor({ timeout: 20000 });
  await p.waitForTimeout(3000);
}
// Folded nav groups render no links; unfold them all so every tab is clickable.
for (let i = 0; i < 6; i++) {
  const folded = p.locator('nav[aria-label="Primary"] .nav-group > button[aria-expanded="false"]');
  if ((await folded.count()) === 0) break;
  await folded.first().click();
  await p.waitForTimeout(300);
}
const avail = await p.evaluate(() => [...document.querySelectorAll('nav[aria-label="Primary"] a[href]')].map((e) => e.getAttribute("aria-label")));
console.log("nav links:", avail.join(", "));
for (const round of [1, 2, 3]) {
  for (const l of nav.filter((x) => avail.includes(x))) {
    const r = await go(l);
    console.log("tab", round, JSON.stringify(r));
    await p.waitForTimeout(400);
  }
}
if (process.argv.includes("tabs")) process.exit(0);
const mem = (dump) => JSON.parse(execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts/perf/memory.mjs"), "--json", ...(dump ? ["--dump"] : [])], { encoding: "utf8", maxBuffer: 1 << 26 }));
const SAMPLE_PAPER = process.env.PERF_PAPER_PATH ?? "ai-stuff/papers/barlow-twins-self-supervised-learning-via-redundancy-reduction.paper.md";
const SAMPLE_CANVAS = process.env.PERF_CANVAS_PATH ?? "ai-stuff/notes/test.canvas";
const screens = [
  ["dashboard", "/dashboard"], ["notes", "/notes"], ["papers", "/papers"],
  ["reader", "/reader?paper=" + encodeURIComponent(SAMPLE_PAPER)],
  ["canvas", "/notes?page=" + encodeURIComponent(SAMPLE_CANVAS)], ["dashboard-again", "/dashboard"],
];
for (const [name, url] of screens) {
  await open(url);
  await p.waitForTimeout(8000);
  const m = mem(true);
  const bt = m.processes ?? {};
  console.log("screen", name, "path", await p.evaluate(() => location.pathname + location.search.slice(0, 30)));
  console.log("screenmem", name, JSON.stringify(Object.fromEntries(Object.entries(bt).map(([k, v]) => [k, v.privateMB]))), "heap", m.jsHeapUsedMB, "wasm", JSON.stringify(m.wasmMemoriesMB), "dom", m.domNodes, "canvasMB", m.canvases?.backingMB, "workers", JSON.stringify(m.workers));
  console.log("dump", name, JSON.stringify(m.allocators));
}
process.exit(0);
