/**
 * A flowing note is one tall page while it is written on: its sheets are
 * merged into one surface for the worker, so a stroke, an eraser sweep or a
 * lasso crosses a seam like any other line on the paper. The sheets are cut
 * apart again only to be stored and printed. A stroke belongs to the sheet
 * it starts on; the part past that sheet's edge is drawn over the seam
 * (ink-seam-overflow.ts).
 */
import type { InkLineRecord, InkPage, InkStroke } from "@weaveforge/core";

/** A stroke moved down by `dy` page units; the same object when `dy` is 0. */
export const shiftY = (stroke: InkStroke, dy: number): InkStroke =>
  dy === 0 ? stroke : { ...stroke, points: stroke.points.map((v, i) => (i % 2 === 1 ? v + dy : v)) };

/** The sheet a stroke starts on, clamped to the sheets there are. */
function sheetOf(stroke: InkStroke, height: number, count: number): number {
  const y = stroke.points[1] ?? 0;
  return Math.max(0, Math.min(count - 1, Math.floor(y / height)));
}

/** The sheets as one page, `height` per sheet, top to bottom. */
export function mergeSheets(sheets: readonly InkPage[], height: number): InkPage {
  const strokes: InkStroke[] = [];
  const lines: InkLineRecord[] = [];
  for (const [index, sheet] of sheets.entries()) {
    const dy = index * height;
    const strokeBase = strokes.length;
    const lineBase = lines.length;
    for (const stroke of sheet.strokes) {
      const moved = shiftY(stroke, dy);
      strokes.push(stroke.lineIndex >= 0 ? { ...moved, lineIndex: stroke.lineIndex + lineBase } : moved);
    }
    for (const line of sheet.lines) {
      lines.push({ ...line, strokeStart: line.strokeStart + strokeBase, yMin: line.yMin + dy, yMax: line.yMax + dy });
    }
  }
  const first = sheets[0];
  return {
    width: first?.width ?? 0,
    height: Math.max(1, sheets.length) * height,
    paper: first?.paper ?? "blank",
    background: first?.background ?? 0,
    strokes,
    lines,
  };
}

/**
 * The merged page cut back into `count` sheets. A recognised line is kept
 * when its strokes still sit together on one sheet; otherwise it is dropped
 * and its strokes are unlined, so recognition reads them again.
 */
export function splitSheets(page: InkPage, height: number, count: number): InkPage[] {
  const owner = page.strokes.map((stroke) => sheetOf(stroke, height, count));
  const local: number[] = [];
  const sizes = new Array<number>(count).fill(0);
  for (const sheet of owner) local.push(sizes[sheet]!++);

  const lineMap = new Map<number, number>();
  const linesOf: InkLineRecord[][] = Array.from({ length: count }, () => []);
  for (const [index, line] of page.lines.entries()) {
    const first = line.strokeStart;
    const sheet = owner[first];
    if (sheet === undefined || line.strokeCount < 1) continue;
    let together = true;
    for (let k = 1; k < line.strokeCount; k++) {
      const at = first + k;
      if (owner[at] !== sheet || local[at] !== local[first]! + k) together = false;
    }
    if (!together) continue;
    const dy = sheet * height;
    lineMap.set(index, linesOf[sheet]!.length);
    linesOf[sheet]!.push({ ...line, strokeStart: local[first]!, yMin: line.yMin - dy, yMax: line.yMax - dy });
  }

  const strokesOf: InkStroke[][] = Array.from({ length: count }, () => []);
  for (const [index, stroke] of page.strokes.entries()) {
    const sheet = owner[index]!;
    const moved = shiftY(stroke, -sheet * height);
    const lineIndex = lineMap.get(stroke.lineIndex) ?? -1;
    strokesOf[sheet]!.push(lineIndex === moved.lineIndex ? moved : { ...moved, lineIndex });
  }
  return strokesOf.map((strokes, index) => ({
    width: page.width,
    height,
    paper: page.paper,
    background: index === 0 ? page.background : 0,
    strokes,
    lines: linesOf[index]!,
  }));
}

/**
 * The merged page's live strokes per sheet, in each sheet's space; every
 * sheet is present, empty or not. Strokes whose id is `held` (a selection the
 * canvas draws where the drag has it) are left out.
 */
export function splitLiveSheets(
  strokes: readonly InkStroke[],
  ids: readonly number[],
  held: ReadonlySet<number>,
  height: number,
  count: number,
): InkStroke[][] {
  const out: InkStroke[][] = Array.from({ length: count }, () => []);
  for (const [at, stroke] of strokes.entries()) {
    if (held.has(ids[at]!)) continue;
    const sheet = sheetOf(stroke, height, count);
    out[sheet]!.push(shiftY(stroke, -sheet * height));
  }
  return out;
}
