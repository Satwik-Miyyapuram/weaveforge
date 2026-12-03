//! A flowing note between its stored chunks and the sheets the canvas holds.
//! Each sheet is stored as one version 2 chunk: its strokes relative to their
//! blocks (`flow_page`), with the section naming each stroke's block. On load
//! every stroke goes back to its block's place on today's layout, so ink
//! follows text edited since, and the column is cut into sheets again.
//! Plan: `docs/plans/current/ink-flowing-a4.md` §3.4.

use super::chunk_flow::FlowSection;
use super::flow::Block;
use super::flow_layout::{merge_sheets, moved, split_column};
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

    #[test]
    fn no_chunks_give_the_asked_blank_sheets() {
        let shown = sheets_from_chunks(&[], &[], &[], H, 2);
        assert_eq!(shown.len(), 2);
        assert!(shown.iter().all(|s| s.strokes.is_empty()));
    }
}
