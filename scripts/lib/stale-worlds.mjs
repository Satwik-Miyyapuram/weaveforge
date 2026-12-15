// Playwright adds an isolated world to the page on every CDP attach, and
// Chromium rebuilds each one on every navigation for the life of the WebView,
// even after Playwright disconnects. A Dev driven by many test runs piles them
// up (150 worlds measured ~350 MB of heap), so memory and speed numbers taken
// on it are wrong until Dev restarts.

export const PLAYWRIGHT_WORLD = "__playwright_utility_world_";
export const STALE_WORLDS_LIMIT = 20;

/** How many of the page's execution contexts are Playwright utility worlds. */
export function playwrightWorlds(contexts) {
  return contexts.filter((context) => context.name?.startsWith(PLAYWRIGHT_WORLD)).length;
}

/** The "restart Dev" message when too many worlds piled up, else null. */
export function staleWorldsWarning(count) {
  if (count <= STALE_WORLDS_LIMIT) return null;
  return `${count} Playwright worlds left in the page by earlier test runs inflate memory and slow navigation: restart WeaveForge Dev before measuring or testing.`;
}
