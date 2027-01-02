use super::*;

fn pen(points: &[f64], t0: f64) -> SegmentStroke {
    SegmentStroke {
        points: points.to_vec(),
        tool: "pen".into(),
        t0: Some(t0),
    }
}

#[test]
fn strokes_on_one_line_written_quickly_group_together() {
    let strokes = [
        pen(&[0.0, 100.0, 10.0, 140.0], 0.0),
        pen(&[20.0, 105.0, 30.0, 138.0], 300.0),
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 1);
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1]);
    assert_eq!(s.lines[0].y_band, [100.0, 140.0]);
    assert_eq!(s.line_of_stroke, vec![0, 0]);
}

#[test]
fn separate_heights_sort_top_down_and_pauses_keep_a_line_whole() {
    let strokes = [
        pen(&[0.0, 500.0, 10.0, 540.0], 0.0),
        pen(&[0.0, 100.0, 10.0, 140.0], 100.0),
        // Same line after a 5 s pause stays on line 0 rather than shattering it.
        pen(&[40.0, 105.0, 50.0, 135.0], 5_000.0),
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 2);
    assert_eq!(s.line_of_stroke, vec![1, 0, 0]);
    assert_eq!(s.lines[0].stroke_indices, vec![1, 2]);
    assert_eq!(s.lines[1].stroke_indices, vec![0]);
}

#[test]
fn diacritics_crossbars_and_delayed_edits_stay_attached_to_their_line() {
    let strokes = [
        // Line 0: stem of 'i', dot of 'i', stem of 't', next letter 's'
        pen(&[100.0, 220.0, 100.0, 260.0], 0.0),
        pen(&[100.0, 202.0, 102.0, 204.0], 100.0),
        pen(&[130.0, 195.0, 130.0, 260.0], 200.0),
        pen(&[160.0, 220.0, 180.0, 260.0], 300.0),
        // Line 1 below
        pen(&[100.0, 340.0, 120.0, 380.0], 500.0),
        // Delayed crossbar on line 0's 't' added after writing line 1
        pen(&[118.0, 215.0, 144.0, 215.0], 900.0),
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 2);
    // Delayed crossbar (5) is placed immediately after its 't' stem (2), before 's' (3).
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2, 5, 3]);
    assert_eq!(s.lines[1].stroke_indices, vec![4]);
}

#[test]
fn off_center_crossbar_and_dot_attach_after_narrow_vertical_stem() {
    // Vertical stems with zero width (`b.x_min == b.x_max`), while the dot / crossbar
    // midpoints sit slightly left of the stem — interval overlap must still place them
    // immediately after their own stem, not before it.
    let strokes = [
        pen(&[80.0, 220.0, 95.0, 260.0], 0.0),     // preceding letter
        pen(&[110.0, 220.0, 110.0, 260.0], 100.0), // narrow 'i' stem at x=110
        pen(&[107.0, 202.0, 108.0, 204.0], 200.0), // 'i' dot slightly left (x_mid=107.5)
        pen(&[140.0, 195.0, 140.0, 260.0], 300.0), // narrow 't' stem at x=140
        pen(&[122.0, 215.0, 150.0, 215.0], 400.0), // 't' crossbar crossing x=140 (x_mid=136)
        pen(&[170.0, 220.0, 190.0, 260.0], 500.0), // following letter
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 1);
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2, 3, 4, 5]);
}

#[test]
fn gentle_slanted_line_stays_intact_across_a_page() {
    // 15 letters sloping down by 4 units each (60 units total > 1 letter height)
    let strokes: Vec<SegmentStroke> = (0..15)
        .map(|i| {
            let x = 100.0 + (i as f64) * 50.0;
            let y = 200.0 + (i as f64) * 4.0;
            pen(&[x, y, x + 25.0, y + 40.0], (i * 150) as f64)
        })
        .collect();
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 1);
    assert_eq!(s.lines[0].stroke_indices.len(), 15);
}

#[test]
fn non_pen_short_and_pointless_strokes_are_not_segmented() {
    let mut highlighter = pen(&[0.0, 1.0, 2.0, 3.0], 0.0);
    highlighter.tool = "highlighter".into();
    let strokes = [highlighter, pen(&[0.0, 1.0], 0.0), pen(&[f64::NAN; 4], 0.0)];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert!(s.lines.is_empty());
    assert_eq!(s.line_of_stroke, vec![-1, -1, -1]);
}

#[test]
fn single_point_taps_attach_to_written_line_and_dividers_stay_unsegmented() {
    let strokes = [
        // Line 0 body + 1-point period tap
        pen(&[100.0, 200.0, 110.0, 250.0], 0.0),
        pen(&[150.0, 200.0, 160.0, 250.0], 100.0),
        pen(&[180.0, 248.0], 200.0),
        // Standalone horizontal divider rule between paragraphs
        pen(&[100.0, 310.0, 800.0, 310.0], 400.0),
        // Line 1 body below divider
        pen(&[100.0, 380.0, 110.0, 430.0], 600.0),
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 2);
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2]);
    assert_eq!(s.lines[1].stroke_indices, vec![4]);
    assert_eq!(s.line_of_stroke[3], -1);
}

#[test]
fn nearby_underline_stays_unsegmented_while_wide_strikethrough_attaches_to_line() {
    let strokes = [
        // Line 0: 4 letters from x=100..360, y=200..250
        pen(&[100.0, 200.0, 130.0, 250.0], 0.0),
        pen(&[160.0, 200.0, 190.0, 250.0], 100.0),
        pen(&[220.0, 200.0, 250.0, 250.0], 200.0),
        pen(&[280.0, 200.0, 360.0, 250.0], 300.0),
        // Wide underline drawn closely below Line 0 (y=265, within 0.6*h of Line 0!)
        pen(&[95.0, 265.0, 365.0, 265.0], 400.0),
        // Line 1: 4 letters from x=100..360, y=380..430
        pen(&[100.0, 380.0, 130.0, 430.0], 500.0),
        pen(&[160.0, 380.0, 190.0, 430.0], 600.0),
        pen(&[220.0, 380.0, 250.0, 430.0], 700.0),
        pen(&[280.0, 380.0, 360.0, 430.0], 800.0),
        // Wide horizontal strikethrough cutting through Line 1's middle band (y=405)
        pen(&[95.0, 405.0, 365.0, 405.0], 900.0),
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 2);
    // Underline (4) stayed unsegmented (not attached to Line 0).
    assert_eq!(s.line_of_stroke[4], -1);
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2, 3]);
    // Strikethrough (9) stayed attached to Line 1 so the helper can drop the crossed-out word.
    assert_eq!(s.line_of_stroke[9], 1);
    assert!(s.lines[1].stroke_indices.contains(&9));
}

#[test]
fn narrow_ruled_descenders_and_ascenders_and_far_margin_notes_stay_separate() {
    let strokes = [
        // Line 0: x-height 214..249 plus deep descender 'g' down to 275
        pen(&[120.0, 214.0, 130.0, 249.0], 0.0),
        pen(&[174.0, 214.0, 174.0, 275.0], 100.0),
        pen(&[220.0, 214.0, 230.0, 249.0], 200.0),
        // Line 1 (7mm below): ascender 't' reaching 252.5..319 plus 'h', 'e'
        pen(&[174.0, 252.5, 174.0, 319.0], 500.0),
        pen(&[210.0, 252.5, 210.0, 319.0], 600.0),
        pen(&[250.0, 284.0, 260.0, 319.0], 700.0),
        // Far right margin note on Line 0 (> 8x letter height away)
        pen(&[1400.0, 214.0, 1420.0, 249.0], 900.0),
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 3);
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2]);
    assert_eq!(s.lines[1].stroke_indices, vec![6]);
    assert_eq!(s.lines[2].stroke_indices, vec![3, 4, 5]);
}

#[test]
fn records_run_on_from_each_other_and_round_their_band() {
    let recognised = [Some(RecognisedLineText {
        text: Some("hi".into()),
        confidence: Some(0.5),
    })];
    let r = ink_line_records(&[(2, [10.5, 20.4]), (3, [-2.5, 1.0])], &recognised);
    assert_eq!((r[0].stroke_start, r[0].stroke_count), (0, 2));
    assert_eq!((r[0].y_min, r[0].y_max), (11.0, 20.0));
    assert_eq!((r[0].text.as_str(), r[0].confidence), ("hi", 0.5));
    assert_eq!((r[1].stroke_start, r[1].y_min), (2, -2.0));
    assert_eq!((r[1].text.as_str(), r[1].confidence), ("", 0.0));
}

#[test]
fn slanted_unruled_line_and_capitalized_big_heading_stay_intact() {
    // 7-degree uphill slanted sentence across 1500 units with ascender jumps
    let slope = -0.123_f64;
    let mut strokes = Vec::new();
    for i in 0..18 {
        let x = 150.0 + (i as f64) * 75.0;
        let base = 500.0 + (x - 150.0) * slope;
        let top = if i % 5 == 0 { base - 65.0 } else { base - 33.0 };
        strokes.push(pen(&[x, top, x + 20.0, base], (i * 100) as f64));
    }
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 1);
    assert_eq!(s.lines[0].stroke_indices.len(), 18);

    // Capitalized 12mm heading ("Results") over 5mm body: R(tall) + e,s,u(short) + l,t(tall)
    let heading_and_body = [
        pen(&[150.0, 140.0, 180.0, 298.0], 0.0),   // R
        pen(&[230.0, 212.0, 260.0, 298.0], 100.0), // e
        pen(&[310.0, 212.0, 340.0, 298.0], 200.0), // s
        pen(&[390.0, 212.0, 420.0, 298.0], 300.0), // u
        pen(&[470.0, 140.0, 490.0, 298.0], 400.0), // l
        pen(&[550.0, 140.0, 580.0, 298.0], 500.0), // t
        pen(&[630.0, 212.0, 660.0, 298.0], 600.0), // s
        // 5mm body below
        pen(&[150.0, 345.0, 170.0, 378.0], 1000.0),
        pen(&[200.0, 345.0, 220.0, 378.0], 1100.0),
        pen(&[250.0, 345.0, 270.0, 378.0], 1200.0),
    ];
    let hb = segment_ink_lines(&heading_and_body, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(hb.lines.len(), 2);
    assert_eq!(hb.lines[0].stroke_indices, vec![0, 1, 2, 3, 4, 5, 6]);
    assert_eq!(hb.lines[1].stroke_indices, vec![7, 8, 9]);
}

#[test]
fn standalone_inline_operators_stay_in_left_to_right_order() {
    // `y` at x=160..180, `=` bars at x=235..258 (closer to `m` than `y`!), `m` at x=280..320.
    // The `=` bars must remain between `y` and `m`, never teleported after `m`.
    let strokes = [
        pen(&[160.0, 316.0, 180.0, 370.0], 0.0),   // y
        pen(&[235.0, 325.0, 258.0, 325.0], 100.0), // = top
        pen(&[235.0, 340.0, 258.0, 340.0], 200.0), // = bottom
        pen(&[280.0, 316.0, 320.0, 350.0], 300.0), // m
    ];
    let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
    assert_eq!(s.lines.len(), 1);
    assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2, 3]);
}
