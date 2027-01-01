import type { Experiment } from "@weaveforge/core";

function escapeLatex(s: string): string {
  return s
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/&/g, "\\&")
    .replace(/%/g, "\\%")
    .replace(/\$/g, "\\$")
    .replace(/#/g, "\\#")
    .replace(/_/g, "\\_")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}");
}

function defaultLowerIsBetter(metric: string): boolean {
  return /(loss|err|error|mse|mae|rmse|perplexity|ppl|fid|latency|time|cost)/i.test(metric);
}

function asNum(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function formatCell(v: unknown): string {
  if (v === undefined || v === null || v === "") return "--";
  if (typeof v === "number") {
    if (Number.isInteger(v)) return String(v);
    return Number(v.toFixed(4)).toString();
  }
  return String(v);
}

/** Collects the union of metric keys across experiments in stable order. */
export function collectExperimentMetricKeys(experiments: readonly Experiment[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const exp of experiments) {
    if (!exp.metrics) continue;
    for (const k of Object.keys(exp.metrics)) {
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  }
  return keys;
}

/**
 * Formats experiment runs as a publication-ready LaTeX `booktabs` table,
 * bolding (`\textbf{...}`) the best value in each numeric metric column.
 */
export function experimentsToLatex(
  experiments: readonly Experiment[],
  opts?: {
    isLowerBetter?: (metric: string) => boolean;
    caption?: string;
    label?: string;
  },
): string {
  const metricKeys = collectExperimentMetricKeys(experiments);
  const isLower = opts?.isLowerBetter ?? defaultLowerIsBetter;

  // Find best numeric value per metric column (only bold when >= 2 runs have a value)
  const bestValue = new Map<string, number>();
  for (const k of metricKeys) {
    const nums = experiments
      .map((e) => asNum(e.metrics?.[k]))
      .filter((n): n is number => n !== null);
    if (nums.length < 2) continue;
    const lower = isLower(k);
    bestValue.set(k, lower ? Math.min(...nums) : Math.max(...nums));
  }

  const colSpec = `ll${"r".repeat(metricKeys.length)}`;
  const headers = ["Run", "Status", ...metricKeys].map(escapeLatex).join(" & ");
  const rows = experiments.map((exp) => {
    const cells = [
      escapeLatex(exp.name),
      escapeLatex(exp.status),
      ...metricKeys.map((k) => {
        const raw = exp.metrics?.[k];
        const formatted = escapeLatex(formatCell(raw));
        const num = asNum(raw);
        const best = bestValue.get(k);
        if (num !== null && best !== undefined && num === best) {
          return `\\textbf{${formatted}}`;
        }
        return formatted;
      }),
    ];
    return `${cells.join(" & ")} \\\\`;
  });

  const caption = opts?.caption ? `\n\\caption{${escapeLatex(opts.caption)}}` : "";
  const label = opts?.label ? `\n\\label{${opts.label}}` : "";
  return [
    "\\begin{table}[t]",
    "\\centering",
    `\\begin{tabular}{${colSpec}}`,
    "\\toprule",
    `${headers} \\\\`,
    "\\midrule",
    ...rows,
    "\\bottomrule",
    "\\end{tabular}" + caption + label,
    "\\end{table}",
  ].join("\n");
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Formats experiment runs and their metrics as RFC-4180 CSV. */
export function experimentsToCsv(experiments: readonly Experiment[]): string {
  const metricKeys = collectExperimentMetricKeys(experiments);
  const header = ["Run", "Status", "Hypothesis", ...metricKeys].map(csvCell).join(",");
  const rows = experiments.map((exp) =>
    [
      exp.name,
      exp.status,
      exp.hypothesis ?? "",
      ...metricKeys.map((k) => {
        const raw = exp.metrics?.[k];
        return raw === undefined || raw === null ? "" : String(raw);
      }),
    ]
      .map(csvCell)
      .join(","),
  );
  return [header, ...rows].join("\n");
}
