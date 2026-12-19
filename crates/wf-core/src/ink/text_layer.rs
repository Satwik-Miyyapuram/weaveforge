//! An ink note's text layer as one column, with no `<!-- page N -->` markers.
//!
//! The note scrolls as one sheet, so its body is written as one text layer: a
//! later page's figures go into the one figure block, their `y` measured from
//! the top of the first page. Reading splits them back onto the pages their
//! middles sit on, so everything past the body still works page by page.
//!
//! Markers are still written where the one column cannot say it: a later page
//! with text of its own (notes written before this) or any page background
//! (an imported PDF page). Bodies with markers read as before.

use super::figure::{FigurePlacement, ink_page_figures, with_ink_page_figures};
use super::ink_page::{INK_A4_HEIGHT, ink_page_background, join_ink_text_layer};
use crate::sync::ink_note::split_ink_text_layer;

/// A page's text with its figure block taken out, trimmed.
fn text_without_figures(page: &str) -> String {
    with_ink_page_figures(page, &[]).trim().to_owned()
}

/// Pages, one text layer each, as a note body's text: one column when it can be.
#[must_use]
pub fn join_note_text_layer(pages: &[String]) -> String {
    let flat = pages.iter().all(|page| ink_page_background(page).is_none())
        && pages
            .iter()
            .skip(1)
            .all(|page| text_without_figures(page).is_empty());
    if !flat || pages.len() < 2 {
        return join_ink_text_layer(pages);
    }
    let figures: Vec<FigurePlacement> = pages
        .iter()
        .enumerate()
        .flat_map(|(index, page)| {
            let top = index as f64 * INK_A4_HEIGHT;
            ink_page_figures(page)
                .into_iter()
                .map(move |figure| FigurePlacement {
                    y: figure.y + top,
                    ..figure
                })
        })
        .collect();
    let first = with_ink_page_figures(&pages[0], &figures);
    join_ink_text_layer(&[first])
}

/// A note body's text as one text layer per page: figures go to the page their middle is on.
#[must_use]
pub fn split_note_text_layer(text: &str) -> Vec<String> {
    let pages = split_ink_text_layer(text);
    if pages.len() != 1 || ink_page_background(&pages[0]).is_some() {
        return pages;
    }
    let figures = ink_page_figures(&pages[0]);
    let page_of = |figure: &FigurePlacement| {
        let middle = figure.y + figure.h / 2.0;
        // A figure above the first page stays on it, as it did when it was written.
        (middle / INK_A4_HEIGHT).floor().max(0.0) as usize
    };
    let count = figures.iter().map(page_of).max().unwrap_or(0) + 1;
    if count == 1 {
        return pages;
    }
    let mut placed: Vec<Vec<FigurePlacement>> = vec![Vec::new(); count];
    for figure in figures {
        let page = page_of(&figure);
        let top = page as f64 * INK_A4_HEIGHT;
        placed[page].push(FigurePlacement {
            y: figure.y - top,
            ..figure
        });
    }
    placed
        .iter()
        .enumerate()
        .map(|(index, figures)| {
            let text = if index == 0 { pages[0].as_str() } else { "" };
            with_ink_page_figures(text, figures)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{join_note_text_layer, split_note_text_layer};

    fn figure(path: &str, y: f64) -> String {
        format!("![figure x=10 y={y} w=100 h=50](vault:{path})")
    }

    #[test]
    fn later_pages_figures_join_into_one_column_with_no_marker() {
        let pages = vec![
            format!("{}\n\nhello", figure("a.png", 20.0)),
            String::new(),
            figure("b.png", 30.0),
        ];
        let body = join_note_text_layer(&pages);
        assert!(!body.contains("<!--"), "{body}");
        assert!(body.contains("y=5970"), "{body}");
        assert_eq!(split_note_text_layer(&body), pages);
    }

    #[test]
    fn trailing_blank_pages_write_no_marker() {
        let body = join_note_text_layer(&["hi".to_owned(), String::new(), String::new()]);
        assert_eq!(body, "hi\n");
        assert_eq!(split_note_text_layer(&body), vec!["hi"]);
    }

    #[test]
    fn a_later_page_with_its_own_text_keeps_its_marker() {
        let pages = vec!["one".to_owned(), "two".to_owned()];
        let body = join_note_text_layer(&pages);
        assert!(body.contains("<!-- page 2 -->"), "{body}");
        assert_eq!(split_note_text_layer(&body), pages);
    }

    #[test]
    fn a_page_background_keeps_the_markers() {
        let pages = vec![
            "![page background](vault:p1.png)".to_owned(),
            "![page background](vault:p2.png)".to_owned(),
        ];
        let body = join_note_text_layer(&pages);
        assert!(body.contains("<!-- page 2 -->"), "{body}");
        assert_eq!(split_note_text_layer(&body), pages);
    }

    #[test]
    fn an_old_body_with_markers_reads_page_by_page() {
        let body = format!("a\n\n<!-- page 2 -->\n\n{}\n", figure("b.png", 30.0));
        assert_eq!(
            split_note_text_layer(&body),
            vec!["a".to_owned(), figure("b.png", 30.0)]
        );
        // Written back, the marker goes: the figure moves into the one column.
        let again = join_note_text_layer(&split_note_text_layer(&body));
        assert!(!again.contains("<!--"), "{again}");
        assert_eq!(split_note_text_layer(&again), split_note_text_layer(&body));
    }

    #[test]
    fn a_figure_goes_to_the_page_its_middle_is_on() {
        // Top and middle (2900 + 25) on page 1, so it stays there.
        let body = format!("{}\n", figure("a.png", 2900.0));
        assert_eq!(split_note_text_layer(&body).len(), 1);
        // Middle at 2960 + 25 = 2985: page 2.
        let pages = split_note_text_layer(&format!("{}\n", figure("a.png", 2960.0)));
        assert_eq!(pages, vec![String::new(), figure("a.png", -10.0)]);
    }
}
