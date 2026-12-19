import type { Page } from "@playwright/test";
import { appeared } from "./visible.js";

const DEFAULT_PAPER_TITLE = "E2E Sharing Test Paper";

/** Ensure at least one paper exists on /papers for sharing tests. */
export async function ensurePaperExists(page: Page, title = DEFAULT_PAPER_TITLE) {
  await page.goto("/papers");
  // The fixture the caller asked for is the one that must exist — any other
  // card is somebody else's. Matching on "any card at all" also meant that a
  // list which had not finished loading within the timeout counted as empty,
  // so every slow run added one more copy of the fixture to the account.
  // Decide "absent" only once the list has actually finished loading. Asking
  // for the fixture card directly meant a run whose list took longer than the
  // timeout to render read as an empty account and added another copy of the
  // fixture — every slow run, forever. The account now holds seven copies of
  // some of them.
  await page
    .locator(".paper-card, .empty, .screen-empty")
    .first()
    .waitFor({ timeout: 60000 })
    .catch(() => undefined);
  const card = page.locator(".paper-card").filter({ hasText: title }).first();
  if (await appeared(card, 15000)) return;

  // `+▾` opens the ways to add; "Add paper" opens the form. The dialog has
  // its own "Add paper" submit, so scope the last click to it.
  await page.getByRole("button", { name: "Add paper", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "Add paper", exact: true }).click();
  await page.locator("#title").fill(title);
  await page.getByRole("dialog").getByRole("button", { name: "Add paper", exact: true }).click();
  await page.locator(".paper-card").filter({ hasText: title }).first().waitFor({ timeout: 30000 });
}

/**
 * Open a paper's note from /papers, in whichever view is active.
 *
 * Grid is the default view and has no `.paper-open-icon` — that class is on the
 * table row only.
 *
 * It clicks the card's own "Open note" control rather than the card, which
 * looks like the long way round and is not. Playwright clicks an element's
 * centre, the card's footer holds its buttons, and that footer stops clicks
 * from reaching the card — so for a card short enough that its centre falls
 * inside the footer, clicking "the card" does nothing at all. Nothing reports
 * an error: the click lands, propagation stops, and the test waits out its
 * timeout on a page that never changed. It went unnoticed until the account
 * had enough papers for the cards to be short.
 */
export async function openPaper(page: Page, title?: string) {
  const cards = page.locator(".paper-card");
  const target = title ? cards.filter({ hasText: title }).first() : cards.first();
  // The grid renders after the screen data lands, so decide which view is on
  // screen only once something is.
  await Promise.race([
    target.waitFor({ timeout: 60_000 }),
    page.locator(".paper-open-icon").first().waitFor({ timeout: 60_000 }),
  ]);
  if ((await target.count()) === 0) {
    await page.locator(".paper-open-icon").first().click();
    return;
  }
  const open = target.getByRole("button", { name: "Open note" });
  if (await open.count() > 0) {
    await open.click();
    return;
  }
  // A click on the title can land on the floated status select instead. The
  // card's keyboard opener (an empty link button named by the title) cannot.
  await target.locator("button[aria-labelledby]").first().focus();
  await page.keyboard.press("Enter");
}
