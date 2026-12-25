#![allow(clippy::unwrap_used, clippy::expect_used, missing_docs)]
use crate::common;

use std::fs;
use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::TempDir;
use weaveforge_shell_lib::cmd_vault::{
    BAD_BYTES, NOT_CREATED, READ_MANY_BATCH, ReadEntry, create_skip_folder, decode_ipc_path, list,
    read, read_bytes, read_many, read_raw, remove, root, stat, write, write_bytes, write_raw,
};
use weaveforge_shell_lib::vault::{EntryKindPayload, NO_ROOT, RootKind, VaultState};

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// A shared session with `dir` adopted as its root.
fn state_at(dir: &Path) -> VaultState {
    let state = VaultState::new();
    let _ = state.lock().adopt(Some(dir)).unwrap();
    state
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_root_everywhere() {
    let state = VaultState::new();
    assert_eq!(root(&state).await, None);
    assert_eq!(
        read(&state, "a.md".to_owned()).await,
        Err(NO_ROOT.to_owned())
    );
    assert_eq!(
        write(&state, "a.md".to_owned(), "x".to_owned()).await,
        Err(NO_ROOT.to_owned())
    );
    assert_eq!(
        read_bytes(&state, "a.md".to_owned()).await,
        Err(NO_ROOT.to_owned())
    );
    assert_eq!(
        write_bytes(&state, "a.md".to_owned(), "aGk=".to_owned()).await,
        Err(NO_ROOT.to_owned())
    );
    assert_eq!(list(&state, None).await, Err(NO_ROOT.to_owned()));
    assert_eq!(
        stat(&state, "a.md".to_owned()).await,
        Err(NO_ROOT.to_owned())
    );
    assert_eq!(
        remove(&state, "a.md".to_owned()).await,
        Err(NO_ROOT.to_owned())
    );
}

/// Startup fires hundreds of reads; one still running must not hold up the others.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[allow(
    clippy::await_holding_lock,
    reason = "the test holds a read on purpose while other reads run"
)]
async fn reads_do_not_wait_for_each_other() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    fs::write(dir.path().join("a.md"), "hi").unwrap();

    let running = state.read();
    let reads = async {
        (
            read(&state, "a.md".to_owned()).await,
            read_bytes(&state, "a.md".to_owned()).await,
            stat(&state, "a.md".to_owned()).await.map(|e| e.is_some()),
            list(&state, None)
                .await
                .map(|e| e.iter().any(|e| e.path == "a.md")),
        )
    };
    let done = tokio::time::timeout(std::time::Duration::from_secs(10), reads)
        .await
        .expect("a read waited for another read");
    drop(running);

    assert_eq!(
        done,
        (
            Ok(Some("hi".to_owned())),
            Ok(Some(STANDARD.encode("hi"))),
            Ok(true),
            Ok(true)
        )
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_round_trip() {
    let dir = TempDir::new();
    let state = state_at(dir.path());

    write(&state, "notes/a.md".to_owned(), "héllo\n".to_owned())
        .await
        .unwrap();

    assert_eq!(
        read(&state, "notes/a.md".to_owned()).await,
        Ok(Some("héllo\n".to_owned()))
    );
    assert_eq!(read(&state, "missing.md".to_owned()).await, Ok(None));
}

/// One call reads a whole folder; each file keeps its own result, as one `read` per file would.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_many_matches_read_per_file() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    write(
        &state,
        "notes/a.md".to_owned(),
        "a
"
        .to_owned(),
    )
    .await
    .unwrap();
    let paths = vec![
        "notes/a.md".to_owned(),
        "missing.md".to_owned(),
        "../outside.md".to_owned(),
    ];

    let got = read_many(&state, paths.clone()).await.unwrap();

    let mut want = Vec::new();
    for path in paths {
        want.push(match read(&state, path).await {
            Ok(text) => ReadEntry { text, error: None },
            Err(error) => ReadEntry {
                text: None,
                error: Some(error),
            },
        });
    }
    assert_eq!(got, want);
    assert_eq!(
        got[0].text.as_deref(),
        Some(
            "a
"
        )
    );
    assert_eq!(
        got[1],
        ReadEntry {
            text: None,
            error: None
        }
    );
    assert!(got[2].error.is_some());
    assert_eq!(read_many(&state, Vec::new()).await, Ok(Vec::new()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_many_without_a_root_is_refused() {
    let state = VaultState::new();
    assert_eq!(
        read_many(&state, vec!["a.md".to_owned()]).await,
        Err(NO_ROOT.to_owned())
    );
    assert_eq!(read_many(&state, Vec::new()).await, Err(NO_ROOT.to_owned()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_many_reads_across_multiple_batches_in_order() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    let total = READ_MANY_BATCH * 2 + 5;
    let mut paths = Vec::with_capacity(total);
    for i in 0..total {
        let path = format!("notes/n{i:03}.md");
        write(&state, path.clone(), format!("body {i}"))
            .await
            .unwrap();
        paths.push(path);
    }
    let entries = read_many(&state, paths).await.unwrap();
    assert_eq!(entries.len(), total);
    for (i, entry) in entries.iter().enumerate() {
        assert_eq!(entry.error, None);
        assert_eq!(entry.text.as_deref(), Some(format!("body {i}").as_str()));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn raw_bytes_round_trip_and_ipc_path_decoding() {
    let dir = TempDir::new();
    let state = state_at(dir.path());

    write_raw(&state, "bin/data.pdf".to_owned(), vec![0, 1, 255, 42])
        .await
        .unwrap();
    assert_eq!(
        read_raw(&state, "bin/data.pdf".to_owned()).await,
        Ok(Some(vec![0, 1, 255, 42]))
    );
    write_raw(&state, "bin/empty.pdf".to_owned(), Vec::new())
        .await
        .unwrap();
    assert_eq!(
        read_raw(&state, "bin/empty.pdf".to_owned()).await,
        Ok(Some(Vec::new()))
    );
    assert_eq!(
        read_raw(&state, "bin/missing.pdf".to_owned()).await,
        Ok(None)
    );

    assert_eq!(
        decode_ipc_path("notes%2Fh%C3%A9llo%20world.pdf").as_deref(),
        Ok("notes/héllo world.pdf")
    );
    assert_eq!(decode_ipc_path("100%25.pdf").as_deref(), Ok("100%.pdf"));
    assert_eq!(
        decode_ipc_path("reports%2F100%25.pdf").as_deref(),
        Ok("reports/100%.pdf")
    );
    assert!(decode_ipc_path("").is_err());
    assert!(decode_ipc_path("%ZZ").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bytes_round_trip() {
    let dir = TempDir::new();
    let state = state_at(dir.path());

    write_bytes(
        &state,
        "a.pdf".to_owned(),
        STANDARD.encode([0u8, 255, 1, 2]),
    )
    .await
    .unwrap();

    assert_eq!(
        read_bytes(&state, "a.pdf".to_owned()).await,
        Ok(Some("AP8BAg==".to_owned()))
    );
    assert_eq!(
        fs::read(dir.path().join("a.pdf")).unwrap(),
        [0u8, 255, 1, 2]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bytes_empty_round_trip() {
    let dir = TempDir::new();
    let state = state_at(dir.path());

    write_bytes(&state, "e.pdf".to_owned(), String::new())
        .await
        .unwrap();

    assert_eq!(fs::metadata(dir.path().join("e.pdf")).unwrap().len(), 0);
    assert_eq!(
        read_bytes(&state, "e.pdf".to_owned()).await,
        Ok(Some(String::new()))
    );
}

/// The local HTTP API's PUT and the bytes command reach these helpers: a secret in a
/// committed config file is refused there too, and nothing is written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secret_in_a_config_file_is_refused_on_every_write() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    let secret = r#"{"ai":{"apiKey":"abc"}}"#;
    let config = ".weaveforge/settings.json";

    assert!(
        write(&state, config.to_owned(), secret.to_owned())
            .await
            .is_err()
    );
    assert!(
        write_bytes(&state, config.to_owned(), STANDARD.encode(secret))
            .await
            .is_err()
    );
    assert!(!dir.path().join(config).exists());

    write_bytes(
        &state,
        config.to_owned(),
        STANDARD.encode(r#"{"theme":"crt"}"#),
    )
    .await
    .unwrap();
    write(&state, "notes/a.md".to_owned(), "apiKey: abc".to_owned())
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_base64_writes_nothing() {
    let dir = TempDir::new();
    let state = state_at(dir.path());

    assert_eq!(
        write_bytes(&state, "b.pdf".to_owned(), "not base64!!".to_owned()).await,
        Err(BAD_BYTES.to_owned())
    );
    assert!(!dir.path().join("b.pdf").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_and_stat() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    write(&state, "x/one.md".to_owned(), "1".to_owned())
        .await
        .unwrap();
    write(&state, "two.md".to_owned(), "abc".to_owned())
        .await
        .unwrap();

    let listed = list(&state, None).await.unwrap();
    assert_eq!(listed.len(), 2);
    assert!(
        listed
            .iter()
            .any(|e| e.path == "two.md" && e.kind == EntryKindPayload::File)
    );
    assert!(
        listed
            .iter()
            .any(|e| e.path == "x" && e.kind == EntryKindPayload::Dir)
    );

    let sub = list(&state, Some("x".to_owned())).await.unwrap();
    assert_eq!(sub.len(), 1);
    assert_eq!(sub[0].path, "x/one.md");
    assert_eq!(sub[0].kind, EntryKindPayload::File);

    assert_eq!(
        stat(&state, "two.md".to_owned())
            .await
            .unwrap()
            .map(|e| e.size),
        Some(3)
    );
    assert_eq!(stat(&state, "nope".to_owned()).await, Ok(None));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remove_then_gone() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    write(&state, "gone.md".to_owned(), "x".to_owned())
        .await
        .unwrap();

    remove(&state, "gone.md".to_owned()).await.unwrap();

    assert_eq!(stat(&state, "gone.md".to_owned()).await, Ok(None));
    assert_eq!(read(&state, "gone.md".to_owned()).await, Ok(None));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn traversal_refused() {
    let dir = TempDir::new();
    let state = state_at(dir.path());
    let name = format!("wf-cmd-vault-{}", std::process::id());
    let rel = format!("../{name}");
    let refusal = format!("Unsafe workspace path: {rel}");

    assert_eq!(read(&state, rel.clone()).await, Err(refusal.clone()));
    assert_eq!(
        write(&state, rel.clone(), "a".to_owned()).await,
        Err(refusal.clone())
    );
    assert_eq!(remove(&state, rel.clone()).await, Err(refusal));
    assert!(!dir.path().parent().unwrap().join(&name).exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_state_clones() {
    let dir = TempDir::new();
    let state = VaultState::new();
    let clone = state.clone();

    let _ = state.lock().adopt(Some(dir.path())).unwrap();

    assert_eq!(root(&clone).await.map(|r| r.path), Some(text(dir.path())));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn root_reports_folder() {
    let dir = TempDir::new();
    let state = state_at(dir.path());

    let reported = root(&state).await;
    let expected = state.lock().root();

    assert_eq!(reported, expected);
    assert_eq!(
        reported.as_ref().map(|r| r.path.clone()),
        Some(text(dir.path()))
    );
    assert_eq!(reported.map(|r| r.state), Some(RootKind::Empty));
}

#[test]
fn skip_folder_under_a_file_reports_not_created() {
    // A file where the Skip folder should go: the folder cannot be created beneath it.
    let dir = TempDir::new();
    let blocker = dir.path().join("WeaveForge");
    fs::write(&blocker, b"x").unwrap();
    assert_eq!(
        create_skip_folder(&blocker.join("nested")),
        Err(NOT_CREATED.to_owned())
    );
}

#[test]
fn skip_folder_is_created_when_missing() {
    let dir = TempDir::new();
    let target = dir.path().join("WeaveForge");
    assert_eq!(create_skip_folder(&target), Ok(()));
    assert!(target.is_dir());
}
