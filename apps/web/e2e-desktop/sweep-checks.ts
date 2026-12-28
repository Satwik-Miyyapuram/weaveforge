/** What the sweep counts as wrong on a page: errors, error text, stray scrollbars, broken images, long tasks, slow opens, too many layers. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { CDPSession, Page } from "@playwright/test";
import { maxLayers } from "../../../scripts/lib/ui-budget.mjs";

export type Issue = { where: string; kind: string; detail: string };

// Browser noise, not an app bug. A 410 from a live Overleaf call means Overleaf
// closed the room; the IDE reconnects on it (apps/shell/src/overleaf_live.rs serve).
// A 502 on workshop/pdf is Overleaf failing to compile a project; its card shows no picture.
export const IGNORE = [/ResizeObserver loop/, /status of 410 .*\/api\/overleaf\/workshop\/live\//, /status of 502 .*\/api\/overleaf\/workshop\/pdf/];

/** Collects console errors and uncaught page errors until `take` drains them. */
export function watchErrors(page: Page): { take(where: string): Issue[] } {
  const pending: { kind: string; detail: string }[] = [];
  const push = (kind: string, detail: string) => {
    pending.push({ kind, detail: detail.slice(0, 300) });
  };
  // A failed fetch logs only "Failed to load resource"; the URL says which one.
  // A FetchError from the Overleaf IDE keeps its URL in a property; it is added once read.
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const url = m.location().url;
    // The webview asks for /favicon.ico on its own when a page answers 404; the app never does.
    if (url?.endsWith("/favicon.ico")) return;
    if (url && m.text().startsWith("Failed to load resource")) return push("console-error", `${m.text()} ${url}`);
    push("console-error", m.text());
    const entry = pending[pending.length - 1];
    for (const arg of m.args()) {
      arg
        .evaluate((e: any) => (typeof e?.url === "string" ? e.url.split("?")[0] : ""))
        .then((at) => at && (entry.detail = `${entry.detail} ${at}`.slice(0, 300)))
        .catch(() => {});
    }
  });
  page.on("pageerror", (e) => push("page-error", e.message));
  return {
    take(where: string): Issue[] {
      const out = pending
        .splice(0)
        .filter((p) => !IGNORE.some((re) => re.test(p.detail)))
        .map((p) => ({ where, kind: p.kind, detail: p.detail }));
      return out;
    },
  };
}

/** Starts a long-task observer in the page; a no-op if it is already running. */
export async function armLongTasks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any;
    if (w.__wfSweepArmed) return;
    w.__wfSweepArmed = true;
    w.__wfLong = [];
    // WebView2 supports longtask; if it did not, the sweep simply sees none.
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) w.__wfLong.push(Math.round(e.duration));
      }).observe({ type: "longtask", buffered: false });
    } catch {
      /* no longtask support */
    }
  });
}

/** Drains the long-task durations recorded since the last call. */
export async function takeLongTasks(page: Page, where: string, overMs: number): Promise<Issue[]> {
  const durations = await page.evaluate(() => {
    const w = window as any;
    const l: number[] = w.__wfLong ?? [];
    w.__wfLong = [];
    return l;
  });
  const over = durations.filter((d) => d > overMs);
  if (!over.length) return [];
  const longest = Math.max(...over);
  return [{ where, kind: "long-task", detail: `${over.length} tasks over ${overMs} ms, longest ${longest} ms` }];
}

/**
 * Arm before deleting a card: records each burst of changes to the card grids
 * and whether the deleted card's title was on screen after it.
 */
export async function armGridWatch(page: Page, title: string): Promise<void> {
  await page.evaluate((t) => {
    const w = window as any;
    w.__wfGrid?.observer.disconnect();
    const state = { bursts: [] as { at: number; shown: boolean }[], observer: null as MutationObserver | null };
    const shown = () =>
      [...document.querySelectorAll(".card-columns-item")].some((c) => c.textContent?.includes(t));
    state.observer = new MutationObserver((records) => {
      const inGrid = records.some((r) => (r.target as Element).closest?.(".card-columns"));
      if (!inGrid) return;
      const now = performance.now();
      const last = state.bursts.at(-1);
      // Changes within one 100 ms window are one relayout.
      if (last && now - last.at < 100) last.shown = shown();
      else state.bursts.push({ at: now, shown: shown() });
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
    w.__wfGrid = state;
  }, title);
}

/**
 * Drains the grid watch. One delete must move the cards once: a deleted card
 * that comes back for a moment, or a second relayout, is the jump people see.
 */
export async function takeGridJumps(page: Page, where: string): Promise<Issue[]> {
  const bursts: { shown: boolean }[] = await page.evaluate(() => {
    const w = window as any;
    w.__wfGrid?.observer.disconnect();
    const b = w.__wfGrid?.bursts ?? [];
    w.__wfGrid = undefined;
    return b;
  });
  const issues: Issue[] = [];
  const gone = bursts.findIndex((b) => !b.shown);
  if (gone >= 0 && bursts.slice(gone).some((b) => b.shown))
    issues.push({ where, kind: "grid-jump", detail: "the deleted card came back before it left for good" });
  if (bursts.length > 1) issues.push({ where, kind: "grid-jump", detail: `${bursts.length} relayouts for one delete` });
  return issues;
}

/**
 * Waits until the page shows no loading state (a "Loading…" line, aria-busy, a skeleton, spinner or loading class)
 * for 300 ms, and returns how long that took from `since`. Gives up at `capMs`.
 */
export async function waitReady(page: Page, since: number, capMs = 20_000): Promise<number> {
  let quietFrom = 0;
  for (;;) {
    const busy = await page
      .evaluate(() => {
        const marker = document.querySelector('[aria-busy="true"], [class*="skeleton"], [class*="loading"], [class*="spinner"]');
        if (marker && (marker as HTMLElement).offsetParent !== null) return true;
        return /^\s*Loading\b[^\n]{0,40}$/m.test(document.body.innerText);
      })
      .catch(() => true);
    const now = Date.now();
    if (busy) quietFrom = 0;
    else if (!quietFrom) quietFrom = now;
    else if (now - quietFrom >= 300) return quietFrom - since;
    if (now - since >= capMs) return now - since;
    await page.waitForTimeout(50);
  }
}

/** The modified time of every file under `root`, by path; dot folders (app state, git) are skipped. */
export function fileTimes(root: string): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(p, statSync(p).mtimeMs);
    }
  };
  walk(root);
  return out;
}

/** An idle-write issue for each file written between two `fileTimes`: an item left alone must not rewrite its file. */
export function idleWrites(where: string, before: Map<string, number>, after: Map<string, number>): Issue[] {
  const changed = [...after].filter(([p, t]) => before.get(p) !== t).map(([p]) => p);
  return changed.length ? [{ where, kind: "idle-write", detail: `written while idle: ${changed.slice(0, 5).join(", ")}` }] : [];
}

const UUID_OR_ULID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|(?<![0-9A-Za-z])[0-9A-HJKMNP-TV-Z]{26}(?![0-9A-Za-z])/;
const PICTURE_LINE = /^\s*!\[[^\]]*\]\([^)]+\)\s*$/;

/**
 * Leftovers under `root` (dot folders skipped): a file or folder named by a uuid or ULID, which
 * names must never hold, and a note repeating one picture line, as a paste loop leaves it.
 */
export function workspaceLeftovers(root: string, where: string): Issue[] {
  const named: string[] = [];
  const repeated: string[] = [];
  // A shared paper's PDF is named by the paper's share key (its `weaveforge-id`), which is the one id a name may hold.
  const shareKeys = new Set<string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (UUID_OR_ULID.test(e.name)) named.push(p);
      if (e.isFile() && e.name.endsWith(".paper.md")) {
        const key = /^weaveforge-id:\s*"?([^"\s]+)"?\s*$/m.exec(readFileSync(p, "utf8"))?.[1];
        if (key) shareKeys.add(key);
      }
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".md")) {
        const seen = new Set<string>();
        for (const line of readFileSync(p, "utf8").split("\n")) {
          if (!PICTURE_LINE.test(line)) continue;
          if (seen.has(line.trim())) {
            repeated.push(p);
            break;
          }
          seen.add(line.trim());
        }
      }
    }
  };
  walk(root);
  const idNamed = named.filter((p) => !(/[\\/]papers[\\/]pdf[\\/]/.test(p) && shareKeys.has(basename(p, ".pdf"))));
  return [
    ...(idNamed.length ? [{ where, kind: "id-name", detail: `${idNamed.length} named by an id: ${idNamed.slice(0, 5).join(", ")}` }] : []),
    ...(repeated.length ? [{ where, kind: "repeated-picture", detail: `same picture line twice: ${repeated.slice(0, 5).join(", ")}` }] : []),
  ];
}

/** A slow-open issue when opening `where` took longer than `overMs`. */
export function slowOpen(where: string, ms: number, overMs: number): Issue[] {
  return ms > overMs ? [{ where, kind: "slow-open", detail: `ready after ${ms} ms (budget ${overMs} ms)` }] : [];
}

/** A layer issue when the page composites more layers than .agents/ui-layers.md allows on `path`. */
export async function overLayers(page: Page, where: string, path: string): Promise<Issue[]> {
  const cdp = await page.context().newCDPSession(page);
  // Only layers that paint cost tile memory; the handoff and .agents/ui-layers.md count these.
  let drawing: { layerId: string; backendNodeId?: number; width: number; height: number }[] = [];
  cdp.on("LayerTree.layerTreeDidChange", (e) => {
    if (e.layers) drawing = e.layers.filter((l) => l.drawsContent);
  });
  const max = maxLayers(path);
  let names: string[] = [];
  let counted = drawing;
  try {
    await cdp.send("DOM.getDocument", { depth: 0 });
    await cdp.send("LayerTree.enable");
    // Force one commit so the layer tree is sent, then give it time to arrive.
    await page.evaluate(() => {
      document.body.style.outline = "1px solid transparent";
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      document.body.style.outline = "";
    });
    // A list that scrolls brings its own layers (contents, sticky heads); they grow with the data, not the design.
    const owned = await Promise.all(drawing.map((l) => scrollOwned(cdp, l.backendNodeId)));
    counted = drawing.filter((_, i) => !owned[i]);
    // Over budget: name each layer's element and reason so the report says what to fix.
    if (counted.length > max) names = await Promise.all(counted.map((l) => layerName(cdp, l)));
    await cdp.send("LayerTree.disable");
  } finally {
    await cdp.detach();
  }
  console.log(`${where}: ${counted.length} layers (${drawing.length - counted.length} owned by scrollers)`);
  return counted.length > max
    ? [{ where, kind: "layers", detail: `${counted.length} composited layers (budget ${max}): ${names.join(", ")}` }]
    : [];
}

/** True when the node scrolls its own overflow, or is sticky (or inside sticky) within an element that does. */
async function scrollOwned(cdp: CDPSession, backendNodeId?: number): Promise<boolean> {
  if (!backendNodeId) return false;
  try {
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId });
    if (!object.objectId) return false;
    const { result } = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        if (!(this instanceof Element) || this === document.documentElement) return false;
        const scrolls = (el) => /auto|scroll/.test(getComputedStyle(el).overflow) &&
          (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth);
        if (scrolls(this)) return true;
        let sticky = false;
        for (let el = this; el && el !== document.body; el = el.parentElement) {
          if (getComputedStyle(el).position === "sticky") sticky = true;
          else if (sticky && scrolls(el)) return true;
        }
        return false;
      }`,
    });
    await cdp.send("Runtime.releaseObject", { objectId: object.objectId });
    return result.value === true;
  } catch {
    return false;
  }
}

async function layerName(cdp: CDPSession, l: { layerId: string; backendNodeId?: number; width: number; height: number }): Promise<string> {
  const { compositingReasonIds: why = [] } = await cdp.send("LayerTree.compositingReasons", { layerId: l.layerId }).catch(() => ({ compositingReasonIds: [] }));
  const size = `${l.width}x${l.height} [${why.join(",")}]`;
  if (!l.backendNodeId) return size;
  try {
    const { node } = await cdp.send("DOM.describeNode", { backendNodeId: l.backendNodeId });
    const a = node.attributes ?? [];
    const cls = a.includes("class") ? `.${a[a.indexOf("class") + 1].split(" ")[0]}` : "";
    return `${node.nodeName.toLowerCase()}${cls} ${size}`;
  } catch {
    return size;
  }
}

/** Scans the current page for overflow, stray scrollbars, error text and broken images. */
export async function scanPage(page: Page, where: string): Promise<Issue[]> {
  const found = await page.evaluate(() => {
    const out: { kind: string; detail: string }[] = [];
    const sel = (el: Element): string => {
      const parts: string[] = [];
      let cur: Element | null = el;
      for (let i = 0; i < 3 && cur; i++, cur = cur.parentElement) {
        let s = cur.tagName.toLowerCase();
        if (cur.id) s += `#${cur.id}`;
        else if (cur.classList.length) s += "." + [...cur.classList].slice(0, 2).join(".");
        parts.unshift(s);
      }
      return parts.join(" > ");
    };

    // The editor route is a full-window shell, so its page never scrolls; other screens scroll the page by design
    // (shell.css pads them by --nav-clear). Sideways overflow is wrong everywhere.
    const d = document.documentElement;
    const editor = !!document.querySelector(".layout.editor-route");
    if (editor && d.scrollHeight > innerHeight + 1) out.push({ kind: "page-overflow-y", detail: `${d.scrollHeight}/${innerHeight}` });
    if (d.scrollWidth > innerWidth + 1) out.push({ kind: "page-overflow-x", detail: `${d.scrollWidth}/${innerWidth}` });

    // A strip under 64px (tab bar, toolbar, breadcrumb) that can scroll on that axis shows a stray scrollbar; this caught the CRT tab strip.
    let scrollIssues = 0;
    for (const el of document.querySelectorAll("body *")) {
      if (scrollIssues >= 20) break;
      const h = el as HTMLElement;
      // A scroller with scrollbar-width: none shows no bar (the breadcrumbs scroll that way on purpose).
      if ((h.scrollHeight > h.clientHeight + 1 || h.scrollWidth > h.clientWidth + 1) && getComputedStyle(h).scrollbarWidth === "none") continue;
      if (h.scrollHeight > h.clientHeight + 1 && h.clientHeight > 0 && h.clientHeight < 64) {
        if (["auto", "scroll"].includes(getComputedStyle(h).overflowY)) {
          out.push({ kind: "thin-scroll-y", detail: `${sel(h)} ${h.scrollHeight}/${h.clientHeight}` });
          scrollIssues++;
        }
      }
      if (h.scrollWidth > h.clientWidth + 1 && h.clientWidth > 0 && h.clientWidth < 64) {
        if (["auto", "scroll"].includes(getComputedStyle(h).overflowX)) {
          out.push({ kind: "thin-scroll-x", detail: `${sel(h)} ${h.scrollWidth}/${h.clientWidth}` });
          scrollIssues++;
        }
      }
    }

    // CRT with scanlines on shows glass somewhere: the `.crt-glass` canvas overlay,
    // or the strips around the ink canvases.
    // This caught two open notes (one in a hidden tab) leaving the window with no scanlines at all.
    const plainScreen = matchMedia("(prefers-contrast: more), (prefers-reduced-motion: reduce)").matches;
    if (d.dataset.theme === "crt" && d.dataset.scanlines !== "off" && !plainScreen) {
      const glass = document.querySelector(".crt-glass");
      const overlay = !!glass && getComputedStyle(glass).display !== "none";
      const strips = [...document.querySelectorAll(".crt-glass-strip")].some((s) => getComputedStyle(s).display !== "none");
      if (!overlay && !strips) out.push({ kind: "crt-no-scanlines", detail: `${document.querySelectorAll(".ink-canvas").length} ink canvases` });
    }

    // Each toolbar/header/filter row shows a control once, and no two of its controls sit on top of each other.
    // This caught two open Overleaf editors putting both their top bars into the one workspace toolbar row.
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" ? r : null;
    };
    const overlaps = (a: DOMRect, b: DOMRect) => {
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return w > 4 && h > 4 && w * h > 0.1 * Math.min(a.width * a.height, b.width * b.height);
    };
    let overlapIssues = 0;
    const hardShadow = (el: Element): { r: number; b: number } => {
      const sh = getComputedStyle(el).boxShadow;
      if (!sh || sh === "none") return { r: 0, b: 0 };
      let r = 0;
      let b = 0;
      for (const part of sh.split(/,(?![^(]*\))/)) {
        if (/\binset\b/.test(part)) continue;
        const [x = 0, y = 0, blur = 0, spread = 0] = (part.match(/-?[\d.]+px/g) ?? []).map(parseFloat);
        if (blur <= 1 && (x >= 2 || y >= 2)) {
          r = Math.max(r, x + spread);
          b = Math.max(b, y + spread);
        }
      }
      return { r, b };
    };
    for (const bar of document.querySelectorAll('[role="toolbar"], [role="group"], .head-row, .screen-actions, .filter-row, .ink-bar')) {
      // A tree's group is its child rows, and every row carries its own Rename. A PDF page's group is its text,
      // which can cite one source twice.
      if (!visible(bar) || bar.closest('[role="tree"], .pdf-reader-page-row')) continue;
      const isToolbarOrGroup = bar.matches('[role="toolbar"], [role="group"]');
      const controls = [...bar.querySelectorAll("button, a[href], select, input:not([type=hidden]), [role='button'], [role='tab']")]
        .map((el) => ({ el, r: visible(el), name: (el.getAttribute("aria-label") ?? (el as HTMLElement).innerText).trim() }))
        .filter((c): c is { el: Element; r: DOMRect; name: string } => c.r !== null);
      if (isToolbarOrGroup) {
        const seen = new Set<string>();
        for (const { el, name } of controls) {
          // Online-user avatars show an initial per connection, so two people (or two panes) can share one.
          if (!name || name.length > 40 || el.closest(".online-users-row")) continue;
          if (seen.has(name)) {
            out.push({ kind: "toolbar-duplicate", detail: `${sel(bar)} "${name}"` });
            break;
          }
          seen.add(name);
        }
      }
      outer: for (let i = 0; i < controls.length; i++) {
        if (overlapIssues >= 10) break;
        for (let j = i + 1; j < controls.length; j++) {
          const ci = controls[i]!;
          const cj = controls[j]!;
          if (ci.el.contains(cj.el) || cj.el.contains(ci.el)) continue;
          if (overlaps(ci.r, cj.r)) {
            out.push({ kind: "toolbar-overlap", detail: `${sel(bar)} "${ci.name}" / "${cj.name}"` });
            overlapIssues++;
            break outer;
          }
          // Raised hard-shadow buttons sharing a toolbar row must leave room for their cast shadow + hover lift.
          if (
            ci.el.parentElement === cj.el.parentElement &&
            !ci.el.closest(".wf-seg") &&
            ci.el.matches(".wf-btn:not(.wf-ghost, .wf-icon)") &&
            cj.el.matches(".wf-btn:not(.wf-ghost, .wf-icon)")
          ) {
            const si = hardShadow(ci.el);
            const sj = hardShadow(cj.el);
            if (si.r >= 2 || sj.r >= 2 || si.b >= 2 || sj.b >= 2) {
              const ox = Math.min(ci.r.right + si.r, cj.r.right + sj.r) - Math.max(ci.r.left, cj.r.left);
              const oy = Math.min(ci.r.bottom + si.b, cj.r.bottom + sj.b) - Math.max(ci.r.top, cj.r.top);
              if (ox >= -1 && oy >= -1) {
                out.push({ kind: "shadow-overlap", detail: `${sel(bar)} "${ci.name}" / "${cj.name}"` });
                overlapIssues++;
                break outer;
              }
            }
          }
        }
      }
    }

    // Fixed/sticky chrome collisions: FABs, banners, toasts, and floating bars must not collide with
    // `.nav`, `.title-bar`, or `.graph-side-panel`.
    const chromeEls = [
      ...document.querySelectorAll(
        ".nav, .title-bar, .graph-side-panel, .graph-focus-bar, .pdf-reader-pill, .pdf-reader-note-sheet, .session-expired-banner, .release-notice-banner, .toast-region, .toast, .phone-fab, .fab, .wf-fab, [data-fab]",
      ),
    ]
      .map((el) => {
        const r = visible(el);
        const pos = r ? getComputedStyle(el).position : "";
        return r && (pos === "fixed" || pos === "sticky") ? { el, r } : null;
      })
      .filter((x): x is { el: Element; r: DOMRect } => x !== null);
    let fixedOverlapIssues = 0;
    for (let i = 0; i < chromeEls.length && fixedOverlapIssues < 10; i++) {
      for (let j = i + 1; j < chromeEls.length && fixedOverlapIssues < 10; j++) {
        const a = chromeEls[i]!;
        const b = chromeEls[j]!;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (overlaps(a.r, b.r)) {
          out.push({ kind: "fixed-overlap", detail: `${sel(a.el)} / ${sel(b.el)}` });
          fixedOverlapIssues++;
        }
      }
    }

    // Controls inside fixed-height chrome strips (title bar, workspace pane tab bar) must fit inside the strip.
    // This catches themed buttons/selects whose min-height or shadow spills out of the bar.
    let stripOverflowIssues = 0;
    for (const strip of document.querySelectorAll(".title-bar, .pane-tabs")) {
      if (stripOverflowIssues >= 10) break;
      const sr = visible(strip);
      if (!sr) continue;
      for (const ctrl of strip.querySelectorAll("button, a[href], select, input:not([type=hidden]), [role='button'], [role='tab']")) {
        if (stripOverflowIssues >= 10) break;
        if (ctrl.closest('[role="menu"], [role="listbox"], .popover-panel, .menu-flyout')) continue;
        const r = visible(ctrl);
        if (!r) continue;
        if (r.top < sr.top - 2 || r.bottom > sr.bottom + 2 || r.left < sr.left - 2 || r.right > sr.right + 2) {
          const name = (ctrl.getAttribute("aria-label") ?? (ctrl as HTMLElement).innerText ?? "").trim().slice(0, 30);
          out.push({
            kind: "strip-overflow",
            detail: `${sel(ctrl)} "${name}" [${Math.round(r.top)}..${Math.round(r.bottom)}] outside ${sel(strip)} [${Math.round(sr.top)}..${Math.round(sr.bottom)}]`,
          });
          stripOverflowIssues++;
        }
      }
    }

    // Sibling controls inside the workspace explorer and Jump-To palette must not collide with each other
    // (catches filter inputs, section headers, row actions, or recent-search chips overlapping in brutal/CRT/phone).
    const clippedRect = (el: Element, stopAt: Element): DOMRect | null => {
      const r = visible(el);
      if (!r) return null;
      let { left, top, right, bottom } = r;
      for (let anc = el.parentElement; anc && anc !== stopAt.parentElement; anc = anc.parentElement) {
        const s = getComputedStyle(anc);
        if (/auto|scroll|hidden|clip/.test(s.overflowX)) {
          const ar = anc.getBoundingClientRect();
          left = Math.max(left, ar.left);
          right = Math.min(right, ar.right);
        }
        if (/auto|scroll|hidden|clip/.test(s.overflowY)) {
          const ar = anc.getBoundingClientRect();
          top = Math.max(top, ar.top);
          bottom = Math.min(bottom, ar.bottom);
        }
      }
      const w = right - left;
      const h = bottom - top;
      return w > 2 && h > 2 ? new DOMRect(left, top, w, h) : null;
    };
    let controlOverlapIssues = 0;
    for (const box of document.querySelectorAll(".title-bar, .workspace-explorer, .jump-to")) {
      if (controlOverlapIssues >= 10) break;
      if (!visible(box)) continue;
      const ctrls = [...box.querySelectorAll("button, a[href], select, input:not([type=hidden]), [role='button'], [role='tab']")]
        .filter((el) => !el.closest('[role="menu"], [role="listbox"], .popover-panel, .menu-flyout'))
        .map((el) => ({
          el,
          r: clippedRect(el, box),
          name: (el.getAttribute("aria-label") ?? (el as HTMLElement).innerText ?? (el as HTMLInputElement).placeholder ?? "").trim().slice(0, 30),
        }))
        .filter((c): c is { el: Element; r: DOMRect; name: string } => c.r !== null);
      for (let i = 0; i < ctrls.length && controlOverlapIssues < 10; i++) {
        for (let j = i + 1; j < ctrls.length && controlOverlapIssues < 10; j++) {
          const ci = ctrls[i]!;
          const cj = ctrls[j]!;
          if (ci.el.contains(cj.el) || cj.el.contains(ci.el)) continue;
          if (overlaps(ci.r, cj.r)) {
            out.push({ kind: "control-overlap", detail: `${sel(box)} "${ci.name}" / "${cj.name}"` });
            controlOverlapIssues++;
          }
        }
      }
    }

    const titlebarH = parseFloat(getComputedStyle(d).getPropertyValue("--titlebar-h")) || 0;
    const mobileNav = document.querySelector(".layout--mobile > nav.nav");
    const mobileNavRect = mobileNav ? visible(mobileNav) : null;
    const bottomBound = mobileNavRect && mobileNavRect.top > innerHeight / 2 ? mobileNavRect.top : innerHeight;

    // 1. Sticky/fixed occlusion via elementFromPoint on visible controls/headings inside the
    // unobstructed scroll viewport (`[titlebarH, bottomBound)`).
    const hasBackdrop = [...document.querySelectorAll(".modal-backdrop, .session-expired-overlay, .image-viewer")].some((el) => visible(el));
    if (!hasBackdrop) {
      let occlusionIssues = 0;
      const TRANSIENT_OVERLAY =
        '[role="menu"], [role="listbox"], [role="dialog"], .popover-panel, .card-menu-flyout, .menu-flyout, .ink-menu-list, .pdf-reader-ref-popover';
      const fixedOrStickyAncestor = (el: Element | null): Element | null => {
        for (let cur = el; cur && cur !== document.body; cur = cur.parentElement) {
          const pos = getComputedStyle(cur).position;
          if (pos === "fixed" || pos === "sticky") return cur;
        }
        return null;
      };
      for (const el of document.querySelectorAll('h1, h2, h3, button, a[href], [role="tab"]')) {
        if (occlusionIssues >= 10) break;
        if (el.closest(".title-bar, .nav, .cm-editor, .pdf-reader-page, .pdf-reader-textlayer, .textLayer, [aria-hidden=true], [inert]")) continue;
        const r = visible(el);
        if (!r || r.width < 8 || r.height < 8) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < 0 || cx >= innerWidth || cy < titlebarH || cy >= bottomBound) continue;
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
        // Open popovers/menus/dialogs intentionally layer over background page content.
        if (hit.closest(TRANSIENT_OVERLAY)) continue;
        const blocker = fixedOrStickyAncestor(hit);
        if (!blocker || blocker.contains(el) || el.contains(blocker)) continue;
        // Ink live-layer / canvas dock intentionally covers the ink note's text underlay.
        if (el.closest(".ink-sheet-text-underlay") && blocker.closest(".ink-live-layer, .ink-canvas-dock")) continue;
        // On phone (<900px) the primary `+` button intentionally floats as a corner FAB over scrollable lists
        // (its clearance against `.nav`/banners/toasts is enforced separately by `fixed-overlap`).
        if (innerWidth < 900 && blocker.matches(".screen-actions .wf-btn.wf-primary")) continue;
        out.push({ kind: "sticky-occlusion", detail: `${sel(el)} covered by ${sel(blocker)}` });
        occlusionIssues++;
      }
    }

    // 2. Open modal/popover bounds inside [0..innerWidth, titlebarH..innerHeight].
    let boundsIssues = 0;
    for (const el of document.querySelectorAll('.modal, .popover-panel, .ink-menu-list, .pdf-reader-ref-popover, [role="dialog"]')) {
      if (boundsIssues >= 10) break;
      if (el.classList.contains("modal-backdrop")) continue;
      const r = visible(el);
      if (!r) continue;
      if (r.left < -1 || r.right > innerWidth + 1 || r.top < titlebarH - 1 || r.bottom > innerHeight + 1) {
        out.push({
          kind: "overlay-bounds",
          detail: `${sel(el)} [${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)}] vs [0,${Math.round(titlebarH)}..${innerWidth},${innerHeight}]`,
        });
        boundsIssues++;
      }
    }

    // 3. Text and badge clipping inside overflow: hidden/clip boxes without ellipsis/scroll.
    let clipIssues = 0;
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (clipIssues >= 10) break;
      if (el.closest(".cm-editor, .pdf-reader-page, .pdf-reader-textlayer, .textLayer, svg, canvas, [aria-hidden=true]")) continue;
      if (!visible(el)) continue;
      if (el.clientWidth <= 1 && el.clientHeight <= 1) continue;
      const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!ownText) continue;
      const s = getComputedStyle(el);
      if (!/hidden|clip/.test(s.overflowX) || el.scrollWidth <= el.clientWidth + 2) continue;
      if (s.textOverflow === "ellipsis" || s.webkitLineClamp !== "none") continue;
      out.push({ kind: "clipped-text", detail: `${sel(el)} "${el.textContent!.trim().slice(0, 30)}" ${el.scrollWidth}/${el.clientWidth}` });
      clipIssues++;
    }
    let badgeClipIssues = 0;
    for (const badge of document.querySelectorAll(".popover-badge, .graph-settings-count")) {
      if (badgeClipIssues >= 10) break;
      const br = visible(badge);
      if (!br) continue;
      for (let anc = badge.parentElement; anc && anc !== document.body; anc = anc.parentElement) {
        const as = getComputedStyle(anc);
        if (!/hidden|clip/.test(as.overflowX) && !/hidden|clip/.test(as.overflowY)) continue;
        const ar = anc.getBoundingClientRect();
        const clippedX = /hidden|clip/.test(as.overflowX) && (br.left < ar.left - 1 || br.right > ar.right + 1);
        const clippedY = /hidden|clip/.test(as.overflowY) && (br.top < ar.top - 1 || br.bottom > ar.bottom + 1);
        if (clippedX || clippedY) {
          out.push({ kind: "clipped-badge", detail: `${sel(badge)} clipped by ${sel(anc)}` });
          badgeClipIssues++;
          break;
        }
      }
    }

    // No icon spills out of its button, at any button size: batch reads per control size and collect up to
    // 10 hits per size instead of breaking on the first, then restore the original size once at the end.
    const sizeWas = d.dataset.controlSize;
    const sizes = [...new Set([sizeWas, "compact", "comfortable"])];
    const buttonIcons = [...document.querySelectorAll("button, [role='button']")].map((button) => ({
      button,
      icons: [...button.querySelectorAll("svg, img")],
    }));
    for (const size of sizes) {
      if (size === undefined) delete d.dataset.controlSize;
      else d.dataset.controlSize = size;
      let sizeHits = 0;
      for (const { button, icons } of buttonIcons) {
        if (sizeHits >= 10) break;
        if (!icons.length) continue;
        const b = visible(button);
        if (!b) continue;
        const over = icons.some((icon) => {
          const r = visible(icon);
          return r && Math.max(b.left - r.left, r.right - b.right, b.top - r.top, r.bottom - b.bottom) > 1;
        });
        if (over) {
          out.push({ kind: "icon-overflow", detail: `${size ?? "default"} ${sel(button)} "${(button.getAttribute("aria-label") ?? "").slice(0, 30)}"` });
          sizeHits++;
        }
      }
    }
    if (sizeWas === undefined) delete d.dataset.controlSize;
    else d.dataset.controlSize = sizeWas;

    const m = document.body.innerText.match(/^.*(Could not load|Something went wrong|Application error|Unhandled Runtime Error|Failed to load).*$/m);
    if (m) out.push({ kind: "error-text", detail: m[0].slice(0, 160) });

    for (const img of document.querySelectorAll("img")) {
      if (img.src && img.complete && img.naturalWidth === 0) {
        out.push({ kind: "broken-image", detail: img.src.slice(0, 120) });
      }
    }

    // Text reads against the first solid fill behind it at 3:1 or better. This caught dark ink on the
    // amoled papers count chip and light ink on the light themes' status pills.
    // A color-mix() fill computes to color(srgb 0-1 …); any other space is unknown (undefined).
    const rgba = (s: string): number[] | undefined => {
      const m = s.match(/^(rgba?|color)\((srgb )?([^)]+)\)$/);
      if (!m || (m[1] === "color" && !m[2])) return undefined;
      const p = m[3]!.split(/[ ,/]+/).filter(Boolean).map(Number);
      const k = m[1] === "color" ? 255 : 1;
      return [p[0]! * k, p[1]! * k, p[2]! * k, p[3] ?? 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    let faint = 0;
    for (const el of document.querySelectorAll("body *")) {
      if (faint >= 10) break;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
      if (!visible(el) || el.closest("[disabled],[aria-disabled=true],[aria-hidden=true],svg,canvas,.cm-editor,.pdf-reader-page,.pdf-reader-textlayer,.textLayer")) continue;
      // Mid-transition colours (a theme switch fading a card) are not the settled ones; skip rather than guess.
      const moving = (e: Element) => e.getAnimations().some((a) => a.playState === "running");
      if (moving(el)) continue;
      const fg = rgba(getComputedStyle(el).color);
      if (!fg || fg[3]! < 0.5) continue;
      let bg: number[] | null = null;
      // A gradient, image or faded layer makes the fill unknowable from styles; skip rather than guess.
      for (let p: Element | null = el; p; p = p.parentElement) {
        if (moving(p)) break;
        const ps = getComputedStyle(p);
        if (ps.backgroundImage !== "none" || +ps.opacity < 1) break;
        const c = rgba(ps.backgroundColor);
        if (!c) break;
        if (c[3]! >= 0.9) { bg = c; break; }
      }
      if (!bg) continue;
      const a = lum(fg), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 3) {
        out.push({ kind: "low-contrast", detail: `${sel(el)} "${el.textContent!.trim().slice(0, 24)}" ${ratio.toFixed(2)}:1` });
        faint++;
      }
    }
    return out;
  });
  return found.map((f) => ({ where, kind: f.kind, detail: f.detail }));
}

/**
 * The motion types (states.css): a raise (a solid button, a clickable card or tile) lifts on hover
 * and sinks with no shadow on press; a flat control (a tool, tab, nav link, menu item) never moves.
 * Probes the first visible control of each kind with the real :hover and :active, transitions off.
 */
const MOTION: { kind: "raise" | "flat"; sel: string }[] = [
  { kind: "raise", sel: ".wf-btn:not(.wf-ghost, .wf-icon, :disabled, [aria-disabled=\"true\"])" },
  { kind: "raise", sel: ":is(.entity-card, .paper-card)[role=\"presentation\"]" },
  { kind: "raise", sel: ".hg-tile" },
  { kind: "flat", sel: ":is(.wf-tool, .wf-tab, .wf-nav, .wf-item):not(:disabled)" },
];

export async function motionTypes(page: Page, where: string): Promise<Issue[]> {
  const cdp = await page.context().newCDPSession(page);
  const out: Issue[] = [];
  const look = (i: number) =>
    page.evaluate((n) => {
      const el = document.querySelector(`[data-motion-probe="${n}"]`)!;
      const c = getComputedStyle(el);
      return { tr: c.translate, sh: c.boxShadow };
    }, i);
  try {
    const tagged = await page.evaluate((list) => {
      const off = document.createElement("style");
      off.id = "motion-probe-off";
      off.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
      document.head.append(off);
      return list.map((m, i) => {
        const el = [...document.querySelectorAll(m.sel)].find((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
        });
        el?.setAttribute("data-motion-probe", String(i));
        return el ? `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join(".")}` : null;
      });
    }, MOTION);
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    await cdp.send("CSS.enable");
    for (const [i, m] of MOTION.entries()) {
      if (!tagged[i]) continue;
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-motion-probe="${i}"]` });
      if (!nodeId) continue;
      const rest = await look(i);
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
      const hover = await look(i);
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover", "active"] });
      const press = await look(i);
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
      const bad = (detail: string) => out.push({ where, kind: `motion-${m.kind}`, detail: `${tagged[i]} ${detail}` });
      if (m.kind === "flat") {
        if (hover.tr !== rest.tr || press.tr !== rest.tr) bad(`moves (rest ${rest.tr}, hover ${hover.tr}, press ${press.tr})`);
        continue;
      }
      const still = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--wf-lift").trim() === "0px");
      if (!still && hover.tr === rest.tr) bad(`does not lift on hover (${rest.tr})`);
      if (press.tr === hover.tr) bad(`does not sink on press (${press.tr})`);
      // An inset rim (top highlight) is part of the surface, not a cast shadow; so is the controls standard's
      // zero-offset contact halo (blur up to 1px). Only an offset, a wider blur or a spread casts.
      const casts = (s: string) => { const [x = 0, y = 0, blur = 0, spread = 0] = (s.match(/-?[\d.]+px/g) ?? []).map(parseFloat); return x !== 0 || y !== 0 || blur > 1 || spread > 0; };
      const cast = press.sh === "none" ? [] : press.sh.split(/,(?![^(]*\))/).filter((s) => !/\binset\b/.test(s)).filter(casts);
      if (cast.length) bad(`keeps a shadow on press (${cast.join(",").trim().slice(0, 40)})`);
    }
  } finally {
    await page.evaluate(() => {
      document.getElementById("motion-probe-off")?.remove();
      for (const el of document.querySelectorAll("[data-motion-probe]")) el.removeAttribute("data-motion-probe");
    });
    await cdp.detach();
  }
  return out;
}

/** Finite entrance animations still running inside a kept screen just shown again. */
export async function revisitReplay(page: Page, where: string): Promise<Issue[]> {
  // A kept screen shown again must appear as it was left, not animate in again.
  const names = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => "animationName" in a && a.playState === "running" && a.effect?.getTiming().iterations !== Infinity)
      .filter((a) => {
        const target = (a.effect as KeyframeEffect | null)?.target;
        return target instanceof Element && target.closest(".keep-alive-host[data-shown]") !== null;
      })
      .slice(0, 3)
      .map((a) => {
        const el = (a.effect as KeyframeEffect).target as Element;
        return `${(a as CSSAnimation).animationName} on ${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""}`;
      }),
  );
  return names.map((s) => ({ where, kind: "revisit-replay", detail: `revisit replays entrance animation (${s})` }));
}

/** One line per issue, `[kind] where: detail`. */
export function formatIssues(list: Issue[]): string {
  return list.map((i) => `[${i.kind}] ${i.where}: ${i.detail}`).join("\n");
}
