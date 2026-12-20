/**
 * Phone mode: the running Dev app emulated as a 390x844 touch phone (CDP mobile + touch, not only a narrow window).
 * Every route renders clean in the phone layout, the bottom bar's tabs open on a finger tap, a note takes typing,
 * one finger draws on a freeform page while two fingers pan it, and a paper paints in the reader.
 */
import type { CDPSession, Page } from "@playwright/test";
import { currentProject, expect, openInProject, openProject, openRoute as navigate, test } from "./dev-app";
import { formatIssues, scanPage, waitReady, watchErrors, type Issue } from "./sweep-checks";

const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const ROUTES = ["/dashboard", "/notes", "/papers", "/reader", "/lists", "/log", "/plan", "/experiments", "/report", "/graph", "/wiki", "/git", "/settings", "/shared"];
// The project the fixtures below live in; the PDFium spec opens the same paper.
const PROJECT = "ai-stuff";
const PAPER = `${PROJECT}/papers/barlow-twins-self-supervised-learning-via-redundancy-reduction--5efc3f.paper.md`;
const STAMP = Date.now();
// A tab tap must show its screen this fast (the sweep's TAB_MS); a first open may load its code.
const TAB_MS = 300;
/** The ink page's stored wrist guard (`INK_PEN_ONLY_STORAGE_KEY`): "1" lets only a pen write. */
const PEN_ONLY_KEY = "weaveforge.ink.penOnly";

let cdp: CDPSession;

/** Turns on phone emulation; openInProject runs first, at desktop size, since its helpers use the sidebar. */
async function phone(app: Page) {
  cdp = await app.context().newCDPSession(app);
  await cdp.send("Emulation.setDeviceMetricsOverride", PHONE);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await dropDesktopMark(app);
  await expect.poll(() => app.evaluate(() => matchMedia("(pointer: coarse)").matches && innerWidth === 390)).toBe(true);
}

/** A phone is not the desktop app: drop its mark so the touch floor applies. */
function dropDesktopMark(app: Page) {
  return app.evaluate(() => document.documentElement.removeAttribute("data-desktop"));
}

/** Every load reruns the boot script, which marks the desktop app again. */
async function openRoute(app: Page, route: string) {
  await navigate(app, route);
  await dropDesktopMark(app);
}

type Point = { x: number; y: number; id?: number };

function touch(type: "touchStart" | "touchMove" | "touchEnd", points: Point[]) {
  return cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i, radiusX: 4, radiusY: 4, force: 0.5 })),
  });
}

async function tap(x: number, y: number) {
  await touch("touchStart", [{ x, y }]);
  await touch("touchEnd", []);
}

/** Fingers moved together from `from` to `to` (one point per finger), in small steps like a hand, `stepMs` apart. */
async function swipe(from: Point[], to: Point[], steps = 15, stepMs = 0) {
  await touch("touchStart", from);
  for (let s = 1; s <= steps; s++) {
    if (stepMs) await new Promise((r) => setTimeout(r, stepMs));
    await touch("touchMove", from.map((f, i) => ({ id: i, x: f.x + ((to[i]!.x - f.x) * s) / steps, y: f.y + ((to[i]!.y - f.y) * s) / steps })));
  }
  await touch("touchEnd", []);
}

const write = (app: Page, path: string, text: string) =>
  app.evaluate(([p, t]) => (window as any).weaveforge.writeVaultFile(p, t) as Promise<void>, [path, text] as const);
const read = (app: Page, path: string) =>
  app.evaluate((p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>, path);
const trash = (app: Page, path: string) =>
  app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path).catch(() => undefined);

/** `.inkb` stroke files under the page's `<page>.ink/` folder. */
function inkFiles(app: Page, path: string): Promise<number> {
  return app.evaluate(async (dir) => {
    const wf = (window as any).weaveforge;
    let count = 0;
    const walk = async (d: string, depth: number) => {
      if (depth > 3) return;
      let entries: { path: string; kind: string }[] = [];
      try {
        entries = (await wf.listVaultFiles(d)) ?? [];
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.kind === "dir") await walk(e.path, depth + 1);
        else if (e.path.endsWith(".inkb")) count++;
      }
    };
    await walk(dir, 0);
    return count;
  }, `${path}.ink`);
}

test.describe.serial("phone mode", () => {
  const made: string[] = [];

  test.beforeEach(async ({ app }) => {
    await openInProject(app, "/dashboard");
    // The fixtures live in PROJECT; Dev may have another project open.
    if ((await currentProject(app)) !== PROJECT) await openProject(app, PROJECT);
    await phone(app);
  });

  test.afterEach(async ({ app }) => {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => undefined);
    await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    await app.evaluate(() => document.documentElement.setAttribute("data-desktop", "")).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
    for (const path of made.splice(0)) await trash(app, path);
  });

  test("every route renders clean in the phone layout, with the bar at the bottom", async ({ app }) => {
    test.setTimeout(10 * 60_000);
    const errors = watchErrors(app);
    const found: Issue[] = [];
    for (const route of ROUTES) {
      const t0 = Date.now();
      await openRoute(app, route);
      await waitReady(app, t0);
      await app.waitForTimeout(1_000);
      const where = `phone ${route}`;
      found.push(...errors.take(where), ...(await scanPage(app, where)));
      // The phone shows the bottom bar (a floating pill a few px above the edge), never the sidebar's account block.
      await expect(app.locator(".nav-bottom")).toHaveCount(0);
      const nav = await app.getByRole("navigation", { name: "Primary" }).boundingBox();
      if (!nav || nav.y + nav.height < PHONE.height - 24) found.push({ where, kind: "phone-nav", detail: `bar at ${JSON.stringify(nav)}` });
    }
    expect(found, formatIssues(found)).toEqual([]);
  });

  test("a finger tap on each bottom-bar tab opens its screen fast", async ({ app }) => {
    test.setTimeout(5 * 60_000);
    await openRoute(app, "/dashboard");
    const links = app.getByRole("navigation", { name: "Primary" }).locator("a[href]");
    await expect(links.first()).toBeVisible({ timeout: 30_000 });
    const tabs = await links.evaluateAll((els) => els.map((e) => ({ label: e.getAttribute("aria-label") ?? "", href: new URL((e as HTMLAnchorElement).href).pathname })));
    expect(tabs.length).toBeGreaterThan(2);
    const slow: string[] = [];
    // Twice round: the first visit may load the screen's code, the second must be instant.
    for (const round of [1, 2]) {
      for (const tab of tabs) {
        const box = (await app.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: tab.label, exact: true }).boundingBox())!;
        const t0 = Date.now();
        await tap(box.x + box.width / 2, box.y + box.height / 2);
        await expect.poll(() => new URL(app.url()).pathname.replace(/\/$/, ""), { timeout: 10_000 }).toBe(tab.href.replace(/\/$/, ""));
        const ms = await waitReady(app, t0);
        console.log(`round ${round} ${tab.label}: ${ms} ms`);
        if (round === 2 && ms > TAB_MS) slow.push(`${tab.label} ${ms} ms`);
      }
    }
    expect(slow, "tabs slow on the second visit").toEqual([]);
  });

  test("a note opened on the phone takes typing and saves it", async ({ app }) => {
    const path = `${PROJECT}/notes/e2e-phone-${STAMP}.note.md`;
    made.push(path);
    await write(app, path, `---\ntitle: e2e-phone-${STAMP}\n---\n\nfirst line\n`);
    // A note's `?page=` is its id, not its path, so it opens the way a user opens it: a tap in the list.
    await openRoute(app, "/notes");
    const row = app.locator("main").getByText(`e2e-phone-${STAMP}`, { exact: true }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.scrollIntoViewIfNeeded();
    const rowBox = (await row.boundingBox())!;
    await tap(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
    const editor = app.locator(".cm-content:visible").first();
    await expect(editor).toContainText("first line", { timeout: 30_000 });
    const line = (await editor.getByText("first line").boundingBox())!;
    // The match is the whole .cm-line block, so its right edge is the editor's: tap just inside it, past the text.
    await tap(line.x + line.width - 4, line.y + line.height / 2);
    await expect.poll(() => app.evaluate(() => document.activeElement?.closest(".cm-content") !== null)).toBe(true);
    await app.keyboard.press("End");
    await app.keyboard.type(" typed on a phone", { delay: 20 });
    await expect.poll(() => read(app, path), { timeout: 15_000 }).toContain("first line typed on a phone");
  });

  test("one finger draws on a freeform page, two fingers pan it without ink", async ({ app }) => {
    const path = `${PROJECT}/notes/e2e-phone-${STAMP}.canvas`;
    made.push(`${path}.ink`, path);
    await write(app, path, JSON.stringify({ nodes: [], edges: [] }));
    // A pen seen by an earlier spec stores "pen only" on this device, and then a finger pans: let the finger draw.
    const penOnly = await app.evaluate((key) => {
      const was = localStorage.getItem(key);
      localStorage.setItem(key, "0");
      return was;
    }, PEN_ONLY_KEY);
    await openRoute(app, `/notes?page=${encodeURIComponent(path)}`);
    const bar = app.getByRole("toolbar", { name: "Ink tools", exact: true }).first();
    await expect(bar).toBeVisible({ timeout: 30_000 });
    // Tools are at least 44px on a touch screen, so a second row would make the bar twice a tool's height.
    const tool = (await bar.getByRole("button").first().boundingBox())!.height;
    expect((await bar.boundingBox())!.height, "bar on one row").toBeLessThan(tool * 2);
    const box = (await app.locator(".canvas-editor").first().boundingBox())!;
    const p = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    // Strokes are pixels on the ink canvas and files under `<page>.ink/`, so both are read that way.
    const band = { x: Math.round(p(0.1, 0).x), y: Math.round(p(0, 0.2).y), width: Math.round(box.width * 0.8), height: Math.round(box.height * 0.3) };
    const shot = () => app.screenshot({ clip: band, animations: "disabled" });
    const strokes = () => inkFiles(app, path);
    const blank = await shot();

    await bar.getByRole("radiogroup", { name: "Drawing tools" }).getByRole("button", { name: "Pen (P)", exact: true }).click();
    // A touch draws once it has moved for 120 ms (shorter is a palm or a flick), so the finger moves at a hand's pace.
    await swipe([p(0.2, 0.3)], [p(0.7, 0.4)], 15, 16);
    await expect.poll(strokes, { timeout: 10_000 }).toBeGreaterThan(0);
    const inked = await shot();
    expect(inked.equals(blank), "stroke shows").toBe(false);
    const files = await strokes();

    // The surface runs under the bottom bar on a phone, so the fingers stay in its top part.
    await swipe([p(0.3, 0.1), p(0.6, 0.1)], [p(0.3, 0.25), p(0.6, 0.25)]);
    await expect.poll(async () => (await shot()).equals(inked), { message: "the pan moves the stroke" }).toBe(false);
    await app.waitForTimeout(800);
    expect(await strokes(), "two fingers draw nothing").toBe(files);
    expect(JSON.parse((await read(app, path)) ?? "{}").nodes, "no cards").toEqual([]);
    await app.evaluate(([key, was]) => (was === null ? localStorage.removeItem(key) : localStorage.setItem(key, was)), [PEN_ONLY_KEY, penOnly] as const);
  });

  test("a paper paints in the reader on the phone", async ({ app }) => {
    // page=1: else the reader reopens where another spec left this paper, and page 1 never paints.
    await openRoute(app, "/reader?paper=" + encodeURIComponent(PAPER) + "&page=1");
    const bitmap = app.locator(".pdf-reader-page-row").first().locator("img.pdf-reader-bitmap[src]").first();
    await expect(bitmap).toBeVisible({ timeout: 60_000 });
    const fits = await bitmap.evaluate((c) => c.getBoundingClientRect().right <= innerWidth + 1);
    expect(fits, "page fits the phone's width").toBe(true);
    await expect
      .poll(() => bitmap.evaluate((img: HTMLImageElement) => {
        // The page is an <img>: copy it into a scratch canvas to read its pixels.
        if (!img.complete || !img.naturalWidth) return 0;
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        let ink = 0;
        for (let o = 0; o < data.length; o += 16) if ((data[o]! + data[o + 1]! + data[o + 2]!) / 3 < 200) ink++;
        return ink / (data.length / 16);
      }), { timeout: 30_000 })
      .toBeGreaterThan(0.005);
  });

  test("every settings tab, the Jump to palette and an open note's toolbars fit the phone screen", async ({ app }) => {
    test.setTimeout(10 * 60_000);
    const errors = watchErrors(app);
    const found: Issue[] = [];
    // Each rail group, then each tab inside it; the same ids the settings explorer walks.
    await openRoute(app, "/settings");
    // evaluateAll does not wait, so wait for the rail first.
    // Mock B phone hides the Account row (its card sits above the list), so walk the visible rows.
    await expect(app.locator(".settings-rail-group .settings-rail-label:visible").first()).toBeVisible({ timeout: 30_000 });
    const groups = await app.locator(".settings-rail-group .settings-rail-label:visible").evaluateAll((els) => [...new Set(els.map((e) => e.firstChild?.textContent?.trim() ?? "").filter(Boolean))]);
    expect(groups.length, "settings rail groups").toBeGreaterThan(2);
    for (const group of groups) {
      await openRoute(app, "/settings");
      await app.locator(".settings-rail-group > button").filter({ has: app.locator(".settings-rail-label", { hasText: group }) }).first().click();
      const tabs = await app.locator("[id^=settings-tab-]").evaluateAll((els) => els.map((e) => e.id));
      for (const id of tabs.length ? tabs : [null]) {
        if (id) await app.locator(`#${id}`).click();
        await expect(app.locator("[role=tabpanel]:visible").first()).toBeVisible({ timeout: 15_000 });
        await app.waitForTimeout(300);
        const where = `phone settings ${group}${id ? ` ${id}` : ""}`;
        found.push(...errors.take(where), ...(await scanPage(app, where)));
      }
    }

    await openRoute(app, "/notes");
    await app.locator("body").click({ position: { x: 2, y: 2 } });
    await app.keyboard.press("Control+k");
    const jump = app.getByRole("dialog", { name: "Jump to" });
    await expect(jump).toBeVisible({ timeout: 10_000 });
    const box = (await jump.boundingBox())!;
    if (box.x < -1 || box.x + box.width > PHONE.width + 1) found.push({ where: "phone Jump to", kind: "dialog-overflow-x", detail: JSON.stringify(box) });
    found.push(...(await scanPage(app, "phone Jump to")));
    await app.keyboard.press("Escape");

    const path = `${PROJECT}/notes/e2e-phone-bars-${STAMP}.note.md`;
    made.push(path);
    await write(app, path, `---
title: e2e-phone-bars-${STAMP}
---

body
`);
    await openRoute(app, "/notes");
    const row = app.locator("main").getByText(`e2e-phone-bars-${STAMP}`, { exact: true }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();
    await expect(app.locator(".cm-content:visible").first()).toContainText("body", { timeout: 30_000 });
    for (const bar of await app.getByRole("toolbar").all()) {
      if (!(await bar.isVisible())) continue;
      const b = (await bar.boundingBox())!;
      const name = (await bar.getAttribute("aria-label")) ?? "toolbar";
      if (b.x < -1 || b.x + b.width > PHONE.width + 1) found.push({ where: `phone note ${name}`, kind: "toolbar-overflow-x", detail: JSON.stringify(b) });
    }
    found.push(...errors.take("phone note"), ...(await scanPage(app, "phone note")));
    expect(found, formatIssues(found)).toEqual([]);
  });
});
