/** @type {import('next').NextConfig} */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bundleAnalyzer from "@next/bundle-analyzer";
import withSerwistInit from "@serwist/next";
import { ClientPackagesPlugin } from "./scripts/lib/client-packages-plugin.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

/**
 * Public files to precache, listed rather than globbed.
 *
 * `globPublicPatterns` walks the public directory with the host OS separator,
 * so a Windows build produced entries like "/icons\icon-192.png". That URL
 * 308-redirects, a redirecting entry rejects the precache install, and a failed
 * install takes the whole precache with it — silently, so the app looks fine
 * and simply never caches anything. It also swept up `desktop.ini`.
 *
 * Serwist only globs when `additionalPrecacheEntries` is absent, and these
 * entries are appended after `manifestTransforms` run, so a transform cannot
 * repair them. Building the list here is the only place that can.
 */
const publicDir = path.join(__dirname, "public");
const PUBLIC_PRECACHE_FILES = [
  "manifest.webmanifest",
  "offline.html",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
  "icons/apple-touch-icon.png",
  "icons/weave_forge.svg",
];
const publicPrecacheEntries = PUBLIC_PRECACHE_FILES.filter((file) =>
  fs.existsSync(path.join(publicDir, file)),
).map((file) => ({
  url: `/${file}`,
  revision: createHash("sha256").update(fs.readFileSync(path.join(publicDir, file))).digest("hex"),
}));

/** Only immutable build assets + public icons/manifest — never HTML/API/blobs. */
const withSerwist = withSerwistInit({
  swSrc: "src/sw.ts",
  swDest: "public/sw.js",
  // Off in development, and off in the desktop build: a service worker exists
  // to stand in for a server that is not reachable, and the desktop app has no
  // server to stand in for. Registering one there would put a second cache in
  // front of files that are already on the disk.
  disable: process.env.NODE_ENV === "development" || process.env.WEAVEFORGE_DESKTOP === "1",
  register: false,
  cacheOnNavigation: false,
  reloadOnOnline: false,
  additionalPrecacheEntries: publicPrecacheEntries,
  exclude: [/\.map$/, /^manifest.*\.js$/, /^server\//, /^middleware/],
  manifestTransforms: [
    /**
     * Precache the boot set only — not the whole build.
     *
     * Precaching every `/_next/static/**` entry meant a first visit (and every
     * visit after a deploy) downloaded 321 files before the app was useful:
     * 188 vendor chunks, 91 font files, and a chunk for every route, most of
     * which that session never opens. Measured on a real load, page requests
     * were 25 and the worker's install was the other 327.
     *
     * What stays: the framework/webpack/main-app/polyfill chunks, the build
     * manifests, and CSS — enough for the shell to start offline. Everything
     * else is content-hashed and already covered at runtime by the
     * StaleWhileRevalidate rule for JS/CSS and CacheFirst for fonts in
     * `src/sw.ts`, so it is cached the first time a route actually needs it.
     * The trade is that a route never visited online is not available offline.
     */
    async (entries) => ({
      manifest: entries
        // Public-folder entries are globbed with the host OS separator, so a
        // Windows build emitted "/icons\icon-192.png". That URL 308-redirects,
        // and a redirecting entry fails the precache install — which fails all
        // of it, silently. Normalize before anything else looks at the path.
        .map((entry) => ({ ...entry, url: entry.url.replace(/\\/g, "/") }))
        .filter((entry) => {
          const url = entry.url;
          // Windows Explorer metadata, never part of the app.
          if (url.endsWith("/desktop.ini")) return false;
          if (url.startsWith("/icons/") || url === "/manifest.webmanifest") return true;
          if (!url.startsWith("/_next/static/")) return false;
          return (
            /\/chunks\/(webpack|main-app|framework|polyfills|main)[-.]/.test(url) ||
            /_(build|ssg)Manifest\.js$/.test(url) ||
            url.endsWith(".css")
          );
        }),
      warnings: [],
    }),
  ],
});

/**
 * Whether this build is the one that goes inside the desktop shell.
 *
 * The desktop app is a static export with no server in it at all — see
 * `docs/internal/plans/completed/offline-first-sync.md` D8. That is not a packaging
 * detail: an app that talks to a server is one where an online-only assumption
 * can be introduced and go unnoticed, and a static bundle makes "there is no
 * network" something the build enforces rather than something we maintain.
 *
 * Three things differ, and each is a consequence of there being no server to
 * do them: redirects and headers are sent by one, image optimisation is done by
 * one, and the service worker exists to stand in for one. The desktop shell
 * supplies the headers itself, on its own protocol handler.
 */
const DESKTOP = process.env.WEAVEFORGE_DESKTOP === "1";
// The app's version is the shell's; mods check their `minAppVersion` against it.
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "shell", "tauri.conf.json"), "utf8")).version;

/** Headers a server would send. The desktop shell sends its own; see `main.ts`. */
const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      // Mods: a mod's main.js is imported from a blob: URL (`lib/mods/app-mods.ts`).
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https: wss: cache:",
      // The ink worker. Without this the CSP falls back through `child-src` to
      // `script-src`, which has no `blob:` — so a bundler that emits the worker
      // from a blob URL makes **ink work on desktop and fail on the web**, which
      // is the most confusing shape a bug can take. The desktop shell already
      // allows it (`apps/shell/src/protocol.rs`); this is the web half.
      "worker-src 'self' blob:",
      // The Workshop PDF viewer embeds the compiled PDF as `<iframe src="blob:...">`.
      // Without this, frame-src falls back to default-src 'self' and refuses the blob.
      "frame-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

/**
 * What only a served build has.
 *
 * `output: "export"` rejects `redirects` and `headers` outright rather than
 * ignoring them, which is the right behaviour — they would silently do nothing
 * — so they are attached only when there is a server to honour them.
 */
const servedOnly = {
  // The docs live on their own host (GitHub Pages, apps/pitch), but people
  // reach for /docs on the app's domain because that is where they already are.
  // Send them rather than showing a 404.
  //
  // Not permanent: a 308 is cached by the browser indefinitely, and if the docs
  // ever move back under this domain that cache is not ours to clear.
  async redirects() {
    return [
      { source: "/docs", destination: "https://docs.weaveforge.org/", permanent: false },
      {
        source: "/docs/:path*",
        destination: "https://www.weaveforge.org/docs/:path*",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

/**
 * What only the exported build has.
 *
 * `trailingSlash` makes every route a directory with its own `index.html`,
 * which is what lets a protocol handler resolve a path without knowing the
 * route table. `distDir` is separate so a desktop build and a served build can
 * exist side by side without invalidating each other's cache.
 */
const exportOnly = {
  // Read by `src/deployment/build-target.ts`, and only there. Declared here
  // rather than left to the shell environment so the flag is part of the build
  // rather than part of how someone happened to invoke it.
  env: { NEXT_PUBLIC_WEAVEFORGE_DESKTOP: "1" },
  output: "export",
  distDir: ".next-desktop",
  trailingSlash: true,
  // Optimisation is a server's job, and there is no server. Without this the
  // build fails rather than quietly shipping unoptimised images, which is the
  // right way round.
  images: { unoptimized: true },
};

const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@weaveforge/core", "@weaveforge/mod-api", "@weaveforge/wasm"],
  // The Overleaf IDE is compiled from the submodule, outside this app.
  experimental: {
    externalDir: true,
    optimizePackageImports: ["@weaveforge/core", "@weaveforge/mod-api", "@phosphor-icons/react", "lodash"],
  },
  // A Dev refresh (scripts/dev-refresh.mjs) skips Next's own typecheck: tsc
  // runs on its own before a refresh, and this one cost ~48 s of each. Every
  // other build, CI and release included, still typechecks.
  typescript: { ignoreBuildErrors: process.env.WEAVEFORGE_DEV_REFRESH === "1" },
  ...(DESKTOP ? exportOnly : servedOnly),
  env: { ...(DESKTOP ? exportOnly : servedOnly).env, NEXT_PUBLIC_APP_VERSION: APP_VERSION },
  webpack: (config, { isServer, dev, webpack }) => {
    // @weaveforge/core is consumed as TypeScript source with ESM ".js" import
    // specifiers (NodeNext style). Teach webpack to resolve ".js" -> ".ts".
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    if (dev) {
      // Batch rapid saves (e.g. graph edits) so HMR does not request stale hot-update chunks.
      config.watchOptions = {
        ...config.watchOptions,
        aggregateTimeout: 300,
      };
    }
    // The encoder runtime ships prebuilt ESM that webpack's parser rejects as
    // "import outside module code". It is already a module; this says so.
    config.module.rules.push({
      test: /\.m?js$/,
      include: /node_modules[\\/](@huggingface[\\/]transformers|onnxruntime-web|onnxruntime-common)/,
      type: "javascript/auto",
      resolve: { fullySpecified: false },
    });

    // The Overleaf IDE is the `third_party/overleaf` submodule, unmodified.
    // What it needs from the app is said here, for its tree only: its `@/` and
    // `@ol-types/` roots, the packages Overleaf pins (pdfjs-dist 5, which only
    // the IDE uses, CodeMirror releases patched by the build script), stand-ins
    // for the server, add-on modules and packages the app does not ship, and
    // no add-on modules in place of its babel macro.
    const overleaf = path.resolve(__dirname, "../../third_party/overleaf");
    const overleafWeb = path.join(overleaf, "services/web");
    const overleafJs = path.join(overleafWeb, "frontend/js");
    const olHost = path.resolve(__dirname, "src/features/report/ol-host");
    const olShims = path.resolve(__dirname, "src/features/report/ol-shims");
    const olBuild = path.resolve(__dirname, ".overleaf-build");
    const lezer = (name, file) => [
      path.join(overleafJs, "features/source-editor", `lezer-${name}`, file),
      path.join(olBuild, `lezer-${name}`, file),
    ];
    config.module.rules.push({
      include: [overleafWeb, olHost, olShims, olBuild],
      resolve: {
        alias: {
          "@": overleafJs,
          "@ol-types": path.join(overleafWeb, "types"),
          "pdfjs-dist": "pdfjs-dist-overleaf",
          "@codemirror/autocomplete$": path.join(olBuild, "codemirror-autocomplete"),
          "@codemirror/search$": path.join(olBuild, "codemirror-search"),
          "@overleaf/o-error$": path.join(overleaf, "libraries/o-error/index.cjs"),
          "@overleaf/ranges-tracker$": path.join(overleaf, "libraries/ranges-tracker/index.cjs"),
          "overleaf-editor-core$": path.join(olShims, "overleaf-editor-core/index.ts"),
          "overleaf-editor-core/lib/types": path.join(olShims, "overleaf-editor-core/lib/types.ts"),
          "overleaf-editor-core/lib/range": path.join(olShims, "overleaf-editor-core/lib/range.ts"),
          "overleaf-editor-core/lib/file_data/clear_tracking_props": path.join(
            olShims,
            "overleaf-editor-core/lib/file_data/clear_tracking_props.ts",
          ),
          "@sentry/browser$": path.join(olShims, "sentry-browser.ts"),
          "@uppy/core$": path.join(olShims, "uppy.tsx"),
          "@uppy/react$": path.join(olShims, "uppy.tsx"),
          "@uppy/xhr-upload$": path.join(olShims, "uppy-xhr-upload.ts"),
          "@uppy/utils/lib/getDroppedFiles": path.join(olShims, "uppy-get-dropped-files.ts"),
          "@uppy/core/dist/style.css": path.join(olShims, "empty.css"),
          "@uppy/dashboard/dist/style.css": path.join(olShims, "empty.css"),
          [path.join(overleafWeb, "frontend/macros/import-overleaf-module.macro")]: path.join(
            olShims,
            "import-overleaf-module.ts",
          ),
          // Overleaf Pro upsell modal is unused; stub avoids bundling 1.38 MB of teaser media.
          [path.join(overleafJs, "features/review-panel/components/upgrade-track-changes-modal")]: path.join(
            olShims,
            "upgrade-track-changes-modal.tsx",
          ),
          // The parsers are generated from the submodule's grammars at build time.
          ...Object.fromEntries([
            lezer("latex", "latex.mjs"),
            lezer("latex", "latex.terms.mjs"),
            lezer("bibtex", "bibtex.mjs"),
            lezer("bibtex", "bibtex.terms.mjs"),
          ]),
          // Their hand-written tokenizers stay in the submodule beside the grammars.
          ...Object.fromEntries(
            [lezer("latex", "tokens.mjs"), lezer("bibtex", "tokens.mjs"), lezer("bibtex", "highlight.mjs")].map(
              ([source, built]) => [built, source],
            ),
          ),
        },
        // The submodule has no node_modules of its own; it uses the app's.
        modules: [path.join(__dirname, "node_modules"), path.resolve(__dirname, "../../node_modules"), "node_modules"],
      },
    });
    // Overleaf's vim fork, its own submodule. Kept out of the rule above so it
    // takes the app's unpatched @codemirror/search, as its package pins.
    const vim = path.resolve(__dirname, "../../third_party/codemirror-vim");
    config.module.rules.push({
      include: overleafWeb,
      resolve: { alias: { "@replit/codemirror-vim$": path.join(vim, "src/index.ts") } },
    });
    config.module.rules.push({
      include: vim,
      resolve: {
        modules: [path.join(__dirname, "node_modules"), path.resolve(__dirname, "../../node_modules"), "node_modules"],
      },
    });
    // React 19 dropped findDOMNode; only Overleaf's dropdown hook still asks.
    config.module.rules.push({
      test: /use-dropdown\.ts$/,
      include: overleafWeb,
      resolve: { alias: { "react-dom$": path.join(olShims, "react-dom-compat.ts") } },
    });
    // Overleaf's webpack ships its wasm and media as plain files.
    config.module.rules.push({
      test: /\.(wasm|mp4)$/,
      include: overleafWeb,
      type: "asset/resource",
    });
    // pdf.js's worker names its wasm with `new URL(...)` beside itself, where
    // the package has none; the IDE passes `wasmUrl` instead, as Overleaf does.
    // Matched by package, since npm ci may hoist it.
    config.module.rules.push({
      test: /pdf\.worker\.mjs$/,
      include: /[\\/]pdfjs-dist-overleaf[\\/]/,
      parser: { url: false },
    });
    // pdfium-raster.ts loads /pdfium.wasm from public/ (copied by copy-pdf-worker.mjs);
    // suppress webpack's duplicate asset/resource copy of the 4.4 MB binary.
    config.module.rules.push({
      include: /[\\/]@embedpdf[\\/]pdfium[\\/]/,
      parser: { url: false },
    });
    // Overleaf's components import their own stylesheets; the build script
    // compiles those into `public/overleaf/ide.css` with Overleaf's Sass, so
    // the imports here only need to resolve.
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(/\.scss$/, (resource) => {
        if (resource.context?.startsWith(overleafWeb) || resource.context?.startsWith(olHost)) {
          resource.request = path.join(olHost, "no-style.js");
        }
      }),
    );
    // The few files the app changes are copies under `ol-host/overrides/`, at
    // the same path as in the submodule, swapped in once resolved.
    const overridden =
      /[\\/]services[\\/]web[\\/]frontend[\\/]js[\\/](features[\\/](ide-react[\\/](components[\\/]toolbar[\\/]toolbar\.tsx|hooks[\\/]use-status-favicon\.ts|context[\\/](ide-react-context|editor-manager-context)\.tsx)|file-tree[\\/]contexts[\\/]file-tree-path\.tsx|file-view[\\/]components[\\/]file-view-image\.tsx|pdf-preview[\\/](components[\\/]pdf-viewer-controls-toolbar\.tsx|util[\\/]pdf-js-wrapper\.ts)|source-editor[\\/]extensions[\\/]visual[\\/]visual-widgets[\\/]graphics\.ts)|shared[\\/]utils[\\/]url-helper\.ts)$/;
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(overridden, (resource) => {
        const file = resource.createData?.resource;
        if (file?.startsWith(overleafWeb)) {
          resource.createData.resource = path.join(olHost, "overrides", path.relative(overleafWeb, file));
          // Its own imports resolve from where the copy sits.
          resource.createData.context = path.dirname(resource.createData.resource);
        }
      }),
    );
    // Only English is shipped; the app has no language switch.
    config.plugins.push(new webpack.ContextReplacementPlugin(/[\\/]services[\\/]web[\\/]locales$/, /^\.\/en\.json$/));
    // The app's one way in; tsc sees `ol-host/api.d.ts` instead (tsconfig paths).
    config.resolve.alias = {
      ...config.resolve.alias,
      "@overleaf-ide$": path.join(olHost, "mount.tsx"),
    };

    // Records which package copies the browser build holds, for
    // `npm run bundle:duplicates`; a production build drops module paths.
    if (!isServer && !dev) config.plugins.push(new ClientPackagesPlugin());

    if (!isServer) {
      config.resolve.alias = {
        ...config.resolve.alias,
        [path.resolve(__dirname, "src/backend/providers/postgres/wire-postgres-backend.ts")]:
          path.resolve(__dirname, "src/backend/providers/postgres/wire-postgres-backend.client.ts"),
        // The encoder runtime ships a Node backend built on native `.node`
        // binaries. Nothing in a browser can load those, and webpack cannot
        // parse them; the WASM backend is the one that runs here.
        "onnxruntime-node": false,
      };
    }
    // The encoder is only ever constructed inside a worker in the browser. On
    // the server the import must not be followed at all — resolving it drags in
    // platform-specific binaries for whatever machine did the build.
    if (isServer) {
      config.externals = [...(config.externals ?? []), "@huggingface/transformers"];
    }
    return config;
  },
};

export default withSerwist(withBundleAnalyzer(nextConfig));
