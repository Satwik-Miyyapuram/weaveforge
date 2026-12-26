import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { chromium } = createRequire(path.join(REPO_ROOT, "apps/web/package.json"))("@playwright/test");
const CDP_URL = process.env.CDP_URL ?? `http://127.0.0.1:${process.env.CDP_PORT ?? "9223"}`;
setTimeout(() => { console.log("TIMEOUT"); process.exit(0); }, 60000);
const launch = Number(process.argv[2]);
const b = await chromium.connectOverCDP(CDP_URL);
const isAppOrigin = (url) => { try { return new URL(url).origin === "https://app.localhost"; } catch { return false; } };
let p;
for (let i = 0; i < 100 && !p; i++) { p = b.contexts().flatMap((c) => c.pages()).find((x) => isAppOrigin(x.url())); if (!p) await new Promise((r) => setTimeout(r, 100)); }
// wait until the dashboard shows real content
await p.waitForFunction(() => document.querySelector("main") && document.querySelector("main").innerText.trim().length > 40 && !document.querySelector('main [aria-busy="true"]'), null, { timeout: 30000 }).catch(() => {});
const r = await p.evaluate(() => {
  const n = performance.getEntriesByType("navigation")[0];
  const res = performance.getEntriesByType("resource");
  const js = res.filter((e) => e.name.endsWith(".js"));
  const wasm = res.find((e) => e.name.includes(".wasm"));
  return {
    origin: performance.timeOrigin, url: location.pathname,
    htmlEnd: n.responseEnd | 0, dcl: n.domContentLoadedEventEnd | 0, load: n.loadEventEnd | 0,
    fp: performance.getEntriesByName("first-paint")[0]?.startTime | 0,
    fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime | 0,
    lcp: 0, now: performance.now() | 0,
    jsFiles: js.length, jsKB: Math.round(js.reduce((a, e) => a + (e.decodedBodySize || 0), 0) / 1024), lastJs: Math.max(...js.map((e) => e.responseEnd)) | 0,
    wasmStart: wasm?.startTime | 0, wasmEnd: wasm?.responseEnd | 0, wasmKB: Math.round((wasm?.decodedBodySize || 0) / 1024),
    longtasks: performance.getEntriesByType("longtask").map((e) => `${e.startTime | 0}+${e.duration | 0}`).join(" "),
    marks: performance.getEntriesByType("mark").map((m) => `${m.name}@${m.startTime | 0}`).slice(0, 20).join(" "),
    dom: document.getElementsByTagName("*").length,
    heapMB: Math.round(performance.memory?.usedJSHeapSize / 1048576),
  };
});
console.log("webview_doc_start_after_launch", Math.round(r.origin - launch), "ms");
console.log(JSON.stringify(r, null, 1));
console.log("content_ready_after_launch", Math.round(r.origin + r.now - launch), "ms (upper bound: when probe saw it)");
process.exit(0);
