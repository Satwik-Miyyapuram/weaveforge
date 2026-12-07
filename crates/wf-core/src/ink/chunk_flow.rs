//! The flowing-note chunk (version 4, or 2 from whole-unit builds): a paged
//! body with a flow section appended, holding each stroke's block and the
//! note's block fingerprints (`flow.rs`). A paged reader refuses it by version,
//! so it never misreads one or saves over it. Paged notes write version 3.
//!
//! Section, after the version 1 body padded to 4 bytes, all little-endian:
//! `block_count: u32`, `stroke_block: u32 × stroke_count` (`u32::MAX` is the
//! note's start), `block_hash: u32 × block_count`.

use super::chunk::{
    InkChunkBodyInfo, InkChunkHeader, check_ink_chunk_body, chunk_header_bytes,
    encode_ink_chunk_body, read_chunk_header,
};
use super::ink_page::InkPage;
use serde::{Deserialize, Serialize};

/// The flowing-note chunk version.
pub const INK_FLOW_CHUNK_VERSION: u16 = 4;
/// Flow versions this build reads: 2 holds whole units, 4 may hold quarter units.
const INK_FLOW_CHUNK_VERSIONS: &[u16] = &[2, INK_FLOW_CHUNK_VERSION];
/// `stroke_block` for a stroke anchored to the note's start.
const NOTE_START: u32 = u32::MAX;

/// Which block each stroke hangs from, and the blocks' fingerprints when saved.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FlowSection {
    /// One per stroke: the block index, or `None` for the note's start.
    pub stroke_blocks: Vec<Option<u32>>,
    /// One per block of the note's text, from `flow::fingerprint`.
    pub block_hashes: Vec<u32>,
}

/// The 16-byte header of a version 2 chunk.
#[must_use]
pub fn ink_flow_chunk_header_bytes(body_size: u32, payload_size: u32, compressed: bool) -> Vec<u8> {
    chunk_header_bytes(INK_FLOW_CHUNK_VERSION, body_size, payload_size, compressed)
}

/// Read a flow header (version 2 or 4). A paged chunk is refused: it belongs to a paged note.
///
/// # Errors
///
/// As `read_ink_chunk_header`, with the flow versions in place of the paged ones.
pub fn read_ink_flow_chunk_header(bytes: &[u8]) -> Result<InkChunkHeader, String> {
    read_chunk_header(bytes, INK_FLOW_CHUNK_VERSIONS)
}

/// Pack a page and its flow section into an uncompressed version 2 body.
///
/// # Errors
///
/// As `encode_ink_chunk_body`, and when the section has a block per stroke
/// count other than the page's, or a block index past its fingerprints.
pub fn encode_ink_flow_chunk_body(
    page: &InkPage,
    section: &FlowSection,
) -> Result<Vec<u8>, String> {
    if section.stroke_blocks.len() != page.strokes.len() {
        return Err(format!(
            "ink: {} stroke blocks for {} strokes",
            section.stroke_blocks.len(),
            page.strokes.len()
        ));
    }
    let blocks = section.block_hashes.len();
    let block_count = u32::try_from(blocks).map_err(|_| "ink: too many blocks".to_owned())?;
    let mut body = encode_ink_chunk_body(page)?;
    body.resize(body.len().div_ceil(4) * 4, 0);
    body.extend_from_slice(&block_count.to_le_bytes());
    for (index, block) in section.stroke_blocks.iter().enumerate() {
        let stored = match block {
            Some(block) if (*block as usize) < blocks => *block,
            Some(block) => {
                return Err(format!(
                    "ink: stroke {index} hangs from block {block} of {blocks}"
                ));
            }
            None => NOTE_START,
        };
        body.extend_from_slice(&stored.to_le_bytes());
    }
    for hash in &section.block_hashes {
        body.extend_from_slice(&hash.to_le_bytes());
    }
    Ok(body)
}

/// Check a version 2 body: the version 1 part as `check_ink_chunk_body`, then
/// the section. Returns the version 1 part's length with its info, so a caller
/// decodes strokes from `&body[..len]`.
///
/// # Errors
///
/// Fails on anything the body claims that its bytes do not support.
pub fn check_ink_flow_chunk_body(
    body: &[u8],
) -> Result<(usize, InkChunkBodyInfo, FlowSection), String> {
    if body.len() < 16 {
        return Err("ink: chunk body is shorter than its header".to_owned());
    }
    let word = |at: usize| -> Option<u32> {
        let bytes = body.get(at..at + 4)?;
        Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    };
    // The version 1 part's length comes from its own counts.
    let counts = [word(0), word(4), word(8), word(12)].map(Option::unwrap_or_default);
    let base =
        super::chunk::ink_chunk_layout(counts[0], counts[1], counts[2], counts[3])?.total as usize;
    if base > body.len() {
        return Err("ink: flow chunk is shorter than its strokes".to_owned());
    }
    let info = check_ink_chunk_body(&body[..base])?;
    let start = base.div_ceil(4) * 4;
    let block_count = word(start).ok_or("ink: flow chunk has no flow section")?;
    let strokes = info.layout.stroke_count as u64;
    let expected = start as u64 + 4 + (strokes + u64::from(block_count)) * 4;
    if expected != body.len() as u64 {
        return Err(format!(
            "ink: flow chunk is {} bytes, its section says {expected}",
            body.len()
        ));
    }
    let stroke_blocks = (0..strokes as usize)
        .map(|index| {
            let stored = word(start + 4 + index * 4).unwrap_or(NOTE_START);
            match stored {
                NOTE_START => Ok(None),
                block if block < block_count => Ok(Some(block)),
                block => Err(format!(
                    "ink: stroke {index} hangs from block {block} of {block_count}"
                )),
            }
        })
        .collect::<Result<Vec<_>, String>>()?;
    let hashes_at = start + 4 + strokes as usize * 4;
    let block_hashes = (0..block_count as usize)
        .map(|index| word(hashes_at + index * 4).unwrap_or_default())
        .collect();
    Ok((
        base,
        info,
        FlowSection {
            stroke_blocks,
            block_hashes,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ink::chunk::{ink_chunk_header_bytes, read_ink_chunk_header};
    use crate::ink::chunk_read::page_from_chunk_body;
    use crate::ink::ink_page::{InkColour, InkShape, InkStroke, InkTool, blank_ink_page};
    use crate::sync::ink_note::InkPaper;

    fn stroke(points: Vec<f64>) -> InkStroke {
        let pressures = vec![128.0; points.len() / 2];
        InkStroke {
            points,
            pressures,
            width: 20.0,
            tool: InkTool::Pen,
            colour: InkColour::Blue,
            t0: 7.0,
            shape: InkShape::None,
            line_index: 0.0,
        }
    }

    fn page() -> InkPage {
        let mut page = blank_ink_page(InkPaper::Blank);
        page.strokes = vec![
            stroke(vec![10.0, 20.0, 15.0, 18.0]),
            stroke(vec![-5.0, 7.0]),
            stroke(vec![1.0, 1.0, 2.0, 2.0, 3.0, 3.0]),
        ];
        page
    }

    fn section() -> FlowSection {
        FlowSection {
            stroke_blocks: vec![Some(0), None, Some(2)],
            block_hashes: vec![11, 22, 33],
        }
    }

    #[test]
    fn round_trip_keeps_strokes_and_section() {
        let body = encode_ink_flow_chunk_body(&page(), &section()).unwrap();
        let (len, info, back) = check_ink_flow_chunk_body(&body).unwrap();
        assert_eq!(back, section());
        assert_eq!(info.layout.stroke_count, 3);
        assert_eq!(page_from_chunk_body(&body[..len]).unwrap(), page());
    }

    #[test]
    fn empty_note_round_trips() {
        let empty = blank_ink_page(InkPaper::Blank);
        let body = encode_ink_flow_chunk_body(&empty, &FlowSection::default()).unwrap();
        let (_, info, back) = check_ink_flow_chunk_body(&body).unwrap();
        assert_eq!(info.layout.stroke_count, 0);
        assert_eq!(back, FlowSection::default());
    }

    #[test]
    fn offsets_near_the_int16_limit_survive() {
        let mut far = blank_ink_page(InkPaper::Blank);
        // Points sit at the edges; steps within a stroke stay small, as a pen's do.
        far.strokes = vec![
            stroke(vec![32_767.0, -32_767.0, 32_760.0, -32_760.0]),
            stroke(vec![-32_767.0, 32_767.0, -32_760.0, 32_760.0]),
        ];
        let one = FlowSection {
            stroke_blocks: vec![Some(0), None],
            block_hashes: vec![5],
        };
        let body = encode_ink_flow_chunk_body(&far, &one).unwrap();
        let (len, _, _) = check_ink_flow_chunk_body(&body).unwrap();
        assert_eq!(page_from_chunk_body(&body[..len]).unwrap(), far);
    }

    #[test]
    fn a_paged_reader_refuses_a_flow_chunk() {
        let mut chunk = ink_flow_chunk_header_bytes(4, 4, false);
        chunk.extend_from_slice(&[0; 4]);
        assert_eq!(
            read_ink_chunk_header(&chunk).unwrap_err(),
            "ink: chunk version 4, this build reads 1 or 3"
        );
        let body = encode_ink_flow_chunk_body(&page(), &section()).unwrap();
        assert!(check_ink_chunk_body(&body).is_err());
    }

    #[test]
    fn a_version_1_chunk_still_reads_and_is_not_taken_for_flowing() {
        let mut chunk = ink_chunk_header_bytes(4, 4, false);
        chunk.extend_from_slice(&[0; 4]);
        assert_eq!(read_ink_chunk_header(&chunk).unwrap().version, 3);
        for paged in [1, 3] {
            chunk[4] = paged;
            assert_eq!(
                read_ink_flow_chunk_header(&chunk).unwrap_err(),
                format!("ink: chunk version {paged}, this build reads 2 or 4")
            );
        }
        let v1 = encode_ink_chunk_body(&page()).unwrap();
        assert!(check_ink_flow_chunk_body(&v1).is_err());
    }

    #[test]
    fn flow_header_round_trips() {
        let mut chunk = ink_flow_chunk_header_bytes(10, 4, true);
        chunk.extend_from_slice(&[1, 2, 3, 4]);
        let header = read_ink_flow_chunk_header(&chunk).unwrap();
        assert_eq!(header.version, 4);
        assert_eq!((header.body_size, header.payload_size), (10, 4));
        assert!(header.compressed);
        // A flowing note a whole-unit build wrote still reads.
        chunk[4] = 2;
        assert_eq!(read_ink_flow_chunk_header(&chunk).unwrap().version, 2);
    }

    #[test]
    fn a_section_that_does_not_fit_the_page_is_refused() {
        let short = FlowSection {
            stroke_blocks: vec![Some(0)],
            block_hashes: vec![1],
        };
        assert!(encode_ink_flow_chunk_body(&page(), &short).is_err());
        let past = FlowSection {
            stroke_blocks: vec![Some(0), None, Some(3)],
            block_hashes: vec![1, 2, 3],
        };
        assert!(encode_ink_flow_chunk_body(&page(), &past).is_err());
    }

    #[test]
    fn corrupt_sections_are_refused() {
        let body = encode_ink_flow_chunk_body(&page(), &section()).unwrap();
        // Truncated anywhere in the section.
        for cut in 1..=16 {
            assert!(check_ink_flow_chunk_body(&body[..body.len() - cut]).is_err());
        }
        // A trailing byte.
        let mut long = body.clone();
        long.push(0);
        assert!(check_ink_flow_chunk_body(&long).is_err());
        // A stroke block past the fingerprints.
        let (len, _, _) = check_ink_flow_chunk_body(&body).unwrap();
        let start = len.div_ceil(4) * 4;
        let mut past = body.clone();
        past[start + 4..start + 8].copy_from_slice(&3_u32.to_le_bytes());
        assert!(check_ink_flow_chunk_body(&past).is_err());
        // A block count so large it would overflow.
        let mut huge = body;
        huge[start..start + 4].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(check_ink_flow_chunk_body(&huge).is_err());
    }
}
