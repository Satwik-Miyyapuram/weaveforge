//! A flowing note between its stored chunks and the sheets the canvas holds.
//! Each sheet is stored as one version 2 chunk: its strokes relative to their
//! blocks (`flow_page`), with the section naming each stroke's block. On load
//! every stroke goes back to its block's place on today's layout, so ink
//! follows text edited since, and the column is cut into sheets again.
//! Plan: `docs/plans/current/ink-flowing-a4.md` §3.4.

use super::chunk_flow::FlowSection;
use super::flow::{Block, PageBlock, PageBreak, fingerprint, paginate};
use super::flow_blocks::markdown_block_lines;
use super::flow_layout::{column_blocks, ink_bottoms, merge_sheets, moved, split_column};
use super::flow_page::{anchor_page, place_page, reanchor_section};
use super::ink_page::InkPage;
use serde::{Deserialize, Serialize};

/// One stored chunk: points relative to each stroke's block, and the section.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredSheet {
    /// Strokes with points relative to their blocks.
    pub page: InkPage,
    /// Each stroke's block and the blocks' fingerprints.
    pub section: FlowSection,
}

/// The sheets to show from the stored chunks, laid on `blocks` (the column
/// layout now) whose fingerprints are `hashes`. At least `count` sheets.
#[must_use]
pub fn sheets_from_chunks(
    chunks: &[StoredSheet],
    hashes: &[u32],
    blocks: &[Block],
    sheet_height: f64,
    count: usize,
) -> Vec<InkPage> {
    let placed: Vec<InkPage> = chunks
        .iter()
        .map(|chunk| {
            let section = reanchor_section(&chunk.section, hashes);
            place_page(&chunk.page, &section.stroke_blocks, blocks)
        })
        .collect();
    // Placed pages are already on the column: stack them without a shift.
    split_column(&merge_sheets(&placed, 0.0), sheet_height, count)
}

/// The chunks to store for `sheets`, one per sheet, each sheet's strokes
/// anchored to `blocks` on the column.
#[must_use]
pub fn chunks_from_sheets(
    sheets: &[InkPage],
    blocks: &[Block],
    hashes: &[u32],
    sheet_height: f64,
) -> Vec<StoredSheet> {
    sheets
        .iter()
        .enumerate()
        .map(|(k, sheet)| {
            let column = moved(sheet.clone(), k as f64 * sheet_height);
            let (page, section) = anchor_page(&column, blocks, hashes);
            StoredSheet { page, section }
        })
        .collect()
}

/// A flowing note laid out on sheets: its blocks on the column, their
/// fingerprints, and the source lines each sheet shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NoteLayout {
    /// Each block's place on the column.
    pub blocks: Vec<Block>,
    /// Each block's fingerprint, in the same order.
    pub hashes: Vec<u32>,
    /// Each sheet's source lines, joined by `\n`.
    pub sheets: Vec<String>,
}

/// Lay out `text` as sheets `sheet_height` tall with a `pad_top` margin above
/// and below the text. `line_rows` holds the rows each source line wraps to
/// (one when missing); a row is `row_height` tall. A block runs to the next
/// block's first line, so the blank lines below it are part of it, but they
/// take no rows: the sheet renders paragraphs without a gap. Blank lines
/// inside a fence keep theirs; blank lines above the first block are not
/// shown. Stored `ink` deepens the
/// blocks it hangs on, which can move them to the next sheet.
#[must_use]
pub fn note_layout(
    text: &str,
    line_rows: &[f64],
    ink: &[StoredSheet],
    row_height: f64,
    sheet_height: f64,
    pad_top: f64,
    left: f64,
) -> NoteLayout {
    let lines: Vec<&str> = text
        .split('\n')
        .map(|raw| raw.strip_suffix('\r').unwrap_or(raw))
        .collect();
    let ranges = markdown_block_lines(text);
    let hashes: Vec<u32> = ranges
        .iter()
        .map(|&(start, end)| fingerprint(&lines[start..end].join("\n")))
        .collect();
    let spans: Vec<(usize, usize)> = ranges
        .iter()
        .enumerate()
        .map(|(i, &(start, _))| (start, ranges.get(i + 1).map_or(lines.len(), |n| n.0)))
        .collect();
    let mut deepest = vec![0.0_f64; ranges.len()];
    for chunk in ink {
        let section = reanchor_section(&chunk.section, &hashes);
        let bottoms = ink_bottoms(&chunk.page, &section.stroke_blocks, hashes.len());
        for (deep, bottom) in deepest.iter_mut().zip(bottoms) {
            *deep = deep.max(bottom);
        }
    }
    let page_blocks: Vec<PageBlock> = spans
        .iter()
        .zip(&ranges)
        .zip(&deepest)
        .map(|((&(start, end), &(_, shown_end)), &ink_bottom)| {
            let mut bottom = 0.0;
            let line_bottoms: Vec<f64> = (start..end)
                .map(|k| {
                    // The blank lines after a block render as nothing.
                    let rows = if k < shown_end {
                        line_rows.get(k).copied().unwrap_or(1.0)
                    } else {
                        0.0
                    };
                    bottom += rows * row_height;
                    bottom
                })
                .collect();
            PageBlock {
                height: bottom,
                ink_bottom,
                line_bottoms,
            }
        })
        .collect();
    let breaks = paginate(&page_blocks, sheet_height - 2.0 * pad_top);
    let blocks = column_blocks(&page_blocks, &breaks, sheet_height, pad_top, left);
    let mut sheets = Vec::new();
    let mut sheet: Vec<&str> = Vec::new();
    for (block, &(start, end)) in spans.iter().enumerate() {
        for (line, &text) in lines[start..end].iter().enumerate() {
            if (block, line) != (0, 0) && breaks.contains(&PageBreak { block, line }) {
                sheets.push(std::mem::take(&mut sheet).join("\n"));
            }
            sheet.push(text);
        }
    }
    sheets.push(sheet.join("\n"));
    NoteLayout {
        blocks,
        hashes,
        sheets,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ink::ink_page::{InkColour, InkShape, InkStroke, InkTool, blank_ink_page};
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

    fn sheet(strokes: Vec<InkStroke>) -> InkPage {
        let mut page = blank_ink_page(InkPaper::Blank);
        page.strokes = strokes;
        page
    }

    fn block(top: f64, height: f64) -> Block {
        Block {
            left: 150.0,
            top,
            height,
        }
    }

    /// Two blocks on sheet 0 and one starting sheet 1.
    fn layout() -> Vec<Block> {
        vec![
            block(120.0, 72.0),
            block(192.0, 144.0),
            block(H + 120.0, 72.0),
        ]
    }

    fn sheets() -> Vec<InkPage> {
        vec![
            sheet(vec![
                stroke(vec![400.0, 200.0, 410.0, 260.0]),
                stroke(vec![30.0, 50.0]),
            ]),
            sheet(vec![stroke(vec![500.0, 150.0])]),
        ]
    }

    #[test]
    fn storing_then_loading_on_the_same_layout_round_trips() {
        let stored = chunks_from_sheets(&sheets(), &layout(), &[1, 2, 3], H);
        assert_eq!(stored.len(), 2);
        assert_eq!(stored[0].section.stroke_blocks, vec![Some(1), None]);
        assert_eq!(stored[1].section.stroke_blocks, vec![Some(2)]);
        // Sheet 1's stroke is stored relative to its block, not the sheet.
        assert_eq!(stored[1].page.strokes[0].points, vec![350.0, 30.0]);
        assert_eq!(
            sheets_from_chunks(&stored, &[1, 2, 3], &layout(), H, 2),
            sheets()
        );
    }

    #[test]
    fn ink_follows_a_block_that_grew_onto_the_next_sheet() {
        let stored = chunks_from_sheets(&sheets(), &layout(), &[1, 2, 3], H);
        // Block 2 got pushed to sheet 2 by text added above; a new block 9 came first.
        let now = vec![
            block(120.0, 72.0),
            block(192.0, 144.0),
            block(H + 120.0, 2700.0),
            block(2.0 * H + 120.0, 72.0),
        ];
        let shown = sheets_from_chunks(&stored, &[1, 2, 9, 3], &now, H, 1);
        assert_eq!(shown.len(), 3);
        assert_eq!(shown[0], sheets()[0]);
        assert!(shown[1].strokes.is_empty());
        assert_eq!(shown[2].strokes[0].points, vec![500.0, 150.0]);
    }

    #[test]
    fn a_note_without_text_keeps_its_ink_in_place() {
        let stored = chunks_from_sheets(&sheets(), &[], &[], H);
        assert!(
            stored
                .iter()
                .all(|s| s.section.stroke_blocks.iter().all(Option::is_none))
        );
        assert_eq!(sheets_from_chunks(&stored, &[], &[], H, 2), sheets());
    }

    fn lay(text: &str, rows: &[f64], ink: &[StoredSheet]) -> NoteLayout {
        note_layout(text, rows, ink, 72.0, H, 120.0, 150.0)
    }

    #[test]
    fn blank_lines_between_blocks_take_no_rows() {
        // The underlay's paragraphs have no margin: a blank line shows nothing.
        let laid = lay("# T\n\nbody\n", &[1.0; 4], &[]);
        let tops: Vec<f64> = laid.blocks.iter().map(|b| b.top).collect();
        assert_eq!(tops, vec![120.0, 192.0]);
        assert_eq!(laid.blocks[0].height, 72.0);
        assert_eq!(laid.hashes, vec![fingerprint("# T"), fingerprint("body")]);
        assert_eq!(laid.sheets, vec!["# T\n\nbody\n".to_owned()]);
    }

    #[test]
    fn paragraphs_typed_above_move_a_block_by_their_shown_rows() {
        let before = lay("a\n\nb", &[1.0; 3], &[]);
        let after = lay("x\n\ny\n\na\n\nb", &[1.0; 7], &[]);
        // Two one-row paragraphs above: two rows, not four source lines.
        assert_eq!(after.blocks[3].top - before.blocks[1].top, 2.0 * 72.0);
    }

    #[test]
    fn blank_lines_inside_a_fence_keep_their_rows() {
        let laid = lay("```\nx\n\ny\n```\n\nz", &[1.0; 7], &[]);
        assert_eq!(laid.blocks[0].height, 5.0 * 72.0);
        assert_eq!(laid.blocks[1].top, 120.0 + 5.0 * 72.0);
    }

    #[test]
    fn a_block_that_does_not_fit_starts_the_next_sheet_with_its_text() {
        // Three blocks 1440 tall on a 2730 column: one per sheet.
        let laid = lay("a\n\nb\n\nc", &[19.0, 1.0, 19.0, 1.0, 20.0], &[]);
        let tops: Vec<f64> = laid.blocks.iter().map(|b| b.top).collect();
        assert_eq!(tops, vec![120.0, H + 120.0, 2.0 * H + 120.0]);
        assert_eq!(laid.sheets, vec!["a\n", "b\n", "c"]);
    }

    #[test]
    fn a_block_taller_than_a_sheet_splits_its_lines() {
        let text = vec!["x"; 50].join("\n");
        let laid = lay(&text, &[1.0; 50], &[]);
        assert_eq!(laid.sheets.len(), 2);
        assert_eq!(laid.sheets[0].lines().count(), 37);
        assert_eq!(laid.sheets[1].lines().count(), 13);
    }

    #[test]
    fn deep_ink_takes_its_block_to_the_next_sheet() {
        let ink = StoredSheet {
            page: sheet(vec![stroke(vec![0.0, 2700.0])]),
            section: FlowSection {
                stroke_blocks: vec![Some(1)],
                block_hashes: vec![fingerprint("a"), fingerprint("b")],
            },
        };
        let laid = lay("a\n\nb", &[1.0; 3], &[ink]);
        assert_eq!(laid.blocks[1].top, H + 120.0);
        assert_eq!(laid.sheets, vec!["a\n", "b"]);
    }

    #[test]
    fn an_empty_note_has_one_empty_sheet_and_leading_blanks_drop() {
        let empty = lay("", &[1.0], &[]);
        assert!(empty.blocks.is_empty());
        assert_eq!(empty.sheets, vec![String::new()]);
        assert_eq!(lay("\n\na", &[1.0; 3], &[]).sheets, vec!["a"]);
    }

    #[test]
    fn no_chunks_give_the_asked_blank_sheets() {
        let shown = sheets_from_chunks(&[], &[], &[], H, 2);
        assert_eq!(shown.len(), 2);
        assert!(shown.iter().all(|s| s.strokes.is_empty()));
    }
}
