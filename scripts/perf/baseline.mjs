// Speed baseline against WeaveForge Dev (CDP 9223). Usage: node scripts/perf/baseline.mjs [out-dir]. Env: PERF_ORIGIN (Tauri on Windows: https://app.localhost), PERF_APP_DIR (Tauri: folder of the Tauri exe). See docs/building/performance.md.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { send, run, callFn, shot, close } from "./cdp.mjs";

const PAPER = process.env.PERF_PAPER ?? "e7b08520-e2e6-4dfc-b903-bc431b14c858";
// Origin the app serves pages from: Tauri on Windows `https://app.localhost` (useHttpsScheme).
const ORIGIN = process.env.PERF_ORIGIN ?? "https://app.localhost";
// Install folder of the app under test; its processes and all their descendants are measured.
const APP_DIR = process.env.PERF_APP_DIR ?? `${process.env.LOCALAPPDATA}\\Programs\\WeaveForge Dev`;
const OUT = process.argv[2] ?? ".";
mkdirSync(OUT, { recursive: true });
const NOTE_TITLE = process.env.PERF_NOTE ?? "Perf dense ink";
const NAV = [
  "/dashboard/",
  "/workspace/",
  "/papers/",
  "/notes/",
  "/graph/",
  "/lists/",
  "/experiments/",
  "/git/",
  "/plan/",
  "/report/",
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { at: new Date().toISOString(), phases: {} };

function rss() {
  const ps = `$prefix = "$env:PERF_APP_DIR\\*"; $all = Get-CimInstance Win32_Process; $set = @{}; foreach ($p in $all) { if ($p.ExecutablePath -like $prefix) { $set[[int]$p.ProcessId] = 1 } }; $n = -1; while ($set.Count -ne $n) { $n = $set.Count; foreach ($p in $all) { if ($set.ContainsKey([int]$p.ParentProcessId)) { $set[[int]$p.ProcessId] = 1 } } }; $s = @($all | ? { $set.ContainsKey([int]$_.ProcessId) }); @{ n = $s.Count; ws = ($s | Measure-Object WorkingSetSize -Sum).Sum; priv = ($s | Measure-Object PrivatePageCount -Sum).Sum } | ConvertTo-Json -Compress`;
  const r = JSON.parse(
    execFileSync("powershell", ["-NoProfile", "-Command", ps], {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, PERF_APP_DIR: APP_DIR },
    }),
  );
  return { procs: r.n, workingSetMB: +(r.ws / 2 ** 20).toFixed(1), privateMB: +(r.priv / 2 ** 20).toFixed(1) };
}
async function mem(label) {
  await send("HeapProfiler.collectGarbage").catch(() => {});
  const m = (await send("Performance.getMetrics")).result.metrics;
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { label, jsHeapUsedMB: +(g("JSHeapUsedSize") / 2 ** 20).toFixed(1), domNodes: g("Nodes"), ...rss() };
}
async function goto(path) {
  // Page.navigate reports a failed load; setting location.href from an eval did not.
  const { result, error } = await send("Page.navigate", { url: `${ORIGIN}${path}` });
  if (error || result?.errorText) throw new Error(`could not open ${path}: ${error?.message ?? result.errorText}`);
  await sleep(5000);
}
// Observers live in the page; a full reload drops them, so each phase reinstalls.
const OBSERVE = String.raw`(() => {
  window.__loaf = []; window.__ev = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__loaf.push({ start: e.startTime, dur: e.duration, block: e.blockingDuration,
    scripts: e.scripts.slice(0, 3).map((s) => ({ dur: Math.round(s.duration), src: (s.sourceURL || "").split("/").pop() + ":" + (s.sourceFunctionName || "") + ":" + s.invoker })) }); })
    .observe({ type: "long-animation-frame", buffered: false });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) window.__ev.push({ name: e.name, start: e.startTime, dur: e.duration,
    delay: e.processingStart - e.startTime, proc: e.processingEnd - e.processingStart }); })
    .observe({ type: "event", durationThreshold: 16, buffered: false });
  return performance.now();
})()`;
async function clickCenter(r, label) {
  if (!r) throw new Error("no element: " + label);
  await sleep(150);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
}
async function click(selectorJs) {
  const r = await run(`(() => { const el = ${selectorJs}; if (!el) return null; el.scrollIntoView({ block: "center" }); const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await clickCenter(r, selectorJs);
}
async function clickLeafText(text) {
  const r = await callFn(
    `function(target) {
      const el = [...document.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.textContent.trim() === target).at(-1);
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const b = el.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }`,
    text,
  );
  await clickCenter(r, `leaf:${text}`);
}
async function collect(t0) {
  return run(`JSON.stringify({ measures: performance.getEntriesByType("measure").filter((m) => m.startTime >= ${t0}).map((m) => ({ name: m.name, dur: m.duration, detail: m.detail })),
    loaf: window.__loaf, events: window.__ev })`).then(JSON.parse);
}
const SCROLLER = String.raw`[...document.querySelectorAll("*")].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight - e.clientHeight > 200).sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0]`;
async function scrollToEnd(sel, step = 600, gap = 120) {
  const t = Date.now();
  for (let i = 0; i < 400; i++) {
    const done = await run(`(() => { const s = ${sel}; s.scrollTop += ${step}; return s.scrollTop + s.clientHeight >= s.scrollHeight - 2; })()`);
    await sleep(gap);
    if (done) break;
  }
  return Date.now() - t;
}

try {
  await send("Performance.enable");

  // Flag on, reload so perf-marks reads it.
  await run(`localStorage.setItem("wf:perf", "1"); 1`);
  await goto("/dashboard/");
  await sleep(5000);
  out.idle = await mem("idle dashboard");

  // Tab switches: trusted clicks on the sidebar, two rounds.
  {
    const t0 = await run(OBSERVE);
    // Open Plan and Report sidebar groups so their links join the nav phase.
    for (const label of ["Plan", "Report"]) {
      await run(`(() => {
        const btn = [...document.querySelectorAll(".nav-group-label")].find((b) => b.textContent.includes("${label}"));
        if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
      })()`);
      await sleep(300);
    }
    // The sidebar shows only the current section's links, so a link that is
    // not on screen is skipped and listed rather than failing the run.
    out.navSkipped = [];
    for (let round = 0; round < 2; round++)
      for (const href of NAV.slice(1).concat(NAV[0])) {
        const sel = `document.querySelector('a[href="${href}"]')`;
        if (!(await run(`!!${sel}`))) {
          out.navSkipped.push({ round, href });
          continue;
        }
        await click(sel);
        await sleep(2500);
      }
    out.phases.nav = await collect(t0);
    out.afterNav = await mem("after 2 nav rounds");
  }

  // PDF: open the 40-page paper and scroll end to end.
  {
    await goto(`/papers/?paper=${PAPER}`);
    const t0 = await run(OBSERVE);
    await click(`[...document.querySelectorAll("button,a")].find((b) => b.innerText.trim() === "PDF")`);
    await sleep(6000);
    out.pdfOpen = await mem("pdf open");
    const ms = await scrollToEnd(`document.querySelector(".pdf-reader-scroll")`);
    await sleep(4000);
    out.pdfEnd = await mem("pdf scrolled to end");
    out.pdfEnd.scrollMs = ms;
    out.pdfEnd.canvases = await run(`document.querySelectorAll(".pdf-reader-scroll canvas").length`);
    out.pdfEnd.canvasMB = await run(`+([...document.querySelectorAll(".pdf-reader-scroll canvas")].reduce((a, c) => a + c.width * c.height * 4, 0) / 2 ** 20).toFixed(1)`);
    out.phases.pdf = await collect(t0);
    await shot(`${OUT}/baseline-pdf.png`);
  }

  // Ink: open the 50-page dense note (Read mode) and scroll end to end.
  {
    await goto("/notes/");
    const t0 = await run(OBSERVE);
    await clickLeafText(NOTE_TITLE);
    await sleep(10000);
    out.inkOpen = await mem("ink note open");
    const ms = await scrollToEnd(SCROLLER, 800);
    await sleep(3000);
    out.inkEnd = await mem("ink note scrolled to end");
    out.inkEnd.scrollMs = ms;
    out.inkEnd.svgPaths = await run(`document.querySelectorAll("svg path").length`);
    out.phases.ink = await collect(t0);
    await shot(`${OUT}/baseline-ink.png`);
  }

  // Ink mode: click "Ink", then flip pages.
  {
    const t0 = await run(OBSERVE);
    // Newer builds open ink notes straight in page view, with no mode toggle.
    const inkBtn = `[...document.querySelectorAll("[aria-label='Document mode'] button")].find((b) => b.textContent.trim() === "Ink")`;
    out.inkToggle = await run(`!!${inkBtn}`);
    if (out.inkToggle) await click(inkBtn);
    await sleep(4000);
    // Without the toggle, the page view must already be open.
    if (!(await run(`!!document.querySelector("button[aria-label='Next page']")`)))
      throw new Error("ink page view did not open");
    out.inkModeOpen = await mem("ink mode open");
    for (let i = 0; i < 5; i++) {
      await click(`document.querySelector("button[aria-label='Next page']")`);
      await sleep(1000);
    }
    for (let i = 0; i < 3; i++) {
      await click(`document.querySelector("button[aria-label='Previous page']")`);
      await sleep(1000);
    }
    out.phases.inkMode = await collect(t0);
    out.inkModeEnd = await mem("ink mode after page flips");
    await shot(`${OUT}/baseline-ink-mode.png`);
  }

  const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
  const stats = (xs) => { const a = [...xs].sort((x, y) => x - y); const r = (v) => +v.toFixed(1);
    return { n: a.length, p50: r(pct(a, 50)), p95: r(pct(a, 95)), max: r(a.at(-1)), sum: r(a.reduce((s, x) => s + x, 0)) }; };
  out.summary = {};
  for (const [ph, d] of Object.entries(out.phases)) {
    const by = {};
    for (const m of d.measures) (by[m.name.startsWith("nav:") ? "nav:*" : m.name] ??= []).push(m.dur);
    const s = {};
    for (const [k, v] of Object.entries(by)) s[k] = stats(v);
    if (d.loaf.length) s["loaf"] = stats(d.loaf.map((l) => l.dur));
    if (d.loaf.length) s["loaf.blocking"] = stats(d.loaf.map((l) => l.block));
    if (d.events.length) s["event(INP-ish)"] = stats(d.events.map((e) => e.dur));
    s.loafOver50 = d.loaf.filter((l) => l.dur > 50).length;
    s.worstLoaf = [...d.loaf].sort((a, b) => b.dur - a.dur).slice(0, 3);
    out.summary[ph] = s;
  }
  out.navEach = out.phases.nav.measures.filter((m) => m.name.startsWith("nav:")).map((m) => `${m.name} ${m.dur.toFixed(1)}`);
  writeFileSync(`${OUT}/baseline.json`, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ summary: out.summary, navEach: out.navEach, mem: [out.idle, out.afterNav, out.pdfOpen, out.pdfEnd, out.inkOpen, out.inkEnd, out.inkModeOpen, out.inkModeEnd] }, null, 1));
} finally {
  close();
}
