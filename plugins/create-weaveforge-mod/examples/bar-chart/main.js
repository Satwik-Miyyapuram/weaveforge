// Example mod: a markdown renderer. In a note, write
//
// ```bars
// Mon: 3
// Tue: 6
// ```
//
// and the reading view draws it as bars.

const LINE = /^\s*(.+?)\s*:\s*(-?\d+(?:\.\d+)?)\s*$/;

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escape(text) {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** The `label: number` lines of `source`; other lines are skipped. */
export function parseBars(source) {
  return source
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => LINE.exec(line))
    .filter(Boolean)
    .map((m) => ({ label: m[1], value: Number(m[2]) }));
}

/** @param {import("@weaveforge/mod-api").ModApi} api */
export function onload(api) {
  api.markdown.registerCodeBlock({
    language: "bars",
    render(el, source) {
      const bars = parseBars(source);
      const max = bars.reduce((best, b) => Math.max(best, b.value), 1);
      el.innerHTML = `<div class="bar-chart">${bars
        .map(
          (b) =>
            `<div class="bar-row"><span class="bar-label">${escape(b.label)}</span><span class="bar" style="width: ${Math.max(0, Math.round((b.value / max) * 100))}%"></span><span class="bar-value">${b.value}</span></div>`,
        )
        .join("")}</div>`;
    },
  });
}
