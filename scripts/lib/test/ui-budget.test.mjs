import assert from "node:assert/strict";
import { test } from "node:test";

import { checkUiBudget, dprScale, maxLayers } from "../ui-budget.mjs";

const report = (over) => ({
  processes: {
    renderer: { privateMB: 120, workingSetMB: 120 },
    gpu: { privateMB: 60, workingSetMB: 60 },
    shell: { privateMB: 20, workingSetMB: 20 },
    postgres: { privateMB: 500, workingSetMB: 500 },
    "tracing.mojom.TracingService": { workingSetMB: 60, privateMB: 12 },
  },
  allocators: [
    { process: "Renderer", allocatorsMB: { "cc/tile_memory": 20 } },
    { process: "GPU Process", allocatorsMB: { "gpu/shared_images": 40 } },
  ],
  ...over,
});

test("a reader with 6 layers and a passing report has no failures", () => {
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: report(), idle: false }), []);
});

test("a reader with 7 layers fails the reader layer budget", () => {
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 7, report: report(), idle: false }), [
    "layers 7 > 6 on /reader/",
  ]);
});

test("other routes allow 8 layers", () => {
  assert.deepEqual(checkUiBudget({ path: "/papers/", layerCount: 7, report: report(), idle: false }), []);
  assert.deepEqual(checkUiBudget({ path: "/papers/", layerCount: 9, report: report(), idle: false }), [
    "layers 9 > 8 on /papers/",
  ]);
});

test("tile memory sums every Renderer process and fails at 40 MB on other screens", () => {
  const r = report({
    allocators: [
      { process: "Renderer", allocatorsMB: { "cc/tile_memory": 21 } },
      { process: "Renderer", allocatorsMB: { "cc/tile_memory": 21 } },
    ],
  });
  assert.deepEqual(checkUiBudget({ path: "/papers/", layerCount: 6, report: r, idle: false }), [
    "cc/tile_memory 42 MB >= 40 MB",
  ]);
});

test("gpu shared images fails at exactly 50 MB", () => {
  const r = report({
    allocators: [
      { process: "Renderer", allocatorsMB: { "cc/tile_memory": 20 } },
      { process: "GPU Process", allocatorsMB: { "gpu/shared_images": 50 } },
    ],
  });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: r, idle: false }), [
    "gpu/shared_images 50 MB >= 50 MB",
  ]);
});

test("idle false checks private bytes against the 500 MB peak budget, not working set", () => {
  const under = report({
    processes: { renderer: { privateMB: 420, workingSetMB: 900 }, gpu: { privateMB: 60, workingSetMB: 60 } },
  });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: under, idle: false }), []);
  const over = report({
    processes: { renderer: { privateMB: 900, workingSetMB: 100 }, gpu: { privateMB: 60 }, postgres: { privateMB: 500 } },
  });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: over, idle: false }), [
    "private 960 MB >= 500 MB",
  ]);
});

test("idle sums private bytes of every process except postgres and the tracing service", () => {
  // Default report: 120 + 60 + 20 = 200 without tracing (12 more with it), so it passes only if tracing is left out.
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: report(), idle: true }), []);
  const r = report({
    processes: {
      renderer: { privateMB: 220, workingSetMB: 50 },
      gpu: { privateMB: 60, workingSetMB: 20 },
      shell: { privateMB: 20, workingSetMB: 10 },
      postgres: { privateMB: 500, workingSetMB: 500 },
      "tracing.mojom.TracingService": { workingSetMB: 60, privateMB: 120 },
    },
  });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: r, idle: true }), [
    "idle private 300 MB >= 300 MB",
  ]);
});

test("a process without private bytes counts as 0", () => {
  const r = report({ processes: { renderer: { workingSetMB: 900 }, gpu: { privateMB: 60 } } });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: r, idle: true }), []);
});

test("a report without an allocator dump says so", () => {
  assert.deepEqual(
    checkUiBudget({ path: "/reader/", layerCount: 6, report: report({ allocators: undefined }), idle: false }),
    ["no allocator dump (run memory.mjs with --dump)"],
  );
});

test("several failures come back in order: layers, tile, gpu, idle", () => {
  const r = report({
    processes: {
      renderer: { workingSetMB: 220, privateMB: 220 },
      gpu: { workingSetMB: 60, privateMB: 60 },
      shell: { workingSetMB: 20, privateMB: 20 },
    },
    allocators: [
      { process: "Renderer", allocatorsMB: { "cc/tile_memory": 60 } },
      { process: "GPU Process", allocatorsMB: { "gpu/shared_images": 60 } },
    ],
  });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 7, report: r, idle: true }), [
    "layers 7 > 6 on /reader/",
    "cc/tile_memory 60 MB >= 55 MB",
    "gpu/shared_images 60 MB >= 50 MB",
    "idle private 300 MB >= 300 MB",
  ]);
});

test("maxLayers gives the reader 6 and every other route 8", () => {
  assert.equal(maxLayers("/reader"), 6);
  assert.equal(maxLayers("/reader/"), 6);
  assert.equal(maxLayers("/workspace"), 8);
  assert.equal(maxLayers("/"), 8);
});

test("the reader tile budget is 55 MB", () => {
  const tiles = (tile) =>
    report({
      allocators: [
        { process: "Renderer", allocatorsMB: { "cc/tile_memory": tile } },
        { process: "GPU Process", allocatorsMB: { "gpu/shared_images": 40 } },
      ],
    });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: tiles(50), idle: false }), []);
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: tiles(56), idle: false }), [
    "cc/tile_memory 56 MB >= 55 MB",
  ]);
});

test("dpr 2 scales tile and gpu budgets by (2/1.5)²", () => {
  const r = (tile, gpu) =>
    report({
      allocators: [
        { process: "Renderer", allocatorsMB: { "cc/tile_memory": tile } },
        { process: "GPU Process", allocatorsMB: { "gpu/shared_images": gpu } },
      ],
    });
  assert.deepEqual(checkUiBudget({ path: "/papers/", layerCount: 6, report: r(70, 80), idle: false, dpr: 2 }), []);
  assert.deepEqual(checkUiBudget({ path: "/papers/", layerCount: 6, report: r(72, 89), idle: false, dpr: 2 }), [
    "cc/tile_memory 72 MB >= 71.1 MB",
    "gpu/shared_images 89 MB >= 88.9 MB",
  ]);
});

test("dpr 2 reader tile budget is 97.8 MB", () => {
  const r = report({
    allocators: [
      { process: "Renderer", allocatorsMB: { "cc/tile_memory": 92 } },
      { process: "GPU Process", allocatorsMB: { "gpu/shared_images": 40 } },
    ],
  });
  assert.deepEqual(checkUiBudget({ path: "/reader/", layerCount: 6, report: r, idle: false, dpr: 2 }), []);
});

test("dprScale is 1 at dpr 1.5", () => {
  assert.equal(dprScale(1.5), 1);
  assert.equal(Math.round(dprScale(2) * 1000) / 1000, 1.778);
});
