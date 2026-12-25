//! Drop image references whose blob did not resolve (wf-core `markdown_image_refs`).
//! Ported from `apps/web/src/lib/markdown-image-refs.ts`.
//!
//! Paper notes and report sections both write images as `<prefix><path>`. The ones whose blob
//! never arrived are removed, so the reader does not see a broken image for a file it cannot fetch.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex_lite::Regex;

/// Opening `![alt](` of a markdown image reference; compiled once instead of per call.
static IMAGE_OPEN: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\(").ok());

/// Remove every `![alt](prefix+path)` whose `path` is in `paths` but not in `resolved`.
/// Each path is matched literally, so a path with `)` or regex metacharacters still works.
#[must_use]
pub fn strip_unresolved_image_refs(
    body: &str,
    prefix: &str,
    paths: &[String],
    resolved: &[String],
) -> String {
    let resolved_set: HashSet<&str> = resolved.iter().map(String::as_str).collect();
    let unresolved: HashSet<&str> = paths
        .iter()
        .map(String::as_str)
        .filter(|path| !resolved_set.contains(path))
        .collect();
    if unresolved.is_empty() {
        return body.to_owned();
    }
    let Some(re) = IMAGE_OPEN.as_ref() else {
        return body.to_owned();
    };
    let has_paren = unresolved.iter().any(|path| path.contains(')'));
    let max_len = unresolved.iter().map(|path| path.len()).max().unwrap_or(0);

    let mut out = String::with_capacity(body.len());
    let mut cursor = 0;
    let mut scan = 0;
    while let Some(m) = re.find(&body[scan..]) {
        let start = scan + m.start();
        let open_end = scan + m.end();
        if let Some(after_prefix) = body[open_end..].strip_prefix(prefix)
            && let Some(path_len) =
                match_unresolved_path(after_prefix, &unresolved, has_paren, max_len)
        {
            out.push_str(&body[cursor..start]);
            let ref_end = open_end + prefix.len() + path_len + 1;
            cursor = ref_end;
            scan = ref_end;
            continue;
        }
        scan = open_end;
    }
    if cursor == 0 {
        return body.to_owned();
    }
    out.push_str(&body[cursor..]);
    out
}

/// Returns the byte length of an unresolved path at the start of `after_prefix` terminated by `)`.
fn match_unresolved_path(
    after_prefix: &str,
    unresolved: &HashSet<&str>,
    has_paren: bool,
    max_len: usize,
) -> Option<usize> {
    // Only scan up to `max_len + 1` bytes: a valid match needs a `)` at index `<= max_len`,
    // and ASCII `b')'` (0x29) can only appear at a UTF-8 character boundary.
    let window = &after_prefix.as_bytes()[..after_prefix.len().min(max_len.saturating_add(1))];
    if !has_paren {
        let close = window.iter().position(|&b| b == b')')?;
        return unresolved.contains(&after_prefix[..close]).then_some(close);
    }
    for (pos, &b) in window.iter().enumerate() {
        if b == b')' && unresolved.contains(&after_prefix[..pos]) {
            return Some(pos);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owned(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn drops_only_unresolved_refs() {
        let body = "![a](paperimg:a.png) and ![b](paperimg:b.png)";
        let out = strip_unresolved_image_refs(
            body,
            "paperimg:",
            &owned(&["a.png", "b.png"]),
            &owned(&["a.png"]),
        );
        assert_eq!(out, "![a](paperimg:a.png) and ");
    }

    #[test]
    fn regex_metacharacters_match_literally() {
        let body = "![x](reportimg:a+b(1).png)";
        let out = strip_unresolved_image_refs(body, "reportimg:", &owned(&["a+b(1).png"]), &[]);
        assert_eq!(out, "");
    }

    #[test]
    fn several_unresolved_refs_are_each_removed() {
        // The TypeScript alternation was ungrouped and left a stray `)` here.
        let body = "![x](p:a.png) ![y](p:b.png) ![z](p:c.png)";
        let out = strip_unresolved_image_refs(
            body,
            "p:",
            &owned(&["a.png", "b.png", "c.png"]),
            &owned(&["c.png"]),
        );
        assert_eq!(out, "  ![z](p:c.png)");
    }

    #[test]
    fn other_images_are_untouched() {
        let body = "![a](https://example.com/a.png)";
        let out = strip_unresolved_image_refs(body, "p:", &owned(&["a.png"]), &[]);
        assert_eq!(out, body);
    }

    #[test]
    fn nothing_unresolved_returns_body() {
        let body = "![a](p:a.png)";
        assert_eq!(
            strip_unresolved_image_refs(body, "p:", &owned(&["a.png"]), &owned(&["a.png"])),
            body
        );
        assert_eq!(strip_unresolved_image_refs(body, "p:", &[], &[]), body);
    }

    #[test]
    fn handles_many_unresolved_paths_without_regex_size_limit() {
        let paths: Vec<String> = (0..600)
            .map(|i| format!("folder/sub/image-{i:04}-long-filename-segment.png"))
            .collect();
        let resolved = vec![paths[10].clone(), paths[500].clone()];
        let body = format!(
            "keep ![ok](p:{}) drop ![bad1](p:{}) drop ![bad2](p:{}) keep ![ok2](p:{})",
            paths[10], paths[0], paths[599], paths[500]
        );
        let out = strip_unresolved_image_refs(&body, "p:", &paths, &resolved);
        assert_eq!(
            out,
            format!(
                "keep ![ok](p:{}) drop  drop  keep ![ok2](p:{})",
                paths[10], paths[500]
            )
        );
    }

    #[test]
    fn repeated_unclosed_refs_scan_in_linear_time() {
        let repeated = "![](p:".repeat(50_000);
        let body = format!("{repeated}![drop](p:a.png)![drop2](p:b(1).png)");
        let out_plain = strip_unresolved_image_refs(&body, "p:", &owned(&["a.png"]), &[]);
        assert_eq!(out_plain, format!("{repeated}![drop2](p:b(1).png)"));

        let out_paren =
            strip_unresolved_image_refs(&body, "p:", &owned(&["a.png", "b(1).png"]), &[]);
        assert_eq!(out_paren, repeated);
    }
}
