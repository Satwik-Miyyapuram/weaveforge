//! Flowing ink notes: strokes anchored to markdown blocks, block matching
//! across edits, and the page breaks shared by screen and print. Pure; the
//! layout measures blocks and hands them in. Units are 0.1 mm throughout.
//! Plan: `docs/plans/current/ink-flowing-a4.md`.

use serde::{Deserialize, Serialize};

/// One top-level markdown block as laid out on the text column.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Block {
    /// Left edge on the column.
    pub left: f64,
    /// Top from the note's start.
    pub top: f64,
    /// Height of the block's text.
    pub height: f64,
}

/// Where a stroke sits: an offset from a block's top-left, or from the note's
/// start when `block` is `None`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Anchor {
    #[cfg_attr(feature = "specta", specta(type = Option<u32>))]
    /// Index of the block; `None` is the note's start.
    pub block: Option<usize>,
    /// Offset right of the block's left edge.
    pub dx: f64,
    /// Offset below the block's top.
    pub dy: f64,
}

/// The anchor of a stroke whose first point is `(x, y)`: the block whose span
/// holds `y`, else the nearest block above, else the note's start.
#[must_use]
pub fn anchor_at(x: f64, y: f64, blocks: &[Block]) -> Anchor {
    match blocks.iter().rposition(|b| b.top <= y) {
        Some(i) => Anchor {
            block: Some(i),
            dx: x - blocks[i].left,
            dy: y - blocks[i].top,
        },
        None => Anchor {
            block: None,
            dx: x,
            dy: y,
        },
    }
}

/// The stroke origin `anchor` places on the current layout.
#[must_use]
pub fn place(anchor: Anchor, blocks: &[Block]) -> (f64, f64) {
    match anchor.block.and_then(|i| blocks.get(i)) {
        Some(b) => (b.left + anchor.dx, b.top + anchor.dy),
        None => (anchor.dx, anchor.dy),
    }
}

/// A block's fingerprint: a hash of its text with whitespace collapsed.
#[must_use]
pub fn fingerprint(text: &str) -> u32 {
    // FNV-1a, 32-bit: stored in files, so it must never change.
    let mut hash: u32 = 0x811c_9dc5;
    for (i, word) in text.split_whitespace().enumerate() {
        let sep: &[u8] = if i == 0 { b"" } else { b" " };
        for &byte in sep.iter().chain(word.as_bytes()) {
            hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
        }
    }
    hash
}

/// For each old block, the new block it became, or `None` when it is gone.
#[must_use]
pub fn match_blocks(old: &[u32], new: &[u32]) -> Vec<Option<usize>> {
    let mut matched: Vec<Option<usize>> = vec![None; old.len()];
    let mut taken = vec![false; new.len()];
    // 1. Same text, closest index: the block moved.
    for (i, print) in old.iter().enumerate() {
        let closest = (0..new.len())
            .filter(|&j| !taken[j] && new[j] == *print)
            .min_by_key(|&j| j.abs_diff(i));
        if let Some(j) = closest {
            taken[j] = true;
            matched[i] = Some(j);
        }
    }
    // 2. Between the same matched neighbours: the block was edited.
    for i in 0..old.len() {
        if matched[i].is_some() {
            continue;
        }
        let after = matched[..i]
            .iter()
            .rev()
            .find_map(|m| *m)
            .map_or(0, |p| p + 1);
        let before = matched[i + 1..]
            .iter()
            .find_map(|m| *m)
            .unwrap_or(new.len());
        if let Some(j) = (after..before).find(|&j| !taken[j]) {
            taken[j] = true;
            matched[i] = Some(j);
        }
    }
    matched
}

/// Anchors moved onto the new blocks. Ink of a deleted block goes to the
/// previous surviving block, keeping its position on `old_blocks`.
#[must_use]
pub fn reanchor(
    anchors: &[Anchor],
    matched: &[Option<usize>],
    old_blocks: &[Block],
) -> Vec<Anchor> {
    anchors
        .iter()
        .map(|anchor| {
            let Some(i) = anchor.block else {
                return *anchor;
            };
            if let Some(Some(j)) = matched.get(i) {
                return Anchor {
                    block: Some(*j),
                    ..*anchor
                };
            }
            // Gone: hang on the previous survivor, where the ink was on screen.
            let survivor = (0..i.min(matched.len()))
                .rev()
                .find_map(|k| matched[k].map(|j| (k, j)));
            let Some(old) = old_blocks.get(i) else {
                return Anchor {
                    block: survivor.map(|(_, j)| j),
                    ..*anchor
                };
            };
            let (x, y) = (old.left + anchor.dx, old.top + anchor.dy);
            match survivor.and_then(|(k, j)| old_blocks.get(k).map(|b| (b, j))) {
                Some((b, j)) => Anchor {
                    block: Some(j),
                    dx: x - b.left,
                    dy: y - b.top,
                },
                None => Anchor {
                    block: None,
                    dx: x,
                    dy: y,
                },
            }
        })
        .collect()
}

/// One block as pagination sees it, all offsets from the block's top.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PageBlock {
    /// Distance to the next block's top.
    pub height: f64,
    /// Lowest point of the ink anchored to the block; `0` without ink.
    pub ink_bottom: f64,
    /// Bottom of each text line, ascending; empty for an unsplittable block.
    pub line_bottoms: Vec<f64>,
}

/// The first block and line on a sheet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PageBreak {
    #[cfg_attr(feature = "specta", specta(type = u32))]
    /// Index of the block.
    pub block: usize,
    #[cfg_attr(feature = "specta", specta(type = u32))]
    /// Index of the block's first line on the sheet.
    pub line: usize,
}

/// Where each sheet starts, for a text column `page_height` tall. The first
/// sheet always starts at block 0, so an empty note still has one sheet.
#[must_use]
pub fn paginate(blocks: &[PageBlock], page_height: f64) -> Vec<PageBreak> {
    let mut breaks = vec![PageBreak { block: 0, line: 0 }];
    let mut y = 0.0;
    for (i, block) in blocks.iter().enumerate() {
        let extent = block.height.max(block.ink_bottom);
        if y > 0.0 && y + extent > page_height {
            breaks.push(PageBreak { block: i, line: 0 });
            y = 0.0;
        }
        if block.height <= page_height {
            y += block.height;
            continue;
        }
        // Taller than a sheet: break before the first line that runs past it.
        let mut start = 0.0;
        for (k, &bottom) in block.line_bottoms.iter().enumerate() {
            if k > 0 && bottom - start > page_height {
                start = block.line_bottoms[k - 1];
                breaks.push(PageBreak { block: i, line: k });
            }
        }
        y = block.height - start;
    }
    breaks
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Blocks stacked from `top`, each `height` tall, at the column's left.
    fn stack(heights: &[f64]) -> Vec<Block> {
        let mut top = 0.0;
        heights
            .iter()
            .map(|&height| {
                let block = Block {
                    left: 0.0,
                    top,
                    height,
                };
                top += height;
                block
            })
            .collect()
    }

    #[test]
    fn a_stroke_moves_by_the_height_inserted_above_its_block() {
        let before = stack(&[100.0, 100.0, 100.0]);
        let anchor = anchor_at(40.0, 150.0, &before);
        assert_eq!(
            anchor,
            Anchor {
                block: Some(1),
                dx: 40.0,
                dy: 50.0
            }
        );
        // 60 of text typed into block 0; block 1 keeps its index.
        let after = stack(&[160.0, 100.0, 100.0]);
        assert_eq!(place(anchor, &after), (40.0, 210.0));
    }

    #[test]
    fn text_inserted_below_the_block_does_not_move_it() {
        let before = stack(&[100.0, 100.0, 100.0]);
        let anchor = anchor_at(40.0, 150.0, &before);
        let after = stack(&[100.0, 100.0, 400.0]);
        assert_eq!(place(anchor, &after), (40.0, 150.0));
    }

    #[test]
    fn ink_in_a_gap_anchors_to_the_block_above() {
        let blocks = [
            Block {
                left: 0.0,
                top: 100.0,
                height: 50.0,
            },
            Block {
                left: 0.0,
                top: 300.0,
                height: 50.0,
            },
        ];
        assert_eq!(
            anchor_at(10.0, 200.0, &blocks),
            Anchor {
                block: Some(0),
                dx: 10.0,
                dy: 100.0
            }
        );
        assert_eq!(
            anchor_at(10.0, 900.0, &blocks),
            Anchor {
                block: Some(1),
                dx: 10.0,
                dy: 600.0
            }
        );
    }

    #[test]
    fn ink_above_the_first_block_anchors_to_the_start() {
        let blocks = [Block {
            left: 0.0,
            top: 100.0,
            height: 50.0,
        }];
        let anchor = anchor_at(10.0, 40.0, &blocks);
        assert_eq!(
            anchor,
            Anchor {
                block: None,
                dx: 10.0,
                dy: 40.0
            }
        );
        assert_eq!(place(anchor, &[]), (10.0, 40.0));
    }

    #[test]
    fn an_indented_block_anchors_from_its_own_left() {
        let blocks = [Block {
            left: 60.0,
            top: 0.0,
            height: 50.0,
        }];
        let anchor = anchor_at(100.0, 10.0, &blocks);
        assert_eq!(anchor.dx, 40.0);
        assert_eq!(place(anchor, &blocks), (100.0, 10.0));
    }

    #[test]
    fn a_drawing_across_three_blocks_moves_as_one_with_the_first() {
        let before = stack(&[100.0, 100.0, 100.0, 100.0]);
        // First point in block 1; the drawing reaches into block 3.
        let anchor = anchor_at(0.0, 120.0, &before);
        assert_eq!(anchor.block, Some(1));
        // Block 0 grows by 30, block 2 by 500: the drawing moves by 30 only.
        let after = stack(&[130.0, 100.0, 600.0, 100.0]);
        assert_eq!(place(anchor, &after), (0.0, 150.0));
    }

    #[test]
    fn fingerprints_ignore_spacing_but_not_words() {
        assert_eq!(fingerprint("a  b\n c "), fingerprint("a b c"));
        assert_ne!(fingerprint("a b c"), fingerprint("a b d"));
        // Stored in files: the value must not change between builds.
        assert_eq!(fingerprint(""), 0x811c_9dc5);
    }

    fn prints(texts: &[&str]) -> Vec<u32> {
        texts.iter().map(|t| fingerprint(t)).collect()
    }

    #[test]
    fn a_moved_block_is_found_by_its_text() {
        let old = prints(&["a", "b", "c"]);
        let new = prints(&["c", "a", "b"]);
        assert_eq!(match_blocks(&old, &new), vec![Some(1), Some(2), Some(0)]);
    }

    #[test]
    fn an_edited_block_keeps_its_place_between_its_neighbours() {
        let old = prints(&["a", "b", "c"]);
        let new = prints(&["a", "b edited", "c"]);
        assert_eq!(match_blocks(&old, &new), vec![Some(0), Some(1), Some(2)]);
    }

    #[test]
    fn a_split_paragraph_keeps_its_ink_on_the_first_part() {
        let old = prints(&["a", "b1 b2", "c"]);
        let new = prints(&["a", "b1", "b2", "c"]);
        assert_eq!(match_blocks(&old, &new), vec![Some(0), Some(1), Some(3)]);
    }

    #[test]
    fn merged_paragraphs_keep_the_first_and_drop_the_second() {
        let old = prints(&["a", "b1", "b2", "c"]);
        let new = prints(&["a", "b1 b2", "c"]);
        assert_eq!(
            match_blocks(&old, &new),
            vec![Some(0), Some(1), None, Some(2)]
        );
    }

    #[test]
    fn an_outside_edit_matches_against_the_stored_list() {
        // Obsidian inserted a block and deleted another; only the stored list is known.
        let old = prints(&["a", "b", "c", "d"]);
        let new = prints(&["new", "a", "c", "d"]);
        assert_eq!(
            match_blocks(&old, &new),
            vec![Some(1), None, Some(2), Some(3)]
        );
        assert_eq!(match_blocks(&[], &new), Vec::<Option<usize>>::new());
        assert_eq!(match_blocks(&old, &[]), vec![None; 4]);
    }

    #[test]
    fn a_duplicate_paragraph_goes_to_the_closest_copy() {
        let old = prints(&["x", "same", "y"]);
        let new = prints(&["same", "x", "y", "z", "same"]);
        assert_eq!(match_blocks(&old, &new), vec![Some(1), Some(0), Some(2)]);
        let old = prints(&["x", "y", "z", "same"]);
        assert_eq!(match_blocks(&old, &new)[3], Some(4));
    }

    #[test]
    fn ink_of_a_deleted_block_moves_to_the_previous_block_in_place() {
        let old_blocks = stack(&[100.0, 100.0, 100.0]);
        let anchors = [
            Anchor {
                block: Some(1),
                dx: 5.0,
                dy: 20.0,
            },
            Anchor {
                block: Some(2),
                dx: 5.0,
                dy: 20.0,
            },
        ];
        let moved = reanchor(&anchors, &[Some(0), None, Some(1)], &old_blocks);
        assert_eq!(
            moved[0],
            Anchor {
                block: Some(0),
                dx: 5.0,
                dy: 120.0
            }
        );
        assert_eq!(
            moved[1],
            Anchor {
                block: Some(1),
                dx: 5.0,
                dy: 20.0
            }
        );
    }

    #[test]
    fn ink_of_a_deleted_first_block_goes_to_the_start_and_is_never_dropped() {
        let old_blocks = stack(&[100.0, 100.0]);
        let anchors = [
            Anchor {
                block: Some(0),
                dx: 5.0,
                dy: 20.0,
            },
            Anchor {
                block: None,
                dx: 1.0,
                dy: 2.0,
            },
            Anchor {
                block: Some(9),
                dx: 0.0,
                dy: 0.0,
            },
        ];
        let moved = reanchor(&anchors, &[None, Some(0)], &old_blocks);
        assert_eq!(moved.len(), 3);
        assert_eq!(
            moved[0],
            Anchor {
                block: None,
                dx: 5.0,
                dy: 20.0
            }
        );
        assert_eq!(
            moved[1],
            Anchor {
                block: None,
                dx: 1.0,
                dy: 2.0
            }
        );
        // An anchor past the stored list hangs on the last surviving block.
        assert_eq!(moved[2].block, Some(0));
    }

    fn text(height: f64) -> PageBlock {
        PageBlock {
            height,
            ink_bottom: 0.0,
            line_bottoms: vec![height],
        }
    }

    fn br(block: usize, line: usize) -> PageBreak {
        PageBreak { block, line }
    }

    #[test]
    fn an_empty_note_has_one_sheet() {
        assert_eq!(paginate(&[], 1000.0), vec![br(0, 0)]);
    }

    #[test]
    fn sheets_break_between_blocks() {
        let blocks = [text(400.0), text(400.0), text(400.0), text(400.0)];
        assert_eq!(paginate(&blocks, 1000.0), vec![br(0, 0), br(2, 0)]);
    }

    #[test]
    fn a_block_with_its_ink_moves_whole_to_the_next_sheet() {
        let mut inked = text(100.0);
        inked.ink_bottom = 300.0;
        let blocks = [text(800.0), inked, text(100.0)];
        assert_eq!(paginate(&blocks, 1000.0), vec![br(0, 0), br(1, 0)]);
    }

    #[test]
    fn a_block_taller_than_a_sheet_splits_between_lines() {
        let tall = PageBlock {
            height: 2500.0,
            ink_bottom: 0.0,
            line_bottoms: (1..=25).map(|i| f64::from(i) * 100.0).collect(),
        };
        let blocks = [text(300.0), tall, text(100.0)];
        assert_eq!(
            paginate(&blocks, 1000.0),
            vec![br(0, 0), br(1, 0), br(1, 10), br(1, 20)]
        );
    }

    #[test]
    fn a_drawing_taller_than_a_sheet_is_cut_at_the_edge() {
        let mut drawing = text(100.0);
        drawing.ink_bottom = 2500.0;
        let blocks = [text(100.0), drawing, text(100.0)];
        // The next block flows on under the drawing; the drawing is clipped.
        assert_eq!(paginate(&blocks, 1000.0), vec![br(0, 0), br(1, 0)]);
    }

    #[test]
    fn the_same_input_gives_the_same_breaks() {
        let blocks: Vec<PageBlock> = (0..200)
            .map(|i| text(f64::from(i % 7) * 37.0 + 20.0))
            .collect();
        assert_eq!(paginate(&blocks, 2700.0), paginate(&blocks, 2700.0));
    }
}
