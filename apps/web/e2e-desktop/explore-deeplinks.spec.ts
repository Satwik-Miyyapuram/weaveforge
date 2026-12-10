/**
 * Bad deep links, which sweep.spec.ts (clean routes only) leaves out: a path that matches no route, a detail id that
 * does not exist, and junk in every query parameter a screen reads. Each must settle (no endless loader), raise no
 * page error, show no crash boundary, and keep the app usable. Read-only: every id is made up, so nothing opens or
 * saves; /link takes a junk token the relay must refuse.
 *
 * Params read (grep `searchParams.get(` in src/features):
 * - reader-screen.tsx: paper, pdf, page, locus, pane, section, note, from.
 * - vault-screen.tsx (/notes): page. papers-list.tsx: paper. lists-screen.tsx: list. plan-screen.tsx: milestone.
 * - experiments-screen.tsx: experiment. supervision-screen.tsx: member. report-screen.tsx: section.
 * - link-redeem-screen.tsx: t.
 * Selectors: app/route-not-found.tsx heading "There is nothing at this address", button "Back to the home page";
 * reader-screen.tsx "Cannot open this source" for a `?pdf=` that is not an https PDF.
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { expect, openRoute, test } from "./dev-app";
import { devPage } from "./scratch";
import { formatIssues, scanPage, waitReady, watchErrors, type Issue } from "./sweep-checks";

const JUNK = "zz-no-such-id-0000";

/**
 * The refusals a bad link is meant to get, which the browser logs as "Failed to load resource": the 404 for a path no
 * desktop route serves (desktop links experiments as `?experiment=`, so `/experiments/<id>` is web-only), and the
 * relay's 401 for a share code it does not know.
 */
const REFUSED = /Failed to load resource: the server responded with a status of (404 \(Not Found\) https:\/\/app\.localhost\/(no-such-screen-zz|experiments\/zz-no-such-id-0000)\/|401 \(\) https:\/\/api\.weaveforge\.org\/rpc\/redeem_share_link)$/;
const unexpected = (issues: Issue[]) => issues.filter((i) => !(i.kind === "console-error" && REFUSED.test(i.detail)));

/** Opens `route`, waits for it to settle and returns what went wrong there. */
async function visit(app: Page, errors: ReturnType<typeof watchErrors>, route: string): Promise<Issue[]> {
  const t0 = Date.now();
  await openRoute(app, route);
  const ms = await waitReady(app, t0, 20_000);
  await app.waitForTimeout(500);
  const found = [...unexpected(errors.take(route)), ...(await scanPage(app, route))];
  if (ms >= 20_000) found.push({ where: route, kind: "stuck", detail: "still loading after 20 s" });
  const crashed = await app.getByRole("alert").filter({ hasText: /Something went wrong|Try again/ }).count();
  if (crashed) found.push({ where: route, kind: "crash", detail: "error boundary shown" });
  return found;
}

test.describe("bad deep links explorer", () => {
  let start = "";
  test.beforeEach(async ({ app }) => {
    start ||= app.url();
  });
  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (app && start) await app.goto(start, { waitUntil: "load" });
  });

  test("a path that matches no route shows the 404 and its way home works", async ({ app }) => {
    const errors = watchErrors(app);
    await openRoute(app, "/no-such-screen-zz");
    await expect(app.getByRole("heading", { name: "There is nothing at this address" })).toBeVisible({ timeout: 15_000 });
    await app.getByRole("link", { name: "Back to the home page" }).click();
    await expect(app.getByRole("heading", { name: "There is nothing at this address" })).toHaveCount(0, { timeout: 15_000 });
    const issues = unexpected(errors.take("404"));
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("an unknown experiment id settles without a crash", async ({ app }) => {
    const errors = watchErrors(app);
    const found = await visit(app, errors, `/experiments/${JUNK}`);
    expect(found, formatIssues(found)).toEqual([]);
  });

  test("the reader refuses a non-https PDF and survives junk in every parameter", async ({ app }) => {
    const errors = watchErrors(app);
    const found: Issue[] = [];
    for (const pdf of ["http://example.org/a.pdf", "javascript:alert(1)", "file:///C:/Windows/win.ini", "https://example.org/not-a-pdf"]) {
      found.push(...(await visit(app, errors, `/reader?pdf=${encodeURIComponent(pdf)}`)));
      await expect(app.getByText("Cannot open this source"), `refused: ${pdf}`).toBeVisible();
    }
    const junk = [
      `/reader?paper=${JUNK}`,
      `/reader?paper=${JUNK}&page=-3&locus=%7Bnot-json&pane=zzz&section=${JUNK}&note=${JUNK}`,
      `/reader?paper=${JUNK}&page=99999&from=${encodeURIComponent("javascript:alert(1)")}`,
      `/reader?pane=note&note=${JUNK}`,
      `/reader?pane=section&section=${JUNK}`,
      "/reader?page=abc",
    ];
    for (const route of junk) found.push(...(await visit(app, errors, route)));
    expect(found, formatIssues(found)).toEqual([]);
  });

  test("an unknown id in each screen's own parameter settles without a crash", async ({ app }) => {
    test.setTimeout(5 * 60_000);
    const errors = watchErrors(app);
    const routes = [
      `/notes?page=${JUNK}`,
      "/notes?page=",
      `/papers?paper=${JUNK}`,
      `/lists?list=${JUNK}`,
      `/plan?milestone=${JUNK}`,
      `/experiments?experiment=${JUNK}`,
      `/supervision?member=${JUNK}`,
      `/report?section=${JUNK}`,
      `/notes?page=${encodeURIComponent("../../etc/passwd")}`,
      `/papers?paper=${encodeURIComponent("<img src=x onerror=alert(1)>")}`,
    ];
    const found: Issue[] = [];
    for (const route of routes) found.push(...(await visit(app, errors, route)));
    expect(found, formatIssues(found)).toEqual([]);
  });

  test("/link with no token or a junk token settles without a crash", async ({ app }) => {
    const errors = watchErrors(app);
    const found: Issue[] = [];
    for (const route of ["/link", `/link?t=${JUNK}`, "/link?t="]) found.push(...(await visit(app, errors, route)));
    expect(found, formatIssues(found)).toEqual([]);
  });
});
