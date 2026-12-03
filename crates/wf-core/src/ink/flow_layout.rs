//! A flowing note laid out as A4 sheets stacked edge to edge on one column:
//! sheet `k` covers `k × sheet_height` to `(k + 1) × sheet_height`. Gives each
//! block its top from the page breaks (`flow::paginate`), each block's ink
//! depth for pagination, and moves strokes between the column (what anchoring
//! works on) and per-sheet pages (what the canvas and the chunks hold).
//! Plan: `docs/plans/current/ink-flowing-a4.md` §3.3.

use super::flow::{Block, PageBlock, PageBreak};
use super::ink_page::InkPage;

/// Each block's place on the column. A block that starts a sheet sits at the
/// sheet's top margin; the rest follow the block above. A block split across
/// sheets keeps its top on its first sheet, and the block after it follows
/// the part on its last sheet.
#[must_use]
pub fn column_blocks(
    blocks: &[PageBlock],
    breaks: &[PageBreak],
    sheet_height: f64,
    pad_top: f64,
    left: f64,
) -> Vec<Block> {
    let mut out = Vec::with_capacity(blocks.len());
    let mut sheet = 0.0;
    // Where the next block starts if no sheet break comes first.
    let mut next = pad_top;
    for (index, block) in blocks.iter().enumerate() {
        if index > 0 && breaks.iter().any(|b| b.block == index && b.line == 0) {
            sheet += 1.0;
            next = sheet * sheet_height + pad_top;
        }
        out.push(Block {
            left,
            top: next,
            height: block.height,
        });
        next += block.height;
        // Each line break moves the block's remainder to the next sheet's top.
        for split in breaks.iter().filter(|b| b.block == index && b.line > 0) {
            let above = block
                .line_bottoms
                .get(split.line - 1)
                .copied()
                .unwrap_or(0.0);
            sheet += 1.0;
            next = sheet * sheet_height + pad_top + (block.height - above);
        }
    }
    out
}

/// The lowest point of each block's ink, relative to the block's top; `0`
/// for a block without ink. `page` holds points relative to their blocks, as
/// `flow_page::anchor_page` returns them.
#[must_use]
pub fn ink_bottoms(page: &InkPage, stroke_blocks: &[Option<u32>], block_count: usize) -> Vec<f64> {
    let mut bottoms = vec![0.0_f64; block_count];
    for (stroke, block) in page.strokes.iter().zip(stroke_blocks) {
        let Some(bottom) = block.and_then(|b| bottoms.get_mut(b as usize)) else {
            continue;
        };
        for [_, y] in stroke.points.as_chunks::<2>().0 {
            *bottom = bottom.max(*y);
        }
    }
    bottoms
}

/// The sheet a stroke belongs to: the one under its first point, never above the first.
fn sheet_of(points: &[f64], sheet_height: f64) -> usize {
    match points {
        [_, y, ..] if *y > 0.0 => (*y / sheet_height).floor() as usize,
        _ => 0,
    }
}

/// `page` with every point and line moved down by `dy`.
pub(super) fn moved(mut page: InkPage, dy: f64) -> InkPage {
    for stroke in &mut page.strokes {
        for [_, y] in stroke.points.as_chunks_mut::<2>().0 {
            *y += dy;
        }
    }
    for line in &mut page.lines {
        line.y_min += dy;
        line.y_max += dy;
    }
    page
}

/// Per-sheet pages, each in its own sheet's coordinates, stacked into one
/// column page. Strokes keep their order sheet by sheet; the column takes the
/// first sheet's size and paper.
#[must_use]
pub fn merge_sheets(sheets: &[InkPage], sheet_height: f64) -> InkPage {
    let mut column = sheets
        .first()
        .cloned()
        .unwrap_or_else(|| super::ink_page::blank_ink_page(crate::sync::ink_note::InkPaper::Blank));
    column.strokes.clear();
    column.lines.clear();
    for (k, sheet) in sheets.iter().enumerate() {
        let start = column.strokes.len() as f64;
        let sheet = moved(sheet.clone(), k as f64 * sheet_height);
        column.strokes.extend(sheet.strokes);
        column.lines.extend(sheet.lines.into_iter().map(|mut line| {
            line.stroke_start += start;
            line
        }));
    }
    column
}

/// A column page cut into `count` sheets (more when ink runs lower), each in
/// its own sheet's coordinates. A stroke goes to the sheet under its first
/// point; a recognised line goes with its first stroke and keeps only when all
/// its strokes land on that sheet (recognition redoes the rest).
#[must_use]
pub fn split_column(column: &InkPage, sheet_height: f64, count: usize) -> Vec<InkPage> {
    let sheet_index: Vec<usize> = column
        .strokes
        .iter()
        .map(|stroke| sheet_of(&stroke.points, sheet_height))
        .collect();
    let sheets = sheet_index
        .iter()
        .copied()
        .max()
        .map_or(0, |m| m + 1)
        .max(count)
        .max(1);
    let mut out: Vec<InkPage> = (0..sheets)
        .map(|_| InkPage {
            strokes: Vec::new(),
            lines: Vec::new(),
            ..column.clone()
        })
        .collect();
    // Each stroke's index within its sheet.
    let mut local = Vec::with_capacity(column.strokes.len());
    for (stroke, &k) in column.strokes.iter().zip(&sheet_index) {
        local.push(out[k].strokes.len());
        out[k].strokes.push(stroke.clone());
    }
    for line in &column.lines {
        let start = line.stroke_start as usize;
        let end = start + line.stroke_count as usize;
        let Some(&k) = sheet_index.get(start) else {
            continue;
        };
        let together = (start..end).all(|i| sheet_index.get(i) == Some(&k))
            && (start..end).all(|i| local[i] == local[start] + (i - start));
        if together {
            let mut line = line.clone();
            line.stroke_start = local[start] as f64;
            out[k].lines.push(line);
        }
    }
    out.into_iter()
        .enumerate()
        .map(|(k, sheet)| moved(sheet, -(k as f64) * sheet_height))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ink::flow::paginate;
    use crate::ink::ink_page::{
        InkColour, InkLineRecord, InkShape, InkStroke, InkTool, blank_ink_page,
    };
    use crate::sync::ink_note::InkPaper;

    const H: f64 = 2970.0;

    fn stroke(points: Vec<f64>) -> InkStroke {
        InkStroke {
            pressures: vec![128.0; points.len() / 2],
            points,
            width: 20.0,
            tool: InkTool::Pen,
            colour: InkColour::Blue,
            t0: 0.0,
            shape: InkShape::None,
            line_index: 0.0,
        }
    }

    fn line(start: f64, count: f64, y_min: f64) -> InkLineRecord {
        InkLineRecord {
            stroke_start: start,
            stroke_count: count,
            y_min,
            y_max: y_min + 50.0,
            text: "w".to_owned(),
            confidence: 1.0,
        }
    }

    fn block(height: f64) -> PageBlock {
        PageBlock {
            height,
            ink_bottom: 0.0,
            line_bottoms: Vec::new(),
        }
    }

    #[test]
    fn blocks_stack_and_a_new_sheet_starts_at_its_margin() {
        let blocks = vec![block(1000.0), block(1000.0), block(1000.0)];
        let breaks = paginate(&blocks, H - 240.0);
        let laid = column_blocks(&blocks, &breaks, H, 120.0, 150.0);
        let tops: Vec<f64> = laid.iter().map(|b| b.top).collect();
        assert_eq!(tops, vec![120.0, 1120.0, H + 120.0]);
        assert!(laid.iter().all(|b| b.left == 150.0));
    }

    #[test]
    fn the_block_after_a_split_follows_its_last_part() {
        // 50 lines of 72 on a 2730 column: 37 lines fit, line 37 starts sheet 2.
        let lines: Vec<f64> = (1..=50).map(|k| f64::from(k) * 72.0).collect();
        let tall = PageBlock {
            height: 50.0 * 72.0,
            ink_bottom: 0.0,
            line_bottoms: lines.clone(),
        };
        let blocks = vec![tall, block(72.0)];
        let breaks = paginate(&blocks, H - 240.0);
        assert_eq!(breaks[1], PageBreak { block: 0, line: 37 });
        let laid = column_blocks(&blocks, &breaks, H, 120.0, 150.0);
        assert_eq!(laid[0].top, 120.0);
        // 13 lines remain on sheet 2.
        assert_eq!(laid[1].top, H + 120.0 + 13.0 * 72.0);
    }

    #[test]
    fn an_empty_note_has_no_blocks() {
        assert!(column_blocks(&[], &paginate(&[], H), H, 120.0, 150.0).is_empty());
    }

    #[test]
    fn ink_bottoms_take_each_blocks_lowest_point() {
        let mut page = blank_ink_page(InkPaper::Blank);
        page.strokes = vec![
            stroke(vec![0.0, 10.0, 0.0, 300.0]),
            stroke(vec![0.0, 400.0]),
            stroke(vec![0.0, 900.0]),
            stroke(vec![0.0, -20.0]),
        ];
        let bottoms = ink_bottoms(&page, &[Some(0), Some(0), None, Some(2)], 3);
        assert_eq!(bottoms, vec![400.0, 0.0, 0.0]);
    }

    #[test]
    fn split_then_merge_round_trips() {
        let mut column = blank_ink_page(InkPaper::Blank);
        column.strokes = vec![
            stroke(vec![10.0, 100.0, 12.0, 120.0]),
            stroke(vec![10.0, H + 50.0]),
            stroke(vec![20.0, 150.0]),
            stroke(vec![10.0, 2.0 * H + 5.0, 10.0, 2.0 * H + 3000.0]),
        ];
        column.lines = vec![line(0.0, 1.0, 100.0), line(1.0, 1.0, H + 50.0)];
        let sheets = split_column(&column, H, 1);
        assert_eq!(sheets.len(), 3);
        assert_eq!(sheets[0].strokes.len(), 2);
        assert_eq!(sheets[1].strokes[0].points, vec![10.0, 50.0]);
        assert_eq!(sheets[1].lines, vec![line(0.0, 1.0, 50.0)]);
        // A stroke running past its sheet stays whole on the sheet it starts on.
        assert_eq!(sheets[2].strokes[0].points, vec![10.0, 5.0, 10.0, 3000.0]);
        let back = merge_sheets(&sheets, H);
        // Strokes come back grouped by sheet.
        let order: Vec<&InkStroke> = [0, 2, 1, 3].iter().map(|&i| &column.strokes[i]).collect();
        assert_eq!(back.strokes.iter().collect::<Vec<_>>(), order);
        assert_eq!(
            back.lines,
            vec![line(0.0, 1.0, 100.0), line(2.0, 1.0, H + 50.0)]
        );
    }

    #[test]
    fn split_keeps_the_asked_sheet_count_and_ink_above_the_note() {
        let mut column = blank_ink_page(InkPaper::Blank);
        column.strokes = vec![stroke(vec![5.0, -40.0])];
        let sheets = split_column(&column, H, 2);
        assert_eq!(sheets.len(), 2);
        assert_eq!(sheets[0].strokes[0].points, vec![5.0, -40.0]);
        assert!(sheets[1].strokes.is_empty());
    }

    #[test]
    fn a_line_split_across_sheets_is_dropped() {
        let mut column = blank_ink_page(InkPaper::Blank);
        column.strokes = vec![stroke(vec![0.0, 10.0]), stroke(vec![0.0, H + 10.0])];
        column.lines = vec![line(0.0, 2.0, 10.0)];
        let sheets = split_column(&column, H, 1);
        assert!(sheets.iter().all(|s| s.lines.is_empty()));
    }

    #[test]
    fn merging_nothing_gives_a_blank_page() {
        let page = merge_sheets(&[], H);
        assert!(page.strokes.is_empty());
    }
}
