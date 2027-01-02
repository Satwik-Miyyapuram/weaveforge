#!/usr/bin/env node
/**
 * Generate the static built-in registry used by the web bundle.
 * Run through `npm run generate:deployment` before build/dev.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import userConfig from "../weaveforge.config.ts";
import { readAiToolNames } from "./lib/ai-tool-names.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, "apps/web/src/deployment/generated-registry.ts");
const SCREENS_OUTPUT = join(ROOT, "apps/web/src/deployment/generated-screens.ts");

const features = [
  ["dashboard", "@/features/dashboard/module", "dashboardModule", false],
  ["papers", "@/features/papers/module", "papersModule", false],
  ["vault", "@/features/vault/module", "vaultModule", false],
  ["graph", "@/features/relations/module", "graphModule", false],
  ["wiki", "@/features/wiki/module", "wikiModule", false],
  ["editor-workspace", "@/features/editor-workspace/module", "editorWorkspaceModule", false],
  ["reading-lists", "@/features/reading-lists/module", "readingListsModule", false],
  ["experiments", "@/features/experiments/module", "experimentsModule", false],
  ["git", "@/features/sync/module", "gitModule", false],
  ["plan", "@/features/plan/module", "planModule", false],
  ["logbook", "@/features/logbook/module", "logbookModule", false],
  ["report", "@/features/report/module", "reportModule", false],
  ["settings", "@/features/settings/module", "settingsModule", true],
  ["sharing", "@/features/sharing/module", "sharingModule", true],
  ["org", "@/features/org/module", "orgModule", true],
];

const integrations = [
  ["zotero", "@/integrations/manifests/zotero", "zoteroBibliographyManifest"],
  ["semantic-scholar", "@/integrations/manifests/semantic-scholar", "semanticScholarCitationManifest"],
  ["mattermost", "@/integrations/manifests/mattermost", "mattermostNotificationManifest"],
  ["gitlab-log-sync", "@/integrations/manifests/gitlab-log", "gitlabLogSyncManifest"],
  ["github", "@/integrations/manifests/git-read", "githubGitReadManifest"],
  ["gitlab", "@/integrations/manifests/git-read", "gitlabGitReadManifest"],
];

const mcpTools = readAiToolNames(ROOT);

const routeComponents = {
  dashboard: ["/dashboard", "@/features/dashboard", "DashboardScreen", "DashboardScreen"],
  papers: ["/papers", "@/features/papers", "PapersScreen", "PapersScreen"],
  vault: ["/notes", "@/features/vault/ui/vault-screen/vault-screen", "VaultScreen", "VaultScreen"],
  wiki: ["/wiki", "@/features/wiki", "WikiScreen", "WikiScreen"],
  graph: ["/graph", "@/features/relations/ui/graph-screen", "GraphScreen", "GraphScreen"],
  "reading-lists": ["/lists", "@/features/reading-lists", "ListsScreen", "ListsScreen"],
  experiments: ["/experiments", "@/features/experiments", "ExperimentsScreen", "ExperimentsScreen"],
  git: ["/git", "@/features/sync/ui/git-screen", "GitScreen", "GitScreen"],
  plan: ["/plan", "@/features/plan/ui/plan-screen", "PlanScreen", "PlanScreen"],
  logbook: ["/log", "@/features/logbook", "LogbookScreen", "LogbookScreen"],
  report: [
    ["/report", "@/features/report", "ReportScreen", "ReportScreen"],
    ["/report/overleaf", "@/features/report", "ReportOverleafScreen", "ReportOverleafScreen"],
  ],
  settings: ["/settings", "@/features/settings", "SettingsScreen", "SettingsScreen"],
  sharing: ["/shared", "@/features/sharing/ui/shared-with-me-screen", "SharedWithMeScreen", "SharedWithMeScreen"],
  org: ["/supervision", "@/features/org", "SupervisionScreen", "SupervisionScreen"],
};

/**
 * Routes whose screen stays mounted behind the others (apps/web/src/app/keep-alive.tsx),
 * with the name their error screen uses. The main tabs; the provider keeps only
 * the last two shown, so the rest are unmounted as they fall out. Not the
 * reader, workspace or editor screens, which own heavy resources.
 */
const keptRoutes = new Map([
  ["/papers", "Papers"],
  ["/dashboard", "Dashboard"],
  ["/notes", "Notes"],
  ["/graph", "Graph"],
  ["/log", "Logbook"],
  ["/plan", "Plan"],
  ["/experiments", "Experiments"],
  ["/lists", "Reading lists"],
]);

const AI_REVIEW_ROUTE = ["/ai-review", "@/features/ai-assistant/ui/ai-proposal-review-screen", "AiProposalReviewScreen", "AiProposalReviewScreen"];
const routesOf = (entry) => (Array.isArray(entry[0]) ? entry : [entry]);

/**
 * Every page this script may write, derived from the routes above so a route
 * is named once. Unselected ones are listed too, so a stale generated page is
 * deleted when its feature is turned off.
 */
const generatedRoutePaths = [...Object.values(routeComponents).flatMap(routesOf), AI_REVIEW_ROUTE].map(([path]) => path);
const routePageFile = (routePath) => `apps/web/src/app${routePath}/page.tsx`;

function select(entries, allowlist, label) {
  if (allowlist === undefined) return entries;
  const known = new Set(entries.map(([id]) => id));
  const unknown = allowlist.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`Unknown ${label} id(s): ${unknown.join(", ")}`);
  return entries.filter(([id]) => allowlist.includes(id));
}

const selectedFeatures = select(features, userConfig.builtins?.features, "feature");
const selectedIntegrations = select(integrations, userConfig.builtins?.integrations, "integration");
const mcpEnabled = userConfig.mcp?.enabled !== false;
const selectedMcpTools = select(mcpTools.map((id) => [id]), userConfig.mcp?.tools, "MCP tool").map(([id]) => id);

const importsBySource = new Map();
for (const [, source, name] of [...selectedFeatures, ...selectedIntegrations]) {
  let names = importsBySource.get(source);
  if (!names) {
    names = [];
    importsBySource.set(source, names);
  }
  if (!names.includes(name)) names.push(name);
}

const importLines = [...importsBySource.entries()]
  .map(([source, names]) => `import { ${names.join(", ")} } from "${source}";`)
  .join("\n");
const mcpImport = mcpEnabled
  ? `import { createAiProposalExecutors } from "@/features/ai-assistant/application/parts";`
  : "";
const mainNames = selectedFeatures.filter((entry) => !entry[3]).map((entry) => entry[2]);
const shellNames = selectedFeatures.filter((entry) => entry[3]).map((entry) => entry[2]);
const manifestNames = selectedIntegrations.map((entry) => entry[2]);
const selectedRoutes = selectedFeatures.flatMap(([id]) => {
  const entry = routeComponents[id];
  if (!entry) return [];
  return routesOf(entry);
});
if (mcpEnabled) selectedRoutes.push(AI_REVIEW_ROUTE);
const featureIds = selectedFeatures.map(([id]) => JSON.stringify(id));
const integrationIds = selectedIntegrations.map(([id]) => JSON.stringify(id));

const output = `// AUTO-GENERATED by scripts/generate-deployment-registry.mjs — do not edit.\n${importLines}${mcpImport ? `\n${mcpImport}` : ""}\n\nexport const GENERATED_BUILTIN_FEATURE_IDS = [${featureIds.join(", ")}] as const;\nexport const GENERATED_BUILTIN_INTEGRATION_IDS = [${integrationIds.join(", ")}] as const;\nexport const GENERATED_BUILTIN_MODULES = [${mainNames.join(", ")}] as const;\nexport const GENERATED_BUILTIN_SHELL_MODULES = [${shellNames.join(", ")}] as const;\nexport const GENERATED_BUILTIN_INTEGRATION_MANIFESTS = [${manifestNames.join(", ")}] as const;\nexport const GENERATED_MCP_ENABLED = ${mcpEnabled} as const;\nexport const GENERATED_MCP_TOOL_NAMES = [${selectedMcpTools.map((name) => JSON.stringify(name)).join(", ")}] as const;\nexport const GENERATED_MCP_PROPOSAL_EXECUTOR_FACTORY = ${mcpEnabled ? "createAiProposalExecutors" : "null"};\n`;

const selectedRoutePaths = new Set(selectedRoutes.map(([path]) => path));
for (const routePath of generatedRoutePaths) {
  const target = join(ROOT, routePageFile(routePath));
  if (selectedRoutePaths.has(routePath)) {
    // Each page imports only its own screen. Routing through a shared map put
    // every screen in one chunk, so each route shipped all of them.
    const route = selectedRoutes.find(([path]) => path === routePath);
    const [, source, exportName] = route;
    // Static, not next/dynamic. The page is already its own entry point, so
    // importing one screen here splits the bundle just as well — while a
    // dynamic import cannot be requested until the screen renders, which the
    // shell's gates block. That produced a third JS wave starting 2.2s into
    // the load, after every gate had already resolved.
    const keptScope = keptRoutes.get(routePath);
    const body = keptScope
      ? `  return (\n    <KeepAliveRoute path=${JSON.stringify(routePath)} scope=${JSON.stringify(keptScope)}>\n      <${exportName} />\n    </KeepAliveRoute>\n  );\n`
      : `  return <${exportName} />;\n`;
    writeIfChanged(
      target,
      `// AUTO-GENERATED by scripts/generate-deployment-registry.mjs — do not edit.\n` +
        `"use client";\n\n` +
        (keptScope ? `import { KeepAliveRoute } from "@/app/keep-alive";\n` : "") +
        `import { ${exportName} } from ${JSON.stringify(source)};\n\n` +
        `export default function GeneratedRoutePage() {\n${body}}\n`,
    );
  } else if (existsSync(target) && readFileForRouteMarker(target)) {
    unlinkSync(target);
  }
}

// Each selected module's main screen, loaded on demand, for the combined
// views (apps/web/src/app/view/page.tsx). Settings has its own entry.
const screenLines = selectedFeatures.flatMap(([id]) => {
  const entry = routeComponents[id];
  if (!entry || id === "settings") return [];
  const [, source, exportName] = routesOf(entry)[0];
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportName)) {
    throw new Error(`Invalid exportName: ${exportName}`);
  }
  return [`  ${JSON.stringify(id)}: () => import(${JSON.stringify(source)}).then((m) => m[${JSON.stringify(exportName)}]),`];
});
writeIfChanged(
  SCREENS_OUTPUT,
  `// AUTO-GENERATED by scripts/generate-deployment-registry.mjs — do not edit.\n` +
    `import type { ComponentType } from "react";\n\n` +
    `export const GENERATED_MODULE_SCREENS: Readonly<Record<string, () => Promise<ComponentType>>> = {\n${screenLines.join("\n")}\n};\n`,
);

writeIfChanged(OUTPUT, output);
console.log(`Generated ${OUTPUT}`);

function writeIfChanged(file, content) {
  if (existsSync(file)) {
    try {
      if (readFileSync(file, "utf8") === content) return false;
    } catch {
      // Rewrite if unreadable.
    }
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
  return true;
}

function readFileForRouteMarker(path) {
  try { return readFileSync(path, "utf8").includes("AUTO-GENERATED by scripts/generate-deployment-registry.mjs"); }
  catch { return false; }
}
