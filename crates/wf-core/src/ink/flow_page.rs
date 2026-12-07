//! A flowing note's strokes between the two forms the app needs: absolute on
//! the text column (what the canvas draws and the pen writes) and relative to
//! each stroke's block (what a version 2 chunk stores, `chunk_flow.rs`). A
//! stroke's block comes from its first point (`flow::anchor_at`); every point,
//! and the recognised lines that start at it, move by the block's top-left.

use super::chunk_flow::FlowSection;
use super::flow::{self, Anchor, Block};
use super::ink_page::InkPage;

/// The top-left a stroke's points are relative to: its block's, or the note's start.
fn origin(block: Option<u32>, blocks: &[Block]) -> (f64, f64) {
    let anchor = Anchor {
        block: block.map(|b| b as usize),
        dx: 0.0,
        dy: 0.0,
    };
    flow::place(anchor, blocks)
}

/// `page` with each stroke shifted by `delta(stroke index)`, and each
/// recognised line by the shift of its first stroke.
fn shifted(page: &InkPage, delta: impl Fn(usize) -> (f64, f64)) -> InkPage {
    let mut out = page.clone();
    for (index, stroke) in out.strokes.iter_mut().enumerate() {
        let (dx, dy) = delta(index);
        for [x, y] in stroke.points.as_chunks_mut::<2>().0 {
            *x += dx;
            *y += dy;
        }
    }
    for line in &mut out.lines {
        let (_, dy) = delta(line.stroke_start as usize);
        line.y_min += dy;
        line.y_max += dy;
    }
    out
}

/// Anchor an absolute page to `blocks`: the page with points relative to each
/// stroke's block, and the section to store beside it. `hashes` are the
/// blocks' fingerprints, in the same order as `blocks`.
#[must_use]
pub fn anchor_page(page: &InkPage, blocks: &[Block], hashes: &[u32]) -> (InkPage, FlowSection) {
    let stroke_blocks: Vec<Option<u32>> = page
        .strokes
        .iter()
        .map(|stroke| match stroke.points.as_slice() {
            [x, y, ..] => flow::anchor_at(*x, *y, blocks).block.map(|b| b as u32),
            _ => None,
        })
        .collect();
    let relative = shifted(page, |index| {
        let (x, y) = origin(stroke_blocks.get(index).copied().flatten(), blocks);
        (-x, -y)
    });
    (
        relative,
        FlowSection {
            stroke_blocks,
            block_hashes: hashes.to_vec(),
        },
    )
}

/// Place a stored page on the current layout: each stroke moves to its
/// block's top-left. The section must already match `blocks` (`reanchor_section`).
#[must_use]
pub fn place_page(page: &InkPage, stroke_blocks: &[Option<u32>], blocks: &[Block]) -> InkPage {
    shifted(page, |index| {
        origin(stroke_blocks.get(index).copied().flatten(), blocks)
    })
}

/// The stored section moved onto the blocks the note has now, matched by
/// fingerprint. Ink of a block that is gone hangs on the previous surviving
/// block at the same offset, or on the note's start; it is never dropped.
#[must_use]
pub fn reanchor_section(section: &FlowSection, hashes: &[u32]) -> FlowSection {
    let matched = flow::match_blocks(&section.block_hashes, hashes);
    let anchors: Vec<Anchor> = section
        .stroke_blocks
        .iter()
        .map(|block| Anchor {
            block: block.map(|b| b as usize),
            dx: 0.0,
            dy: 0.0,
        })
        .collect();
    // No old layout is kept on disk, so a deleted block's ink keeps its offset.
    let stroke_blocks = flow::reanchor(&anchors, &matched, &[])
        .into_iter()
        .map(|anchor| anchor.block.map(|b| b as u32))
        .collect();
    FlowSection {
        stroke_blocks,
        block_hashes: hashes.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ink::ink_page::{
        InkColour, InkLineRecord, InkShape, InkStroke, InkTool, blank_ink_page,
    };
    use crate::sync::ink_note::InkPaper;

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

    fn blocks() -> Vec<Block> {
        vec![
            Block {
                left: 150.0,
                top: 120.0,
                height: 72.0,
            },
            Block {
                left: 150.0,
                top: 192.0,
                height: 144.0,
            },
        ]
    }

    fn page() -> InkPage {
        let mut page = blank_ink_page(InkPaper::Blank);
        page.strokes = vec![
            stroke(vec![400.0, 200.0, 410.0, 600.0]),
            stroke(vec![30.0, 50.0]),
            stroke(vec![]),
        ];
        page.lines = vec![InkLineRecord {
            stroke_start: 0.0,
            stroke_count: 1.0,
            y_min: 200.0,
            y_max: 600.0,
            text: "hi".to_owned(),
            confidence: 1.0,
        }];
        page
    }

    #[test]
    fn anchoring_stores_points_relative_to_the_block() {
        let (relative, section) = anchor_page(&page(), &blocks(), &[1, 2]);
        assert_eq!(section.stroke_blocks, vec![Some(1), None, None]);
        assert_eq!(section.block_hashes, vec![1, 2]);
        assert_eq!(relative.strokes[0].points, vec![250.0, 8.0, 260.0, 408.0]);
        assert_eq!(relative.strokes[1].points, vec![30.0, 50.0]);
        assert_eq!(
            (relative.lines[0].y_min, relative.lines[0].y_max),
            (8.0, 408.0)
        );
    }

    #[test]
    fn placing_on_the_same_layout_round_trips() {
        let (relative, section) = anchor_page(&page(), &blocks(), &[1, 2]);
        assert_eq!(
            place_page(&relative, &section.stroke_blocks, &blocks()),
            page()
        );
    }

    #[test]
    fn text_inserted_above_moves_the_ink_by_its_height() {
        let (relative, section) = anchor_page(&page(), &blocks(), &[1, 2]);
        let mut grown = blocks();
        grown[1].top += 72.0;
        let placed = place_page(&relative, &section.stroke_blocks, &grown);
        assert_eq!(placed.strokes[0].points, vec![400.0, 272.0, 410.0, 672.0]);
        // Ink above the first block stays put.
        assert_eq!(placed.strokes[1].points, vec![30.0, 50.0]);
        assert_eq!(placed.lines[0].y_min, 272.0);
    }

    #[test]
    fn a_drawing_across_blocks_moves_as_one_piece_with_its_first() {
        let mut tall = page();
        tall.strokes = vec![stroke(vec![200.0, 130.0, 200.0, 330.0])];
        tall.lines.clear();
        let (relative, section) = anchor_page(&tall, &blocks(), &[1, 2]);
        assert_eq!(section.stroke_blocks, vec![Some(0)]);
        let mut grown = blocks();
        grown[0].top += 10.0;
        grown[1].top += 50.0;
        let placed = place_page(&relative, &section.stroke_blocks, &grown);
        assert_eq!(placed.strokes[0].points, vec![200.0, 140.0, 200.0, 340.0]);
    }

    #[test]
    fn reanchoring_follows_moved_blocks_and_keeps_ink_of_deleted_ones() {
        let stored = FlowSection {
            stroke_blocks: vec![Some(0), Some(1), Some(2), None],
            block_hashes: vec![10, 20, 30],
        };
        // Block 20 moved to the front; block 30 deleted, so its ink hangs on 20.
        let now = reanchor_section(&stored, &[20, 10]);
        assert_eq!(now.stroke_blocks, vec![Some(1), Some(0), Some(0), None]);
        assert_eq!(now.block_hashes, vec![20, 10]);
    }

    #[test]
    fn reanchoring_with_every_block_gone_falls_back_to_the_start() {
        let stored = FlowSection {
            stroke_blocks: vec![Some(0)],
            block_hashes: vec![10],
        };
        assert_eq!(reanchor_section(&stored, &[]).stroke_blocks, vec![None]);
    }
}
