//! Note-level ink facts the engine needs: the paper a page is ruled with,
//! the page cap and the chunk id shape. `wf_core::sync::ink_note` re-exports
//! them next to the frontmatter that stores them.

use serde::{Deserialize, Serialize};

/// Pages per note, unchanged (§4.7).
pub const INK_NOTE_MAX_PAGES: u32 = 50;

/// Page backgrounds, in the binary enum's order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum InkPaper {
    /// Plain page.
    Blank,
    /// Dot grid.
    Dotted,
    /// Ruled lines.
    Ruled,
    /// Square grid.
    Grid,
    /// Wide ruled.
    Wide,
}

impl InkPaper {
    /// The stored name of this paper.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Blank => "blank",
            Self::Dotted => "dotted",
            Self::Ruled => "ruled",
            Self::Grid => "grid",
            Self::Wide => "wide",
        }
    }

    /// The paper with this stored name; exact and case-sensitive.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "blank" => Some(Self::Blank),
            "dotted" => Some(Self::Dotted),
            "ruled" => Some(Self::Ruled),
            "grid" => Some(Self::Grid),
            "wide" => Some(Self::Wide),
            _ => None,
        }
    }
}

/// Whether `text` is shaped like a chunk id: 26 uppercase Crockford characters.
#[must_use]
pub fn is_ink_chunk_id(text: &str) -> bool {
    text.len() == 26 && text.bytes().all(is_crockford_upper)
}

fn is_crockford_upper(byte: u8) -> bool {
    matches!(
        byte,
        b'0'..=b'9' | b'A'..=b'H' | b'J' | b'K' | b'M' | b'N' | b'P'..=b'T' | b'V'..=b'Z'
    )
}
