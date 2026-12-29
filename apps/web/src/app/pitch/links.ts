import pkg from "../../../package.json";

/** Current release version, read automatically from package.json. */
export const APP_VERSION = pkg.version;

/**
 * Where "Open the app" points.
 *
 * Inside the product this is the app itself. The statically exported copy on
 * GitHub Pages is a different origin entirely, so it is built with this set to
 * the deployed app's URL — a marketing page that links a visitor back to
 * itself is worse than no link at all.
 */
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "/";

/** Interactive in-browser demo (zero sign-in, in-memory workspace). */
export const DEMO_URL = process.env.NEXT_PUBLIC_DEMO_URL || "https://demo.weaveforge.org/";
/**
 * Documentation. The help docs live on their own host; the pitch's /docs
 * route only redirects there.
 */
export const DOCS_URL = "https://docs.weaveforge.org/";
/** Community mods registry. */
export const MODS_URL = "https://mods.weaveforge.org/";
/** Source code. */
export const REPO_URL = "https://github.com/Satwik-Miyyapuram/weaveforge";
/** GitHub's latest release page. */
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
