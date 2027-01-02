import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Experiment } from "@weaveforge/core";
import { experimentsToCsv, experimentsToLatex } from "../application/experiment-latex";

const runs: Experiment[] = [
  {
    id: "e1",
    name: "baseline_vae",
    status: "done",
    config: {},
    artifacts: [],
    hypothesis: "Standard beta=1",
    metrics: { val_loss: 0.42, accuracy: 0.871 },
    createdAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "e2",
    name: "disentangled_beta4",
    status: "done",
    config: {},
    artifacts: [],
    hypothesis: "Higher beta improves MIG",
    metrics: { val_loss: 0.34, accuracy: 0.912 },
    createdAt: "2026-01-02T00:00:00Z",
  },
];

describe("experiment runs LaTeX and CSV export", () => {
  it("renders a booktabs LaTeX table with bold best metrics and escaped underscores", () => {
    const tex = experimentsToLatex(runs, { caption: "Ablation results" });
    assert.match(tex, /\\begin\{tabular\}\{llrr\}/);
    assert.match(tex, /Run & Status & val\\_loss & accuracy \\\\/);
    assert.match(tex, /baseline\\_vae & done & 0\.42 & 0\.871 \\\\/);
    assert.match(tex, /disentangled\\_beta4 & done & \\textbf\{0\.34\} & \\textbf\{0\.912\} \\\\/);
    assert.match(tex, /\\caption\{Ablation results\}/);
  });

  it("renders RFC-4180 CSV with all metric columns", () => {
    const csv = experimentsToCsv(runs);
    const lines = csv.split("\n");
    assert.equal(lines[0], "Run,Status,Hypothesis,val_loss,accuracy");
    assert.equal(lines[2], "disentangled_beta4,done,Higher beta improves MIG,0.34,0.912");
  });
});
