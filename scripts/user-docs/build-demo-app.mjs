// Builds the docs' demo app into docs/.site-demo/: the real app's static export
// (apps/shell/scripts/build-web.mjs, the desktop build) with demo-bridge.js first
// in every page, and the demo workspace from demo-workspace.mts under /_demo/.
// Served at its own root (the app uses absolute paths), read-only in the docs.
//
//   node scripts/user-docs/build-demo-app.mjs           build everything
//   node scripts/user-docs/build-demo-app.mjs --reuse   reuse apps/shell/dist/web and docs/.demo
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const web = path.join(root, "apps/web");
const exported = path.join(root, "apps/shell/dist/web");
const demo = path.join(root, "docs/.demo");
const OUT = path.join(root, "docs/.site-demo");
const reuse = process.argv.includes("--reuse");

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: false, ...opts });
  if (r.error || r.status !== 0) {
    const detail = r.error ? `: ${r.error.message}` : ` (exit ${r.status})`;
    throw new Error(`${cmd} ${args.join(" ")} failed${detail}`);
  }
}

if (!reuse || !existsSync(path.join(demo, "workspace.json"))) {
  run("node", ["--import", "tsx", "--import", "./src/lib/test/preload-core.mts", "../../scripts/user-docs/demo-workspace.mts"], {
    cwd: web,
    env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.test.json" },
  });
}
if (!reuse || !existsSync(path.join(exported, "index.html"))) {
  // The demo never signs in or hits live APIs: placeholder values, never real keys.
  run("node", ["apps/shell/scripts/build-web.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: "https://demo.invalid",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "docs-demo",
      NEXT_PUBLIC_DATA_URL: "https://demo.invalid",
      NEXT_PUBLIC_REALTIME_URL: "wss://demo.invalid",
    },
  });
}

rmSync(OUT, { recursive: true, force: true });
cpSync(exported, OUT, { recursive: true });

// The bridge opens the demo project before the app's scripts ask for one.
// Cache-bust bridge.js with its content hash so CDN caches (e.g. Cloudflare) never serve a stale bridge.
const { projectId, pdfPaperId } = JSON.parse(readFileSync(path.join(demo, "workspace.json"), "utf8"));
const bridgeHash = createHash("sha256").update(readFileSync(path.join(here, "demo-bridge.js"))).digest("hex").slice(0, 8);
const TAG = `<script src="/_demo/bridge.js?v=${bridgeHash}" data-project="${projectId}" data-pdf-paper="${pdfPaperId}"></script>`;
function inject(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      // Next.js 16 static export emits `__next.<seg>/<rest>.txt` in folders while
      // `next/link` prefetches flat `__next.<seg>.<rest>.txt`. Mirror them beside
      // the folder so plain static hosts (demo.weaveforge.org) answer with 200.
      if (name.startsWith("__next.")) {
        const mirrorNested = (subDir, parts) => {
          for (const entry of readdirSync(subDir)) {
            const full = path.join(subDir, entry);
            if (statSync(full).isDirectory()) mirrorNested(full, [...parts, entry]);
            else if (entry.endsWith(".txt")) {
              const flat = path.join(dir, `${parts.join(".")}.${entry}`);
              if (!existsSync(flat)) cpSync(full, flat);
            }
          }
        };
        mirrorNested(p, [name]);
      }
      inject(p);
    } else if (name.endsWith(".html")) writeFileSync(p, readFileSync(p, "utf8").replace("<head>", "<head>" + TAG));
  }
}
inject(OUT);

const assets = path.join(OUT, "_demo");
mkdirSync(assets, { recursive: true });
for (const f of ["workspace.json", "demo-paper.pdf"]) cpSync(path.join(demo, f), path.join(assets, f));
if (existsSync(path.join(demo, "assets"))) cpSync(path.join(demo, "assets"), path.join(assets, "assets"), { recursive: true });
cpSync(path.join(here, "demo-bridge.js"), path.join(assets, "bridge.js"));
console.log(`demo app -> ${path.relative(root, OUT)}`);
