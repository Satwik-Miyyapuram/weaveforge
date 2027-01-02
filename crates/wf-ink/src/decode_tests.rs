use super::*;

#[test]
fn engine_confidence_is_capped_below_certainty() {
    assert_eq!(capped_engine_confidence(0.99), INK_ENGINE_MAX_CONFIDENCE);
    assert_eq!(capped_engine_confidence(0.4), 0.4);
}

fn word(candidates: &[&str], known: Option<&[bool]>, join: Option<&str>) -> InkWordReadings {
    InkWordReadings {
        candidates: candidates.iter().map(|s| (*s).to_owned()).collect(),
        known: known.map(<[bool]>::to_vec),
        join: join.map(str::to_owned),
    }
}

#[test]
fn prefers_a_dictionary_word_over_the_engines_non_word() {
    let line = decode_ink_words(
        &[word(&["lorown", "brown"], Some(&[false, true]), None)],
        &[],
        Some("lorown"),
    );
    assert_eq!(line.text, "brown");
    assert_eq!(line.conf, INK_ENGINE_MAX_CONFIDENCE);
    assert_eq!(line.alternatives, Some(vec!["lorown".to_owned()]));
}

#[test]
fn a_vocabulary_term_beats_a_non_word() {
    let line = decode_ink_words(
        &[word(&["softrnax", "softmax"], Some(&[false, false]), None)],
        &["Softmax attention".to_owned()],
        None,
    );
    assert_eq!(line.text, "softmax");
}

#[test]
fn an_unsure_word_puts_the_line_under_the_threshold() {
    let line = decode_ink_words(
        &[
            word(&["the"], Some(&[true]), None),
            word(&["qzx"], Some(&[false]), None),
        ],
        &[],
        None,
    );
    assert!(line.conf < INK_UNSURE_CONFIDENCE);
}

#[test]
fn a_doubtful_half_takes_the_join() {
    let line = decode_ink_words(
        &[
            word(&["dr"], Some(&[false]), Some("draft")),
            word(&["aft"], Some(&[true]), None),
        ],
        &[],
        None,
    );
    assert_eq!(line.text, "draft");
    assert_eq!(line.alternatives, Some(vec!["dr aft".to_owned()]));
}

#[test]
fn no_readings_falls_back_to_the_engine_text() {
    let line = decode_ink_words(&[word(&[" "], None, None)], &[], Some("  hi "));
    assert_eq!(line.text, "hi");
    assert_eq!(line.conf, 0.0);
    assert_eq!(line.alternatives, None);
}

#[test]
fn edit_distance_stops_past_the_limit() {
    let a: Vec<u16> = "ablation".encode_utf16().collect();
    let b: Vec<u16> = "alolation".encode_utf16().collect();
    assert!(distance_within(&a, &b, 2));
    assert!(!distance_within(&a, &b, 1));
}

// it: "a helper line with per-word readings is decoded, not scored by its confidence"
#[test]
fn a_helper_line_with_words_is_decoded() {
    let line = helper_line(
        &HelperLine {
            text: "lorown".to_owned(),
            confidence: 1.0,
            words: Some(vec![word(&["lorown", "brown"], Some(&[false, true]), None)]),
            alternatives: None,
        },
        &[],
    );
    assert_eq!(line.text, "brown");
    assert_eq!(line.conf, INK_ENGINE_MAX_CONFIDENCE);
    assert_eq!(line.alternatives, Some(vec!["lorown".to_owned()]));
}

// it: "a helper line without words keeps its text and caps its confidence under certainty"
#[test]
fn a_helper_line_without_words_is_capped_and_keeps_its_text() {
    let line = helper_line(
        &HelperLine {
            text: "hello".to_owned(),
            confidence: 1.0,
            words: None,
            alternatives: None,
        },
        &[],
    );
    assert_eq!(line.text, "hello");
    assert_eq!(line.conf, INK_ENGINE_MAX_CONFIDENCE);
    assert_eq!(line.alternatives, None);
}

// it: "an empty word list counts as no words, and empty alternatives are dropped"
#[test]
fn empty_words_fall_back_and_empty_alternatives_are_omitted() {
    let line = helper_line(
        &HelperLine {
            text: "hi".to_owned(),
            confidence: 0.5,
            words: Some(Vec::new()),
            alternatives: Some(Vec::new()),
        },
        &[],
    );
    assert_eq!(line.text, "hi");
    assert!(line.conf < 1.0);
    assert_eq!(line.alternatives, None);

    let kept = helper_line(
        &HelperLine {
            text: "hi".to_owned(),
            confidence: 0.5,
            words: None,
            alternatives: Some(vec!["ho".to_owned()]),
        },
        &[],
    );
    assert_eq!(kept.alternatives, Some(vec!["ho".to_owned()]));
}

#[test]
fn preserves_camelcase_and_short_acronyms_over_unrelated_spellcheck_alternates() {
    let camel = decode_ink_words(
        &[word(
            &["ResNet", "Resnet", "Reset"],
            Some(&[false, true, true]),
            None,
        )],
        &[],
        Some("ResNet"),
    );
    assert_eq!(camel.text, "ResNet");
    assert_eq!(camel.conf, INK_ENGINE_MAX_CONFIDENCE);

    let acronym = decode_ink_words(
        &[word(
            &["VAE", "ARE", "VIE"],
            Some(&[false, true, true]),
            None,
        )],
        &[],
        Some("VAE"),
    );
    assert_eq!(acronym.text, "VAE");
    assert!(acronym.conf < INK_UNSURE_CONFIDENCE);
    assert_eq!(
        acronym.alternatives,
        Some(vec!["ARE".to_owned(), "VIE".to_owned()])
    );
}

#[test]
fn smart_token_joining_handles_punctuation_brackets_and_math() {
    let punct = decode_ink_words(
        &[
            word(&["hello"], Some(&[true]), None),
            word(&[","], Some(&[true]), None),
            word(&["world"], Some(&[true]), None),
            word(&["!"], Some(&[true]), None),
        ],
        &[],
        Some("hello, world!"),
    );
    assert_eq!(punct.text, "hello, world!");

    let cite = decode_ink_words(
        &[
            word(&["see"], Some(&[true]), None),
            word(&["["], Some(&[true]), None),
            word(&["12"], Some(&[true]), None),
            word(&["]"], Some(&[true]), None),
        ],
        &[],
        Some("see [12]"),
    );
    assert_eq!(cite.text, "see [12]");

    let func = decode_ink_words(
        &[
            word(&["f"], Some(&[true]), None),
            word(&["("], Some(&[true]), None),
            word(&["x"], Some(&[true]), None),
            word(&[")"], Some(&[true]), None),
        ],
        &[],
        Some("f(x)"),
    );
    assert_eq!(func.text, "f(x)");
}

#[test]
fn smart_token_joining_handles_decimals_hyphens_bullets_and_contractions() {
    let decimal = decode_ink_words(
        &[
            word(&["3"], Some(&[true]), None),
            word(&["."], Some(&[true]), None),
            word(&["14"], Some(&[true]), None),
        ],
        &[],
        Some("3.14"),
    );
    assert_eq!(decimal.text, "3.14");

    let hyphen = decode_ink_words(
        &[
            word(&["k"], Some(&[true]), None),
            word(&["-"], Some(&[true]), None),
            word(&["means"], Some(&[true]), None),
        ],
        &[],
        Some("k-means"),
    );
    assert_eq!(hyphen.text, "k-means");

    let subtract = decode_ink_words(
        &[
            word(&["x"], Some(&[true]), None),
            word(&["-"], Some(&[true]), None),
            word(&["y"], Some(&[true]), None),
        ],
        &[],
        Some("x - y"),
    );
    assert_eq!(subtract.text, "x - y");

    let bullet = decode_ink_words(
        &[
            word(&["-"], None, None),
            word(&["check"], Some(&[true]), None),
            word(&["bias"], Some(&[true]), None),
        ],
        &[],
        Some("-check bias"),
    );
    assert_eq!(bullet.text, "- check bias");

    let contraction = decode_ink_words(
        &[
            word(&["don"], Some(&[true]), None),
            word(&["'"], Some(&[true]), None),
            word(&["t"], Some(&[true]), None),
        ],
        &[],
        Some("don't"),
    );
    assert_eq!(contraction.text, "don't");
}

#[test]
fn protects_alphanumeric_ml_and_math_tokens_from_spellcheck_overwrites() {
    for (token, decoy) in [
        ("L2", "to"),
        ("F1", "in"),
        ("3D", "so"),
        ("x1", "xi"),
        ("v2", "vs"),
        ("p0", "po"),
        ("GPT4", "Gats"),
        ("ResNet50", "Resets"),
    ] {
        let line = decode_ink_words(
            &[word(&[token, decoy], Some(&[false, true]), None)],
            &[],
            Some(token),
        );
        assert_eq!(
            line.text, token,
            "alphanumeric token {token} was overwritten"
        );
        assert_eq!(line.conf, INK_ENGINE_MAX_CONFIDENCE);
    }

    // Embedded-digit misreads like `m0del` still get repaired by spellcheck.
    let repaired = decode_ink_words(
        &[word(&["m0del", "model"], Some(&[false, true]), None)],
        &[],
        Some("m0del"),
    );
    assert_eq!(repaired.text, "model");
}

#[test]
fn preserves_punctuation_guards_short_oov_vocab_and_refines_technical_casing() {
    // Punctuation preservation on dictionary and vocabulary substitutions.
    let punct_dict = decode_ink_words(
        &[word(&["lorown,", "brown"], Some(&[false, true]), None)],
        &[],
        Some("lorown,"),
    );
    assert_eq!(punct_dict.text, "brown,");

    let punct_vocab = decode_ink_words(
        &[word(
            &["(softrnax)", "softmax"],
            Some(&[false, false]),
            None,
        )],
        &["Softmax".to_owned()],
        Some("(softrnax)"),
    );
    assert_eq!(punct_vocab.text, "(softmax)");

    // Short (<5) OOV vocab alternate must not displace a known top dictionary word.
    let no_overwrite = decode_ink_words(
        &[word(&["can", "GAN"], Some(&[true, false]), None)],
        &["GAN".to_owned()],
        Some("can"),
    );
    assert_eq!(no_overwrite.text, "can");

    // Long (>=5) OOV vocab alternate can still displace a known top word when offered.
    let long_vocab = decode_ink_words(
        &[word(&["reset", "ResNet"], Some(&[true, false]), None)],
        &["ResNet".to_owned()],
        Some("reset"),
    );
    assert_eq!(long_vocab.text, "ResNet");

    // Accidental mixed-case misreads (`loRown`, `wOrld`) and 4-letter all-caps typos (`HELO`)
    // are repaired, while genuine acronyms (`CNN`, `RNN`, `API`, `ML`, `LSTM`) stay protected.
    assert_eq!(
        decode_ink_words(
            &[word(&["loRown", "brown"], Some(&[false, true]), None)],
            &[],
            None,
        )
        .text,
        "brown"
    );
    assert_eq!(
        decode_ink_words(
            &[word(&["wOrld", "world"], Some(&[false, true]), None)],
            &[],
            None,
        )
        .text,
        "world"
    );
    assert_eq!(
        decode_ink_words(
            &[word(&["HELO", "HELLO"], Some(&[false, true]), None)],
            &[],
            None,
        )
        .text,
        "HELLO"
    );
    for (acro, alt) in [
        ("CNN", "CAN"),
        ("RNN", "RUN"),
        ("API", "APE"),
        ("ML", "ME"),
        ("LSTM", "LAST"),
    ] {
        assert_eq!(
            decode_ink_words(&[word(&[acro, alt], Some(&[false, true]), None)], &[], None,).text,
            acro,
            "acronym {acro} should remain protected"
        );
    }
}
