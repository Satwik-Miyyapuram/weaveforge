//! A second launch of the app while it runs (desktop): the single-instance plugin ends the new
//! process and hands its command line to the running one, which comes forward and passes the
//! arguments to the page.

/// The page event that carries a second launch's arguments (no listener needs it to be safe).
pub const SECOND_LAUNCH_EVENT: &str = "second-launch";

/// The arguments worth passing on: the program path (the first entry) and blanks are dropped.
#[must_use]
pub fn forwarded_args(argv: &[String]) -> Vec<String> {
    argv.iter()
        .skip(1)
        .filter(|arg| !arg.trim().is_empty())
        .cloned()
        .collect()
}

/// Validates a GitHub `owner/repo` slug carried by a `weaveforge://install?repo=…` link.
fn is_safe_repo_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 64
        && seg != "."
        && seg != ".."
        && !seg.contains("..")
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Extracts a safe `owner/repo` from a `weaveforge://install?repo=owner/repo` argument, if any.
#[must_use]
pub fn mod_install_repo(args: &[String]) -> Option<String> {
    for raw in args {
        let Ok(url) = tauri::Url::parse(raw.trim()) else {
            continue;
        };
        if !url.scheme().eq_ignore_ascii_case("weaveforge") {
            continue;
        }
        let is_install = url
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("install"))
            || url.path().trim_matches('/').eq_ignore_ascii_case("install");
        if !is_install {
            continue;
        }
        for (k, v) in url.query_pairs() {
            if k != "repo" {
                continue;
            }
            let trimmed = v.trim().trim_matches('/');
            let Some((owner, repo)) = trimmed.split_once('/') else {
                continue;
            };
            if !repo.contains('/') && is_safe_repo_segment(owner) && is_safe_repo_segment(repo) {
                return Some(format!("{owner}/{repo}"));
            }
        }
    }
    None
}

/// Builds the in-app Settings → Mods install URL for a validated `owner/repo` slug.
#[must_use]
pub fn mod_install_url(repo: &str) -> Option<tauri::Url> {
    let origin = if cfg!(windows) {
        "https://app.localhost"
    } else {
        "app://localhost"
    };
    let mut url = tauri::Url::parse(&format!("{origin}/settings/")).ok()?;
    let _ = url
        .query_pairs_mut()
        .append_pair("tab", "mods")
        .append_pair("install", repo);
    url.set_fragment(Some("settings-mods"));
    Some(url)
}

#[cfg(test)]
mod tests {
    use super::{forwarded_args, mod_install_repo, mod_install_url};

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn drops_the_program_path() {
        let argv = strings(&[r"C:\Program Files\WeaveForge\weaveforge.exe", "notes/a.md"]);
        assert_eq!(forwarded_args(&argv), strings(&["notes/a.md"]));
    }

    #[test]
    fn a_bare_relaunch_forwards_nothing() {
        assert!(forwarded_args(&strings(&["weaveforge"])).is_empty());
        assert!(forwarded_args(&[]).is_empty());
    }

    #[test]
    fn blanks_are_dropped_and_order_kept() {
        let argv = strings(&["weaveforge", "", "--flag", "  ", "weaveforge://open?x=1"]);
        assert_eq!(
            forwarded_args(&argv),
            strings(&["--flag", "weaveforge://open?x=1"])
        );
    }

    #[test]
    fn parses_valid_mod_install_deep_link() {
        let args = strings(&["weaveforge://install?repo=tgrosinger%2Frecent-files-obsidian"]);
        assert_eq!(
            mod_install_repo(&args).as_deref(),
            Some("tgrosinger/recent-files-obsidian")
        );
        let url = mod_install_url("tgrosinger/recent-files-obsidian");
        assert!(url.is_some());
        let s = url.map(|u| u.to_string()).unwrap_or_default();
        assert!(
            s.contains("/settings/?tab=mods&install=tgrosinger%2Frecent-files-obsidian#settings-mods")
        );
    }

    #[test]
    fn rejects_invalid_or_unsafe_mod_install_links() {
        assert_eq!(
            mod_install_repo(&strings(&["https://mods.weaveforge.org/?repo=a/b"])),
            None
        );
        assert_eq!(
            mod_install_repo(&strings(&["weaveforge://install?repo=../etc/passwd"])),
            None
        );
        assert_eq!(
            mod_install_repo(&strings(&["weaveforge://install?repo=a/b/c"])),
            None
        );
        assert_eq!(
            mod_install_repo(&strings(&["weaveforge://open?repo=a/b"])),
            None
        );
    }
}
