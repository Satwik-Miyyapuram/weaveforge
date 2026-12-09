/**
 * The page a browser sign-in started on. Google and the emailed link return to
 * the site's home page (the only address the auth project allows), so a share
 * link opened signed out would be lost; the page is kept here before the
 * browser leaves and opened once the session lands.
 */

const KEY = "wf.signInReturn";
/** A sign-in abandoned longer ago than this must not steer a later one. */
const FRESH_MS = 30 * 60 * 1000;

export function rememberSignInReturn(
  storage: Storage,
  location: { pathname: string; search: string },
  now: number = Date.now(),
): void {
  if (location.pathname === "/") return;
  try {
    storage.setItem(KEY, JSON.stringify({ path: location.pathname + location.search, at: now }));
  } catch {
    // Blocked storage only means sign-in lands on home.
  }
}

/** The kept page, once: a same-site path still fresh, else null. */
export function takeSignInReturn(storage: Storage, now: number = Date.now()): string | null {
  try {
    const raw = storage.getItem(KEY);
    if (raw === null) return null;
    storage.removeItem(KEY);
    const kept = JSON.parse(raw) as { path?: unknown; at?: unknown };
    const { path, at } = kept;
    if (typeof path !== "string" || typeof at !== "number") return null;
    if (!path.startsWith("/") || path.startsWith("//") || now - at > FRESH_MS) return null;
    return path;
  } catch {
    return null;
  }
}
