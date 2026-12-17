// UI memory budget from .agents/ui-layers.md: composited layers, renderer tile memory, GPU shared images and total private bytes (idle and peak), with tile and GPU budgets at dpr 1.5 scaled by dpr. Pure; scripts/perf/budget.mjs feeds it live Dev numbers.

export const UI_BUDGET = { readerLayers: 6, otherLayers: 8, tileMB: 40, readerTileMB: 55, gpuMB: 50, idlePrivateMB: 300, peakPrivateMB: 500, dpr: 1.5 };

const round1 = (n) => Math.round(n * 10) / 10;

/** Tile and GPU memory grow with pixel count, so the dpr 1.5 budgets scale by (dpr / 1.5)². */
export const dprScale = (dpr) => (dpr / UI_BUDGET.dpr) ** 2;

/** The composited-layer budget for a route: the reader gets fewer than every other screen. */
export const maxLayers = (path) => (path.startsWith("/reader") ? UI_BUDGET.readerLayers : UI_BUDGET.otherLayers);

/** Every budget the numbers break, as one line each; [] when all hold. */
export function checkUiBudget({ path, layerCount, report, idle = false, dpr = UI_BUDGET.dpr }) {
  const failures = [];
  const max = maxLayers(path);
  const scale = dprScale(dpr);
  const tileMax = round1((path.startsWith("/reader") ? UI_BUDGET.readerTileMB : UI_BUDGET.tileMB) * scale);
  const gpuMax = round1(UI_BUDGET.gpuMB * scale);
  if (layerCount > max) failures.push(`layers ${layerCount} > ${max} on ${path}`);

  if (!report.allocators) {
    failures.push("no allocator dump (run memory.mjs with --dump)");
  } else {
    const tile = round1(
      report.allocators
        .filter((a) => /renderer/i.test(a.process))
        .reduce((sum, a) => sum + (a.allocatorsMB["cc/tile_memory"] ?? 0), 0),
    );
    if (tile >= tileMax) failures.push(`cc/tile_memory ${tile} MB >= ${tileMax} MB`);

    const gpu = round1(
      report.allocators
        .filter((a) => /gpu/i.test(a.process))
        .reduce((sum, a) => sum + (a.allocatorsMB["gpu/shared_images"] ?? 0), 0),
    );
    if (gpu >= gpuMax) failures.push(`gpu/shared_images ${gpu} MB >= ${gpuMax} MB`);
  }

  // Total private bytes of every app process; postgres is not the app and the tracing service exists only for the CDP dump.
  const priv = round1(
    Object.entries(report.processes ?? {})
      .filter(([name]) => name !== "postgres" && name !== "tracing.mojom.TracingService")
      .reduce((sum, [, p]) => sum + (p.privateMB ?? 0), 0),
  );
  if (idle && priv >= UI_BUDGET.idlePrivateMB) failures.push(`idle private ${priv} MB >= ${UI_BUDGET.idlePrivateMB} MB`);
  if (!idle && priv >= UI_BUDGET.peakPrivateMB) failures.push(`private ${priv} MB >= ${UI_BUDGET.peakPrivateMB} MB`);
  return failures;
}
