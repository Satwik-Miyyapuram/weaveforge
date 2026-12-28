import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { putBackLeftHeld } from "./held-files.mjs";

/**
 * Builds the copy of the app that goes inside the installer.
 *
 * The same source as the web build, exported to static files with no server
 * behind it — `docs/internal/plans/completed/offline-first-sync.md` D8. `next.config.mjs`
 * switches on `WEAVEFORGE_DESKTOP` and does the rest; this script exists for
 * the one thing a config cannot express.
 *
 * That thing is routes the exported build must not contain, of which there is
 * no per-route way in Next.js static export to exclude:
 *
 *   - **`app/api`.** Retired when API routes moved to `apps/relay/server` and
 *     `apps/shell/src/local_http`; kept in `heldRoutes` as a guard so any future
 *     Next.js route handler added under `app/api` cannot break `output: "export"`.
 *   - **`app/experiments/[id]`.** A dynamic route whose ids come from whatever
 *     is training. An export needs every path known at build time, and there is
 *     no honest set to give it — `generateStaticParams` returning nothing is
 *     rejected, and inventing a placeholder id would generate a page that
 *     exists only to 404 differently. The *list* is exported: the SDK writes
 *     into the local database over the loopback API now, so a copy with no
 *     account has experiments to show. Opening one is `?experiment=<id>` on the
 *     list rather than a page of its own — see `experiment-href.ts`.
 *   - **`app/pitch`.** The public pitch page is for the website. Inside the
 *     app it was a marketing page with an "Open the app" button (design
 *     decision D-28); it stays on weaveforge.org.
 *
 * `app/org` is not held: it only redirects to Settings now, and holding it
 * aside left the old path a 404 in the app.
 *
 * The routes are held aside by renaming their files, not their directories:
 * Windows refuses to rename a directory an editor or language server watches,
 * but renames files inside it freely. They are restored in a `finally`, on a
 * signal, and the next build puts back any a killed run left held.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const web = path.resolve(root, "../web");
// Where the export lands. Not `out/`: `next.config.mjs` gives the desktop build
// its own `distDir` so it cannot collide with a running dev server, and an
// export replaces that directory with the static files rather than adding a
// second one beside it.
const exported = path.join(web, ".next-desktop");
const destination = path.join(root, "dist/web");

/** Route directories whose files are held aside for the build. */
const heldRoutes = ["api", "experiments/[id]", "pitch"].map((route) => path.join(web, "src/app", route));
const HELD = ".held-for-desktop-build";

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name));
}

// Next bakes `NEXT_PUBLIC_*` into the bundle at build time. A bundle built
// without the sign-in settings throws before auth starts, and the installed app
// sits on "Loading…" forever; one without the data URLs sends data calls to
// Supabase REST instead of api.weaveforge.org. Refuse to build either.
const REQUIRED_ENV = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_DATA_URL",
  "NEXT_PUBLIC_REALTIME_URL",
];
const envFiles = [".env", ".env.local", ".env.production", ".env.production.local"]
  .map((name) => path.join(web, name))
  .filter((file) => fs.existsSync(file))
  .map((file) => fs.readFileSync(file, "utf8"));
const missingEnv = REQUIRED_ENV.filter(
  (key) => !process.env[key] && !envFiles.some((text) => new RegExp(`^\\s*${key}\\s*=\\s*\\S`, "m").test(text)),
);
if (missingEnv.length > 0) {
  throw new Error(`Set ${missingEnv.join(" and ")} in apps/web/.env.local or the environment before bundling the app.`);
}

// A build killed outright (`taskkill /F`) runs no handler and leaves its routes
// held. Put back each one whose name is free; refuse only when both copies exist.
const leftHeld = heldRoutes.flatMap(filesUnder).filter((file) => file.endsWith(HELD));
const { restored, clashes } = putBackLeftHeld(leftHeld, HELD);
if (restored.length > 0) console.log(`Put back ${restored.length} route files an earlier desktop build left held.`);
if (clashes.length > 0) {
  throw new Error(
    `${clashes[0]} (and ${clashes.length - 1} more) is still held from an earlier desktop build that did not ` +
      `finish, and the original name exists too. Keep one copy of each before building again — this script ` +
      "will not guess which copy is the real one.",
  );
}

const held = heldRoutes.flatMap(filesUnder);

/** Put the routes back. Safe to call twice; the second call finds nothing. */
function restore() {
  for (const file of held) {
    if (fs.existsSync(file + HELD) && !fs.existsSync(file)) fs.renameSync(file + HELD, file);
  }
}

// A build interrupted at the keyboard must not leave the working tree missing a
// directory. `exit` covers a normal finish and an uncaught throw; the signals
// cover Ctrl-C, which does not run exit handlers on its own.
process.on("exit", restore);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    restore();
    process.exit(1);
  });
}

// Held only once the handlers are in place: a rename that throws halfway (a
// locked file on Windows) still puts back the ones already moved.
for (const file of held) fs.renameSync(file, file + HELD);

try {
  const npmBin = process.platform === "win32" ? "cmd.exe" : "npm";
  const npmArgs = process.platform === "win32" ? ["/d", "/s", "/c", "npm", "run", "build"] : ["run", "build"];
  execFileSync(npmBin, npmArgs, {
    cwd: web,
    stdio: "inherit",
    env: { ...process.env, WEAVEFORGE_DESKTOP: "1" },
  });
} finally {
  restore();
}

if (!fs.existsSync(path.join(exported, "index.html"))) {
  throw new Error(`The export produced no index.html in ${exported}.`);
}

fs.rmSync(destination, { recursive: true, force: true });
fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.cpSync(exported, destination, { recursive: true });

const files = filesUnder(destination).length;
console.log(`Bundled the app: ${files} files into ${path.relative(root, destination)}`);
