#!/usr/bin/env node
/**
 * Builds the user help site from docs/using/*.md into docs/.site/ (not
 * committed). It reuses the app's own CSS, so every one of the app's themes is
 * a docs theme too; docs/plans/current/docs-map/design-set.md lists the only
 * elements it may use. Each page and each how-to shows the real app beside it:
 * the demo build (scripts/user-docs/build-demo-app.mjs) served at DOCS_DEMO_URL,
 * opened where scripts/user-docs/views.json says and walked through the steps
 * by site.js. Readers watch it; they cannot edit it.
 *
 *   node scripts/build-user-docs.mjs            frames the production demo
 *   node scripts/build-user-docs.mjs --local    frames http://127.0.0.1:4174/
 *   DOCS_DEMO_URL=... overrides both.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { marked } from "marked";

import { frontMatter } from "./lib/doc-freshness.mjs";
import { ROOT } from "./lib/repo-stats.mjs";
import {
  decorate,
  demoUrl,
  fasterWay,
  listItems,
  noteSteps,
  plainText,
  rawHtml,
  readMinutes,
  relatedStems,
  sections,
  slug,
  stripFrontMatter,
  stuckToDetails,
  tableFacts,
} from "./lib/user-docs.mjs";

const SRC = path.join(ROOT, "docs/using");
const OUT = path.join(ROOT, "docs/.site");
const fileHash = (p) => createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 8);
const SITE_CSS_V = fileHash(path.join(ROOT, "scripts/user-docs/site.css"));
const SITE_JS_V = fileHash(path.join(ROOT, "scripts/user-docs/site.js"));
const DEMO = demoUrl(process.env, process.argv.slice(2));
marked.use({ renderer: { html: ({ text }) => rawHtml(text) } });
// page -> { route, do, tasks: { <how-to id>: { route, do } } }: where its demo opens.
const VIEWS = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/user-docs/views.json"), "utf8"));
const [VIEW_W, VIEW_H] = [1280, 800];
const APP = path.join(ROOT, "apps/web/src/app");
const STYLES = ["base.css", "states.css", "cards.css", "markdown.css"];

const GROUPS = [
  ["Start here", ["getting-started", "desktop", "workspaces", "workspace-folder", "projects", "dashboard", "settings", "account"]],
  ["Your research", ["papers", "reader", "reading-lists", "review-queue", "citations-and-overleaf", "search", "graph", "tags"]],
  ["Writing", ["notes", "ink", "canvas", "paste", "wiki", "logbook", "reports", "experiments", "plan"]],
  ["Working together", ["sharing", "collaborative-editing", "organisations", "supervision", "git", "sync"]],
  ["App and data", ["integrations", "extensions", "ai-assistant", "release-notices"]],
];

const esc = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The picker shows the app's own theme names, in the app's order.
function themeOptions() {
  const source = fs.readFileSync(path.join(ROOT, "apps/web/src/lib/theme/theme.ts"), "utf8");
  return ["LIGHT", "DARK"].map((mode) => {
    const block = source.match(new RegExp(`${mode}_THEME_OPTIONS[^=]*=\\s*\\[([\\s\\S]*?)\\];`))[1];
    return [mode === "LIGHT" ? "Light" : "Dark", [...block.matchAll(/id: "([^"]+)", label: "([^"]+)"/g)].map((m) => [m[1], m[2]])];
  });
}

// Theme files in the app's cascade order (themes/index.css), then the shared styles.
function appCss() {
  const index = fs.readFileSync(path.join(APP, "themes/index.css"), "utf8");
  const themes = [...index.matchAll(/@import "\.\/([^"]+)"/g)].map((m) => `themes/${m[1]}`);
  return [...themes, ...STYLES.map((file) => `styles/${file}`)];
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

const pages = fs
  .readdirSync(SRC)
  .filter((name) => name.endsWith(".md"))
  .sort()
  .map((name) => {
    const stem = name.slice(0, -3);
    const raw = fs.readFileSync(path.join(SRC, name), "utf8");
    const html = decorate(marked.parse(stripFrontMatter(raw)));
    const title = plainText(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? stem);
    const intro = plainText(html.match(/<p>([\s\S]*?)<\/p>/)?.[1] ?? "");
    const tasks = [...html.matchAll(/<h3 id="([^"]+)">([\s\S]*?)<\/h3>/g)].map((m) => [m[1], plainText(m[2])]);
    return { stem, html, title, intro, tasks, checked: frontMatter(raw)?.checked ?? "" };
  });

const byStem = new Map(pages.map((page) => [page.stem, page]));
const listed = new Set(GROUPS.flatMap(([, stems]) => stems));
const groups = [...GROUPS, ["More", pages.map((p) => p.stem).filter((stem) => !listed.has(stem))]]
  .map(([name, stems]) => [name, stems.filter((stem) => byStem.has(stem))])
  .filter(([, stems]) => stems.length > 0);
const themes = themeOptions();
const themeIds = themes.flatMap(([, list]) => list.map(([id]) => id));
const css = appCss();


const ISSUES = "https://github.com/Satwik-Miyyapuram/weaveforge/issues/new";

function shell({ stem, title, main, home = false, split = false }) {
  const tree = groups
    .map(([name, stems]) => {
      const links = stems.map((s) => `<a href="${s}.html"${s === stem ? ' aria-current="page"' : ""}>${esc(byStem.get(s).title)}</a>`);
      return `<p class="docs-hand">${name}</p>\n${links.join("\n")}`;
    })
    .join("\n");
  const picker = themes
    .map(([label, list]) => `<optgroup label="${label}">${list.map(([id, name]) => `<option value="${id}">${esc(name)}</option>`).join("")}</optgroup>`)
    .join("");
  // Set the theme before first paint, so a dark reader never sees a light flash.
  const noFlash = `try{var t=localStorage.getItem("wf-docs-theme");document.documentElement.dataset.theme=${JSON.stringify(themeIds)}.indexOf(t)>=0?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch(e){}`;
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · WeaveForge help</title>
<script>${noFlash}</script>
${css.map((file) => `<link rel="stylesheet" href="app/${file}">`).join("\n")}
<link rel="stylesheet" href="site.css?v=${SITE_CSS_V}">
</head>
<body class="docs${home ? " docs-home" : ""}" data-page="${stem}">
<header class="docs-wrap docs-top">
<button class="docs-menu" aria-label="All topics" aria-expanded="false" data-docs-menu><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg></button>
<a class="docs-brand" href="https://www.weaveforge.org/"><span class="docs-logo"><svg width="22" height="22" viewBox="120 105 272 324" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M230 125H194a54 54 0 0 0-54 54v176a54 54 0 0 0 54 54h124a54 54 0 0 0 54-54v-90" stroke-width="28"/><path d="M264 125v90l92-76M264 215l108 14" stroke-width="16"/><circle cx="264" cy="125" r="25" fill="currentColor" stroke="none"/><circle cx="264" cy="215" r="25" fill="currentColor" stroke="none"/><circle cx="372" cy="229" r="25" fill="currentColor" stroke="none"/><circle cx="356" cy="139" r="27" fill="var(--accent)" stroke-width="14"/></svg></span>WeaveForge</a>
<nav class="docs-topnav"><a href="https://www.weaveforge.org/">Home</a><a href="index.html"${home ? ' aria-current="page"' : ""}>Docs</a><a href="getting-started.html"${stem === "getting-started" ? ' aria-current="page"' : ""}>Start here</a><a href="index.html#stages">I want to…</a></nav>
<button class="docs-search docs-sketchy" data-docs-search>Look something up <kbd>Ctrl K</kbd></button>
<select class="wf-select docs-theme" data-docs-theme aria-label="Theme">${picker}</select>
<a class="docs-repo" href="https://github.com/Satwik-Miyyapuram/weaveforge" aria-label="WeaveForge on GitHub" title="GitHub"><svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg></a>
<a class="docs-cta" href="https://app.weaveforge.org">Open the app</a>
</header>
<div class="docs-backdrop" data-docs-backdrop hidden></div>
<nav class="docs-tree docs-sheet" aria-label="All topics" aria-hidden="true" inert>
${tree}
</nav>
<main class="docs-wrap${home ? "" : split ? " docs-page docs-page--split" : " docs-page"}">
${main}
</main>
<footer class="docs-foot"><div class="docs-wrap"><a href="index.html#stages">All topics</a><a href="release-notices.html">What's new</a><a href="${ISSUES}">Report a problem with the docs</a></div></footer>
<dialog class="docs-palette" data-docs-palette aria-label="Search help">
<div class="docs-palette-box"><input data-docs-palette-input placeholder="Search help" aria-label="Search help" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="docs-palette-list"><ul id="docs-palette-list" data-docs-palette-list role="listbox"></ul></div>
</dialog>
<script src="search-index.js?v=${SITE_JS_V}"></script>
<script src="site.js?v=${SITE_JS_V}"></script>
</body>
</html>
`;
}

const card = (title, body) => `<div class="docs-card"><b class="docs-hand">${title}</b>${body}</div>`;

// The notebook's right margin: a hand note, the short cards, and "Did this help?".
function margin(page, parts, viewed) {
  const how = parts.find((p) => p.id === "how-to");
  const psst = viewed
    ? `<p class="docs-note">psst, click a step and the app beside it shows you where.</p>`
    : `<p class="docs-note">psst, ${page.tasks.length ? "pick a how-to:" : "it's a short one."}</p>`;
  const toc = !viewed && how && page.tasks.length ? `<nav class="docs-toc" aria-label="On this page">${page.tasks.map(([id, text]) => `<a href="#${id}">${esc(text)}</a>`).join("")}</nav>` : "";
  const faster = fasterWay(plainText(page.html));
  const known = parts.find((p) => p.id === "good-to-know");
  const facts = known
    ? listItems(known.body).slice(0, 4)
    : tableFacts(parts.find((p) => p.id === "reference")?.body ?? "", 4).map(([k, v]) => `${esc(k)}: ${esc(v)}`);
  const vote = `<div class="docs-note docs-note--tilt docs-vote" data-docs-vote>Did this help? <button class="docs-sketchy" data-vote="yes">yes</button><button class="docs-sketchy" data-vote="no">not really</button>
<span data-vote-yes hidden>Thanks! Glad it did.</span><span data-vote-no hidden>Sorry. <a href="${ISSUES}">Tell us what was missing</a>.</span></div>`;
  return `<aside class="docs-margin">
${psst}${toc}
${faster ? card("Faster way", `<p>${esc(faster)}</p>`) : ""}
${facts.length ? card("Good to know", `<ul>${facts.map((f) => `<li>${f}</li>`).join("")}</ul>`) : ""}
${vote}
</aside>`;
}

// Interactive floating demo dock: one live, clickable read-only sandbox per page
// that stays beside the reader as they scroll through the steps.
function demoDock(start, title) {
  const src = new URL(start.route, DEMO).href;
  return `<aside class="docs-demo-dock" aria-label="Interactive demo">
<div class="docs-demo-card">
  <div class="docs-demo-bar">
    <span class="docs-demo-label"><span class="docs-demo-dot" aria-hidden="true"></span>Live demo · read-only sandbox</span>
    <div class="docs-demo-actions">
      <button type="button" class="docs-demo-btn" data-docs-demo-reset>Reset</button>
      <a class="docs-demo-btn" href="${esc(src)}" target="_blank" rel="noopener noreferrer">Open full ↗</a>
    </div>
  </div>
  <div class="docs-view-frame docs-view-frame--live" style="aspect-ratio:${VIEW_W}/${VIEW_H}">
    <iframe data-src="${esc(src)}" data-docs-do="${esc(JSON.stringify(start.do ?? []))}" title="${esc(title)}" loading="lazy" style="width:${VIEW_W}px;height:${VIEW_H}px"></iframe>
  </div>
</div>
</aside>`;
}

// Keep numbered how-to steps clean and static while the reader tries them in the floating demo.
function staticSteps(html) {
  return html.replace(/<ol class="docs-steps"/g, '<ol class="docs-steps docs-steps--static"');
}

function pageHtml(page) {
  const [groupName, group] = groups.find(([, stems]) => stems.includes(page.stem));
  const { head, parts } = sections(page.html);
  const view = VIEWS[page.stem];
  const minutes = readMinutes(plainText(page.html));
  const chips = [
    page.tasks.length ? `${page.tasks.length} how-to${page.tasks.length === 1 ? "" : "s"}` : "",
    `${minutes} min read`,
    page.checked ? `Checked ${page.checked}` : "",
  ].filter(Boolean);
  const top = head
    .replace(/<p>/, '<p class="docs-promise">')
    .replace(/(<p class="docs-promise">[\s\S]*?<\/p>)/, `$1\n<p class="docs-chips">${chips.map((c) => `<span>${c}</span>`).join("")}</p>`);
  const body = parts
    .filter((p) => p.id !== "related" && p.id !== "good-to-know")
    .map((p) => {
      const how = p.id === "how-to" && noteSteps(p.body);
      const inner = how ? staticSteps(how) : p.id === "stuck" ? stuckToDetails(p.body) : p.body;
      return `<h2 id="${p.id}">${esc(p.title)}</h2>\n${inner}`;
    })
    .join("");
  const related = relatedStems(parts.find((p) => p.id === "related")?.body ?? "").filter((s) => byStem.has(s) && s !== page.stem);
  const next = (related.length ? related : group.filter((s) => s !== page.stem)).slice(0, 4);
  const crumb = `<p class="docs-crumb"><a href="index.html">Notebook</a> › <a href="index.html#${slug(groupName)}">${groupName}</a></p>\n`;
  const upNext = next.length
    ? `<h2 id="up-next">Up next</h2>\n<nav class="docs-next" aria-label="Up next">${next.map((s) => `<a class="docs-sketchy" href="${s}.html">→ ${esc(byStem.get(s).title)}</a>`).join("")}</nav>`
    : "";
  const aside = view ? demoDock(view, `${page.title} in WeaveForge`) : margin(page, parts, false);
  const extraMargin = view ? `<div class="docs-page-notes">${margin(page, parts, false)}</div>` : "";
  const main = `<div class="docs-page-left"><article class="docs-sheet docs-md markdown">
${crumb}${top}${body}${upNext}
</article>${extraMargin}</div>
${aside}`;
  return shell({ stem: page.stem, title: page.title, main, split: Boolean(view) });
}

// What each part of the notebook is for, in the reader's words, plus a margin note.
const STAGE_LINES = {
  "Start here": "do this first",
  "Your research": "most people's first stop",
  Writing: "think, write, log",
  "Working together": "share with your group",
  "App and data": "connect and extend",
};

function stage([name, stems], i) {
  const rows = stems.map((s) => {
    const page = byStem.get(s);
    const n = page.tasks.length ? `<small>${page.tasks.length} how-to${page.tasks.length === 1 ? "" : "s"}</small>` : "";
    return `<li><a href="${s}.html">${esc(page.title)}</a>${n}</li>`;
  });
  const note = STAGE_LINES[name] ? ` <small class="docs-hand">${STAGE_LINES[name]}</small>` : "";
  return `<section class="docs-sheet docs-stage${i % 2 ? " docs-tilt-r" : " docs-tilt-l"}" id="${slug(name)}">\n<h2>${name}${note}</h2>\n<ul>${rows.join("")}</ul>\n</section>`;
}

const DOORS = [
  ["getting-started", "Start from zero"],
  ["sync", "Move between devices"],
  ["search", "Find anything"],
  ["release-notices", "What changed"],
];

function homeHtml() {
  const howtos = pages.reduce((n, p) => n + p.tasks.length, 0);
  const hero = `<section class="docs-hero">
<div>
<p class="docs-hand docs-kicker">Day 1 of your PhD, probably.</p>
<h1>Your research, <span class="docs-mark">one page at a time.</span></h1>
<p class="docs-promise">The notebook we wish we had: how to read, write and keep track of your research in WeaveForge, with notes in the margins.</p>
</div>
<div class="docs-pic">
<div class="docs-taped docs-index-card">
<p class="docs-hand">How this notebook works</p>
<ol class="docs-steps docs-steps--static">
<li class="docs-step">Pick a sheet below, or press <kbd>Ctrl K</kbd>.</li>
<li class="docs-step">Keep WeaveForge open and follow the numbered steps.</li>
<li class="docs-step">Stuck? Open the questions at the bottom of the page.</li>
</ol>
</div>
<svg class="docs-arrow" viewBox="0 0 60 60" width="60" height="60" aria-hidden="true"><path d="M40 4 C50 30 30 46 24 56" /><path d="M16 48 L24 56 L30 46" /></svg>
<span class="docs-note docs-pic-note">${pages.length} pages, ${howtos} how-tos</span>
</div>
</section>`;
  const doors = DOORS.filter(([s]) => byStem.has(s)).map(([s, text]) => `<a class="docs-sketchy" href="${s}.html">${text}</a>`);
  const main = `${hero}
<h2 class="docs-sec" id="stages">I want to… <small class="docs-hand">(pick where you are)</small></h2>
<div class="docs-stages">
${groups.map(stage).join("\n")}
</div>
<h2 class="docs-sec">Other ways in</h2>
<nav class="docs-doors" aria-label="Other ways in">${doors.join("")}</nav>`;
  return shell({ stem: "index", title: "Home", main, home: true });
}

// One entry per page and per h2/h3, for the Ctrl K palette.
function searchIndex() {
  const entries = [];
  for (const page of pages) {
    entries.push({ title: page.title, href: `${page.stem}.html`, section: "", text: page.intro.slice(0, 200) });
    for (const m of page.html.matchAll(/<h[23] id="([^"]+)">([\s\S]*?)<\/h[23]>([\s\S]*?)(?=<h[1-3][ >]|$)/g)) {
      entries.push({ title: plainText(m[2]), href: `${page.stem}.html#${m[1]}`, section: page.title, text: plainText(m[3]).slice(0, 200) });
    }
  }
  return `window.DOCS_INDEX = ${JSON.stringify(entries)};\n`;
}

fs.mkdirSync(OUT, { recursive: true });
for (const file of css) copy(path.join(APP, file), path.join(OUT, "app", file));
for (const file of ["site.css", "site.js"]) copy(path.join(ROOT, "scripts/user-docs", file), path.join(OUT, file));
for (const page of pages) fs.writeFileSync(path.join(OUT, `${page.stem}.html`), pageHtml(page));
fs.writeFileSync(path.join(OUT, "index.html"), homeHtml());
fs.writeFileSync(path.join(OUT, "search-index.js"), searchIndex());
console.log(`user-docs: ${pages.length} pages and the home page in ${path.relative(ROOT, OUT)}`);
